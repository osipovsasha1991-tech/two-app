import SwiftUI
import MapKit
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
        case .itinerary: return "По дням"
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

private extension TripItem {
    var isDone: Bool { ready == true || completed == true || completedAt != nil || status == "completed" }
    var travelDay: String {
        if let tripDate { return tripDate }
        guard let start = Dates.parse(startsAt) else { return "" }
        return Dates.day(start)
    }
    var travelStart: Date? {
        guard let startsAt else { return nil }
        if startsAt.count > 8 { return Dates.parse(startsAt) }
        guard let date = Dates.parse(tripDate) else { return nil }
        let time = startsAt.split(separator: ":").compactMap { Int($0) }
        guard time.count >= 2 else { return nil }
        return Dates.calendar().date(bySettingHour: time[0], minute: time[1], second: 0, of: date)
    }
    var travelTime: String? {
        guard let start = travelStart else { return nil }
        let parts = Dates.calendar().dateComponents([.hour,.minute], from: start)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
    var travelKey: String { travelDay + (travelTime ?? "24:00") }
    var travelDetail: String {
        [location, address, reference, comment, description].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }
    var travelIcon: String {
        switch bookingType {
        case "flight": return "airplane"
        case "train": return "tram"
        case "restaurant": return "fork.knife"
        case "lodging", "apartment": return "bed.double"
        case nil: return "mappin"
        default: return "ticket"
        }
    }
    func travelUpcoming(_ now: Date) -> Bool {
        guard !isDone, status != "cancelled", !travelDay.isEmpty else { return false }
        if let end = Dates.parse(endsAt), ["train","flight","bus","transfer","tour"].contains(bookingType ?? "") {
            return end > now
        }
        if let time = travelStart { return time >= now }
        return travelDay >= Dates.day(now)
    }
}

private struct TripMap: View {
    let trip: Trip
    let rows: [TripItem]
    @Environment(\.dismiss) private var dismiss
    @State private var points: [String: CLLocationCoordinate2D] = [:]
    @State private var loading = true

    private func place(_ row: TripItem) -> String {
        [row.location, row.address, row.departure].compactMap { $0 }.first { !$0.isEmpty } ?? ""
    }

    var body: some View {
        NavigationStack {
            List {
                if !points.isEmpty {
                    Map {
                        ForEach(rows) { row in
                            if let point = points[row.id] { Marker(row.title, coordinate: point) }
                        }
                    }.frame(height: 285).listRowInsets(EdgeInsets())
                } else if loading {
                    ProgressView("Ищем места на карте")
                } else {
                    Text("Нет точек для карты. Укажите адрес в остановке или бронировании.")
                }
                ForEach(rows) { row in
                    VStack(alignment: .leading) {
                        Text([row.travelTime, row.title].compactMap { $0 }.joined(separator: " · "))
                        if !place(row).isEmpty { MapButton(place: place(row)) }
                    }
                }
            }.navigationTitle("Карта дня").navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("Готово") { dismiss() } }
        }.task {
            defer { loading = false }
            for row in rows where !place(row).isEmpty {
                guard !Task.isCancelled else { return }
                let request = MKLocalSearch.Request()
                request.naturalLanguageQuery = place(row)
                let result = try? await MKLocalSearch(request: request).start()
                if let hit = result?.mapItems.first { points[row.id] = hit.placemark.coordinate }
            }
        }
    }
}

struct TripDetail: View {
    let id: String
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(Navigator.self) private var nav
    @State private var part = Part.packing
    @State private var manual = false
    @State private var day: String?
    @State private var person = "both"
    @State private var onlyRemaining = false
    @State private var mapOpen = false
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
                TimelineView(.everyMinute) { tick in
                    let today = Dates.day(tick.date)
                    let period = trip.period(on: today)
                    let showingToday = period == .current && !manual
                    Page(spacing: 10) {
                        landscape(trip, now: tick.date)
                        shortcuts(trip, data, showingToday)
                        if showingToday {
                            nextSteps(data, now: tick.date)
                        } else {
                            if period == .current {
                                Button("К планам на сегодня", systemImage: "chevron.left") { manual = false }
                                    .buttonStyle(TextAction())
                            }
                            if part == .itinerary {
                                dayPicker(trip, today: today)
                            }
                            if part == .packing || part == .task {
                                filters(data)
                                quickEntry
                            }
                            itemList(data, trip, today: today)
                            if part == .task { taskLinks(data) }
                        }
                        if let notes = trip.description, !notes.isEmpty { Text(notes).font(.body) }
                        if let event = trip.calendarEventId {
                            Button("Событие в календаре", systemImage: "calendar") {
                                nav.go(SpaceRoute(tab: .calendar, eventDate: trip.startsOn, eventID: event))
                            }.buttonStyle(TextAction())
                        }
                        ChatShare(CardRef(.trip,trip.id))
                        management(trip)
                    }
                    .onChange(of: period) { _, _ in
                        manual = false
                        day = nil
                    }
                }
                .navigationTitle(trip.title)
                .sheet(isPresented: $mapOpen) {
                    TripMap(trip: trip, rows: agenda(data).filter { $0.travelDay == selectedDay(trip, Dates.day(Date())) })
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
                    ItemEditor(trip: trip, part: part, row: nil, initialDay: selectedDay(trip, Dates.day(Date())), person: person,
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

    private func landscape(_ trip: Trip, now: Date) -> some View {
        let start = Dates.parse(trip.startsOn) ?? now
        let end = Dates.parse(trip.endsOn) ?? start
        let state = trip.period(on: Dates.day(now))
        let count = Dates.days(from: now, through: start) - 1
        let date = now.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(Locale(identifier: "ru_RU")))
        let inTrip = "День \(Dates.days(from: start, through: now)) из \(Dates.days(from: start, through: end))"
        let heading = state == .upcoming ? "Сборы вдвоём" : state == .current ? inTrip : state.rawValue
        let caption = state == .upcoming ? "До выезда \(count) " + Home.days(count) : state == .current ? date : trip.title
        return VStack(alignment: .leading, spacing: 5) {
            Text(caption.uppercased()).font(.caption2.weight(.semibold)).tracking(1).foregroundStyle(Ink.gold)
            Text(heading).editorial(.title)
            Text(trip.dates).font(.caption).foregroundStyle(Ink.leaf)
        }
        .padding(16).frame(maxWidth: .infinity, minHeight: 100, alignment: .leading)
        .background {
            if let photo = trip.coverPhotoId ?? trip.albumCoverPhotoId {
                Picture(path: "/api/couples/photos/" + photo)
                    .overlay(LinearGradient(colors: [.black.opacity(0.82), .black.opacity(0.35)], startPoint: .leading, endPoint: .trailing))
            } else {
                Image("trip-coast").resizable().scaledToFill()
                    .overlay(LinearGradient(colors: [Ink.paper.opacity(0.74), .clear], startPoint: .leading, endPoint: .trailing))
            }
        }.clipShape(RoundedRectangle(cornerRadius: 18))
    }

    private func choose(_ next: Part) {
        part = next
        manual = true
        onlyRemaining = false
        composing = false
    }

    private func tile(_ title: String, _ symbol: String, count: String = "", active: Bool = false) -> some View {
        VStack(spacing: 5) {
            HStack(spacing: 4) {
                Image(systemName: symbol).font(.body)
                if !count.isEmpty { Text(count).font(.caption2.weight(.semibold)).monospacedDigit() }
            }
            .foregroundStyle(active ? Ink.paper : Ink.gold)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background(active ? Ink.gold : Ink.wash, in: RoundedRectangle(cornerRadius: 13))
            Text(title).font(.caption.weight(active ? .semibold : .regular))
                .foregroundStyle(active ? Ink.gold : Ink.text)
        }.frame(minWidth: 70).containerRelativeFrame(.horizontal) { width, _ in max(70, (width - 41) / 4) }
            .contentShape(Rectangle())
    }

    private func shortcuts(_ trip: Trip, _ data: TripsList, _ showingToday: Bool) -> some View {
        ScrollViewReader { reader in
            VStack(spacing: 2) {
                HStack {
                    Text("Под рукой").editorial(.title2)
                    Spacer()
                    Button("В начало", systemImage: "chevron.left") {
                        withAnimation { reader.scrollTo("packing", anchor: .leading) }
                    }.minimumTapTarget()
                    Button("Ещё разделы", systemImage: "chevron.right") {
                        withAnimation { reader.scrollTo("album", anchor: .trailing) }
                    }.minimumTapTarget().accessibilityIdentifier("trip.more")
                }.labelStyle(.iconOnly)
                ScrollView(.horizontal) {
                    HStack(alignment: .top, spacing: 8) {
                        ForEach([Part.packing, .task, .itinerary, .booking]) { target in
                            let rows = target.items(data, trip: id)
                            let counted = target == .task || target == .packing
                            let icon = target == .task ? "checklist" : target == .packing ? "suitcase" : target == .itinerary ? "calendar" : "ticket"
                            Button { choose(target) } label: {
                                tile(target.name, icon, count: counted ? "\(rows.filter(\.isDone).count)/\(rows.count)" : "",
                                     active: !showingToday && target == part)
                            }.id(target.id).accessibilityIdentifier("trip.part." + target.id)
                        }
                        Button { mapOpen = true } label: { tile("Карта", "map") }.accessibilityIdentifier("trip.map")
                        NavigationLink(value: Destination.finance(id)) { tile("Бюджет", "wallet.pass") }
                            .accessibilityIdentifier("trip.budget")
                        Group {
                            if let existing = trip.albumId {
                                NavigationLink(value: Destination.gallery(existing)) { tile("Альбом", "photo.on.rectangle") }
                            } else {
                                Button { album = true } label: { tile("Альбом", "photo.badge.plus") }
                                    .disabled(store.offline || trip.calendarEventId == nil)
                            }
                        }.id("album")
                    }.scrollTargetLayout()
                }.scrollIndicators(.hidden).scrollTargetBehavior(.viewAligned)
            }.buttonStyle(.plain)
        }
    }

    private func filters(_ data: TripsList) -> some View {
        let rows = part.items(data, trip: id).filter { mine($0) }
        let done = rows.filter(\.isDone).count
        let other = store.membership.members.first { $0.id != store.userID }
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                filterButton("Все", "both")
                filterButton("Мои", store.userID)
                if let other { filterButton(other.display_name ?? "Партнёр", other.id) }
                Spacer(minLength: 0)
                Button(onlyRemaining ? "Показать все" : "Осталось \(rows.count - done)") {
                    onlyRemaining.toggle()
                }.font(.caption).minimumTapTarget()
            }
            Text((part == .packing ? "Собрано " : "Выполнено ") + "\(done) из \(rows.count)")
                .font(.caption).foregroundStyle(Ink.detail)
        }
    }

    private func filterButton(_ title: String, _ value: String) -> some View {
        Button(title) { person = value }.font(.subheadline.weight(person == value ? .semibold : .regular))
            .lineLimit(1).minimumTapTarget().foregroundStyle(person == value ? Ink.gold : Ink.detail)
            .overlay(alignment: .bottom) { if person == value { Capsule().fill(Ink.gold).frame(height: 2) } }
    }

    private func mine(_ row: TripItem) -> Bool {
        let owner = row.assigneeId ?? row.assignee ?? "both"
        return person == "both" || owner == "both" || owner == person
    }

    private func selectedDay(_ trip: Trip, _ today: String) -> String {
        day ?? ((trip.period(on: today) == .current ? today : trip.startsOn) ?? today)
    }

    private func dayPicker(_ trip: Trip, today: String) -> some View {
        let selected = selectedDay(trip, today)
        let start = Dates.parse(trip.startsOn) ?? Date()
        let end = Dates.parse(trip.endsOn) ?? start
        return VStack {
            HStack {
                Text(Dates.label(selected)).editorial(.title3)
                Spacer()
                Button("На карте", systemImage: "map") { mapOpen = true }.minimumTapTarget()
            }
            ScrollViewReader { reader in
                ScrollView(.horizontal) {
                    LazyHStack {
                        ForEach(0..<Dates.days(from: start, through: end), id: \.self) { i in
                            let date = Dates.calendar().date(byAdding: .day, value: i, to: start) ?? start
                            let key = Dates.day(date)
                            Button { day = key } label: {
                                VStack {
                                    Text(date, format: .dateTime.weekday(.abbreviated)).font(.caption)
                                    Text(String(Int(key.suffix(2)) ?? 1)).editorial(.title3)
                                }.frame(width: 55, height: 64)
                                    .foregroundStyle(key == selected ? Ink.paper : Ink.text)
                                    .background(key == selected ? Ink.gold : Ink.surface, in: RoundedRectangle(cornerRadius: 14))
                            }.id(key)
                        }
                    }
                }.scrollIndicators(.hidden).onAppear { reader.scrollTo(selected, anchor: .center) }
            }
        }.buttonStyle(.plain)
    }

    private func agenda(_ data: TripsList) -> [TripItem] {
        let stops = Part.itinerary.items(data, trip: id)
        let bookings = Part.booking.items(data, trip: id).filter { $0.status != "cancelled" }
        return (stops + bookings).sorted { $0.travelKey < $1.travelKey }
    }

    private func openStop(_ row: TripItem) {
        if row.bookingType != nil { documents = row }
        else { choose(.itinerary); day = row.travelDay; item = row }
    }

    private func stopLine(_ row: TripItem) -> some View {
        Button { openStop(row) } label: {
            HStack(spacing: 10) {
                Text(row.travelTime ?? "—").monospacedDigit().font(.subheadline.weight(.semibold))
                Image(systemName: row.travelIcon).foregroundStyle(Ink.gold)
                VStack(alignment: .leading, spacing: 3) {
                    Text(row.title).font(.body.weight(.medium))
                    if !row.travelDetail.isEmpty {
                        Text(row.travelDetail).font(.footnote).foregroundStyle(Ink.detail).lineLimit(2)
                    }
                }.multilineTextAlignment(.leading)
                Spacer()
                Image(systemName: "chevron.right").font(.caption)
            }.frame(minHeight: 55).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    @ViewBuilder private func nextSteps(_ data: TripsList, now: Date) -> some View {
        let rows = agenda(data).filter { $0.travelUpcoming(now) }
        if let next = rows.first {
            VStack(alignment: .leading, spacing: 13) {
                HStack {
                    Label(next.title, systemImage: next.travelIcon).font(.headline).foregroundStyle(Ink.gold)
                    Spacer()
                    if let time = next.travelStart, time > now, time.timeIntervalSince(now) < 3600 {
                        Text("Через \(Int(ceil(time.timeIntervalSince(now)/60))) мин").font(.caption)
                    } else { Text(Dates.label(next.travelDay)).font(.caption) }
                }
                HStack {
                    VStack(alignment: .leading) {
                        Text(next.travelTime ?? "Весь день").font(.title.weight(.medium))
                        if let from = next.departure, !from.isEmpty { Text(from).font(.subheadline) }
                    }
                    if let end = Dates.parse(next.endsAt) {
                        Spacer()
                        Image(systemName: "arrow.right").foregroundStyle(Ink.gold)
                        Spacer()
                        VStack(alignment: .trailing) {
                            Text(end, style: .time).font(.title.weight(.medium))
                            if let to = next.arrival, !to.isEmpty { Text(to).font(.subheadline) }
                            if Dates.day(end) != next.travelDay { Text(Dates.label(Dates.day(end))).font(.caption) }
                        }
                    }
                }
                Divider()
                HStack {
                    Text(next.travelDetail).lineLimit(3).font(.subheadline)
                    Spacer()
                    Button(next.bookingType == nil ? "Подробнее" : "Открыть билет") { openStop(next) }
                        .buttonStyle(SoftButton())
                }
            }.card()
            let later = rows.dropFirst().filter { $0.travelDay == Dates.day(now) }
            HStack {
                Text(later.isEmpty ? "Маршрут" : "Дальше сегодня").editorial(.title2)
                Spacer()
                Button("Все дни") { choose(.itinerary); day = nil }.minimumTapTarget()
            }
            ForEach(later) { row in stopLine(row) }
        } else {
            Button("Открыть план по дням", systemImage: "calendar") { choose(.itinerary) }.buttonStyle(SoftButton())
        }
    }

    @ViewBuilder private func itemList(_ data: TripsList, _ trip: Trip, today: String) -> some View {
        let list = part.items(data, trip: id)
        let rows = list.filter { row in
            if part == .itinerary { return row.travelDay == selectedDay(trip, today) }
            if part == .booking { return true }
            return mine(row) && (!onlyRemaining || !row.isDone)
        }
        if part == .itinerary {
            ForEach(agenda(data).filter { $0.travelDay == selectedDay(trip, today) }) { row in
                if row.bookingType != nil { stopLine(row) } else { line(row) }
            }
            if !agenda(data).contains(where: { $0.travelDay == selectedDay(trip, today) }) {
                Text("На этот день планов пока нет").foregroundStyle(Ink.detail)
            }
        } else if rows.isEmpty {
            Text(list.isEmpty ? hint : "В этом списке больше ничего нет").font(.subheadline).foregroundStyle(Ink.detail)
        } else {
            LazyVStack(spacing: 0) {
                ForEach(rows) { row in
                    line(row)
                    if row.id != rows.last?.id { Divider().padding(.leading, 50) }
                }
            }.background(Ink.surface, in: RoundedRectangle(cornerRadius: Ink.radius))
        }
        if part == .booking || part == .itinerary {
            Button(part == .booking ? "Добавить бронь" : "Добавить остановку", systemImage: "plus") {
                add = true
            }.buttonStyle(SoftButton()).disabled(store.offline)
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
                if person != "both" { fields[kind == .packing ? "assigneeId" : "assignee"] = .s(person) }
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
        if part == .itinerary { return [row.travelTime, row.location, row.description].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ") }
        if part == .packing {
            let category = row.category == "Прочее" ? nil : row.category
            return category ?? ""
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
            if part == .packing || part == .task {
                let owner = row.assigneeId ?? row.assignee ?? "both"
                let name = store.membership.members.first { $0.id == owner }?.display_name ?? "Партнёр"
                Button { item = row } label: {
                    Text(owner == "both" ? "Оба" : owner == store.userID ? "Я" : String(name.prefix(1)))
                        .font(.caption.weight(.medium)).padding(6).background(Ink.wash, in: Capsule())
                        .minimumTapTarget()
                }.accessibilityLabel("Ответственный · " + (owner == "both" ? "Оба" : name))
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
    init(trip: Trip, part: Part, row: TripItem?, initialDay: String? = nil, person: String = "both", draft: String = "", saved: @escaping () -> Void = {}) {
        self.saved = saved
        self.trip = trip
        self.part = part
        self.row = row
        var fields: Fields = ["id":.optional(row?.id), "tripId":.s(trip.id), "type":.s(part.id),
                              "title":.s(row?.title ?? draft), "description":.s(row?.description ?? "")]
        if part == .itinerary {
            fields["placeEntryId"] = .optional(row?.placeEntryId)
            fields["tripDate"] = .optional(row?.tripDate ?? initialDay ?? trip.startsOn)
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
            fields["assigneeId"] = .optional(row?.assigneeId ?? (row == nil && person != "both" ? person : nil))
        }
        if part == .task {
            if row == nil { fields["mode"] = "create" }
            fields["dueDate"] = .optional(row?.dueDate)
            fields["priority"] = .s(row?.priority ?? "normal")
            fields["assignee"] = .s(row?.assignee ?? person)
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
