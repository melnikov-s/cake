import DictationProtocol
import FluidAudio
import Foundation

private struct Operation: Decodable {
  let operation: String
}
private struct Enrollment: Decodable {
  let samples: [String]
}
private struct Preparation: Decodable {
  let embeddings: [[Float]]
}
private struct EndRoundRequest: Decodable {
  let speakerRoundId: String
}
private struct DetectionRequest: Decodable {
  let captureId: String
  let pcm: String
  let thresholds: SpeechThresholds?
}

/// One stream of sound in which only the allowed voices count.
private struct FollowedStream {
  var follower = VoiceFollower()
  var detector = VadStreamState.initial()
}

@MainActor
private final class Recognition {
  private let engine: AsrManager
  private let detector: SpeechDetector
  private let boosting: VocabularyBoosting
  /// Missing if this Mac does not have it. Then nothing says that words are false.
  private let sounds = try? SoundClassifier()
  private var speaker: VoiceExtractor?
  private var references: VoiceReferences?
  private let speakerDirectory: URL
  private var speakerRoundId: String?
  private var followed = FollowedStream()
  private var decodedProvisional = false
  private var transcript = RollingTranscript()
  private var timeline = SpeechTimeline()
  private var newSamples = 0
  private var decodeDue = false
  private var utteranceId: String?
  /// The last utterances that another one may go on from: the newest one, and the one that it went
  /// on from itself, in case the newest was only a noise.
  private var resumable: [(id: String, transcript: RollingTranscript)] = []
  private var opus: OpusDecoder?
  /// The open microphone of a page, and the one before it, whose last sound can still arrive.
  private var streams: [(id: String, decoder: OpusDecoder)] = []
  private var settings = SpeechRecognitionSettings.standard
  private var gate = SpeechGate()
  private var pendingSamples: [Float] = []
  private var recognitionState = VadStreamState.initial()
  private var recognitionSpeech = false
  private var captureId: String?
  private var captureState = VadStreamState.initial()
  private var captureSpeech = false
  /// The open microphone of voice mode, apart from the utterance that is cut from it.
  private var captureFollowed = FollowedStream()
  private var captureVerdicts = VoiceVerdicts()
  private let lookaheadSamples = 6_400
  /// New speech that is worth reading everything again. The first words show as soon as they can.
  private var readableSamples: Int { SpeechGate.frameSamples * (transcript.text.isEmpty ? 1 : 3) }
  /// Filtered speech without a word in it (800 ms) after which only that part is read again.
  private let unheardSamples = 12_800

  init(directory: URL, vadURL: URL, vocabularyURL: URL) throws {
    boosting = VocabularyBoosting(directory: vocabularyURL)
    let models = try AsrModels.loadLocal(from: directory, version: .v2)
    engine = AsrManager(config: ASRConfig(tdtConfig: TdtConfig(blankId: 1024)), models: models)
    detector = try SpeechDetector(modelURL: vadURL)
    speakerDirectory = vadURL.deletingLastPathComponent().appendingPathComponent("speaker")
  }

  func warmup() async throws {
    var state = TdtDecoderState.make()
    _ = try await engine.transcribe([Float](repeating: 0, count: 12_800), decoderState: &state)
    _ = try await detector.classify(
      [Float](repeating: 0.00001, count: SpeechGate.frameSamples), state: .initial())
  }

  func prepareVocabulary() async throws { try await boosting.prepare() }

  /// Whether anybody speaks in this frame.
  func detect(_ line: String) async throws -> Bool {
    try await detect(detectionRequest(line)).speech
  }

  /// Whether an allowed voice speaks, for every frame for which this is known by now.
  func detectVoices(_ line: String) async throws -> [String: Any] {
    guard let filter = speaker, let references else { throw ProtocolError.invalidRequest }
    let request = try detectionRequest(line)
    let (samples, speech) = try await detect(request)
    captureVerdicts.append(count: samples.count, speech: speech)
    let settled: [Float]
    (settled, captureFollowed) = try await follow(
      samples, in: captureFollowed, final: false,
      continuation: (request.thresholds ?? .standard).continuation,
      filter: filter, references: references)
    captureVerdicts.settle(settled)
    let before = captureVerdicts.others
    let verdicts = captureVerdicts.take(provisional: captureFollowed.follower.provisional)
    return [
      "verdicts": verdicts, "others": captureVerdicts.others - before,
      "undecided": captureVerdicts.undecided,
    ]
  }

  private func detectionRequest(_ line: String) throws -> DetectionRequest {
    guard line.utf8.count <= 23_000 else { throw ProtocolError.invalidRequest }
    let request = try JSONDecoder().decode(DetectionRequest.self, from: Data(line.utf8))
    guard !request.captureId.isEmpty, request.captureId.utf8.count <= 400 else {
      throw ProtocolError.invalidRequest
    }
    return request
  }

  private func detect(_ request: DetectionRequest) async throws -> (samples: [Float], speech: Bool) {
    let samples = try AudioRequest.decodeSamples(request.pcm)
    let thresholds = request.thresholds ?? .standard
    try thresholds.validate()
    if captureId != request.captureId {
      captureId = request.captureId
      captureState = .initial()
      captureSpeech = false
      captureFollowed = FollowedStream()
      captureVerdicts = VoiceVerdicts()
    }
    let result = try await detector.classify(samples, state: captureState)
    captureState = result.state
    captureSpeech = thresholds.isSpeech(result.probability, previouslySpeaking: captureSpeech)
    return (samples, captureSpeech)
  }

  /// `keepsWords`: hearing nothing does not take back what was recognized before.
  private func decode(
    atCapacity: Bool = false, endpoint: Bool = false, keepsWords: Bool = false,
    provisional: [Float] = []
  ) async throws {
    decodedProvisional = !provisional.isEmpty
    var audio = transcript.audio + provisional
    // Provisional words can be all there was, and their audio withdrawn.
    guard !audio.isEmpty else { return transcript.update([]) }
    if endpoint { audio.append(contentsOf: [Float](repeating: 0, count: lookaheadSamples)) }
    var words = try await recognize(audio, from: transcript.startSample)
    if speakerRoundId != nil {
      let end = transcript.recognizedEnd(with: words)
      let rest = Array(audio.dropFirst(end - transcript.startSample))
      if rest.count(where: { $0 != 0 }) >= unheardSamples {
        words = transcript.completing(words, with: try await recognize(rest, from: end))
      }
    }
    transcript.update(
      words, atCapacity: atCapacity, endpoint: endpoint || keepsWords, restoresLostWords: speakerRoundId != nil)
    newSamples = 0
    decodeDue = false
  }

  private func recognize(_ samples: [Float], from start: Int) async throws -> [RecognizedWord] {
    var audio = samples
    // Parakeet requires at least 300 ms, including for an immediately submitted short command.
    if audio.count < 4_800 {
      audio.append(contentsOf: [Float](repeating: 0, count: 4_800 - audio.count))
    }
    // Fresh state permits revisions anywhere in the window, including punctuation from a
    // previous thinking pause. Carrying decoder tokens would freeze those old decisions.
    var state = TdtDecoderState.make()
    let result = try await engine.transcribe(audio, decoderState: &state)
    guard let timings = result.tokenTimings else {
      throw ASRError.processingFailed("The speech model did not return token timings.")
    }
    let words = buildWordTimings(from: timings).map { word in
      RecognizedWord(
        text: word.word,
        startSample: start + Int(word.startTime * 16_000),
        endSample: start + Int(word.endTime * 16_000),
        confidence: confidence(of: word, in: timings))
    }
    let corrections = try await boosting.corrections(
      text: result.text, timings: timings, audio: audio, words: words)
    return applyingVocabularyCorrections(corrections, to: words)
  }

  /// Punctuation is a guess about the sentence, not about what was heard.
  private func confidence(of word: WordTiming, in tokens: [TokenTiming]) -> Float {
    tokens.filter {
      $0.startTime >= word.startTime && $0.startTime < word.endTime
        && $0.token.contains { $0.isLetter || $0.isNumber }
    }.reduce(1) { min($0, $1.confidence) }
  }

  private func consume(_ events: [SpeechGate.Event]) async throws {
    for event in events {
      switch event {
      case .audio(let samples, let source, let voice):
        timeline.append(count: samples.count, source: source, voice: voice)
        transcript.speechFollows(quiet: max(0, voice - source))
        var offset = 0
        while offset < samples.count {
          if transcript.remainingSamples == 0 {
            try await decode(atCapacity: true)
            guard transcript.remainingSamples > 0 else { throw ProtocolError.invalidRequest }
          }
          let count = min(samples.count - offset, transcript.remainingSamples)
          try transcript.append(Array(samples[offset..<(offset + count)]))
          offset += count
          newSamples += count
        }
      case .end:
        // An audio endpoint is a chance to improve the hypothesis, not a text commit.
        // Quiet room noise remains excluded; the recent audio survives until speech resumes.
        decodeDue = true
      }
    }
  }

  private func classifyRecognition(_ samples: [Float]) async throws {
    let result = try await detector.classify(samples, state: recognitionState)
    recognitionState = result.state
    recognitionSpeech = settings.thresholds.isSpeech(
      result.probability, previouslySpeaking: recognitionSpeech)
    try await consume(gate.append(samples, speech: recognitionSpeech))
  }

  private func resetSpan() {
    utteranceId = nil
    opus = nil
    transcript = RollingTranscript()
    timeline = SpeechTimeline()
    gate = SpeechGate(settings: settings)
    newSamples = 0
    decodeDue = false
    pendingSamples = []
    recognitionState = .initial()
    recognitionSpeech = false
    followed = FollowedStream()
    decodedProvisional = false
  }

  func endRound(_ id: String) async throws {
    try AudioRequest.validateID(id)
    guard speakerRoundId == id else { return }
    speakerRoundId = nil
    resumable = []
    resetSpan()
  }

  private func extractor() async throws -> VoiceExtractor {
    if let speaker { return speaker }
    let filter = try VoiceExtractor(directory: speakerDirectory)
    try await filter.warmup()
    speaker = filter
    return filter
  }

  func enroll(_ request: Enrollment) async throws -> [Float] {
    try await extractor().enroll(request.samples)
  }

  func prepareSpeaker(_ request: Preparation) async throws -> Bool {
    let reused = speaker != nil
    _ = try await extractor()
    references = try VoiceReferences(embeddings: request.embeddings)
    return reused
  }

  private func consumePCM(_ samples: [Float]) async throws {
    pendingSamples.append(contentsOf: samples)
    while pendingSamples.count >= SpeechGate.frameSamples {
      let frame = Array(pendingSamples.prefix(SpeechGate.frameSamples))
      pendingSamples.removeFirst(SpeechGate.frameSamples)
      try await classifyRecognition(frame)
    }
  }

  /// Everything is measured on the original input, so silence costs no model but the detector.
  private func follow(
    _ samples: [Float], in stream: FollowedStream, final: Bool, continuation: Float,
    filter: VoiceExtractor, references: VoiceReferences
  ) async throws -> (settled: [Float], stream: FollowedStream) {
    var (follower, detector) = (stream.follower, stream.detector)
    try follower.append(samples)
    let settled = try await follower.settle(
      final: final,
      speech: { try await self.speech(in: $0, state: &detector, continuation: continuation) },
      compare: { try await filter.similarity($0, references: references) },
      separate: { try await filter.answer($0, references: references) })
    return (settled, FollowedStream(follower: follower, detector: detector))
  }

  private func speech(
    in block: [Float], state: inout VadStreamState, continuation: Float
  ) async throws -> Float {
    var speaking = 0
    for start in stride(from: 0, to: block.count, by: SpeechGate.frameSamples) {
      let frame = Array(block[start..<min(start + SpeechGate.frameSamples, block.count)])
      let result = try await detector.classify(frame, state: state)
      state = result.state
      if result.probability >= continuation { speaking += frame.count }
    }
    return Float(speaking) / Float(block.count)
  }

  /// The speech in audio that isn't settled yet, without changing any stream state.
  private func provisionalSpeech() async throws -> [Float] {
    guard let audio = followed.follower.provisional else { return [] }
    var gate = self.gate
    var state = recognitionState
    var speaking = recognitionSpeech
    var waiting = pendingSamples + audio
    var speech: [Float] = []
    while !waiting.isEmpty {
      let frame = Array(waiting.prefix(SpeechGate.frameSamples))
      waiting.removeFirst(frame.count)
      let result = try await detector.classify(frame, state: state)
      state = result.state
      speaking = settings.thresholds.isSpeech(result.probability, previouslySpeaking: speaking)
      for case .audio(let samples, _, _) in gate.append(frame, speech: speaking) { speech += samples }
    }
    return Array(speech.prefix(transcript.remainingSamples))
  }

  private func samples(_ request: AudioRequest) throws -> [Float] {
    guard let encoded = request.opus else { return try request.samples() }
    let decoder = try opus ?? OpusDecoder()
    opus = decoder
    return try decoder.decode(OpusPackets.parse(encoded))
  }

  /// Voice mode in the browser app: its sound becomes PCM once, for the detector and the words.
  func decodeStream(_ request: StreamRequest) throws -> String {
    let decoder: OpusDecoder
    if let known = streams.first(where: { $0.id == request.streamId }) {
      decoder = known.decoder
    } else {
      decoder = try OpusDecoder()
      streams = streams.suffix(1) + [(request.streamId, decoder)]
    }
    let samples = try decoder.decode(OpusPackets.parse(request.opus))
    return samples.withUnsafeBytes { Data($0).base64EncodedString() }
  }

  private var spokenWords: [[String: Any]] {
    transcript.spoken.compactMap { word in
      timeline.source(of: word).map {
        ["text": word.text, "startMs": $0.lowerBound / 16, "endMs": $0.upperBound / 16]
      }
    }
  }

  func transcribe(_ request: AudioRequest) async throws -> [String: Any] {
    let requestedSettings = request.settings ?? .standard
    if speakerRoundId != request.speakerRoundId {
      speakerRoundId = request.speakerRoundId
      resumable = []
      resetSpan()
    }
    if utteranceId != request.utteranceId {
      // Vocabulary revisions take effect on the next utterance, never halfway through
      // an already committed rolling transcript.
      try await boosting.configure(request.vocabulary ?? [])
      settings = requestedSettings
      resetSpan()
      utteranceId = request.utteranceId
      if let before = resumable.first(where: { $0.id == request.continues }) {
        transcript = before.transcript
        timeline = SpeechTimeline(speech: transcript.beginUtterance())
      } else {
        resumable = []
      }
    } else if requestedSettings != settings {
      throw ProtocolError.invalidRequest
    }
    let samples = try samples(request)
    var speakerPassedSpeech: Bool?
    if request.speakerRoundId != nil {
      guard let filter = speaker, let references else { throw ProtocolError.invalidRequest }
      let settled: [Float]
      (settled, followed) = try await follow(
        samples, in: followed, final: request.final, continuation: settings.thresholds.continuation,
        filter: filter, references: references)
      speakerPassedSpeech = settled.contains { $0 != 0 }
      try await consumePCM(settled)
    } else {
      try await consumePCM(samples)
    }
    if request.final {
      if !pendingSamples.isEmpty { try await classifyRecognition(pendingSamples) }
      pendingSamples = []
      try await consume(gate.finish())
    }
    let provisional = request.final ? [] : try await provisionalSpeech()
    if !provisional.isEmpty { speakerPassedSpeech = true }
    let ends = request.final || decodeDue
    let paused = request.flush == true && !ends
    if ends || paused || newSamples >= readableSamples || decodedProvisional || !provisional.isEmpty {
      try await decode(endpoint: ends, keepsWords: paused, provisional: provisional)
      // The lookahead of an endpoint can hide a single short word, or be what reveals it.
      if paused && transcript.text.isEmpty { try await decode(endpoint: true, provisional: provisional) }
    }
    var response: [String: Any] = ["text": transcript.text]
    if let earlier = transcript.earlier { response["earlier"] = earlier }
    if let speakerPassedSpeech { response["speakerPassedSpeech"] = speakerPassedSpeech }
    if request.wordTimes == true { response["words"] = spokenWords }
    if request.evidence == true, let doubtful = transcript.doubtful,
      let speech = try? sounds?.speech(in: doubtful.audio)
    {
      response["evidence"] = ["confidence": doubtful.confidence, "speech": speech]
    }
    if request.final {
      if request.resumable == true {
        resumable = resumable.filter { $0.id == request.continues } + [(request.utteranceId, transcript)]
      } else {
        // Explicit finalization releases capture-local audio, including the retained overlap.
        resumable = []
      }
      resetSpan()
    }
    // Every result is a full replacement. The renderer owns and protects the spoken insertion.
    return response
  }
}

@main
struct CakeDictation {
  private static func reply(_ value: [String: Any]) throws {
    let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    try FileHandle.standardOutput.write(contentsOf: data + Data([10]))
  }

  @MainActor
  static func main() async {
    AppLogger.minimumLevel = .error
    AppLogger.mirrorsToConsole = false
    do {
      if CommandLine.arguments.dropFirst() == ["--version"] {
        try reply([
          "engine": "FluidAudio/CoreML", "version": "0.17.4", "minimumMacOS": "14.0",
          "protocolVersion": 6,
        ])
        return
      }
      guard CommandLine.arguments.count == 4 else { throw ProtocolError.invalidRequest }
      let recognition = try Recognition(
        directory: URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true),
        vadURL: URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true),
        vocabularyURL: URL(fileURLWithPath: CommandLine.arguments[3], isDirectory: true))
      try await recognition.warmup()
      try reply(["ready": true])
      for try await line in FileHandle.standardInput.bytes.lines {
        guard line.utf8.count <= 1_100_000 else { throw ProtocolError.invalidRequest }
        let operation = try JSONDecoder().decode(Operation.self, from: Data(line.utf8))
        switch operation.operation {
        case "prepareVocabulary":
          try await recognition.prepareVocabulary()
          try reply(["prepared": true])
        case "enroll":
          do {
            let request = try JSONDecoder().decode(Enrollment.self, from: Data(line.utf8))
            let embedding = try await recognition.enroll(request)
            try reply(["embedding": embedding])
          } catch {
            try reply(["error": "Local dictation could not process this request."])
          }
        case "prepareSpeaker":
          let request = try JSONDecoder().decode(Preparation.self, from: Data(line.utf8))
          let reused = try await recognition.prepareSpeaker(request)
          try reply(["speakerPrepared": true, "reused": reused, "protocolVersion": 6])
        case "transcribe":
          try reply(await recognition.transcribe(AudioRequest.decode(line)))
        case "decode":
          try reply(["pcm": try await recognition.decodeStream(StreamRequest.decode(line))])
        case "detectSpeech":
          try reply(["speech": try await recognition.detect(line)])
        case "detectVoices":
          try reply(await recognition.detectVoices(line))
        case "endRound":
          let request = try JSONDecoder().decode(EndRoundRequest.self, from: Data(line.utf8))
          try await recognition.endRound(request.speakerRoundId)
          try reply(["roundEnded": true])
        default: throw ProtocolError.invalidRequest
        }
      }
    } catch {
      try? reply(["error": error.localizedDescription])
      exit(1)
    }
  }
}
