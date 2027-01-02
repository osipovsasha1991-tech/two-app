import Foundation
import Observation
#if canImport(OSLog)
import OSLog
#endif

// Fixed vocabulary. No route descriptions, record identifiers, user strings or errors.
enum NativeTrace {
    enum Event: String {
        case beginEdit, saveStart, profileResponse, saveEnd, saveFailed, revision
        case cancelEdit, requestDismiss, didDismiss, rootReady, tabChange, action, push, appeared
        case background, active, reset, memoryWarning, viewerOpen, viewerClose, zoom, released
        case raster, photoCleared, newSession
    }
    #if canImport(OSLog)
    private static let logger = Logger(subsystem: "ru.only-two.app", category: "NativeLifecycle")
    #endif

    static func record(_ event: Event, tab: SectionID? = nil, depth: Int = -1,
                       revision: Int = -1, count: Int = -1) {
        #if canImport(OSLog)
        #if TWO_PRODUCTION || TWO_LIVE_BETA
        return
        #else
        let section = tab?.rawValue ?? "none"
        let line = "TWO_NATIVE t=\(Int(Date().timeIntervalSince1970 * 1000)) event=\(event.rawValue) tab=\(section) depth=\(depth) rev=\(revision) count=\(count)"
        logger.notice("\(line, privacy: .public)")
        #endif
        #endif
    }
}

// The create endpoint returns a nested invitation. Older mocks only acknowledge creation.
private struct CreatedSpace: Decodable {
    struct Space: Decodable { let id: String }
    let couple: Space?
    let invite: Invite?
}

@MainActor @Observable
final class Store {
    let repository: Repository
    var client: Client { repository.client }
    var environment: ServiceEnvironment { client.environment }
    var chat: ChatAPI? {
        guard access == .ready, let workspace, workspace.messagingEnabled == true else { return nil }
        return ChatAPI(repo:repository,scope:workspace.scope)
    }
    private(set) var access: AccessState = .starting {
        didSet {
            if access != .ready {
                issuedInvite = nil
                finance.clear()
            }
        }
    }
    private(set) var workspace: Workspace?
    var membership: Membership { workspace?.membership ?? Membership(couple: nil, members: []) }
    var userID: String { workspace?.user.id ?? "" }
    private(set) var stageApproved = false

    func approveStage(name: String, password: String) async throws {
        guard environment == .staging, let gate = client.transport as? StageTransport else {
            throw Failure.blocked
        }
        try await gate.checkBasic(name: name, password: password)
        access = .starting
        stageApproved = true
    }

    private func requireStageAccess() {
        stageApproved = false
        routesSuspended = true
        access = .unavailable
    }

    var pendingInvite: String?
    // Outbound codes are never part of Workspace, navigation history or the offline cache.
    private var issuedInvite: (scope: Scope, value: Invite, expiresAt: String?)?
    private var soleOwner: Scope? {
        guard access == .ready, !offline, membership.solo, membership.owner,
              membership.members.first?.id == userID, membership.members.first?.role == "owner"
        else { return nil }
        return workspace?.scope
    }
    var outgoingInvitation: Invite? {
        guard let issuedInvite, issuedInvite.scope == soleOwner else { return nil }
        return issuedInvite.value
    }
    var showContacts = false
    var contactCode: String?
    var pendingLink: Incoming?
    var pendingSpace: SpaceRoute?
    var offline = false
    var galleryUpload: GalleryTransfer?
    private(set) var syncAvailable = false
    private(set) var queued = [PendingWrite]()
    private(set) var sendingQueue = false
    private(set) var syncIssue:String?
    var readOnly:Bool { offline && !syncAvailable }
    var notice: String?
    var busy = false
    var biometric = false
    var revision = 0 {
        didSet { NativeTrace.record(.revision, revision: revision) }
    }
    private(set) var noticeRevision = 0
    var successes = 0
    private var activeScope:Scope?
    var draft = ChatDraft()
    var editors = Set<UUID>()
    private(set) var finance = FinanceFeed()
    var sessionID = UUID() {
        didSet {
            finance.clear()
            finance = FinanceFeed()
            galleryUpload?.stop()
            galleryUpload = nil
            queued = []
            syncAvailable = false
            syncIssue = nil
            draft.reset()
            draft = ChatDraft()
            editors.removeAll()
            activeScope = nil
            issuedInvite = nil
        }
    }
    private(set) var routesSuspended = false
    var canNavigate: Bool { access == .ready && editors.isEmpty && !busy && !offline && !routesSuspended }
    func suspendRoutes() { routesSuspended = true }

    func nextRoute() -> SpaceRoute? {
        guard canNavigate, let route = pendingSpace else { return nil }
        pendingSpace = nil
        return route
    }
    private var erasing = false
    private var restoration: UUID?
    private var epoch = UUID()
    @ObservationIgnored var clearDevice: () -> Void = {}
    @ObservationIgnored var refreshDevice: () -> Void = {}

    init(repository: Repository) { self.repository = repository }

    func restore(revalidating: Bool = false) async {
        guard restoration == nil, !erasing else { return }
        let attempt = UUID()
        restoration = attempt
        defer { if restoration == attempt { restoration = nil } }
        let current = epoch
        do {
            let protected = try await client.vault.protected()
            guard current == epoch else { return }
            biometric = protected
            let data = try await repository.attach()
            guard current == epoch else { return }
            if let activeScope, activeScope != data.value.scope {
                epoch = UUID()
                pendingSpace = nil
                pendingInvite = nil
                sessionID = UUID()
                clearDevice()
            }
            activeScope = data.value.scope
            if data.value.messagingEnabled != true { draft.reset() }
            workspace = data.value
            offline = data.saved != nil
            let active = epoch
            syncAvailable = await repository.cache.binding(data.value.scope) != nil
            await refreshQueue()
            guard active == epoch else { return }
            routesSuspended = false
            access = AccessState.restored(protected: false, valid: true, paired: data.value.membership.couple != nil)
            if issuedInvite?.scope != soleOwner { issuedInvite = nil }
            if !revalidating || current != epoch {
                revision += 1
                if !offline && access == .ready { refreshDevice() }
            }
            if !offline && !queued.isEmpty { await synchronize() }
        } catch is CancellationError {
            return
        } catch {
            guard current == epoch else { return }
            if error as? Failure == .stageAccess {
                requireStageAccess()
            } else if error as? Failure == .unauthorized || error as? Failure == .blocked {
                await forget(keepLink: workspace == nil)
            } else if error as? Failure == .locked {
                access = .locked
            } else {
                offline = error as? Failure == .offline
                if workspace == nil || access == .locked || offline { access = .unavailable }
                else if error as? Failure == .invalid {
                    notice = "Не удалось обновить данные аккаунта. Проверьте подключение и повторите обновление."
                } else { notice = Failure.message(error) }
            }
        }
    }

    func handle(_ error: Error) async {
        if error is CancellationError { return }
        switch error as? Failure {
        case .stageAccess:
            requireStageAccess()
        case .unauthorized:
            await forget()
            notice = Failure.message(error)
        case .blocked:
            if access == .ready {
                // A denied request must never fall back to yesterday's membership.
                await repository.invalidate()
                await repository.cache.clear(discardPending:false)
                clearDevice()
                await restore(revalidating: true)
            }
        case .uncertain:
            await repository.invalidate()
            revision += 1
        case .locked: access = .locked
        case .offline: offline = true
        case .conflict:
            await repository.invalidate()
            revision += 1
        default: break
        }
    }

    func perform(_ action: () async throws -> Void) async {
        do { try await action() }
        catch is CancellationError { return }
        catch { await handle(error); notice = Failure.message(error) }
    }

    // A picker can run for minutes. Keep ordinary edits available and refresh once per attempt.
    func photoAttempt(_ action: () async throws -> Void) async throws {
        guard !readOnly else { throw Failure.offline }
        let current = epoch
        let invalidate = !syncAvailable
        do {
            try await action()
        } catch {
            guard current == epoch else { throw CancellationError() }
            await handle(error)
            if current == epoch { revision += 1 }
            throw error
        }
        guard current == epoch else { throw CancellationError() }
        if invalidate { await repository.invalidate() }
        guard current == epoch else { throw CancellationError() }
        revision += 1
        if !offline { refreshDevice() }
    }

    func mutation(invalidate: Bool = true, inboxOnly: Bool = false, allowQueue: Bool = false, _ action: () async throws -> Void) async throws {
        guard !busy else { throw Failure.busy }
        guard !offline || (allowQueue && syncAvailable) else { throw Failure.offline }
        let current = epoch
        busy = true
        defer { busy = false }
        do {
            try await action()
            guard epoch == current else { throw CancellationError() }
            if invalidate { await repository.invalidate() }
            guard epoch == current else { throw CancellationError() }
            successes += 1
            if inboxOnly {
                noticeRevision += 1
            } else {
                revision += 1
                if !offline { refreshDevice() }
            }
        } catch {
            guard epoch == current else { throw CancellationError() }
            await handle(error)
            throw error
        }
    }

    func transferPhoto(_ id: String, from: String, to: String) async throws {
        guard from != to else { return }
        let current = epoch
        try await mutation(invalidate:false) {
            try await repository.change(.photos,.patch,fields:["action":"album-link","id":.s(id),"albumId":.s(to),"operation":"add"])
            guard epoch == current else { throw CancellationError() }
            do {
                try Task.checkCancellation()
                try await repository.change(.photos,.patch,fields:["action":"album-link","id":.s(id),"albumId":.s(from),"operation":"remove"])
            } catch {
                guard epoch == current else { throw CancellationError() }
                await handle(error)
                guard epoch == current else { throw CancellationError() }
                revision += 1
                if let fresh = try? await repository.photo(id:id), let albums = fresh.albumIds {
                    if albums.contains(to) && !albums.contains(from) { return }
                    if albums.contains(to) && albums.contains(from) {
                        throw Failure.input("Фото есть в обоих альбомах. Проверьте связь с прежним.")
                    }
                }
                throw Failure.input("Фото добавлено в новый альбом. Проверьте, осталась ли связь с прежним.")
            }
        }
    }

    func createSpace(name: String) async throws {
        guard access == .setup, let creator = workspace?.user.id else { throw Failure.blocked }
        var result: CreatedSpace?
        try await mutation {
            result = try await client.write(.create, body: ["name": Value.s(name)], as: CreatedSpace.self)
        }
        pendingInvite = nil
        await restore()
        guard let scope = soleOwner, scope.user == creator, let id = result?.couple?.id,
              scope.pair == id, let invite = result?.invite else { return }
        issuedInvite = (scope, invite, nil)
    }

    func invitationStatus() async throws -> ActiveInvite {
        guard !offline else { throw Failure.offline }
        guard let owner = soleOwner else { throw Failure.unavailable }
        let version = epoch
        let status: ActiveInvite = try await repository.get(.invite)
        guard version == epoch, owner == soleOwner, !Task.isCancelled else { throw CancellationError() }
        // A replacement on the web can keep the status active with a new expiry.
        if !status.active || (issuedInvite?.expiresAt != nil && issuedInvite?.expiresAt != status.expiresAt) {
            issuedInvite = nil
        } else if let expiresAt = status.expiresAt, issuedInvite?.expiresAt == nil {
            issuedInvite?.expiresAt = expiresAt
        }
        return status
    }

    func createInvitation() async throws {
        guard let owner = soleOwner else { throw Failure.blocked }
        var invite: Invite?
        try await mutation {
            invite = try await client.write(.invite, body: Fields(), as: Invite.self)
        }
        if let invite, owner == soleOwner { issuedInvite = (owner, invite, nil) }
    }

    func change(_ resource: Resource, _ method: Method = .post, _ fields: Fields = [:],
                query: [String: String] = [:]) async throws {
        let supported = resource.supportsSync && fields["kind"] != "memory" &&
            query["kind"] != "memory" && fields["action"] != "clear-shopping-completed"
        try await mutation(invalidate: false, inboxOnly: resource == .notices, allowQueue:supported) {
            if supported && syncAvailable {
                try await submit(path:PendingWrite.route(resource.path,query),method:method,body:fields)
                return
            }
            if resource == .invite && method == .delete { issuedInvite = nil }
            try await repository.change(resource, method, fields: fields, query: query)
        }
    }

    func remove(_ resource: Resource, id: String, extra: [String: String] = [:]) async throws {
        try await change(resource, .delete, query: extra.merging(["id": id]) { _, id in id })
    }

    func saveProfile(_ fields: Fields) async throws {
        let version = epoch
        NativeTrace.record(.saveStart, revision: revision)
        do {
            try await change(.profile, .patch, fields)
            guard version == epoch else { throw CancellationError() }
            await restore(revalidating: true)
            guard version == epoch, access == .ready else { throw CancellationError() }
            NativeTrace.record(.saveEnd, revision: revision)
        } catch {
            NativeTrace.record(.saveFailed, revision: revision)
            throw error
        }
    }


    func signIn(email: String, password: String) async throws {
        guard !erasing else { throw Failure.busy }
        _ = try await client.write(.login, body: Login(email: email, password: password), as: Acknowledged.self)
        // The cookie is now stored. Resume the attachment on foreground if
        // the app is suspended while loading the profile or membership.
        access = .starting
        await restore()
    }

    func receive(_ link: Incoming) {
        switch link {
        case .space(let route): pendingSpace = route
        case .setup: break
        case .friend(let key): contactCode = key; showContacts = true
        case .join(let key): pendingInvite = key
        case .reset, .verify: pendingLink = link
        }
    }

    // Never let an already visible screen bypass the offline read limit.
    func guardOfflineAccess() async {
        let version = epoch
        while offline && access == .ready && version == epoch && !Task.isCancelled {
            let time = await repository.cache.remaining()
            guard version == epoch, offline, access == .ready, !Task.isCancelled else { return }
            if time <= 0 {
                access = .unavailable
                workspace = nil
                pendingSpace = nil
                sessionID = UUID()
                epoch = UUID()
                clearDevice()
                await repository.clear(discardPending:false)
                return
            }
            do { try await Task.sleep(nanoseconds:UInt64(min(time,60) * 1_000_000_000)) }
            catch { return }
        }
    }

    func background() async {
        suspendRoutes()
        restoration = nil
        epoch = UUID()
        await client.vault.lock()
        await repository.suspend()
        if biometric {
            access = .locked
            workspace = nil
        }
    }

    func unlock() async throws {
        try await client.vault.unlock()
        await restore()
    }

    func toggleProtection() async throws {
        try await client.vault.protect(!biometric)
        biometric = try await client.vault.protected()
    }

    func logout() async throws {
        guard galleryUpload == nil else { throw Failure.input("Сначала завершите загрузку фотографий или отмените оставшиеся снимки.") }
        guard queued.isEmpty else { throw Failure.input("Сначала отправьте или отмените отложенные изменения.") }
        guard !busy else { throw Failure.busy }
        busy = true
        defer { busy = false }
        await client.cancel()
        do {
            _ = try await client.raw(Resource.logout.path, method: .post)
        } catch Failure.unauthorized {
            // An already invalidated session can be discarded locally.
        }
        await forget()
    }

    func forgetPreviousWorkspace() async {
        pendingSpace = nil
        epoch = UUID()
        workspace = nil
        access = .starting
        sessionID = UUID()
        biometric = false
        clearDevice()
        await repository.clear()
    }

    func forget(keepLink: Bool = false) async {
        guard !erasing else { return }
        erasing = true
        defer { erasing = false }
        restoration = nil
        epoch = UUID()
        access = .starting
        workspace = nil
        sessionID = UUID()
        offline = false
        biometric = false
        notice = nil
        if !keepLink { showContacts = false; contactCode = nil; pendingLink = nil; pendingSpace = nil; pendingInvite = nil }
        clearDevice()
        await repository.clear()
        do {
            try await client.vault.clear()
            access = .signedOut
        }
        catch { access = .locked; notice = "Не удалось удалить локальный вход." }
    }

    var safetyPartner: Member? {
        guard !userID.isEmpty, membership.members.count == 2 else { return nil }
        return membership.members.first { $0.id != userID }
    }

    func leave(blocking partnerID: String? = nil) async throws {
        let solo = membership.solo
        pendingSpace = nil; pendingInvite = nil
        if let partnerID {
            guard safetyPartner?.id == partnerID else { throw Failure.conflict }
            try await change(.blockPartner, .post, ["partnerId":.s(partnerID), "confirm":.flag(true)])
        } else {
            try await change(.leave, .post, ["confirmSoloSpaceDeletion": .flag(solo)])
        }
        clearDevice()
        await repository.clear()
        workspace = nil
        sessionID = UUID()
        access = .setup
        await restore()
    }
}

extension Store {
    private func refreshQueue() async {
        guard let scope = workspace?.scope else { return }
        let current = epoch
        do {
            let entries = try await repository.cache.pending(scope)
            guard current == epoch else { return }
            queued = entries
            if entries.isEmpty { syncIssue = nil }
        } catch { if current == epoch { syncIssue = Failure.message(error) } }
    }

    func submit(path:String, method:Method, body:Fields, key:UUID = UUID(),
                uploads:[(String,MediaFile)] = [], refreshAfterSync:Bool = true) async throws {
        guard access == .ready || (access == .setup && Social.includes(path)), let scope = workspace?.scope, syncAvailable else { throw Failure.offline }
        let current = epoch
        _ = try await repository.cache.enqueue(scope,path:path,method:method,body:body,key:key,uploads:uploads)
        guard current == epoch else { throw CancellationError() }
        await refreshQueue()
        if !offline && syncIssue == nil { await synchronize(refresh:refreshAfterSync) }
    }

    func synchronize(refresh:Bool = true) async {
        guard access == .ready || access == .setup, !offline, !sendingQueue, !queued.isEmpty,
              let scope = workspace?.scope, !routesSuspended else { return }
        let current = epoch
        sendingQueue = true
        syncIssue = nil
        defer { sendingQueue = false }
        do {
            try await repository.synchronize(scope)
        } catch is CancellationError {
            // The durable head stays in place if confirmation was interrupted.
        } catch {
            guard current == epoch else { return }
            switch error as? Failure {
            case .offline: offline = true
            case .unauthorized, .locked: await handle(error)
            case .conflict: syncIssue = "Запись или состав пары изменились. Проверьте данные перед повтором."
            case .uncertain, .busy, .rateLimit, .http(500...599): break
            default: syncIssue = Failure.message(error)
            }
        }
        guard current == epoch else { return }
        let count = queued.count
        await refreshQueue()
        if refresh && current == epoch && queued.count < count && !busy {
            revision += 1
            refreshDevice()
        }
    }

    func monitorQueue() async {
        guard environment == .production else { return }
        while !Task.isCancelled {
            do { try await Task.sleep(nanoseconds:15_000_000_000) } catch { return }
            guard !busy, !sendingQueue, !routesSuspended else { continue }
            if offline && (access == .ready || access == .setup || access == .unavailable) { await restore() }
            else if syncIssue == nil { await synchronize() }
        }
    }

    func discardPending(_ item:PendingWrite) async throws {
        guard let scope = workspace?.scope, !busy, !sendingQueue else { throw Failure.busy }
        try await repository.cache.discard(item,scope:scope)
        syncIssue = nil
        await refreshQueue()
        revision += 1
        await synchronize()
    }

    func uploadDocument(_ file:MediaFile, booking:String) async throws {
        try file.validate(attachment:true)
        try await mutation(invalidate:false,allowQueue:true) {
            if syncAvailable {
                let route = PendingWrite.route(PendingWrite.documents,["bookingId":booking])
                try await submit(path:route,method:.post,body:[:],uploads:[("TWO." + file.suffix,file)])
            } else { try await client.attachment(file,booking:booking) }
        }
    }

    func removeDocument(_ id:String, booking:String) async throws {
        try await mutation(invalidate:false,allowQueue:true) {
            if syncAvailable {
                let route = PendingWrite.route(PendingWrite.documents,["bookingId":booking,"id":id])
                try await submit(path:route,method:.delete,body:[:])
            } else { _ = try await client.raw(PendingWrite.documents + "/" + id,method:.delete) }
        }
    }
}
