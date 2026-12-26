import SwiftUI
import EventKit
import CryptoKit
import BackgroundTasks

private func fingerprint(_ parts: String...) -> String {
    SHA256.hash(data: (try? JSONEncoder().encode(parts)) ?? Data()).map { String(format:"%02x",$0) }.joined()
}

private struct ImportedDate: Codable {
    let id, source: String
    var version, content, day: String
    let mode: CalendarConnection.Visibility
}

private struct Mirror: Codable {
    let group, content, remote, day: String
    var inclusiveEnd: Bool? = nil
}

private struct CalendarState: Codable {
    var config = CalendarConnection()
    var imported = [String:ImportedDate]()
    var mirrors = [String:Mirror]()
    var completed: Date?
}

private extension AppleInput {
    var content: String { fingerprint(title,start,end,location ?? "",String(allDay)) }
}
private extension SharedDate {
    var content: String { fingerprint(title,start,end,location ?? "",String(allDay)) }
}

@MainActor @Observable
final class AppleCalendar {
    static let shared = AppleCalendar()
    static let taskID = (Bundle.main.bundleIdentifier ?? "two") + ".calendar"
    private let events = EKEventStore()
    private var state = CalendarState()
    private var owner = ""
    private var marker: String { "https://only-two.ru/space?tab=calendar#two-" + domain + "-" }
    private var domain = ""
    private(set) var running = false
    private(set) var status = ""
    private(set) var issues = [Issue]()
    private var resolution: (String, Choice)?
    var config: CalendarConnection { state.config }
    var completed: Date? { state.completed }
    var authorized: Bool { EKEventStore.authorizationStatus(for:.event) == .fullAccess }

    enum Choice { case two, apple }
    struct Issue: Identifiable {
        let id, title, two, apple: String
    }

    var calendars: [EKCalendar] {
        authorized ? events.calendars(for:.event).sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending } : []
    }
    func writableKind(_ calendar: EKCalendar) -> CalendarConnection.DestinationKind? {
        guard calendar.allowsContentModifications, !calendar.isSubscribed else { return nil }
        switch calendar.type {
        case .local: return .local
        case .calDAV: return .calDAV
        default: return nil
        }
    }
    func request() async {
        do {
            if try await events.requestFullAccessToEvents() { status = ""; return }
        } catch { }
        status = "Разрешите полный доступ к календарям в настройках iPhone."
    }

    private func storage() throws -> URL {
        var folder = URL.applicationSupportDirectory.appendingPathComponent("CalendarLinks", isDirectory:true)
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try folder.setResourceValues(flags)
        return folder.appendingPathComponent(owner + ".json")
    }
    private func save() throws {
        guard !owner.isEmpty else { throw Failure.unavailable }
        try JSONEncoder().encode(state).write(to:try storage(),options:[.atomic,.completeFileProtection])
    }
    @discardableResult
    func load(_ store: Store) -> Bool {
        guard !running, store.access == .ready, let scope=store.workspace?.scope, store.environment != .mock else { return false }
        let name=fingerprint(store.environment.rawValue,scope.user,scope.pair ?? "",(scope.participants ?? []).joined(separator:":"))
        if owner == name { return true }
        owner=name
        domain=store.environment.rawValue
        issues=[]; status=""; state=CalendarState()
        do {
            let path=try storage()
            if FileManager.default.fileExists(atPath:path.path) {
                state=try JSONDecoder().decode(CalendarState.self,from:Data(contentsOf:path))
            }
            return true
        } catch {
            owner=""; status="Разблокируйте устройство и повторите попытку."
            return false
        }
    }

    func forgetAccount() {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier:Self.taskID)
        state=CalendarState()
        if !owner.isEmpty { try? save() }
        owner=""; issues=[]; status=""; resolution=nil
    }

    private func isSource(_ row:EKEvent) -> Bool {
        guard row.status != .canceled, row.startDate != nil, row.endDate != nil,
              row.calendarItemExternalIdentifier?.contains("@only-two.ru") != true else { return false }
        return row.url?.absoluteString.hasPrefix("https://only-two.ru/space?tab=calendar#two-") != true
    }

    struct Candidate: Identifiable {
        let id, title, source: String
        let date: Date
        let linked: Bool
    }

    struct Preview: Identifiable {
        let id = UUID()
        var choices = [Candidate]()
        var excluded = 0
        var linked: Int { choices.filter(\.linked).count }
    }

    private func selectedCalendars(_ sources:Set<String>) throws -> [EKCalendar] {
        guard authorized else { throw Failure.input("Разрешите полный доступ к календарям в настройках iPhone.") }
        let selected=calendars.filter { sources.contains($0.calendarIdentifier) }
        guard !selected.isEmpty, selected.count == sources.count else {
            throw Failure.input("Выбранный календарь недоступен. Обновите выбор календарей и повторите попытку.")
        }
        return selected
    }

    func preview(_ sources:Set<String>) -> Preview? {
        let selected: [EKCalendar]
        do { selected = try selectedCalendars(sources) }
        catch { status = CalendarSyncFeedback.message(error); return nil }
        var result = Preview()
        let query=events.predicateForEvents(withStart:Date(timeIntervalSinceNow:-30*86400),
                                             end:Date(timeIntervalSinceNow:366*86400),calendars:selected)
        var seen=Set<String>()
        for event in events.events(matching:query) {
            guard isSource(event) else { result.excluded += 1; continue }
            let uid=localID(event)
            guard seen.insert(uid).inserted else { continue }
            result.choices.append(Candidate(id:uid,title:event.title ?? "Событие",source:event.calendar.title,
                                            date:event.startDate,linked:state.imported[uid] != nil))
        }
        result.choices.sort { $0.date < $1.date }
        return result
    }

    func importOnce(_ store:Store, selection:Set<String>, value:CalendarConnection) async {
        guard load(store),authorized,let scope=store.workspace?.scope,!store.offline,
              !selection.isEmpty,selection.count<=200 else { return }
        let session=store.sessionID
        running=true
        defer { running=false }
        do {
            var settings=value
            settings.direction = .fromApple
            let inputs=try await readSources(store,scope:scope,from:Date(timeIntervalSinceNow:-30*86400),
                to:Date(timeIntervalSinceNow:366*86400),once:selection,settings:settings) {
                try Task.checkCancellation()
                guard store.sessionID == session, store.workspace?.scope == scope, self.authorized else { throw CancellationError() }
            }
            if inputs { store.revision += 1 }
            status=inputs ? "Выбранные события добавлены." : "Новых событий нет."
        } catch { status=CalendarSyncFeedback.message(error) }
    }

    func apply(_ value: CalendarConnection, store: Store) async {
        guard load(store), !value.enabled || (authorized && value.canStart) else { return }
        let old=state
        if state.config.destination != value.destination || state.config.usesLocalCalendar != value.usesLocalCalendar {
            state.mirrors.removeAll()
        }
        state.config=value
        if !value.enabled { state=CalendarState(); issues=[] }
        do { try save() } catch { state=old; status="Настройки не сохранены."; return }
        if value.enabled {
            schedule()
            await sync(store)
        } else {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier:Self.taskID)
            status="Связь отключена. События в обоих календарях сохранены."
        }
    }

    func schedule() {
        guard config.enabled else { return }
        let request=BGAppRefreshTaskRequest(identifier:Self.taskID)
        request.earliestBeginDate=Date(timeIntervalSinceNow:3600)
        try? BGTaskScheduler.shared.submit(request)
    }

    func background(_ store: Store) async {
        guard store.environment != .mock, !store.biometric,
              (try? await store.client.vault.protected()) == false else { return }
        if store.access == .starting { await store.restore() }
        guard store.access == .ready, load(store), config.enabled else { return }
        schedule()
        await sync(store)
    }

    private func destination() throws -> EKCalendar {
        guard authorized, config.exports, !config.destination.isEmpty,
              let target=events.calendar(withIdentifier:config.destination),
              config.canWrite(calendar:target.calendarIdentifier,kind:writableKind(target))
        else { throw Failure.unavailable }
        return target
    }

    private func input(_ event: EKEvent, uid: String) -> AppleInput {
        let allDay=event.isAllDay
        func instant(_ date: Date) -> String {
            allDay ? Dates.day(date)+"T00:00:00.000Z" : Dates.instant(date)
        }
        func limited(_ text:String, _ count:Int) -> String {
            var result=""
            for letter in text {
                guard result.utf16.count + String(letter).utf16.count <= count else { break }
                result.append(letter)
            }
            return result
        }
        let end = allDay ? AppleInput.allDayEnd(start:event.startDate, end:event.endDate) :
            (event.endDate > event.startDate ? event.endDate! : event.startDate.addingTimeInterval(3600))
        let title=event.title?.trimmingCharacters(in:.whitespacesAndNewlines) ?? ""
        return AppleInput(uid:uid,title:title.isEmpty ? "Событие" : limited(title,180),
                          start:instant(event.startDate),end:instant(end),
                          timeZone:allDay ? "UTC" : (event.timeZone ?? .current).identifier,
                          allDay:allDay,location:event.location.map { limited($0,240) })
    }

    private func write(_ item: SharedDate, to existing: EKEvent?, original: Bool = false) throws -> EKEvent {
        let target=try destination()
        guard config.accepts(item.kind,calendar:target.calendarIdentifier,kind:writableKind(target)),
              let first=item.first, let last=item.appleEnd, last>first else { throw Failure.unavailable }
        let event=existing ?? EKEvent(eventStore:events)
        if let existing {
            guard existing.calendar.calendarIdentifier == target.calendarIdentifier,
                  !existing.hasRecurrenceRules, !existing.isDetached, !existing.hasAttendees,
                  original || existing.url?.absoluteString == marker+item.key else { throw Failure.unavailable }
        } else {
            event.calendar=target
            event.url=URL(string:marker+item.key)
        }
        event.title=item.title
        event.location=item.location
        event.isAllDay=item.allDay
        event.timeZone=item.allDay ? nil : CalendarSyncFeedback.timeZone(item.timeZone)
        event.startDate=first
        event.endDate=last
        try events.save(event,span:.thisEvent,commit:true)
        return event
    }

    func resolve(_ issue: Issue, choice: Choice, store:Store) async {
        guard !running, issues.contains(where:{ $0.id == issue.id }) else { return }
        resolution=(issue.id,choice)
        await sync(store)
        resolution=nil
    }

    func single(_ store:Store,event:Event) async {
        guard load(store), config.enabled, config.exports, let kind=event.appleKind, config.groups.contains(kind) else {
            store.notice="Выберите календарь для записи и тип события в настройках синхронизации Apple."
            return
        }
        await sync(store,single:event)
        store.notice=status
    }

    func sync(_ store: Store, single: Event? = nil) async {
        guard load(store), !store.offline, config.enabled, config.canStart,
              !config.exports || store.membership.members.count == 2,
              let scope=store.workspace?.scope else { return }
        guard authorized else { status="Нет полного доступа к календарям."; return }
        let session=store.sessionID
        func validate() throws {
            try Task.checkCancellation()
            guard !owner.isEmpty, authorized, store.sessionID == session, store.workspace?.scope == scope, store.access == .ready,
                  !store.offline else { throw CancellationError() }
        }
        running=true
        defer { running=false }
        status="Сверяем даты…"
        if single == nil { issues=[] }
        let now=single?.start ?? Date()
        let from=now.addingTimeInterval(-30*86400), to=now.addingTimeInterval(366*86400)
        do {
            if config.exports { _ = try destination() }
            var changed=false
            if config.imports && single == nil {
                changed=try await readSources(store,scope:scope,from:from,to:to,validate:validate)
                try validate()
            }
            if config.exports {
                let snapshot=try await store.repository.appleSnapshot(scope:scope,start:from,end:to,groups:config.groups)
                try validate()
                let items=snapshot.items.filter { item in
                    guard let single else { return true }
                    return item.id == single.id && item.first == single.start
                }
                if single != nil && items.isEmpty { throw Failure.unavailable }
                let edits=try await mirror(items,store:store,scope:scope,from:from,to:to,
                                           individual:single != nil,validate:validate)
                changed = changed || edits
            }
            try validate()
            if single == nil { state.completed=Date() }
            try save()
            if changed { store.revision += 1 }
            status=issues.isEmpty ? "Календари обновлены." : "Проверьте изменения в настройках Apple · \(issues.count)"
        } catch {
            status=CalendarSyncFeedback.message(error)
        }
    }


    private func localID(_ event:EKEvent) -> String {
        let series = event.hasRecurrenceRules || event.isDetached
        let date = series ? (event.occurrenceDate ?? event.startDate)! : nil
        let anchor = date.map { event.isAllDay ? Dates.day($0) : Dates.instant($0) } ?? ""
        let external = event.calendarItemExternalIdentifier ?? ""
        return fingerprint(external.isEmpty ? event.calendarItemIdentifier : external,anchor)
    }

    private func readSources(_ store:Store,scope:Scope,from:Date,to:Date,once:Set<String>?=nil,settings:CalendarConnection?=nil,validate:() throws -> Void) async throws -> Bool {
        let config=settings ?? self.config
        let sources=try selectedCalendars(config.sources)
        let predicate=events.predicateForEvents(withStart:from,end:to,calendars:sources)
        let rows=events.events(matching:predicate)
        var seen=Set<String>()
        var additions=[(AppleInput,String)]()
        var changed=false
        for row in rows {
            guard isSource(row) else { continue }
            let uid=localID(row)
            guard seen.insert(uid).inserted else { continue }
            if let once, !once.contains(uid) || state.imported[uid] != nil { continue }
            let item=input(row,uid:uid)
            guard var original=state.imported[uid] else {
                additions.append((item,row.calendar.calendarIdentifier))
                continue
            }
            // Never make an existing private import shared when changing defaults.
            guard original.source == row.calendar.calendarIdentifier else { continue }
            let safe=item.visible(as:original.mode)
            guard safe.content != original.content else { continue }
            // Build 14 stored the same date twice for single-day imports. The server
            // already saved the full day. Upgrade this fingerprint without a network edit.
            if safe.allDay, Dates.day(row.endDate) == Dates.day(row.startDate),
               original.content == fingerprint(safe.title,safe.start,safe.start,safe.location ?? "",String(true)) {
                original.content=safe.content
                state.imported[uid]=original
                continue
            }
            try validate()
            do {
                let result=try await store.repository.syncApple(CalendarMutation(scope,mode:original.mode,
                    id:original.id,version:original.version,edit:safe))
                try validate()
                guard let version=result.version else { throw Failure.invalid }
                original.version=version
                original.content=safe.content
                original.day=safe.start
                state.imported[uid]=original
                changed=true
                try save()
            } catch Failure.conflict {
                // Both sides changed. Leave records intact for manual reconciliation.
                if original.mode != .couple || !config.exports || original.source != config.destination {
                    if resolution?.0 == uid {
                        if resolution?.1 == .apple { state.imported[uid]=nil }
                        else { original.content=safe.content; state.imported[uid]=original }
                    } else {
                        issues.append(Issue(id:uid,title:"В TWO запись изменилась · "+safe.title,
                            two:"Оставить как есть",apple:"Сверить заново при следующем импорте"))
                    }
                }
            }
        }
        for start in stride(from:0,to:additions.count,by:100) {
            let group=Array(additions[start..<min(start+100,additions.count)])
            try validate()
            let result=try await store.repository.syncApple(CalendarMutation(scope,mode:config.visibility,items:group.map {$0.0}))
            try validate()
            guard let links=result.links, links.count == group.count else { throw Failure.invalid }
            for ((item,source),link) in zip(group,links) {
                state.imported[item.uid]=ImportedDate(id:link.id,source:source,version:link.version,
                    content:item.visible(as:config.visibility).content,day:item.start,mode:config.visibility)
            }
            changed = changed || (result.added ?? 0)>0
            try save()
        }
        if once != nil { return changed }
        for (uid,link) in state.imported where config.sources.contains(link.source) && !seen.contains(uid) {
            guard let date=Dates.parse(link.day),date>=from,date<to else { continue }
            guard resolution?.0 == uid else {
                issues.append(Issue(id:uid,title:"Нет в Apple · "+Dates.label(link.day,time:true),
                                    two:"Оставить в TWO",apple:"Удалить в TWO"))
                continue
            }
            if resolution?.1 == .apple {
                try validate()
                _ = try await store.repository.syncApple(CalendarMutation(scope,mode:link.mode,id:link.id,version:link.version,edit:nil))
                try validate()
                changed=true
            }
            state.imported[uid]=nil
            try save()
        }
        return changed
    }

    private func mirror(_ items:[SharedDate], store:Store, scope:Scope, from:Date, to:Date,
                        individual:Bool, validate:() throws -> Void) async throws -> Bool {
        let target=try destination()
        let rows=events.events(matching:events.predicateForEvents(withStart:from,end:to,calendars:[target]))
        var copies=[String:EKEvent]()
        var originals=[String:(String,EKEvent)]()
        // A masked import must not return as a second “busy” event. Also keep a
        // missing original absent while its deletion is awaiting a decision.
        let importedHere=Set(state.imported.values.filter { $0.source == config.destination }.map { $0.id })
        for row in rows {
            if let url=row.url?.absoluteString,url.hasPrefix(marker) {
                let key=String(url.dropFirst(marker.count))
                if copies[key] == nil { copies[key]=row }
            } else {
                let uid=localID(row)
                if let link=state.imported[uid], link.source==config.destination, link.mode == .couple {
                    originals[link.id]=(uid,row)
                }
            }
        }
        var changed=false
        let remoteKeys=Set(items.map { $0.key })
        for item in items {
            try validate()
            guard config.accepts(item.kind,calendar:target.calendarIdentifier,kind:writableKind(target)) else { continue }
            if let (uid,original)=originals[item.id], var link=state.imported[uid] {
                guard config.direction == .both, let version=item.version,
                      version != link.version, !original.hasRecurrenceRules, !original.isDetached, !original.hasAttendees else { continue }
                let current=input(original,uid:uid)
                if current.content != item.content {
                    if current.content != link.content && resolution?.0 != uid {
                        issues.append(Issue(id:uid,title:item.title,two:"Взять из TWO",apple:"Взять из Apple"))
                        continue
                    }
                    if resolution?.0 == uid && resolution?.1 == .apple {
                        let result=try await store.repository.syncApple(CalendarMutation(scope,mode:.couple,
                            id:item.id,version:version,edit:current))
                        try validate()
                        guard let next=result.version else { throw Failure.invalid }
                        link.version=next; link.content=current.content; link.day=current.start
                        state.imported[uid]=link; changed=true
                        continue
                    }
                    _ = try write(item,to:original,original:true)
                }
                link.version=version; link.content=item.content; link.day=item.start
                state.imported[uid]=link
                continue
            }
            if importedHere.contains(item.id) { continue }
            let copy=copies[item.key]
            let known=state.mirrors[item.key]
            let apple=copy.map { input($0,uid:item.key) }
            let reversible=config.direction == .both && item.version != nil
            var action=MirrorAction.plan(known:known != nil,appleExists:copy != nil,
                appleChanged:apple?.content != known?.content,twoChanged:item.content != known?.remote,
                reversible:reversible,matches:apple?.content == item.content)
            // Repair our own pre-17 copies once. Preserve edits to either side.
            if item.allDay, let known, known.inclusiveEnd != true, let apple,
               known.remote == item.content, apple.allDay, apple.start == item.start,
               apple.title == item.title, apple.location == item.location, let last=item.last,
               let next=Dates.calendar().date(byAdding:.day,value:1,to:last) {
                if apple.content == item.content || (apple.content == known.content &&
                    apple.end == Dates.day(next)+"T00:00:00.000Z") { action = .updateApple }
                else if apple.end == Dates.day(next)+"T00:00:00.000Z" { action = .conflict }
            }
            if action == .reviewDeletion || action == .conflict {
                if individual || resolution?.0 == item.key && resolution?.1 == .two { action = .updateApple }
                else if resolution?.0 == item.key && resolution?.1 == .apple {
                    if !reversible { continue }
                    action = .updateTWO
                } else {
                    issues.append(Issue(id:item.key,title:item.title,two:copy == nil ? "Вернуть в Apple" : "Взять из TWO",
                                        apple:reversible ? (copy == nil ? "Удалить в TWO" : "Взять из Apple") : ""))
                    continue
                }
            }
            switch action {
            case .updateApple:
                let written=try write(item,to:copy)
                state.mirrors[item.key]=Mirror(group:item.kind,content:input(written,uid:item.key).content,
                                               remote:item.content,day:item.start,inclusiveEnd:item.allDay)
            case .updateTWO:
                guard let version=item.version else { continue }
                _ = try await store.repository.syncApple(CalendarMutation(scope,mode:.couple,id:item.id,version:version,edit:apple))
                try validate()
                changed=true
                if let apple {
                    state.mirrors[item.key]=Mirror(group:item.kind,content:apple.content,remote:apple.content,day:apple.start)
                } else { state.mirrors[item.key]=nil }
            case .none:
                state.mirrors[item.key]=Mirror(group:item.kind,content:item.content,remote:item.content,day:item.start,inclusiveEnd:item.allDay)
            default: break
            }
        }
        if !individual {
            for (key,link) in state.mirrors where config.groups.contains(link.group) && !remoteKeys.contains(key) {
                guard let date=Dates.parse(link.day),date>=from,date<to else { continue }
                guard let row=copies[key] else { state.mirrors[key]=nil; continue }
                guard resolution?.0 == key else {
                    issues.append(Issue(id:key,title:"Нет в TWO · "+(row.title ?? "Событие"),
                                        two:"Удалить копию в Apple",apple:"Оставить в Apple"))
                    continue
                }
                if resolution?.1 == .two {
                    try validate()
                    guard row.calendar.calendarIdentifier == (try destination()).calendarIdentifier,
                          row.url?.absoluteString == marker+key, !row.hasAttendees,
                          !row.hasRecurrenceRules, !row.isDetached else { throw Failure.unavailable }
                    try events.remove(row,span:.thisEvent,commit:true)
                }
                state.mirrors[key]=nil
            }
        }
        return changed
    }
}


struct AppleCalendarSettings: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    private let service=AppleCalendar.shared
    @State private var draft=CalendarConnection()
    @State private var access=false
    @State private var calendars=[EKCalendar]()
    @State private var disconnect=false
    @State private var preview: AppleCalendar.Preview?
    @State private var picked=Set<String>()
    private let kinds=["shared","trip","birthday","vehicle","salary","debt","bills"]
    private let labels=["Совместные события","Путешествия","Дни рождения","Автомобиль",
                        "Зарплата","Долги","Обязательные расходы"]

    private func refresh() {
        access=service.authorized
        calendars=service.calendars
        if service.load(store) { draft=service.config }
    }

    private var available: Set<String> { Set(calendars.map { $0.calendarIdentifier }) }
    private var writable: [String: CalendarConnection.DestinationKind] {
        calendars.reduce(into: [:]) { result, calendar in
            result[calendar.calendarIdentifier] = service.writableKind(calendar)
        }
    }
    private var setupIssue: String? {
        draft.setupIssue(available:available, writable:writable, paired:store.membership.members.count == 2)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if service.running { ProgressView("Сверяем даты") }
                    else if !service.status.isEmpty { Text(service.status) }
                    if let date=service.completed {
                        Text("Обновлено \(date.formatted(date:.abbreviated,time:.shortened))")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    if !access {
                        Text("Разрешите доступ, чтобы выбрать календари. Запись в личный календарь по умолчанию отключена.")
                        Button("Разрешить доступ") {
                            Task { await service.request(); refresh() }
                        }
                        if let url=URL(string:UIApplication.openSettingsURLString) {
                            Link("Настройки iPhone",destination:url)
                        }
                    }
                }
                if access {
                    Section {
                        Picker("Направление",selection:$draft.direction) {
                            Text("В обе стороны").tag(CalendarConnection.Direction.both)
                            Text("Из Apple в TWO").tag(CalendarConnection.Direction.fromApple)
                            Text("Из TWO в Apple").tag(CalendarConnection.Direction.toApple)
                        }
                    } footer: {
                        Text("Период — 30 дней назад и год вперёд. Обновление при открытии и по возможности в фоне. Повторы переносятся отдельными датами. Графики, серии и связанные события меняйте в TWO.")
                    }
                    if draft.imports { sources }
                    if draft.exports { destination }
                    Section {
                        if let setupIssue { Text(setupIssue).font(.footnote) }
                        Button(service.config.enabled && draft == service.config ? "Обновить сейчас" : "Сохранить и синхронизировать") {
                            draft.enabled=true
                            Task { await service.apply(draft,store:store); refresh() }
                        }.disabled(!draft.canStart || setupIssue != nil)
                    }
                    if draft == service.config {
                        ForEach(service.issues) { issue in
                            Section {
                                Button(issue.two) { Task { await service.resolve(issue,choice:.two,store:store) } }
                                if !issue.apple.isEmpty {
                                    Button(issue.apple) { Task { await service.resolve(issue,choice:.apple,store:store) } }
                                }
                            } header: { Text(issue.title) }
                        }
                    }
                }
                if service.config.enabled {
                    Button("Отключить синхронизацию",role:.destructive) { disconnect=true }
                }
            }
            .disabled(service.running)
            .confirmationDialog("Копии событий останутся в обоих календарях.",isPresented:$disconnect,titleVisibility:.visible) {
                Button("Отключить",role:.destructive) {
                    Task { await service.apply(CalendarConnection(),store:store); refresh() }
                }
                Button("Отмена",role:.cancel) {}
            }
            .navigationTitle("Календарь Apple")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Закрыть") { dismiss() } }
            .sheet(item:$preview) { result in importPicker(result) }
            .onAppear { refresh() }
            .onReceive(NotificationCenter.default.publisher(for:UIApplication.didBecomeActiveNotification)) { _ in
                access=service.authorized; calendars=service.calendars
            }
        }
    }

    private func importPicker(_ result: AppleCalendar.Preview) -> some View {
        NavigationStack {
            List {
                if result.choices.isEmpty && result.excluded == 0 {
                    Text("iPhone не вернул событий из выбранных календарей за последние 30 дней и год вперёд. Проверьте поле «Календарь» в карточке события на iPhone.")
                }
                if result.excluded > 0 {
                    Text("Отменённые события и копии из TWO пропущены · " + String(result.excluded))
                }
                if result.linked > 0 {
                    Text("Уже перенесено в TWO · " + String(result.linked) + ". Эти записи нельзя добавить повторно.")
                }
                ForEach(result.choices) { item in
                    Toggle(isOn:flag($picked,item.id)) {
                        Text(item.title)
                        Text(item.source+" · "+item.date.formatted(date:.abbreviated,time:.shortened))
                            .font(.caption).foregroundStyle(.secondary)
                        if item.linked { Text("Уже перенесено").font(.caption) }
                    }.disabled(item.linked || (!picked.contains(item.id) && picked.count>=200))
                }
            }
            .navigationTitle("Разовый импорт")
            .toolbar {
                ToolbarItem(placement:.cancellationAction) { Button("Отмена") { preview=nil } }
                ToolbarItem(placement:.confirmationAction) {
                    Button("Добавить · "+String(picked.count)) {
                        let selection=picked, config=draft
                        preview=nil
                        Task { await service.importOnce(store,selection:selection,value:config) }
                    }.disabled(picked.isEmpty)
                }
            }
        }
    }

    private var sources: some View {
        Section {
            if !draft.sources.isSubset(of:available) {
                Button("Обновить выбор календарей") {
                    calendars=service.calendars
                    draft.sources.formIntersection(available)
                }
            }
            ForEach(calendars,id:\.calendarIdentifier) { calendar in
                Toggle(calendar.title+" · "+calendar.source.title,isOn:flag($draft.sources,calendar.calendarIdentifier))
            }
            Picker("Видимость новых записей",selection:$draft.visibility) {
                Text("Только я").tag(CalendarConnection.Visibility.private)
                if store.membership.members.count == 2 {
                    Text("Совместные").tag(CalendarConnection.Visibility.couple)
                    Text("Только «Занято»").tag(CalendarConnection.Visibility.busy)
                }
            }
            Button("Выбрать события для разового импорта") {
                picked=[]
                calendars=service.calendars
                preview=service.preview(draft.sources)
            }.disabled(draft.sources.isEmpty)
        } header: { Text("Из Apple в TWO") }
        footer: { Text("Новые события из выбранных календарей появятся в TWO. В режиме «Занято» название и место останутся на iPhone. Ранее перенесённые события сохранят свою видимость.") }
    }

    @ViewBuilder private var destination: some View {
        Section {
            Picker("Календарь для записи",selection:Binding(get:{
                writable[draft.destination] == (draft.destinationKind ?? .calDAV) ? draft.destination : ""
            },set:{ id in
                draft.selectDestination(id,kind:writable[id])
            })) {
                Text("Выберите календарь").tag("")
                ForEach(calendars.filter { service.writableKind($0) != nil },id:\.calendarIdentifier) { calendar in
                    Text(calendar.title+" · "+calendar.source.title).tag(calendar.calendarIdentifier)
                }
            }
            if !draft.usesLocalCalendar && writable[draft.destination] == .calDAV {
                Toggle("Календарь уже общий с партнёром",isOn:$draft.confirmed)
            }
        } header: { Text("Из TWO в Apple") } footer: {
            if draft.usesLocalCalendar {
                Text("Копии сохраняются только на этом iPhone. Партнёр видит совместные события в TWO.")
                if draft.imports && !draft.sources.contains(draft.destination) {
                    Text("Чтобы новые события из этого календаря тоже попадали в TWO, включите его в разделе «Из Apple в TWO».")
                }
            } else if draft.destination.isEmpty {
                Text("Выберите календарь на этом iPhone или общий календарь с партнёром. Для обмена в обе стороны можно выбрать тот же календарь, что и для импорта.")
            } else {
                Text("Убедитесь, что партнёр принял приглашение и может редактировать календарь. TWO не видит список участников. Если доступ меняется, отключите связь. Для одного общего календаря включайте экспорт на одном iPhone.")
            }
        }
        Section {
            ForEach(kinds.indices,id:\.self) { i in
                Toggle(labels[i],isOn:flag($draft.groups,kinds[i]))
            }
        } header: { Text("Только совместные события") }
        footer: {
            Text(draft.usesLocalCalendar
                 ? "Суммы выбранных категорий появятся в календаре на этом iPhone."
                 : "Выбранные суммы будут видны всем участникам календаря.")
            Text("Отключение категории прекращает обновления и сохраняет старые копии.")
        }
    }

    private func flag(_ set:Binding<Set<String>>, _ value:String) -> Binding<Bool> {
        Binding(get:{set.wrappedValue.contains(value)},set:{ enabled in
            var next=set.wrappedValue
            if enabled { next.insert(value) } else { next.remove(value) }
            set.wrappedValue=next
        })
    }
}
