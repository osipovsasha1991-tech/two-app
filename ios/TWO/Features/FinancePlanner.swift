import SwiftUI

#if TWO_LIVE_BETA || TWO_PRODUCTION
private let budgetEndpoint = "/api/finance/schedule"
private typealias Plan = BudgetSchedule

private func roubles(_ value: Int) -> String {
    (Decimal(value) / 100).formatted(.currency(code:"RUB").precision(.fractionLength(0...2)).locale(Locale(identifier:"ru_RU")))
}

private func monthTitle(_ key: String) -> String {
    guard let date = Dates.parse(key + "-01") else { return key }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier:"ru_RU")
    formatter.dateFormat = "LLLL yyyy"
    return formatter.string(from: date).capitalized
}

struct FinancePlanner: View {
    @Environment(Store.self) private var store
    @State private var response: BudgetReply?
    @State private var issue: String?
    @State private var opened: Opening?
    private enum Opening: String, Identifiable {
        case choose, personal, couple
        var id: String { rawValue }
    }

    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            Text("План на месяц").editorial()
            if let data = response, data.viewer == store.userID {
                if data.couple != nil {
                    Button { opened = .couple } label: {
                        Row(icon:"person.2", title:"Общий бюджет", detail:"Доходы и платежи двоих")
                    }
                }
                if data.personal != nil {
                    Button { opened = .personal } label: {
                        Row(icon:"lock", title:"Личный бюджет", detail:"Только мне")
                    }
                }
                if data.personal == nil || (data.association != nil && data.couple == nil) {
                    Button("Настроить бюджет") { opened = .choose }
                        .buttonStyle(SoftButton()).accessibilityIdentifier("finance.setup")
                }
                Text("Плановые платежи не меняют фактические расходы. Отдельные графики из календаря сюда не входят.")
                    .font(.footnote).foregroundStyle(Ink.detail)
            } else if let issue {
                Text(issue).font(.footnote)
                Button("Повторить") { Task { await load() } }
            } else { ProgressView() }
        }
        .card().disabled(store.offline)
        .task(id:store.revision) { if opened == nil { await load() } }
        .sheet(item:$opened,onDismiss:{ Task { await load() } }) { entry in
            if let data = response {
                BudgetWizard(data:data, shared:entry == .couple, choosing:entry == .choose)
            }
        }
    }

    private func load() async {
        let session = store.sessionID
        issue = nil
        do {
            let result = try await store.client.raw(budgetEndpoint)
            let data = try JSONDecoder().decode(BudgetReply.self,from:result.data)
            guard !Task.isCancelled, store.sessionID == session, data.viewer == store.userID else { return }
            response = data
        } catch {
            if !Task.isCancelled && store.sessionID == session { response = nil; issue = Failure.message(error) }
        }
    }
}

private struct BudgetWizard: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var data: BudgetReply
    @State private var shared: Bool
    @State private var chosen = false
    @State private var plan: Plan
    @State private var step: Int
    @State private var person = 0
    @State private var quick = false
    @State private var paying = Plan.Income()
    @State private var goal = Plan.Goal()
    @State private var item: ScheduleEdit?
    @State private var problem: String?
    @State private var confirm: Question?
    @State private var pending = false
    @State private var conflict = false
    @State private var offset = 0
    @State private var daily = false

    private enum Question: String, Identifiable {
        case remove = "Удалить план и его события из календаря?"
        case save = "Сохранить общий бюджет?"
        case exit = "Закрыть без сохранения?"
        var id: String { rawValue }
    }

    init(data:BudgetReply, shared:Bool, choosing:Bool) {
        _data = State(initialValue:data)
        _shared = State(initialValue:shared)
        let record = shared ? data.couple : data.personal
        _plan = State(initialValue:record?.plan ?? Plan(shared:shared))
        _step = State(initialValue:choosing ? 0 : 6)
    }

    private var names: [String] { shared ? ["Вы",data.partner ?? "Партнёр","Вместе"] : ["Вы"] }
    private var record: BudgetReply.Record? { shared ? data.couple : data.personal }
    private var selectedMonth: Plan.Month { plan.project(plan.first + offset) }
    private var steps: [String] { ["Бюджет","Доходы","Долги","Ежемесячные траты","Накопления","Проверка"] }
    private var action: String {
        if step == 6 { return "Изменить бюджет" }
        if step == 5 { return pending ? "Сохраняем…" : "Сохранить план" }
        if quick { return "К проверке" }
        if step == 0 && chosen && record != nil { return "Открыть план" }
        if step == 2 && plan.debts.isEmpty { return "Нет долгов" }
        if step == 3 && plan.bills.isEmpty { return "Пропустить" }
        return step == 4 ? "Проверить бюджет" : "Далее"
    }

    var body: some View {
        NavigationStack {
            Form {
                if step < 6 { progress }
                switch step {
                case 0: scope
                case 1: salary
                case 2: debts
                case 3: bills
                case 4: savings
                case 5: review
                default: dashboard
                }
            }
            .id(step*10+person)
            .paper()
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge:.bottom) { actions }
            .navigationTitle(step == 0 ? "Финансы" : shared ? "Общий бюджет" : "Личный бюджет")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if step > 0 && step < 6 {
                    ToolbarItem(placement:.topBarLeading) {
                        Button("Назад",systemImage:"chevron.left") { back() }.disabled(pending)
                    }
                }
                ToolbarItem(placement:.topBarTrailing) {
                    Button("Закрыть",systemImage:"xmark") {
                        if step == 6 || step == 0 || conflict { dismiss() } else { confirm = .exit }
                    }.disabled(pending)
                }
            }
            .sheet(item:$item) { selection in
                ScheduleEditor(selection:selection, names:names, start:plan.start) { value, remove in
                    apply(value, remove:remove)
                }
            }
            .confirmationDialog(confirm?.rawValue ?? "", isPresented:Binding(get:{confirm != nil},set:{if !$0 { confirm = nil }}),
                                titleVisibility:.visible, presenting:confirm) { question in
                switch question {
                case .save: Button("Сохранить для двоих") { Task { await save(false) } }
                case .remove: Button("Удалить",role:.destructive) { Task { await save(true) } }
                case .exit: Button("Закрыть без сохранения",role:.destructive) { dismiss() }
                }
                Button("Отмена",role:.cancel) {}
            } message: { question in
                if question != .exit && shared { Text("Изменения будут видны обоим участникам.") }
            }
            .alert("Финансы", isPresented:Binding(get:{problem != nil},set:{if !$0 { problem = nil }})) {
                Button("Понятно") { problem = nil }
            } message: { Text(problem ?? "") }
        }.interactiveDismissDisabled(step != 6 || pending)
    }

    private var progress: some View {
        VStack(spacing:10) {
            HStack {
                Text(steps[step]).foregroundStyle(Ink.gold)
                Spacer()
                Text("Шаг \(step+1) из 6")
            }.font(.subheadline)
            HStack(spacing:5) {
                ForEach(0..<6,id:\.self) { i in
                    Capsule().fill(i <= step ? Ink.gold : Ink.wash).frame(height:4)
                }
            }.accessibilityHidden(true)
        }.listRowBackground(Color.clear).listRowInsets(EdgeInsets())
    }

    private var actions: some View {
        VStack(spacing:4) {
            Button(action:proceed) {
                Text(action).font(.headline).frame(maxWidth:.infinity,minHeight:50)
                    .foregroundStyle(Ink.surface).background(Ink.leaf,in:RoundedRectangle(cornerRadius:16))
            }.disabled(!chosen && step == 0).opacity(!chosen && step == 0 ? 0.45 : 1)
            if step == 1 {
                Button(person == 1 ? "Партнёр заполнит позже" : "Пропустить пока") {
                    finishIncome(skip:true)
                }.frame(minHeight:44)
            } else if step == 4 {
                Button(plan.goal == nil ? "Пропустить" : "Убрать из плана") {
                    plan.goal = nil
                    go(5)
                }.frame(minHeight:44)
            }
        }
        .padding(.horizontal,20).padding(.vertical,8).background(Ink.paper)
        .disabled(pending || conflict)
    }

    @ViewBuilder private var scope: some View {
        EveningImage("lake").frame(height:155).clipShape(RoundedRectangle(cornerRadius:18))
            .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
        Text("У вас общий бюджет?").editorial(.title).listRowBackground(Color.clear)
        Section {
            choice(true).disabled(data.association == nil)
            choice(false)
        } footer: {
            Text("Планы ведутся отдельно. Новый план начнётся со следующего месяца.")
        }
    }

    private func choice(_ together: Bool) -> some View {
        let selected = chosen && shared == together
        return Button {
            shared = together
            chosen = true
        } label: {
            HStack(alignment:.top,spacing:12) {
                Image(systemName:together ? "person.2" : "lock")
                VStack(alignment:.leading,spacing:6) {
                    Text(together ? "Да, общий" : "У каждого свой").font(.headline)
                    Text(together ? (data.association == nil ? "Сначала пригласите партнёра." : "Общий план доходов, долгов и платежей виден вам обоим.") : "План и события увидите только вы.")
                        .font(.subheadline).foregroundStyle(Ink.detail)
                }
                Spacer()
                Image(systemName:selected ? "checkmark.circle.fill" : "circle")
            }.padding(.vertical,6)
        }.accessibilityAddTraits(selected ? .isSelected : [])
    }

    @ViewBuilder private var salary: some View {
        Text(person == 0 ? "Какая у вас зарплата?" : "Зарплата · " + names[person]).editorial(.title).listRowBackground(Color.clear)
        Section {
            MoneyEntry("На руки в месяц, ₽", value:$paying.amount)
            Picker("Сколько выплат в месяц?",selection:Binding(
                get:{paying.parts.count},set:{paying.parts = Plan.Income.split($0)})) {
                    ForEach(1...6,id:\.self) { n in Text(String(n)).tag(n) }
                }.pickerStyle(.segmented)
        } header: { Text("Зарплата и число выплат") }
        Section {
            ForEach(paying.parts.indices,id:\.self) { i in
                shareRow(i)
            }.id(paying.parts.count)
            if paying.parts.count == 2 {
                Slider(value:Binding(get:{Double(max(1,paying.parts[0].pct))},
                    set:{paying.setShare(Int($0),at:0)}),in:1...99,step:1)
                    .accessibilityLabel("Доля первой выплаты")
            }
        } header: { Text("Число, доля и сумма") } footer: { Text("Доли можно указать примерно. Последняя часть считается автоматически.") }
        Section {
            MoneyEntry("Другой доход, ₽",value:$paying.extra)
            if !paying.extra.isEmpty { DaySelection(title:"День поступления",day:$paying.extraDay) }
        }
        if shared && !plan.income[1-person].skipped {
            LabeledContent("Вместе в месяц",value:roubles(plan.income[1-person].total + paying.amount.units + paying.extra.units))
        }
    }

    @ViewBuilder private func shareRow(_ i:Int) -> some View {
        if paying.parts.indices.contains(i) {
            HStack {
                Picker("День выплаты \(i+1)",selection:Binding(
                    get:{ paying.parts.indices.contains(i) ? paying.parts[i].day : 1 },
                    set:{ if paying.parts.indices.contains(i) { paying.parts[i].day = $0 } }
                )) {
                    ForEach(1...31,id:\.self) { day in Text("\(day)-го").tag(day) }
                }.labelsHidden().pickerStyle(.menu)
                if i < paying.parts.count - 1 {
                    TextField("Доля",text:Binding(get:{
                        guard paying.parts.indices.contains(i) else { return "" }
                        return paying.parts[i].pct == 0 ? "" : String(paying.parts[i].pct)
                    },set:{ value in
                        guard i < paying.parts.count - 1 else { return }
                        paying.setShare(Int(value.filter(\.isNumber).prefix(2)) ?? 0,at:i)
                    })).keyboardType(.numberPad).multilineTextAlignment(.center).frame(width:44,height:44)
                        .background(Ink.wash,in:RoundedRectangle(cornerRadius:10))
                    Text("%")
                } else { Text("\(paying.parts[i].pct)%") }
                Spacer()
                Text(paying.parts.allSatisfy({ $0.pct > 0 }) ? roubles(paying.payments[i]) : "—")
                    .font(.subheadline).monospacedDigit()
            }
        }
    }

    @ViewBuilder private var debts: some View {
        Text("Какие есть долги?").editorial(.title).listRowBackground(Color.clear)
        Section {
            ForEach(plan.debts.indices,id:\.self) { i in
                let d = plan.debts[i]
                Button { item = .debt(i,d) } label: {
                    Row(icon:"building.columns",title:d.name + " · " + roubles(d.sum.units),
                        detail:names[d.owner]+" · "+Dates.label(d.next)+" — "+Dates.label(d.end))
                }
            }
            Button("Добавить долг",systemImage:"plus") {
                let first = Dates.day(Date()) > plan.start+"-01" ? Dates.day(Date()) : plan.start+"-01"
                item = .debt(nil,Plan.Debt(owner:shared ? 2 : 0,next:first,end:Plan.month(String(first.prefix(7)),12)+"-01"))
            }
        } footer: { Text("Кредиты, ипотека, рассрочки. Общий долг укажите один раз.") }
    }

    @ViewBuilder private var bills: some View {
        Text("Что оплачиваете каждый месяц?").editorial(.title).listRowBackground(Color.clear)
        if !plan.bills.isEmpty {
            Section {
                ForEach(plan.bills.indices,id:\.self) { i in
                    let b = plan.bills[i]
                    Button { item = .bill(i,b) } label: {
                        Row(icon:"doc.text",title:b.name+" · "+roubles(b.sum.units),
                            detail:names[b.owner]+" · \(b.day)-го"+(b.meter > 0 ? " · показания \(b.meter)-го" : ""))
                    }
                }
                LabeledContent("В месяц",value:roubles(plan.bills.reduce(0){$0+$1.sum.units}))
            }
        }
        Section("Добавить расход") {
            ForEach(Plan.Bill.categories.indices,id:\.self) { i in
                let label = Plan.Bill.categories[i]
                Button(label,systemImage:"plus") {
                    let bill = Plan.Bill(cat:i,name:[3,5].contains(i) ? "" : label,owner:shared ? 2 : 0,
                                         day:[10,1,5,15,3,10][i],approx:i == 0,meter:i == 0 ? 23 : 0)
                    item = .bill(nil,bill)
                }
            }
        }
    }

    @ViewBuilder private var savings: some View {
        EveningImage("villa").frame(height:110).clipShape(RoundedRectangle(cornerRadius:18))
            .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
        Text("На что хотите накопить?").editorial(.title).listRowBackground(Color.clear)
        Section {
            TextField("Например, отпуск",text:$goal.name)
            MoneyEntry("Откладывать в месяц, ₽",value:$goal.sum)
            DaySelection(title:"День перевода",day:$goal.day)
            MoneyEntry("Нужно всего, ₽",value:$goal.target)
            MoneyEntry("Уже накоплено, ₽",value:$goal.saved)
        } footer: { Text("Сумму цели можно указать позже. Последний перевод ограничен оставшейся суммой.") }
    }

    private func hero(_ m: Plan.Month) -> some View {
        VStack(alignment:.leading,spacing:7) {
            Text(m.total < 0 ? "Не хватает на месяц" : "Останется на месяц").foregroundStyle(Ink.leaf)
            Text((plan.bills.contains(where: { $0.approx }) ? "≈ " : "") + roubles(abs(m.total))).editorial(.largeTitle)
            Text(plan.income.contains(where:{ $0.skipped }) ? "Не все доходы заполнены" : "После платежей и накоплений").font(.footnote)
        }
        .padding(16).frame(maxWidth:.infinity,minHeight:140,alignment:.leading)
        .background {
            EveningImage("villa").overlay(LinearGradient(colors:[Ink.paper,Ink.paper.opacity(0.5)],startPoint:.leading,endPoint:.trailing))
        }.clipShape(RoundedRectangle(cornerRadius:18)).listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
    }

    @ViewBuilder private var review: some View {
        let m = plan.project(plan.first)
        Text(monthTitle(m.key)).editorial().listRowBackground(Color.clear)
        hero(m)
        Section {
            ForEach(plan.income.indices,id:\.self) { i in
                let a = plan.income[i]
                Button { go(1,who:i,edit:true) } label: {
                    Row(icon:"wallet.pass",title:names[i]+" · "+(a.skipped ? "Добавить доход" : roubles(a.total)),
                        detail:a.skipped ? "Пропущено" : a.parts.map { "\($0.day)-го" }.joined(separator:", "))
                }
            }
            Button { go(2,edit:true) } label: { LabeledContent("Долги",value:roubles(m.debts)) }
            Button { go(3,edit:true) } label: { LabeledContent("Ежемесячные траты",value:roubles(m.bills)) }
            Button { go(4,edit:true) } label: { LabeledContent("Накопления",value:roubles(m.savings)) }
        }
        Section {
            MoneyEntry("Остаток на \(Dates.label(plan.start+"-01")), ₽",value:$plan.opening)
            Picker("Напоминания",selection:$plan.lead) {
                Text("Выключены").tag(-1)
                Text("В тот же день").tag(0)
                Text("За день").tag(1)
                Text("За 3 дня").tag(3)
                Text("За неделю").tag(7)
            }
        } footer: {
            Text(shared ? "Оба увидите суммы и сможете изменить или удалить план. При выходе из пары общий план и его события удалятся." : "План и события с суммами увидите только вы.")
        }
    }

    @ViewBuilder private var dashboard: some View {
        let m = selectedMonth
        HStack {
            Button("Предыдущий месяц",systemImage:"chevron.left") { offset -= 1 }
                .labelStyle(.iconOnly).minimumTapTarget().disabled(offset == 0)
            Spacer()
            Text(monthTitle(m.key)).editorial(.title3)
            Spacer()
            Button("Следующий месяц",systemImage:"chevron.right") { offset += 1 }
                .labelStyle(.iconOnly).minimumTapTarget().disabled(offset == 11)
        }.buttonStyle(.borderless).listRowBackground(Color.clear)
        hero(m)
        Picker("Показать",selection:$daily) {
            Text("Обзор").tag(false)
            Text("По дням").tag(true)
        }.pickerStyle(.segmented)
        if m.low < 0 {
            let when = m.gap == 0 ? "В начале месяца" : "\(m.gap)-го числа"
            Label(when+" может не хватить "+roubles(-m.low),systemImage:"clock").foregroundStyle(Ink.gold)
        }
        if daily {
            Section {
                LabeledContent("В начале месяца",value:roubles(m.opening))
                ForEach(m.entries.indices,id:\.self) { i in
                    let e = m.entries[i]
                    VStack(alignment:.leading,spacing:5) {
                        LabeledContent("\(e.day) · \(e.title)",value:e.value == 0 ? "" : roubles(e.value))
                        Text(names[e.owner]).font(.caption).foregroundStyle(Ink.detail)
                        if i + 1 == m.entries.count || m.entries[i+1].day != e.day {
                            Text("Остаток к вечеру · "+roubles(e.after)).font(.footnote)
                                .foregroundStyle(e.after < 0 ? Ink.danger : Ink.detail)
                        }
                    }
                }
            } footer: { Text("Прогноз учитывает только указанные поступления и платежи. Повседневные покупки не вычитаются.") }
        } else {
            Section {
                LabeledContent("Доходы",value:roubles(m.income))
                LabeledContent("Долги",value:roubles(m.debts))
                LabeledContent("Ежемесячные траты",value:roubles(m.bills))
                LabeledContent("Накопления",value:roubles(m.savings))
            }
            if let g = plan.goal, g.target.units > 0 {
                let amount = min(g.target.units,g.saved.units+(plan.first+offset+1)*g.sum.units)
                Section(g.name) {
                    ProgressView(value:Double(amount),total:Double(g.target.units))
                    Text("К концу месяца · "+roubles(amount)+" из "+roubles(g.target.units)).font(.subheadline)
                }
            }
        }
        Button("Удалить план",role:.destructive) { confirm = .remove }.disabled(pending || conflict)
    }

    private func go(_ page:Int,who:Int = 0,edit:Bool = false) {
        person = who
        quick = edit
        if page == 1 { paying = plan.income[who] }
        if page == 4 { goal = plan.goal ?? Plan.Goal() }
        step = page
    }

    private func back() {
        if quick { go(5) }
        else if step == 1 && person == 1 { go(1) }
        else { go(step-1,who:step == 2 && shared ? 1 : 0) }
    }

    private func proceed() {
        switch step {
        case 0:
            if let record { plan = record.plan; go(6) }
            else {
                if plan.income.count != (shared ? 2 : 1) { plan = Plan(shared:shared) }
                go(1)
            }
        case 1: finishIncome(skip:false)
        case 2,3: go(quick ? 5 : step+1)
        case 4:
            if let error = goal.error { problem = error; return }
            plan.goal = goal
            go(5)
        case 5:
            guard plan.opening.validCash else { problem = "Проверьте начальную сумму."; return }
            if shared { confirm = .save } else { Task { await save(false) } }
        default: go(5)
        }
    }

    private func finishIncome(skip:Bool) {
        if !skip, let issue = paying.error { problem = issue; return }
        paying.skipped = false
        plan.income[person] = skip ? Plan.Income() : paying
        if quick { go(5) }
        else if shared && person == 0 { go(1,who:1) }
        else { go(2) }
    }

    private func apply(_ value: ScheduleEdit, remove: Bool) {
        switch value {
        case .debt(let i,let entry):
            if let i {
                if remove { plan.debts.remove(at:i) } else { plan.debts[i] = entry }
            } else { plan.debts.append(entry) }
        case .bill(let i,let entry):
            if let i {
                if remove { plan.bills.remove(at:i) } else { plan.bills[i] = entry }
            } else { plan.bills.append(entry) }
        }
    }

    private func save(_ removing:Bool) async {
        guard !pending, !conflict, store.userID == data.viewer else { return }
        guard removing || plan.bills.count + plan.debts.count <= 80 else {
            problem = "В одном плане можно указать до 80 регулярных платежей."
            return
        }
        pending = true
        defer { pending = false }
        let request = BudgetRequest(viewer:data.viewer,scope:shared ? "couple" : "personal",
            association:shared ? data.association : nil,revision:record?.revision,plan:removing ? nil : plan)
        let session = store.sessionID
        do {
            let payload = try JSONEncoder().encode(request)
            try await store.mutation {
                let result = try await store.client.raw(budgetEndpoint,method:removing ? .delete : .put,body:payload)
                let updated = try JSONDecoder().decode(BudgetReply.self,from:result.data)
                guard session == store.sessionID && updated.viewer == store.userID else { throw CancellationError() }
                data = updated
            }
            if removing { dismiss() }
            else {
                if let record { plan = record.plan }
                offset = 0
                go(6)
            }
        } catch Failure.conflict {
            conflict = true
            problem = "Данные изменились. Закройте окно и откройте план заново."
        } catch { problem = Failure.message(error) }
    }
}

private struct MoneyEntry: View {
    let title: String
    @Binding var value: String
    init(_ title:String,value: Binding<String>) {
        self.title = title
        _value = value
    }
    var body: some View {
        LabeledContent(title) {
            TextField("0",text:$value).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                .monospacedDigit().accessibilityLabel(title)
        }
    }
}

private struct DaySelection: View {
    let title: String
    @Binding var day: Int
    var optional = false
    var body: some View {
        Picker(title,selection:$day) {
            if optional { Text("Не нужно").tag(0) }
            ForEach(1...31,id:\.self) { d in Text("\(d)-го").tag(d) }
        }
    }
}

private enum ScheduleEdit: Identifiable {
    case debt(Int?,Plan.Debt)
    case bill(Int?,Plan.Bill)
    var id: String {
        switch self {
        case .debt(let i,_): "debt-\(i ?? -1)"
        case .bill(let i,_): "bill-\(i ?? -1)"
        }
    }
}

private struct ScheduleEditor: View {
    @Environment(\.dismiss) private var dismiss
    let names: [String]
    let start: String
    let apply: (ScheduleEdit,Bool) -> Void
    let index: Int?
    let loan: Bool
    @State private var debt = Plan.Debt()
    @State private var bill = Plan.Bill()
    @State private var issue: String?
    @State private var confirm = false

    init(selection:ScheduleEdit,names:[String],start:String,apply:@escaping (ScheduleEdit,Bool)->Void) {
        self.names = names
        self.start = start
        self.apply = apply
        switch selection {
        case .debt(let i,let value): index = i; loan = true; _debt = State(initialValue:value)
        case .bill(let i,let value): index = i; loan = false; _bill = State(initialValue:value)
        }
    }

    private func date(_ title:String,_ text:Binding<String>) -> some View {
        DatePicker(title,selection:Binding(
            get:{ Dates.parse(text.wrappedValue) ?? Date() },
            set:{ text.wrappedValue = Dates.day($0) }
        ),displayedComponents:.date)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Название",text:loan ? $debt.name : $bill.name)
                    if names.count > 1 {
                        Picker(loan ? "На ком долг" : "Кто платит",selection:loan ? $debt.owner : $bill.owner) {
                            ForEach(names.indices,id:\.self) { i in Text(names[i]).tag(i) }
                        }
                    }
                }
                if loan {
                    Section {
                        TextField("Банк (необязательно)",text:$debt.bank)
                        MoneyEntry("Сумма долга, ₽",value:$debt.amount)
                        Toggle("Указать дату получения",isOn:Binding(
                            get:{ !debt.start.isEmpty },set:{ debt.start = $0 ? Dates.day(Date()) : "" }
                        ))
                        if !debt.start.isEmpty { date("Дата получения",$debt.start) }
                    }
                    Section("График платежей") {
                        MoneyEntry("В месяц, ₽",value:$debt.sum)
                        date("Ближайший",$debt.next)
                        date("Последний",$debt.end)
                    }
                } else {
                    Section {
                        MoneyEntry("В месяц, ₽",value:$bill.sum)
                        DaySelection(title:"Дата оплаты",day:$bill.day)
                        if bill.cat == 0 { DaySelection(title:"Передать показания",day:$bill.meter,optional:true) }
                        Toggle("Сумма примерная",isOn:$bill.approx)
                    } footer: { Text("Если в месяце нет выбранного числа, платёж попадёт на последний день.") }
                }
                if let issue { Text(issue).foregroundStyle(Ink.danger) }
                if index != nil { Button("Убрать из плана",role:.destructive) { confirm = true } }
            }
            .paper()
            .navigationTitle(loan ? "Долг" : Plan.Bill.categories[bill.cat])
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement:.cancellationAction) { Button("Отмена") { dismiss() } }
                ToolbarItem(placement:.confirmationAction) { Button("Готово") { finish(false) } }
            }
            .confirmationDialog("Убрать платёж?",isPresented:$confirm,titleVisibility:.visible) {
                Button("Убрать",role:.destructive) { finish(true) }
            }
        }
    }

    private func finish(_ remove:Bool) {
        if !remove {
            if let error = loan ? debt.error : bill.error { issue = error; return }
            if loan && debt.end < start + "-01" { issue = "Долг заканчивается до начала плана."; return }
        }
        apply(loan ? .debt(index,debt) : .bill(index,bill),remove)
        dismiss()
    }
}
#endif
