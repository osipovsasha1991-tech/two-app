import Foundation

struct CalendarConnection: Codable, Equatable {
    enum Direction: String, Codable { case both, fromApple, toApple }
    enum Visibility: String, Codable { case `private`, couple, busy }
    var direction: Direction = .both
    var visibility: Visibility = .private
    var sources: Set<String> = []
    var destination = ""
    var confirmed = false
    var groups: Set<String> = ["shared","birthday","trip","vehicle"]
    var enabled = false

    var imports: Bool { direction != .toApple }
    var exports: Bool { direction != .fromApple }
    var canStart: Bool {
        (!imports || !sources.isEmpty) &&
        (!exports || (confirmed && !destination.isEmpty && !groups.isEmpty))
    }
    func accepts(_ group: String, calendar: String, writable: Bool) -> Bool {
        exports && canStart && writable && destination == calendar && groups.contains(group)
    }
}

struct AppleInput: Encodable {
    let uid, title, start, end, timeZone: String
    let allDay: Bool
    let location: String?

    func visible(as mode: CalendarConnection.Visibility) -> Self {
        guard mode == .busy else { return self }
        return Self(uid:uid,title:"Занято",start:start,end:end,timeZone:timeZone,allDay:allDay,location:nil)
    }
}

struct SharedDate: Decodable, Identifiable {
    let key, id, kind, title, start, end, timeZone: String
    let allDay: Bool
    let location, version: String?
    var first: Date? { Dates.parse(allDay ? String(start.prefix(10)) : start) }
    var last: Date? { Dates.parse(allDay ? String(end.prefix(10)) : end) }
}

struct CalendarSnapshot: Decodable {
    let items: [SharedDate]
    let userId: String
    let pairId: String?
    let participants: [String]
    func belongs(to scope: Scope) -> Bool {
        scope.user == userId && scope.pair == pairId && scope.participants == participants.sorted()
    }
}

struct CalendarMutation: Encodable {
    let userId: String
    let pairId: String?
    let participants: [String]?
    let action: String
    let mode: CalendarConnection.Visibility
    var items: [AppleInput]? = nil
    var item: AppleInput? = nil
    var id: String? = nil
    var version: String? = nil

    init(_ scope: Scope, mode: CalendarConnection.Visibility, items: [AppleInput]) {
        userId = scope.user; pairId = scope.pair; participants = scope.participants
        action = "import"; self.mode = mode
        self.items = items.map { $0.visible(as: mode) }
    }
    init(_ scope: Scope, mode: CalendarConnection.Visibility, id: String, version: String, edit: AppleInput?) {
        userId = scope.user; pairId = scope.pair; participants = scope.participants
        action = edit == nil ? "remove" : "edit"; self.mode = mode
        self.id = id; self.version = version; item = edit?.visible(as:mode)
    }
}
struct CalendarResult: Decodable {
    struct Link: Decodable { let id, version: String }
    let links: [Link]?
    let version: String?
    let added: Int?
    let removed: Bool?
}

enum MirrorAction: Equatable {
    case updateApple, updateTWO, conflict, reviewDeletion, none

    static func plan(known: Bool, appleExists: Bool, appleChanged: Bool, twoChanged: Bool,
                     reversible: Bool, matches: Bool) -> Self {
        if !appleExists { return known ? .reviewDeletion : .updateApple }
        if matches { return .none }
        if !known { return .conflict }
        if appleChanged && reversible { return twoChanged ? .conflict : .updateTWO }
        return .updateApple
    }
}

extension Repository {
    func appleSnapshot(scope: Scope, start: Date, end: Date, groups: Set<String>) async throws -> CalendarSnapshot {
        let response: CalendarSnapshot = try await get(.events,query:[
            "from":Dates.instant(start),"to":Dates.instant(end),"apple":groups.sorted().joined(separator:",")
        ])
        guard response.belongs(to:scope) else { throw Failure.unavailable }
        return response
    }
    func syncApple(_ request:CalendarMutation) async throws -> CalendarResult {
        try Task.checkCancellation()
        let reply = try await client.raw("/api/calendar/sync",method:.post,body:JSONEncoder().encode(request))
        return try await client.decode(reply,as:CalendarResult.self)
    }
}
