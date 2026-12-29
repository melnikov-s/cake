import Foundation

/// Audio-clock segmentation, independent of Core ML so boundary policy is testable.
/// The detector supplies speech decisions; loudness is deliberately not a proxy for speech.
public struct SpeechGate: Sendable {
  public enum Event: Sendable {
    /// `source` is the first sample's position in everything this gate has received, so a
    /// word keeps the moment it was spoken although silence never reaches the recognizer.
    /// `voice` is where the speech in it begins, after any lookback.
    case audio([Float], source: Int, voice: Int)
    case end
  }
  private let settings: SpeechRecognitionSettings
  private var candidate: [Float] = []
  private var preroll: [Float] = []
  private var active = false
  private var quiet = 0
  private var duration = 0
  private var pendingSilence = 0
  private var received = 0
  public static let frameSamples = 4096
  private let paddingSamples = 4096
  private let endpointSamples = 24_000  // 1.5 seconds; ordinary thinking pauses stay within a phrase.
  private var maximumSamples: Int { settings.maximumUtteranceSeconds * 16_000 }
  private var minimumSamples: Int { settings.minimumSpeechMs * 16 }
  private var lookbackSamples: Int { settings.prerollMs * 16 }

  public init(settings: SpeechRecognitionSettings = .standard) {
    self.settings = settings
  }

  public mutating func append(_ samples: [Float], speech: Bool) -> [Event] {
    guard !samples.isEmpty else { return [] }
    received += samples.count
    if !active {
      if !speech {
        // A broken onset does not qualify as sustained speech. Keep it only
        // within lookback, so the next accepted onset can preserve word beginnings.
        preroll.append(contentsOf: candidate)
        candidate = []
        preroll.append(contentsOf: samples)
        if preroll.count > lookbackSamples { preroll.removeFirst(preroll.count - lookbackSamples) }
        return []
      }
      candidate.append(contentsOf: samples)
      if candidate.count < minimumSamples { return [] }
      active = true
      duration = 0
      quiet = 0
      let audio = preroll + candidate
      let voiced = candidate.count
      preroll = []
      candidate = []
      duration += audio.count
      return [emit(audio, voiced: voiced)]
    }
    duration += samples.count
    quiet = speech ? 0 : quiet + samples.count
    // Retain short internal pauses only if speech resumes. Room noise never becomes a new window.
    let audio = speech ? [Float](repeating: 0, count: pendingSilence) + samples : samples
    if speech { pendingSilence = 0 }
    if quiet >= endpointSamples || duration >= maximumSamples {
      let retainTail = speech || quiet <= paddingSamples
      active = false
      quiet = 0
      duration = 0
      preroll = []
      pendingSilence = 0
      // A duration limit must not discard the speech frame that crosses it.
      // For a quiet endpoint, finish() supplies decoder lookahead without a long noise window.
      return retainTail ? [emit(audio), .end] : [.end]
    }
    if quiet > paddingSamples {
      pendingSilence += samples.count
      return []
    }
    return [emit(audio)]
  }

  /// Lookback, held-back silence and the current samples are always the newest audio.
  private func emit(_ audio: [Float], voiced: Int? = nil) -> Event {
    .audio(
      audio, source: received - audio.count, voice: received - (voiced ?? audio.count))
  }

  public mutating func finish() -> [Event] {
    let wasActive = active
    self = SpeechGate(settings: settings)
    return wasActive ? [.end] : []
  }
}
