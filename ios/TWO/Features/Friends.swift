import SwiftUI
import CoreImage
import UIKit

struct FriendsButton: View {
    @Environment(Store.self) private var store
    var body: some View {
        Button("Друзья и контакты",systemImage:"person.2") { store.showContacts = true }
            .accessibilityIdentifier("friends.open")
    }
}

private struct ContactConfirmation: Identifiable {
    let id = UUID()
    let title: String
    let command: ContactCommand
}

struct Friends: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var book: ContactBook?
    @State private var settings = ContactSettings()
    @State private var section = 0
    @State private var circles = false
    @State private var query = ""
    @State private var result: ContactCard?
    @State private var invitation: URL?
    @State private var busy = false
    @State private var issue: String?
    @State private var note: String?
    @State private var confirmation: ContactConfirmation?

    var body: some View {
        NavigationStack {
            Form {
                if store.socialPending { Text("Изменения на устройстве. Доступ и ссылки обновятся после синхронизации.").foregroundStyle(Ink.detail) }
                else if store.offline { Text("Без сети · сохранённые контакты").foregroundStyle(Ink.detail) }
                if let book {
                    if book.profile != nil {
                        Picker("Раздел",selection:$section) {
                            Text("Друзья").tag(0)
                            Text("Добавить").tag(1)
                            Text("Приватность").tag(2)
                        }.pickerStyle(.segmented).listRowBackground(Color.clear).listRowInsets(EdgeInsets())
                    }
                    if let note { Text(note).foregroundStyle(Ink.detail) }
                    if book.profile == nil || section == 2 { privacy(book) }
                    else if section == 1 { add(book) }
                    else { directory(book) }
                } else if !busy {
                    Button("Обновить") { submit(nil) }
                }
            }
            .sheet(isPresented:$circles) { CirclePanel() }
            .disabled(busy)
            .scrollContentBackground(.hidden).background(Ink.paper)
            .navigationTitle("Друзья и контакты").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement:.cancellationAction) { Button("Готово") { dismiss() } }
                ToolbarItem(placement:.primaryAction) {
                    if busy { ProgressView() }
                    else { Button("Обновить",systemImage:"arrow.clockwise") { submit(nil) } }
                }
            }
            .task(id:store.offline) {
                await perform(nil)
            }
            .onChange(of:store.socialPending) { _,pending in if !pending && section == 0 { submit(nil) } }
            .onChange(of:store.contactCode,initial:true) { _,value in
                if let value { query = value; result = nil; section = 1 }
            }
            .onChange(of:phase) { _,value in
                if value == .active && !store.offline && section == 0 { submit(nil) }
            }
            .onChange(of:section) { _,_ in note = nil }
            .confirmationDialog(confirmation?.title ?? "",isPresented:Binding(
                get:{ confirmation != nil }, set:{ if !$0 { confirmation = nil } }),
                titleVisibility:.visible,presenting:confirmation) { choice in
                    Button("Подтвердить",role:.destructive) { submit(choice.command) }
                    Button("Отмена",role:.cancel) {}
                }
            .alert("Друзья",isPresented:Binding(get:{ issue != nil },set:{ if !$0 { issue = nil } })) {
                Button("Закрыть",role:.cancel) {}
            } message: { Text(issue ?? "") }
        }.privacySensitive()
    }

    @ViewBuilder private func privacy(_ data: ContactBook) -> some View {
        Section {
            TextField("Имя для друзей",text:$settings.name).accessibilityIdentifier("friends.name")
            Picker("Значок",selection:$settings.avatar) {
                ForEach(ContactSettings.avatars,id:\.self) { Text($0).tag($0) }
            }
            TextField("@username",text:$settings.handle).textInputAutocapitalization(.never)
                .autocorrectionDisabled().accessibilityIdentifier("friends.handle")
        } header: { Text("Карточка для друзей") } footer: {
            Text("Выберите отдельное имя. Почта, фото профиля и сведения о партнёре остаются скрыты. Для поиска нужен уникальный @username из 3–24 латинских букв, цифр или знаков _.")
        }
        Section {
            Picker("Приглашения",selection:$settings.inbox) {
                Text("По ссылке и @username").tag("open")
                Text("Только по ссылке").tag("links")
                Text("Никто").tag("closed")
            }.pickerStyle(.inline)
        } footer: {
            Text("Поиск работает только по точному имени. При отключении поиска @username скрыт. «Никто» отзывает ссылку и закроет входящие заявки.")
        }
        Button("Сохранить") { submit(ContactCommand(action:"save",profile:settings)) }
            .disabled(settings.name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
            .accessibilityIdentifier("friends.save")
        if !data.blocked.isEmpty {
            Section("Заблокированные") {
                ForEach(data.blocked) { row in
                    HStack {
                        identity(row)
                        Spacer()
                        Button("Разблокировать") { submit(ContactCommand(action:"unblock",id:row.id)) }
                            .buttonStyle(.borderless)
                    }
                }
            }
        }
    }

    @ViewBuilder private func directory(_ data: ContactBook) -> some View {
        Button("В кругу друзей",systemImage:"person.3") { circles = true }
            .accessibilityIdentifier("circles.open")
        Button("Добавить друга",systemImage:"person.badge.plus") { section = 1 }
            .accessibilityIdentifier("friends.add")
        ForEach(["incoming","outgoing"],id:\.self) { kind in
            let requests = data.contacts.filter { $0.kind == kind }
            if !requests.isEmpty {
                Section(kind == "incoming" ? "Входящие заявки" : "Отправленные") {
                    ForEach(requests) { row in person(row,data) }
                }
            }
        }
        Section {
            if data.friends.isEmpty {
                Text("Здесь появятся друзья после взаимного подтверждения. Приглашение в друзья не меняет вашу пару.")
                    .foregroundStyle(Ink.detail)
            }
            ForEach(data.friends,id:\.first?.id) { group in
                VStack(alignment:.leading,spacing:12) {
                    if group.count == 2 { Label("Пара",systemImage:"person.2").font(.caption) }
                    ForEach(group) { row in person(row,data) }
                }
            }
        } header: { Text("Мои друзья") } footer: {
            if data.canPair {
                Text("Через меню друга можно разрешить показ вас парой. Этот друг увидит связь, только если знаком с вами обоими и вы оба дали разрешение.")
            }
        }
    }

    private func identity(_ row: ContactCard) -> some View {
        HStack(spacing:12) {
            Text(row.avatar).font(.title2).accessibilityHidden(true)
            VStack(alignment:.leading) {
                Text(row.name).font(.headline)
                if let handle = row.handle, !handle.isEmpty { Text("@"+handle).font(.caption).foregroundStyle(Ink.detail) }
            }
        }
    }

    private func person(_ row: ContactCard, _ data: ContactBook) -> some View {
        VStack(alignment:.leading,spacing:10) {
            HStack {
                identity(row)
                Spacer()
                Menu {
                    if row.kind == "friend" {
                        if data.canPair {
                            Button(row.sharePair == true ? "Скрыть нашу пару" : "Показывать нас парой") {
                                submit(ContactCommand(action:"pair",id:row.id,enabled:row.sharePair != true))
                            }
                        }
                        Button("Удалить из друзей",role:.destructive) { confirm("Удалить из друзей",row,"remove") }
                    }
                    Button("Пожаловаться на спам") { confirm("Отправить жалобу на спам",row,"report") }
                    Button("Заблокировать",role:.destructive) { confirm("Заблокировать",row,"block") }
                } label: { Image(systemName:"ellipsis.circle").frame(width:44,height:44) }
                    .accessibilityLabel("Действия · "+row.name)
            }
            if row.kind == "incoming" {
                HStack(spacing:16) {
                    Button("Принять") { submit(ContactCommand(action:"accept",id:row.id)) }
                    Button("Отклонить") { submit(ContactCommand(action:"decline",id:row.id)) }
                }.buttonStyle(.bordered)
            } else if row.kind == "outgoing" {
                Button("Отменить заявку") { submit(ContactCommand(action:"cancel",id:row.id)) }.buttonStyle(.borderless)
            } else if data.canPair && row.sharePair == true {
                Text("Вы разрешили показ пары этому другу").font(.caption)
            }
        }
    }

    private func confirm(_ title:String,_ row:ContactCard,_ action:String) {
        confirmation = ContactConfirmation(title:title+" · "+row.name+"?",command:ContactCommand(action:action,id:row.id))
    }

    @ViewBuilder private func add(_ data: ContactBook) -> some View {
        Section {
            TextField("@username или ссылка TWO",text:$query)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .onChange(of:query) { _,_ in result = nil }
                .accessibilityIdentifier("friends.query")
            Button("Найти") { submit(ContactCommand(action:"lookup",input:query)) }.disabled(query.isEmpty)
            if let result {
                identity(result)
                Button("Отправить заявку") { submit(ContactCommand(action:"request",id:result.id,input:query)) }
            }
        } header: { Text("Поиск друга") } footer: {
            Text("Друг увидит вашу карточку и сможет подтвердить знакомство. QR-код можно открыть камерой телефона.")
        }
        if data.profile?.inbox != "closed" {
            Section {
                if data.hasLink, let invitation {
                    ContactQR(url:invitation)
                    ShareLink(item:invitation) { Label("Поделиться ссылкой",systemImage:"square.and.arrow.up") }
                    Button("Скопировать ссылку") {
                        UIPasteboard.general.setItems([["public.utf8-plain-text":invitation.absoluteString]],
                            options:[.localOnly:true,.expirationDate:Date().addingTimeInterval(600)])
                        note = "Ссылка скопирована"
                    }
                }
                Button(data.hasLink ? "Заменить ссылку" : "Создать ссылку и QR-код") { submit(ContactCommand(action:"issue")) }
                if data.hasLink { Button("Отозвать ссылку",role:.destructive) { submit(ContactCommand(action:"revoke")) } }
            } header: { Text("Личное приглашение") } footer: {
                Text("Ссылка действует 24 часа для одной заявки. Проверьте имя отправителя перед подтверждением. После закрытия экрана можно создать новую ссылку.")
            }
        } else { Text("Приём заявок выключен в настройках приватности.") }
    }

    private func submit(_ command: ContactCommand?) {
        Task { await perform(command) }
    }
    @MainActor private func perform(_ command: ContactCommand?) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        let session = store.sessionID
        note = nil
        do {
            var request = command
            if let input = command?.input { request?.input = try ContactCommand.input(input,environment:store.environment) }
            request?.account = book?.account
            let next = try await store.contacts(request)
            guard session == store.sessionID, !Task.isCancelled else { return }
            if book == nil || request?.action == "save" || request == nil && section == 2 {
                settings = next.profile ?? ContactSettings()
            }
            book = next
            if !next.hasLink { invitation = nil }
            if let key = next.code, ContactCommand.valid(key) {
                invitation = URL(string:store.environment.origin + "/space#friend=" + key)
            }
            if request?.action == "lookup" && command?.input == query { result = next.preview }
            else { result = nil }
            switch request?.action {
            case "request": query = ""; store.contactCode = nil; section = 0
            case "save": section = query.isEmpty ? 0 : 1
            case "report": note = store.socialPending ? "Жалоба ожидает отправки" : "Жалоба зарегистрирована"
            default: break
            }
        } catch {
            guard session == store.sessionID, !Task.isCancelled else { return }
            issue = Failure.message(error)
            if error as? Failure == .unauthorized { await store.handle(error) }
        }
    }
}

private struct ContactQR: View {
    let url: URL
    var body: some View {
        if let image = image {
            Image(uiImage:image).interpolation(.none).resizable().scaledToFit()
                .frame(maxWidth:216).padding(16).background(Color.white)
                .frame(maxWidth:.infinity).accessibilityLabel("QR-код приглашения в друзья")
        }
    }
    private var image: UIImage? {
        guard let filter = CIFilter(name:"CIQRCodeGenerator") else { return nil }
        filter.setValue(Data(url.absoluteString.utf8),forKey:"inputMessage")
        guard let matrix = filter.outputImage else { return nil }
        let scaled = matrix.transformed(by:CGAffineTransform(scaleX:6,y:6))
        guard let cg = CIContext().createCGImage(scaled,from:scaled.extent) else { return nil }
        return UIImage(cgImage:cg)
    }
}
