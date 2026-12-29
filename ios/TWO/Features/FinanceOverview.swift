import SwiftUI

private typealias Plan = BudgetSchedule

func roubles(_ value: Int) -> String {
    (Decimal(value) / 100).formatted(
        .currency(code: "RUB").precision(.fractionLength(0...2)).locale(Locale(identifier: "ru_RU")))
}

func monthTitle(_ key: String) -> String {
    guard let date = Dates.parse(key + "-01") else { return key }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "ru_RU")
    formatter.dateFormat = "LLLL yyyy"
    return formatter.string(from: date).capitalized
}

struct FinanceLoader: ViewModifier {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var phase
    @State private var day = Dates.day(Date())

    func body(content: Content) -> some View {
        content
            .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
                day = Dates.day(Date())
            }
            .task(id: "\(store.sessionID):\(store.revision):\(day):\(store.offline):\(phase)") {
                if store.offline {
                    store.finance.clear()
                    return
                }
                guard phase == .active else { return }
                day = Dates.day(Date())
                await store.finance.refresh(store, day: day)
            }
    }
}

private struct MoneyVisibility: View {
    @Environment(Store.self) private var store
    var body: some View {
        let feed = store.finance
        Button {
            feed.hidden.toggle()
        } label: {
            Image(systemName: feed.hidden ? "eye.slash" : "eye")
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(feed.hidden ? "Показать суммы" : "Скрыть суммы")
        .accessibilityIdentifier("finance.visibility")
    }
}

private func shortDay(_ date: String, relative: Bool = true) -> String {
    guard let day = Dates.parse(date) else { return date }
    if relative {
        if Dates.calendar().isDateInToday(day) { return "Сегодня" }
        if Dates.calendar().isDateInTomorrow(day) { return "Завтра" }
    }
    let f = DateFormatter()
    f.locale = Locale(identifier: "ru_RU")
    f.dateFormat = "d MMMM"
    return f.string(from: day)
}

func plannedAmount(_ m: BudgetSchedule.Month, plan: BudgetSchedule, hidden: Bool) -> String {
    if hidden { return "••• ₽" }
    return (plan.bills.contains(where: { $0.approx }) ? "≈ " : "") + roubles(abs(m.total))
}

struct PlanSelection: Identifiable {
    let id = UUID()
    let data: BudgetReply
    let shared: Bool
    var offset = 0
    var mode: Mode = .overview
    enum Mode {
        case choose
        case overview
        case days
        case edit
        case payment(BudgetSchedule.Entry)
        case change(BudgetSchedule.Entry)
    }
}

private struct PlanningSheet: View {
    let selection: PlanSelection

    var body: some View {
        if case .payment(let entry) = selection.mode {
            PlannedPayment(selection: selection, entry: entry)
        } else {
            BudgetWizard(selection: selection)
        }
    }
}

struct HomeFinance: View {
    @Environment(Store.self) private var store
    @Environment(Navigator.self) private var nav
    @Environment(\.dynamicTypeSize) private var type
    let spending: [Summary.Spending]
    @State private var selected: PlanSelection?

    private var feed: FinanceFeed { store.finance }

    var body: some View {
        Group {
            if store.offline {
                Label("Финансы · Нет сети", systemImage: "wifi.slash").font(.footnote)
                    .foregroundStyle(Ink.detail).frame(minHeight: 44)
            } else if let reply = feed.plans, reply.viewer == store.userID {
                if let plan = reply.couple?.plan {
                    strip(plan, reply)
                } else if reply.personal != nil {
                    link("Личный бюджет", "План сохранён · Суммы скрыты", icon: "lock")
                } else if let amount = spending.first {
                    HStack {
                        link(
                            "Расходы за месяц",
                            feed.hidden
                                ? "•••"
                                : spending.count == 1
                                    ? ExpenseBreakdown.display(amount.amount, currency: amount.currency) : "По валютам",
                            icon: "wallet.pass")
                        MoneyVisibility()
                    }
                } else {
                    link("Финансы", "Создать план", icon: "wallet.pass")
                }
            } else if feed.planError != nil {
                Button("Бюджет не загрузился · Повторить", systemImage: "arrow.clockwise") {
                    Task { await feed.refresh(store, day: Dates.day(Date()), force: true) }
                }.font(.footnote).minimumTapTarget()
            } else {
                ProgressView().frame(maxWidth: .infinity, minHeight: 46).accessibilityLabel("Загрузка бюджета")
            }
        }
        .padding(.vertical, 7)
        .overlay(alignment: .bottom) { Divider() }
        .sheet(item: $selected) { PlanningSheet(selection: $0) }
    }

    private func link(_ title: String, _ detail: String, icon: String) -> some View {
        NavigationLink(value: Destination.finance(nil)) {
            Row(icon: icon, title: title, detail: detail)
        }.buttonStyle(.plain)
    }

    private func strip(_ plan: Plan, _ data: BudgetReply) -> some View {
        let today = Dates.day(Date())
        let m = plan.overview(on: today)
        let payment = plan.nextPayment(on: today, recorded: feed.recorded)
        let future = m.key > String(today.prefix(7))
        let label =
            m.total < 0
            ? "Не хватает по плану"
            : future
                ? "План с " + shortDay(m.key + "-01", relative: false) : "Остаток по плану"
        let vertical = type.isAccessibilitySize || type >= .xxLarge
        let layout =
            vertical ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        return HStack(spacing: 4) {
            layout {
                Button {
                    feed.personal = false
                    nav.push(.finance(nil))
                } label: {
                    cell(label, plannedAmount(m, plan: plan, hidden: feed.hidden), danger: m.total < 0)
                }.accessibilityIdentifier("home.finance.plan")
                if !vertical { Divider().frame(height: 32) }
                if let payment {
                    Button {
                        selected = PlanSelection(data: data, shared: true, mode: .payment(payment))
                    } label: {
                        cell(
                            shortDay(payment.date) + " · " + payment.title,
                            feed.hidden ? "••• ₽" : roubles(-payment.value))
                    }.accessibilityIdentifier("home.finance.next")
                } else {
                    cell("Платежи", "Нет ближайших")
                }
            }
            MoneyVisibility().foregroundStyle(Ink.detail)
        }.buttonStyle(.plain)
    }

    private func cell(_ title: String, _ amount: String, danger: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.footnote).foregroundStyle(Ink.detail).lineLimit(type.isAccessibilitySize ? nil : 1)
            Text(amount).font(.callout.weight(.semibold)).monospacedDigit()
                .foregroundStyle(danger ? Ink.danger : Ink.text).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading).contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

struct FinancePlanner: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var type
    @State private var selected: PlanSelection?
    @State private var offset = 0
    @State private var marking = false
    @State private var markError: String?
    @State private var expanded = false
    @State private var adding = false
    private var feed: FinanceFeed { store.finance }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if store.offline {
                    Text("Чтобы открыть финансы, подключитесь к сети.").foregroundStyle(Ink.detail)
                } else {
                    if let data = feed.plans, data.viewer == store.userID {
                        overview(data)
                    } else if let error = feed.planError {
                        retry(error)
                    } else {
                        ProgressView().frame(maxWidth: .infinity, minHeight: 140)
                    }
                    if store.membership.couple != nil && (feed.plans?.couple == nil || !feed.personal) {
                        expenses
                    }
                }
            }.padding(.horizontal, Ink.gutter).padding(.top, 10).padding(.bottom, 32)
                .frame(maxWidth: 720).frame(maxWidth: .infinity)
        }
        .paper().navigationTitle("Финансы").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) { Text("Финансы").editorial(.title3) }
            ToolbarItem(placement: .topBarTrailing) { MoneyVisibility() }
        }
        .modifier(FinanceLoader())
        .refreshable { await store.finance.refresh(store, day: Dates.day(Date()), force: true) }
        .onChange(of: feed.personal) { _, _ in offset = 0 }
        .sheet(item: $selected) { PlanningSheet(selection: $0) }
        .sheet(isPresented: $adding) {
            if let ledger = feed.ledger { QuickExpense(ledger: ledger, payer: store.userID) }
        }
    }

    private func retry(_ error: String) -> some View {
        VStack(alignment: .leading) {
            Issue(message: error)
            Button("Повторить") { Task { await feed.refresh(store, day: Dates.day(Date()), force: true) } }
                .buttonStyle(SoftButton())
        }
    }

    @ViewBuilder private func obligations(_ month: Plan.Month, _ data: BudgetReply, _ shared: Bool) -> some View {
        let bills = month.entries.filter(\.canRecord)
        if !bills.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text("Обязательные платежи").editorial(.title3)
                Text(monthTitle(month.key) + " · Оплачено \(bills.filter { $0.paidOn != nil }.count) из \(bills.count)")
                    .font(.footnote).foregroundStyle(Ink.detail)
                let shown = expanded ? bills.count : min(bills.count, 4)
                ForEach(0..<shown, id: \.self) { i in
                    let entry = bills[i]
                    if i != 0 { Divider() }
                    HStack(spacing: 5) {
                        Button {
                            Task { await mark(entry, data, shared) }
                        } label: {
                            Image(systemName: entry.paidOn == nil ? "circle" : "checkmark.circle.fill")
                                .font(.title2).foregroundStyle(entry.paidOn == nil ? Ink.detail : Ink.gold)
                                .minimumTapTarget()
                        }
                        .accessibilityLabel((entry.paidOn == nil ? "Отметить оплату · " : "Отменить отметку · ") + entry.title)
                        .accessibilityIdentifier("finance.paid.\(i)")
                        Button { open(data, shared, .payment(entry)) } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(entry.title).font(.body.weight(.medium)).strikethrough(entry.paidOn != nil)
                                    Text(entry.paidOn.map { "Оплачено " + shortDay($0, relative: false) }
                                        ?? "До " + shortDay(entry.date, relative: false))
                                        .font(.footnote).foregroundStyle(Ink.detail)
                                }
                                Spacer(minLength: 4)
                                Text(money(-entry.value)).font(.subheadline.weight(.medium)).monospacedDigit()
                            }.multilineTextAlignment(.leading).frame(minHeight: 48).contentShape(Rectangle())
                        }
                    }.buttonStyle(.plain).disabled(marking || store.busy || store.offline || feed.hidden)
                }
                if bills.count > 4 {
                    Button(expanded ? "Свернуть" : "Все платежи · \(bills.count)") { expanded.toggle() }
                        .minimumTapTarget()
                }
                if let markError { Issue(message: markError) }
            }.padding(12).background(Ink.surface, in: RoundedRectangle(cornerRadius: 16))
        }
    }

    private func mark(_ entry: Plan.Entry, _ data: BudgetReply, _ shared: Bool) async {
        guard !marking, let key = entry.paymentKey,
            let original = shared ? data.couple : data.personal, data.viewer == store.userID else { return }
        let session = store.sessionID
        marking = true
        markError = nil
        defer { marking = false }
        let mark = BudgetPayment(viewer: data.viewer, scope: shared ? "couple" : "personal",
            association: shared ? data.association : nil, revision: original.revision,
            kind: key.kind, index: key.index, month: entry.month,
            markedOn: Dates.day(Date()), paid: entry.paidOn == nil)
        do {
            try await store.mutation {
                let response = try await store.client.raw(FinanceFeed.path, method: .patch,
                    body: try JSONEncoder().encode(mark))
                let result = try JSONDecoder().decode(BudgetReply.self, from: response.data)
                guard session == store.sessionID, result.viewer == store.userID else { throw CancellationError() }
                feed.saved(result, shared: shared, removed: false, in: store)
            }
        } catch {
            guard session == store.sessionID else { return }
            markError = Failure.message(error)
            await feed.refresh(store, day: Dates.day(Date()), force: true)
        }
    }

    private func scopeButton(personal: Bool) -> some View {
        let active = feed.personal == personal
        return Button {
            feed.personal = personal
        } label: {
            Label(personal ? "Личный" : "Общий", systemImage: personal ? "lock" : "person.2")
                .font(.subheadline.weight(active ? .semibold : .regular))
                .foregroundStyle(active ? Ink.text : Ink.detail)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(active ? Ink.forest : Color.clear, in: RoundedRectangle(cornerRadius: 12))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityIdentifier(personal ? "finance.personal" : "finance.shared")
    }

    @ViewBuilder private func overview(_ data: BudgetReply) -> some View {
        let shared = data.couple != nil && (data.personal == nil || !feed.personal)
        if let plan = (shared ? data.couple : data.personal)?.plan {
            if data.couple != nil && data.personal != nil {
                HStack(spacing: 3) {
                    scopeButton(personal: false)
                    scopeButton(personal: true)
                }
                .padding(3).background(Ink.surface, in: RoundedRectangle(cornerRadius: 15))
            } else {
                HStack {
                    Label(shared ? "Общий бюджет" : "Личный бюджет", systemImage: shared ? "person.2" : "lock")
                        .font(.subheadline.weight(.semibold))
                    Spacer()
                    if shared || data.association != nil {
                        Button(shared ? "Личный" : "Общий", systemImage: "plus") {
                            selected = PlanSelection(data: data, shared: !shared, mode: .choose)
                        }.font(.subheadline).minimumTapTarget().accessibilityIdentifier("finance.second")
                    }
                }
            }
            let m = plan.overview(on: Dates.day(Date()), offset: offset)
            let upcoming = m.upcoming(on: Dates.day(Date()), recorded: shared ? feed.recorded : [])
            forecast(plan, m, data, shared)
            if !shared {
                Label("Личный план видите только вы", systemImage: "lock").font(.footnote).foregroundStyle(Ink.detail)
            }
            if m.low < 0 {
                Button {
                    open(data, shared, .days)
                } label: {
                    let when =
                        m.gap == 0
                        ? "В начале месяца" : shortDay(m.key + String(format: "-%02d", m.gap), relative: false)
                    Label(when + " может не хватить " + money(-m.low), systemImage: "exclamationmark.circle")
                        .font(.subheadline).foregroundStyle(Ink.danger)
                }.minimumTapTarget().disabled(feed.hidden)
            }
            VStack(spacing: 0) {
                HStack {
                    Text(m.key == String(Dates.day(Date()).prefix(7)) ? "Ближайшие" : "В начале месяца").editorial()
                    Spacer()
                    Button("По дням", systemImage: "chevron.right") { open(data, shared, .days) }
                        .font(.subheadline).minimumTapTarget().disabled(feed.hidden).accessibilityIdentifier(
                            "finance.days")
                }
                if upcoming.isEmpty {
                    Text("В этом месяце больше нет записей по плану.").font(.subheadline)
                        .foregroundStyle(Ink.detail).frame(maxWidth: .infinity, alignment: .leading).padding(
                            .vertical, 12)
                }
                ForEach(Array(upcoming.prefix(2).indices), id: \.self) { i in
                    if i != 0 { Divider() }
                    let e = upcoming[i]
                    Button {
                        open(data, shared, .payment(e))
                    } label: {
                        entryRow(e, plan: plan, data: data)
                    }.buttonStyle(.plain).accessibilityIdentifier("finance.upcoming.\(i)")
                }
            }
            obligations(m, data, shared)
            Button("Изменить план", systemImage: "pencil") { open(data, shared, .edit) }
                .buttonStyle(SoftButton()).disabled(feed.hidden).accessibilityIdentifier("finance.edit")
            if !shared { goal(plan) }
        } else {
            VStack(alignment: .leading, spacing: 12) {
                Text("План на месяц").editorial()
                Text("Добавьте доходы и платежи, чтобы увидеть, сколько останется за месяц.").font(.subheadline)
                Button("Создать план") {
                    selected = PlanSelection(data: data, shared: data.association != nil, mode: .choose)
                }.buttonStyle(ForestButton()).accessibilityIdentifier("finance.setup")
            }.card()
        }
    }

    private func open(_ data: BudgetReply, _ shared: Bool, _ mode: PlanSelection.Mode) {
        selected = PlanSelection(data: data, shared: shared, offset: offset, mode: mode)
    }

    private func money(_ units: Int) -> String { feed.hidden ? "••• ₽" : roubles(units) }

    private func forecast(_ plan: Plan, _ m: Plan.Month, _ data: BudgetReply, _ shared: Bool) -> some View {
        let vertical = type >= .xxLarge
        let layout =
            vertical ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 6))
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Menu {
                    Picker("Месяц", selection: $offset) {
                        ForEach(0..<12, id: \.self) { i in
                            Text(monthTitle(Plan.month(plan.start, plan.first + i))).tag(i)
                        }
                    }
                } label: {
                    HStack(spacing: 5) {
                        Text(monthTitle(m.key))
                        Image(systemName: "chevron.down").font(.caption)
                    }
                    .font(.subheadline.weight(.medium)).frame(minHeight: 44)
                }.accessibilityIdentifier("finance.month")
                Spacer(minLength: 4)
                let future = plan.start > String(Dates.day(Date()).prefix(7))
                Label(
                    future ? "С " + shortDay(plan.start + "-01", relative: false) : "План активен",
                    systemImage: "checkmark.circle"
                )
                .font(.caption).foregroundStyle(Ink.detail)
            }
            Button {
                open(data, shared, .overview)
            } label: {
                VStack(alignment: .leading, spacing: 6) {
                    Text(plannedAmount(m, plan: plan, hidden: feed.hidden))
                        .font(.system(.largeTitle, design: .serif, weight: .medium)).monospacedDigit()
                        .foregroundStyle(m.total < 0 ? Ink.danger : Ink.text)
                        .accessibilityIdentifier("finance.forecast")
                    HStack(spacing: 5) {
                        Text(m.total < 0 ? "Не хватает по плану" : "Останется по плану")
                        Image(systemName: "chevron.right").font(.caption)
                    }.font(.subheadline)
                    if plan.income.contains(where: { $0.skipped }) { Text("Не все доходы заполнены").font(.caption) }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, 8).contentShape(Rectangle())
            }.buttonStyle(.plain).disabled(feed.hidden)
                .accessibilityValue(feed.hidden ? "•••" : plannedAmount(m, plan: plan, hidden: false))
                .accessibilityIdentifier("finance.breakdown")
            Divider()
            layout {
                amount("Доходы", m.income)
                amount("Платежи", m.bills + m.debts)
                amount("Накопления", m.savings)
            }.padding(.top, 3)
        }.padding(.horizontal, 16).padding(.bottom, 16).padding(.top, 3)
            .background {
                Color(red: 32 / 255, green: 63 / 255, blue: 50 / 255)
                if !vertical {
                    GeometryReader { proxy in
                        Image("budget-lake").resizable().scaledToFit().opacity(0.66)
                            .mask(
                                LinearGradient(
                                    colors: [.clear, .white, .white], startPoint: .leading, endPoint: .trailing)
                            )
                            .frame(width: proxy.size.width * 0.49)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
                    }.accessibilityHidden(true).allowsHitTesting(false)
                }
            }.clipShape(RoundedRectangle(cornerRadius: 20))
    }

    private func amount(_ label: String, _ units: Int) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.caption).foregroundStyle(Ink.detail)
            Text(money(units)).font(.subheadline.weight(.semibold)).monospacedDigit().minimumScaleFactor(0.8)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func entryRow(_ e: Plan.Entry, plan: Plan, data: BudgetReply) -> some View {
        let layout =
            type.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 5)) : AnyLayout(HStackLayout(spacing: 10))
        let person = e.owner == 0 ? "Вы" : e.owner == 1 ? data.partner ?? "Партнёр" : "Вместе"
        return layout {
            Image(systemName: symbol(e, plan)).foregroundStyle(Ink.gold).frame(width: 40, height: 40)
                .background(Ink.wash, in: Circle()).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(e.title).font(.body.weight(.medium))
                Text(shortDay(e.date) + " · " + person).font(.footnote).foregroundStyle(Ink.detail)
            }.frame(maxWidth: .infinity, alignment: .leading)
            if e.value != 0 {
                Text((e.value > 0 && !feed.hidden ? "+" : "") + money(e.value))
                    .monospacedDigit().font(.subheadline.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
            }
            Image(systemName: "chevron.right").font(.caption).foregroundStyle(Ink.gold).accessibilityHidden(true)
        }.padding(.vertical, 10).contentShape(Rectangle())
    }

    private func symbol(_ e: Plan.Entry, _ plan: Plan) -> String {
        switch e.source {
        case .income: return "wallet.pass"
        case .debt: return "building.columns"
        case .goal: return "target"
        case .meter: return "gauge"
        case .bill(let i):
            let icons = ["house", "wifi", "phone", "repeat", "house", "creditcard"]
            let cat = plan.bills[i].cat
            return icons.indices.contains(cat) ? icons[cat] : "creditcard"
        }
    }

    @ViewBuilder private func goal(_ plan: Plan) -> some View {
        if let g = plan.goal, g.target.units > 0, !feed.hidden {
            let saved = min(g.target.units, g.saved.units + (plan.first + offset + 1) * g.sum.units)
            VStack(alignment: .leading, spacing: 8) {
                Text(g.name).font(.headline)
                ProgressView(value: Double(saved), total: Double(g.target.units))
                Text("К концу месяца · " + roubles(saved) + " из " + roubles(g.target.units)).font(.footnote)
            }.card()
        }
    }

    @ViewBuilder private var expenses: some View {
        VStack(spacing: 6) {
            HStack {
                Text(store.membership.solo ? "Расходы" : "Расходы пары").editorial()
                Spacer()
                Button("Расход", systemImage: "plus") { adding = true }
                    .font(.subheadline).minimumTapTarget().disabled(feed.ledger == nil)
                    .accessibilityIdentifier("finance.quick")
            }
            if let book = feed.ledger {
                NavigationLink {
                    Finance(tripID: nil, report: true)
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "wallet.pass").foregroundStyle(Ink.gold)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(book.expenses.isEmpty ? "Покупок пока нет" : "За текущий месяц").font(
                                .subheadline.weight(.medium))
                            Text(book.expenses.count >= 200 ? "Последние 200 расходов" : "Отдельно от плана")
                                .font(.caption).foregroundStyle(Ink.detail)
                        }
                        Spacer(minLength: 4)
                        if !book.expenses.isEmpty {
                            if feed.hidden {
                                Text("•••")
                            } else if let totals = try? ExpenseBreakdown.group(book.expenses) {
                                VStack(alignment: .trailing) {
                                    ForEach(totals) { group in
                                        Text(
                                            group.currency == "RUB"
                                                ? group.display(group.total).replacingOccurrences(of: "RUB", with: "₽")
                                                : group.display(group.total)
                                        )
                                        .font(.subheadline.weight(.medium)).monospacedDigit()
                                    }
                                }
                            } else {
                                Text("Проверить суммы").font(.caption)
                            }
                        }
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(Ink.gold)
                    }.padding(15).frame(maxWidth: .infinity, minHeight: 64).background(
                        Ink.surface, in: RoundedRectangle(cornerRadius: 16))
                }.buttonStyle(.plain).disabled(feed.hidden).accessibilityIdentifier("finance.report")
            } else if let error = feed.ledgerError {
                retry(error)
            } else {
                ProgressView()
            }
        }
    }
}

private struct PlannedPayment: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let selection: PlanSelection
    let entry: Plan.Entry
    @State private var changing = false
    @State private var adding = false

    private var feed: FinanceFeed { store.finance }
    private var recorded: Bool { selection.shared && feed.recorded.contains(entry.reference ?? "") }
    private var participant: String {
        entry.owner == 0 ? "Вы" : entry.owner == 1 ? selection.data.partner ?? "Партнёр" : "Вместе"
    }
    private var kind: String {
        switch entry.source {
        case .income: return "Поступление"
        case .debt: return "Платёж по кредиту"
        case .goal: return "Перевод в копилку"
        case .meter: return "Показания счётчиков"
        case .bill: return "Ежемесячный платёж"
        }
    }

    var body: some View {
        if changing {
            BudgetWizard(
                selection: PlanSelection(
                    data: selection.data, shared: selection.shared, offset: selection.offset, mode: .change(entry)))
        } else {
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        if entry.value != 0 {
                            Text(feed.hidden ? "••• ₽" : roubles(abs(entry.value))).editorial(.largeTitle)
                                .monospacedDigit().frame(maxWidth: .infinity)
                        }
                        Text(kind).font(.subheadline).foregroundStyle(Ink.detail).frame(maxWidth: .infinity)
                        LabeledContent("По плану", value: Dates.label(entry.date))
                        Divider()
                        LabeledContent(entry.value > 0 ? "Получатель" : "Участник", value: participant)
                        Text(selection.shared ? "Общий план виден вам обоим." : "Этот план видите только вы.")
                            .foregroundStyle(Ink.detail).font(.footnote)
                        if feed.hidden {
                            Button("Показать суммы") { feed.hidden = false }.buttonStyle(SoftButton())
                        } else {
                            Button("Изменить запись", systemImage: "pencil") { changing = true }
                                .buttonStyle(ForestButton()).accessibilityIdentifier("finance.changeEntry")
                            if recorded {
                                Label("Расход записан", systemImage: "checkmark.circle").foregroundStyle(Ink.gold)
                            } else if selection.shared && entry.canRecord
                                && entry.month == String(Dates.day(Date()).prefix(7))
                            {
                                Button("Записать в расходы") { adding = true }
                                    .buttonStyle(SoftButton()).disabled(feed.ledger == nil)
                                    .accessibilityIdentifier("finance.record")
                                Text("Платёж не попадает в расходы автоматически. Запись не изменит план.").font(
                                    .footnote
                                ).foregroundStyle(Ink.detail)
                            }
                        }
                    }.padding(Ink.gutter).disabled(store.offline)
                }
                .paper().navigationTitle(entry.title).navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Закрыть") { dismiss() } } }
            }
            .sheet(isPresented: $adding) {
                if let ledger = feed.ledger {
                    let partner = ledger.members.first { $0.id != store.userID }?.id
                    QuickExpense(
                        ledger: ledger, payer: entry.owner == 1 ? partner ?? store.userID : store.userID,
                        planned: entry, planRevision: selection.data.couple?.revision)
                }
            }
        }
    }
}
