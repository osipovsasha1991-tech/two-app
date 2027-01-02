import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

enum Failure: Error, Equatable, LocalizedError {
    case offline, unauthorized, blocked, invalid, unavailable, conflict, rateLimit, missing, busy, locked, verification
    case http(Int), input(String), uncertain, stageAccess

    var errorDescription: String? {
        switch self {
        case .stageAccess: return "Проверьте доступ Basic к тестовому стенду."
        case .uncertain: return "Сервер не подтвердил завершение. Проверьте результат перед новой загрузкой."
        case .offline: return "Проверьте интернет и повторите попытку."
        case .unauthorized: return "Сеанс завершён. Войдите снова."
        case .blocked: return "Нет доступа к этому действию."
        case .invalid: return "Не удалось прочитать ответ TWO."
        case .unavailable: return "Функция пока недоступна в этой сборке."
        case .conflict: return "Данные изменились. Обновите экран перед повтором."
        case .rateLimit: return "Слишком много попыток. Попробуйте позже."
        case .missing: return "Запись не найдена или больше недоступна."
        case .busy: return "Дождитесь завершения предыдущего действия."
        case .locked: return "Сначала разблокируйте TWO."
        case .verification: return "Подтвердите адрес электронной почты."
        case .http(413), .http(415): return "Проверьте размер и формат файла."
        case .http(400), .http(422): return "Проверьте введённые данные."
        case .http: return "Сервер TWO временно недоступен."
        case .input(let message): return message
        }
    }

    static func message(_ error: Error) -> String {
        (error as? Failure)?.errorDescription ?? "Не получилось. Попробуйте ещё раз."
    }

    static func status(_ status: Int) -> Failure {
        switch status {
        case 401: return .unauthorized
        case 403: return .blocked
        case 404: return .missing
        case 409: return .conflict
        case 429: return .rateLimit
        default: return .http(status)
        }
    }
}

enum Method: String { case get = "GET", post = "POST", patch = "PATCH", delete = "DELETE", put = "PUT" }

enum Resource: String, CaseIterable {
    case me = "auth/me", check = "auth/check-email", login = "auth/login", register = "auth/register"
    case verify = "auth/verify-email", resend = "auth/resend-verification", forgot = "auth/forgot-password"
    case reset = "auth/reset-password", change = "auth/change-password", logout = "auth/logout"
    case report = "safety/report", blockPartner = "safety/block"
    case deletion = "auth/delete-account"
    case mine = "couples/mine", create = "couples/create", join = "couples/join"
    case invite = "couples/invite", leave = "couples/leave", dates = "couples/milestones"
    case home = "home/summary", events = "calendar/events", photos = "couples/photos", albums = "couples/albums"
    case entries = "couples/entries", shopping = "couples/shopping-lists", tasks = "couples/task-lists"
    case trips = "couples/trips", tripItems = "couples/trips/items", finance = "couples/finance"
    case profile, avatar = "profile/avatar", preferences = "profile/preferences"
    case wishes = "profile/wishlist", wishImage = "profile/wishlist/image", surprises = "profile/wishlist/surprises"
    case notices = "notifications"

    var path: String { "/api/" + rawValue }
    var anonymous: Bool { [.check, .login, .register, .verify, .resend, .forgot, .reset].contains(self) }
}

// Match security-core.mjs (JavaScript length counts UTF-16 code units).
enum AccountInput {
    enum EmailStep: Equatable, Sendable { case login(String), signup(String) }
    static func validEmail(_ value: String) -> Bool {
        guard value.utf8.count <= 254,
              let at = value.firstIndex(of: "@"), value[..<at].utf8.count <= 64,
              value.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
              !value.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) else { return false }
        return value.range(of: #"^[^@]+@[^@.]+(?:\.[^@.]+)+$"#, options: .regularExpression) != nil
    }
    static func validPassword(_ value: String) -> Bool {
        value.utf16.count >= 6 && value.utf8.count <= 72
    }
}

struct Reply: Sendable {
    var status: Int
    var data: Data
    var type = "application/json"
    var cookie: String?
    var location: String?
    var basic = false
    var stageRealm = false
}

protocol Transport: Actor {
    func execute(_ request: URLRequest) async throws -> Reply
    func cancel() async
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

actor HTTPS: Transport {
    private static func make() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 25
        config.timeoutIntervalForResource = 180
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }

    private var session = HTTPS.make()

    func cancel() {
        session.invalidateAndCancel()
        session = Self.make()
    }

    func execute(_ request: URLRequest) async throws -> Reply {
        guard request.url?.scheme == "https", request.url?.host != ServiceEnvironment.mock.host else { throw Failure.blocked }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, http.url == request.url else { throw Failure.invalid }
        return Reply(status: http.statusCode, data: data, type: http.mimeType ?? "",
                     cookie: http.value(forHTTPHeaderField: "Set-Cookie"),
                     location: http.value(forHTTPHeaderField: "Location"),
                     basic: http.value(forHTTPHeaderField: "WWW-Authenticate")?.lowercased().hasPrefix("basic") == true,
                     stageRealm: http.value(forHTTPHeaderField:"WWW-Authenticate")?.lowercased()
                        .components(separatedBy:",").first == "basic realm=\"two staging\"")
    }
}

// An explicit operator assertion is required because /api/health is also
// available in production and does not attest a release or database isolation.
struct StagePermit: Sendable {
    let run: UUID
    let backend: String
    let pwa: String

    init(origin: String, run: String, backend: String, pwa: String, isolation: String) throws {
        func revision(_ value: String) -> Bool {
            value.utf8.count == 40 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
                && Set(value).count > 1
        }
        guard origin == "https://stage.only-two.ru", origin == ServiceEnvironment.staging.origin,
              let id = UUID(uuidString: run), id.uuidString.lowercased() == run,
              revision(backend), revision(pwa), isolation == "approved-isolated-db-bucket-mail:\(run)" else {
            throw Failure.blocked
        }
        self.run = id
        self.backend = backend
        self.pwa = pwa
    }

    static func allows(_ url: URL) -> Bool {
        url.scheme == "https" && url.host == ServiceEnvironment.staging.host &&
        url.port == nil && url.user == nil && url.password == nil && url.fragment == nil
    }

    static func local(_ values: [String:String]) throws -> Self {
        try Self(origin: values["TWO_STAGE_ORIGIN"] ?? "", run: values["TWO_STAGE_RUN"] ?? "",
                 backend: values["TWO_STAGE_BACKEND_SHA"] ?? "", pwa: values["TWO_STAGE_PWA_SHA"] ?? "",
                 isolation: values["TWO_STAGE_APPROVAL"] ?? "")
    }
}

#if TWO_STAGING || SWIFT_PACKAGE
// Xcode can supply the existing metadata. A launch from the Home Screen has
// none. Never treat a partial or invalid environment as a device launch.
struct StageLaunch: Sendable {
    enum Start: Sendable {
        case device, blocked, configured(StageLaunch)
    }

    static let betaScope = ".beta.v2"
    let permit: StagePermit
    let slot: String
    var scope: String { "." + permit.run.uuidString + "." + slot }

    private init(_ permit: StagePermit, slot: String) throws {
        guard slot == "A" || slot == "B" else { throw Failure.blocked }
        self.permit = permit
        self.slot = slot
    }

    static func start(_ values: [String: String]) -> Start {
        guard values.keys.contains(where: { $0.hasPrefix("TWO_STAGE_") }) else { return .device }
        guard let slot = values["TWO_STAGE_SLOT"],
              let launch = try? Self(StagePermit.local(values), slot: slot) else { return .blocked }
        return .configured(launch)
    }
}

// The beta marker selects the server's iOS policy. It is not a credential.
// The session remains a host-only cookie in the separate beta vault.
actor BetaTransport: Transport {
    private let transport: any Transport
    init(transport: any Transport) { self.transport = transport }
    func cancel() async { await transport.cancel() }

    func execute(_ request: URLRequest) async throws -> Reply {
        guard let url = request.url, StagePermit.allows(url),
              url.absoluteString.hasPrefix(ServiceEnvironment.staging.origin + "/api/"),
              let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath,
              path.range(of: #"^/api/[a-zA-Z0-9-]+(?:/[a-zA-Z0-9-]+)*$"#, options: .regularExpression) != nil,
              !path.hasPrefix("/api/internal/"),
              ![Resource.check.path, Resource.deletion.path, Resource.leave.path].contains(path),
              request.value(forHTTPHeaderField: "Origin") == ServiceEnvironment.staging.origin
        else { throw Failure.blocked }
        var api = request
        api.setValue(nil, forHTTPHeaderField: "Authorization")
        api.setValue(nil, forHTTPHeaderField: "Proxy-Authorization")
        api.setValue("1", forHTTPHeaderField: "X-TWO-Beta")
        let reply = try await transport.execute(api)
        // A proxy challenge is not an expired TWO session. Keep the cookie for a retry.
        if reply.basic { throw Failure.unavailable }
        if (300..<400).contains(reply.status) || reply.location != nil {
            // The media API returns a signed ticket in Location. HTTPS never follows
            // redirects. Client.media validates the ticket and builds a new GET.
            guard reply.status == 302, api.httpMethod == "GET", let location = reply.location,
                  api.value(forHTTPHeaderField: "Cookie") != nil,
                  Client.isMediaPath(path), Self.isSignedDownload(location)
            else { throw Failure.blocked }
        }
        return reply
    }

    private static func isSignedDownload(_ address: String) -> Bool {
        guard let url = try? Client.storageURL(address, environment: .staging),
              url.path.hasPrefix("/two-test-integration/"),
              let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        else { return false }
        let signatures = query.filter { $0.name == "X-Amz-Signature" }
        return signatures.count == 1 && validSignature(signatures.first?.value)
            && query.contains { $0.name == "X-Amz-Algorithm" && $0.value == "AWS4-HMAC-SHA256" }
    }

    private static func validSignature(_ value: String?) -> Bool {
        value?.range(of: #"^[0-9a-f]{64}$"#, options: .regularExpression) != nil
    }

    // S3 receives only a signed request for a test object, never API headers.
    func file(_ request: URLRequest, fields: [String: String]) async throws -> Reply {
        guard let url = request.url else { throw Failure.blocked }
        _ = try Client.storageURL(url.absoluteString, environment: .staging)
        var file = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData,
                              timeoutInterval: request.timeoutInterval)
        switch request.httpMethod {
        case "GET":
            guard fields.isEmpty, Self.isSignedDownload(url.absoluteString) else { throw Failure.blocked }
        case "POST":
            guard ["/two-test-integration", "/two-test-integration/"].contains(url.path), url.query == nil,
                  fields["bucket"] == "two-test-integration",
                  fields["X-Amz-Algorithm"] == "AWS4-HMAC-SHA256",
                  Self.validSignature(fields["X-Amz-Signature"]),
                  fields["Policy"]?.isEmpty == false, fields["key"]?.isEmpty == false,
                  let type = request.value(forHTTPHeaderField: "Content-Type"),
                  type.hasPrefix("multipart/form-data; boundary="), let body = request.httpBody
            else { throw Failure.blocked }
            file.httpMethod = "POST"
            file.setValue(type, forHTTPHeaderField: "Content-Type")
            file.httpBody = body
        default: throw Failure.blocked
        }
        let reply = try await transport.execute(file)
        guard !(300..<400).contains(reply.status) else { throw Failure.blocked }
        return reply
    }
}
#endif

// One gate per user, with a separate ephemeral transport. Never forwards API
// headers to storage and never follows an HTTP redirect during preflight.
actor StageTransport: Transport {
    private let permit: StagePermit?
    private let transport: any Transport
    private var basic: String?
    private var checked = false
    private var generation = UUID()

    init(permit: StagePermit?, transport: any Transport) {
        self.permit = permit
        self.transport = transport
    }

    func cancel() async {
        generation = UUID()
        checked = false
        await transport.cancel()
    }

    private func authorize(_ request: URLRequest) -> URLRequest {
        var scoped = request
        if let basic { scoped.setValue("Basic " + basic, forHTTPHeaderField:"Authorization") }
        return scoped
    }

    func checkBasic(name: String, password: String) async throws {
        generation = UUID()
        let current = generation
        checked = false
        basic = nil
        guard !name.isEmpty, !password.isEmpty, !name.contains(":"),
              !name.contains(where: \.isNewline), !password.contains(where: \.isNewline) else { throw Failure.blocked }
        basic = Data((name + ":" + password).utf8).base64EncodedString()
        do { try await check() }
        catch {
            if current == generation { basic = nil }
            throw error
        }
    }

    private func check() async throws {
        guard permit != nil else { throw Failure.blocked }
        let current = generation
        func probe(_ path: String, authenticated: Bool = false) async throws -> Reply {
            try Task.checkCancellation()
            guard current == generation else { throw CancellationError() }
            let request = try Client.request(origin:.staging,path:path,query:[:],method:.get,
                                             body:nil,type:nil,credentials:nil)
            let reply = try await transport.execute(authenticated ? authorize(request) : request)
            try Task.checkCancellation()
            guard current == generation else { throw CancellationError() }
            guard reply.location == nil, reply.cookie == nil else { throw Failure.unavailable }
            return reply
        }
        // Health is deliberately public. Check the proxy without credentials first.
        let health = try await probe("/api/health")
        guard health.status == 204, health.data.isEmpty, !health.basic else { throw Failure.unavailable }
        let barrier = try await probe(Resource.me.path)
        guard barrier.status == 401, barrier.basic, barrier.stageRealm, basic != nil else { throw Failure.blocked }
        // No app cookie is sent here. A successful proxy login must reach the anonymous
        // JSON branch of /auth/me, not another Basic challenge or a signed-in session.
        let app = try await probe(Resource.me.path,authenticated:true)
        guard app.status == 401, !app.basic, app.type == "application/json",
              let fields = try? JSONDecoder().decode(Fields.self,from:app.data),
              fields["user"] == .null, fields.count == 1 else { throw Failure.blocked }
        checked = true
    }

    func execute(_ request: URLRequest) async throws -> Reply {
        guard permit != nil, let url = request.url, url.scheme == "https", url.port == nil,
              url.user == nil, url.password == nil, url.fragment == nil else { throw Failure.blocked }
        if url.host == "s3.twcstorage.ru" {
            guard checked, request.value(forHTTPHeaderField:"Cookie") == nil,
                  request.value(forHTTPHeaderField:"Authorization") == nil,
                  request.value(forHTTPHeaderField:"Origin") == nil,
                  ["POST","GET"].contains(request.httpMethod ?? "") else { throw Failure.blocked }
            _ = try Client.storageURL(url.absoluteString, environment:.staging)
            return try await transport.execute(request)
        }
        guard StagePermit.allows(url), url.path.hasPrefix("/api/"),
              request.value(forHTTPHeaderField:"Origin") == ServiceEnvironment.staging.origin,
              request.value(forHTTPHeaderField:"Authorization") == nil else { throw Failure.blocked }
        if !checked {
            do { try await check() }
            catch Failure.blocked {
                // A failed proxy recheck is not a forbidden membership response.
                basic = nil
                throw Failure.stageAccess
            }
        }
        try Task.checkCancellation()
        let active = generation
        let result = try await transport.execute(authorize(request))
        guard active == generation else { throw CancellationError() }
        if result.basic {
            basic = nil
            checked = false
            generation = UUID()
            throw Failure.stageAccess
        }
        if let location = result.location {
            guard result.status == 302, request.httpMethod == "GET" else { throw Failure.blocked }
            _ = try Client.storageURL(location,environment:.staging)
        }
        return result
    }
}

actor Client {
    nonisolated let environment: ServiceEnvironment
    let transport: any Transport
    let vault: any SessionVault
    private var epoch = UUID()
    private var mutations = Set<String>()
    private var chatRetry = Date.distantPast

    init(environment: ServiceEnvironment, transport: any Transport, vault: any SessionVault) {
        self.environment = environment
        self.transport = transport
        self.vault = vault
    }

    func cancel() async {
        epoch = UUID()
        await transport.cancel()
    }

    func session() async throws -> Credentials? {
        guard let session = try await vault.read() else { return nil }
        guard session.expires > Date() else {
            try await vault.clear()
            throw Failure.unauthorized
        }
        return session
    }

    static func request(origin: ServiceEnvironment, path: String, query: [String: String], method: Method,
                        body: Data?, type: String?, credentials: Credentials?) throws -> URLRequest {
        guard path.hasPrefix("/api/"), !path.contains(".."),
              path.range(of: "^/api/[a-zA-Z0-9/-]+$", options: .regularExpression) != nil,
              var components = URLComponents(string: origin.origin + path) else { throw Failure.blocked }
        if !query.isEmpty {
            components.queryItems = query.sorted(by: { $0.key < $1.key }).map { URLQueryItem(name: $0.key, value: $0.value) }
            components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        guard let url = components.url, url.host == origin.host else { throw Failure.invalid }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 25)
        request.httpMethod = method.rawValue
        request.setValue(origin.origin, forHTTPHeaderField: "Origin")
        request.setValue(TimeZone.current.identifier, forHTTPHeaderField: "X-Two-Time-Zone")
        if let credentials { request.setValue("two_session=" + credentials.value, forHTTPHeaderField: "Cookie") }
        if let body, method != .get {
            request.httpBody = body
            request.setValue(type ?? "application/json", forHTTPHeaderField: "Content-Type")
            if type != nil { request.timeoutInterval = 120 }
        }
        return request
    }

    func send(_ request: URLRequest, retry: Bool, fileFields: [String: String]? = nil) async throws -> Reply {
        let started = epoch
        for attempt in 0...1 {
            try Task.checkCancellation()
            guard epoch == started else { throw CancellationError() }
            do {
                #if TWO_STAGING || SWIFT_PACKAGE
                let reply: Reply
                if let fileFields, let beta = transport as? BetaTransport {
                    reply = try await beta.file(request, fields: fileFields)
                } else {
                    reply = try await transport.execute(request)
                }
                #else
                let reply = try await transport.execute(request)
                #endif
                try Task.checkCancellation()
                guard epoch == started else { throw CancellationError() }
                if !retry || attempt > 0 || ![502, 503, 504].contains(reply.status) { return reply }
            } catch let error as URLError {
                if error.code == .cancelled || epoch != started { throw CancellationError() }
                if !retry || attempt > 0 || ![.timedOut, .networkConnectionLost].contains(error.code) {
                    if [.cannotFindHost, .notConnectedToInternet, .timedOut, .networkConnectionLost,
                        .cannotConnectToHost, .dnsLookupFailed].contains(error.code) { throw Failure.offline }
                    throw Failure.invalid
                }
            }
            try await Task.sleep(nanoseconds: 300_000_000)
        }
        throw Failure.offline
    }

    #if TWO_LIVE_BETA || SWIFT_PACKAGE
    func emailStep(_ input: String) async throws -> AccountInput.EmailStep {
        let address = input.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard AccountInput.validEmail(address) else { throw Failure.input("Введите корректный email.") }
        guard environment == .production, try await vault.read() == nil else { throw Failure.blocked }
        let result = try await write(.check, body: ["email": address], as: AccountCheck.self)
        return result.accountExists ? .login(address) : .signup(address)
    }
    #endif

    func raw(_ path: String, method: Method = .get, query: [String: String] = [:],
             body: Data? = nil, type: String? = nil, chatAccount: String? = nil,
             vehicleFile: (request:UUID,name:String)? = nil, sync: SyncSpace? = nil,
             operation: String? = nil) async throws -> Reply {
        let version = epoch
        let resource = Resource(rawValue: String(path.dropFirst(5)))
        if environment == .staging && path == Resource.deletion.path { throw Failure.unavailable }
        if method != .get && !mutations.insert(path).inserted { throw Failure.busy }
        defer { if method != .get { mutations.remove(path) } }
        let item = try await session()
        if resource?.anonymous != true && item == nil { throw Failure.unauthorized }
        guard version == epoch else { throw CancellationError() }
        var request = try Self.request(origin: environment, path: path, query: query, method: method,
                                       body: body, type: type, credentials: item)
        if resource == .photos && method == .post { request.timeoutInterval = 120 }
        if let sync {
            request.setValue(sync.scope,forHTTPHeaderField:"X-Two-Scope")
            request.setValue(sync.membership,forHTTPHeaderField:"X-Two-Membership")
            if resource == .shopping { request.setValue(sync.scope,forHTTPHeaderField:"X-Two-Shopping") }
            if let operation { request.setValue(operation,forHTTPHeaderField:"X-Two-Operation") }
        }
        if let file=vehicleFile {
            guard path == "/api/vehicles/files", method == .post, let body, !body.isEmpty,
                  body.count <= 20*1024*1024, let name=String(file.name.prefix(180))
                    .addingPercentEncoding(withAllowedCharacters:.alphanumerics) else { throw Failure.blocked }
            request.setValue(file.request.uuidString.lowercased(),forHTTPHeaderField:"X-Upload-Id")
            request.setValue(name,forHTTPHeaderField:"X-File-Name")
        }
        if path.hasPrefix("/api/messaging/") {
            guard let account = chatAccount, !account.isEmpty, account.utf8.count <= 64,
                  account.range(of:"^[A-Za-z0-9-]+$",options:.regularExpression) != nil else { throw Failure.blocked }
            guard Date() >= chatRetry else { throw Failure.rateLimit }
            request.setValue(account,forHTTPHeaderField:"X-Two-Account")
            if method == .put { request.setValue(String(body?.count ?? 0),forHTTPHeaderField:"Content-Length") }
        }
        let reply = try await send(request, retry: method == .get && chatAccount == nil)
        guard try await vault.read() == item, version == epoch else { throw CancellationError() }
        if resource == .profile && method == .patch {
            NativeTrace.record(.profileResponse, count: reply.status)
        }
        if reply.basic { throw Failure.input("Стенд требует отдельного доступа.") }
        if chatAccount != nil {
            if reply.status == 429 { chatRetry = Date().addingTimeInterval(60) }
            if reply.status == 302 { throw Failure.blocked }
            if reply.status == 409 || reply.status == 404 {
                let reason = (try? JSONDecoder().decode(Fields.self,from:reply.data))?["data"]?.fields["error"]?.text
                switch reason {
                case "disabled": throw Failure.unavailable
                case "resync_required": throw ChatFault.resync
                case "archived": throw ChatFault.archived
                case "quota": throw Failure.input("Недостаточно места для вложений.")
                case "unsafe_content": throw Failure.input("Уберите угрозы или оскорбления из сообщения.")
                case "pin_limit": throw Failure.input("Открепите одно из десяти сообщений.")
                case "upload_incomplete": throw Failure.input("Не все файлы загружены. Добавьте их заново.")
                default: break
                }
            }
        }
        if reply.status == 302 && method == .get { return reply }
        guard (200..<300).contains(reply.status) else {
            if resource == .login {
                if (try? JSONDecoder().decode(Fields.self, from: reply.data))?["emailVerificationRequired"] == .flag(true) {
                    throw Failure.verification
                }
                if reply.status == 401 { throw Failure.input("Проверьте email и пароль.") }
            }
            if reply.status == 401 && resource?.anonymous != true {
                // Do not clear a replacement account after a slow transport cancellation.
                await cancel()
                guard try await vault.read() == item else { throw CancellationError() }
                try await vault.clear()
            }
            if operation != nil && reply.status == 429 { throw Failure.rateLimit }
            if ["/api/contacts","/api/circles"].contains(path), [400,403,404,409,429].contains(reply.status),
               let reason = (try? JSONDecoder().decode(Fields.self,from:reply.data))?["error"]?.text,
               !reason.isEmpty, reason.count < 220 { throw Failure.input(reason) }
            throw Failure.status(reply.status)
        }
        if resource == .deletion && method == .post && reply.status != 202 { throw Failure.invalid }
        if resource == .login || resource == .verify {
            guard let cookie = reply.cookie, let url = request.url else { throw Failure.invalid }
            let newSession = try Credentials.parse(cookie, origin: url)
            try await vault.write(newSession)
        }
        return reply
    }

    #if TWO_STAGING || SWIFT_PACKAGE
    func registerBeta(email: String, password: String, displayName: String) async throws {
        guard environment == .staging, transport is BetaTransport else { throw Failure.blocked }
        // The server intentionally returns one neutral response for new and existing
        // addresses. Do not query account existence, store a session or send an invite.
        let body = Registration(email: email, password: password,
                                displayName: displayName.trimmingCharacters(in: .whitespacesAndNewlines),
                                next: "/setup")
        do {
            let response = try await write(.register, body: body, as: Acknowledged.self)
            guard response.success == true else { throw Failure.invalid }
        } catch Failure.conflict {
            throw Failure.input("Все места в тестировании заняты. Если у вас уже есть аккаунт, войдите с паролем.")
        } catch Failure.http(503) {
            throw Failure.input("Регистрация временно недоступна. Попробуйте позже.")
        }
    }
    #endif

    func get<T: Decodable>(_ resource: Resource, query: [String: String] = [:], as: T.Type = T.self) async throws -> T {
        try await decode(raw(resource.path, query: query), as: T.self)
    }

    func write<B: Encodable, T: Decodable>(_ resource: Resource, _ method: Method = .post, body: B,
                                         as: T.Type, pending: PendingWrite? = nil) async throws -> T {
        let bytes = try JSONEncoder().encode(body)
        let reply = try await raw(resource.path, method: method, body: bytes, sync:pending?.space, operation:pending?.key)
        return try decode(reply, as: T.self)
    }

    func decode<T: Decodable>(_ reply: Reply, as: T.Type) throws -> T {
        guard reply.type == "application/json", let result = try? JSONDecoder().decode(T.self, from: reply.data) else {
            throw Failure.invalid
        }
        return result
    }
}
