import SwiftUI

private func strings(_ values: [String]) -> Value { .list(values.map(Value.s)) }
private func answerLabel(_ value: String) -> String {
    ["yes":"Иду","no":"Не смогу","maybe":"Пока не знаю"][value] ?? "Ждём ответа"
}
private func money(_ amount: Int) -> String {
    (Double(amount) / 100).formatted(.currency(code:"RUB").locale(Locale(identifier:"ru_RU")))
}

struct CircleDay: View {
    @Environment(Store.self) private var store
    @State private var rooms: [CircleRoom] = []
    @State private var selected: CircleRoom?
    @State private var refresh = UUID()
    let day: Date
    var body: some View {
        VStack {
            ForEach(rooms.filter { $0.occurs(on:day) }) { room in
                Button { selected = room } label: {
                    Label(Dates.label(room.dates.first,time:true) + " · " + room.title,systemImage:"person.2")
                        .frame(maxWidth:.infinity,alignment:.leading).padding()
                }.background(Ink.surface,in:RoundedRectangle(cornerRadius:16))
            }
        }
        .task(id:refresh) {
            let session = store.sessionID
            let value = try? await store.circles()
            if store.sessionID == session && !Task.isCancelled { rooms = value?.rooms ?? [] }
        }
        .onChange(of:store.offline) { _,_ in refresh = UUID() }
        .onReceive(NotificationCenter.default.publisher(for:.circleUpdate)) { _ in refresh = UUID() }
        .sheet(item:$selected) { room in CirclePanel(initial:room.id) }
    }
}
private extension Notification.Name { static let circleUpdate = Notification.Name("TWO.circleUpdate") }

struct CirclePanel: View {
    var initial: String?
    var start: CircleMode?
    var suggestion = ""
    var date: Date?
    var albumID = ""
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var board: CircleBoard?
    @State private var sources: CircleSources?
    @State private var making = false
    @State private var busy = false
    @State private var problem: String?
    @State private var loaded = false
    @State private var pending: Fields?
    @State private var notice = ""

    var body: some View {
        NavigationStack {
            Form {
                if store.socialPending { Text("Ожидает синхронизации · доступ и расчёты обновятся после отправки").foregroundStyle(Ink.detail) }
                else if store.offline { Text("Без сети · сохранённые планы").foregroundStyle(Ink.detail) }
                if let board {
                    if !notice.isEmpty { Text(notice).foregroundStyle(Ink.detail) }
                    if making, let sources {
                        CircleForm(source:sources,start:start ?? .event,title:suggestion,
                                   date:date ?? Date(),albumID:albumID,submit:send)
                    } else if let room = board.selected, let detail = board.detail {
                        CircleContent(room:room,detail:detail,source:sources,send:send,confirm:{ pending = $0 })
                            .id(room.id + String(room.version))
                    } else { directory(board) }
                } else if busy { ProgressView() }
                else { Button("Обновить") { open(nil) } }
            }
            .disabled(busy)
            .scrollContentBackground(.hidden).background(Ink.paper)
            .navigationTitle(making ? "Создать" : board?.selected?.title ?? "В кругу друзей")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement:.cancellationAction) {
                    Button(making || board?.current != nil ? "Назад" : "Готово") {
                        if making || board?.current != nil { making = false; open(nil) }
                        else { dismiss() }
                    }.disabled(busy)
                }
                ToolbarItem(placement:.primaryAction) {
                    if busy { ProgressView() }
                    else if !making { Button("Обновить",systemImage:"arrow.clockwise") { open(board?.current) } }
                }
            }
            .task(id:store.offline) {
                if loaded && making { return }
                await load(loaded ? board?.current : initial)
                if !loaded && start != nil && sources != nil { making = true }
                loaded = true
            }
            .onChange(of:store.socialPending) { _,pending in
                if !pending && !making && !busy { open(board?.current) }
            }
            .task(id:board?.current) {
                while !Task.isCancelled {
                    do { try await Task.sleep(for:.seconds(12)) } catch { return }
                    if phase == .active && !making && !busy && pending == nil && !store.offline && problem == nil {
                        await load(board?.current,quiet:true)
                    }
                }
            }
            .alert("В кругу друзей",isPresented:Binding(get:{ problem != nil },set:{ if !$0 { problem = nil } })) {
                Button("Закрыть",role:.cancel) {}
            } message: { Text(problem ?? "") }
            .confirmationDialog("Подтвердить действие?",isPresented:Binding(get:{ pending != nil },
                set:{ if !$0 { pending = nil } }),titleVisibility:.visible,presenting:pending) { command in
                Button("Подтвердить",role:.destructive) { send(command) }
                Button("Отмена",role:.cancel) {}
            }
        }
    }
    @ViewBuilder private func directory(_ value: CircleBoard) -> some View {
        if sources?.ready == true {
            Button("Создать",systemImage:"plus") { making = true; notice = "" }.accessibilityIdentifier("circles.create")
        } else { Text("Заполните карточку в разделе «Друзья и контакты».") }
        if value.rooms.isEmpty { Text("Здесь появятся приглашения, беседы, поездки и общие планы.") }
        ForEach(value.rooms) { room in
            Button { open(room.id) } label: {
                VStack(alignment:.leading,spacing:6) {
                    Text(room.title).font(.headline)
                    Text(room.kind.title + " · " + room.organizer).font(.subheadline)
                    if let first = room.dates.first { Text(Dates.label(first,time:true)) }
                    if room.answer == "waiting" { Text("Новое приглашение").foregroundStyle(Ink.gold) }
                    if room.unread { Text("Новое сообщение").foregroundStyle(Ink.gold) }
                }.padding(.vertical,6)
            }.accessibilityIdentifier("circles.room." + room.id)
        }
    }
    private func open(_ id: String?) { Task { await load(id) } }
    private func send(_ fields: Fields) { Task { await load(nil,fields:fields) } }
    @MainActor private func load(_ id: String?, fields: Fields? = nil, quiet: Bool = false) async {
        guard !busy else { return }
        let session = store.sessionID
        let before = board?.current
        if !quiet { busy = true; notice = "" }
        defer { if !quiet { busy = false } }
        do {
            var action = fields
            if let board, fields != nil {
                action?["account"] = .s(board.account)
                action?["request"] = .s(UUID().uuidString.lowercased())
                if let room = board.selected {
                    action?["room"] = .s(room.id)
                    action?["version"] = .number(Double(room.version))
                }
            }
            let value = try await store.circles(room:id,command:action)
            if sources == nil || (id == nil && fields == nil && !quiet) {
                let info = try await store.circleSources(album:"")
                guard session == store.sessionID, info.account == value.account, !Task.isCancelled else { return }
                sources = info
            }
            guard session == store.sessionID, !Task.isCancelled else { return }
            if quiet && (before != board?.current || making || busy) { return }
            if let previous = board, previous.account != value.account { board = nil; throw Failure.blocked }
            board = value
            making = false
            if let fields {
                if fields["action"] == "copy" && !store.socialPending { notice = "Добавлено в покупки" }
                NotificationCenter.default.post(name:.circleUpdate,object:nil)
            }
        } catch {
            if session != store.sessionID || Task.isCancelled { return }
            if fields == nil && id != nil { board = nil }
            problem = Failure.message(error)
            if error as? Failure == .unauthorized { await store.handle(error) }
        }
    }
}

private struct CirclePicture: View {
    @Environment(Store.self) private var store
    let id: String
    var mine = false
    var full = false
    @State private var image: UIImage?
    @State private var failed = false
    var body: some View {
        Color.clear.aspectRatio(full ? 0.75 : 1,contentMode:.fit).overlay {
            if let image { Image(uiImage:image).resizable().aspectRatio(contentMode:full ? .fit : .fill) }
            else if failed { Image(systemName:"photo.badge.exclamationmark") }
            else { ProgressView() }
        }.clipped().clipShape(RoundedRectangle(cornerRadius:12))
        .task(id:id) {
            image = nil; failed = false
            if let data = try? await store.circleImage(id,mine:mine,full:full), !Task.isCancelled { image = UIImage(data:data) }
            failed = image == nil
        }
    }
}
private struct PhotoSelection: View {
    let images: [CircleItem]
    @Binding var selection: Set<String>
    var body: some View {
        if images.isEmpty { Text("Загрузите свои снимки в раздел «Фото».") }
        LazyVGrid(columns:[GridItem(.adaptive(minimum:84))]) {
            ForEach(images) { image in
                Button {
                    if !selection.insert(image.id).inserted { selection.remove(image.id) }
                } label: {
                    CirclePicture(id:image.id,mine:true).overlay(alignment:.topTrailing) {
                        if selection.contains(image.id) { Image(systemName:"checkmark.circle.fill").foregroundStyle(.white,Ink.leaf).font(.title2) }
                    }
                }.buttonStyle(.plain).accessibilityLabel(selection.contains(image.id) ? "Убрать снимок" : "Добавить снимок")
            }
        }
    }
}

private struct Choice: View {
    let title: String
    let id: String
    @Binding var values: Set<String>
    var body: some View {
        Toggle(title,isOn:Binding(get:{ values.contains(id) },set:{ selected in
            if selected { values.insert(id) } else { values.remove(id) }
        }))
    }
}
private struct CircleForm: View {
    @Environment(Store.self) private var store
    let source: CircleSources
    @State var start: CircleMode
    @State var title: String
    @State var date: Date
    @State var albumID: String
    let submit: (Fields) -> Void
    @State private var place = ""
    @State private var guests: Set<String> = []
    @State private var wishes: Set<String> = []
    @State private var dates: [String] = []
    @State private var photos: Set<String> = []
    @State private var images: [CircleItem] = []
    @State private var all = false
    @State private var future = false
    @State private var extras = false
    @State private var failed = false
    private var valid: Bool {
        !guests.isEmpty && (start == .direct ? guests.count == 1 : !title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
        && (start != .poll || dates.count > 1) && (start != .album || (all && !albumID.isEmpty) || !photos.isEmpty)
    }
    var body: some View {
        Section {
            Picker("Создать",selection:$start) {
                ForEach(CircleMode.allCases,id:\.rawValue) { kind in Text(kind.title).tag(kind) }
            }.onChange(of:start) { _,_ in guests = []; extras = false }
            if start != .direct { TextField("Название",text:$title) }
            if [.event,.poll,.trip].contains(start) { TextField("Место для гостей",text:$place) }
            if start == .event || start == .poll { DatePicker("Дата и время",selection:$date) }
            if start == .poll {
                Button("Добавить вариант") {
                    let value = CircleRoom.time(date)
                    if !dates.contains(value) { dates.append(value) }
                }.disabled(dates.count >= 12)
                ForEach(dates,id:\.self) { value in
                    Button("Убрать · " + Dates.label(value,time:true)) { dates.removeAll { $0 == value } }
                }
            }
        }
        if start == .album { album }
        if [.event,.album,.trip].contains(start) {
            Toggle("Участники могут добавить свои снимки",isOn:$extras)
        }
        if start == .gifts {
            Section("Открыть только названия желаний") {
                ForEach(source.wishes) { item in Choice(title:item.title ?? "",id:item.id,values:$wishes) }
                Text("Свои идеи можно добавить после создания. Вы не увидите брони гостей.")
            }
        }
        Section("Кто получит приглашение") {
            if source.friends.isEmpty { Text("Сначала добавьте друга и дождитесь подтверждения.") }
            ForEach(source.friends) { person in
                if start == .direct {
                    Button { guests = [person.id] } label: {
                        Label(person.name,systemImage:guests.contains(person.id) ? "checkmark.circle.fill" : "circle")
                    }.buttonStyle(.borderless)
                } else {
                    if let partner = person.partnerId, person.id < partner,
                       let other = source.friends.first(where:{ $0.id == partner }) {
                        Button("Выбрать пару · " + person.name + " и " + other.name) { guests.formUnion([person.id,partner]) }
                    }
                    Choice(title:person.name,id:person.id,values:$guests)
                }
            }
        }
        Section {
            Text(source.friends.filter { guests.contains($0.id) }.map(\.name).joined(separator:", "))
            Text("Участники увидят выбранное название, вашу карточку и имена вступивших. Личные записи останутся закрыты.").font(.footnote)
            Button("Отправить приглашение") { create() }.disabled(!valid)
        }
    }
    private var album: some View {
        Section("Только ваши фотографии") {
            Picker("Альбом",selection:$albumID) {
                Text("Все мои снимки").tag("")
                ForEach(source.albums) { Text($0.title ?? "").tag($0.id) }
            }
            if !albumID.isEmpty { Toggle("Весь альбом",isOn:$all) }
            if all && !albumID.isEmpty { Toggle("Включать новые снимки",isOn:$future) }
            else if failed { Text("Не удалось загрузить снимки.") }
            else { PhotoSelection(images:images,selection:$photos) }
        }
        .task(id:albumID) {
            photos = []; images = []; failed = false; all = false; future = false
            do {
                let result = try await store.circleSources(album:albumID)
                if !Task.isCancelled && result.account == source.account { images = result.images }
            } catch { if !Task.isCancelled { failed = true } }
        }
    }
    private func create() {
        var data: Fields = ["action":"create","kind":.s(start.rawValue),"guests":strings(Array(guests)),
                            "title":.s(title),"additions":.flag(extras)]
        if [.event,.poll,.trip].contains(start) { data["place"] = .s(place) }
        if start == .event { data["dates"] = strings([CircleRoom.time(date)]) }
        if start == .poll { data["dates"] = strings(dates) }
        if start == .album {
            data["all"] = .flag(all); data["future"] = .flag(all && future)
            data["album"] = .s(albumID); data["photos"] = strings(Array(photos))
        }
        if start == .gifts { data["wishes"] = strings(Array(wishes)) }
        submit(data)
    }
}

private struct CircleContent: View {
    let room: CircleRoom
    let detail: CircleDetail
    let source: CircleSources?
    let send: (Fields) -> Void
    let confirm: (Fields) -> Void
    @State private var votes: Set<String> = []
    @State private var photos: Set<String> = []
    @State private var viewing: CircleItem?
    @State private var date = Date()
    @State private var place = ""
    @State private var message = ""
    @State private var search = ""
    @State private var line = ""
    @State private var amount = ""
    @State private var units: Set<String> = []
    @State private var type = "route"
    private var readers: [CirclePerson] { detail.members.filter { $0.chatting == true } }
    private var costs: Bool { [.event,.trip,.cost].contains(room.kind) }
    private var list: Bool { [.event,.trip,.list].contains(room.kind) }
    var body: some View {
        Section(room.kind.title + " · " + room.organizer) {
            if !room.place.isEmpty { Text(room.place) }
            if room.kind == .event {
                Text(Dates.label(room.dates.first,time:true))
                if room.version > 1 && room.answer == "waiting" { Text("Условия изменились. Подтвердите встречу ещё раз.") }
                if room.owner {
                    DisclosureGroup("Перенести встречу") {
                        DatePicker("Новая дата",selection:$date)
                        TextField("Место",text:$place)
                        Button("Изменить и запросить ответы заново") { move(CircleRoom.time(date)) }
                    }
                }
            }
            if room.kind == .poll { poll }
            if !room.owner {
                if room.kind == .event {
                    ForEach(["yes","maybe","no"],id:\.self) { value in
                        Button((room.answer == value ? "✓ " : "") + answerLabel(value)) { answer(value) }
                            .disabled(room.answer == value).accessibilityIdentifier("circle.answer." + value)
                    }
                } else if room.answer != "yes" && room.kind != .poll {
                    Button("Принять приглашение") { answer("yes") }
                }
                if room.kind != .event && room.answer != "no" {
                    Button(room.answer == "yes" ? "Покинуть" : "Отклонить",role:.destructive) {
                        confirm(["action":"answer","answer":"no"])
                    }
                }
            }
        }.onAppear {
            votes = Set(room.votes); place = room.place
            date = Dates.parse(room.dates.first) ?? Date()
        }
        if room.owner {
            Section("Участники · " + String(detail.guests.filter { $0.answer == "yes" }.count)) {
                ForEach(detail.guests) { guest in
                    HStack {
                        VStack(alignment:.leading) {
                            Text(guest.name)
                            Text(status(guest.answer ?? "")).font(.caption)
                        }
                        Spacer()
                        if room.kind != .direct {
                            Button("Отозвать",role:.destructive) { confirm(["action":"revoke","target":.s(guest.id)]) }.font(.caption)
                        }
                    }
                }
            }
        }
        if room.answer == "yes" {
            if !room.owner { Text("Участники · " + detail.members.map(\.name).joined(separator:", ")) }
            if [.album,.event,.trip].contains(room.kind) { gallery }
            if list || costs || room.kind == .gifts { planning }
            if room.kind != .gifts && room.kind != .poll { discussion }
        }
        if room.owner { Button("Закрыть для всех",role:.destructive) { confirm(["action":"cancel"]) } }
    }
    private func status(_ value: String) -> String {
        if room.kind == .event { return answerLabel(value) }
        return ["yes":"Участвует","no":"Отказ", "waiting":"Ожидает ответа"][value] ?? "Пока не знаю"
    }
    private func answer(_ value: String) { send(["action":"answer","answer":.s(value)]) }
    private func move(_ time: String) { confirm(["action":"move","dates":strings([time]),"place":.s(place)]) }
    @ViewBuilder private var poll: some View {
        ForEach(room.dates,id:\.self) { time in
            let title = Dates.label(time,time:true)
            if room.owner {
                let count = detail.guests.filter { $0.votes?.contains(time) == true }.count
                Text(title + " · " + String(count) + (count == detail.guests.count && count > 0 ? " · Подходит всем" : ""))
                Button("Создать встречу на эту дату") { move(time) }
            } else { Choice(title:title,id:time,values:$votes) }
        }
        if !room.owner { Button("Сохранить ответ") { send(["action":"vote","dates":strings(Array(votes))]) } }
    }
    private var gallery: some View {
        Section("Снимки · " + String(detail.photos.count)) {
            LazyVGrid(columns:[GridItem(.adaptive(minimum:84))]) {
                ForEach(detail.photos) { photo in
                    Button { viewing = photo } label: { CirclePicture(id:photo.id) }.buttonStyle(.plain)
                }
            }
            if room.owner && room.future { Button("Не включать новые фото") { send(["action":"freeze"]) } }
            if room.owner || room.additions {
                DisclosureGroup("Добавить свои снимки") {
                    Text("Увидят все приглашённые после вступления.")
                    PhotoSelection(images:source?.images ?? [],selection:$photos)
                    Button("Поделиться · " + String(photos.count)) {
                        send(["action":"photos","photos":strings(Array(photos))]); photos = []
                    }.disabled(photos.isEmpty)
                }
            }
        }
        .sheet(item:$viewing) { photo in
            VStack {
                if detail.photos.contains(where:{ $0.id == photo.id }) {
                    CirclePicture(id:photo.id,full:true)
                    if photo.author == room.seat || room.owner {
                        Button("Закрыть доступ к снимку",role:.destructive) {
                            viewing = nil; send(["action":"unshare","target":.s(photo.id)])
                        }
                    }
                } else { Text("Доступ отозван") }
                Button("Закрыть") { viewing = nil }
            }.padding()
        }
    }

    private var planning: some View {
        Section(room.kind == .gifts ? "Подарки" : "Общие планы") {
            ForEach(detail.notes.filter { $0.kind != "message" }) { item in
                VStack(alignment:.leading,spacing:6) {
                    Text(item.text).font(.headline)
                    if let amount = item.amount { Text(detail.name(item.author) + " · " + money(amount)) }
                    if item.kind == "booking" { Text("Бронирование · " + detail.name(item.author)).font(.caption) }
                    if item.kind == "route" { Text("Маршрут · " + detail.name(item.author)).font(.caption) }
                    if item.kind == "item" || (item.kind == "gift" && !room.owner) { claim(item) }
                    if item.author == room.seat {
                        Button("Убрать",role:.destructive) { confirm(["action":"erase","target":.s(item.id)]) }.font(.caption)
                    }
                }.buttonStyle(.borderless).padding(.vertical,6)
            }
            if room.kind == .gifts {
                if room.owner { addLine("gift","Название подарка") }
                else { Text("Именинник не видит бронирований.").font(.caption) }
            }
            if list { DisclosureGroup("Кто что берёт?") { addLine("item","Название покупки") } }
            if room.kind == .trip {
                DisclosureGroup("Маршрут и бронирования") {
                    Picker("Запись",selection:$type) { Text("Остановка").tag("route"); Text("Бронь").tag("booking") }
                    Text("Гости увидят только указанные здесь сведения.")
                    addLine(type,"Место, дата или детали")
                }
            }
            if costs { expenses }
        }
    }
    @ViewBuilder private func claim(_ item: CircleLine) -> some View {
        let mine = item.marks.contains(room.seat)
        let gift = item.kind == "gift"
        if !item.marks.isEmpty { Text(item.marks.map { detail.name($0) }.joined(separator:", ")) }
        if gift || mine || item.marks.isEmpty {
            let title = mine ? "Освободить" : gift ? (item.marks.isEmpty ? "Забронировать" : "Присоединиться к подарку") : "Беру"
            Button(title) { send(["action":"mark","target":.s(item.id),"enabled":.flag(!mine),"join":.flag(!item.marks.isEmpty)]) }
        }
        if mine && !gift, let lists = source?.lists, !lists.isEmpty {
            Menu("В домашние покупки") {
                ForEach(lists) { value in
                    Button(value.title ?? "Список") { send(["action":"copy","target":.s(item.id),"list":.s(value.id)]) }
                }
            }
        }
    }
    private func addLine(_ kind: String,_ hint: String) -> some View {
        VStack {
            TextField(hint,text:$line)
            Button("Добавить") { send(["action":"post","type":.s(kind),"body":.s(line)]); line = "" }.disabled(line.isEmpty)
        }
    }
    @ViewBuilder private var expenses: some View {
        DisclosureGroup("Я оплатил") {
            TextField("За что",text:$line)
            TextField("Сумма, ₽",text:$amount).keyboardType(.decimalPad)
            Text("Одна доля на человека или на представителя пары. Ваша доля включена.").font(.footnote)
            ForEach(detail.members.filter { $0.id != room.seat }) { member in
                Choice(title:member.name,id:member.id,values:$units)
            }
            Button("Разделить расход") {
                if let value = Double(amount.replacingOccurrences(of:",",with:".")) {
                    send(["action":"post","type":"expense","body":.s(line),"amount":.number((value*100).rounded()),
                          "units":strings(Array(units.union([room.seat])))])
                    amount = ""; line = ""
                }
            }.disabled(line.isEmpty || amount.isEmpty || units.isEmpty)
        }
        ForEach(detail.debts.indices,id:\.self) { index in
            let debt = detail.debts[index]
            Text(detail.name(debt.from) + " → " + detail.name(debt.to) + " · " + money(debt.amount))
        }
    }
    private var discussion: some View {
        Section("Чат") {
            Text("В чате · " + readers.map(\.name).joined(separator:", ")).font(.caption)
            if room.chatting {
                TextField("Поиск по сообщениям",text:$search)
                ForEach(detail.notes.filter { $0.kind == "message" && (search.isEmpty || $0.text.localizedCaseInsensitiveContains(search)) }) { note in
                    VStack(alignment:.leading,spacing:4) {
                        Text(detail.name(note.author) + " · " + Dates.label(note.time,time:true)).font(.caption).foregroundStyle(Ink.detail)
                        Text(note.text).textSelection(.enabled)
                    }
                }
                if readers.count > 1 {
                    TextField("Сообщение",text:$message,axis:.vertical)
                    Button("Отправить") {
                        send(["action":"post","type":"message","body":.s(message),"audience":strings(readers.map(\.id))])
                        message = ""
                    }.disabled(message.isEmpty)
                } else { Text("Ожидаем собеседника") }
                if room.unread { Button("Отметить прочитанным") { send(["action":"read"]) } }
                Button("Выйти из чата") { confirm(["action":"chat","enabled":.flag(false)]) }
            } else { Button("Вступить в чат") { send(["action":"chat","enabled":.flag(true)]) } }
        }
    }
}
