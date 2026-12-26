import Foundation

struct Workspace: Codable {
    let user: User
    let membership: Membership
    var messagingEnabled, messengerPush: Bool?
    var scope: Scope {
        Scope(user:user.id,pair:membership.couple?.id, participants:membership.members.map { $0.id }.sorted())
    }
}

struct Scope: Codable, Equatable { let user: String; let pair: String?; var participants: [String]? }

struct ReadResult<T> {
    let value: T
    let saved: Date?
}

actor Repository {
    nonisolated let client: Client
    private var workspace: Workspace?
    nonisolated let cache: OfflineCache
    private var revision = UUID()
    private var media = [String: MediaFile]()
    private(set) var mediaBytes = 0
    private var imageGeneration = UUID()
    private var libraryRefresh: Date?

    // A warning must not invalidate unrelated requests or erase offline snapshots.
    func purgePictures() {
        imageGeneration = UUID()
        media.removeAll()
        mediaBytes = 0
        NativeTrace.record(.photoCleared, count: mediaBytes)
    }

    init(client: Client, cache: OfflineCache) { self.client = client; self.cache = cache }

    func clear() async {
        libraryRefresh = nil
        revision = UUID()
        workspace = nil
        purgePictures()
        await client.cancel()
        await cache.clear()
    }

    func suspend() async {
        revision = UUID()
        purgePictures()
        await client.cancel()
        await cache.suspend()
    }

    // A picker can reactivate the scene. Retry one truncated account read
    // without invalidating the photo editor or crossing a session change.
    private func account<T: Decodable>(_ resource: Resource, session: Credentials, version: UUID) async throws -> T {
        do { return try await client.get(resource) }
        catch Failure.invalid {
            try await Task.sleep(nanoseconds: 300_000_000)
            guard try await client.session() == session, version == revision else { throw CancellationError() }
            return try await client.get(resource)
        }
    }

    func attach() async throws -> ReadResult<Workspace> {
        guard let session = try await client.session() else { throw Failure.unauthorized }
        let version = revision
        await cache.open(session)
        do {
            let auth: SessionReply = try await account(.me, session: session, version: version)
            let membership: Membership = try await account(.mine, session: session, version: version)
            let next = Workspace(user: auth.user, membership: membership, messagingEnabled:auth.messagingEnabled, messengerPush:auth.messengerPush)
            guard try await client.session() == session, version == revision else { throw CancellationError() }
            if let previous = workspace, previous.scope != next.scope {
                libraryRefresh = nil
                workspace = nil
                let token = UUID()
                revision = token
                await client.cancel()
                guard revision == token else { throw CancellationError() }
                purgePictures()
            }
            workspace = next
            await cache.identify(next)
            guard try await client.session() == session, workspace?.scope == next.scope else { throw CancellationError() }
            return ReadResult(value: next, saved: nil)
        } catch Failure.offline {
            guard let previous = await cache.identity(), try await client.session() == session, version == revision,
                  workspace == nil || workspace?.scope == previous.value.scope else { throw Failure.offline }
            workspace = previous.value
            return previous
        }
    }

    func get<T: Decodable>(_ resource: Resource, query: [String: String] = [:], as: T.Type = T.self) async throws -> T {
        let version = revision
        let result: T = try await client.get(resource, query: query)
        guard version == revision else { throw CancellationError() }
        return result
    }

    // Only the two explicitly allowed read models can reach disk.
    private func cached<T: Codable>(_ resource: Resource, query: [String: String], key: String) async throws -> ReadResult<T> {
        guard let scope = workspace?.scope, try await client.session() != nil else { throw Failure.unauthorized }
        let version = revision
        do {
            let value: T = try await get(resource, query: query)
            guard version == revision else { throw CancellationError() }
            await cache.save(value, key: key, scope: scope)
            guard version == revision else { throw CancellationError() }
            return ReadResult(value: value, saved: nil)
        } catch Failure.offline {
            guard version == revision, let data: ReadResult<T> = await cache.load(key: key, scope: scope), version == revision else {
                throw Failure.offline
            }
            return data
        }
    }

    func messageRequest(_ scope:Scope, path:String, method:Method, query:[String:String], body:Data?, type:String?) async throws -> Reply {
        guard workspace?.scope == scope, workspace?.messagingEnabled == true else { throw Failure.unavailable }
        let current = revision
        let result = try await client.raw("/api/messaging/" + path,method:method,query:query,body:body,type:type,chatAccount:scope.user)
        guard workspace?.scope == scope, workspace?.messagingEnabled == true, current == revision else { throw CancellationError() }
        return result
    }

    func products(_ list: NamedList) async throws -> EntryList {
        var items = [Entry](), seen = Set<String>()
        let start = revision
        while true {
            try Task.checkCancellation()
            let page: EntryList = try await get(.entries,query:["kind":"collection","category":"shopping",
                "shoppingListId":list.id,"offset":String(items.count)])
            guard revision == start else { throw CancellationError() }
            guard page.entries.count <= 200, page.entries.allSatisfy({
                $0.shoppingListId == list.id && $0.collectionCategory == "shopping" && seen.insert($0.id).inserted
            }) else { throw Failure.conflict }
            items += page.entries
            if page.entries.count < 200 { break }
        }
        return EntryList(entries:items.filter { !$0.finished } + items.filter(\.finished),habitCompletions:nil)
    }

    func photo(id: String) async throws -> Photo {
        guard UUID(uuidString:id) != nil else { throw Failure.invalid }
        let result: PhotoPage = try await get(.photos, query:["photoId":id])
        guard let item = result.photos.first(where: { $0.id == id && ($0.isMine || $0.visibility == "shared") }) else {
            throw Failure.missing
        }
        return item
    }

    // A photo points at the original occurrence. A moved occurrence can be in a different
    // month. The Web endpoint accepts at most 400 days and does not support lookup by ID.
    func calendarRoute(photoID: String, link: Photo.CalendarLink, now: Date = Date()) async throws -> SpaceRoute {
        let version = revision
        let photo = try await photo(id: photoID)
        guard version == revision, photo.calendarLinks?.contains(where: {
            $0.eventId == link.eventId && $0.occurrenceStart == link.occurrenceStart
        }) == true else { throw Failure.missing }
        let original = Dates.parse(link.occurrenceStart)
        guard link.occurrenceStart == nil || original != nil else { throw Failure.invalid }
        let center = original ?? Dates.parse(photo.takenAt ?? photo.createdAt) ?? now
        let window: TimeInterval = 199 * 86400
        let page: EventList = try await get(.events, query:[
            "from": Dates.instant(center.addingTimeInterval(-window)),
            "to": Dates.instant(center.addingTimeInterval(window))])
        guard version == revision else { throw CancellationError() }
        let matches = page.events.filter {
            $0.id == link.eventId && $0.automatic != true && $0.scope == "couple" &&
                (original == nil || Dates.parse($0.anchor) == original)
        }
        guard matches.count == 1, let event = matches.first, let day = event.start else {
            throw Failure.input("Событие недоступно или вне периода поиска. Откройте «Планы» и уточните дату.")
        }
        return SpaceRoute(tab:.calendar, eventDate:Dates.instant(day), eventID:event.id, eventAnchor:event.anchor)
    }

    func home() async throws -> ReadResult<Summary> {
        try await cached(.home, query: [:], key: "home")
    }

    func events(month: Date) async throws -> ReadResult<EventList> {
        let range = Dates.range(containing: month)
        return try await cached(.events, query: ["from": Dates.instant(range.start), "to": Dates.instant(range.end)],
                                key: "calendar-" + Dates.day(range.start) + TimeZone.current.identifier)
    }

    func change(_ resource: Resource, _ method: Method = .post, fields: Fields = [:],
                query: [String: String] = [:]) async throws {
        if method == .delete {
            _ = try await client.raw(resource.path, method: .delete, query: query)
        } else {
            _ = try await client.write(resource, method, body: fields, as: Acknowledged.self)
        }
        // Inbox changes do not affect either offline model or the image cache.
        if resource != .notices { await invalidate() }
    }

    func invalidate() async {
        revision = UUID()
        purgePictures()
        await cache.invalidate()
    }

    // Warm the cover and portraits first. On an unmetered connection walk
    // the whole library, prioritizing thumbnails over full-size files.
    func preloadPictures(includeLibrary:Bool) async {
        guard let space=workspace else { return }
        let version=revision, generation=imageGeneration
        func current() -> Bool { !Task.isCancelled && version == revision && generation == imageGeneration }
        let featured=space.membership.members.compactMap(\.portrait) + [space.membership.couple?.coverPhotoUrl].compactMap { $0 }
        for path in featured where current() {
            guard MediaFile.photoCacheName(path,scope:space.scope) != nil else { continue }
            _ = try? await picture(path)
        }
        guard includeLibrary, current(), space.scope.pair != nil,
              libraryRefresh.map({ Date().timeIntervalSince($0) > 900 }) ?? true else { return }
        var originals=[String](), seen=Set<String>(), cursors=Set<String>()
        var params=[String:String]()
        var bytes=0
        do {
            repeat {
                guard current() else { return }
                let page:PhotoPage=try await get(.photos, query:params)
                for photo in page.photos where photo.visibility == "shared" || (photo.visibility == "private" && photo.isMine) {
                    if seen.insert(photo.url).inserted { originals.append(photo.url) }
                    guard let path=photo.thumbnailUrl, path != photo.url,
                          MediaFile.photoCacheName(path,scope:space.scope) != nil else { continue }
                    guard current(), bytes < 450_000_000 else { return }
                    do { bytes += try await picture(path).bytes.count } catch Failure.missing { continue }
                }
                guard let cursor=page.nextCursor, cursors.insert(cursor).inserted else { break }
                params["cursor"]=cursor
            } while current()
            for path in originals {
                guard current() else { return }
                if bytes >= 450_000_000 { break }
                guard MediaFile.photoCacheName(path,scope:space.scope) != nil else { continue }
                do { bytes += try await picture(path).bytes.count } catch Failure.missing { continue }
            }
            if current() { libraryRefresh=Date() }
        } catch { return } // A foreground request still reports errors to the user.
    }

    func picture(_ path: String) async throws -> MediaFile {
        let version = revision
        let generation = imageGeneration
        try Task.checkCancellation()
        guard workspace != nil, try await client.session() != nil else { throw Failure.unauthorized }
        guard version == revision, generation == imageGeneration else { throw CancellationError() }
        if let file = media[path] { return file }
        #if os(iOS)
        let file:MediaFile
        if let scope = workspace?.scope, let local = await cache.photo(path,scope:scope) {
            file = local
        } else {
            file = try await client.media(path)
            if let scope = workspace?.scope, version == revision, generation == imageGeneration {
                await cache.savePhoto(file,path:path,scope:scope)
            }
        }
        #else
        let file = try await client.media(path)
        #endif
        try Task.checkCancellation()
        guard version == revision, generation == imageGeneration else { throw CancellationError() }
        if media[path] == nil, file.bytes.count < 4_000_000, file.type.hasPrefix("image/") {
            if mediaBytes + file.bytes.count > 16_000_000 { media.removeAll(); mediaBytes = 0 }
            media[path] = file
            mediaBytes += file.bytes.count
        }
        return file
    }

    func attachments(_ id: String) async throws -> [Attachment] {
        guard UUID(uuidString: id) != nil else { throw Failure.invalid }
        let reply = try await client.raw("/api/couples/trips/bookings/\(id)/attachments")
        return try JSONDecoder().decode(Attachments.self, from: reply.data).attachments
    }

    func deletion() async throws -> DeletionTerms {
        guard client.environment != .staging else { return DeletionTerms(available: false, days: nil) }
        do { return try await get(.deletion) }
        catch Failure.missing { return DeletionTerms(available: false, days: nil) }
    }
}
