import SwiftUI

struct Home: View {
    @Environment(Store.self) var store
    @Environment(Navigator.self) var nav
    @Environment(\.colorScheme) private var appearance
    @State private var day = Dates.day(Date())
    @State private var adding = false
    @State private var datesExpanded = false
    @State private var milestone: Milestone?

    var body: some View {
        Loaded(fetch: { try await store.repository.home() }) { result in
            // The summary is bounded. Keep its dynamic sections mounted while scrolling
            // so that a changing list height cannot repeatedly restart a lazy child's load.
            ScrollView {
                VStack(alignment:.leading,spacing:20) {
                    CachedLabel(saved: result.saved)
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Kicker(result.value.couple?.name ?? "Ваш общий мир")
                            if store.environment != .production {
                                Spacer(minLength: 0)
                                Text(store.environment == .mock ? "Демо" : "Стенд")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(Ink.leaf).fixedSize()
                                    .accessibilityIdentifier("home.environment")
                                    .accessibilityValue(appearance == .light ? "Светлая" : "Другая")
                            }
                        }
                        Text(store.membership.display).editorial(.largeTitle).accessibilityIdentifier("home.title")
                    }
                    TimelineView(.everyMinute) { tick in hero(result.value,now:tick.date) }
                    TimelineView(.everyMinute) { tick in agenda(result.value,now:tick.date) }
                        if !store.offline { ShoppingLists(home:true) }
                    NotificationDevice(banner:true)
                    if result.value.couple?.coverPhotoUrl == nil && store.membership.owner {
                        NavigationLink(value: Destination.gallery("")) {
                            Label("Выбрать обложку из общих фото", systemImage: "photo.badge.plus")
                        }.buttonStyle(SoftButton())
                    }
                    extras(result.value)
                    #if TWO_LIVE_BETA
                    NavigationLink { WebWorkspace() } label: {
                        Row(icon:"globe",title:"Все функции сайта",detail:"Открыть веб-версию в TWO").card()
                    }.disabled(store.offline)
                    #endif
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
                Text("TWO").font(.headline).tracking(2).foregroundStyle(Ink.forest)
                    .accessibilityAddTraits(.isHeader)
            }
            ToolbarItem(placement: .primaryAction) {
                NavigationLink(value: Destination.inbox) {
                    Label("Уведомления", systemImage: "bell").foregroundStyle(Ink.forest)
                        .frame(width: 44, height: 44).background(Ink.surface, in: Circle())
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
    }

    @ScaledMetric(relativeTo: .largeTitle) private var counterSize = 62

    private func hero(_ data: Summary,now: Date) -> some View {
        let expandable = data.relationshipStartDate != nil || data.daysFromRelationshipStart == true || (data.relationshipDuration?.years ?? 0) > 0
        return Button { datesExpanded.toggle() } label: {
            VStack(alignment: .leading, spacing: 6) {
                if let count = data.count(at:now) {
                    Text(String(count)).font(.system(size: counterSize, weight: .medium, design: .serif))
                        .minimumScaleFactor(0.65).lineLimit(1)
                        .foregroundStyle(Ink.champagne).monospacedDigit()
                    Text(Self.days(count) + (data.daysFromRelationshipStart == true ? " вместе" : " в TWO"))
                        .font(.system(.title2, design: .serif))
                } else {
                    Text("Начало вашей истории").font(.title2)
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
            .frame(maxWidth: .infinity, minHeight: 136, alignment: .leading)
            .overlay(alignment: .trailing) {
                if expandable { Image(systemName: datesExpanded ? "chevron.up" : "chevron.down").padding().accessibilityHidden(true) }
            }.foregroundStyle(.white)
            .background {
                ZStack {
                    Ink.forest
                    if let path = data.couple?.coverPhotoUrl {
                        Picture(path: path)
                        LinearGradient(colors: [.black.opacity(0.40), .black.opacity(0.70), .black.opacity(0.86)], startPoint: .top, endPoint: .bottom)
                    } else {
                        Image(systemName: "infinity").font(.system(size: 165, weight: .ultraLight))
                            .foregroundStyle(.white.opacity(0.08)).rotationEffect(.degrees(-28)).accessibilityHidden(true)
                    }
                }
            }.clipShape(RoundedRectangle(cornerRadius: 28))
        }.buttonStyle(.plain).disabled(!expandable)
        .accessibilityIdentifier("home.days")
    }

    static func days(_ n: Int) -> String { CivilDay.noun(n) }

    private func quickActions(showEvent: Bool) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 96))], spacing: 12) {
            if showEvent { quick("Событие", "calendar.badge.plus") { nav.go(SpaceRoute(tab: .calendar, newEvent: true)) } }
            quick("План", "checklist") { adding = true }
            quick("Истории", "photo.stack") { nav.go(SpaceRoute(tab: .memories)) }
        }
    }

    private func quick(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 10) {
                Image(systemName: symbol).font(.title3).frame(width: 40, height: 40).background(Ink.wash, in: Circle())
                Text(title).font(.subheadline)
            }.padding(.vertical, 16).frame(maxWidth: .infinity)
                .background(Ink.surface, in: RoundedRectangle(cornerRadius: 18))
        }
    }

    @ViewBuilder private func agenda(_ data: Summary,now:Date) -> some View {
        VStack(alignment: .leading, spacing: 14) {

            if let events = data.nextEvents, !events.isEmpty {
                ForEach(Array(events.prefix(1).enumerated()), id: \.offset) { _, event in
                    Button {
                        nav.go(event.calendarRoute)
                    } label: { Row(icon:"calendar",title:event.title,detail:event.label(at:now)).card().contentShape(Rectangle()) }
                    .buttonStyle(.plain).accessibilityIdentifier("home.event." + event.id)
                }
            } else if data.nextEvents != nil {
                HStack {
                    Text("Планов пока нет")
                    Spacer()
                    Button("Добавить") { nav.go(SpaceRoute(tab: .calendar, newEvent: true)) }.minimumTapTarget()
                }
            }
            quickActions(showEvent: data.nextEvents?.isEmpty != true)
            if let trip = data.nextTrip, let id = trip.tripId {
                let when = trip.daysUntil.map { $0 == 0 ? "Сегодня" : "Через \($0) \(Self.days($0))" } ?? ""
                NavigationLink(value: Destination.trip(id)) {
                    Row(icon: "airplane", title: trip.title, detail: [Dates.label(String(trip.startsAt.prefix(10))),when].filter{!$0.isEmpty}.joined(separator:" · "))
                }
            }
            ForEach(data.nextTasks ?? []) { task in
                Button { nav.go(SpaceRoute(tab:.collection,destination:.lookup(task.id),entryID:task.id)) } label: {
                    Row(icon: task.priority?.text == "high" ? "exclamationmark.circle" : "checklist", title: task.title, detail: Dates.label(task.dueDate))
                }
            }
            NavigationLink(value: Destination.module(.plan)) { Label("Все планы", systemImage: "arrow.right").frame(minHeight: 44) }
        }.card()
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
