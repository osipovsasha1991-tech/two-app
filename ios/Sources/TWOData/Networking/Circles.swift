import Foundation

enum CircleMode: String, CaseIterable, Decodable, Sendable {
    case event, poll, direct, group, album, trip, list, gifts, cost
    var title: String {
        switch self {
        case .event: "Встреча"
        case .poll: "Когда всем удобно?"
        case .direct: "Личный чат"
        case .group: "Групповой чат"
        case .album: "Общий альбом"
        case .trip: "Поездка"
        case .list: "Кто что берёт?"
        case .gifts: "Подарки"
        case .cost: "Общие расходы"
        }
    }
}

struct CircleRoom: Decodable, Identifiable, Sendable {
    let id, title, organizer, seat, answer, place: String
    let kind: CircleMode
    let version: Int
    let dates, votes: [String]
    let additions, future, chatting, owner, unread: Bool
    func occurs(on day: Date) -> Bool {
        guard kind == .event, answer == "yes", let date = Dates.parse(dates.first) else { return false }
        return Dates.day(date) == Dates.day(day)
    }
    static func time(_ date: Date) -> String {
        let minute = Date(timeIntervalSince1970:floor(date.timeIntervalSince1970 / 60) * 60)
        return Dates.instant(minute)
    }
}

struct CirclePerson: Decodable, Identifiable, Sendable {
    let id, name: String
    let chatting: Bool?
    let answer: String?
    let votes: [String]?
    let partnerId: String?
}
struct CircleItem: Decodable, Identifiable, Sendable {
    let id: String
    let title: String?
    let author: String?
}
struct CircleSources: Decodable, Sendable {
    let account: String
    let ready: Bool
    let friends: [CirclePerson]
    let albums, images, wishes, lists: [CircleItem]
}
struct CircleLine: Decodable, Identifiable, Sendable {
    let id, author, kind, text, time: String
    let marks: [String]
    let amount: Int?
}
struct CircleDebt: Decodable, Sendable {
    let from, to: String
    let amount: Int
}
struct CircleDetail: Decodable, Sendable {
    let guests, members: [CirclePerson]
    let photos: [CircleItem]
    let notes: [CircleLine]
    let debts: [CircleDebt]
    func name(_ id: String) -> String {
        members.first { $0.id == id }?.name ?? guests.first { $0.id == id }?.name ?? "Бывший участник"
    }
}
struct CircleBoard: Decodable, Sendable {
    let account: String
    let rooms: [CircleRoom]
    let current: String?
    let detail: CircleDetail?
    var selected: CircleRoom? { rooms.first { $0.id == current } }
}
extension Client {
    func circles(room: String? = nil, command: Fields? = nil) async throws -> CircleBoard {
        let reply = try await raw("/api/circles",method:command == nil ? .get : .post,
                                  query:room.map { ["room":$0] } ?? [:],body:try command.map { try JSONEncoder().encode($0) })
        return try decode(reply,as:CircleBoard.self)
    }
    func circleSources(album: String) async throws -> CircleSources {
        let reply = try await raw("/api/circles",query:["options":"1","album":album])
        return try decode(reply,as:CircleSources.self)
    }
    func circleImage(_ id: String, mine: Bool, full: Bool) async throws -> Data {
        guard UUID(uuidString:id) != nil else { throw Failure.blocked }
        if mine { return try await media("/api/couples/photos/"+id+"?variant=thumbnail").bytes }
        let reply = try await raw("/api/circles",query:full ? ["image":id,"full":"1"] : ["image":id])
        guard reply.status == 200, reply.type.hasPrefix("image/") else { throw Failure.unavailable }
        return reply.data
    }
}
