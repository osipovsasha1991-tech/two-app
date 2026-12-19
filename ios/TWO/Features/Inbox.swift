import SwiftUI
import UserNotifications

struct Inbox: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var nav
    @State private var settings = false
    @State private var unread = false
    @State private var category = ""
    var body: some View {
        Loaded(refreshToken:store.noticeRevision,fetch: { try await store.repository.get(.notices, query:["limit":"100"], as: InboxReply.self) }) { response in
            Page {
                Picker("Показать", selection:$unread) {
                    Text("История").tag(false)
                    Text("Непрочитанные").tag(true)
                }.pickerStyle(.segmented)
                Picker("Категория", selection:$category) {
                    Text("Все категории").tag("")
                    ForEach(Notice.categories.keys.sorted(), id:\.self) { Text(Notice.categories[$0] ?? $0).tag($0) }
                }
                let notes = response.visible(unread:unread, category:category)
                if response.notifications.count == 100 { Text("Последние 100 уведомлений").foregroundStyle(Ink.detail) }
                if response.unreadCount > 0 {
                    Button("Прочитать все · \(response.unreadCount)") {
                        Task { await store.perform { try await store.change(.notices,.post,["action":"read-all"]) } }
                    }.buttonStyle(SoftButton()).disabled(store.busy || store.offline).accessibilityIdentifier("inbox.all")
                }
                if response.notifications.isEmpty { EmptyPanel(icon: "bell", title: "Здесь пока тихо", message: "Выберите события и время, когда хотите получать напоминания.", button: "Настроить уведомления") { settings = true } }
                else if notes.isEmpty {
                    EmptyPanel(icon:"bell", title:"Здесь всё прочитано", message:"Попробуйте другую категорию или откройте историю.",button:"Все уведомления") { unread = false; category = "" }
                }
                ForEach(notes) { note in
                    VStack(alignment:.leading,spacing:8) {
                        Kicker([Notice.categories[note.kind], Dates.label(note.created_at,time:true)].compactMap{$0}.filter{!$0.isEmpty}.joined(separator:" · "))
                        Button { open(note) } label: {
                            Row(icon: note.read_at == nil ? "bell.badge.fill" : "bell", title: note.title, detail: note.body)
                        }.accessibilityHint(note.route != nil ? "Перейти к записи" : "Уведомление без ссылки")
                            .disabled(note.read_at != nil && note.route == nil)
                        if let target = note.target_date { Text(Dates.label(target)).font(.subheadline) }
                        if note.read_at == nil {
                            Button("Отметить прочитанным") { markRead(note) }
                                .buttonStyle(TextAction()).disabled(store.busy || store.offline)
                                .accessibilityIdentifier("inbox.read")
                        } else { Label("Прочитано",systemImage:"checkmark").font(.footnote).foregroundStyle(Ink.detail) }
                    }.card()
                }
            }
            .toolbar { Button("Настроить",systemImage:"slider.horizontal.3") { settings = true }.accessibilityIdentifier("inbox.settings") }
            .sheet(isPresented:$settings) { NotificationEditor(value:response.settings,original:store.workspace?.messengerPush == true ? response.messages : nil) }
        }.navigationTitle("Уведомления")
    }

    private func markRead(_ note: Notice) {
        Task { await store.perform { try await store.change(.notices,.post,["action":"read","id":.s(note.id)]) } }
    }

    private func open(_ note: Notice) {
        let session = store.sessionID
        Task { await store.perform {
            if note.read_at == nil { try await store.change(.notices,.post,["action":"read","id":.s(note.id)]) }
            if session == store.sessionID, let route = note.route { nav.go(route) }
        } }
    }
}

private struct NotificationEditor: View {
    @Environment(Store.self) private var store
    @State var value: NoticeSettings
    let original:MessagePrefs?
    @State private var messages:MessagePrefs
    init(value:NoticeSettings,original:MessagePrefs?) {
        _value = State(initialValue:value)
        self.original = original
        _messages = State(initialValue:original ?? MessagePrefs(enabled:false,sounds:false))
    }
    var body: some View {
        Editor(title:"Уведомления",valid:value.validHours,save:{
            let settings = Value.object(value.payload)
            try await store.change(.notices,.post,["action":"settings","settings":settings])
            if let original, original != messages {
                do { try await store.change(.notices,.post,messages.payload) }
                catch { throw Failure.input("Общие настройки сохранены. Настройки чата не подтверждены. Обновите уведомления.") }
            }
        }) {
            NotificationDevice(banner:false)
            Toggle("События",isOn:$value.eventsEnabled)
            Toggle("Дни рождения",isOn:$value.birthdaysEnabled)
            Toggle("Годовщины",isOn:$value.anniversariesEnabled)
            Toggle("Поездки",isOn:$value.travelEnabled)
            Toggle("Задачи",isOn:$value.tasksEnabled)
            if original != nil {
                Toggle("Новые сообщения",isOn:$messages.enabled).accessibilityIdentifier("inbox.messages")
                Toggle("Звуки в приложении",isOn:$messages.sounds).accessibilityIdentifier("inbox.sounds")
            }
            Picker("Часовой пояс",selection:$value.timeZone) {
                ForEach(TimeZone.knownTimeZoneIdentifiers, id:\.self) { Text($0).tag($0) }
            }
            Toggle("Тихие часы",isOn:Binding(get:{ value.quietHoursStart != nil },set:{
                value.quietHoursStart = $0 ? "22:00" : nil
                value.quietHoursEnd = $0 ? "08:00" : nil
            }))
            if value.quietHoursStart != nil {
                TextField("С ЧЧ:ММ", text:Binding(get:{ value.quietHoursStart ?? "" },set:{ value.quietHoursStart = $0 }))
                TextField("До ЧЧ:ММ", text:Binding(get:{ value.quietHoursEnd ?? "" },set:{ value.quietHoursEnd = $0 }))
            }
            if !value.validHours { Issue(message:"Укажите разное время начала и конца в формате ЧЧ:ММ.") }

        }
    }
}

// Web stores a device-wide dismissal independent of account, release and session.
// No user identifier, message or subscription is persisted here.
struct NotificationDevice: View {
    let banner:Bool
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var phase
    @AppStorage("two.notificationHint.dismissed") private var dismissed = false
    @State private var permission = NoticePermission.unknown
    @State private var operation = false
    @State private var feedback = ""
    @State private var registered = false
    @State private var mockDismissed = false

    var body: some View {
        if banner {
            // A task attached directly to an empty conditional Group never starts.
            VStack { panel }.task(id:phase) { if phase == .active { await inspect() } }
        } else {
            panel.task(id:phase) { if phase == .active { await inspect() } }
        }
    }

    private var panel:some View {
        Group {
            if banner {
                if permission.banner(dismissed:store.environment == .mock ? mockDismissed : dismissed) {
                    HStack {
                        enable
                        Spacer()
                        Button {
                            if store.environment == .mock { mockDismissed = true } else { dismissed = true }
                        } label: { Image(systemName:"xmark").minimumTapTarget() }
                            .accessibilityLabel("Скрыть подсказку об уведомлениях")
                            .accessibilityIdentifier("push.dismiss")
                    }.card()
                }
            } else {
                Section("На этом iPhone") {
                Text(permission == .disabled ? "На этом iPhone уведомления выключены" : "Доставка уведомлений TWO не подтверждена").font(.headline)
                    LabeledContent("Разрешение iOS",value:permission.label).accessibilityIdentifier("push.permission")
                    if permission.mayRequest || permission == .disabled { enable }
                if permission.mayTest {
                    Button("Проверить подключение") {
                            Task {
                                await inspect()
                            feedback = "Статус iOS обновлён. Подключение к TWO не подтверждено."
                            }
                        }.accessibilityIdentifier("push.restore")
                }
                DisclosureGroup("Диагностика") {
                        LabeledContent("Регистрация APNs",value:registered ? "Зарегистрировано в iOS" : "Не подтверждена")
                        Text("Привязка к TWO пока недоступна. Настройки категорий не подтверждают доставку на телефон.")
                            .font(.footnote).foregroundStyle(Ink.detail)
                }
                    if permission.mayTest {
                        Button("Проверить локальное уведомление") { Task { await test() } }
                            .disabled(operation || store.environment == .mock)
                    }
                }
            }
            if !feedback.isEmpty { Text(feedback).font(.footnote) }
        }
    }

    private var enable:some View {
        Button {
            Task {
                guard !operation, store.environment != .mock else { return }
                if permission == .disabled {
                    if let url = URL(string:UIApplication.openNotificationSettingsURLString) { await UIApplication.shared.open(url) }
                } else if permission.mayRequest {
                    operation = true
                    defer { operation = false }
                    do {
                        _ = try await UNUserNotificationCenter.current().requestAuthorization(options:[.alert,.sound,.badge])
                        await inspect()
                        if permission.mayTest { feedback = "Разрешение получено. Привязка к TWO пока недоступна." }
                    } catch { feedback = "Не удалось запросить разрешение." }
                }
            }
        } label: {
            Label(permission == .disabled ? "Открыть настройки" : "Включить уведомления",systemImage:"bell")
                .minimumTapTarget()
        }.accessibilityIdentifier("push.enable").disabled(operation || store.environment == .mock)
    }

    private func inspect() async {
        if store.environment == .mock {
            #if TWO_MOCK
            if ProcessInfo.processInfo.arguments.contains("--denied") { permission = .disabled }
            #endif
            return
        }
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized: permission = .allowed
        case .denied: permission = .disabled
        case .provisional,.ephemeral: permission = .quiet
        case .notDetermined: permission = .undecided
        @unknown default: permission = .unknown
        }
        registered = UIApplication.shared.isRegisteredForRemoteNotifications
    }

    private func test() async {
        guard store.environment != .mock, !operation, permission.mayTest else { return }
        operation = true
        defer { operation = false }
        let content = UNMutableNotificationContent()
        content.title = "TWO"
        content.body = "Проверка уведомлений на этом iPhone"
        let request = UNNotificationRequest(identifier:"two.local.check",content:content,
                                           trigger:UNTimeIntervalNotificationTrigger(timeInterval:5,repeats:false))
        do {
            try await UNUserNotificationCenter.current().add(request)
            feedback = "Локальная проверка запланирована. Сверните TWO на пять секунд. Доставка через сервер не проверяется."
        } catch { feedback = "Не удалось запланировать локальную проверку." }
    }
}
