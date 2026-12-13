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
    let id = UUID()
}

struct Finance: View {
    @Environment(Store.self) private var store
    let tripID: String?
    @State private var period = "month"
    @State private var selection: PaymentSelection?

    private func name(_ id: String?, _ ledger: Ledger) -> String {
        ledger.members.first { $0.id == id }?.displayName ?? "Участник"
    }

    var body: some View {
        Loaded(key: period, fetch: {
            var query = ["period": period]
            query["tripId"] = tripID
            return try await store.repository.get(.finance, query: query, as: Ledger.self)
        }) { book in
            Page {
                Picker("Период", selection: $period) {
                    Text("Месяц").tag("month")
                    Text("Год").tag("year")
                    Text("Всё время").tag("all")
                }.pickerStyle(.segmented).accessibilityIdentifier("finance.period")
                Kicker("Баланс")
                ForEach(book.balances.indices, id: \.self) { i in
                    let b = book.balances[i]
                    Row(icon: "equal.circle", title: name(b.userId, book), detail: b.amount.text + " " + b.currency).card()
                }
                if book.balances.isEmpty { Text("Нет расчётов за период").foregroundStyle(.secondary) }
                if !book.budgets.isEmpty { Kicker("Бюджеты") }
                ForEach(book.budgets) { row($0, .budget, book) }
                if !book.expenses.isEmpty { Kicker("Расходы") }
                ForEach(book.expenses) { row($0, .expense, book) }
                if !book.settlements.isEmpty {
                    Kicker("Взаиморасчёты")
                    ForEach(book.settlements.indices, id: \.self) { i in
                        let s = book.settlements[i]
                        VStack {
                            Row(icon: "arrow.right", title: name(s.fromUserId, book) + " → " + name(s.toUserId, book),
                                detail: s.amount.text + " " + s.currency + " · " + Dates.label(s.settledOn))
                            if let id = s.id {
                                DeleteButton(title: "Удалить расчёт") {
                                    try await store.remove(.finance, id: id, extra: ["kind":"settlement"])
                                }
                            }
                        }.card()
                    }
                }
            }
            .toolbar {
                Menu("Добавить", systemImage: "plus") {
                    ForEach(TransactionType.allCases) { type in
                        if type != .settlement || (book.members.count == 2 && tripID == nil) {
                            Button(type.name) { selection = PaymentSelection(kind: type) }
                        }
                    }
                }
            }
            .sheet(item: $selection) { PaymentEditor(selection: $0, ledger: book, tripID: tripID, payer: store.userID) }
        }.navigationTitle("Финансы")
    }

    private func row(_ value: Payment, _ kind: TransactionType, _ ledger: Ledger) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(value.title ?? value.name ?? "").editorial(.title3)
            Text(value.amount.text + " " + value.currency).font(.headline.monospacedDigit())
            if kind == .expense {
                Text(name(value.paidBy, ledger) + " · " + Dates.label(value.paidOn))
                Text([value.category,value.comment].compactMap { $0 }.joined(separator: " · ")).font(.subheadline)
            } else {
                Text(Dates.label(value.startsOn) + " — " + Dates.label(value.endsOn))
                if let usage = value.usage {
                    ProgressView(value: min(100, max(0, Double(usage["percent"]?.text ?? "") ?? 0)), total: 100)
                        .accessibilityLabel("Использовано")
                    Text("Остаток " + (usage["remaining"]?.text ?? "") + " " + value.currency)
                }
            }
            HStack {
                Button("Изменить") { selection = PaymentSelection(kind: kind, payment: value) }
                Spacer()
                DeleteButton(title: "Удалить") { try await store.remove(.finance, id: value.id, extra: ["kind":kind.id]) }
            }
        }.card()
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
                if item?.splitMethod == "percent", let points = Double(split["shareBasisPoints"]?.text ?? "") {
                    initial[user] = .number(points / 100)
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
        _data = State(initialValue: fields)
    }

    var body: some View {
        let f = FieldsForm(data: $data)
        let members = ledger.members.map { ($0.id, $0.displayName ?? "Участник") }
        Editor(title: selection.kind.name, save: save) {
            f.text("amount","Сумма").keyboardType(.decimalPad)
            f.text("currency","Валюта").textInputAutocapitalization(.characters)
            if selection.kind != .settlement { f.text("category","Категория") }
            switch selection.kind {
            case .expense:
                f.text("title","На что потратили")
                f.date("paidOn","Дата оплаты")
                f.choice("paidBy","Кто платил",members)
                f.choice("splitMethod","Как делить",[("equal","Поровну"),("payer","Всё на плательщика"),("percent","Проценты"),("amount","Суммы")])
                if ["amount","percent"].contains(data["splitMethod"]?.text ?? "") {
                    ForEach(ledger.members) { member in
                        FieldsForm(data: $shares).text(member.id,member.displayName ?? "Участник").keyboardType(.decimalPad)
                    }
                }
                f.text("comment","Комментарий")
            case .budget:
                f.text("name","Название")
                f.date("startsOn","С")
                f.date("endsOn","По")
            case .settlement:
                f.choice("fromUserId","Кто вернул деньги",members)
                f.date("settledOn","Дата расчёта")
                f.text("note","Примечание")
            }
        }
    }

    private func save() async throws {
        var request = data
        request["currency"] = .s(data["currency"]?.text.uppercased() ?? "")
        request["amount"] = .s(data["amount"]?.text.replacingOccurrences(of: ",", with: ".") ?? "")
        if selection.kind == .settlement {
            request["toUserId"] = .optional(ledger.members.first { $0.id != data["fromUserId"]?.text }?.id)
        }
        if ["amount","percent"].contains(data["splitMethod"]?.text ?? "") {
            request["distribution"] = .object(shares.mapValues { .s($0.text.replacingOccurrences(of: ",", with: ".")) })
        }
        try await store.change(.finance, selection.payment == nil ? .post : .patch, request)
    }
}
