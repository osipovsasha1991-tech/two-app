import XCTest
@testable import TWOData

final class ContactTests: XCTestCase {
    func testMeetingTimeAndCalendarIsolation() throws {
        let minute = "2027-01-03T18:34:00.000Z"
        let date = try XCTUnwrap(Dates.parse(minute))
        XCTAssertEqual(CircleRoom.time(date.addingTimeInterval(59)), minute)
        for answer in ["waiting","no","maybe","yes"] {
            let room = CircleRoom(id:"1",title:"Праздник",organizer:"Катя",seat:"2",answer:answer,
                place:"",kind:.event,version:1,dates:[minute],votes:[],additions:false,future:false,
                chatting:false,owner:false,unread:false)
            XCTAssertEqual(room.occurs(on:date), answer == "yes")
            XCTAssertFalse(room.occurs(on:date.addingTimeInterval(86400)))
        }
    }

    func testInvitationDoesNotJoinOrCrossHosts() throws {
        let key = String(repeating:"a",count:64)
        let origin = ServiceEnvironment.production.origin
        let url = try XCTUnwrap(URL(string:origin + "/space#friend=" + key))
        XCTAssertEqual(Incoming.parse(url,environment:.production), .friend(key))
        XCTAssertEqual(try ContactCommand.input(url.absoluteString,environment:.production),key)
        XCTAssertEqual(try ContactCommand.input(" @friend ",environment:.production),"@friend")
        XCTAssertNil(Incoming.parse(url,environment:.staging))
        for invalid in [origin+"/join/"+key, origin+"/space?next=a#friend="+key,
                        origin+"/space#friend="+key+"a", "https://example.invalid/space#friend="+key] {
            XCTAssertThrowsError(try ContactCommand.input(invalid,environment:.production))
        }
    }

    func testOnlyReciprocalVisibleLinksGroupExistingContacts() throws {
        let json = """
        {"account":"a","hasLink":false,"canPair":false,"contacts":[
          {"id":"b","kind":"friend","name":"Лена","avatar":"🌿","partnerId":"c"},
          {"id":"c","kind":"friend","name":"Дима","avatar":"🌿","partnerId":"b"},
          {"id":"d","kind":"friend","name":"Анна","avatar":"🌿","partnerId":"unknown"},
          {"id":"e","kind":"incoming","name":"Пётр","avatar":"🌿"}
        ],"blocked":[]}
        """
        let book = try JSONDecoder().decode(ContactBook.self,from:Data(json.utf8))
        XCTAssertEqual(book.friends.map { $0.map(\.id) },[["b","c"],["d"]])
    }
}
