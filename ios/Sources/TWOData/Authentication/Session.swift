import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct Credentials: Codable, Equatable, Sendable {
    let value: String
    let expires: Date

    static func parse(_ raw: String, origin: URL, now: Date = Date()) throws -> Credentials {
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": raw], for: origin)
        guard let cookie = cookies.first(where: { $0.name == "two_session" }),
              cookie.domain == origin.host, cookie.path == "/", cookie.isHTTPOnly, cookie.isSecure,
              cookie.value.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let expires = cookie.expiresDate, expires > now else { throw Failure.invalid }
        return Credentials(value: cookie.value, expires: expires)
    }
}

protocol SessionVault: Actor {
    func read() throws -> Credentials?
    func write(_ value: Credentials) throws
    func clear() throws
    func protected() throws -> Bool
    func protect(_ enabled: Bool) async throws
    func lock()
    func unlock() async throws
}

#if TWO_MOCK || SWIFT_PACKAGE
actor MemoryVault: SessionVault {
    private var item: Credentials?
    func read() -> Credentials? { item }
    func write(_ value: Credentials) { item = value }
    func clear() { item = nil }
    func protected() -> Bool { false }
    func protect(_ enabled: Bool) throws { throw Failure.unavailable }
    func lock() {}
    func unlock() {}
}
#endif

enum AccessState: Equatable {
    case starting, signedOut, locked, setup, ready, unavailable
    static func restored(protected: Bool, valid: Bool, paired: Bool) -> Self {
        if protected { return .locked }
        if !valid { return .signedOut }
        return paired ? .ready : .setup
    }
}

enum Permission {
    static func mayEdit(owner: Bool, isMine: Bool, shared: Bool) -> Bool {
        isMine || (owner && shared)
    }
    static func mayPublish(_ photo: Photo) -> Bool { photo.isMine && photo.visibility == "private" }
    static func mayCover(_ photo: Photo, membership: Membership) -> Bool {
        membership.owner && photo.visibility == "shared"
    }
}
