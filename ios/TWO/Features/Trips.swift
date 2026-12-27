import SwiftUI
import UniformTypeIdentifiers

struct Trips: View {
    @Environment(Store.self) private var store
    @State private var add = false
    @State private var period = TripPeriod.all
    var body: some View {
        Loaded(fetch: { try await store.repository.get(.trips, as: TripsList.self) }) { data in
            Page {
                Picker("Статус",selection:$period) {
                    ForEach(TripPeriod.allCases,id:\.self) { Text($0.rawValue).tag($0) }
                }.accessibilityIdentifier("trip.period")
                let trips = data.trips.filter { period == .all || $0.period(on:Dates.day(Date())) == period }
                if trips.isEmpty {
                    EmptyPanel(icon:"airplane",title:period == .all ? "Куда отправимся?" : "Пока нет поездок",
                               message:period == .all ? "Объедините маршрут, билеты, багаж и бюджет в одной поездке." : "Посмотрите другие разделы.",
                               button:period == .all ? (store.offline ? nil : "Запланировать поездку") : "Ко всем поездкам") {
                        if period == .all { add = true } else { period = .all }
                    }
                }
                ForEach(trips) { trip in
                    NavigationLink(value: Destination.trip(trip.id)) {
                        TripCover(trip: trip)
                    }.accessibilityIdentifier("trip." + trip.id)
                }
            }
        }.navigationTitle("Путешествия")
        .toolbar { Button("Новая поездка", systemImage: "plus") { add = true }.disabled(store.offline).accessibilityIdentifier("trip.new") }
        .sheet(isPresented: $add) { TripEditor(trip: nil) }
    }
}

private extension Trip {
    var dates: String { Dates.label(startsOn) + " — " + Dates.label(endsOn) }
}

private struct TripCover: View {
    let trip: Trip
    private var status: String {
        if trip.status == "archived" { return "В архиве" }
        if trip.period(on:Dates.day(Date())) == .completed { return "Завершена" }
        if let date = Dates.parse(trip.startsOn), date > Date() {
            let days = Dates.days(from: Date(), through: date) - 1
            return "До отъезда · \(days) " + Home.days(days)
        }
        if let start = Dates.parse(trip.startsOn), start <= Date(),
           let end = Dates.parse(trip.endsOn), Dates.day(end) >= Dates.day(Date()) { return "В пути" }
        return "Запланирована"
    }

    var body: some View {
        let photo = trip.coverPhotoId ?? trip.albumCoverPhotoId
        let place = [trip.country, trip.cities?.joined(separator: ", ")].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 10) {
            Label(status, systemImage: "airplane").font(.subheadline.weight(.semibold))
            Spacer(minLength: 48)
            Text(trip.title).editorial(.largeTitle)
            if !place.isEmpty { Text(place).font(.headline) }
            Text(trip.dates).font(.subheadline)
        }.multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).padding(20)
            .foregroundStyle(photo == nil ? Ink.gold : Color.white)
            .background {
                if let photo {
                    ZStack {
                        Ink.forest
                        Picture(path: "/api/couples/photos/" + photo)
                        LinearGradient(colors: [.black.opacity(0.64),.black.opacity(0.46),.black.opacity(0.83)], startPoint: .top, endPoint: .bottom)
                    }
                } else {
                    LinearGradient(colors: [Ink.wash,Ink.accent.opacity(0.4)], startPoint: .topLeading, endPoint: .bottomTrailing)
                        .overlay(alignment: .topTrailing) {
                            Image(systemName: "globe.europe.africa").font(.system(size: 166, weight: .ultraLight))
                                .foregroundStyle(Ink.forest.opacity(0.11)).offset(x: 28, y: -38).accessibilityHidden(true)
                        }
                }
            }.clipShape(RoundedRectangle(cornerRadius: 24))
    }
}

private struct TripEditor: View {
    @Environment(Store.self) private var store
    let trip: Trip?
    @State private var data: Fields
    init(trip: Trip?) {
        self.trip = trip
        _data = State(initialValue: ["id":.optional(trip?.id), "title":.s(trip?.title ?? ""),
            "country":.s(trip?.country ?? ""), "cities":.list((trip?.cities ?? []).map(Value.s)),
            "description":.s(trip?.description ?? ""), "status":.s(trip?.status ?? "planned"),
            "startsOn":.s(trip?.startsOn ?? Dates.day(Date())), "endsOn":.s(trip?.endsOn ?? Dates.day(Date()))])
    }
    var body: some View {
        let f = FieldsForm(data: $data)
        Editor(title: "Путешествие", valid: !(data["title"]?.text.isEmpty ?? true), save: {
            try await store.change(.trips, trip == nil ? .post : .patch, data)
        }) {
            f.text("title","Название")
            f.text("country","Страна")
            f.lines("cities","По одному городу в строке")
            f.text("description","Заметки")
            f.date("startsOn","Отъезд")
            f.date("endsOn","Возвращение")
            f.choice("status","Статус",[("planned","Запланировано"),("completed","Завершено"),("archived","В архиве")])
        }
    }
}

private enum Part: String, CaseIterable, Identifiable {
    case itinerary, booking, packing, task
    var id: String { rawValue }
    var name: String {
        switch self {
        case .itinerary: return "Маршрут"
        case .booking: return "Брони"
        case .packing: return "Багаж"
        case .task: return "Задачи"
        }
    }
    func items(_ data: TripsList, trip: String) -> [TripItem] {
        let rows: [TripItem]?
        switch self {
        case .itinerary: rows = data.itinerary
        case .booking: rows = data.bookings
        case .packing: rows = data.packing
        case .task: rows = data.tasks
        }
        return (rows ?? []).filter { $0.tripId == trip }
    }
}

struct TripDetail: View {
    let id: String
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(Navigator.self) private var nav
    @State private var part = Part.itinerary
    @State private var edit = false
    @State private var album = false
    @State private var add = false
    @State private var item: TripItem?
    @State private var documents: TripItem?
    @State private var removing: TripItem?
    @State private var packingDraft = ""
    @State private var taskDraft = ""
    @State private var submitting = false
    @FocusState private var composing: Bool

    var body: some View {
        Loaded(fetch: { try await store.repository.get(.trips, as: TripsList.self) }) { data in
            if let trip = data.trips.first(where: { $0.id == id }) {
                Page {
                    TripCover(trip: trip)
                    let today = Dates.day(Date())
                    let period = trip.period(on:today)
                    if period == .current { nextSteps(data, today:today) }
                    preparation(data)
                    if period == .upcoming { nextSteps(data, today:today) }
                    ChatShare(CardRef(.trip,trip.id))
                    if let notes = trip.description, !notes.isEmpty { Text(notes).font(.body) }
                    HStack {
                        if let album = trip.albumId {
                            NavigationLink("Альбом", value: Destination.gallery(album)).buttonStyle(TextAction())
                        } else if trip.calendarEventId != nil { Button("Создать альбом") { album = true } }
                        Spacer()
                        NavigationLink("Бюджет", value: Destination.finance(id)).buttonStyle(TextAction()).accessibilityIdentifier("trip.budget")
                    }.card()
                    if let event = trip.calendarEventId {
                        Button("Событие в календаре", systemImage: "calendar") {
                            nav.go(SpaceRoute(tab: .calendar, eventDate: trip.startsOn, eventID: event))
                        }.buttonStyle(TextAction())
                    }

                    Picker("Раздел", selection: $part) {
                        ForEach(Part.allCases) { Text($0.name).tag($0) }
                    }.pickerStyle(.segmented)
                    let rows = part.items(data, trip: id)
                    if part == .packing || part == .task {
                        quickEntry
                        if !rows.isEmpty {
                            let count = rows.filter { $0.ready == true || $0.completedAt != nil || $0.completed == true }.count
                            Text((part == .packing ? "Собрано " : "Выполнено ") + "\(count) из \(rows.count)")
                                .font(.footnote).foregroundStyle(Ink.detail).monospacedDigit()
                        }
                    }
                    if rows.isEmpty && (part == .packing || part == .task) {
                        Text(hint).font(.subheadline).foregroundStyle(Ink.detail)
                    } else if rows.isEmpty {
                        EmptyPanel(icon: part == .booking ? "ticket" : "suitcase", title: part.name, message: hint,
                                   button: store.offline ? nil : "Добавить") { add = true }
                    } else {
                        LazyVStack(spacing: 0) {
                            ForEach(rows) { row in
                                line(row)
                                if row.id != rows.last?.id { Divider().padding(.leading, 50) }
                            }
                        }
                        .background(Ink.surface, in: RoundedRectangle(cornerRadius: Ink.radius))
                        if part == .booking || part == .itinerary {
                            Button("Добавить", systemImage: "plus") { add = true }.buttonStyle(SoftButton()).disabled(store.offline)
                        }
                    }
                    if part == .task { taskLinks(data) }
                    management(trip)
                }
                .confirmationDialog("Убрать «" + (removing?.title ?? "") + "» из поездки?",
                    isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                    titleVisibility: .visible, presenting: removing
                ) { row in
                    Button(part == .task ? "Отвязать задачу" : "Удалить", role: .destructive) {
                        let kind = part.id
                        Task { await store.perform {
                            try await store.remove(.tripItems, id: row.id, extra: ["type": kind, "tripId": id])
                        } }
                    }
                    Button("Отмена", role: .cancel) {}
                }
                .sheet(isPresented: $edit) { TripEditor(trip: trip) }
                .sheet(isPresented: $album) { AlbumEditor(album: nil, calendarEventID: trip.calendarEventId) }
                .sheet(isPresented: $add) {
                    ItemEditor(trip: trip, part: part, row: nil,
                        draft: part == .packing ? packingDraft : part == .task ? taskDraft : "") {
                        if part == .packing { packingDraft = "" }
                        if part == .task { taskDraft = "" }
                    }
                }
                .sheet(item: $item) { ItemEditor(trip: trip, part: part, row: $0) }
                .sheet(item: $documents) { BookingFiles(id: $0.id) }
            } else { ContentUnavailableView("Поездка не найдена", systemImage: "map") }
        }.navigationBarTitleDisplayMode(.inline)
    }

    private func nextItem(_ rows:[TripItem], today:String) -> TripItem? {
        let now = Date()
        return rows.filter { item in
            guard item.completed != true, item.status != "cancelled" else { return false }
            if let end = item.endsAt ?? item.startsAt, end.count > 10, let instant = Dates.parse(end) {
                return instant >= now
            }
            return (item.tripDate ?? item.startsAt ?? "") >= today
        }.sorted { ($0.startsAt ?? $0.tripDate ?? "") < ($1.startsAt ?? $1.tripDate ?? "") }.first
    }

    @ViewBuilder private func nextSteps(_ data:TripsList, today:String) -> some View {
        if let stop = nextItem(Part.itinerary.items(data, trip:id), today:today) {
            Row(icon:"mappin", title:stop.title, detail:"Следующая остановка · " + Dates.label(stop.startsAt ?? stop.tripDate, time:stop.startsAt != nil)).card()
        }
        if let booking = nextItem(Part.booking.items(data, trip:id), today:today) {
            Button { documents = booking } label: {
                Row(icon:"ticket", title:booking.title, detail:"Билеты и документы · " + Dates.label(booking.startsAt, time:true)).card()
            }.buttonStyle(.plain)
        }
    }

    private var hint: String {
        switch part {
        case .itinerary: return "Составьте маршрут по дням. Добавьте первую остановку и адрес для Карт."
        case .booking: return "Добавьте бронь, чтобы хранить рядом билеты и документы."
        case .packing: return "Соберите список вещей и отметьте то, что уже в чемодане."
        case .task: return "Запишите, что нужно успеть до отъезда."
        }
    }

    private func preparation(_ data: TripsList) -> some View {
        let items = Part.packing.items(data, trip: id) + Part.task.items(data, trip: id)
        let done = items.filter { $0.ready == true || $0.completed == true || $0.completedAt != nil }.count
        let stops = Part.itinerary.items(data, trip: id).count
        let reservations = Part.booking.items(data, trip: id).count
        return VStack(alignment: .leading, spacing: 8) {
            Text("Подготовка").editorial(.title3)
            Text("Остановок · \(stops)     Броней · \(reservations)").foregroundStyle(Ink.detail)
            if !items.isEmpty {
                ProgressView(value: Double(done), total: Double(items.count)) { Text("Вещи и задачи · \(done) из \(items.count)") }
            }
        }.card()
    }

    @ViewBuilder private func taskLinks(_ data: TripsList) -> some View {
        let available = (data.tasks ?? []).filter { $0.tripId == nil }
        if !available.isEmpty {
            Menu {
                ForEach(available) { task in
                    Button(task.title) {
                        Task { await store.perform {
                            try await store.change(.tripItems, .post, ["type":"task","tripId":.s(id),"taskId":.s(task.id)])
                        } }
                    }
                }
            } label: { Label("Привязать задачу из коллекции", systemImage: "link").frame(minHeight: 44) }
            .disabled(store.offline || store.busy)
        }
    }

    private func management(_ trip: Trip) -> some View {
        let archived = trip.status == "archived"
        return DisclosureGroup("Управление поездкой") {
            VStack(alignment: .leading, spacing: 8) {
                Button("Изменить поездку") { edit = true }.buttonStyle(TextAction())
                Button(archived ? "Вернуть из архива" : "В архив") {
                    Task { await store.perform {
                        try await store.change(.trips, .patch, ["id":.s(id),"action":archived ? "restore" : "archive"])
                    } }
                }.buttonStyle(TextAction())
                Divider()
                DeleteButton(title: "Удалить поездку и связанные данные", context: "«" + trip.title + "» исчезнет у обоих участников.") {
                    try await store.remove(.trips, id: id)
                    dismiss()
                }
            }
        }.card().disabled(store.offline)
    }

    private func patch(_ row: TripItem, _ field: String, _ value: Value) {
        let data: Fields = ["id":.s(row.id), "type":.s(part.id), "tripId":.s(id), field:value]
        Task { await store.perform { try await store.change(.tripItems, .patch, data) } }
    }

    private var quickEntry: some View {
        let packing = part == .packing
        let draft = packing ? $packingDraft : $taskDraft
        let title = draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
        return HStack(spacing: 4) {
            TextField(packing ? "Добавить вещь" : "Новая задача", text: draft)
                .focused($composing).submitLabel(.done).onSubmit { submit(title, kind: part) }
                .frame(minHeight: 44).disabled(submitting).accessibilityIdentifier("trip.quick")
            Button("Добавить", systemImage: "plus.circle.fill") { submit(title, kind: part) }
                .labelStyle(.iconOnly).font(.title2).minimumTapTarget()
                .disabled(title.isEmpty || submitting || store.busy).accessibilityIdentifier("trip.quick.add")
            Button("Добавить с подробностями", systemImage: "slider.horizontal.3") {
                composing = false
                add = true
            }.labelStyle(.iconOnly).minimumTapTarget().disabled(submitting)
        }
        .padding(.leading, 14).padding(.trailing, 4)
        .background(Ink.wash, in: RoundedRectangle(cornerRadius: 14))
        .disabled(store.offline)
    }

    private func submit(_ title: String, kind: Part) {
        guard !title.isEmpty, !submitting, !store.busy, !store.offline else { return }
        submitting = true
        Task {
            defer { submitting = false }
            await store.perform {
                var fields: Fields = ["title": .s(title), "tripId": .s(id), "type": .s(kind.id)]
                if kind == .packing {
                    fields["quantity"] = "1"
                    fields["category"] = "Прочее"
                } else {
                    fields["mode"] = "create"
                }
                try await store.change(.tripItems, .post, fields)
                if kind == .packing { packingDraft = "" } else { taskDraft = "" }
                if part == kind { composing = true }
            }
        }
    }

    private func details(_ row: TripItem) -> String {
        if part == .packing {
            let category = row.category == "Прочее" ? nil : row.category
            let person = store.membership.members.first { $0.id == row.assigneeId }?.display_name
            return [category, person].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        }
        let start = (row.startsAt?.count ?? 0) <= 8 ? row.startsAt.map { String($0.prefix(5)) } : Dates.label(row.startsAt, time: true)
        let cost = row.amount.map { $0.text + " " + (row.currency ?? "") }
        return [Dates.label(row.tripDate), start, Dates.label(row.dueDate), row.description, row.address,
                row.location, row.reference, cost, row.comment]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func line(_ row: TripItem) -> some View {
        let done = row.completed ?? row.ready ?? (row.completedAt != nil)
        let info = details(row)
        return HStack(spacing: 3) {
            if part == .booking {
                Button("Билеты и документы", systemImage: "paperclip") { documents = row }
                    .labelStyle(.iconOnly).minimumTapTarget()
            } else {
                Button {
                    patch(row, part == .packing ? "ready" : "completed", .flag(!done))
                } label: {
                    Image(systemName: done ? "checkmark.circle.fill" : "circle")
                        .font(.title2).foregroundStyle(done ? Ink.gold : Ink.detail).minimumTapTarget()
                }
                .accessibilityLabel((done ? "Вернуть · " : "Готово · ") + row.title)
                .accessibilityIdentifier("trip.toggle." + row.id).disabled(store.offline || store.busy)
            }
            Button { item = row } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.title).font(.body.weight(.medium)).strikethrough(done)
                        .foregroundStyle(done ? Ink.detail : Ink.text).multilineTextAlignment(.leading)
                    if !info.isEmpty {
                        Text(info).font(.footnote).foregroundStyle(Ink.detail).lineLimit(2).multilineTextAlignment(.leading)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }.accessibilityHint("Изменить").accessibilityIdentifier("trip.item." + row.id)
            if let quantity = row.quantity?.text, let number = Decimal(string: quantity), number != 1 {
                Text("×" + number.formatted(.number.locale(Locale(identifier: "ru_RU"))))
                    .font(.subheadline).monospacedDigit().foregroundStyle(Ink.detail)
            }
            Menu {
                Button("Изменить", systemImage: "pencil") { item = row }
                if part == .booking { Button("Билеты и документы") { documents = row } }
                if let address = row.address ?? row.location, !address.isEmpty { MapButton(place: address) }
                if let url = safeURL(row.url) { Link("Открыть ссылку", destination: url) }
                if part == .itinerary {
                    Button("Выше") { patch(row,"move","up") }
                    Button("Ниже") { patch(row,"move","down") }
                }
                Button(part == .task ? "Отвязать задачу" : "Удалить", systemImage: "trash", role: .destructive) {
                    removing = row
                }.disabled(store.offline || store.busy)
            } label: {
                Image(systemName: "ellipsis").minimumTapTarget()
            }.accessibilityLabel("Действия · " + row.title)
        }
        .buttonStyle(.plain).padding(.horizontal, 4).padding(.vertical, 3)
    }
}

private struct ItemEditor: View {
    let trip: Trip
    let part: Part
    let row: TripItem?
    @Environment(Store.self) private var store
    @State private var data: Fields
    private let saved: () -> Void
    init(trip: Trip, part: Part, row: TripItem?, draft: String = "", saved: @escaping () -> Void = {}) {
        self.saved = saved
        self.trip = trip
        self.part = part
        self.row = row
        var fields: Fields = ["id":.optional(row?.id), "tripId":.s(trip.id), "type":.s(part.id),
                              "title":.s(row?.title ?? draft), "description":.s(row?.description ?? "")]
        if part == .itinerary {
            fields["placeEntryId"] = .optional(row?.placeEntryId)
            fields["tripDate"] = .optional(row?.tripDate ?? trip.startsOn)
            fields["startsAt"] = .optional(row?.startsAt.map { String($0.prefix(5)) })
            fields["location"] = .s(row?.location ?? "")
        }
        if part == .booking {
            fields["bookingType"] = .s(row?.bookingType ?? "flight")
            fields["status"] = .s(row?.status ?? "planned")
            fields["departure"] = .s(row?.departure ?? "")
            fields["arrival"] = .s(row?.arrival ?? "")
            fields["startsAt"] = .optional(row?.startsAt)
            fields["endsAt"] = .optional(row?.endsAt)
            fields["address"] = .s(row?.address ?? "")
            fields["reference"] = .s(row?.reference ?? "")
            fields["currency"] = .s(row?.currency ?? "RUB")
            fields["amount"] = .optional(row?.amount?.text)
            fields["comment"] = .s(row?.comment ?? "")
        }
        if [.booking,.itinerary].contains(part) { fields["url"] = .s(row?.url ?? "") }
        if part == .packing {
            fields["quantity"] = .s(row?.quantity?.text ?? "1")
            fields["category"] = .s(row?.category ?? "Прочее")
            fields["assigneeId"] = .optional(row?.assigneeId)
        }
        if part == .task {
            if row == nil { fields["mode"] = "create" }
            fields["dueDate"] = .optional(row?.dueDate)
            fields["priority"] = .s(row?.priority ?? "normal")
            fields["assignee"] = .s(row?.assignee ?? "both")
            fields["reminderDaysBefore"] = .s(row?.reminderDaysBefore ?? "0")
        }
        _data = State(initialValue: fields)
    }

    var body: some View {
        let f = FieldsForm(data: $data)
        let members = store.membership.members.map { ($0.id, $0.display_name ?? "Участник") }
        Editor(title: part.name, save: {
            var fields = data
            for key in ["amount","quantity"] {
                if let text = fields[key]?.text { fields[key] = .optional(text.replacingOccurrences(of: ",", with: ".")) }
            }
            if part == .itinerary {
                fields["placeEntryId"] = .optional(fields["placeEntryId"]?.text)
                fields["startsAt"] = .optional(fields["startsAt"]?.text)
            }
            if part == .packing { fields["assigneeId"] = .optional(fields["assigneeId"]?.text) }
            if part == .task { fields["reminderDaysBefore"] = .number(Double(fields["reminderDaysBefore"]?.text ?? "") ?? 0) }
            try await store.change(.tripItems, row == nil ? .post : .patch, fields)
            saved()
        }) {
            f.text("title","Название")
            switch part {
            case .itinerary:
                f.date("tripDate","День маршрута")
                f.text("startsAt","Время ЧЧ:ММ")
                f.text("location","Место")
                f.text("description","Описание")
                f.text("url","Ссылка")
                Loaded(fetch: { try await store.repository.get(.entries, query: ["kind":"collection","category":"place"], as: EntryList.self) }) { places in
                    f.choice("placeEntryId","Из коллекции",[("","Без привязки")] + places.entries.map { ($0.id, $0.title) })
                }
            case .booking:
                f.choice("bookingType","Тип",[("flight","Перелёт"),("train","Поезд"),("bus","Автобус"),("lodging","Отель"),
                    ("apartment","Квартира"),("car","Автомобиль"),("transfer","Трансфер"),("restaurant","Ресторан"),("tour","Тур"),("other","Прочее")])
                f.choice("status","Статус",[("planned","План"),("confirmed","Подтверждено"),("cancelled","Отмена"),("completed","Завершено")])
                f.date("startsAt","Начало",time:true)
                f.date("endsAt","Окончание",time:true)
                f.text("departure","Откуда")
                f.text("arrival","Куда")
                f.text("address","Адрес")
                f.text("reference","Номер брони")
                f.text("amount","Стоимость").keyboardType(.decimalPad)
                f.text("currency","Валюта")
                f.text("url","Ссылка")
                f.text("comment","Заметки")
            case .packing:
                f.text("category","Категория")
                f.text("quantity","Количество").keyboardType(.decimalPad)
                f.choice("assigneeId","Кто берёт",[("","Вместе")] + members)
            case .task:
                f.text("description","Описание")
                f.date("dueDate","Срок")
                f.choice("priority","Приоритет",[("normal","Обычный"),("low","Низкий"),("high","Высокий")])
                f.choice("assignee","Кто",[("both","Вместе")] + members)
                f.choice("reminderDaysBefore","Напомнить",[("0","В день срока"),("1","За день"),("3","За три дня"),("7","За неделю")])
            }
        }
    }
}

private struct BookingFiles: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let id: String
    @State private var importing = false
    @State private var preview: MediaFile?
    @State private var problem: String?
    var body: some View {
        NavigationStack {
            Loaded(fetch: { try await store.repository.attachments(id) }) { files in
                List {
                    ForEach(files) { file in
                        let path = "/api/couples/trips/attachments/" + file.id
                        Button(file.fileName, systemImage: "doc") {
                            Task {
                                do { preview = try await store.client.media(path) }
                                catch { problem = Failure.message(error); await store.handle(error) }
                            }
                        }
                        DeleteButton(title: "Удалить «\(file.fileName)»") {
                            try await store.mutation { _ = try await store.client.raw(path, method: .delete) }
                        }
                    }
                    if let problem { Text(problem).foregroundStyle(.red) }
                    Button("Прикрепить документ", systemImage: "paperclip") { importing = true }
                }
            }
            .navigationTitle("Документы")
            .toolbar { Button("Готово") { dismiss() } }
        }
        .sheet(item: $preview) { FilePreview(file: $0) }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.pdf,.jpeg,.png,.heic,.webP]) { result in
            Task {
                do {
                    let url = try result.get()
                    let file = try await Task.detached {
                        let access = url.startAccessingSecurityScopedResource()
                        defer { if access { url.stopAccessingSecurityScopedResource() } }
                        guard let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 20*1024*1024 else { throw Failure.http(413) }
                        let bytes = try Data(contentsOf: url)
                        if bytes.starts(with: Data("%PDF-".utf8)) { return MediaFile(bytes: bytes, type: "application/pdf") }
                        return try MediaFile.photo(bytes)
                    }.value
                    try await store.mutation { try await store.client.attachment(file, booking: id) }
                } catch { problem = Failure.message(error) }
            }
        }
    }
}
