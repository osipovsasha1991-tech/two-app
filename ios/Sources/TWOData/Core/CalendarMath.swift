import Foundation

extension WidgetSnapshot {
    static func filtered(dates: [Milestone], events: [Event], now: Date) -> WidgetSnapshot {
        var start: Date?
        var next: Date?
        for date in dates where !date.sensitive && date.showOnHome && ["relationship_start","wedding"].contains(date.kind) {
            guard let day = Dates.parse(date.eventDate), day <= now else { continue }
            if date.kind == "relationship_start" { start = min(start ?? day, day) }
            if let anniversary = Dates.anniversary(day, after: now, clampToMonth:true) { next = min(next ?? anniversary, anniversary) }
        }
        let shared = events.filter { $0.scope == "couple" && $0.visibility == "partner" && $0.automatic != true }
        let event = shared.compactMap { $0.start }.filter { $0 > now }.min()
        return WidgetSnapshot(written: now, start: start, event: event, anniversary: next)
    }
}

enum Dates {
    static func calendar(_ zone: TimeZone = .current) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = Locale(identifier: "ru_RU")
        calendar.timeZone = zone
        calendar.firstWeekday = 2
        return calendar
    }

    static func day(_ date: Date, zone: TimeZone = .current) -> String {
        let c = calendar(zone).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }

    static func parse(_ text: String?, zone: TimeZone = .current) -> Date? {
        guard let text else { return nil }
        if text.count == 10 {
            let parts = text.split(separator: "-").compactMap { Int($0) }
            guard parts.count == 3, let date = calendar(zone).date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])),
                  day(date, zone: zone) == text else { return nil }
            return date
        }
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return format.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }

    static func instant(_ date: Date) -> String {
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return format.string(from: date)
    }

    static func label(_ text: String?, time: Bool = false) -> String {
        guard let date = parse(text) else { return "" }
        let f = DateFormatter()
        f.locale = Locale(identifier: "ru_RU")
        f.dateFormat = time ? "d MMMM, HH:mm" : "d MMMM yyyy"
        return f.string(from: date)
    }

    static func range(containing date: Date, zone: TimeZone = .current) -> DateInterval {
        let c = calendar(zone)
        return c.dateInterval(of: .month, for: date)!
    }

    static func days(from start: Date, through now: Date, zone: TimeZone = .current) -> Int {
        let c = calendar(zone)
        return max(1, (c.dateComponents([.day], from: c.startOfDay(for: start), to: c.startOfDay(for: now)).day ?? 0) + 1)
    }

    static func anniversary(_ date: Date, after now: Date, zone: TimeZone = .current, clampToMonth:Bool = false) -> Date? {
        let c = calendar(zone)
        let first = max(c.component(.year, from: date) + 1, c.component(.year, from: now))
        let month = c.component(.month, from: date)
        for year in first...(first + 8) {
            var day = c.component(.day,from:date)
            if clampToMonth, let firstDay = c.date(from:DateComponents(year:year,month:month,day:1)),
               let range = c.range(of:.day,in:.month,for:firstDay) { day = min(day,range.count) }
            if let next = c.date(from: DateComponents(year: year, month: month, day: day)),
               next >= c.startOfDay(for: now), c.component(.month, from: next) == month { return next }
        }
        return nil
    }
}

/// A date picked explicitly (or already saved) is independent of the start.
/// A time-only edit still follows the start to another calendar day.
struct EventEndSelection {
    private var explicitEnd: Date?
    private var chosenTime: DateComponents?

    init(saved: Date? = nil) { explicitEnd = saved }

    func value(start: Date, allDay: Bool, zone: TimeZone) -> Date {
        if let explicitEnd { return explicitEnd }
        if allDay { return start }
        let calendar = Dates.calendar(zone)
        if let time = chosenTime,
           let end = calendar.date(bySettingHour: time.hour ?? 0, minute: time.minute ?? 0, second: 0, of: start),
           calendar.isDate(end, inSameDayAs: start) { return end }
        let suggested = start.addingTimeInterval(3600)
        guard let day = calendar.dateInterval(of: .day, for: start) else { return start }
        // The default hour must not move a late event to tomorrow.
        return max(start, min(suggested, day.end.addingTimeInterval(-60)))
    }

    mutating func select(_ end: Date, start: Date, allDay: Bool, zone: TimeZone) {
        guard end != value(start: start, allDay: allDay, zone: zone) else { return }
        let calendar = Dates.calendar(zone)
        if explicitEnd != nil || !calendar.isDate(start, inSameDayAs: end) {
            explicitEnd = end
        } else if !allDay {
            chosenTime = calendar.dateComponents([.hour, .minute], from: end)
        }
    }
}

enum CalendarCategory {
    static let choices = [
        ("relationship", "Отношения"), ("date", "Свидание"), ("birthday", "День рождения"),
        ("holiday", "Праздник"), ("trip", "Путешествие"), ("family", "Семья"),
        ("task", "Дела"), ("shopping", "Покупки"), ("other", "Другое")
    ]
    static func label(_ key: String?) -> String {
        if key == "vehicle" { return "Автомобиль" }
        if key == "travel" { return "Путешествие" }
        if key == "plan" { return "Планы" }
        return choices.first { $0.0 == key }?.1 ?? "Событие"
    }
}

extension Event {
    func cardTime(showDate: Bool = false, deviceZone: TimeZone = .current) -> String {
        guard let first = start else { return "" }
        let dayOnly = allDay == true
        let calendar = Dates.calendar(dayOnly ? .current : deviceZone)
        let last = occurrenceEnd == nil ? nil : end
        let spansDays = last.map { !calendar.isDate(first, inSameDayAs: $0) } ?? false
        let formatter = DateFormatter()
        formatter.locale = calendar.locale
        formatter.timeZone = calendar.timeZone
        func format(_ date: Date, _ pattern: String) -> String {
            formatter.dateFormat = pattern
            return formatter.string(from: date)
        }
        if spansDays, let last {
            let acrossYears = calendar.component(.year, from: first) != calendar.component(.year, from: last)
            let date = acrossYears || showDate ? "d MMM yyyy" : "d MMM"
            if dayOnly { return format(first, date) + " – " + format(last, date) + " · Весь день" }
            return format(first, date + ", HH:mm") + " – " + format(last, date + ", HH:mm")
        }
        let prefix = showDate ? format(first, "d MMM yyyy") + " · " : ""
        if dayOnly { return prefix + "Весь день" }
        return prefix + format(first, "HH:mm") + (last.map { "–" + format($0, "HH:mm") } ?? "")
    }

    func deletionQuery(scope: String) throws -> [String: String] {
        guard editable else { throw Failure.blocked }
        if scope == "series" { return ["scope": scope] }
        guard ["one", "future"].contains(scope), let rule = recurrence, rule.frequency != "none",
              let date = Dates.parse(anchor) else { throw Failure.invalid }
        return ["scope": scope, "occurrenceStart": Dates.instant(date), "occurrenceDate": anchorDay]
    }
}

struct MonthIndex {
    let days: [Date]
    let offset: Int
    let events: [Date: [Event]]
    let ordered: [Event]

    init(day: Date, items: [Event]) {
        let c = Dates.calendar()
        let range = Dates.range(containing: day)
        offset = (c.component(.weekday, from: range.start) - c.firstWeekday + 7) % 7
        days = (0..<31).compactMap { c.date(byAdding: .day, value: $0, to: range.start) }.filter { $0 < range.end }
        var result = [Date: [Event]]()
        let sorted = items.compactMap { item in item.start.map { ($0, item) } }.sorted { $0.0 < $1.0 }
        ordered = sorted.map { $0.1 }
        for (start, event) in sorted {
            guard let end = event.end else { continue }
            var date = max(c.startOfDay(for: start), range.start)
            let last = c.startOfDay(for: end)
            while date <= last && date < range.end {
                result[date, default: []].append(event)
                guard let next = c.date(byAdding: .day, value: 1, to: date) else { break }
                date = next
            }
        }
        events = result
    }
}

enum CivilDay {
    enum Kind: String { case holiday, transfer, working }
    struct Mark: Equatable { let kind: Kind; let label: String }
    static let holidays = [
        "01-01":"Новогодние каникулы","01-02":"Новогодние каникулы","01-03":"Новогодние каникулы",
        "01-04":"Новогодние каникулы","01-05":"Новогодние каникулы","01-06":"Новогодние каникулы",
        "01-07":"Рождество Христово","01-08":"Новогодние каникулы","02-23":"День защитника Отечества",
        "03-08":"Международный женский день","05-01":"Праздник Весны и Труда","05-09":"День Победы",
        "06-12":"День России","11-04":"День народного единства"
    ]
    static let transfers = ["2026-01-09":"03.01","2026-03-09":"08.03","2026-05-11":"09.05","2026-12-31":"04.01",
        "2027-02-22":"20.02","2027-05-03":"01.05","2027-05-10":"09.05","2027-06-14":"12.06",
        "2027-11-05":"02.01","2027-12-31":"03.01"]
    static func mark(_ key: String) -> Mark? {
        guard key.count == 10, key.hasPrefix("2026-") || key.hasPrefix("2027-") else { return nil }
        if let name = holidays[String(key.suffix(5))] { return Mark(kind:.holiday,label:name) }
        if let from = transfers[key] { return Mark(kind:.transfer,label:"Перенесённый выходной с " + from) }
        if key == "2027-02-20" { return Mark(kind:.working,label:"Рабочая суббота · выходной перенесён на 22.02") }
        return nil
    }
    static func noun(_ n: Int) -> String {
        if (11...14).contains(n % 100) { return "дней" }
        switch n % 10 { case 1:return "день"; case 2...4:return "дня"; default:return "дней" }
    }
    static func number(_ n: Int, from key: String, zone: TimeZone = .current) -> Date? {
        guard n > 0, let day = Dates.parse(key,zone:zone) else { return nil }
        return Dates.calendar(zone).date(byAdding:.day,value:n-1,to:day)
    }
    static func relative(_ date: Date, now: Date, zone: TimeZone = .current) -> String? {
        let c = Dates.calendar(zone)
        switch c.dateComponents([.day],from:c.startOfDay(for:now),to:c.startOfDay(for:date)).day {
        case 0: return "Сегодня"
        case 1: return "Завтра"
        default: return nil
        }
    }
}

extension Summary {
    func accountDays(at now:Date) -> Int? {
        guard let created = Dates.parse(couple?.created_at) else { return daysInTwo }
        return Dates.days(from:created,through:now)
    }
    func count(at now: Date) -> Int? {
        guard daysFromRelationshipStart == true, let start = Dates.parse(relationshipStartDate) else {
            if daysFromRelationshipStart == false, let created = Dates.parse(couple?.created_at) {
                return Dates.days(from:created,through:now)
            }
            return daysTogether
        }
        return Dates.days(from:start,through:now)
    }
}

extension Summary.Moment {
    func isCurrentOrUpcoming(at now: Date) -> Bool {
        if allDay == true {
            let today = Dates.day(now)
            let first = String(startsAt.prefix(10))
            // Web stores an inclusive last day as 23:59:59.999Z and Apple uses exclusive midnight.
            if first >= today { return true }
            guard let endsAt, let end = Dates.parse(endsAt, zone: TimeZone(secondsFromGMT: 0)!),
                let midnight = Dates.parse(today + "T00:00:00Z") else { return false }
            return end > midnight
        }
        guard let start = Dates.parse(startsAt) else { return false }
        if let end = Dates.parse(endsAt), end > start { return now < end }
        return now <= start
    }

    func label(at now: Date) -> String {
        let key = allDay == true ? String(startsAt.prefix(10)) : startsAt
        let date = Dates.label(key, time:allDay != true)
        let relative = Dates.parse(key).flatMap { CivilDay.relative($0,now:now) }
        return [date,relative].compactMap { $0 }.joined(separator:" · ")
    }
}
