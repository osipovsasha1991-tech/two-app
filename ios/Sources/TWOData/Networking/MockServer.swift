#if TWO_MOCK || SWIFT_PACKAGE
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// In-memory fixture backend. It has no reference to HTTPS, a shared cookie store or a real account.
actor MockServer: Transport {
    private var offline: Bool
    private var solo = false
    private var paired: Bool
    private var signedIn = false
    private var slowHome = false
    private var tables: [String: [Fields]] = [:]
    private var images: [String: MediaFile] = [:]
    private var demoImage: Data?
    private var profile: Fields = ["id":"me", "displayName":"Анна", "city":"Казань",
                                   "birthday":"1998-06-18", "birthdayVisibility":"partner", "gender":"woman"]
    private var couple: Fields = ["id":"pair", "name":"Наш дом", "role":"owner", "created_at":"2024-06-14"]
    private var settings: Fields = ["eventsEnabled":.flag(true), "birthdaysEnabled":.flag(true),
        "anniversariesEnabled":.flag(true), "travelEnabled":.flag(false), "tasksEnabled":.flag(true),
        "timeZone":.s(TimeZone.current.identifier)]
    private var invited = false
    private var planned = Set<String>()
    private let album = "1423b36b-b690-42ca-acdd-b7a3d8d719cf"
    private let photo = "40e216bb-ded5-4591-8c89-d281bf6c4a4b"
    private let journey = "79080b14-c30b-4a12-a153-e67c84fd1244"
    private let event = "0b4b12b1-e0f3-490c-ac72-739198c24a34"

    init(offline: Bool = false, paired: Bool = true, image: Data? = nil, slowHome: Bool = false,
         postcards: [Data] = [], populated: Bool = false, owner: Bool = true) {
        self.slowHome = slowHome
        self.offline = offline
        self.paired = paired
        if !owner { couple["role"] = "member" }
        demoImage = image
        let date = Dates.instant(Dates.calendar().date(bySettingHour: 20, minute: 30, second: 0, of: Date()) ?? Date())
        tables["events"] = [["id":.s(event), "title":"Ужин на набережной", "occurrenceStart":.s(date),
                              "startsAt":.s(date), "canEdit":.flag(true), "scope":"couple", "visibility":"partner",
                              "recurrence":.object(["frequency":"none"]), "category":"date", "location":"Казань"]]
        tables["dates"] = [["id":"start", "title":"Начало нашей истории", "eventDate":"2024-06-14",
                              "kind":"relationship_start", "sensitive":.flag(false), "showOnHome":.flag(true),
                              "showInCalendar":.flag(true)]]
        tables["entries"] = [["id":"plan", "title":"Научиться печь круассаны", "kind":"plan"],
                             ["id":"memo", "title":"Первый рассвет у моря", "kind":"memory"],
                             ["id":"note", "title":"Письмо в будущее", "kind":"note", "description":"Прочитаем через год."],
                             ["id":"place", "title":"Музей", "kind":"collection", "collectionCategory":"place",
                              "details":.object(["address":"Кремль, Казань"])]]
        tables["trips"] = [["id":.s(journey), "title":"У моря", "status":"planned", "country":"Россия",
                             "startsOn":.s(Dates.day(Date())), "endsOn":.s(Dates.day(Date().addingTimeInterval(604800))),
                             "cities":.list(["Сочи"]), "albumId":.s(album)]]
        tables["albums"] = [["id":.s(album), "title":"Первые выходные", "visibility":"shared", "photoCount":.number(1),
                              "tripId":.s(journey), "isMine":.flag(true)]]
        tables["photos"] = [["id":.s(photo), "url":.s("/api/couples/photos/" + photo),
                              "albumIds":.list([.s(album)]), "caption":"Утро у моря", "isFavorite":.flag(true),
                              "visibility":"shared", "isMine":.flag(true), "takenAt":"2025-08-03T08:00:00.000Z"]]
        if image != nil {
            couple["coverPhotoUrl"] = .s("/api/couples/photos/" + photo)
            tables["albums"]?[0]["coverUrl"] = .s("/api/couples/photos/" + photo + "?variant=thumbnail")
        }
        let titles = ["Горы в дымке", "Тёплый вечер", "Белый парус", "Зелёные холмы", "Сумерки"]
        for (i, data) in postcards.enumerated() {
            let id = String(format: "13396836-bfe3-4767-aa44-8dcdb6449%03d",i)
            let path = "/api/couples/photos/" + id
            images[id] = MediaFile(bytes: data, type: "image/jpeg")
            if i == 0 { couple["coverPhotoUrl"] = .s(path) }
            let shared = i != 4
            let item: Fields = ["id":.s(id), "url":.s(path), "thumbnailUrl":.s(path + "?variant=thumbnail"),
                                "caption":.s(i < titles.count ? titles[i] : "Открытка \(i + 2)"), "albumIds": shared ? .list([.s(album)]) : .list([]),
                                "visibility":shared ? "shared" : "private", "isFavorite":.flag(i == 2),
                                "isMine":.flag(true), "takenAt":.s(String(format:"2025-07-%02dT08:00:00.000Z",max(1,29 - i)))]
            tables["photos", default: []].append(item)
        }
        tables["albums"]?[0]["photoCount"] = .number(Double(1 + postcards.count - (postcards.count > 4 ? 1 : 0)))
        if populated {
            let recipe: Fields = ["id":"pie","kind":"collection","collectionCategory":"recipe","title":"Сливовый пирог",
                                  "details":.object(["servings":.number(4),"prepMinutes":.number(45),"favorite":.flag(true),
                                       "ingredients":.list([.object(["name":"Сливы","quantity":"400","unit":"г"]),
                                                            .object(["name":"Мука","quantity":"160","unit":"г"]),
                                                            .object(["name":"Яйца","quantity":"2","unit":"шт"])]),
                                       "steps":.list(["Взбейте яйца и вмешайте муку.","Разложите сливы и испеките пирог."])])]
            tables["entries", default: []].append(recipe)
            let today = Value.s(Dates.day(Date()))
            tables["expense"] = [
                ["id":"a","title":"Обед","paidBy":"me","paidOn":today,"category":"Кафе","currency":"RUB","amount":"2200"],
                ["id":"b","title":"Поезд","paidBy":"partner","paidOn":today,"category":"Транспорт","currency":"RUB","amount":"600"],
                ["id":"c","title":"Музей","paidBy":"partner","paidOn":today,"category":"Досуг","currency":"EUR","amount":"18.50"]]
        }
        tables["itinerary"] = [["id":"walk","tripId":.s(journey),"title":"Прогулка по набережной",
                                 "location":"Сочи","tripDate":.s(Dates.day(Date())),"completed":.flag(false)]]
        tables["packing"] = [["id":"bag","tripId":.s(journey),"title":"Купальник","ready":.flag(true)],
                             ["id":"bag2","tripId":.s(journey),"title":"Книга","ready":.flag(false)]]
        tables["task"] = [["id":"check","tripId":.s(journey),"title":"Подтвердить бронь","completed":.flag(false)],
                          ["id":"extra","title":"Продлить страховку","completed":.flag(false)]]
        tables["items"] = [["id":"gift", "title":"Билеты в театр", "category":"other", "priority":.number(2),
                             "visibility":"partner", "isMine":.flag(false), "status":"want"]]
        tables["preferences"] = [["id":"choice", "categoryKey":"other", "categoryLabel":"Люблю", "answer":"Полевые цветы",
                                   "visibility":"partner", "isMine":.flag(false)]]
        tables["notifications"] = [["id":"news","kind":"event","title":"Сегодня вечером","body":"Ужин на набережной",
                                     "calendar_event_id":.s(event), "target_date":.s(Dates.day(Date()))]]
    }

    func setOffline(_ value: Bool) { offline = value }
    func cancel() {}
    func revokeMembership() { paired = false }
    func populateAlbum(_ count: Int) {
        for index in 0..<count {
            let id = UUID().uuidString.lowercased()
            let path = "/api/couples/photos/" + id
            tables["photos", default: []].append(["id":.s(id),"url":.s(path),"thumbnailUrl":.s(path + "?variant=thumbnail"),
                "caption":.s("Кадр \(index + 1)"),"albumIds":index.isMultiple(of: 3) ? .list([]) : .list([.s(album)]),"visibility":index.isMultiple(of: 3) ? "private" : "shared",
                "isFavorite":.flag(index.isMultiple(of: 7)),"isMine":.flag(true)])
        }
    }

    private func answer(_ body: Fields = [:], _ status: Int = 200) throws -> Reply {
        Reply(status: status, data: try JSONEncoder().encode(body))
    }

    private func list(_ table: String) -> Value { .list(tables[table, default: []].map(Value.object)) }

    private func read(_ r: Resource, params: [String: String]) throws -> Reply {
        let owner = couple["role"] == "owner"
        let people: [Value] = [.object(["user_id":"me", "display_name":profile["displayName"] ?? "Анна", "role":owner ? "owner" : "member"]),
                               .object(["user_id":"partner", "display_name":"Миша", "role":owner ? "member" : "owner"])]
        if !paired && r.rawValue.hasPrefix("couples/") && r != .mine { return try answer([:], 403) }
        switch r {
        case .me: return try answer(["user":.object(["id":"me","email":"anna@example.invalid","display_name":"Анна"])])
        case .mine: return try answer(["couple":paired ? .object(couple) : .null, "members":.list(paired ? Array(people.prefix(solo ? 1 : 2)) : [])])
        case .profile: return try answer(["profile":.object(profile)])
        case .invite: return try answer(["active":.flag(invited)])
        case .home:
            let days = Dates.days(from: Dates.parse("2024-06-14")!, through: Date())
            return try answer(["couple":.object(couple), "daysTogether":.number(Double(days)),
                               "daysFromRelationshipStart":.flag(true), "relationshipStartDate":"2024-06-14",
                               "nextEvents":list("events"), "recentMemories":.list(tables["photos", default: []].filter { $0["visibility"] == "shared" }.prefix(3).map(Value.object)), "nextTasks":.list([])])
        case .entries:
            let rows = tables["entries", default: []].filter { row in
                row["kind"]?.text == params["kind"] &&
                (params["category"] == nil || params["category"] == row["collectionCategory"]?.text)
            }
            return try answer(["entries":.list(rows.map(Value.object)), "habitCompletions":list("habitCompletions")])
        case .photos:
            let photos = tables["photos", default: []].filter { row in
                if let albumID = params["albumId"], row["albumIds"]?.items.contains(.s(albumID)) != true { return false }
                if let scope = params["scope"], row["visibility"]?.text != scope { return false }
                if params["favorite"] == "1" && row["isFavorite"] != .flag(true) { return false }
                if params["tripOnly"] == "1" && row["albumIds"]?.items.contains(.s(album)) != true { return false }
                if let q = params["q"], row["caption"]?.text.localizedCaseInsensitiveContains(q) != true { return false }
                if let month = params["month"], row["takenAt"]?.text.hasPrefix(month) != true { return false }
                return true
            }
            let start = max(0, Int(params["cursor"] ?? "") ?? 0)
            let page = photos.dropFirst(start).prefix(24)
            let after = start + page.count
            return try answer(["photos":.list(page.map(Value.object)), "nextCursor":after < photos.count ? .s(String(after)) : .null])
        case .albums: return try answer(["albums":list("albums")])
        case .events: return try answer(["events":list("events")])
        case .dates: return try answer(["dates":list("dates"),"children":list("children")])
        case .shopping, .tasks: return try answer(["lists":list(r.rawValue)])
        case .preferences: return try answer(["preferences":list("preferences")])
        case .wishes: return try answer(["items":list("items")])
        case .surprises: return try answer(["plannedItemIds":.list(planned.map(Value.s))])
        case .trips: return try answer(["trips":list("trips"),"itinerary":list("itinerary"),
                                         "bookings":list("booking"),"packing":list("packing"),"tasks":list("task")])
        case .finance:
            let expenses = tables["expense", default: []].filter { row in
                guard let trip = params["tripId"] else { return true }
                return row["tripId"]?.text == trip
            }
            return try answer(["members":.list([.object(["userId":"me","displayName":"Анна"]),
                                                  .object(["userId":"partner","displayName":"Миша"])]),
                               "expenses":.list(expenses.map(Value.object)),"budgets":list("budget"),"settlements":list("settlement"),
                               "balances":.list([]),"categories":.list(["food","other"])])
        case .notices:
            let count = tables["notifications", default: []].filter { $0["read_at"] == nil }.count
            return try answer(["notifications":list("notifications"),"settings":.object(settings),"unreadCount":.number(Double(count))])
        case .deletion: return try answer(["available":.flag(false)])
        default: return try answer([:], 404)
        }
    }

    func execute(_ request: URLRequest) async throws -> Reply {
        if offline { throw Failure.offline }
        guard let url = request.url, url.host == ServiceEnvironment.mock.host else { throw Failure.blocked }
        let path = url.path
        let method = request.httpMethod ?? "GET"
        let args = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        var params = [String:String]()
        for item in args { params[item.name] = item.value }
        var body = (try? JSONDecoder().decode(Fields.self, from: request.httpBody ?? Data())) ?? [:]
        let uuid = UUID().uuidString.lowercased()
        let provided = body["id"]?.text ?? ""
        let id = provided.isEmpty ? (params["id"] ?? uuid) : provided
        let action = body["action"]?.text
        if path.hasPrefix("/api/couples/photos/") || (path == Resource.avatar.path || path == Resource.wishImage.path) && method == "GET" {
            guard signedIn else { return try answer([:], 401) }
            if path.hasPrefix("/api/couples/photos/") && !paired { return try answer([:], 403) }
            if let file = images[params["itemId"] ?? url.lastPathComponent] { return Reply(status: 200, data: file.bytes, type: file.type) }
            if let demoImage { return Reply(status: 200, data: demoImage, type: "image/jpeg") }
            return try answer([:], 404)
        }
        guard let r = Resource(rawValue: String(path.dropFirst(5))) else { return try answer([:], 404) }
        if r == .check { return try answer(["accountExists":.flag(body["email"] == "anna@example.invalid")]) }
        if r == .login || r == .verify {
            signedIn = true
            var result = try answer(["success":.flag(true)])
            let random = (uuid + UUID().uuidString.lowercased()).replacingOccurrences(of: "-", with: "")
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.timeZone = TimeZone(secondsFromGMT: 0)
            formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
            let expiry = formatter.string(from: Date().addingTimeInterval(86400))
            result.cookie = "two_session=\(random); Path=/; Expires=\(expiry); HttpOnly; Secure; SameSite=Lax"
            return result
        }
        if r.anonymous { return try answer(["success":.flag(true)]) }
        guard signedIn && request.value(forHTTPHeaderField: "Cookie") != nil else { return try answer([:], 401) }
        if (r == .invite || (r == .mine && method != "GET")) && couple["role"] != "owner" { return try answer([:], 403) }
        if !paired && r.rawValue.hasPrefix("couples/") && ![Resource.mine, .join, .create].contains(r) { return try answer([:], 403) }
        if r == .home && slowHome {
            slowHome = false
            try await Task.sleep(nanoseconds: 9_000_000_000)
        }
        if method == "GET" { return try read(r, params: params) }
        switch r {
        case .logout: signedIn = false
        case .create, .join: solo = r == .create; paired = true; if let name = body["name"] { couple["name"] = name }
        case .mine:
            if let name = body["name"] { couple["name"] = name }
            if let item = body["photoId"] { couple["coverPhotoUrl"] = .s(Resource.photos.path + "/" + item.text) }
        case .leave: paired = false
        case .avatar:
            images["avatar"] = nil
            profile["avatarUrl"] = nil
        case .wishImage:
            if let item = params["itemId"], let index = tables["items"]?.firstIndex(where:{ $0["id"]?.text == item }) {
                images[item] = nil
                tables["items"]?[index]["imageUrl"] = nil
            }
        case .profile: profile.merge(body) { _, latest in latest }
        case .invite:
            invited = method == "POST"
            if invited { return try answer(["code":"ПРИМЕР","link":"https://mock.two.invalid/setup","expiresInDays":.number(1)]) }
        case .notices:
            if let fields = body["settings"]?.fields { settings = fields }
            if action == "read-all" || action == "read" {
                tables["notifications"] = tables["notifications"]?.map { row in
                    var next = row
                    if action == "read-all" || row["id"]?.text == id { next["read_at"] = .s(Dates.instant(Date())) }
                    return next
                }
            }
        case .surprises:
            if let item = body["itemId"]?.text { planned.insert(item) }
            if let item = params["itemId"] { planned.remove(item) }
        case .change: break
        default:
            let names: [Resource:String] = [.entries:"entries", .dates:"dates", .events:"events", .albums:"albums",
                .photos:"photos", .trips:"trips", .wishes:"items", .preferences:"preferences",
                .tasks:r.rawValue, .shopping:r.rawValue]
            var table = names[r]
            if r == .finance { table = body["kind"]?.text ?? params["kind"] }
            if r == .tripItems { table = body["type"]?.text ?? params["type"] }
            if r == .tripItems && table == "task" {
                if let task = body["taskId"] {
                    guard let i = tables["task"]?.firstIndex(where: { $0["id"] == task && $0["tripId"] == nil }),
                          let trip = body["tripId"] else { return try answer([:],404) }
                    tables["task"]?[i]["tripId"] = trip
                    return try answer(["success":.flag(true)])
                }
                if method == "DELETE" {
                    guard let i = tables["task"]?.firstIndex(where: { $0["id"]?.text == id && $0["tripId"]?.text == params["tripId"] })
                    else { return try answer([:],404) }
                    tables["task"]?[i]["tripId"] = nil
                    return try answer(["success":.flag(true)])
                }
            }
            if action == "child" || params["type"] == "child" { table = "children" }
            guard let table else { throw Failure.unavailable }
            if r == .events {
                if method == "DELETE", params["scope"] == "series", params["occurrenceStart"] != nil { return try answer([:], 400) }
                if method == "DELETE", params["scope"] == "one" || params["scope"] == "future" { throw Failure.unavailable }
                body["occurrenceStart"] = body["startsAt"]
                body["occurrenceEnd"] = body["endsAt"]
                body["canEdit"] = .flag(true)
            }
            if r == .entries {
                if body["createCalendarEvent"] == .flag(true) {
                    throw Failure.input("Одновременное создание записи и события требует подключения к серверу.")
                }
                let details = body["details"]?.fields
                if let list = details?["shoppingListId"] { body["shoppingListId"] = list }
                if let list = details?["taskListId"] { body["taskListId"] = list }
            }
            if r == .dates {
                body["show_in_calendar"] = body["showInCalendar"]
                body["eventDate"] = body["date"]; body["birthday"] = body["date"]; body["display_name"] = body["name"]
            }
            if action == "archive" || action == "restore" { body["status"] = action == "archive" ? "archived" : "planned" }
            if r == .entries, let flag = body["completed"] { body["completedAt"] = flag == .flag(true) ? .s(Dates.instant(Date())) : .null }
            if r == .wishes && body["status"] == nil { body["status"] = "want" }
            body["id"] = .s(id)
            var rows = tables[table, default: []]
            if action == "toggle-habit-completion", let date = body["completionDate"] {
                let match: Fields = ["habitId":.s(id),"userId":"me","completionDate":date]
                var days = tables["habitCompletions", default:[]]
                if let i = days.firstIndex(of:match) { days.remove(at:i) } else { days.append(match) }
                tables["habitCompletions"] = days
                return try answer(["success":.flag(true)])
            }
            if action == "move", let i = rows.firstIndex(where:{ $0["id"]?.text == id }) {
                let j = i + (body["direction"] == "up" ? -1 : 1)
                if rows.indices.contains(j) { rows.swapAt(i,j) }
                tables[table] = rows
                return try answer(["success":.flag(true)])
            }
            if action == "toggle-checklist", let index = Int(body["index"]?.text ?? ""),
               let i = rows.firstIndex(where:{ $0["id"]?.text == id }) {
                var details = rows[i]["details"]?.fields ?? [:]
                var checks = details["checklist"]?.items ?? []
                guard checks.indices.contains(index) else { throw Failure.invalid }
                var item = checks[index].fields
                item["done"] = .flag(item["done"] != .flag(true))
                checks[index] = .object(item)
                details["checklist"] = .list(checks)
                body["details"] = .object(details)
            }
            if action == "album-link", let album = body["albumId"], let i = rows.firstIndex(where:{ $0["id"]?.text == id }) {
                var links = rows[i]["albumIds"]?.items.filter { $0 != album } ?? []
                if body["operation"] == "add" { links.append(album) }
                body["albumIds"] = .list(links)
            }
            if let action, ["transfer-ingredients","clear-shopping-completed","schedule-calendar","unlink-calendar","rate-media"].contains(action) {
                throw Failure.input("Это действие требует серверной обработки и недоступно в демонстрации.")
            }
            if method == "DELETE" { rows.removeAll { $0["id"]?.text == id } }
            else if let index = rows.firstIndex(where: { $0["id"]?.text == id }) {
                rows[index].merge(body) { _, new in new }
            } else {
                body["isMine"] = .flag(true)
                rows.insert(body, at: 0)
            }
            tables[table] = rows
        }
        return try answer(["success":.flag(true)])
    }

    func insert(_ image: MediaFile, target: MediaTarget, caption: String, date: Date?) {
        let id = UUID().uuidString.lowercased()
        switch target {
        case .gallery(let metadata):
            images[id] = image
            var row: Fields = ["id":.s(id),"caption":.s(caption),"takenAt":.optional(date.map(Dates.instant)),
                               "url":.s(Resource.photos.path + "/" + id),"isFavorite":.flag(false),"isMine":.flag(true),
                               "visibility":metadata["visibility"] ?? "private"]
            if let entry = metadata["entryId"], let index = tables["entries"]?.firstIndex(where:{ $0["id"] == entry }) {
                tables["entries"]?[index]["recipePhotoId"] = .s(id)
                row["entryId"] = entry
            }
            if let albumID = metadata["albumId"] { row["albumIds"] = .list([albumID]) }
            tables["photos", default: []].insert(row, at: 0)
        case .avatar: images["avatar"] = image; profile["avatarUrl"] = .s(Resource.avatar.path)
        case .wish(let item):
            if let index = tables["items"]?.firstIndex(where:{ $0["id"]?.text == item }) {
                images[item] = image
                tables["items"]?[index]["imageUrl"] = .s(Resource.wishImage.path + "?itemId=" + item)
            }
        }
    }
}
#endif
