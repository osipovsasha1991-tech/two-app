import XCTest
@testable import TWOData

final class CalendarSyncTests: XCTestCase {
    func testAppleExportEndsOnLastIncludedLocalDayAndRoundTrips() throws {
        for (start,end,last) in [("2026-03-08","2026-03-09","2026-03-08"),
                                 ("2026-10-25","2026-10-26","2026-10-25"),
                                 ("2026-12-30","2027-01-03","2027-01-02")] {
            let event=SharedDate(key:"k",id:"e",kind:"shared",title:"Test",
                start:start+"T00:00:00.000Z",end:end+"T00:00:00.000Z",timeZone:"UTC",allDay:true,location:nil,version:nil)
            let finish=try XCTUnwrap(event.appleEnd)
            XCTAssertEqual(Dates.day(finish),last)
            XCTAssertEqual(AppleInput.allDayEnd(start:try XCTUnwrap(event.first),end:finish),event.last)
        }
        let timed=SharedDate(key:"t",id:"e",kind:"shared",title:"Test",start:"2026-03-08T22:00:00.000Z",
            end:"2026-03-09T00:00:00.000Z",timeZone:"UTC",allDay:false,location:nil,version:nil)
        XCTAssertEqual(timed.appleEnd,timed.last)
    }
    let scope = Scope(user:"one",pair:"ours",participants:["one","two"])
    func testNoWriteWithoutExplicitDestinationAndConfirmation() {
        var config = CalendarConnection()
        config.direction = .both
        config.sources = ["home"]
        XCTAssertFalse(config.canStart)
        config.selectDestination("family",kind:.calDAV)
        XCTAssertFalse(config.accepts("shared",calendar:"family",kind:.calDAV))
        config.confirmed = true
        XCTAssertTrue(config.accepts("shared",calendar:"family",kind:.calDAV))
        XCTAssertFalse(config.accepts("shared",calendar:"personal",kind:.calDAV))
        XCTAssertFalse(config.accepts("shared",calendar:"family",kind:nil))
        XCTAssertFalse(config.accepts("salary",calendar:"family",kind:.calDAV))
        config.direction = .fromApple
        XCTAssertFalse(config.accepts("shared",calendar:"family",kind:.calDAV))
    }

    func testExistingLocalCalendarCanBeBothSourceAndDestination() throws {
        var config = CalendarConnection()
        config.sources = ["local"]
        config.visibility = .couple
        config.direction = .both
        XCTAssertFalse(config.canStart)
        config.selectDestination("local",kind:.local)
        let saved = try JSONDecoder().decode(CalendarConnection.self,from:JSONEncoder().encode(config))
        XCTAssertEqual(saved,config)
        XCTAssertFalse(saved.confirmed)
        XCTAssertNil(saved.setupIssue(available:["local"],writable:["local":.local],paired:true))
        XCTAssertTrue(saved.accepts("shared",calendar:"local",kind:.local))
        XCTAssertFalse(saved.accepts("shared",calendar:"other",kind:.local))
        XCTAssertFalse(saved.accepts("shared",calendar:"local",kind:nil))
        XCTAssertFalse(saved.accepts("shared",calendar:"local",kind:.calDAV))
        XCTAssertNotNil(saved.setupIssue(available:["local"],writable:["local":.calDAV],paired:true))
        XCTAssertNotNil(saved.setupIssue(available:["local"],writable:["local":.local],paired:false))
        for kind in ["salary","debt","bills","private"] {
            XCTAssertFalse(saved.accepts(kind,calendar:"local",kind:.local))
        }
        config.groups.removeAll()
        XCTAssertFalse(config.canStart)
        XCTAssertFalse(config.accepts("shared",calendar:"local",kind:.local))
    }

    func testLocalSelectionDoesNotChangeImportsOrAuthorizeCloudWrites() {
        var config = CalendarConnection()
        config.direction = .toApple
        config.selectDestination("phone",kind:.local)
        XCTAssertTrue(config.canStart)
        XCTAssertTrue(config.sources.isEmpty)
        XCTAssertEqual(config.visibility,.private)
        config.selectDestination("family",kind:.calDAV)
        XCTAssertFalse(config.canStart)
        config.confirmed = true
        config.selectDestination("phone",kind:.local)
        XCTAssertFalse(config.confirmed)
        config.selectDestination("family",kind:.calDAV)
        XCTAssertFalse(config.accepts("shared",calendar:"family",kind:.calDAV))
        config.selectDestination("",kind:nil)
        XCTAssertFalse(config.canStart)
    }

    func testBuild15SettingsKeepCloudConfirmationScopedToCalDAV() throws {
        let legacy = #"{"direction":"both","visibility":"couple","sources":["family"],"destination":"family","confirmed":true,"groups":["shared"],"enabled":true}"#
        let config = try JSONDecoder().decode(CalendarConnection.self,from:Data(legacy.utf8))
        XCTAssertTrue(config.accepts("shared",calendar:"family",kind:.calDAV))
        XCTAssertFalse(config.accepts("shared",calendar:"family",kind:.local))
        XCTAssertNotNil(config.setupIssue(available:["family"],writable:["family":.local],paired:true))
    }

    func testFreshInstallCanImportLocalCalendarWithoutExportOrPair() throws {
        var config = CalendarConnection()
        XCTAssertFalse(config.canStart)
        config.sources = ["local"]
        XCTAssertTrue(config.imports)
        XCTAssertFalse(config.exports)
        XCTAssertTrue(config.canStart)
        XCTAssertNil(config.setupIssue(available:["local"],writable:[:],paired:false))
        XCTAssertNotNil(config.setupIssue(available:["new"],writable:[:],paired:true))
        config.direction = .both
        let saved = try JSONDecoder().decode(CalendarConnection.self,from:JSONEncoder().encode(config))
        XCTAssertTrue(saved.exports)
        XCTAssertNotNil(saved.setupIssue(available:["local"],writable:[:],paired:true))
        config.selectDestination("family",kind:.calDAV)
        config.confirmed = true
        XCTAssertNil(config.setupIssue(available:["local","family"],writable:["family":.calDAV],paired:true))
        XCTAssertNotNil(config.setupIssue(available:["local"],writable:[:],paired:true))
        XCTAssertNotNil(config.setupIssue(available:["local","family"],writable:["family":.calDAV],paired:false))
    }

    func testCalendarFailureMessagesAndOffsets() {
        let errors: [Failure] = [.offline,.unauthorized,.blocked,.invalid,.http(400),.http(502),.rateLimit,.conflict]
        XCTAssertEqual(Set(errors.map { CalendarSyncFeedback.message($0) }).count, errors.count)
        XCTAssertTrue(CalendarSyncFeedback.message(Failure.http(502)).contains("502"))
        XCTAssertTrue(CalendarSyncFeedback.message(Failure.http(400)).contains("разового импорта"))
        XCTAssertEqual(CalendarSyncFeedback.timeZone("+0530")?.secondsFromGMT(),19800)
        XCTAssertEqual(CalendarSyncFeedback.timeZone("-0330")?.secondsFromGMT(),-12600)
        XCTAssertEqual(CalendarSyncFeedback.timeZone("Etc/GMT-3")?.secondsFromGMT(),10800)
        XCTAssertNil(CalendarSyncFeedback.timeZone("unknown"))
    }

    func testAllDayUsesExclusiveEndForBothEventKitRepresentations() throws {
        let zone = try XCTUnwrap(TimeZone(identifier:"Europe/Moscow"))
        let start = try XCTUnwrap(Dates.parse("2026-12-30",zone:zone))
        let tomorrow = try XCTUnwrap(Dates.parse("2026-12-31",zone:zone))
        let afterBreak = try XCTUnwrap(Dates.parse("2027-01-03",zone:zone))
        for boundary in [tomorrow,afterBreak] {
            for end in [boundary.addingTimeInterval(-1),boundary.addingTimeInterval(-0.001),boundary] {
                XCTAssertEqual(AppleInput.allDayEnd(start:start,end:end,zone:zone),boundary)
            }
        }
        XCTAssertEqual(AppleInput.allDayEnd(start:start,end:start,zone:zone),tomorrow)
    }

    func testAllDayUsesLocalDaysThroughClockChanges() throws {
        let zone = try XCTUnwrap(TimeZone(identifier:"Europe/Berlin"))
        for (day,next) in [("2026-03-29","2026-03-30"),("2026-10-25","2026-10-26")] {
            let start = try XCTUnwrap(Dates.parse(day,zone:zone))
            let finish = try XCTUnwrap(Dates.parse(next,zone:zone))
            XCTAssertEqual(AppleInput.allDayEnd(start:start,end:finish.addingTimeInterval(-1),zone:zone),finish)
            XCTAssertEqual(AppleInput.allDayEnd(start:start,end:finish,zone:zone),finish)
        }
    }

    func testBusyMasksBeforeNetworking() throws {
        let item = AppleInput(uid:"unique",title:"Sensitive",start:"start",end:"end",timeZone:"UTC",allDay:true,location:"Office")
        for request in [CalendarMutation(scope,mode:.busy,items:[item]),
                        CalendarMutation(scope,mode:.busy,id:"event",version:"1",edit:item)] {
            let json = String(decoding:try JSONEncoder().encode(request),as:UTF8.self)
            XCTAssertFalse(json.contains("Sensitive"))
            XCTAssertFalse(json.contains("Office"))
            XCTAssertTrue(json.contains("Занято"))
        }
    }

    func testDifferentPairAndChangedPartnerCannotSync() {
        let snapshot = CalendarSnapshot(items:[],userId:"one",pairId:"ours",participants:["two","one"])
        XCTAssertTrue(snapshot.belongs(to:scope))
        XCTAssertFalse(snapshot.belongs(to:Scope(user:"one",pair:"ours",participants:["one","three"])))
        XCTAssertFalse(snapshot.belongs(to:Scope(user:"one",pair:"other",participants:["one","two"])))
    }

    func testConflictAndDeleteNeedReview() {
        XCTAssertEqual(MirrorAction.plan(known:true,appleExists:true,appleChanged:true,twoChanged:true,reversible:true,matches:false),.conflict)
        XCTAssertEqual(MirrorAction.plan(known:true,appleExists:false,appleChanged:false,twoChanged:false,reversible:true,matches:false),.reviewDeletion)
        XCTAssertEqual(MirrorAction.plan(known:true,appleExists:true,appleChanged:true,twoChanged:false,reversible:true,matches:false),.updateTWO)
        XCTAssertEqual(MirrorAction.plan(known:true,appleExists:true,appleChanged:true,twoChanged:false,reversible:false,matches:false),.updateApple)
        XCTAssertEqual(MirrorAction.plan(known:true,appleExists:true,appleChanged:true,twoChanged:false,reversible:true,matches:true),.none)
    }
}
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private actor CalendarEndpoint: Transport {
    func cancel() {}
    func execute(_ request: URLRequest) async throws -> Reply {
        guard let url=request.url, url.host==ServiceEnvironment.mock.host else { throw Failure.blocked }
        if url.path == "/api/calendar/events" {
            let query=URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems
            guard query?.first(where:{$0.name=="apple"})?.value == "shared,trip" else { throw Failure.invalid }
            let json = #"{"userId":"one","pairId":"ours","participants":["two","one"],"items":[{"key":"copy","id":"id","kind":"shared","title":"Планы","start":"2027-01-01T00:00:00.000Z","end":"2027-01-03T00:00:00.000Z","timeZone":"UTC","allDay":true,"version":"42"}]}"#
            return Reply(status:200,data:Data(json.utf8))
        }
        guard url.path=="/api/calendar/sync",request.httpMethod=="POST",
              let data=request.httpBody,let body=try JSONSerialization.jsonObject(with:data) as? [String:Any],
              body["userId"] as? String == "one",body["pairId"] as? String == "ours",
              body["mode"] as? String == "busy" else { throw Failure.invalid }
        if body["action"] as? String == "edit" { return Reply(status:409,data:Data()) }
        return Reply(status:200,data:Data(#"{"added":1,"links":[{"id":"id","version":"42"}]}"#.utf8))
    }
}

extension CalendarSyncTests {
    func testSnapshotAndMutationsUseSessionAndHandleStaleWrites() async throws {
        let vault=MemoryVault()
        await vault.write(Credentials(value:String(repeating:"d",count:64),expires:Date().addingTimeInterval(3600)))
        let client=Client(environment:.mock,transport:CalendarEndpoint(),vault:vault)
        let repo=Repository(client:client,cache:OfflineCache())
        let snapshot=try await repo.appleSnapshot(scope:scope,start:Date(),end:Date().addingTimeInterval(86400),groups:["trip","shared"])
        let slot=try XCTUnwrap(snapshot.items.first)
        XCTAssertEqual(Dates.day(try XCTUnwrap(slot.first)),"2027-01-01")
        XCTAssertEqual(Dates.day(try XCTUnwrap(slot.last)),"2027-01-03")
        let input=AppleInput(uid:"uid",title:"Встреча",start:slot.start,end:slot.end,timeZone:"UTC",allDay:true,location:nil)
        let response=try await repo.syncApple(CalendarMutation(scope,mode:.busy,items:[input]))
        XCTAssertEqual(response.links?.first?.version,"42")
        do {
            _ = try await repo.syncApple(CalendarMutation(scope,mode:.busy,id:slot.id,version:"41",edit:input))
            XCTFail("Stale revision accepted")
        } catch Failure.conflict {}
    }
}
