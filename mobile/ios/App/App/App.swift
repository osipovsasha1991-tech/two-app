import SwiftUI
import Capacitor
import UserNotifications

extension Notification.Name {
    static let twoDidUnlock = Notification.Name("twoDidUnlock")
}

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            ProtectedSpace()
                .onOpenURL { url in
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}

private struct ProtectedSpace: View {
    @Environment(\.scenePhase) private var phase
    @State private var mounted = false
    @State private var locked = true
    @State private var busy = true
    @State private var error = false
    @State private var confirmReset = false
    @State private var revision = UUID()
    private let paper = Color(red: 248/255, green: 246/255, blue: 240/255)
    private let forest = Color(red: 30/255, green: 74/255, blue: 56/255)

    var body: some View {
        ZStack {
            paper.ignoresSafeArea()
            if mounted {
                CapacitorView().id(revision).ignoresSafeArea()
                    .allowsHitTesting(!locked).accessibilityHidden(locked)
            }
            if locked || phase != .active {
                paper.ignoresSafeArea()
                VStack(spacing: 22) {
                    Text("TWO").font(.system(.largeTitle, design: .serif)).tracking(5)
                    if phase == .active {
                        if busy {
                            ProgressView("Проверяем доступ")
                        } else {
                            if error { Text("Доступ закрыт. Повторите попытку или войдите по паролю.") }
                            Button("Открыть с Face ID") { verify(unlock: true) }
                                .buttonStyle(.borderedProminent).controlSize(.large)
                            Button("Войти по паролю") { confirmReset = true }
                        }
                    }
                }
                .padding(28).foregroundStyle(forest).tint(forest)
            }
        }
        .preferredColorScheme(.light)
        .onAppear { verify() }
        .onChange(of: phase) { _, value in
            if value == .background {
                locked = true
                busy = true
                Task { await SessionStore.shared.lock() }
            } else if value == .active && locked && busy && !authenticating {
                verify()
            }
        }
        .confirmationDialog("Удалить сохранённый вход с этого устройства?", isPresented: $confirmReset) {
            Button("Сбросить вход", role: .destructive) { verify(reset: true) }
            Button("Отмена", role: .cancel) {}
        } message: {
            Text("Понадобится пароль от TWO. Данные в приложении и доступ виджетов будут сброшены. Срок серверной сессии истечёт отдельно.")
        }
    }

    @State private var authenticating = false

    private func verify(unlock: Bool = false, reset: Bool = false) {
        guard !authenticating else { return }
        busy = true
        authenticating = true
        Task { @MainActor in
            defer { busy = false; authenticating = false }
            let store = SessionStore.shared
            do {
                if reset {
                    try await store.clear()
                    UIApplication.shared.unregisterForRemoteNotifications()
                    UNUserNotificationCenter.current().removeAllDeliveredNotifications()
                    revision = UUID()
                }
                if unlock { try await store.unlock() }
                let needsUnlock = try await store.protected()
                guard phase != .background, unlock || !needsUnlock else { return }
                if needsUnlock { _ = try await store.current() }
                if mounted && !reset { NotificationCenter.default.post(name: .twoDidUnlock, object: nil) }
                mounted = true
                locked = false
                error = false
            } catch {
                error = true
            }
        }
    }
}
