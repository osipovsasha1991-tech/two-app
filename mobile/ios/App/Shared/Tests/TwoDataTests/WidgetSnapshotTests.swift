import Foundation
import XCTest
@testable import TwoData

final class WidgetSnapshotTests: XCTestCase {
    let now = Date(timeIntervalSince1970: 86400 * 10 + 60)

    func testCountsLocalMidnights() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let value = WidgetSnapshot(written: now, start: now.addingTimeInterval(-120), event: nil, anniversary: nil)
        XCTAssertEqual(value.days(at: now, calendar: calendar), 2)
        XCTAssertNil(value.days(at: now.addingTimeInterval(-1)))
        XCTAssertNil(value.days(at: now.addingTimeInterval(86400)))
    }

    func testSnapshotContainsOnlyDates() throws {
        let value = WidgetSnapshot(written: now, start: now, event: now, anniversary: now)
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
        let dates = try XCTUnwrap(object as? [String: NSNumber])
        XCTAssertEqual(Set(dates.keys), ["written", "start", "event", "anniversary"])
    }
}
