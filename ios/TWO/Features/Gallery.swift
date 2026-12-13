import SwiftUI
import PhotosUI
import UniformTypeIdentifiers
import ImageIO

struct Picture: View {
    @Environment(Store.self) var store
    let path: String
    @State private var image: UIImage?
    @State private var failed = false
    @State private var retry = 0

    var body: some View {
        GeometryReader { proxy in
            ZStack {
                Ink.leaf.opacity(0.1)
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                        .frame(width: proxy.size.width, height: proxy.size.height).clipped()
                } else if failed {
                    Button("Загрузить снова", systemImage: "arrow.clockwise") { retry += 1 }
                        .labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
                } else { ProgressView() }
            }
        }
        .task(id: path + String(retry) + String(store.successes)) {
            failed = false; image = nil
            do {
                let file = try await store.repository.picture(path)
                guard let source = CGImageSourceCreateWithData(file.bytes as CFData, nil) else { throw Failure.invalid }
                let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
                    kCGImageSourceCreateThumbnailWithTransform:true, kCGImageSourceThumbnailMaxPixelSize:1200]
                guard let raster = CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary) else { throw Failure.invalid }
                if !Task.isCancelled { image = UIImage(cgImage: raster) }
            } catch { failed = true; await store.handle(error) }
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
    @State private var loading = true
    @State private var error: String?
    @State private var addAlbum = false
    @State private var upload = false
    @State private var editing: Album?
    @State private var selected: Photo?
    @State private var version = UUID()

    private var album: Album? { albums.first { $0.id == albumID } }
    private var queryID: String { [scope, search, String(favorites), String(store.revision)].joined(separator: "|") }

    var body: some View {
        Page {
            if albumID == nil { header }
            if loading && photos.isEmpty { Skeleton() }
            else if let error { RetryView(message: error) { await reload() } }
            else if photos.isEmpty {
                ContentUnavailableView("Здесь будут фотографии", systemImage: "photo.on.rectangle",
                                       description: Text("Добавьте снимок или измените фильтр."))
            } else {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 5)], spacing: 5) {
                    ForEach(photos) { photo in
                        Button { selected = photo } label: {
                            Picture(path: photo.thumbnailUrl ?? photo.url).aspectRatio(1, contentMode: .fit)
                                .clipShape(RoundedRectangle(cornerRadius: 12))
                                .overlay(alignment: .bottomTrailing) {
                                    if photo.isFavorite { Image(systemName: "heart.fill").foregroundStyle(.white).shadow(radius: 3).padding(8) }
                                }
                        }.accessibilityLabel(photo.caption.isEmpty ? "Фотография" : photo.caption)
                        .accessibilityIdentifier("photo." + photo.id)
                    }
                }
                if cursor != nil { Button("Показать ещё") { Task { await reload(more: true) } }.disabled(loading) }
            }
        }
        .navigationTitle(album?.title ?? "Фото")
        .searchable(text: $search, prompt: "Поиск по подписям")
        .toolbar {
            Button(favorites ? "Все снимки" : "Избранное", systemImage: favorites ? "heart.fill" : "heart") { favorites.toggle() }
            Button("Добавить фотографии", systemImage: "plus") { upload = true }.disabled(store.offline || (albumID != nil && album == nil))
            if let album, album.isMine { Button("Изменить альбом", systemImage: "pencil") { editing = album } }
        }
        .task(id: queryID) {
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
        .onChange(of: nav.photoID) { _, _ in openRequested() }
        .sheet(isPresented: $addAlbum) { AlbumEditor(album: nil) }
        .sheet(item: $editing) { AlbumEditor(album: $0) }
        .sheet(isPresented: $upload) { PhotoUploader(album: album) }
        .fullScreenCover(item: $selected) { photo in
            PhotoViewer(photos: photos, albums: albums, initial: photo.id, albumID: albumID)
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 16) {
            NavigationLink(value: Destination.module(.memory)) { Row(icon: "book.closed", title: "Воспоминания").card() }
            HStack {
                Text("Альбомы").editorial().accessibilityIdentifier("albums.title")
                Spacer()
                Button("Создать альбом", systemImage: "folder.badge.plus") { addAlbum = true }
                    .labelStyle(.iconOnly).frame(width: 44, height: 44)
            }
            ScrollView(.horizontal) {
                LazyHStack {
                    ForEach(albums) { album in
                        NavigationLink(value: Destination.gallery(album.id)) {
                            VStack(alignment: .leading, spacing: 6) {
                                if let cover = album.coverUrl {
                                    Picture(path: cover).frame(width: 142, height: 110).clipShape(RoundedRectangle(cornerRadius: 16))
                                } else {
                                    Image(systemName: album.tripId == nil ? "photo.stack" : "airplane")
                                        .font(.largeTitle).frame(width: 142, height: 110)
                                        .background(Ink.surface, in: RoundedRectangle(cornerRadius: 16))
                                }
                                Label(album.title, systemImage: album.visibility == "private" ? "lock" : "person.2")
                                    .font(.subheadline).lineLimit(2)
                            }.frame(width: 142, alignment: .leading)
                        }.accessibilityIdentifier("album." + album.id)
                    }
                }
            }.scrollIndicators(.hidden)
            Picker("Видимость", selection: $scope) {
                Text("Все").tag(""); Text("Личные").tag("private"); Text("Общие").tag("shared"); Text("Поездки").tag("trips")
            }.pickerStyle(.segmented)
        }
    }

    private func openRequested() {
        guard let id = nav.photoID, let photo = photos.first(where: { $0.id == id }) else { return }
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
        if favorites { params["favorite"] = "1" }
        if more { params["cursor"] = cursor }
        do {
            let folders: AlbumList = try await store.repository.get(.albums)
            let page: PhotoPage = try await store.repository.get(.photos, query: params)
            guard version == request, !Task.isCancelled else { return }
            albums = folders.albums
            let seen = Set(photos.map(\.id))
            photos = more ? photos + page.photos.filter { !seen.contains($0.id) } : page.photos
            cursor = page.nextCursor
            openRequested()
        } catch is CancellationError {} catch {
            if version == request { self.error = Failure.message(error); await store.handle(error) }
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
            TextField("Название", text: $name)
            TextField("Описание", text: $notes, axis: .vertical)
            FieldsForm(data: $dates).date("startsOn","С")
            FieldsForm(data: $dates).date("endsOn","По")
            if album == nil && calendarEventID == nil { Toggle("Общий с партнёром", isOn: $shared) }
            if let album {
                DeleteButton(title: "Удалить альбом") {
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

struct PhotoUploader: View {
    @Environment(Store.self) var store
    let album: Album?
    var entryID: String? = nil
    @State private var selection: [PhotosPickerItem] = []
    @State private var files = [MediaFile]()
    @State private var camera = false
    @State private var caption = ""
    @State private var date = Date()
    @State private var useDate = false
    @State private var shared = false
    @State private var consent = false
    @State private var events = [Event]()
    @State private var eventID = ""
    @State private var message = ""
    @State private var picking = false

    private var publish: Bool { album.map { $0.visibility == "shared" } ?? shared }

    var body: some View {
        Editor(title: "Фотографии", action: "Загрузить", valid: !picking && !files.isEmpty && (!publish || consent), save: save) {
            Section {
                PhotosPicker(selection: $selection, maxSelectionCount: 5, matching: .images, preferredItemEncoding: .current) {
                    Label("Выбрать в Фото", systemImage: "photo.stack")
                }
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button("Сделать снимок", systemImage: "camera") { camera = true }
                }
                if picking { ProgressView("Получаем снимки") }
                if !files.isEmpty { Text("Выбрано · \(files.count)") }
                if !message.isEmpty { Text(message).foregroundStyle(.secondary) }
            } footer: { Text("JPEG, PNG, WebP, HEIC и HEIF. До 5 файлов, по 40 МБ, всего до 120 МБ.") }
            TextField("Подпись", text: $caption, axis: .vertical)
            Toggle("Указать дату", isOn: $useDate)
            if useDate { DatePicker("Снято", selection: $date, displayedComponents: .date) }
            if let album { Text("Альбом · " + album.title) }
            else { Toggle("Общие с партнёром", isOn: $shared) }
            if publish {
                Toggle("Разрешаю показать снимки партнёру", isOn: $consent)
                Picker("Событие месяца", selection: $eventID) {
                    Text("Без привязки").tag("")
                    ForEach(events, id: \.key) { Text($0.title + " · " + Dates.label($0.occurrenceStart)).tag($0.key) }
                }
            }
        }
        .fullScreenCover(isPresented: $camera) { Camera { files = [$0] }.ignoresSafeArea() }
        .task(id: selection) {
            guard !selection.isEmpty else { return }
            picking = true; files = []; message = ""
            defer { picking = false }
            do {
                var next = [MediaFile]()
                for item in selection {
                    guard let data = try await item.loadTransferable(type: Data.self) else { throw Failure.invalid }
                    let file = try MediaFile.photo(data)
                    next.append(file)
                    if next.reduce(0, { $0 + $1.bytes.count }) > 120 * 1024 * 1024 { throw Failure.http(413) }
                }
                if !Task.isCancelled { files = next }
            } catch { message = Failure.message(error) }
        }
        .task(id: Dates.day(date)) {
            let response = try? await store.repository.events(month: date)
            events = response?.value.events.filter { $0.scope == "couple" && $0.automatic != true } ?? []
        }
    }

    private func save() async throws {
        var meta: Fields = ["visibility":publish ? "shared" : "private", "confirmShare":.flag(publish && consent)]
        if let entryID { meta["entryId"] = .s(entryID) }
        if let album { meta["albumId"] = .s(album.id) }
        if publish, let event = events.first(where: { $0.key == eventID }) {
            meta["calendarEventId"] = .s(event.id)
            if event.recurrence?.frequency != "none" { meta["occurrenceStart"] = .s(event.anchor) }
        }
        try await store.mutation {
            while let file = files.first {
                message = "Осталось загрузить · \(files.count)"
                try await store.client.image(file, target: .gallery(meta), caption: caption, takenAt: useDate ? date : nil)
                files.removeFirst()
            }
        }
    }
}

struct PhotoViewer: View {
    @Environment(Store.self) var store
    @Environment(\.dismiss) var dismiss
    let photos: [Photo]
    let albums: [Album]
    let initial: String
    let albumID: String?
    @State private var current = ""
    @State private var edited: Photo?
    @State private var confirm = false
    @State private var problem: String?
    private var photo: Photo? { photos.first { $0.id == current } }

    var body: some View {
        NavigationStack {
            VStack {
                TabView(selection: $current) {
                    ForEach(photos) { item in
                        FullImage(path: item.url, label: item.caption).tag(item.id)
                    }
                }.tabViewStyle(.page(indexDisplayMode: .never))
                if let photo {
                    Text(photo.caption).font(.headline).padding(.horizontal)
                    Text(Dates.label(photo.takenAt)).font(.caption)
                    if let problem { Text(problem) }
                    HStack(spacing: 32) {
                        Button(photo.isFavorite ? "Убрать из избранного" : "В избранное", systemImage: photo.isFavorite ? "heart.fill" : "heart") {
                            update(["isFavorite":.flag(!photo.isFavorite)])
                        }
                        Button("Изменить", systemImage: "pencil") { edited = photo }
                        Menu {
                            if let albumID {
                                Button("Выше в альбоме") { update(["action":"move","albumId":.s(albumID),"direction":"up"]) }
                                Button("Ниже в альбоме") { update(["action":"move","albumId":.s(albumID),"direction":"down"]) }
                            }
                            if Permission.mayCover(photo, membership: store.membership) {
                                Button("Обложка пары") {
                                    Task { await apply { try await store.change(.mine, .patch, ["action":"set_cover","photoId":.s(photo.id)]) } }
                                }
                            }
                            if Permission.mayPublish(photo) || (photo.isMine && photo.visibility == "shared") { Button(photo.visibility == "private" ? "Открыть партнёру" : "Сделать личной") { confirm = true } }
                            ForEach(albums.filter { $0.visibility == photo.visibility }) { album in
                                let linked = photo.albumIds?.contains(album.id) == true
                                Button((linked ? "Убрать из · " : "Добавить в · ") + album.title) {
                                    update(["action":"album-link","albumId":.s(album.id),"operation":linked ? "remove" : "add"])
                                }
                                if linked {
                                    Button("Обложка · " + album.title) {
                                        Task { await apply { try await store.change(.albums, .patch, ["id":.s(album.id),"coverPhotoId":.s(photo.id)]) } }
                                    }
                                }
                            }
                        } label: { Label("Действия", systemImage: "ellipsis.circle") }
                        if photo.isMine {
                            DeleteButton(title: "Удалить фотографию") { try await store.remove(.photos, id: photo.id); dismiss() }
                        }
                    }.font(.title2).labelStyle(.iconOnly).padding().disabled(store.offline)
                }
            }.background(Color.black).preferredColorScheme(.dark)
            .toolbar { Button("Готово") { dismiss() }.accessibilityIdentifier("photo.close") }
            .onAppear { if current.isEmpty { current = initial } }
            .sheet(item: $edited) { item in PhotoEdit(photo: item, close: { dismiss() }) }
            .confirmationDialog("Изменить доступ к снимку?", isPresented: $confirm, titleVisibility: .visible) {
                if let photo {
                    let share = photo.visibility == "private"
                    Button(share ? "Показать партнёру" : "Сделать личной") {
                        update(["action":"visibility", "visibility":share ? "shared" : "private",
                                "confirmShare":.flag(share), "confirmPrivate":.flag(!share)])
                    }
                }
            }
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
