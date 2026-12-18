import SwiftUI
import WidgetKit

private struct Entry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?
}

private struct Dates: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry(date: .now, snapshot: nil) }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(placeholder(in: context))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        let now = Date()
        guard let data = WidgetSnapshot.read(), data.valid(at: now) else {
            completion(Timeline(entries: [Entry(date: now, snapshot: nil)], policy: .never))
            return
        }
        let midnight = Calendar.current.startOfDay(for: now).addingTimeInterval(1)
        let tomorrow = Calendar.current.date(byAdding: .day, value: 1, to: midnight)
        let times = [now, tomorrow, data.event].compactMap { $0 }.filter { $0 >= now && $0 < data.expiry }
        var entries = Set(times).sorted().map { Entry(date: $0, snapshot: data) }
        entries.append(Entry(date: data.expiry, snapshot: nil))
        completion(Timeline(entries: entries, policy: .atEnd))
    }
}

private enum Kind: String {
    case together, nextEvent, anniversary

    var title: String {
        switch self {
        case .together: return "Дней вместе"
        case .nextEvent: return "Общее событие"
        case .anniversary: return "Памятная дата"
        }
    }
}

@MainActor private func configuration(_ type: Kind) -> some WidgetConfiguration {
    let identity = WidgetIdentity.current
    return StaticConfiguration(kind: identity.kind(type.rawValue), provider: Dates()) { entry in
        VStack(alignment: .leading, spacing: 8) {
            Text(identity.displayName).tracking(3).font(.caption)
            Spacer()
            Group {
                if let data = entry.snapshot, data.valid(at: entry.date) {
                    if type == .together, let days = data.days(at: entry.date) {
                        Text(String(days))
                    } else if type == .nextEvent, let date = data.event, date > entry.date {
                        Text(date, format: .dateTime.day().month(.abbreviated).hour().minute())
                    } else if type == .anniversary, let date = data.anniversary,
                              Calendar.current.startOfDay(for: date) >= Calendar.current.startOfDay(for: entry.date) {
                        Text(date, format: .dateTime.day().month(.wide))
                    } else {
                        Text("Нет даты")
                    }
                } else {
                    Text("Откройте \(identity.displayName)")
                }
            }
            .font(.system(.title2, design: .serif)).minimumScaleFactor(0.7).privacySensitive()
            Text(type.title).font(.footnote)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(Color(red: 0.1, green: 0.26, blue: 0.19))
        .containerBackground(Color(red: 0.98, green: 0.97, blue: 0.94), for: .widget)
        .widgetURL(identity.url(calendar: type == .nextEvent))
    }
    .configurationDisplayName(type.title)
    .description("Разрешите показ дат в настройках \(identity.displayName).")
    .supportedFamilies([.systemSmall])
}

private struct TogetherWidget: Widget {
    var body: some WidgetConfiguration { configuration(.together) }
}

private struct EventWidget: Widget {
    var body: some WidgetConfiguration { configuration(.nextEvent) }
}

private struct AnniversaryWidget: Widget {
    var body: some WidgetConfiguration { configuration(.anniversary) }
}

@main
struct TwoWidgets: WidgetBundle {
    var body: some Widget {
        TogetherWidget()
        EventWidget()
        AnniversaryWidget()
    }
}
