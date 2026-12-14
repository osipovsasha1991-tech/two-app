import SwiftUI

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
            .sheet(isPresented:$settings) { NotificationEditor(value:response.settings) }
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
    var body: some View {
        Editor(title:"Уведомления",valid:value.validHours,save:{
            let settings = Value.object(value.payload)
            try await store.change(.notices,.post,["action":"settings","settings":settings])
        }) {
            Toggle("События",isOn:$value.eventsEnabled)
            Toggle("Дни рождения",isOn:$value.birthdaysEnabled)
            Toggle("Годовщины",isOn:$value.anniversariesEnabled)
            Toggle("Поездки",isOn:$value.travelEnabled)
            Toggle("Задачи",isOn:$value.tasksEnabled)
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
            Text("Настройки относятся к уведомлениям TWO. Доставка через Apple Push пока недоступна.").font(.caption)
        }
    }
}
