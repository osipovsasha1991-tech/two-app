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
struct SessionReply: Codable { let user: User; var messagingEnabled, messengerPush: Bool? }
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
    var avatarVersion: String?
    var portrait: String? { MediaFile.portrait(avatar_url, user: id, version: avatarVersion) }
    var id: String { user_id }
}
struct Invite: Decodable { let code, link: String; let expiresInDays: Int? }
struct ActiveInvite: Decodable { let active: Bool; let expiresAt: String? }
struct ProfileReply: Decodable { let profile: Profile }
struct Profile: Decodable, Identifiable {
    let id, displayName: String
    let avatarUrl, birthday, birthdayVisibility, gender, city: String?
    var avatarVersion: String?
    var portrait: String? { MediaFile.portrait(avatarUrl, user: id, version: avatarVersion) }
}
struct DeletionTerms: Decodable { let available: Bool; let days: Int? }
struct Receipt: Decodable { let accepted: Bool; let days: Int }

struct Summary: Codable {
    struct Moment: Codable, Identifiable {
        let id, title, startsAt: String
        let tripId, category, calendarEventId: String?
        let daysUntil: Int?
        var relativeDate: String?
        var endsAt: String?
        let allDay: Bool?
        var seriesOccurrenceStart: String?

        // The displayed date can move. The original slot still identifies the occurrence.
        var calendarRoute: SpaceRoute {
            SpaceRoute(tab: .calendar, eventDate: allDay == true ? String(startsAt.prefix(10)) : startsAt,
                       eventID: id, eventAnchor: seriesOccurrenceStart)
        }
    }
    struct TaskItem: Codable, Identifiable { let id, title: String; let dueDate, category, assignee, currency: String?; let priority, price: Value? }
    struct Memory: Codable, Identifiable { let id, url: String; let caption, taken_at: String? }
    struct Spending: Codable { let currency: String; let amount: Value; let expenseCount: Int? }
    struct Suggestion: Codable { let category, answer: String }
    let couple: Couple?
    struct Duration: Codable { let years, months, days: Int }
    let relationshipDuration: Duration?
    let daysTogether, daysInTwo: Int?
    let daysFromRelationshipStart: Bool?
    let relationshipStartDate: String?
    let nextEvents: [Moment]?
    let nextTrip: Moment?
    let nextTasks, partnerWishlist: [TaskItem]?
    let recentMemories, onThisDay: [Memory]?
    var memoryPeriod: String? = nil
    var memoryDay: String? = nil

    func memories(on day: String) -> (title:String, photos:[Memory]) {
        let randomTitle = "Недавние воспоминания"
        let recent = memoryPeriod == "day" ? (onThisDay ?? []) : (recentMemories ?? [])
        if let memoryPeriod {
            guard memoryDay == day else { return (randomTitle,recent) }
            switch memoryPeriod {
            case "day": return ("В этот день год назад",recent)
            case "month": return ("В этом месяце год назад",recent)
            default: return (randomTitle,recent)
            }
        }
        // Older hosts can include anniversaries from several years ago.
        guard let year = Int(day.prefix(4)) else { return (randomTitle,recent) }
        let target = String(year - 1) + day.dropFirst(4)
        var seen = Set<String>()
        let available = ((onThisDay ?? []) + recent).filter { seen.insert($0.id).inserted }
        let exact = available.filter { $0.taken_at?.hasPrefix(target) == true }
        if !exact.isEmpty { return ("В этот день год назад",exact) }
        let month = available.filter { $0.taken_at?.prefix(7) == target.prefix(7) }
        if !month.isEmpty { return ("В этом месяце год назад",month) }
        return (randomTitle,Array(available.shuffled().prefix(3)))
    }
    let financeOverview: [Spending]?
    let suggestions: [Suggestion]?
    let errors: [String]?
}

struct EventList: Codable { let events: [Event] }
struct Recurrence: Codable {
    var frequency: String
    var interval: Int?
    var until: String?
    var label: String {
        let units = ["monthly":"мес.","yearly":"г.","weekly":"нед."]
        let unit = units[frequency] ?? "дн."
        var result = "Интервал · \(interval ?? 1) \(unit)"
        if let until { result += " до " + Dates.label(until) }
        return result
    }
}
struct Event: Codable, Identifiable {
    var appleKind: String? = nil
    var vehicleId: String? = nil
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

struct EntryList: Decodable {
    let entries: [Entry]
    let habitCompletions: [Completion]?
    var serverCount: Int?
}
struct Completion: Decodable { let habitId, userId, completionDate: String }
struct Entry: Decodable, Identifiable {
    let id, kind, title: String
    let description, collectionCategory, url, startsAt, completedAt, calendarEventId, recipePhotoId: String?
    let shoppingListId, taskListId, shoppingListName, taskListName, updatedAt, calendarEventStartsAt: String?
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
struct NamedList: Decodable, Identifiable {
    let id, name: String
    var itemCount, purchasedCount: Int?
}
extension NamedLists {
    // The server sorts by lower(name), created_at using its database collation.
    var onHome: [NamedList] { Array(lists.prefix(4)) }
}

struct ProductDraft {
    var title, quantity, price, purchaseDate, store: String
    let original: Entry?
    init(_ item: Entry?) {
        original = item
        title = item?.title ?? ""
        quantity = Self.quantity(item)
        price = item?.field("price") ?? ""
        purchaseDate = item?.field("purchaseDate") ?? ""
        store = item?.field("store") ?? ""
    }

    static func quantity(_ item: Entry?) -> String {
        [item?.field("quantity"),item?.field("unit")].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator:" ")
    }

    func payload(list: NamedList, toggle: Bool = false) throws -> Fields {
        let name = title.trimmingCharacters(in:.whitespacesAndNewlines)
        let amount = quantity.trimmingCharacters(in:.whitespacesAndNewlines)
        let shop = store.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !name.isEmpty, name.utf16.count <= 160, shop.utf16.count <= 120,
              amount == Self.quantity(original) || amount.utf16.count <= 40,
              purchaseDate.isEmpty || Dates.parse(purchaseDate) != nil else {
            throw Failure.input("Проверьте название, количество, дату и магазин.")
        }
        let done = (original?.finished == true) != toggle
        var details = original?.details ?? [:]
        if details["currency"] == nil { details["currency"] = "RUB" }
        details["shoppingListId"] = .s(list.id)
        details["listName"] = .s(list.name)
        details["purchased"] = .flag(done)
        if !toggle {
            if amount != Self.quantity(original) {
                details["quantity"] = .s(amount)
                details["unit"] = ""
            }
            let normalizedPrice = price.trimmingCharacters(in:.whitespacesAndNewlines).replacingOccurrences(of:",",with:".")
            if normalizedPrice != original?.field("price"), !normalizedPrice.isEmpty,
               normalizedPrice.range(of:#"^[0-9]+(\.[0-9]{1,2})?$"#,options:.regularExpression) == nil {
                throw Failure.input("Цена должна содержать не более двух знаков после запятой.")
            }
            details["price"] = .optional(normalizedPrice)
            details["purchaseDate"] = .s(purchaseDate)
            details["store"] = .s(shop)
        }
        var body: Fields = ["title":.s(name),"kind":"collection","collectionCategory":"shopping",
            "description":.s(original?.description ?? ""),"url":.s(original?.url ?? ""),
            "startsAt":.optional(original?.startsAt),"completed":.flag(done),"details":.object(details)]
        if let original { body["id"] = .s(original.id) }
        return body
    }
}
// A legacy media row with no owner yields SQL NULL for the ownership comparison.
// Only an explicit true grants ownership. Missing keys and malformed values still fail.
@propertyWrapper
struct MediaOwnership: Decodable {
    let wrappedValue: Bool

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        wrappedValue = value.decodeNil() ? false : try value.decode(Bool.self)
    }
}

struct PhotoPage: Decodable { let photos: [Photo]; let nextCursor: String? }
struct Photo: Decodable, Identifiable {
    let id, url, visibility: String
    private let rawCaption: String?
    var caption: String { rawCaption ?? "" }
    enum CodingKeys: String, CodingKey {
        case id, url, visibility, rawCaption = "caption", thumbnailUrl, takenAt, createdAt
        case albumId, calendarEventId, calendarLinks, entryId, albumIds, tripIds, isMine, isFavorite
    }
    let thumbnailUrl, takenAt, createdAt, albumId, calendarEventId, entryId: String?
    struct CalendarLink: Decodable { let eventId: String; let occurrenceStart: String? }
    let calendarLinks: [CalendarLink]?
    let albumIds, tripIds: [String]?
    @MediaOwnership var isMine: Bool
    let isFavorite: Bool
}
struct AlbumList: Decodable { let albums: [Album] }
struct Album: Decodable, Identifiable {
    let id, title, visibility: String
    let description, startsOn, endsOn, coverUrl, tripId, tripTitle: String?
    var coverPhotoId: String? = nil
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
    @MediaOwnership var isMine: Bool
}
struct UploadTicket: Decodable { let id: String; let url: String?; let fields: [String: String]?; let alreadyCompleted: Bool?; let maxBytes: Int?; var version:String? }
struct TripsList: Decodable {
    let trips: [Trip]
    let itinerary, bookings, packing, tasks: [TripItem]?
}
enum TripPeriod:String,CaseIterable {
    case upcoming = "Впереди", current = "Сейчас", completed = "Завершённые", archived = "Архив", all = "Все"
}
struct Trip: Decodable, Identifiable {
    func period(on day:String) -> TripPeriod {
        if status == "archived" { return .archived }
        if status == "completed" || (endsOn.map { $0 < day } ?? false) { return .completed }
        if let startsOn, startsOn > day { return .upcoming }
        return .current
    }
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
        var deletionID:String? {
            guard let id, UUID(uuidString:id) != nil else { return nil }
            return id
        }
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
struct SavedWish:Decodable {
    struct Identifier:Decodable { let id:String }
    let item:Identifier
}
struct Wishlist: Decodable { let items: [Wish] }
struct Wish: Decodable, Identifiable {
    let id, title, visibility, status, category: String
    let description, url, imageUrl, currency, createdAt: String?
    let priority: Int
    let price: Value?
    let isMine: Bool
}
struct WishFilter: Equatable {
    var status = ""
    var category = ""
    var priority = 0
    var newest = false
    var query = ""

    func apply(_ items: [Wish], mine: Bool) -> [Wish] {
        items.filter { item in
            item.isMine == mine && (mine || item.visibility == "partner")
            && (status.isEmpty || item.status == status) && (category.isEmpty || item.category == category)
            && (priority == 0 || item.priority == priority)
            && (query.isEmpty || (item.title + " " + (item.description ?? "")).localizedCaseInsensitiveContains(query))
        }.sorted { a, b in
            if !newest && a.priority != b.priority { return a.priority < b.priority }
            return (a.createdAt ?? "") > (b.createdAt ?? "")
        }
    }
}

extension Wish {
    var canPlan: Bool { !isMine && visibility == "partner" && status == "want" }
    func isPlanned(_ ids: [String]) -> Bool { canPlan && ids.contains(id) }
}

enum Questionnaire {
    static let groups: [(String, [String])] = [
        ("Вкусы", ["food","desserts","drinks","restaurants"]),
        ("Культура", ["music","films","series","books"]),
        ("Время вместе", ["places","hobbies","date","mood"]),
        ("Внимание", ["flowers","perfume","gifts","dislikes"])
    ]
    static let questions: [String:String] = [
        "food":"Любимые блюда", "desserts":"Любимые десерты", "drinks":"Любимые напитки",
        "music":"Исполнители и группы", "restaurants":"Рестораны", "flowers":"Любимые цветы",
        "films":"Фильмы", "series":"Сериалы", "books":"Книги", "perfume":"Парфюм",
        "places":"Любимые места", "hobbies":"Хобби и увлечения", "date":"Идеальное свидание",
        "gifts":"Предпочтения в подарках", "mood":"Что поднимает настроение", "dislikes":"Что не нравится"
    ]
    static func customKey(_ label: String) -> String {
        let slug = label.lowercased().split { !$0.isLetter && !$0.isNumber }.joined(separator: "-")
        return "custom-" + (slug.isEmpty ? "answer" : String(slug.prefix(40)))
    }
}

struct Surprises: Decodable { let plannedItemIds: [String] }
struct MessagePrefs:Codable,Equatable {
    var enabled, sounds:Bool
    var payload:Fields { ["action":"messages","enabled":.flag(enabled),"sounds":.flag(sounds)] }
}
enum NoticePermission:String {
    case unknown, undecided, disabled, allowed, quiet
    var label:String {
        switch self {
        case .unknown: return "Проверяем"
        case .undecided: return "Ещё не запрошено"
        case .disabled: return "Запрещено"
        case .allowed: return "Разрешено"
        case .quiet: return "Тихая доставка"
        }
    }
    var mayRequest:Bool { self == .undecided }
    var mayTest:Bool { self == .allowed || self == .quiet }
    func banner(dismissed:Bool) -> Bool { !dismissed && (mayRequest || self == .disabled) }
}
struct InboxReply: Decodable {
    let notifications: [Notice]
    let unreadCount: Int
    let settings: NoticeSettings
    var messages:MessagePrefs?
}
struct Notice: Decodable, Identifiable {
    var vehicle_event_id: String? = nil
    let id, kind, title, body: String
    let calendar_event_id, entry_id, target_date, read_at, created_at: String?
}
struct NoticeSettings: Codable {
    var eventsEnabled, birthdaysEnabled, anniversariesEnabled, travelEnabled, tasksEnabled: Bool
    var timeZone: String
    var quietHoursStart, quietHoursEnd: String?
}

enum ExpenseShares {
    static func validated(_ fields: Fields, ids: [String], method: String, amount: Decimal) throws -> Fields {
        let percent = method == "percent"
        let pattern = percent ? #"^\d{1,3}(\.\d{1,2})?$"# : #"^\d{1,14}(\.\d{1,4})?$"#
        var sum = Decimal.zero
        var result = Fields()
        for id in ids {
            let text = (fields[id]?.text ?? "").trimmingCharacters(in:.whitespacesAndNewlines).replacingOccurrences(of:",",with:".")
            guard text.range(of:pattern,options:.regularExpression) != nil,
                  let value = Decimal(string:text,locale:Locale(identifier:"en_US_POSIX")) else {
                throw Failure.input("Проверьте значения долей обоих участников.")
            }
            result[id] = .s(text)
            sum += value
        }
        guard sum == (percent ? 100 : amount) else {
            throw Failure.input(percent ? "В сумме должно быть 100 %." : "Доли должны совпадать с суммой расхода.")
        }
        return result
    }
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

    static func display(_ value: Decimal, currency: String) -> String {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "ru_RU")
        f.numberStyle = .decimal
        f.maximumFractionDigits = 4
        let amount = NSDecimalNumber(decimal: value)
        return (f.string(from: amount) ?? amount.stringValue) + " " + currency
    }
}

extension Entry {
    var module: Module? {
        if kind == "collection" {
            guard let category = collectionCategory else { return nil }
            return Module.allCases.first { $0.kind == "collection" && $0.category == category && ![.finance,.trips].contains($0) }
        }
        return Module.allCases.first { $0.kind == kind }
    }
}

extension Notice {
    var route: SpaceRoute? {
        if let id = entry_id {
            return SpaceRoute(tab: .collection, destination: .lookup(id), entryID: id)
        }
        if calendar_event_id != nil || Dates.parse(target_date) != nil {
            return SpaceRoute(tab: .calendar, eventDate: target_date, eventID: vehicle_event_id ?? calendar_event_id)
        }
        if kind == "trip" { return SpaceRoute(tab:.collection, destination:.module(.trips)) }
        if kind == "task" { return SpaceRoute(tab:.collection, destination:.module(.task)) }
        return nil
    }
    static let categories = ["event":"События", "birthday":"Дни рождения", "anniversary":"Годовщины", "trip":"Поездки", "task":"Задачи"]
}
extension InboxReply {
    func visible(unread: Bool, category: String) -> [Notice] {
        notifications.filter { (!unread || $0.read_at == nil) && (category.isEmpty || $0.kind == category) }
    }
}
extension NoticeSettings {
    var payload: Fields {
        ["eventsEnabled":.flag(eventsEnabled), "birthdaysEnabled":.flag(birthdaysEnabled),
         "anniversariesEnabled":.flag(anniversariesEnabled), "travelEnabled":.flag(travelEnabled),
         "tasksEnabled":.flag(tasksEnabled), "timeZone":.s(timeZone),
         "quietHoursStart":.optional(quietHoursStart), "quietHoursEnd":.optional(quietHoursEnd)]
    }
    var validHours: Bool {
        guard let start = quietHoursStart, let end = quietHoursEnd else {
            return quietHoursStart == nil && quietHoursEnd == nil
        }
        return start != end && [start, end].allSatisfy {
            $0.range(of: #"^(?:[01]\d|2[0-3]):[0-5]\d$"#, options:.regularExpression) != nil
        }
    }
}

extension Entry {
    var finished: Bool {
        if collectionCategory == "shopping" { return completedAt != nil || details?["purchased"] == .flag(true) }
        return completedAt != nil || details?["purchased"] == .flag(true) || field("status") == "done" || field("mediaStatus") == "watched"
    }
    func field(_ key: String, _ fallback: String = "") -> String {
        guard let value = details?[key]?.text, !value.isEmpty else { return fallback }
        return value
    }
    var groupName: String {
        switch module {
        case .shopping: return field("productCategory", "Без категории")
        case .custom: return field("customCategory", "Без категории")
        case .media: return MediaLabel.split(description ?? "").0
        default: return taskListName ?? shoppingListName ?? field("listName", "Без списка")
        }
    }
    var priority: String {
        ["high":"Высокий","low":"Низкий"][field("priority")] ?? "Обычный"
    }
    func late(_ today: String) -> Bool { !finished && field("dueDate", "9999") < today }
}

enum MediaLabel {
    static let kinds = ["Медиа","Книга","Фильм","Сериал","Аудио","Другое"]
    static func split(_ text: String) -> (String,String) {
        for kind in kinds.dropFirst() {
            let prefix = "[" + kind + "]"
            if text == prefix { return (kind, "") }
            if text.hasPrefix(prefix + "\n") { return (kind, String(text.dropFirst(prefix.count + 1))) }
        }
        return (kinds[0], text)
    }
    static func join(_ kind: String, _ body: String) -> String {
        guard kinds.dropFirst().contains(kind) else { return body }
        return "[" + kind + "]" + (body.isEmpty ? "" : "\n" + body)
    }
}

struct EntryFilter: Equatable {
    var state = "", assignee = "", category = "", priority = "", order = "", group = ""
    var active: Bool { ![state, assignee, category, priority].allSatisfy(\.isEmpty) }

    func apply(_ entries: [Entry], today: String) -> [Entry] {
        let selection = entries.filter { e in
            guard (assignee.isEmpty || e.field("assignee","both") == assignee),
                  (category.isEmpty || e.groupName == category),
                  (priority.isEmpty || priority == e.field("priority","normal")) else { return false }
            switch state {
            case "done": return e.finished
            case "remaining": return !e.finished
            case "late": return e.late(today)
            case "open","in_progress": return !e.finished && e.field("status","open") == state
            case "want","watching": return !e.finished && e.field("mediaStatus","want") == state
            default: return true
            }
        }
        switch order {
        case "due": return selection.sorted { $0.field("dueDate","9999") < $1.field("dueDate","9999") }
        case "priority":
            let ranks = ["high":0, "normal":1, "low":2]
            return selection.sorted { ranks[$0.field("priority")] ?? 1 < ranks[$1.field("priority")] ?? 1 }
        case "name": return selection.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        case "history": return selection.sorted { ($0.completedAt ?? $0.updatedAt ?? "") > ($1.completedAt ?? $1.updatedAt ?? "") }
        default: return selection
        }
    }

    func sections(_ items: [Entry]) -> [(key: String, value: [Entry])] {
        Dictionary(grouping: items) { item -> String in
            switch group {
            case "list": return item.taskListName ?? item.shoppingListName ?? item.field("listName","Без списка")
            case "category": return item.groupName
            case "priority": return item.priority
            case "date": return item.field("dueDate","Без срока")
            default: return ""
            }
        }.sorted { $0.key < $1.key }
    }

    static func totals(_ rows: [Entry]) -> [String: Decimal] {
        var sums: [String: Decimal] = [:]
        for item in rows {
            let value = item.field("price").replacingOccurrences(of: ",", with: ".")
            guard value.range(of: #"^\d+(?:\.\d{1,2})?$"#, options: .regularExpression) != nil,
                  let price = Decimal(string: value, locale: Locale(identifier:"en_US_POSIX")) else { continue }
            // Quantity is free text. Price belongs to the row.
            sums[item.field("currency","RUB"),default:0] += price
        }
        return sums
    }
}

struct HabitLog {
    let details: Fields
    let dates: Set<String>
    let calendar = Dates.calendar()
    var weekly: Bool { details["frequency"]?.text == "weekly" }

    init(_ details: Fields, _ marks: [String]) {
        self.details = details
        self.dates = Set(marks)
    }

    func period(_ day: Date) -> String {
        Dates.day(weekly ? calendar.dateInterval(of: .weekOfYear, for: day)!.start : day)
    }

    func scheduled(_ date: Date) -> Bool {
        if let start = details["startDate"]?.text, Dates.day(date) < start { return false }
        let weekday = calendar.component(.weekday, from: date) - 1
        switch details["frequency"]?.text {
        case "weekdays": return (1...5).contains(weekday)
        case "custom": return details["customDays"]?.items.contains(.number(Double(weekday))) == true
        default: return true
        }
    }

    func allows(_ date: Date, today: Date) -> Bool {
        guard Dates.day(date) <= Dates.day(today), scheduled(date) else { return false }
        return !weekly || dates.contains(Dates.day(date)) ||
            !dates.compactMap { Dates.parse($0) }.contains { period($0) == period(date) }
    }

    func stats(_ today: Date) -> (streak: Int, hits: Int, planned: Int) {
        var streak = 0, hits = 0, planned = 0, broken = false
        let marked = weekly ? Set(dates.compactMap { Dates.parse($0) }.map(period)) : dates
        for offset in stride(from: 0, through: 365, by: weekly ? 7 : 1) {
            if broken && offset >= 30 { break }
            let day = calendar.date(byAdding: .day, value: -offset, to: today)!
            guard scheduled(day) else { continue }
            let done = marked.contains(period(day))
            if offset < 30 { planned += 1; if done { hits += 1 } }
            if done && !broken { streak += 1 }
            if offset > 0 && !done { broken = true }
        }
        return (streak, hits, planned)
    }
}
