import XCTest
@testable import TWOData
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

final class ProductionParityTests: XCTestCase {
    func testEveryCivilDateAgainstWeb345() throws {
        // Generated from russianCalendarDay in 09b72dd. Unlisted civil dates map to null.
        let reference = [
            "2026-01-01":"holiday|Новогодние каникулы",
            "2026-01-02":"holiday|Новогодние каникулы",
            "2026-01-03":"holiday|Новогодние каникулы",
            "2026-01-04":"holiday|Новогодние каникулы",
            "2026-01-05":"holiday|Новогодние каникулы",
            "2026-01-06":"holiday|Новогодние каникулы",
            "2026-01-07":"holiday|Рождество Христово",
            "2026-01-08":"holiday|Новогодние каникулы",
            "2026-01-09":"transfer|Перенесённый выходной с 03.01",
            "2026-02-23":"holiday|День защитника Отечества",
            "2026-03-08":"holiday|Международный женский день",
            "2026-03-09":"transfer|Перенесённый выходной с 08.03",
            "2026-05-01":"holiday|Праздник Весны и Труда",
            "2026-05-09":"holiday|День Победы",
            "2026-05-11":"transfer|Перенесённый выходной с 09.05",
            "2026-06-12":"holiday|День России",
            "2026-11-04":"holiday|День народного единства",
            "2026-12-31":"transfer|Перенесённый выходной с 04.01",
            "2027-01-01":"holiday|Новогодние каникулы",
            "2027-01-02":"holiday|Новогодние каникулы",
            "2027-01-03":"holiday|Новогодние каникулы",
            "2027-01-04":"holiday|Новогодние каникулы",
            "2027-01-05":"holiday|Новогодние каникулы",
            "2027-01-06":"holiday|Новогодние каникулы",
            "2027-01-07":"holiday|Рождество Христово",
            "2027-01-08":"holiday|Новогодние каникулы",
            "2027-02-20":"working|Рабочая суббота · выходной перенесён на 22.02",
            "2027-02-22":"transfer|Перенесённый выходной с 20.02",
            "2027-02-23":"holiday|День защитника Отечества",
            "2027-03-08":"holiday|Международный женский день",
            "2027-05-01":"holiday|Праздник Весны и Труда",
            "2027-05-03":"transfer|Перенесённый выходной с 01.05",
            "2027-05-09":"holiday|День Победы",
            "2027-05-10":"transfer|Перенесённый выходной с 09.05",
            "2027-06-12":"holiday|День России",
            "2027-06-14":"transfer|Перенесённый выходной с 12.06",
            "2027-11-04":"holiday|День народного единства",
            "2027-11-05":"transfer|Перенесённый выходной с 02.01",
            "2027-12-31":"transfer|Перенесённый выходной с 03.01",
        ]
        for zoneName in ["Asia/Vladivostok","America/Los_Angeles"] {
            let zone = try XCTUnwrap(TimeZone(identifier:zoneName))
            for n in 1...730 {
                let key = Dates.day(try XCTUnwrap(CivilDay.number(n,from:"2026-01-01",zone:zone)),zone:zone)
                let mark = CivilDay.mark(key)
                XCTAssertEqual(mark.map { $0.kind.rawValue + "|" + $0.label },reference[key],key)
            }
        }
        XCTAssertNil(CivilDay.mark("2028-01-01"))
        XCTAssertNil(CivilDay.mark("2025-12-31"))
    }

    func testInclusiveAndMidnight() throws {
        for name in ["Europe/Moscow","America/New_York"] {
            let zone = try XCTUnwrap(TimeZone(identifier:name))
            let start = try XCTUnwrap(Dates.parse("2026-02-20",zone:zone))
            for (day,value) in [("02-20",1),("12-14",298),("12-15",299),("12-16",300),("12-17",301)] {
                let date = try XCTUnwrap(CivilDay.number(value,from:"2026-02-20",zone:zone))
                XCTAssertEqual(Dates.day(date,zone:zone),"2026-"+day)
                XCTAssertEqual(Dates.days(from:start,through:date,zone:zone),value)
                XCTAssertEqual(CivilDay.relative(date,now:date.addingTimeInterval(-1),zone:zone),"Завтра")
                XCTAssertEqual(CivilDay.relative(date,now:date,zone:zone),"Сегодня")
            }
        }
        XCTAssertEqual([1,2,11,14,21,101,300,301].map(CivilDay.noun),["день","дня","дней","дней","день","день","дней","день"])
        let moment = try JSONDecoder().decode(Summary.Moment.self,from:Data(#"{"id":"300","title":"300 дней вместе","startsAt":"2026-12-16T00:00:00Z","allDay":true}"#.utf8))
        XCTAssertEqual(moment.label(at:try XCTUnwrap(Dates.parse("2026-12-15"))),"16 декабря 2026 · Завтра")
    }

    func testShoppingPayloadAndHomeLimits() throws {
        for n in [0,1,4,5] {
            let lists = (0..<n).map { NamedList(id:String($0),name:String($0)) }
            XCTAssertEqual(NamedLists(lists:lists).onHome.map(\.id),lists.prefix(4).map(\.id))
        }
        let list = NamedList(id:"market",name:"К завтраку")
        let old = try JSONDecoder().decode(Entry.self,from:Data(#"{"id":"a","kind":"collection","title":"Кофе","collectionCategory":"shopping","completedAt":"2026-12-01T10:00:00Z","details":{"currency":"EUR","productCategory":"Напитки","quantity":"1","unit":"кг","legacy":"old","purchaseDate":"2026-12-24","store":"Рынок"}}"#.utf8))
        var draft = ProductDraft(old)
        draft.title = "Кофе в зёрнах"
        let body = try draft.payload(list:list)
        XCTAssertEqual(body["completed"],.flag(true))
        XCTAssertNil(body["completedAt"])
        let fields = try XCTUnwrap(body["details"]?.fields)
        for (k,v) in old.details ?? [:] { XCTAssertEqual(fields[k],v) }
        XCTAssertEqual(try draft.payload(list:list,toggle:true)["completed"],.flag(false))
        var new = ProductDraft(nil)
        new.title = "Яблоки"; new.quantity = "2 кг"; new.price = "4,10"; new.purchaseDate = "2026-12-28"
        let created = try new.payload(list:list)
        XCTAssertEqual(created["details"]?.fields["price"],"4.10")
        XCTAssertEqual(created["details"]?.fields["currency"],"RUB")
        XCTAssertEqual(created["completed"],.flag(false))
        new.purchaseDate = "2026-02-30"
        XCTAssertThrowsError(try new.payload(list:list))
    }

    func testFlagsAndStrictTargetParsing() throws {
        let missing = try JSONDecoder().decode(SessionReply.self,from:Data(#"{"user":{"id":"a","email":"a@example.invalid"}}"#.utf8))
        XCTAssertNil(missing.messagingEnabled)
        let id = UUID().uuidString.lowercased()
        XCTAssertEqual(Incoming.push("/space?tab=collection&module=shopping&shopping="+id,environment:.mock),
                       .space(SpaceRoute(tab:.collection,destination:.shoppingList(id))))
        XCTAssertNil(Incoming.push("/space?tab=collection&module=task&shopping="+id,environment:.mock))
        XCTAssertNil(Incoming.push("/space?tab=chats&push=fake",environment:.mock))
        XCTAssertNotNil(Incoming.push("/space?tab=chats&conversation="+id,environment:.mock))
        XCTAssertNil(Incoming.push("/space?tab=chats&conversation="+id+"&push="+String(repeating:"0",count:32),environment:.mock))
    }

    func testTwoReadersProgressAndCompletionTime() async throws {
        let server = MockServer(populated:true)
        func account() async throws -> Repository {
            let client = Client(environment:.mock,transport:server,vault:MemoryVault())
            _ = try await client.write(.login,body:Login(email:"a@example.invalid",password:"test"),as:Acknowledged.self)
            return Repository(client:client,cache:OfflineCache())
        }
        let a = try await account(), b = try await account()
        let lists: NamedLists = try await a.get(.shopping)
        let list = try XCTUnwrap(lists.lists.first { $0.id == "market" })
        let first = try await b.products(list)
        XCTAssertEqual(first.entries.last?.id,"fig")
        let item = try XCTUnwrap(first.entries.first { $0.id == "pear" })
        try await b.change(.entries,.patch,fields:ProductDraft(item).payload(list:list,toggle:true))
        let follow: NamedLists = try await a.get(.shopping)
        XCTAssertEqual(follow.lists.first { $0.id == list.id }?.purchasedCount,2)
        let bought = try await a.products(list)
        let current = try XCTUnwrap(bought.entries.first { $0.id == item.id })
        var edited = ProductDraft(current)
        edited.title = "Другие груши"
        try await a.change(.entries,.patch,fields:edited.payload(list:list))
        let again = try await b.products(list)
        XCTAssertNotNil(current.completedAt)
        XCTAssertEqual(again.entries.first { $0.id == item.id }?.completedAt,current.completedAt)
        do { try await b.change(.shopping,.delete,query:["id":list.id]); XCTFail() } catch Failure.conflict {}
    }
}
