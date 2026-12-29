import SwiftUI

private enum TransactionType: String, CaseIterable, Identifiable {
    case expense, budget, settlement
    var id: String { rawValue }
    var name: String {
        switch self {
        case .expense: return "Расход"
        case .budget: return "Бюджет"
        case .settlement: return "Взаиморасчёт"
        }
    }
}

private struct PaymentSelection: Identifiable {
    let kind: TransactionType
    var payment: Payment?
    var quick = false
    var planned: PlannedExpense?
    let id = UUID()
}

struct Finance: View {
    @Environment(Store.self) private var store
    let tripID: String?
    var focus: String?
    let report: Bool
    @State private var period = "month"
    init(tripID: String?, focus: String? = nil, report: Bool = false) {
        self.report = report
        self.tripID = tripID
        self.focus = focus
        _period = State(initialValue:focus == nil ? "month" : "all")
    }
    @State private var filter = ""
    @State private var participant = ""
    @State private var currency = ""
    @State private var selection: PaymentSelection?

    private func name(_ id: String?, _ ledger: Ledger) -> String {
        ledger.members.first { $0.id == id }?.displayName ?? "Участник"
    }

    var body: some View {
        if tripID == nil && focus == nil && !report && !store.offline {
            FinancePlanner()
        } else {
            accounting
        }
    }

    private var accounting: some View {
        Loaded(key: period, fetch: {
            var query = ["period": period]
            query["tripId"] = tripID
            return try await store.repository.get(.finance, query: query, as: Ledger.self)
        }) { book in
            let rows = book.expenses.filter {
                (filter.isEmpty || filter == $0.category) && (participant.isEmpty || participant == $0.paidBy) &&
                (currency.isEmpty || currency == $0.currency)
            }
            Page {
                if let focus {
                    if let payment = book.expenses.first(where:{ $0.id == focus }) {
                        Kicker("Выбранный расход")
                        row(payment,.expense,book)
                    } else { Issue(message:"Расход недоступен или за пределами выбранного периода и последних 200 записей.") }
                }
                Picker("Период", selection: $period) {
                    Text("Месяц").tag("month")
                    Text("Год").tag("year")
                    Text("Всё время").tag("all")
                }.pickerStyle(.segmented).accessibilityIdentifier("finance.period")
                if book.expenses.count >= 200 {
                    Text("В расчёте только последние 200 расходов. Баланс может быть неполным.").font(.footnote)
                }
                if !book.expenses.isEmpty {
                    DisclosureGroup("Фильтры отчёта") {
                        Picker("Оплатил", selection:$participant) {
                            Text("Все").tag("")
                            ForEach(book.members) { Text(name($0.id,book)).tag($0.id) }
                        }
                        Picker("Валюта",selection:$currency) {
                            Text("Все").tag("")
                            ForEach(Set(book.expenses.map(\.currency)).sorted(),id:\.self) { Text($0).tag($0) }
                        }
                        Picker("Категория", selection:$filter) {
                            Text("Все").tag("")
                            ForEach(Set(book.expenses.compactMap(\.category)).sorted(),id:\.self) { Text($0).tag($0) }
                        }
                    }.frame(minHeight:44)
                }
                if !filter.isEmpty || !participant.isEmpty || !currency.isEmpty {
                    Button("Сбросить фильтры · \(rows.count) расходов") { reset() }.buttonStyle(SoftButton())
                }
                if book.expenses.isEmpty {
                    EmptyPanel(icon: "wallet.bifold", title: "Расходы за период", message: "Добавьте первую покупку. Здесь появятся суммы каждого участника, категории и баланс по валютам.",
                               button: store.readOnly ? nil : "Добавить расход") { selection = PaymentSelection(kind: .expense) }
                } else if let groups = try? ExpenseBreakdown.group(rows) {
                    if report {
                        reportSummary(groups, book)
                        Button("Записать расход", systemImage: "plus") {
                            selection = PaymentSelection(kind: .expense, quick: true)
                        }.buttonStyle(ForestButton()).disabled(store.readOnly)
                        if !rows.isEmpty {
                            Text("Покупки").editorial()
                            ForEach(rows) { payment in
                                DisclosureGroup {
                                    row(payment, .expense, book)
                                } label: {
                                    HStack {
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text(payment.title ?? payment.category ?? "Расход").font(
                                                .body.weight(.medium))
                                            Text(Dates.label(payment.paidOn) + " · " + name(payment.paidBy, book))
                                                .font(.footnote).foregroundStyle(Ink.detail)
                                        }
                                        Spacer()
                                        Text(ExpenseBreakdown.display(payment.amount, currency: payment.currency))
                                            .font(.subheadline.monospacedDigit())
                                    }.frame(minHeight: 48).foregroundStyle(Ink.text)
                                }
                                Divider()
                            }
                        } else {
                            Text("Нет покупок с такими фильтрами.").font(.subheadline)
                        }
                    } else {
                        ForEach(groups) { group in breakdown(group, book) }
                    }
                } else {
                    Issue(message: "Не удалось рассчитать итог. Проверьте суммы в истории.")
                }
                if tripID != nil { Text("Итоги поездки учитывают только её расходы. Общий баланс и взаиморасчёты доступны в финансах пары.").font(.footnote) }
                if tripID == nil && !book.balances.isEmpty {
                    Kicker("Баланс за период")
                    Text(tripID == nil ? "Без фильтров отчёта" : "Включает все взаиморасчёты пары за период").font(.footnote)
                }
                ForEach((tripID == nil ? book.balances : []).indices, id: \.self) { i in
                    let b = book.balances[i]
                    Row(icon: "equal.circle", title: name(b.userId, book), detail: ExpenseBreakdown.display(b.amount, currency: b.currency)).card()
                }
                if !book.budgets.isEmpty { Kicker("Бюджеты") }
                if book.budgets.count >= 100 { Text("Показано до 100 бюджетов.").font(.footnote) }
                ForEach(book.budgets) { row($0, .budget, book) }
                if !report && !rows.isEmpty {
                    Text("История").editorial()
                    ForEach(rows) { row($0, .expense, book) }
                }
                if tripID == nil && !book.settlements.isEmpty {
                    Kicker("Взаиморасчёты")
                    ForEach(book.settlements.indices, id: \.self) { i in
                        let s = book.settlements[i]
                        VStack {
                            Row(icon: "arrow.right", title: name(s.fromUserId, book) + " → " + name(s.toUserId, book),
                                detail: ExpenseBreakdown.display(s.amount, currency: s.currency) + " · " + Dates.label(s.settledOn))
                            if let note = s.note,!note.isEmpty { Text(note).font(.footnote) }
                            if let id = s.deletionID {
                                DeleteButton(title: "Удалить расчёт", queuesOffline: true) {
                                    try await store.remove(.finance, id: id, extra: ["kind":"settlement"])
                                }
                            }
                        }.card()
                    }
                }
            }
            .onChange(of: period) { _, _ in reset() }
            .toolbar {
                Menu("Добавить", systemImage: "plus") {
                    ForEach(TransactionType.allCases) { type in
                        if type != .settlement || (book.members.count == 2 && tripID == nil) {
                            Button(type.name) { selection = PaymentSelection(kind: type) }
                                .accessibilityIdentifier(type.id + ".new")
                        }
                    }
                }.disabled(store.readOnly).accessibilityIdentifier("finance.new")
            }
            .sheet(item: $selection) { PaymentEditor(selection: $0, ledger: book, tripID: tripID, payer: store.userID) }
        }.navigationTitle(report ? (store.membership.solo ? "Расходы" : "Расходы пары") : "Финансы")
    }

    private func reset() { filter = ""; currency = ""; participant = "" }

    private func reportSummary(_ groups: [ExpenseBreakdown], _ book: Ledger) -> some View {
        VStack(spacing: 12) {
            ForEach(groups) { group in
                Text(group.display(group.total)).editorial(.largeTitle).monospacedDigit()
                    .accessibilityIdentifier("finance.total")
            }
            Text("Покупки за период · Отдельно от плана").font(.footnote).foregroundStyle(Ink.detail)
            DisclosureGroup("По категориям и участникам") {
                ForEach(groups) { group in
                    ForEach(book.members) { member in
                        LabeledContent(name(member.id, book), value: group.display(group.paid[member.id] ?? 0))
                    }
                    Divider()
                    ForEach(group.categories.keys.sorted(), id: \.self) { category in
                        LabeledContent(category, value: group.display(group.categories[category] ?? 0))
                    }
                }
            }.font(.subheadline)
        }.card()
    }

    private func breakdown(_ group: ExpenseBreakdown, _ book: Ledger) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Kicker("Всего потратили")
            Text(group.display(group.total)).editorial(.largeTitle).monospacedDigit()
                .accessibilityIdentifier("finance.total")
            ForEach(book.members) { member in
                LabeledContent(name(member.id, book), value: group.display(group.paid[member.id] ?? 0))
            }
            Divider()
            ForEach(group.categories.keys.sorted(), id: \.self) { category in
                let value = group.categories[category] ?? 0
                LabeledContent(category, value: group.display(value)).font(.subheadline)
                ProgressView(value: NSDecimalNumber(decimal: value / group.total).doubleValue)
                    .accessibilityHidden(true)
            }
        }.card()
    }

    private func row(_ value: Payment, _ kind: TransactionType, _ ledger: Ledger) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ViewThatFits(in:.horizontal) {
                HStack {
                    Text(value.title ?? value.name ?? "").font(.headline).fixedSize()
                    Spacer()
                    Text(ExpenseBreakdown.display(value.amount,currency:value.currency)).font(.headline.monospacedDigit()).fixedSize()
                }
                VStack(alignment:.leading) {
                    Text(value.title ?? value.name ?? "").font(.headline)
                    Text(ExpenseBreakdown.display(value.amount,currency:value.currency)).font(.headline.monospacedDigit())
                }
            }
            if kind == .expense {
                if let parts = value.splits, !parts.isEmpty {
                    DisclosureGroup("Доли участников") {
                        ForEach(parts.indices, id: \.self) { i in
                            LabeledContent(name(parts[i]["userId"]?.text, ledger),
                                           value: parts[i]["amount"].map { ExpenseBreakdown.display($0, currency: value.currency) } ?? "—")
                        }
                    }
                }
                if let trip = value.tripId, tripID == nil { NavigationLink("Открыть поездку", value: Destination.trip(trip)) }
                ChatShare(CardRef(.expense,value.id))
                Text(name(value.paidBy, ledger) + " · " + Dates.label(value.paidOn))
                Text([value.category,value.comment].compactMap { $0 }.joined(separator: " · ")).font(.subheadline)
            } else {
                Text(Dates.label(value.startsOn) + " — " + Dates.label(value.endsOn))
                if let usage = value.usage {
                    ProgressView(value: min(100, max(0, Double(usage["percent"]?.text ?? "") ?? 0)), total: 100)
                        .accessibilityLabel("Использовано")
                    if let left = usage["remaining"] { Text("Остаток " + ExpenseBreakdown.display(left,currency:value.currency)) }
                }
            }
            HStack {
                Button("Изменить") { selection = PaymentSelection(kind: kind, payment: value) }.buttonStyle(TextAction()).accessibilityIdentifier("expense.edit")
                Spacer()
                DeleteButton(title: "Удалить", context: "«" + (value.title ?? value.name ?? kind.name) + "» исчезнет из общих финансов.", queuesOffline: true) { try await store.remove(.finance, id: value.id, extra: ["kind":kind.id]) }
            }
        }.card()
    }
}

struct QuickExpense: View {
    let ledger: Ledger
    let payer: String
    var planned: BudgetSchedule.Entry?
    var planRevision: String?

    var body: some View {
        let linked = planned.flatMap { entry in planRevision.map { PlannedExpense(entry: entry, revision: $0) } }
        PaymentEditor(
            selection: PaymentSelection(kind: .expense, quick: true, planned: linked),
            ledger: ledger, tripID: nil, payer: payer)
    }
}

private struct PaymentEditor: View {
    let selection: PaymentSelection
    let ledger: Ledger
    @State private var data: Fields
    @State private var shares: Fields = [:]
    @Environment(Store.self) private var store

    init(selection: PaymentSelection, ledger: Ledger, tripID: String?, payer: String) {
        self.selection = selection
        self.ledger = ledger
        let item = selection.payment
        let today = Dates.day(Date())
        var fields: Fields = ["kind":.s(selection.kind.id), "id":.optional(item?.id),
            "currency":.s(item?.currency ?? "RUB"), "amount":.s(item?.amount.text ?? "")]
        if selection.kind != .settlement {
            fields["tripId"] = .optional(item?.tripId ?? tripID)
            fields["category"] = .s(item?.category ?? (selection.kind == .expense ? "Прочее" : ""))
        }
        switch selection.kind {
        case .expense:
            fields["paidBy"] = .s(item?.paidBy ?? payer)
            fields["paidOn"] = .s(item?.paidOn ?? today)
            fields["title"] = .s(item?.title ?? "")
            fields["comment"] = .s(item?.comment ?? "")
            fields["splitMethod"] = .s(item?.splitMethod ?? "equal")
            var initial: Fields = [:]
            for split in item?.splits ?? [] {
                guard let user = split["userId"]?.text else { continue }
                if item?.splitMethod == "percent", let points = Decimal(string:split["shareBasisPoints"]?.text ?? "") {
                    initial[user] = .s((points / 100).description)
                } else { initial[user] = split["amount"] }
            }
            _shares = State(initialValue: initial)
        case .budget:
            fields["name"] = .s(item?.name ?? "")
            fields["startsOn"] = .s(item?.startsOn ?? today)
            fields["endsOn"] = .s(item?.endsOn ?? Dates.day(Dates.range(containing: Date()).end.addingTimeInterval(-1)))
        case .settlement:
            fields["fromUserId"] = .s(payer)
            fields["settledOn"] = .s(today)
        }
        if selection.quick {
            fields["category"] = selection.planned == nil ? "Продукты" : "Дом"
            if let planned = selection.planned {
                let entry = planned.entry
                fields["amount"] = .s(NSDecimalNumber(decimal: Decimal(-entry.value) / 100).stringValue)
                fields["title"] = .s(entry.title)
                fields["comment"] = .optional(entry.reference)
            }
        }
        _data = State(initialValue: fields)
    }

    @State private var details = false
    @Environment(\.dynamicTypeSize) private var type
    private let categories = [
        ("Продукты", "basket"), ("Кафе", "cup.and.saucer"), ("Такси", "car"),
        ("Дом", "house"), ("Другое", "ellipsis.circle"),
    ]

    private var quickForm: some View {
        let f = FieldsForm(data: $data)
        let members = ledger.members.map { ($0.id, $0.id == store.userID ? "Вы" : $0.displayName ?? "Партнёр") }
        let amount = f.value("amount")
        let category = f.value("category")
        let layout =
            type >= .xxLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10)) : AnyLayout(HStackLayout(spacing: 12))
        return Editor(title: "Новый расход", action: "Записать расход", pinnedAction: true, save: save) {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Сумма, ₽").font(.subheadline).foregroundStyle(Ink.detail)
                    TextField("0", text: amount).font(.largeTitle).monospacedDigit().keyboardType(.decimalPad)
                        .accessibilityLabel("Сумма в рублях").accessibilityIdentifier("expense.amount")
                }
            }
            Section("Категория") {
                LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: type.isAccessibilitySize ? 170 : 96), spacing: 8)],
                    alignment: .leading, spacing: 8
                ) {
                    ForEach(categories.indices, id: \.self) { i in
                        let option = categories[i]
                        let active = category.wrappedValue == option.0
                        Button {
                            category.wrappedValue = option.0
                        } label: {
                            Label(option.0, systemImage: option.1)
                                .font(.footnote.weight(.medium)).minimumScaleFactor(0.85)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .foregroundStyle(active ? Ink.paper : Ink.text)
                                .background(active ? Ink.gold : Ink.wash, in: RoundedRectangle(cornerRadius: 13))
                        }.buttonStyle(.plain).accessibilityAddTraits(active ? .isSelected : [])
                    }
                }
                .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                if let custom = ledger.categories?.filter({ name in !categories.contains { $0.0 == name } }),
                    !custom.isEmpty
                {
                    Menu {
                        ForEach(custom, id: \.self) { name in Button(name) { category.wrappedValue = name } }
                    } label: {
                        Text(
                            categories.contains { $0.0 == category.wrappedValue }
                                ? "Другие категории" : category.wrappedValue)
                    }
                }
            }
            Section {
                layout {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Кто платил").font(.footnote).foregroundStyle(Ink.detail)
                        f.choice("paidBy", "Кто платил", members).labelsHidden().pickerStyle(.menu)
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Как делить").font(.footnote).foregroundStyle(Ink.detail)
                        f.choice("splitMethod", "Как делить", [("equal", "Поровну"), ("payer", "На плательщика")])
                            .labelsHidden().pickerStyle(.menu)
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
                DisclosureGroup(isExpanded: $details) {
                    f.text("title", "На что потратили")
                    DatePicker(
                        "Дата покупки",
                        selection: Binding(
                            get: { Dates.parse(data["paidOn"]?.text) ?? Date() },
                            set: { data["paidOn"] = .s(Dates.day($0)) }), displayedComponents: .date)
                } label: {
                    Text("Название и дата")
                }
                if let reference = selection.planned?.entry.reference {
                    Text("Комментарий для двоих\n" + reference).font(.footnote).foregroundStyle(Ink.detail)
                }
            } footer: {
                Text(
                    ledger.members.count == 1
                        ? "Расход сохранится отдельно от плана." : "Расход увидите оба. План останется прежним.")
            }
        }
        .onAppear { if selection.planned != nil { details = true } }
    }

    var body: some View {
        if selection.quick { quickForm } else { fullForm }
    }

    @ViewBuilder private var fullForm: some View {
        let f = FieldsForm(data: $data)
        let members = ledger.members.map { ($0.id, $0.displayName ?? "Участник") }
        Editor(title: selection.kind.name, save: save) {
            f.text("amount","Сумма").keyboardType(.decimalPad).accessibilityIdentifier("expense.amount")
            f.text("currency","Валюта").textInputAutocapitalization(.characters)

            switch selection.kind {
            case .expense:
                f.choice("paidBy","Кто платил",members)
                f.choice("splitMethod","Как делить",[("equal","Поровну"),("payer","Всё на плательщика"),("percent","Проценты"),("amount","Суммы")])
                if ["amount","percent"].contains(data["splitMethod"]?.text ?? "") {
                    ForEach(ledger.members) { member in
                        FieldsForm(data: $shares).text(member.id,member.displayName ?? "Участник").keyboardType(.decimalPad)
                    }
                }
                f.text("title","На что потратили").accessibilityIdentifier("expense.title")
                f.date("paidOn","Дата оплаты")
            case .budget:
                f.text("name","Название")
                f.date("startsOn","С")
                f.date("endsOn","По")
            case .settlement:
                f.choice("fromUserId","Кто вернул деньги",members)
                f.date("settledOn","Дата расчёта")
                f.text("note","Примечание")
            }
            if selection.kind != .settlement {
                HStack {
                    f.text("category","Категория")
                    if let categories = ledger.categories, !categories.isEmpty {
                        Menu {
                            ForEach(categories,id:\.self) { name in Button(name) { data["category"] = .s(name) } }
                        } label: { Image(systemName: "chevron.down.circle").frame(width:44,height:44) }
                        .accessibilityLabel("Выбрать категорию")
                    }
                }
                let hasTrip = !(data["tripId"]?.text ?? "").isEmpty
                let hasComment = !(data["comment"]?.text ?? "").isEmpty
                let title = selection.kind == .expense ? "Поездка и комментарий" : "Поездка"
                DisclosureGroup(title + (hasTrip || hasComment ? " · заполнено" : "")) {
                    Loaded(fetch: { try await store.repository.get(.trips,as:TripsList.self) }) { result in
                        let selected = data["tripId"]?.text ?? ""
                        let trips = result.trips.filter { $0.status != "archived" || $0.id == selected }
                        if !trips.isEmpty {
                            Picker("Поездка",selection:Binding(get:{selected},set:{data["tripId"] = .optional($0)})) {
                                Text("Без поездки").tag("")
                                ForEach(trips) { Text($0.title).tag($0.id) }
                            }
                        }
                    }
                    if selection.kind == .expense { f.text("comment","Комментарий") }
                }
            }
        }
    }

    private func save() async throws {
        var request = data
        request["currency"] = .s(data["currency"]?.text.uppercased() ?? "")
        request["amount"] = .s(data["amount"]?.text.replacingOccurrences(of: ",", with: ".") ?? "")
        guard let amount = request["amount"]?.text, amount.range(of: #"^\d{1,14}(\.\d{1,4})?$"#, options: .regularExpression) != nil,
              let decimal = Decimal(string: amount), decimal > 0 else {
            throw Failure.input("Введите положительную сумму с точностью до четырёх знаков.")
        }
        if selection.quick && (request["title"]?.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            request["title"] = request["category"]
        }
        if let planned = selection.planned {
            guard request["paidOn"]?.text.hasPrefix(planned.entry.month + "-") == true else {
                throw Failure.input("Дата покупки должна быть в месяце платежа.")
            }
            let session = store.sessionID
            let response = try await store.client.raw(FinanceFeed.path)
            let plans = try JSONDecoder().decode(BudgetReply.self, from: response.data)
            let ledger: Ledger = try await store.repository.get(.finance, query: ["period": "month"])
            guard store.sessionID == session else { throw CancellationError() }
            try planned.validate(
                plans: plans, ledger: ledger, viewer: store.userID, today: Dates.day(Date()),
                paidOn: request["paidOn"]?.text ?? "")
        }
        if selection.kind == .settlement {
            request["toUserId"] = .optional(ledger.members.first { $0.id != data["fromUserId"]?.text }?.id)
        }
        if ["amount","percent"].contains(data["splitMethod"]?.text ?? "") {
            request["distribution"] = .object(try ExpenseShares.validated(shares,ids:ledger.members.map(\.id),
                method:data["splitMethod"]?.text ?? "",amount:decimal))
        }
        try await store.change(.finance, selection.payment == nil ? .post : .patch, request)
    }
}
