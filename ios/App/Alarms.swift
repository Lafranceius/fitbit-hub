import AlarmKit
import AppIntents
import Foundation
import SwiftUI

/// Wake-up alarms through Apple's AlarmKit: they ring on silent and in Focus, also when the app is closed.
enum Alarms {
    private static let week: [Locale.Weekday] = [.monday, .tuesday, .wednesday, .thursday, .friday, .saturday, .sunday]

    static func list() -> [String: Any] {
        guard #available(iOS 26.0, *) else { return ["state": "unsupported", "alarms": []] }
        let m = AlarmManager.shared
        let all = ((try? m.alarms) ?? []).compactMap { a -> [String: Any]? in
            guard case .relative(let r) = a.schedule else { return nil }
            var days: [Int] = []
            if case .weekly(let d) = r.repeats { days = d.compactMap { week.firstIndex(of: $0) }.sorted() }
            return ["id": a.id.uuidString, "hour": r.time.hour, "minute": r.time.minute, "days": days]
        }
        return ["state": m.authorizationState == .denied ? "denied" : "ok", "alarms": all]
    }

    static func set(hour: Int, minute: Int, days: [Int]) async -> [String: Any] {
        guard #available(iOS 26.0, *) else { return ["ok": false, "error": "Alarms need iOS 26 or newer."] }
        guard (0..<24).contains(hour), (0..<60).contains(minute) else { return ["ok": false, "error": "That is not a time."] }
        do {
            guard try await AlarmManager.shared.requestAuthorization() == .authorized else {
                return ["ok": false, "error": "Alarms are turned off for this app in Settings."]
            }
            let on = days.filter { week.indices.contains($0) }.map { week[$0] }
            let alert = AlarmPresentation.Alert(
                title: "Wake up",
                stopButton: AlarmButton(text: "Stop", textColor: .white, systemImageName: "stop.fill"),
                secondaryButton: AlarmButton(text: "Snooze", textColor: .white, systemImageName: "zzz"),
                secondaryButtonBehavior: .countdown)
            let look = AlarmAttributes<WakeMetadata>(
                presentation: AlarmPresentation(alert: alert, countdown: .init(title: "Snoozing")), metadata: WakeMetadata(), tintColor: .blue)
            let config = AlarmManager.AlarmConfiguration<WakeMetadata>(
                countdownDuration: .init(preAlert: nil, postAlert: 9 * 60),
                schedule: .relative(.init(time: .init(hour: hour, minute: minute), repeats: on.isEmpty ? .never : .weekly(on))),
                attributes: look)
            _ = try await AlarmManager.shared.schedule(id: UUID(), configuration: config)
            return ["ok": true]
        } catch AlarmManager.AlarmError.maximumLimitReached {
            return ["ok": false, "error": "The iPhone allows no more alarms. Delete one first."]
        } catch {
            return ["ok": false, "error": "The alarm was not set: \(error.localizedDescription)"]
        }
    }

    static func cancel(_ id: String) {
        guard #available(iOS 26.0, *), let u = UUID(uuidString: id) else { return }
        try? AlarmManager.shared.cancel(id: u)
    }
}
