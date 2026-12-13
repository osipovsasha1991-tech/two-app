import SwiftUI

struct SignIn: View {
    enum Step: String {
        case signIn = "С возвращением"
        case register = "Создать аккаунт"
        case recover = "Восстановить пароль"
        case resend = "Подтвердить почту"
    }

    @Environment(Store.self) private var store
    @State private var email = ""
    @State private var name = ""
    @State private var password = ""
    @State private var step: Step = .signIn
    @State private var status = ""
    @State private var busy = false
    @FocusState private var focus: Int?

    var body: some View {
        NavigationStack {
            Page(spacing: 24) {
                Text("TWO.").font(.system(.title2, design: .serif)).tracking(3).foregroundStyle(Ink.leaf)
                    .padding(.top, 30)
                VStack(alignment: .leading, spacing: 10) {
                    Kicker("Ваш общий мир")
                    Text(step.rawValue).editorial(.largeTitle)
                    Text(store.pendingInvite == nil ? "Маленькие моменты и большие планы. Для вас двоих." :
                            "Войдите, чтобы принять приглашение.").foregroundStyle(.secondary)
                }
                VStack(spacing: 16) {
                    if store.environment == .mock {
                        Text("Локальная демонстрация · синтетические данные").font(.footnote).foregroundStyle(Ink.detail)
                    }
                    TextField("Email", text: $email, prompt: Text("Email").foregroundColor(Ink.detail))
                        .keyboardType(.emailAddress).textContentType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().focused($focus, equals: 0)
                        .accessibilityIdentifier("auth.email")
                    if step == .register {
                        Divider()
                        TextField("Ваше имя", text: $name, prompt: Text("Ваше имя").foregroundColor(Ink.detail))
                            .textContentType(.givenName).accessibilityIdentifier("auth.name")
                    }
                    if step == .signIn || step == .register {
                        Divider()
                        SecureField("Пароль", text: $password, prompt: Text("Пароль").foregroundColor(Ink.detail))
                            .textContentType(step == .register ? .newPassword : .password)
                            .focused($focus, equals: 1).accessibilityIdentifier("auth.password")
                    }
                    if !status.isEmpty { Text(status).font(.callout).accessibilityLabel(status).accessibilityIdentifier("auth.status") }
                    Button(step == .signIn ? "Войти" : step == .register ? "Зарегистрироваться" : "Отправить письмо") {
                        Task { await submit() }
                    }
                    .buttonStyle(ForestButton()).accessibilityIdentifier("auth.submit")
                    if step == .signIn {
                        Button("Забыли пароль?") { select(.recover) }
                        Button("Отправить подтверждение ещё раз") { select(.resend) }
                    }
                }.card()
                Button(step == .signIn ? "Создать аккаунт" : "Вернуться ко входу") {
                    select(step == .signIn ? .register : .signIn)
                }.frame(maxWidth: .infinity, minHeight: 44).accessibilityIdentifier("auth.mode")
                NavigationLink("Конфиденциальность") { PrivacyPage() }.font(.footnote)
            }
            .disabled(busy).overlay { if busy { ProgressView() } }
            .onSubmit { if focus == 0 && step == .signIn { focus = 1 } else { Task { await submit() } } }
        }
    }

    private func select(_ next: Step) {
        step = next
        password = ""
        status = ""
    }

    private func submit() async {
        guard !busy else { return }
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard address.contains("@") else { status = "Введите email."; return }
        busy = true
        focus = nil
        defer { busy = false; password = "" }
        let next = store.pendingInvite.map { "/join/" + $0 } ?? "/setup"
        do {
            switch step {
            case .signIn:
                guard !password.isEmpty else { status = "Введите пароль."; return }
                try await store.signIn(email: address, password: password)
            case .register:
                guard !name.isEmpty, password.count >= 6, password.utf8.count <= 72 else {
                    status = "Введите имя и пароль от 6 символов до 72 байт."; return
                }
                let check = try await store.client.write(.check, body:["email":address], as:AccountCheck.self)
                if check.accountExists {
                    select(.signIn)
                    status = "Такой аккаунт уже есть. Войдите или восстановите пароль."
                    return
                }
                let body = Registration(email: address, password: password, displayName: name, next: next)
                _ = try await store.client.write(.register, body: body, as: Acknowledged.self)
                select(.signIn)
                status = "Проверьте почту и откройте ссылку подтверждения."
            case .recover, .resend:
                let body: Fields = ["email":.s(address),"next":.s(next)]
                _ = try await store.client.write(step == .recover ? .forgot : .resend, body: body, as: Acknowledged.self)
                select(.signIn)
                status = "Если адрес подходит, на него придёт письмо."
            }
            if store.environment == .mock { status = "В демонстрации письма не отправляются." }
        } catch {
            if error as? Failure == .verification { select(.resend) }
            status = Failure.message(error)
        }
    }
}

struct AccountLink: View {
    @Environment(Store.self) private var store
    let link: Incoming
    @State private var password = ""
    var body: some View {
        if case .reset(let token) = link {
            Editor(title: "Новый пароль", valid: password.count >= 6 && password.utf8.count <= 72, save: {
                let body: Fields = ["token":.s(token),"password":.s(password)]
                _ = try await store.client.write(.reset, body: body, as: Acknowledged.self)
                await store.forget()
            }) {
                SecureField("От 6 символов", text: $password).textContentType(.newPassword)
            }
        } else if case .verify(let token, let invitation) = link {
            Editor(title: "Подтверждение почты", action: "Подтвердить", save: {
                let body: Fields = ["token":.s(token)]
                _ = try await store.client.write(.verify, body: body, as: Acknowledged.self)
                await store.forgetPreviousWorkspace()
                if let invitation { store.pendingInvite = invitation }
                store.pendingLink = nil
                await store.restore()
            }) {
                Text("Продолжайте, только если вы создали аккаунт TWO и запросили это письмо.")
            }
        }
    }
}

struct Setup: View {
    @Environment(Store.self) var store
    @State private var name = ""
    @State private var code = ""
    @State private var deletion = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Ваш общий мир").editorial(.largeTitle)
                    Text("Создайте пространство для двоих или примите приглашение.")
                }
                Section("Новое пространство") {
                    TextField("Название пары", text: $name).accessibilityIdentifier("setup.name")
                    Button("Создать") { join(false) }.disabled(name.isEmpty).accessibilityIdentifier("setup.create")
                }
                Section("У меня есть приглашение") {
                    if store.pendingInvite == nil {
                        TextField("Код приглашения", text: $code).textInputAutocapitalization(.characters)
                    }
                    Button("Принять приглашение") { join(true) }.disabled(code.isEmpty && store.pendingInvite == nil)
                }
                Button("Выйти из аккаунта") { Task { await store.perform { try await store.logout() } } }
                Button("Удалить аккаунт", role: .destructive) { deletion = true }
            }.paper().disabled(store.busy)
            .sheet(isPresented: $deletion) { DeletionForm() }
        }
    }

    private func join(_ invited: Bool) {
        Task {
            await store.perform {
                let input: Fields = store.pendingInvite.map { ["token":.s($0)] } ?? ["code":.s(code)]
                try await store.change(invited ? .join : .create, .post, invited ? input : ["name":.s(name)])
                store.pendingInvite = nil
                await store.restore()
            }
        }
    }
}

struct LockScreen: View {
    @Environment(Store.self) var store
    @State private var reset = false
    @State private var checking = false

    var body: some View {
        VStack(spacing: 25) {
            Image(systemName: "lock.fill").font(.largeTitle).accessibilityHidden(true)
            Text("Ваше пространство закрыто").editorial(.title)
            Button("Разблокировать") {
                checking = true
                Task {
                    defer { checking = false }
                    await store.perform { try await store.unlock() }
                }
            }.buttonStyle(ForestButton()).disabled(checking)
            Button("Войти по паролю") { reset = true }
        }
        .padding(32).multilineTextAlignment(.center)
        .confirmationDialog("Удалить вход с этого устройства?", isPresented: $reset, titleVisibility: .visible) {
            Button("Сбросить вход", role: .destructive) { Task { await store.forget() } }
        } message: {
            Text("Вам понадобится пароль. Сохранённые данные будут удалены, срок недоступного серверного сеанса истечёт отдельно.")
        }
    }
}
