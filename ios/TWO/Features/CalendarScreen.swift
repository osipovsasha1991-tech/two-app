import SwiftUI

struct CalendarScreen: View {
    @Environment(Store.self) var store
    @Environment(Navigator.self) var nav
    @State private var editing: Event?
    @State private var exporting: Event?
    @State private var clearing: Event?
    @State private var showEditor = false

    var body: some View {
        @Bindable var router = nav
        Loaded(key: String(Dates.day(nav.date).prefix(7)), fetch: { try await store.repository.events(month: nav.date) }) { result in
            Page {
                CachedLabel(saved: result.saved)
                DatePicker("День", selection: $router.date, displayedComponents: .date)
                    .datePickerStyle(.graphical).card().accessibilityIdentifier("calendar.picker")
                Kicker(Dates.label(Dates.day(nav.date)))
                let events = result.value.events.filter { $0.includes(nav.date) || $0.id == nav.eventID }
                if events.isEmpty { Text("На этот день пока нет событий.").foregroundStyle(.secondary).card() }
                ForEach(events, id: \.key) { event in eventCard(event) }
                Button("Создать событие") { editing = nil; showEditor = true }
                    .buttonStyle(ForestButton()).disabled(store.offline)
                NavigationLink("Список планов", value: Destination.module(.plan))
            }
        }
        .navigationTitle("Планы")
        .toolbar {
            Button("Новое событие", systemImage: "plus") { editing = nil; showEditor = true }
                .accessibilityIdentifier("event.new").disabled(store.offline)
        }
        .onChange(of: nav.date) { _, _ in nav.eventID = nil }
        .onChange(of: nav.newEvent, initial: true) { _, value in
            if value { nav.newEvent = false; editing = nil; showEditor = true }
        }
        .sheet(isPresented: $showEditor) { EventEditor(event: nil, day: nav.date) }
        .sheet(item: $editing) { EventEditor(event: $0, day: nav.date) }
        .sheet(item: $exporting) { EventSheet(event: $0) }
        .confirmationDialog("Удалить событие?", isPresented: Binding(get: { clearing != nil },
            set: { if !$0 { clearing = nil } }), titleVisibility: .visible, presenting: clearing) { event in
            if event.recurrence?.frequency != "none", event.recurrence != nil {
                Button("Только этот повтор", role: .destructive) { delete(event, "one") }
                Button("Этот и следующие", role: .destructive) { delete(event, "future") }
            }
            Button("Удалить целиком", role: .destructive) { delete(event, "series") }
        }
    }

    private func eventCard(_ event: Event) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(event.title).editorial()
            Text(event.allDay == true ? "Весь день" : Dates.label(event.occurrenceStart, time: true))
            if event.occurrenceEnd != nil, let end = event.end {
                Text("До " + Dates.label(event.allDay == true ? Dates.day(end) : Dates.instant(end), time: event.allDay != true)).font(.footnote)
            }
            if let text = event.description, !text.isEmpty { Text(text).foregroundStyle(.secondary) }
            if let place = event.location, !place.isEmpty { MapButton(place: place) }
            if let link = safeURL(event.url) { Link("Открыть ссылку", destination: link) }
            if let trip = event.tripId { NavigationLink("К поездке", value: Destination.trip(trip)) }
            if let photo = event.linkedPhotoId {
                Button("Открыть фото") { nav.go(SpaceRoute(tab: .memories, photoID: photo)) }
            }
            HStack {
                Button("В календарь iPhone", systemImage: "calendar.badge.plus") { exporting = event }
                Spacer()
                if event.editable {
                    Menu {
                        Button("Изменить") { editing = event }.accessibilityIdentifier("event.edit")
                        Button("Удалить", role: .destructive) { clearing = event }
                    } label: { Label("Действия", systemImage: "ellipsis.circle").labelStyle(.iconOnly).frame(width: 44, height: 44) }
                    .accessibilityIdentifier("event.more")
                }
            }
        }.card()
    }

    private func delete(_ event: Event, _ scope: String) {
        Task { await store.perform {
            try await store.remove(.events, id: event.id, extra: ["scope":scope, "occurrenceStart":event.anchor,
                "occurrenceDate":event.anchorDay])
        } }
    }
}

struct EventEditor: View {
    @Environment(Store.self) var store
    let event: Event?
    let day: Date
    @State private var name = ""
    @State private var notes = ""
    @State private var start = Date()
    @State private var end = Date()
    @State private var ends = false
    @State private var allDay = false
    @State private var scope = "couple"
    @State private var shared = false
    @State private var category = "date"
    @State private var location = ""
    @State private var url = ""
    @State private var zone = TimeZone.current.identifier
    @State private var frequency = "none"
    @State private var interval = 1
    @State private var limited = false
    @State private var until = Date()
    @State private var reminders = Set([60])
    @State private var minutes = ""
    @State private var editScope = "series"
    @State private var prepared = false

    var body: some View {
        Editor(title: event == nil ? "Новое событие" : "Событие", valid: !name.isEmpty, save: save) {
            Section {
                TextField("Название", text: $name).accessibilityIdentifier("event.name")
                TextField("Описание", text: $notes, axis: .vertical)
                TextField("Место", text: $location)
                TextField("Ссылка", text: $url).keyboardType(.URL).textInputAutocapitalization(.never)
                Picker("Категория", selection: $category) {
                    Text("Свидание").tag("date"); Text("Планы").tag("plan")
                    Text("Поездка").tag("travel"); Text("Другое").tag("other")
                }
                Picker("Для кого", selection: $scope) {
                    Text("Для двоих").tag("couple"); Text("Личное").tag("personal")
                }.disabled(event != nil)
                if scope == "personal" { Toggle("Показывать партнёру", isOn: $shared) }
            }
            Section("Когда") {
                Toggle("Весь день", isOn: $allDay)
                DatePicker("Начало", selection: $start, displayedComponents: allDay ? [.date] : [.date, .hourAndMinute])
                Toggle("Указать окончание", isOn: $ends)
                if ends { DatePicker("Конец", selection: $end, displayedComponents: allDay ? [.date] : [.date, .hourAndMinute]) }
                Picker("Часовой пояс", selection: $zone) {
                    ForEach(TimeZone.knownTimeZoneIdentifiers, id: \.self) { Text($0).tag($0) }
                }
            }.environment(\.timeZone, allDay ? .current : TimeZone(identifier: zone) ?? .current)
            Section("Повторение и напоминание") {
                if let event, event.recurrence?.frequency != "none" {
                    Picker("Изменить", selection: $editScope) {
                        Text("Этот повтор").tag("one"); Text("Этот и следующие").tag("future"); Text("Всю серию").tag("series")
                    }
                }
                if editScope != "one" {
                    Picker("Повторять", selection: $frequency) {
                        Text("Никогда").tag("none"); Text("По дням").tag("daily")
                        Text("По неделям").tag("weekly"); Text("По месяцам").tag("monthly"); Text("По годам").tag("yearly")
                    }
                    if frequency != "none" {
                        Stepper("Интервал · \(interval)", value: $interval, in: 1...365)
                        Toggle("Ограничить серию", isOn: $limited)
                        if limited { DatePicker("До", selection: $until, displayedComponents: .date) }
                    }
                }
                ForEach(Set([0,60,1440,4320,10080,43200]).union(reminders).sorted(), id: \.self) { value in
                    Button(value == 0 ? "В момент события" : "За \(value) мин.",
                           systemImage: reminders.contains(value) ? "checkmark.circle.fill" : "circle") {
                        if !reminders.insert(value).inserted { reminders.remove(value) }
                    }.disabled(!reminders.contains(value) && reminders.count >= 6)
                }
                TextField("Ещё одно напоминание в минутах", text: $minutes).keyboardType(.numberPad)
            }
        }
        .onAppear { prepare() }
        .onChange(of: editScope) { _, mode in
            guard let event else { return }
            if mode == "series" { start = event.localDayOrTime(event.startsAt) ?? start; end = event.localDayOrTime(event.endsAt, isEnd: true) ?? end }
            else { start = event.start ?? start; end = event.end ?? end }
        }
    }

    private func prepare() {
        guard !prepared else { return }
        prepared = true
        start = Dates.calendar().date(bySettingHour: 18, minute: 0, second: 0, of: day) ?? day
        end = start.addingTimeInterval(3600)
        guard let event else { return }
        name = event.title; notes = event.description ?? ""; category = event.category ?? "date"
        allDay = event.allDay == true; zone = event.zone.identifier
        frequency = event.recurrence?.frequency ?? "none"
        editScope = frequency == "none" ? "series" : "one"
        start = event.start ?? day; end = event.end ?? start; ends = event.occurrenceEnd != nil
        location = event.location ?? ""; url = event.url ?? ""
        scope = event.scope ?? "couple"; shared = event.visibility == "partner"
        interval = event.recurrence?.interval ?? 1
        if let date = Dates.parse(event.recurrence?.until) { limited = true; until = date }
        reminders = Set(event.reminders ?? [])
    }

    private func save() async throws {
        if ends && (allDay ? Dates.day(end) < Dates.day(start) : end < start) {
            throw Failure.input("Окончание раньше начала.")
        }
        let startText = allDay ? Dates.day(start) + "T00:00:00.000Z" : Dates.instant(start)
        let endText = allDay ? Dates.day(end) + "T23:59:59.999Z" : Dates.instant(end)
        var selected = reminders
        if !minutes.isEmpty {
            guard let n = Int(minutes), (5...525600).contains(n), selected.count < 6 else {
                throw Failure.input("Можно выбрать до шести напоминаний. Укажите от 5 до 525600 минут.")
            }
            selected.insert(n)
        }
        let payload = EventWrite(id: event?.id, title: name, description: notes, category: category, startsAt: startText,
            endsAt: ends ? endText : nil, allDay: allDay, timeZone: zone, scope: scope,
            visibility: scope == "couple" || shared ? "partner" : "private", location: location, url: url,
            recurrence: Recurrence(frequency: frequency, interval: interval,
                until: frequency != "none" && limited ? Dates.day(until) : nil),
            reminders: selected.sorted(), editScope: editScope, splitAt: event?.anchor, splitDate: event?.anchorDay)
        try await store.mutation {
            _ = try await store.client.write(.events, event == nil ? .post : .patch, body: payload, as: Acknowledged.self)
        }
    }
}
