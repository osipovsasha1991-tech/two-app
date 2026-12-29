import Foundation

struct BudgetSchedule: Codable, Equatable {
    struct Part: Codable, Equatable {
        var day, pct: Int
    }
    struct Income: Codable, Equatable {
        var amount = ""
        var parts = split(2)
        var extra = ""
        var extraDay = 1
        var skipped = true
        var total: Int { skipped ? 0 : amount.units + extra.units }

        static func split(_ count: Int) -> [Part] {
            let days = [[],[1],[5,20],[5,15,25],[1,8,15,22],[1,7,13,19,25],[1,6,11,16,21,26]][count]
            return days.enumerated().map { index, day in
                Part(day: day, pct: index == count - 1 ? 100 - (count - 1) * (100 / count) : 100 / count)
            }
        }

        mutating func setShare(_ value: Int, at index: Int) {
            parts[index].pct = min(99,max(0,value))
            let rest = 100 - parts.dropLast().reduce(0) { $0 + $1.pct }
            parts[parts.count-1].pct = rest
        }

        var payments: [Int] {
            var pct = 0, prior = 0
            return parts.map { part in
                pct += part.pct
                let paid = (amount.units * pct + 50) / 100
                defer { prior = paid }
                return paid - prior
            }
        }
        var error: String? {
            guard !amount.isEmpty, amount.validCash, extra.validCash else { return "Проверьте доходы. Если зарплаты нет, укажите 0." }
            guard Set(parts.map(\.day)).count == parts.count else { return "Выберите разные дни выплат." }
            guard parts.allSatisfy({ $0.pct > 0 }), parts.reduce(0, { $0 + $1.pct }) == 100 else {
                return "Доли должны быть положительными и в сумме давать 100%."
            }
            return nil
        }
    }
    struct Debt: Codable, Equatable {
        var name = "", bank = "", owner = 0, amount = "", sum = ""
        var start = "", next = "", end = ""
        var paymentId: String?
        var paidMonths: [String: String]?
        var error: String? {
            guard name.validName, bank.utf16.count <= 60, amount.units > 0, sum.units > 0 else {
                return "Укажите название, сумму долга и ежемесячный платёж."
            }
            guard !next.isEmpty, end >= next, start <= next else { return "Проверьте сроки платежей." }
            return nil
        }
    }
    struct Bill: Codable, Equatable {
        static let categories = ["ЖКХ","Интернет","Телефон","Подписка","Аренда","Другое"]
        var cat = 0, name = "", owner = 0, sum = "", day = 10, approx = false, meter = 0
        var paymentId: String?
        var paidMonths: [String: String]?
        var error: String? { name.validName && sum.units > 0 ? nil : "Укажите название и ежемесячную сумму." }
    }
    struct Goal: Codable, Equatable {
        var name = "", sum = "", target = "", saved = "", day = 20
        func payment(_ index: Int) -> Int {
            target.isEmpty ? sum.units : min(sum.units,max(0,target.units - saved.units - index * sum.units))
        }
        var error: String? {
            guard name.validName, sum.units > 0, saved.validCash else { return "Укажите цель и сумму ежемесячного перевода." }
            if !target.isEmpty && target.units <= saved.units { return "Сумма цели должна быть больше уже накопленной." }
            return nil
        }
    }

    var start: String
    var income: [Income]
    var opening = ""
    var lead = 1
    var debts = [Debt]()
    var bills = [Bill]()
    var goal: Goal?

    init(shared: Bool, start: String? = nil) {
        self.start = start ?? Self.month(String(Dates.day(Date()).prefix(7)), 1)
        income = Array(repeating: Income(), count: shared ? 2 : 1)
    }

    static func month(_ base: String, _ offset: Int) -> String {
        let n = serial(base) + offset
        return String(format: "%04d-%02d",n/12,n%12+1)
    }
    static func serial(_ value: String) -> Int {
        let prefix = value.prefix(7)
        return (Int(prefix.prefix(4)) ?? 0) * 12 + (Int(prefix.suffix(2)) ?? 1) - 1
    }
    var first: Int { max(0, Self.serial(Dates.day(Date())) - Self.serial(start)) }

    enum Source: Equatable {
        case income(Int)
        case debt(Int)
        case bill(Int)
        case meter(Int)
        case goal
    }

    struct Entry {
        let source: Source
        let month: String
        var date: String { month + String(format: "-%02d", day) }
        var canRecord: Bool {
            switch source {
            case .bill, .debt: return value < 0
            default: return false
            }
        }

        // A visible reference in a shared expense, never inferred from an unrelated purchase.
        var reference: String? {
            guard canRecord else { return nil }
            let kind = if case .debt = source { "Долг" } else { "Платёж" }
            let suffix = occurrence > 1 ? " · №\(occurrence)" : ""
            return "\(kind) по плану · \(date) · \(title)\(suffix)"
        }
        var paidOn: String?
        var paymentKey: (kind: String, index: Int)? {
            switch source {
            case .bill(let index): return ("bills", index)
            case .debt(let index): return ("debts", index)
            default: return nil
            }
        }
        var occurrence = 1
        let day: Int
        let title: String
        let owner: Int
        let value: Int
        var after = 0
    }

    struct Month {
        var key: String
        var opening: Int
        var income = 0, debts = 0, bills = 0, savings = 0
        var entries = [Entry]()
        var low = 0, gap = 0
        var total: Int { income - debts - bills - savings }
    }

    func openingAt(_ i: Int) -> Int {
        let net = income.reduce(0) { $0 + $1.total } - bills.reduce(0) { $0 + $1.sum.units }
        var balance = opening.units + net * i
        for d in debts {
            let first = max(0, Self.serial(d.next) - Self.serial(start))
            let end = min(i, Self.serial(d.end) - Self.serial(start) + 1)
            balance -= max(0,end - first) * d.sum.units
        }
        if let g = goal {
            let total = g.sum.units * i
            balance -= g.target.isEmpty ? total : min(total, g.target.units - g.saved.units)
        }
        return balance
    }

    func project(_ i: Int) -> Month {
        let key = Self.month(start,i)
        var m = Month(key:key, opening:openingAt(i))
        let calendar = Calendar(identifier:.gregorian)
        let date = Dates.parse(key+"-01") ?? Date()
        let last = calendar.range(of:.day,in:.month,for:date)?.count ?? 31
        var counts: [String: Int] = [:]
        func add(_ source: Source, _ day: Int, _ title: String, _ owner: Int, _ value: Int) {
            var entry = Entry(source: source, month: key, day: min(day, last), title: title, owner: owner, value: value)
            switch source {
            case .bill(let i): entry.paidOn = bills[i].paidMonths?[key]
            case .debt(let i): entry.paidOn = debts[i].paidMonths?[key]
            default: break
            }
            if let reference = entry.reference {
                counts[reference, default: 0] += 1
                entry.occurrence = counts[reference, default: 1]
            }
            m.entries.append(entry)
        }
        for (person, pay) in income.enumerated() where !pay.skipped {
            m.income += pay.total
            for (p, value) in zip(pay.parts,pay.payments) where value > 0 {
                add(.income(person), p.day, "Зарплата · \(p.pct)%", person, value)
            }
            if pay.extra.units > 0 { add(.income(person), pay.extraDay, "Другой доход", person, pay.extra.units) }
        }
        for (i, d) in debts.enumerated() where String(d.next.prefix(7)) <= key && String(d.end.prefix(7)) >= key {
            let final = d.end.hasPrefix(key)
            m.debts += d.sum.units
            add(
                .debt(i), Int((final ? d.end : d.next).suffix(2)) ?? 1, d.name + (final ? " · последний платёж" : ""),
                d.owner, -d.sum.units)
        }
        for (i, b) in bills.enumerated() {
            m.bills += b.sum.units
            add(.bill(i), b.day, (b.approx ? "≈ " : "") + b.name, b.owner, -b.sum.units)
            if b.meter > 0 { add(.meter(i), b.meter, "Передать показания · " + b.name, b.owner, 0) }
        }
        if let g = goal, g.payment(i) > 0 {
            m.savings = g.payment(i)
            add(.goal, g.day, g.name, income.count == 1 ? 0 : 2, -m.savings)
        }
        m.entries.sort { a,b in a.day == b.day ? a.value > b.value : a.day < b.day }
        var balance = m.opening
        m.low = balance
        for n in m.entries.indices {
            balance += m.entries[n].value
            m.entries[n].after = balance
            if balance < m.low { m.low = balance; m.gap = m.entries[n].day }
        }
        return m
    }

    func overview(on day: String, offset: Int = 0) -> Month {
        project(max(0, Self.serial(day) - Self.serial(start)) + offset)
    }

    func nextPayment(on day: String, recorded: Set<String>) -> Entry? {
        // Search across month/year boundaries, including payments starting later.
        for offset in 0..<12 {
            let month = overview(on: day, offset: offset)
            let upcoming = month.upcoming(on: day, recorded: recorded)
            if let first = upcoming.first(where: { $0.canRecord }) ?? upcoming.first(where: { $0.value < 0 }) {
                return first
            }
        }
        return nil
    }
}

extension BudgetSchedule.Month {
    func upcoming(on day: String, recorded: Set<String>) -> [BudgetSchedule.Entry] {
        entries.filter { $0.paidOn == nil && $0.date >= day && !recorded.contains($0.reference ?? "") }
    }
}

extension Summary.Moment {
    // All-day schedule events include the amount in their title, even for personal plans.
    func homeTitle(hideAmounts: Bool) -> String {
        guard title.contains("₽") else { return title }
        if hideAmounts {
            return title.replacingOccurrences(
                of: #"\d[\d\s.,]*₽"#, with: "••• ₽", options: .regularExpression)
        }
        guard allDay == true && category == "other" else { return title }
        return title.replacingOccurrences(
            of: #"\s+·\s+\d[\d\s.,]*₽$"#, with: "", options: .regularExpression)
    }
}

extension Ledger {
    var planReferences: Set<String> {
        Set(
            expenses.compactMap { payment in
                guard payment.currency == "RUB", let note = payment.comment, !note.isEmpty else { return nil }
                return note
            })
    }
}

extension String {
    fileprivate var validName: Bool {
        !trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && utf16.count <= 60
    }
    private var budgetUnits: Int? {
        if isEmpty { return 0 }
        let text = filter { !$0.isWhitespace }.replacingOccurrences(of:",",with:".")
        guard utf16.count <= 18, text.range(of:#"^[0-9]{1,9}(\.[0-9]{1,2})?$"#,options:.regularExpression) != nil,
              let value = Decimal(string:text, locale:Locale(identifier:"en_US_POSIX")) else { return nil }
        return NSDecimalNumber(decimal:value * 100).intValue
    }
    var units: Int { budgetUnits ?? 0 }
    var validCash: Bool { budgetUnits != nil }
}

struct BudgetReply: Codable {
    struct Record: Codable {
        let revision: String
        let plan: BudgetSchedule
    }
    let viewer: String
    let association, partner: String?
    let personal, couple: Record?
}

struct BudgetPayment: Codable {
    let viewer, scope: String
    let association: String?
    let revision, kind: String
    let index: Int
    let month, markedOn: String
    let paid: Bool

    func apply(to plan: inout BudgetSchedule) throws {
        if kind == "bills", plan.bills.indices.contains(index) {
            var marks = plan.bills[index].paidMonths ?? [:]
            marks[month] = paid ? markedOn : nil
            plan.bills[index].paidMonths = marks
        } else if kind == "debts", plan.debts.indices.contains(index) {
            var marks = plan.debts[index].paidMonths ?? [:]
            marks[month] = paid ? markedOn : nil
            plan.debts[index].paidMonths = marks
        } else { throw Failure.invalid }
    }
}

struct BudgetRequest: Encodable {
    let viewer, scope: String
    let association, revision: String?
    let plan: BudgetSchedule?
}

// The existing expense API accepts a comment but has no schedule-occurrence foreign key.
// Only a user-confirmed expense from the shared schedule carries the visible reference.
struct PlannedExpense {
    let entry: BudgetSchedule.Entry
    let revision: String

    func validate(plans: BudgetReply, ledger: Ledger, viewer: String, today: String, paidOn: String) throws {
        guard plans.viewer == viewer, plans.association != nil, let shared = plans.couple,
            ledger.members.count == 2, ledger.members.contains(where: { $0.id == viewer }),
            shared.revision == revision, let reference = entry.reference,
            entry.month == String(today.prefix(7)), paidOn.hasPrefix(entry.month + "-"),
            shared.plan.overview(on: today).entries.contains(where: {
                $0.reference == reference && $0.value == entry.value && $0.source == entry.source
            })
        else { throw Failure.conflict }
        if ledger.planReferences.contains(reference) {
            throw Failure.input("Этот платёж уже записан. Проверьте расходы пары.")
        }
        guard ledger.expenses.count < 200 else {
            throw Failure.input("Видны только последние 200 расходов. Проверьте историю перед добавлением вручную.")
        }
    }
}
