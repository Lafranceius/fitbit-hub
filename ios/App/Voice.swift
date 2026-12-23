import AVFoundation

/// Speaks over the music and gives the sound back afterwards.
@MainActor
final class Voice: NSObject, @preconcurrency AVSpeechSynthesizerDelegate {
    private let synth = AVSpeechSynthesizer()
    private lazy var voice: AVSpeechSynthesisVoice? = {
        let en = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix("en") }
        return en.max { $0.quality.rawValue < $1.quality.rawValue } ?? AVSpeechSynthesisVoice(language: "en-US")
    }()

    /// While the microphone is open the system mixes the voice itself, so the microphone keeps its session.
    var micOpen = false { didSet { synth.usesApplicationAudioSession = !micOpen } }
    var onTalking: ((Bool) -> Void)?

    override init() {
        super.init()
        synth.delegate = self
        synth.usesApplicationAudioSession = true
    }

    func say(_ text: String, interrupt: Bool = false) {
        guard !text.isEmpty else { return }
        if interrupt { synth.stopSpeaking(at: .immediate) }
        if !micOpen {
            let s = AVAudioSession.sharedInstance()
            try? s.setCategory(.playback, mode: .voicePrompt, options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
            try? s.setActive(true)
        }
        onTalking?(true)
        let u = AVSpeechUtterance(string: text)
        u.voice = voice
        u.rate = AVSpeechUtteranceDefaultSpeechRate * 1.05
        synth.speak(u)
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) { release() }
    func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) { release() }
    private func release() {
        guard !synth.isSpeaking else { return }
        onTalking?(false)
        guard !micOpen else { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
