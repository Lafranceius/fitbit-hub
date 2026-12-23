import SwiftUI
import WebKit

/// Where the web app lives. The values come from the build settings, not from the source.
enum Site {
    private static func info(_ k: String) -> String { Bundle.main.object(forInfoDictionaryKey: k) as? String ?? "" }
    static let host = info("HubHost")
    static let origin = "\(info("HubScheme"))://\(host)\(info("HubPort").isEmpty ? "" : ":" + info("HubPort"))"
    static func url(_ path: String) -> URL { URL(string: origin + path) ?? URL(string: origin)! }
    static func isOurs(_ u: URL?) -> Bool { u?.host() == host }
}

struct WebApp: UIViewRepresentable {
    @Binding var failed: Bool
    func makeCoordinator() -> Coordinator { Coordinator(failed: $failed) }

    func makeUIView(context: Context) -> WKWebView {
        let c = WKWebViewConfiguration()
        c.limitsNavigationsToAppBoundDomains = true // needed for offline use and for the bridge
        c.allowsInlineMediaPlayback = true
        c.applicationNameForUserAgent = "FitbitHubApp"
        c.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "hub")
        let w = WKWebView(frame: .zero, configuration: c)
        w.navigationDelegate = context.coordinator
        w.uiDelegate = context.coordinator
        w.isOpaque = false
        w.backgroundColor = UIColor(named: "Background")
        w.scrollView.contentInsetAdjustmentBehavior = .never
        w.allowsBackForwardNavigationGestures = true
        #if DEBUG
        w.isInspectable = true
        #endif
        Hub.shared.web = w
        w.load(URLRequest(url: Site.url("/")))
        return w
    }
    func updateUIView(_ w: WKWebView, context: Context) {
        if !failed, w.url == nil, !w.isLoading { w.load(URLRequest(url: Site.url("/"))) }
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
        @Binding var failed: Bool
        init(failed: Binding<Bool>) { _failed = failed }

        func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage) async -> (Any?, String?) {
            // Only our own page may use the sensors, never the login page or a frame.
            guard m.frameInfo.isMainFrame, m.frameInfo.securityOrigin.host == Site.host else { return (nil, "not allowed") }
            guard let b = m.body as? [String: Any], let op = b["op"] as? String else { return (nil, "bad message") }
            let a = b["args"] as? [String: Any] ?? [:]
            let hub = Hub.shared
            switch op {
            case "ready":
                let p = hub.openPath
                hub.openPath = nil
                Task { await hub.refreshWidget() }
                return (p ?? NSNull(), nil)
            case "start": return (await hub.start(a), nil)
            case "state": return (hub.state, nil)
            case "command": return (hub.command(a), nil)
            case "finish": return (hub.finish(), nil)
            case "discard": hub.discard()
            case "pending": return (hub.engine.pending(), nil)
            case "ack": if let t = a["startedAt"] as? Double { hub.engine.acknowledge(t) }
            case "rest": hub.rest(at: a["at"] as? Double ?? 0)
            case "heart.connect": hub.band.connect(id: a["id"] as? String)
            case "heart.disconnect": if !hub.engine.isActive { hub.band.disconnect() }
            case "alarms.list": return (Alarms.list(), nil)
            case "alarms.set": return (await Alarms.set(hour: a["hour"] as? Int ?? -1, minute: a["minute"] as? Int ?? -1, days: a["days"] as? [Int] ?? []), nil)
            case "alarms.cancel": Alarms.cancel(a["id"] as? String ?? "")
            case "settings": if let u = URL(string: UIApplication.openSettingsURLString) { await UIApplication.shared.open(u) }
            default: return (nil, "unknown: \(op)")
            }
            return (NSNull(), nil)
        }

        func webView(_ w: WKWebView, decidePolicyFor n: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let u = n.request.url, n.targetFrame?.isMainFrame ?? true else { return .allow }
            // Connecting Google must happen in Safari: Google refuses logins inside apps.
            if Site.isOurs(u), u.path().hasPrefix("/oauth/") { await UIApplication.shared.open(u); return .cancel }
            return .allow
        }
        /// Links that want a new window open in Safari.
        func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for n: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let u = n.request.url, u.scheme == "https" { UIApplication.shared.open(u) }
            return nil
        }
        func webView(_ w: WKWebView, didFinish n: WKNavigation!) { failed = false }
        func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
            if (e as NSError).code != NSURLErrorCancelled { failed = true }
        }
        func webViewWebContentProcessDidTerminate(_ w: WKWebView) { w.reload() }
    }
}
