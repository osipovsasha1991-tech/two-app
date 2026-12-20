import SwiftUI


private struct DayBackgroundPicker: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    let saved: () -> Void
    let openGallery: () -> Void
    @State private var photos = [Photo]()
    @State private var selected: Photo?
    @State private var cursor: String?
    @State private var loading = false
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment:.leading,spacing:16) {
                    Text("Выберите общее фото. Оно появится за числом дней на главной у вас обоих.")
                        .foregroundStyle(Ink.detail)
                    if let selected {
                        Picture(path:selected.url).frame(height:156).clipped()
                            .overlay(alignment:.bottomLeading) {
                                Text("Пример фона").font(.headline).padding().foregroundStyle(.white)
                                    .frame(maxWidth:.infinity,alignment:.leading).background(.black.opacity(0.45))
                            }.clipShape(RoundedRectangle(cornerRadius:20))
                    }
                    if let error { Issue(message:error) }
                    if !loading && photos.isEmpty && error == nil {
                        Text("Общих фотографий пока нет").editorial(.title2)
                        Text("В «Историях» добавьте фото с доступом для двоих. Затем вернитесь к счётчику.")
                        Button("Открыть истории") { dismiss(); openGallery() }.buttonStyle(SoftButton())
                    }
                    LazyVGrid(columns:[GridItem(.adaptive(minimum:88),spacing:8)],spacing:8) {
                        ForEach(photos) { photo in
                            Button { selected = photo } label: {
                                Color.clear.aspectRatio(1,contentMode:.fit)
                                    .overlay { Picture(path:photo.thumbnailUrl ?? photo.url,resolution:360) }
                                    .clipShape(RoundedRectangle(cornerRadius:12))
                                    .overlay(alignment:.topTrailing) {
                                        if selected?.id == photo.id {
                                            Image(systemName:"checkmark.circle.fill").font(.title2)
                                                .foregroundStyle(.white,Ink.forest).padding(5)
                                        }
                                    }
                            }.accessibilityLabel(photo.caption.isEmpty ? "Общая фотография" : photo.caption)
                        }
                    }
                    if loading { ProgressView() }
                    else if cursor != nil || (error != nil && photos.isEmpty) {
                        Button(error == nil ? "Показать ещё" : "Повторить") { Task { await load() } }
                            .minimumTapTarget()
                    }
                }.padding(Ink.gutter).disabled(saving)
            }
            .navigationTitle("Фон счётчика дней").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement:.cancellationAction) { Button("Отмена") { dismiss() }.disabled(saving) }
            }
            .safeAreaInset(edge:.bottom) {
                if let selected {
                    Button(saving ? "Сохраняем…" : "Установить фон") {
                        Task { await save(selected) }
                    }.buttonStyle(ForestButton()).padding().background(Ink.paper).disabled(saving || loading)
                }
            }
            .interactiveDismissDisabled(saving)
            .task { if photos.isEmpty { await load() } }
        }
    }

    private func load() async {
        guard !loading else { return }
        loading = true
        error = nil
        defer { loading = false }
        do {
            var params = ["scope":"shared"]
            params["cursor"] = cursor
            let page:PhotoPage = try await store.repository.get(.photos,query:params)
            try Task.checkCancellation()
            var seen = Set(photos.map(\.id))
            photos += page.photos.filter { Permission.mayCover($0,membership:store.membership) && seen.insert($0.id).inserted }
            cursor = page.nextCursor
        } catch is CancellationError {} catch {
            self.error = Failure.message(error)
            await store.handle(error)
        }
    }

    private func save(_ photo: Photo) async {
        guard !saving, Permission.mayCover(photo,membership:store.membership) else { return }
        saving = true
        defer { saving = false }
        do {
            try await store.change(.mine,.patch,["action":"set_cover","photoId":.s(photo.id)])
            saved()
            dismiss()
        } catch {
            self.error = Failure.message(error)
            await store.handle(error)
        }
    }
}

struct Home: View {
    @Environment(Store.self) var store
    @Environment(Navigator.self) var nav
    @Environment(\.colorScheme) private var appearance
    @State private var day = Dates.day(Date())
    @State private var adding = false
    @State private var choosingBackground = false
    @State private var backgroundSaved = false
    @State private var datesExpanded = false
    @State private var milestone: Milestone?

    private var showEnvironment: Bool {
        #if TWO_MOCK
        if ProcessInfo.processInfo.arguments.contains("--store-screens") { return false }
        #endif
        return store.environment != .production
    }

    var body: some View {
        Loaded(fetch: { try await store.repository.home() }) { result in
            // The summary is bounded. Keep its dynamic sections mounted while scrolling
            // so that a changing list height cannot repeatedly restart a lazy child's load.
            ScrollView {
                VStack(alignment:.leading,spacing:20) {
                    CachedLabel(saved: result.saved)
                    if showEnvironment {
                        Text(store.environment == .mock ? "Демо" : "Стенд")
                            .font(.caption.weight(.semibold)).foregroundStyle(Ink.leaf)
                            .accessibilityIdentifier("home.environment")
                            .accessibilityValue(appearance == .dark ? "Вечер" : "Другая")
                    }
                    TimelineView(.everyMinute) { tick in hero(result.value,now:tick.date) }
                    if backgroundSaved {
                        Text("Фон счётчика обновлён").font(.footnote).accessibilityIdentifier("home.background.saved")
                    }
                    portraits
                    photoGrid
                    TimelineView(.everyMinute) { tick in agenda(result.value,now:tick.date) }
                    if !store.offline { ShoppingLists(home:true) }
                    NotificationDevice(banner:true)
                    extras(result.value)
                    if result.value.errors?.isEmpty == false {
                        Button("Часть данных недоступна · Обновить") { Task { await store.restore() } }
                    }
                }
                .padding(.horizontal,Ink.gutter).padding(.top,12).padding(.bottom,40)
                .frame(maxWidth:720).frame(maxWidth:.infinity)
            }.scrollDismissesKeyboard(.interactively).paper()
        }
        .navigationTitle("TWO").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text("TWO").font(.headline).tracking(2).foregroundStyle(Ink.gold)
                    .accessibilityIdentifier("home.title").accessibilityLabel(store.membership.display)
                    .accessibilityAddTraits(.isHeader)
            }
            ToolbarItem(placement:.topBarLeading) {
                Menu {
                    Button("Событие", systemImage:"calendar.badge.plus") { nav.go(SpaceRoute(tab:.calendar,newEvent:true)) }
                    Button("План", systemImage:"checklist") { adding = true }
                } label: {
                    Label("Добавить",systemImage:"plus").foregroundStyle(Ink.gold)
                }.accessibilityLabel("Добавить событие или план").disabled(store.offline)
            }
            ToolbarItem(placement: .primaryAction) {
                NavigationLink(value: Destination.inbox) {
                    Label("Уведомления", systemImage: "bell").foregroundStyle(Ink.gold)
                }.accessibilityIdentifier("home.inbox")
            }
        }
        .onReceive(NotificationCenter.default.publisher(for:.NSCalendarDayChanged)) { _ in
            let today = Dates.day(Date())
            guard day != today else { return }
            day = today
            Task { if !store.offline { await store.restore() } }
        }
        .task(id: store.revision) {
            milestone = nil
            guard !store.offline else { return }
            do {
                let dates: MilestoneList = try await store.repository.get(.dates)
                guard !Task.isCancelled else { return }
                milestone = dates.dates.filter { !$0.sensitive && $0.showOnHome && $0.kind != "relationship_start" }
                    .sorted { $0.eventDate > $1.eventDate }.first
            } catch { await store.handle(error) }
        }
        .sheet(isPresented: $adding) { EntryEditor(module: .plan, entry: nil) }
        .sheet(isPresented:$choosingBackground) {
            DayBackgroundPicker {
                backgroundSaved = true
            } openGallery: {
                nav.go(SpaceRoute(tab:.memories))
            }
        }
        .task(id:backgroundSaved) {
            guard backgroundSaved else { return }
            do { try await Task.sleep(for:.seconds(3)); backgroundSaved = false } catch {}
        }
    }

    @Environment(\.dynamicTypeSize) private var type
    @ScaledMetric(relativeTo: .largeTitle) private var counterSize = 38

    private var portraits: some View {
        let people = Array(store.membership.members.prefix(2))
        return HStack(alignment: .top, spacing: 52) {
            ForEach(people) { member in
                let trimmed = member.display_name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                let name = trimmed.isEmpty ? "Участник TWO" : trimmed
                VStack(spacing: 5) {
                    ZStack {
                        Circle().fill(member.id == people.first?.id ? Ink.forest : Color(red: 0.46, green: 0.38, blue: 0.28))
                        if let path = member.avatar_url, !path.isEmpty {
                            Picture(path: path, resolution: 300).id(path)
                        } else {
                            Text(String(name.prefix(1)).uppercased()).font(.system(size: 32, design: .serif).italic())
                                .foregroundStyle(Ink.champagne)
                        }
                    }
                    .frame(width: 84, height: 84).clipShape(Circle())
                    .overlay { Circle().strokeBorder(Ink.gold, lineWidth: 1) }
                    .accessibilityHidden(true)
                    Text(name).font(.system(.body, design: .serif)).multilineTextAlignment(.center)
                }.frame(maxWidth: 132)
            }
        }
        .frame(maxWidth: .infinity)
        .overlay(alignment: .top) {
            if people.count == 2 {
                Image(systemName: "heart").font(.system(size: 25, weight: .light))
                    .foregroundStyle(Ink.gold).frame(height: 84).accessibilityHidden(true)
            }
        }
    }

    private func tile(_ section: SectionID, _ title: String, _ symbol: String) -> some View {
        Button { nav.go(SpaceRoute(tab: section)) } label: {
            VStack(alignment: .leading, spacing: 12) {
                Image(systemName: symbol).font(.system(size: 21)).accessibilityHidden(true)
                Spacer(minLength: 8)
                Text(title).font(.system(.body, design: .serif))
                    .minimumScaleFactor(0.85).fixedSize(horizontal: false, vertical: true)
            }
            .padding(12).frame(maxWidth: .infinity, minHeight: 116, alignment: .leading)
            .foregroundStyle(Ink.text)
            .background {
                EveningImage(section.rawValue)
                LinearGradient(colors: [.black.opacity(0.46), .black.opacity(0.1), Ink.paper.opacity(0.96)],
                               startPoint: .top, endPoint: .bottom)
            }
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(.white.opacity(0.22)) }
            .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityIdentifier("home.tile." + section.rawValue)
    }

    private var photoGrid: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: type.isAccessibilitySize ? 1 : 2), spacing: 10) {
            tile(.calendar, "Календарь", "calendar")
            tile(.memories, "Воспоминания", "photo")
            tile(.collection, "Коллекция", "diamond")
            tile(.profile, "Профиль", "person")
        }
    }


    private func hero(_ data: Summary,now: Date) -> some View {
        let expandable = data.relationshipStartDate != nil || data.daysFromRelationshipStart == true || (data.relationshipDuration?.years ?? 0) > 0
        return Button { datesExpanded.toggle() } label: {
            VStack(alignment: .leading, spacing: 6) {
                if let count = data.count(at:now) {
                    Text(String(count) + " " + Self.days(count) + (data.daysFromRelationshipStart == true ? " вместе" : " в TWO"))
                        .font(.system(size: counterSize, design: .serif).italic())
                        .lineLimit(type.isAccessibilitySize ? nil : 2).minimumScaleFactor(0.75)
                        .foregroundStyle(Ink.text)
                } else {
                    Text("Наша история").font(.system(.largeTitle, design: .serif).italic())
                }
                if datesExpanded {
                    if data.daysFromRelationshipStart == true, let age = data.accountDays(at:now) {
                        Text("\(age) \(CivilDay.noun(age)) в TWO").font(.footnote)
                    }
                    if let day = data.relationshipStartDate { Text("С " + Dates.label(day)).font(.subheadline) }
                    if let duration = data.relationshipDuration, duration.years > 0 {
                        Text("\(duration.years) г. · \(duration.months) мес. · \(duration.days) дн.").font(.footnote)
                    }
                }
            }
            .padding(16).padding(.trailing, expandable ? 26 : 0)
            .frame(maxWidth: .infinity, minHeight: 170, alignment: .bottomLeading)
            .overlay(alignment: .trailing) {
                if expandable { Image(systemName: datesExpanded ? "chevron.up" : "chevron.down").padding().accessibilityHidden(true) }
            }.foregroundStyle(.white)
            .background {
                ZStack {
                    EveningImage("villa")
                    if let path = data.couple?.coverPhotoUrl {
                        Picture(path: path).id(path)
                    }
                    LinearGradient(colors: [Color.black.opacity(0.83), .black.opacity(0.34), .clear],
                                   startPoint: .bottomLeading, endPoint: .topTrailing)
                }
            }.clipShape(RoundedRectangle(cornerRadius: 22))
        }.buttonStyle(.plain).disabled(!expandable)
        .accessibilityIdentifier("home.days")
        .overlay(alignment:.topTrailing) {
            if store.membership.owner && !store.offline {
                Button { choosingBackground = true } label: {
                    Image(systemName:"photo").foregroundStyle(.white)
                        .frame(width:44,height:44).background(.black.opacity(0.23),in:Circle())
                }.padding(8).accessibilityLabel("Фон счётчика дней").accessibilityIdentifier("home.background")
            }
        }
    }

    static func days(_ n: Int) -> String { CivilDay.noun(n) }

    @ViewBuilder private func agenda(_ data: Summary,now:Date) -> some View {
        if let event = data.nextEvents?.first {
            Button { nav.go(event.calendarRoute) } label: {
                HStack(alignment: .bottom, spacing: 12) {
                    VStack(alignment: .leading, spacing: 6) {
                        Kicker("Ближайшее событие")
                        Text(event.title).font(.system(.title2, design: .serif))
                        Text(event.label(at: now)).font(.subheadline)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "arrow.right").frame(width: 34, height: 34)
                        .overlay { Circle().strokeBorder(.white.opacity(0.55)) }.accessibilityHidden(true)
                }
                .padding(16).foregroundStyle(Ink.text)
                .background {
                    EveningImage("candles")
                    LinearGradient(colors: [Ink.paper.opacity(0.97), Ink.paper.opacity(0.56)], startPoint: .leading, endPoint: .trailing)
                }
                .clipShape(RoundedRectangle(cornerRadius: 16)).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("home.event." + event.id)
        }
        if data.nextEvents != nil {
            Button("Создать событие", systemImage: "plus") {
                nav.go(SpaceRoute(tab: .calendar, newEvent: true))
            }.buttonStyle(SoftButton()).disabled(store.offline)
        }
        if let trip = data.nextTrip, let id = trip.tripId {
            VStack(alignment:.leading,spacing:10) {
                Text("Поездка").editorial(.title2)
                let when = trip.daysUntil.map { $0 == 0 ? "Сегодня" : "Через \($0) \(Self.days($0))" } ?? ""
                NavigationLink(value: Destination.trip(id)) {
                    Row(icon: "airplane", title: trip.title, detail: [Dates.label(String(trip.startsAt.prefix(10))),when].filter{!$0.isEmpty}.joined(separator:" · ")).card()
                }
            }
        }
        if let tasks = data.nextTasks, !tasks.isEmpty {
            VStack(alignment:.leading,spacing:10) {
                HStack {
                    Text("Дела").editorial(.title2)
                    Spacer()
                    NavigationLink("Все дела",value:Destination.module(.task)).minimumTapTarget()
                }
                VStack(spacing:12) {
                    ForEach(tasks.prefix(3)) { task in
                        if task.id != tasks.first?.id { Divider() }
                        Button { nav.go(SpaceRoute(tab:.collection,destination:.lookup(task.id),entryID:task.id)) } label: {
                            Row(icon:task.priority?.text == "high" ? "exclamationmark.circle" : "checklist",title:task.title,detail:Dates.label(task.dueDate))
                        }.buttonStyle(.plain)
                    }
                }.card()
            }
        }
        NavigationLink(value:Destination.module(.plan)) { Label("Все планы",systemImage:"arrow.right").minimumTapTarget() }
    }

    @ViewBuilder private func extras(_ data: Summary) -> some View {
        let today = data.onThisDay ?? []
        let moments = (data.recentMemories ?? []).filter { photo in !today.contains { $0.id == photo.id } }
        if let milestone {
            NavigationLink(value: Destination.dates) {
                Row(icon: "heart", title: milestone.title, detail: Dates.label(milestone.eventDate)).card()
            }
        }
        if !today.isEmpty { memories(today, title: "В этот день") }
        if !moments.isEmpty { memories(moments, title: "Недавние воспоминания") }
        if let wishes = data.partnerWishlist, !wishes.isEmpty {
            Kicker("Желания партнёра")
            VStack(spacing:12) {
                ForEach(wishes) { wish in
                    NavigationLink(value:Destination.wish(wish.id)) {
                        Row(icon:"gift",title:wish.title,detail:wish.price.map { ExpenseBreakdown.display($0,currency:wish.currency ?? "") } ?? "")
                    }
                }
            }.card()
        }
        ForEach(Array((data.suggestions ?? []).enumerated()),id:\.offset) { _, hint in
            NavigationLink(value: Destination.preferences) { Row(icon: "sparkles", title: hint.answer, detail: "От партнёра · " + hint.category).card() }
        }
        if let spending = data.financeOverview, !spending.isEmpty {
            Kicker("Расходы с начала месяца")
            NavigationLink(value: Destination.finance(nil)) {
                VStack(spacing:12) {
                    ForEach(spending,id:\.currency) { amount in
                        Row(icon: "creditcard", title: ExpenseBreakdown.display(amount.amount, currency: amount.currency),
                            detail: amount.expenseCount.map { "Покупок · \($0)" } ?? "")
                    }
                }.card()
            }
        }
        if milestone == nil { NavigationLink(value: Destination.dates) { Row(icon: "heart", title: "Памятные даты").card() } }
    }

    @ViewBuilder private func memories(_ moments:[Summary.Memory], title:String) -> some View {
        Kicker(title)
        ScrollView(.horizontal) {
            HStack(alignment:.top,spacing:12) {
                ForEach(moments) { photo in
                    Button { nav.go(SpaceRoute(tab:.memories,photoID:photo.id)) } label: {
                        VStack(alignment:.leading,spacing:6) {
                            Picture(path:photo.url).frame(width:144,height:158)
                                .clipShape(RoundedRectangle(cornerRadius:17))
                            if let date = photo.taken_at { Text(Dates.label(date)).font(.footnote).foregroundStyle(Ink.detail) }
                        }.frame(width:144)
                    }.accessibilityLabel([photo.caption ?? "Открыть фотографию", Dates.label(photo.taken_at)].joined(separator:" "))
                }
            }
        }.scrollIndicators(.hidden)
    }
}

#if TWO_LIVE_BETA
import WebKit

// The optional full site shares only the current authenticated session. Keep
// its website data in memory and discard it when the screen closes.
@MainActor struct WebWorkspace: View {
    var vehicles = false
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var browser: WKWebView?
    @State private var failed = false
    @State private var retry = 0

    var body: some View {
        Group {
            if failed {
                RetryView(message:"Не удалось открыть пространство. Проверьте подключение.") {
                    browser = nil
                    failed = false
                    retry += 1
                }
            } else if let browser {
                WorkspacePage(browser:browser, vehicles:vehicles, failed:$failed) {
                    dismiss()
                    Task { await store.restore() }
                }
            } else { ProgressView("Открываем пространство…") }
        }
        .navigationTitle("TWO").navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden,for:.tabBar)
        .task(id:retry) {
            do {
                guard store.access == .ready, store.environment == .production,
                      let credentials = try await store.client.session(),
                      let url = URL(string:vehicles ? "https://only-two.ru/space?tab=profile&vehicles=1" : "https://only-two.ru/space"),
                      let cookie = HTTPCookie.cookies(withResponseHeaderFields:[
                        "Set-Cookie":"two_session=\(credentials.value); Path=/; Secure; HttpOnly; SameSite=Lax"
                      ],for:url).first, cookie.isHTTPOnly, cookie.isSecure, cookie.domain == url.host else {
                    throw Failure.blocked
                }
                let config = WKWebViewConfiguration()
                config.websiteDataStore = .nonPersistent()
                // Seed only this isolated web session, leaving Safari preferences untouched.
                if let account = UUID(uuidString: store.userID) {
                    let key = "two:home-design:" + account.uuidString.lowercased()
                    let seed = "if(location.origin==='https://only-two.ru' && !localStorage.getItem('\(key)')) localStorage.setItem('\(key)','night');"
                    config.userContentController.addUserScript(WKUserScript(source: seed, injectionTime: .atDocumentStart, forMainFrameOnly: true))
                }
                await config.websiteDataStore.httpCookieStore.setCookie(cookie)
                try Task.checkCancellation()
                guard store.access == .ready else { return }
                browser = WKWebView(frame:.zero,configuration:config)
            } catch { if !Task.isCancelled { failed = true } }
        }
        .onDisappear {
            browser?.stopLoading()
            browser = nil
            Task { await store.repository.invalidate(); await store.restore(revalidating:true) }
        }
    }
}

private struct WorkspacePage: UIViewRepresentable {
    let browser: WKWebView
    let vehicles: Bool
    @Binding var failed: Bool
    var exit: () -> Void
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context:Context) -> WKWebView {
        browser.navigationDelegate = context.coordinator
        browser.allowsBackForwardNavigationGestures = true
        browser.load(URLRequest(url:URL(string:vehicles ? "https://only-two.ru/space?tab=profile&vehicles=1" : "https://only-two.ru/space")!))
        return browser
    }
    func updateUIView(_ uiView:WKWebView,context:Context) {}
    @MainActor final class Coordinator: NSObject, WKNavigationDelegate {
        let page: WorkspacePage
        init(_ page: WorkspacePage) { self.page = page }
        func webView(_ webView:WKWebView, decidePolicyFor action:WKNavigationAction,
                     decisionHandler:@escaping(WKNavigationActionPolicy)->Void) {
            guard let url = action.request.url else { decisionHandler(.cancel); return }
            if url.scheme == "https", url.host == "only-two.ru", url.port == nil {
                if url.path == "/auth" || url.path.hasPrefix("/auth/") || url.path == "/login" {
                    decisionHandler(.cancel)
                    page.exit()
                } else {
                    decisionHandler(.allow)
                }
            } else {
                decisionHandler(.cancel)
                if action.navigationType == .linkActivated, url.scheme == "https" {
                    UIApplication.shared.open(url)
                }
            }
        }
        func webView(_ webView:WKWebView, didFailProvisionalNavigation navigation:WKNavigation!, withError error:Error) {
            if (error as NSError).code != NSURLErrorCancelled { page.failed = true }
        }
        func webViewWebContentProcessDidTerminate(_ webView:WKWebView) { page.failed = true }
    }
}
#endif
