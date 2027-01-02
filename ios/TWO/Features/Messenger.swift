import SwiftUI
import UIKit
import QuickLook
import AudioToolbox

struct ChatEntry: View {
    let api:ChatAPI
    @Environment(\.scenePhase) private var phase
    @Environment(Store.self) private var store
    @State private var count:Int?
    var body: some View {
        NavigationLink(value:Destination.chats(nil,nil)) {
            VStack(spacing:4) {
                Image(systemName:"text.bubble").font(.system(size:20)).frame(height:23)
                Text("Чат").font(.caption2).lineLimit(1)
            }.foregroundStyle(Ink.detail)
                .frame(maxWidth:.infinity,minHeight:52).contentShape(Rectangle())
                .overlay(alignment:.topTrailing) {
                    if let count, count > 0 {
                        Text(count > 99 ? "99+" : String(count)).font(.caption2.bold()).padding(4)
                            .foregroundStyle(.white).background(Ink.forest,in:Capsule())
                    }
                }
        }.accessibilityLabel("Чат пары").accessibilityValue(count.map { "Непрочитанных \($0)" } ?? "")
            .accessibilityIdentifier("home.chat")
            .task(id:phase) {
                if phase == .active && !store.offline {
                // Warm the transcript without acknowledging delivery or marking it read.
                do {
                    let rooms = try await api.list()
                    if let id = rooms.target(id:nil,hint:nil)?.id {
                        var recent = await api.repo.cache.history(id,scope:api.scope) ?? ChatHistory()
                        let update = try await api.page(id,after:recent.page)
                        try Task.checkCancellation()
                        try recent.apply(update)
                        await api.repo.cache.saveRoom(recent,scope:api.scope)
                    }
                } catch is CancellationError { return }
                catch Failure.offline { return }
                catch {
                    if !Task.isCancelled {
                        await api.repo.cache.forgetChats(api.scope)
                        await store.handle(error)
                    }
                }
            }
            while phase == .active && !Task.isCancelled && !store.offline {
                    do { count = try await api.unread() }
                    catch { count = nil; if error as? Failure == .unauthorized { await store.handle(error) }; return }
                    do { try await Task.sleep(for:.seconds(20)) } catch { return }
                }
            }
    }
}

struct Messenger: View {
    let api:ChatAPI
    let requested:String?
    let hint:String?
    @Environment(Store.self) private var store
    @State private var active:String?
    @State private var list:ChatList?
    @State private var issue:String?
    @State private var loading = false
    @State private var attempted = false
    private var draft:ChatDraft { store.draft }

    var body: some View {
        Group {
            if let active {
                ChatRoom(api:api,id:active,draft:draft) {
                    self.active = nil
                    Task { await reload() }
                }.id(active)
            } else {
                Page {
                    Text("Переписка").editorial(.largeTitle)
                    FriendsButton().buttonStyle(TextAction())
                    if let issue {
                        Issue(message:issue)
                        Button("Обновить") { Task { await reload() } }
                    }
                    if loading && list == nil { ProgressView() }
                    if let list {
                        if list.state == "needs_initialization" {
                            Button("Начать переписку") { Task { await start() } }.buttonStyle(ForestButton()).disabled(loading)
                        } else if list.items.isEmpty { Text("Чат откроется, когда в паре будут двое.") }
                        ForEach(list.items) { item in
                            Button { active = item.id } label: {
                                VStack(alignment:.leading,spacing:6) {
                                    Kicker(item.archived ? "Бывшая пара · архив" : "Ваша пара")
                                    Text(item.partner ?? "Чат").editorial()
                                    Text(item.preview ?? "Нет сообщений").lineLimit(2)
                                    if item.unread > 0 { Text("Непрочитанных \(item.unread)").font(.caption) }
                                }.card()
                            }.buttonStyle(.plain)
                        }
                        if let cursor = list.nextBefore {
                            Button("Более ранние чаты") { Task { await reload(cursor) } }.disabled(loading)
                        }
                    }
                }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard !attempted else { return }
            if let cached = await api.repo.cache.chats(api.scope),
               let item = cached.target(id:requested,hint:hint) {
                list = cached
                attempted = true
                active = item.id
            }
            await reload()
        }
    }
    private func start() async {
        loading = true
        defer { loading = false }
        do { active = try await api.current() } catch { issue = Failure.message(error); await store.handle(error) }
    }
    private func reload(_ cursor:String? = nil) async {
        guard !loading else { return }
        loading = true; issue = nil
        defer { loading = false }
        do {
            var next = try await api.list(before:cursor)
            if let list, cursor != nil { next.items = list.items + next.items }
            list = next
            if cursor == nil, let active, !next.items.contains(where:{ $0.id == active && !$0.archived }) {
                self.active = nil
                draft.reset()
            }
            guard !attempted else { return }
            attempted = true
            if let item = next.target(id:requested,hint:hint) { active = item.id }
            else if requested != nil || hint != nil { issue = "Переписка больше недоступна" }
            else if next.state == "needs_initialization" { await start() }
        } catch is CancellationError { return }
        catch {
            if error as? Failure != .offline && !Task.isCancelled {
                switch error {
                case Failure.blocked, Failure.unauthorized, Failure.unavailable, Failure.missing:
                    await api.repo.cache.forgetChats(api.scope)
                    list = nil; active = nil
                default: break
                }
            }
            issue = Failure.message(error)
            await store.handle(error)
        }
    }
}

private struct ChatBounds: PreferenceKey {
    static let defaultValue:[String:CGFloat] = [:]
    static func reduce(value:inout [String:CGFloat],nextValue:()->[String:CGFloat]) {
        value.merge(nextValue(),uniquingKeysWith:{ _,new in new })
    }
}

private struct TranscriptVisibility: ViewModifier {
    @Binding var visible:Set<String>
    func body(content:Content) -> some View {
        if #available(iOS 18, *) {
            content.onScrollTargetVisibilityChange(idType:String.self,threshold:0.5) { ids in
                let next = Set(ids)
                if visible != next { visible = next }
            }
        } else { content }
    }
}

private struct ReactionPicker: View {
    let item: ChatMessage
    let choose: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(minimum: 44)), count: 4), spacing: 10) {
                    ForEach(ChatRules.reactions, id: \.self) { symbol in
                        let selected = item.reactions.contains { $0.mine && $0.symbol == symbol }
                        Button {
                            choose(selected ? "" : symbol)
                        } label: {
                            Text(symbol).font(.title2)
                                .frame(maxWidth: .infinity, minHeight: 50)
                                .background(selected ? Ink.wash : Ink.surface, in: RoundedRectangle(cornerRadius: 16))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityIdentifier("chat.react." + symbol)
                    }
                }
                if item.reactions.contains(where: \.mine) {
                    Button("Убрать реакцию") { choose("") }.buttonStyle(TextAction())
                }
            }
            .padding(.horizontal, Ink.gutter).paper()
            .navigationTitle("Реакция").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Отмена") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .preferredColorScheme(.dark)
    }
}

// Undo belongs to one draft. Never clear another field's undo stack or
// change shake-to-edit for the whole application.
private final class DraftTextView: UITextView {
    private let draftHistory = UndoManager()
    override var undoManager: UndoManager? { draftHistory }

    private var emptyDraft: Bool {
        markedTextRange == nil && (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func discardEmptyHistory() {
        guard emptyDraft else { return }
        // TextKit may finish registering a deletion after the delegate returns.
        DispatchQueue.main.async { [weak self] in
            guard let self, self.emptyDraft else { return }
            self.draftHistory.removeAllActions()
        }
    }

    override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
        if motion == .motionShake && emptyDraft { return }
        super.motionEnded(motion, with: event)
    }
}

private struct MessageInput: UIViewRepresentable {
    @Binding var text: String
    @Binding var writing: Bool

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        var input: MessageInput
        init(_ input: MessageInput) { self.input = input }

        func textViewDidBeginEditing(_ view: UITextView) { input.writing = true }
        func textViewDidEndEditing(_ view: UITextView) {
            if input.writing { input.writing = false }
        }
        func textViewDidChange(_ view: UITextView) {
            input.text = view.text
            view.invalidateIntrinsicContentSize()
            (view as? DraftTextView)?.discardEmptyHistory()
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> DraftTextView {
        let view = DraftTextView()
        view.delegate = context.coordinator
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textColor = UIColor(Ink.text)
        view.tintColor = UIColor(Ink.leaf)
        view.backgroundColor = .clear
        view.textContainer.lineFragmentPadding = 0
        view.textContainerInset = UIEdgeInsets(top: 8, left: 12, bottom: 8, right: 12)
        view.contentInsetAdjustmentBehavior = .never
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.accessibilityLabel = "Сообщение"
        view.accessibilityIdentifier = "chat.text"
        return view
    }

    func updateUIView(_ view: DraftTextView, context: Context) {
        context.coordinator.input = self
        if view.text != text {
            view.text = text
            view.invalidateIntrinsicContentSize()
            view.discardEmptyHistory()
        }
        if !writing && view.isFirstResponder { view.resignFirstResponder() }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: DraftTextView, context: Context) -> CGSize? {
        let line = ceil(uiView.font?.lineHeight ?? 21)
        let padding = uiView.textContainerInset.top + uiView.textContainerInset.bottom
        guard let width = proposal.width, width.isFinite, width > 0 else { return nil }
        let height = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        return CGSize(width: width, height: min(line * 5 + padding, max(line + padding, ceil(height))))
    }
}

private struct ChatRoom: View {
    let api:ChatAPI
    let id:String
    let draft:ChatDraft
    let close:()->Void
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var nav
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    @State private var reporting: SafetyTarget?
    @State private var blocking: Member?
    @State private var history = ChatHistory()
    @State private var cards = [CardRef:LiveCard]()
    @State private var writing = false
    @State private var position:String?
    @State private var jump:String?
    @State private var visible = Set<String>()
    @State private var issue:String?
    @State private var syncing = false
    @State private var working = false
    @State private var choosing = false
    @State private var searching = false
    @State private var hiding = false
    @State private var reacting:ChatMessage?
    @State private var editing:ChatMessage?
    @State private var deleting:ChatMessage?
    @State private var editText = ""
    @State private var preview:URL?
    @State private var group:ChatGallery?
    @State private var audio:ChatFile?
    @State private var sending:Task<Void,Never>?
    @State private var delivered:Int64 = 0
    @State private var read:Int64 = 0
    @State private var onScreen = false
    @State private var soundReady = false
    @State private var atEnd = true
    @State private var followLatest = false
    @State private var opening = true
    @State private var needsLatestPage = true
    @State private var lastCardsCheck = Date.distantPast
    @State private var cardRefs = [CardRef]()

    @State private var typing = ChatTyping()
    private var archive:Bool { history.page?.archived == true }
    private var watching:Bool {
        onScreen && phase == .active && !choosing && !searching && preview == nil && audio == nil && group == nil && editing == nil && reacting == nil && !hiding && deleting == nil
    }

    var body: some View {
        VStack(spacing:0) {
            if let issue {
                HStack {
                    Issue(message:issue)
                    Spacer()
                    Button("Повторить") { Task { self.issue = nil; await refresh() } }.minimumTapTarget()
                }.padding(.horizontal)
            }
            if history.page == nil {
                if syncing { ProgressView() }
                Spacer()
            } else {
                transcript
                if archive { Text("Архив бывшей пары · только чтение").font(.footnote).padding() }
                else if store.readOnly { Text("Сохранённые сообщения · только чтение").font(.footnote).padding() }
                else { composer.layoutPriority(1) }
            }
        }
        .paper().navigationTitle(history.page?.partner ?? "Чат пары")
        .toolbar { ToolbarItem(placement:.primaryAction) { menu } }
        .onAppear {
            onScreen = true
            opening = true
            position = history.rows.last?.id
        }
        .onChange(of:store.offline) { _,offline in if !offline && watching { Task { await refresh() } } }
        .onDisappear { onScreen = false; stop(); cards = [:]; cardRefs = [] }
        .onChange(of:phase) { _,value in if value == .background { audio = nil; group = nil; stop(); cards = [:]; cardRefs = [] } }
        .task(id:watching) {
            if watching, history.page == nil,
               let cached = await api.repo.cache.history(id,scope:api.scope),
               watching, !Task.isCancelled, history.page == nil {
                history = cached
                position = cached.rows.last?.id
            }
            while watching && !Task.isCancelled {
                await refresh()
                do { try await Task.sleep(for:.seconds(issue == nil ? (history.moreForward ? 1 : 5) : 30)) } catch { return }
            }
        }
        .onChange(of:draft.text) { _,value in
            guard watching, !archive, !store.offline, let active = typing.change(nonempty:!value.isEmpty) else { return }
            Task { try? await api.typing(id,active:active) }
        }
        .sheet(isPresented:$choosing) {
            CardPicker(api:api,conversation:id,reply:draft.reply) { target in draft.reply = nil; jump = target }
        }
        .sheet(isPresented:$searching) {
            ChatSearch(api:api,id:id) { target in
                searching = false
                Task { await locate(target) }
            }
        }
        .modifier(BlockConfirmation(partner: $blocking))
        .sheet(item: $reporting) { ReportSheet(target: $0) }
        .sheet(item:$reacting) { item in
            ReactionPicker(item:item) { symbol in
                reacting = nil
                action(item,"reaction",symbol)
            }
        }
        .sheet(item:$editing) { item in
            NavigationStack {
                Page {
                    TextField("Сообщение",text:$editText,axis:.vertical).textFieldStyle(.roundedBorder)
                    Button("Сохранить") {
                        editing = nil
                        action(item,"edit",editText)
                    }.buttonStyle(ForestButton())
                    Button("Отмена") { editing = nil }
                }.navigationTitle("Изменить сообщение")
            }
        }
        .confirmationDialog("Удалить сообщение?",isPresented:Binding(get:{ deleting != nil },set:{ if !$0 { deleting = nil } }),
                            presenting:deleting) { item in
            if item.mine { Button("Удалить для двоих",role:.destructive) { action(item,"delete") } }
            Button("Скрыть у меня",role:.destructive) { action(item,"hide") }
        }
        .confirmationDialog("Скрыть архив?",isPresented:$hiding) {
            Button("Скрыть навсегда",role:.destructive) {
                perform { try await api.settings(id,archived:true,mute:false); close() }
            }
        }
        .sheet(item:$audio) { voice in
            ChatAudio(api:api,id:id,file:voice)
        }
        .fullScreenCover(item:$group) { photos in
            ChatLightbox(api:api,id:id,group:photos)
        }
        .quickLookPreview($preview)
        .onChange(of:preview) { old,value in if let old, old != value { try? FileManager.default.removeItem(at:old) } }
    }

    private var menu:some View {
        Menu {
            #if TWO_MOCK
            if ProcessInfo.processInfo.arguments.contains("--withdraw"),let server = store.client.transport as? MockServer {
                Button("Отозвать список") {
                    Task { await server.withdrawList(); await refresh() }
                }
            }
            #endif
            Button("Все чаты",systemImage:"bubble.left.and.bubble.right") { close() }
            FriendsButton()
            Button("Поиск",systemImage:"magnifyingglass") { searching = true }
            if !history.pins.isEmpty {
                Menu("Закреплённые") {
                    ForEach(history.pins) { msg in Button(msg.snippet) { Task { await locate(msg.id) } } }
                }
            }
            if !archive, let partner = store.safetyPartner {
                Button("Заблокировать партнёра", role: .destructive) { blocking = partner }.disabled(store.offline || store.busy)
            }
            if archive {
                Button("Скрыть архив",role:.destructive) { hiding = true }
            } else if let page = history.page {
                Button(page.muted == true ? "Включить уведомления" : "Выключить уведомления") {
                    perform { try await api.settings(id,archived:false,mute:page.muted != true) }
                }
                if store.workspace?.messengerPush == true {
                    ForEach([1,8,24],id:\.self) { hours in
                        Button("Без звука на \(hours) ч") {
                            perform { try await api.settings(id,archived:false,mute:true,hours:hours) }
                        }
                    }
                }
            }
        } label: { Image(systemName:"ellipsis.circle").minimumTapTarget() }
            .accessibilityIdentifier("chat.menu")
    }

    private var transcript:some View {
        GeometryReader { frame in
            ScrollViewReader { reader in
                ScrollView {
                    if history.hasOlder {
                        Button("Ранние сообщения") { Task { await older() } }.minimumTapTarget()
                            .disabled(working).accessibilityIdentifier("chat.older")
                    }
                    if history.rows.isEmpty { Text("Здесь можно писать друг другу и делиться планами.").padding() }
                    let rows = history.rows
                    LazyVStack(spacing:7) {
                        ForEach(rows) { msg in
                            bubble(msg)
                                .fixedSize(horizontal:false,vertical:true)
                                .padding(.bottom,msg.id == rows.last?.id ? 7 : 0)
                                .id(msg.id)
                                .background {
                                    if #available(iOS 18, *) {
                                        if msg.id == rows.last?.id {
                                            Color.clear.frame(height:4)
                                                .onScrollVisibilityChange(threshold:0.2) { atEnd = $0 }
                                                .onDisappear { atEnd = false }
                                                .frame(maxHeight:.infinity,alignment:.bottom)
                                        }
                                    } else {
                                        GeometryReader { proxy in
                                            Color.clear.preference(key:ChatBounds.self,value:[msg.id:proxy.frame(in:.named("transcript")).maxY])
                                        }
                                    }
                                }
                        }
                    }.scrollTargetLayout().padding(.horizontal,12)
                    Color.clear.frame(height:1).id("transcript-end")
                }
                .coordinateSpace(name:"transcript")
                .defaultScrollAnchor(.bottom)
                .scrollPosition(id:$position,anchor:.bottom)
                .simultaneousGesture(DragGesture(minimumDistance:5).onChanged { _ in
                    opening = false
                    followLatest = false
                })
                // Reconcile lazy row heights, the composer and late attachments
                // until the user chooses a different reading position.
                .onChange(of:atEnd) { _,atBottom in
                    if opening && !atBottom { reader.scrollTo("transcript-end",anchor:.bottom) }
                }
                .task(id:history.rows.last?.id) {
                    guard opening, let last=history.rows.last?.id else { return }
                    position=last
                    await Task.yield()
                    guard opening, !Task.isCancelled else { return }
                    reader.scrollTo("transcript-end",anchor:.bottom)
                }
                .modifier(TranscriptVisibility(visible:$visible))
                .accessibilityIdentifier("chat.transcript")
                .onChange(of:writing) { _,focused in
                    guard focused, let last = history.rows.last else { return }
                    position = last.id
                    reader.scrollTo("transcript-end", anchor: .bottom)
                }
                // Lazy rows may still be measuring an earlier page when focus changes.
                // Reconcile the final viewport once, without following subsequent manual scrolls.
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                    guard writing, let last = history.rows.last else { return }
                    position = last.id
                    reader.scrollTo("transcript-end", anchor: .bottom)
                }
                // Follow the keyboard animation and multi-line composer, without
                // moving the reading position on ordinary scrolls or older-page loads.
                .onChange(of:frame.size.height) { previous,height in
                    guard writing, atEnd, height < previous, let last = history.rows.last else { return }
                    reader.scrollTo(last.id,anchor:.bottom)
                }
                .scrollDismissesKeyboard(.never)
                .simultaneousGesture(TapGesture().onEnded { writing = false })
                .refreshable { await refresh() }
                .onPreferenceChange(ChatBounds.self) { bounds in
                    if #available(iOS 18, *) { return }
                    let next = Set(bounds.filter { $0.value > 0 && $0.value <= frame.size.height + 1 }.keys)
                    atEnd = history.rows.last.map { next.contains($0.id) } ?? true
                    if next != visible { visible = next }
                }
                .task(id:visible) {
                    do { try await Task.sleep(for:.milliseconds(400)); await markRead() } catch {}
                }
                .onChange(of:jump,initial:true) { _,target in
                    if let target, history.rows.contains(where:{ $0.id == target }) {
                        reader.scrollTo(target,anchor:target == history.rows.last?.id ? .bottom : .center)
                        jump = nil
                    }
                }
                .overlay(alignment:.bottomTrailing) {
                    if !history.rows.isEmpty && (history.moreForward || !atEnd) {
                        Button {
                            followLatest = history.moreForward && !store.offline
                            position = history.rows.last?.id
                            reader.scrollTo("transcript-end",anchor:.bottom)
                            if followLatest { Task { await refresh() } }
                        } label: {
                            Image(systemName:"arrow.down").minimumTapTarget().background(Ink.surface,in:Circle())
                        }.accessibilityLabel("К последним сообщениям").accessibilityIdentifier("chat.latest").padding(8)
                    }
                }
            }
        }
    }

    private func stamp(_ msg: ChatMessage, light:Bool = true) -> some View {
        HStack(spacing:4) {
            if msg.pinned { Image(systemName:"pin.fill").accessibilityLabel("Закреплено") }
            if msg.version > 1 && !msg.deleted { Text("Изменено") }
            if let time = Dates.parse(msg.createdAt) {
                if Calendar.current.isDateInToday(time) { Text(time,format:.dateTime.hour().minute()) }
                else { Text(time,format:.dateTime.day().month().hour().minute()) }
            }
            if msg.mine && !msg.deleted {
                let seen = msg.number <= (Int64(history.page?.peerSeen ?? "") ?? 0)
                let delivered = msg.number <= (Int64(history.page?.peerDelivered ?? "") ?? 0)
                Text(seen || delivered ? "✓✓" : "✓").fontWeight(seen ? .bold : .regular)
                    .foregroundStyle(seen ? (light ? Ink.champagne : Ink.gold) : (light && msg.mine ? Color.white : Ink.detail)).accessibilityLabel(receipt(msg))
            }
        }.font(.caption2).foregroundStyle((light && msg.mine ? Color.white : Ink.detail))
    }

    private func bubble(_ msg:ChatMessage) -> some View {
        let simple = !msg.deleted && !msg.hidden && !msg.unknown && !msg.text.isEmpty &&
            msg.card == nil && msg.files.isEmpty && msg.reactions.isEmpty && msg.replyId == nil && msg.quote == nil
        let outgoing = msg.mine && simple
        return VStack(alignment:.leading,spacing:3) {
            if simple {
                if msg.text.count < 17 && !msg.text.contains("\n") {
                    HStack(spacing:10) {
                        Text(msg.text).fixedSize(horizontal:false,vertical:true)
                        stamp(msg).fixedSize()
                    }
                } else {
                    VStack(alignment:.trailing,spacing:3) {
                        Text(msg.text).fixedSize(horizontal:false,vertical:true)
                        stamp(msg)
                    }
                }
            } else if msg.deleted || msg.hidden || msg.unknown {
                Text(msg.snippet).italic().font(.callout)
            } else {
                if let quote = msg.quote {
                    Button { Task { await locate(quote.id) } } label: {
                        Label(quote.text,systemImage:"arrowshape.turn.up.left").font(.callout).lineLimit(2).frame(minHeight:44)
                    }
                } else if msg.replyId != nil { Text("Оригинал недоступен").font(.caption) }
                if let ref = msg.card { card(ref,msg.id) }
                if !msg.text.isEmpty { Text(msg.text).fixedSize(horizontal:false,vertical:true) }
                ForEach(msg.files) { file in
                    Button {
                        if file.kind == "voice" { audio = file }
                        else if file.kind == "photo" {
                            group = ChatGallery(id:file.id,photos:msg.files.filter { $0.kind == "photo" })
                        } else { download(file) }
                    } label: {
                        if file.kind == "photo" && file.thumbnail == true {
                            ChatThumbnail(api:api,id:id,file:file)
                        }
                        Label(file.name,systemImage:file.kind == "voice" ? "waveform" : "paperclip")
                            .lineLimit(2).frame(minHeight:44)
                    }.accessibilityIdentifier("chat.file")
                }
                if !msg.reactions.isEmpty {
                    Button(msg.reactions.map(\.symbol).joined(separator:" ")) { action(msg,"reaction") }
                        .accessibilityIdentifier("chat.reaction")
                    .frame(minHeight:44).disabled(archive || !msg.reactions.contains(where:\.mine))
                }
            }
            if !simple { stamp(msg, light:false) }
        }
        .padding(.horizontal,13).padding(.top,8).padding(.bottom,5)
        .frame(minHeight:31)
        .foregroundStyle(outgoing ? Color.white : Ink.text)
        .background(outgoing ? Ink.forest : (msg.mine ? Ink.wash : Ink.surface),in:UnevenRoundedRectangle(
            topLeadingRadius:17,bottomLeadingRadius:msg.mine ? 17 : 4,
            bottomTrailingRadius:msg.mine ? 4 : 17,topTrailingRadius:17))
        .contextMenu {
            if !msg.deleted && !msg.unknown && !msg.hidden {
                if !archive { actions(msg) }
                if !msg.mine {
                    Button("Пожаловаться", systemImage: "flag") { reporting = SafetyTarget(kind: "message", id: msg.id) }
                }
            }
        }
        .padding(msg.mine ? .leading : .trailing,32)
        .frame(maxWidth:.infinity,alignment:msg.mine ? .trailing : .leading)
    }

    private func receipt(_ msg:ChatMessage) -> String {
        if msg.number <= (Int64(history.page?.peerSeen ?? "") ?? 0) { return "Прочитано" }
        if msg.number <= (Int64(history.page?.peerDelivered ?? "") ?? 0) { return "Доставлено" }
        return "Отправлено"
    }

    @ViewBuilder private func actions(_ msg:ChatMessage) -> some View {
        Button("Ответить",systemImage:"arrowshape.turn.up.left") { draft.reply = msg }.disabled(draft.frozen)
        Button("Реакция",systemImage:"face.smiling") { reacting = msg }.disabled(working)
        if msg.mine { Button("Изменить") { editText = msg.text; editing = msg } }
        Button(msg.pinned ? "Открепить" : "Закрепить") { action(msg,msg.pinned ? "unpin" : "pin") }
        if !msg.text.isEmpty {
            Button("Скопировать") {
                UIPasteboard.general.setItems([["public.utf8-plain-text":msg.text]],
                    options:[.localOnly:true,.expirationDate:Date().addingTimeInterval(120)])
            }
        }
        Button("Удалить",role:.destructive) { deleting = msg }
    }

    @ViewBuilder private func card(_ ref:CardRef,_ message:String) -> some View {
        if let item = cards[ref], !archive {
            Button { open(ref,message:message) } label: { CardSummary(item:item).id(item.preview) }
                .buttonStyle(.plain).accessibilityElement(children:.ignore)
                .accessibilityLabel([item.title,item.info].filter { !$0.isEmpty }.joined(separator:", "))
                .accessibilityIdentifier("chat.card."+ref.type)
            if ref.kind == .task && item.done == false {
                Button("Выполнить задачу") {
                    perform {
                        try await api.complete(id,task:ref)
                        await store.repository.invalidate()
                        lastCardsCheck = .distantPast
                        store.revision += 1
                    }
                }.minimumTapTarget()
            }
            if item.external != nil && store.environment == .production {
                Button("Открыть ссылку") { open(ref,message:message,external:true) }.minimumTapTarget()
            }
        } else if archive || cardRefs.contains(ref) {
            Text("Объект больше недоступен").font(.callout).foregroundStyle(Ink.detail)
        } else if store.offline || issue != nil {
            Button("Загрузить карточку", systemImage: "arrow.clockwise") {
                Task { await refresh() }
            }.minimumTapTarget().disabled(store.offline)
        } else {
            Label("Загружаем карточку…", systemImage: "clock").font(.callout).foregroundStyle(Ink.detail)
        }
    }

    private func open(_ ref:CardRef,message:String,external:Bool = false) {
        perform {
            let resolved = try await api.resolve(id, [ref], archived: archive)
            guard watching, store.chat?.scope == api.scope, !archive else { return }
            guard let item = resolved[ref], let target = item.target else {
                cards[ref] = nil
                lastCardsCheck = .distantPast
                await refresh()
                return
            }
            cards[ref] = item
            if external, let url = item.external, store.environment == .production { openURL(url) }
            else {
                position = message
                nav.push(target)
            }
        }
    }

    private var composer:some View {
        @Bindable var model = draft
        return VStack(alignment:.leading,spacing:6) {
            if let last = store.queued.last(where:{ $0.body["conversation"]?.text == id }) {
                Label("В очереди · " + (last.body["text"]?.text.isEmpty == false ? last.body["text"]?.text ?? "" : "Вложение"),systemImage:"clock").font(.footnote).lineLimit(2)
            }
            if history.page?.typing == true { Text("Печатает…").font(.caption) }
            if let reply = draft.reply {
                Button { draft.reply = nil } label: {
                    Label(reply.snippet,systemImage:"xmark.circle").lineLimit(1).minimumTapTarget()
                }.disabled(draft.frozen)
            }
            if !draft.files.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(draft.files) { file in
                            Button { draft.files.removeAll { $0.id == file.id } } label: {
                                Label(file.name,systemImage:"xmark.circle").font(.caption).minimumTapTarget()
                            }.disabled(draft.frozen)
                        }
                    }
                }
            }
            if draft.uploading > 0 && draft.pending == nil {
                HStack {
                    ProgressView("Файл \(draft.uploading) из \(draft.files.count)",value:Double(draft.uploading-1),total:Double(draft.files.count))
                    Button("Отмена") { sending?.cancel() }.minimumTapTarget()
                }
            }
            if draft.pending != nil && !draft.busy {
                Text("Нет подтверждения отправки").font(.caption)
                HStack {
                    Button("Проверить и повторить") { send() }.minimumTapTarget()
                    Button("Отменить") { Task { await draft.discard(api,id) } }.minimumTapTarget()
                }
            }
            HStack(alignment:.bottom,spacing:6) {
                ChatFileButton(draft:draft,issue:$issue) { choosing = true }
                MessageInput(text: $model.text, writing: $writing)
                    .frame(maxWidth: .infinity)
                    .overlay(alignment: .leading) {
                        if model.text.isEmpty {
                            Text("Сообщение").foregroundStyle(Color(uiColor: .placeholderText))
                                .padding(.horizontal, 12)
                                .allowsHitTesting(false).accessibilityHidden(true)
                        }
                    }
                    .background(Ink.wash, in: RoundedRectangle(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(Ink.detail.opacity(0.35)).allowsHitTesting(false) }
                    .padding(.vertical, 5)
                Button { send() } label: {
                    Image(systemName:"arrow.up.circle.fill").font(.title).minimumTapTarget()
                }.disabled(draft.frozen || !ChatRules.valid(draft.text,files:!draft.files.isEmpty))
                    .accessibilityLabel("Отправить").accessibilityIdentifier("chat.send")
            }
        }.padding(.horizontal,12).padding(.vertical,8).background(Ink.surface)
    }

    private func send() {
        guard sending == nil, !archive else { return }
        sending = Task {
            defer { sending = nil }
            do {
                if store.syncAvailable && draft.pending == nil {
                    try await draft.enqueue(store,room:id,scope:api.scope)
                    issue = nil
                    store.successes += 1
                    if !store.offline { await refresh() }
                    return
                }
                let sent = try await draft.submit(api,id)
                store.successes += 1
                issue = nil
                jump = sent.id
                await refresh()
            } catch { await fail(error) }
        }
    }

    private func download(_ file:ChatFile) {
        perform {
            let bytes = try await api.download(id,file)
            let url = ChatMedia.temporary((file.name as NSString).pathExtension.lowercased())
            guard watching, store.chat?.scope == api.scope else { return }
            try bytes.write(to:url,options:[.atomic,.completeFileProtection])
            preview = url
        }
    }

    private func stop() {
        reacting = nil
        if let preview { try? FileManager.default.removeItem(at:preview); self.preview = nil }
        sending?.cancel()
        if typing.change(nonempty:false) != nil && !archive { Task { try? await api.typing(id,active:false) } }
    }

    private func perform(_ action:@escaping @MainActor () async throws -> Void) {
        guard !working else { return }
        working = true
        Task { @MainActor in
            defer { working = false }
            do { try await action(); if watching { await refresh() } } catch { await fail(error) }
        }
    }

    private func action(_ item:ChatMessage,_ op:String,_ value:String = "") {
        guard !archive else { return }
        perform { try await api.action(id,item,op,value:value) }
    }

    private func fail(_ error:Error,reading:Bool = false) async {
        if error is CancellationError { return }
        issue = Failure.message(error)
        cards = [:]; cardRefs = []
        switch error {
        case ChatFault.resync:
            await api.repo.cache.forgetChats(api.scope)
            history = ChatHistory()
            _ = try? await api.list()
        case ChatFault.archived, Failure.blocked, Failure.unauthorized, Failure.unavailable:
            await api.repo.cache.forgetChats(api.scope)
            stop(); history = ChatHistory(); draft.reset(); close()
        case Failure.missing where reading:
            await api.repo.cache.forgetChats(api.scope)
            stop(); history = ChatHistory(); draft.reset(); close()
        default: break
        }
        await store.handle(error)
    }

    private func refresh() async {
        guard !syncing && watching else { return }
        syncing = true
        defer { syncing = false }
        do {
            let initial = history.page == nil
            let lastVisible = atEnd
            let old = history.rows.last?.id
            let latest = needsLatestPage && opening
            let page = try await api.page(id,after:latest ? nil : history.page)
            try Task.checkCancellation()
            guard watching else { return }
            if let previous = history.page, previous.archived != page.archived { throw ChatFault.archived }
            // An unchanged poll must not replace the message under an open context menu.
            if latest && !opening && history.page != nil { return }
            if latest && history.page != nil { history = ChatHistory() }
            needsLatestPage = false
            if history.page != page {
                try history.apply(page)
                await api.repo.cache.saveRoom(history,scope:api.scope)
            }
            if let reply = draft.reply, let item = history.rows.first(where:{ $0.id == reply.id }) {
                draft.reply = item.deleted || item.hidden ? nil : item
            }
            if jump == nil && (initial || opening) { jump = history.rows.last?.id }
            if followLatest {
                position = history.rows.last?.id
                followLatest = history.moreForward
            } else if lastVisible && atEnd && !initial && old != history.rows.last?.id && jump == nil { jump = history.rows.last?.id }
            if let jump, history.rows.contains(where:{ $0.id == jump }) { position = jump; self.jump = nil }
            if page.soundAllowed == true && soundReady && !archive { AudioServicesPlaySystemSound(1104) }
            soundReady = true
            if !archive, (Int64(page.cursor) ?? 0) > delivered {
                try await api.acknowledge(id,through:page.cursor,read:false)
                delivered = Int64(page.cursor) ?? 0
            }
            await markRead()
            try await resolveCards()
        } catch { await fail(error,reading:true) }
    }

    private func markRead() async {
        guard watching, !store.offline, !archive, !Task.isCancelled,
              let last = history.rows.last(where:{ visible.contains($0.id) && !$0.mine && !$0.deleted && !$0.hidden }),
              last.number > max(read,Int64(history.page?.seen ?? "") ?? 0) else { return }
        do {
            try await api.acknowledge(id,through:last.seq,read:true)
            read = max(last.number,read)
        } catch { await fail(error) }
    }

    private func resolveCards() async throws {
        let refs = history.rows.compactMap(\.card)
        if refs == cardRefs && Date().timeIntervalSince(lastCardsCheck) < 30 { return }
        let items = try await api.resolve(id,refs,archived:archive)
        guard watching, !Task.isCancelled else { return }
        lastCardsCheck = Date()
        cardRefs = refs
        if cards != items { cards = items }
    }

    private func older() async {
        opening = false
        guard let seq = history.rows.first?.seq, history.hasOlder, !working else { return }
        working = true
        defer { working = false }
        do {
            let page = try await api.page(id,before:seq)
            try history.apply(page,older:true)
            await api.repo.cache.saveRoom(history,scope:api.scope)
            try await resolveCards()
        } catch { await fail(error,reading:true) }
    }
    private func locate(_ target:String) async {
        opening = false
        while history.hasOlder && !history.rows.contains(where:{ $0.id == target }) && onScreen && !Task.isCancelled {
            let old = history.rows.first?.id
            await older()
            if history.rows.first?.id == old { break }
        }
        if history.rows.contains(where:{ $0.id == target && !$0.deleted && !$0.hidden }) { position = target }
        else { issue = "Оригинал недоступен" }
    }
}

private struct ChatSearch: View {
    let api:ChatAPI
    let id:String
    let select:(String)->Void
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var items = [ChatMessage]()
    @State private var before:String?
    @State private var loading = false
    @State private var issue:String?

    var body: some View {
        NavigationStack {
            List {
                HStack {
                    TextField("Текст или файл",text:$query).accessibilityIdentifier("chat.query")
                        .onChange(of:query) { _,_ in items = []; before = nil; issue = nil }
                        .onSubmit { search(nil) }
                    Button("Найти") { search(nil) }.accessibilityIdentifier("chat.find")
                }.disabled(loading)
                if loading { ProgressView() }
                if let issue { Text(issue) }
                ForEach(items) { item in
                    Button { select(item.id) } label: { Text(item.snippet).lineLimit(3) }
                }
                if let before { Button("Искать дальше") { search(before) }.disabled(loading) }
            }.navigationTitle("Поиск по чату")
                .toolbar { Button("Закрыть") { dismiss() } }
        }
    }
    private func search(_ cursor:String?) {
        guard !loading else { return }
        loading = true
        Task {
            defer { loading = false }
            do {
                let page = try await api.search(id,query:query,before:cursor)
                items = (cursor == nil ? [] : items) + page.items
                before = page.before
                issue = items.isEmpty ? (before == nil ? "Ничего не найдено" : "На этой странице совпадений нет") : nil
            } catch { items = []; issue = Failure.message(error); await store.handle(error) }
        }
    }
}
