/// Finds a single short word with quiet on both sides, such as "yes" or "stop".
///
/// `VoiceFollower` compares 1.6 seconds at a time, of which such a word fills a third or less. Cut
/// out, it can be compared by itself.
enum ShortWord {
  enum Finding: Equatable {
    case none
    /// It is not over yet, or the quiet after it is not long enough yet.
    case unfinished
    case word(Range<Int>)
  }
  /// On both sides of it (400 ms). Words of a sentence are closer together.
  static let quiet = 6_400
  /// A drawn-out "stop" takes a second (limit 1.2 seconds).
  static let longest = 19_200
  private static let shortest = 1_600
  private static let window = 160
  /// Of its loudest moment.
  private static let faintest: Float = 0.08
  /// A word that the room nearly covers has no certain ends.
  private static let loudestRoom: Float = 0.35

  /// The word that sounds in `block`. `ended`: nothing comes after `audio`.
  static func find(in audio: [Float], around block: Range<Int>, ended: Bool) -> Finding {
    let levels = stride(from: 0, to: audio.count, by: window).map { start -> Float in
      let samples = audio[start..<min(start + window, audio.count)]
      return (samples.reduce(Float.zero) { $0 + $1 * $1 } / Float(samples.count)).squareRoot()
    }
    let inside = (block.lowerBound / window)..<min(levels.count, (block.upperBound + window - 1) / window)
    let (gap, most) = (quiet / window, longest / window)
    let near = levels[max(0, inside.lowerBound - most)..<min(levels.count, inside.upperBound + most)]
    let room = near.sorted()[near.count / 5]
    var peak = levels[inside].max() ?? 0
    while peak > 0 {
      let threshold = max(faintest * peak, 2.5 * room)
      guard threshold <= loudestRoom * peak,
        var first = inside.first(where: { levels[$0] > threshold }),
        var last = inside.last(where: { levels[$0] > threshold })
      else { return .none }
      while last - first < most,
        let earlier = (max(0, first - gap)..<first).first(where: { levels[$0] > threshold })
      { first = earlier }
      while last - first < most,
        let later = (last + 1..<min(levels.count, last + 1 + gap)).last(where: { levels[$0] > threshold })
      { last = later }
      let length = last + 1 - first
      guard length <= most else { return .none }
      // Its loudest moment can lie outside the block.
      let loudest = levels[first...last].max() ?? peak
      if loudest > peak {
        peak = loudest
        continue
      }
      if levels.count - last - 1 < gap && !ended { return .unfinished }
      guard length * window >= shortest else { return .none }
      return .word((first * window)..<min(audio.count, (last + 1) * window))
    }
    return .none
  }
}
