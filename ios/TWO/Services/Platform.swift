import SwiftUI
import WidgetKit
import Network
import UserNotifications

@MainActor
enum Platform {
    #if TWO_STAGING
    static let initialStage = StageLaunch.start(ProcessInfo.processInfo.environment)

    static func makeStore() -> Store {
        let gate: any Transport
        let scope: String
        switch initialStage {
        case .device:
            gate = BetaTransport(transport: HTTPS())
            scope = StageLaunch.betaScope
        case .configured(let launch):
            gate = StageTransport(permit: launch.permit, transport: HTTPS())
            scope = launch.scope
        case .blocked:
            gate = StageTransport(permit: nil, transport: HTTPS())
            scope = ".unconfigured"
        }
        let vault = Keychain(host: ServiceEnvironment.staging.host + scope)
        let client = Client(environment: .staging, transport: gate, vault: vault)
        let file = URL.cachesDirectory.appendingPathComponent("two-staging" + scope + ".sealed")
        return Store(repository: Repository(client: client, cache: OfflineCache(file: file)))
    }
    #else
    static func makeStore() -> Store {
        let environment = ServiceEnvironment.current
        #if TWO_LIVE_BETA
        precondition(environment == .production && environment.host == "only-two.ru" &&
                     environment.widgetIdentity == WidgetIdentity.current &&
                     Bundle.main.bundleIdentifier == WidgetIdentity.current.rawValue &&
                     (Bundle.main.object(forInfoDictionaryKey: "TWOServiceHost") as? String) == environment.host)
        #endif
        #if TWO_MOCK
        let args = ProcessInfo.processInfo.arguments
        let large = args.contains("--memory-session")
        let cards = (1...(args.contains("--library") ? 29 : 5)).compactMap { index in
            autoreleasepool { artwork(index, large: large && index <= 4) }
        }
        let backend = MockServer(offline: args.contains("--offline"), paired: !args.contains("--setup"), image: artwork(0, large: large),
                                 slowHome: args.contains("--slow-home"), postcards: cards,
                                 populated: args.contains("--rich"), chat:args.contains("--chat"), longChat:args.contains("--long-chat"))
        let client = Client(environment: .mock, transport: backend, vault: MemoryVault())
        let cache = OfflineCache()
        #else
        let transport = HTTPS()
        let vaultName = environment.host
        let client = Client(environment: environment, transport: transport, vault: Keychain(host: vaultName))
        let file = URL.cachesDirectory.appendingPathComponent("two-" + environment.rawValue + ".sealed")
        let cache = OfflineCache(file: file)
        #endif
        let store = Store(repository: Repository(client: client, cache: cache))
        #if TWO_MOCK
        if args.contains("--civil"),let link = Incoming.push("/space?tab=calendar&eventDate=2027-02-20",environment:.mock) {
            store.receive(link)
        }
        if args.contains("--open-chat"), let link = Incoming.push("/space?tab=chats",environment:.mock) {
            store.receive(link)
        }
        if args.contains("--open-album-photo") {
            let path = "/space?tab=memories&album=1423b36b-b690-42ca-acdd-b7a3d8d719cf&photo=40e216bb-ded5-4591-8c89-d281bf6c4a4b"
            if let link = Incoming.push(path,environment:.mock) { store.receive(link) }
        }
        #endif
        return store
    }
    #endif

    #if TWO_MOCK
    // Synthetic illustrated postcards for Mock. No photo library, remote assets or personal data.
    private static var closed = 0
    static func simulatePressureIfNeeded() {
        guard ProcessInfo.processInfo.arguments.contains("--memory-session") else { return }
        closed += 1
        if closed == 15 {
            NotificationCenter.default.post(name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
        }
    }

    private static func artwork(_ index: Int, large: Bool = false) -> Data? {
        let scene = index % 6
        let variation = index / 6
        let size = large ? CGSize(width: 4032, height: 3024) : CGSize(width: 720, height: 540)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        let image = renderer.image { context in
            if large { context.cgContext.scaleBy(x: 5.6, y: 5.6) }
            drawPostcard(in: context.cgContext, scene: scene, variation: variation)
        }
        return image.jpegData(compressionQuality: 0.88)
    }

    private static func drawPostcard(in c: CGContext, scene: Int, variation: Int) {
        let palettes: [[Int]] = [[0xDFC195, 0xFAE0C0, 0x719A97, 0x376569, 0x163D42],
                        [0x819EB5, 0xF5DCC3, 0x908596, 0x545F72, 0x293740],
                        [0xD7886F, 0xF7CD96, 0xB76E4E, 0x8B5044, 0x582F34],
                        [0x417F9B, 0xD5EBE1, 0x5EACAA, 0x267683, 0x104650],
                        [0xF4C496, 0xFBE5BE, 0xAAA778, 0x65774B, 0x2F4734],
                        [0x343852, 0xC69B99, 0x736780, 0x494257, 0x22283B]]
        func tone(_ rgb: Int) -> CGColor {
            UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                    blue: CGFloat(rgb & 255) / 255, alpha: 1).cgColor
        }
        let palette = palettes[(scene + variation) % palettes.count]
        let colors: [CGColor] = palette.map { tone($0) }
        if let sky = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(),
                                colors: [colors[0], colors[1]] as CFArray, locations: nil) {
            c.drawLinearGradient(sky, start: .zero, end: CGPoint(x: 0, y: 310), options: .drawsAfterEndLocation)
        }
        c.setFillColor(tone(0xFFF3D6))
        let offsets: [Int] = [430, 175, 300, 205, 456, 360]
        let x: Int = (offsets[scene] + variation * 81) % 529 + 28
        c.fillEllipse(in: CGRect(x: CGFloat(x), y: scene == 5 ? 62 : 104, width: 106, height: 106))
        for layer in 0..<3 {
            let baseline: Int = 258 + layer * 66 - variation * 11
            let base = CGFloat(baseline)
            c.setFillColor(colors[layer + 2])
            c.move(to: CGPoint(x: 0, y: base))
            if scene == 1 || scene == 5 {
                for i in 1...8 {
                    let offset: Int = i * 43 + layer * 89
                    let phase: Int = scene * 67 + variation * 35
                    let shift = CGFloat((offset + phase) % 161)
                    c.addLine(to: CGPoint(x: CGFloat(i * 90), y: base - shift))
                }
            } else if scene == 3 || (scene == 0 && layer == 0) {
                c.addLine(to: CGPoint(x: 720, y: base))
            } else {
                let seed: Int = scene * 95 + layer * 147 + variation * 42
                let rise = CGFloat(seed % 400 - 200)
                c.addCurve(to: CGPoint(x: 720, y: base - 45),
                           control1: CGPoint(x: 210, y: base - rise), control2: CGPoint(x: 515, y: base + rise))
            }
            c.addLine(to: CGPoint(x: 720, y: 540))
            c.addLine(to: CGPoint(x: 0, y: 540))
            c.fillPath()
        }
        if scene == 3 {
            c.setFillColor(tone(0xFFF9E5))
            c.move(to: CGPoint(x: 413, y: 124))
            c.addLine(to: CGPoint(x: 413, y: 290))
            c.addLine(to: CGPoint(x: 302, y: 290))
            c.fillPath()
            c.setFillColor(colors[4])
            c.fill(CGRect(x: 288, y: 299, width: 168, height: 14))
        }
    }

    static func toggleNetwork(_ store: Store) async {
        guard let mock = store.client.transport as? MockServer else { return }
        if !store.offline { _ = try? await store.repository.home() }
        await mock.setOffline(!store.offline)
        await store.restore()
    }
    #endif

    static func connect(_ store: Store) {
        clearExports()
        PushDelegate.deliver(to: store)
        guard store.environment != .mock else { return }
        store.clearDevice = { [weak store] in
            AppleCalendar.shared.forgetAccount()
            if let store { disableWidgets(store) }
            UNUserNotificationCenter.current().removeAllDeliveredNotifications()
            UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
            clearExports()
        }
        store.refreshDevice = { [weak store] in
            guard let store, WidgetSnapshot.enabled else { return }
            refresh?.cancel()
            refresh = Task {
                guard await store.repository.cache.widgetsAllowed() else {
                    if !Task.isCancelled { disableWidgets(store) }
                    return
                }
                do { try await publish(store) }
                catch is CancellationError {}
                catch { if !Task.isCancelled { await store.handle(error) } }
            }
        }
    }

    private static func clearExports() {
        let directory = FileManager.default.temporaryDirectory
        let files = (try? FileManager.default.contentsOfDirectory(at:directory,includingPropertiesForKeys:nil)) ?? []
        for url in files where url.lastPathComponent.hasPrefix("two-export-") {
            try? FileManager.default.removeItem(at:url)
        }
    }

    private static var refresh: Task<Void,Never>?
    private static var revision = UUID()
    static func disableWidgets(_ store: Store) {
        revision = UUID()
        refresh?.cancel()
        WidgetSnapshot.remove()
        Task { await store.repository.cache.consent(false) }
        WidgetCenter.shared.reloadAllTimelines()
    }

    static func enableWidgets(_ store: Store) async throws {
        guard !store.offline, store.environment != .mock else { throw Failure.unavailable }
        try await publish(store)
        await store.repository.cache.consent(true)
    }

    private static func publish(_ store: Store) async throws {
        let session = store.sessionID
        let version = revision
        let now = Date()
        let dates: MilestoneList = try await store.repository.get(.dates)
        let events: EventList = try await store.repository.get(.events,query:[
            "from":Dates.instant(now),"to":Dates.instant(now.addingTimeInterval(366 * 86400))])
        try Task.checkCancellation()
        guard session == store.sessionID, store.access == .ready, version == revision else { throw CancellationError() }
        try WidgetSnapshot.filtered(dates:dates.dates,events:events.events,now:now).save()
        WidgetCenter.shared.reloadAllTimelines()
    }
}

@MainActor @Observable
final class Connectivity {
    private(set) var unmetered = false
    @ObservationIgnored private var monitor: NWPathMonitor?
    func start(_ store: Store) {
        guard monitor == nil, store.environment != .mock else { return }
        let monitor = NWPathMonitor()
        self.monitor = monitor
        monitor.pathUpdateHandler = { [weak self, weak store] path in
            let online = path.status == .satisfied
            Task { @MainActor in
                self?.unmetered = online && !path.isExpensive && !path.isConstrained
                guard let store, [.ready, .unavailable, .setup].contains(store.access) else { return }
                if !online { store.offline = true }
                else if store.offline { await store.restore() }
            }
        }
        monitor.start(queue: DispatchQueue(label: "ru.only-two.connectivity"))
    }
    deinit { monitor?.cancel() }
}

extension Notification.Name {
    static let twoRoute = Notification.Name("ru.only-two.route")
}

@MainActor
final class PushDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    private static var pending: Incoming?
    private static weak var current: Store?
    static func deliver(to store: Store) {
        current = store
        if let pending { store.receive(pending); self.pending = nil }
    }

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey:Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse,
                                withCompletionHandler completion: @escaping () -> Void) {
        let path = response.notification.request.content.userInfo["path"] as? String
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier, let path,
           let route = Incoming.push(path, environment: .current) {
            Task { @MainActor in
                if Self.current == nil { Self.pending = route }
                else { NotificationCenter.default.post(name:.twoRoute,object:path) }
            }
        }
        completion()
    }

    // Installed only when an authenticated APNs registration and revocation API exists.
    var registerDevice: ((Data) async throws -> Void)?
    func requestPush() async throws {
        #if TWO_STAGING || TWO_LIVE_BETA
        throw Failure.unavailable
        #else
        guard registerDevice != nil else { throw Failure.unavailable }
        guard try await UNUserNotificationCenter.current().requestAuthorization(options:[.alert,.sound,.badge])
        else { throw Failure.blocked }
        UIApplication.shared.registerForRemoteNotifications()
        #endif
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        guard let registerDevice else { return }
        Task {
            do { try await registerDevice(token) }
            catch { Self.current?.notice = "Не удалось подключить уведомления." }
        }
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Self.current?.notice = "Сервис уведомлений недоступен."
    }
}
