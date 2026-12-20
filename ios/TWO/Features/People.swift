import SwiftUI
import PhotosUI

private let visibilityOptions = [("private","Только мне"),("partner","Видно партнёру")]

struct People: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var nav
    @Environment(\.scenePhase) private var phase
    @State private var transition = ProfileTransition()
    @State private var edit: Profile?
    var body: some View {
        Loaded(fetch: { try await store.repository.get(.profile, as: ProfileReply.self) }) { reply in
            Page {
                HStack(spacing: 16) {
                    if let cover = store.membership.couple?.coverPhotoUrl {
                        Picture(path: cover).frame(width: 86, height: 96).clipShape(RoundedRectangle(cornerRadius: 22))
                    } else { PairMark(size: 36) }
                    VStack(alignment: .leading, spacing: 6) {
                        Kicker("Наше пространство")
                        Text(store.membership.couple?.name ?? store.membership.display).editorial(.title)
                    }
                }.padding(.vertical, 8)
                Kicker("Участники")
                VStack(alignment: .leading, spacing: 8) {
                ForEach(store.membership.members) { member in
                    let mine = member.id == store.userID
                    let path = mine ? reply.profile.avatarUrl : member.avatar_url
                    HStack(spacing: 16) {
                        if let path, !path.isEmpty {
                            Picture(path: path).frame(width: 56, height: 56).clipShape(Circle()).accessibilityHidden(true)
                        } else {
                            Text(String((mine ? reply.profile.displayName : member.display_name ?? "П").prefix(1)).uppercased())
                                .font(.system(.title2, design: .serif)).foregroundStyle(Ink.leaf)
                                .frame(width: 56, height: 56).background(Ink.wash, in: Circle()).accessibilityHidden(true)
                        }
                        VStack(alignment: .leading, spacing: 6) {
                            Text(mine ? reply.profile.displayName : member.display_name ?? "Партнёр").editorial(.title2)
                            if mine {
                                Text([reply.profile.city, Dates.label(reply.profile.birthday)].compactMap { $0 }
                                    .filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline)
                                Button("Изменить профиль") {
                                    guard transition.begin() else { return }
                                    nav.trace(.beginEdit)
                                    edit = reply.profile
                                }.buttonStyle(TextAction()).accessibilityIdentifier("profile.edit")
                            } else { Text(member.role == "owner" ? "Партнёр · Владелец" : "Партнёр").font(.subheadline).foregroundStyle(Ink.detail) }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    if mine {
                        DisclosureGroup("Фото профиля") {
                            UploadButton(target: .avatar)
                            if reply.profile.avatarUrl != nil { DeleteButton(title: "Удалить аватар") { try await store.change(.avatar,.delete) } }
                        }
                    }
                    if member.id != store.membership.members.last?.id { Divider() }
                }
                }.card()
                VStack(alignment: .leading, spacing: 8) {
                    link(.preferences, "heart.text.square", "Предпочтения").accessibilityIdentifier("profile.preferences")
                    Divider()
                    link(.wishes, "gift", "Желания и сюрпризы").accessibilityIdentifier("profile.wishes")
                    Divider()
                    #if TWO_LIVE_BETA
                    NavigationLink { WebWorkspace(vehicles:true) } label: {
                        Row(icon:"car",title:"Автомобили",detail:"Документы, страховка и обслуживание")
                    }.disabled(store.offline)
                    Divider()
                    #endif
                    link(.dates, "calendar.badge.clock", "Памятные даты").accessibilityIdentifier("profile.dates")
                    Divider()
                    link(.pair, "person.2", "Наше пространство").accessibilityIdentifier("profile.pair")
                    Divider()
                    link(.settings, "gearshape", "Настройки").accessibilityIdentifier("profile.settings")
                }.card()
                Loaded(fetch:{ try await store.repository.home() }) { result in
                    TimelineView(.everyMinute) { tick in
                        if let days = result.value.count(at:tick.date) {
                            VStack(alignment:.leading,spacing:6) {
                                Text("\(days) \(CivilDay.noun(days))" + (result.value.daysFromRelationshipStart == true ? " вместе" : " в TWO")).editorial(.title2)
                                if result.value.daysFromRelationshipStart == true, let since = result.value.accountDays(at:tick.date) {
                                    Text("\(since) \(CivilDay.noun(since)) в TWO").font(.footnote)
                                }
                                if let moment = result.value.nextEvents?.first(where:{ $0.category == "relationship" }) {
                                    Button {
                                        nav.go(moment.calendarRoute)
                                    } label: {
                                        Row(icon:"calendar",title:moment.title,detail:moment.label(at:tick.date)).minimumTapTarget()
                                    }
                                }
                            }.card()
                        }
                    }
                }
            }
        }.navigationTitle("Профиль")
        .onAppear { ready() }
        .onChange(of: nav.selected) { _,_ in transition.invalidateIntent(); ready() }
        .onChange(of: phase) { _,new in
            if new != .active { transition.invalidateIntent() }
            else { ready() }
        }
        .sheet(item: $edit, onDismiss: {
            nav.trace(.didDismiss)
            let pending = transition.dismissed()
            ready()
            open(pending)
        }) { ProfileEditor(profile: $0) }
    }

    private func ready() {
        if store.access == .ready, nav.selected == .profile, phase == .active,
           !transition.presenting, nav.paths[.profile, default: []].isEmpty {
            nav.trace(.rootReady)
        }
    }

    private func open(_ target: Destination?) {
        guard let target, phase == .active, store.access == .ready, nav.selected == .profile,
              nav.paths[.profile, default: []].isEmpty else { return }
        nav.push(target)
    }

    private func link(_ destination: Destination, _ icon: String, _ title: String) -> some View {
        Button { nav.trace(.action); open(transition.select(destination)) } label: {
            HStack { Row(icon: icon, title: title); Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Ink.detail).accessibilityHidden(true) }
                .frame(maxWidth: .infinity, minHeight: 48).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}

private struct UploadButton: View {
    let target: MediaTarget
    @State private var selected: PhotosPickerItem?
    @State private var problem: String?
    @Environment(Store.self) private var store
    var body: some View {
        PhotosPicker(selection: $selected, matching: .images, preferredItemEncoding: .current) {
            Label("Выбрать фото", systemImage: "photo")
        }.disabled(store.busy || store.offline)
        .onChange(of: selected) { _, item in
            guard let item else { return }
            Task {
                defer { selected = nil }
                do {
                    problem = nil
                    guard let data = try await item.loadTransferable(type: Data.self) else { throw Failure.invalid }
                    try await store.mutation { try await store.client.image(MediaFile.photo(data), target: target) }
                } catch { problem = Failure.message(error) }
            }
        }
        if let problem { Text(problem).foregroundStyle(.red) }
    }
}

private struct ProfileEditor: View {
    let profile: Profile
    @State private var fields: Fields
    @Environment(Store.self) private var store
    init(profile: Profile) {
        self.profile = profile
        _fields = State(initialValue: ["displayName":.s(profile.displayName),"city":.s(profile.city ?? ""),
            "gender":.s(profile.gender ?? ""), "birthday":.optional(profile.birthday),
            "birthdayVisibility":.s(profile.birthdayVisibility ?? "private")])
    }
    var body: some View {
        let f = FieldsForm(data: $fields)
        Editor(title: "Мой профиль", traceProfile: true, save: {
            try await store.saveProfile(fields)
        }) {

            f.text("displayName","Имя")
            f.text("city","Город")
            f.choice("gender","Пол",[("","Не выбран"),("woman","Женский"),("man","Мужской"),("non_binary","Небинарный"),("unspecified","Не указывать")])
            f.date("birthday","День рождения")
            f.choice("birthdayVisibility","Кто видит дату",visibilityOptions)
        }
    }
}

struct SafetyTarget: Identifiable {
    let kind: String
    let id: String
}

struct ReportSheet: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let target: SafetyTarget
    @State private var reason = "abuse"
    @State private var sent = false
    @State private var issue: String?
    @State private var submitting = false

    var body: some View {
        NavigationStack {
            Form {
                if sent {
                    Section {
                        Label("Жалоба принята", systemImage: "checkmark.circle")
                        Text("Поддержка проверит обращение. Если вы хотите прекратить общение, заблокируйте партнёра в меню чата или в разделе «Наше пространство».")
                    }
                } else {
                    Picker("Причина", selection: $reason) {
                        Text("Оскорбления или угрозы").tag("abuse")
                        Text("Нежелательные материалы").tag("explicit")
                        Text("Спам или мошенничество").tag("spam")
                        Text("Нарушение приватности").tag("privacy")
                        Text("Другая причина").tag("other")
                    }.pickerStyle(.inline)
                    Section {
                        Button("Отправить жалобу") {
                            submitting = true
                            Task {
                                defer { submitting = false }
                                do {
                                    let body: Fields = ["kind":.s(target.kind), "id":.s(target.id), "reason":.s(reason)]
                                    let result = try await store.client.write(.report, body: body, as: Acknowledged.self)
                                    guard result.success == true else { throw Failure.invalid }
                                    sent = true
                                } catch { issue = Failure.message(error) }
                            }
                        }.disabled(submitting || store.offline)
                        if let issue { Text(issue).foregroundStyle(Ink.danger) }
                    } footer: {
                        Text("Передадим поддержке причину и идентификатор материала. Партнёр не получит уведомление о жалобе.")
                    }
                }
            }
            .navigationTitle(sent ? "Готово" : "Пожаловаться")
            .toolbar { Button(sent ? "Закрыть" : "Отмена") { dismiss() }.disabled(submitting) }
        }.interactiveDismissDisabled(submitting)
    }
}

struct BlockConfirmation: ViewModifier {
    @Environment(Store.self) private var store
    @Binding var partner: Member?
    func body(content: Content) -> some View {
        content.alert("Заблокировать партнёра?", isPresented: Binding(
            get: { partner != nil }, set: { if !$0 { partner = nil } }
        ), presenting: partner) { person in
            Button("Отмена", role: .cancel) {}
            Button("Заблокировать", role: .destructive) {
                Task { await store.perform { try await store.leave(blocking: person.id) } }
            }
        } message: { _ in
            Text("Вы выйдете из пары. Общие записи останутся у партнёра. Переписка перейдёт в архив. Этот аккаунт больше не сможет писать вам или создать с вами новую пару. Отменить блокировку в приложении нельзя.")
        }
    }
}

struct PairScreen: View {
    @State private var blocking: Member?
    @Environment(Store.self) private var store
    @State private var name = ""
    @State private var confirm = false

    var body: some View {
        let solo = store.membership.solo
        Page {
            Kicker("Участники")
            VStack(spacing: 8) {
            ForEach(store.membership.members) { member in
                Row(icon: "person", title: member.display_name ?? "Профиль", detail: member.role == "owner" ? "Владелец" : "Участник")
            }
            }.card()
            if store.membership.couple != nil {
                VStack(alignment: .leading, spacing: 12) {
                FieldLabel(title: "Название пространства") {
                    TextField("Название пространства", text: $name).accessibilityIdentifier("pair.name")
                }
                Button("Сохранить название") {
                    Task { await store.perform {
                        try await store.change(.mine,.patch,["name":.s(name)])
                        await store.restore()
                    } }
                }.buttonStyle(SoftButton()).disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || name.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > 60 || store.offline || store.busy)
                if name.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > 60 {
                    Text("Сократите название до 60 символов.").font(.footnote)
                }
                if store.membership.owner {
                    NavigationLink(value: Destination.gallery("")) {
                    Row(icon: "photo", title: "Общая фотография", detail: "Откройте общий снимок и выберите «Обложка пары» в меню.")
                }
                }
                }.multilineTextAlignment(.leading).card()
                if store.membership.owner && solo {
                    Kicker("Приглашение")
                    Loaded(fetch: { try await store.invitationStatus() }) { active in
                        VStack(alignment: .leading, spacing: 14) {
                            if active.active {
                                Text("Есть активное приглашение. " + Dates.label(active.expiresAt, time: true))
                                if let invitation = store.outgoingInvitation {
                                    Text(invitation.code).font(.title2.monospaced()).textSelection(.enabled).privacySensitive()
                                    #if TWO_STAGING || TWO_MOCK
                                    // The simulator fixture and the protected PWA have no public share link.
                                    ShareLink(item: invitation.code) {
                                        Label("Поделиться кодом", systemImage: "square.and.arrow.up")
                                    }
                                    #else
                                    if let url = safeURL(invitation.link), url.scheme == "https", url.host == store.environment.host,
                                       case .join = Incoming.parse(url, environment: store.environment) {
                                        ShareLink(item: url) { Label("Пригласить партнёра", systemImage: "square.and.arrow.up") }
                                    }
                                    #endif
                                } else {
                                    Text("Код не сохранён на устройстве. Чтобы получить новый код и ссылку, отзовите приглашение и создайте новое. Старая ссылка перестанет работать.")
                                        .font(.subheadline).foregroundStyle(Ink.detail)
                                }
                                DeleteButton(title: "Отозвать приглашение") {
                                    try await store.change(.invite,.delete)
                                }
                            } else {
                                Button("Создать приглашение") {
                                    Task { await store.perform { try await store.createInvitation() } }
                                }.buttonStyle(ForestButton())
                            }
                        }.card()
                    }
                }
            }
            NavigationLink(value: Destination.dates) { Row(icon: "calendar", title: "Дата начала отношений").card() }
            if let partner = store.safetyPartner {
                Button("Заблокировать партнёра", role: .destructive) { blocking = partner }
                    .frame(minHeight: 44).foregroundStyle(Ink.danger).disabled(store.offline || store.busy)
            }
            #if !TWO_LIVE_BETA
            if store.environment != .staging || store.stageApproved {
                Kicker("Управление доступом")
                VStack(alignment: .leading, spacing: 8) {
                    Text(solo ? "Удаление затронет все данные пространства." : "После выхода общие данные останутся у партнёра.")
                        .font(.subheadline).foregroundStyle(Ink.detail)
                    Button(solo ? "Удалить пространство" : "Покинуть пространство", role: .destructive) { confirm = true }
                        .frame(minHeight: 44).foregroundStyle(Ink.danger).disabled(store.offline)
                }.card()
            }
            #endif
        }
        .onAppear { name = store.membership.couple?.name ?? "" }
        .navigationTitle("Пространство")
        .modifier(BlockConfirmation(partner: $blocking))
        .alert(solo ? "Удалить все данные пространства?" : "Выйти из пары?", isPresented: $confirm) {
            Button("Отмена", role: .cancel) {}
            Button(solo ? "Удалить навсегда" : "Выйти", role: .destructive) {
                Task { await store.perform { try await store.leave() } }
            }
        } message: {
            Text(solo ? "Вы единственный участник. Данные этого пространства будут потеряны." :
                    "Вы потеряете доступ к общим данным. У партнёра останется пространство.")
        }
    }
}

struct Preferences: View {
    @Environment(Store.self) private var store
    @State private var edit: Preference?
    @State private var add = false
    @State private var gender: String?
    @State private var partner = false
    @State private var topic = ""
    var body: some View {
        Loaded(fetch: { try await store.repository.get(.preferences,as:PreferencesReply.self) }) { data in
            Page {
                Picker("Анкета", selection:$partner) {
                    Text("Мои ответы").tag(false)
                    Text("От партнёра").tag(true)
                }.pickerStyle(.segmented).accessibilityIdentifier("preferences.owner")
                let visible = data.preferences.filter { partner ? !$0.isMine && $0.visibility == "partner" : $0.isMine }
                if !partner {
                    Text("Что делает вас счастливее?").editorial(.title2)
                    Text("Решайте, какие ответы оставить себе и чем поделиться.").foregroundStyle(Ink.detail)
                    ForEach(Questionnaire.groups.indices, id:\.self) { i in
                        let group = Questionnaire.groups[i]
                        DisclosureGroup(group.0) {
                            ForEach(group.1.filter { $0 != "flowers" || gender == "woman" }, id:\.self) { key in
                                Button {
                                    topic = key
                                    add = true
                                } label: {
                                    Row(icon: "plus.circle", title: Questionnaire.questions[key] ?? key)
                                }.disabled(store.offline).accessibilityIdentifier("question." + key)
                            }
                        }.card()
                    }
                    Button("Своя тема") { topic = "custom"; add = true }
                        .buttonStyle(SoftButton()).disabled(store.offline).accessibilityIdentifier("preferences.custom")
                }
                if visible.isEmpty && partner {
                    EmptyPanel(icon: "heart", title: "Здесь появятся ответы", message: "Только те, которыми с вами поделятся.", button: "Моя анкета") { partner = false }
                }
                if !visible.isEmpty { Kicker(partner ? "Открыто для вас" : "Ваши ответы") }
                ForEach(visible) { item in
                    VStack(alignment: .leading, spacing: 12) {
                        Row(icon: item.visibility == "private" ? "lock" : "heart", title: item.categoryLabel, detail: item.answer)
                        if item.isMine {
                            PrivacyBadge(personal: item.visibility == "private")
                            HStack {
                                Button("Изменить") { edit = item }.buttonStyle(TextAction())
                                Spacer()
                                DeleteButton(title: "Удалить") { try await store.remove(.preferences,id:item.id) }
                            }
                        }
                    }.card()
                }
            }
        }.navigationTitle("Предпочтения")
        .task {
            do { gender = try await store.repository.get(.profile,as:ProfileReply.self).profile.gender }
            catch { await store.handle(error) }
        }
        .sheet(isPresented: $add) { PreferenceEditor(item: nil, topic: topic) }
        .sheet(item: $edit) { PreferenceEditor(item: $0) }
    }
}

private struct PreferenceEditor: View {
    let item: Preference?
    @State private var fields: Fields
    @Environment(Store.self) private var store
    init(item: Preference?, topic: String = "custom") {
        self.item = item
        _fields = State(initialValue: ["id":.optional(item?.id), "categoryLabel":.s(item?.categoryLabel ?? Questionnaire.questions[topic] ?? ""),
            "categoryKey":.s(item?.categoryKey ?? topic),"answer":.s(item?.answer ?? ""),
            "visibility":.s(item?.visibility ?? "private")])
    }
    var body: some View {
        let f = FieldsForm(data: $fields)
        let label = fields["categoryLabel"]?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let answer = fields["answer"]?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        Editor(title: "Предпочтения", valid: (1...100).contains(label.utf16.count) && (1...1000).contains(answer.utf16.count), save: {
            var body = fields
            if item == nil && body["categoryKey"] == "custom" { body["categoryKey"] = .s(Questionnaire.customKey(label)) }
            try await store.change(.preferences,item == nil ? .post : .patch,body)
        }) {
            if item == nil && fields["categoryKey"] == "custom" {
                f.text("categoryLabel","Название темы")
            } else { Text(label).editorial(.title3) }
            f.text("answer","Мой ответ")
            f.choice("visibility","Доступ",visibilityOptions)
            if answer.utf16.count > 1000 || label.utf16.count > 100 { Issue(message:"Сократите тему до 100 знаков, а ответ до 1000.") }
        }
    }
}

struct Wishes: View {
    let focus: String?
    @State private var filters = WishFilter()
    @State private var focused: String?
    init(focus: String? = nil) {
        self.focus = focus
        _focused = State(initialValue:focus)
        _mine = State(initialValue:focus == nil)
    }
    @Environment(Store.self) private var store
    @State private var edit: Wish?
    @State private var add = false
    @State private var mine = true
    var body: some View {
        Loaded(fetch: {
            let wishes = try await store.repository.get(.wishes,as:Wishlist.self)
            let planned = try await store.repository.get(.surprises,as:Surprises.self)
            return (wishes, planned)
        }) { response in
            Page {
                Picker("Список",selection:$mine) {
                    Text("Мои").tag(true)
                    Text("Партнёра").tag(false)
                }.pickerStyle(.segmented)
                .onChange(of: mine) { _,_ in filters = WishFilter(); focused = nil }
                let allowed = response.0.items.filter { $0.isMine == mine && (mine || $0.visibility == "partner") }
                if allowed.count > 1 {
                    DisclosureGroup("Фильтры и порядок") {
                        TextField("Поиск по желаниям", text:$filters.query).textFieldStyle(.roundedBorder)
                        Picker("Статус",selection:$filters.status) {
                            Text("Все").tag(""); Text("Хочу").tag("want"); Text("Получено").tag("received"); Text("Архив").tag("archived")
                        }
                        Picker("Категория",selection:$filters.category) {
                            Text("Все").tag("")
                            ForEach(Set(allowed.map(\.category)).sorted(),id:\.self) { Text($0).tag($0) }
                        }
                        Picker("Приоритет",selection:$filters.priority) {
                            Text("Все").tag(0); Text("Очень хочу").tag(1); Text("Хочу").tag(2); Text("Было бы приятно").tag(3)
                        }
                        Toggle("Сначала новые",isOn:$filters.newest)
                    }.card()
                }
                let items = focused.map { id in response.0.items.filter { $0.id == id && $0.visibility == "partner" } } ?? filters.apply(allowed, mine:mine)
                if focused != nil || filters != WishFilter() {
                    if items.isEmpty { Text(focused == nil ? "Ничего не найдено" : "Желание недоступно или удалено") }
                    Button("Показать весь список") { filters = WishFilter(); focused = nil }.buttonStyle(SoftButton())
                }
                if items.isEmpty && focused == nil && filters == WishFilter() {
                    if mine {
                        EmptyPanel(icon: "gift", title: "Загадайте желание", message: "Добавьте идею подарка и решите, делиться ли ею с партнёром.", button: store.offline ? nil : "Добавить желание") { add = true }
                    } else {
                        EmptyPanel(icon: "gift", title: "Пока нет открытых желаний", message: "Здесь появятся идеи, которыми партнёр захочет поделиться.", button: "Мои желания") { mine = true }
                    }
                }
                ForEach(items) { item in wish(item, planned: item.isPlanned(response.1.plannedItemIds)) }
            }
        }.navigationTitle("Желания")
        .toolbar { Button("Добавить",systemImage:"plus") { add = true } }
        .sheet(isPresented: $add) { WishEditor(item: nil) }
        .sheet(item: $edit) { WishEditor(item: $0) }
    }

    private func wish(_ item: Wish, planned: Bool) -> some View {
        VStack(alignment: .leading,spacing: 12) {
            if item.visibility == "partner" { ChatShare(CardRef(.wish,item.id)) }
            if let path = item.imageUrl { Picture(path:path).frame(height: 190).clipShape(RoundedRectangle(cornerRadius: 16)) }
            Row(icon: item.visibility == "private" ? "lock" : "gift", title: item.title, detail: item.description ?? "")
            Text([item.category == "other" ? "Разное" : item.category, item.priority == 1 ? "Очень хочу" : item.priority == 2 ? "Хочу" : "Было бы приятно"].joined(separator:" · ")).font(.subheadline).foregroundStyle(Ink.detail)
            if let price = item.price, !price.text.isEmpty { Text(ExpenseBreakdown.display(price,currency:item.currency ?? "")) }
            if let url = safeURL(item.url) { Link("Открыть ссылку",destination:url) }
            if item.isMine {
                Text(item.status == "want" ? "Хочу" : item.status == "received" ? "Получено" : "В архиве").font(.caption)
                HStack {
                    Button("Изменить") { edit = item }
                    Spacer()
                    DeleteButton(title: "Удалить") { try await store.remove(.wishes,id:item.id) }
                }
            } else if item.canPlan {
                Button(planned ? "Отменить сюрприз" : "Запланировать сюрприз") {
                    Task { await store.perform {
                        if planned { try await store.change(.surprises,.delete,query:["itemId":item.id]) }
                        else { try await store.change(.surprises,.post,["itemId":.s(item.id)]) }
                    } }
                }
                .buttonStyle(SoftButton()).disabled(store.offline || store.busy).accessibilityIdentifier("wish.surprise")
                Text("Эта отметка видна только вам").font(.footnote).foregroundStyle(Ink.detail)
            }
        }.card()
    }
}

private struct WishEditor: View {
    @State private var selectedPhoto:PhotosPickerItem?
    @State private var createdID:String?
    let item: Wish?
    @State private var fields: Fields
    @Environment(Store.self) private var store
    init(item: Wish?) {
        self.item = item
        _fields = State(initialValue: ["id":.optional(item?.id),"title":.s(item?.title ?? ""),
            "description":.s(item?.description ?? ""),"url":.s(item?.url ?? ""),"category":.s(item?.category ?? "other"),
            "currency":.s(item?.currency ?? "RUB"),"price":.optional(item?.price?.text),
            "priority":.number(Double(item?.priority ?? 2)), "visibility":.s(item?.visibility ?? "private"),
            "status":.s(item?.status ?? "want")])
    }
    var body: some View {
        let f = FieldsForm(data: $fields)
        Editor(title: "Желание", save: {
            var data = fields
            data["price"] = .optional(fields["price"]?.text.replacingOccurrences(of: ",", with: "."))
            data["priority"] = .number(Double(fields["priority"]?.text ?? "") ?? 2)
            if let createdID { data["id"] = .s(createdID) }
            let create = item == nil && createdID == nil
            let session = store.sessionID
            let image:MediaFile?
            if let selectedPhoto {
                guard let bytes = try await selectedPhoto.loadTransferable(type:Data.self) else { throw Failure.invalid }
                image = try MediaFile.photo(bytes)
            } else { image = nil }
            guard store.sessionID == session else { throw CancellationError() }
            try await store.mutation {
                let saved = try await store.client.write(.wishes,create ? .post : .patch,body:data,as:SavedWish.self)
                guard session == store.sessionID else { throw CancellationError() }
                guard UUID(uuidString:saved.item.id) != nil,
                      create || saved.item.id == (createdID ?? item?.id) else { throw Failure.uncertain }
                createdID = saved.item.id
            }
            if let image, let createdID, session == store.sessionID {
                do { try await store.mutation { try await store.client.image(image,target:.wish(createdID)) } }
                catch Failure.uncertain { selectedPhoto = nil; throw Failure.uncertain }
                catch { throw Failure.input("Желание сохранено. Фото не загружено. Повторите сохранение или уберите фото.") }
            }
        }) {
            f.text("title","Название")
            f.text("description","Описание")
            f.text("url","Ссылка").keyboardType(.URL)
            f.text("category","Категория")
            f.text("price","Цена").keyboardType(.decimalPad)
            f.text("currency","Валюта")
            f.choice("priority","Важность",[("1","Очень хочу"),("2","Хочу"),("3","Было бы приятно")])
            f.choice("visibility","Доступ",visibilityOptions)
            if let item {
                f.choice("status","Статус",[("want","Хочу"),("received","Получено"),("archived","В архиве")])
                Section("Изображение обновляется сразу") {
                    UploadButton(target: .wish(item.id))
                    if item.imageUrl != nil {
                        DeleteButton(title: "Удалить изображение") {
                            try await store.change(.wishImage,.delete,query:["itemId":item.id])
                        }
                    }
                }
            } else {
                PhotosPicker(selection:$selectedPhoto,matching:.images,preferredItemEncoding:.current) {
                    Label(selectedPhoto == nil ? "Выбрать фото" : "Выбрать другое фото",systemImage:"photo")
                }
                if selectedPhoto != nil { Button("Убрать фото") { selectedPhoto = nil } }
            }
        }
    }
}

private struct DateSelection: Identifiable {
    let id = UUID()
    var date: Milestone?
    var child: Child?
    var isChild = false
}

struct Milestones: View {
    @Environment(Store.self) private var store
    @State private var selection: DateSelection?
    var body: some View {
        Loaded(fetch: { try await store.repository.get(.dates,as:MilestoneList.self) }) { response in
            Page {
                ForEach(response.dates) { item in
                    VStack(alignment:.leading) {
                        Button { selection = DateSelection(date:item) } label: {
                            Row(icon: item.sensitive ? "lock" : "heart",title:item.title,detail:Dates.label(item.eventDate))
                        }
                        DeleteButton(title:"Удалить дату") { try await store.remove(.dates,id:item.id,extra:["type":"date"]) }
                    }.card()
                }
                Button("Добавить дату") { selection = DateSelection() }.buttonStyle(ForestButton())
                Kicker("Дети")
                ForEach(response.children) { item in
                    VStack(alignment:.leading) {
                        Button { selection = DateSelection(child:item,isChild:true) } label: {
                            Row(icon:"birthday.cake",title:item.display_name ?? "День рождения",detail:Dates.label(item.birthday))
                        }
                        DeleteButton(title:"Удалить запись") { try await store.remove(.dates,id:item.id,extra:["type":"child"]) }
                    }.card()
                }
                Button("Добавить ребёнка") { selection = DateSelection(isChild:true) }
            }
        }.navigationTitle("Памятные даты")
        .sheet(item:$selection) { MilestoneEditor(selection:$0) }
    }
}

private struct MilestoneEditor: View {
    let selection: DateSelection
    @State private var fields: Fields
    @Environment(Store.self) private var store
    init(selection: DateSelection) {
        self.selection = selection
        let date = selection.date
        let child = selection.child
        _fields = State(initialValue: ["id":.optional(date?.id ?? child?.id),"action":selection.isChild ? "child" : "date",
            "kind":.s(date?.kind ?? "custom"), "date":.s(date?.eventDate ?? child?.birthday ?? Dates.day(Date())),
            "name":.s(child?.display_name ?? ""), "title":.s(date?.title ?? ""),
            "sensitive":.flag(date?.sensitive ?? false), "showOnHome":.flag(date?.showOnHome ?? false),
            "showInCalendar":.flag(date?.showInCalendar ?? child?.show_in_calendar ?? false)])
    }
    var body: some View {
        let f = FieldsForm(data:$fields)
        let creating = selection.date == nil && selection.child == nil
        Editor(title:"Дата",save:{
            try await store.change(.dates,creating ? .post : .patch,fields)
        }) {
            if selection.isChild { f.text("name","Имя") }
            else {
                if creating {
                    f.choice("kind","Событие",[("custom","Своё"),("relationship_start","Начало отношений"),("first_kiss","Первый поцелуй"),
                        ("first_sex","Первая близость"),("wedding","Свадьба")])
                    if fields["kind"] != "custom" { Text("Если такая дата уже есть, она будет заменена.").font(.caption) }
                }
                f.text("title","Название")
                f.check("sensitive","Скрыть из виджетов")
                f.check("showOnHome","На главной")
            }
            f.date("date",selection.isChild ? "День рождения" : "Дата события")
            f.check("showInCalendar","Показывать в календаре")
        }
    }
}

struct SettingsScreen: View {
    @Environment(Store.self) private var store
    @State private var password = false
    @State private var deletion = false
    @State private var widgets = WidgetSnapshot.enabled
    @State private var confirm = false
    @State private var forget = false

    var body: some View {
        Form {
            Section("Аккаунт") {
                Text(store.workspace?.user.email ?? "")
                Button("Сменить пароль") { password = true }.accessibilityIdentifier("settings.password")
                #if TWO_LIVE_BETA
                NavigationLink { VehicleList() } label: { Label("Автомобиль", systemImage: "car") }
                    .accessibilityIdentifier("settings.vehicles")
                #endif
                NavigationLink("Уведомления", value: Destination.inbox)
            }
            Section("На этом iPhone") {
                let info = Bundle.main.infoDictionary
                let version = info?["CFBundleShortVersionString"] as? String ?? "—"
                let build = info?["CFBundleVersion"] as? String ?? "—"
                LabeledContent("Версия приложения",value:"\(version) (\(build))").accessibilityIdentifier("settings.version")
                if store.environment != .mock {
                    Button(store.biometric ? "Отключить биометрию" : "Включить Face ID или Touch ID") {
                        Task { await store.perform { try await store.toggleProtection() } }
                    }
                    Toggle("Даты в виджетах",isOn:Binding(get:{ widgets },set:{ value in
                        if value { confirm = true }
                        else { Platform.disableWidgets(store); widgets = WidgetSnapshot.enabled }
                    }))
                } else {
                    #if TWO_MOCK
                    Text("Демо · Системная биометрия и виджеты недоступны.").font(.footnote).foregroundStyle(Ink.detail)
                    Button(store.offline ? "Подключить сеть" : "Отключить сеть") {
                        Task { await Platform.toggleNetwork(store) }
                    }.accessibilityIdentifier("mock.network")
                    #endif
                }
                NavigationLink("Конфиденциальность", value: Destination.privacy).accessibilityIdentifier("settings.privacy")
            }
            Section("Сеанс") {
            Button("Выйти из аккаунта", role:.destructive) { Task { await store.perform { try await store.logout() } } }
                .foregroundStyle(Ink.danger).accessibilityIdentifier("settings.logout")
            if store.offline {
                Button("Удалить вход с этого устройства", role:.destructive) { forget = true }
            }
            }
            Section("Управление данными") {
                Link("Политика конфиденциальности", destination: URL(string: "https://only-two.ru/privacy")!)
                Link("Помощь и поддержка", destination: URL(string: "https://only-two.ru/support")!)
                Button("Запросить удаление аккаунта",role:.destructive) { deletion = true }.foregroundStyle(Ink.danger).accessibilityIdentifier("settings.deletion")
            }
        }.paper().navigationTitle("Настройки")
        .sheet(isPresented:$password) { PasswordEditor() }
        .sheet(isPresented:$deletion) { DeletionForm() }
        .alert("Показывать даты в виджетах?",isPresented:$confirm) {
            Button("Отмена",role:.cancel) {}
            Button("Разрешить") {
                Task { await store.perform { try await Platform.enableWidgets(store); widgets = WidgetSnapshot.enabled } }
            }
        } message: { Text("Счётчик дней и даты общих событий могут увидеть другие люди на экране iPhone. Названия и личные даты не передаются.") }
        .alert("Удалить локальную сессию?",isPresented:$forget) {
            Button("Отмена",role:.cancel) {}
            Button("Удалить",role:.destructive) { Task { await store.forget() } }
        } message: { Text("Без подключения к серверу удалённая сессия может остаться активной.") }
    }
}

private struct PasswordEditor: View {
    @Environment(Store.self) private var store
    @State private var old = ""
    @State private var new = ""
    var body: some View {
        Editor(title:"Сменить пароль",valid:!old.isEmpty && !new.isEmpty, save:{
            try await store.change(.change,.post,["currentPassword":.s(old),"newPassword":.s(new)])
            old = ""; new = ""
        }) {
            SecureField("Текущий пароль",text:$old).textContentType(.password)
            SecureField("Новый пароль",text:$new).textContentType(.newPassword)
        }
    }
}

struct DeletionForm: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var password = ""
    @State private var confirmed = false
    var body: some View {
        Loaded(fetch: { try await store.repository.deletion() }) { terms in
            if terms.available, let days = terms.days, days > 0 {
                Editor(title:"Удаление аккаунта",action:"Отправить запрос",valid:confirmed && !password.isEmpty,save:{
                    let body: Fields = ["currentPassword":.s(password),"confirm":.flag(true),"days":.number(Double(days))]
                    try await store.mutation {
                        let receipt = try await store.client.write(.deletion,body:body,as:Receipt.self)
                        guard receipt.accepted && receipt.days == days else { throw Failure.invalid }
                        store.notice = "Запрос принят. Срок обработки в днях — \(receipt.days)."
                    }
                    password = ""
                }) {
                    Text("Удаление аккаунта необратимо. Срок обработки запроса в днях — \(days).")
                    Text("Удалим ваши личные данные, сообщения, фотографии и файлы, в том числе общие. У партнёра останутся его материалы и обезличенные совместные записи. Если вы последний участник, удалим всё пространство.")
                    SecureField("Текущий пароль",text:$password).textContentType(.password)
                    Toggle("Подтверждаю удаление аккаунта",isOn:$confirmed)
                }
            } else {
                VStack(alignment: .leading, spacing: 16) {
                    Image(systemName: "person.crop.circle.badge.exclamationmark").font(.largeTitle).foregroundStyle(Ink.leaf)
                    Text("Удаление аккаунта").editorial(.title2)
                    Text("Сервер пока не принимает запросы на удаление аккаунта. Ваши данные сохранены. Попробуйте позже.")
                        .font(.body).foregroundStyle(Ink.detail)
                    Button("Закрыть") { dismiss() }.buttonStyle(SoftButton())
                }.padding(24).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                    .background(Ink.paper.ignoresSafeArea()).presentationDetents([.medium, .large])
            }
        }
    }
}

struct PrivacyPage: View {
    var body: some View {
        Page {
            Text("Ваши данные в TWO").editorial(.title)
            Link("Политика конфиденциальности TWO", destination: URL(string: "https://only-two.ru/privacy")!)
            Link("Связаться с поддержкой", destination: URL(string: "https://only-two.ru/support")!)
            Text("Данные аккаунта, профиля и пространства хранятся на сервере TWO. Общие записи видит партнёр. Перед публикацией проверяйте выбранный доступ.")
            Text("Для входа приложение использует системную связку ключей. На устройстве временно сохраняются зашифрованные данные профиля, главной, календаря, переписки и медиа. Выход очищает локальную сессию и кеш.")
            Text("Доступ к камере нужен для съёмки. В фотоподборке вы сами выбираете файлы для передачи. Экспорт документов, передача адреса картам и сохранение события в календаре выполняются по вашему действию.")
            Text("Биометрическую проверку выполняет iOS. Виджеты получают только даты после вашего согласия. Эти функции можно отключить в настройках.")
        }.navigationTitle("Конфиденциальность").navigationBarTitleDisplayMode(.inline)
    }
}

#if TWO_LIVE_BETA
private struct VehicleRecord: Decodable, Identifiable {
    struct Plan: Decodable {
        let startDate, endDate, date: String?
        let cost: Decimal?
    }
    let id, make, model, scope: String
    let revision: Int
    let isOwner: Bool
    let osago, kasko, service: Plan?
    var title: String { make + " " + model }
    var expenses: [Decimal] { [osago?.cost, kasko?.cost, service?.cost].compactMap { $0 } }
}

struct VehicleList: View {
    var selectedID: String? = nil
    @State private var opened = false
    private struct Result: Decodable { let vehicles: [VehicleRecord] }
    @Environment(Store.self) private var store
    @State private var records: [VehicleRecord]?
    @State private var problem: String?
    @State private var editing: VehicleRecord?
    @State private var adding = false
    @State private var loadID = UUID()

    var body: some View {
        List {
            if let problem {
                Section {
                    Text(problem)
                    Button("Повторить") { Task { await load() } }
                }
            } else if records == nil { ProgressView() }
            if let records {
                ForEach(records) { car in
                    Section {
                        Label(car.title, systemImage: "car.fill").font(.headline)
                        Text(car.scope == "couple" ? "Видно партнёру" : "Только мне").font(.footnote)
                        plan("ОСАГО", car.osago)
                        plan("КАСКО", car.kasko)
                        plan("ТО", car.service)
                        if !car.expenses.isEmpty {
                            LabeledContent("План расходов", value: car.expenses.reduce(Decimal.zero,+).formatted(.currency(code:"RUB")))
                                .font(.headline)
                        }
                        Button("Изменить") { editing = car }
                    }
                }
                Section {
                    Button { adding = true } label: { Label("Добавить автомобиль",systemImage:"plus.circle") }
                        .disabled(store.offline)
                } footer: {
                    Text("Даты окончания полисов и ТО появятся в календаре. Напоминания в TWO приходят за неделю, за день и в саму дату. План расходов не создаёт платежей.")
                }
            }
        }
        .navigationTitle("Автомобиль")
        .task(id:store.revision) { await load() }
        .refreshable { await load() }
        .sheet(isPresented:$adding) { VehicleEditor(car:nil) }
        .sheet(item:$editing) { car in VehicleEditor(car:car) }
    }

    @ViewBuilder private func plan(_ label:String, _ plan:VehicleRecord.Plan?) -> some View {
        if let plan {
            VStack(alignment:.leading,spacing:4) {
                HStack {
                    Text(label)
                    Spacer()
                    if let price = plan.cost { Text(price.formatted(.currency(code:"RUB"))) }
                }
                let dates = [plan.startDate,plan.endDate,plan.date].compactMap { $0 }.map { Dates.label($0) }
                Text(dates.joined(separator:" — ")).font(.footnote).foregroundStyle(Ink.detail)
            }
        }
    }

    private func load() async {
        let id = UUID()
        loadID = id
        problem = nil
        do {
            let response = try await store.client.raw("/api/vehicles")
            let list = try JSONDecoder().decode(Result.self,from:response.data)
            guard !Task.isCancelled, loadID == id else { return }
            records = list.vehicles
            if !opened, let selectedID {
                opened = true
                editing = list.vehicles.first { $0.id == selectedID }
                if editing == nil { problem = "Этот автомобиль больше недоступен." }
            }
        } catch {
            guard !Task.isCancelled, loadID == id else { return }
            records = nil
            problem = Failure.message(error)
            await store.handle(error)
        }
    }
}

private struct VehiclePlanDraft {
    var enabled: Bool
    var start, end: Date
    var price: String

    init(_ plan:VehicleRecord.Plan?) {
        enabled = plan != nil
        start = Dates.parse(plan?.startDate) ?? Date()
        end = Dates.parse(plan?.date ?? plan?.endDate) ?? Date()
        price = plan?.cost.map { NSDecimalNumber(decimal:$0).stringValue.replacingOccurrences(of:".",with:",") } ?? ""
    }

    func value(policy:Bool) throws -> Value {
        guard enabled else { return .null }
        var result: Fields = ["cost":.null]
        if policy {
            guard Dates.day(start) <= Dates.day(end) else { throw Failure.input("Проверьте даты начала и окончания полиса.") }
            result["startDate"] = .s(Dates.day(start))
        }
        result[policy ? "endDate" : "date"] = .s(Dates.day(end))
        let number = price.filter { !$0.isWhitespace }.replacingOccurrences(of:",",with:".")
        if !number.isEmpty {
            guard number.range(of:#"^[0-9]{1,9}(\.[0-9]{1,2})?$"#,options:.regularExpression) != nil,
                  let amount = Double(number) else { throw Failure.input("Введите сумму в рублях с точностью до копейки.") }
            result["cost"] = .number(amount)
        }
        return .object(result)
    }
}

private struct VehicleEditor: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let car: VehicleRecord?
    @State private var make: String
    @State private var model: String
    @State private var shared: Bool
    @State private var osago: VehiclePlanDraft
    @State private var kasko: VehiclePlanDraft
    @State private var service: VehiclePlanDraft
    @State private var requestID = UUID().uuidString.lowercased()
    @State private var confirm = false
    @State private var problem: String?
    @State private var saving = false
    @FocusState private var choosingMake:Bool
    // Canonical makes and Russian aliases from the web car catalogue.
    private static let makes = """
212
Автокам
Амберавто
Атом
ГАЗ|gaz
Ё-мобиль
ЗАЗ
ЗИЛ
ЗиС
Иж
Канонир
Комбат
ЛуАЗ
Москвич
Руссо-Балт
СМЗ
Спортивные авто и реплики
Старт
ТагАЗ
УАЗ|uaz
Яндекс Ровер
Abarth
AC
Acura
Adam
Adler
Aeolus
Aero
Aion
Aistaland
Aito
Aiways
Aixam
Alfa Romeo
Allard
Alpina
Alpine
Alvis
AM General
Ambertruck
AMC
Amilcar
Apal
Arcfox
Ariel
Aro
Ascari
Asia
Aston Martin
Auburn
Audi|ауди
Aurus
Austin
Austin Healey
Austro-Daimler
Auto Union
Autobianchi
Autozam
Avatr
Avia
BAIC
Bajaj
Baltijas Dzips
Bandini
Baojun
Batmobile
BAW
Bedford
Beijing
Belgee
Bentley
Benz
Bertone
Bestune
Bilenkin
Bio Auto
Bitter
Bizzarrini
Blaval
BMW|бмв
Bond
Borgward
Brabus
Brilliance
Bristol
Bufori
Bugatti
Buick
BYD
Byvin
Cadillac
Callaway
Carbodies
Casalini
Caterham
Cevo
Chana
Changan
Changfeng
Changhe
Chery|чери
Chevrolet
Chrysler
Ciimo (Dongfeng-Honda)
Citroen
Cizeta
Coda
Coggiola
Cord
Cowin
Cupra
Czinger
Dacia
Dadi
Daewoo
DAF
Daihatsu
Daimler
Dallara
Datsun
Dayun
De Tomaso
Deco Rides
Deepal
Delage
Delahaye
DeLorean
Denza
Derways
DeSoto
DKW
Dodge
Dongfeng
Doninvest
Donkervoort
DR
DS
DW Hower
E-Car
Eagle
Eagle Cars
Edsel
Elfin
Enovate (Enoreve)
Eonyx
Epicland
Esteo
Everus
Evolute
Excalibur
Exeed
Facel Vega
FAW
Fengon
Ferrari
Fiat
Fisker
Flanker
Ford|форд
Forthing
Foton
Franklin
Freelander
FSO
FSR
Fuldamobil
Fuqi
GAC
GAC Trumpchi
Geely|джили
Genesis
Geo
Ginetta
Glas
GMA
GMC
Goggomobil
Goliath
Gonow
Gordon
GP
Great Wall
Gumpert
Hafei
Haima
Hanomag
Hanteng
Haval|хавал|хавейл
Hawtai
Hedmos
Heinkel
Hengtian
Hennessey
Hillman
Hindustan
Hino
HiPhi
Hispano-Suiza
Holden
Honda|хонда
Hongqi
Horch
Hozon
HSV
Huaihai (Hoann)
HuangHai
Huansu
Huazi
Hudson
Humber
Hummer
Hycan
Hyperion
Hyundai|хендай|хёндай|хендэ|хенде|хундай
iCar
iCaur
IKCO
IM Motors (Zhiji)
Ineos
Infiniti
Innocenti
International Harvester
Invicta
Iran Khodro
Isdera
Iso
Isotta Fraschini
Isuzu
Iveco
JAC
Jaecoo
Jaguar
Jeep
Jeland
Jensen
JETOUR|джетур
Jetta
Jiangnan
Jidu
Jinbei
JMC
JMEV
Jonway
Kaiser
Kaiyi
Karma
Kawei
KGM
Kia|киа
Knewstar
Koenigsegg
KTM AG
KYC
Lada (ВАЗ)|лада|ваз|lada|ваз (лада)
Lagonda
Lamborghini
Lanchester
Lancia
Land Rover
Landwind
Laurin & Klement
Leapmotor
Letin
LEVC
Lexus|лексус
Li Auto (Lixiang)|лисян|li auto|lixiang
Liebao Motor
Lifan
Ligier
Lincoln
Lingxi
Livan
Lloyd
Logem
Lorraine-Dietrich
Lotus
LTI
Lucid
Luxeed
Luxgen
Lynk & Co
M-Hero
Maextro
Mahindra
Maple
Marcos
Marlin
Marussia
Maruti
Maserati
Matra
Maxus
Maybach
Mazda|мазда
McLaren
Mega
Mercedes-Benz|мерседес|mercedes|мерседес-бенц
Mercury
Merkur
Messerschmitt
Metrocab
MG
Mia
Micro
Microcar
Minelli
Mini
Mitsubishi|мицубиси
Mitsuoka
Mobilize
Monteverdi
Morgan
Morris
Nash
Neta
Nevo
Nio
Nissan|ниссан
Noble
Nordcross
NSU
Oldsmobile
Oltcit
Omoda|омода
Opel
Ora
Orange
Osca
Oshan
Oting
Overland
Packard
Pagani
Panhard
Panoz
Panther
Perodua
Peterbilt
Peugeot
PGO
Piaggio
Pierce-Arrow
Plymouth
Polar Stone (Jishi)
Polestar
Pontiac
Porsche
Praga
Premier
Proton
Puch
Puma
Punk
Qiantu
Qingling
Qoros
Qvale
Radar
Radford
Radical
Ram
Rambler
Ravon
Rayton Fissore
Refine
Reliant
Renaissance
Renault|рено
Renault Samsung
Rezvani
Riley
Rimac
Rinspeed
Rising Auto
Rivian
Roewe
Rolls-Royce
Ronart
Rossa
Rover
Rox
Ruf
Saab
SAIC
Saipa
Saleen
Samsung
Sandstorm
Santana
Saturn
Sbarro
Scion
Scout
Sears
SEAT
Senat
Senova
Seres
Shanghai Maple
Shay Motors
Shelby
ShuangHuan
Simca
Singer
SKM
Skoda|шкода
Skywell
Skyworth
Smart
Solaris
Sollers
Songsan
Soueast
Spectre
Sportequipe
Spyker
SsangYong
Standard
Stelato
Steyr
Stoewer
Studebaker
Stutz
Subaru
Sunbeam
Sunbeam-Talbot
Suzuki
SWM
Talbot
Talbot-Lago
Tank
Tata
Tatra
Tazzari
Tenet
Tenet Plus
Tesla
Thairung
Think
Tianma
Tianye
Tofas
Toyota|тойота
Trabant
Tramontana
Triumph
Trumpchi
TVR
Ultima
UMO
Vauxhall
Vector
Venturi
Venucia
VGV
VinFast
Voisin
Volga
Volkswagen|фольксваген|vw
Volvo
Vortex
Votour
Voyah
VUHL
W Motors
Walter
Wanderer
Wartburg
Weiwang
Weltmeister
Westfield
Wey
Wiesmann
Willys
Wolseley
Wuling
Xcite
XEV
Xiaomi
Xin Kai
Xpeng
Yema
Yipai
Yudo
Yugo
Yulon
Zastava
Zbrojovka
Zeekr|зикр
Zenos
Zenvo
Zhido
Zibar
Zotye
Zubr
ZX
""".split(separator:"\n").map { $0.split(separator:"|").map(String.init) }
    private var suggestions:[String] {
        let query = make.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !query.isEmpty else { return [] }
        let matches = Self.makes.filter { row in row.contains { $0.localizedCaseInsensitiveContains(query) } }
        return matches.sorted { lhs,rhs in
            let a = lhs.contains { $0.lowercased().hasPrefix(query.lowercased()) }
            let b = rhs.contains { $0.lowercased().hasPrefix(query.lowercased()) }
            return a && !b
        }.prefix(8).compactMap { $0.first }
    }

    init(car:VehicleRecord?) {
        self.car = car
        _make = State(initialValue:car?.make ?? "")
        _model = State(initialValue:car?.model ?? "")
        _shared = State(initialValue:car?.scope == "couple")
        _osago = State(initialValue:VehiclePlanDraft(car?.osago))
        _kasko = State(initialValue:VehiclePlanDraft(car?.kasko))
        _service = State(initialValue:VehiclePlanDraft(car?.service))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Марка",text:$make).focused($choosingMake).autocorrectionDisabled()
                    if choosingMake {
                        ForEach(suggestions,id:\.self) { brand in
                            Button(brand) { make = brand; choosingMake = false }
                        }
                    }
                    TextField("Модель",text:$model)
                    Toggle("Показывать партнёру",isOn:$shared).disabled(car?.isOwner == false)
                } footer: {
                    Text(shared ? "Оба участника могут менять и удалять запись. Ограничить доступ может только автор." : "Данные и расходы доступны только вам.")
                }
                fields("ОСАГО",$osago,true)
                fields("КАСКО",$kasko,true)
                fields("Техобслуживание",$service,false)
                if car != nil {
                    Button("Удалить автомобиль",role:.destructive) { confirm = true }
                }
            }
            .navigationTitle(car?.title ?? "Новый автомобиль")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement:.cancellationAction) { Button("Отмена") { dismiss() } }
                ToolbarItem(placement:.confirmationAction) { Button("Сохранить") { Task { await save(false) } } }
            }
            .disabled(saving).interactiveDismissDisabled(saving)
            .confirmationDialog("Удалить автомобиль и его напоминания?",isPresented:$confirm,titleVisibility:.visible) {
                Button("Удалить",role:.destructive) { Task { await save(true) } }
            } message: { Text(car?.scope == "couple" ? "Запись исчезнет у обоих участников." : "Даты исчезнут из календаря.") }
            .alert("Не удалось сохранить",isPresented:Binding(get:{problem != nil},set:{if !$0 { problem = nil }})) {
                Button("Понятно") { problem = nil }
            } message: { Text(problem ?? "") }
        }
    }

    private func fields(_ title:String,_ draft:Binding<VehiclePlanDraft>,_ policy:Bool) -> some View {
        Section {
            Toggle(title,isOn:draft.enabled)
            if draft.wrappedValue.enabled {
                if policy { DatePicker("Начало",selection:draft.start,displayedComponents:.date) }
                DatePicker(policy ? "Окончание" : "Дата ТО",selection:draft.end,displayedComponents:.date)
                TextField("Стоимость, ₽ (необязательно)",text:draft.price).keyboardType(.decimalPad)
            }
        }
    }

    private func save(_ deleting:Bool) async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            var fields:Fields = [:]
            if let car {
                fields["id"] = .s(car.id)
                fields["revision"] = .number(Double(car.revision))
            } else { fields["requestId"] = .s(requestID) }
            if !deleting {
                let names = [make,model].map { $0.trimmingCharacters(in:.whitespacesAndNewlines) }
                guard names.allSatisfy({ !$0.isEmpty && $0.utf16.count <= 60 }) else { throw Failure.input("Укажите марку и модель, до 60 символов.") }
                fields["make"] = .s(names[0])
                fields["model"] = .s(names[1])
                fields["scope"] = .s(shared ? "couple" : "personal")
                fields["osago"] = try osago.value(policy:true)
                fields["kasko"] = try kasko.value(policy:true)
                fields["service"] = try service.value(policy:false)
            }
            let body = try JSONEncoder().encode(fields)
            let method:Method = deleting ? .delete : (car == nil ? .post : .patch)
            try await store.mutation {
                _ = try await store.client.raw("/api/vehicles",method:method,body:body)
            }
            dismiss()
        } catch { problem = Failure.message(error) }
    }
}
#endif
