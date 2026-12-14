import Foundation

extension WidgetSnapshot {
    static func filtered(dates: [Milestone], events: [Event], now: Date) -> WidgetSnapshot {
        var start: Date?
        var next: Date?
        for date in dates where !date.sensitive && date.showOnHome && ["relationship_start","wedding"].contains(date.kind) {
            guard let day = Dates.parse(date.eventDate), day <= now else { continue }
            if date.kind == "relationship_start" { start = min(start ?? day, day) }
            if let anniversary = Dates.anniversary(day, after: now) { next = min(next ?? anniversary, anniversary) }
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

    static func anniversary(_ date: Date, after now: Date, zone: TimeZone = .current) -> Date? {
        let c = calendar(zone)
        let first = max(c.component(.year, from: date) + 1, c.component(.year, from: now))
        let month = c.component(.month, from: date)
        for year in first...(first + 8) {
            if let next = c.date(from: DateComponents(year: year, month: month, day: c.component(.day, from: date))),
               next >= c.startOfDay(for: now), c.component(.month, from: next) == month { return next }
        }
        return nil
    }
}

enum CalendarCategory {
    static let choices = [
        ("relationship", "Отношения"), ("date", "Свидание"), ("birthday", "День рождения"),
        ("holiday", "Праздник"), ("trip", "Путешествие"), ("family", "Семья"),
        ("task", "Дела"), ("shopping", "Покупки"), ("other", "Другое")
    ]
    static func label(_ key: String?) -> String {
        if key == "travel" { return "Путешествие" }
        if key == "plan" { return "Планы" }
        return choices.first { $0.0 == key }?.1 ?? "Событие"
    }
}

extension Event {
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
