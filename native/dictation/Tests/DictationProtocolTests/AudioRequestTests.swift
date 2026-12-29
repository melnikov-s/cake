import DictationProtocol
import Foundation

private struct TestFailure: Error { let message: String }
private func check(_ value: Bool, _ message: String) throws {
  if !value { throw TestFailure(message: message) }
}
private func rejects(_ work: () throws -> Void) throws {
  var rejected = false
  do { try work() } catch { rejected = true }
  try check(rejected, "Expected invalid request to be rejected")
}
private func request(_ values: [Float], final: Bool = false) throws -> AudioRequest {
  let pcm = values.withUnsafeBytes { Data($0).base64EncodedString() }
  return try AudioRequest.decode(
    "{\"utteranceId\":\"focus-1\",\"pcm\":\"\(pcm)\",\"final\":\(final)}")
}

private func decodesMonoFloat32Audio() throws {
  let value = try request([0, 0.5, -0.5, 1, -1], final: true)
  try check(value.samples() == [0, 0.5, -0.5, 1, -1], "Float32 samples round trip")
  try check(value.final, "Final request flag survives decoding")
  try check(request([]).samples().isEmpty, "Empty final flush is valid")
}

private func rejectsMalformedOrUnboundedAudio() throws {
  for pcm in ["not-base64", "AA=="] {
    try rejects {
      _ = try AudioRequest.decode("{\"utteranceId\":\"x\",\"pcm\":\"\(pcm)\",\"final\":false}")
        .samples()
    }
  }
  for value: Float in [.nan, .infinity, 2] { try rejects { _ = try request([value]).samples() } }
  try rejects { _ = try request([Float](repeating: 0, count: 160_001)).samples() }
  try rejects { _ = try AudioRequest.decode("{\"utteranceId\":\"\",\"pcm\":\"\",\"final\":false}") }
}

/// One 20 ms mono frame: SILK wideband (9), hybrid (13) and CELT (31) all say so.
private func opusPacket(_ configuration: UInt8, size: Int = 50) -> Data {
  Data([configuration << 3]) + Data(repeating: 7, count: size - 1)
}
private func framed(_ packets: [Data]) -> String {
  packets.reduce(into: Data()) {
    $0.append(contentsOf: [UInt8($1.count >> 8), UInt8($1.count & 0xff)])
    $0.append($1)
  }.base64EncodedString()
}

private func opusPacketsAreBoundedAndMeasured() throws {
  let packets = [opusPacket(9), opusPacket(13, size: 300), opusPacket(31, size: 1)]
  try check(OpusPackets.parse(framed(packets)) == packets, "Packets round trip")
  try check(OpusPackets.parse("").isEmpty, "A final request may carry no packets")
  try check(OpusPackets.maximumPackets == 500, "Ten seconds of packets")
  for invalid in [
    framed([opusPacket(8)]), framed([opusPacket(10)]), framed([opusPacket(12)]),
    framed([Data([9 << 3 | 0b100, 1])]), framed([Data([9 << 3 | 0b01, 1])]),
    framed([opusPacket(9, size: 1276)]), framed([Data()]),
    Data([0, 9, 72]).base64EncodedString(), Data([0]).base64EncodedString(), "not-base64",
    framed([Data](repeating: opusPacket(9), count: 501)),
  ] { try rejects { _ = try OpusPackets.parse(invalid) } }
  let request = try AudioRequest.decode(
    "{\"utteranceId\":\"x\",\"pcm\":\"\",\"opus\":\"\(framed(packets))\",\"final\":true}")
  try check(request.opus == framed(packets), "Opus requests decode")
  try rejects {
    _ = try AudioRequest.decode(
      "{\"utteranceId\":\"x\",\"pcm\":\"AAAAAA==\",\"opus\":\"\",\"final\":true}")
  }
}

private func gateIgnoresNoiseBeforeAndAfterSpeech() throws {
  var gate = SpeechGate()
  let noise = [Float](repeating: 0.5, count: 4096)
  for _ in 0..<20 {
    try check(gate.append(noise, speech: false).isEmpty, "Loud non-speech never starts recognition")
  }
  let voice = [Float](repeating: 0.001, count: 4096)
  let onset = gate.append(voice, speech: true)
  if case .audio(let audio, _, _) = onset.first {
    try check(
      audio == [Float](repeating: 0.5, count: 9600) + voice,
      "Shared 600 ms lookback preserves quiet speech onset")
  } else {
    throw TestFailure(message: "Expected speech onset")
  }
  try check(gate.append(noise, speech: false).count == 1, "Preserve one tail frame")
  for _ in 0..<4 {
    try check(gate.append(noise, speech: false).isEmpty, "No new windows from long room noise")
  }
  let end = gate.append(noise, speech: false)
  if case .end = end.first {} else { throw TestFailure(message: "Pause finalizes the phrase") }
  for _ in 0..<20 {
    try check(gate.append(noise, speech: false).isEmpty, "Noise after speech remains excluded")
  }
  try check(gate.finish().isEmpty, "Finishing an already completed phrase is not duplicated")
}

private func gateRetainsInternalPausesAndFinalizesShortSpeech() throws {
  var gate = SpeechGate()
  let voice = [Float](repeating: 0.1, count: 4096)
  let noise = [Float](repeating: 0.3, count: 4096)
  _ = gate.append(voice, speech: true)
  _ = gate.append(noise, speech: false)
  try check(gate.append(noise, speech: false).isEmpty, "Hold quiet frames pending resumed speech")
  if case .audio(let audio, _, _) = gate.append(voice, speech: true).first {
    try check(
      audio == [Float](repeating: 0, count: 4096) + voice,
      "Internal pause retains timing without passing background noise")
  } else {
    throw TestFailure(message: "Short pause must not split the phrase")
  }
  if case .end = gate.finish().first {
  } else {
    throw TestFailure(message: "Explicit finish flushes speech")
  }
  try check(gate.finish().isEmpty, "A second final flush is empty")
  try check(
    gate.append([0.001, 0.002], speech: true).isEmpty,
    "Speech shorter than the shared minimum does not start recognition")
  _ = gate.finish()
  if case .audio(let audio, _, _) = gate.append(voice, speech: true).first {
    try check(audio == voice, "No stale preroll or candidate crosses a final boundary")
  } else {
    throw TestFailure(message: "Short qualifying speech is retained")
  }
}

private func gateBoundsContinuousSpeech() throws {
  var gate = SpeechGate()
  let voice = [Float](repeating: 0.1, count: 4096)
  var ended = false
  var deliveredSamples = 0
  for _ in 0..<118 {
    for event in gate.append(voice, speech: true) {
      switch event {
      case .end: ended = true
      case .audio(let audio, _, _): deliveredSamples += audio.count
      }
    }
  }
  try check(ended, "Long speech must finalize a bounded segment")
  try check(
    deliveredSamples == 118 * voice.count, "Duration boundaries must not drop speech samples")
  if case .audio(_, _, _) = gate.append(voice, speech: true).first {
  } else {
    throw TestFailure(message: "Speech continues in the next segment")
  }
}

private func thresholdHysteresisPreservesDefaultsAndAllowsStricterCapture() throws {
  let standard = SpeechThresholds.standard
  let strict = SpeechThresholds(start: 0.85, continuation: 0.7)
  try standard.validate()
  try strict.validate()
  try check(
    standard.isSpeech(0.7, previouslySpeaking: false),
    "The default onset threshold accepts ordinary speech")
  try check(
    !strict.isSpeech(0.7, previouslySpeaking: false),
    "Stricter shared detection rejects ambiguous noise")
  try check(strict.isSpeech(0.9, previouslySpeaking: false), "Confident speech is still accepted")
  try check(
    strict.isSpeech(0.75, previouslySpeaking: true),
    "Continuation uses its lower hysteresis threshold")
  try check(
    !strict.isSpeech(0.65, previouslySpeaking: true), "Speech ends below continuation threshold")
  for invalid in [
    SpeechThresholds(start: .nan, continuation: 0.4),
    SpeechThresholds(start: 1, continuation: 0.4), SpeechThresholds(start: 0.6, continuation: 0),
    SpeechThresholds(start: 0.4, continuation: 0.6),
  ] {
    try rejects { try invalid.validate() }
  }
}

private func sharedGateSettingsPreserveOnsetAndBoundContinuousSegments() throws {
  let settings = SpeechRecognitionSettings(
    thresholds: .standard, minimumSpeechMs: 1000,
    prerollMs: 0, maximumUtteranceSeconds: 5)
  try settings.validate()
  var gate = SpeechGate(settings: settings)
  let voice = [Float](repeating: 0.1, count: 4096)
  let noise = [Float](repeating: 0.7, count: 4096)
  for _ in 0..<3 {
    try check(gate.append(voice, speech: true).isEmpty, "Brief onset remains tentative")
  }
  try check(gate.append(noise, speech: false).isEmpty, "Noise breaks the minimum-speech window")
  for _ in 0..<3 {
    try check(
      gate.append(voice, speech: true).isEmpty, "A broken onset cannot qualify later speech early")
  }
  if case .audio(let audio, _, _) = gate.append(voice, speech: true).first {
    try check(
      audio == [Float](repeating: 0.1, count: 4 * 4096),
      "Zero lookback preserves all qualifying onset frames, not noise")
  } else {
    throw TestFailure(message: "One second of sustained speech starts recognition")
  }
  var segments = 0
  for _ in 0..<16 {
    for event in gate.append(voice, speech: true) { if case .end = event { segments += 1 } }
  }
  try check(segments == 1, "Shared five-second cap finalizes a native segment")
  _ = gate.finish()
  try check(
    gate.append(voice, speech: true).isEmpty,
    "Finishing retains the configured minimum for the next segment")
}

private func sharedLookbackAndSettingsDecodeAreValidated() throws {
  let settings = SpeechRecognitionSettings(
    thresholds: SpeechThresholds(start: 0.85, continuation: 0.5),
    minimumSpeechMs: 500, prerollMs: 300, maximumUtteranceSeconds: 5)
  let data = try JSONEncoder().encode(settings)
  let json = String(decoding: data, as: UTF8.self)
  let request = try AudioRequest.decode(
    "{\"utteranceId\":\"tuned\",\"pcm\":\"\",\"final\":false,\"settings\":\(json)}")
  try check(request.settings == settings, "Recognition requests carry all shared settings")
  var gate = SpeechGate(settings: settings)
  let noise = [Float](repeating: 0.5, count: 4096)
  let voice = [Float](repeating: 0.1, count: 4096)
  for _ in 0..<4 { _ = gate.append(noise, speech: false) }
  try check(gate.append(voice, speech: true).isEmpty, "Minimum duration also applies with lookback")
  if case .audio(let audio, _, _) = gate.append(voice, speech: true).first {
    try check(
      audio == [Float](repeating: 0.5, count: 4800) + voice + voice,
      "Configured lookback is exact and onset remains intact")
  } else {
    throw TestFailure(message: "Expected sustained speech")
  }
  for invalid in [
    SpeechRecognitionSettings(
      thresholds: .standard, minimumSpeechMs: 99, prerollMs: 300, maximumUtteranceSeconds: 5),
    SpeechRecognitionSettings(
      thresholds: .standard, minimumSpeechMs: 500, prerollMs: 1001, maximumUtteranceSeconds: 5),
    SpeechRecognitionSettings(
      thresholds: .standard, minimumSpeechMs: 500, prerollMs: 300, maximumUtteranceSeconds: 4),
  ] {
    let json = String(decoding: try JSONEncoder().encode(invalid), as: UTF8.self)
    try rejects {
      _ = try AudioRequest.decode(
        "{\"utteranceId\":\"bad\",\"pcm\":\"\",\"final\":false,\"settings\":\(json)}")
    }
  }
}

/// Recognized words keep the moment they were spoken, although silence never reaches the decoder.
private func wordsKeepTheirMomentAcrossDroppedSilence() throws {
  var gate = SpeechGate()
  var timeline = SpeechTimeline()
  let frame = SpeechGate.frameSamples
  let voice = [Float](repeating: 0.1, count: frame)
  let silence = [Float](repeating: 0, count: frame)
  var speechSamples = 0
  func feed(_ frames: Int, _ samples: [Float], speech: Bool) {
    for _ in 0..<frames {
      for case .audio(let audio, let source, let voice) in gate.append(samples, speech: speech) {
        timeline.append(count: audio.count, source: source, voice: voice)
        speechSamples += audio.count
      }
    }
  }
  func source(_ start: Int, _ end: Int) -> Range<Int>? {
    timeline.source(of: RecognizedWord(text: "word", startSample: start, endSample: end))
  }
  try check(source(0, 100) == nil, "Nothing was heard yet")
  // Ten silent frames, two spoken, a short pause inside the phrase, one spoken.
  feed(10, silence, speech: false)
  feed(2, voice, speech: true)
  feed(3, silence, speech: false)
  feed(1, voice, speech: true)
  let lookback = 9600
  try check(
    source(lookback, lookback + frame) == (10 * frame)..<(11 * frame),
    "Leading silence counts, and the lookback before the first word does not shift it")
  try check(
    source(lookback + 5 * frame, lookback + 6 * frame) == (15 * frame)..<(16 * frame),
    "A pause within a phrase keeps its length")
  try check(
    source(400, lookback + frame) == (10 * frame)..<(11 * frame),
    "A first word stretched over the lookback starts with the voice")
  try check(
    source(400, 4000)?.lowerBound == 10 * frame - lookback + 400,
    "A quiet word that lies in the lookback stays there")
  // A long pause ends the phrase. Most of it is dropped.
  feed(40, silence, speech: false)
  let second = speechSamples
  feed(2, voice, speech: true)
  try check(second < 20 * frame, "The long pause never reached the recognizer")
  try check(
    source(second + lookback, second + lookback + frame) == (56 * frame)..<(57 * frame),
    "A word after a long pause has its own time, not the recognizer's")
  try check(
    source(second + lookback + frame, speechSamples + 8000)?.upperBound == 58 * frame,
    "Decoder lookahead after the last sample does not lengthen the last word")
}

private func voiceReferenceTests() throws {
  var a = [Float](repeating: 0, count: 256)
  var b = a
  a[0] = 1
  b[1] = 1
  try rejects { _ = try VoiceReferences(embeddings: []) }
  try rejects { _ = try VoiceReferences(embeddings: [[0]]) }
  try rejects { _ = try VoiceReferences(embeddings: [[Float](repeating: 0, count: 256)]) }
  let one = try VoiceReferences(embeddings: [a])
  let both = try VoiceReferences(embeddings: [a, b])
  let removed = try VoiceReferences(embeddings: [b])
  let wrongFirst = try one.selected([b, nil])
  let second = try one.selected([b, a])
  let swapped = try one.selected([a, b])
  let ambiguous = try one.selected([a, a])
  let additive = try both.selected([b, a])
  let remaining = try removed.selected([b, a])
  try check(wrongFirst.isEmpty, "Wrong speaker alone must not establish an identity")
  try check(second == [1] && swapped == [0], "Track order is not identity")
  try check(ambiguous.isEmpty, "Ambiguous separated tracks must not be admitted")
  try check(additive == [0, 1], "Independent matching must preserve the earlier reference")
  try check(remaining == [0], "Removing a reference removes its match")

  var word = b
  word[0] = 0.35
  let ordinary = try one.selected([word, nil])
  let isolated = try one.selected([word, nil], isolatedWord: true)
  let competing = try one.selected([word, b], isolatedWord: true)
  let wrong = try one.selected([nil, b], isolatedWord: true)
  try check(ordinary.isEmpty && competing.isEmpty && wrong.isEmpty && isolated == [0],
    "Short-word allowance is only for matching isolated single-track speech")

  var windows = SpeakerWindows()
  let size = SpeakerWindows.stride + SpeakerWindows.context
  let samples = (0..<160_000).map(Float.init)
  try windows.append(Array(samples.prefix(size - 1)))
  try check(windows.next(final: false) == nil, "Hold the opening until lookahead is available")
  try windows.append(Array(samples.dropFirst(size - 1)))
  try rejects { try windows.append([0]) }
  var output: [Float] = []
  while let window = windows.next(final: true) {
    try check(window.output.lowerBound <= SpeakerWindows.context
      && window.audio.count - window.output.upperBound <= SpeakerWindows.context,
      "Separation context stays bounded without adding lookahead")
    output += window.audio[window.output]
  }
  try check(output == samples, "Lookahead never duplicates audio, including in the final drain")
  try windows.append([1])
  try check(windows.next(final: true)?.audio == [1], "A flushed span retains no old PCM")
  try rejects { try windows.append([Float](repeating: 0, count: 160_001)) }
}

@main
struct ProtocolTests {
  static func main() throws {
    try decodesMonoFloat32Audio()
    try rejectsMalformedOrUnboundedAudio()
    try opusPacketsAreBoundedAndMeasured()
    try rollingTranscriptTests()
    try vocabularyTests()
    try gateIgnoresNoiseBeforeAndAfterSpeech()
    try gateRetainsInternalPausesAndFinalizesShortSpeech()
    try gateBoundsContinuousSpeech()
    try thresholdHysteresisPreservesDefaultsAndAllowsStricterCapture()
    try sharedGateSettingsPreserveOnsetAndBoundContinuousSegments()
    try sharedLookbackAndSettingsDecodeAreValidated()
    try wordsKeepTheirMomentAcrossDroppedSilence()
    try voiceReferenceTests()
    print("Native dictation: protocol, speech-boundary, speaker and rolling-revision tests passed")
  }
}
