import ActivityKit
import AlarmKit
import SwiftUI
import WidgetKit

@main
struct HubWidgets: WidgetBundle {
    var body: some Widget {
        TodayWidget()
        SessionLive()
        if #available(iOS 26.0, *) { WakeLive() }
    }
}

// MARK: Home and Lock Screen widget

struct Entry: TimelineEntry { let date: Date; let n: WidgetNumbers? }
struct Provider: TimelineProvider {
    static let sample = WidgetNumbers(readiness: 72, plan: "Easy run", steps: 6240, heart: nil, bed: "22:45")
    func placeholder(in c: Context) -> Entry { Entry(date: .now, n: Self.sample) }
    func getSnapshot(in c: Context, completion: @escaping (Entry) -> Void) { completion(Entry(date: .now, n: c.isPreview ? Self.sample : WidgetNumbers.load())) }
    func getTimeline(in c: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [Entry(date: .now, n: WidgetNumbers.load())], policy: .after(.now + 15 * 60)))
    }
}

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "today", provider: Provider()) { TodayView(e: $0).containerBackground(Color(red: 0.05, green: 0.055, blue: 0.07), for: .widget) }
            .configurationDisplayName("Today").description("Readiness, today's session, steps and heart rate.")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

struct TodayView: View {
    @Environment(\.widgetFamily) private var family
    let e: Entry
    private var steps: String { e.n?.steps.map { Int($0).formatted() } ?? "–" }
    private var plan: String { e.n?.plan ?? "Open the app once" }
    var body: some View {
        switch family {
        case .accessoryInline: Text(e.n?.readiness.map { "Ready \($0) · \(plan)" } ?? plan)
        case .accessoryCircular: Gauge(value: Double(e.n?.readiness ?? 0), in: 0...100) { Text("Ready") } currentValueLabel: { Text(e.n?.readiness.map(String.init) ?? "–") }.gaugeStyle(.accessoryCircular)
        case .accessoryRectangular:
            VStack(alignment: .leading) { Text(plan).font(.headline); Text("\(steps) steps"); if let r = e.n?.readiness { Text("Readiness \(r)") } }
        default:
            HStack(spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Readiness").font(.caption2).foregroundStyle(.white.opacity(0.65))
                    Text(e.n?.readiness.map(String.init) ?? "–").font(.system(size: 40, weight: .bold, design: .rounded)).foregroundStyle(.white)
                    Spacer(minLength: 0)
                    Text(plan).font(.system(.subheadline, design: .rounded).weight(.semibold)).foregroundStyle(.white).minimumScaleFactor(0.7)
                    Text("\(steps) steps").font(.caption).foregroundStyle(Color(red: 0.55, green: 0.94, blue: 0.87))
                }
                if family == .systemMedium {
                    Spacer(minLength: 0)
                    VStack(alignment: .trailing, spacing: 6) {
                        if let h = e.n?.heart {
                            Label("\(Int(h.bpm))", systemImage: "heart.fill").font(.system(.title3, design: .rounded).bold()).foregroundStyle(Color(red: 1, green: 0.77, blue: 0.82))
                            Text(Date(timeIntervalSince1970: h.at / 1000), style: .time).font(.caption2).foregroundStyle(.white.opacity(0.65))
                        }
                        Spacer(minLength: 0)
                        if let b = e.n?.bed { Label("Bed \(b)", systemImage: "moon.fill").font(.caption).foregroundStyle(Color(red: 0.86, green: 0.81, blue: 1)) }
                    }
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

// MARK: running session on the lock screen and in the Dynamic Island

struct SessionLive: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: SessionAttributes.self) { c in
            VStack(alignment: .leading, spacing: 10) {
                HStack { Text(c.attributes.name).font(.system(.subheadline, design: .rounded).weight(.semibold)); Spacer(); if c.isStale { Text("not updating").font(.caption2).foregroundStyle(.orange) } else { Text(c.state.paused ? "Paused" : c.state.hint).font(.caption) } }
                HStack(alignment: .firstTextBaseline) {
                    if let p = c.state.pace { Number(p, "/km") }
                    if let d = c.state.distance { Number(d, "km") }
                    Clock(s: c.state)
                    if let b = c.state.bpm { Number("\(b)", "bpm") }
                    Spacer(minLength: 0)
                    PauseButton(paused: c.state.paused)
                }
            }
            .padding().foregroundStyle(.white).activityBackgroundTint(Color(red: 0.05, green: 0.055, blue: 0.07))
        } dynamicIsland: { c in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { if let p = c.state.pace { Number(p, "/km") } else { Clock(s: c.state) } }
                DynamicIslandExpandedRegion(.trailing) { if let b = c.state.bpm { Number("\(b)", "bpm") } }
                DynamicIslandExpandedRegion(.bottom) { HStack { if let d = c.state.distance { Number(d, "km") }; if c.state.pace != nil { Clock(s: c.state) }; Spacer(); PauseButton(paused: c.state.paused) } }
            } compactLeading: { Image(systemName: c.state.pace == nil ? "figure.strengthtraining.traditional" : "figure.run") }
            compactTrailing: { Text(c.state.pace ?? c.state.bpm.map(String.init) ?? c.state.clock).monospacedDigit() }
            minimal: { Image(systemName: "figure.run") }
        }
    }
}
private struct Number: View {
    let v: String, unit: String
    init(_ v: String, _ unit: String) { self.v = v; self.unit = unit }
    var body: some View {
        VStack(alignment: .leading, spacing: 0) { Text(v).font(.system(.title2, design: .rounded).bold()).monospacedDigit(); Text(unit).font(.caption2).opacity(0.65) }.padding(.trailing, 10).lineLimit(1).minimumScaleFactor(0.7)
    }
}
private struct Clock: View {
    let s: SessionAttributes.ContentState
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Group { if s.paused { Text(s.clock) } else { Text(timerInterval: s.clockStart...Date.distantFuture, countsDown: false) } }
                .font(.system(.title2, design: .rounded).bold()).monospacedDigit().frame(maxWidth: 92, alignment: .leading)
            Text("time").font(.caption2).opacity(0.65)
        }.lineLimit(1).minimumScaleFactor(0.7)
    }
}
private struct PauseButton: View {
    let paused: Bool
    var body: some View {
        Button(intent: TogglePauseIntent()) { Image(systemName: paused ? "play.fill" : "pause.fill").font(.title3).frame(width: 30, height: 30) }.tint(.blue).accessibilityLabel(paused ? "Resume" : "Pause")
    }
}

// MARK: snoozed alarm

@available(iOS 26.0, *)
struct WakeLive: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AlarmAttributes<WakeMetadata>.self) { c in
            HStack { Label("Snoozing", systemImage: "zzz"); Spacer(); Left(s: c.state) }.font(.system(.title3, design: .rounded).bold()).padding()
        } dynamicIsland: { c in
            DynamicIsland { DynamicIslandExpandedRegion(.center) { Left(s: c.state) } } compactLeading: { Image(systemName: "zzz") } compactTrailing: { Left(s: c.state) } minimal: { Image(systemName: "zzz") }
        }
    }
    struct Left: View {
        let s: AlarmPresentationState
        var body: some View {
            if case .countdown(let c) = s.mode { Text(timerInterval: Date.now...max(Date.now, c.fireDate), countsDown: true).monospacedDigit().frame(maxWidth: 70) } else { Image(systemName: "alarm.fill") }
        }
    }
}
