import SwiftUI
import WidgetKit
import Network
import UserNotifications

@MainActor
enum Platform {
    static var forcedTheme: ColorScheme? {
        #if TWO_MOCK
        let args = ProcessInfo.processInfo.arguments
        if args.contains("--dark") { return .dark }
        if args.contains("--light") { return .light }
        #endif
        return nil
    }

    static func makeStore() -> Store {
        let environment = ServiceEnvironment.current
        #if TWO_MOCK
        let args = ProcessInfo.processInfo.arguments
        let backend = MockServer(offline: args.contains("--offline"), paired: !args.contains("--setup"), image: artwork(),
                                 slowHome: args.contains("--slow-home"))
        let client = Client(environment: .mock, transport: backend, vault: MemoryVault())
        let cache = OfflineCache()
        #else
        let client = Client(environment: environment, transport: HTTPS(), vault: Keychain(host: environment.host))
        let file = URL.cachesDirectory.appendingPathComponent("two-" + environment.rawValue + ".sealed")
        let cache = OfflineCache(file: file)
        #endif
        return Store(repository: Repository(client: client, cache: cache))
    }

    #if TWO_MOCK
    private static func artwork() -> Data? {
        let size = CGSize(width: 720, height: 540)
        let picture = UIGraphicsImageRenderer(size:size).image { context in
            let c = context.cgContext
            c.setFillColor(UIColor(red:0.93,green:0.83,blue:0.69,alpha:1).cgColor)
            c.fill(CGRect(origin:.zero,size:size))
            c.setFillColor(UIColor(red:1,green:0.97,blue:0.82,alpha:1).cgColor)
            c.fillEllipse(in:CGRect(x:440,y:85,width:123,height:123))
            for i in 0..<4 {
                let y = CGFloat(235 + i * 57)
                c.setFillColor(UIColor(red:0.45-CGFloat(i)*0.11,green:0.60-CGFloat(i)*0.1,blue:0.56-CGFloat(i)*0.09,alpha:1).cgColor)
                c.move(to:CGPoint(x:0,y:y))
                c.addCurve(to:CGPoint(x:720,y:y-30),control1:CGPoint(x:260,y:y-170),control2:CGPoint(x:420,y:y+145))
                c.addLine(to:CGPoint(x:720,y:540))
                c.addLine(to:CGPoint(x:0,y:540))
                c.fillPath()
            }
        }
        return picture.jpegData(compressionQuality:0.88)
    }

    static func toggleNetwork(_ store: Store) async {
        guard let mock = await store.client.transport as? MockServer else { return }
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

@MainActor
final class Connectivity {
    private var monitor: NWPathMonitor?
    func start(_ store: Store) {
        guard monitor == nil, store.environment != .mock else { return }
        let monitor = NWPathMonitor()
        self.monitor = monitor
        monitor.pathUpdateHandler = { [weak store] path in
            let online = path.status == .satisfied
            Task { @MainActor in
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
        guard registerDevice != nil else { throw Failure.unavailable }
        guard try await UNUserNotificationCenter.current().requestAuthorization(options:[.alert,.sound,.badge])
        else { throw Failure.blocked }
        UIApplication.shared.registerForRemoteNotifications()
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
