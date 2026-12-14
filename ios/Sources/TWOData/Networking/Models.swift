import Foundation

// Only polymorphic entry details and action-specific fields use this lossless JSON tree.
enum Value: Codable, Equatable, Sendable, ExpressibleByStringLiteral {
    case s(String), number(Double), flag(Bool), list([Value]), object(Fields), null

    init(stringLiteral value: String) { self = .s(value) }

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let value = try? c.decode(Bool.self) { self = .flag(value) }
        else if let value = try? c.decode(String.self) { self = .s(value) }
        else if let value = try? c.decode(Double.self) { self = .number(value) }
        else if let value = try? c.decode([Value].self) { self = .list(value) }
        else { self = .object(try c.decode(Fields.self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .s(let v): try c.encode(v)
        case .flag(let v): try c.encode(v)
        case .number(let v): try c.encode(v)
        case .object(let v): try c.encode(v)
        case .list(let v): try c.encode(v)
        }
    }

    var text: String {
        switch self {
        case .s(let x): return x
        case .number(let x): return String(x).replacingOccurrences(of: #"\.0$"#, with: "", options: .regularExpression)
        default: return ""
        }
    }
    var items: [Value] { if case .list(let v) = self { return v }; return [] }
    var fields: Fields { if case .object(let v) = self { return v }; return [:] }
    static func optional(_ x: String?) -> Value { if let x, !x.isEmpty { return .s(x) }; return .null }
}

typealias Fields = [String: Value]

struct Login: Encodable { let email, password: String }
struct Registration: Encodable { let email, password, displayName, next: String }
struct Acknowledged: Decodable { let success: Bool?; let message: String? }
struct AccountCheck: Decodable { let accountExists: Bool }
struct SessionReply: Codable { let user: User }
struct User: Codable, Identifiable {
    let id, email: String
    let display_name, avatar_url: String?
}
struct Membership: Codable {
    let couple: Couple?
    let members: [Member]
    var owner: Bool { couple?.role == "owner" }
    var solo: Bool { members.count == 1 && couple != nil }
    var display: String {
        let names = members.compactMap(\.display_name).filter { !$0.isEmpty }
        return names.count == 2 ? names.joined(separator: " и ") : couple?.name ?? "Ваше пространство"
    }
}
struct Couple: Codable, Identifiable {
    let id, name, role: String
    let created_at, coverPhotoUrl: String?
}
struct Member: Codable, Identifiable {
    let user_id, role: String
    let display_name, avatar_url: String?
    var id: String { user_id }
}
struct Invite: Decodable { let code, link: String; let expiresInDays: Int? }
struct ActiveInvite: Decodable { let active: Bool; let expiresAt: String? }
struct ProfileReply: Decodable { let profile: Profile }
struct Profile: Decodable, Identifiable {
    let id, displayName: String
    let avatarUrl, birthday, birthdayVisibility, gender, city: String?
}
struct DeletionTerms: Decodable { let available: Bool; let days: Int? }
struct Receipt: Decodable { let accepted: Bool; let days: Int }

struct Summary: Codable {
    struct Moment: Codable, Identifiable {
        let id, title, startsAt: String
        let tripId, category: String?
        let allDay: Bool?
    }
    struct TaskItem: Codable, Identifiable { let id, title: String; let dueDate, category: String?; let priority: Value? }
    struct Memory: Codable, Identifiable { let id, url: String; let caption, taken_at: String? }
    struct Spending: Codable { let currency: String; let amount: Value }
    struct Suggestion: Codable { let category, answer: String }
    let couple: Couple?
    let daysTogether, daysInTwo: Int?
    let daysFromRelationshipStart: Bool?
    let relationshipStartDate: String?
    let nextEvents: [Moment]?
    let nextTrip: Moment?
    let nextTasks, partnerWishlist: [TaskItem]?
    let recentMemories, onThisDay: [Memory]?
    let financeOverview: [Spending]?
    let suggestions: [Suggestion]?
    let errors: [String]?
}

struct EventList: Codable { let events: [Event] }
struct Recurrence: Codable {
    var frequency: String
    var interval: Int?
    var until: String?
}
struct Event: Codable, Identifiable {
    let id, title, occurrenceStart: String
    let occurrenceId, occurrenceEnd, seriesOccurrenceStart, startsAt, endsAt, description, category: String?
    let timeZone, location, url, scope, visibility, tripId, linkedPhotoId, linkedEntryTitle: String?
    let allDay, canEdit, automatic, hasOccurrenceOverride: Bool?
    let recurrence: Recurrence?
    let reminders: [Int]?
    var key: String { occurrenceId ?? id + occurrenceStart }
    var editable: Bool { canEdit == true && automatic != true }
    var zone: TimeZone { timeZone.flatMap(TimeZone.init(identifier:)) ?? .current }
    var anchor: String { seriesOccurrenceStart ?? occurrenceStart }
    func localDayOrTime(_ raw: String?, isEnd: Bool = false) -> Date? {
        guard let raw else { return nil }
        guard allDay == true else { return Dates.parse(raw) }
        let utc = TimeZone(secondsFromGMT: 0)!
        guard var instant = Dates.parse(raw, zone: utc) else { return nil }
        if isEnd && Dates.calendar(utc).startOfDay(for: instant) == instant {
            instant.addTimeInterval(-1)
        }
        return Dates.parse(Dates.day(instant, zone: utc))
    }
    var start: Date? { localDayOrTime(occurrenceStart) }
    var end: Date? {
        guard let first = start else { return nil }
        return max(first, localDayOrTime(occurrenceEnd, isEnd:true) ?? first)
    }
    var anchorDay: String {
        if allDay == true { return String(anchor.prefix(10)) }
        return Dates.parse(anchor).map { Dates.day($0,zone:zone) } ?? String(anchor.prefix(10))
    }
    func includes(_ date: Date) -> Bool {
        guard let start, let end else { return false }
        let c = Dates.calendar()
        return c.startOfDay(for: start) <= c.startOfDay(for: date) && c.startOfDay(for: date) <= c.startOfDay(for: end)
    }
}
struct EventWrite: Encodable {
    let id: String?
    let title, description, category, startsAt: String
    let endsAt: String?
    let allDay: Bool
    let timeZone, scope, visibility: String
    let location, url: String?
    let recurrence: Recurrence
    let reminders: [Int]
    let editScope: String
    let splitAt, splitDate: String?
}
struct MilestoneList: Decodable { let dates: [Milestone]; let children: [Child] }
struct Milestone: Decodable, Identifiable {
    let id, kind, title, eventDate: String
    let sensitive, showOnHome, showInCalendar: Bool
}
struct Child: Decodable, Identifiable { let id, birthday: String; let display_name: String?; let show_in_calendar: Bool? }

struct EntryList: Decodable { let entries: [Entry]; let habitCompletions: [Completion]? }
struct Completion: Decodable { let habitId, userId, completionDate: String }
struct Entry: Decodable, Identifiable {
    let id, kind, title: String
    let description, collectionCategory, url, startsAt, completedAt, calendarEventId, recipePhotoId: String?
    let shoppingListId, taskListId, shoppingListName, taskListName, updatedAt: String?
    let details: Fields?
}

extension Entry {
    func matches(_ text: String, favoritesOnly: Bool) -> Bool {
        if favoritesOnly && details?["favorite"] != .flag(true) { return false }
        let query = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if query.isEmpty { return true }
        func contains(_ value: Value) -> Bool {
            switch value {
            case .list(let values): return values.contains(where: contains)
            case .object(let fields): return fields.values.contains(where: contains)
            default: return value.text.localizedCaseInsensitiveContains(query)
            }
        }
        let labels = [title, description, url, shoppingListName, taskListName].compactMap { $0 }
        return labels.contains { $0.localizedCaseInsensitiveContains(query) } ||
            (details?.values.contains(where: contains) ?? false)
    }
}

struct RecipeIngredient: Identifiable {
    let id = UUID()
    var name: String
    var quantity: String
    var unit: String

    init(_ raw: Value = .null) {
        let fields = raw.fields
        name = fields["name"]?.text ?? ""
        quantity = fields["quantity"]?.text ?? ""
        unit = fields["unit"]?.text ?? ""
    }

    var value: Value { .object(["name":.s(name), "quantity":.s(quantity), "unit":.s(unit)]) }

    func scaled(from base: Int, to portions: Int) -> String {
        let decimal = quantity.replacingOccurrences(of: ",", with: ".")
        guard base > 0, portions > 0, base != portions,
              decimal.range(of: #"^\d{1,9}([.]\d{1,5})?$"#, options: .regularExpression) != nil,
              let original = Decimal(string: decimal, locale: Locale(identifier: "en_US_POSIX")) else { return quantity }
        let amount = original * Decimal(portions) / Decimal(base)
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "ru_RU")
        formatter.numberStyle = .decimal
        formatter.maximumFractionDigits = 5
        let formatted = formatter.string(from: NSDecimalNumber(decimal: amount))
        if formatted == "0", amount > 0 { return "< 0,00001" }
        return formatted ?? quantity
    }
}

struct NamedLists: Decodable { let lists: [NamedList] }
struct NamedList: Decodable, Identifiable { let id, name: String }
struct PhotoPage: Decodable { let photos: [Photo]; let nextCursor: String? }
struct Photo: Decodable, Identifiable {
    let id, url, visibility: String
    private let rawCaption: String?
    var caption: String { rawCaption ?? "" }
    enum CodingKeys: String, CodingKey {
        case id, url, visibility, rawCaption = "caption", thumbnailUrl, takenAt, createdAt
        case albumId, calendarEventId, entryId, albumIds, tripIds, isMine, isFavorite
    }
    let thumbnailUrl, takenAt, createdAt, albumId, calendarEventId, entryId: String?
    let albumIds, tripIds: [String]?
    let isMine, isFavorite: Bool
}
struct AlbumList: Decodable { let albums: [Album] }
struct Album: Decodable, Identifiable {
    let id, title, visibility: String
    let description, startsOn, endsOn, coverUrl, tripId, tripTitle: String?
    func matches(scope: String, search: String) -> Bool {
        guard visibility == "shared" || (visibility == "private" && isMine) else { return false }
        switch scope {
        case "private": guard visibility == "private" else { return false }
        case "shared": guard visibility == "shared", tripId == nil else { return false }
        case "trips": guard tripId != nil else { return false }
        default: break
        }
        let q = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return q.isEmpty || [title, description, tripTitle].compactMap { $0 }.contains { $0.localizedCaseInsensitiveContains(q) }
    }
    let photoCount: Value?
    let isMine: Bool
}
struct UploadTicket: Decodable { let id: String; let url: String?; let fields: [String: String]?; let alreadyCompleted: Bool?; let maxBytes: Int? }
struct TripsList: Decodable {
    let trips: [Trip]
    let itinerary, bookings, packing, tasks: [TripItem]?
}
struct Trip: Decodable, Identifiable {
    let id, title, status: String
    let description, country, startsOn, endsOn, albumId, coverPhotoId, calendarEventId: String?
    let cities: [String]?
    let albumCoverPhotoId: String?
}
struct TripItem: Decodable, Identifiable {
    let id, title: String
    let placeEntryId, calendarEventId: String?
    let tripId, tripDate, startsAt, endsAt, bookingType, address, reference, location, description, comment: String?
    let amount, quantity: Value?
    let category, currency, dueDate, completedAt, url, status, departure, arrival, assigneeId: String?
    let priority, assignee, reminderDaysBefore: String?
    let completed, ready: Bool?
}
struct Attachments: Decodable { let attachments: [Attachment] }
struct Attachment: Decodable, Identifiable { let id, fileName, contentType: String; let byteSize: Value? }
struct Ledger: Decodable {
    struct Person: Decodable, Identifiable {
        let userId: String
        let displayName: String?
        var id: String { userId }
    }
    struct Balance: Decodable { let currency, userId: String; let amount: Value }
    let members: [Person]
    struct Settlement: Decodable {
        let id, note: String?
        let fromUserId, toUserId, currency, settledOn: String
        let amount: Value
    }
    let settlements: [Settlement]
    let expenses, budgets: [Payment]
    let balances: [Balance]
    let spending: [Summary.Spending]?
    let categories: [String]?
}
struct Payment: Decodable, Identifiable {
    let id: String
    let title, name, paidBy, paidOn, startsOn, endsOn, fromUserId, toUserId, settledOn: String?
    let splitMethod, category, tripId, comment, note: String?
    let splits: [Fields]?
    let usage: Fields?
    let amount: Value
    let currency: String
}
struct PreferencesReply: Decodable { let preferences: [Preference] }
struct Preference: Decodable, Identifiable {
    let id, categoryKey, categoryLabel, answer, visibility: String
    let isMine: Bool
}
struct Wishlist: Decodable { let items: [Wish] }
struct Wish: Decodable, Identifiable {
    let id, title, visibility, status, category: String
    let description, url, imageUrl, currency: String?
    let priority: Int
    let price: Value?
    let isMine: Bool
}
struct Surprises: Decodable { let plannedItemIds: [String] }
struct InboxReply: Decodable { let notifications: [Notice]; let unreadCount: Int; let settings: NoticeSettings }
struct Notice: Decodable, Identifiable {
    let id, kind, title, body: String
    let calendar_event_id, entry_id, target_date, read_at, created_at: String?
}
struct NoticeSettings: Codable {
    var eventsEnabled, birthdaysEnabled, anniversariesEnabled, travelEnabled, tasksEnabled: Bool
    var timeZone: String
    var quietHoursStart, quietHoursEnd: String?
}

struct ExpenseBreakdown: Identifiable {
    let currency: String
    let total: Decimal
    let paid: [String: Decimal]
    let categories: [String: Decimal]
    var id: String { currency }

    static func group(_ expenses: [Payment]) throws -> [Self] {
        let groups = Dictionary(grouping: expenses, by: \.currency)
        return try groups.keys.sorted().map { key in
            var total = Decimal.zero
            var paid = [String: Decimal]()
            var categories = [String: Decimal]()
            for value in groups[key] ?? [] {
                guard let amount = Decimal(string: value.amount.text, locale: Locale(identifier: "en_US_POSIX")),
                      !key.isEmpty, amount > 0 else { throw Failure.invalid }
                total += amount
                if let payer = value.paidBy { paid[payer, default: 0] += amount }
                categories[value.category ?? "Прочее", default: 0] += amount
            }
            return Self(currency: key, total: total, paid: paid, categories: categories)
        }
    }

    func display(_ value: Decimal) -> String {
        Self.display(value, currency: currency)
    }

    static func display(_ source: Value, currency: String) -> String {
        guard let value = Decimal(string: source.text, locale: Locale(identifier: "en_US_POSIX")) else {
            return source.text + " " + currency
        }
        return display(value, currency: currency)
    }

    private static func display(_ value: Decimal, currency: String) -> String {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "ru_RU")
        f.numberStyle = .decimal
        f.maximumFractionDigits = 4
        let amount = NSDecimalNumber(decimal: value)
        return (f.string(from: amount) ?? amount.stringValue) + " " + currency
    }
}
