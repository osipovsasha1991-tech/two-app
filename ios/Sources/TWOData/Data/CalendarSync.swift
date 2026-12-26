import Foundation

struct CalendarConnection: Codable, Equatable {
    enum Direction: String, Codable { case both, fromApple, toApple }
    enum Visibility: String, Codable { case `private`, couple, busy }
    enum DestinationKind: String, Codable { case local, calDAV }
    // Export always requires an explicit choice. Never infer it from the import sources.
    var direction: Direction = .fromApple
    var visibility: Visibility = .private
    var sources: Set<String> = []
    private(set) var destination = ""
    // Earlier builds could only select a CalDAV calendar.
    private(set) var destinationKind: DestinationKind?
    var confirmed = false
    var groups: Set<String> = ["shared","birthday","trip","vehicle"]
    var enabled = false

    var imports: Bool { direction != .toApple }
    var exports: Bool { direction != .fromApple }
    var usesLocalCalendar: Bool { destinationKind == .local }

    mutating func selectDestination(_ id: String, kind: DestinationKind?) {
        guard id != destination || kind != destinationKind else { return }
        destination = kind == nil ? "" : id
        destinationKind = destination.isEmpty ? nil : kind
        confirmed = false
    }

    var canStart: Bool {
        (!imports || !sources.isEmpty) &&
        (!exports || ((usesLocalCalendar || confirmed) && !destination.isEmpty && !groups.isEmpty))
    }
    func canWrite(calendar: String, kind: DestinationKind?) -> Bool {
        exports && canStart && destination == calendar && kind == (destinationKind ?? .calDAV)
    }
    func accepts(_ group: String, calendar: String, kind: DestinationKind?) -> Bool {
        canWrite(calendar: calendar, kind: kind) && groups.contains(group)
    }
    func setupIssue(available: Set<String>, writable: [String: DestinationKind], paired: Bool) -> String? {
        if imports {
            if sources.isEmpty { return "Выберите хотя бы один календарь в разделе «Из Apple в TWO»." }
            if !sources.isSubset(of: available) { return "Один из календарей больше не доступен. Обновите выбор календарей." }
        }
        guard exports else { return nil }
        if !paired { return "Для записи в Apple нужен партнёр в TWO. Для импорта выберите «Из Apple в TWO»." }
        if writable.isEmpty { return "Нет календарей с правом записи. Для импорта выберите «Из Apple в TWO»." }
        if destination.isEmpty { return "Выберите календарь в разделе «Из TWO в Apple»." }
        if writable[destination] != (destinationKind ?? .calDAV) { return "Календарь для записи изменился или недоступен. Выберите его заново." }
        if !usesLocalCalendar && !confirmed { return "Подтвердите, что календарь уже общий с партнёром." }
        if groups.isEmpty { return "Выберите категории для записи в Apple." }
        return nil
    }
}

enum CalendarSyncFeedback {
    static func message(_ error: Error) -> String {
        if error is CancellationError { return "Синхронизация прервана." }
        guard let failure = error as? Failure else { return "Не удалось сохранить изменения. Разблокируйте iPhone и повторите попытку." }
        switch failure {
        case .http(400), .http(422):
            return "TWO не принял данные календаря. Попробуйте выбрать одно событие для разового импорта."
        case .http(413): return "Слишком много данных. Выберите меньше событий для разового импорта."
        case .http(let code): return "Сервер TWO вернул ошибку \(code). Нажмите «Обновить сейчас» позже."
        case .conflict: return "Состав пары или событие изменились. Обновите данные в TWO."
        case .blocked: return "Сервер отклонил запрос. Проверьте доступ к пространству в TWO."
        case .invalid: return "Не удалось прочитать ответ сервера TWO. Обновите календарь перед повтором."
        case .unavailable: return "Проверьте выбранный календарь Apple и право записи в него."
        default: return Failure.message(failure)
        }
    }

    static func timeZone(_ identifier: String) -> TimeZone? {
        if let zone = TimeZone(identifier: identifier) { return zone }
        // The API uses compact offsets for zones without an Etc/GMT equivalent.
        guard identifier.range(of: "^[+-][0-9]{4}$", options: .regularExpression) != nil else { return nil }
        return TimeZone(identifier: "GMT" + identifier)
    }
}

struct AppleInput: Encodable {
    let uid, title, start, end, timeZone: String
    let allDay: Bool
    let location: String?

    // TWO expects the first day outside the event. EventKit can instead give
    // the last instant on its final day. Resolve the boundary before dropping the time.
    static func allDayEnd(start: Date, end: Date, zone: TimeZone = .current) -> Date {
        let calendar = Dates.calendar(zone)
        if end > start && end == calendar.startOfDay(for: end) { return end }
        let last = max(start, end)
        return calendar.dateInterval(of: .day, for: last)?.end
            ?? calendar.startOfDay(for: last.addingTimeInterval(86400))
    }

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
    // TWO/ICS use an exclusive day boundary. Write an instant on the last
    // included local day, including on 23/25-hour days.
    var appleEnd: Date? {
        guard let last, let first, last > first else { return nil }
        return allDay ? last.addingTimeInterval(-1) : last
    }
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
