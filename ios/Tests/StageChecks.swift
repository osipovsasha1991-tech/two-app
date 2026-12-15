// Reused by the offline XCTest suite and a separately compiled operator tool.
// This file has no networking primitive and is not part of any application target.
import Foundation
#if !TWO_ACCEPTANCE
@testable import TWOData
#endif

enum AcceptanceStop: String, Error {
    case environment, identity, privacy, finance, incomplete, contract, conflict, interrupted, cleanup
}

struct StageChecks {
    let a: Repository
    let b: Repository
    let run: UUID
    var marker: String { "TWO-" + run.uuidString.lowercased() }
    // Property names, user input, payloads, identifiers and error descriptions
    // must never become output fields.
    let record: (String) -> Void

    func pair() async throws -> (String,String) {
        guard a !== b, a.client !== b.client, a.cache !== b.cache else { throw AcceptanceStop.identity }
        let first = try await a.attach().value
        let second = try await b.attach().value
        let left = try await a.client.session()
        let right = try await b.client.session()
        let ids = Set([first.user.id,second.user.id])
        guard left != nil, right != nil, left?.value != right?.value, ids.count == 2,
              let space = first.membership.couple, space.name == marker,
              second.membership.couple?.id == space.id, second.membership.couple?.name == marker,
              first.membership.owner, !second.membership.owner,
              [first,second].allSatisfy({ $0.membership.members.count == 2 && Set($0.membership.members.map(\.id)) == ids })
        else { throw AcceptanceStop.identity }
        return (first.user.id,second.user.id)
    }

    static func visible(_ prefs: PreferencesReply, _ wishes: Wishlist, _ planned: Surprises) throws {
        guard prefs.preferences.allSatisfy({ $0.isMine || $0.visibility == "partner" }),
              wishes.items.allSatisfy({ $0.isMine || $0.visibility == "partner" }),
              Set(wishes.items.filter(\.isMine).map(\.id)).isDisjoint(with: planned.plannedItemIds)
        else { throw AcceptanceStop.privacy }
    }

    static func validate(_ photos: PhotoPage, seen: inout Set<String>) throws {
        for photo in photos.photos {
            guard photo.visibility == "shared" || (photo.visibility == "private" && photo.isMine)
            else { throw AcceptanceStop.privacy }
            guard seen.insert(photo.id).inserted else { throw AcceptanceStop.contract }
        }
    }

    func pages(_ repo: Repository, album: String? = nil) async throws -> [Photo] {
        var query = [String:String]()
        query["albumId"] = album
        var seen = Set<String>(), cursors = Set<String>(), result = [Photo]()
        for _ in 0..<3 {
            let page: PhotoPage = try await repo.get(.photos, query:query)
            try Self.validate(page,seen:&seen)
            result += page.photos
            guard let next = page.nextCursor else { return result }
            guard !next.isEmpty, !page.photos.isEmpty, cursors.insert(next).inserted else { throw AcceptanceStop.contract }
            query["cursor"] = next
        }
        throw AcceptanceStop.incomplete
    }

    // Only API reads, never follow a signed link. 200 and 302 both expose data.
    func expectDenied(_ id: String, by partner: Repository) async throws {
        guard UUID(uuidString:id) != nil else { throw AcceptanceStop.contract }
        for variant in ["full","thumbnail"] {
            do {
                _ = try await partner.client.raw(Resource.photos.path + "/" + id, query:["variant":variant])
                throw AcceptanceStop.privacy
            } catch Failure.missing { continue }
            catch Failure.blocked { continue }
        }
    }

    static func decimal(_ raw: Value) throws -> Decimal {
        guard case .s(let text) = raw,
              text.range(of: #"^-?\d{1,18}(\.\d{1,4})?$"#,options:.regularExpression) != nil,
              let n = Decimal(string:text,locale:Locale(identifier:"en_US_POSIX"))
        else { throw AcceptanceStop.finance }
        return n
    }

    // Independent check in exact decimal units. No period or trip filtering here.
    static func balances(_ ledger: Ledger, users: Set<String>) throws -> [String:[String:Decimal]] {
        guard ledger.expenses.count < 200 else { throw AcceptanceStop.incomplete }
        var expected = [String:[String:Decimal]](), actual = [String:[String:Decimal]]()
        func add(_ currency:String,_ id:String,_ value:Decimal) throws {
            guard users.contains(id), !currency.isEmpty else { throw AcceptanceStop.finance }
            expected[currency,default:[:]][id,default:0] += value
        }
        for expense in ledger.expenses {
            guard let payer = expense.paidBy, let splits = expense.splits else { throw AcceptanceStop.finance }
            let amount = try decimal(expense.amount)
            try add(expense.currency,payer,amount)
            var remaining = amount
            for split in splits {
                guard let id = split["userId"]?.text, let raw = split["amount"] else { throw AcceptanceStop.finance }
                let share = try decimal(raw)
                guard share >= 0 else { throw AcceptanceStop.finance }
                try add(expense.currency,id,-share)
                remaining -= share
            }
            guard remaining == 0, amount > 0 else { throw AcceptanceStop.finance }
        }
        for settlement in ledger.settlements {
            let amount = try decimal(settlement.amount)
            guard amount > 0, settlement.fromUserId != settlement.toUserId else { throw AcceptanceStop.finance }
            try add(settlement.currency,settlement.fromUserId,amount)
            try add(settlement.currency,settlement.toUserId,-amount)
        }
        for row in ledger.balances {
            guard actual[row.currency]?[row.userId] == nil else { throw AcceptanceStop.finance }
            actual[row.currency,default:[:]][row.userId] = try decimal(row.amount)
        }
        guard actual == expected else { throw AcceptanceStop.finance }
        return actual
    }

    func inspect() async throws {
        let (owner,member) = try await pair()
        record("A02 A03 B01 pair-and-sessions")
        var ledgers = [[String:[String:Decimal]]]()
        for (repo,other) in [(a,b),(b,a)] {
            let prefs: PreferencesReply = try await repo.get(.preferences)
            let wishes: Wishlist = try await repo.get(.wishes)
            let surprises: Surprises = try await repo.get(.surprises)
            try Self.visible(prefs,wishes,surprises)
            let personal = Set(wishes.items.filter { $0.visibility == "private" }.map(\.id))
            let partnerWishes: Wishlist = try await other.get(.wishes)
            let partnerPrefs: PreferencesReply = try await other.get(.preferences)
            let hidden = Set(prefs.preferences.filter { $0.visibility == "private" }.map(\.id))
            guard personal.isDisjoint(with:partnerWishes.items.map(\.id)),
                  hidden.isDisjoint(with:partnerPrefs.preferences.map(\.id)) else { throw AcceptanceStop.privacy }
            record("P01 visibility-and-surprises")
            let albums: AlbumList = try await repo.get(.albums)
            let partnerAlbums: AlbumList = try await other.get(.albums)
            let privateAlbums = Set(albums.albums.filter { $0.visibility == "private" }.map(\.id))
            guard privateAlbums.isDisjoint(with:partnerAlbums.albums.map(\.id)),
                  albums.albums.allSatisfy({ $0.visibility == "shared" || ($0.visibility == "private" && $0.isMine) })
            else { throw AcceptanceStop.privacy }
            let photos = try await pages(repo)
            let privateIDs = Set(photos.filter { $0.visibility == "private" }.map(\.id))
            let partnerPhotos = try await pages(other)
            let summary = try await other.home()
            let moments = (summary.value.onThisDay ?? []) + (summary.value.recentMemories ?? [])
            guard summary.saved == nil, (summary.value.errors ?? []).isEmpty else { throw AcceptanceStop.incomplete }
            guard privateIDs.isDisjoint(with:partnerPhotos.map(\.id)), privateIDs.isDisjoint(with:moments.map(\.id)),
                  personal.isDisjoint(with:(summary.value.partnerWishlist ?? []).map(\.id))
            else { throw AcceptanceStop.privacy }
            if privateIDs.isEmpty { record("P02 no-private-fixture") }
            for photo in privateIDs { try await expectDenied(photo,by:other) }
            record("P02 visible-lists-and-summary")
            if let album = albums.albums.first(where: { $0.title == marker && $0.visibility == "shared" }) {
                let left = try await pages(repo,album:album.id)
                let right = try await pages(other,album:album.id)
                guard !left.isEmpty, left.map(\.id) == right.map(\.id),
                      left.allSatisfy({ $0.visibility == "shared" }),
                      album.photoCount?.text == String(left.count) else { throw AcceptanceStop.contract }
                record("P03 shared-album-order")
            } else { record("P03 no-named-album") }
            for module in [Module.task,.goal,.habit,.media,.shopping] {
                var query = ["kind":module.kind]
                if module.kind == "collection" { query["category"] = module.category }
                let list: EntryList = try await repo.get(.entries,query:query)
                guard list.entries.count < 200, Set(list.entries.map(\.id)).count == list.entries.count else {
                    throw AcceptanceStop.incomplete
                }
            }
            _ = try await repo.get(.shopping,as:NamedLists.self)
            _ = try await repo.get(.tasks,as:NamedLists.self)
            let inbox: InboxReply = try await repo.get(.notices)
            guard inbox.unreadCount >= inbox.notifications.filter({ $0.read_at == nil }).count else {
                throw AcceptanceStop.contract
            }
            record("S01 S02 S03 read-models")
            let events: EventList = try await repo.get(.events,query:["from":"2026-03-01T00:00:00.000Z","to":"2026-04-01T00:00:00.000Z"])
            let series = events.events.filter { $0.title == marker }
            if !series.isEmpty {
                let dates = Set(series.compactMap { Dates.parse($0.occurrenceStart) })
                guard let first = Dates.parse("2026-03-01T14:00:00.000Z"), let third = Dates.parse("2026-03-15T13:00:00.000Z"),
                      dates.contains(first), dates.contains(third) else { throw AcceptanceStop.contract }
                record("C01 DST-boundaries")
            } else { record("C01 no-named-series") }
            guard Set(events.events.map(\.key)).count == events.events.count else { throw AcceptanceStop.contract }
            record("C02 distinct-occurrences")
            _ = try await repo.get(.trips,as:TripsList.self)
            record("T01 trip-list")
            let ledger: Ledger = try await repo.get(.finance,query:["period":"all"])
            let computed = try Self.balances(ledger,users:[owner,member])
            ledgers.append(computed)
            record(ledger.expenses.isEmpty ? "F01 no-expenses" : "F01 shares-and-balances")
            record(ledger.settlements.isEmpty ? "F02 no-settlements" : "F02 ledger-recomputed")
        }
        guard ledgers.first == ledgers.last else { throw AcceptanceStop.finance }
    }

    private func tasks(_ repo: Repository) async throws -> [Entry] {
        let result: EntryList = try await repo.get(.entries,query:["kind":"collection","category":"task"])
        guard result.entries.count < 200 else { throw AcceptanceStop.incomplete }
        return result.entries
    }

    // The operator performs the browser half on a real PWA in a separate session.
    // Never replay an ambiguous POST. The only possible automatic object write is creation.
    func exchange(confirm: (String) throws -> Void) async throws {
        _ = try await pair()
        let original = try await tasks(a)
        let updated = marker + "-PWA"
        guard !original.contains(where:{ $0.title.hasPrefix(marker) }) else { throw AcceptanceStop.conflict }
        try confirm("S01 create one task")
        let fields: Fields = ["kind":"collection","collectionCategory":"task","title":.s(marker),
                              "details":.object(["status":"open"])]
        struct Created: Decodable { let entry: Entry }
        let created: Created = try await a.client.write(.entries,body:fields,as:Created.self)
        let id = created.entry.id
        guard created.entry.title == marker, UUID(uuidString:id) != nil else { throw AcceptanceStop.contract }
        guard try await tasks(b).contains(where:{ $0.id == id && $0.title == marker }) else { throw AcceptanceStop.conflict }
        record("S01 second-GET")
        try confirm("S01 B in PWA: append -PWA to the task title and refresh")
        _ = try await pair()
        guard try await tasks(a).contains(where:{ $0.id == id && $0.title == updated }) else { throw AcceptanceStop.conflict }
        record("S01 observed-PWA-edit")
        try confirm("S01 B in PWA: remove only this task and refresh")
        for client in [a,b] {
            guard try await tasks(client).contains(where:{ $0.id == id }) == false else { throw AcceptanceStop.conflict }
        }
        record("S01 observed-PWA-removal")
    }
}
