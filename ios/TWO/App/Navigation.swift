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

    var body: some View {
        @Bindable var router = nav
        VStack(spacing:0) {
            SyncBanner().fixedSize(horizontal:false,vertical:true)
            tabs(selection:$router.selected)
        }
        .onChange(of: nav.selected) { _,_ in nav.trace(.tabChange) }
        .sensoryFeedback(.selection, trigger: nav.selected)
        .sensoryFeedback(.success, trigger: store.successes)
        .task { await recover() }
    }

    private func tabs(selection: Binding<SectionID>) -> some View {
        TabView(selection: selection) {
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
    }

    private func recover() async {
        guard !nav.recovered, let scope = store.workspace?.scope else { return }
        let saved = await store.repository.cache.history(scope: scope)
        guard !Task.isCancelled, !nav.recovered, nav.paths.isEmpty, nav.selected == .home else { return }
        nav.recovered = true
        guard let saved else { return }
        nav.date = saved.day
        nav.paths = saved.paths
        nav.selected = saved.tab
    }

    // Keep the profile stack and saved routes, even when its button is in the home header.
    private var barSections: [SectionID] {
        store.chat == nil ? SectionID.allCases : [.home, .calendar, .memories, .collection]
    }

    private var spaceBar: some View {
        HStack(spacing:0) {
            ForEach(barSections, id: \.self) { section in
                if section == .memories, let api = store.chat {
                    ChatEntry(api:api)
                }
                Button {
                    nav.selected = section
                } label: {
                    VStack(spacing:4) {
                        Image(systemName:section.symbol).font(.system(size:20)).frame(height:23)
                        Text(section.title).font(.caption2).lineLimit(1).minimumScaleFactor(0.75)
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

private struct SyncBanner: View {
    @Environment(Store.self) private var store
    @State private var details = false
    @State private var removing: PendingWrite?

    private var title: String {
        if store.syncIssue != nil { return "Проверьте синхронизацию" }
        if let transfer = store.galleryUpload {
            if transfer.problem != nil { return "Фотографии · Продолжить" }
            return "Фото · \(transfer.queue.completed) из \(transfer.queue.total)"
        }
        if store.queued.isEmpty { return "Нет сети · Повторить" }
        let count = String(store.queued.count)
        if store.sendingQueue { return "Отправляем · " + count }
        return (store.offline ? "Нет сети · В очереди " : "В очереди ") + count
    }

    var body: some View {
        Group {
            if store.galleryUpload != nil || store.offline || !store.queued.isEmpty || store.syncIssue != nil {
                Button {
                    if store.galleryUpload == nil && store.queued.isEmpty && store.syncIssue == nil { Task { await store.restore() } }
                    else { details = true }
                } label: {
                    Label(title, systemImage: store.offline ? "wifi.slash" : "arrow.triangle.2.circlepath")
                        .font(.subheadline.weight(.medium)).monospacedDigit()
                        .padding(10).frame(maxWidth:.infinity,minHeight:44)
                        .foregroundStyle(Ink.gold).background(Ink.wash)
                }
                .buttonStyle(.plain).accessibilityIdentifier("offline")
            } else { Color.clear.frame(height:0) }
        }
        .sheet(isPresented:$details) {
                NavigationStack {
                    List {
                        if let transfer = store.galleryUpload {
                            Section("Фотографии") { PhotoTransferStatus(transfer:transfer) }
                        } else if store.queued.isEmpty && store.syncIssue == nil && !store.offline {
                            Label("Синхронизация завершена",systemImage:"checkmark.circle")
                        }
                        if let issue = store.syncIssue { Text(issue).foregroundStyle(Ink.danger) }
                        Section {
                            ForEach(store.queued) { item in
                                VStack(alignment:.leading,spacing:6) {
                                    Text(item.summary).font(.headline)
                                    if let text = item.body["text"]?.text, !text.isEmpty {
                                        Text(text).textSelection(.enabled)
                                    }
                                    Button("Отменить отправку",role:.destructive) { removing = item }
                                        .disabled(store.sendingQueue || store.busy)
                                }
                            }
                        } footer: {
                            Text("TWO отправит изменения при подключении к сети, когда приложение открыто. Если запись изменилась на другом устройстве, отправка приостановится.")
                        }
                        if store.offline || store.syncIssue != nil || !store.queued.isEmpty {
                            Button("Повторить") { Task { await store.restore() } }
                                .disabled(store.sendingQueue || store.busy)
                        }
                    }
                    .paper().navigationTitle("Синхронизация")
                    .toolbar { Button("Готово") { details = false } }
                    .confirmationDialog("Отменить отправку и связанные изменения?",isPresented:Binding(
                        get:{ removing != nil },set:{ if !$0 { removing = nil } }),titleVisibility:.visible,presenting:removing) { item in
                        Button("Отменить отправку",role:.destructive) {
                            Task { await store.perform { try await store.discardPending(item) } }
                        }
                    } message: { _ in
                        Text("Локальная копия будет удалена. Если сервер уже принял изменение, оно останется на сервере.")
                    }
                }
        }
    }
}
