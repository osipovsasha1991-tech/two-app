#if TWO_MOCK || SWIFT_PACKAGE
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// In-memory fixture backend. It has no reference to HTTPS, a shared cookie store or a real account.
actor MockServer: Transport {
    private var sharedBudget: BudgetReply.Record?
    private var personalBudget: BudgetReply.Record?
    private var offline: Bool
    var chatFixture: MockConversation?
    private var solo = false
    private var paired: Bool
    private var signedIn = false
    private var isolatedGuest = false
    private var slowHome = false
    private let homeResponse = AsyncStream<Void>.makeStream()
    private(set) var waitingForHome = false

    func deliverHome() {
        slowHome = false
        homeResponse.continuation.finish()
    }

    private var tables: [String: [Fields]] = [:]
    #if SWIFT_PACKAGE
    func fixture(_ key:String,rows:[Fields]) { tables[key] = rows }
    func archiveChat() { chatFixture?.archived = true }
    #endif
    private var images: [String: MediaFile] = [:]
    private var demoImage: Data?
    private var profile: Fields = ["id":"me", "displayName":"Анна", "city":"Казань",
                                   "birthday":"1998-06-18", "birthdayVisibility":"partner", "gender":"woman"]
    private var couple: Fields = ["id":"pair", "name":"Наш дом", "role":"owner", "created_at":"2024-06-14"]
    private var messagePrefs = MessagePrefs(enabled:true,sounds:false)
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
         postcards: [Data] = [], populated: Bool = false, owner: Bool = true, chat: Bool = false, longChat: Bool = false) {
        if chat { chatFixture = MockConversation(long:longChat) }
        self.slowHome = slowHome
        self.offline = offline
        self.paired = paired
        if populated && paired {
            let today = Dates.day(Date())
            let day = Int(today.suffix(2)) ?? 1
            var plan = BudgetSchedule(shared: true, start: String(today.prefix(7)))
            plan.income[0] = .init(amount: "80000", parts: [.init(day: 1, pct: 100)], skipped: false)
            plan.income[1] = .init(amount: "60000", parts: [.init(day: 1, pct: 100)], skipped: false)
            plan.bills = [
                .init(cat: 4, name: "Аренда", owner: 2, sum: "54000", day: 1),
                .init(cat: 1, name: "Интернет", sum: "900", day: day),
            ]
            plan.debts = [
                .init(
                    name: "Автокредит", owner: 1, amount: "165000", sum: "16500",
                    next: plan.start + "-01", end: BudgetSchedule.month(plan.start, 9) + "-01")
            ]
            plan.goal = .init(name: "Отпуск у моря", sum: "20000", target: "120000", saved: "60000", day: 31)
            sharedBudget = .init(revision: UUID().uuidString, plan: plan)
            var personal = BudgetSchedule(shared: false, start: plan.start)
            personal.income[0] = plan.income[0]
            personal.bills = [.init(cat: 5, name: "Фитнес", sum: "3500", day: day)]
            personalBudget = .init(revision: UUID().uuidString, plan: personal)
        }
        if !owner { couple["role"] = "member" }
        demoImage = image
        let date = Dates.instant(Dates.calendar().nextDate(after: Date(), matching: DateComponents(hour: 20, minute: 30), matchingPolicy: .nextTime) ?? Date())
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
            tables[Resource.shopping.rawValue] = [["id":"market","name":"К завтраку"]]
            let orders: [Fields] = [
                ["id":"pear","title":"Груши","kind":"collection","collectionCategory":"shopping","shoppingListId":"market","shoppingListName":"К завтраку",
                 "details":.object(["shoppingListId":"market","productCategory":"Фрукты","quantity":"2","unit":"кг","price":"340.50","currency":"RUB"])],
                ["id":"fig","title":"Инжир","kind":"collection","collectionCategory":"shopping","shoppingListId":"market","shoppingListName":"К завтраку",
                 "details":.object(["shoppingListId":"market","productCategory":"Фрукты","price":"4.90","currency":"EUR","purchased":.flag(true)])],
                ["id":"flour","title":"Мука","kind":"collection","collectionCategory":"shopping","shoppingListId":"market","shoppingListName":"К завтраку",
                 "details":.object(["shoppingListId":"market","productCategory":"Выпечка","quantity":"500","unit":"г","price":"90","currency":"RUB"])],
                ["id":"book","kind":"collection","collectionCategory":"media","title":"Маленький принц","description":"[Книга]",
                 "details":.object(["mediaStatus":"watching","ratings":.object(["partner":.number(5)])])],
                ["id":"pack","kind":"collection","collectionCategory":"task","title":"Подготовиться к поездке",
                 "details":.object(["priority":"high","dueDate":"2024-06-15","assignee":"me","status":"open","reminderDaysBefore":.number(1),
                      "checklist":.list([.object(["text":"Проверить билеты","done":.flag(false)])])])],
                ["id":"walk","kind":"habit","title":"Прогулка вдвоём","details":.object(["frequency":"daily"])],
                ["id":"goal","kind":"goal","title":"Накопить на поездку","details":.object(["progress":.number(40),
                   "milestones":.list([.object(["text":"Отложить на билеты","done":.flag(true)])]),
                   "history":.list([.object(["changedAt":.s(Dates.instant(Date())),"progress":.number(40)])])])]
            ]
            tables["entries", default:[]].append(contentsOf:orders)
            tables["habitCompletions"] = (1...4).map { offset in
                let day = Dates.calendar().date(byAdding:.day,value:-offset,to:Date())!
                return ["habitId":"walk","userId":"me","completionDate":.s(Dates.day(day))]
            }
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
        if chat {
            let id = MockConversation.listID
            tables[Resource.shopping.rawValue,default:[]].append(["id":.s(id),"name":"Для дома"])
            for index in 0..<3 {
                tables["entries",default:[]].append(["id":.s("d61ea473-00fe-43a8-88e7-25402d35000\(index)"),"title":.s(["Хлеб","Молоко","Яблоки"][index]),
                    "kind":"collection","collectionCategory":"shopping","shoppingListId":.s(id),"shoppingListName":"Для дома",
                    "details":.object(["shoppingListId":.s(id),"currency":"RUB","purchased":.flag(false)])])
            }
        }
        tables["notifications"] = [["id":"news","kind":"event","title":"Сегодня вечером","body":"Ужин на набережной",
                                     "calendar_event_id":.s(event), "target_date":.s(Dates.day(Date()))]]
    }

    func withdrawList() { tables[Resource.shopping.rawValue]?.removeAll { $0["id"]?.text == MockConversation.listID } }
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
        case .me: return try answer(["messagingEnabled":.flag(chatFixture != nil),"messengerPush":.flag(chatFixture != nil),"user":.object(["id":"me","email":"anna@example.invalid","display_name":"Анна"])])
        case .mine: return try answer(["couple":paired ? .object(couple) : .null, "members":.list(paired ? Array(people.prefix(solo ? 1 : 2)) : [])])
        case .profile: return try answer(["profile":.object(profile)])
        case .invite: return try answer(["active":.flag(invited)])
        case .home:
            let days = Dates.days(from: Dates.parse("2024-06-14")!, through: Date())
            var summary: Fields = ["couple":.object(couple), "daysTogether":.number(Double(days)),
                               "daysFromRelationshipStart":.flag(true), "relationshipStartDate":"2024-06-14",
                               "nextEvents":list("events"), "recentMemories":.list(tables["photos", default: []].filter { $0["visibility"] == "shared" }.prefix(3).map(Value.object)), "nextTasks":.list([])]
            if tables["expense"] != nil {
                summary["nextTrip"] = .object(["id":.s(journey),"tripId":.s(journey),"title":"У моря","startsAt":.s(Dates.day(Date())),"daysUntil":.number(0)])
                summary["nextTasks"] = .list(tables["entries",default:[]].filter {
                    $0["collectionCategory"] == "task" && $0["details"]?.fields["status"] != "done"
                }.prefix(3).map { row in .object(row.merging(row["details"]?.fields ?? [:]) { current,_ in current }) })
                summary["partnerWishlist"] = .list(tables["items",default:[]].filter { $0["visibility"] == "partner" && $0["isMine"] == .flag(false) && $0["status"] == "want" }.map(Value.object))
                summary["suggestions"] = .list([.object(["category":"Люблю","answer":"Полевые цветы"])])
                let groups = Dictionary(grouping:tables["expense",default:[]],by:{ $0["currency"]?.text ?? "" })
                summary["financeOverview"] = .list(groups.keys.sorted().map { key in
                    let rows = groups[key] ?? []
                    let total = rows.reduce(Decimal.zero) { $0 + (Decimal(string: $1["amount"]?.text ?? "") ?? 0) }
                    return .object(["currency":.s(key),"expenseCount":.number(Double(rows.count)),"amount":.s(total.description)])
                })
                let day = Dates.calendar().date(byAdding:.year,value:-1,to:Date()) ?? Date()
                summary["onThisDay"] = .list([.object(["id":.s(photo),"url":.s("/api/couples/photos/"+photo),"taken_at":.s(Dates.instant(day)),"caption":"Утро у моря"])])
            }
            return try answer(summary)
        case .entries:
            let rows = tables["entries", default: []].filter { row in
                row["kind"]?.text == params["kind"] &&
                (params["category"] == nil || params["category"] == row["collectionCategory"]?.text) &&
                (params["shoppingListId"] == nil || params["shoppingListId"] == row["shoppingListId"]?.text)
            }
            return try answer(["entries":.list(rows.dropFirst(max(0,Int(params["offset"] ?? "") ?? 0)).prefix(200).map(Value.object)), "habitCompletions":list("habitCompletions")])
        case .photos:
            let photos = tables["photos", default: []].filter { row in
                if let photo = params["photoId"], row["id"]?.text != photo { return false }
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
        case .albums:
            let photos = tables["photos",default:[]]
            let folders = tables["albums",default:[]].map { row -> Value in
                var item = row
                let linked = photos.filter { $0["visibility"] == item["visibility"] && $0["albumIds"]?.items.contains(item["id"] ?? .null) == true }
                item["photoCount"] = .number(Double(linked.count))
                let preview = linked.first { $0["id"] == item["coverPhotoId"] } ?? linked.randomElement()
                item["coverUrl"] = preview?["thumbnailUrl"] ?? preview?["url"]
                return .object(item)
            }
            return try answer(["albums":.list(folders)])
        case .events:
            let from = Dates.parse(params["from"]) ?? Dates.range(containing:Date()).start
            let to = Dates.parse(params["to"]) ?? Dates.range(containing:Date()).end
            guard from < to else { return try answer([:],400) }
            let photos = tables["photos",default:[]]
            let rows = tables["events",default:[]].compactMap(MockSeries.init).flatMap { $0.expand(from,to,photos:photos) }
            return try answer(["events":.list(rows.map(Value.object))])
        case .dates: return try answer(["dates":list("dates"),"children":list("children")])
        case .shopping:
            let lists = tables[r.rawValue,default:[]].map { row -> Value in
                var row = row
                let items = tables["entries",default:[]].filter { $0["shoppingListId"] == row["id"] }
                row["itemCount"] = .number(Double(items.count))
                row["purchasedCount"] = .number(Double(items.filter { !($0["completedAt"]?.text ?? "").isEmpty || $0["details"]?.fields["purchased"] == .flag(true) }.count))
                return .object(row)
            }.sorted { ($0.fields["name"]?.text ?? "") < ($1.fields["name"]?.text ?? "") }
            return try answer(["lists":.list(lists)])
        case .tasks: return try answer(["lists":list(r.rawValue)])
        case .preferences: return try answer(["preferences":list("preferences")])
        case .wishes: return try answer(["items":list("items")])
        case .surprises: return try answer(["plannedItemIds":.list(planned.map(Value.s))])
        case .trips: return try answer(["trips":list("trips"),"itinerary":list("itinerary"),
                                         "bookings":list("booking"),"packing":list("packing"),"tasks":list("task")])
        case .finance:
            let utc = Dates.day(Date(),zone:TimeZone(secondsFromGMT:0)!)
            let length = ["month":7,"year":4][params["period"] ?? "month"] ?? 0
            let expenses = tables["expense", default: []].filter { row in
                if let day = row["paidOn"]?.text, day.prefix(length) != utc.prefix(length) { return false }
                guard let trip = params["tripId"] else { return true }
                return row["tripId"]?.text == trip
            }
            return try answer(["members":.list([.object(["userId":"me","displayName":"Анна"]),
                                                  .object(["userId":"partner","displayName":"Миша"])]),
                               "expenses":.list(expenses.map(Value.object)),"budgets":list("budget"),"settlements":.list(tables["settlement",default:[]].map { row in .object(row.filter { $0.key != "id" }) }),
                               "balances":.list([]),"categories":.list(["food","other"])])
        case .notices:
            let count = tables["notifications", default: []].filter { $0["read_at"] == nil }.count
            let prefs:Value = chatFixture == nil ? .null : .object(["enabled":.flag(messagePrefs.enabled),"sounds":.flag(messagePrefs.sounds)])
            return try answer(["notifications":list("notifications"),"settings":.object(settings),"messages":prefs,"unreadCount":.number(Double(count))])
        case .deletion: return try answer(["available":.flag(false)])
        default: return try answer([:], 404)
        }
    }

    private func eventChange(_ method: String, _ id: String, _ body: Fields, _ params: [String:String]) throws -> Reply {
        var rows = tables["events", default:[]]
        let index = rows.firstIndex { $0["id"]?.text == id }
        let deleting = method == "DELETE"
        if method != "POST" && index == nil { return try answer([:],404) }
        let scope = (deleting ? params["scope"] : body["editScope"]?.text) ?? "series"
        var next = index.map { rows[$0] } ?? [:]
        for field in ["title","startsAt","endsAt","location","category","description","timeZone","reminders","url","allDay","recurrence","scope","visibility"] {
            if let value = body[field] { next[field] = value }
        }
        if body["recurrence"] != nil {
            for field in ["endsAt","location","url"] { next[field] = body[field] }
        }
        next["id"] = .s(id)
        next["canEdit"] = .flag(true)
        next["occurrenceStart"] = next["startsAt"]
        next["occurrenceEnd"] = next["endsAt"]
        if !deleting && MockSeries(next) == nil { return try answer([:],400) }
        if scope == "series" {
            if deleting, let index {
                guard params["occurrenceStart"] == nil else { return try answer([:],400) }
                rows.remove(at:index)
            } else if let index { rows[index] = next } else { rows.append(next) }
        } else {
            guard let index, let series = MockSeries(rows[index]),
                  let key = deleting ? params["occurrenceStart"] : body["splitAt"]?.text,
                  series.valid(key), let anchor = Dates.parse(key) else { return try answer([:],400) }
            if scope == "one" {
                var edits = rows[index]["_exceptions"]?.fields ?? [:]
                if !deleting && edits[key] == .null { return try answer([:],409) }
                let keys = ["title","description","category","startsAt","endsAt","allDay","location","url","reminders","timeZone"]
                var override = next.filter { keys.contains($0.key) }
                if override["endsAt"] == nil { override["endsAt"] = .null }
                edits[key] = deleting ? .null : .object(override)
                rows[index]["_exceptions"] = .object(edits)
            } else if scope == "future" {
                let zone = series.calendar.timeZone
                let split = Dates.day(anchor, zone:zone)
                guard (deleting ? params["occurrenceDate"] : body["splitDate"]?.text) == split,
                      deleting || next["recurrence"]?.fields["frequency"]?.text != "none" else { return try answer([:],400) }
                if Dates.instant(series.base) == key {
                    if deleting { rows.remove(at:index) } else { rows[index] = next }
                } else {
                    var rule = rows[index]["recurrence"]?.fields ?? [:]
                    let prior = series.calendar.date(byAdding:.day,value:-1,to:anchor)!
                    rule["until"] = .s(Dates.day(prior,zone:zone))
                    rows[index]["recurrence"] = .object(rule)
                    if !deleting {
                        guard let newer = MockSeries(next), (newer.until ?? "9999") >= split else { return try answer([:],400) }
                        next["_exceptions"] = nil
                        next["id"] = .s(UUID().uuidString.lowercased())
                        rows.append(next)
                    }
                }
            } else { return try answer([:],400) }
        }
        tables["events"] = rows
        return try answer(["success":.flag(true)])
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
            guard signedIn && !isolatedGuest else { return try answer([:], 401) }
            if path.hasPrefix("/api/couples/photos/") && !paired { return try answer([:], 403) }
            if let file = images[params["itemId"] ?? url.lastPathComponent] { return Reply(status: 200, data: file.bytes, type: file.type) }
            if let demoImage { return Reply(status: 200, data: demoImage, type: "image/jpeg") }
            return try answer([:], 404)
        }
        if path == "/api/circles" {
            guard signedIn && !isolatedGuest else { return try answer([:],401) }
            if request.url?.query?.contains("options=") == true {
                return try answer(["account":"me","ready":.flag(true),
                    "friends":.list([.object(["id":"vera","name":"Вера"])]),
                    "albums":.list([]),"images":.list([]),"wishes":.list([]),"lists":.list([])])
            }
            let room: Fields = ["id":"party","seat":"anna","title":"День рождения","kind":"event",
                "organizer":"Вера","answer":"waiting","place":"Парк","version":.number(1),
                "dates":.list(["2027-07-17T15:00:00.000Z"]),"votes":.list([]),"owner":.flag(false),
                "additions":.flag(false),"future":.flag(false),"chatting":.flag(false),"unread":.flag(false)]
            if action == "answer", let answer = body["answer"] { tables["circle"] = [room.merging(["answer":answer]) { _,new in new }] }
            var result: Fields = ["account":"me","rooms":.list([.object(tables["circle"]?.first ?? room)])]
            if body["room"] != nil || request.url?.query?.contains("room=") == true {
                result["current"] = "party"
                result["detail"] = .object(["guests":.list([]),"members":.list([]),"photos":.list([]),"notes":.list([]),"debts":.list([])])
            }
            return try answer(result)
        }
        if path == "/api/contacts" {
            guard signedIn && !isolatedGuest else { return try answer([:],401) }
            let card: Fields = ["name":"Анна","handle":"anna","avatar":"🌿","inbox":"links"]
            let friend: Fields = ["name":"Вера","avatar":"🌷","kind":"friend","id":"vera","sharePair":.flag(false)]
            let person: Fields = ["name":"Олег","avatar":"🌊","kind":"incoming","id":"oleg"]
            if action == "accept" { tables["friends"] = [friend,person.merging(["kind":"friend"]) { _,new in new }] }
            if action == "save", let profile = body["profile"] { tables["card"] = [profile.fields] }
            let contacts = tables["friends"] ?? [friend,person]
            return try answer(["account":"me","profile":.object(tables["card"]?.first ?? card),
                              "hasLink":.flag(false),"canPair":.flag(true),"blocked":.list([]),
                              "contacts":.list(contacts.map(Value.object))])
        }
        if path.hasPrefix("/api/messaging/") {
            guard signedIn && paired && !isolatedGuest && !solo, let chatFixture,
                  request.value(forHTTPHeaderField:"X-Two-Account") == "me" else { return try answer([:],403) }
            return try chatFixture.answer(request,params:params,fields:body,tables:&tables)
        }
        if path == "/api/finance/schedule" {
            guard signedIn && !isolatedGuest && request.value(forHTTPHeaderField: "Cookie") != nil else {
                return try answer([:], 401)
            }
            let association = paired && !solo ? "mock-pair" : nil
            if method != "GET" {
                let shared = body["scope"]?.text == "couple"
                let old = shared ? sharedBudget : personalBudget
                guard body["viewer"]?.text == "me", old?.revision == body["revision"]?.text,
                    !shared || (association != nil && body["association"]?.text == association)
                else { return try answer([:], 409) }
                var replacement: BudgetReply.Record?
                if method == "PUT" {
                    let bytes = try JSONEncoder().encode(body["plan"])
                    replacement = .init(
                        revision: uuid, plan: try JSONDecoder().decode(BudgetSchedule.self, from: bytes))
                } else if method == "PATCH", var plan = old?.plan {
                    let bytes = try JSONEncoder().encode(body)
                    let mark = try JSONDecoder().decode(BudgetPayment.self, from: bytes)
                    try mark.apply(to: &plan)
                    replacement = .init(revision: uuid, plan: plan)
                } else if method != "DELETE" {
                    return try answer([:], 400)
                }
                if shared { sharedBudget = replacement } else { personalBudget = replacement }
            }
            let result = BudgetReply(
                viewer: "me", association: association, partner: association == nil ? nil : "Миша",
                personal: personalBudget, couple: association == nil ? nil : sharedBudget)
            return Reply(status: 200, data: try JSONEncoder().encode(result))
        }
        guard let r = Resource(rawValue: String(path.dropFirst(5))) else { return try answer([:], 404) }
        if r == .check { return try answer(["accountExists":.flag(body["email"] == "anna@example.invalid")]) }
        if r == .login || r == .verify {
            isolatedGuest = body["email"] == "guest@example.invalid"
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
        if isolatedGuest && r != .logout {
            if r == .me && method == "GET" {
                return try answer(["user":.object(["id":"guest","email":"guest@example.invalid","display_name":"Гость"])])
            }
            if r == .mine && method == "GET" { return try answer(["couple":.null, "members":.list([])]) }
            return try answer([:], 403)
        }
        if (r == .invite || (r == .mine && method != "GET")) && couple["role"] != "owner" { return try answer([:], 403) }
        if !paired && r.rawValue.hasPrefix("couples/") && ![Resource.mine, .join, .create].contains(r) { return try answer([:], 403) }
        if r == .home && slowHome {
            // Synchronize the synthetic response with the test instead of racing a fixed delay.
            waitingForHome = true
            defer { waitingForHome = false }
            for await _ in homeResponse.stream {}
            try Task.checkCancellation()
            guard signedIn else { throw Failure.unauthorized }
            if offline { throw Failure.offline }
        }
        if method == "GET" { return try read(r, params: params) }
        switch r {
        case .logout: signedIn = false
        case .create, .join: solo = r == .create; paired = true; if let name = body["name"] { couple["name"] = name }
        case .mine:
            if let name = body["name"] { couple["name"] = name }
            if let item = body["photoId"] { couple["coverPhotoUrl"] = .s(Resource.photos.path + "/" + item.text) }
        case .report: return try answer(["success":.flag(true)])
        case .leave, .blockPartner: paired = false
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
            if action == "messages" {
                guard chatFixture != nil,case .flag(let enabled) = body["enabled"],case .flag(let sounds) = body["sounds"]
                else { return try answer([:],400) }
                messagePrefs = MessagePrefs(enabled:enabled,sounds:sounds)
                return try answer(["ok":.flag(true)])
            }
            if action == "settings" {
                guard let payload = body["settings"], let value = try? JSONDecoder().decode(NoticeSettings.self,from:JSONEncoder().encode(payload)),
                      value.payload == payload.fields, value.validHours, TimeZone(identifier:value.timeZone) != nil
                else { return try answer([:],400) }
                settings = payload.fields
            }
            if action == "read-all" || action == "read" {
                tables["notifications"] = tables["notifications"]?.map { row in
                    var next = row
                    if action == "read-all" || row["id"]?.text == id { next["read_at"] = .s(Dates.instant(Date())) }
                    return next
                }
            }
        case .surprises:
            if let item = body["itemId"]?.text {
                guard paired, tables["items"]?.contains(where: {
                    $0["id"]?.text == item && $0["isMine"] == .flag(false) &&
                    $0["visibility"] == "partner" && $0["status"] == "want"
                }) == true else { return try answer([:], 403) }
                planned.insert(item)
            }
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
            if r == .events { return try eventChange(method,id,body,params) }
            if r == .entries {
                let details = body["details"]?.fields
                if let list = details?["shoppingListId"] { body["shoppingListId"] = list }
                if let list = details?["taskListId"] { body["taskListId"] = list }
            }
            if r == .dates {
                body["show_in_calendar"] = body["showInCalendar"]
                body["eventDate"] = body["date"]; body["birthday"] = body["date"]; body["display_name"] = body["name"]
            }
            if action == "archive" || action == "restore" { body["status"] = action == "archive" ? "archived" : "planned" }
            if r == .shopping && method == "DELETE", tables["entries"]?.contains(where: { $0["shoppingListId"]?.text == id }) == true {
                guard params["deleteItems"] == "1" else { return try answer([:],409) }
                tables["entries"]?.removeAll { $0["collectionCategory"] == "shopping" && $0["shoppingListId"]?.text == id }
            }
            if r == .entries, let flag = body["completed"] {
                let old = tables[table]?.first(where:{ $0["id"]?.text == id })?["completedAt"]?.text
                body["completedAt"] = flag == .flag(true) ? .s((old?.isEmpty == false ? old : nil) ?? Dates.instant(Date())) : .null
            }
            if r == .wishes && body["status"] == nil { body["status"] = "want" }
            body["id"] = .s(id)
            var rows = tables[table, default: []]
            if (r == .wishes || r == .preferences) && method != "POST" {
                guard rows.contains(where: { $0["id"]?.text == id && $0["isMine"] == .flag(true) }) else { return try answer([:],404) }
            }
            if action == "clear-shopping-completed", let list = body["shoppingListId"], !list.text.isEmpty {
                rows.removeAll {
                    $0["collectionCategory"] == "shopping" && $0["shoppingListId"] == list &&
                    ($0["details"]?.fields["purchased"] == .flag(true) || $0["completedAt"]?.text.isEmpty == false)
                }
                tables[table] = rows
                return try answer(["success":.flag(true)])
            }
            if action == "transfer-ingredients" {
                guard let list = body["shoppingListId"],
                      let target = tables[Resource.shopping.rawValue]?.first(where:{ $0["id"] == list }),
                      let recipe = rows.first(where:{ $0["id"]?.text == id && $0["collectionCategory"] == "recipe" }),
                      let items = recipe["details"]?.fields["ingredients"]?.items,
                      let selected = body["ingredientIndexes"]?.items, !selected.isEmpty else { return try answer([:],400) }
                let indices = selected.compactMap { Int($0.text) }
                guard Set(indices).count == selected.count, indices.allSatisfy(items.indices.contains) else { return try answer([:],400) }
                for index in indices.sorted() {
                    let source = Value.number(Double(index))
                    if rows.contains(where:{ $0["details"]?.fields["sourceRecipeId"]?.text == id &&
                        $0["details"]?.fields["sourceIngredientIndex"] == source }) { continue }
                    var details = items[index].fields
                    details["sourceRecipeId"] = .s(id)
                    details["sourceIngredientIndex"] = source
                    details["shoppingListId"] = list
                    details["listName"] = target["name"]
                    rows.append(["id":.s(UUID().uuidString.lowercased()),"title":details["name"] ?? "",
                                 "kind":"collection","collectionCategory":"shopping","shoppingListId":list,
                                 "shoppingListName":target["name"] ?? "","details":.object(details)])
                }
                tables[table] = rows
                return try answer(["success":.flag(true)])
            }
            if action == "rate-media" {
                guard let i = rows.firstIndex(where:{ $0["id"]?.text == id && $0["collectionCategory"] == "media" }),
                      let rating = body["rating"], rating == .null || (1...5).contains(Int(rating.text) ?? 0)
                else { return try answer([:],400) }
                var details = rows[i]["details"]?.fields ?? [:]
                var ratings = details["ratings"]?.fields ?? [:]
                ratings["me"] = rating == .null ? nil : rating
                details["ratings"] = .object(ratings)
                body["details"] = .object(details)
            }
            if action == "schedule-calendar" || action == "unlink-calendar" || body["createCalendarEvent"] == .flag(true) {
                let current = rows.first { $0["id"]?.text == id } ?? body
                guard current["kind"] == "collection" else { return try answer([:],400) }
                if action == "unlink-calendar" { body["calendarEventId"] = .null; body["startsAt"] = .null }
                else {
                    let previous = current["calendarEventId"]?.text ?? ""
                    let eid = previous.isEmpty ? uuid : previous
                    let eventBody: Fields = ["title":current["title"] ?? "", "startsAt":body["startsAt"] ?? .null,
                        "timeZone":body["timeZone"] ?? "UTC","scope":"couple","visibility":"partner","recurrence":.object(["frequency":"none"])]
                    let reply = try eventChange(previous.isEmpty ? "POST" : "PATCH",eid,eventBody,[:])
                    guard reply.status == 200 else { return reply }
                    body["calendarEventId"] = .s(eid)
                }
            }
            if action == "toggle-habit-completion", let date = body["completionDate"] {
                let marks = tables["habitCompletions",default:[]].filter { $0["habitId"]?.text == id && $0["userId"] == "me" }
                guard let habit = rows.first(where:{ $0["id"]?.text == id && $0["kind"] == "habit" }),
                      let zone = TimeZone(identifier:body["timeZone"]?.text ?? ""), let day = Dates.parse(date.text), date.text.count == 10,
                      let today = Dates.parse(Dates.day(Date(),zone:zone)), day <= today
                else { return try answer([:],400) }
                let log = HabitLog(habit["details"]?.fields ?? [:],marks.compactMap { $0["completionDate"]?.text })
                guard log.scheduled(day) else { return try answer([:],400) }
                if !log.allows(day,today:today) { return try answer([:],409) }
                let match: Fields = ["habitId":.s(id),"userId":"me","completionDate":date]
                var days = tables["habitCompletions", default:[]]
                if let i = days.firstIndex(of:match) { days.remove(at:i) } else { days.append(match) }
                tables["habitCompletions"] = days
                return try answer(["success":.flag(true)])
            }
            if r == .photos && method == "PATCH" {
                guard let index = rows.firstIndex(where:{ $0["id"]?.text == id }) else { return try answer([:],404) }
                let item = rows[index]
                if action == "visibility" {
                    let shared = body["visibility"] == "shared"
                    guard item["isMine"] == .flag(true), shared || body["visibility"] == "private",
                          body[shared ? "confirmShare" : "confirmPrivate"] == .flag(true) else { return try answer([:],400) }
                    if body["visibility"] != item["visibility"] {
                        body["albumIds"] = .list([])
                        body["albumId"] = .null
                        tables["albums"] = tables["albums",default:[]].map { row in
                            var album = row
                            if row["coverPhotoId"] == .s(id) { album["coverPhotoId"] = nil; album["coverUrl"] = nil }
                            return album
                        }
                    }
                }
                if action == "album-link" || action == "move" {
                    guard let album = tables["albums"]?.first(where:{ $0["id"] == body["albumId"] }),
                          item["visibility"] == album["visibility"],
                          item["visibility"] == "shared" || (item["isMine"] == .flag(true) && album["isMine"] == .flag(true))
                    else { return try answer([:],404) }
                }
            }
            if action == "move", let i = rows.firstIndex(where:{ $0["id"]?.text == id }) {
                let indices = rows.indices.filter { j in
                    if r == .photos, let album = body["albumId"] { return rows[j]["albumIds"]?.items.contains(album) == true }
                    return rows[j]["collectionCategory"] == rows[i]["collectionCategory"]
                }
                guard let position = indices.firstIndex(of:i) else { return try answer([:],409) }
                let j = position + (body["direction"] == "up" ? -1 : 1)
                if indices.indices.contains(j) { rows.swapAt(i,indices[j]) }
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
                let count = checks.filter { $0.fields["done"] == .flag(true) }.count
                details["status"] = count == checks.count ? "done" : count == 0 ? "open" : "in_progress"
                body["completedAt"] = count == checks.count ? .s(Dates.instant(Date())) : .null
                body["details"] = .object(details)
            }
            if action == "album-link", let album = body["albumId"], let i = rows.firstIndex(where:{ $0["id"]?.text == id }) {
                var links = rows[i]["albumIds"]?.items.filter { $0 != album } ?? []
                guard body["operation"] == "add" || body["operation"] == "remove" else { return try answer([:],400) }
                if body["operation"] == "add" { links.append(album) }
                body["albumIds"] = .list(links)
            }
            if r == .albums, let cover = body["coverPhotoId"], cover != .null {
                guard let item = tables["photos"]?.first(where:{ $0["id"] == cover && $0["albumIds"]?.items.contains(.s(id)) == true }) else { return try answer([:],404) }
                body["coverUrl"] = item["thumbnailUrl"] ?? item["url"]
            }
            if r == .entries, body["kind"] == "goal", var details = body["details"]?.fields {
                let prior = rows.first { $0["id"]?.text == id }?["details"]?.fields
                if let progress = details["progress"], progress != (prior?["progress"] ?? .number(0)) {
                    var history = prior?["history"]?.items ?? []
                    history.append(.object(["changedAt":.s(Dates.instant(Date())),"progress":progress]))
                    details["history"] = .list(Array(history.suffix(100)))
                    body["details"] = .object(details)
                }
            }
            if method == "DELETE" { rows.removeAll { $0["id"]?.text == id } }
            else if let index = rows.firstIndex(where: { $0["id"]?.text == id }) {
                rows[index].merge(body) { _, new in new }
            } else {
                body["isMine"] = .flag(true)
                rows.insert(body, at: 0)
            }
            tables[table] = rows
            if r == .wishes, method != "DELETE",let item = rows.first(where:{ $0["id"]?.text == id }) {
                return try answer(["item":.object(item)],method == "POST" ? 201 : 200)
            }
        }
        return try answer(["success":.flag(true)])
    }

    func insert(_ image: MediaFile, target: MediaTarget, caption: String, date: Date?) throws {
        guard !offline else { throw Failure.offline }
        guard signedIn && !isolatedGuest else { throw Failure.unauthorized }
        switch target {
        case .gallery(let metadata):
            guard paired else { throw Failure.blocked }
            let visibility = metadata["visibility"] ?? "private"
            guard visibility == "private" || (visibility == "shared" && metadata["confirmShare"] == .flag(true)) else { throw Failure.blocked }
            if let album = metadata["albumId"] {
                guard tables["albums"]?.contains(where:{ $0["id"] == album && $0["visibility"] == visibility }) == true else { throw Failure.missing }
            }
            if let event = metadata["calendarEventId"] {
                guard visibility == "shared", let row = tables["events"]?.first(where:{ $0["id"] == event && $0["scope"] == "couple" }),
                      let series = MockSeries(row) else { throw Failure.missing }
                if let key = metadata["occurrenceStart"]?.text {
                    guard series.valid(key), row["_exceptions"]?.fields[key] != .null else { throw Failure.invalid }
                }
            } else if metadata["occurrenceStart"] != nil { throw Failure.invalid }
            // The upload/complete protocol keeps the original client-assigned UUID.
            let id = metadata["id"].flatMap { UUID(uuidString:$0.text)?.uuidString.lowercased() } ?? UUID().uuidString.lowercased()
            images[id] = image
            var row: Fields = ["id":.s(id),"caption":.s(caption),"takenAt":.optional(date.map(Dates.instant)),
                               "url":.s(Resource.photos.path + "/" + id),"isFavorite":.flag(false),"isMine":.flag(true),
                               "visibility":metadata["visibility"] ?? "private"]
            if let entry = metadata["entryId"], let index = tables["entries"]?.firstIndex(where:{ $0["id"] == entry }) {
                tables["entries"]?[index]["recipePhotoId"] = .s(id)
                row["entryId"] = entry
            }
            if let event = metadata["calendarEventId"], metadata["visibility"] == "shared" {
                row["eventId"] = event
                row["occurrenceStart"] = metadata["occurrenceStart"]
                row["calendarLinks"] = .list([.object(["eventId":event,"occurrenceStart":metadata["occurrenceStart"] ?? .null])])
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

// Calendar fixtures keep one row per series. Exceptions are keyed by the original UTC instant.
private struct MockSeries {
    let source: Fields
    let base: Date
    let calendar: Calendar
    let frequency: String
    let step: Int
    let unit: Calendar.Component
    let until: String?
    let duration: TimeInterval?

    init?(_ row: Fields) {
        let rule = row["recurrence"]?.fields ?? [:]
        let freq = rule["frequency"]?.text ?? "none"
        let reminders = row["reminders"]?.items ?? []
        guard let start = Dates.parse(row["startsAt"]?.text),
              let zone = TimeZone(identifier:row["timeZone"]?.text ?? "UTC"),
              ["none","daily","weekly","monthly","yearly","custom"].contains(freq),
              let interval = Int(rule["interval"]?.text ?? "1"), (1...365).contains(interval),
              let title = row["title"]?.text.trimmingCharacters(in:.whitespacesAndNewlines),
              !title.isEmpty, title.utf16.count <= 180, (row["description"]?.text.utf16.count ?? 0) <= 5000,
              (row["category"]?.text.utf16.count ?? 0) <= 60, (row["location"]?.text.utf16.count ?? 0) <= 240,
              reminders.count <= 6, reminders.allSatisfy({ $0 == .number(0) || (5...525600).contains(Int($0.text) ?? -1) })
        else { return nil }
        if let stop = rule["until"], stop != .null {
            guard stop.text.count == 10, Dates.parse(stop.text) != nil else { return nil }
            until = stop.text
        } else { until = nil }
        if let value = row["endsAt"], value != .null {
            guard let end = Dates.parse(value.text), end >= start else { return nil }
            duration = end.timeIntervalSince(start)
        } else { duration = nil }
        base = start
        frequency = freq
        step = interval * (freq == "weekly" ? 7 : 1)
        source = row
        calendar = Dates.calendar(row["allDay"] == .flag(true) ? TimeZone(secondsFromGMT:0)! : zone)
        unit = freq == "yearly" ? .year : freq == "monthly" ? .month : .day
    }

    private func at(_ index: Int) -> Date? {
        guard index >= 0, index == 0 || frequency != "none",
              let date = calendar.date(byAdding:unit,value:index * step,to:base) else { return nil }
        if let until, Dates.day(date,zone:calendar.timeZone) > until { return nil }
        return date
    }

    private func estimate(_ date: Date) -> Int {
        let count = calendar.dateComponents([unit],from:base,to:date).value(for:unit) ?? 0
        return frequency == "none" ? 0 : max(0,count / step - 1)
    }

    func valid(_ anchor: String) -> Bool {
        guard frequency != "none", let date = Dates.parse(anchor), Dates.instant(date) == anchor else { return false }
        let start = estimate(date)
        return (start...start+3).contains { at($0).map(Dates.instant) == anchor }
    }

    func expand(_ from: Date, _ to: Date, photos: [Fields]) -> [Fields] {
        let edits = source["_exceptions"]?.fields ?? [:]
        var anchors = Set(edits.keys.filter { valid($0) })
        let first = estimate(from.addingTimeInterval(-(duration ?? 0)))
        for i in first..<(first+500) {
            guard let date = at(i), date < to else { break }
            anchors.insert(Dates.instant(date))
        }
        var result: [Fields] = []
        for key in anchors.sorted() {
            guard edits[key] != .null, let instant = Dates.parse(key) else { continue }
            let override = edits[key]?.fields
            var item = source
            item["_exceptions"] = nil
            if let override { item.merge(override) { _,new in new } }
            let date = Dates.parse(override?["startsAt"]?.text) ?? instant
            let end = override == nil ? duration.map { instant.addingTimeInterval($0) } : Dates.parse(override?["endsAt"]?.text)
            guard date < to, (end ?? date) >= from else { continue }
            item["occurrenceStart"] = .s(Dates.instant(date))
            item["occurrenceEnd"] = .optional(end.map(Dates.instant))
            item["occurrenceId"] = .s((source["id"]?.text ?? "") + ":" + key)
            if frequency != "none" { item["seriesOccurrenceStart"] = .s(key) }
            item["hasOccurrenceOverride"] = .flag(override != nil)
            item["linkedPhotoId"] = photos.first {
                $0["eventId"] == source["id"] && ($0["occurrenceStart"] == nil || $0["occurrenceStart"]?.text == key)
            }?["id"]
            result.append(item)
        }
        return result
    }
}
#endif
