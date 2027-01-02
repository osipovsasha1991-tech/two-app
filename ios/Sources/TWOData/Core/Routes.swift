import Foundation

enum ServiceEnvironment: String, Sendable {
    case mock, staging, production

    static var current: Self {
        #if TWO_STAGING
        return .staging
        #elseif TWO_PRODUCTION || TWO_LIVE_BETA
        return .production
        #else
        return .mock
        #endif
    }

    var host: String {
        switch self {
        case .mock: return "mock.two.invalid"
        case .staging: return "stage.only-two.ru"
        case .production: return "only-two.ru"
        }
    }

    var origin: String { "https://" + host }
    var widgetIdentity: WidgetIdentity {
        #if TWO_LIVE_BETA
        // The TestFlight app keeps its existing app group and URL scheme.
        if self == .production { return .staging }
        #endif
        return self == .staging ? .staging : .standard
    }
}

enum SectionID: String, CaseIterable, Codable, Hashable {
    case home, calendar, memories, collection, profile
    var title: String {
        switch self {
        case .home: return "Сегодня"
        case .calendar: return "Календарь"
        case .memories: return "Фото"
        case .collection: return "Дела"
        case .profile: return "Профиль"
        }
    }
    var symbol: String {
        switch self {
        case .home: return "house"
        case .calendar: return "calendar"
        case .memories: return "photo.on.rectangle"
        case .collection: return "square.grid.2x2"
        case .profile: return "person.crop.circle"
        }
    }
}

enum Module: String, CaseIterable, Identifiable, Codable {
    case recipe, shopping, task, trips, finance, place, note, link, goal, habit, date_idea, media, plan, memory, custom, other, travel, legacyGoal = "legacy_goal"
    var id: String { rawValue }
    var category: String { self == .legacyGoal ? "goal" : rawValue }
    var kind: String {
        switch self {
        case .note, .goal, .habit, .plan, .memory: return rawValue
        default: return "collection"
        }
    }
    var title: String {
        switch self {
        case .recipe: return "Рецепты"
        case .shopping: return "Покупки"
        case .task: return "Задачи"
        case .trips: return "Путешествия"
        case .finance: return "Финансы"
        case .place: return "Места"
        case .note: return "Заметки"
        case .link: return "Ссылки"
        case .goal: return "Цели"
        case .habit: return "Привычки"
        case .date_idea: return "Идеи для двоих"
        case .media: return "Книги и медиа"
        case .plan: return "В планах"
        case .memory: return "Воспоминания"
        case .custom: return "Свои категории"
        case .other: return "Разное"
        case .travel: return "Карточки поездок"
        case .legacyGoal: return "Цели в коллекции"
        }
    }
    var symbol: String {
        switch self {
        case .recipe: return "fork.knife"
        case .shopping: return "basket"
        case .task: return "checklist"
        case .trips: return "airplane"
        case .finance: return "creditcard"
        case .place: return "mappin.and.ellipse"
        case .note: return "note.text"
        case .link: return "link"
        case .goal: return "flag"
        case .habit: return "repeat"
        case .date_idea: return "heart"
        case .media: return "books.vertical"
        case .plan: return "calendar.badge.plus"
        case .memory: return "book"
        case .custom: return "tag"
        case .other: return "archivebox"
        case .travel: return "map"
        case .legacyGoal: return "target"
        }
    }
}

enum Destination: Hashable, Codable {
    case sharedEntry(Module,String), sharedPhoto(String), sharedEvent(String,String,String?)
    case shoppingList(String), expense(String), chats(String?,String?)
    case inbox, settings, privacy, preferences, wishes, wish(String), lookup(String), dates, pair, gallery(String), module(Module), trip(String), finance(String?)
}

struct NavigationHistory: Codable, Equatable {
    let tab: SectionID
    let paths: [SectionID:[Destination]]
    let day: Date
}

struct SpaceRoute: Equatable {
    var tab: SectionID = .home
    var destination: Destination?
    var eventDate: String?
    var eventID: String?
    var eventAnchor: String?
    var photoID: String?
    var entryID, albumTab: String?
    var newEvent = false
}

enum Incoming: Equatable {
    case friend(String), space(SpaceRoute), join(String), verify(String, invitation: String?), reset(String), setup

    #if TWO_STAGING || TWO_LIVE_BETA || SWIFT_PACKAGE
    // No Associated Domains entitlement is required. Users can paste the original
    // invitation in Setup after verifying their address in the browser.
    static func betaInvitation(_ input: String, environment: ServiceEnvironment = .staging) throws -> Fields {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.utf8.count == 12, value.range(of: "^[0-9A-Fa-f]{12}$", options: .regularExpression) != nil {
            return ["code": .s(value.uppercased())]
        }
        if environment != .mock, value.utf8.count <= 1024, let url = URL(string: value),
           case .join(let key)? = parse(url, environment: environment),
           value == environment.origin + "/join/" + key, key.utf8.count == 64 {
            return ["token": .s(key)]
        }
        throw Failure.input("Проверьте код или ссылку из приглашения партнёра.")
    }
    #endif

    // For an unsigned simulator without associated domains. Use the same parser
    // and account screens as a Universal Link. Never navigate to the supplied URL.
    static func stageAccountLink(_ value: String) -> Incoming? {
        guard value.utf8.count <= 1024, let url = URL(string: value),
              StagePermit.allows(url), let link = parse(url, environment: .staging) else { return nil }
        switch link {
        case .verify, .reset, .join: return link
        default: return nil
        }
    }

    static func push(_ value: String, environment: ServiceEnvironment) -> Incoming? {
        guard value == "/space" || value.hasPrefix("/space?"),
              let url = URL(string: environment.origin + value),
              case .space(let route)? = parse(url, environment: environment) else { return nil }
        return .space(route)
    }

    static func parse(_ url: URL, environment: ServiceEnvironment) -> Incoming? {
        if let key = ContactCommand.code(url,environment:environment) { return .friend(key) }
        guard let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
              c.user == nil, c.password == nil, c.fragment == nil, c.port == nil else { return nil }
        let custom = c.scheme == environment.widgetIdentity.scheme && c.host == "space" && ["", "/"].contains(c.path)
        guard custom || (c.scheme == "https" && c.host == environment.host) else { return nil }
        var values = [String: String]()
        for item in c.queryItems ?? [] {
            guard let value = item.value, values[item.name] == nil else { return nil }
            values[item.name] = value
        }
        let validToken: (String) -> Bool = { $0.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil }
        if !custom && c.path != "/space" {
            if c.path == "/setup", values.isEmpty { return .setup }
            if c.path.hasPrefix("/join/"), values.isEmpty {
                let key = String(c.path.dropFirst(6))
                return validToken(key) ? .join(key) : nil
            }
            guard Set(values.keys).isSubset(of: ["token", "next"]),
                  let key = values["token"], validToken(key) else { return nil }
            if let next = values["next"], !["/", "/setup", "/space"].contains(next),
               !(next.hasPrefix("/join/") && validToken(String(next.dropFirst(6)))) { return nil }
            if c.path == "/auth/verify-email" {
                let invite = values["next"].flatMap { $0.hasPrefix("/join/") ? String($0.dropFirst(6)) : nil }
                return .verify(key, invitation: invite)
            }
            if c.path == "/auth/reset-password" { return .reset(key) }
            return nil
        }
        if values["tab"] == "chats" {
            let id = values["conversation"], hint = values["push"]
            guard Set(values.keys).isSubset(of:["tab","conversation","push"]), id == nil || hint == nil,
                  id.map({ UUID(uuidString:$0) != nil }) ?? true,
                  hint.map({ $0.range(of:"^[0-9a-f]{32}$",options:.regularExpression) != nil }) ?? true else { return nil }
            return .space(SpaceRoute(destination:.chats(id,hint)))
        }
        guard let tab = SectionID(rawValue: values["tab"] ?? "home") else { return nil }
        let keys: [SectionID: Set<String>] = [
            .calendar: ["event", "eventDate", "createEvent"], .memories: ["album", "photo", "albumTab"],
            .collection: ["module", "trip", "entry","shopping","expense"], .profile: ["settings","section","wish"]
        ]
        guard Set(values.keys).subtracting(["tab"]).isSubset(of: keys[tab] ?? []) else { return nil }
        for name in ["album", "photo", "event", "entry", "trip","wish","shopping","expense"] {
            if let value = values[name], UUID(uuidString: value) == nil { return nil }
        }
        for name in ["settings", "createEvent"] where values[name] != nil && values[name] != "1" { return nil }
        if let date = values["eventDate"], Dates.parse(date) == nil { return nil }
        if let segment = values["albumTab"], !["shared","personal","all","trips"].contains(segment) { return nil }
        var route = SpaceRoute(tab: tab)
        if let id = values["module"] {
            guard let module = Module(rawValue: id) else { return nil }
            route.destination = .module(module)
        }
        if let list = values["shopping"] {
            guard values.count == 3, route.destination == .module(.shopping) else { return nil }
            route.destination = .shoppingList(list)
        }
        if let expense = values["expense"] {
            guard values.count == 3, route.destination == .module(.finance) else { return nil }
            route.destination = .expense(expense)
        }
        if let trip = values["trip"] { route.destination = .trip(trip) }
        if let album = values["album"] { route.destination = .gallery(album) }
        if let entry = values["entry"], route.destination == nil { route.destination = .lookup(entry) }
        if let section = values["section"] {
            let options: [String:Destination] = ["wishlist":.wishes, "preferences":.preferences, "shared":.dates,
                                                 "notifications":.inbox,"pair":.pair]
            guard let target = options[section] else { return nil }
            route.destination = target
        }
        if let wish = values["wish"] {
            guard route.destination == nil || route.destination == .wishes else { return nil }
            route.destination = .wish(wish)
        }
        if values["settings"] != nil {
            guard route.destination == nil else { return nil }
            route.destination = .settings
        }
        if values["trip"] != nil && values["entry"] != nil { return nil }
        if values["createEvent"] != nil && values["event"] != nil { return nil }
        route.eventID = values["event"]
        route.eventDate = values["eventDate"]
        route.photoID = values["photo"]
        route.entryID = values["entry"]
        route.albumTab = values["albumTab"]
        route.newEvent = values["createEvent"] == "1"
        return .space(route)
    }
}

// One pending transition, owned by a single profile view and destroyed on scope change.
struct ProfileTransition {
    private(set) var presenting = false
    private var deferred: Destination?
    @discardableResult mutating func begin() -> Bool {
        guard !presenting else { return false }
        presenting = true
        deferred = nil
        return true
    }

    mutating func invalidateIntent() { deferred = nil }
    mutating func select(_ destination: Destination) -> Destination? {
        guard presenting else { return destination }
        if deferred == nil { deferred = destination }
        return nil
    }
    mutating func dismissed() -> Destination? {
        defer { presenting = false; deferred = nil }
        return deferred
    }
}
