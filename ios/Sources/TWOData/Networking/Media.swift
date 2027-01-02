import Foundation
import Observation
#if canImport(ImageIO)
import ImageIO
#endif
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct MediaFile: Identifiable {
    var id = UUID()
    let bytes: Data
    let type: String

    static let images = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]
    static func portrait(_ path: String?, user: String, version: String?) -> String? {
        guard let path, let version, UUID(uuidString:user) != nil,
              path == "/api/profile/avatar" || path == "/api/profile/avatar?userId="+user,
              version.range(of:"^[0-9a-f]{24}$",options:.regularExpression) != nil else { return path }
        return "/api/profile/avatar?userId="+user+"&v="+version
    }

    static func photoCacheName(_ path:String, scope:Scope) -> String? {
        if path.hasPrefix("/api/vehicles/files?id="),
           let id=UUID(uuidString:String(path.dropFirst("/api/vehicles/files?id=".count))) {
            return id.uuidString+".vehicle"
        }
        if path.hasPrefix("/api/circles?image=") {
            let value = path.dropFirst("/api/circles?image=".count)
            guard let id = UUID(uuidString:String(value.prefix(36))) else { return nil }
            let suffix = value.dropFirst(36)
            guard suffix.isEmpty || suffix == "&full=1" else { return nil }
            return id.uuidString + (suffix.isEmpty ? ".guest-preview" : ".guest")
        }
        let docs = PendingWrite.documents + "/"
        if path.hasPrefix(docs), let id = UUID(uuidString:String(path.dropFirst(docs.count))) {
            return id.uuidString + ".document"
        }
        let prefix="/api/couples/photos/"
        if path.hasPrefix(prefix), let id=UUID(uuidString:String(path.dropFirst(prefix.count).prefix(36))) {
            let suffix=path.dropFirst(prefix.count+36)
            guard suffix.isEmpty || suffix == "?variant=thumbnail" else { return nil }
            return id.uuidString + (suffix.isEmpty ? ".photo" : ".preview")
        }
        guard let parts=URLComponents(string:path),let query=parts.queryItems,query.count==2,
              let user=query[0].value, let version=query[1].value,
              user == scope.user || scope.participants?.contains(user) == true,
              portrait("/api/profile/avatar",user:user,version:version) == path else { return nil }
        return user+"-"+version+".avatar"
    }
    var suffix: String { type == "application/pdf" ? "pdf" : String(type.dropFirst(6)) }

    func validate(attachment: Bool) throws {
        guard (Self.images.contains(type) || (attachment && type == "application/pdf")),
              !bytes.isEmpty, bytes.count <= (attachment ? 20 : 40) * 1024 * 1024 else { throw Failure.http(415) }
    }

    func multipart(fields: [String: String], boundary: String) throws -> Data {
        // CRLF is one Swift Character on Apple platforms. Check protocol bytes, not grapheme clusters.
        func validName(_ text: String) -> Bool {
            !text.isEmpty && text.utf8.allSatisfy {
                (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95
            }
        }
        guard validName(boundary), boundary.utf8.count <= 70,
              Self.images.contains(type) || type == "application/pdf" else { throw Failure.invalid }
        var result = Data()
        for (key, value) in fields.sorted(by: { $0.key < $1.key }) {
            guard validName(key), !value.utf8.contains(where: { $0 == 13 || $0 == 10 || $0 == 0 })
            else { throw Failure.invalid }
            result.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(key)\"\r\n\r\n\(value)\r\n".utf8))
        }
        result.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"TWO.\(suffix)\"\r\nContent-Type: \(type)\r\n\r\n".utf8))
        result.append(bytes)
        result.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return result
    }
}

// Store only positions in the picker and stable upload IDs, never a library
// of image bytes. Each attempt snapshots the remaining work in picker order.
struct GalleryUploadQueue {
    struct Item: Identifiable {
        let index: Int
        let id = UUID()
    }

    static let batchSize = 5
    private let items: [Item]
    private var saved = IndexSet()
    var total: Int { items.count }
    var completed: Int { saved.count }
    var remaining: Int { total - completed }
    var batchCount: Int { (total + Self.batchSize - 1) / Self.batchSize }

    func label(for item: Item) -> String {
        "Партия \(item.index / Self.batchSize + 1) из \(batchCount) · фото \(item.index + 1)"
    }

    func waiting(in pending: [PendingWrite]) -> Int {
        let keys = Set(pending.map(\.key))
        return saved.filter { keys.contains(items[$0].id.uuidString.lowercased()) }.count
    }

    init(count: Int = 0) {
        items = (0..<count).map { Item(index: $0) }
    }

    var batches: [ArraySlice<Item>] {
        stride(from: 0, to: total, by: Self.batchSize).compactMap { start in
            let group = items[start..<min(start + Self.batchSize, total)].filter { !saved.contains($0.index) }
            return group.isEmpty ? nil : group[...]
        }
    }

    mutating func confirm(_ item: Item) {
        guard items.indices.contains(item.index), items[item.index].id == item.id else { return }
        saved.insert(item.index)
    }

    // Keep the original positions and upload IDs even if a retry skips most of a batch.
    @MainActor
    func upload(to store: Store, fields: Fields, caption: String, takenAt: Date?,
                read: (Int) async throws -> MediaFile,
                progress: (Self, String) -> Void) async throws {
        guard remaining > 0 else { throw Failure.input("Выберите снимки для загрузки.") }
        guard let scope = store.workspace?.scope else { throw Failure.unauthorized }
        let session = store.sessionID
        let plan = batches
        var current = self
        var failures = [String]()
        func checkAccess() throws {
            try Task.checkCancellation()
            guard store.access == .ready, store.sessionID == session,
                  store.workspace?.scope == scope else { throw CancellationError() }
        }
        func send(_ file: MediaFile, _ item: Item) async throws {
            try checkAccess()
            if store.syncAvailable {
                try file.validate(attachment:false)
                var body = fields
                body["caption"] = .s(caption)
                body["takenAt"] = .optional(takenAt.map(Dates.instant))
                try await store.submit(path:Resource.photos.path,method:.post,body:body,key:item.id,
                                       uploads:[("TWO." + file.suffix,file)],refreshAfterSync:false)
                return
            }
            try await store.client.image(file, target: .gallery(fields), caption: caption,
                                         takenAt: takenAt, uploadID: item.id)
        }
        try await store.photoAttempt {
            batches: for batch in plan {
                for item in batch {
                    try checkAccess()
                    let label = self.label(for:item)
                    progress(current, label + " · подготовка")
                    do {
                        let file = try await read(item.index)
                        progress(current, label + " · отправка")
                        do {
                            try await send(file, item)
                        } catch let failure as Failure where failure == .invalid || failure == .uncertain ||
                                failure == .offline || [.http(502), .http(503), .http(504)].contains(failure) {
                            // Never replay a completion blindly. Ask for the same UUID.
                            // If already committed, TWO returns alreadyCompleted without a new upload.
                            try checkAccess()
                            progress(current, label + " · повторная проверка")
                            try await Task.sleep(nanoseconds: 500_000_000)
                            try await send(file, item)
                        }
                        current.confirm(item)
                        progress(current, label + " · сохранено")
                    } catch is CancellationError { throw CancellationError() }
                    catch {
                        try checkAccess()
                        let reason: String
                        let pause: Bool
                        switch error as? Failure {
                        case .unauthorized, .blocked, .stageAccess, .locked: throw error
                        case .rateLimit: reason = "Достигнут часовой лимит. Продолжите позже."; pause = true
                        case .invalid: reason = "Не удалось получить ссылку на загрузку. Нажмите «Продолжить»."; pause = true
                        case .uncertain: reason = "Сохранение не подтверждено. Нажмите «Продолжить» для проверки."; pause = true
                        case .offline, .busy, .http(502), .http(503), .http(504):
                            reason = Failure.message(error); pause = true
                        case .http(410): reason = "Срок ссылки истёк. Нажмите «Продолжить»."; pause = false
                        default: reason = Failure.message(error); pause = false
                        }
                        if failures.count < 3 || pause { failures.append("Фото \(item.index + 1) · " + reason) }
                        if pause { break batches }
                    }
                }
            }
        }
        guard current.remaining == 0 else {
            throw Failure.input(failures.joined(separator: "\n"))
        }
    }
}

// The selection belongs to the signed-in session, independently of the presenting sheet.
// The reader retains picker handles only. Each prepared file goes through the existing outbox.
@MainActor @Observable
final class GalleryTransfer {
    private(set) var queue: GalleryUploadQueue
    private(set) var status = ""
    private(set) var problem: String?
    private(set) var running = false
    private let fields: Fields
    private let caption: String
    private let takenAt: Date?
    private let read: @MainActor (Int) async throws -> MediaFile
    @ObservationIgnored private var task: Task<Void,Never>?

    init(queue: GalleryUploadQueue, fields: Fields, caption: String, takenAt: Date?,
         read: @escaping @MainActor (Int) async throws -> MediaFile) {
        self.queue = queue
        self.fields = fields
        self.caption = caption
        self.takenAt = takenAt
        self.read = read
    }

    func start(in store: Store) {
        guard store.galleryUpload === self, !running, queue.remaining > 0 else { return }
        running = true
        problem = nil
        status = "Готовим фотографии…"
        task = Task {
            defer {
                running = false
                task = nil
                status = ""
                // Cancellation during the final receipt cannot turn a finished selection into a retry.
                if queue.remaining == 0, store.galleryUpload === self {
                    problem = nil
                    store.galleryUpload = nil
                }
            }
            do {
                try Task.checkCancellation()
                guard store.galleryUpload === self else { return }
                let attempt = queue
                try await attempt.upload(to:store,fields:fields,caption:caption,takenAt:takenAt,read:read) {
                    self.queue = $0
                    self.status = $1
                }
            } catch is CancellationError {
                problem = "Отправка приостановлена. Осталось снимков · \(queue.remaining)"
            } catch {
                problem = Failure.message(error)
            }
        }
    }

    func stop() { task?.cancel() }
}

enum MediaTarget {
    case gallery(Fields), avatar, wish(String)
    var endpoint: Resource {
        switch self {
        case .gallery: return .photos
        case .avatar: return .avatar
        case .wish: return .wishImage
        }
    }
}

extension Client {
    static func storageURL(_ address: String, environment: ServiceEnvironment = .mock) throws -> URL {
        guard let url = URL(string: address), url.scheme == "https", url.host == "s3.twcstorage.ru",
              url.port == nil, url.user == nil, url.password == nil, url.fragment == nil,
              url.path.count > 1 else { throw Failure.blocked }
        if environment == .staging {
            let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath ?? ""
            let bucket = "/two-test-integration"
            guard path == bucket || path.hasPrefix(bucket + "/"),
                  !path.contains(".."), !path.contains("\\"), !path.contains("%") else { throw Failure.blocked }
        }
        return url
    }

    @discardableResult
    func image(_ file: MediaFile, target: MediaTarget, caption: String = "", takenAt: Date? = nil,
               uploadID: UUID? = nil, pending: PendingWrite? = nil) async throws -> String? {
        try Task.checkCancellation()
        try file.validate(attachment: false)
        #if TWO_MOCK || SWIFT_PACKAGE
        if let mock = transport as? MockServer {
            try await mock.insert(file, target: target, caption: caption, date: takenAt)
            return nil
        }
        #endif
        var common = Fields()
        if case .wish(let item) = target { common["itemId"] = .s(item) }
        var start = common
        start["action"] = "upload"
        start["contentType"] = .s(file.type)
        if case .gallery(let metadata) = target {
            start.merge(metadata) { current, _ in current }
            // An unconfirmed completion may already be committed. A retry of
            // this same selection must ask for the same ticket.
            start["id"] = .s((uploadID ?? UUID()).uuidString.lowercased())
        }
        let endpoint = target.endpoint
        guard let sessionBefore = try await session() else { throw Failure.unauthorized }
        let ticket:UploadTicket
        do {
            ticket = try await write(endpoint, body: start, as: UploadTicket.self, pending:pending)
        } catch Failure.invalid {
            if case .gallery = target, uploadID != nil { throw Failure.invalid }
            throw Failure.input("Не удалось получить ссылку для отправки фото. Повторите загрузку.")
        }
        if case .gallery = target, ticket.id != start["id"]?.text { throw Failure.invalid }
        if ticket.alreadyCompleted == true { return ticket.version }
        common["id"] = .s(ticket.id)
        do {
            try Task.checkCancellation()
            guard let address = ticket.url, let fields = ticket.fields else { throw Failure.invalid }
            let url = try Self.storageURL(address, environment:environment)
            if environment == .staging, let bucket = fields["bucket"], bucket != "two-test-integration" {
                throw Failure.blocked
            }
            let boundary = UUID().uuidString
            var upload = URLRequest(url: url, timeoutInterval: 150)
            upload.httpMethod = "POST"
            upload.httpBody = try file.multipart(fields: fields, boundary: boundary)
            upload.setValue("multipart/form-data; boundary=" + boundary, forHTTPHeaderField: "Content-Type")
            if let limit = ticket.maxBytes, file.bytes.count > limit { throw Failure.http(413) }
            guard try await session() == sessionBefore else { throw CancellationError() }
            let response = try await send(upload, retry: false, fileFields: fields)
            if [401,403].contains(response.status) { throw Failure.input("Ссылка на загрузку отклонена. Получите новую повторной отправкой.") }
            guard (200..<300).contains(response.status) else { throw Failure.http(response.status) }
            try Task.checkCancellation()
        } catch {
            // The caller may have cancelled its own task. Cleanup has its own cancellation state.
            let payload = common.merging(["action":Value.s("cancel")]) { _,new in new }
            await Task {
                guard (try? await self.session()) == sessionBefore else { return }
                _ = try? await self.write(endpoint, body:payload, as:Acknowledged.self,pending:pending)
            }.value
            if error as? Failure == .invalid {
                throw Failure.input("Хранилище не подтвердило передачу файла. Повторите загрузку.")
            }
            throw error
        }
        guard try await session() == sessionBefore else { throw CancellationError() }
        var finish = common
        finish["action"] = "complete"
        if case .gallery = target {
            finish["caption"] = .s(caption)
            finish["takenAt"] = .optional(takenAt.map(Dates.instant))
        }
        do {
            if case .gallery = target {
                struct Receipt: Decodable { let success: Bool; let id: String; var version:String? }
                let receipt = try await write(endpoint, body: finish, as: Receipt.self, pending:pending)
                guard receipt.success, receipt.id == ticket.id else { throw Failure.uncertain }
                return receipt.version
            } else {
                _ = try await write(endpoint, body: finish, as: Acknowledged.self)
                return nil
            }
        } catch {
            // Complete may already have committed. Never cancel it or retry with a new UUID.
            if error is CancellationError { throw Failure.uncertain }
            switch error as? Failure {
            case .offline, .invalid: throw Failure.uncertain
            case .http(let code) where code >= 500: throw Failure.uncertain
            default: throw error
            }
        }
    }

    static func isMediaPath(_ path: String) -> Bool {
        path.range(of: #"^/api/(couples/(photos|trips/attachments)/[a-fA-F0-9-]{36}|profile/(avatar|wishlist/image))$"#,
                   options: .regularExpression) != nil
    }

    func media(_ path: String) async throws -> MediaFile {
        guard let c = URLComponents(string: path), c.host == nil, c.scheme == nil, c.fragment == nil,
              Self.isMediaPath(c.path) || (c.path == "/api/vehicles/files" && c.queryItems?.count == 1 &&
                c.queryItems?.first?.name == "id" && UUID(uuidString:c.queryItems?.first?.value ?? "") != nil)
              else { throw Failure.blocked }
        var query = [String: String]()
        for item in c.queryItems ?? [] {
            guard ["variant", "userId", "itemId", "download"].contains(item.name) ||
                    (c.path == "/api/profile/avatar" && item.name == "v") ||
                    (c.path == "/api/vehicles/files" && item.name == "id") else { throw Failure.invalid }
            guard query[item.name] == nil, let value = item.value else { throw Failure.invalid }
            query[item.name] = value
        }
        let previous = try await session()
        var response = try await raw(c.path, query: query)
        if response.status == 302, let location = response.location {
            let url = try Self.storageURL(location, environment:environment)
            response = try await send(URLRequest(url: url, timeoutInterval: 45), retry: true, fileFields: [:])
            if [401,403].contains(response.status) {
                throw Failure.input("Ссылка на файл больше не действует. Обновите снимок или документ.")
            }
        }
        guard response.status == 200, try await session() == previous else { throw Failure.invalid }
        let file = MediaFile(bytes: response.data, type: response.type)
        try file.validate(attachment: c.path.contains("attachments"))
        return file
    }

    @discardableResult
    func attachment(_ file: MediaFile, booking: String, pending: PendingWrite? = nil) async throws -> Reply {
        try file.validate(attachment: true)
        guard UUID(uuidString: booking) != nil else { throw Failure.invalid }
        let boundary = UUID().uuidString
        return try await raw("/api/couples/trips/bookings/\(booking)/attachments", method: .post,
                          body: file.multipart(fields: [:], boundary: boundary),
                          type: "multipart/form-data; boundary=" + boundary,sync:pending?.space,operation:pending?.key)
    }
}

// ImageIO itself is synchronous. Reject work both before invoking the codec
// and after it returns, before a stale raster can be retained by the view.
enum ImageDecode {
    static func checked<T>(_ operation: () throws -> T) throws -> T {
        try Task.checkCancellation()
        let result = try operation()
        try Task.checkCancellation()
        return result
    }

    #if canImport(ImageIO)
    static func raster(_ data: Data, limit: Int) async throws -> CGImage {
        try checked {
            guard limit > 0, let source = CGImageSourceCreateWithData(data as CFData, nil) else { throw Failure.invalid }
            let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
                kCGImageSourceCreateThumbnailWithTransform:true, kCGImageSourceThumbnailMaxPixelSize:limit,
                kCGImageSourceShouldCacheImmediately:true]
            guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
            else { throw Failure.invalid }
            return image
        }
    }
    #endif
}
