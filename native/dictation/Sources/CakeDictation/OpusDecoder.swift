import AVFAudio
import DictationProtocol
import Foundation

/// Decodes one recording's Opus packets to 16 kHz mono with the system codec, in memory only.
final class OpusDecoder {
  private let input: AVAudioFormat
  private let output: AVAudioFormat
  private let converter: AVAudioConverter

  init() throws {
    var description = AudioStreamBasicDescription(
      mSampleRate: 16_000, mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0,
      mFramesPerPacket: UInt32(OpusPackets.samplesPerPacket), mBytesPerFrame: 0,
      mChannelsPerFrame: 1, mBitsPerChannel: 0, mReserved: 0)
    guard let input = AVAudioFormat(streamDescription: &description),
      let output = AVAudioFormat(
        commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false),
      let converter = AVAudioConverter(from: input, to: output)
    else { throw ProtocolError.invalidRequest }
    self.input = input
    self.output = output
    self.converter = converter
  }

  func decode(_ packets: [Data]) throws -> [Float] {
    guard !packets.isEmpty else { return [] }
    let compressed = AVAudioCompressedBuffer(
      format: input, packetCapacity: AVAudioPacketCount(packets.count),
      maximumPacketSize: OpusPackets.maximumPacketBytes)
    var offset = 0
    for (index, packet) in packets.enumerated() {
      packet.copyBytes(
        to: compressed.data.assumingMemoryBound(to: UInt8.self).advanced(by: offset),
        count: packet.count)
      compressed.packetDescriptions![index] = AudioStreamPacketDescription(
        mStartOffset: Int64(offset), mVariableFramesInPacket: 0,
        mDataByteSize: UInt32(packet.count))
      offset += packet.count
    }
    compressed.byteLength = UInt32(offset)
    compressed.packetCount = AVAudioPacketCount(packets.count)
    guard
      let decoded = AVAudioPCMBuffer(
        pcmFormat: output,
        frameCapacity: AVAudioFrameCount((packets.count + 2) * OpusPackets.samplesPerPacket))
    else { throw ProtocolError.invalidRequest }
    // `convert` calls this block before it returns, never concurrently.
    nonisolated(unsafe) var pending: AVAudioCompressedBuffer? = compressed
    var failure: NSError?
    // The converter keeps its state, so the next packets continue this recording.
    let status = converter.convert(to: decoded, error: &failure) { _, status in
      defer { pending = nil }
      status.pointee = pending == nil ? .noDataNow : .haveData
      return pending
    }
    guard status != .error, let samples = decoded.floatChannelData?[0] else {
      throw failure ?? ProtocolError.invalidRequest
    }
    return UnsafeBufferPointer(start: samples, count: Int(decoded.frameLength)).map {
      $0.isFinite ? max(-1, min(1, $0)) : 0
    }
  }
}
