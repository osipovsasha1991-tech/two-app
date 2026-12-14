import SwiftUI

struct Inbox: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var nav
    @State private var settings = false
    var body: some View {
        Loaded(fetch: { try await store.repository.get(.notices, as: InboxReply.self) }) { response in
            Page {
                if response.unreadCount > 0 {
                    Button("Прочитать все · \(response.unreadCount)") {
                        Task { await store.perform { try await store.change(.notices,.post,["action":"read-all"]) } }
                    }
                }
                if response.notifications.isEmpty { EmptyPanel(icon: "bell", title: "Здесь пока тихо", message: "Выберите события и время, когда хотите получать напоминания.", button: "Настроить уведомления") { settings = true } }
                ForEach(response.notifications) { note in
                    Button { open(note) } label: {
                        Row(icon: note.read_at == nil ? "bell.badge.fill" : "bell", title: note.title, detail: note.body).card()
                    }.accessibilityHint(note.read_at == nil ? "Отметить прочитанным" : "Прочитано")
                }
            }
            .toolbar { Button("Настроить",systemImage:"slider.horizontal.3") { settings = true }.accessibilityIdentifier("inbox.settings") }
            .sheet(isPresented:$settings) { NotificationEditor(value:response.settings) }
        }.navigationTitle("Уведомления")
    }

    private func open(_ note: Notice) {
        Task { await store.perform {
            if note.read_at == nil { try await store.change(.notices,.post,["action":"read","id":.s(note.id)]) }
            if let id = note.calendar_event_id {
                nav.go(SpaceRoute(tab:.calendar,eventDate:note.target_date,eventID:id))
            } else if let id = note.entry_id {
                nav.go(SpaceRoute(tab:.collection,destination:.module(.task),entryID:id))
            }
        } }
    }
}

private struct NotificationEditor: View {
    @Environment(Store.self) private var store
    @State var value: NoticeSettings
    var body: some View {
        Editor(title:"Уведомления",save:{
            let settings = try JSONDecoder().decode(Value.self, from: JSONEncoder().encode(value))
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
            Text("Настройки относятся к уведомлениям TWO. Доставка через Apple Push пока недоступна.").font(.caption)
        }
    }
}
