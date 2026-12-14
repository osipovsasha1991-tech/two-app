import SwiftUI

struct CollectionScreen: View {
    @Environment(Store.self) private var store
    @State private var counts: [String: Int] = [:]
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        Page(spacing: 20) {
            NavigationLink(value: Destination.wishes) {
                HStack(spacing: 16) {
                    Image(systemName: "gift").font(.largeTitle).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Желания").editorial()
                        Text("Идеи для подарков и личные сюрпризы").font(.subheadline)
                    }
                    Spacer()
                    Image(systemName: "chevron.right").accessibilityHidden(true)
                }.padding(20).foregroundStyle(Ink.forest)
                    .background(LinearGradient(colors: [Ink.wash, Ink.accent.opacity(0.18)], startPoint: .topLeading, endPoint: .bottomTrailing),
                                in: RoundedRectangle(cornerRadius: 24))
            }.accessibilityIdentifier("collection.wishes")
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
            Text("Открывать вместе").editorial()
            group([.trips, .place, .date_idea, .plan, .memory])
            Text("Личное и общее").editorial()
            group([.note, .link, .goal, .habit, .media, .custom, .other])
            DisclosureGroup("Ранние записи") { group([.travel, .legacyGoal]) }
                .padding(.vertical, 12).accessibilityIdentifier("collection.end")
        }
        .navigationTitle("Коллекция")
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

struct Entries: View {
    let module: Module
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var nav
    @State private var search = ""
    @State private var favorites = false
    @State private var listID = ""
    @State private var editing: Entry?
    @State private var adding = false
    @State private var lists = false
    @State private var schedule: Entry?
    @State private var transfer: Entry?
    @State private var illustrate: Entry?
    @State private var date = Date()
    private var resource: Resource { module == .shopping ? .shopping : .tasks }

    var body: some View {
        Loaded(fetch: {
            var query = ["kind": module.kind]
            if module.kind == "collection" { query["category"] = module.category }
            return try await store.repository.get(.entries, query: query, as: EntryList.self)
        }) { response in
            let filtered = response.entries.filter {
                $0.matches(search, favoritesOnly: favorites)
                && (listID.isEmpty || $0.taskListId == listID || $0.shoppingListId == listID)
            }
            ScrollViewReader { reader in
                Page {
                    if [.place, .recipe].contains(module) && !response.entries.isEmpty {
                        Toggle("Только избранное", isOn: $favorites).tint(Ink.forest)
                    }
                    if [.shopping, .task].contains(module) {
                        Loaded(fetch: { try await store.repository.get(resource, as: NamedLists.self) }) { names in
                            Picker("Список", selection: $listID) {
                                Text("Все списки").tag("")
                                ForEach(names.lists) { Text($0.name).tag($0.id) }
                            }
                        }
                        Button("Управление списками", systemImage: "list.bullet") { lists = true }.accessibilityIdentifier("lists.manage")
                        if module == .shopping && !listID.isEmpty {
                            DeleteButton(title: "Очистить купленное") {
                                try await store.change(.entries, .patch, ["action":"clear-shopping-completed", "shoppingListId":.s(listID)])
                            }
                        }
                    }
                    if module == .habit { DatePicker("Отметки", selection: $date, in: ...Date(), displayedComponents: .date) }
                    if filtered.isEmpty {
                        if favorites || !search.isEmpty || !listID.isEmpty {
                            EmptyPanel(icon: "magnifyingglass", title: "Ничего не найдено", message: "Попробуйте другой запрос или список.", button: "Сбросить фильтры") { search = ""; listID = ""; favorites = false }
                        } else {
                            EmptyPanel(icon: module.symbol, title: module.invitation.0, message: module.invitation.1,
                                       button: store.offline ? nil : (module == .recipe ? "Добавить первый рецепт" : "Добавить запись")) { adding = true }
                                .accessibilityIdentifier("entries.empty")
                        }
                    }
                    ForEach(filtered) { item in card(item, response).id(item.id) }
                }.onChange(of: nav.entryID, initial: true) { _, id in
                    if let id, response.entries.contains(where: { $0.id == id }) {
                        reader.scrollTo(id, anchor: .top)
                        nav.entryID = nil
                    }
                }
            }
        }
        .navigationTitle(module.title).searchable(text: $search, prompt: "Поиск")
        .toolbar { Button("Добавить", systemImage: "plus") { adding = true }.disabled(store.offline).accessibilityIdentifier("entry.new") }
        .sheet(isPresented: $adding) { EntryEditor(module: module, entry: nil, selected: listID) }
        .sheet(item: $editing) { EntryEditor(module: module, entry: $0) }
        .sheet(item: $schedule) { ScheduleEntry(item: $0) }
        .sheet(item: $illustrate) { PhotoUploader(album: nil, entryID: $0.id) }
        .sheet(item: $transfer) { Transfer(item: $0) }
        .sheet(isPresented: $lists, onDismiss: { listID = "" }) { ListManager(resource: resource) }
    }

    private func patch(_ item: Entry, _ action: String, _ extra: Fields = [:]) {
        Task { await store.perform {
            try await store.change(.entries, .patch, extra.merging(["id": .s(item.id), "action": .s(action)]) { _, new in new })
        } }
    }

    private func card(_ item: Entry, _ response: EntryList) -> some View {
        let details = item.details ?? [:]
        let checks = details["checklist"]?.items ?? []
        let cost = details["price"]?.text.isEmpty == false ? details["currency"]?.text : nil
        let info: [String?] = [item.shoppingListName, item.taskListName, item.description, details["address"]?.text,
                               details["dueDate"]?.text, details["method"]?.text, details["quantity"]?.text,
                               details["unit"]?.text, details["price"]?.text, cost]
        return VStack(alignment: .leading, spacing: 12) {
            Button { editing = item } label: {
                Row(icon: item.completedAt == nil ? module.symbol : "checkmark.circle.fill", title: item.title,
                    detail: info.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
            }
            if module == .note, details["pinned"] == .flag(true) {
                Label("Закреплено", systemImage: "pin").font(.subheadline)
            }
            if module == .note, let body = details["text"]?.text, !body.isEmpty {
                Text(body).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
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
                        .buttonStyle(SoftButton()).disabled(store.offline)
                }
            }
            if module == .goal {
                ProgressView(value: Double(details["progress"]?.text ?? "") ?? 0, total: 100).accessibilityLabel("Прогресс")
            }
            if module == .task {
                ForEach(checks.indices, id: \.self) { i in
                    let check = checks[i].fields
                    Button(check["text"]?.text ?? "", systemImage: check["done"] == .flag(true) ? "checkmark.square" : "square") {
                        patch(item, "toggle-checklist", ["index": .number(Double(i))])
                    }
                }
            }
            if module == .habit {
                let mine = (response.habitCompletions ?? []).filter { $0.habitId == item.id && $0.userId == store.userID }
                let done = mine.contains { $0.completionDate == Dates.day(date) }
                Button(done ? "Снять отметку" : "Выполнено", systemImage: done ? "checkmark.circle.fill" : "circle") {
                    patch(item, "toggle-habit-completion", ["completionDate": .s(Dates.day(date)), "timeZone": .s(TimeZone.current.identifier)])
                }
                DisclosureGroup("Мои отметки за период · \(mine.count)") {
                    ForEach(mine.map(\.completionDate).sorted(by: >), id: \.self) { day in
                        Label(Dates.label(day), systemImage: "checkmark.circle").frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            HStack {
                if module == .media {
                    Menu("Оценить") {
                        ForEach(1...5, id: \.self) { i in
                            Button("\(i) ★") { patch(item, "rate-media", ["rating": .number(Double(i))]) }
                        }
                        Button("Убрать оценку") { patch(item, "rate-media", ["rating": .null]) }
                    }
                }
                Menu("Действия") {
                    Button("Изменить") { editing = item }
                    Button("Выше") { patch(item, "move", ["direction": "up"]) }
                    Button("Ниже") { patch(item, "move", ["direction": "down"]) }
                    if module.kind == "collection" {
                        Button("Запланировать") { schedule = item }
                        if item.calendarEventId != nil { Button("Отвязать событие") { patch(item, "unlink-calendar") } }
                    }
                }
                Spacer()
                DeleteButton(title: "Удалить") { try await store.remove(.entries, id: item.id, extra: ["kind":module.kind]) }
            }.font(.subheadline).disabled(store.offline)
        }.card().contextMenu {
            Button("Изменить", systemImage: "pencil") { editing = item }.disabled(store.offline)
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

private struct ListManager: View {
    let resource: Resource
    @Environment(Store.self) private var store
    @State private var id = ""
    @State private var name = ""
    var body: some View {
        Editor(title: "Списки", valid: !name.isEmpty, save: {
            try await store.change(resource, id.isEmpty ? .post : .patch, ["id":.optional(id), "name":.s(name)])
        }) {
            TextField(id.isEmpty ? "Новый список" : "Новое название", text: $name).accessibilityIdentifier("lists.name")
            Loaded(fetch: { try await store.repository.get(resource, as: NamedLists.self) }) { data in
                ForEach(data.lists) { list in
                    Button(list.name, systemImage: "pencil") { id = list.id; name = list.name }
                    DeleteButton(title: "Удалить список «\(list.name)»") {
                        try await store.remove(resource, id: list.id)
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
    @State private var ingredients: [RecipeIngredient]
    @State private var list: String
    @Environment(Store.self) private var store
    init(module: Module, entry: Entry?, selected: String = "") {
        self.module = module
        self.entry = entry
        _list = State(initialValue: entry?.shoppingListId ?? entry?.taskListId ?? selected)
        _details = State(initialValue: entry?.details ?? [:])
        _ingredients = State(initialValue: (entry?.details?["ingredients"]?.items ?? []).map { RecipeIngredient($0) })
        _data = State(initialValue: ["kind": .s(module.kind), "id": .optional(entry?.id),
            "title": .s(entry?.title ?? ""), "description": .s(entry?.description ?? ""),
            "url": .s(entry?.url ?? ""), "startsAt": .optional(entry?.startsAt),
            "completed": .flag(entry?.completedAt != nil)])
    }

    var body: some View {
        let form = FieldsForm(data: $data)
        let d = FieldsForm(data: $details)
        return Editor(title: module.title, valid: !(data["title"]?.text.isEmpty ?? true), save: save) {
            form.text("title", "Название")
            form.text("description", "Описание")
            form.text("url", "Ссылка").keyboardType(.URL).textInputAutocapitalization(.never)
            if module != .habit { form.check("completed", "Завершено") }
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
            d.lines("steps","Шаги по строкам")
            d.text("servings","Порции","2").keyboardType(.numberPad)
            d.text("prepMinutes","Минуты").keyboardType(.numberPad)
            d.check("favorite","Любимый рецепт")
            d.choice("status","Статус",[("want","Попробуем"),("made","Готовили")])
        case .shopping:
            d.text("quantity","Количество")
            d.text("unit","Единица")
            d.text("price","Цена").keyboardType(.decimalPad)
            d.text("currency","Валюта","RUB")
            d.text("productCategory","Раздел","Продукты")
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
            d.lines("checklist","По одному пункту в строке",format:"check")
        case .date_idea:
            d.text("location","Где")
            d.text("estimatedCost","Сколько стоит").keyboardType(.decimalPad)
            d.text("currency","Валюта","RUB")
        case .media: d.choice("mediaStatus","Статус",[("want","В планах"),("watching","В процессе"),("watched","Завершено")])
        case .link: d.text("linkCategory","Категория","Другое")
        case .custom: d.text("customCategory","Своя категория")
        case .travel:
            d.text("country","Страна")
            d.text("city","Город")
            d.date("startsOn","Начало")
            d.date("endsOn","Окончание")
            d.lines("places","Места по строкам")
            d.lines("hotels","Отели по строкам")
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
        for key in ["progress","servings","prepMinutes"] where fields[key] != nil {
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
