import Foundation

/// Chooses what the recognizer hears while voices are filtered. Models only answer whose voice
/// it is; as long as an allowed voice leads, its original audio passes unchanged.
///
/// Audio is judged in 800 ms blocks. The newest 1.6 seconds are compared once per block, so two
/// comparisons cover every block and a block is settled when the second one arrives. Until then
/// it can already be recognized as `provisional` audio, which may still be taken back.
public struct VoiceFollower: Sendable {
  public static let block = 12_800
  public static let maximumSamples = 160_000
  private static let margin = 3_200
  /// Blocks of unclear audio that wait for a voice to be confirmed (4 seconds).
  private static let patience = 5
  /// Blocks after which an allowed voice counts as absent (10 seconds).
  private static let memory = 12

  /// A block in which an allowed voice doesn't clearly lead, or may not be the only one.
  public struct Question: Sendable {
    /// Up to ten seconds of input, ending at most one block after the one in question.
    public let recent: [Float]
    public let block: Range<Int>
    public let score: Float
    /// An allowed voice was recognized in it, so it can only be a question of overlap.
    public let leads: Bool
  }
  public enum Answer: Sendable, Equatable {
    /// An allowed voice leads after all.
    case original
    /// Another voice is about as loud: only the allowed one, separated from it.
    case separated([Float])
    case nobody
  }
  private struct Block {
    let samples: [Float]
    /// Silence, except for a short word that was allowed by itself.
    var passed: [Float]
    /// How well the 1.6 seconds up to its end fit an allowed voice.
    let score: Float
    /// The part of it that contains speech.
    let speech: Float
    /// Separated from another voice, but the first match. One can be chance.
    var separated = false
    /// It can hold the beginning of a short word.
    var unfinished = false

    init(samples: [Float], score: Float, speech: Float, separated: Bool = false) {
      self.samples = samples
      self.score = score
      self.speech = speech
      self.separated = separated
      passed = [Float](repeating: 0, count: samples.count)
    }
  }

  // Cosine similarities, chosen with 20 public voices in simulated rooms. A comparison with
  // another voice of the same sex reaches 0.30 in 2% of blocks and 0.40 in 0.2%; an allowed
  // voice that leads has a median of 0.57.
  /// An allowed voice leads.
  private static let certain: Float = 0.40
  /// From here on nobody asks about an overlap any more.
  private static let alone: Float = 0.60
  /// The first match, or one after a long absence, takes more.
  private static let first: Float = 0.45
  /// Or a fair match now together with a good one over 3.2 seconds.
  private static let likely: Float = 0.30
  private static let sustained: Float = 0.48
  /// While the voice talks, one block may be this weak; the next has to be firm again.
  private static let stay: Float = 0.17
  private static let firm: Float = 0.32
  /// An unclear block beside a confirmed one, and a single one between two.
  private static let edge: Float = 0.17
  private static let fill: Float = 0.10
  /// A single short word, cut out and compared by itself. About one in forty of another person
  /// reaches this, and three in four of an allowed voice.
  private static let word: Float = 0.24
  /// Kept on both sides of it, so that it has a beginning and an end (300 ms).
  private static let wordMargin = 4_800
  /// Unsettled audio is recognized early while the voice talks.
  private static let show: Float = 0.25

  private var pending: [Float] = []
  private var recent: [Float] = []
  private var current: Block?
  /// Rejected blocks that may still turn out to be the unclear beginning of an allowed voice,
  /// or a short dip in it.
  private var held: [Block] = []
  private var speechBefore: Float = 0
  private var following = false
  /// The last settled block was original audio, so its voice may end shortly after it.
  private var trailing = false
  private var followedBeforeHeld = false
  /// Blocks since an allowed voice was heard.
  private var absence = Int.max
  /// The last settled block only passed because an allowed voice was talking before it.
  private var doubtful = false

  public init() {}

  public mutating func append(_ samples: [Float]) throws {
    guard samples.count <= Self.maximumSamples, pending.count < Self.block else {
      throw ProtocolError.invalidRequest
    }
    pending += samples
  }

  /// Returns the settled audio, as long as the input it covers: zeros replace everybody else.
  public nonisolated(nonsending) mutating func settle(
    final: Bool, speech: nonisolated(nonsending) (_ block: [Float]) async throws -> Float,
    compare: nonisolated(nonsending) (_ recent: [Float]) async throws -> Float,
    separate: nonisolated(nonsending) (Question) async throws -> Answer
  ) async throws -> [Float] {
    var output: [Float] = []
    while pending.count >= Self.block || (final && !pending.isEmpty) {
      let samples = Array(pending.prefix(Self.block))
      pending.removeFirst(samples.count)
      recent = Array((recent + samples).suffix(Self.maximumSamples))
      let amount = try await speech(samples)
      let silent = amount == 0 && (current?.speech ?? 0) == 0
      let score = silent ? 0 : try await compare(Array(recent.suffix(2 * Self.block)))
      let block = Block(samples: samples, score: score, speech: amount)
      if let current {
        output += try await decide(current, next: block, compare: compare, separate: separate)
      }
      speechBefore = current?.speech ?? 0
      current = block
    }
    if final {
      if let current { output += try await decide(current, next: nil, compare: compare, separate: separate) }
      output += release(before: .nobody)
      self = VoiceFollower()
    }
    return output
  }

  /// Audio that is not settled yet, if an allowed voice seems to be talking right now.
  public var provisional: [Float]? {
    guard let current, current.score >= (following ? Self.show : required) else { return nil }
    return confirmed(held[...]) + current.samples + pending
  }

  private var known: Bool { absence <= Self.memory }
  private var required: Float { known ? Self.certain : Self.first }

  /// The held audio that a match after it confirms. Only a block right beside the voice may be
  /// weak: further away it is more likely somebody who spoke in between.
  private func confirmed(_ blocks: ArraySlice<Block>, least: Float = -1) -> [Float] {
    blocks.indices.flatMap { index in
      let block = blocks[index]
      let (after, before) = (followedBeforeHeld && index == 0, index == held.count - 1)
      let needed = after && before ? Self.fill : after || before ? Self.edge : Self.likely
      return block.score >= max(least, needed) ? block.samples : Self.silence(block)
    }
  }

  private nonisolated(nonsending) mutating func decide(
    _ block: Block, next: Block?,
    compare: nonisolated(nonsending) (_ recent: [Float]) async throws -> Float,
    separate: nonisolated(nonsending) (Question) async throws -> Answer
  ) async throws -> [Float] {
    // A comparison that mostly heard silence says little about whose voice it was.
    var score = block.score
    if let next {
      let (before, after) = (speechBefore + 0.15, next.speech + 0.15)
      score = (block.score * before + next.score * after) / (before + after)
    }
    var answer = block.speech > 0 ? Answer.original : .nobody
    var doubt = false
    if answer == .original, score < Self.alone {
      let end = recent.count - (next?.samples.count ?? 0)
      answer = try await separate(
        Question(
          recent: recent, block: (end - block.samples.count)..<end, score: score,
          leads: score >= required))
      // One track of a lone voice proves no more than the voice itself did.
      if answer == .original, score < required, !known { answer = .nobody }
      if answer == .nobody {
        if following, score >= (doubtful ? Self.firm : Self.stay) {
          answer = .original
          doubt = score < Self.firm
        } else if !following, score >= Self.likely,
          try await compare(Array(recent.suffix(4 * Self.block))) >= Self.sustained
        {
          answer = .original
        }
      }
    }
    switch answer {
    case .original:
      let output = release(before: answer) + block.samples
      following = true
      absence = 0
      doubtful = doubt
      trailing = true
      return output
    case .separated(let samples):
      if !known, !held.contains(where: \.separated) {
        return hold(Block(samples: samples, score: 1, speech: block.speech, separated: true))
      }
      let output = release(before: answer)
      absence = min(absence, Self.memory)
      trailing = false
      return output + samples
    case .nobody:
      var rejected = Block(samples: block.samples, score: score, speech: block.speech)
      var found = ShortWord.Finding.none
      if max(speechBefore, block.speech, next?.speech ?? 0) > 0 {
        let end = recent.count - (next?.samples.count ?? 0)
        found = ShortWord.find(
          in: recent, around: (end - block.samples.count)..<end, ended: next == nil)
      }
      rejected.unfinished = found == .unfinished
      var output = hold(rejected)
      following = false
      if known { absence += 1 }
      if case .word(let range) = found, try await compare(Array(recent[range])) >= Self.word {
        pass(range, before: next?.samples.count ?? 0)
        // Nothing that comes later changes it, so nobody has to wait for that.
        output += release(before: .nobody)
      }
      return output
    }
  }

  /// Marks a short word in the held blocks. `before` samples came after them.
  private mutating func pass(_ range: Range<Int>, before later: Int) {
    var end = recent.count - later
    let wanted = (range.lowerBound - Self.wordMargin)..<(range.upperBound + Self.wordMargin)
    for index in held.indices.reversed() {
      let start = end - held[index].samples.count
      for position in max(start, wanted.lowerBound)..<max(start, wanted.lowerBound, min(end, wanted.upperBound)) {
        held[index].passed[position - start] = held[index].samples[position - start]
      }
      end = start
    }
  }

  private mutating func hold(_ block: Block) -> [Float] {
    var output: [Float] = []
    let hopeless = block.score < Self.edge || held.contains { $0.score < Self.edge }
    if following || (hopeless && !held.contains { $0.separated || $0.unfinished }) {
      output = release(before: .nobody)
      followedBeforeHeld = following
    } else if held.count == Self.patience {
      output = release(before: .nobody, count: 1)
      followedBeforeHeld = false
    }
    held.append(block)
    return output
  }

  /// Words don't end at block borders, so original audio also keeps 200 ms on both sides.
  private mutating func release(before next: Answer, count: Int? = nil) -> [Float] {
    let blocks = held.prefix(count ?? held.count)
    guard let first = blocks.first, let last = blocks.last else { return [] }
    // Separated matches alone vouch less for the original audio around them.
    let least = next == .original || known ? -1 : Self.likely
    var output =
      next == .nobody ? blocks.flatMap(Self.silence) : confirmed(blocks, least: least)
    if trailing {
      let margin = first.samples.prefix(Self.margin)
      output.replaceSubrange(..<margin.count, with: margin)
      trailing = false
    }
    if next == .original {
      let margin = last.samples.suffix(Self.margin)
      output.replaceSubrange((output.count - margin.count)..., with: margin)
    }
    held.removeFirst(blocks.count)
    return output
  }

  private static func silence(_ block: Block) -> [Float] {
    block.passed
  }
}
