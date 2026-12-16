import AVFoundation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

enum ChatMedia {
    static func temporary(_ ext:String) -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("two-export-"+UUID().uuidString).appendingPathExtension(ext)
    }

    static func inspect(_ url:URL) async throws -> (ChatAttachment,Double?) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let name = url.lastPathComponent
        let mime = try ChatRules.mime(name)
        let file = try FileHandle(forReadingFrom:url)
        defer { try? file.close() }
        guard let data = try file.read(upToCount:8*ChatRules.mib+1) else { throw Failure.invalid }
        try ChatRules.check([data.count])
        var duration:Double?
        if mime.hasPrefix("video/") || mime.hasPrefix("audio/") {
            // Unsupported WebM containers are inspected on the server.
            if let time = try? await AVURLAsset(url:url).load(.duration) { duration = time.seconds }
        }
        try ChatRules.check([data.count],duration:duration)
        return (ChatAttachment(name:name,data:data),duration)
    }
}

private struct ChatPicked: Transferable {
    let file: ChatAttachment
    let duration: Double?
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType:.image) { item in try await read(item.file) }
        FileRepresentation(importedContentType:.movie) { item in try await read(item.file) }
    }
    static func read(_ url:URL) async throws -> Self {
        let (file,duration) = try await ChatMedia.inspect(url)
        return Self(file:file,duration:duration)
    }
}

@MainActor @Observable
private final class VoiceMemo {
    private var recorder: AVAudioRecorder?
    var recording = false
    var started = Date()
    var requesting = false
    private var attempt = UUID()

    func start() async throws {
        guard !recording && !requesting else { return }
        requesting = true
        defer { requesting = false }
        let current = attempt
        guard await AVAudioApplication.requestRecordPermission() else {
            throw Failure.input("Разрешите доступ к микрофону в настройках iPhone.")
        }
        guard current == attempt, !Task.isCancelled else { return }
        let session = AVAudioSession.sharedInstance()
        let url = ChatMedia.temporary("m4a")
        do {
            try session.setCategory(.playAndRecord,mode:.default,options:[.defaultToSpeaker])
            try session.setActive(true)
            let audio = try AVAudioRecorder(url:url,settings:[
                AVFormatIDKey:kAudioFormatMPEG4AAC, AVSampleRateKey:24000, AVNumberOfChannelsKey:1, AVEncoderBitRateKey:64000
            ])
            guard audio.prepareToRecord() else { throw Failure.unavailable }
            try FileManager.default.setAttributes([.protectionKey:FileProtectionType.complete],ofItemAtPath:url.path)
            guard audio.record(forDuration:600) else { throw Failure.unavailable }
            recorder = audio
            started = Date()
            recording = true
        } catch {
            try? FileManager.default.removeItem(at:url)
            try? session.setActive(false,options:.notifyOthersOnDeactivation)
            throw error
        }
    }

    func stop(keep:Bool = false) throws -> ChatAttachment? {
        attempt = UUID()
        guard let audio = recorder else { return nil }
        recording = false
        recorder = nil
        audio.stop()
        try? AVAudioSession.sharedInstance().setActive(false,options:.notifyOthersOnDeactivation)
        defer { try? FileManager.default.removeItem(at:audio.url) }
        guard keep else { return nil }
        return ChatAttachment(name:"Голосовое сообщение.m4a",data:try Data(contentsOf:audio.url))
    }
}

struct ChatFileButton: View {
    let draft: ChatDraft
    @Binding var issue:String?
    let share: () -> Void
    @Environment(\.scenePhase) private var phase
    @State private var importing = false
    @State private var choosing = false
    @State private var items = [PhotosPickerItem]()
    @State private var voice = VoiceMemo()
    @State private var reading: Task<Void,Never>?

    var body: some View {
        Group {
            if voice.recording {
                Button("Отмена",role:.cancel) { _ = try? voice.stop() }
                Text(voice.started,style:.timer).font(.caption.monospacedDigit()).accessibilityLabel("Идёт запись")
                Button("Готово",systemImage:"stop.circle") { finish() }.tint(Ink.danger)
                    .task {
                        do { try await Task.sleep(for:.seconds(600)); finish() } catch {}
                    }
            } else if reading != nil {
                Button("Отменить выбор") { reading?.cancel() }
            } else {
                Menu {
                    if draft.files.isEmpty { Button("Из TWO",systemImage:"square.stack") { share() } }
                    Button("Фото и видео",systemImage:"photo") { choosing = true }
                    Button("Файлы",systemImage:"doc") { importing = true }
                    Button("Голосовое сообщение",systemImage:"mic") {
                        Task { do { try await voice.start() } catch { issue = Failure.message(error) } }
                    }
                    #if TWO_MOCK
                    if ProcessInfo.processInfo.arguments.contains("--chat-file") {
                        Button("Тестовый файл") {
                            do { try draft.add(ChatAttachment(name:"Маршрут.txt",data:Data("Встреча в парке".utf8))) }
                            catch { issue = Failure.message(error) }
                        }
                    }
                    #endif
                } label: {
                    Image(systemName:"plus.circle").font(.title2).frame(width:44,height:44)
                }.accessibilityLabel("Добавить").accessibilityIdentifier("chat.plus")
                    .disabled(draft.frozen || voice.requesting || draft.files.count >= 10)
            }
        }
        .photosPicker(isPresented:$choosing,selection:$items,maxSelectionCount:max(1,10-draft.files.count),
                      selectionBehavior:.ordered,matching:.any(of:[.images,.videos]),preferredItemEncoding:.current)
        .onChange(of:items) { _,picked in
            guard !picked.isEmpty else { return }
            items = []
            read {
                for item in picked {
                    guard let photo = try await item.loadTransferable(type:ChatPicked.self) else { throw Failure.invalid }
                    try Task.checkCancellation()
                    try draft.add(photo.file,duration:photo.duration)
                }
            }
        }
        .fileImporter(isPresented:$importing,allowedContentTypes:ChatRules.types.keys.compactMap { UTType(filenameExtension:$0) },
                      allowsMultipleSelection:true) { result in
            read {
                for url in try result.get() {
                    let (file,duration) = try await ChatMedia.inspect(url)
                    try Task.checkCancellation()
                    try draft.add(file,duration:duration)
                }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for:AVAudioSession.interruptionNotification)) { _ in interrupt() }
        .onChange(of:phase) { _,value in if value == .background { interrupt() } }
        .onDisappear { interrupt(); reading?.cancel() }
    }

    private func read(_ action:@escaping @MainActor () async throws -> Void) {
        reading = Task { @MainActor in
            defer { reading = nil }
            do { try await action() }
            catch { if !Task.isCancelled { issue = Failure.message(error) } }
        }
    }

    private func finish() {
        do { if let file = try voice.stop(keep:true) { try draft.add(file) } }
        catch { issue = Failure.message(error) }
    }

    private func interrupt() {
        if voice.recording { issue = "Запись прервана. Запишите сообщение заново." }
        _ = try? voice.stop()
    }
}

struct ChatGallery:Identifiable {
    let id:String
    let photos:[ChatFile]
}

struct ChatThumbnail:View {
    let api:ChatAPI
    let id:String
    let file:ChatFile
    @State private var image:UIImage?

    var body:some View {
        Group {
            if let image { Image(uiImage:image).resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius:10)) }
            else { Image(systemName:"photo") }
        }.frame(maxHeight:140).accessibilityHidden(true)
        .task(id:file.id) {
            guard let data = try? await api.thumbnail(id,file),
                  let raster = try? await ImageDecode.raster(data,limit:440), !Task.isCancelled else { return }
            image = UIImage(cgImage:raster)
        }
    }
}

struct ChatLightbox:View {
    let api:ChatAPI
    let id:String
    let group:ChatGallery
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var selected = ""
    @State private var image:UIImage?
    @State private var link:URL?
    @State private var issue:String?
    @State private var retry = 0

    var body:some View {
        NavigationStack {
            TabView(selection:$selected) {
                ForEach(group.photos) { photo in
                    Group {
                        if selected == photo.id, let image {
                            ZoomImage(image:image,caption:photo.name)
                        } else if let issue {
                            RetryView(message:issue) { retry += 1 }
                        } else { ProgressView() }
                    }.tag(photo.id)
                }
            }.tabViewStyle(.page)
            .navigationTitle("Фото в сообщении").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement:.cancellationAction) { Button("Закрыть") { dismiss() } }
                ToolbarItem(placement:.primaryAction) { if let link { ShareLink(item:link) } }
            }
        }
        .onAppear { selected = group.id }
        .onDisappear { clear() }
        .task(id:selected+String(retry)) {
            clear()
            guard let file = group.photos.first(where:{ $0.id == selected }) else { return }
            do {
                let bytes = try await api.download(id,file)
                let raster = try await ImageDecode.raster(bytes,limit:4096)
                try Task.checkCancellation()
                guard selected == file.id, store.chat?.scope == api.scope else { return }
                let url = ChatMedia.temporary((file.name as NSString).pathExtension)
                image = UIImage(cgImage:raster)
                try bytes.write(to:url,options:[.atomic,.completeFileProtection])
                link = url
            } catch {
                if !Task.isCancelled { issue = Failure.message(error); await store.handle(error) }
            }
        }
    }
    private func clear() {
        if let link { try? FileManager.default.removeItem(at:link) }
        image = nil; link = nil; issue = nil
    }
}

struct ChatAudio:View {
    let api:ChatAPI
    let id:String
    let file:ChatFile
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var player:AVAudioPlayer?
    @State private var speed:Float = 1
    @State private var link:URL?
    @State private var issue:String?
    @State private var retry = 0

    var body:some View {
        NavigationStack {
            Page {
                Text(file.name).editorial()
                if let player {
                    TimelineView(.periodic(from:.now,by:0.25)) { _ in
                        VStack {
                            ProgressView(value:min(player.duration,player.currentTime),total:max(0.1,player.duration))
                            Button(player.isPlaying ? "Пауза" : "Слушать") {
                                if player.isPlaying { player.pause() }
                                else {
                                    do {
                                        let session = AVAudioSession.sharedInstance()
                                        try session.setCategory(.playback,mode:.spokenAudio)
                                        try session.setActive(true)
                                        if !player.play() { throw Failure.unavailable }
                                    } catch { issue = "Воспроизведение недоступно." }
                                }
                            }.buttonStyle(ForestButton())
                        }
                    }
                    Picker("Скорость",selection:$speed) {
                        Text("1×").tag(Float(1))
                        Text("1,5×").tag(Float(1.5))
                        Text("2×").tag(Float(2))
                    }.pickerStyle(.segmented).onChange(of:speed) { _,value in player.rate = value }
                } else if issue == nil { ProgressView() }
                if let issue {
                    Text(issue)
                    if link == nil { Button("Повторить") { retry += 1 } }
                }
                if let link { ShareLink(item:link) { Label("Сохранить или поделиться",systemImage:"square.and.arrow.up").minimumTapTarget() } }
            }
            .navigationTitle("Голосовое сообщение").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Закрыть") { dismiss() } }
        }
        .task(id:retry) {
            issue = nil
            do {
                let data = try await api.download(id,file)
                try Task.checkCancellation()
                guard store.chat?.scope == api.scope else { return }
                let url = ChatMedia.temporary((file.name as NSString).pathExtension)
                try data.write(to:url,options:[.atomic,.completeFileProtection])
                link = url
                guard let audio = try? AVAudioPlayer(data:data),audio.prepareToPlay() else {
                    issue = "iOS не распознала формат аудио. Можно сохранить файл."; return
                }
                audio.enableRate = true; player = audio
            } catch { if !Task.isCancelled { issue = Failure.message(error); await store.handle(error) } }
        }
        .onChange(of:phase) { _,value in if value != .active { player?.pause() } }
        .onReceive(NotificationCenter.default.publisher(for:AVAudioSession.interruptionNotification)) { _ in player?.pause() }
        .onDisappear {
            player?.stop(); player = nil
            try? AVAudioSession.sharedInstance().setActive(false,options:.notifyOthersOnDeactivation)
            if let link { try? FileManager.default.removeItem(at:link) }
        }
    }
}
