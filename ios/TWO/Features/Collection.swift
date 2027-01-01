import SwiftUI

struct CollectionScreen: View {
    @Environment(Store.self) private var store
    @State private var counts: [String: Int] = [:]
    @State private var query = ""
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        Page(spacing: 20) {
            let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
            if term.isEmpty || "Желания".localizedCaseInsensitiveContains(term) {
                NavigationLink(value: Destination.wishes) {
                    HStack(spacing: 16) {
                        Image(systemName: "gift").font(.largeTitle).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Желания").editorial()
                            Text("Идеи для подарков и личные сюрпризы").font(.subheadline)
                        }
                        Spacer()
                        Image(systemName: "chevron.right").accessibilityHidden(true)
                    }.padding(20).foregroundStyle(Ink.gold)
                        .background {
                            EveningImage("collection")
                            LinearGradient(colors: [Ink.paper.opacity(0.98), Ink.paper.opacity(0.72)], startPoint: .leading, endPoint: .trailing)
                        }.clipShape(RoundedRectangle(cornerRadius: Ink.radius))
                }.accessibilityIdentifier("collection.wishes")
            }
            if !term.isEmpty {
                let matches = Module.allCases.filter { $0.title.localizedCaseInsensitiveContains(term) }
                #if TWO_LIVE_BETA || TWO_PRODUCTION
                let cars = "Автомобили машина ОСАГО КАСКО техобслуживание страховка ТО".localizedCaseInsensitiveContains(term)
                if cars { VehicleEntry().id(store.sessionID).disabled(store.offline) }
                #else
                let cars = false
                #endif
                if matches.isEmpty && !cars && !"Желания".localizedCaseInsensitiveContains(term) { Text("Раздел не найден") }
                group(matches)
            } else {
                Text("На каждый день").editorial()
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12), count: type.isAccessibilitySize ? 1 : 2), spacing: 12) {
                    ForEach([Module.recipe, .shopping, .task, .finance]) { module in
                        NavigationLink(value: Destination.module(module)) {
                            VStack(alignment: .leading, spacing: 12) {
                                Image(systemName: module.symbol).font(.title2).foregroundStyle(Ink.leaf)
                                HStack {
                                    Text(module.title).font(.headline).fixedSize(horizontal: false, vertical: true)
                                    Spacer(minLength: 0)
                                    if let n = counts[module.category] { Text(String(n)).foregroundStyle(Ink.detail) }
                                }
                            }.card()
                        }.accessibilityIdentifier("module." + module.id)
                    }
                }
                #if TWO_LIVE_BETA || TWO_PRODUCTION
                VehicleEntry().id(store.sessionID).disabled(store.offline)
                #endif
                Text("Открывать вместе").editorial()
                group([.trips, .place, .date_idea, .plan, .memory])
                Text("Личное и общее").editorial()
                group([.note, .link, .goal, .habit, .media, .custom, .other])
                DisclosureGroup { group([.travel, .legacyGoal]) } label: {
                    Text("Ранние записи").frame(maxWidth: .infinity, alignment: .leading).minimumTapTarget()
                }.padding(.vertical, 4).accessibilityIdentifier("collection.end")
            }
        }
        .navigationTitle("Дела")
        .searchable(text:$query, prompt:"Найти раздел")
        .task(id: store.revision) { await updateCounts() }
        .refreshable { await updateCounts() }
    }

    private func group(_ modules: [Module]) -> some View {
        VStack(spacing: 8) {
            ForEach(modules) { module in
                NavigationLink(value: Destination.module(module)) {
                    HStack {
                        Row(icon: module.symbol, title: module.title)
                        if module.kind == "collection", let n = counts[module.category] { Text(String(n)).foregroundStyle(Ink.detail) }
                        Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Ink.detail)
                    }
                }.accessibilityIdentifier("module." + module.id)
                if module != modules.last { Divider().padding(.leading, 50) }
            }
        }.card()
    }

    private func updateCounts() async {
        guard !store.offline else { return }
        do {
            let entries: EntryList = try await store.repository.get(.entries, query: ["kind":"collection"])
            guard !Task.isCancelled else { return }
            // The unfiltered API caps a page at 200. Never present a partial total as exact.
            guard entries.entries.count < 200 else { counts = [:]; return }
            counts = Dictionary(grouping: entries.entries.compactMap(\.collectionCategory), by: { $0 }).mapValues(\.count)
        } catch { counts = [:]; await store.handle(error) }
    }
}

private extension Module {
    var invitation: (String, String) {
        switch self {
        case .recipe: return ("Сохраните любимые рецепты", "Запишите ингредиенты и шаги, чтобы готовить вместе и переносить продукты в покупки.")
        case .shopping: return ("Что купить?", "Добавьте продукты или вещи в совместный список покупок.")
        case .task: return ("Новая задача", "Распределите дела, добавьте сроки и отметьте выполненные шаги.")
        case .place: return ("Куда пойдём?", "Сохраните интересное место и его адрес для следующей встречи.")
        case .link: return ("Полезные ссылки", "Соберите в одном месте то, что хотите посмотреть вместе.")
        case .habit: return ("Первый шаг", "Создайте привычку и отмечайте дни, когда её выполняли.")
        case .goal: return ("Общая цель", "Запишите цель и следите за продвижением к ней.")
        case .memory: return ("Первая история", "Сохраните воспоминание и добавьте к нему фотографии.")
        case .plan: return ("Что будем делать?", "Запишите планы на потом или назначьте дату.")
        default: return (title, "Добавьте первую запись, чтобы вернуться к ней вместе.")
        }
    }
}

// Bind only the edited keys. Other categories and server-maintained fields survive edits.
struct FieldsForm {
    var data: Binding<Fields>

    func value(_ key: String, _ fallback: String = "") -> Binding<String> {
        Binding(get: { data.wrappedValue[key]?.text ?? fallback }, set: { data.wrappedValue[key] = .s($0) })
    }

    func text(_ key: String, _ title: String, _ fallback: String = "") -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.subheadline.weight(.medium)).foregroundStyle(Ink.detail).accessibilityHidden(true)
            TextField("Введите значение", text: value(key, fallback), axis: .vertical)
                .frame(minHeight: 44).accessibilityLabel(title).accessibilityIdentifier("field." + key)
        }
    }

    func check(_ key: String, _ title: String) -> some View {
        Toggle(title, isOn: Binding(get: { data.wrappedValue[key] == .flag(true) },
                                    set: { data.wrappedValue[key] = .flag($0) }))
    }

    func choice(_ key: String, _ title: String, _ options: [(String, String)]) -> some View {
        Picker(title, selection: value(key, options.first?.0 ?? "")) {
            ForEach(options.indices, id: \.self) { i in Text(options[i].1).tag(options[i].0) }
        }
    }

    func date(_ key: String, _ title: String, time: Bool = false) -> some View {
        let selected = Binding<Date>(get: { Dates.parse(data.wrappedValue[key]?.text) ?? Date() },
            set: { data.wrappedValue[key] = .s(time ? Dates.instant($0) : Dates.day($0)) })
        return Group {
            Toggle(title, isOn: Binding(get: { Dates.parse(data.wrappedValue[key]?.text) != nil },
                set: { if $0 { selected.wrappedValue = Date() } else { data.wrappedValue[key] = .null } }))
            if Dates.parse(data.wrappedValue[key]?.text) != nil {
                DatePicker(title, selection: selected, displayedComponents: time ? [.date, .hourAndMinute] : [.date])
                    .labelsHidden().accessibilityLabel(title)
            }
        }
    }

    func lines(_ key: String, _ title: String, format: String = "") -> some View {
        TextField(title, text: Binding(get: {
            (data.wrappedValue[key]?.items ?? []).map { item -> String in
                let obj = item.fields
                if format == "check" { return (obj["done"] == .flag(true) ? "[x] " : "") + (obj["text"]?.text ?? "") }
                return item.text
            }.joined(separator: "\n")
        }, set: { input in
            data.wrappedValue[key] = .list(input.components(separatedBy: "\n").map { line -> Value in
                if format == "check" {
                    let done = line.hasPrefix("[x] ")
                    return .object(["text": .s(done ? String(line.dropFirst(4)) : line), "done": .flag(done)])
                }
                return .s(line)
            })
        }), axis: .vertical).lineLimit(2...12)
    }
}

struct EntryLookup: View {
    let id: String
    var body: some View {
        Loaded(fetch: { try await store.repository.get(.entries,query:["kind":"collection"],as:EntryList.self) }) { result in
            if let module = result.entries.first(where: { $0.id == id })?.module {
                Entries(module:module,focus:id)
            } else {
                ContentUnavailableView("Запись недоступна",systemImage:"doc.text.magnifyingglass",
                    description:Text(result.entries.count >= 200 ? "Запись может быть за пределами последних 200." : "Проверьте доступ и актуальность ссылки."))
            }
        }
    }
    @Environment(Store.self) private var store
}

struct Entries: View {
    let module: Module
    var focus: String?
    var shoppingList: NamedList?
    var refresh = 0
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var nav
    @State private var search = ""
    @State private var favorites = false
    @State private var filter = EntryFilter()
    @State private var listID = ""
    @State private var editing: Entry?
    @State private var removing: Entry?
    @State private var adding = false
    @State private var lists = false
    @State private var schedule: Entry?
    @State private var transfer: Entry?
    @State private var illustrate: Entry?
    @State private var date = Date()
    private var resource: Resource { module == .shopping ? .shopping : .tasks }

    var body: some View {
        Loaded(refreshToken:refresh,fetch: {
            if let shoppingList { return try await store.repository.products(shoppingList) }
            var query = ["kind": module.kind]
            if module.kind == "collection" { query["category"] = module.category }
            let items = try await store.repository.get(.entries, query: query, as: EntryList.self)
            if let focus, module == .goal, !items.entries.contains(where:{ $0.id == focus }) {
                return try await store.repository.get(.entries,query:["kind":"collection","category":"goal"],as:EntryList.self)
            }
            return items
        }) { response in
            let matched = response.entries.filter {
                (focus == nil || $0.id == focus) && $0.matches(search, favoritesOnly: favorites)
                && (listID.isEmpty || $0.taskListId == listID || $0.shoppingListId == listID)
            }
            let filtered = filter.apply(matched, today: Dates.day(Date()))
            ScrollViewReader { reader in
                Page {
                    if [.place, .recipe].contains(module) && !response.entries.isEmpty {
                        Toggle("Только избранное", isOn: $favorites).tint(Ink.gold)
                    }
                    if module == .task {
                        Loaded(fetch: { try await store.repository.get(resource, as: NamedLists.self) }) { names in
                            Picker("Список", selection: $listID) {
                                Text("Все списки").tag("")
                                ForEach(names.lists) { Text($0.name).tag($0.id) }
                            }
                        }
                        Button { lists = true } label: {
                            Label("Управление списками", systemImage: "list.bullet").minimumTapTarget()
                        }.accessibilityIdentifier("lists.manage")
                    }
                    if let shoppingList {
                        ChatShare(CardRef(.shopping,shoppingList.id))
                        if response.entries.contains(where:{ $0.finished }) {
                            DeleteButton(title:"Очистить купленное", context: "Купленные товары исчезнут из списка «" + shoppingList.name + "» у обоих участников.") {
                                try await store.change(.entries,.patch,["action":"clear-shopping-completed","shoppingListId":.s(shoppingList.id)])
                            }
                        }
                    }
                    if module == .habit { DatePicker("Отметки", selection: $date, in: ...Date(), displayedComponents: .date) }
                    if shoppingList == nil && response.entries.count >= 200 { Text("Показаны данные по первым 200 записям.").font(.footnote) }
                    controls(response.entries)
                    summary(filtered)
                    if filtered.isEmpty {
                        if focus != nil { Text("Запись недоступна или находится за пределами выборки.") }
                        else if filter.active || favorites || !search.isEmpty || !listID.isEmpty {
                            EmptyPanel(icon: "magnifyingglass", title: "Ничего не найдено", message: "Попробуйте другой запрос или список.", button: "Сбросить фильтры") { reset() }
                        } else {
                            EmptyPanel(icon: module.symbol, title: module.invitation.0, message: module.invitation.1,
                                       button: store.readOnly ? nil : (module == .recipe ? "Добавить первый рецепт" : "Добавить запись")) { adding = true }
                                .accessibilityIdentifier("entries.empty")
                        }
                    }
                    ForEach(filter.sections(filtered), id: \.key) { section in
                        if !section.key.isEmpty {
                            Kicker(section.key)
                            if module == .shopping { totals(section.value) }
                        }
                        ForEach(section.value) { item in card(item, response).id(item.id) }
                    }
                }.onChange(of: nav.entryID, initial: true) { _, id in
                    if let id, nav.selected == .collection {
                        guard response.entries.contains(where: { $0.id == id }) else {
                            nav.entryID = nil
                            store.notice = "Запись недоступна или находится за пределами загруженной страницы."
                            return
                        }
                        reset()
                        reader.scrollTo(id, anchor: .top)
                        nav.entryID = nil
                    }
                }
            }
        }
        .confirmationDialog("Удалить «" + (removing?.title ?? "") + "» из коллекции?",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            titleVisibility: .visible, presenting: removing
        ) { entry in
            Button("Удалить", role: .destructive) {
                Task { await store.perform { try await store.remove(.entries, id: entry.id, extra: ["kind":entry.kind]) } }
            }
            Button("Отмена", role: .cancel) {}
        }
        .navigationTitle(shoppingList?.name ?? module.title).searchable(text: $search, prompt: "Поиск")
        .toolbar { Button("Добавить", systemImage: "plus") { adding = true }.disabled(store.readOnly).accessibilityIdentifier("entry.new") }
        .sheet(isPresented:$adding) {
            if let shoppingList { ProductEditor(list:shoppingList,item:nil) }
            else { EntryEditor(module:module,entry:nil,selected:listID) }
        }
        .sheet(item:$editing) { item in
            if let shoppingList { ProductEditor(list:shoppingList,item:item) }
            else { EntryEditor(module:item.module ?? module,entry:item) }
        }
        .sheet(item: $schedule) { ScheduleEntry(item: $0) }
        .sheet(item: $illustrate) { PhotoUploader(album: nil, entryID: $0.id) }
        .sheet(item: $transfer) { Transfer(item: $0) }
        .sheet(isPresented: $lists, onDismiss: { listID = "" }) { ListManager(resource: resource) }
    }

    @ViewBuilder private func controls(_ entries: [Entry]) -> some View {
        if [.shopping,.task,.media,.legacyGoal,.custom,.goal,.plan,.memory,.travel,.other].contains(module) && !entries.isEmpty {
            DisclosureGroup("Фильтры и порядок") {
                Picker("Статус", selection: $filter.state) {
                    Text("Все").tag("")
                    if module == .media {
                        Text("В планах").tag("want")
                        Text("В процессе").tag("watching")
                    } else { Text(module == .shopping ? "Осталось" : "Активные").tag("remaining") }
                    if module == .task || module == .legacyGoal {
                        Text("Открытые").tag("open")
                        Text("В процессе").tag("in_progress")
                        Text("Просроченные").tag("late")
                    }
                    Text(module == .shopping ? "Куплено" : "Завершено").tag("done")
                }
                if module == .task || module == .legacyGoal {
                    Picker("Исполнитель", selection: $filter.assignee) {
                        Text("Все").tag("")
                        Text("Вместе").tag("both")
                        ForEach(store.membership.members, id: \.id) { Text($0.display_name ?? "Участник").tag($0.id) }
                    }
                    Picker("Приоритет", selection: $filter.priority) {
                        Text("Все").tag("")
                        Text("Высокий").tag("high")
                        Text("Обычный").tag("normal")
                        Text("Низкий").tag("low")
                    }
                }
                if [.shopping,.media,.custom].contains(module) {
                    Picker("Категория", selection: $filter.category) {
                        Text("Все").tag("")
                        ForEach(Set(entries.map(\.groupName)).sorted(), id: \.self) { Text($0).tag($0) }
                    }
                }
                Picker("Сортировка", selection: $filter.order) {
                    Text("Вручную").tag("")
                    Text("По названию").tag("name")
                    Text("Сначала недавние").tag("history")
                    if [.task,.legacyGoal,.goal].contains(module) {
                        Text("По сроку").tag("due")
                        if module != .goal { Text("По приоритету").tag("priority") }
                    }
                }
                if [.task,.shopping,.media,.custom,.legacyGoal].contains(module) {
                    Picker("Группировка", selection: $filter.group) {
                        Text("Без групп").tag("")
                        if [.task,.shopping].contains(module) { Text("По списку").tag("list") }
                        if [.task,.legacyGoal].contains(module) {
                            Text("По сроку").tag("date")
                            Text("По приоритету").tag("priority")
                        } else { Text("По категории").tag("category") }
                    }
                }
                Button("Сбросить фильтры") { reset() }.buttonStyle(TextAction())
            }.card().accessibilityIdentifier("entries.filters")
        }
    }

    private func reset() {
        search = ""; listID = ""; favorites = false; filter = EntryFilter()
    }

    private func totals(_ rows: [Entry]) -> some View {
        let sums = EntryFilter.totals(rows)
        return VStack(alignment: .leading, spacing: 6) {
            Text("Куплено \(rows.filter(\.finished).count) из \(rows.count)").font(.headline)
            ForEach(sums.keys.sorted(), id: \.self) { code in
                Text(ExpenseBreakdown.display(sums[code] ?? 0, currency: code)).monospacedDigit()
            }
        }.accessibilityElement(children: .combine)
    }

    @ViewBuilder private func summary(_ rows: [Entry]) -> some View {
        if !rows.isEmpty && [.task,.shopping,.media,.goal].contains(module) {
            VStack(alignment: .leading, spacing: 8) {
                    if module != .shopping || filter.active || !search.isEmpty { Kicker("В отобранных записях") }
                if module == .shopping {
                    totals(rows).accessibilityIdentifier("shopping.total")
                        ProgressView(value: Double(rows.filter(\.finished).count), total: Double(rows.count))
                } else {
                    let done = rows.filter(\.finished).count
                    Text("Завершено \(done) из \(rows.count)").font(.headline)
                    ProgressView(value: Double(done), total: Double(rows.count))
                    if module == .task {
                        Text("Просрочено · \(rows.filter { $0.late(Dates.day(Date())) }.count)").accessibilityIdentifier("tasks.late")
                    }
                    if module == .media {
                        let values = rows.flatMap { $0.details?["ratings"]?.fields.values.compactMap { Int($0.text) } ?? [] }
                        if !values.isEmpty {
                            let mean = Double(values.reduce(0, +)) / Double(values.count)
                            Text("Оценок · \(values.count)   ★ \(mean.formatted(.number.precision(.fractionLength(1))))")
                        }
                    }
                }
            }.card()
        }
    }

    private func person(_ id: String) -> String {
        if id == "both" { return "Вместе" }
        return store.membership.members.first { $0.id == id }?.display_name ?? "Участник"
    }

    @ViewBuilder private func metadata(_ item: Entry) -> some View {

        if module == .task || module == .legacyGoal {
            Text(person(item.field("assignee","both")) + " · " + item.priority + " приоритет").font(.subheadline)
            if item.late(Dates.day(Date())) { Label("Срок прошёл", systemImage:"clock.badge.exclamationmark") }
            if item.field("status") == "in_progress" { Text("В процессе") }
            if let days = Int(item.field("reminderDaysBefore")), days > 0 { Text("Дней до срока для напоминания · \(days)") }
        }
        if module == .media {
            Text(["want":"В планах","watching":"В процессе","watched":"Завершено"][item.field("mediaStatus","want")] ?? "Медиа")
            let ratings = item.details?["ratings"]?.fields ?? [:]
            ForEach(ratings.keys.sorted(), id:\.self) { id in
                LabeledContent(person(id), value: (ratings[id]?.text ?? "") + " ★")
            }
        }
        if module == .custom { Text(item.groupName).font(.subheadline) }
        if let date = item.completedAt ?? item.startsAt ?? item.updatedAt {
            Text((item.finished ? "Завершено · " : "") + Dates.label(date)).font(.footnote)
        }
    }

    private func patch(_ item: Entry, _ action: String, _ extra: Fields = [:]) {
        Task { await store.perform {
            try await store.change(.entries, .patch, extra.merging(["id": .s(item.id), "action": .s(action)]) { _, new in new })
        } }
    }

    @ViewBuilder
    private func card(_ item: Entry, _ response: EntryList) -> some View {
        let details = item.details ?? [:]
        let checks = details["checklist"]?.items ?? []
        let cost = details["price"]?.text.isEmpty == false ? details["currency"]?.text : nil
        let info: [String?] = [item.shoppingListName, item.taskListName, item.description, details["address"]?.text,
                               details["dueDate"]?.text, details["method"]?.text, details["quantity"]?.text,
                               details["unit"]?.text, details["price"]?.text, cost]
        if let shoppingList {
            HStack(spacing:8) {
                Button {
                    Task { await store.perform {
                        try await store.change(.entries,.patch,ProductDraft(item).payload(list:shoppingList,toggle:true))
                    } }
                } label: {
                    Image(systemName:item.finished ? "arrow.uturn.left.circle.fill" : "circle")
                        .font(.title2).foregroundStyle(Ink.leaf).frame(width:44,height:44)
                }.accessibilityLabel(item.finished ? "Вернуть" : "Куплено").accessibilityValue(item.title)
                    .disabled(store.readOnly || store.busy).accessibilityIdentifier("shopping.toggle." + item.id)
                Button { editing = item } label: {
                    VStack(alignment:.leading,spacing:4) {
                        Text(item.title).font(.headline).strikethrough(item.finished)
                    let quantity = ProductDraft.quantity(item)
                    if !quantity.isEmpty { Text(quantity).font(.subheadline).foregroundStyle(Ink.detail) }
                    }.frame(maxWidth:.infinity,minHeight:44,alignment:.leading).contentShape(Rectangle())
                }.accessibilityIdentifier("product.edit." + item.id)
                ProductMenu(item:item) { editing = item }
            }
            Divider()
        } else {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 2) {
                    Button { editing = item } label: {
                        Row(icon: !item.finished ? module.symbol : "checkmark.circle.fill", title: item.title,
                            detail: info.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                    }.buttonStyle(.plain)
                    if let kind = CardKind.entry(item.module ?? module) { ChatShare(CardRef(kind,item.id), compact: true) }
                    Menu {
                        Button("Изменить") { editing = item }
                        if module != .shopping && module.kind == "collection" && filter.order.isEmpty && filter.group.isEmpty {
                            Button("Выше") { patch(item, "move", ["direction": "up"]) }
                            Button("Ниже") { patch(item, "move", ["direction": "down"]) }
                        }
                        if module.kind == "collection" {
                            Button("Запланировать") { schedule = item }
                            if item.calendarEventId != nil { Button("Отвязать событие") { patch(item, "unlink-calendar") } }
                        }
                        if module == .media {
                            Menu("Оценить") {
                                ForEach(1...5, id: \.self) { i in
                                    Button("\(i) ★") { patch(item, "rate-media", ["rating": .number(Double(i))]) }
                                }
                                Button("Убрать оценку") { patch(item, "rate-media", ["rating": .null]) }
                            }
                        }
                        Button("Удалить", systemImage: "trash", role: .destructive) { removing = item }
                    } label: {
                        Image(systemName: "ellipsis").minimumTapTarget()
                    }.accessibilityLabel("Действия").disabled(store.readOnly || store.busy)
                }
                metadata(item)
                if module == .note, details["pinned"] == .flag(true) {
                    Label("Закреплено", systemImage: "pin").font(.subheadline)
                }
                if module == .note, let body = details["text"]?.text, !body.isEmpty {
                    Text(body).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }
                if let event = item.calendarEventId {
                    Button("Событие в календаре",systemImage:"calendar") {
                        nav.go(SpaceRoute(tab:.calendar,eventDate:item.calendarEventStartsAt ?? item.startsAt,eventID:event))
                    }.buttonStyle(TextAction())
                }
                if let url = safeURL(item.url) { Link("Открыть ссылку", destination: url) }
                if let place = details["address"]?.text, !place.isEmpty { MapButton(place: place) }
                if module == .recipe || module == .memory {
                    if let id = item.recipePhotoId {
                        Picture(path: "/api/couples/photos/" + id).frame(height: 182).clipShape(RoundedRectangle(cornerRadius: 16))
                    }
                    Button("Добавить фото", systemImage: "photo") { illustrate = item }
                }
                if module == .recipe {
                    RecipeSteps(details: details)
                    if details["ingredients"]?.items.isEmpty == false {
                        Button("В покупки", systemImage: "basket") { transfer = item }
                            .buttonStyle(SoftButton()).disabled(store.readOnly)
                    }
                }
                if module == .goal {
                    ProgressView(value: Double(details["progress"]?.text ?? "") ?? 0, total: 100).accessibilityLabel("Прогресс")
                    Text(item.field("progress","0") + " %")
                    let steps = details["milestones"]?.items ?? []
                    ForEach(steps.indices,id:\.self) { i in
                        Label(steps[i].fields["text"]?.text ?? "",systemImage:steps[i].fields["done"] == .flag(true) ? "checkmark.circle.fill" : "circle")
                    }
                    let changes = details["history"]?.items ?? []
                    if !changes.isEmpty {
                        DisclosureGroup("История прогресса") {
                            ForEach(changes.indices.reversed(),id:\.self) { i in
                                let update = changes[i].fields
                                LabeledContent(Dates.label(update["changedAt"]?.text),value:(update["progress"]?.text ?? "") + " %")
                            }
                        }
                    }
                }
                if module == .task || module == .legacyGoal {
                    ForEach(checks.indices, id: \.self) { i in
                        let check = checks[i].fields
                        Button {
                            patch(item, "toggle-checklist", ["index": .number(Double(i))])
                        } label: {
                            Label(check["text"]?.text ?? "", systemImage: check["done"] == .flag(true) ? "checkmark.square" : "square")
                                .frame(maxWidth: .infinity, alignment: .leading).minimumTapTarget()
                        }.disabled(store.readOnly).accessibilityIdentifier("task.check." + String(i))
                    }
                }
                if module == .habit {
                    HabitRecord(details: details, history: (response.habitCompletions ?? []).filter { $0.habitId == item.id },
                                me: store.userID, date: date) {
                        patch(item, "toggle-habit-completion", ["completionDate": .s(Dates.day(date)), "timeZone": .s(TimeZone.current.identifier)])
                    }
                }
            }.card().contextMenu {
                Button("Изменить", systemImage: "pencil") { editing = item }.disabled(store.readOnly)
            }
        }
    }
}

private struct ProductMenu: View {
    let item: Entry
    let edit: () -> Void
    @Environment(Store.self) private var store
    @State private var confirming = false
    var body: some View {
        Menu {
            Button("Изменить", systemImage:"pencil", action:edit)
            Button("Удалить", systemImage:"trash", role:.destructive) { confirming = true }
        } label: {
            Image(systemName:"ellipsis").frame(width:44,height:44)
        }
        .accessibilityLabel("Действия с товаром " + item.title)
        .disabled(store.readOnly || store.busy)
        .confirmationDialog("Удалить «" + item.title + "» из общего списка?", isPresented:$confirming, titleVisibility:.visible) {
            Button("Удалить", role:.destructive) {
                Task { await store.perform { try await store.remove(.entries, id:item.id, extra:["kind":item.kind]) } }
            }
            Button("Отмена", role:.cancel) {}
        }
    }
}

private struct HabitRecord: View {
    let details: Fields
    let history: [Completion]
    let me: String
    let date: Date
    let action: () -> Void
    @Environment(Store.self) private var store

    var body: some View {
        let log = HabitLog(details,history.filter { $0.userId == me }.map(\.completionDate))
        let stats = log.stats(Date())
        let done = log.dates.contains(Dates.day(date))
        let names = ["Вс","Пн","Вт","Ср","Чт","Пт","Сб"]
        let days = (details["customDays"]?.items ?? []).compactMap { Int($0.text) }.filter { names.indices.contains($0) }
        Text(["daily":"Ежедневно","weekly":"Раз в неделю","weekdays":"По будням"][details["frequency"]?.text ?? "daily"] ?? days.map { names[$0] }.joined(separator:" · "))
        Text("Серия · \(stats.streak)   За 30 дней · \(stats.hits) из \(stats.planned)").font(.headline)
        Button(done ? "Снять отметку" : "Выполнено", systemImage: done ? "checkmark.circle.fill" : "circle", action: action)
            .buttonStyle(SoftButton()).disabled(store.readOnly || !log.allows(date, today:Date())).accessibilityIdentifier("habit.toggle")
        if !log.allows(date, today:Date()) { Text("Вне расписания или неделя уже отмечена").font(.footnote) }
        DisclosureGroup("История · \(log.dates.count)") {
            let monday = log.calendar.dateInterval(of: .weekOfYear, for:date)!.start
            ForEach(0..<7, id:\.self) { index in
                let day = log.calendar.date(byAdding:.day,value:index,to:monday)!
                let key = Dates.day(day)
                LabeledContent(Dates.label(key), value: log.dates.contains(key) ? "Готово" : log.scheduled(day) ? "—" : "Отдых")
            }
            ForEach(store.membership.members.filter { $0.id != me }, id:\.id) { member in
                let count = history.filter { $0.userId == member.id }.count
                if count > 0 { LabeledContent(member.display_name ?? "Партнёр", value:"Отметок · \(count)") }
            }
            ForEach(log.dates.sorted(by: >), id:\.self) { key in
                Label(Dates.label(key),systemImage:"checkmark.circle").frame(maxWidth:.infinity,alignment:.leading)
            }
        }
    }
}

private struct RecipeSteps: View {
    let details: Fields
    @State private var portions: Int?
    @State private var done = Set<Int>()

    var body: some View {
        let base = max(1, Int(details["servings"]?.text ?? "") ?? 2)
        let count = portions ?? base
        let ingredients = details["ingredients"]?.items ?? []
        let steps = details["steps"]?.items ?? []
        HStack {
            Label(details["status"]?.text == "made" ? "Уже готовили" : "Хочется попробовать", systemImage: "fork.knife")
            Spacer()
            if let time = details["prepMinutes"]?.text, !time.isEmpty { Text(time + " мин") }
        }.font(.subheadline)
        Stepper("Порций · \(count)", value: Binding(get: { count }, set: { portions = $0 }), in: 1...100)
        ForEach(ingredients.indices, id: \.self) { i in
            let item = RecipeIngredient(ingredients[i])
            LabeledContent(item.name, value: [item.scaled(from: base, to: count), item.unit].joined(separator: " "))
        }
        if count != base {
            Text("Пересчитаны числовые количества. В список покупок попадёт исходный рецепт.").font(.footnote).foregroundStyle(Ink.detail)
            Button("Вернуть исходные порции") { portions = nil }.buttonStyle(TextAction())
        }
        if !steps.isEmpty {
            DisclosureGroup("Готовим по шагам · \(done.count) из \(steps.count)") {
                ForEach(steps.indices, id: \.self) { i in
                    Button {
                        if !done.insert(i).inserted { done.remove(i) }
                    } label: {
                        Label(steps[i].text, systemImage: done.contains(i) ? "checkmark.circle.fill" : "circle")
                            .multilineTextAlignment(.leading).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    }.accessibilityValue(done.contains(i) ? "Готово" : "Осталось")
                }
                Text("Отметки действуют, пока открыт рецепт.").font(.footnote).foregroundStyle(Ink.detail)
            }
        }
    }
}

private struct Transfer: View {
    @Environment(Store.self) private var store
    let item: Entry
    @State private var list = ""
    @State private var chosen = Set<Int>()
    var body: some View {
        let ingredients = item.details?["ingredients"]?.items ?? []
        Editor(title: "В покупки", valid: !list.isEmpty && !chosen.isEmpty, save: {
            try await store.change(.entries, .patch, ["action":"transfer-ingredients", "id":.s(item.id), "shoppingListId":.s(list),
                "ingredientIndexes": .list(chosen.sorted().map { .number(Double($0)) })])
        }) {
            NamedPicker(resource: .shopping, selected: $list)
            ForEach(ingredients.indices, id: \.self) { i in
                Button(ingredients[i].fields["name"]?.text ?? "", systemImage: chosen.contains(i) ? "checkmark.square" : "square") {
                    if !chosen.insert(i).inserted { chosen.remove(i) }
                }
            }
        }
    }
}

private struct ScheduleEntry: View {
    let item: Entry
    @State private var date = Date()
    @Environment(Store.self) private var store
    var body: some View {
        Editor(title: "Запланировать", save: {
            try await store.change(.entries, .patch, ["id":.s(item.id), "action":"schedule-calendar",
                "startsAt": .s(Dates.instant(date)), "timeZone": .s(TimeZone.current.identifier)])
        }) { DatePicker("Дата и время", selection: $date) }
    }
}

struct NamedPicker: View {
    let resource: Resource
    @Binding var selected: String
    @Environment(Store.self) private var store
    var body: some View {
        Loaded(fetch: { try await store.repository.get(resource, as: NamedLists.self) }) { data in
            Picker("Список", selection: $selected) {
                Text("Выбрать").tag("")
                ForEach(data.lists) { Text($0.name).tag($0.id) }
            }
        }
    }
}

struct ListManager: View {
    let resource: Resource
    @Environment(Store.self) private var store
    @State private var id = ""
    @State private var name = ""
    var body: some View {
        Editor(title: "Списки", valid: !name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && name.utf16.count <= 100, save: {
            try await store.change(resource, id.isEmpty ? .post : .patch, ["id":.optional(id), "name":.s(name)])
        }) {
            TextField(id.isEmpty ? "Новый список" : "Новое название", text: $name).accessibilityIdentifier("lists.name")
            Loaded(fetch: { try await store.repository.get(resource, as: NamedLists.self) }) { data in
                ForEach(data.lists) { list in
                    Button(list.name, systemImage: "pencil") { id = list.id; name = list.name }
                    DeleteButton(title: "Удалить список «\(list.name)»",
                                 context: resource == .shopping ? "Список и все его товары, включая купленные, удалятся у обоих участников." : nil,
                                 queuesOffline: true) {
                        if resource != .shopping && (list.itemCount ?? 0) > 0 {
                            throw Failure.input("Сначала переместите или удалите задачи.")
                        }
                        try await store.remove(resource, id: list.id, extra: resource == .shopping ? ["deleteItems":"1"] : [:])
                        id = ""; name = ""
                    }
                }
            }
        }
    }
}

struct EntryEditor: View {
    let module: Module
    let entry: Entry?
    @State private var data: Fields
    @State private var details: Fields
    @State private var medium: String
    @FocusState private var composingTitle: Bool
    @State private var ingredients: [RecipeIngredient]
    @State private var list: String
    @Environment(Store.self) private var store
    init(module: Module, entry: Entry?, selected: String = "") {
        self.module = module
        self.entry = entry
        _list = State(initialValue: entry?.shoppingListId ?? entry?.taskListId ?? selected)
        _details = State(initialValue: entry?.details ?? [:])
        _ingredients = State(initialValue: (entry?.details?["ingredients"]?.items ?? []).map { RecipeIngredient($0) })
        let label = MediaLabel.split(entry?.description ?? "")
        _medium = State(initialValue: label.0)
        _data = State(initialValue: ["kind": .s(module.kind), "id": .optional(entry?.id),
            "title": .s(entry?.title ?? ""), "description": .s(module == .media ? label.1 : (entry?.description ?? "")),
            "url": .s(entry?.url ?? ""), "startsAt": .optional(entry?.startsAt),
            "completed": .flag(entry?.finished == true)])
    }

    var body: some View {
        let form = FieldsForm(data: $data)
        let d = FieldsForm(data: $details)
        return Editor(title: module.title, valid: !(data["title"]?.text.isEmpty ?? true), save: save) {
            form.text("title", "Название").focused($composingTitle)
                .onAppear { if entry == nil { composingTitle = true } }
            form.text("description", "Описание")
            form.text("url", "Ссылка").keyboardType(.URL).textInputAutocapitalization(.never)
            if ![.habit,.task,.legacyGoal,.media].contains(module) { form.check("completed", module == .shopping ? "Куплено" : "Завершено") }
            if [.plan, .memory].contains(module) { form.date("startsAt", "Дата", time: true) }
            if entry == nil && module.kind == "collection" { form.date("startsAt", "Добавить в календарь", time: true) }
            if [.task, .shopping].contains(module) {
                NamedPicker(resource: module == .task ? .tasks : .shopping, selected: $list)
            }
            editor(d)
        }
    }

    @ViewBuilder private func editor(_ d: FieldsForm) -> some View {
        switch module {
        case .note:
            d.text("category","Тема","Общее")
            d.check("pinned","Закрепить")
        case .goal:
            d.date("startsOn","Начало")
            d.date("dueDate","Срок")
            d.text("progress","Прогресс в процентах","0").keyboardType(.numberPad)
            d.lines("milestones","Этапы, выполненные начинайте с [x] ",format:"check")
        case .habit:
            d.date("startDate","Начало")
            d.choice("frequency","Повтор", [("daily","Ежедневно"),("weekdays","По будням"),("weekly","Раз в неделю"),("custom","Свои дни")])
            if details["frequency"]?.text == "custom" {
                ForEach(1...7, id: \.self) { day in
                    let value = Value.number(Double(day % 7))
                    let days = details["customDays"]?.items ?? []
                    Button(["Пн","Вт","Ср","Чт","Пт","Сб","Вс"][day-1], systemImage: days.contains(value) ? "checkmark.square" : "square") {
                        details["customDays"] = .list(days.contains(value) ? days.filter { $0 != value } : days + [value])
                    }
                }
            }
        case .recipe:
            Section("Ингредиенты") {
                ForEach($ingredients) { $item in
                    VStack(alignment: .leading, spacing: 8) {
                        TextField("Продукт", text: $item.name).frame(minHeight: 44)
                        HStack {
                            TextField("Количество", text: $item.quantity)
                            TextField("Единица", text: $item.unit)
                            Button("Убрать", systemImage: "minus.circle") {
                                ingredients.removeAll { $0.id == item.id }
                            }.labelStyle(.iconOnly).buttonStyle(.borderless).frame(width: 44, height: 44)
                        }
                    }
                }
                Button("Ещё один ингредиент", systemImage: "plus") {
                    ingredients.append(RecipeIngredient())
                }.disabled(ingredients.count >= 80)
            }
            d.text("method","Способ приготовления")
            d.text("notes","Заметки к рецепту")
            d.lines("steps","Шаги по строкам")
            d.text("servings","Порции","2").keyboardType(.numberPad)
            d.text("prepMinutes","Минуты").keyboardType(.numberPad)
            d.check("favorite","Любимый рецепт")
            d.choice("status","Статус",[("want","Попробуем"),("made","Готовили")])
        case .shopping: EmptyView()
        case .place:
            d.text("placeCategory","Тип места","Другое")
            d.text("address","Адрес")
            d.check("favorite","Избранное")
            d.choice("status","Статус",[("want","Хотим посетить"),("visited","Были")])
        case .task, .legacyGoal:
            d.date("dueDate","Срок")
            d.choice("priority","Приоритет",[("normal","Обычный"),("low","Низкий"),("high","Высокий")])
            d.choice("assignee","Кто", [("both","Вместе")] + store.membership.members.map { ($0.id, $0.display_name ?? "Участник") })
            d.choice("status","Статус",[("open","Открыто"),("in_progress","В процессе"),("done","Готово")])
            if module == .task {
                d.choice("reminderDaysBefore","Напомнить",[("0","В день срока"),("1","За день"),("3","За 3 дня"),("7","За неделю")])
            }
            d.lines("checklist","По одному пункту в строке",format:"check")
        case .date_idea:
            d.text("location","Где")
            d.text("estimatedCost","Сколько стоит").keyboardType(.decimalPad)
            d.text("currency","Валюта","RUB")
        case .media:
            Picker("Тип",selection:$medium) { ForEach(MediaLabel.kinds,id:\.self) { Text($0).tag($0) } }
            Text("Тип сохраняется в первой строке описания и виден обоим.").font(.footnote)
            d.choice("mediaStatus","Статус",[("want","В планах"),("watching","В процессе"),("watched","Завершено")])
        case .link: d.text("linkCategory","Категория","Другое")
        case .custom: d.text("customCategory","Своя категория")
        case .travel:
            d.text("country","Страна")
            d.text("city","Город")
            d.date("startsOn","Начало")
            d.date("endsOn","Окончание")
            d.lines("places","Места по строкам")
            d.lines("hotels","Отели по строкам")
            d.text("notes","Заметки поездки")
            d.lines("transport","Транспорт по строкам")
            d.lines("bookingUrls","Ссылки на бронирования")
            d.lines("checklist","Что взять с собой")
            d.text("budget","Бюджет")
            d.text("currency","Валюта","RUB")
        default: EmptyView()
        }
    }

    private func save() async throws {
        var payload = data
        var fields = details
        if module == .habit && fields["frequency"] == "custom" && (fields["customDays"]?.items.isEmpty ?? true) {
            throw Failure.input("Выберите хотя бы один день.")
        }
        if module == .media {
            payload["description"] = .s(MediaLabel.join(medium,data["description"]?.text ?? ""))
            payload["completed"] = .flag(fields["mediaStatus"] == "watched")
        }
        if module == .shopping { fields["purchased"] = data["completed"] }
        if module == .task || module == .legacyGoal { payload["completed"] = .flag(fields["status"] == "done") }
        if module == .recipe {
            guard ingredients.allSatisfy({ !$0.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else {
                throw Failure.input("Укажите название каждого продукта или уберите пустую строку.")
            }
            fields["ingredients"] = .list(ingredients.map(\.value))
        }
        if module.kind == "collection" {
            payload["collectionCategory"] = .s(module.category)
            if entry == nil, Dates.parse(payload["startsAt"]?.text) != nil {
                payload["createCalendarEvent"] = .flag(true)
                payload["timeZone"] = .s(TimeZone.current.identifier)
            }
        }
        if !list.isEmpty { fields[module == .task ? "taskListId" : "shoppingListId"] = .s(list) }
        for key in ["progress","servings","prepMinutes","reminderDaysBefore"] where fields[key] != nil {
            if let n = Double(fields[key]?.text ?? "") { fields[key] = .number(n) }
            else if fields[key]?.text == "" { fields[key] = .null }
            else { throw Failure.input("Проверьте числовые поля.") }
        }
        for key in ["price","estimatedCost","budget"] {
            if let text = fields[key]?.text { fields[key] = .optional(text.replacingOccurrences(of: ",", with: ".")) }
        }
        payload["details"] = .object(fields)
        try await store.change(.entries, entry == nil ? .post : .patch, payload)
    }
}
