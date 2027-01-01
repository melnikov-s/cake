import AVFoundation
import DictationProtocol
import SoundAnalysis

/// The sound classifier of macOS. Unlike the speech detector, it knows a cough, a sip or a knock
/// from a voice. It runs on this Mac and downloads nothing.
final class SoundClassifier {
  private final class Observer: NSObject, SNResultsObserving {
    private(set) var speech: Double?
    func request(_ request: SNRequest, didProduce result: SNResult) {
      guard let result = result as? SNClassificationResult,
        let found = result.classification(forIdentifier: "speech")
      else { return }
      speech = max(speech ?? 0, found.confidence)
    }
  }
  /// Shorter windows know less about a single short word.
  private static let windowSamples = 24_000
  private let format: AVAudioFormat
  private let request: SNClassifySoundRequest

  init() throws {
    guard
      let format = AVAudioFormat(
        commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)
    else { throw ProtocolError.invalidRequest }
    self.format = format
    request = try SNClassifySoundRequest(classifierIdentifier: .version1)
    request.windowDuration = CMTime(value: CMTimeValue(Self.windowSamples), timescale: 16_000)
    request.overlapFactor = 0.75
  }

  /// From 0 to 1, how much the most speechlike part of this sound is speech.
  func speech(in samples: [Float]) throws -> Float? {
    // A few samples more than a window, or it returns no result.
    let length = max(samples.count, Self.windowSamples + 16)
    guard
      let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(length)),
      let channel = buffer.floatChannelData?[0]
    else { return nil }
    buffer.frameLength = AVAudioFrameCount(length)
    channel.update(repeating: 0, count: length)
    (channel + (length - samples.count) / 2).update(from: samples, count: samples.count)
    let observer = Observer()
    let analyzer = SNAudioStreamAnalyzer(format: format)
    try analyzer.add(request, withObserver: observer)
    analyzer.analyze(buffer, atAudioFramePosition: 0)
    analyzer.completeAnalysis()
    return observer.speech.map(Float.init)
  }
}
