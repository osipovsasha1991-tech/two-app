import Capacitor
import Foundation
import UIKit

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@objc(TwoAPI)
final class TwoAPI: CAPPlugin, CAPBridgedPlugin {
    let identifier = "TwoAPI"
    let jsName = "TwoAPI"
    let pluginMethods = [
        CAPPluginMethod(name: "environment", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exportFile", returnType: CAPPluginReturnPromise)
    ]

    #if DEBUG
    private let origin = "https://stage.only-two.ru"
    #else
    private let origin = "https://only-two.ru"
    #endif

    @objc func environment(_ call: CAPPluginCall) {
        call.resolve(["origin": origin])
    }

    private let sessions = SessionStore()
    private let transport: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 45
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }()

    // Only fixed TWO endpoints. Never accept a destination, cookies or arbitrary headers from JS.
    private func send(_ call: CAPPluginCall, method: String) async throws -> (Data, HTTPURLResponse) {
        guard ["GET", "POST", "PATCH", "DELETE", "PUT"].contains(method),
              let path = call.getString("path"),
              path.range(of: #"^/api/(auth|calendar|couples|home|notifications|profile)(/[A-Za-z0-9-]+)*(\?[^#\s]*)?$"#,
                         options: .regularExpression) != nil,
              let url = URL(string: origin + path), url.host == URL(string: origin)?.host,
              url.path != "/api/notifications/push-subscription" else { throw URLError(.badURL) }

        let previous = try await sessions.current()
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue(origin, forHTTPHeaderField: "Origin")
        #if DEBUG
        // Optional per-run Xcode environment for the existing staging proxy.
        // Never put values in build settings, plist, JS or a shared scheme.
        let env = ProcessInfo.processInfo.environment
        if let user = env["TWO_STAGE_USER"], let password = env["TWO_STAGE_PASSWORD"] {
            let basic = Data("\(user):\(password)".utf8).base64EncodedString()
            request.setValue("Basic \(basic)", forHTTPHeaderField: "Authorization")
        }
        #endif
        if let previous {
            request.setValue("two_session=\(previous)", forHTTPHeaderField: "Cookie")
        }
        if let zone = call.getString("timeZone"), TimeZone(identifier: zone) != nil {
            request.setValue(zone, forHTTPHeaderField: "X-Two-Time-Zone")
        }
        if let body = call.getString("body"), method != "GET" {
            if let type = call.getString("multipart") {
                guard method == "POST",
                      url.path.range(of: #"^/api/couples/trips/bookings/[a-f0-9-]{36}/attachments$"#,
                                     options: .regularExpression) != nil,
                      type.range(of: #"^multipart/form-data; boundary=[A-Za-z0-9-]{1,70}$"#,
                                 options: .regularExpression) != nil,
                      let file = Data(base64Encoded: body), file.count <= 20 * 1024 * 1024 + 131072 else {
                    throw URLError(.dataLengthExceedsMaximum)
                }
                request.setValue(type, forHTTPHeaderField: "Content-Type")
                request.httpBody = file
            } else {
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = Data(body.utf8)
            }
        }
        let (data, reply) = try await transport.data(for: request)
        guard let response = reply as? HTTPURLResponse, response.url == url else {
            throw URLError(.badServerResponse)
        }
        if response.mimeType == "application/json" {
            try await sessions.update(response, previous: previous)
        }
        return (data, response)
    }

    private func imageURL(_ reply: HTTPURLResponse) -> URL? {
        guard reply.statusCode == 302, let location = reply.value(forHTTPHeaderField: "Location"),
              let url = URL(string: location), url.scheme == "https", url.host == "s3.twcstorage.ru",
              url.port == nil, url.user == nil, url.password == nil else { return nil }
        return url
    }

    @objc func request(_ call: CAPPluginCall) {
        Task {
            do {
                let (data, reply) = try await send(call, method: call.getString("method") ?? "GET")
                if let url = imageURL(reply) {
                    call.resolve(["status": reply.statusCode, "imageURL": url.absoluteString])
                } else if reply.mimeType == "application/json", let json = String(data: data, encoding: .utf8) {
                    call.resolve(["status": reply.statusCode, "json": json])
                } else {
                    call.reject("Неожиданный ответ TWO.")
                }
            } catch {
                call.reject("Запрос TWO не выполнен.")
            }
        }
    }

    @objc func exportFile(_ call: CAPPluginCall) {
        guard let path = call.getString("path"),
              path.range(of: #"^/api/couples/(photos|trips/attachments)/[a-f0-9-]{36}(\?download=1)?$"#,
                         options: .regularExpression) != nil else {
            call.reject("Недопустимый адрес файла.")
            return
        }
        Task {
            do {
                var (data, response) = try await send(call, method: "GET")
                if let url = imageURL(response) {
                    // New request, no Origin or session header sent to object storage.
                    let (bytes, reply) = try await transport.data(from: url)
                    guard let http = reply as? HTTPURLResponse else { throw URLError(.badServerResponse) }
                    (data, response) = (bytes, http)
                }
                let extensions = ["application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png",
                                  "image/webp": "webp", "image/heic": "heic", "image/heif": "heif"]
                guard response.statusCode == 200, let ext = extensions[response.mimeType ?? ""],
                      !data.isEmpty, data.count <= 40 * 1024 * 1024 else { throw URLError(.badServerResponse) }
                let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                    .appendingPathExtension(ext)
                try data.write(to: file, options: [.atomic, .completeFileProtection])
                await present(file, call: call)
            } catch {
                call.reject("Файл недоступен.")
            }
        }
    }

    @MainActor private func present(_ file: URL, call: CAPPluginCall) {
        guard let controller = bridge?.viewController, controller.presentedViewController == nil else {
            try? FileManager.default.removeItem(at: file)
            call.reject("Закройте открытое окно.")
            return
        }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = controller.view
        sheet.popoverPresentationController?.sourceRect = controller.view.bounds
        sheet.completionWithItemsHandler = { _, _, _, error in
            try? FileManager.default.removeItem(at: file)
            if error == nil { call.resolve() } else { call.reject("Не удалось открыть файл.") }
        }
        controller.present(sheet, animated: true)
    }
}
