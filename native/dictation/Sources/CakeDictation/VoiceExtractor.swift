import CoreML
import DictationProtocol
import FluidAudio
import Foundation

/// Tells whose voice a recording contains, and separates two voices that talk at once.
/// Track ordering can switch on every prediction. Never carry labels between windows.
actor VoiceExtractor {
  private let separator: MLModel
  private let segmentation: MLModel
  private let embeddings: EmbeddingExtractor
  private let frameCount = 589
  /// Separation hears 400 ms on both sides of a block.
  private static let context = 6_400
  private static let size = VoiceFollower.block + 2 * context
  /// Below this similarity only an overlap can still hide an allowed voice.
  private static let doubt: Float = 0.15
  /// Level of a second voice, relative to the allowed one, from which rebuilt audio is
  /// recognized better than the original (-6 dB).
  private static let rival: Float = 0.5

  init(directory: URL) throws {
    let config = MLModelConfiguration()
    config.computeUnits = .cpuAndNeuralEngine
    segmentation = try MLModel(contentsOf: directory.appendingPathComponent("pyannote_segmentation.mlmodelc"), configuration: config)
    embeddings = EmbeddingExtractor(embeddingModel: try MLModel(
      contentsOf: directory.appendingPathComponent("wespeaker_v2.mlmodelc"), configuration: config))
    let separationConfig = MLModelConfiguration()
    separationConfig.computeUnits = .cpuAndGPU
    separator = try MLModel(contentsOf: directory.appendingPathComponent("separator.mlmodelc"), configuration: separationConfig)
  }

  func warmup() throws {
    let probe = (0..<Self.size).map { Float(0.02) * sin(Float($0) * 0.1) }
    _ = try separate(probe)
    _ = try embedding(probe)
  }

  private func input(_ audio: [Float]) throws -> MLFeatureProvider {
    let waveform = try MLMultiArray(shape: [1, 1, NSNumber(value: audio.count)], dataType: .float32)
    waveform.withUnsafeMutableBufferPointer(ofType: Float.self) { destination, _ in
      audio.withUnsafeBufferPointer { _ = destination.update(from: $0) }
    }
    return try MLDictionaryFeatureProvider(dictionary: ["audio": waveform])
  }

  /// Several people talking at once in or right beside the block.
  private func overlaps(_ question: VoiceFollower.Question) throws -> Bool {
    let scores = try speakers(question.recent)
    let near = (question.block.lowerBound - 3_200)..<(question.block.upperBound + 3_200)
    let frames = scores.enumerated().filter { near.contains(495 + 270 * $0.offset) }
    return frames.count(where: { $0.element[4...6].reduce(0, +) > 0.4 }) * 10 > frames.count
  }

  /// pyannote powerset classes: silence, three individual speakers, three pairs.
  private func speakers(_ audio: [Float]) throws -> [[Float]] {
    let padded = audio + [Float](repeating: 0, count: 160_000 - audio.count)
    let result = try segmentation.prediction(from: input(padded))
    guard let scores = result.featureValue(for: "segments")?.multiArrayValue,
      scores.shape.map(\.intValue) == [1, frameCount, 7]
    else { throw ProtocolError.invalidRequest }
    return (0..<max(1, (audio.count - 991) / 270 + 1)).map { frame in
      (0..<7).map { exp(scores[[0, NSNumber(value: frame), NSNumber(value: $0)]].floatValue) }
    }
  }

  /// Reject sustained overlap, a second participant or too little confident speech.
  private func validateEnrollment(_ audio: [Float]) throws {
    var singles = [0, 0, 0]
    var overlap = 0
    for p in try speakers(audio) {
      if p[4...6].reduce(0, +) >= 0.25 { overlap += 1 }
      for i in singles.indices where p[i + 1] >= 0.55 { singles[i] += 1 }
    }
    singles.sort(by: >)
    guard singles[0] >= 60, singles[1] < 6, overlap < 6 else { throw ProtocolError.invalidRequest }
  }

  func enroll(_ samples: [String]) throws -> [Float] {
    guard samples.count == 1 else { throw ProtocolError.invalidRequest }
    let audio = try AudioRequest.decodeSamples(samples[0])
    guard (32_000...128_000).contains(audio.count), rms(audio) > 0.0001 else {
      throw ProtocolError.invalidRequest
    }
    try validateEnrollment(audio)
    return try embedding(audio)
  }

  private func rms(_ audio: [Float]) -> Float {
    (audio.reduce(Float.zero) { $0 + $1 * $1 } / Float(audio.count)).squareRoot()
  }

  private func embedding(_ audio: [Float], trim: Float = 0.04) throws -> [Float] {
    let threshold = audio.reduce(Float.zero) { max($0, abs($1)) } * trim
    guard let start = audio.firstIndex(where: { abs($0) > threshold }),
      let end = audio.lastIndex(where: { abs($0) > threshold })
    else { throw ProtocolError.invalidRequest }
    let clip = Array(audio[start...end])
    let scale = 0.04 / rms(clip)
    // Repeat real waveform (FluidAudio's loop padding), not zeros, for WeSpeaker's
    // fixed 10-second input. Level adjustment is for scoring only.
    let mask = [Float](repeating: 1, count: frameCount)
    guard let result = try embeddings.getEmbeddings(audio: clip.map { $0 * scale }, masks: [mask]).first
    else { throw ProtocolError.invalidRequest }
    return try VoiceReferences.unit(result)
  }

  private func separate(_ audio: [Float]) throws -> [[Float]] {
    let result = try separator.prediction(from: input(audio))
    guard let data = result.featureValue(for: "sources")?.multiArrayValue,
      data.dataType == .float32, data.shape.map(\.intValue) == [2, 1, audio.count],
      data.strides[2].intValue == 1
    else { throw ProtocolError.invalidRequest }
    let sources = data.withUnsafeBufferPointer(ofType: Float.self) { buffer in
      [Array(buffer.prefix(audio.count)), Array(buffer.dropFirst(data.strides[0].intValue).prefix(audio.count))]
    }
    // Scale-invariant training leaves gain unspecified. Project the sum onto
    // the mixture once, preserving relative levels and suppressing residuals.
    var correlation: Float = 0
    var energy: Float = 0
    for i in audio.indices {
      let sum = sources[0][i] + sources[1][i]
      correlation += sum * audio[i]
      energy += sum * sum
    }
    guard energy.isFinite, correlation.isFinite else { throw ProtocolError.invalidRequest }
    let gain = energy > 0 ? correlation / energy : 0
    return sources.map { source in source.map { $0 * gain } }
  }

  /// Require quiet on both sides, including at window seams. Background speech,
  /// cut-off syllables and continuously active sources use the normal gate.
  private func isolatedWord(_ audio: [Float]) -> Bool {
    let threshold = audio.reduce(Float.zero) { max($0, abs($1)) } * 0.04
    guard let start = audio.firstIndex(where: { abs($0) > threshold }),
      let end = audio.lastIndex(where: { abs($0) > threshold })
    else { return false }
    return start >= 1_600 && end < audio.count - 1_600 && (3_200...7_200).contains(end - start + 1)
  }

  /// How well the voice that leads a recording fits the best matching allowed voice.
  func similarity(_ audio: [Float], references: VoiceReferences) throws -> Float {
    guard rms(audio) > 0.00001 else { return -1 }
    return try references.similarity(to: embedding(audio))
  }

  /// Separates a block only if it could matter. A quieter second voice hardly disturbs the
  /// recognizer, but rebuilt audio does, so then the original is better.
  func answer(_ question: VoiceFollower.Question, references: VoiceReferences) throws
    -> VoiceFollower.Answer
  {
    if question.leads || question.score < Self.doubt, try !overlaps(question) {
      return question.leads ? .original : .nobody
    }
    let start = question.block.lowerBound - Self.context
    let audio = question.recent[max(0, start)..<min(question.recent.count, question.block.upperBound + Self.context)]
    let padded = [Float](repeating: 0, count: max(0, -start)) + audio
    guard rms(padded) > 0.00001 else { return .nobody }
    let sources = try separate(padded + [Float](repeating: 0, count: Self.size - padded.count))
    let levels = sources.map(rms)
    let floor = max(0.00001, 0.10 * max(levels[0], levels[1]))
    let short = min(levels[0], levels[1]) < floor && isolatedWord(padded)
    let tracks = try sources.indices.map { i in
      levels[i] >= floor ? try embedding(sources[i], trim: short ? 0.005 : 0.04) : nil
    }
    let selected = try references.selected(tracks, isolatedWord: short)
    guard let voice = selected.first else { return question.leads ? .original : .nobody }
    let block = Self.context..<(Self.context + question.block.count)
    if short { return .word(Array(padded[block])) }
    let levelInBlock = sources.map { rms(Array($0[block])) }
    // Two allowed voices don't have to be separated from each other.
    if selected.count == sources.count || levelInBlock[1 - voice] < Self.rival * levelInBlock[voice] {
      return .original
    }
    var output = [Float](repeating: 0, count: block.count)
    for i in output.indices {
      let ramp = min(1, Float(min(i, output.count - i - 1)) / 80)
      output[i] = min(1, max(-1, sources[voice][block.lowerBound + i])) * ramp
    }
    return .separated(output)
  }
}
