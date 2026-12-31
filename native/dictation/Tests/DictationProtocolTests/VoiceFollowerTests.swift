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
