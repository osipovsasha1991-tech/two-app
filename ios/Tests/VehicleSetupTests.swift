import XCTest
@testable import TWOData

final class VehicleSetupTests: XCTestCase {
    func testSequenceAndReview() {
        var flow = VehicleSetup()
        for step in VehicleSetup.Step.allCases {
            XCTAssertEqual(flow.step, step)
            flow.advance()
        }
        XCTAssertEqual(flow.step, .review)
        flow.edit(.make)
        flow.advance()
        XCTAssertEqual(flow.step, .model)
        flow.advance()
        XCTAssertEqual(flow.step, .review)
        flow.edit(.access)
        flow.back()
        XCTAssertEqual(flow.step, .review)
        flow.back()
        XCTAssertEqual(flow.step, .service)
        flow.back()
        XCTAssertEqual(flow.step.planKey, "kasko")
    }

    func testPolicyEnd() throws {
        let calendar = Calendar(identifier: .gregorian)
        for (start, end) in [([2026,1,1],[2026,12,31]), ([2024,2,29],[2025,2,28]), ([2023,3,1],[2024,2,29])] {
            let from = try XCTUnwrap(calendar.date(from: DateComponents(year:start[0], month:start[1], day:start[2])))
            let expected = try XCTUnwrap(calendar.date(from: DateComponents(year:end[0], month:end[1], day:end[2])))
            XCTAssertEqual(VehicleSetup.policyEnd(from, calendar:calendar), expected)
        }
    }

    func testExpenses() {
        XCTAssertEqual(VehicleSetup.price("8 500,50"), Decimal(850050) / 100)
        XCTAssertEqual(VehicleSetup.price("0"), 0)
        for invalid in ["", "-34", "100.007", "1000000000", "1.2.3"] {
            XCTAssertNil(VehicleSetup.price(invalid))
        }
    }
}
