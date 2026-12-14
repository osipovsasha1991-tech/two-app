import XCTest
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
