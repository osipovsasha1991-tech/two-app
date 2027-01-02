import SwiftUI

struct SignIn: View {
    enum Step: String {
        case email = "Введите email"
        case signIn = "С возвращением"
        case register = "Создать аккаунт"
        case recover = "Восстановить пароль"
        case resend = "Подтвердить почту"
    }

    @Environment(Store.self) private var store
    @State private var email = ""
    @State private var name = ""
    @State private var password = ""
    #if TWO_LIVE_BETA
    @State private var step: Step = .email
    @Environment(\.scenePhase) private var phase
    @State private var pendingRegistration: (address: String, secret: String, until: Date)?
    @State private var leftForMail = false
    #else
    @State private var step: Step = .signIn
    #endif
    @State private var status = ""
    @State private var busy = false
    @FocusState private var focus: Int?
    #if TWO_STAGING
    @State private var stageLink = ""
    #endif

    var body: some View {
        NavigationStack {
            Page(spacing: 20) {
                BrandHeader(title: step == .signIn && !emailFirst ? "Всё важное.\nВместе." : step.rawValue,
                            subtitle: introduction)
                    .padding(.top, focus == nil && step == .signIn ? 38 : 8)
                    .padding(.bottom, focus == nil && step == .signIn ? 10 : 0)
                VStack(alignment: .leading, spacing: 16) {
                    if emailFirst && step != .email {
                        Text(email).font(.headline).textSelection(.enabled).privacySensitive()
                    } else {
                    FieldLabel(title: "Электронная почта") {
                        TextField("Адрес почты", text: $email)
                            .keyboardType(.emailAddress).textContentType(.username)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().focused($focus, equals: 0)
                            .submitLabel(hasPassword ? .next : .send)
                            .accessibilityIdentifier("auth.email")
                    }
                    }
                    if problemField == 0 { feedback }
                    if step == .register && !emailFirst {
                        FieldLabel(title: "Как вас зовут") {
                            TextField("Имя", text: $name).textContentType(.givenName)
                                .focused($focus, equals: 2).submitLabel(.next).accessibilityIdentifier("auth.name")
                        }
                        if problemField == 2 { feedback }
                    }
                    if hasPassword {
                        FieldLabel(title: step == .register ? "Придумайте пароль" : "Пароль") {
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
                        else if step == .email { Text("Продолжить") }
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
                if emailFirst {
                    if step != .email {
                        Button("Изменить email") { select(.email); focus = 0 }
                            .buttonStyle(SoftButton()).accessibilityIdentifier("auth.changeEmail")
                    }
                    if step == .recover || step == .resend {
                        Button("Вернуться ко входу") { select(.signIn) }.buttonStyle(TextAction())
                    }
                } else {
                Button(step == .signIn ? "Создать аккаунт" : "Вернуться ко входу") {
                    select(step == .signIn ? .register : .signIn)
                }.buttonStyle(SoftButton()).accessibilityIdentifier("auth.mode")
                }
                NavigationLink("Конфиденциальность") { PrivacyPage() }
                    .buttonStyle(TextAction()).frame(maxWidth: .infinity)
                #if TWO_STAGING
                if step == .signIn, store.stageApproved {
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
            #if TWO_LIVE_BETA
            .task(id: pendingRegistration?.until) {
                guard let deadline = pendingRegistration?.until else { return }
                try? await Task.sleep(for: .seconds(300))
                if !Task.isCancelled, pendingRegistration?.until == deadline { pendingRegistration = nil }
            }
            .onDisappear { pendingRegistration = nil }
            .onChange(of: phase) { _, value in
                guard let pending = pendingRegistration else { return }
                if value == .background { leftForMail = true }
                guard value == .active, leftForMail else { return }
                pendingRegistration = nil
                guard !busy, pending.until > Date(), step == .signIn, password.isEmpty,
                      email == pending.address, store.access == .signedOut else { return }
                Task {
                    guard step == .signIn, email == pending.address, store.access == .signedOut else { return }
                    await submit(confirmation: pending.secret)
                }
            }
            #endif
            .onSubmit {
                if focus == 0 && step == .register { focus = 2 }
                else if (focus == 0 || focus == 2) && hasPassword { focus = 1 }
                else { Task { await submit() } }
            }
        }
    }

    @State private var problemField: Int?
    private var emailFirst: Bool {
        #if TWO_LIVE_BETA
        return true
        #else
        return false
        #endif
    }
    private var hasPassword: Bool { step == .register || step == .signIn }
    private var introduction: String {
        switch step {
        case .email: return store.pendingInvite == nil ? "Войдите или создайте аккаунт TWO." : "Войдите, чтобы принять приглашение."
        #if TWO_LIVE_BETA
        case .signIn: return "Войдите с аккаунтом only-two.ru. Изменения будут видны и в веб-версии."
        case .register: return "Аккаунт общий с only-two.ru. Подтвердите адрес в браузере и вернитесь сюда, чтобы войти."
        #else
        case .signIn: return store.pendingInvite == nil ? "Ваши планы, фотографии и памятные даты в одном пространстве для двоих." : "Войдите, чтобы принять приглашение."
        #if TWO_STAGING
        case .register: return "Подтвердите почту по ссылке из письма. Затем вернитесь в TWO и войдите с паролем."
        #else
        case .register: return "Сначала создайте личный аккаунт. Затем пригласите партнёра или введите его код."
        #endif
        #endif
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
        #if TWO_LIVE_BETA
        pendingRegistration = nil
        #endif
        step = next
        password = ""
        status = ""
    }

    private func submit(confirmation: String? = nil) async {
        guard !busy else { return }
        #if TWO_LIVE_BETA
        pendingRegistration = nil
        #endif
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        problemField = nil
        status = ""
        guard AccountInput.validEmail(address) else {
            problemField = 0; status = "Введите email."; return
        }
        busy = true
        focus = nil
        defer { busy = false; password = "" }
        #if TWO_LIVE_BETA
        let next = "/setup"
        #elseif TWO_STAGING
        // Safari and the app have separate sessions. A partner's invitation
        // stays in memory in TWO and is accepted only from Setup, never by mail.
        let next = store.stageApproved ? (store.pendingInvite.map { "/join/" + $0 } ?? "/setup") : "/setup"
        #else
        let next = store.pendingInvite.map { "/join/" + $0 } ?? "/setup"
        #endif
        do {
            switch step {
            case .email:
                #if TWO_LIVE_BETA
                let route = try await store.client.emailStep(address)
                guard !Task.isCancelled, store.access == .signedOut else { return }
                switch route {
                case .login(let checked): email = checked; select(.signIn)
                case .signup(let checked): email = checked; select(.register)
                }
                focus = 1
                #else
                select(.signIn)
                #endif
            case .signIn:
                let credential = confirmation ?? password
                guard !credential.isEmpty else { problemField = 1; status = "Введите пароль."; return }
                try await store.signIn(email: address, password: credential)
            case .register:
                let displayName = name.trimmingCharacters(in: .whitespacesAndNewlines)
                guard emailFirst || (!displayName.isEmpty && displayName.utf16.count <= 60) else {
                    problemField = 2; status = "Введите имя длиной до 60 символов."; return
                }
                guard AccountInput.validPassword(password) else {
                    problemField = 1
                    status = "Пароль должен содержать от 6 символов до 72 байт."; return
                }
                #if TWO_STAGING
                if !store.stageApproved {
                    try await store.client.registerBeta(email: address, password: password, displayName: name)
                    select(.signIn)
                    status = "Проверьте почту. Подтвердите адрес в браузере и вернитесь сюда, чтобы войти. Если аккаунт уже есть, войдите с паролем."
                    return
                }
                #endif
                #if !TWO_LIVE_BETA
                let check = try await store.client.write(.check, body:["email":address], as:AccountCheck.self)
                if check.accountExists {
                    select(.signIn)
                    status = "Такой аккаунт уже есть. Войдите или восстановите пароль."
                    return
                }
                #endif
                #if TWO_LIVE_BETA
                let registrationSecret = password
                let body = Login(email: address, password: registrationSecret)
                #else
                let body = Registration(email: address, password: password,
                                        displayName: displayName, next: next)
                #endif
                let reply = try await store.client.write(.register, body: body, as: Acknowledged.self)
                #if TWO_LIVE_BETA
                guard reply.success == true else { throw Failure.invalid }
                #else
                _ = reply
                #endif
                select(.signIn)
                status = "Проверьте почту. Подтвердите адрес в браузере и вернитесь сюда, чтобы войти. Если аккаунт уже есть, войдите с паролем."
                #if TWO_LIVE_BETA
                leftForMail = false
                pendingRegistration = (address, registrationSecret, Date().addingTimeInterval(300))
                status = "Подтвердите email по ссылке из письма и вернитесь в TWO. В течение пяти минут вход продолжится автоматически."
                #endif
            case .recover, .resend:
                let body: Fields = ["email":.s(address),"next":.s(next)]
                let recovering = step == .recover
                _ = try await store.client.write(recovering ? .forgot : .resend, body: body, as: Acknowledged.self)
                select(.signIn)
                #if TWO_STAGING || TWO_LIVE_BETA
                status = recovering
                    ? "Если аккаунт существует, придёт письмо. Смените пароль по ссылке в браузере и вернитесь сюда, чтобы войти."
                    : "Если адрес ждёт подтверждения, придёт письмо. Подтвердите почту в браузере и вернитесь сюда, чтобы войти."
                #else
                status = "Если адрес подходит, на него придёт письмо."
                #endif
            }
            #if TWO_MOCK
            status = "В демонстрации письма не отправляются."
            #endif
        } catch {
            #if TWO_STAGING || TWO_LIVE_BETA
            if !store.stageApproved, error as? Failure == .verification {
                status = "Подтвердите адрес по ссылке из письма и войдите снова. Чтобы получить новое письмо, нажмите «Подтвердить почту»."
                return
            }
            #endif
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
            Editor(title: "Новый пароль", valid: AccountInput.validPassword(password), save: {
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
                FriendsButton().buttonStyle(TextAction())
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
                        #if TWO_STAGING || TWO_LIVE_BETA
                        FieldLabel(title: "Код или ссылка от партнёра") {
                            TextField("Вставьте приглашение", text: $code)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .privacySensitive().accessibilityIdentifier("setup.code")
                        }
                        #else
                        FieldLabel(title: "Код от партнёра") {
                            TextField("Код приглашения", text: $code).textInputAutocapitalization(.characters)
                                .autocorrectionDisabled().accessibilityIdentifier("setup.code")
                        }
                        #endif
                    } else {
                        Label("У вас есть приглашение", systemImage: "envelope.open")
                        #if TWO_STAGING || TWO_LIVE_BETA
                        Button("Ввести другое приглашение") { store.pendingInvite = nil }
                            .buttonStyle(TextAction())
                        #endif
                    }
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
                guard invited else {
                    try await store.createSpace(name: name)
                    return
                }
                #if TWO_STAGING || TWO_LIVE_BETA
                let input: Fields
                if let token = store.pendingInvite { input = ["token": .s(token)] }
                else { input = try Incoming.betaInvitation(code, environment: store.environment) }
                #else
                let input: Fields = store.pendingInvite.map { ["token":.s($0)] } ?? ["code":.s(code)]
                #endif
                try await store.change(.join, .post, input)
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
