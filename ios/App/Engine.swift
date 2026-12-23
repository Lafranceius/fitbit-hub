import Foundation
import JavaScriptCore

/// Runs public/js/engine.js inside the app. A web page is frozen when the phone locks; this is not.
@MainActor
final class Engine {
    private let js = JSContext()!
    private let folder: URL
    private var live: URL { folder.appendingPathComponent("session.json") }
    private var lastSave = Date.distantPast
    private(set) var lastError: String?

    init(folder: URL) {
        self.folder = folder
        js.exceptionHandler = { [weak self] _, e in MainActor.assumeIsolated { self?.lastError = e?.toString() } }
        guard let f = Bundle.main.url(forResource: "engine", withExtension: "js"), let code = try? String(contentsOf: f, encoding: .utf8) else {
            fatalError("engine.js is missing. Build with ios/build.sh.")
        }
        js.evaluateScript(code)
        js.evaluateScript("var E = new HubEngine.Engine(); function call(op, json) { const r = E[op](JSON.parse(json)); return JSON.stringify(r === undefined ? null : r); }")
    }

    static var now: Double { (Date().timeIntervalSince1970 * 1000).rounded() }

    @discardableResult
    func call(_ op: String, _ args: [String: Any] = [:]) -> Any? {
        var a = args
        if a["now"] == nil { a["now"] = Self.now }
        guard let d = try? JSONSerialization.data(withJSONObject: a), let s = String(data: d, encoding: .utf8),
              let out = js.objectForKeyedSubscript("call").call(withArguments: [op, s])?.toString(), let od = out.data(using: .utf8) else { return nil }
        return try? JSONSerialization.jsonObject(with: od, options: .fragmentsAllowed)
    }

    var state: [String: Any] { call("state") as? [String: Any] ?? ["active": false] }
    var isActive: Bool { state["active"] as? Bool ?? false }
    func speech() -> [(String, Bool)] {
        (call("speech") as? [[String: Any]] ?? []).compactMap { x in (x["text"] as? String).map { ($0, x["interrupt"] as? Bool ?? false) } }
    }

    // MARK: on disk, so a crash or an empty battery does not lose the session

    func save(force: Bool = false) {
        guard force || Date().timeIntervalSince(lastSave) > 10 else { return }
        lastSave = Date()
        write(call("snapshot"), to: live)
    }

    /// Picks up a session that was running when the app was closed, if it is from the last three hours.
    func recover() -> Bool {
        guard let d = try? Data(contentsOf: live), let s = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return false }
        let age = -((try? live.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate?.timeIntervalSinceNow ?? -.infinity)
        call("restore", s)
        guard isActive else { clear(); return false }
        if age > 3 * 3600 { finish(at: Self.now - age * 1000); return false }
        return true
    }

    /// Ends the session and keeps the result until the web app says it is saved on the server.
    @discardableResult
    func finish(at t: Double? = nil) -> Any? {
        let r = call("finish", ["now": t ?? Self.now]) as? [String: Any]
        if let r, let at = r["startedAt"] as? NSNumber { write(r, to: folder.appendingPathComponent("done-\(at.int64Value).json")) }
        try? FileManager.default.removeItem(at: live)
        return r
    }
    func clear() {
        call("clear")
        try? FileManager.default.removeItem(at: live)
    }
    func pending() -> [Any] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.lastPathComponent.hasPrefix("done-") }.compactMap { try? JSONSerialization.jsonObject(with: Data(contentsOf: $0)) }
    }
    func acknowledge(_ startedAt: Double) { try? FileManager.default.removeItem(at: folder.appendingPathComponent("done-\(Int64(startedAt)).json")) }

    private func write(_ v: Any?, to f: URL) {
        guard let v, let d = try? JSONSerialization.data(withJSONObject: v) else { return }
        // Readable after the first unlock, so saving works with the phone locked.
        try? d.write(to: f, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
