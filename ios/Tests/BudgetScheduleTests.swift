import XCTest
@testable import TWOData

final class BudgetScheduleTests: XCTestCase {
    func testEarlyPaymentOnlyClearsOneOccurrenceAndKeepsForecast() throws {
        var plan = BudgetSchedule(shared: false, start: "2027-01")
        plan.bills = [.init(name: "Интернет", sum: "900", day: 10, meter: 12)]
        let original = plan.project(0).total
        func mark(_ paid: Bool) -> BudgetPayment {
            .init(viewer: "me", scope: "personal", association: nil, revision: "a", kind: "bills",
                  index: 0, month: "2027-01", markedOn: "2027-01-05", paid: paid)
        }
        try mark(true).apply(to: &plan)
        let saved = try JSONDecoder().decode(BudgetSchedule.self, from: JSONEncoder().encode(plan))
        XCTAssertEqual(saved.project(0).total, original)
        XCTAssertEqual(saved.project(0).upcoming(on: "2027-01-05", recorded: []).map(\.day), [12])
        XCTAssertEqual(saved.nextPayment(on: "2027-01-05", recorded: [])?.date, "2027-02-10")
        try mark(false).apply(to: &plan)
        XCTAssertEqual(plan.nextPayment(on: "2027-01-05", recorded: [])?.date, "2027-01-10")
    }

    func testHomeExpiresAtEndRatherThanMidnight() throws {
        let start = "2026-12-27T19:00:00+03:00"
        let end = "2026-12-27T20:00:00+03:00"
        var event = Summary.Moment(id: "visit", title: "Приём", startsAt: start, tripId: nil, category: nil,
            calendarEventId: nil, daysUntil: 0, endsAt: end, allDay: false)
        XCTAssertTrue(event.isCurrentOrUpcoming(at: try XCTUnwrap(Dates.parse("2026-12-27T16:30:00Z"))))
        XCTAssertFalse(event.isCurrentOrUpcoming(at: try XCTUnwrap(Dates.parse(end))))
        XCTAssertFalse(event.isCurrentOrUpcoming(at: try XCTUnwrap(Dates.parse("2026-12-27T21:00:00+03:00"))))
        event.endsAt = nil
        XCTAssertFalse(event.isCurrentOrUpcoming(at: try XCTUnwrap(Dates.parse(end))))
        var day = Summary.Moment(id: "day", title: "День", startsAt: "2026-12-27", tripId: nil, category: nil,
            calendarEventId: nil, daysUntil: 0, endsAt: "2026-12-29", allDay: true)
        XCTAssertTrue(day.isCurrentOrUpcoming(at: try XCTUnwrap(Dates.parse("2026-12-28"))))
        XCTAssertFalse(day.isCurrentOrUpcoming(at: try XCTUnwrap(Dates.parse("2026-12-29"))))
        day.endsAt = "2026-12-29T23:59:59.999Z"
        XCTAssertTrue(day.isCurrentOrUpcoming(at: try XCTUnwrap(Dates.parse("2026-12-29"))))
    }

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

    func testHomeMasksCalendarAmountsWithoutChangingEvent() {
        let title = "Зарплата · Анна · 80 000,75 ₽"
        let event = Summary.Moment(
            id: "1", title: title, startsAt: "2026-12-27", tripId: nil, category: "other",
            calendarEventId: nil, daysUntil: 0, allDay: true)
        XCTAssertEqual(event.homeTitle(hideAmounts: false), "Зарплата · Анна")
        XCTAssertEqual(event.homeTitle(hideAmounts: true), "Зарплата · Анна · ••• ₽")
        XCTAssertEqual(event.title, title)
        let dinner = Summary.Moment(
            id: "2", title: "Ужин в 20:30", startsAt: "2026-12-27", tripId: nil, category: "other",
            calendarEventId: nil, daysUntil: 0, allDay: false)
        XCTAssertEqual(dinner.homeTitle(hideAmounts: true), "Ужин в 20:30")
    }

    func testCompactForecastAndRecordedPayment() throws {
        var p = BudgetSchedule(shared: true, start: "2026-12")
        p.income[0] = .init(amount: "80000", skipped: false)
        p.income[1] = .init(amount: "60000", skipped: false)
        p.bills = [
            .init(name: "Аренда", sum: "54000", day: 5),
            .init(name: "Интернет", sum: "900", day: 28, meter: 27),
        ]
        p.debts = [.init(name: "Кредит", sum: "16500", next: "2026-12-14", end: "2027-01-14")]
        p.goal = .init(name: "Отпуск", sum: "20000", target: "120000", saved: "60000", day: 30)
        let day = "2026-12-27"
        XCTAssertEqual(p.overview(on: day).total, 4_860_000)
        let bill = try XCTUnwrap(p.nextPayment(on: day, recorded: []))
        XCTAssertEqual(bill.source, .bill(1))
        XCTAssertEqual(bill.date, "2026-12-28")
        let ref = try XCTUnwrap(bill.reference)
        let recorded: Set<String> = [ref]
        XCTAssertEqual(p.nextPayment(on: day, recorded: recorded)?.source, .goal)
        XCTAssertEqual(p.nextPayment(on: "2026-12-31", recorded: recorded)?.date, "2027-01-05")
        XCTAssertEqual(p.nextPayment(on: "2027-01-25", recorded: recorded)?.date, "2027-01-28")
        XCTAssertEqual(p.overview(on: day).total, 4_860_000)
        p.bills[1].sum = "1500"
        XCTAssertEqual(p.overview(on: day).total, 4_800_000)
        XCTAssertEqual(p.overview(on: day, offset: 2).total, 6_450_000)
        XCTAssertEqual(p.overview(on: "2026-11-30").key, "2026-12")
    }

    func testDistinctIdenticalPaymentsAndMonthEnd() throws {
        var p = BudgetSchedule(shared: true, start: "2028-02")
        let bill = BudgetSchedule.Bill(name: "Телефон", sum: "700", day: 31)
        p.bills = [bill, bill]
        let one = try XCTUnwrap(p.nextPayment(on: "2028-01-31", recorded: []))
        XCTAssertEqual(one.date, "2028-02-29")
        let ref = try XCTUnwrap(one.reference)
        let two = try XCTUnwrap(p.nextPayment(on: "2028-02-29", recorded: [ref]))
        XCTAssertEqual(two.source, .bill(1))
        XCTAssertNotEqual(one.reference, two.reference)
        XCTAssertEqual(
            p.nextPayment(on: "2028-02-29", recorded: [ref, try XCTUnwrap(two.reference)])?.date, "2028-03-31")
        XCTAssertNil(BudgetSchedule(shared: false).nextPayment(on: "2028-02-01", recorded: []))
    }

    @MainActor func testSharedFeedIsScopedToOneSession() async throws {
        let client = Client(environment: .mock, transport: MockServer(populated: true), vault: MemoryVault())
        let repo = Repository(client: client, cache: OfflineCache())
        _ = try await client.write(
            .login, body: Login(email: "example@example.invalid", password: UUID().uuidString), as: Acknowledged.self)
        let store = Store(repository: repo)
        await store.restore()
        let feed = store.finance
        let now = Dates.day(Date())
        await feed.refresh(store, day: now)
        XCTAssertEqual(feed.plans?.couple?.plan.overview(on: now).total, 4_860_000)
        XCTAssertNotNil(feed.ledger)
        XCTAssertNotNil(feed.plans?.personal)
        let payment = try XCTUnwrap(feed.plans?.couple?.plan.nextPayment(on: now, recorded: []))
        let marker = try XCTUnwrap(payment.reference)
        let plans = try XCTUnwrap(feed.plans)
        let before = try XCTUnwrap(feed.ledger)
        let draft = PlannedExpense(entry: payment, revision: try XCTUnwrap(plans.couple?.revision))
        XCTAssertNoThrow(
            try draft.validate(plans: plans, ledger: before, viewer: store.userID, today: now, paidOn: now))
        XCTAssertThrowsError(try draft.validate(plans: plans, ledger: before, viewer: "other", today: now, paidOn: now))
        XCTAssertThrowsError(
            try draft.validate(plans: plans, ledger: before, viewer: store.userID, today: now, paidOn: "2000-01-01"))
        let stale = PlannedExpense(entry: payment, revision: "old")
        XCTAssertThrowsError(
            try stale.validate(plans: plans, ledger: before, viewer: store.userID, today: now, paidOn: now))
        try await store.change(
            .finance, .post,
            [
                "kind": "expense", "title": .s(payment.title), "currency": "RUB",
                "amount": "900", "paidOn": .s(now), "comment": .s(marker), "paidBy": "me", "category": "Дом",
                "splitMethod": "equal",
            ])
        await feed.refresh(store, day: now)
        XCTAssertTrue(feed.recorded.contains(marker))
        let after = try XCTUnwrap(feed.ledger)
        XCTAssertThrowsError(
            try draft.validate(plans: plans, ledger: after, viewer: store.userID, today: now, paidOn: now))
        XCTAssertEqual(feed.plans?.couple?.plan.overview(on: now).total, 4_860_000)
        feed.hidden = true
        store.sessionID = UUID()
        XCTAssertFalse(store.finance.hidden)
        XCTAssertNil(store.finance.plans)
        XCTAssertNil(store.finance.ledger)
        await feed.refresh(store, day: now)
        XCTAssertNil(feed.plans)
    }

    @MainActor func testPersonalPlanInSoloSpaceAndOfflineClearing() async throws {
        let client = Client(environment: .mock, transport: MockServer(paired: false), vault: MemoryVault())
        let repo = Repository(client: client, cache: OfflineCache())
        _ = try await client.write(
            .login, body: Login(email: "example@example.invalid", password: UUID().uuidString), as: Acknowledged.self)
        let store = Store(repository: repo)
        await store.restore()
        let now = Dates.day(Date())
        XCTAssertEqual(store.access, .setup)
        await store.finance.refresh(store, day: now)
        XCTAssertNil(store.finance.plans)
        try await store.change(.create, .post, ["name": "Дом"])
        await store.restore()
        XCTAssertTrue(store.membership.solo)
        let feed = store.finance
        await feed.refresh(store, day: now)
        XCTAssertNotNil(feed.plans)
        XCTAssertNil(feed.plans?.couple)
        XCTAssertNil(feed.plans?.association)
        let plan = BudgetSchedule(shared: false)
        let request = BudgetRequest(
            viewer: store.userID, scope: "personal", association: nil, revision: nil, plan: plan)
        let payload = try JSONEncoder().encode(request)
        try await store.mutation { _ = try await client.raw(FinanceFeed.path, method: .put, body: payload) }
        await feed.refresh(store, day: now)
        XCTAssertEqual(feed.plans?.personal?.plan, plan)
        XCTAssertTrue(feed.personal)
        store.offline = true
        await feed.refresh(store, day: now)
        XCTAssertNil(feed.plans)
        XCTAssertNil(feed.ledger)
    }
}
