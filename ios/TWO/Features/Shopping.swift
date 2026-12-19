import SwiftUI

struct ShoppingLists: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var phase
    var home = false
    var selected: String?
    @State private var refresh = 0
    @State private var manage = false

    @State private var summary:NamedLists?
    @State private var summaryFailed = false

    var body: some View {
        if home {
            VStack(alignment:.leading,spacing:12) {
                let active = summary?.lists.filter { ($0.itemCount ?? 0) > ($0.purchasedCount ?? 0) } ?? []
                if !active.isEmpty {
                    Text("Покупки").editorial(.title2)
                    rows(Array(active.prefix(4)))
                    NavigationLink("Все списки",value:Destination.module(.shopping)).minimumTapTarget()
                } else if summaryFailed {
                    NavigationLink("Открыть покупки и повторить загрузку",value:Destination.module(.shopping)).minimumTapTarget()
                }
            }
            .task(id:"\(phase)-\(store.revision)") {
                while phase == .active && !Task.isCancelled {
                    do {
                        let value = try await store.repository.get(.shopping,as:NamedLists.self)
                        try Task.checkCancellation()
                        summary = value
                        summaryFailed = false
                    } catch is CancellationError { return }
                    catch {
                        guard !Task.isCancelled else { return }
                        summary = nil
                        summaryFailed = true
                        await store.handle(error)
                    }
                    do { try await Task.sleep(for:.seconds(30)) } catch { return }
                }
            }
        } else { catalog }
    }

    private var catalog:some View {
        Loaded(refreshToken:refresh,fetch:{ try await store.repository.get(.shopping,as:NamedLists.self) }) { data in
            if let selected {
                if let list = data.lists.first(where:{ $0.id == selected }) {
                    Entries(module:.shopping, shoppingList:list, refresh:refresh)
                } else {
                    ContentUnavailableView {
                        Label("Список недоступен",systemImage:"basket")
                    } actions: {
                        NavigationLink("Все списки",value:Destination.module(.shopping))
                    }
                }
            } else {
                Page {
                    if data.lists.isEmpty {
                        EmptyPanel(icon:"basket",title:"Первый список",message:"Соберите покупки для дома или поездки.",button:"Создать список") { manage = true }
                    }
                    Button { manage = true } label: {
                        Label("Управление списками",systemImage:"list.bullet")
                            .frame(maxWidth:.infinity,minHeight:44).contentShape(Rectangle())
                    }.buttonStyle(SoftButton()).accessibilityIdentifier("lists.manage").disabled(store.offline)
                    rows(data.lists)
                }.navigationTitle("Покупки")
                .sheet(isPresented:$manage) { ListManager(resource:.shopping) }
            }
        }
        .task(id:phase) {
            guard phase == .active else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(for:.seconds(15)) } catch { break }
                if !store.offline && !store.busy && !manage { refresh += 1 }
            }
        }
    }

    private func rows(_ values: [NamedList]) -> some View {
        ForEach(values) { list in
            NavigationLink(value:Destination.shoppingList(list.id)) {
                VStack(alignment:.leading,spacing:10) {
                    Row(icon:"basket",title:list.name)
                    if let total = list.itemCount, let done = list.purchasedCount {
                        ProgressView(value:Double(done),total:Double(max(1,total))).tint(Ink.forest)
                        Text("Осталось \(max(0,total-done)) · Куплено \(done) из \(total)")
                            .font(.subheadline).foregroundStyle(Ink.detail)
                    }
                }.card().accessibilityElement(children:.combine)
            }.buttonStyle(.plain).accessibilityIdentifier("shopping.list." + list.id)
        }
    }
}

struct ProductEditor: View {
    @Environment(Store.self) private var store
    let list: NamedList
    @State private var draft: ProductDraft
    @State private var showDetails: Bool
    init(list:NamedList, item:Entry?) {
        self.list = list
        let initial = ProductDraft(item)
        _draft = State(initialValue:initial)
        _showDetails = State(initialValue:!initial.price.isEmpty || !initial.purchaseDate.isEmpty || !initial.store.isEmpty)
    }

    var body: some View {
        Editor(title:draft.original == nil ? "Новый товар" : "Изменить товар",
               valid:!draft.title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,save:{
            let body = try draft.payload(list:list)
            try await store.change(.entries,draft.original == nil ? .post : .patch,body)
        }) {
            Section(list.name) {
                TextField("Название",text:$draft.title).accessibilityIdentifier("product.title")
                TextField("Количество",text:$draft.quantity).accessibilityIdentifier("product.quantity")
            }
            DisclosureGroup("Дополнительно", isExpanded:$showDetails) {
                TextField("Цена · " + (draft.original?.field("currency","RUB") ?? "RUB"),text:$draft.price)
                    .keyboardType(.decimalPad).accessibilityIdentifier("product.price")
                Toggle("Дата покупки",isOn:Binding(get:{ !draft.purchaseDate.isEmpty },set:{
                    draft.purchaseDate = $0 ? Dates.day(Date()) : ""
                }))
                if !draft.purchaseDate.isEmpty {
                    DatePicker("Купить",selection:Binding(get:{ Dates.parse(draft.purchaseDate) ?? Date() },
                        set:{ draft.purchaseDate = Dates.day($0) }),displayedComponents:.date)
                }
                TextField("Магазин",text:$draft.store).accessibilityIdentifier("product.store")
            }
        }
    }
}
