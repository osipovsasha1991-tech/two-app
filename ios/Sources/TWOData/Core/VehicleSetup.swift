import Foundation

struct VehicleCount: Decodable {
    let count: Int

    var caption: String {
        let word: String
        switch (count % 100, count % 10) {
        case (11...14, _): word = "машин"
        case (_, 1): word = "машина"
        case (_, 2...4): word = "машины"
        default: word = "машин"
        }
        return "\(count) \(word)"
    }
}

struct VehicleSetup {
    enum Step: Int, CaseIterable {
        case make, model, photo, access, osago, kasko, service, review

        var planKey: String? {
            switch self {
            case .osago: return "osago"
            case .kasko: return "kasko"
            case .service: return "service"
            default: return nil
            }
        }
    }

    private(set) var step = Step.make
    private(set) var fromReview = false

    mutating func edit(_ target: Step) {
        step = target
        fromReview = true
    }

    mutating func advance() {
        if fromReview && step != .make {
            step = .review
        } else {
            step = Step(rawValue: step.rawValue + 1) ?? .review
        }
        if step == .review { fromReview = false }
    }

    mutating func back() {
        if fromReview {
            step = .review
            fromReview = false
        } else {
            step = Step(rawValue: step.rawValue - 1) ?? .make
        }
    }

    static func policyEnd(_ date: Date, calendar: Calendar = .current) -> Date {
        // Advance the day before the anniversary, including a 29 February start.
        if calendar.component(.month, from: date) == 2 && calendar.component(.day, from: date) == 29 {
            return calendar.date(byAdding: .year, value: 1, to: date) ?? date
        }
        guard let anniversary = calendar.date(byAdding: .year, value: 1, to: date) else { return date }
        return calendar.date(byAdding: .day, value: -1, to: anniversary) ?? date
    }

    static func price(_ text: String) -> Decimal? {
        let cleaned = text.filter { !$0.isWhitespace }.replacingOccurrences(of: ",", with: ".")
        guard cleaned.range(of: #"^[0-9]{1,9}(\.[0-9]{1,2})?$"#, options: .regularExpression) != nil else { return nil }
        return Decimal(string: cleaned, locale: Locale(identifier: "en_US_POSIX"))
    }
}
