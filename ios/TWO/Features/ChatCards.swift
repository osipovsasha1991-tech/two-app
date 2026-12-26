import SwiftUI

struct ChatShare: View {
    let ref:CardRef
    let compact: Bool
    @Environment(Store.self) private var store
    @State private var showing = false
    init(_ ref:CardRef, compact: Bool = false) { self.ref = ref; self.compact = compact }
    var body: some View {
        if store.chat != nil && ref.valid && store.membership.members.count == 2 {
            Button { showing = true } label: {
                let label = Label("Поделиться в чате",systemImage:"bubble.left.and.bubble.right")
                if compact {
                    label.labelStyle(.iconOnly).imageScale(.large).minimumTapTarget()
                } else {
                    label.font(.subheadline.weight(.medium)).frame(minHeight: 44)
                }
            }.buttonStyle(.plain).foregroundStyle(Ink.gold).accessibilityIdentifier("share."+ref.type)
            .sheet(isPresented:$showing) {
                if let api = store.chat { CardPicker(api:api,source:ref).presentationDetents([.medium,.large]) }
            }
        }
    }
}

struct CardSummary: View {
    let item:LiveCard
    @Environment(Store.self) private var store
    @State private var image:UIImage?
    private var summary:String {
        guard item.ref.kind == .event else { return item.info }
        let parts = item.info.components(separatedBy:" · ")
        if parts.count > 1, parts[1] == "Весь день" { return parts.prefix(2).joined(separator:" · ") }
        guard parts.count >= 3, parts[2].hasPrefix("UTC"), let date = Dates.parse(item.date) else { return item.info }
        let minutes = TimeZone.current.secondsFromGMT(for:date) / 60
        let offset = String(format:"UTC%@%02d:%02d", minutes < 0 ? "-" : "+", abs(minutes)/60, abs(minutes)%60)
        return parts[2].replacingOccurrences(of:"−",with:"-") == offset ? parts[0] : parts.prefix(3).joined(separator:" · ")
    }
    var body: some View {
        VStack(alignment:.leading,spacing:6) {
            Label(item.ref.kind?.title ?? "Из TWO",systemImage:"square.stack").font(.caption.weight(.medium))
            if item.preview != nil {
                Group {
                    if let image { Image(uiImage:image).resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius:12)) }
                    else { Image(systemName:"photo").foregroundStyle(Ink.detail) }
                }.frame(maxWidth:.infinity).frame(height:150).accessibilityHidden(true)
            }
            Text(item.title).font(.headline)
            if !summary.isEmpty { Text(summary).font(.subheadline).foregroundStyle(Ink.detail) }
        }.frame(maxWidth:.infinity,alignment:.leading).multilineTextAlignment(.leading)
            .padding(12).background(Ink.paper,in:RoundedRectangle(cornerRadius:14))
            .task(id:item.preview) {
                image = nil
                guard let path = item.preview, let api = store.chat,
                      let file = try? await store.repository.picture(path),
                      let raster = try? await ImageDecode.raster(file.bytes,limit:540),
                      !Task.isCancelled, store.chat?.scope == api.scope else { return }
                image = UIImage(cgImage:raster)
            }
    }
}

struct CardPicker: View {
    let api:ChatAPI
    var conversation:String?
    var source:CardRef?
    var reply:ChatMessage?
    var sent: (String) -> Void = { _ in }
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var id = ""
    @State private var draft = ChatDraft()
    @State private var category:CardKind?
    @State private var query = ""
    @State private var selection:LiveCard?
    @State private var options = [LiveCard]()
    @State private var loading = false
    @State private var issue:String?

    var body: some View {
        @Bindable var message = draft
        NavigationStack {
            Page {
                if let issue { Issue(message:issue) }
                if loading { ProgressView() }
                if let selection {
                    CardSummary(item:selection)
                    Label("Доступно вам обоим",systemImage:"person.2").font(.footnote)
                    TextField("Комментарий",text:$message.text,axis:.vertical).textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("card.comment").disabled(draft.frozen)
                    Button(draft.pending == nil ? "Отправить в чат" : "Проверить и повторить") {
                        Task { await send() }
                    }.buttonStyle(ForestButton()).accessibilityIdentifier("card.send").disabled(draft.busy)
                    if source == nil && !draft.frozen {
                        Button("Выбрать другой объект") { self.selection = nil; Task { await load() } }
                    }
                } else if source == nil {
                    Picker("Категория",selection:$category) {
                        Text("Все категории").tag(nil as CardKind?)
                        ForEach(CardKind.allCases,id:\.self) { kind in Text(kind.title).tag(Optional(kind)) }
                    }.pickerStyle(.menu).onChange(of:category) { _,_ in Task { await load() } }.disabled(loading)
                    HStack {
                        TextField("Найти в TWO",text:$query)
                            .textFieldStyle(.roundedBorder)
                            .accessibilityIdentifier("card.query")
                            .onSubmit { Task { await load() } }
                        Button("Найти") { Task { await load() } }.frame(minHeight:44)
                    }.disabled(loading)
                    if !loading {
                        Text(options.isEmpty ? "Нет общих объектов по этому запросу" : "До 24 результатов · только доступное обоим")
                            .font(.caption).foregroundStyle(Ink.detail).accessibilityIdentifier("card.results")
                    }
                    ForEach(options) { item in
                        Button { Task { await preview(item.ref) } } label: { CardSummary(item:item) }
                            .buttonStyle(.plain).accessibilityIdentifier("card.option."+item.ref.type).disabled(loading)
                    }
                } else if !loading {
                    Button("Повторить") { Task { await load() } }
                }
            }
            .navigationTitle("Из TWO").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement:.cancellationAction) { Button("Отмена") { dismiss() }.disabled(draft.busy) } }
            .task { await load() }
            .interactiveDismissDisabled(draft.busy)
        }
    }

    private func load() async {
        guard !loading else { return }
        loading = true; issue = nil; options = []
        defer { loading = false }
        do {
            if let conversation { id = conversation } else { id = try await api.current() }
            if let source { await preview(source) }
            else { options = try await api.pick(id,category:category,query:query) }
        } catch { await fail(error) }
    }
    private func preview(_ ref:CardRef) async {
        loading = true; issue = nil
        defer { loading = false }
        do {
            guard let item = try await api.resolve(id,[ref])[ref] else { throw Failure.missing }
            selection = item
        } catch { await fail(error) }
    }
    private func send() async {
        guard let selection, !draft.busy else { return }
        do {
            if draft.pending == nil { draft.reply = reply }
            let item = try await draft.submit(api,id,card:selection.ref)
            sent(item.id)
            store.successes += 1
            dismiss()
        } catch { await fail(error) }
    }
    private func fail(_ error:Error) async {
        selection = nil; options = []
        if draft.pending != nil && (error as? Failure) != .blocked {
            // Keep the transaction, not stale source content.
            if let ref = draft.pending?.card { selection = LiveCard(ref:ref,title:"Отправка не подтверждена",info:"") }
        }
        issue = error as? Failure == .missing ? "Объект больше недоступен" : Failure.message(error)
        await store.handle(error)
    }
}

struct SharedPhoto: View {
    let id:String
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var opened = true
    var body: some View {
        Loaded(fetch:{ try await store.repository.photo(id:id) }) { photo in
            if photo.visibility == "shared" {
                Button("Открыть фотографию") { opened = true }
                    .fullScreenCover(isPresented:$opened,onDismiss:{ dismiss() }) {
                        PhotoViewer(photos:[photo],albums:[],initial:id,albumID:nil)
                    }
            } else { Text("Объект больше недоступен") }
        }
    }
}
