import SwiftUI

private struct CalendarPage {
    var data: ReadResult<EventList>?
    var unavailable: Bool
}

struct CalendarScreen: View {
    var focus: (id:String, date:String, anchor:String?)?
    @Environment(Store.self) var store
    @Environment(Navigator.self) var nav
    @State private var editing: Event?
    @State private var inviting: Event?
    @State private var addingPhoto: Event?
    @State private var showApple = false
    @State private var clearing: Event?
    @State private var showEditor = false

    var body: some View {
        Group {
            if let focus, let date = Dates.parse(focus.date) {
                Loaded(fetch: {
                    try await store.repository.get(.events,query:[
                        "from":Dates.instant(date.addingTimeInterval(-1)),
                        "to":Dates.instant(date.addingTimeInterval(1))],as:EventList.self)
                }) { result in
                    Page {
                        if let event = result.events.first(where:{
                            $0.id == focus.id && $0.visibility == "partner" &&
                            (focus.anchor == nil || $0.anchor == focus.anchor)
                        }) { eventCard(event) }
                        else { Text("Объект больше недоступен") }
                    }
                }
            } else { calendar }
        }
        .navigationTitle("Календарь").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            Button("Синхронизация с Apple",systemImage:"calendar.badge.clock") { showApple = true }
                .disabled(store.offline || store.environment == .mock)
            Button("Новое событие", systemImage: "plus") { editing = nil; showEditor = true }
                .accessibilityIdentifier("event.new").disabled(store.readOnly)
        }
        .onChange(of: nav.newEvent, initial: true) { _, value in
            if value { nav.newEvent = false; editing = nil; showEditor = true }
        }
        .sheet(isPresented: $showEditor) { EventEditor(event: nil, day: nav.date) }
        .sheet(item: $editing) { EventEditor(event: $0, day: $0.start ?? nav.date) }
        .sheet(item:$inviting) { event in CirclePanel(start:.event,suggestion:event.title,date:event.start) }
        .sheet(item: $addingPhoto) { PhotoUploader(album:nil, targetEvent:$0) }
        .sheet(isPresented: $showApple) { AppleCalendarSettings() }
        .sheet(item: $clearing) { event in
            deletionSheet(event)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
    }

    private var calendar: some View {
        @Bindable var router = nav
        return Loaded(key: String(Dates.day(nav.date).prefix(7)), fetch: {
            do { return CalendarPage(data:try await store.repository.events(month:nav.date), unavailable:false) }
            catch Failure.offline { return CalendarPage(data:nil, unavailable:true) }
        }) { result in
            let month = MonthIndex(day: nav.date, items: result.data?.value.events ?? [])
            ScrollViewReader { reader in
                Page {
                    CachedLabel(saved: result.data?.saved)
                    MonthPicker(day: $router.date, month: month)
                    CircleDay(day:nav.date)
                    Text(Dates.label(Dates.day(nav.date))).editorial(.title3)
                    let events = month.events[Dates.calendar().startOfDay(for: nav.date)] ?? []
                    if let mark = CivilDay.mark(Dates.day(nav.date)) {
                        Label(mark.label,systemImage:mark.kind == .working ? "briefcase" : "calendar")
                            .foregroundStyle(mark.kind == .working ? Ink.gold : Ink.danger)
                            .accessibilityElement(children:.ignore).accessibilityLabel(mark.label)
                            .accessibilityIdentifier("calendar.civil")
                    }
                    if result.unavailable {
                        Button("События недоступны · Повторить") { Task { await store.restore() } }.buttonStyle(SoftButton())
                    } else if events.isEmpty {
                        EmptyPanel(icon: "calendar", title: "Свободный день",
                                   message: "Выберите другую дату или запланируйте время вдвоём.",
                                   button: store.readOnly ? nil : "Добавить событие") { showEditor = true }
                    }
                    ForEach(events, id: \.key) { event in eventCard(event).id(event.key) }
                    upcoming(month)
                    NavigationLink("Все планы пары", value: Destination.module(.plan)).buttonStyle(TextAction())
                        .accessibilityIdentifier("calendar.end")
                }
                .onChange(of: [nav.eventID,nav.eventAnchor], initial: true) { _, _ in
                    guard let value = nav.eventID, !result.unavailable else { return }
                    defer { nav.eventAnchor = nil }
                    let anchor = nav.eventAnchor
                    let day = Dates.calendar().startOfDay(for: nav.date)
                    let matches: (Event) -> Bool = { $0.id == value && (anchor == nil || $0.anchor == anchor) }
                    guard let event = month.events[day]?.first(where: matches) ?? month.ordered.first(where: matches) else {
                        nav.eventID = nil
                        store.notice = "В выбранном месяце событие недоступно. Проверьте дату и права доступа."
                        return
                    }
                    if !event.includes(day), let start = event.start { nav.date = start }
                    reader.scrollTo(event.key, anchor: .top)
                    nav.eventID = nil
                }
            }
        }
    }

    private func deletionSheet(_ event: Event) -> some View {
        let series = event.recurrence.map { $0.frequency != "none" } ?? false
        return NavigationStack {
            List {
                Section {
                    Text(event.title).editorial(.title3)
                    Text(Dates.label(event.occurrenceStart, time: event.allDay != true))
                        .font(.subheadline).foregroundStyle(Ink.detail)
                }
                Section {
                    if series {
                        Button("Только этот повтор", role: .destructive) { delete(event, "one") }
                        Button("Этот и следующие", role: .destructive) { delete(event, "future") }
                    }
                    Button("Удалить целиком", role: .destructive) { delete(event, "series") }
                } footer: {
                    Text(series ? "«Удалить целиком» удалит всю серию, включая предыдущие повторы." : "Вернуть удалённое событие нельзя.")
                }
                .disabled(store.busy || store.readOnly)
            }
            .paper()
            .navigationTitle("Удалить событие?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена") { clearing = nil }.accessibilityIdentifier("event.cancelDeletion")
                }
            }
        }
        .preferredColorScheme(.dark)
    }

    private func eventCard(_ event: Event) -> some View {
        let category = event.automatic == true && event.category != "vehicle"
            ? "Памятная дата" : CalendarCategory.label(event.category)
        let badge = PrivacyBadge(personal: event.visibility == "private", compact: true)
        let time = eventTime(event)
        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 5) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { Kicker(category); badge }.fixedSize()
                    VStack(alignment: .leading, spacing: 4) { Kicker(category); badge }
                }
                Text(event.title).editorial().fixedSize(horizontal: false, vertical: true)
            }
            .padding(.top, 12).padding(.trailing, event.editable ? 44 : 9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .topTrailing) {
                if event.editable { eventMenu(event).padding(.top, 1) }
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 0) {
                    time.fixedSize()
                    Spacer(minLength: 4)
                    eventActions(event)
                }
                // Long ranges and large Dynamic Type sizes may need more width.
                VStack(alignment: .leading, spacing: 0) {
                    time.fixedSize(horizontal: false, vertical: true).padding(.trailing, 9)
                    eventActions(event).frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
            .frame(minHeight: 44)
            eventDetails(event)
        }
        .padding(.leading, 16).padding(.trailing, 7).padding(.bottom, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Ink.surface, in: RoundedRectangle(cornerRadius: Ink.radius, style: .continuous))
        .tint(Ink.leaf)
    }

    private func eventTime(_ event: Event) -> some View {
        HStack(spacing: 7) {
            Image(systemName: event.allDay == true ? "sun.max" : "clock")
                .foregroundStyle(Ink.detail).accessibilityHidden(true)
            Text(event.cardTime(showDate: focus != nil)).monospacedDigit()
                .accessibilityIdentifier("event.time")
        }.font(.callout.weight(.medium))
    }

    private func eventMenu(_ event: Event) -> some View {
        Menu {
            Button("Пригласить друзей") { inviting = event }.disabled(store.offline)
            if event.scope == "couple" {
                Button("Добавить фото") { addingPhoto = event }
            }
            Button("Изменить") { editing = event }.accessibilityIdentifier("event.edit")
            Button("Удалить", role: .destructive) { clearing = event }.accessibilityIdentifier("event.delete")
        } label: {
            Label("Действия", systemImage: "ellipsis.circle")
                .labelStyle(.iconOnly).font(.title3).minimumTapTarget()
        }
        .foregroundStyle(Ink.text)
        .accessibilityIdentifier("event.more").disabled(store.readOnly)
    }

    private func eventActions(_ event: Event) -> some View {
        HStack(spacing: 0) {
            if let place = event.location, !place.isEmpty {
                MapButton(place: place, compact: true).accessibilityIdentifier("event.map")
            }
            if event.automatic != true && event.visibility == "partner" {
                let recurring = event.recurrence.map { $0.frequency != "none" } ?? false
                ChatShare(CardRef(.event, event.id, anchor: recurring ? event.anchor : nil), compact: true)
            }
            if event.scope == "couple", event.visibility == "partner", event.appleKind != nil {
                Button {
                    Task { await AppleCalendar.shared.single(store, event: event) }
                } label: {
                    Label("В календарь Apple", systemImage: "calendar.badge.plus")
                        .labelStyle(.iconOnly).imageScale(.large).minimumTapTarget()
                }
                .accessibilityIdentifier("event.apple")
                .disabled(store.offline || AppleCalendar.shared.running)
            }
        }
        .fixedSize()
    }

    private func eventDetails(_ event: Event) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            #if TWO_LIVE_BETA || TWO_PRODUCTION
            if event.category == "vehicle" {
                NavigationLink { VehicleList(selectedID: event.vehicleId) } label: {
                    Label("Автомобиль", systemImage: "car")
                }
            }
            #endif
            if let rule = event.recurrence, rule.frequency != "none" {
                Label((event.hasOccurrenceOverride == true ? "Изменённый повтор · " : "") + rule.label,
                      systemImage: "repeat").foregroundStyle(Ink.detail)
            }
            if event.allDay != true, event.zone != .current {
                Text("Время на этом устройстве · Пояс события " + event.zone.identifier).font(.footnote)
            }
            if let text = event.description, !text.isEmpty { Text(text).foregroundStyle(.secondary) }
            if let link = safeURL(event.url) { Link("Открыть ссылку", destination: link) }
            if let entry = event.linkedEntryTitle { Label(entry, systemImage: "square.grid.2x2") }
            if let trip = event.tripId { NavigationLink("К поездке", value: Destination.trip(trip)) }
            if let photo = event.linkedPhotoId {
                Button("Открыть фото") { nav.go(SpaceRoute(tab: .memories, photoID: photo)) }
            }
        }
        .font(.subheadline).padding(.trailing, 9)
    }

    @ViewBuilder private func upcoming(_ month: MonthIndex) -> some View {
        let c = Dates.calendar()
        let today = c.startOfDay(for: Date())
        let items = month.ordered.filter {
            guard let start = $0.start else { return false }
            return start >= today && !c.isDate(start, inSameDayAs: nav.date)
        }.prefix(5)
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text("Ещё в этом месяце").editorial(.title3)
                ForEach(items, id: \.key) { event in
                    Button {
                        if let day = event.start {
                            nav.date = day
                            nav.eventID = event.id
                            nav.eventAnchor = event.anchor
                        }
                    } label: {
                        Row(icon: "calendar", title: event.title,
                            detail: Dates.label(event.allDay == true ? String(event.occurrenceStart.prefix(10)) : event.occurrenceStart,
                                                time: event.allDay != true))
                    }
                }
            }.card()
        }
    }

    private func delete(_ event: Event, _ scope: String) {
        clearing = nil
        Task { await store.perform {
            try await store.remove(.events, id: event.id, extra: event.deletionQuery(scope: scope))
        } }
    }
}

private struct MonthPicker: View {
    @Binding var day: Date
    let month: MonthIndex
    @State private var jump = false
    @Environment(\.dynamicTypeSize) private var size
    private let c = Dates.calendar()
    private var title: String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "ru_RU")
        formatter.dateFormat = "LLLL yyyy"
        return formatter.string(from: day).capitalized
    }

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 4) {
                Button { jump = true } label: {
                    HStack { Text(title).editorial(.title3); Image(systemName: "chevron.down").font(.caption) }
                        .minimumTapTarget()
                }.accessibilityIdentifier("calendar.picker")
                Spacer(minLength: 0)
                Button { move(-1) } label: { Image(systemName: "chevron.left").frame(width: 44, height: 44) }
                    .accessibilityLabel("Предыдущий месяц")
                Button { move(1) } label: { Image(systemName: "chevron.right").frame(width: 44, height: 44) }
                    .accessibilityLabel("Следующий месяц")
            }
            if size.isAccessibilitySize {
                DatePicker("Дата", selection: $day, displayedComponents: .date)
            } else {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 0) {
                    ForEach(["Пн","Вт","Ср","Чт","Пт","Сб","Вс"], id: \.self) { label in
                        Text(label).font(.caption.weight(.medium)).foregroundStyle(Ink.detail).accessibilityHidden(true)
                    }
                    ForEach(0..<month.offset, id: \.self) { _ in Color.clear.frame(height: 44) }
                    ForEach(month.days, id: \.self) { date in cell(date) }
                }
            }
            if !c.isDateInToday(day) {
                Button("Сегодня") { day = Date() }.buttonStyle(TextAction()).accessibilityIdentifier("calendar.today")
            }
        }.padding(.horizontal, 8).padding(.vertical, 12).background(Ink.surface, in: RoundedRectangle(cornerRadius: 20))
        .sheet(isPresented: $jump) {
            NavigationStack {
                DatePicker("Выбор даты", selection: $day, displayedComponents: .date)
                    .datePickerStyle(.wheel).labelsHidden()
                    .navigationTitle("Перейти к дате").navigationBarTitleDisplayMode(.inline)
                    .toolbar { Button("Готово") { jump = false }.accessibilityIdentifier("month.done") }
            }.presentationDetents([.medium, .large])
        }
    }

    private func cell(_ date: Date) -> some View {
        let selected = c.isDate(day, inSameDayAs: date)
        let today = c.isDateInToday(date)
        let count = month.events[date]?.count ?? 0
        let mark = CivilDay.mark(Dates.day(date))
        let color = mark?.kind == .working ? Ink.gold : mark == nil ? Ink.text : Ink.danger
        return Button { day = date } label: {
            Text(String(c.component(.day, from: date))).font(.body.weight(selected || today ? .semibold : .regular))
                .foregroundStyle(selected ? .white : color)
                .frame(width: 40, height: 40)
                .background(selected ? Ink.forest : Color.clear, in: Circle())
                .overlay {
                    if mark?.kind == .transfer {
                        Circle().strokeBorder(selected ? .white : Ink.danger,style:StrokeStyle(lineWidth:1.5,dash:[3,3]))
                    } else if mark?.kind == .working {
                        Circle().strokeBorder(Ink.gold,lineWidth:1.5)
                    }
                }
                .overlay(Circle().strokeBorder(today ? Ink.accent : .clear, lineWidth: 2))
                .overlay(alignment: .bottom) {
                    if count > 0 { Circle().fill(selected ? .white : Ink.gold).frame(width: 5, height: 5).padding(.bottom, 4) }
                }
                .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(Text(date, format: .dateTime.day().month(.wide).year()))
        .accessibilityIdentifier("calendar.day." + Dates.day(date))
        .accessibilityValue((today ? "Сегодня. " : "") + (mark.map { $0.label + ". " } ?? "") + "Событий · \(count)")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func move(_ step: Int) { day = c.date(byAdding: .month, value: step, to: day) ?? day }
}

struct EventEditor: View {
    @Environment(Store.self) var store
    let event: Event?
    let day: Date
    @State private var name = ""
    @State private var detailsExpanded = false
    @State private var notes = ""
    @State private var start = Date()
    @State private var endSelection = EventEndSelection()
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

    private var editorZone: TimeZone { allDay ? .current : TimeZone(identifier: zone) ?? .current }
    private var end: Date { endSelection.value(start: start, allDay: allDay, zone: editorZone) }
    private var endBinding: Binding<Date> {
        Binding(get: { end }, set: { endSelection.select($0, start: start, allDay: allDay, zone: editorZone) })
    }

    private var reminderLabel: String {
        var values = reminders
        if let custom = Int(minutes) { values.insert(custom) }
        let labels = values.sorted().map { value -> String in
            if value == 0 { return "в момент события" }
            if value % 1440 == 0 { return "за " + String(value / 1440) + " дн." }
            if value % 60 == 0 { return "за " + String(value / 60) + " ч." }
            return "за " + String(value) + " мин."
        }
        return "Напоминания · " + (labels.isEmpty ? "нет" : labels.joined(separator:", "))
    }

    var body: some View {
        Editor(title: event == nil ? "Новое событие" : "Событие", valid: !name.isEmpty, save: save) {
            Section {
                TextField("Название", text: $name).accessibilityIdentifier("event.name")

                Picker("Для кого", selection: $scope) {
                    Text("Для двоих").tag("couple"); Text("Личное").tag("personal")
                }.disabled(event != nil)
                if scope == "personal" { Toggle("Показывать партнёру", isOn: $shared).disabled(editScope == "one") }
            }
            Section("Когда") {
                Toggle("Весь день", isOn: $allDay)
                DatePicker("Начало", selection: $start, displayedComponents: allDay ? [.date] : [.date, .hourAndMinute])
                Toggle("Указать окончание", isOn: $ends)
                if ends { DatePicker("Конец", selection: endBinding, displayedComponents: allDay ? [.date] : [.date, .hourAndMinute]) }
            }.environment(\.timeZone, editorZone)
            Section {
                DisclosureGroup(reminderLabel) {
                    ForEach(Set([0,60,1440,4320,10080,43200]).union(reminders).sorted(), id: \.self) { value in
                        Button(value == 0 ? "В момент события" : "За \(value) мин.",
                               systemImage: reminders.contains(value) ? "checkmark.circle.fill" : "circle") {
                            if !reminders.insert(value).inserted { reminders.remove(value) }
                        }.disabled(!reminders.contains(value) && reminders.count >= 6)
                    }
                    TextField("Ещё одно напоминание в минутах", text: $minutes).keyboardType(.numberPad)
                }
            }
            Section("Повторение") {
                if let event, let rule = event.recurrence, rule.frequency != "none" {
                    if event.hasOccurrenceOverride == true {
                        Text("У этого повтора свои данные. Чтобы изменить всю серию, откройте неизменённый повтор.").font(.footnote)
                    }
                    Picker("Изменить", selection: $editScope) {
                        Text("Этот повтор").tag("one"); Text("Этот и следующие").tag("future")
                        if event.hasOccurrenceOverride != true { Text("Всю серию").tag("series") }
                    }
                }
                if editScope != "one" {
                    Picker("Повторять", selection: $frequency) {
                        Text("Никогда").tag("none"); Text("По дням").tag("daily")
                        Text("По неделям").tag("weekly"); Text("По месяцам").tag("monthly"); Text("По годам").tag("yearly")
                        Text("Интервал в днях").tag("custom")
                    }
                    if frequency != "none" {
                        Stepper("Интервал · \(interval)", value: $interval, in: 1...365)
                        Toggle("Ограничить серию", isOn: $limited)
                        if limited { DatePicker("До", selection: $until, displayedComponents: .date) }
                    }
                }
            }
            Section {
                Picker("Категория", selection: $category) {
                    ForEach(CalendarCategory.choices, id: \.0) { choice in
                        Text(choice.1).tag(choice.0)
                    }
                    if !CalendarCategory.choices.contains(where: { $0.0 == category }) {
                        Text(CalendarCategory.label(category)).tag(category)
                    }
                }
                DisclosureGroup("Описание, место и ссылка", isExpanded: $detailsExpanded) {
                    TextField("Описание", text: $notes, axis: .vertical)
                    TextField("Место", text: $location)
                    TextField("Ссылка", text: $url).keyboardType(.URL).textInputAutocapitalization(.never)
                }
            }
        }
        .onAppear {
            prepare()
            detailsExpanded = !notes.isEmpty || !location.isEmpty || !url.isEmpty
        }
        .onChange(of: editScope) { _, mode in
            guard let event else { return }
            if mode == "series" {
                start = event.localDayOrTime(event.startsAt) ?? start
                endSelection = EventEndSelection(saved: event.localDayOrTime(event.endsAt, isEnd: true))
                ends = event.endsAt != nil
            } else {
                prepareOccurrence(event)
            }
        }
    }

    private func prepareOccurrence(_ event: Event) {
        start = event.start ?? day
        ends = event.occurrenceEnd != nil
        endSelection = EventEndSelection(saved: ends ? event.end : nil)
    }

    private func prepare() {
        guard !prepared else { return }
        prepared = true
        start = Dates.calendar().date(bySettingHour: 18, minute: 0, second: 0, of: day) ?? day
        guard let event else { return }
        name = event.title; notes = event.description ?? ""; category = event.category ?? "date"
        allDay = event.allDay == true; zone = event.zone.identifier
        frequency = event.recurrence?.frequency ?? "none"
        editScope = frequency == "none" ? "series" : "one"
        prepareOccurrence(event)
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
        let firstDay = Dates.day(start,zone:allDay ? .current : TimeZone(identifier:zone) ?? .current)
        if limited && frequency != "none" && editScope != "one" && Dates.day(until) < firstDay {
            throw Failure.input("Серия заканчивается раньше первого события.")
        }
        if editScope == "future" && limited, let event, Dates.day(until) < event.anchorDay { throw Failure.input("Серия заканчивается раньше выбранного повтора.") }
        if editScope == "future" && frequency == "none" {
            throw Failure.input("Для будущей части серии выберите повторение. Один экземпляр можно изменить отдельно.")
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
        guard selected.count <= 6 else { throw Failure.input("Допускается до шести напоминаний.") }
        let payload = EventWrite(id: event?.id, title: name, description: notes, category: category, startsAt: startText,
            endsAt: ends ? endText : nil, allDay: allDay, timeZone: zone, scope: scope,
            visibility: scope == "couple" || shared ? "partner" : "private", location: location, url: url,
            recurrence: Recurrence(frequency: frequency, interval: interval,
                until: frequency != "none" && limited ? Dates.day(until) : nil),
            reminders: selected.sorted(), editScope: editScope, splitAt: event?.anchor, splitDate: event?.anchorDay)
        let fields = try JSONDecoder().decode(Fields.self,from:JSONEncoder().encode(payload))
        try await store.change(.events,event == nil ? .post : .patch,fields)
    }
}
