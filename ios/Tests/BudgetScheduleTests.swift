import XCTest
@testable import TWOData

final class BudgetScheduleTests: XCTestCase {
    func testSplit() {
        for n in 1...6 {
            let pay = BudgetSchedule.Income(amount:"8 550,23",parts:BudgetSchedule.Income.split(n),skipped:false)
            XCTAssertNil(pay.error)
            XCTAssertEqual(pay.payments.reduce(0,+),855023)
        }
        var pay = BudgetSchedule.Income(amount:"1",skipped:false)
        pay.setShare(60,at:0)
        XCTAssertEqual(pay.payments,[60,40])
        pay.parts[0].day = pay.parts[1].day
        XCTAssertNotNil(pay.error)
        XCTAssertFalse("-50".validCash)
        XCTAssertFalse("1234.567".validCash)
    }
    func testProjection() throws {
        var p = BudgetSchedule(shared:true,start:"2027-01")
        p.opening = "35000"
        p.income[0] = .init(amount:"120000",skipped:false)
        p.income[0].setShare(60,at:0)
        p.income[1] = .init(amount:"90000",parts:[.init(day:10,pct:50),.init(day:25,pct:50)],skipped:false)
        p.debts = [.init(name:"Автокредит",amount:"360000",sum:"24000",next:"2027-01-12",end:"2028-03-16")]
        p.bills = [.init(cat:4,name:"Аренда",owner:2,sum:"45000",day:3),
                   .init(name:"ЖКХ",sum:"6500",approx:true,meter:31),
                   .init(cat:1,name:"Интернет",sum:"900",day:15),.init(cat:3,name:"Музыка",sum:"799",day:18)]
        p.goal = .init(name:"Отпуск",sum:"30000",target:"240000",saved:"60000",day:21)
        XCTAssertEqual(p.project(0).total,10280100)
        XCTAssertEqual(p.project(0).low,-1000000)
        XCTAssertEqual(p.project(0).gap,3)
        p.bills[0].day = 6
        XCTAssertEqual(p.project(0).low,3500000)
        XCTAssertEqual(p.project(1).entries.last?.day,28)
        XCTAssertEqual(p.project(13).entries.last?.day,29)
        XCTAssertEqual(p.project(15).debts,0)
        p.goal?.target = "232300"
        XCTAssertEqual(p.project(5).savings,2230000)
        XCTAssertEqual(p.project(6).savings,0)
        var running = p.opening.units
        for i in 0..<18 {
            XCTAssertEqual(p.openingAt(i),running)
            running += p.project(i).total
        }
        XCTAssertEqual(try JSONDecoder().decode(BudgetSchedule.self,from:JSONEncoder().encode(p)),p)
    }
}
