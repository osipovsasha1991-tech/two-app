import SwiftUI
#if TWO_GUEST
import StoreKit

@MainActor private struct GuestEntry: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var phase
    @State private var problem: String?
    @State private var working = false
    @State private var canRefresh = false

    var body: some View {
        VStack {
            if let problem {
                ContentUnavailableView {
                    Label("Гостевой вход", systemImage: "person.crop.circle")
                } description: {
                    Text(problem)
                } actions: {
                    VStack(spacing: 16) {
                        Button("Повторить") { Task { await enter() } }
                            .buttonStyle(ForestButton()).accessibilityIdentifier("guest.retry")
                        if canRefresh {
                            Button("Подтвердить через App Store") { Task { await enter(refresh: true) } }
                            Text("Apple может запросить подтверждение учётной записи. Пароль TWO не нужен.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    }.frame(maxWidth: 310)
                }
            } else {
                ProgressView("Открываем TWO…")
            }
        }
        .task { if phase == .active { await enter() } }
        .onChange(of: phase) { _, phase in
            if phase == .active && problem == nil && !working { Task { await enter() } }
        }
    }

    private func enter(refresh: Bool = false) async {
        guard !working, store.access == .signedOut else { return }
        working = true
        defer { working = false }
        problem = nil
        canRefresh = false
        #if targetEnvironment(simulator)
        problem = "Для гостевого входа установите TWO через TestFlight на iPhone."
        #else
        var stage = "Apple"
        do {
            let result: VerificationResult<AppTransaction>
            if refresh {
                result = try await AppTransaction.refresh()
            } else {
                result = try await guestReceipt { try await AppTransaction.shared }
            }
            guard case .verified(let transaction) = result, transaction.environment == .sandbox,
                  transaction.bundleID == "ru.only-two.app.staging" else { throw Failure.blocked }
            stage = "Device"
            guard let device = AppStore.deviceVerificationID else { throw Failure.blocked }
            stage = "Keychain"
            let key = try await GuestIdentity.shared.load()
            try Task.checkCancellation()
            stage = "TWO"
            try await store.openGuest(transaction: result.jwsRepresentation,
                                      device: device.uuidString.lowercased(), key: key)
        } catch {
            if Task.isCancelled { return }
            canRefresh = stage == "Apple" || (stage == "TWO" && error as? Failure == .blocked)
            if stage == "Apple" {
                problem = "App Store не подтвердил установку. Повторите попытку или обновите подтверждение через App Store. (Apple \((error as NSError).code))"
            } else if stage == "Device" {
                problem = "Apple пока не подтвердила этот iPhone. Откройте TestFlight и вернитесь в TWO. (Device)"
            } else if stage == "Keychain" || error as? Failure == .locked {
                problem = "Не удалось открыть хранилище iPhone. Разблокируйте устройство и повторите попытку. (Keychain)"
            } else {
                switch error as? Failure {
                case .blocked: problem = "TWO не удалось проверить установку из TestFlight. (TWO 403)"
                case .http(let code): problem = "Сервер TWO не открыл гостевой профиль. (TWO \(code))"
                case .invalid: problem = "Не удалось прочитать ответ сервера. (TWO Response)"
                case .missing: problem = "Гостевой вход сейчас недоступен. (TWO 404)"
                default: problem = Failure.message(error) + " (TWO)"
                }
            }
        }
        #endif
    }
}
#endif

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
            // Hold incoming links in memory until Root restores the current session.
            Group {
                #if TWO_STAGING || TWO_LIVE_BETA
                BetaWindow(store: store) { content }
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
            #if !TWO_STAGING && !TWO_LIVE_BETA
            .overlay {
                if scenePhase != .active {
                    ZStack {
                        Ink.paper.ignoresSafeArea()
                        Text("TWO.").editorial(.largeTitle).foregroundStyle(Ink.leaf)
                    }.accessibilityHidden(true)
                }
            }
            #endif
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

#if TWO_STAGING || TWO_LIVE_BETA
// Use the window's phase for the privacy cover. The App-level aggregate
// can still be inactive on the first frame of a cold launch.
private struct BetaWindow<Content: View>: View {
    @Environment(\.scenePhase) private var phase
    let store: Store
    let content: () -> Content

    var body: some View {
        Group {
            #if TWO_LIVE_BETA
            content()
            #else
            switch Platform.initialStage {
            case .device: content()
            case .blocked:
                ContentUnavailableView("Параметры стенда не прошли проверку",
                    systemImage: "lock.fill",
                    description: Text("Проверьте параметры TWO_STAGE в схеме запуска. Подключение заблокировано."))
                    .accessibilityIdentifier("stage.setup.blocked")
            case .configured:
                if store.stageApproved { content() }
                else { StageEntry().environment(store) }
            }
            #endif
        }
        .allowsHitTesting(phase == .active)
        .accessibilityHidden(phase != .active)
        .overlay {
            if phase != .active {
                Ink.paper.ignoresSafeArea().accessibilityHidden(true)
            }
        }
        .preferredColorScheme(.light)
        .tint(Ink.leaf)
    }
}

#endif

#if TWO_STAGING
// Operator-only path for an explicitly configured Xcode scheme.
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
            #if TWO_GUEST
            case .signedOut: GuestEntry()
            #else
            case .signedOut: SignIn()
            #endif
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
