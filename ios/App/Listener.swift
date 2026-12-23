import AVFoundation
import Speech

/// Listens for short spoken commands during a run. Everything is recognised on the phone; no sound leaves it.
/// It has to start while the app is open. After that it goes on with the phone locked.
@MainActor
final class Listener {
    /// "off", "listening", "denied" or "unavailable"
    private(set) var state = "off" { didSet { if state != oldValue { onState?() } } }
    var onState: (() -> Void)?
    /// A finished sentence.
    var onPhrase: ((String) -> Void)?
    /// True while the coach talks, so it does not hear itself.
    var deaf = false { didSet { if deaf != oldValue { feed.deaf(deaf); restart() } } }

    #if DEBUG
    /// The simulator has no speech model of its own.
    private static let testing = ProcessInfo.processInfo.environment["HUB_TEST_WAV"] != nil
    #else
    private static let testing = false
    #endif

    private var audio = AVAudioEngine()
    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    private let feed = Feed()
    private var task: SFSpeechRecognitionTask?
    private var wanted = false
    private var round = 0
    private var text = ""
    private var silence: Timer?
    private var watch: [NSObjectProtocol] = []

    func start() async {
        guard !wanted else { return }
        wanted = true
        guard await AVAudioApplication.requestRecordPermission(), await Self.allowSpeech() else { return stop("denied") }
        guard wanted else { return }
        guard let recognizer, recognizer.supportsOnDeviceRecognition || Self.testing else { return stop("unavailable") }
        let n = NotificationCenter.default
        // A phone call or new headphones stop the microphone.
        for name in [AVAudioSession.interruptionNotification, .AVAudioEngineConfigurationChange, AVAudioSession.mediaServicesWereResetNotification] {
            watch.append(n.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                let began = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue
                MainActor.assumeIsolated { if !began { self?.openMic() } }
            })
        }
        openMic()
    }

    func stop(_ why: String = "off") {
        wanted = false
        watch.forEach(NotificationCenter.default.removeObserver); watch = []
        silence?.invalidate()
        round += 1
        task?.cancel(); task = nil
        feed.set(nil)
        feed.forget()
        if audio.isRunning { audio.stop(); audio.inputNode.removeTap(onBus: 0) }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        state = why
    }

    private func openMic() {
        guard wanted else { return }
        audio.stop()
        audio.inputNode.removeTap(onBus: 0)
        audio = AVAudioEngine()
        #if DEBUG
        // Tests in the simulator play a file instead of opening the Mac's microphone.
        if let f = ProcessInfo.processInfo.environment["HUB_TEST_WAV"] { state = "listening"; restart(); return playFile(f) }
        #endif
        do {
            let s = AVAudioSession.sharedInstance()
            // The headphones' own microphone turns music into phone-call sound, so with music on the iPhone's microphone listens.
            let music = s.isOtherAudioPlaying
            try s.setCategory(.playAndRecord, mode: .default, options: music ? [.mixWithOthers, .allowBluetoothA2DP, .defaultToSpeaker] : [.mixWithOthers, .allowBluetoothA2DP, .allowBluetoothHFP, .defaultToSpeaker])
            try s.setActive(true)
            let f = audio.inputNode.outputFormat(forBus: 0)
            guard f.sampleRate > 0, f.channelCount > 0 else { throw CocoaError(.featureUnsupported) }
            Self.tap(audio.inputNode, f, feed)
            audio.prepare()
            try audio.start()
            state = "listening"
            restart()
        } catch {
            state = "unavailable"
        }
    }

    private func restart() {
        round += 1
        silence?.invalidate()
        text = ""
        task?.cancel(); task = nil
        feed.set(nil)
        guard wanted, !deaf, state == "listening", let recognizer else { return }
        let r = SFSpeechAudioBufferRecognitionRequest()
        r.requiresOnDeviceRecognition = !Self.testing
        r.shouldReportPartialResults = true
        r.taskHint = .confirmation
        r.contextualStrings = ["pace", "status", "how am I doing", "distance", "time", "average", "heart rate", "pause", "resume", "target five thirty", "no target", "be quiet", "coach on", "finish run", "yes"]
        feed.set(r)
        let mine = round
        task = Self.recognise(recognizer, r) { [weak self] heard, over in
            Task { @MainActor in self?.heard(heard, over: over, round: mine) }
        }
    }

    private func heard(_ t: String?, over: Bool, round r: Int) {
        guard r == round else { return } // from before the last restart
        if let t, !t.isEmpty, t != text {
            text = t
            silence?.invalidate()
            // A short pause ends the sentence: "target five" may still become "target five thirty".
            silence = Timer.scheduledTimer(withTimeInterval: 0.9, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.flush() } }
        }
        if over { if text.isEmpty { again() } else { flush() } }
    }
    private func flush() {
        let t = text
        feed.forget() // this sentence is dealt with
        restart()
        if !t.isEmpty { onPhrase?(t) }
    }
    /// Recognition ends by itself after silence. A small wait keeps a failing recogniser from spinning.
    private func again() {
        let r = round
        silence?.invalidate()
        silence = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: false) { [weak self] _ in MainActor.assumeIsolated { if self?.round == r { self?.restart() } } }
    }

    #if DEBUG
    private var playing: Timer?
    private func playFile(_ path: String) {
        guard playing == nil, let f = try? AVAudioFile(forReading: URL(fileURLWithPath: path)) else { return }
        playing = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] t in
            MainActor.assumeIsolated {
                guard let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.processingFormat.sampleRate / 10)),
                      (try? f.read(into: b)) != nil, b.frameLength > 0 else { return t.invalidate() }
                self?.feed.add(b)
            }
        }
    }
    #endif

    // MARK: called from audio threads, so outside the main actor

    private final class Feed: @unchecked Sendable {
        private let lock = NSLock()
        private var request: SFSpeechAudioBufferRecognitionRequest?
        /// The last two seconds. Recognition gives up after a silence, often just as somebody starts to talk.
        private var recent: [AVAudioPCMBuffer] = []
        private var closed = false
        func set(_ r: SFSpeechAudioBufferRecognitionRequest?) {
            lock.withLock {
                request?.endAudio()
                request = r
                if let r { recent.forEach(r.append) }
            }
        }
        func forget() { lock.withLock { recent = [] } }
        func deaf(_ on: Bool) { lock.withLock { closed = on; recent = [] } }
        func add(_ b: AVAudioPCMBuffer) {
            lock.withLock {
                guard !closed else { return }
                request?.append(b)
                recent.append(b)
                var s = recent.reduce(0) { $0 + Double($1.frameLength) / $1.format.sampleRate }
                while s > 2, let f = recent.first { s -= Double(f.frameLength) / f.format.sampleRate; recent.removeFirst() }
            }
        }
    }
    private nonisolated static func tap(_ n: AVAudioInputNode, _ f: AVAudioFormat, _ feed: Feed) {
        n.installTap(onBus: 0, bufferSize: 2048, format: f) { b, _ in feed.add(b) }
    }
    private nonisolated static func recognise(_ r: SFSpeechRecognizer, _ q: SFSpeechRecognitionRequest, _ done: @escaping @Sendable (String?, Bool) -> Void) -> SFSpeechRecognitionTask {
        r.recognitionTask(with: q) { result, error in
            done(result?.bestTranscription.formattedString, error != nil || result?.isFinal == true) }
    }
    private nonisolated static func allowSpeech() async -> Bool {
        await withCheckedContinuation { c in SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0 == .authorized) } }
    }
}
