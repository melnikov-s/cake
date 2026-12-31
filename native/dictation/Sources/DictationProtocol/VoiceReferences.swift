/// One independent reference per allowed recording. Adding a new sample cannot
/// change the confidence or ambiguity test for an already enabled one.
public struct VoiceReferences: Sendable {
  private let references: [[Float]]

  public static func unit(_ vector: [Float]) throws -> [Float] {
    let length = vector.reduce(Float.zero) { $0 + $1 * $1 }.squareRoot()
    guard vector.count == 256, length.isFinite, length > 0 else { throw ProtocolError.invalidRequest }
    return vector.map { $0 / length }
  }

  private static func similarity(_ a: [Float], _ b: [Float]) -> Float {
    zip(a, b).reduce(Float.zero) { $0 + $1.0 * $1.1 }
  }

  public init(embeddings: [[Float]]) throws {
    guard !embeddings.isEmpty else { throw ProtocolError.invalidRequest }
    references = try embeddings.map(Self.unit)
  }

  /// How well the best matching allowed voice fits one recording, as a cosine.
  public func similarity(to embedding: [Float]) throws -> Float {
    let unit = try Self.unit(embedding)
    return references.map { Self.similarity($0, unit) }.max() ?? -1
  }

  /// Compare separated tracks independently for each allowed identity. Two different
  /// enrolled speakers may both pass. An ambiguous split for one identity may not.
  public func selected(_ tracks: [[Float]?], isolatedWord: Bool = false) throws -> Set<Int> {
    let units = try tracks.map { try $0.map(Self.unit) }
    var selected = Set<Int>()
    for reference in references {
      let scores = units.map { track in track.map { Self.similarity(reference, $0) } ?? -1 }
      guard let best = scores.indices.max(by: { scores[$0] < scores[$1] }) else { continue }
      let score = scores[best]
      let other = scores.indices.filter { $0 != best }.map { scores[$0] }.max() ?? -1
      // A compact isolated word gives less identity evidence than a sentence.
      // Never apply that allowance to a competing track or a clipped turn.
      let margin = score - other
      if (score >= 0.42 && margin >= 0.08)
        || (other > -1 && score >= 0.38 && margin >= 0.25)
        || (isolatedWord && other == -1 && score >= 0.30)
      {
        selected.insert(best)
      }
    }
    return selected
  }
}
