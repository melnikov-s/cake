import Foundation

public struct RecognizedWord: Sendable {
  public let text: String
  public let startSample: Int
  public let endSample: Int
  /// From 0 to 1, how sure the recognizer is of the least certain part of this word.
  public let confidence: Float

  public init(text: String, startSample: Int, endSample: Int, confidence: Float = 1) {
    self.text = text
    self.startSample = startSample
    self.endSample = endSample
    self.confidence = confidence
  }

  fileprivate var midpoint: Int { startSample + (endSample - startSample) / 2 }
  fileprivate var core: String {
    text.trimmingCharacters(in: .punctuationCharacters).lowercased()
  }
}

/// Capture-local audio and hypotheses. Thinking pauses do not seal text. Re-decode the
/// whole bounded window with fresh decoder state, not just the newly arrived samples.
/// Punctuation participates in agreement, and the newest six seconds remain revisable.
public struct RollingTranscript: Sendable {
  public static let sampleRate = 16_000
  // Leave room for 400 ms of endpoint lookahead within Parakeet's 15-second model input.
  public static let maximumSamples = 14 * sampleRate
  public static let revisionSamples = 6 * sampleRate
  public static let contextSamples = 2 * sampleRate
  public static let doubtfulWords = 3
  public private(set) var audio: [Float] = []
  public private(set) var startSample = 0
  private var confirmed: [RecognizedWord] = []
  private var anchor: RecognizedWord?
  private var boundary = 0
  private var previous: [RecognizedWord] = []
  private var pending: [RecognizedWord] = []
  /// Where the newest utterance begins. The ones before it stay open to revision.
  private var utteranceStart = 0
  /// Where somebody starts to talk in it. Missing until then.
  private var voiceStart: Int? = 0
  /// End of the audio behind `pending` that can't be withdrawn, unlike provisional audio.
  private var settled = 0

  public init() {}
  public var remainingSamples: Int { Self.maximumSamples - audio.count }
  public var words: [RecognizedWord] { confirmed + pending }
  /// What the newest utterance says.
  public var spoken: [RecognizedWord] { words.filter(isNew) }
  public var text: String { Self.text(of: spoken) }
  /// What the utterances before it say, as they read now. Missing if there are none.
  public var earlier: String? {
    utteranceStart == 0 ? nil : Self.text(of: words.filter { !isNew($0) })
  }

  /// The recognizer stretches a word over silence before it, so only its end tells where it belongs.
  private func isNew(_ word: RecognizedWord) -> Bool {
    voiceStart.map { word.endSample >= $0 } ?? false
  }

  private static func text(of words: [RecognizedWord]) -> String {
    words.map(\.text).filter { !$0.isEmpty }.joined(separator: " ")
  }

  /// Another utterance goes on from here. What was said before a pause is then recognized together
  /// with what comes after it, because a pause inside a sentence changes its punctuation and words.
  public mutating func beginUtterance() -> Int {
    utteranceStart = startSample + audio.count
    voiceStart = nil
    return utteranceStart
  }

  /// The next audio is speech after this much quiet.
  public mutating func speechFollows(quiet samples: Int) {
    voiceStart = voiceStart ?? startSample + audio.count + samples
  }

  /// What to look at before believing these words: the recognizer invents a word or two for a noise,
  /// but not a sentence, and not beside real words. Missing for anything longer.
  public var doubtful: (confidence: Float, audio: [Float])? {
    let spoken = spoken
    let heard = audio.dropFirst(max(0, utteranceStart - startSample))
    guard (1...Self.doubtfulWords).contains(spoken.count), !heard.isEmpty else { return nil }
    return (spoken.reduce(1) { min($0, $1.confidence) }, Array(heard))
  }

  public mutating func append(_ samples: [Float]) throws {
    guard samples.count <= remainingSamples else { throw ProtocolError.invalidRequest }
    audio.append(contentsOf: samples)
  }

  /// Timings are absolute on this window's speech-audio timeline, not wall-clock time.
  /// Budget pressure commits old words even if they disagree; it never commits the recent
  /// tail. Normal updates require two matching hypotheses, including case/punctuation.
  public mutating func update(
    _ words: [RecognizedWord], atCapacity: Bool = false, endpoint: Bool = false,
    restoresLostWords: Bool = false
  ) {
    defer { settled = startSample + audio.count }
    // An empty endpoint decode of the same audio plus a short tail can fail to
    // recognize the whole passage. Keep the last hypothesis instead of erasing it.
    if endpoint && !atCapacity && words.isEmpty && !restoresLostWords { return }
    var current = words
    if let anchor {
      // Retained left context must not be emitted twice. Match the last committed word
      // near its acoustic time; genuine spoken repetitions later in time remain intact.
      let matches = current.indices.filter {
        current[$0].core == anchor.core
          && abs(current[$0].startSample - anchor.startSample) <= Self.sampleRate / 2
      }
      if let match = matches.min(by: {
        abs(current[$0].startSample - anchor.startSample)
          < abs(current[$1].startSample - anchor.startSample)
      }) {
        current = Array(current.dropFirst(match + 1))
      } else {
        current = current.filter { $0.midpoint > boundary }
      }
    }
    if restoresLostWords { current = restoringLostWords(in: current) }
    let cutoff = startSample + audio.count - Self.revisionSamples
    var common = 0
    while common < min(previous.count, current.count),
      previous[common].text == current[common].text
    {
      common += 1
    }
    let eligible = current.prefix { $0.endSample <= cutoff }.count
    // Always leave at least one word revisable; the following word's start gives a
    // safe seam for trimming audio without cutting the next word in half.
    var count = min(atCapacity ? eligible : min(common, eligible), max(0, current.count - 1))
    // A full window must advance, even if its only words are at the start and the recognizer
    // heard nothing in the audio after them.
    while atCapacity, count < current.count,
      current[count].startSample - Self.contextSamples <= startSample
    {
      count += 1
    }
    if count > 0 {
      confirmed.append(contentsOf: current.prefix(count))
      let last = current[count - 1]
      anchor = last
      boundary = count < current.count ? (last.endSample + current[count].startSample) / 2 : last.endSample
      current.removeFirst(count)
    }
    pending = current
    previous = current
    var trimTo = max(startSample, (anchor?.startSample ?? boundary) - Self.contextSamples)
    if atCapacity {
      // Empty/leading unrecognized audio can be discarded, but retain context before
      // the earliest uncommitted word even when its timestamp spans the cutoff.
      let firstPending = current.first?.startSample ?? cutoff
      trimTo = max(trimTo, min(cutoff, firstPending) - Self.contextSamples)
    }
    let drop = max(0, min(audio.count, trimTo - startSample))
    audio.removeFirst(drop)
    startSample += drop
  }

  /// Where recognized speech ends, including words this decode lost. The recognizer can also go
  /// deaf after a fragment of a word and hear nothing in the whole rest of the window.
  public func recognizedEnd(with words: [RecognizedWord]) -> Int {
    max(startSample, lastWord(with: words)?.endSample ?? startSample)
  }

  /// Adds what a second reading heard after `recognizedEnd`. It can start inside the last word.
  public func completing(_ words: [RecognizedWord], with rest: [RecognizedWord]) -> [RecognizedWord] {
    guard let first = rest.first, let last = lastWord(with: words), first.core == last.core,
      first.startSample - last.endSample < Self.sampleRate / 4
    else { return words + rest }
    return words + rest.dropFirst()
  }

  private func lastWord(with words: [RecognizedWord]) -> RecognizedWord? {
    (restoringLostWords(in: words) + [anchor].compactMap(\.self)).max { $0.endSample < $1.endSample }
  }

  /// Another decode of the same audio can skip a whole phrase, mostly beside a pause or another
  /// voice. A phrase is only replaced by words heard in its place, never by nothing.
  private func restoringLostWords(in words: [RecognizedWord]) -> [RecognizedWord] {
    // The recognizer stretches a word over silence before it, so count only its last half second.
    let heard = words.map { word in
      min(max(word.startSample, word.endSample - Self.sampleRate / 2), word.endSample - 1)..<word.endSample
    }
    // One or two words are usually corrections, not a lost phrase.
    let keep = words.isEmpty ? 1 : 3
    var lost: [RecognizedWord] = []
    var phrase: [RecognizedWord] = []
    for word in previous where word.endSample <= settled && word.startSample >= startSample {
      let range = word.startSample..<max(word.startSample + 1, word.endSample)
      if heard.contains(where: { $0.overlaps(range) }) {
        if phrase.count >= keep { lost += phrase }
        phrase = []
      } else {
        phrase.append(word)
      }
    }
    if phrase.count >= keep { lost += phrase }
    return lost.isEmpty ? words : (words + lost).sorted { $0.startSample < $1.startSample }
  }
}
