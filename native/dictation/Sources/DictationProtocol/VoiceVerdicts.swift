/// Says for each detector frame whether an allowed voice was talking in it.
///
/// Quiet is known at once. A frame with speech waits until `VoiceFollower` knows whose voice it is,
/// and the frames after it wait with it, so that the verdicts keep their order.
public struct VoiceVerdicts: Sendable {
  private struct Frame {
    let end: Int
    let count: Int
    let speech: Bool
  }
  private var frames: [Frame] = []
  private var received = 0
  /// What became of the audio from `start` on: zeros replaced everybody else.
  private var settled: [Float] = []
  private var start = 0

  /// Frames in which only somebody else was talking, so far.
  public private(set) var others = 0

  public init() {}

  /// Speech has been heard, but nobody knows yet whose.
  public var undecided: Bool { !frames.isEmpty }

  public mutating func append(count: Int, speech: Bool) {
    received += count
    frames.append(Frame(end: received, count: count, speech: speech))
  }

  public mutating func settle(_ samples: [Float]) { settled += samples }

  /// The verdicts that are final now. `provisional` follows the settled audio, and already tells
  /// that an allowed voice talks, but not that nobody does.
  public mutating func take(provisional: [Float]?) -> [Bool] {
    var verdicts: [Bool] = []
    let known = settled + (provisional ?? [])
    while let frame = frames.first {
      if !frame.speech {
        verdicts.append(false)
      } else {
        let range = (frame.end - frame.count - start)..<(frame.end - start)
        let heard = known[min(range.lowerBound, known.count)..<min(range.upperBound, known.count)]
        let allowed = heard.count(where: { $0 != 0 }) * 2 >= frame.count
        guard allowed || range.upperBound <= settled.count else { break }
        if !allowed { others += 1 }
        verdicts.append(allowed)
      }
      frames.removeFirst()
    }
    let past = min(settled.count, (frames.first.map { $0.end - $0.count } ?? received) - start)
    settled.removeFirst(past)
    start += past
    return verdicts
  }
}
