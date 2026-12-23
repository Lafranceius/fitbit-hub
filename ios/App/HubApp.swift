import BackgroundTasks
import SwiftUI

@main
struct HubApp: App {
    @Environment(\.scenePhase) private var phase
    @State private var failed = false
    private static let refresh = (Bundle.main.bundleIdentifier ?? "hub") + ".refresh"

    init() {
        _ = Hub.shared
        #if DEBUG
        TestHook.start()
        #endif
    }

    var body: some Scene {
        WindowGroup {
            ZStack {
                Color("Background").ignoresSafeArea()
                WebApp(failed: $failed).ignoresSafeArea()
                if failed { Offline { failed = false; Hub.shared.web?.load(URLRequest(url: Site.url("/"))) } }
            }
            .onOpenURL(perform: open)
        }
        .onChange(of: phase) { _, p in
            guard p == .background else { return }
            let r = BGAppRefreshTaskRequest(identifier: Self.refresh)
            r.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
            try? BGTaskScheduler.shared.submit(r)
        }
        .backgroundTask(.appRefresh(Self.refresh)) { await Hub.shared.refreshWidget() }
    }

    private func open(_ u: URL) {
        Hub.shared.open((u.path().isEmpty ? "/" : u.path()) + (u.query().map { "?" + $0 } ?? ""))
    }
}

/// Shown when the server cannot be reached and nothing is stored yet. A running session goes on.
private struct Offline: View {
    let retry: () -> Void
    @State private var clock = ""
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()
    var body: some View {
        VStack(spacing: 14) {
            Text("No connection").font(.system(.title2, design: .rounded).bold())
            Text(clock.isEmpty ? "The app needs your server once to load." : "Your session is still being recorded: \(clock)")
                .foregroundStyle(.secondary).multilineTextAlignment(.center)
            Button("Try again", action: retry).buttonStyle(.borderedProminent)
        }
        .padding(30).frame(maxWidth: .infinity, maxHeight: .infinity).background(Color("Background"))
        .onReceive(tick) { _ in
            let s = Hub.shared.engine.state
            clock = s["active"] as? Bool == true ? (s["text"] as? [String: String])?["time"] ?? "" : ""
        }
    }
}

#if DEBUG
/// For tests in the simulator only, never in a release build: runs JavaScript from a file and writes the answer next to it.
@MainActor
private enum TestHook {
    static func start() {
        guard let path = ProcessInfo.processInfo.environment["HUB_TEST_FILE"] else { return }
        Timer.scheduledTimer(withTimeInterval: 0.3, repeats: true) { _ in
            MainActor.assumeIsolated {
                guard let code = try? String(contentsOfFile: path, encoding: .utf8) else { return }
                try? FileManager.default.removeItem(atPath: path)
                let done = { (s: String) in try? s.write(toFile: path + ".out", atomically: true, encoding: .utf8) }
                // Native questions work while the page is frozen in the background.
                if code.hasPrefix("phrase ") { Hub.shared.phrase(String(code.dropFirst(7))) }
                if code == "native" || code.hasPrefix("phrase ") {
                    let d = try? JSONSerialization.data(withJSONObject: Hub.shared.state)
                    return done(d.flatMap { String(data: $0, encoding: .utf8) } ?? "") ?? ()
                }
                Hub.shared.web?.callAsyncJavaScript(code, arguments: [:], in: nil, in: .page) { r in
                    switch r { case .success(let v): _ = done("\(v)"); case .failure(let e): _ = done("ERROR \(e)") }
                }
            }
        }
    }
}
#endif
