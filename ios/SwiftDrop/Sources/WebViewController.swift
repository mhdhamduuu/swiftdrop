import UIKit
import WebKit

/// The whole native app: one edge-to-edge WKWebView loading the SwiftDrop web app,
/// plus the small native pieces a web page cannot get on its own in WKWebView:
///  - the iOS share sheet for received files (streamed from JS in 1 MiB base64 chunks),
///  - JS alert / confirm / prompt panels (WKWebView shows none unless asked),
///  - a touch-friendly offline screen with a retry button,
///  - external links opened in Safari.
/// Minimum iOS 14.3 — the first release whose WKWebView supports WebRTC.
final class WebViewController: UIViewController {
    private static let homeURL = URL(string: "https://swiftdrop.area-directory.workers.dev/")!
    private static let homeHost = "swiftdrop.area-directory.workers.dev"
    private static let bg = UIColor(red: 11.0 / 255.0, green: 18.0 / 255.0, blue: 32.0 / 255.0, alpha: 1.0)
    private static let accent = UIColor(red: 34.0 / 255.0, green: 211.0 / 255.0, blue: 238.0 / 255.0, alpha: 1.0)
    private static let ink = UIColor(red: 6.0 / 255.0, green: 34.0 / 255.0, blue: 43.0 / 255.0, alpha: 1.0)
    private static let textColor = UIColor(red: 232.0 / 255.0, green: 238.0 / 255.0, blue: 247.0 / 255.0, alpha: 1.0)
    private static let dimColor = UIColor(red: 142.0 / 255.0, green: 163.0 / 255.0, blue: 191.0 / 255.0, alpha: 1.0)

    private var webView: WKWebView!
    private var offlineView: UIView?

    // Native save bridge — every field below is touched on `saveQueue` only.
    private let saveQueue = DispatchQueue(label: "com.mhdhamduuu.swiftdrop.saves", qos: .userInitiated)
    private var openSaves: [String: (dir: URL, url: URL, handle: FileHandle)] = [:]
    private let incomingRoot: URL = {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("swiftdrop-incoming", isDirectory: true)
        try? FileManager.default.removeItem(at: root)
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }()

    // Share sheet queue — main thread only.
    private var shareQueue: [URL] = []
    private var sharing = false

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Self.bg

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let controller = WKUserContentController()
        controller.add(self, name: "swiftdrop")
        config.userContentController = controller

        let web = WKWebView(frame: .zero, configuration: config)
        web.translatesAutoresizingMaskIntoConstraints = false
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isOpaque = false
        web.backgroundColor = Self.bg
        web.scrollView.backgroundColor = Self.bg
        web.scrollView.keyboardDismissMode = .interactive
        web.allowsBackForwardNavigationGestures = false
        web.allowsLinkPreview = false
        if #available(iOS 16.4, *) {
            web.isInspectable = true
        }
        view.addSubview(web)
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            web.topAnchor.constraint(equalTo: view.topAnchor),
            web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        webView = web

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(appBecameActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )
        loadHome()
    }

    @objc private func appBecameActive() {
        if offlineView != nil { loadHome() }
    }

    private func loadHome() {
        hideOffline()
        let request = URLRequest(url: Self.homeURL, cachePolicy: .reloadRevalidatingCacheData, timeoutInterval: 25)
        webView.load(request)
    }

    // MARK: - Offline screen (native, so a dead network never leaves a blank white view)

    private func showOffline() {
        guard offlineView == nil else { return }

        let container = UIView()
        container.translatesAutoresizingMaskIntoConstraints = false
        container.backgroundColor = Self.bg

        let icon = UILabel()
        icon.text = "📡"
        icon.font = .systemFont(ofSize: 44)
        icon.textAlignment = .center

        let title = UILabel()
        title.text = "Can't reach SwiftDrop"
        title.textColor = Self.textColor
        title.font = .systemFont(ofSize: 21, weight: .bold)
        title.textAlignment = .center
        title.numberOfLines = 0

        let detail = UILabel()
        detail.text = "Connect this device to Wi-Fi or mobile data, then try again."
        detail.textColor = Self.dimColor
        detail.font = .systemFont(ofSize: 15)
        detail.textAlignment = .center
        detail.numberOfLines = 0

        let button = UIButton(type: .system)
        button.setTitle("Try again", for: .normal)
        button.setTitleColor(Self.ink, for: .normal)
        button.titleLabel?.font = .systemFont(ofSize: 16, weight: .bold)
        button.backgroundColor = Self.accent
        button.layer.cornerRadius = 12
        button.contentEdgeInsets = UIEdgeInsets(top: 14, left: 30, bottom: 14, right: 30)
        button.addTarget(self, action: #selector(retryTapped), for: .touchUpInside)

        let stack = UIStackView(arrangedSubviews: [icon, title, detail, button])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.setCustomSpacing(22, after: detail)

        container.addSubview(stack)
        view.addSubview(container)
        NSLayoutConstraint.activate([
            container.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            container.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            container.topAnchor.constraint(equalTo: view.topAnchor),
            container.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            stack.centerYAnchor.constraint(equalTo: container.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -32),
        ])
        offlineView = container
    }

    @objc private func retryTapped() { loadHome() }

    private func hideOffline() {
        offlineView?.removeFromSuperview()
        offlineView = nil
    }

    // MARK: - Save bridge (JS -> temp file -> share sheet)

    private func sanitizedFileName(_ raw: String) -> String {
        var name = (raw as NSString).lastPathComponent
        name = name.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
        name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty || name == "." || name == ".." { name = "file" }
        return String(name.prefix(180))
    }

    private func beginSave(id: String, name: String) {
        let dir = incomingRoot.appendingPathComponent(id, isDirectory: true)
        let url = dir.appendingPathComponent(sanitizedFileName(name))
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            FileManager.default.createFile(atPath: url.path, contents: nil)
            let handle = try FileHandle(forWritingTo: url)
            openSaves[id] = (dir, url, handle)
        } catch {
            try? FileManager.default.removeItem(at: dir)
        }
    }

    private func appendChunk(id: String, base64: String) {
        guard let entry = openSaves[id],
              let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters) else { return }
        do {
            try entry.handle.write(contentsOf: data)
        } catch {
            abortSave(id: id)
        }
    }

    private func finishSave(id: String) {
        guard let entry = openSaves.removeValue(forKey: id) else { return }
        do {
            try entry.handle.close()
            DispatchQueue.main.async { [weak self] in self?.enqueueShare(entry.url) }
        } catch {
            try? FileManager.default.removeItem(at: entry.dir)
        }
    }

    private func abortSave(id: String) {
        guard let entry = openSaves.removeValue(forKey: id) else { return }
        try? entry.handle.close()
        try? FileManager.default.removeItem(at: entry.dir)
    }

    private func enqueueShare(_ fileURL: URL) {
        shareQueue.append(fileURL)
        presentNextShare()
    }

    private func presentNextShare() {
        guard !sharing, let fileURL = shareQueue.first else { return }
        guard let presenter = topPresenter(), presenter.presentedViewController == nil else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in self?.presentNextShare() }
            return
        }
        sharing = true
        shareQueue.removeFirst()

        let sheet = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
        if let pop = sheet.popoverPresentationController {
            // iPad: a popover needs an anchor or it crashes — centre it over the content.
            pop.sourceView = presenter.view
            pop.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
            pop.permittedArrowDirections = []
        }
        let dir = fileURL.deletingLastPathComponent()
        sheet.completionWithItemsHandler = { [weak self] _, _, _, _ in
            try? FileManager.default.removeItem(at: dir)
            DispatchQueue.main.async {
                self?.sharing = false
                self?.presentNextShare()
            }
        }
        presenter.present(sheet, animated: true)
    }

    private func topPresenter() -> UIViewController? {
        var top: UIViewController? = self
        while let presented = top?.presentedViewController { top = presented }
        return top
    }
}

// MARK: - Navigation

extension WebViewController: WKNavigationDelegate {
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else { decisionHandler(.allow); return }
        let scheme = (url.scheme ?? "").lowercased()
        if scheme == "about" || scheme == "blob" || scheme == "data" {
            decisionHandler(.allow)
            return
        }
        if scheme == "http" || scheme == "https" {
            let host = (url.host ?? "").lowercased()
            let isOurs = host == Self.homeHost || host.hasSuffix(".area-directory.workers.dev")
            // .ipa downloads and outside links belong in Safari, not inside the app view.
            if isOurs && url.pathExtension.lowercased() != "ipa" {
                decisionHandler(.allow)
            } else {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
                decisionHandler(.cancel)
            }
            return
        }
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            let scheme = (url.scheme ?? "").lowercased()
            let host = (url.host ?? "").lowercased()
            if scheme == "https", host == Self.homeHost, url.pathExtension.lowercased() != "ipa" {
                webView.load(URLRequest(url: url))
            } else if scheme == "http" || scheme == "https" {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            }
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        hideOffline()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleLoadError(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleLoadError(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // iOS reclaimed memory (e.g. while transferring a huge video): reload the app.
        webView.reload()
    }

    private func handleLoadError(_ error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorNotConnectedToInternet { showOffline(); return }
        if ns.domain == NSURLErrorDomain && (ns.code == NSURLErrorCannotFindHost || ns.code == NSURLErrorTimedOut || ns.code == NSURLErrorNetworkConnectionLost || ns.code == NSURLErrorCannotConnectToHost || ns.code == NSURLErrorDNSLookupFailed || ns.code == NSURLErrorDataNotAllowed) {
            showOffline()
            return
        }
        if ns.domain == "WebKitErrorDomain" && (ns.code == 102 || ns.code == 101 || ns.code == 204) { return }
        if ns.domain == NSURLErrorDomain { showOffline() }
    }
}

// MARK: - JS dialogs (WKWebView shows none of them unless implemented here)

extension WebViewController: WKUIDelegate {
    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        topPresenter()?.present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        topPresenter()?.present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { field in
            field.text = defaultText
            field.autocapitalizationType = .allCharacters
            field.autocorrectionType = .no
        }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { [weak alert] _ in
            completionHandler(alert?.textFields?.first?.text)
        })
        topPresenter()?.present(alert, animated: true)
    }
}

// MARK: - JS -> native bridge ("swiftdrop" message handler)

extension WebViewController: WKScriptMessageHandler {
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "swiftdrop",
              let body = message.body as? [String: Any],
              let type = body["t"] as? String else { return }

        switch type {
        case "save-start":
            guard let id = body["id"] as? String else { return }
            let name = (body["name"] as? String) ?? "file"
            saveQueue.async { [weak self] in self?.beginSave(id: id, name: name) }

        case "save-chunk":
            guard let id = body["id"] as? String, let b64 = body["b64"] as? String else { return }
            saveQueue.async { [weak self] in self?.appendChunk(id: id, base64: b64) }

        case "save-end":
            guard let id = body["id"] as? String else { return }
            saveQueue.async { [weak self] in self?.finishSave(id: id) }

        case "save-abort":
            guard let id = body["id"] as? String else { return }
            saveQueue.async { [weak self] in self?.abortSave(id: id) }

        default:
            break
        }
    }
}
