import DictationProtocol

private struct FollowerTestFailure: Error { let message: String }
private func check(_ value: Bool, _ message: String) throws {
  if !value { throw FollowerTestFailure(message: message) }
}

/// Every 800 ms block has its own sample value, so the output shows what became of it.
private struct Script {
  /// Similarity of the 1.6 seconds up to the end of each block.
  var scores: [Float]
  var speech: [Float] = []
  /// Similarity of 3.2 seconds, asked for only when the start is unclear.
  var sustained: Float = 0
  /// Blocks in which separation finds an allowed voice beside an equally loud one.
  var overlaps: Set<Int> = []
  /// Blocks in which separation finds an allowed voice and nobody else.
  var lone: Set<Int> = []
  var chunk = VoiceFollower.block
  var lastSamples = VoiceFollower.block

  struct Result {
    var blocks = ""
    var output: [Float] = []
    /// After each block: could it already be recognized before it was settled?
    var shown: [Bool] = []
    var separations = 0
  }

  private static func value(_ block: Int) -> Float { Float(block + 1) / 100 }
  private static func block(of sample: Float) -> Int { Int((sample * 100).rounded()) - 1 }

  @MainActor func run() async throws -> Result {
    let input = scores.indices.flatMap {
      [Float](repeating: Self.value($0), count: $0 == scores.count - 1 ? lastSamples : VoiceFollower.block)
    }
    var follower = VoiceFollower()
    var result = Result()
    var scored: Set<Int> = []
    func settle(final: Bool) async throws {
      result.output += try await follower.settle(
        final: final,
        speech: { speech.isEmpty ? 1 : speech[Self.block(of: $0[0])] },
        compare: { recent in
          let block = Self.block(of: recent[recent.count - 1])
          return scored.insert(block).inserted ? scores[block] : sustained
        },
        separate: { question in
          let block = Self.block(of: question.recent[question.block.lowerBound])
          try check(
            question.recent[question.block].allSatisfy { Self.block(of: $0) == block },
            "The question points at exactly one block")
          if !question.leads { result.separations += 1 }
          return overlaps.contains(block)
            ? .separated([Float](repeating: -1, count: question.block.count))
            : lone.contains(block) || question.leads ? .original : .nobody
        })
    }
    for start in stride(from: 0, to: input.count, by: chunk) {
      let end = min(start + chunk, input.count)
      try follower.append(Array(input[start..<end]))
      try await settle(final: false)
      if end % VoiceFollower.block == 0 { result.shown.append(follower.provisional != nil) }
    }
    try await settle(final: true)
    try check(result.output.count == input.count, "Audio keeps its length and position")
    for index in scores.indices {
      let start = index * VoiceFollower.block
      let block = result.output[start..<min(start + VoiceFollower.block, input.count)]
      let kept = block.filter { $0 == Self.value(index) }.count
      result.blocks +=
        kept == block.count
        ? "o" : block.allSatisfy { $0 == -1 } ? "s" : kept == 0 ? "." : kept == 3_200 ? "e" : "?"
    }
    return result
  }
}

@MainActor
func voiceFollowerTests() async throws {
  // o original audio, s separated, . silence, e only the 200 ms beside an allowed voice.
  let talking = try await Script(scores: [0.5, 0.6, 0.6, 0.5]).run()
  try check(talking.blocks == "oooo", "An allowed voice alone reaches recognition unchanged")
  try check(talking.shown.allSatisfy { $0 }, "Its words don't wait until a block is settled")
  try check(talking.separations == 0, "Audio is not rebuilt while an allowed voice leads")

  let other = try await Script(scores: [0.05, 0.2, 0.29, 0.25, 0.1, 0.3, 0.2]).run()
  try check(other.blocks == ".......", "Another voice alone stays silent")
  try check(!other.shown.contains(true), "Another voice alone is never shown, not even briefly")

  // Beginning: a short, unclear first block belongs to the voice that is confirmed after it.
  let start = try await Script(scores: [0.05, 0.5, 0.6], speech: [0.3, 1, 1]).run()
  try check(start.blocks == "ooo", "A quiet first word is kept")
  let late = try await Script(scores: [0.32, 0.34, 0.36, 0.55, 0.6]).run()
  try check(late.blocks == "ooooo", "Words from before the voice was confirmed are kept")
  let answering = try await Script(scores: [0.2, 0.25, 0.24, 0.2, 0.55, 0.6]).run()
  try check(
    answering.blocks == "...ooo", "Of somebody who spoke before, at most one unclear block is kept")
  let early = try await Script(scores: [0.05, 0.05, 0.1, 0.6, 0.6]).run()
  try check(early.blocks == "..ooo", "Another voice before the start is not kept with them")
  let fair = Script(scores: [0.33, 0.34, 0.33])
  let unclear = try await fair.run()
  try check(unclear.blocks == "...", "A fair match alone doesn't open recognition")
  var steady = fair
  steady.sustained = 0.5
  let sustained = try await steady.run()
  try check(sustained.blocks == "ooo", "A fair match that holds over 3.2 seconds does")

  // Pauses and dips.
  let pause = try await Script(
    scores: [0.6, 0.6, 0.3, 0, 0.3, 0.6], speech: [1, 1, 0, 0, 1, 1]).run()
  try check(pause.blocks == "oooooo", "A pause and the words on both sides of it are kept")
  let dip = try await Script(scores: [0.6, 0.6, 0.1, 0.25, 0.6, 0.6]).run()
  try check(dip.blocks == "oooooo", "A short dip while the user talks is kept")
  try check(dip.separations == 2, "Separation is only asked about unclear blocks")

  // End: another voice goes on.
  let stop = try await Script(scores: [0.6, 0.6, 0.3, 0.05, 0.1, 0.2, 0.1, 0.05]).run()
  try check(stop.blocks == "oooe....", "Another voice is closed out within a second of the end")
  try check(
    stop.shown == [true, true, true, false, false, false, false, false],
    "Unsettled audio is withdrawn as soon as the newest comparison fails")
  let similar = try await Script(scores: [0.6, 0.6] + [Float](repeating: 0.25, count: 8)).run()
  try check(
    similar.blocks == "oooe......", "A similar voice can't keep recognition open by weak matches")

  let overlap = try await Script(scores: [0.6, 0.3, 0.25, 0.1, 0.6], overlaps: [1, 2, 3]).run()
  try check(overlap.blocks == "ossso", "An equally loud voice is separated")
  let covered = try await Script(scores: [0.5, 0.5, 0.5, 0.6], overlaps: [1]).run()
  try check(covered.blocks == "osoo", "It is separated even where the allowed voice leads")
  let chance = try await Script(scores: [0, 0, 0.1, 0.3, 0.2, 0.2], overlaps: [3]).run()
  try check(chance.blocks == "......", "One separated match can be chance")
  let mixed = try await Script(scores: [0, 0.2, 0.3, 0.2, 0.3, 0.05, 0.05], overlaps: [2, 4]).run()
  try check(mixed.blocks == "..s.s..", "A second one confirms both, but no audio around them")
  let weak = Script(scores: [0.42, 0.42, 0.42], lone: [0, 1, 2])
  let stranger = try await weak.run()
  try check(stranger.blocks == "...", "Separating a lone voice is no shortcut to the first match")
  let returning = try await Script(scores: [0.6, 0.6, 0.05, 0.05, 0.05, 0.42, 0.42]).run()
  try check(returning.blocks == "ooe.ooo", "A voice that was just heard returns more easily")

  // The size of the requests doesn't change what is recognized.
  for chunk in [1_600, 5_000, 64_000] {
    var script = Script(scores: [0.05, 0.6, 0.6, 0.3, 0.05, 0.05, 0.6], lastSamples: 4_000)
    let expected = try await script.run().output
    script.chunk = chunk
    let output = try await script.run().output
    try check(output == expected, "Requests of \(chunk) samples settle the same audio")
  }

  var follower = VoiceFollower()
  var rejected = false
  do { try follower.append([Float](repeating: 0, count: 160_001)) } catch { rejected = true }
  try check(rejected, "Input stays bounded")
}

/// A word of an allowed voice, too short for 1.6 seconds around it to prove whose it is.
@MainActor
func shortWordTests() async throws {
  let block = VoiceFollower.block
  /// Words of `length` samples from `start` on, over a quiet room.
  func heard(
    _ words: [(start: Int, length: Int)], of total: Int = 5 * 12_800, score: Float = 0.25,
    room: Float = 0.001, chunk: Int = 12_800
  ) async throws -> (kept: [Bool], waited: Int) {
    let audio = (0..<total).map { at in
      words.contains { ($0.start..<($0.start + $0.length)).contains(at) } ? Float(0.1) : room
    }
    var follower = VoiceFollower()
    var output: [Float] = []
    var waited = 0
    for start in stride(from: 0, through: total, by: chunk) {
      let end = min(start + chunk, total)
      try follower.append(Array(audio[start..<end]))
      output += try await follower.settle(
        final: end == total && start + chunk >= total,
        speech: { Float($0.count { $0 > 0.05 }) / Float($0.count) },
        // Around the word is too much quiet. By itself it fits.
        compare: { $0.count { $0 > 0.05 } * 10 > $0.count * 9 ? score : 0.1 },
        separate: { _ in .nobody })
      if waited == 0, output.contains(where: { $0 == 0.1 }) { waited = end }
      if end == total { break }
    }
    try check(output.count == total, "Audio keeps its length and position")
    return (words.map { output[$0.start..<($0.start + $0.length)].allSatisfy { $0 == 0.1 } }, waited)
  }

  let yes = try await heard([(block + 3_000, 5_600)])
  try check(yes.kept == [true], "A short word that fits is kept")
  try check(yes.waited <= 3 * block, "Nobody waits longer for it than for a sentence")
  let across = try await heard([(2 * block - 2_500, 6_400)])
  try check(across.kept == [true], "Also if it lies on a border between two comparisons")
  let late = try await heard([(2 * block - 1_000, 9_600)])
  try check(late.kept == [true], "Also if the quiet after it comes late")
  let last = try await heard([(3 * block - 6_000, 6_000)], of: 3 * block)
  try check(last.kept == [true], "Also if the microphone closes right after it")
  let first = try await heard([(0, 5_600)])
  try check(first.kept == [true], "Also as the first sound of a microphone")
  let noisy = try await heard([(block + 3_000, 5_600)], room: 0.012)
  try check(noisy.kept == [true], "Also in a room that is not silent")

  let stranger = try await heard([(block + 3_000, 5_600)], score: 0.23)
  try check(stranger.kept == [false], "Another voice stays out")
  let loud = try await heard([(block + 3_000, 5_600)], room: 0.04)
  try check(loud.kept == [false], "A word that other sound nearly covers gets no allowance")
  let drawnOut = try await heard([(block + 3_000, 16_000)])
  try check(drawnOut.kept == [true], "A word of a second is still a short word")
  let long = try await heard([(block + 3_000, 22_400)])
  try check(long.kept == [false], "A longer stretch has to fit as well as ever")
  let sentence = try await heard([(block, 5_600), (block + 9_000, 5_600), (block + 18_000, 5_600)])
  try check(sentence.kept == [false, false, false], "Words of a sentence are not short words")
  let click = try await heard([(block + 3_000, 1_000)])
  try check(click.kept == [false], "A click is no word")
  let twice = try await heard([(block + 3_000, 5_600), (3 * block + 3_000, 5_600)])
  try check(twice.kept == [true, true], "Two answers with a pause between them are kept")

  for chunk in [1_600, 5_000, 32_000] {
    let split = try await heard([(2 * block - 2_500, 6_400)], chunk: chunk)
    try check(split.kept == [true], "Requests of \(chunk) samples keep the same word")
  }
}

/// Whose voice it is stays open for a while, but silence and the order of the frames do not.
func voiceVerdictTests() throws {
  let frame = 4_096
  let voice = [Float](repeating: 0.1, count: frame)
  let nobody = [Float](repeating: 0, count: frame)
  var verdicts = VoiceVerdicts()
  func hear(_ speech: Bool, settled: [Float] = [], provisional: [Float]? = nil) -> [Bool] {
    verdicts.append(count: frame, speech: speech)
    verdicts.settle(settled)
    return verdicts.take(provisional: provisional)
  }

  try check(hear(false) == [false], "Quiet waits for no voice")
  try check(hear(true) == [] && verdicts.undecided, "Speech waits until its voice is known")
  try check(hear(false) == [], "What follows speech waits with it")
  try check(
    hear(true, settled: nobody + voice + voice) == [true, false] && verdicts.undecided,
    "An allowed voice is speech, and the quiet after it is quiet")
  try check(hear(false, settled: nobody) == [false, false], "Somebody else counts as quiet")
  try check(!verdicts.undecided && verdicts.others == 1, "Nothing is open any more")

  try check(hear(true, settled: nobody) == [], "Speech waits again")
  try check(hear(true, provisional: voice + voice) == [true, true], "A voice that fits now is enough")
  try check(
    hear(true, settled: nobody + nobody, provisional: nobody) == [],
    "Unsettled audio of somebody else proves nothing yet")
  try check(hear(false, settled: nobody + nobody) == [false, false], "Once settled, it does")
}
