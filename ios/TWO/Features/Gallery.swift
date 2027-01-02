import SwiftUI
import PhotosUI
import UniformTypeIdentifiers
import ImageIO
import AVFoundation

struct Picture: View {
    @MainActor private static let rendered: NSCache<NSString,UIImage> = {
        let result=NSCache<NSString,UIImage>()
        result.totalCostLimit=40*1024*1024
        return result
    }()
    @MainActor static func reset() { rendered.removeAllObjects() }
    @Environment(Store.self) var store
    let path: String
    @State private var image: UIImage?
    @State private var loadedKey = ""
    @State private var failed = false
    @State private var retry = 0
    var resolution: Int = 1100
    private var key:String { "\(store.sessionID)|\(path)|\(resolution)" }
    private var canReuse:Bool {
        guard let scope=store.workspace?.scope else { return false }
        return MediaFile.photoCacheName(path,scope:scope) != nil
    }

    var body: some View {
        GeometryReader { proxy in
            ZStack {
                Ink.leaf.opacity(0.1)
                if let shown = (loadedKey == key ? image : nil) ?? (canReuse ? Self.rendered.object(forKey:key as NSString) : nil) {
                    Image(uiImage: shown).resizable().scaledToFill()
                        .frame(width: proxy.size.width, height: proxy.size.height).clipped()
                } else if failed {
                    Button("Загрузить снова", systemImage: "arrow.clockwise") { retry += 1 }
                        .labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
                } else { ProgressView() }
            }
        }
        .task(id: key + "|" + String(retry)) {
            let request=key
            failed = false
            if canReuse, let cached=Self.rendered.object(forKey:request as NSString) {
                loadedKey=request; image=cached; return
            }
            do {
                let file = try await store.repository.picture(path)
                let raster = try await ImageDecode.raster(file.bytes, limit: resolution)
                try Task.checkCancellation()
                guard key == request else { return }
                let result=UIImage(cgImage:raster)
                if canReuse { Self.rendered.setObject(result,forKey:request as NSString,cost:raster.bytesPerRow*raster.height) }
                loadedKey=request; image=result
            } catch is CancellationError {
            } catch {
                guard !Task.isCancelled else { return }
                failed = true
                await store.handle(error)
            }
        }
    }

}

private struct PhotoTile: View {
    let photo: Photo
    var body: some View {
        Color.clear.aspectRatio(1, contentMode: .fit)
            .overlay { Picture(path: photo.thumbnailUrl ?? photo.url, resolution: 540) }
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay(alignment: .bottomTrailing) {
                HStack(spacing: 4) {
                    if photo.visibility == "private" { Image(systemName: "lock.fill") }
                    if photo.isFavorite { Image(systemName: "heart.fill") }
                }.font(.caption).foregroundStyle(Ink.gold)
                    .padding(photo.isFavorite || photo.visibility == "private" ? 7 : 0)
                    .background(Ink.surface, in: Capsule()).padding(8)
            }
    }
}

private struct AlbumCover: View {
    let album: Album
    let fallback: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ZStack {
                LinearGradient(colors: [Ink.wash,Ink.accent.opacity(0.35)], startPoint: .topLeading, endPoint: .bottomTrailing)
                if let path = album.coverUrl ?? fallback { Picture(path: path, resolution: 680) }
                else { Image(systemName: album.tripId == nil ? "photo.stack" : "airplane").font(.largeTitle) }
            }.frame(height: 108).clipShape(RoundedRectangle(cornerRadius: 18))
            Label(album.title, systemImage: album.visibility == "private" ? "lock" : "person.2")
                .font(.subheadline.weight(.semibold)).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            Text("Снимков · " + (album.photoCount?.text ?? "0")).font(.footnote)
                .monospacedDigit().foregroundStyle(Ink.detail).fixedSize()
        }.frame(width: 174, alignment: .leading).fixedSize(horizontal:false,vertical:true)
    }
}

private enum PhotoOrder: String, CaseIterable {
    case original = "Как в альбоме", recent = "Сначала новые", oldest = "Сначала ранние"
    func apply(_ photos: [Photo]) -> [Photo] {
        guard self != .original else { return photos }
        return photos.sorted { a, b in
            let x = a.takenAt ?? a.createdAt ?? ""
            let y = b.takenAt ?? b.createdAt ?? ""
            return self == .recent ? x > y : x < y
        }
    }
}

struct Gallery: View {
    @Environment(Store.self) var store
    @Environment(Navigator.self) var nav
    let albumID: String?
    @State private var albums: [Album] = []
    @State private var photos: [Photo] = []
    @State private var cursor: String?
    @State private var scope = ""
    @State private var search = ""
    @State private var favorites = false
    @State private var order = PhotoOrder.original
    @State private var month = Date()
    @State private var byMonth = false
    @State private var missing = false
    private var requested: String? {
        nav.selected == .memories && nav.photoAlbum == albumID ? nav.photoID : nil
    }
    private var filtered: Bool { favorites || byMonth || !search.isEmpty || !scope.isEmpty }
    private var monthID: String { byMonth ? String(Dates.day(month).prefix(7)) : "" }
    @State private var loading = true
    @State private var error: String?
    @State private var addAlbum = false
    @State private var upload = false
    @State private var inviting: Album?
    @State private var editing: Album?
    @State private var choosingCover = false
    @State private var previews: [String:String] = [:]
    @State private var selected: Photo?
    @State private var version = UUID()
    @State private var displayedFilter: [String]?

    private var album: Album? { albums.first { $0.id == albumID } }
    private var queryID: String { [scope, search, monthID, String(favorites), String(store.revision)].joined(separator: "|") }

    var body: some View {
        Page(spacing: 12) {
            if albumID == nil { header }
            if loading && photos.isEmpty { Skeleton() }
            else if let error { RetryView(message: error) { await reload() } }
            else {
                if byMonth { DatePicker("Месяц снимков", selection: $month, displayedComponents: .date) }
                if choosingCover {
                    HStack {
                        Text("Выберите снимок для обложки").font(.headline)
                        Spacer()
                        Button("Отмена") { choosingCover = false }.buttonStyle(TextAction())
                    }
                } else if let album, album.visibility == "shared" { ChatShare(CardRef(.album,album.id)) }
                if missing { Issue(message: "Снимок недоступен или удалён.") }
                if requested != nil && cursor != nil && !loading {
                    Text("Снимка нет на загруженных страницах. Продолжите поиск кнопкой «Показать ещё».").font(.subheadline)
                }
                if photos.isEmpty {
                    if filtered {
                        EmptyPanel(icon: "magnifyingglass", title: "Снимков не найдено", message: "Проверьте подпись или измените фильтры.", button: "Сбросить фильтры") {
                            search = ""; favorites = false; scope = ""; byMonth = false
                        }
                    } else {
                        EmptyPanel(icon: "photo", title: album == nil ? "Сохраните первый момент" : "В альбоме ещё нет снимков",
                                   message: album?.visibility == "shared" ? "Добавьте снимок для двоих. Перед загрузкой подтвердите общий доступ." : "Снимок останется личным, пока вы не откроете его партнёру.",
                                   button: store.readOnly || (albumID != nil && album == nil) ? nil : "Выбрать фотографии") { upload = true }
                    }
                } else {
                    grid
                    if cursor != nil {
                        Button("Показать ещё") { Task { await reload(more: true) } }.buttonStyle(SoftButton())
                            .disabled(loading).accessibilityIdentifier("photos.next")
                    }
                }
            }
        }
        .navigationTitle(album?.title ?? "Истории").navigationBarTitleDisplayMode(albumID == nil ? .inline : .large)
        .searchable(text: $search, prompt: "Подписи и альбомы")
        .toolbar {
            if albumID == nil {
                ToolbarItem(placement: .principal) {
                    Text("Истории").font(.headline).foregroundStyle(Ink.text).accessibilityAddTraits(.isHeader)
                }
            }
        }
        .toolbar {
            Menu {
                Picker("Порядок загруженных фото", selection: $order) {
                    ForEach(PhotoOrder.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                Toggle("Выбрать месяц", isOn: $byMonth)
            } label: { Label("Сортировка и месяц", systemImage: "slider.horizontal.3") }
            Button(favorites ? "Все снимки" : "Избранное", systemImage: favorites ? "heart.fill" : "heart") { favorites.toggle() }.accessibilityIdentifier("photos.favorites")
            Button("Добавить фотографии", systemImage: "plus") { upload = true }.accessibilityIdentifier("photos.add").disabled(store.readOnly || (albumID != nil && album == nil))
            if let album, album.isMine || album.visibility == "shared" {
                Menu {
                    if album.isMine {
                        Button("Изменить альбом",systemImage:"pencil") { editing = album }
                    }
                    Button("Поделиться с друзьями",systemImage:"person.2") { inviting = album }.disabled(store.offline)
                    Button("Выбрать обложку",systemImage:"photo") {
                        choosingCover = true
                        favorites = false
                        byMonth = false
                        search = ""
                    }.disabled(store.readOnly || (photos.isEmpty && !filtered))
                    if album.coverPhotoId != nil {
                        Button("Случайная обложка",systemImage:"shuffle") { setCover(nil,for:album) }
                            .disabled(store.readOnly || store.busy)
                    }
                } label: { Label("Действия с альбомом",systemImage:"ellipsis.circle") }
                .accessibilityIdentifier("album.actions")
            }
        }
        .task(id: queryID) {
            let filter = [scope, search, monthID, String(favorites)]
            if displayedFilter != filter {
                version = UUID()
                loading = true
                photos = []
                cursor = nil
                missing = false
                displayedFilter = filter
            }
            if !search.isEmpty { try? await Task.sleep(for: .milliseconds(300)) }
            if !Task.isCancelled { await reload() }
        }
        .refreshable { await reload() }
        .onChange(of: nav.albumTab, initial: true) { _, value in
            if albumID == nil, let value {
                scope = value == "personal" ? "private" : value == "all" ? "" : value
                nav.albumTab = nil
            }
        }
        .onChange(of: store.revision) { _,_ in selected = nil }
        .onChange(of: requested) { _, target in
            guard target != nil else { return }
            if filtered { search = ""; favorites = false; scope = ""; byMonth = false }
            else if !loading { Task { await reload() } }
        }
        .sheet(isPresented: $addAlbum) { AlbumEditor(album: nil) }
        .sheet(item:$inviting) { album in CirclePanel(start:.album,suggestion:album.title,albumID:album.id) }
        .sheet(item: $editing) { AlbumEditor(album: $0) }
        .sheet(isPresented: $upload) { PhotoUploader(album: album) }
        .fullScreenCover(item: $selected) { photo in
            PhotoViewer(photos: order.apply(photos), albums: albums, initial: photo.id, albumID: albumID)
        }
    }

    private func setCover(_ photo:Photo?, for album:Album) {
        guard photo == nil || (photo?.visibility == album.visibility && photo?.albumIds?.contains(album.id) == true) else { return }
        Task { await store.perform {
            try await store.change(.albums,.patch,["id":.s(album.id),"coverPhotoId":.optional(photo?.id)])
            choosingCover = false
        } }
    }

    private var grid: some View {
        let items = order.apply(photos)
        return LazyVGrid(columns: [GridItem(.adaptive(minimum: items.count <= 4 ? 150 : 108), spacing: 8)], spacing: 8) {
            ForEach(items) { photo in
                Button {
                    if choosingCover, let album { setCover(photo,for:album) }
                    else { selected = photo }
                } label: {
                    PhotoTile(photo:photo).overlay(alignment:.topTrailing) {
                        if choosingCover {
                            Image(systemName:album?.coverPhotoId == photo.id ? "checkmark.circle.fill" : "circle")
                                .font(.title2).foregroundStyle(.white).padding(8).shadow(radius:3)
                        }
                    }
                }
                    .buttonStyle(.plain)
                    .accessibilityLabel(photo.caption.isEmpty ? "Фотография" : photo.caption)
                    .accessibilityValue((photo.visibility == "private" ? "Только мне" : "Для двоих") + (photo.isFavorite ? ", избранное" : ""))
                    .accessibilityIdentifier("photo." + photo.id)
                    .contextMenu {
                        Button("Открыть", systemImage: "photo") { selected = photo }
                        if let album, photo.visibility == album.visibility {
                            Button("Сделать обложкой",systemImage:"photo.on.rectangle") { setCover(photo,for:album) }
                                .disabled(store.readOnly || store.busy)
                        }
                        Button(photo.isFavorite ? "Убрать из избранного" : "В избранное", systemImage: "heart") {
                            Task { await store.perform {
                                try await store.change(.photos, .patch, ["id":.s(photo.id), "isFavorite":.flag(!photo.isFavorite)])
                            } }
                        }.disabled(store.readOnly || store.busy)
                    }
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Альбомы").editorial().accessibilityIdentifier("albums.title")
                Spacer()
                Button { addAlbum = true } label: {
                    Label("Создать альбом", systemImage: "folder.badge.plus").labelStyle(.iconOnly).minimumTapTarget()
                }.disabled(store.readOnly).accessibilityIdentifier("album.new")
            }
            ScrollView(.horizontal) {
                HStack(alignment:.top,spacing:12) {
                    ForEach(albums.filter { $0.matches(scope: scope, search: search) }) { album in
                        NavigationLink(value: Destination.gallery(album.id)) {
                            AlbumCover(album:album,fallback:previews[album.id])
                        }.accessibilityIdentifier("album." + album.id)
                    }
                }
            }.scrollIndicators(.hidden).fixedSize(horizontal:false,vertical:true)
            HStack {
                Text("Фотолента").editorial()
                Spacer()
                NavigationLink("Истории", value: Destination.module(.memory)).buttonStyle(TextAction())
            }
            Picker("Видимость", selection: $scope) {
                Text("Все").tag(""); Text("Личные").tag("private"); Text("Общие").tag("shared"); Text("Поездки").tag("trips")
            }.pickerStyle(.segmented)
        }
    }

    private func openRequested() {
        guard let id = requested, let photo = photos.first(where: { $0.id == id }) else { return }
        nav.photoID = nil; selected = photo
    }

    private func reload(more: Bool = false) async {
        let request = UUID()
        version = request; loading = true; error = nil
        defer { if version == request { loading = false } }
        var params = [String:String]()
        if let albumID { params["albumId"] = albumID }
        if scope == "trips" { params["tripOnly"] = "1" } else if !scope.isEmpty { params["scope"] = scope }
        if !search.isEmpty { params["q"] = search }
        if byMonth { params["month"] = monthID }
        if favorites { params["favorite"] = "1" }
        if more { params["cursor"] = cursor }
        do {
            if !more {
                let folders: AlbumList = try await store.repository.get(.albums)
                guard version == request, !Task.isCancelled else { return }
                albums = folders.albums.filter { $0.matches(scope: "", search: "") }
            }
            var page: PhotoPage = try await store.repository.get(.photos, query: params)
            var seen = Set(more ? photos.map(\.id) : [])
            let photosBefore = photos.count
            var next = more ? photos : []
            if !more, let id = requested, UUID(uuidString:id) != nil,
               !page.photos.contains(where:{ $0.id == id }) {
                do {
                    let direct = try await store.repository.photo(id:id)
                    guard version == request, !Task.isCancelled else { return }
                    if albumID.map({ direct.albumIds?.contains($0) == true }) ?? true {
                        next.append(direct); seen.insert(id)
                    }
                } catch Failure.missing {
                    // Older hosts can ignore photoId. Continue with the opaque cursor.
                }
            }
            var traversed = Set<String>()
            while true {
                try Task.checkCancellation()
                guard version == request else { return }
                next.append(contentsOf: page.photos.filter { photo in
                    guard photo.visibility == "shared" || (photo.visibility == "private" && photo.isMine) else { return false }
                    return seen.insert(photo.id).inserted
                })
                guard let id = requested, !seen.contains(id),
                      let after = page.nextCursor, traversed.count < 5, traversed.insert(after).inserted else { break }
                params["cursor"] = after
                page = try await store.repository.get(.photos, query: params)
            }
            if !more, selected != nil { selected = nil }
            photos = next
            if albumID == nil && !filtered {
                for folder in albums where folder.coverUrl == nil {
                    let candidates = next.filter { $0.visibility == folder.visibility && $0.albumIds?.contains(folder.id) == true }
                    if let photo = candidates.randomElement() {
                        previews[folder.id] = photo.thumbnailUrl ?? photo.url
                    } else { previews[folder.id] = nil }
                }
            }
            if let after = page.nextCursor, traversed.contains(after) || after == params["cursor"] || (more && next.count == photosBefore) {
                cursor = nil
                error = "Не удалось продолжить список. Обновите альбом."
                return
            }
            cursor = page.nextCursor
            missing = false
            if let id = requested, !seen.contains(id), cursor == nil {
                missing = true; nav.photoID = nil
            }
            openRequested()
        } catch is CancellationError {} catch {
            if version == request {
                if error as? Failure == .blocked || error as? Failure == .unauthorized || error as? Failure == .missing {
                    photos = []; albums = []; selected = nil
                }
                self.error = Failure.message(error); await store.handle(error)
            }
        }
    }
}

struct AlbumEditor: View {
    @Environment(Store.self) var store
    @Environment(\.dismiss) var dismiss
    let album: Album?
    var calendarEventID: String? = nil
    @State private var dates: Fields = [:]
    @State private var name = ""
    @State private var notes = ""
    @State private var shared = false
    var body: some View {
        Editor(title: "Альбом", valid: !name.isEmpty, save: {
            var fields: Fields = ["title":.s(name), "description":.s(notes)]
            fields["startsOn"] = dates["startsOn"] ?? .null
            fields["endsOn"] = dates["endsOn"] ?? .null
            if let album { fields["id"] = .s(album.id) }
            else { fields["visibility"] = shared || calendarEventID != nil ? "shared" : "private" }
            if let calendarEventID { fields["calendarEventId"] = .s(calendarEventID) }
            try await store.change(.albums, album == nil ? .post : .patch, fields)
        }) {
            TextField("Название", text: $name).accessibilityIdentifier("album.name")
            TextField("Описание", text: $notes, axis: .vertical)
            FieldsForm(data: $dates).date("startsOn","С")
            FieldsForm(data: $dates).date("endsOn","По")
            if album == nil && calendarEventID == nil { Toggle("Общий с партнёром", isOn: $shared) }
            if let album {
                DeleteButton(title: "Удалить альбом", context: "«" + album.title + "»" + (album.visibility == "shared" ? " исчезнет у обоих участников." : " исчезнет из ваших личных альбомов."), queuesOffline: true) {
                    try await store.remove(.albums, id: album.id)
                    dismiss()
                }
            }
        }.onAppear {
            name = album?.title ?? ""
            notes = album?.description ?? ""
            dates = ["startsOn": .optional(album?.startsOn.map { String($0.prefix(10)) }),
                     "endsOn": .optional(album?.endsOn.map { String($0.prefix(10)) })]
        }
    }
}

struct PhotoTransferStatus: View {
    @Environment(Store.self) private var store
    let transfer: GalleryTransfer
    @State private var confirm = false

    var body: some View {
        let queue = transfer.queue
        let waiting = queue.waiting(in:store.queued)
        ProgressView(value:Double(queue.completed),total:Double(queue.total)) {
            Text("Загружено \(queue.completed - waiting) из \(queue.total)").monospacedDigit()
        }
        if waiting > 0 { Text("В очереди на отправку · \(waiting)").foregroundStyle(Ink.detail) }
        if !transfer.status.isEmpty {
            Text(transfer.status).font(.subheadline).foregroundStyle(Ink.detail)
        }
        if let problem = transfer.problem, queue.remaining > 0 { Issue(message:problem) }
        if transfer.running {
            Button("Приостановить") { transfer.stop() }
        } else if queue.remaining > 0 {
            Button("Продолжить · \(queue.remaining)") { transfer.start(in:store) }
            Button("Отменить оставшиеся",role:.destructive) { confirm = true }
                .confirmationDialog("Отменить загрузку оставшихся снимков?",isPresented:$confirm,titleVisibility:.visible) {
                    Button("Отменить оставшиеся",role:.destructive) {
                        if store.galleryUpload === transfer { store.galleryUpload = nil }
                    }
                } message: { Text("Загруженные снимки и сохранённые в очереди файлы останутся.") }
        }
    }
}

struct PhotoUploader: View {
    @Environment(Store.self) var store
    let album: Album?
    var entryID: String? = nil
    var targetEvent: Event? = nil
    @State private var selection: [PhotosPickerItem] = []
    @State private var queue = GalleryUploadQueue()
    @State private var cameraFile: MediaFile?
    @State private var camera = false
    @State private var caption = ""
    @State private var date = Date()
    @State private var useDate = false
    @State private var shared = false
    @State private var consentOverride: Bool?
    private var consent: Bool { consentOverride ?? (album?.visibility == "shared") }
    @Environment(\.dismiss) private var dismiss
    @State private var editorID = UUID()
    @State private var confirm = false
    @State private var submitted = false
    @State private var events = [Event]()
    @State private var eventID = ""
    @State private var message = ""
    #if TWO_MOCK
    private var syntheticSelection: Bool { ProcessInfo.processInfo.arguments.contains("--gallery-forty") }
    #endif

    private var publish: Bool { targetEvent != nil || (album.map { $0.visibility == "shared" } ?? shared) }

    var body: some View {
        NavigationStack {
            Form {
                if let transfer = store.galleryUpload {
                    Section { PhotoTransferStatus(transfer:transfer) }
                    Section {
                        Button("Продолжить в фоне") { dismiss() }
                            .buttonStyle(ForestButton()).accessibilityIdentifier("photos.background")
                            .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
                    } footer: { Text("Можно пользоваться другими разделами TWO. Прогресс виден вверху экрана.") }
                } else if !submitted {
                    selectionSection
                    detailsSection
                    actions
                }
            }
            .paper().navigationTitle("Фотографии").navigationBarTitleDisplayMode(.inline)
            .scrollDismissesKeyboard(.interactively)
            .toolbar {
                ToolbarItem(placement:.cancellationAction) {
                    Button(store.galleryUpload == nil ? "Отмена" : "Закрыть") { dismiss() }
                        .accessibilityIdentifier("editor.cancel")
                }
            }
        }
        .preferredColorScheme(.dark)
        .onAppear { store.editors.insert(editorID) }
        .onDisappear { store.editors.remove(editorID) }
        .onChange(of:submitted && store.galleryUpload == nil) { _, finished in
            if finished { dismiss() }
        }
        .fullScreenCover(isPresented: $camera) { Camera {
            selection = []
            replaceSelection(count: 1, cameraPhoto: $0)
        }.ignoresSafeArea() }
        #if TWO_MOCK
        .onAppear {
            if syntheticSelection && queue.total == 0 { replaceSelection(count: 40) }
        }
        #endif
        .task(id: String(Dates.day(date).prefix(7)) + String(publish)) {
            eventID = ""; events = []
            guard targetEvent == nil else { return }
            guard publish else { consentOverride = nil; return }
            do {
                let response = try await store.repository.events(month: date)
                try Task.checkCancellation()
                events = response.value.events.filter { $0.scope == "couple" && $0.automatic != true }
            } catch is CancellationError {} catch {
                message = "Календарь недоступен. " + Failure.message(error)
                await store.handle(error)
            }
        }
    }

    private var selectionSection: some View {
        Section {
            PhotosPicker(selection: Binding(get: { selection }, set: { items in
                guard items != selection else { return }
                selection = items
                replaceSelection(count: items.count)
            }), maxSelectionCount: nil, selectionBehavior: .ordered,
                         matching: .images, preferredItemEncoding: .current) {
                Label("Выбрать в Фото", systemImage: "photo.stack")
            }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button("Сделать снимок", systemImage: "camera") {
                    Task {
                        let status = AVCaptureDevice.authorizationStatus(for: .video)
                        let allowed = status == .notDetermined ? await AVCaptureDevice.requestAccess(for: .video) : status == .authorized
                        if allowed { camera = true }
                        else { message = "Разрешите доступ к камере в настройках iPhone или выберите снимок из Фото." }
                    }
                }
            }
            if queue.total > 0 { Text("Выбрано · \(queue.total)") }
        } footer: {
            Text("JPEG, PNG, WebP, HEIC и HEIF до 40 МБ каждый. Отправляем партиями по \(GalleryUploadQueue.batchSize).")
        }
    }

    private var detailsSection: some View {
        Section {
            TextField("Подпись", text: $caption, axis: .vertical)
            Toggle("Указать дату", isOn: $useDate)
            if useDate { DatePicker("Снято", selection: $date, displayedComponents: .date) }
            if let targetEvent { Label(targetEvent.title,systemImage:"calendar") }
            else if let album { Text("Альбом · " + album.title) }
            else { Toggle("Общие с партнёром", isOn: $shared) }
            if publish {
                Toggle("Разрешаю показать снимки партнёру", isOn: Binding(get:{ consent },set:{ consentOverride = $0 }))
                    .accessibilityIdentifier("photos.consent")
                if !consent { Text("Перед загрузкой подтвердите, что снимки можно показать партнёру.").font(.footnote) }
                if targetEvent == nil { eventPicker }
            }
        }
    }

    private var actions: some View {
        Section {
            VStack(spacing:12) {
                if !message.isEmpty { Issue(message:message) }
                Button("Загрузить") { requestUpload(background:false) }
                    .buttonStyle(ForestButton()).accessibilityIdentifier("editor.save")
                if queue.total > 0 {
                    Button("Загрузить в фоновом режиме") { requestUpload(background:true) }
                        .buttonStyle(SoftButton()).accessibilityIdentifier("photos.uploadBackground")
                }
            }
            .disabled(queue.remaining == 0)
            .padding(.top,4)
            .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
        }
        .confirmationDialog("Показать выбранные фотографии партнёру?",isPresented:$confirm,titleVisibility:.visible) {
            Button("Показать и загрузить") {
                consentOverride = true
                begin(background:requestedBackground)
            }
            Button("Отмена",role:.cancel) {}
        } message: { Text("В этом альбоме или событии снимки будут видны вам обоим.") }
    }

    @State private var requestedBackground = false

    private func requestUpload(background:Bool) {
        if publish && !consent {
            requestedBackground = background
            confirm = true
        } else { begin(background:background) }
    }

    private func replaceSelection(count: Int, cameraPhoto: MediaFile? = nil) {
        cameraFile = cameraPhoto
        queue = GalleryUploadQueue(count: count)
        message = ""
    }

    private static func readPhoto(_ item: PhotosPickerItem) async throws -> MediaFile {
        let data: Data?
        do { data = try await item.loadTransferable(type: Data.self) }
        catch is CancellationError { throw CancellationError() }
        catch { throw Failure.input("Не удалось открыть снимок. Проверьте доступ к оригиналу в Фото.") }
        try Task.checkCancellation()
        guard let data else { throw Failure.http(415) }
        guard data.count <= 40 * 1024 * 1024 else { throw Failure.input("Файл больше 40 МБ.") }
        return try MediaFile.photo(data)
    }

    private var eventPicker: some View {
        Picker("Событие месяца", selection:$eventID) {
            Text("Без привязки").tag("")
            ForEach(events,id:\.key) { event in
                let label = event.allDay == true ? Dates.label(String(event.occurrenceStart.prefix(10))) : Dates.label(event.occurrenceStart,time:true)
                Text(event.title + " · " + label).tag(event.key)
            }
        }
    }

    private func begin(background:Bool) {
        guard store.galleryUpload == nil, !submitted else { return }
        do {
            let transfer = try makeTransfer()
            submitted = true
            store.galleryUpload = transfer
            transfer.start(in:store)
            if background { dismiss() }
        } catch { message = Failure.message(error) }
    }

    private func makeTransfer() throws -> GalleryTransfer {
        guard !publish || consent else { throw Failure.blocked }
        var meta: Fields = ["visibility":publish ? "shared" : "private", "confirmShare":.flag(publish && consent)]
        if let entryID { meta["entryId"] = .s(entryID) }
        if let album { meta["albumId"] = .s(album.id) }
        if publish, let event = targetEvent ?? events.first(where: { $0.key == eventID }) {
            guard event.scope == "couple", event.automatic != true else { throw Failure.blocked }
            meta["calendarEventId"] = .s(event.id)
            if let rule = event.recurrence, rule.frequency != "none" { meta["occurrenceStart"] = .s(event.anchor) }
        }
        guard caption.utf16.count <= 500 else { throw Failure.input("В подписи можно использовать до 500 символов.") }
        let items = selection
        let cameraPhoto = cameraFile
        var count = cameraPhoto == nil ? items.count : 1
        #if TWO_MOCK
        let synthetic = syntheticSelection
        if synthetic { count = 40 }
        #endif
        guard queue.total == count, queue.remaining > 0 else {
            throw Failure.input("Выберите снимки для загрузки.")
        }
        return GalleryTransfer(queue:queue,fields:meta,caption:caption,takenAt:useDate ? date : nil) { index in
            #if TWO_MOCK
            if synthetic {
                // Simulate opening a library asset so the navigation test can observe a live transfer.
                try await Task.sleep(for:.milliseconds(200))
                guard let image = Platform.artwork(index) else { throw Failure.http(415) }
                return try MediaFile.photo(image)
            }
            #endif
            if let cameraPhoto { return cameraPhoto }
            return try await Self.readPhoto(items[index])
        }
    }
}

struct PhotoViewer: View {
    @State private var reporting: SafetyTarget?
    @Environment(Store.self) var store
    @Environment(\.dismiss) var dismiss
    let photos: [Photo]
    let albums: [Album]
    let albumID: String?
    @Environment(Navigator.self) private var nav
    @State private var current:String

    init(photos:[Photo], albums:[Album], initial:String, albumID:String?) {
        self.photos = photos
        self.albums = albums
        self.albumID = albumID
        _current = State(initialValue:initial)
    }
    @State private var edited: Photo?
    @State private var exported:MediaFile?
    @State private var fetching = false
    @State private var visible = false
    @State private var confirm = false
    @State private var problem: String?
    private var photo: Photo? { photos.first { $0.id == current } }

    var body: some View {
        NavigationStack {
            VStack {
                TabView(selection: $current) {
                    ForEach(photos) { item in
                        Group {
                            if current == item.id {
                                FullImage(path: item.url, label: item.caption)
                            } else { Ink.paper }
                        }.tag(item.id)
                    }
                }.tabViewStyle(.page(indexDisplayMode: .never))
                if let photo {
                    Text(photo.caption).font(.headline).padding(.horizontal)
                    PrivacyBadge(personal: photo.visibility == "private")
                    if photo.visibility == "shared" { ChatShare(CardRef(.photo,photo.id)) }
                    Text(Dates.label(photo.takenAt ?? photo.createdAt)).font(.subheadline)
                    if let problem { Text(problem) }
                    HStack(spacing: 16) {
                        Button {
                            update(["isFavorite":.flag(!photo.isFavorite)])
                        } label: {
                            Label(photo.isFavorite ? "Убрать из избранного" : "В избранное", systemImage: photo.isFavorite ? "heart.fill" : "heart")
                                .minimumTapTarget()
                        }
                        Button { edited = photo } label: {
                            Label("Изменить", systemImage: "pencil").minimumTapTarget()
                        }.accessibilityIdentifier("photo.edit")
                        Menu {
                            if UUID(uuidString:photo.id) != nil,
                               let link = URL(string:store.environment.origin + "/space?tab=memories&photo=" + photo.id) {
                                ShareLink(item:link) { Label("Поделиться ссылкой с проверкой доступа",systemImage:"link") }
                            }
                            Button("Скачать и сохранить копию",systemImage:"square.and.arrow.down") {
                                guard !fetching else { return }
                                fetching = true
                                let session = store.sessionID
                                Task {
                                    defer { fetching = false }
                                    do {
                                        let file = try await store.client.media(photo.url + "?download=1")
                                        if session == store.sessionID && current == photo.id { exported = file }
                                    } catch {
                                        await store.handle(error)
                                        if session == store.sessionID { problem = Failure.message(error) }
                                    }
                                }
                            }.disabled(fetching)
                            if let albumID {
                                Button("Выше в альбоме") { update(["action":"move","albumId":.s(albumID),"direction":"up"]) }
                                Button("Ниже в альбоме") { update(["action":"move","albumId":.s(albumID),"direction":"down"]) }
                            }
                            if let links = photo.calendarLinks, !links.isEmpty {
                                ForEach(links.indices,id:\.self) { i in
                                    let link = links[i]
                                    Button("К событию " + Dates.label(link.occurrenceStart)) {
                                        guard !fetching else { return }
                                        let session = store.sessionID
                                        fetching = true
                                        Task {
                                            defer { fetching = false }
                                            do {
                                                let route = try await store.repository.calendarRoute(photoID:photo.id,link:link)
                                                guard session == store.sessionID, current == photo.id, visible else { return }
                                                dismiss()
                                                nav.go(route)
                                            } catch {
                                                guard session == store.sessionID, current == photo.id, visible else { return }
                                                await store.handle(error)
                                                problem = Failure.message(error)
                                            }
                                        }
                                    }.disabled(fetching)
                                }
                            }
                            ForEach(photo.tripIds ?? [],id:\.self) { trip in
                                Button(albums.first { $0.tripId == trip }?.tripTitle ?? "К путешествию") {
                                    dismiss()
                                    nav.go(SpaceRoute(tab:.collection,destination:.trip(trip)))
                                }
                            }
                            if Permission.mayCover(photo, membership: store.membership) {
                                Button("Сделать фоном счётчика дней у обоих") {
                                    Task { await apply { try await store.change(.mine, .patch, ["action":"set_cover","photoId":.s(photo.id)]) } }
                                }
                            }
                            if !photo.isMine && photo.visibility == "shared" {
                                Button("Пожаловаться", systemImage: "flag") { reporting = SafetyTarget(kind: "photo", id: photo.id) }
                            }
                            if Permission.mayPublish(photo) || (photo.isMine && photo.visibility == "shared") { Button(photo.visibility == "private" ? "Открыть партнёру" : "Сделать личной") { confirm = true } }
                            ForEach(albums.filter { $0.visibility == photo.visibility }) { album in
                                let linked = photo.albumIds?.contains(album.id) == true
                                Button((linked ? "Убрать из · " : "Добавить в · ") + album.title) {
                                    update(["action":"album-link","albumId":.s(album.id),"operation":linked ? "remove" : "add"])
                                }
                                if !linked, let source = albumID, photo.albumIds?.contains(source) == true {
                                    Button("Перенести в · " + album.title) {
                                        Task { await apply {
                                            try await store.transferPhoto(photo.id, from:source,to:album.id)
                                        } }
                                    }
                                }
                                if linked {
                                    Button("Обложка · " + album.title) {
                                        Task { await apply { try await store.change(.albums, .patch, ["id":.s(album.id),"coverPhotoId":.s(photo.id)]) } }
                                    }
                                }
                            }
                        } label: { Label("Действия", systemImage: "ellipsis.circle").frame(width: 44, height: 44) }
                        if photo.isMine {
                            DeleteButton(title: "Удалить фотографию", queuesOffline: true) { try await store.remove(.photos, id: photo.id); dismiss() }
                        }
                    }.font(.title2).labelStyle(.iconOnly).padding().disabled(store.readOnly)
                }
            }.background(Ink.paper.ignoresSafeArea()).preferredColorScheme(.dark)
            .sheet(item: $reporting) { ReportSheet(target: $0) }
            .toolbar { Button("Готово") { dismiss() }.accessibilityIdentifier("photo.close") }
            .onAppear {
                NativeTrace.record(.viewerOpen)
            }
            .onDisappear {
                NativeTrace.record(.viewerClose)
                #if TWO_MOCK
                Platform.simulatePressureIfNeeded()
                #endif
            }
            .sheet(item:$exported) { file in FilePreview(file:file) }
            .onAppear { visible = true }
            .onDisappear { visible = false }
            .sheet(item: $edited) { item in PhotoEdit(photo: item, close: { dismiss() }) }
            .confirmationDialog("Изменить доступ к снимку?", isPresented: $confirm, titleVisibility: .visible) {
                if let photo {
                    let share = photo.visibility == "private"
                    Button(share ? "Показать партнёру" : "Сделать личной") {
                        update(["action":"visibility", "visibility":share ? "shared" : "private",
                                "confirmShare":.flag(share), "confirmPrivate":.flag(!share)])
                    }
                }
            } message: { Text("При смене доступа снимок будет снят с обложек и исключён из альбомов.") }
        }
    }

    private func update(_ fields: Fields) {
        let id = current
        Task { await apply { try await store.change(.photos, .patch, fields.merging(["id":.s(id)]) { _, new in new }) } }
    }

    private func apply(_ work: () async throws -> Void) async {
        do { try await work(); dismiss() } catch { problem = Failure.message(error) }
    }
}

private struct PhotoEdit: View {
    @Environment(Store.self) var store
    let photo: Photo
    let close: () -> Void
    @State private var caption = ""
    @State private var date = Date()
    @State private var dated = false
    var body: some View {
        Editor(title: "О снимке", save: {
            try await store.change(.photos, .patch, ["id":.s(photo.id),"caption":.s(caption),
                                                     "takenAt":dated ? .s(Dates.instant(date)) : .null])
            close()
        }) {
            TextField("Подпись", text: $caption, axis: .vertical)
            Toggle("Указать дату", isOn: $dated)
            if dated { DatePicker("Дата", selection: $date, displayedComponents: .date) }
        }.onAppear {
            caption = photo.caption
            if let taken = Dates.parse(photo.takenAt) { date = taken; dated = true }
        }
    }
}
