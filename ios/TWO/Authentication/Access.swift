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
    #if TWO_STAGING
    @State private var stageLink = ""
    #endif

    var body: some View {
        NavigationStack {
            Page(spacing: 20) {
                BrandHeader(title: step == .signIn ? "Всё важное.\nВместе." : step.rawValue,
                            subtitle: introduction)
                    .padding(.top, focus == nil && step == .signIn ? 38 : 8)
                    .padding(.bottom, focus == nil && step == .signIn ? 10 : 0)
                VStack(alignment: .leading, spacing: 16) {
                    FieldLabel(title: "Электронная почта") {
                        TextField("Адрес почты", text: $email)
                            .keyboardType(.emailAddress).textContentType(.username)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().focused($focus, equals: 0)
                            .submitLabel(hasPassword ? .next : .send)
                            .accessibilityIdentifier("auth.email")
                    }
                    if problemField == 0 { feedback }
                    if step == .register {
                        FieldLabel(title: "Как вас зовут") {
                            TextField("Имя", text: $name).textContentType(.givenName)
                                .focused($focus, equals: 2).submitLabel(.next).accessibilityIdentifier("auth.name")
                        }
                        if problemField == 2 { feedback }
                    }
                    if hasPassword {
                        FieldLabel(title: "Пароль") {
                            SecureField(step == .register ? "От 6 символов" : "Введите пароль", text: $password)
                                .textContentType(step == .register ? .newPassword : .password)
                                .focused($focus, equals: 1).submitLabel(.go).accessibilityIdentifier("auth.password")
                        }
                    }
                    if problemField == nil || problemField == 1 { feedback }
                    Button {
                        Task { await submit() }
                    } label: {
                        if busy { ProgressView().tint(.white).accessibilityLabel("Отправляем") }
                        else { Text(step == .signIn ? "Войти" : step == .register ? "Зарегистрироваться" : "Отправить письмо") }
                    }.buttonStyle(ForestButton()).accessibilityIdentifier("auth.submit")
                    if step == .signIn {
                        HStack {
                            Button("Забыли пароль?") { select(.recover) }.buttonStyle(TextAction()).accessibilityIdentifier("auth.recover")
                            Spacer()
                            Button("Подтвердить почту") { select(.resend) }.buttonStyle(TextAction())
                        }
                    }
                }.card()
                Button(step == .signIn ? "Создать аккаунт" : "Вернуться ко входу") {
                    select(step == .signIn ? .register : .signIn)
                }.buttonStyle(SoftButton()).accessibilityIdentifier("auth.mode")
                NavigationLink("Конфиденциальность") { PrivacyPage() }
                    .buttonStyle(TextAction()).frame(maxWidth: .infinity)
                #if TWO_STAGING
                if step == .signIn {
                    DisclosureGroup("Письмо или приглашение стенда") {
                        SecureField("Ссылка с тестового стенда", text: $stageLink)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().privacySensitive()
                        Button("Разобрать ссылку") {
                            defer { stageLink = "" }
                            guard let link = Incoming.stageAccountLink(stageLink) else {
                                status = "Нужна ссылка подтверждения, восстановления или приглашения с тестового стенда."
                                return
                            }
                            status = ""
                            store.receive(link)
                        }.buttonStyle(TextAction()).disabled(stageLink.isEmpty)
                    }
                    .onDisappear { stageLink = "" }
                }
                #endif
                #if TWO_MOCK
                Text("Демо · Данные остаются на устройстве").font(.footnote)
                    .foregroundStyle(Ink.detail).frame(maxWidth: .infinity)
                #endif
            }
            .disabled(busy)
            .onSubmit {
                if focus == 0 && step == .register { focus = 2 }
                else if (focus == 0 || focus == 2) && hasPassword { focus = 1 }
                else { Task { await submit() } }
            }
        }
    }

    @State private var problemField: Int?
    private var hasPassword: Bool { step == .register || step == .signIn }
    private var introduction: String {
        switch step {
        case .signIn: return store.pendingInvite == nil ? "Ваши планы, фотографии и памятные даты в одном пространстве для двоих." : "Войдите, чтобы принять приглашение."
        case .register: return "Сначала создайте личный аккаунт. Затем пригласите партнёра или введите его код."
        case .recover: return "Укажите адрес аккаунта. Мы отправим ссылку для смены пароля."
        case .resend: return "Запросите новое письмо и перейдите по ссылке в нём."
        }
    }

    @ViewBuilder private var feedback: some View {
        if !status.isEmpty {
            Text(status).font(.callout).foregroundStyle(problemField == nil ? Ink.forest : Color(red: 0.60, green: 0.15, blue: 0.11))
                .accessibilityLabel(status).accessibilityIdentifier("auth.status")
        }
    }

    private func select(_ next: Step) {
        focus = nil
        problemField = nil
        step = next
        password = ""
        status = ""
    }

    private func submit() async {
        guard !busy else { return }
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        problemField = nil
        status = ""
        guard address.contains("@") else { problemField = 0; status = "Введите email."; return }
        busy = true
        focus = nil
        defer { busy = false; password = "" }
        let next = store.pendingInvite.map { "/join/" + $0 } ?? "/setup"
        do {
            switch step {
            case .signIn:
                guard !password.isEmpty else { problemField = 1; status = "Введите пароль."; return }
                try await store.signIn(email: address, password: password)
            case .register:
                guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                    problemField = 2; status = "Введите имя."; return
                }
                guard password.count >= 6, password.utf8.count <= 72 else {
                    problemField = 1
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
            #if TWO_MOCK
            status = "В демонстрации письма не отправляются."
            #endif
        } catch {
            if error as? Failure == .verification { select(.resend) }
            problemField = hasPassword ? 1 : 0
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
            Page(spacing: 20) {
                BrandHeader(title: "Ваш общий мир", subtitle: "Создайте пространство для двоих или примите приглашение.")
                VStack(alignment: .leading, spacing: 16) {
                    FieldLabel(title: "Название пространства") {
                        TextField("Например, Наш дом", text: $name).accessibilityIdentifier("setup.name")
                    }
                    Button("Создать пространство") { join(false) }.buttonStyle(ForestButton())
                        .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("setup.create")
                }.card()
                VStack(alignment: .leading, spacing: 12) {
                    if store.pendingInvite == nil {
                        FieldLabel(title: "Код от партнёра") {
                            TextField("Код приглашения", text: $code).textInputAutocapitalization(.characters)
                                .autocorrectionDisabled().accessibilityIdentifier("setup.code")
                        }
                    } else { Label("У вас есть приглашение", systemImage: "envelope.open") }
                    Button("Принять приглашение") { join(true) }.buttonStyle(SoftButton())
                        .disabled(code.isEmpty && store.pendingInvite == nil).accessibilityIdentifier("setup.join")
                }.card()
                Button("Выйти из аккаунта") { Task { await store.perform { try await store.logout() } } }.buttonStyle(TextAction())
                Button("Запросить удаление аккаунта", role: .destructive) { deletion = true }.frame(minHeight: 44)
            }.disabled(store.busy).overlay { if store.busy { ProgressView() } }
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
