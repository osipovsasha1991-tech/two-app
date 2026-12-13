import Foundation

// A single signed multipart form at a time. Never attach TWO cookies, follow
// redirects or persist a second copy of the user's photos to local storage.
actor ImageTransfer {
    private var id: String?
    private var request: URLRequest?
    private var size = 0
    private var body = Data()
    private var task: Task<Void, Error>?

    func start(_ id: String, target: String, type: String, size: Int) throws {
        guard self.id == nil, UUID(uuidString: id) != nil,
              size > 0, size <= 40 * 1024 * 1024 + 131072,
              type.range(of: #"^multipart/form-data; boundary=[A-Za-z0-9-]{1,70}$"#,
                         options: .regularExpression) != nil,
              let url = URL(string: target), url.scheme == "https", url.host == "s3.twcstorage.ru",
              url.user == nil, url.password == nil, url.port == nil,
              url.query == nil, url.fragment == nil, url.path.count > 1 else { throw URLError(.badURL) }
        var upload = URLRequest(url: url, timeoutInterval: 240)
        upload.httpMethod = "POST"
        upload.setValue(type, forHTTPHeaderField: "Content-Type")
        self.request = upload
        self.id = id
        self.size = size
        body.reserveCapacity(size)
    }

    func append(_ id: String, encoded: String) throws {
        guard id == self.id, task == nil, encoded.utf8.count <= 700000,
              let data = Data(base64Encoded: encoded), !data.isEmpty,
              data.count <= 512 * 1024, body.count + data.count <= size else {
            throw URLError(.dataLengthExceedsMaximum)
        }
        body.append(data)
    }

    func cancel(_ id: String) {
        guard self.id == id else { return }
        task?.cancel()
        task = nil
        request = nil
        self.id = nil
        body = Data()
    }

    func upload(_ id: String, transport: URLSession, progress: @escaping @Sendable (Int) -> Void) async throws {
        guard self.id == id, task == nil, let request, body.count == size else { throw URLError(.badURL) }
        let bytes = body
        let job = Task<Void, Error> {
            let (_, response) = try await transport.upload(for: request, from: bytes,
                                                           delegate: UploadProgress(progress))
            guard let http = response as? HTTPURLResponse, http.url == request.url,
                  (200..<300).contains(http.statusCode) else { throw URLError(.badServerResponse) }
        }
        task = job
        defer { cancel(id) }
        try await job.value
    }
}

private final class UploadProgress: NSObject, URLSessionTaskDelegate {
    private let progress: @Sendable (Int) -> Void
    init(_ progress: @escaping @Sendable (Int) -> Void) { self.progress = progress }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
                    totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        if totalBytesExpectedToSend > 0 {
            progress(min(99, Int(totalBytesSent * 100 / totalBytesExpectedToSend)))
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
