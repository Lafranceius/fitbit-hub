import AppIntents
import Foundation

@MainActor
private func answer(_ cmd: String) -> IntentDialog {
    let r = Hub.shared.command(["cmd": cmd, "silent": true])
    return IntentDialog(stringLiteral: r["text"] as? String ?? "Nothing is running.")
}

struct PaceIntent: AppIntent {
    static let title: LocalizedStringResource = "Pace"
    func perform() async throws -> some IntentResult & ProvidesDialog { .result(dialog: await answer("pace")) }
}
struct StatusIntent: AppIntent {
    static let title: LocalizedStringResource = "Status"
    func perform() async throws -> some IntentResult & ProvidesDialog { .result(dialog: await answer("status")) }
}
struct PauseIntent: AppIntent {
    static let title: LocalizedStringResource = "Pause or resume training"
    func perform() async throws -> some IntentResult & ProvidesDialog { .result(dialog: await answer("toggle")) }
}
struct StartRunIntent: AppIntent {
    static let title: LocalizedStringResource = "Start a run"
    static let openAppWhenRun = true
    func perform() async throws -> some IntentResult {
        await MainActor.run { Hub.shared.open("/run?start=1") }
        return .result()
    }
}
enum Sport: String, AppEnum {
    case gym, calisthenics, gymnastics, plyometrics, cycling, walk, swimming, climbing, yoga, morning
    case jumpRope = "jump-rope"
    case beachVolleyball = "beach-volleyball"
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Activity"
    static let caseDisplayRepresentations: [Sport: DisplayRepresentation] = [
        .gym: "gym", .calisthenics: "calisthenics", .gymnastics: "gymnastics", .plyometrics: "jump training", .cycling: "cycling", .walk: "walk",
        .swimming: "swimming", .climbing: "climbing", .yoga: "yoga", .beachVolleyball: "beach volleyball", .morning: "morning quick set", .jumpRope: "skipping rope",
    ]
}
struct StartActivityIntent: AppIntent {
    static let title: LocalizedStringResource = "Start an activity"
    static let openAppWhenRun = true
    @Parameter(title: "Activity") var sport: Sport
    func perform() async throws -> some IntentResult {
        let path = "/live?sport=\(sport.rawValue)&start=1"
        await MainActor.run { Hub.shared.open(path) }
        return .result()
    }
}
struct WakeIntent: AppIntent {
    static let title: LocalizedStringResource = "Set a wake-up alarm"
    @Parameter(title: "Time", kind: .time) var time: Date
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let c = Calendar.current.dateComponents([.hour, .minute], from: time)
        let r = await Alarms.set(hour: c.hour ?? -1, minute: c.minute ?? -1, days: [])
        let ok = r["ok"] as? Bool == true
        return .result(dialog: IntentDialog(stringLiteral: ok ? "Alarm set for \(time.formatted(date: .omitted, time: .shortened))." : r["error"] as? String ?? "It was not set."))
    }
}

struct HubShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: PaceIntent(), phrases: ["Pace in \(.applicationName)", "What's my pace in \(.applicationName)"], shortTitle: "Pace", systemImageName: "speedometer")
        AppShortcut(intent: StatusIntent(), phrases: ["Status in \(.applicationName)", "How am I doing in \(.applicationName)"], shortTitle: "Status", systemImageName: "figure.run")
        AppShortcut(intent: PauseIntent(), phrases: ["Pause \(.applicationName)", "Resume \(.applicationName)"], shortTitle: "Pause", systemImageName: "pause.fill")
        AppShortcut(intent: StartRunIntent(), phrases: ["Start a run in \(.applicationName)", "Start a run with \(.applicationName)"], shortTitle: "Start a run", systemImageName: "play.fill")
        AppShortcut(intent: StartActivityIntent(), phrases: ["Start \(\.$sport) in \(.applicationName)", "Start \(\.$sport) with \(.applicationName)"], shortTitle: "Start activity", systemImageName: "figure.strengthtraining.traditional")
        AppShortcut(intent: WakeIntent(), phrases: ["Wake me with \(.applicationName)", "Set an alarm in \(.applicationName)"], shortTitle: "Wake me", systemImageName: "alarm.fill")
    }
}
