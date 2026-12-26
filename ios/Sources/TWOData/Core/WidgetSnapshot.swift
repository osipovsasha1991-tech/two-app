import Foundation

// Compiled into both the app and its WidgetKit extension.
enum WidgetIdentity: String, Sendable {
    case standard = "ru.only-two.app"
    case staging = "ru.only-two.app.staging"

    #if TWO_LAB && TWO_LIVE_BETA
    case lab = "ru.only-two.app.lab"
    static let current: Self = .lab
    #elseif TWO_STAGING || TWO_LIVE_BETA
    static let current: Self = .staging
    #else
    static let current: Self = .standard
    #endif

    var appGroup: String { "group." + rawValue }
    var scheme: String {
        #if TWO_LAB && TWO_LIVE_BETA
        if self == .lab { return "two-lab" }
        #endif
        return self == .staging ? "two-staging" : "two"
    }
    var displayName: String {
        #if TWO_LAB && TWO_LIVE_BETA
        if self == .lab { return "TWO Lab" }
        #endif
        #if TWO_LIVE_BETA
        return "TWO"
        #else
        return self == .staging ? "TWO Stage" : "TWO"
        #endif
    }

    func kind(_ name: String) -> String { rawValue + "." + name }

    func url(calendar: Bool) -> URL? {
        URL(string: scheme + "://space" + (calendar ? "?tab=calendar" : ""))
    }
}

// Only dates may cross into the app group. No account IDs, event titles or authentication material.
struct WidgetSnapshot: Codable, Sendable {
    let written: Date
    let start: Date?
    let event: Date?
    let anniversary: Date?

    var expiry: Date { written.addingTimeInterval(24 * 3600) }

    func valid(at date: Date) -> Bool { written <= date && date < expiry }

    func days(at date: Date, calendar: Calendar = .current) -> Int? {
        guard valid(at: date), let start, start <= date else { return nil }
        return calendar.dateComponents([.day], from: calendar.startOfDay(for: start),
                                       to: calendar.startOfDay(for: date)).day.map { $0 + 1 }
    }

    #if os(iOS)
    private static var file: URL? {
        #if TWO_LIVE_BETA
        let name = "native-live-beta-v2-dates.json"
        #elseif TWO_STAGING
        let name = "native-beta-v2-dates.json"
        #elseif DEBUG
        let name = "native-stage-dates.json"
        #else
        let name = "native-two-dates.json"
        #endif
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: WidgetIdentity.current.appGroup)?
            .appendingPathComponent(name)
    }

    static var enabled: Bool {
        guard let file else { return false }
        return FileManager.default.fileExists(atPath: file.path)
    }

    static func read() -> Self? {
        guard let file, let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }

    func save() throws {
        guard var url = Self.file else { throw URLError(.cannotCreateFile) }
        try JSONEncoder().encode(self).write(to: url, options: [.atomic, .completeFileProtection])
        var options = URLResourceValues()
        options.isExcludedFromBackup = true
        try url.setResourceValues(options)
    }

    static func remove() {
        if let file { try? FileManager.default.removeItem(at: file) }
    }
    #endif
}
