import SwiftUI

@main @MainActor
struct TWOApp: App {
    @UIApplicationDelegateAdaptor(PushDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase
    @State private var store = Platform.makeStore()
    @State private var navigator = Navigator()
    @State private var suspendTask: Task<Void, Never>?
    @State private var connection = Connectivity()

    var body: some Scene {
        WindowGroup {
            // Store a cold-start link in memory while the staging barrier is visible.
            // Only Root presents destinations after admission and session restoration.
            Group {
                #if TWO_STAGING
                StagingWindow(store: $store) { content }
                #else
                content
                #endif
            }
            .onOpenURL { url in
                if let link = Incoming.parse(url, environment: store.environment) { store.receive(link) }
            }
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                if let url = activity.webpageURL, let link = Incoming.parse(url, environment: store.environment) {
                    store.receive(link)
                }
            }
        }
    }

    private var content: some View {
        Root()
            .environment(store).environment(navigator)
            .environment(\.locale, Locale(identifier: "ru_RU"))
            .tint(Ink.leaf)
            .preferredColorScheme(.light)
            .environment(\.colorScheme, .light)
            .foregroundStyle(Ink.text)
            .privacySensitive()
            .overlay {
                if scenePhase != .active {
                    ZStack {
                        Ink.paper.ignoresSafeArea()
                        Text("TWO.").editorial(.largeTitle).foregroundStyle(Ink.leaf)
                    }.accessibilityHidden(true)
                }
            }
            .task {
                Platform.connect(store)
                if store.access == .starting { await store.restore() }
                connection.start(store)
            }
            .onReceive(NotificationCenter.default.publisher(for: .twoRoute)) { note in
                if let path = note.object as? String, let link = Incoming.push(path, environment: store.environment) {
                    store.receive(link)
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
                Task {
                    await store.repository.purgePictures()
                    let bytes = await store.repository.mediaBytes
                    NativeTrace.record(.memoryWarning, count: bytes)
                }
            }
            .onChange(of: scenePhase) { old, new in
                if new == .background {
                    store.suspendRoutes()
                    let history = NavigationHistory(tab: navigator.selected, paths: navigator.paths, day: navigator.date)
                    let scope = store.workspace?.scope
                    navigator.trace(.background)
                    let prior = suspendTask
                    suspendTask = Task {
                        await prior?.value
                        if let scope { await store.repository.cache.remember(history, scope: scope) }
                        await store.background()
                    }
                }
                if new == .active && old != .active {
                    navigator.trace(.active)
                    let pending = suspendTask
                    Task {
                        await pending?.value
                        guard scenePhase == .active, [.ready, .starting, .setup].contains(store.access) else { return }
                        await store.restore()
                    }
                }
            }
    }
}

#if TWO_STAGING
// Read the phase in this window's view hierarchy. The App-level aggregate
// can be inactive when the first window is constructed. Keep the form mounted
// behind the privacy cover so activation never requires another store update.
private struct StagingWindow<Authorized: View>: View {
    @Environment(\.scenePhase) private var phase
    @Binding var store: Store
    @State private var stageStart = Platform.initialStage
    let authorized: () -> Authorized

    var body: some View {
        let active = phase == .active
        if store.stageApproved {
            authorized()
        } else {
            ZStack {
                stageAccess
                    .privacySensitive()
                    .allowsHitTesting(active)
                    .accessibilityHidden(!active)
                if !active {
                    Ink.paper.ignoresSafeArea()
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("Экран защищён")
                        .accessibilityIdentifier("stage.privacy.cover")
                }
            }
            .preferredColorScheme(.light)
            .tint(Ink.leaf)
        }
    }

    @ViewBuilder private var stageAccess: some View {
        switch stageStart {
        case .blocked:
            ContentUnavailableView("Параметры стенда не прошли проверку",
                systemImage: "lock.fill",
                description: Text("Проверьте параметры TWO_STAGE в схеме запуска. Подключение заблокировано."))
                .accessibilityIdentifier("stage.setup.blocked")
        case .device:
            DeviceAdmission { launch in
                let scoped = Platform.makeStageStore(launch)
                // A cold URL may have arrived before we knew the run and slot.
                scoped.pendingInvite = store.pendingInvite
                scoped.pendingLink = store.pendingLink
                scoped.pendingSpace = store.pendingSpace
                store = scoped
                stageStart = .configured(launch)
            }
        case .configured:
            StageEntry().environment(store)
        }
    }
}

// This screen is absent from Mock and Production. An operator must explicitly
// confirm the exact isolated release. No network request is made on this screen.
private struct DeviceAdmission: View {
    let configure: (StageLaunch) -> Void
    @State private var approval = ""
    @State private var slot = ""
    @State private var confirmed = false
    @State private var invalid = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Ink.gap) {
                Text("TWO Stage").editorial(.largeTitle).foregroundStyle(Ink.leaf)
                VStack(alignment: .leading, spacing: 14) {
                    Text(verbatim: ServiceEnvironment.staging.host).font(.headline)
                        .accessibilityIdentifier("stage.setup.host")
                    Text("Тестовая версия для двух участников. Используйте только тестовые данные.")
                    Picker("Участник", selection: $slot) {
                        Text("Выберите").tag("")
                        Text("Участник A").tag("A")
                        Text("Участник B").tag("B")
                    }.pickerStyle(.segmented)
                    FieldLabel(title: "Код допуска прогона") {
                        SecureField("Вставьте код", text: $approval)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .accessibilityIdentifier("stage.setup.run")
                    }
                    Text("Вставьте код от владельца стенда. При повторном запуске используйте тот же код и того же участника.")
                        .font(.footnote).foregroundStyle(Ink.detail)
                }.card()
                VStack(alignment: .leading, spacing: 12) {
                    Text("Backend и PWA").font(.headline)
                    Text(verbatim: StageLaunch.release).font(.footnote.monospaced())
                        .fixedSize(horizontal: false, vertical: true)
                    Text("Перед выдачей кода владелец сверяет версию, проверяет изоляцию базы, хранилища и почты и отключение внешних push.")
                        .font(.footnote).foregroundStyle(Ink.detail)
                    Toggle("Я получил допуск к этой версии стенда и буду использовать только тестовые данные.", isOn: $confirmed)
                }.card()
                if invalid { Text("Проверьте код допуска и выбранного участника.").foregroundStyle(.red) }
                Button("Перейти к проверке доступа") {
                    do {
                        let launch = try StageLaunch.device(approval: approval, slot: slot, confirmed: confirmed)
                        approval = ""
                        configure(launch)
                    } catch { invalid = true }
                }
                .buttonStyle(ForestButton())
                .disabled(!confirmed || approval.isEmpty || slot.isEmpty)
                .accessibilityIdentifier("stage.setup.continue")
            }
            .padding(Ink.gutter)
        }
        .background(Ink.paper.ignoresSafeArea())
        .scrollDismissesKeyboard(.interactively)
    }
}

private struct StageEntry: View {
    @Environment(Store.self) private var store
    @State private var name = ""
    @State private var secret = ""
    @State private var busy = false
    @State private var error = false
    var body: some View {
        Form {
            Section("Тестовый стенд") {
                Text("stage.only-two.ru")
                Text("Только для согласованного прогона с тестовыми данными.")
                SecureField("Логин Basic", text: $name).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .accessibilityIdentifier("stage.basic.user")
                SecureField("Пароль Basic", text: $secret)
            }
            if error { Text("Проверка стенда не пройдена. Проверьте конфигурацию и доступ.") }
            Button("Проверить стенд") {
                busy = true
                Task {
                    defer { name = ""; secret = ""; busy = false }
                    do {
                        try await store.approveStage(name: name, password: secret)
                    } catch { self.error = true }
                }
            }.disabled(busy || name.isEmpty || secret.isEmpty)
        }.privacySensitive().disabled(busy)
    }
}
#endif

struct Root: View {
    @Environment(Store.self) var store
    @Environment(\.scenePhase) private var phase
    @Environment(Navigator.self) var nav
    @Environment(\.accessibilityReduceMotion) var reduced

    var body: some View {
        @Bindable var model = store
        ZStack {
            Ink.paper.ignoresSafeArea()
            switch store.access {
            case .starting: Skeleton()
            case .signedOut: SignIn()
            case .locked: LockScreen()
            case .setup: Setup()
            case .ready: SpaceTabs().id(store.sessionID).transition(.identity)
            case .unavailable:
                RetryView(message: "Проверьте подключение к интернету.") { await store.restore() }
            }
        }
        .animation(reduced ? nil : .easeInOut(duration: 0.22), value: store.access)
        .task(id: "\(store.offline):\(store.sessionID):\(store.revision)") {
            await store.guardOfflineAccess()
        }
        .onChange(of: store.sessionID) { _, _ in nav.reset() }
        .onChange(of: store.pendingSpace, initial: true) { _, _ in navigate() }
        .onChange(of: store.access) { _, _ in navigate() }
        .onChange(of: store.canNavigate && phase == .active) { _,ready in if ready { navigate() } }
        .sheet(isPresented: Binding(get: { store.pendingLink != nil && store.access != .locked && store.access != .starting && store.access != .unavailable },
                                    set: { if !$0 { store.pendingLink = nil } })) {
            if let link = store.pendingLink { AccountLink(link: link) }
        }
        .alert("TWO", isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } })) {
            Button("Закрыть") { model.notice = nil }
        } message: { Text(model.notice ?? "") }
    }

    private func navigate() {
        guard phase == .active, store.canNavigate else { return }
        if let route = store.nextRoute() { nav.go(route) }
        if store.pendingInvite != nil {
            store.pendingInvite = nil
            store.notice = "Вы уже состоите в паре. Чтобы войти в другую, сначала покиньте текущее пространство."
        }
    }
}

struct Loaded<ValueType, Content: View>: View {
    @Environment(Store.self) private var store
    @State private var result: ValueType?
    @State private var problem: String?
    @State private var loadedKey: String?
    @State private var loadID = UUID()

    var key = ""
    var refreshToken = 0
    let fetch: () async throws -> ValueType
    @ViewBuilder var content: (ValueType) -> Content

    var body: some View {
        Group {
            if let result, loadedKey == key {
                content(result)
                    .safeAreaInset(edge: .top) {
                        if let problem {
                            Button { Task { await reload() } } label: {
                                Label(problem + " Повторить", systemImage: "arrow.clockwise")
                                    .font(.callout).padding(12).frame(maxWidth: .infinity).background(Ink.wash)
                            }
                        }
                    }
            }
            else if let problem { RetryView(message: problem) { await reload() } }
            else {
                #if TWO_MOCK
                if ProcessInfo.processInfo.arguments.contains("--slow-home"),
                   let backend = store.client.transport as? MockServer {
                    Skeleton().contentShape(Rectangle()).onTapGesture {
                        Task { await backend.deliverHome() }
                    }
                } else { Skeleton() }
                #else
                Skeleton()
                #endif
            }
        }
        .task(id: "\(key):\(store.revision):\(refreshToken)") { await reload() }
        .refreshable { await reload() }
    }

    @MainActor private func reload() async {
        let id = UUID()
        loadID = id
        do {
            let item = try await fetch()
            guard !Task.isCancelled, loadID == id else { return }
            problem = nil
            loadedKey = key
            result = item
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled, loadID == id else { return }
            if error as? Failure == .blocked || error as? Failure == .unauthorized || error as? Failure == .missing || loadedKey != key { result = nil }
            problem = Failure.message(error)
            await store.handle(error)
        }
    }
}

struct CachedLabel: View {
    let saved: Date?
    var body: some View {
        if let saved {
            Label("Сохранено \(saved.formatted(date: .abbreviated, time: .shortened))", systemImage: "clock")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }
}
