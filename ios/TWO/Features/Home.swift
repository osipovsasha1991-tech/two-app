import SwiftUI

struct Home: View {
    @Environment(Store.self) var store
    @Environment(Navigator.self) var nav
    @Environment(\.colorScheme) private var appearance
    @State private var adding = false
    @State private var milestone: Milestone?

    var body: some View {
        Loaded(fetch: { try await store.repository.home() }) { result in
            Page(spacing: 20) {
                CachedLabel(saved: result.saved)
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Kicker(result.value.couple?.name ?? "Ваш общий мир")
                        if store.environment != .production {
                            Spacer(minLength: 0)
                            Text(store.environment == .mock ? "Демо" : "Стенд")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(Ink.leaf).fixedSize()
                                .accessibilityIdentifier("home.environment")
                                .accessibilityValue(appearance == .light ? "Светлая" : "Другая")
                        }
                    }
                    Text(store.membership.display).editorial(.largeTitle).accessibilityIdentifier("home.title")
                }
                hero(result.value)
                if result.value.couple?.coverPhotoUrl == nil && store.membership.owner {
                    NavigationLink(value: Destination.gallery("")) {
                        Label("Выбрать обложку из общих фото", systemImage: "photo.badge.plus")
                    }.buttonStyle(SoftButton())
                }
                quickActions
                agenda(result.value)
                extras(result.value)
                if result.value.errors?.isEmpty == false {
                    Button("Часть данных недоступна · Обновить") { Task { await store.restore() } }
                }
            }
        }
        .navigationTitle("TWO").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text("TWO").font(.headline).tracking(2).foregroundStyle(Ink.forest)
                    .accessibilityAddTraits(.isHeader)
            }
            ToolbarItem(placement: .primaryAction) {
                NavigationLink(value: Destination.inbox) {
                    Label("Уведомления", systemImage: "bell").foregroundStyle(Ink.forest)
                        .frame(width: 38, height: 38).background(Ink.surface, in: Circle())
                }.accessibilityIdentifier("home.inbox")
            }
        }
        .task(id: store.revision) {
            milestone = nil
            guard !store.offline else { return }
            do {
                let dates: MilestoneList = try await store.repository.get(.dates)
                guard !Task.isCancelled else { return }
                milestone = dates.dates.filter { !$0.sensitive && $0.showOnHome && $0.kind != "relationship_start" }
                    .sorted { $0.eventDate > $1.eventDate }.first
            } catch { await store.handle(error) }
        }
        .sheet(isPresented: $adding) { EntryEditor(module: .plan, entry: nil) }
    }

    @ScaledMetric(relativeTo: .largeTitle) private var counterSize = 62

    private func hero(_ data: Summary) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Spacer(minLength: 78)
            Text(data.daysFromRelationshipStart == true ? "ВАША ИСТОРИЯ" : "ОБЩИЙ МИР")
                .font(.caption.weight(.medium)).tracking(1.8).foregroundStyle(Ink.champagne)
            if let count = data.daysTogether {
                Text(String(count)).font(.system(size: counterSize, weight: .medium, design: .serif))
                    .minimumScaleFactor(0.65).lineLimit(1)
                    .foregroundStyle(Ink.champagne).monospacedDigit()
                Text(Self.days(count) + (data.daysFromRelationshipStart == true ? " вместе" : " в TWO"))
                    .font(.system(.title2, design: .serif))
            } else {
                Text("Начало вашей истории").font(.title2)
            }
            if let day = data.relationshipStartDate { Text("С " + Dates.label(day)).font(.subheadline) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("home.days")
        .foregroundStyle(.white).padding(24).frame(maxWidth: .infinity, minHeight: 244, alignment: .bottomLeading)
        .background {
            ZStack {
                Ink.forest
                if let path = data.couple?.coverPhotoUrl {
                    Picture(path: path)
                    LinearGradient(colors: [.black.opacity(0.12), .black.opacity(0.61), .black.opacity(0.86)], startPoint: .top, endPoint: .bottom)
                } else {
                    Image(systemName: "infinity").font(.system(size: 165, weight: .ultraLight))
                        .foregroundStyle(.white.opacity(0.08)).rotationEffect(.degrees(-28)).accessibilityHidden(true)
                }
            }
        }.clipShape(RoundedRectangle(cornerRadius: 28))
    }

    static func days(_ n: Int) -> String {
        if (11...14).contains(n % 100) { return "дней" }
        switch n % 10 { case 1: return "день"; case 2...4: return "дня"; default: return "дней" }
    }

    private var quickActions: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 96))], spacing: 12) {
            quick("Событие", "calendar.badge.plus") { nav.go(SpaceRoute(tab: .calendar, newEvent: true)) }
            quick("План", "checklist") { adding = true }
            quick("Альбомы", "photo.stack") { nav.go(SpaceRoute(tab: .memories)) }
        }
    }

    private func quick(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 10) {
                Image(systemName: symbol).font(.title3).frame(width: 40, height: 40).background(Ink.wash, in: Circle())
                Text(title).font(.subheadline)
            }.padding(.vertical, 16).frame(maxWidth: .infinity)
                .background(Ink.surface, in: RoundedRectangle(cornerRadius: 18))
        }
    }

    @ViewBuilder private func agenda(_ data: Summary) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("На горизонте").editorial(.title2)
            if let events = data.nextEvents, !events.isEmpty {
                ForEach(Array(events.prefix(4).enumerated()), id: \.offset) { _, event in
                    Button {
                        nav.go(SpaceRoute(tab: .calendar, eventDate: event.allDay == true ? String(event.startsAt.prefix(10)) : event.startsAt, eventID: event.id))
                    } label: { Row(icon: "calendar", title: event.title, detail: Dates.label(event.allDay == true ? String(event.startsAt.prefix(10)) : event.startsAt, time: event.allDay != true)) }
                }
            } else { Text("Время для новых планов").editorial() }
            if let trip = data.nextTrip, let id = trip.tripId {
                NavigationLink(value: Destination.trip(id)) { Row(icon: "airplane", title: trip.title, detail: Dates.label(String(trip.startsAt.prefix(10)))) }
            }
            ForEach(data.nextTasks ?? []) { task in
                NavigationLink(value: Destination.module(.task)) { Row(icon: "circle", title: task.title, detail: Dates.label(task.dueDate)) }
            }
            NavigationLink(value: Destination.module(.plan)) { Label("Все планы", systemImage: "arrow.right").frame(minHeight: 44) }
        }.card()
    }

    @ViewBuilder private func extras(_ data: Summary) -> some View {
        let today = data.onThisDay ?? []
        let moments = today + (data.recentMemories ?? []).filter { photo in !today.contains { $0.id == photo.id } }
        if let milestone {
            NavigationLink(value: Destination.dates) {
                Row(icon: "heart", title: milestone.title, detail: Dates.label(milestone.eventDate)).card()
            }
        }
        if !moments.isEmpty {
            Kicker("Ваша фотолента")
            ScrollView(.horizontal) {
                LazyHStack {
                    ForEach(Array(moments.prefix(8).enumerated()), id: \.offset) { _, photo in
                        Button { nav.go(SpaceRoute(tab: .memories, photoID: photo.id)) } label: {
                            Picture(path: photo.url).frame(width: 132, height: 158)
                                .clipShape(RoundedRectangle(cornerRadius: 17))
                        }.accessibilityLabel(photo.caption ?? "Открыть фотографию")
                    }
                }
            }.scrollIndicators(.hidden)
        }
        if let wish = data.partnerWishlist?.first {
            NavigationLink(value: Destination.wishes) { Row(icon: "gift", title: wish.title, detail: "Желание партнёра").card() }
        }
        if let hint = data.suggestions?.first {
            NavigationLink(value: Destination.preferences) { Row(icon: "sparkles", title: hint.answer, detail: hint.category).card() }
        }
        if let amount = data.financeOverview?.first {
            NavigationLink(value: Destination.finance(nil)) {
                Row(icon: "creditcard", title: ExpenseBreakdown.display(amount.amount, currency: amount.currency), detail: "Расходы").card()
            }
        }
        if milestone == nil { NavigationLink(value: Destination.dates) { Row(icon: "heart", title: "Памятные даты").card() } }
    }
}
