import Foundation
import Observation

struct ChatAttachment: Identifiable {
    let id = UUID()
    let name: String
    let data: Data
}

// RAM only. One transaction at a time, never allocate another client ID after a lost response.
@Observable @MainActor
final class ChatDraft {
    var text = ""
    var reply: ChatMessage?
    var files = [ChatAttachment]()
    private(set) var pending: Outgoing?
    private(set) var uploading = 0
    private(set) var busy = false
    var frozen: Bool { pending != nil || busy }

    func add(_ file: ChatAttachment, duration:Double? = nil) throws {
        guard !frozen else { throw Failure.busy }
        _ = try ChatRules.mime(file.name)
        try ChatRules.check(files.map(\.data.count)+[file.data.count],duration:duration)
        files.append(file)
    }

    private func clean(_ api:ChatAPI,_ id:String,_ ids:[String]) async {
        await Task { for file in ids { try? await api.cancel(id,file) } }.value
    }

    func discard(_ api:ChatAPI,_ id:String) async {
        guard !busy else { return }
        let ids = pending?.files ?? []
        finishAttempt()
        await clean(api,id,ids)
    }

    func reset() {
        text = ""
        finishAttempt()
    }

    // Text entered while the network request was running belongs to the next message.
    private func finishAttempt() {
        pending = nil; files.removeAll(); reply = nil
    }

    private func restoreText(_ original:String) {
        guard !original.isEmpty else { return }
        text = text.isEmpty ? original : original + "\n" + text
    }

    func submit(_ api:ChatAPI, _ id:String, card:CardRef? = nil) async throws -> ChatMessage {
        guard !busy else { throw Failure.busy }
        busy = true
        defer { busy = false; uploading = 0 }
        if let attempt = pending {
            // Search the current window before an explicit retry. The server also deduplicates
            // by conversation + sender + clientMessageId if the original is outside the window.
            let page = try await api.page(id)
            guard !page.archived else { throw ChatFault.archived }
            if let match = page.messages.first(where:{ $0.mine && $0.clientMessageId == attempt.clientID }) {
                finishAttempt()
                return match
            }
        } else {
            guard ChatRules.valid(text,card:card,files:!files.isEmpty) else { throw Failure.input("Проверьте текст сообщения.") }
            try ChatRules.check(files.map(\.data.count))
            var draft = Outgoing(clientID:UUID().uuidString.lowercased(),text:text,reply:reply?.id,card:card)
            text = ""
            do {
                for file in files {
                    try Task.checkCancellation()
                    uploading += 1
                    let key = try await api.upload(id,client:draft.clientID,name:file.name,bytes:file.data)
                    draft.files.append(key)
                }
                try Task.checkCancellation()
                _ = try draft.body()
                pending = draft
            } catch {
                restoreText(draft.text)
                await clean(api,id,draft.files)
                throw error
            }
        }
        guard let attempt = pending else { throw CancellationError() }
        do {
            if let ref = attempt.card {
                guard try await api.resolve(id,[ref])[ref]?.ref == ref else { throw Failure.missing }
            }
            let message = try await api.send(id,attempt)
            finishAttempt()
            return message
        } catch {
            // Transport, decoding, cancellation and server failures leave acceptance unknown.
            switch error as? Failure {
            case .input, .missing, .conflict, .http(400), .http(413), .http(415), .http(422):
                pending = nil
                restoreText(attempt.text)
                await clean(api,id,attempt.files)
            default: break
            }
            throw error
        }
    }
}

extension ChatDraft {
    func enqueue(_ store:Store, room:String, scope:Scope) async throws {
        guard !frozen, store.chat?.scope == scope, UUID(uuidString:room) != nil,
              ChatRules.valid(text,files:!files.isEmpty) else { throw Failure.invalid }
        busy = true
        defer { busy = false }
        let original = text
        var fields:Fields = ["conversation":.s(room),"text":.s(original)]
        if let reply { fields["replyId"] = .s(reply.id) }
        let parts = try files.map { file in
            (file.name,MediaFile(bytes:file.data,type:try ChatRules.mime(file.name)))
        }
        text = ""
        do {
            try await store.submit(path:PendingWrite.messages,method:.post,body:fields,uploads:parts)
            finishAttempt()
        } catch {
            if store.chat?.scope == scope { restoreText(original) }
            throw error
        }
    }
}
