import SwiftUI

@Observable @MainActor
final class Navigator {
    var recovered = false
    var selected: SectionID = .home
    var paths: [SectionID: [Destination]] = [:]
    var date = Date()
    var eventID: String?
    var eventAnchor: String?
    var photoID: String?
    var photoAlbum: String?
    var entryID: String?
    var albumTab: String?
    var newEvent = false

    func go(_ route: SpaceRoute) {
        recovered = true
        selected = route.tab
        paths[selected] = route.destination.map { [$0] } ?? []
        eventID = route.eventID
        eventAnchor = route.eventAnchor
        if case .gallery(let album) = route.destination { photoAlbum = album }
        else { photoAlbum = nil }
        photoID = route.photoID
        entryID = route.entryID
        albumTab = route.albumTab
        newEvent = route.newEvent
        if let instant = Dates.parse(route.eventDate) { date = instant }
    }

    func trace(_ event: NativeTrace.Event) {
        NativeTrace.record(event, tab: selected, depth: paths[selected]?.count ?? 0)
    }

    func push(_ target: Destination) {
        paths[selected, default: []].append(target)
        if selected == .profile { trace(.push) }
    }

    func reset() {
        trace(.reset)
        paths.removeAll()
        date = Date()
        go(SpaceRoute())
        recovered = false
    }
}

struct SpaceTabs: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var nav
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        @Bindable var router = nav
        TabView(selection: $router.selected) {
            ForEach(SectionID.allCases, id: \.self) { section in
                NavigationStack(path: Binding(
                    get: { nav.paths[section] ?? [] }, set: { nav.paths[section] = $0 }
                )) {
                    root(section)
                        .safeAreaInset(edge:.bottom, spacing:0) {
                            if nav.selected == section && (nav.paths[section] ?? []).isEmpty {
                                spaceBar
                            }
                        }
                        .navigationDestination(for: Destination.self) { target in destination(target) }
                        .toolbarBackground(Ink.paper, for: .navigationBar)
                }
                .tabItem { Label(section.title, systemImage: section.symbol) }
                .tag(section).toolbar(.hidden, for: .tabBar)
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if store.offline {
                Button { Task { await store.restore() } } label: {
                    Label("Нет сети · Повторить", systemImage: "wifi.slash")
                        .font(.subheadline.weight(.medium)).padding(10).frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(Ink.gold).background(Ink.wash)
                }.accessibilityIdentifier("offline")
            }
        }
        .onChange(of: nav.selected) { _,_ in nav.trace(.tabChange) }
        .sensoryFeedback(.selection, trigger: nav.selected)
        .sensoryFeedback(.success, trigger: store.successes)
        .animation(reduced ? nil : .smooth(duration: 0.22), value: store.offline)
        .task {
            guard !nav.recovered, let scope = store.workspace?.scope else { return }
            let saved = await store.repository.cache.history(scope: scope)
            guard !Task.isCancelled, !nav.recovered, nav.paths.isEmpty, nav.selected == .home else { return }
            nav.recovered = true
            guard let saved else { return }
            nav.date = saved.day
            nav.paths = saved.paths
            nav.selected = saved.tab
        }
    }

    // Lab changes the visible shortcuts only. The profile keeps its navigation
    // stack and is available from the home header, including after restoration.
    private var barSections: [SectionID] {
        #if TWO_LAB
        if store.chat != nil { return [.home, .calendar, .memories, .collection] }
        #endif
        return SectionID.allCases
    }

    private var spaceBar: some View {
        HStack(spacing:0) {
            ForEach(barSections, id: \.self) { section in
                #if TWO_LAB
                if section == .memories, let api = store.chat { ChatEntry(api:api) }
                #else
                if section == .profile, let api = store.chat { ChatEntry(api:api) }
                #endif
                Button {
                    #if TWO_LAB
                    if section == .home && nav.selected == .home { nav.paths[.home] = [] }
                    #endif
                    nav.selected = section
                } label: {
                    VStack(spacing:4) {
                        #if TWO_LAB
                        Image(systemName: section.labIcon).font(.system(size:20)).frame(height:23)
                        Text(section.labTitle).font(.caption2).lineLimit(1).minimumScaleFactor(0.75)
                        #else
                        Image(systemName:section.symbol).font(.system(size:20)).frame(height:23)
                        Text(section.title).font(.caption2).lineLimit(1).minimumScaleFactor(0.75)
                        #endif
                    }
                    .frame(maxWidth:.infinity,minHeight:52)
                    .background(nav.selected == section ? Ink.wash : Color.clear, in: RoundedRectangle(cornerRadius: 16))
                    .contentShape(Rectangle())
                }
                .accessibilityIdentifier("space.tab." + section.rawValue)
                .foregroundStyle(nav.selected == section ? Ink.champagne : Ink.detail)
                .accessibilityAddTraits(nav.selected == section ? .isSelected : [])
            }
        }
        .buttonStyle(.plain)
        .padding(.vertical,4)
        .background(Ink.surface)
        .overlay(alignment:.top) { Divider() }
    }

    @ViewBuilder private func root(_ section: SectionID) -> some View {
        switch section {
        case .home: Home().photoNavigationBar()
        case .calendar: CalendarScreen()
        case .memories: Gallery(albumID: nil).photoNavigationBar()
        case .collection: CollectionScreen()
        case .profile: People()
        }
    }

    @ViewBuilder private func destination(_ destination: Destination) -> some View {
        switch destination {
        case .module(.shopping): ShoppingLists()
        case .shoppingList(let id): ShoppingLists(selected:id)
        case .expense(let id): Finance(tripID:nil,focus:id)
        case .chats(let id,let hint):
            if let api = store.chat { Messenger(api:api,requested:id,hint:hint) }
            else { ContentUnavailableView("Чаты недоступны",systemImage:"bubble.left") }
        case .sharedEvent(let id,let date,let anchor): CalendarScreen(focus:(id,date,anchor))
        case .sharedPhoto(let id): SharedPhoto(id:id)
        case .sharedEntry(let module,let id): Entries(module:module,focus:id)
        case .inbox: Inbox()
        case .settings: SettingsScreen()
        case .privacy: PrivacyPage()
        case .preferences: Preferences().onAppear { nav.trace(.appeared) }
        case .wishes: Wishes()
        case .wish(let id): Wishes(focus: id)
        case .lookup(let id): EntryLookup(id: id)
        case .dates: Milestones()
        case .pair: PairScreen()
        case .gallery(let album): Gallery(albumID: album.isEmpty ? nil : album)
        case .module(.trips): Trips()
        case .module(.finance): Finance(tripID: nil)
        case .module(let type): Entries(module: type)
        case .trip(let id): TripDetail(id: id)
        case .finance(let id): Finance(tripID: id)
        }
    }
}

#if TWO_LAB
private extension SectionID {
    var labTitle: String {
        switch self {
        case .home: return "Сегодня"
        case .memories: return "Фото"
        case .collection: return "Дела"
        default: return title
        }
    }

    var labIcon: String {
        switch self {
        case .memories: return "photo.on.rectangle"
        case .collection: return "square.grid.2x2"
        case .profile: return "person.crop.circle"
        default: return symbol
        }
    }
}
#endif
