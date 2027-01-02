import Foundation

// Only the public contact card crosses workspaces. No Couple, Profile or session fields.
struct ContactCard: Decodable, Equatable, Identifiable {
    let id: String
    let name: String
    let avatar: String
    let handle: String?
    let kind: String?
    let sharePair: Bool?
    let partnerId: String?
}

struct ContactSettings: Codable, Equatable {
    var name = ""
    var avatar = "🌿"
    var handle = ""
    var inbox = "links"
    static let avatars = ["🌿","☀️","🌙","🌊","🐈","🍋","🌷","🦊"]
}

struct ContactBook: Decodable {
    let account: String
    let profile: ContactSettings?
    let hasLink: Bool
    let canPair: Bool
    let contacts: [ContactCard]
    let blocked: [ContactCard]
    let preview: ContactCard?
    let code: String?

    var friends: [[ContactCard]] {
        let accepted = contacts.filter { $0.kind == "friend" }
        var used = Set<String>()
        return accepted.compactMap { row in
            guard used.insert(row.id).inserted else { return nil }
            if let id = row.partnerId, let partner = accepted.first(where: { $0.id == id && $0.partnerId == row.id }),
               used.insert(id).inserted { return [row,partner] }
            return [row]
        }
    }
}

struct ContactCommand: Encodable {
    let action: String
    var id: String?
    var input: String?
    var profile: ContactSettings?
    var enabled: Bool?
    var account: String?

    static func code(_ url: URL, environment: ServiceEnvironment) -> String? {
        guard let c = URLComponents(url:url,resolvingAgainstBaseURL:false),
              c.scheme == "https", c.host == environment.host, c.user == nil, c.password == nil,
              c.port == nil, c.percentEncodedPath == "/space", c.query == nil,
              let fragment = c.percentEncodedFragment, fragment.hasPrefix("friend=") else { return nil }
        let code = String(fragment.dropFirst(7))
        return valid(code) ? code : nil
    }
    static func valid(_ value: String) -> Bool {
        value.utf8.count == 64 && value.range(of:"^[0-9a-f]{64}$",options:.regularExpression) != nil
    }
    static func input(_ raw: String, environment: ServiceEnvironment) throws -> String {
        let text = raw.trimmingCharacters(in:.whitespacesAndNewlines)
        if text.utf8.count <= 512, let url = URL(string:text), let code = code(url,environment:environment) { return code }
        if valid(text) || text.range(of:"^@?[a-zA-Z0-9_]{3,24}$",options:.regularExpression) != nil { return text }
        throw Failure.input("Введите точное имя @username или ссылку для друзей из TWO.")
    }
}

extension Client {
    func contacts(_ change: ContactCommand? = nil) async throws -> ContactBook {
        let reply = try await raw("/api/contacts", method:change == nil ? .get : .post,
                                  body:try change.map { try JSONEncoder().encode($0) })
        let book = try decode(reply,as:ContactBook.self)
        guard change?.account == nil || change?.account == book.account else { throw Failure.blocked }
        return book
    }
}
