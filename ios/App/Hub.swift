import ActivityKit
import CoreLocation
import CoreMotion
import Foundation
import UserNotifications
import WebKit
import WidgetKit

/// Holds the session together: sensors in, engine, then voice, lock screen and web page out.
@MainActor
final class Hub: NSObject, @preconcurrency CLLocationManagerDelegate {
    static let shared = Hub()

    let engine: Engine
    let band = Band()
    let voice = Voice()
    let listener = Listener()
    private var heard = ""
    private var lastSent = Date.distantPast
    weak var web: WKWebView?
    /// Page to open once the web app is ready, set by Siri or the widget.
    var openPath: String?

    private let gps = CLLocationManager()
    private let pedometer = CMPedometer()
    private var steps: Int?
    private var timer: Timer?
    private var activity: Activity<SessionAttributes>?
    private var lastShown = Date.distantPast
    private var askedPermission: CheckedContinuation<Void, Never>?
    #if DEBUG
    private var fakeBeat: Timer?
    #endif

    override private init() {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("sessions")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        engine = Engine(folder: dir)
        super.init()
        gps.delegate = self
        gps.activityType = .fitness
        gps.desiredAccuracy = kCLLocationAccuracyBest
        gps.pausesLocationUpdatesAutomatically = false
        band.onChange = { [weak self] state, bpm, error, found in self?.bandChanged(state, bpm, error, found) }
        voice.onTalking = { [weak self] on in self?.listener.deaf = on }
        listener.onState = { [weak self] in
            guard let self else { return }
            voice.micOpen = listener.state == "listening"
            send("state", state)
        }
        listener.onPhrase = { [weak self] in self?.phrase($0) }
        TogglePauseIntent.handler = { [weak self] in _ = self?.command(["cmd": "toggle"]) }
        // Left over from a session that ended while the app was closed.
        for a in Activity<SessionAttributes>.activities { Task { await a.end(nil, dismissalPolicy: .immediate) } }
        if engine.recover() {
            begin()
            voice.say("Carrying on with your session.")
        }
    }

    // MARK: session

    /// The engine's state plus what the page wants to know about the microphone.
    var state: [String: Any] {
        var s = engine.state
        s["voice"] = listener.state
        s["heard"] = heard
        s["steps"] = steps.map { $0 as Any } ?? NSNull()
        return s
    }

    /// Something was said during a run. Most of it is not meant for us; the engine decides.
    func phrase(_ text: String) {
        guard let r = engine.call("phrase", ["text": text]) as? [String: Any] else { return }
        heard = text
        if r["finish"] as? Bool == true {
            _ = finish() // kept on the phone until the page has uploaded it
            send("finished", NSNull())
            return
        }
        speak()
        showOnLockScreen(force: true)
        engine.save(force: true)
        send("state", state)
    }

    /// Tells the server what is going on, so the AI and the widget know it while the page sleeps.
    private func report(running: Bool = true) {
        guard !running || Date().timeIntervalSince(lastSent) >= 20 else { return }
        lastSent = Date()
        let s = engine.state
        let meta = s["meta"] as? [String: Any] ?? [:]
        let body: [String: Any] = [
            "running": running, "paused": s["state"] as? String == "paused", "sport": meta["sport"] ?? "run", "name": meta["name"] ?? "Training",
            "distanceM": s["distanceM"] ?? 0, "movingS": s["movingS"] ?? 0, "paceSecPerKm": s["pace"] ?? NSNull(), "avgPaceSecPerKm": s["avgPace"] ?? NSNull(),
            "targetPace": s["target"] ?? NSNull(), "tolerance": s["tolerance"] ?? NSNull(), "bpm": s["bpm"] ?? NSNull(), "steps": steps.map { $0 as Any } ?? NSNull(),
        ]
        guard let d = try? JSONSerialization.data(withJSONObject: body) else { return }
        Task { _ = await self.ask("/api/live", post: d) }
    }

    /// A request with the login of the web app.
    private func ask(_ path: String, post: Data? = nil) async -> Data? {
        let cookies = await WKWebsiteDataStore.default().httpCookieStore.allCookies().filter { Site.host.hasSuffix($0.domain.trimmingCharacters(in: ["."])) }
        var r = URLRequest(url: Site.url(path), timeoutInterval: 20)
        r.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(with: cookies)
        if let post {
            r.httpMethod = "POST"
            r.httpBody = post
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.setValue(Site.origin, forHTTPHeaderField: "Origin")
        }
        let c = URLSessionConfiguration.ephemeral
        c.httpShouldSetCookies = false
        guard let (d, res) = try? await URLSession(configuration: c).data(for: r), (res as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return d
    }

    private var usesGps: Bool {
        let s = engine.state
        return s["kind"] as? String == "run" || (s["meta"] as? [String: Any])?["gps"] as? Bool == true
    }

    func start(_ args: [String: Any]) async -> [String: Any] {
        if engine.isActive { return state }
        var a = args
        var meta = a["meta"] as? [String: Any] ?? [:]
        meta["gps"] = (a["settings"] as? [String: Any])?["gps"] as? Bool ?? false
        a["meta"] = meta
        a["now"] = Engine.now
        engine.call("start", a)
        if usesGps, gps.authorizationStatus == .notDetermined {
            await withCheckedContinuation { askedPermission = $0; gps.requestWhenInUseAuthorization() }
        }
        guard engine.isActive else { return state }
        begin()
        var s = state
        if usesGps, [.denied, .restricted].contains(gps.authorizationStatus) {
            s["denied"] = true
            voice.say("Location permission is off, so I cannot measure pace.")
        }
        return s
    }

    private func begin() {
        if usesGps {
            gps.allowsBackgroundLocationUpdates = true
            gps.showsBackgroundLocationIndicator = true
            gps.startUpdatingLocation()
        }
        band.connect()
        countSteps()
        heard = ""
        lastSent = .distantPast
        if (engine.call("wantsVoice") as? Bool) == true { Task { await listener.start() } }
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.tick() } }
        engine.save(force: true)
        showOnLockScreen()
        speak()
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-fakeBand") {
            fakeBeat = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.bandChanged("live", Int.random(in: 140...150), "", []) } }
        }
        #endif
    }

    private func end() {
        timer?.invalidate(); timer = nil
        #if DEBUG
        fakeBeat?.invalidate(); fakeBeat = nil
        #endif
        gps.stopUpdatingLocation()
        gps.allowsBackgroundLocationUpdates = false
        band.disconnect()
        listener.stop()
        report(running: false)
        pedometer.stopUpdates()
        steps = nil
        rest(at: 0)
        let a = activity
        activity = nil
        Task { await a?.end(nil, dismissalPolicy: .immediate) }
    }

    func finish() -> Any {
        let r = engine.finish()
        speak()
        end()
        return r ?? NSNull()
    }
    func discard() { engine.clear(); end() }

    @discardableResult
    func command(_ args: [String: Any]) -> [String: Any] {
        var a = args
        a["now"] = Engine.now
        let r = engine.call("command", a) as? [String: Any] ?? ["text": ""]
        speak()
        showOnLockScreen(force: true)
        send("state", state)
        engine.save(force: true)
        return r
    }

    private func tick() {
        engine.call("tick")
        speak()
        engine.save()
        showOnLockScreen()
        report()
        send("state", state)
    }
    private func speak() { for (t, i) in engine.speech() { voice.say(t, interrupt: i) } }

    // MARK: sensors

    /// The phone's own step count since the start. It only says something when the phone is carried.
    private func countSteps() {
        steps = nil
        guard CMPedometer.isStepCountingAvailable(), let t = engine.state["startedAt"] as? Double else { return }
        pedometer.startUpdates(from: Date(timeIntervalSince1970: t / 1000)) { [weak self] d, _ in
            guard let n = d?.numberOfSteps.intValue else { return }
            Task { @MainActor in if self?.engine.isActive == true { self?.steps = n } }
        }
    }

    func locationManager(_ m: CLLocationManager, didUpdateLocations locs: [CLLocation]) {
        for l in locs where l.horizontalAccuracy >= 0 {
            engine.call("fix", ["lat": l.coordinate.latitude, "lon": l.coordinate.longitude, "accuracy": l.horizontalAccuracy, "t": (l.timestamp.timeIntervalSince1970 * 1000).rounded()])
        }
        speak()
    }
    func locationManagerDidChangeAuthorization(_ m: CLLocationManager) {
        guard m.authorizationStatus != .notDetermined else { return }
        askedPermission?.resume()
        askedPermission = nil
    }
    func locationManager(_ m: CLLocationManager, didFailWithError error: Error) {} // the engine reports a lost signal

    private func bandChanged(_ state: String, _ bpm: Int?, _ error: String, _ found: [[String: String]]) {
        if let bpm {
            engine.call("beat", ["bpm": bpm, "t": Engine.now])
            // Without GPS the app sleeps between heartbeats, so each one also saves and redraws.
            if !usesGps { engine.save(); showOnLockScreen(); report() }
        }
        send("heart", ["state": state, "bpm": bpm.map { $0 as Any } ?? NSNull(), "error": error, "found": found])
    }

    // MARK: lock screen, rest timer, widget

    private func showOnLockScreen(force: Bool = false) {
        guard force || Date().timeIntervalSince(lastShown) >= 5 else { return }
        let s = engine.state
        guard s["active"] as? Bool == true, let text = s["text"] as? [String: String] else { return }
        lastShown = Date()
        let run = s["kind"] as? String == "run"
        let content = SessionAttributes.ContentState(
            pace: run ? text["pace"] : nil, distance: usesGps ? text["km"] : nil, bpm: s["bpm"] as? Int, paused: s["state"] as? String == "paused",
            clockStart: Date(timeIntervalSinceNow: -(s["movingS"] as? Double ?? 0)), clock: text["time"] ?? "",
            hint: ["slow": "Speed up", "fast": "Slow down", "ok": "On pace"][s["paceStatus"] as? String ?? ""] ?? "")
        let c = ActivityContent(state: content, staleDate: Date(timeIntervalSinceNow: 60))
        if let activity { Task { await activity.update(c) } } else if ActivityAuthorizationInfo().areActivitiesEnabled {
            let name = (s["meta"] as? [String: Any])?["name"] as? String ?? "Training"
            activity = try? Activity.request(attributes: SessionAttributes(name: name), content: c)
        }
    }

    /// Rings when the rest between sets is over, also with the phone locked. 0 cancels.
    func rest(at ms: Double) {
        let c = UNUserNotificationCenter.current()
        c.removePendingNotificationRequests(withIdentifiers: ["rest"])
        let left = ms / 1000 - Date().timeIntervalSince1970
        guard left > 1 else { return }
        Task {
            guard (try? await c.requestAuthorization(options: [.alert, .sound])) == true else { return }
            let n = UNMutableNotificationContent()
            n.title = "Rest is over"
            n.body = "Next set."
            n.sound = .default
            n.interruptionLevel = .timeSensitive
            let still = ms / 1000 - Date().timeIntervalSince1970
            if still > 1 { try? await c.add(UNNotificationRequest(identifier: "rest", content: n, trigger: UNTimeIntervalNotificationTrigger(timeInterval: still, repeats: false))) }
        }
    }

    /// Fetches the widget's numbers with the login of the web app.
    func refreshWidget() async {
        guard let folder = WidgetNumbers.folder else { return }
        guard let d = await ask("/api/widget"), (try? JSONDecoder().decode(WidgetNumbers.self, from: d)) != nil else { return }
        try? d.write(to: folder.appendingPathComponent(WidgetNumbers.file), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: web page

    func send(_ type: String, _ data: Any) {
        guard let web, UIApplication.shared.applicationState != .background, Site.isOurs(web.url) else { return }
        web.callAsyncJavaScript("window.hubEvent?.(type, data)", arguments: ["type": type, "data": data], in: nil, in: .page)
    }
    func open(_ path: String) {
        openPath = path
        send("open", NSNull()) // the page then asks for the path; if it is still loading it asks when ready
    }
}
