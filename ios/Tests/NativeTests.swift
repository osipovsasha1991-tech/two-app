import XCTest
#if canImport(ImageIO)
import CoreGraphics
import ImageIO
#endif
@testable import TWOData
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private func decode<T:Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(type,from:Data(json.utf8))
}

private actor Script: Transport {
    var replies: [Reply]
    var requests: [URLRequest] = []
    let delay: UInt64
    init(_ statuses: [Int], delay: UInt64 = 0) {
        replies = statuses.map { Reply(status:$0, data:Data("{}".utf8)) }
        self.delay = delay
    }
    func execute(_ request: URLRequest) async throws -> Reply {
        guard request.url?.host == ServiceEnvironment.mock.host, !replies.isEmpty else { throw Failure.blocked }
        requests.append(request)
        let reply = replies.removeFirst()
        if delay > 0 { try await Task.sleep(nanoseconds:delay) }
        return reply
    }
    func cancel() {}
    var count: Int { requests.count }
}

private func signed(_ transport: any Transport) async -> Client {
    let vault = MemoryVault()
    await vault.write(Credentials(value:String(repeating:"d",count:64),expires:Date().addingTimeInterval(3600)))
    return Client(environment:.mock,transport:transport,vault:vault)
}

private final class Clock: @unchecked Sendable {
    private let lock = NSLock()
    private var time = Date()
    func now() -> Date { lock.withLock { time } }
    func advance(_ seconds: TimeInterval) { lock.withLock { time.addTimeInterval(seconds) } }
}

final class ContractTests: XCTestCase {
    func testHomePartialAndMixedPriority() throws {
        let home = try decode(Summary.self, """
        {"daysTogether":9,"errors":["financeOverview"],
         "nextTasks":[{"id":"a","title":"Позвонить","priority":"high"}],
         "partnerWishlist":[{"id":"b","title":"Цветы","priority":3}]}
        """)
        XCTAssertEqual(home.nextTasks?.first?.priority,"high")
        XCTAssertEqual(home.partnerWishlist?.first?.priority,.number(3))
        XCTAssertEqual(home.errors,["financeOverview"])
        XCTAssertNil(home.financeOverview)
    }

    func testTripLedgerWithoutSettlementID() throws {
        let ledger = try decode(Ledger.self, """
        {"members":[],"expenses":[],"balances":[],"budgets":[],"settlements":[
          {"fromUserId":"a","toUserId":"b","amount":"0.1234","currency":"RUB","settledOn":"2026-03-12"}]}
        """)
        XCTAssertNil(ledger.settlements.first?.id)
        XCTAssertEqual(ledger.settlements.first?.amount.text,"0.1234")
    }

    func testNullCaptionAndPrivacy() throws {
        let photo = try decode(Photo.self, """
        {"id":"p","url":"/x","caption":null,"visibility":"private","isMine":true,"isFavorite":false}
        """)
        XCTAssertEqual(photo.caption,"")
        XCTAssertTrue(Permission.mayPublish(photo))
        XCTAssertFalse(Permission.mayCover(photo,membership:Membership(couple:nil,members:[])))
        XCTAssertFalse(Permission.mayEdit(owner:true,isMine:false,shared:false))
        XCTAssertFalse(Permission.mayEdit(owner:false,isMine:false,shared:true))
    }

    func testEventExceptionsAndReadOnly() throws {
        let event = try decode(Event.self, """
        {"id":"e","title":"Поездка","allDay":true,"automatic":true,"canEdit":true,
         "occurrenceStart":"2026-03-29T00:00:00.000Z","occurrenceEnd":"2026-03-31T23:59:59.999Z",
         "seriesOccurrenceStart":"2026-03-25T00:00:00.000Z","timeZone":"Europe/Berlin"}
        """)
        XCTAssertTrue(event.includes(try XCTUnwrap(Dates.parse("2026-03-30"))))
        XCTAssertFalse(event.includes(try XCTUnwrap(Dates.parse("2026-04-01"))))
        XCTAssertFalse(event.editable)
        XCTAssertEqual(event.anchor,"2026-03-25T00:00:00.000Z")
        XCTAssertEqual(event.zone.identifier,"Europe/Berlin")
    }

    func testExclusiveMidnightAndPositiveZone() throws {
        let event = try decode(Event.self, """
        {"id":"a","title":"День","allDay":true,"occurrenceStart":"2026-03-08T00:00:00.000Z",
         "occurrenceEnd":"2026-03-09T00:00:00.000Z"}
        """)
        XCTAssertEqual(event.start,event.end)
        XCTAssertFalse(event.includes(try XCTUnwrap(Dates.parse("2026-03-09"))))
        let timed = try decode(Event.self, """
        {"id":"b","title":"Завтрак","timeZone":"Asia/Tokyo","occurrenceStart":"2026-03-09T23:30:00.000Z"}
        """)
        XCTAssertEqual(timed.anchorDay,"2026-03-10")
    }

    func testEventEndFollowsFutureStartUntilDateChosen() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "Europe/Moscow"))
        var selection = EventEndSelection()
        let original = try XCTUnwrap(Dates.parse("2026-12-26T18:00:00+03:00"))
        let future = try XCTUnwrap(Dates.parse("2026-12-30T18:00:00+03:00"))
        XCTAssertEqual(selection.value(start: original, allDay: false, zone: zone), original.addingTimeInterval(3600))
        XCTAssertEqual(selection.value(start: future, allDay: false, zone: zone), future.addingTimeInterval(3600))
        selection.select(future.addingTimeInterval(5400), start: future, allDay: false, zone: zone)
        let moved = try XCTUnwrap(Dates.parse("2027-01-03T11:00:00+03:00"))
        XCTAssertEqual(selection.value(start: moved, allDay: false, zone: zone), Dates.parse("2027-01-03T19:30:00+03:00"))
        let manual = try XCTUnwrap(Dates.parse("2027-01-05T19:30:00+03:00"))
        selection.select(manual, start: moved, allDay: false, zone: zone)
        XCTAssertEqual(selection.value(start: future, allDay: false, zone: zone), manual)
        XCTAssertEqual(EventEndSelection(saved: manual).value(start: original, allDay: false, zone: zone), manual)
    }

    func testSameDayDefaultNearMidnightAndOnShortOrLongDays() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        var selection = EventEndSelection()
        for day in ["2026-03-08", "2026-11-01", "2026-12-31"] {
            let start = try XCTUnwrap(Dates.parse(day, zone: zone))
            let late = try XCTUnwrap(Dates.calendar(zone).date(bySettingHour: 23, minute: 40, second: 0, of: start))
            let end = selection.value(start: late, allDay: false, zone: zone)
            XCTAssertEqual(Dates.day(end, zone: zone), day)
            XCTAssertEqual(end.timeIntervalSince(late), 19 * 60)
            XCTAssertEqual(selection.value(start: start, allDay: true, zone: zone), start)
        }
        let first = try XCTUnwrap(Dates.parse("2027-01-01", zone: zone))
        let last = try XCTUnwrap(Dates.parse("2027-01-04", zone: zone))
        selection.select(last, start: first, allDay: true, zone: zone)
        XCTAssertEqual(selection.value(start: first.addingTimeInterval(86400), allDay: true, zone: zone), last)
    }

    func testShortEventTimeKeepsDatesForStandaloneAndMultidayCards() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "Europe/Moscow"))
        let items = try decode([Event].self, """
        [{"id":"a","title":"Блисс","occurrenceStart":"2026-12-26T07:30:00Z","occurrenceEnd":"2026-12-26T07:45:00Z"},
         {"id":"b","title":"Встреча","occurrenceStart":"2026-12-26T13:00:00Z"},
         {"id":"c","title":"Выходной","allDay":true,"occurrenceStart":"2026-12-26T00:00:00Z","occurrenceEnd":"2026-12-27T00:00:00Z"},
         {"id":"d","title":"Поездка","occurrenceStart":"2026-12-31T20:00:00Z","occurrenceEnd":"2026-12-31T22:00:00Z"}]
        """)
        XCTAssertEqual(items[0].cardTime(deviceZone: zone), "10:30–10:45")
        XCTAssertTrue(items[0].cardTime(showDate: true, deviceZone: zone).contains("2026"))
        XCTAssertEqual(items[1].cardTime(deviceZone: zone), "16:00")
        XCTAssertEqual(items[2].cardTime(deviceZone: zone), "Весь день")
        let trip = items[3].cardTime(deviceZone: zone)
        for value in ["2026", "2027", "23:00", "01:00"] { XCTAssertTrue(trip.contains(value)) }
    }

    func testDatesAndDST() throws {
        let zone = try XCTUnwrap(TimeZone(identifier:"America/New_York"))
        let a = try XCTUnwrap(Dates.parse("2026-03-08",zone:zone))
        let b = try XCTUnwrap(Dates.parse("2026-03-09",zone:zone))
        XCTAssertEqual(b.timeIntervalSince(a),23*3600)
        XCTAssertEqual(Dates.days(from:a,through:b,zone:zone),2)
        XCTAssertEqual(Dates.days(from:a,through:a,zone:zone),1)
        XCTAssertEqual(Dates.day(Dates.range(containing:a,zone:zone).end,zone:zone),"2026-04-01")
        XCTAssertNil(Dates.parse("2025-02-29"))
        XCTAssertNil(Dates.parse("2026-00-20"))
    }

    func testLeapCentury() throws {
        let start = try XCTUnwrap(Dates.parse("2096-02-29"))
        let now = try XCTUnwrap(Dates.parse("2099-12-01"))
        XCTAssertEqual(Dates.anniversary(start,after:now),Dates.parse("2104-02-29"))
    }

    func testWidgetPrivacyAndExpiry() throws {
        let now = try XCTUnwrap(Dates.parse("2026-01-10"))
        let dates = try decode([Milestone].self, """
        [{"id":"a","kind":"relationship_start","title":"Hidden","eventDate":"2024-01-01","showOnHome":true,"showInCalendar":true,"sensitive":true},
         {"id":"b","kind":"wedding","title":"Secret","eventDate":"2024-01-13","showOnHome":true,"showInCalendar":true,"sensitive":false}]
        """)
        let events = try decode([Event].self, """
        [{"id":"1","title":"Private","scope":"personal","visibility":"partner","occurrenceStart":"2026-01-11"},
         {"id":"2","title":"Automatic","scope":"couple","visibility":"partner","automatic":true,"occurrenceStart":"2026-01-12"},
         {"id":"3","title":"Next","scope":"couple","visibility":"partner","occurrenceStart":"2026-01-14"}]
        """)
        let snapshot = WidgetSnapshot.filtered(dates:dates,events:events,now:now)
        XCTAssertNil(snapshot.start)
        XCTAssertEqual(snapshot.event,Dates.parse("2026-01-14"))
        XCTAssertEqual(snapshot.anniversary,Dates.parse("2026-01-13"))
        XCTAssertFalse(snapshot.valid(at:now.addingTimeInterval(86400)))
        let keys = try JSONDecoder().decode(Fields.self,from:JSONEncoder().encode(snapshot)).keys
        XCTAssertEqual(Set(keys),["written","event","anniversary"])
    }

    func testLinksRejectCrossEnvironmentAndUnexpectedRoutes() throws {
        let key = String(repeating:"a",count:64)
        let url = try XCTUnwrap(URL(string:"https://stage.only-two.ru/auth/verify-email?token=\(key)&next=%2Fjoin%2F\(key)"))
        XCTAssertEqual(Incoming.parse(url,environment:.staging),.verify(key,invitation:key))
        XCTAssertNil(Incoming.parse(url,environment:.production))
        for value in ["https://only-two.ru.example/space","two://space?tab=calendar&tab=profile",
                      "two://space?tab=home&settings=1","two://space?tab=calendar&event=no",
                      "https://only-two.ru/space?tab=calendar&eventDate=2025-02-29"] {
            XCTAssertNil(Incoming.parse(try XCTUnwrap(URL(string:value)),environment:.production))
        }
        XCTAssertEqual(Incoming.push("/space?tab=collection&module=recipe",environment:.mock),
                       .space(SpaceRoute(tab:.collection,destination:.module(.recipe))))
        XCTAssertNil(Incoming.push("/auth/reset-password?token=" + key,environment:.mock))
        XCTAssertNil(Incoming.push("//remote.invalid/space",environment:.mock))
    }

    func testCookiePolicy() throws {
        let url = try XCTUnwrap(URL(string:ServiceEnvironment.mock.origin))
        let value = String(repeating:"b",count:64)
        let header = "two_session=\(value); Path=/; Expires=Wed, 01 Jan 2031 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax"
        let now = try XCTUnwrap(Dates.parse("2026-01-01"))
        let session = try Credentials.parse(header,origin:url,now:now)
        XCTAssertEqual(session.value.count,64)
        for part in ["HttpOnly","Secure",value] {
            XCTAssertThrowsError(try Credentials.parse(header.replacingOccurrences(of:part,with:""),origin:url,now:now))
        }
        XCTAssertThrowsError(try Credentials.parse(header,origin:url,now:session.expires))
    }

    func testRequestOriginAndEscaping() throws {
        let request = try Client.request(origin:.mock,path:Resource.entries.path,query:["q":"А + Б"],method:.get,
                                         body:nil,type:nil,credentials:nil)
        XCTAssertEqual(request.value(forHTTPHeaderField:"Origin"),ServiceEnvironment.mock.origin)
        XCTAssertNil(request.value(forHTTPHeaderField:"Cookie"))
        XCTAssertTrue(request.url?.absoluteString.contains("%2B") == true)
        XCTAssertThrowsError(try Client.request(origin:.mock,path:"/api/../logout",query:[:],method:.get,
                                               body:nil,type:nil,credentials:nil))
    }

    func testStorageAndMultipartBoundaries() throws {
        for value in ["https://s3.twcstorage.ru.example/file","http://s3.twcstorage.ru/file","https://a@s3.twcstorage.ru/file"] {
            XCTAssertThrowsError(try Client.storageURL(value))
        }
        let file = MediaFile(bytes:Data([1]),type:"application/pdf")
        XCTAssertThrowsError(try file.validate(attachment:false))
        XCTAssertNoThrow(try file.validate(attachment:true))
        XCTAssertThrowsError(try file.multipart(fields:["a":"x\r\n"],boundary:"test"))
        for mime in MediaFile.images { XCTAssertNoThrow(try MediaFile(bytes:Data([1]),type:mime).validate(attachment:false)) }
    }

    func testMultipartRejectsControlBytesAcrossPlatforms() throws {
        let file = MediaFile(bytes:Data([0,13,10]),type:"image/jpeg")
        for control in ["\r","\n","\r\n","\0"] {
            XCTAssertThrowsError(try file.multipart(fields:["key":"x" + control + "y"],boundary:"TWO"))
            XCTAssertThrowsError(try file.multipart(fields:["k" + control:"valid"],boundary:"TWO"))
            XCTAssertThrowsError(try file.multipart(fields:[:],boundary:"TWO" + control))
        }
        let body = try file.multipart(fields:["x-amz-date":"value","Content-Type":"image/jpeg"],boundary:"TWO-1")
        let trailer = Data("\r\n--TWO-1--\r\n".utf8)
        XCTAssertTrue(body.suffix(trailer.count).elementsEqual(trailer))
    }

    func testAuthStatesAndErrors() {
        XCTAssertEqual(AccessState.restored(protected:true,valid:true,paired:true),.locked)
        XCTAssertEqual(AccessState.restored(protected:false,valid:false,paired:false),.signedOut)
        XCTAssertEqual(AccessState.restored(protected:false,valid:true,paired:false),.setup)
        XCTAssertEqual(Failure.status(409),.conflict)
        XCTAssertEqual(Failure.status(429),.rateLimit)
        XCTAssertEqual(Failure.status(403),.blocked)
    }
}

final class IntegrationTests: XCTestCase {
    func testExpiredSessionClearsBeforeSendingAnyRequest() async throws {
        let wire = Script([200])
        let vault = MemoryVault()
        await vault.write(Credentials(value: UUID().uuidString, expires: Date().addingTimeInterval(-1)))
        let client = Client(environment: .mock, transport: wire, vault: vault)
        do {
            _ = try await client.raw(Resource.me.path)
            XCTFail("Expired credentials must not reach the transport")
        } catch { XCTAssertEqual(error as? Failure, .unauthorized) }
        let stored = await vault.read()
        let count = await wire.count
        XCTAssertNil(stored)
        XCTAssertEqual(count, 0)
    }

    func testStaleUnauthorizedReplyDoesNotClearTheNewAccount() async throws {
        let wire = Script([401], delay: 150_000_000)
        let client = await signed(wire)
        let first = Task { try await client.raw(Resource.me.path) }
        for _ in 0..<100 {
            if await wire.count > 0 { break }
            try await Task.sleep(nanoseconds: 1_000_000)
        }
        let next = Credentials(value:UUID().uuidString,expires:Date().addingTimeInterval(3600))
        try await client.vault.write(next)
        do { _ = try await first.value; XCTFail("Late reply reached new session") }
        catch { XCTAssertTrue(error is CancellationError) }
        let accountUnchanged = try await client.session() == next
        XCTAssertTrue(accountUnchanged)
    }

    @MainActor func testResumeAfterBackgroundAndNewStoreRestoresSession() async throws {
        let vault = MemoryVault()
        let backend = MockServer()
        let client = Client(environment:.mock,transport:backend,vault:vault)
        let cache = OfflineCache()
        let store = Store(repository:Repository(client:client,cache:cache))
        try await store.signIn(email:"anna@example.invalid",password:UUID().uuidString)
        let before = store.userID
        let scope = try XCTUnwrap(store.workspace?.scope)
        let history = NavigationHistory(tab:.profile,paths:[.profile:[.settings]],day:Date())
        await cache.remember(history,scope:scope)
        await store.background()
        let restored = Store(repository:Repository(client:Client(environment:.mock,transport:backend,vault:vault),cache:cache))
        await restored.restore()
        XCTAssertEqual(restored.access,.ready)
        XCTAssertEqual(restored.userID,before)
        let saved = await cache.history(scope:scope)
        XCTAssertEqual(saved,history)
        try await restored.logout()
        let removed = await cache.history(scope:scope)
        XCTAssertNil(removed)
        let secret = await vault.read()
        XCTAssertNil(secret)
    }

    @MainActor func testMockEventEditsAndListCreation() async throws {
        let client = Client(environment:.mock,transport:MockServer(),vault:MemoryVault())
        let repo = Repository(client:client,cache:OfflineCache())
        let store = Store(repository:repo)
        try await store.signIn(email:"anna@example.invalid",password:UUID().uuidString)
        let start = Dates.instant(Date())
        let event: Fields = ["title":"Weekend","startsAt":.s(start),"scope":"couple","visibility":"partner"]
        try await store.change(.events,.post,event)
        let rows = try await repo.events(month: Date())
        let created = try XCTUnwrap(rows.value.events.first { $0.title == "Weekend" })
        XCTAssertTrue(created.editable)
        try await store.change(.events,.patch,["id":.s(created.id),"title":"Weekend trip","startsAt":.s(start)])
        let changed = try await repo.events(month: Date())
        XCTAssertEqual(changed.value.events.filter { $0.id == created.id }.map(\.title), ["Weekend trip"])
        try await store.change(.shopping,.post,["name":"Market","id":.null])
        let lists: NamedLists = try await repo.get(.shopping)
        XCTAssertEqual(lists.lists.map(\.name), ["Market"])
        XCTAssertNotNil(lists.lists.first.flatMap { UUID(uuidString: $0.id) })
    }

    func testRetryOnlyForRead() async throws {
        let mock = Script([503,200,503])
        let client = await signed(mock)
        let reply = try await client.raw(Resource.me.path)
        XCTAssertEqual(reply.status,200)
        do {
            _ = try await client.raw(Resource.entries.path,method:.post)
            XCTFail("Mutation was retried")
        } catch { XCTAssertEqual(error as? Failure,.http(503)) }
        let count = await mock.count
        XCTAssertEqual(count,3)
    }

    func testDeletionRequiresAcceptedStatus() async throws {
        let client = await signed(Script([200,202]))
        do { _ = try await client.raw(Resource.deletion.path,method:.post); XCTFail() }
        catch { XCTAssertEqual(error as? Failure,.invalid) }
        let accepted = try await client.raw(Resource.deletion.path,method:.post)
        XCTAssertEqual(accepted.status,202)
    }

    func testUnauthorizedClearsSession() async throws {
        let client = await signed(Script([401]))
        do { _ = try await client.raw(Resource.me.path); XCTFail() }
        catch { XCTAssertEqual(error as? Failure,.unauthorized) }
        let current = try await client.session()
        XCTAssertNil(current)
    }

    func testConcurrencyAndLateResponseCancellation() async throws {
        let mock = Script([200],delay:300_000_000)
        let client = await signed(mock)
        let pending = Task { try await client.raw(Resource.entries.path,method:.patch) }
        for _ in 0..<100 {
            if await mock.count == 1 { break }
            try await Task.sleep(nanoseconds:1_000_000)
        }
        do { _ = try await client.raw(Resource.entries.path,method:.patch); XCTFail() }
        catch { XCTAssertEqual(error as? Failure,.busy) }
        await client.cancel()
        do { _ = try await pending.value; XCTFail() }
        catch { XCTAssertTrue(error is CancellationError) }
    }

    func testRestorationIsScopedAndClearedOnAccountChange() async throws {
        let cache = OfflineCache()
        await cache.open(Credentials(value:"one",expires:Date().addingTimeInterval(3600)))
        let membership = Membership(couple:nil,members:[])
        let first = Workspace(user:User(id:"first",email:"a@example.invalid",display_name:nil,avatar_url:nil),membership:membership)
        let other = Workspace(user:User(id:"other",email:"b@example.invalid",display_name:nil,avatar_url:nil),membership:membership)
        await cache.identify(first)
        let history = NavigationHistory(tab:.collection,paths:[.collection:[.module(.trips),.trip("abc")],.profile:[.settings]],day:Date())
        await cache.remember(history,scope:first.scope)
        let saved = await cache.history(scope:first.scope)
        XCTAssertEqual(saved,history)
        await cache.identify(other)
        let after = await cache.history(scope:other.scope)
        XCTAssertNil(after)
        await cache.identify(first)
        let restored = await cache.history(scope:first.scope)
        XCTAssertNil(restored)
    }

    func testCacheTTLAndDifferentPairs() async throws {
        let clock = Clock()
        let cache = OfflineCache(now:{ clock.now() })
        let user = User(id:"u",email:"u@example.invalid",display_name:nil,avatar_url:nil)
        let first = Workspace(user:user,membership:Membership(couple:nil,members:[]))
        let pair = Couple(id:"p",name:"Дом",role:"owner",created_at:nil,coverPhotoUrl:nil)
        let next = Workspace(user:user,membership:Membership(couple:pair,members:[]))
        let session = Credentials(value:"one",expires:clock.now().addingTimeInterval(86400))
        await cache.open(session)
        await cache.identify(first)
        await cache.consent(true)
        await cache.save(42,key:"x",scope:first.scope)
        let saved: ReadResult<Int>? = await cache.load(key:"x",scope:first.scope)
        XCTAssertEqual(saved?.value,42)
        let isolated: ReadResult<Int>? = await cache.load(key:"x",scope:next.scope)
        XCTAssertNil(isolated)
        await cache.identify(next)
        let widgets = await cache.widgetsAllowed()
        XCTAssertFalse(widgets)
        let missing: ReadResult<Int>? = await cache.load(key:"x",scope:next.scope)
        XCTAssertNil(missing)
        await cache.save(43,key:"x",scope:next.scope)
        clock.advance(43200)
        let expired = await cache.identity()
        XCTAssertNil(expired)
        await cache.identify(next)
        await cache.open(Credentials(value:"other",expires:session.expires))
        let replaced = await cache.identity()
        XCTAssertNil(replaced)
    }

    @MainActor func testMockLifecycleOfflineRestoreAndLogout() async throws {
        let mock = MockServer()
        let client = Client(environment:.mock,transport:mock,vault:MemoryVault())
        let repo = Repository(client:client,cache:OfflineCache())
        let store = Store(repository:repo)
        await store.restore()
        XCTAssertEqual(store.access,.signedOut)
        try await store.signIn(email:"a@example.invalid",password:UUID().uuidString)
        XCTAssertEqual(store.access,.ready)
        let fresh = try await repo.home()
        XCTAssertNil(fresh.saved)
        let month = Date()
        _ = try await repo.events(month:month)
        await mock.setOffline(true)
        await store.restore()
        XCTAssertTrue(store.offline)
        let cached = try await repo.home()
        let events = try await repo.events(month:month)
        XCTAssertNotNil(cached.saved)
        XCTAssertNotNil(events.saved)
        do { try await store.change(.entries,.post,["kind":"plan","title":"Запись"]); XCTFail() }
        catch { XCTAssertEqual(error as? Failure,.offline) }
        await mock.setOffline(false)
        await store.restore()
        XCTAssertFalse(store.offline)
        try await store.change(.entries,.post,["kind":"plan","title":"Запись"])
        let rows: EntryList = try await repo.get(.entries,query:["kind":"plan"])
        XCTAssertTrue(rows.entries.contains { $0.title == "Запись" })
        await mock.setOffline(true)
        do { _ = try await repo.home(); XCTFail("Stale after mutation") }
        catch { XCTAssertEqual(error as? Failure,.offline) }
        await mock.setOffline(false)
        try await store.logout()
        XCTAssertEqual(store.access,.signedOut)
        let empty = await repo.cache.identity()
        XCTAssertNil(empty)
    }

    @MainActor func testSetupAndAllPrimaryFixtures() async throws {
        let mock = MockServer(paired:false)
        let client = Client(environment:.mock,transport:mock,vault:MemoryVault())
        let repo = Repository(client:client,cache:OfflineCache())
        let store = Store(repository:repo)
        try await store.signIn(email:"a@example.invalid",password:UUID().uuidString)
        XCTAssertEqual(store.access,.setup)
        try await store.change(.create,.post,["name":"Дом"])
        await store.restore()
        XCTAssertEqual(store.access,.ready)
        let photos: PhotoPage = try await repo.get(.photos)
        let albums: AlbumList = try await repo.get(.albums)
        XCTAssertEqual(photos.photos.first?.albumIds?.first,albums.albums.first?.id)
        _ = try await repo.get(.dates,as:MilestoneList.self)
        _ = try await repo.get(.preferences,as:PreferencesReply.self)
        _ = try await repo.get(.wishes,as:Wishlist.self)
        _ = try await repo.get(.surprises,as:Surprises.self)
        _ = try await repo.get(.notices,as:InboxReply.self)
        _ = try await repo.get(.profile,as:ProfileReply.self)
        _ = try await repo.get(.trips,as:TripsList.self)
        _ = try await repo.get(.finance,as:Ledger.self)
        let deletion = try await repo.deletion()
        XCTAssertFalse(deletion.available)
        try await store.leave()
        XCTAssertEqual(store.access,.setup)
    }
}

final class StageThreeTests: XCTestCase {
    func testSearchNestedFieldsAndAdaptRecipeWithoutChangingSource() throws {
        let item = try decode(Entry.self, """
        {"id":"abc","kind":"collection","title":"Пирог","url":"https://example.invalid/pie",
         "details":{"ingredients":[{"name":"Слива","quantity":"1,5","unit":"кг"}],"favorite":true}}
        """)
        XCTAssertTrue(item.matches(" слиВА ", favoritesOnly:true))
        XCTAssertTrue(item.matches("pie", favoritesOnly:false))
        XCTAssertFalse(item.matches("яблоко", favoritesOnly:false))
        var ingredient = RecipeIngredient(try XCTUnwrap(item.details?["ingredients"]?.items.first))
        XCTAssertEqual(ingredient.scaled(from:2,to:3), "2,25")
        XCTAssertEqual(ingredient.quantity,"1,5")
        ingredient.quantity = "по вкусу"
        XCTAssertEqual(ingredient.scaled(from:2,to:3), "по вкусу")
        ingredient.quantity = "1/2"
        XCTAssertEqual(ingredient.scaled(from:2,to:3), "1/2")
    }

    func testAlbumVisibilityAndTripSearch() throws {
        let albums = try decode([Album].self, """
        [{"id":"a","title":"А","visibility":"shared","isMine":false,"tripId":"t","tripTitle":"Казань"},
         {"id":"b","title":"Б","visibility":"private","isMine":false},
         {"id":"c","title":"В","visibility":"private","isMine":true}]
        """)
        XCTAssertTrue(albums[0].matches(scope:"trips",search:"казань"))
        XCTAssertFalse(albums[0].matches(scope:"shared",search:""))
        XCTAssertFalse(albums[1].matches(scope:"",search:""))
        XCTAssertTrue(albums[2].matches(scope:"private",search:""))
    }

    func testSeriesAndExceptionDeletionContracts() throws {
        let event = try decode(Event.self, """
        {"id":"a","title":"Обед","canEdit":true,"occurrenceStart":"2026-03-20T08:00:00.000Z",
         "seriesOccurrenceStart":"2026-03-19T23:00:00.000Z","timeZone":"Asia/Tokyo","recurrence":{"frequency":"weekly"}}
        """)
        XCTAssertEqual(try event.deletionQuery(scope:"series"), ["scope":"series"])
        for scope in ["one","future"] {
            let query = try event.deletionQuery(scope:scope)
            XCTAssertEqual(query["occurrenceStart"],"2026-03-19T23:00:00.000Z")
            XCTAssertEqual(query["occurrenceDate"],"2026-03-20")
        }
        XCTAssertThrowsError(try event.deletionQuery(scope:"unknown"))
        let automatic = try decode(Event.self,#"{"id":"a","title":"Дата","occurrenceStart":"2026-03-01","canEdit":true,"automatic":true}"#)
        XCTAssertThrowsError(try automatic.deletionQuery(scope:"series"))
    }

    func testMonthLayoutIncludesSpanningDaysAndSorts() throws {
        let items = try decode([Event].self, """
        [{"id":"a","title":"День","occurrenceStart":"2024-02-01T10:00:00.000Z","allDay":true},
         {"id":"b","title":"Переход","occurrenceStart":"2024-01-30T00:00:00.000Z","occurrenceEnd":"2024-02-03T00:00:00.000Z","allDay":true}]
        """)
        let month = MonthIndex(day:try XCTUnwrap(Dates.parse("2024-02-10")),items:items)
        XCTAssertEqual(month.days.count,29)
        XCTAssertEqual(month.offset,3)
        XCTAssertEqual(month.events[month.days[0]]?.map(\.id),["b","a"])
        XCTAssertEqual(month.events[month.days[1]]?.map(\.id),["b"])
        XCTAssertNil(month.events[month.days[2]])
    }

    func testMoneyBreakdownNeverCombinesCurrencies() throws {
        let expenses = try decode([Payment].self, """
        [{"id":"1","amount":"0.1001","currency":"RUB","paidBy":"a","category":"Еда"},
         {"id":"2","amount":"0.2","currency":"RUB","paidBy":"b","category":"Еда"},
         {"id":"3","amount":"1000.905","currency":"EUR","paidBy":"b","category":"Билеты"}]
        """)
        let groups = try ExpenseBreakdown.group(expenses)
        XCTAssertEqual(groups.map(\.currency),["EUR","RUB"])
        XCTAssertEqual(groups[1].total,Decimal(string:"0.3001"))
        XCTAssertEqual(groups[1].categories["Еда"],groups[1].total)
        XCTAssertEqual(groups[1].paid["a"],Decimal(string:"0.1001"))
        XCTAssertEqual(groups[0].total,Decimal(string:"1000.905"))
        XCTAssertEqual(ExpenseBreakdown.display(.s("18.50"),currency:"EUR"),"18,5 EUR")
    }

    private func ready(_ server: MockServer) async throws -> Repository {
        let client = Client(environment:.mock,transport:server,vault:MemoryVault())
        let repo = Repository(client: client, cache: OfflineCache())
        _ = try await client.write(.login,body:Login(email:"example@example.invalid",password:UUID().uuidString),as:Acknowledged.self)
        _ = try await repo.attach()
        return repo
    }

    func testTripLinkAndUnlinkPreserveOriginalTask() async throws {
        let repo = try await ready(MockServer())
        let before: TripsList = try await repo.get(.trips)
        let trip = try XCTUnwrap(before.trips.first)
        let task = try XCTUnwrap(before.tasks?.first { $0.tripId == nil })
        try await repo.change(.tripItems, fields:["type":"task","tripId":.s(trip.id),"taskId":.s(task.id)])
        let linked: TripsList = try await repo.get(.trips)
        XCTAssertEqual(linked.tasks?.first { $0.id == task.id }?.tripId, trip.id)
        try await repo.change(.tripItems, .delete, query:["type":"task","tripId":trip.id,"id":task.id])
        let unlinked: TripsList = try await repo.get(.trips)
        let restored = try XCTUnwrap(unlinked.tasks?.first { $0.id == task.id })
        XCTAssertNil(restored.tripId)
        XCTAssertEqual(task.title, restored.title)
    }

    func testPartnerCannotManageOwnerAccessOrChangeCover() async throws {
        let repo = try await ready(MockServer(owner: false))
        let membership: Membership = try await repo.get(.mine)
        let page: PhotoPage = try await repo.get(.photos)
        XCTAssertFalse(membership.owner)
        XCTAssertFalse(Permission.mayCover(try XCTUnwrap(page.photos.first), membership: membership))
        for resource in [Resource.mine, .invite] {
            do {
                try await repo.change(resource, resource == .mine ? .patch : .post, fields: ["name":"Другое"])
                XCTFail("Owner action allowed for partner")
            } catch Failure.blocked {}
        }
        let after: Membership = try await repo.get(.mine)
        XCTAssertEqual(after.couple?.name, membership.couple?.name)
    }

    func testListsTripsAndCollectionItemRoundTrips() async throws {
        let repo = try await ready(MockServer())
        for resource in [Resource.shopping, .tasks] {
            try await repo.change(resource, fields:["name":"Новый"])
            let lists: NamedLists = try await repo.get(resource)
            let id = try XCTUnwrap(lists.lists.first?.id)
            try await repo.change(resource, .patch, fields:["id":.s(id),"name":"Список"])
            let edited: NamedLists = try await repo.get(resource)
            XCTAssertEqual(edited.lists.first?.name,"Список")
            try await repo.change(resource, .delete, query:["id":id])
            let removed: NamedLists = try await repo.get(resource)
            XCTAssertFalse(removed.lists.contains { $0.id == id })
        }
        try await repo.change(.trips, fields:["title":"В горы","country":"Россия","status":"planned"])
        let trips: TripsList = try await repo.get(.trips)
        let trip = try XCTUnwrap(trips.trips.first)
        try await repo.change(.trips, .patch, fields:["id":.s(trip.id),"title":"Алтай"])
        let updated: TripsList = try await repo.get(.trips)
        XCTAssertEqual(updated.trips.first?.title,"Алтай")
        try await repo.change(.trips, .delete, query:["id":trip.id])
        let rest: TripsList = try await repo.get(.trips)
        XCTAssertFalse(rest.trips.contains { $0.id == trip.id })
        for module in [Module.recipe, .task, .shopping, .place, .link, .habit, .media, .date_idea, .note, .goal, .plan, .memory] {
            var query = ["kind":module.kind]
            var body: Fields = ["kind":.s(module.kind), "title":"Запись"]
            if module.kind == "collection" {
                query["category"] = module.category
                body["collectionCategory"] = .s(module.category)
            }
            try await repo.change(.entries, fields:body)
            let items: EntryList = try await repo.get(.entries,query:query)
            let id = try XCTUnwrap(items.entries.first?.id)
            try await repo.change(.entries,.patch,fields:["id":.s(id),"title":"Изменено"])
            let after: EntryList = try await repo.get(.entries,query:query)
            XCTAssertEqual(after.entries.first?.title,"Изменено")
            try await repo.change(.entries,.delete,query:["id":id,"kind":module.kind])
            let remaining: EntryList = try await repo.get(.entries,query:query)
            XCTAssertFalse(remaining.entries.contains { $0.id == id })
        }
    }

    func testPagedAlbumAndPrivateFilters() async throws {
        let server = MockServer()
        let repo = try await ready(server)
        await server.populateAlbum(150)
        var seen = Set<String>()
        var params: [String:String] = [:]
        repeat {
            let batch: PhotoPage = try await repo.get(.photos, query:params)
            XCTAssertLessThanOrEqual(batch.photos.count,24)
            for photo in batch.photos { XCTAssertTrue(seen.insert(photo.id).inserted) }
            params["cursor"] = batch.nextCursor
        } while params["cursor"] != nil
        XCTAssertEqual(seen.count,151)
        let favorites: PhotoPage = try await repo.get(.photos,query:["scope":"private","favorite":"1"])
        XCTAssertFalse(favorites.photos.isEmpty)
        XCTAssertTrue(favorites.photos.allSatisfy { $0.visibility == "private" && $0.isFavorite })
    }

    @MainActor func testRevokedMembershipClearsCacheHistoryAndWidgetConsent() async throws {
        let server = MockServer()
        let repo = try await ready(server)
        let store = Store(repository:repo)
        await store.restore()
        let before = store.sessionID
        let scope = try XCTUnwrap(store.workspace?.scope)
        _ = try await repo.home()
        await repo.cache.consent(true)
        await repo.cache.remember(NavigationHistory(tab:.memories,paths:[:],day:Date()),scope:scope)
        await server.revokeMembership()
        await store.handle(Failure.blocked)
        XCTAssertEqual(store.access,.setup)
        XCTAssertNotEqual(store.sessionID,before)
        let cached: ReadResult<Summary>? = await repo.cache.load(key:"home",scope:scope)
        let history = await repo.cache.history(scope:scope)
        let widgets = await repo.cache.widgetsAllowed()
        XCTAssertNil(cached)
        XCTAssertNil(history)
        XCTAssertFalse(widgets)
    }

    func testCreateEditDeleteExpenseAndAlbum() async throws {
        let repo = try await ready(MockServer())
        try await repo.change(.finance,fields:["kind":"expense","title":"Кофе","currency":"RUB","amount":"100.01","paidBy":"me","category":"Кафе"])
        let ledger: Ledger = try await repo.get(.finance)
        let payment = try XCTUnwrap(ledger.expenses.first)
        try await repo.change(.finance,.patch,fields:["kind":"expense","id":.s(payment.id),"amount":"130.05"])
        let edited: Ledger = try await repo.get(.finance)
        XCTAssertEqual(edited.expenses.first?.amount.text,"130.05")
        try await repo.change(.finance,.delete,query:["kind":"expense","id":payment.id])
        let empty: Ledger = try await repo.get(.finance)
        XCTAssertTrue(empty.expenses.isEmpty)
        try await repo.change(.albums,fields:["title":"Море","visibility":"private"])
        let folders: AlbumList = try await repo.get(.albums)
        let folder = try XCTUnwrap(folders.albums.first)
        try await repo.change(.albums,.patch,fields:["id":.s(folder.id),"title":"Лето"])
        let after: AlbumList = try await repo.get(.albums)
        XCTAssertEqual(after.albums.first?.title,"Лето")
        try await repo.change(.albums,.delete,query:["id":folder.id])
        let remaining: AlbumList = try await repo.get(.albums)
        XCTAssertFalse(remaining.albums.contains { $0.id == folder.id })
    }
}

private actor UploadFixture: Transport {
    private(set) var ticketIDs=[String]()
    let code: Int
    var actions = [String]()
    var leaked = false
    init(_ code: Int) { self.code = code }
    func cancel() {}
    func execute(_ request: URLRequest) async throws -> Reply {
        if request.url?.host == "s3.twcstorage.ru" {
            leaked = request.value(forHTTPHeaderField:"Cookie") != nil
            actions.append("multipart")
            if code == -1 { try await Task.sleep(nanoseconds:5_000_000_000) }
            return Reply(status:code == 403 ? 403 : 204,data:Data())
        }
        let fields = try JSONDecoder().decode(Fields.self,from:request.httpBody ?? Data())
        let action = fields["action"]?.text ?? ""
        actions.append(action)
        if action == "upload" {
            if let id=fields["id"]?.text { ticketIDs.append(id) }
            let ticket: Fields = ["id":fields["id"] ?? "fixture","url":"https://s3.twcstorage.ru/fixture","fields":.object(["key":"fixture"])]
            return Reply(status:200,data:try JSONEncoder().encode(ticket))
        }
        return Reply(status:action == "complete" ? code : 200,data:Data("{}".utf8))
    }
}

final class StageFourTests: XCTestCase {
    private func ready(_ server: MockServer = MockServer(populated:true)) async throws -> Repository {
        let client = Client(environment:.mock,transport:server,vault:MemoryVault())
        let repo = Repository(client: client, cache: OfflineCache())
        _ = try await client.write(.login,body:Login(email:"example@example.invalid",password:UUID().uuidString),as:Acknowledged.self)
        _ = try await repo.attach()
        return repo
    }

    private func rows(_ repo: Repository,_ category: String) async throws -> [Entry] {
        let result: EntryList = try await repo.get(.entries,query:["kind":"collection","category":category])
        return result.entries
    }

    func testHeldMockHomeDeliversOnlyAfterSignalAndHonorsCancellation() async throws {
        for cancel in [true, false] {
            let backend = MockServer(slowHome: true)
            let repo = try await ready(backend)
            let pending = Task { try await repo.home() }
            defer { pending.cancel() }
            let deadline = ContinuousClock.now.advanced(by: .seconds(5))
            while !(await backend.waitingForHome) {
                guard ContinuousClock.now < deadline else { return XCTFail("No pending home request") }
                try await Task.sleep(for: .milliseconds(5))
            }
            if cancel {
                pending.cancel()
                do { _ = try await pending.value; XCTFail("Cancelled response applied") }
                catch is CancellationError {}
            } else {
                await backend.deliverHome()
                let result = try await pending.value
                XCTAssertNotNil(result.value.daysTogether)
                XCTAssertNil(result.saved)
            }
            let waiting = await backend.waitingForHome
            XCTAssertFalse(waiting)
        }
    }

    func testShoppingPriceIsPerRowAndFilteredByCurrencyAndList() async throws {
        let repo = try await ready()
        let list = try await rows(repo,"shopping")
        XCTAssertEqual(EntryFilter.totals(list),["EUR":Decimal(string:"4.90")!, "RUB":Decimal(string:"430.50")!])
        let filter = EntryFilter(state:"remaining",category:"Фрукты",group:"list")
        let remaining = filter.apply(list,today:"2026-01-01")
        XCTAssertEqual(remaining.map(\.title),["Груши"])
        XCTAssertEqual(filter.sections(remaining).first?.key,"К завтраку")
        try await repo.change(.entries,.patch,fields:["action":"clear-shopping-completed","shoppingListId":"market"])
        let cleared = try await rows(repo,"shopping")
        XCTAssertEqual(cleared.count,2)
        XCTAssertFalse(cleared.contains(where:\.finished))
    }

    func testTransferValidatesPositionsAndDeduplicatesOnRetry() async throws {
        let repo = try await ready()
        var body: Fields = ["action":"transfer-ingredients","id":"pie","shoppingListId":"market","ingredientIndexes":.list([.number(0),.number(0)])]
        do { try await repo.change(.entries,.patch,fields:body); XCTFail() } catch Failure.http(400) {}
        body["ingredientIndexes"] = .list([.number(2),.number(0)])
        for _ in 1...2 { try await repo.change(.entries,.patch,fields:body) }
        let result = try await rows(repo,"shopping")
        XCTAssertEqual(result.filter { $0.field("sourceRecipeId") == "pie" }.map(\.title),["Сливы","Яйца"])
    }

    func testTaskFilterChecklistAndScheduling() async throws {
        let repo = try await ready()
        let list = try await rows(repo,"task")
        let filter = EntryFilter(state:"late",assignee:"me",priority:"high",order:"due")
        XCTAssertEqual(filter.apply(list,today:"2025-01-01").map(\.id),["pack"])
        XCTAssertTrue(filter.apply(list,today:"2024-06-15").isEmpty)
        try await repo.change(.entries,.patch,fields:["id":"pack","action":"toggle-checklist","index":.number(0)])
        try await repo.change(.entries,.patch,fields:["id":"pack","action":"schedule-calendar","startsAt":.s(Dates.instant(Date()))])
        let after = try await rows(repo,"task")
        XCTAssertEqual(after.first?.finished,true)
        let event = try XCTUnwrap(after.first?.calendarEventId)
        try await repo.change(.entries,.patch,fields:["id":"pack","action":"unlink-calendar"])
        let detached = try await rows(repo,"task")
        XCTAssertNil(detached.first?.calendarEventId)
        let events = try await repo.events(month:Date())
        XCTAssertTrue(events.value.events.contains { $0.id == event })
    }

    func testHabitWeekBoundaryAndScheduledStreak() throws {
        let monday = try XCTUnwrap(Dates.parse("2026-12-14"))
        let weekly = HabitLog(["frequency":"weekly"],["2026-12-13","2026-12-07"])
        XCTAssertTrue(weekly.allows(monday,today:monday))
        XCTAssertEqual(weekly.stats(monday).streak,1)
        XCTAssertFalse(weekly.allows(try XCTUnwrap(Dates.parse("2026-12-12")),today:monday))
        let custom = HabitLog(["frequency":"custom","customDays":.list([.number(1),.number(5)]),"startDate":"2026-12-11"],["2026-12-11"])
        XCTAssertEqual(custom.stats(monday).planned,2)
        XCTAssertEqual(custom.stats(monday).streak,1)
        XCTAssertFalse(custom.scheduled(try XCTUnwrap(Dates.parse("2026-12-13"))))
    }

    func testMediaTypeRoundTripAndRatingRemovalLeavesPartner() async throws {
        let repo = try await ready()
        for body in ["Текст\nс переносом","[Книга]","[Сериал]\nСезон 2","[Иное]\nЗаметки"] {
            let (kind,rest) = MediaLabel.split(body)
            XCTAssertEqual(MediaLabel.join(kind,rest),body)
        }
        for rating in [Value.number(3),.null] {
            try await repo.change(.entries,.patch,fields:["id":"book","action":"rate-media","rating":rating])
            let books = try await rows(repo,"media")
            let ratings = books.first?.details?["ratings"]?.fields
            XCTAssertEqual(ratings?["partner"],.number(5))
            XCTAssertEqual(ratings?["me"],rating == .null ? nil : rating)
        }
    }

    func testProfileTransitionConsumesFirstIntentExactlyOnce() {
        var gate = ProfileTransition()
        for _ in 1...20 {
            gate.begin()
            XCTAssertNil(gate.select(.preferences))
            XCTAssertNil(gate.select(.wishes))
            XCTAssertEqual(gate.dismissed(),.preferences)
            XCTAssertNil(gate.dismissed())
            XCTAssertEqual(gate.select(.settings),.settings)
        }
    }

    func testQuestionCatalogAndSurprisePrivacy() async throws {
        XCTAssertEqual(Questionnaire.questions.count,16)
        XCTAssertEqual(Set(Questionnaire.groups.flatMap { $0.1 }),Set(Questionnaire.questions.keys))
        let items = try decode([Wish].self,#"""
        [{"id":"a","title":"A","visibility":"partner","isMine":false,"category":"other","priority":3,"status":"want"},
         {"id":"b","title":"B","visibility":"private","isMine":false,"category":"other","priority":1,"status":"want"},
         {"id":"c","title":"C","visibility":"partner","isMine":false,"category":"other","priority":1,"status":"want"},
         {"id":"d","title":"D","visibility":"partner","isMine":true,"category":"other","priority":2,"status":"want"}]
        """#)
        XCTAssertEqual(WishFilter().apply(items,mine:false).map(\.id),["c","a"])
        XCTAssertEqual(WishFilter(priority:3).apply(items,mine:false).map(\.id),["a"])
        XCTAssertFalse(items[3].isPlanned(["d"]))
        XCTAssertFalse(items[1].canPlan)
        let repo = try await ready()
        do { try await repo.change(.surprises,fields:["itemId":"missing"]); XCTFail() } catch Failure.blocked {}
    }

    func testScopedLinksAndUnknownObjects() {
        let id = UUID().uuidString
        XCTAssertEqual(Incoming.push("/space?tab=profile&section=preferences",environment:.mock),
                       .space(SpaceRoute(tab:.profile,destination:.preferences)))
        XCTAssertEqual(Incoming.push("/space?tab=collection&entry=" + id,environment:.mock),
                       .space(SpaceRoute(tab:.collection,destination:.lookup(id),entryID:id)))
        XCTAssertEqual(Incoming.push("/space?tab=memories&photo=" + id + "&album=" + id,environment:.mock),
                       .space(SpaceRoute(tab:.memories,destination:.gallery(id),photoID:id)))
        XCTAssertNil(Incoming.push("/space?tab=profile&section=unknown",environment:.mock))
        XCTAssertNil(Incoming.push("/space?tab=profile&wish=bad",environment:.mock))
    }

    func testAlbumMembershipVisibilityAndCoverChecks() async throws {
        let repo = try await ready()
        let page: PhotoPage = try await repo.get(.photos)
        let photo = try XCTUnwrap(page.photos.first)
        let album = try XCTUnwrap(photo.albumIds?.first)
        let fields: Fields = ["id":.s(photo.id),"action":"visibility","visibility":"private"]
        do { try await repo.change(.photos,.patch,fields:fields); XCTFail() } catch Failure.http(400) {}
        try await repo.change(.photos,.patch,fields:fields.merging(["confirmPrivate":.flag(true)]) { _,new in new })
        let visible: PhotoPage = try await repo.get(.photos,query:["albumId":album])
        XCTAssertTrue(visible.photos.isEmpty)
        do { try await repo.change(.photos,.patch,fields:["id":.s(photo.id),"action":"album-link","albumId":.s(album),"operation":"add"]); XCTFail() } catch Failure.missing {}
        do { try await repo.change(.albums,.patch,fields:["id":.s(album),"coverPhotoId":.s(photo.id)]); XCTFail() } catch Failure.missing {}
    }

    func testGalleryRetryReusesOnlyItsOwnTicketAcrossFiveFiles() async throws {
        let fixture=UploadFixture(503)
        let client=await signed(fixture)
        let files=(0..<5).map { _ in MediaFile(bytes:Data([1]),type:"image/jpeg") }
        for file in files+[files[2]] {
            do { try await client.image(file,target:.gallery(["visibility":"private"]),uploadID:file.id); XCTFail() }
            catch Failure.uncertain {}
        }
        let tickets=await fixture.ticketIDs
        XCTAssertEqual(Set(tickets).count,5)
        XCTAssertEqual(tickets.last,files[2].id.uuidString.lowercased())
    }

    func testExpiredUploadAndUncertainCompletionNeverRetryOrLeakCookie() async throws {
        for code in [403,503] {
            let fixture = UploadFixture(code)
            let client = await signed(fixture)
            do {
                try await client.image(MediaFile(bytes:Data([1]),type:"image/jpeg"),target:.gallery(["visibility":"private"]))
                XCTFail()
            } catch {
                if code == 503 { XCTAssertEqual(error as? Failure,.uncertain) }
                else if case Failure.input = error {} else { XCTFail() }
            }
            let actions = await fixture.actions
            let leaked = await fixture.leaked
            XCTAssertEqual(actions,["upload","multipart",code == 403 ? "cancel" : "complete"])
            XCTAssertFalse(leaked)
        }
    }

    func testOfflineClockRollbackAndExactBoundary() async {
        let clock = Clock()
        let cache = OfflineCache(now:{clock.now()})
        let user = User(id:"u",email:"u@example.invalid",display_name:nil,avatar_url:nil)
        let identity = Workspace(user:user,membership:Membership(couple:nil,members:[]))
        await cache.open(Credentials(value:UUID().uuidString,expires:clock.now().addingTimeInterval(86400)))
        await cache.identify(identity)
        await cache.save(7,key:"home",scope:identity.scope)
        for (elapsed,valid) in [(-1.0,false),(43200.0,true),(1.0,false)] {
            clock.advance(elapsed)
            let data: ReadResult<Int>? = await cache.load(key:"home",scope:identity.scope)
            XCTAssertEqual(data?.value,valid ? 7 : nil)
        }
    }

    private func series(_ repo: Repository,_ month: String = "2026-03") async throws -> [Event] {
        let start = try XCTUnwrap(Dates.parse(month + "-01",zone:TimeZone(secondsFromGMT:0)!))
        let end = Dates.calendar(TimeZone(secondsFromGMT:0)!).date(byAdding:.month,value:1,to:start)!
        let list: EventList = try await repo.get(.events,query:["from":Dates.instant(start),"to":Dates.instant(end)])
        return list.events.filter { $0.title.hasPrefix("Series") }.sorted { $0.occurrenceStart < $1.occurrenceStart }
    }

    private var weekly: Fields {
        ["title":"Series","scope":"couple","timeZone":"America/New_York","startsAt":"2026-03-01T14:00:00.000Z",
         "endsAt":"2026-03-01T15:00:00.000Z","recurrence":.object(["frequency":"weekly","interval":.number(1),"until":"2026-03-29"])]
    }

    func testWeeklyDSTEditOneMoveAcrossMonthThenDeleteByAnchor() async throws {
        let repo = try await ready()
        try await repo.change(.events,fields:weekly)
        let list = try await series(repo)
        XCTAssertEqual(list.count,5)
        let event = try XCTUnwrap(list.dropFirst().first)
        XCTAssertEqual(event.anchor,"2026-03-08T13:00:00.000Z")
        var edit = weekly
        edit["id"] = .s(event.id)
        edit["editScope"] = "one"
        edit["splitAt"] = .s(event.anchor)
        edit["startsAt"] = "2026-04-04T12:00:00.000Z"
        edit["endsAt"] = nil
        try await repo.change(.events,.patch,fields:edit)
        let april = try await series(repo,"2026-04")
        let moved = try XCTUnwrap(april.first)
        XCTAssertEqual(moved.anchor,event.anchor)
        XCTAssertNotEqual(moved.occurrenceStart,event.anchor)
        XCTAssertTrue(moved.hasOccurrenceOverride == true)
        let query = try moved.deletionQuery(scope:"one").merging(["id":event.id]) { _,new in new }
        try await repo.change(.events,.delete,query:query)
        do { try await repo.change(.events,.patch,fields:edit); XCTFail() } catch Failure.conflict {}
        let after = try await series(repo)
        XCTAssertEqual(after.count,4)
        let empty = try await series(repo,"2026-04")
        XCTAssertTrue(empty.isEmpty)
    }

    func testSeriesSplitAndTruncationKeepEarlierDates() async throws {
        let repo = try await ready()
        try await repo.change(.events,fields:weekly)
        let list = try await series(repo)
        let event = try XCTUnwrap(list.dropFirst(2).first)
        var edit = weekly
        edit["id"] = .s(event.id)
        edit["editScope"] = "future"
        edit["title"] = "Series later"
        edit["splitAt"] = .s(event.anchor)
        edit["splitDate"] = .s(event.anchorDay)
        edit["startsAt"] = .s(event.anchor)
        edit["endsAt"] = .optional(event.occurrenceEnd)
        try await repo.change(.events,.patch,fields:edit)
        let split = try await series(repo)
        XCTAssertEqual(split.map(\.title),["Series","Series","Series later","Series later","Series later"])
        let last = try XCTUnwrap(split.last)
        XCTAssertNotEqual(last.id,event.id)
        try await repo.change(.events,.delete,query: last.deletionQuery(scope:"future").merging(["id":last.id]) { _,new in new })
        let shorter = try await series(repo)
        XCTAssertEqual(shorter.count,4)
        try await repo.change(.events,.delete,query:["id":last.id,"scope":"series"])
        let kept = try await series(repo)
        XCTAssertEqual(kept.map(\.anchor),list.prefix(2).map(\.anchor))
    }

    func testExactMoneyAndShareValidation() throws {
        let fields = try ExpenseShares.validated(["a":"59,9999","b":"40.0001"],ids:["a","b"],method:"amount",amount:100)
        XCTAssertEqual(fields["a"],"59.9999")
        XCTAssertThrowsError(try ExpenseShares.validated(fields,ids:["a","b"],method:"percent",amount:100))
        XCTAssertThrowsError(try ExpenseShares.validated(["a":"49","b":"50"],ids:["a","b"],method:"percent",amount:99))
        XCTAssertNoThrow(try ExpenseShares.validated(["a":"99.99","b":"0.01"],ids:["a","b"],method:"percent",amount:167))
    }

    func testIntervalLabelAndInboxSettings() async throws {
        XCTAssertEqual(Recurrence(frequency:"weekly",interval:2).label,"Интервал · 2 нед.")
        let repo = try await ready()
        let inbox: InboxReply = try await repo.get(.notices)
        XCTAssertTrue(inbox.visible(unread:true,category:"task").isEmpty)
        let event = try XCTUnwrap(inbox.visible(unread:true,category:"event").first)
        XCTAssertEqual(event.route?.eventID,event.calendar_event_id)
        var settings = inbox.settings
        settings.quietHoursStart = "23:59"
        settings.quietHoursEnd = "08:00"
        XCTAssertTrue(settings.validHours)
        settings.quietHoursStart = "08:00"
        XCTAssertFalse(settings.validHours)
        settings.quietHoursStart = "24:00"
        XCTAssertFalse(settings.validHours)
        try await repo.change(.notices,fields:["action":"read-all"])
        let after: InboxReply = try await repo.get(.notices)
        XCTAssertEqual(after.unreadCount,0)
        XCTAssertTrue(after.visible(unread:true,category:"").isEmpty)
        XCTAssertEqual(after.notifications.count,inbox.notifications.count)
    }

    @MainActor func testInboxDoesNotInvalidateHomeAndDisablingQuietHoursSendsNull() async throws {
        let server = MockServer()
        let repo = try await ready(server)
        let store = Store(repository:repo)
        await store.restore()
        _ = try await repo.home()
        let revision = store.revision
        let inbox: InboxReply = try await repo.get(.notices)
        let fields = inbox.settings.payload
        XCTAssertEqual(fields["quietHoursStart"],.null)
        XCTAssertEqual(fields["quietHoursEnd"],.null)
        try await store.change(.notices,.post,["action":"settings","settings":.object(fields)])
        XCTAssertEqual(store.revision,revision)
        XCTAssertEqual(store.noticeRevision,1)
        await server.setOffline(true)
        let saved = try await repo.home()
        XCTAssertNotNil(saved.saved)
    }

    @MainActor func testExpiryClosesVisibleOfflineWorkspace() async throws {
        let clock = Clock()
        let server = MockServer()
        let client = Client(environment:.mock,transport:server,vault:MemoryVault())
        let repo = Repository(client:client,cache:OfflineCache(now:{clock.now()}))
        let store = Store(repository:repo)
        try await store.signIn(email:"anna@example.invalid",password:UUID().uuidString)
        _ = try await repo.home()
        await server.setOffline(true)
        await store.restore()
        let original = store.sessionID
        XCTAssertEqual(store.access,.ready)
        clock.advance(43200)
        await store.guardOfflineAccess()
        XCTAssertEqual(store.access,.unavailable)
        XCTAssertNil(store.workspace)
        XCTAssertNotEqual(store.sessionID,original)
        await server.setOffline(false)
        await server.revokeMembership()
        await store.restore()
        XCTAssertEqual(store.access,.setup)
    }

    func testCancellationCleansUpOnlyBeforeComplete() async throws {
        let fixture = UploadFixture(-1)
        let client = await signed(fixture)
        let sending = Task {
            try await client.image(MediaFile(bytes:Data([1]),type:"image/jpeg"),target:.gallery(["visibility":"private"]))
        }
        for _ in 0..<100 {
            if await fixture.actions.contains("multipart") { break }
            try await Task.sleep(nanoseconds:10_000_000)
        }
        sending.cancel()
        do { _ = try await sending.value; XCTFail() } catch is CancellationError {}
        let actions = await fixture.actions
        XCTAssertEqual(actions,["upload","multipart","cancel"])
    }

    @MainActor func testPendingRouteSurvivesSignInButNotPairChange() async throws {
        let server = MockServer()
        let client = Client(environment:.mock,transport:server,vault:MemoryVault())
        let store = Store(repository:Repository(client:client,cache:OfflineCache()))
        let link = SpaceRoute(tab:.profile,destination:.preferences)
        store.receive(.space(link))
        await store.restore()
        XCTAssertEqual(store.pendingSpace,link)
        try await store.signIn(email:"anna@example.invalid",password:UUID().uuidString)
        XCTAssertEqual(store.pendingSpace,link)
        await server.revokeMembership()
        await store.restore()
        XCTAssertNil(store.pendingSpace)
        XCTAssertEqual(store.access,.setup)
    }

    func testPhotoRouteUsesExactAnchorAcrossMonthBoundary() async throws {
        let repo = try await ready()
        try await repo.change(.events,fields:weekly)
        let events = try await series(repo)
        let event = try XCTUnwrap(events.first)
        let meta: Fields = ["visibility":"shared","confirmShare":.flag(true),
                            "calendarEventId":.s(event.id),"occurrenceStart":.s(event.anchor)]
        try await repo.client.image(MediaFile(bytes:Data([1]),type:"image/jpeg"),target:.gallery(meta))
        let page:PhotoPage = try await repo.get(.photos)
        let photo = try XCTUnwrap(page.photos.first)
        let link = try XCTUnwrap(photo.calendarLinks?.first)
        var moved = weekly
        moved["editScope"] = "one"
        moved["splitAt"] = .s(event.anchor)
        moved["startsAt"] = "2026-04-04T09:00:00.000Z"
        moved["endsAt"] = nil
        moved["id"] = .s(event.id)
        try await repo.change(.events,.patch,fields:moved)
        let route = try await repo.calendarRoute(photoID:photo.id,link:link)
        XCTAssertEqual(route.eventDate,moved["startsAt"]?.text)
        XCTAssertEqual(route.eventAnchor,event.anchor)
        XCTAssertEqual(route.eventID,event.id)
        try await repo.change(.events,.delete,query:["id":event.id,"scope":"one","occurrenceStart":event.anchor])
        do { _ = try await repo.calendarRoute(photoID:photo.id,link:link); XCTFail() }
        catch Failure.input {} catch Failure.missing {}
    }

    func testPhotoOfMovedInstanceUsesOriginalAnchorAndRejectsRemovedInstance() async throws {
        let repo = try await ready()
        try await repo.change(.events,fields:weekly)
        let list = try await series(repo)
        let event = try XCTUnwrap(list.first)
        let file = MediaFile(bytes:Data([1]),type:"image/jpeg")
        let metadata: Fields = ["visibility":"shared","calendarEventId":.s(event.id),"occurrenceStart":.s(event.anchor)]
        do { try await repo.client.image(file,target:.gallery(metadata)); XCTFail() } catch Failure.blocked {}
        let allowed = metadata.merging(["confirmShare":.flag(true)]) { _,new in new }
        try await repo.client.image(file,target:.gallery(allowed))
        var moved = weekly
        moved["editScope"] = "one"
        moved["splitAt"] = .s(event.anchor)
        moved["startsAt"] = "2026-03-02T09:00:00.000Z"
        moved["endsAt"] = nil
        moved["id"] = .s(event.id)
        try await repo.change(.events,.patch,fields:moved)
        let after = try await series(repo)
        let linked = after.filter { $0.linkedPhotoId != nil }
        XCTAssertEqual(linked.map(\.anchor),[event.anchor])
        XCTAssertEqual(linked.first?.occurrenceStart,moved["startsAt"]?.text)
        try await repo.change(.events,.delete,query:["id":event.id,"scope":"one","occurrenceStart":event.anchor])
        do { try await repo.client.image(file,target:.gallery(allowed)); XCTFail() } catch Failure.invalid {}
    }

    @MainActor func testTransferOnlyDetachesSourceAfterSuccessfulLink() async throws {
        let repo = try await ready()
        let store = Store(repository:repo)
        await store.restore()
        let page: PhotoPage = try await repo.get(.photos)
        let photo = try XCTUnwrap(page.photos.first)
        let source = try XCTUnwrap(photo.albumIds?.first)
        do { try await store.transferPhoto(photo.id,from:source,to:"missing"); XCTFail() } catch Failure.missing {}
        let original: PhotoPage = try await repo.get(.photos,query:["albumId":source])
        XCTAssertEqual(original.photos.first?.id,photo.id)
        try await repo.change(.albums,fields:["title":"Цель","visibility":"shared"])
        let albums: AlbumList = try await repo.get(.albums)
        let target = try XCTUnwrap(albums.albums.first { $0.title == "Цель" }?.id)
        try await store.transferPhoto(photo.id,from:source,to:target)
        let final: PhotoPage = try await repo.get(.photos)
        XCTAssertEqual(final.photos.first?.albumIds,[target])
    }

    func testIntervalValidatorAllDayAndWholeSeriesEdit() async throws {
        let repo = try await ready()
        for rule: Fields in [["frequency":"daily","interval":.number(0)],["frequency":"daily","interval":.number(366)],
                             ["frequency":"custom","interval":.number(1.5)],["frequency":"unknown"],["frequency":"weekly","until":"2026-02-29"]] {
            var invalid = weekly
            invalid["recurrence"] = .object(rule)
            do { try await repo.change(.events,fields:invalid); XCTFail() } catch Failure.http(400) {}
        }
        var body: Fields = ["title":"Series","startsAt":"2026-03-01T00:00:00.000Z","allDay":.flag(true),"timeZone":"America/New_York",
                           "recurrence":.object(["frequency":"custom","interval":.number(10)])]
        try await repo.change(.events,fields:body)
        let days = try await series(repo)
        XCTAssertEqual(days.map(\.anchorDay),["2026-03-01","2026-03-11","2026-03-21","2026-03-31"])
        body["id"] = .optional(days.first?.id)
        body["title"] = "Series new"
        body["editScope"] = "series"
        try await repo.change(.events,.patch,fields:body)
        let changed = try await series(repo)
        XCTAssertEqual(changed.filter { $0.title == "Series new" }.count,4)
    }
}

// The first request announces its arrival and waits for an explicit signal.
// No wall-clock delay, real URLSession or credentials.
private actor ControlledTransport: Transport {
    let mock = MockServer(image: Data([1, 2, 3]))
    let entered = AsyncStream<Void>.makeStream()
    let release = AsyncStream<Void>.makeStream()
    var armed = true
    func execute(_ request: URLRequest) async throws -> Reply {
        let reply = try await mock.execute(request)
        if armed, request.url?.path.hasPrefix("/api/couples/photos/") == true ||
            (request.url?.path == Resource.profile.path && request.httpMethod == "PATCH") {
            armed = false
            entered.continuation.finish()
            for await _ in release.stream {}
        }
        return reply
    }
    func cancel() {}
    func waitForRequest() async { for await _ in entered.stream {} }
    func deliver() { release.continuation.finish() }
}

final class LifecycleTests: XCTestCase {
    private let photoPath = "/api/couples/photos/40e216bb-ded5-4591-8c89-d281bf6c4a4b"

    @MainActor private func open(_ transport: any Transport) async throws -> Store {
        let client = Client(environment: .mock, transport: transport, vault: MemoryVault())
        let store = Store(repository: Repository(client: client, cache: OfflineCache()))
        try await store.signIn(email: "anna@example.invalid", password: UUID().uuidString)
        XCTAssertEqual(store.access, .ready)
        return store
    }

    @MainActor func testDelayedSaveSingleRevisionAndFirstNavigationIntent() async throws {
        let gate = ControlledTransport()
        let store = try await open(gate)
        let before = store.revision
        var route = ProfileTransition()
        XCTAssertTrue(route.begin())
        let delayed = Task { try await store.saveProfile(["displayName":"Test"]) }
        await gate.waitForRequest()
        XCTAssertTrue(store.busy)
        XCTAssertNil(route.select(.preferences))
        XCTAssertFalse(route.begin())
        XCTAssertNil(route.select(.settings))
        do { try await store.saveProfile([:]); XCTFail("duplicate") }
        catch Failure.busy {}
        XCTAssertEqual(store.revision, before)
        await gate.deliver()
        try await delayed.value
        XCTAssertEqual(store.revision, before + 1)
        XCTAssertFalse(store.busy)
        XCTAssertEqual(route.dismissed(), .preferences)
        XCTAssertNil(route.dismissed())
        let updated: ProfileReply = try await store.repository.get(.profile)
        XCTAssertEqual(updated.profile.displayName, "Test")
    }

    @MainActor func testBackgroundInvalidatesPendingDestinationAndSave() async throws {
        let gate = ControlledTransport()
        let store = try await open(gate)
        var route = ProfileTransition()
        route.begin()
        XCTAssertNil(route.select(.preferences))
        let save = Task { try await store.saveProfile(["displayName":"Changed"]) }
        await gate.waitForRequest()
        route.invalidateIntent()
        await store.background()
        await store.restore()
        let revision = store.revision
        await gate.deliver()
        do { try await save.value; XCTFail("stale save") } catch is CancellationError {}
        XCTAssertEqual(store.revision, revision)
        XCTAssertEqual(store.access, .ready)
        XCTAssertNil(route.dismissed())
        XCTAssertFalse(store.busy)
    }

    @MainActor func testAccountChangeWhileSaveIsSuspended() async throws {
        let gate = ControlledTransport()
        let store = try await open(gate)
        let save = Task { try await store.saveProfile(["displayName":"Changed"]) }
        await gate.waitForRequest()
        await store.forget()
        try await store.signIn(email:"guest@example.invalid", password:UUID().uuidString)
        let revision = store.revision
        await gate.deliver()
        do { try await save.value; XCTFail("cross-account completion") } catch is CancellationError {}
        XCTAssertEqual(store.revision,revision)
        XCTAssertEqual(store.userID,"guest")
        XCTAssertEqual(store.access,.setup)
        XCTAssertEqual(store.successes,0)
        XCTAssertFalse(store.busy)
    }

    @MainActor func testCancelledPictureAndPressureRejectLateBytes() async throws {
        for pressure in [false,true] {
            let gate = ControlledTransport()
            let store = try await open(gate)
            let fetch = Task { try await store.repository.picture(photoPath) }
            await gate.waitForRequest()
            if pressure { await store.repository.purgePictures() } else { fetch.cancel() }
            await gate.deliver()
            do { _ = try await fetch.value; XCTFail("stale media") } catch is CancellationError {}
            let empty = await store.repository.mediaBytes
            XCTAssertEqual(empty,0)
            let clean = try await store.repository.picture(photoPath)
            XCTAssertEqual(clean.bytes.count,3)
        }
    }

    @MainActor func testPressureKeepsSnapshotButLogoutClearsSessionAndPictures() async throws {
        let store = try await open(MockServer(image:Data([1,2,3])))
        let repo = store.repository
        _ = try await repo.home()
        _ = try await repo.picture(photoPath)
        _ = try await repo.picture(photoPath)
        _ = try await repo.picture(photoPath + "?variant=thumbnail")
        let bytes = await repo.mediaBytes
        XCTAssertEqual(bytes,6)
        await repo.purgePictures()
        let after = await repo.mediaBytes
        let live = await repo.cache.identity()
        XCTAssertEqual(after,0)
        XCTAssertNotNil(live)
        _ = try await repo.picture(photoPath)
        try await store.logout()
        let erased = await repo.mediaBytes
        let identity = await repo.cache.identity()
        let credentials = try await store.client.session()
        XCTAssertEqual(erased,0)
        XCTAssertNil(identity)
        XCTAssertNil(credentials)
        try await store.signIn(email:"guest@example.invalid",password:UUID().uuidString)
        do { _ = try await repo.picture(photoPath); XCTFail("private media after logout") }
        catch Failure.unauthorized {}
    }

    @MainActor func testActualSessionExpiryWinsOverTwelveHourWindow() async throws {
        let clock = Clock()
        let cache = OfflineCache(now: { clock.now() })
        let vault = MemoryVault()
        let mock = MockServer()
        let client = Client(environment:.mock, transport:mock, vault:vault)
        let store = Store(repository: Repository(client: client, cache: cache))
        try await store.signIn(email:"anna@example.invalid",password:UUID().uuidString)
        let session = await vault.read()
        let item = try XCTUnwrap(session)
        await vault.write(Credentials(value: item.value, expires:clock.now().addingTimeInterval(120)))
        await store.restore()
        _ = try await store.repository.home()
        await cache.consent(true)
        await mock.setOffline(true)
        await store.restore()
        clock.advance(119)
        let left = await cache.remaining()
        XCTAssertEqual(left,1,accuracy:0.01)
        clock.advance(1)
        await store.guardOfflineAccess()
        let allowed = await cache.widgetsAllowed()
        XCTAssertFalse(allowed)
        XCTAssertNil(store.workspace)
        XCTAssertEqual(store.access,.unavailable)
    }
}

private actor GateRecorder: Transport {
    let code: Int
    var calls: [URLRequest] = []
    var challenge = Reply(status:401,data:Data(),basic:true,stageRealm:true)
    var anonymous = Reply(status:401,data:Data(#"{"user":null}"#.utf8))
    var operation = Reply(status:200,data:Data("{}".utf8))
    init(_ code: Int = 204) { self.code = code }
    func configure(challenge:Reply? = nil, anonymous:Reply? = nil, operation:Reply? = nil) {
        if let challenge { self.challenge = challenge }
        if let anonymous { self.anonymous = anonymous }
        if let operation { self.operation = operation }
    }
    func cancel() {}
    func execute(_ request: URLRequest) throws -> Reply {
        calls.append(request)
        if request.url?.path == "/api/health" {
            return Reply(status:code,data:Data(),location:code == 302 ? ServiceEnvironment.production.origin : nil)
        }
        if request.url?.path == Resource.me.path && request.value(forHTTPHeaderField:"Cookie") == nil {
            return request.value(forHTTPHeaderField:"Authorization") == nil ? challenge : anonymous
        }
        return operation
    }
}

final class StagingTests: XCTestCase {
    private func metadata() -> [String:String] {
        let run = UUID().uuidString.lowercased()
        let revision = String(repeating:"ab",count:20)
        return ["TWO_STAGE_ORIGIN":ServiceEnvironment.staging.origin,
                "TWO_STAGE_RUN":run,"TWO_STAGE_APPROVAL":"approved-isolated-db-bucket-mail:" + run,
                "TWO_STAGE_BACKEND_SHA":revision,"TWO_STAGE_PWA_SHA":revision]
    }

    private func login(_ env: ServiceEnvironment = .staging) throws -> URLRequest {
        try Client.request(origin:env,path:Resource.login.path,query:[:],method:.post,
                           body:Data("{}".utf8),type:nil,credentials:nil)
    }

    func testStageLaunchFailsClosedOnPartialOrIncorrectEnvironment() throws {
        guard case .device = StageLaunch.start(["LANG": "ru"]) else { return XCTFail("Expected beta launch") }
        var values = metadata()
        values["TWO_STAGE_SLOT"] = "B"
        guard case .configured(let launch) = StageLaunch.start(values) else { return XCTFail("Valid Xcode metadata") }
        XCTAssertEqual(launch.slot, "B")
        for key in values.keys {
            var partial = values
            partial.removeValue(forKey: key)
            guard case .blocked = StageLaunch.start(partial) else { return XCTFail("Missing field") }
        }
        values["TWO_STAGE_ORIGIN"] = ServiceEnvironment.production.origin
        guard case .blocked = StageLaunch.start(values) else { return XCTFail("Wrong origin") }
    }

    func testBetaAndExplicitXcodeScopesAreIsolated() throws {
        var values = metadata()
        values["TWO_STAGE_SLOT"] = "A"
        guard case .configured(let first) = StageLaunch.start(values) else { return XCTFail() }
        values["TWO_STAGE_SLOT"] = "B"
        guard case .configured(let second) = StageLaunch.start(values) else { return XCTFail() }
        XCTAssertEqual(first.scope, "." + first.permit.run.uuidString + ".A")
        XCTAssertNotEqual(first.scope, second.scope)
        XCTAssertFalse([first.scope, second.scope, ".unconfigured", ""].contains(StageLaunch.betaScope))
        for slot in ["", "C", "A.B", "a"] {
            values["TWO_STAGE_SLOT"] = slot
            guard case .blocked = StageLaunch.start(values) else { return XCTFail() }
        }
    }

    @MainActor func testExplicitXcodeLaunchUsesOnlyTheStagingGate() async throws {
        var values = metadata()
        values["TWO_STAGE_SLOT"] = "A"
        guard case .configured(let launch) = StageLaunch.start(values) else { return XCTFail() }
        let driver = GateRecorder()
        let gate = StageTransport(permit: launch.permit, transport: driver)
        let client = Client(environment: .staging, transport: gate, vault: MemoryVault())
        let store = Store(repository: Repository(client: client, cache: OfflineCache()))
        XCTAssertFalse(store.stageApproved)
        do {
            try await store.approveStage(name: "", password: "")
            XCTFail("Missing credentials")
        } catch Failure.blocked {}
        let before = await driver.calls
        XCTAssertTrue(before.isEmpty)
        try await store.approveStage(name: "fixture", password: UUID().uuidString)
        let calls = await driver.calls
        XCTAssertTrue(store.stageApproved)
        XCTAssertEqual(calls.map { $0.url?.path }, ["/api/health", "/api/auth/me", "/api/auth/me"])
        XCTAssertTrue(calls.allSatisfy { $0.url?.host == "stage.only-two.ru" && $0.httpMethod == "GET" })
        XCTAssertEqual(calls.map { $0.value(forHTTPHeaderField: "Authorization") != nil }, [false, false, true])
    }

    @MainActor func testColdStageMailLinkWaitsForAdmissionAndKeepsInvitation() async throws {
        let origin = ServiceEnvironment.staging.origin
        let key = String(repeating:"d",count:64)
        let invite = String(repeating:"a",count:64)
        let route = "/auth/verify-email?token=" + key + "&next=%2Fjoin%2F" + invite
        let link = try XCTUnwrap(Incoming.stageAccountLink(origin + route))
        XCTAssertEqual(link,.verify(key,invitation:invite))
        XCTAssertEqual(Incoming.stageAccountLink(origin + "/join/" + invite),.join(invite))
        XCTAssertEqual(Incoming.stageAccountLink(origin + "/auth/reset-password?token=" + key),.reset(key))
        for bad in [ServiceEnvironment.production.origin + route, origin + "/space", "two://space",
                    origin + route + "&token=" + key, origin + route + "#x", origin + ":443" + route,
                    origin + route + "&next=https://example.invalid", origin + "/join/bad"] {
            XCTAssertNil(Incoming.stageAccountLink(bad))
        }
        let driver = GateRecorder()
        let gate = StageTransport(permit:try StagePermit.local(metadata()),transport:driver)
        let client = Client(environment:.staging,transport:gate,vault:MemoryVault())
        let store = Store(repository:Repository(client:client,cache:OfflineCache()))
        store.receive(link)
        XCTAssertFalse(store.stageApproved)
        let before = await driver.calls
        XCTAssertTrue(before.isEmpty)
        try await store.approveStage(name:"fixture",password:UUID().uuidString)
        await store.restore()
        XCTAssertEqual(store.access,.signedOut)
        XCTAssertEqual(store.pendingLink,link)
        let after = await driver.calls
        XCTAssertTrue(after.allSatisfy { $0.httpMethod == "GET" && $0.url?.query == nil })
    }

    func testPermitHasNoNetworkFallback() async throws {
        for key in metadata().keys {
            var fields = metadata()
            fields[key] = nil
            XCTAssertThrowsError(try StagePermit.local(fields))
        }
        XCTAssertTrue(StagePermit.allows(try XCTUnwrap(URL(string: "https://stage.only-two.ru/space"))))
        for link in ["https://only-two.ru/space","https://stage.only-two.ru@only-two.ru/space",
                     "https://stage.only-two.ru:443/space","http://stage.only-two.ru/space"] {
            XCTAssertFalse(StagePermit.allows(try XCTUnwrap(URL(string:link))))
        }
        for origin in ["https://only-two.ru", "https://stage.only-two.ru:443", "http://stage.only-two.ru",
                       "https://stage.only-two.ru.example", "https://stage.only-two.ru/"] {
            var fields = metadata()
            fields["TWO_STAGE_ORIGIN"] = origin
            XCTAssertThrowsError(try StagePermit.local(fields))
        }
        let transport = GateRecorder()
        let gate = StageTransport(permit:nil,transport:transport)
        do { _ = try await gate.execute(login()); XCTFail() } catch Failure.blocked {}
        let calls = await transport.calls
        XCTAssertTrue(calls.isEmpty)
    }

    func testStagePreflightBlocksRedirectAndMissingIsolation() async throws {
        for code in [200,302,401,403,503] {
            let driver = GateRecorder(code)
            let gate = StageTransport(permit:try StagePermit.local(metadata()),transport:driver)
            do { _ = try await gate.execute(login()); XCTFail() } catch Failure.unavailable {}
            let calls = await driver.calls
            XCTAssertEqual(calls.map { $0.url?.path },["/api/health"])
            XCTAssertNil(calls.first?.value(forHTTPHeaderField:"Cookie"))
            XCTAssertNil(calls.first?.httpBody)
        }
    }

    func testApprovedStageUsesSeparateBasicAndRestrictsStorage() async throws {
        let driver = GateRecorder()
        let gate = StageTransport(permit:try StagePermit.local(metadata()),transport:driver)
        do { _ = try await gate.execute(login(.production)); XCTFail() } catch Failure.blocked {}
        try await gate.checkBasic(name:"fixture",password:UUID().uuidString)
        _ = try await gate.execute(login())
        let prefix = "https://s3.twcstorage.ru/"
        for path in ["other/private", "two-test-integration-other", "two-test-integration/../other", "two-test-integration/%2e%2e/other"] {
            XCTAssertThrowsError(try Client.storageURL(prefix + path,environment:.staging))
        }
        let url = try Client.storageURL(prefix + "two-test-integration/photos/fixture?sig=test",environment:.staging)
        var download = URLRequest(url:url)
        _ = try await gate.execute(download)
        download.setValue("fixture",forHTTPHeaderField:"Cookie")
        do { _ = try await gate.execute(download); XCTFail() } catch Failure.blocked {}
        await gate.cancel()
        _ = try await gate.execute(login())
        let calls = await driver.calls
        let preflight = ["/api/health","/api/auth/me","/api/auth/me","/api/auth/login"]
        XCTAssertEqual(calls.map { $0.url?.path },preflight + [url.path] + preflight)
        guard calls.count == 9 else { return }
        for i in [0,1,4,5,6] { XCTAssertNil(calls[i].value(forHTTPHeaderField:"Authorization")) }
        for i in [2,3,7,8] { XCTAssertTrue(calls[i].value(forHTTPHeaderField:"Authorization") != nil) }
        XCTAssertFalse(calls.contains { $0.value(forHTTPHeaderField:"Cookie") != nil })
        XCTAssertNil(calls[4].value(forHTTPHeaderField:"Origin"))
    }

    func testHealthCannotAuthorizeAnOpenOrWrongProxy() async throws {
        for challenge in [Reply(status:200,data:Data()),Reply(status:401,data:Data()),
                          Reply(status:401,data:Data(),basic:true),Reply(status:503,data:Data())] {
            let driver = GateRecorder()
            await driver.configure(challenge:challenge)
            let gate = StageTransport(permit:try StagePermit.local(metadata()),transport:driver)
            do { try await gate.checkBasic(name:"fixture",password:"invalid"); XCTFail() } catch Failure.blocked {}
            let calls = await driver.calls
            XCTAssertEqual(calls.count,2)
            XCTAssertFalse(calls.contains { $0.value(forHTTPHeaderField:"Authorization") != nil })
        }
    }

    func testRejectsBasicFailureRedirectAndUnexpectedIdentityBeforeLogin() async throws {
        for reply in [Reply(status:401,data:Data(),basic:true,stageRealm:true),
                      Reply(status:302,data:Data(),location:"https://example.invalid"),
                      Reply(status:401,data:Data("{}".utf8)),
                      Reply(status:401,data:Data(#"{"user":null}"#.utf8),cookie:"unwanted"),
                      Reply(status:200,data:Data(#"{"user":{}}"#.utf8))] {
            let driver = GateRecorder()
            await driver.configure(anonymous:reply)
            let gate = StageTransport(permit:try StagePermit.local(metadata()),transport:driver)
            do { try await gate.checkBasic(name:"fixture",password:"invalid"); XCTFail() } catch {}
            do { _ = try await gate.execute(login()); XCTFail() } catch {}
            let calls = await driver.calls
            XCTAssertFalse(calls.contains { $0.httpMethod != "GET" || $0.value(forHTTPHeaderField:"Cookie") != nil })
            XCTAssertEqual(calls.filter { $0.value(forHTTPHeaderField:"Authorization") != nil }.count,1)
        }
    }

    func testBasicChallengeDoesNotRevokeApplicationSession() async throws {
        let driver = GateRecorder()
        let gate = StageTransport(permit:try StagePermit.local(metadata()),transport:driver)
        let vault = MemoryVault()
        let client = Client(environment:.staging,transport:gate,vault:vault)
        await vault.write(Credentials(value:String(repeating:"x",count:64),expires:Date().addingTimeInterval(60)))
        try await gate.checkBasic(name:"fixture",password:UUID().uuidString)
        await driver.configure(operation:Reply(status:401,data:Data(),basic:true,stageRealm:true))
        do { _ = try await client.raw(Resource.me.path); XCTFail() } catch Failure.stageAccess {}
        let preserved = await vault.read()
        XCTAssertTrue(preserved != nil)
        try await gate.checkBasic(name:"fixture",password:UUID().uuidString)
        await driver.configure(operation:Reply(status:401,data:Data(#"{"user":null}"#.utf8)))
        do { _ = try await client.raw(Resource.me.path); XCTFail() } catch Failure.unauthorized {}
        let cleared = await vault.read()
        XCTAssertTrue(cleared == nil)
    }

    @MainActor func testBasicRecheckAfterSuspendKeepsVaultUntilAppDeniesSession() async throws {
        let driver = GateRecorder()
        let gate = StageTransport(permit:try StagePermit.local(metadata()),transport:driver)
        let vault = MemoryVault()
        let client = Client(environment:.staging,transport:gate,vault:vault)
        let store = Store(repository:Repository(client:client,cache:OfflineCache()))
        let cookie = Credentials(value:String(repeating:"x",count:64),expires:Date().addingTimeInterval(600))
        await vault.write(cookie)
        try await store.approveStage(name:"fixture",password:UUID().uuidString)
        XCTAssertTrue(store.stageApproved)
        await store.background()
        let rejected = Reply(status:401,data:Data(),basic:true,stageRealm:true)
        await driver.configure(anonymous:rejected)
        await store.restore()
        XCTAssertFalse(store.stageApproved)
        XCTAssertEqual(store.access,.unavailable)
        let retained = await vault.read()
        XCTAssertEqual(retained,cookie)
        let calls = await driver.calls
        XCTAssertFalse(calls.contains { $0.value(forHTTPHeaderField:"Cookie") != nil })

        let expired = Reply(status:401,data:Data(#"{"user":null}"#.utf8))
        await driver.configure(anonymous:expired,operation:expired)
        try await store.approveStage(name:"fixture",password:UUID().uuidString)
        await store.restore()
        XCTAssertEqual(store.access,.signedOut)
        let empty = await vault.read()
        XCTAssertNil(empty)
    }

    func testStageStorageRedirectIsScopedBeforeItLeavesTheGate() async throws {
        let driver = GateRecorder()
        let gate = StageTransport(permit:try StagePermit.local(metadata()),transport:driver)
        try await gate.checkBasic(name:"fixture",password:UUID().uuidString)
        await driver.configure(operation:Reply(status:302,data:Data(),location:"https://example.invalid/fixture"))
        let req = try Client.request(origin:.staging,path:Resource.photos.path,query:[:],method:.get,
                                     body:nil,type:nil,credentials:nil)
        do { _ = try await gate.execute(req); XCTFail() } catch Failure.blocked {}
        let calls = await driver.calls
        XCTAssertTrue(calls.allSatisfy { $0.url?.host == ServiceEnvironment.staging.host })
    }

    func testNoSpeculativeDeletionOnStaging() async throws {
        for env in [ServiceEnvironment.staging] {
            let driver = GateRecorder()
            let client = Client(environment:env,transport:driver,vault:MemoryVault())
            let repo = Repository(client:client,cache:OfflineCache())
            let terms = try await repo.deletion()
            XCTAssertFalse(terms.available)
            do { _ = try await client.raw(Resource.deletion.path,method:.post); XCTFail() } catch Failure.unavailable {}
            let calls = await driver.calls
            XCTAssertTrue(calls.isEmpty)
        }
    }
}

final class AcceptanceCheckTests: XCTestCase {
    func testBalancesDetectWrongCurrenciesAndPartialOrReversedTransfers() throws {
        let data = """
        {"members":[],"budgets":[],"expenses":[
         {"id":"1","paidBy":"a","currency":"RUB","amount":"100.0000","splits":[{"userId":"a","amount":"60"},{"userId":"b","amount":"40"}]},
         {"id":"2","paidBy":"b","currency":"RUB","amount":"20","splits":[{"userId":"a","amount":"10"},{"userId":"b","amount":"10"}]},
         {"id":"3","paidBy":"a","currency":"EUR","amount":"12.50","splits":[{"userId":"a","amount":"6.25"},{"userId":"b","amount":"6.25"}]}],
         "settlements":[],"balances":[{"currency":"RUB","userId":"a","amount":"30"},{"currency":"RUB","userId":"b","amount":"-30"},
         {"currency":"EUR","userId":"a","amount":"6.25"},{"currency":"EUR","userId":"b","amount":"-6.25"}]}
        """
        let users: Set<String> = ["a","b"]
        let original = try StageChecks.balances(decode(Ledger.self,data),users:users)
        XCTAssertEqual(original["RUB"]?["a"],30)
        let settled = data.replacingOccurrences(of:"\"30\"",with:"\"0\"").replacingOccurrences(of:"\"-30\"",with:"\"0\"")
            .replacingOccurrences(of:"\"settlements\":[]",with:"\"settlements\":[{\"fromUserId\":\"b\",\"toUserId\":\"a\",\"currency\":\"RUB\",\"amount\":\"30\",\"settledOn\":\"2026-03-01\"}]")
        let cleared = try StageChecks.balances(decode(Ledger.self,settled),users:users)
        XCTAssertEqual(cleared["RUB"]?["b"],0)
        XCTAssertEqual(original["EUR"],cleared["EUR"])
        for bad in [data.replacingOccurrences(of:"\"60\"",with:"\"59\""),
                    data.replacingOccurrences(of:"EUR",with:"RUB"),
                    settled.replacingOccurrences(of:"\"30\"",with:"\"29.9999\"")] {
            XCTAssertThrowsError(try StageChecks.balances(decode(Ledger.self,bad),users:users))
        }
    }

    func testRejectsExposedSurpriseOrPrivateAnswer() throws {
        let prefs = try decode(PreferencesReply.self,#"{"preferences":[]}"#)
        let hidden = try decode(PreferencesReply.self,#"{"preferences":[{"id":"p","categoryKey":"k","categoryLabel":"l","answer":"a","visibility":"private","isMine":false}]}"#)
        let wishes = try decode(Wishlist.self,#"{"items":[{"id":"w","title":"test","visibility":"partner","status":"open","category":"test","priority":1,"isMine":true}]}"#)
        XCTAssertNoThrow(try StageChecks.visible(prefs,wishes,Surprises(plannedItemIds:[])))
        XCTAssertThrowsError(try StageChecks.visible(prefs,wishes,Surprises(plannedItemIds:["w"])))
        XCTAssertThrowsError(try StageChecks.visible(hidden,wishes,Surprises(plannedItemIds:[])))
    }

    func testBoundedPaginationAndNoRepeatedPrivateImages() async throws {
        let server = MockServer(postcards:Array(repeating:Data([0]),count:80))
        let left = Client(environment:.mock,transport:server,vault:MemoryVault())
        _ = try await left.write(.login,body:Fields(),as:Acknowledged.self)
        let a = Repository(client:left,cache:OfflineCache())
        let checks = StageChecks(a:a,b:a,marker:"T53-12345678",record:{ _ in })
        do { _ = try await checks.pair(); XCTFail() } catch AcceptanceStop.identity {}
        do { _ = try await checks.pages(a); XCTFail() } catch AcceptanceStop.incomplete {}
        let sample = #"{"photos":[{"id":"p","url":"/x","visibility":"private","isMine":true,"isFavorite":false}]}"#
        var seen = Set<String>()
        let page = try decode(PhotoPage.self,sample)
        try StageChecks.validate(page,seen:&seen)
        XCTAssertThrowsError(try StageChecks.validate(page,seen:&seen))
        seen.removeAll()
        XCTAssertThrowsError(try StageChecks.validate(decode(PhotoPage.self,sample.replacingOccurrences(of:"true",with:"false")),seen:&seen))
    }
}

// Exercises the network-free acceptance driver with two fronts to a single
// synthetic task. Unlike a server or a browser, this verifies the order,
// field names, consistency checks and stop conditions of the tool itself.
private actor PairScript: Transport {
    private let marker: String
    private let failPrivate: Bool
    var writes = 0
    var title: String?
    var reads = 0
    let taskID = UUID().uuidString.lowercased()

    init(run:UUID, failPrivate:Bool = false) {
        marker = "T53-" + run.uuidString.lowercased().prefix(8)
        self.failPrivate = failPrivate
    }

    func cancel() {}
    func execute(_ request:URLRequest) throws -> Reply {
        guard let url = request.url, url.host == ServiceEnvironment.mock.host,
              let cookie = request.value(forHTTPHeaderField:"Cookie"),
              let key = Resource(rawValue:String(url.path.dropFirst(5))) else { throw Failure.blocked }
        let owner = cookie.hasSuffix("a")
        let role:Value = owner ? "owner" : "member"
        let uid:Value = owner ? "a" : "b"
        func ok(_ result:Fields) throws -> Reply { Reply(status:200,data:try JSONEncoder().encode(result)) }
        func task(_ name:String) -> Value {
            .object(["id":.s(taskID),"kind":"collection","collectionCategory":"task","title":.s(name)])
        }
        if request.httpMethod != "GET" {
            guard owner, key == .entries, request.httpMethod == "POST", writes == 0,
                  let body = request.httpBody, try JSONDecoder().decode(Fields.self,from:body)["title"]?.text == marker
            else { throw Failure.blocked }
            writes += 1
            title = marker
            return try ok(["entry":task(marker)])
        }
        switch key {
        case .me: return try ok(["user":.object(["id":uid,"email":"fixture@example.invalid"])])
        case .mine:
            return try ok(["couple":.object(["id":"pair","name":.s(marker),"role":role]),
                           "members":.list([.object(["user_id":"a","role":"owner"]),.object(["user_id":"b","role":"member"])])])
        case .entries:
            if title != nil {
                reads += 1
                if reads == 2 { title = marker + "-PWA" }
                if reads == 3 { title = nil }
            }
            return try ok(["entries":.list(title.map { [task($0)] } ?? [])])
        case .preferences: return try ok(["preferences":.list([])])
        case .wishes: return try ok(["items":.list([])])
        case .surprises: return try ok(["plannedItemIds":.list([])])
        case .albums: return try ok(["albums":.list([])])
        case .home: return try ok(["daysTogether":.number(2)])
        case .photos:
            let exposed:Value = .object(["id":"test","isMine":.flag(false),"isFavorite":.flag(false),
                                         "url":"/x","visibility":"private"])
            return try ok(["photos":.list(failPrivate ? [exposed] : [])])
        case .tasks,.shopping: return try ok(["lists":.list([])])
        case .trips: return try ok(["trips":.list([])])
        case .events: return try ok(["events":.list([])])
        case .notices:
            return try ok(["notifications":.list([]),"unreadCount":.number(0),"settings":.object([
                "eventsEnabled":.flag(true),"birthdaysEnabled":.flag(false),"anniversariesEnabled":.flag(false),
                "travelEnabled":.flag(false),"tasksEnabled":.flag(true),"timeZone":"UTC"])])
        case .finance:
            return try ok(["members":.list([]),"expenses":.list([]),"budgets":.list([]),
                           "balances":.list([]),"settlements":.list([])])
        default: throw Failure.invalid
        }
    }
}

final class AcceptanceSequenceTests: XCTestCase {
    func testReadChecklistSingleTaskAndPrivacyStop() async throws {
        for stop in [true,false] {
            let run = UUID()
            let script = PairScript(run:run,failPrivate:stop)
            func make(_ role:String) async -> Repository {
                let vault = MemoryVault()
                await vault.write(Credentials(value:String(repeating:role,count:64),expires:Date().addingTimeInterval(60)))
                let client = Client(environment:.mock,transport:script,vault:vault)
                return Repository(client:client,cache:OfflineCache())
            }
            let a = await make("a")
            let b = await make("b")
            let suite = StageChecks(a:a,b:b,marker:"T53-" + run.uuidString.lowercased().prefix(8),record:{ _ in })
            var prompts = 0
            do {
                try await suite.inspect()
                try await suite.exchange { _ in prompts += 1 }
                XCTAssertFalse(stop)
            } catch AcceptanceStop.privacy { XCTAssertTrue(stop) }
            let writes = await script.writes
            XCTAssertEqual(writes,stop ? 0 : 1)
            XCTAssertEqual(prompts,stop ? 0 : 3)
        }
    }
}

final class DecodeTests: XCTestCase {
    func testCancelledRasterNeverReachesView() async throws {
        for early in [true,false] {
            let job = Task {
                if early { withUnsafeCurrentTask { $0?.cancel() } }
                var invoked = false
                do {
                    _ = try ImageDecode.checked {
                        invoked = true
                        withUnsafeCurrentTask { $0?.cancel() }
                        return Data(repeating:1,count:1024)
                    }
                    XCTFail("Cancelled result")
                } catch is CancellationError {
                    XCTAssertEqual(invoked,!early)
                }
            }
            try await job.value
        }
    }

    #if canImport(ImageIO)
    func testLargeRasterRespectsDecodeLimit() async throws {
        let context = try XCTUnwrap(CGContext(data:nil,width:4032,height:3024,bitsPerComponent:8,
            bytesPerRow:0,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue))
        context.setFillColor(red:0.1,green:0.5,blue:0.2,alpha:1)
        context.fill(CGRect(x:0,y:0,width:4032,height:3024))
        let data = NSMutableData()
        let target = try XCTUnwrap(CGImageDestinationCreateWithData(data as CFMutableData,"public.jpeg" as CFString,1,nil))
        CGImageDestinationAddImage(target,try XCTUnwrap(context.makeImage()),nil)
        XCTAssertTrue(CGImageDestinationFinalize(target))
        let thumbnail = try await ImageDecode.raster(data as Data,limit:540)
        XCTAssertEqual(thumbnail.width,540)
        XCTAssertEqual(thumbnail.height,405)
    }
    #endif
}

private actor BetaRecorder: Transport {
    private(set) var requests = [URLRequest]()
    private var replies: [Reply]
    init(_ replies: [Reply]) { self.replies = replies }
    func cancel() {}
    func execute(_ request: URLRequest) throws -> Reply {
        requests.append(request)
        guard !replies.isEmpty else { throw Failure.invalid }
        return replies.removeFirst()
    }
}

final class BetaLaunchTests: XCTestCase {
    private let origin = ServiceEnvironment.staging.origin
    private let cookie = String(repeating: "d", count: 64)
    private let invitation = String(repeating: "e", count: 64)
    private let bucket = "https://s3.twcstorage.ru/two-test-integration/"
    private var signed: String {
        bucket + "photos/sample?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=" + String(repeating: "a", count: 64)
    }

    @MainActor func testColdLaunchRegistrationBrowserReturnAndLogin() async throws {
        guard case .device = StageLaunch.start([:]) else { return XCTFail() }
        let ack = Data(#"{"success":true}"#.utf8)
        let driver = BetaRecorder([
            Reply(status: 202, data: ack),
            Reply(status: 200, data: ack,
                  cookie: "two_session=" + cookie + "; Path=/; Expires=Wed, 01 Jan 2031 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax"),
            Reply(status: 200, data: Data(#"{"user":{"id":"a","email":"a@example.invalid"}}"#.utf8)),
            Reply(status: 200, data: Data(#"{"couple":null,"members":[]}"#.utf8))
        ])
        let vault = MemoryVault()
        let client = Client(environment: .staging, transport: BetaTransport(transport: driver), vault: vault)
        let store = Store(repository: Repository(client: client, cache: OfflineCache()))
        store.receive(.join(invitation))
        await store.restore()
        XCTAssertEqual(store.access, .signedOut)
        let cold = await driver.requests
        XCTAssertTrue(cold.isEmpty)
        try await client.registerBeta(email: "a@example.invalid", password: "example", displayName: " A ")
        await store.background()
        await store.restore()
        XCTAssertEqual(store.access, .signedOut)
        let afterMail = await driver.requests
        XCTAssertEqual(afterMail.map { $0.url?.path }, ["/api/auth/register"])
        XCTAssertNil(afterMail.first?.url?.query)
        let payload = try JSONDecoder().decode(Fields.self, from: XCTUnwrap(afterMail.first?.httpBody))
        XCTAssertEqual(payload["displayName"], "A")
        XCTAssertEqual(payload["next"], "/setup")
        try await store.signIn(email: "a@example.invalid", password: "example")
        XCTAssertEqual(store.pendingInvite, invitation)
        XCTAssertEqual(store.access, .setup)
        let calls = await driver.requests
        XCTAssertEqual(calls.map { $0.url?.path }, ["/api/auth/register", "/api/auth/login", "/api/auth/me", "/api/couples/mine"])
        XCTAssertEqual(calls.map(\.httpMethod), ["POST", "POST", "GET", "GET"])
        XCTAssertEqual(calls.map { $0.value(forHTTPHeaderField: "Cookie") },
                       [nil, nil, "two_session=" + cookie, "two_session=" + cookie])
        for call in calls {
            XCTAssertEqual(call.value(forHTTPHeaderField: "X-TWO-Beta"), "1")
            XCTAssertNil(call.value(forHTTPHeaderField: "Authorization"))
            XCTAssertEqual(call.value(forHTTPHeaderField: "Origin"), origin)
        }
    }

    @MainActor func testBetaMailAndUnverifiedLoginDoNotCreateASession() async throws {
        let ack = Data(#"{"success":true}"#.utf8)
        let driver = BetaRecorder([
            Reply(status: 409, data: Data()),
            Reply(status: 503, data: Data()),
            Reply(status: 403, data: Data(#"{"emailVerificationRequired":true}"#.utf8)),
            Reply(status: 200, data: ack),
            Reply(status: 200, data: ack)
        ])
        let vault = MemoryVault()
        let client = Client(environment: .staging, transport: BetaTransport(transport: driver), vault: vault)
        let store = Store(repository: Repository(client: client, cache: OfflineCache()))
        await store.restore()
        for hint in ["места", "временно"] {
            do {
                try await client.registerBeta(email: "a@example.invalid", password: "example", displayName: "A")
                XCTFail()
            } catch Failure.input(let message) { XCTAssertTrue(message.contains(hint)) }
        }
        do { try await store.signIn(email: "a@example.invalid", password: "example"); XCTFail() }
        catch Failure.verification {}
        for resource in [Resource.resend, .forgot] {
            _ = try await client.write(resource, body: ["email": "a@example.invalid", "next": "/setup"], as: Acknowledged.self)
        }
        let session = await vault.read()
        let calls = await driver.requests
        XCTAssertNil(session)
        XCTAssertEqual(store.access, .signedOut)
        XCTAssertEqual(calls.map { $0.url?.path }, ["/api/auth/register", "/api/auth/register", "/api/auth/login",
                                                   "/api/auth/resend-verification", "/api/auth/forgot-password"])
        XCTAssertTrue(calls.allSatisfy {
            $0.httpMethod == "POST" && $0.value(forHTTPHeaderField: "X-TWO-Beta") == "1"
                && $0.value(forHTTPHeaderField: "Cookie") == nil && $0.value(forHTTPHeaderField: "Authorization") == nil
        })
    }

    func testBetaDoesNotExposeCredentialsOrAcceptRedirects() async throws {
        let driver = BetaRecorder([
            Reply(status: 200, data: Data()),
            Reply(status: 302, data: Data(), location: origin + "/api/auth/login"),
            Reply(status: 307, data: Data(), location: signed),
            Reply(status: 401, data: Data(), basic: true)
        ])
        let beta = BetaTransport(transport: driver)
        var api = try Client.request(origin: .staging, path: Resource.login.path, query: [:],
                                     method: .post, body: Data(), type: nil, credentials: nil)
        api.setValue("fixture", forHTTPHeaderField: "Authorization")
        api.setValue("fixture", forHTTPHeaderField: "Proxy-Authorization")
        api.setValue("0", forHTTPHeaderField: "X-TWO-Beta")
        _ = try await beta.execute(api)
        for _ in 0..<2 {
            do { _ = try await beta.execute(api); XCTFail() } catch Failure.blocked {}
        }
        do { _ = try await beta.execute(api); XCTFail() } catch Failure.unavailable {}
        for address in ["https://only-two.ru/api/auth/login", "https://stage.only-two.ru:443/api/auth/login",
                        "http://stage.only-two.ru/api/auth/login", "https://a@stage.only-two.ru/api/auth/login",
                        origin + "/api/%2e%2e/internal", origin + "/api/auth/login#x", origin + "/space",
                        origin + "/api/auth/check-email", origin + "/api/internal/test",
                        origin + "/api/couples/leave", origin + "/api/auth/delete-account", signed] {
            var bad = api
            bad.url = try XCTUnwrap(URL(string: address))
            do { _ = try await beta.execute(bad); XCTFail() } catch Failure.blocked {}
        }
        api.setValue(ServiceEnvironment.production.origin, forHTTPHeaderField: "Origin")
        do { _ = try await beta.execute(api); XCTFail() } catch Failure.blocked {}
        let calls = await driver.requests
        XCTAssertEqual(calls.count, 4)
        for call in calls {
            XCTAssertEqual(call.url?.host, "stage.only-two.ru")
            XCTAssertNil(call.value(forHTTPHeaderField: "Authorization"))
            XCTAssertNil(call.value(forHTTPHeaderField: "Proxy-Authorization"))
            XCTAssertEqual(call.value(forHTTPHeaderField: "X-TWO-Beta"), "1")
        }
    }

    func testBetaFilesOnlyUseSignedTestBucketWithoutAPIHeaders() async throws {
        let driver = BetaRecorder([
            Reply(status: 302, data: Data(), location: signed),
            Reply(status: 200, data: Data([1]), type: "image/png"),
            Reply(status: 204, data: Data()),
            Reply(status: 302, data: Data(), location: signed)
        ])
        let beta = BetaTransport(transport: driver)
        let vault = MemoryVault()
        await vault.write(Credentials(value: cookie, expires: Date().addingTimeInterval(3600)))
        let client = Client(environment: .staging, transport: beta, vault: vault)
        _ = try await client.media("/api/profile/avatar")
        for bad in [bucket + "photos/unsigned", signed.replacingOccurrences(of: "two-test-integration", with: "other")] {
            let request = URLRequest(url: try XCTUnwrap(URL(string: bad)))
            do { _ = try await beta.file(request, fields: [:]); XCTFail() } catch Failure.blocked {}
        }
        var upload = URLRequest(url: try XCTUnwrap(URL(string: bucket)))
        upload.httpMethod = "POST"
        upload.httpBody = Data([1])
        upload.setValue("multipart/form-data; boundary=example", forHTTPHeaderField: "Content-Type")
        upload.setValue("fixture", forHTTPHeaderField: "Authorization")
        upload.setValue("fixture", forHTTPHeaderField: "Cookie")
        upload.setValue("1", forHTTPHeaderField: "X-TWO-Beta")
        let fields = ["X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Signature": String(repeating: "f", count: 64),
                      "bucket": "two-test-integration", "Policy": "example", "key": "photos/sample"]
        do { _ = try await beta.file(upload, fields: [:]); XCTFail() } catch Failure.blocked {}
        _ = try await beta.file(upload, fields: fields)
        do { _ = try await beta.file(upload, fields: fields); XCTFail() } catch Failure.blocked {}
        let calls = await driver.requests
        XCTAssertEqual(calls.map(\.httpMethod), ["GET", "GET", "POST", "POST"])
        for request in calls.dropFirst() {
            XCTAssertEqual(request.url?.host, "s3.twcstorage.ru")
            for name in ["Origin", "Authorization", "Cookie", "X-TWO-Beta", "X-Two-Time-Zone", "X-Two-Account"] {
                XCTAssertNil(request.value(forHTTPHeaderField: name))
            }
        }
    }

    func testBetaInvitationAcceptsOnlyPartnerCodeOrStageLink() throws {
        XCTAssertEqual(try Incoming.betaInvitation(" abcdef123456 "), ["code": "ABCDEF123456"])
        XCTAssertEqual(try Incoming.betaInvitation(origin + "/join/" + invitation), ["token": .s(invitation)])
        for bad in ["", "ABCDEF12345Z", invitation, ServiceEnvironment.production.origin + "/join/" + invitation,
                    origin + "/join/" + invitation + "?x=y", origin + "/auth/verify-email?token=" + invitation,
                    "two-staging://space?token=" + invitation] {
            XCTAssertThrowsError(try Incoming.betaInvitation(bad))
        }
    }
}
