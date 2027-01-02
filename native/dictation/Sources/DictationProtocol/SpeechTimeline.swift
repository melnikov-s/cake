/// Maps the recognizer's speech-audio timeline back to the audio it was cut from.
/// The gate drops long silence, so the same speech sample can be seconds later in the source.
public struct SpeechTimeline: Sendable {
  private struct Segment {
    let speech: Int
    let source: Int
    let voice: Int
  }
  private var segments: [Segment] = []
  private var length: Int

  /// `speech` is how much of it earlier utterances have.
  public init(speech: Int = 0) { length = speech }

  public mutating func append(count: Int, source: Int, voice: Int) {
    guard count > 0 else { return }
    let continues = segments.last.map { $0.source + length - $0.speech == source } ?? false
    if !continues || voice > source {
      segments.append(Segment(speech: length, source: source, voice: voice))
    }
    length += count
  }

  /// A word belongs to the segment it starts in: it never spans dropped silence, and decoder
  /// lookahead past the end of the audio does not make it longer.
  public func source(of word: RecognizedWord) -> Range<Int>? {
    guard let first = segments.first else { return nil }
    let start = max(first.speech, min(word.startSample, length))
    let index = segments.lastIndex { $0.speech <= start } ?? 0
    let segment = segments[index]
    let end = index + 1 < segments.count ? segments[index + 1].speech : length
    let offset = segment.source - segment.speech
    let range = (start + offset)..<(max(start, min(word.endSample, end)) + offset)
    // The recognizer stretches a first word over the quiet lookback before it. After a pause
    // inside a phrase the word before it can be the stretched one, so leave those as they are.
    return range.contains(segment.voice) ? segment.voice..<range.upperBound : range
  }
}
