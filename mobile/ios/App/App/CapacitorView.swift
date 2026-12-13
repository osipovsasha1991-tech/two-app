import SwiftUI
import Capacitor
import WebKit

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        TwoViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

private final class TwoViewController: CAPBridgeViewController {
    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let configuration = super.webViewConfiguration(for: instanceConfiguration)
        configuration.websiteDataStore = .nonPersistent()
        return configuration
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(TwoAPI())
        let refresh = UIRefreshControl()
        refresh.tintColor = UIColor(red: 0.1, green: 0.26, blue: 0.19, alpha: 1)
        refresh.addTarget(self, action: #selector(pull), for: .valueChanged)
        webView?.scrollView.refreshControl = refresh
        webView?.scrollView.alwaysBounceVertical = true
        webView?.scrollView.keyboardDismissMode = .interactive
        let paper = UIColor(red: 248/255, green: 246/255, blue: 240/255, alpha: 1)
        webView?.backgroundColor = paper
        webView?.underPageBackgroundColor = paper
        NotificationCenter.default.addObserver(self, selector: #selector(resume),
                                               name: .twoDidUnlock, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(scaleText),
                                               name: UIContentSizeCategory.didChangeNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(closePreview),
                                               name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        scaleText()
    }

    @objc private func closePreview() {
        presentedViewController?.dismiss(animated: false)
    }

    @objc private func pull() {
        bridge?.triggerWindowJSEvent(eventName: "two:pull")
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
            self?.webView?.scrollView.refreshControl?.endRefreshing()
        }
    }

    @objc private func resume() {
        bridge?.triggerWindowJSEvent(eventName: "two:resume")
    }

    @objc private func scaleText() {
        let size = UIFontMetrics(forTextStyle: .body).scaledValue(for: 16)
        webView?.evaluateJavaScript("document.documentElement.style.fontSize = '\(size)px'")
    }
}
