import ActivityKit
import AppIntents
import Foundation
#if canImport(AlarmKit)
import AlarmKit
#endif

/// What the lock screen shows during a session.
struct SessionAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var pace: String?
        var distance: String?
        var bpm: Int?
        var paused: Bool
        /// The clock runs by itself from here. It is moved forward after every pause.
        var clockStart: Date
        var clock: String
        var hint: String
    }
    var name: String
}

/// The pause button on the lock screen. It runs inside the app, which sets the handler.
struct TogglePauseIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Pause or resume"
    static let isDiscoverable = false
    @MainActor static var handler: (() -> Void)?
    func perform() async throws -> some IntentResult {
        await MainActor.run { Self.handler?() }
        return .result()
    }
}

@available(iOS 26.0, *)
struct WakeMetadata: AlarmMetadata {}

/// The numbers for the Home Screen widget, handed from the app to the widget.
struct WidgetNumbers: Codable {
    struct Heart: Codable { var bpm: Double; var at: Double }
    var readiness: Int?
    var plan: String?
    var steps: Double?
    var heart: Heart?
    var bed: String?

    static let file = "widget.json"
    /// SideStore renames app groups and lists the new names under ALTAppGroups.
    static var folder: URL? {
        let info = Bundle.main.infoDictionary ?? [:]
        let names = (info["ALTAppGroups"] as? [String] ?? []) + [info["HubGroup"] as? String ?? ""]
        return names.lazy.compactMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }.first
    }
    static func load() -> WidgetNumbers? {
        guard let f = folder?.appendingPathComponent(file), let d = try? Data(contentsOf: f) else { return nil }
        return try? JSONDecoder().decode(WidgetNumbers.self, from: d)
    }
}
