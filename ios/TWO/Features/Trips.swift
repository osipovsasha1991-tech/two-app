import SwiftUI
import UniformTypeIdentifiers

struct Trips: View {
    @Environment(Store.self) private var store
    @State private var add = false
    @State private var archived = false
    var body: some View {
        Loaded(fetch: { try await store.repository.get(.trips, as: TripsList.self) }) { data in
            Page {
                Toggle("Показать архив", isOn: $archived)
                let trips = data.trips.filter { ($0.status == "archived") == archived }
                if trips.isEmpty { ContentUnavailableView("Поездок пока нет", systemImage: "airplane") }
                ForEach(trips) { trip in
                    NavigationLink(value: Destination.trip(trip.id)) {
                        Row(icon: "map", title: trip.title, detail: trip.dates).card()
                    }.accessibilityIdentifier("trip." + trip.id)
                }
            }
        }.navigationTitle("Путешествия")
        .toolbar { Button("Новая поездка", systemImage: "plus") { add = true } }
        .sheet(isPresented: $add) { TripEditor(trip: nil) }
    }
}

private extension Trip {
    var dates: String { Dates.label(startsOn) + " — " + Dates.label(endsOn) }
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
    @State private var part = Part.itinerary
    @State private var edit = false
    @State private var album = false
    @State private var add = false
    @State private var item: TripItem?
    @State private var documents: TripItem?

    var body: some View {
        Loaded(fetch: { try await store.repository.get(.trips, as: TripsList.self) }) { data in
            if let trip = data.trips.first(where: { $0.id == id }) {
                Page {
                    Kicker(trip.dates)
                    Text(trip.title).editorial(.largeTitle)
                    let locations = [trip.country, trip.cities?.joined(separator: ", "), trip.description]
                    Text(locations.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                    HStack {
                        if let album = trip.albumId {
                            NavigationLink("Альбом", value: Destination.gallery(album))
                        } else if trip.calendarEventId != nil { Button("Создать альбом") { album = true } }
                        Spacer()
                        NavigationLink("Бюджет", value: Destination.finance(id)).accessibilityIdentifier("trip.budget")
                    }.card()
                    Picker("Раздел", selection: $part) {
                        ForEach(Part.allCases) { Text($0.name).tag($0) }
                    }.pickerStyle(.segmented)
                    ForEach(part.items(data, trip: id)) { row in line(row) }
                    Button("Добавить", systemImage: "plus") { add = true }.buttonStyle(ForestButton())
                    Button("Изменить поездку") { edit = true }
                    let archived = trip.status == "archived"
                    Button(archived ? "Вернуть из архива" : "В архив") {
                        Task { await store.perform {
                            try await store.change(.trips, .patch, ["id":.s(id),"action":archived ? "restore" : "archive"])
                        } }
                    }
                    DeleteButton(title: "Удалить поездку и связанные данные") {
                        try await store.remove(.trips, id: id)
                        dismiss()
                    }
                }
                .sheet(isPresented: $edit) { TripEditor(trip: trip) }
                .sheet(isPresented: $album) { AlbumEditor(album: nil, calendarEventID: trip.calendarEventId) }
                .sheet(isPresented: $add) { ItemEditor(trip: trip, part: part, row: nil) }
                .sheet(item: $item) { ItemEditor(trip: trip, part: part, row: $0) }
                .sheet(item: $documents) { BookingFiles(id: $0.id) }
            } else { ContentUnavailableView("Поездка не найдена", systemImage: "map") }
        }.navigationBarTitleDisplayMode(.inline)
    }

    private func patch(_ row: TripItem, _ field: String, _ value: Value) {
        let data: Fields = ["id":.s(row.id), "type":.s(part.id), "tripId":.s(id), field:value]
        Task { await store.perform { try await store.change(.tripItems, .patch, data) } }
    }

    private func line(_ row: TripItem) -> some View {
        let done = row.completed ?? row.ready ?? (row.completedAt != nil)
        let info = [row.tripDate, row.startsAt, row.dueDate, row.description, row.address, row.location, row.reference,
                    row.quantity?.text, row.amount?.text, row.comment].compactMap { $0 }.joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 10) {
            Button { item = row } label: { Row(icon: "pencil", title: row.title, detail: info) }
            if let address = row.address ?? row.location, !address.isEmpty { MapButton(place: address) }
            if let url = safeURL(row.url) { Link("Открыть ссылку", destination: url) }
            if part == .booking {
                Button("Билеты и документы", systemImage: "paperclip") { documents = row }
            } else {
                Button(done ? "Вернуть" : "Готово", systemImage: done ? "checkmark.circle.fill" : "circle") {
                    patch(row, part == .packing ? "ready" : "completed", .flag(!done))
                }
            }
            HStack {
                if part == .itinerary {
                    Button("Выше") { patch(row,"move","up") }
                    Button("Ниже") { patch(row,"move","down") }
                }
                Spacer()
                DeleteButton(title: part == .task ? "Убрать задачу из поездки" : "Удалить") {
                    try await store.remove(.tripItems, id: row.id, extra: ["type":part.id, "tripId":id])
                }
            }.font(.subheadline)
        }.card()
    }
}

private struct ItemEditor: View {
    let trip: Trip
    let part: Part
    let row: TripItem?
    @Environment(Store.self) private var store
    @State private var data: Fields
    init(trip: Trip, part: Part, row: TripItem?) {
        self.trip = trip
        self.part = part
        self.row = row
        var fields: Fields = ["id":.optional(row?.id), "tripId":.s(trip.id), "type":.s(part.id),
                              "title":.s(row?.title ?? ""), "description":.s(row?.description ?? "")]
        if part == .itinerary {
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
            fields["mode"] = "create"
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
            if part == .packing { fields["assigneeId"] = .optional(fields["assigneeId"]?.text) }
            if part == .task { fields["reminderDaysBefore"] = .number(Double(fields["reminderDaysBefore"]?.text ?? "") ?? 0) }
            try await store.change(.tripItems, row == nil ? .post : .patch, fields)
        }) {
            f.text("title","Название")
            switch part {
            case .itinerary:
                f.date("tripDate","День маршрута")
                f.text("startsAt","Время ЧЧ:ММ")
                f.text("location","Место")
                f.text("description","Описание")
                f.text("url","Ссылка")
                if row == nil {
                    Loaded(fetch: { try await store.repository.get(.entries, query: ["kind":"collection","category":"place"], as: EntryList.self) }) { places in
                        f.choice("placeEntryId","Из коллекции",[("","Без привязки")] + places.entries.map { ($0.id, $0.title) })
                    }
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
