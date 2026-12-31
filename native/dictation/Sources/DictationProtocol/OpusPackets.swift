import Foundation

/// Length-prefixed Opus packets of a phone recording: a big-endian UInt16 size, then the packet.
/// Every packet is 20 ms of mono speech, so a packet count is also a duration.
public enum OpusPackets {
  public static let samplesPerPacket = 320
  public static let maximumPackets = AudioRequest.maximumSamples / samplesPerPacket
  /// RFC 6716, section 3.4: the largest frame of an Opus packet.
  public static let maximumPacketBytes = 1275

  public static func parse(_ encoded: String) throws -> [Data] {
    guard encoded.utf8.count <= 854_000, let data = Data(base64Encoded: encoded) else {
      throw ProtocolError.invalidRequest
    }
    var packets: [Data] = []
    var offset = 0
    while offset < data.count {
      guard data.count - offset >= 2, packets.count < maximumPackets else {
        throw ProtocolError.invalidRequest
      }
      let size = Int(data[offset]) << 8 | Int(data[offset + 1])
      offset += 2
      guard size > 0, size <= maximumPacketBytes, data.count - offset >= size else {
        throw ProtocolError.invalidRequest
      }
      let packet = data.subdata(in: offset..<(offset + size))
      guard isMono20Milliseconds(packet[0]) else { throw ProtocolError.invalidRequest }
      packets.append(packet)
      offset += size
    }
    return packets
  }

  /// RFC 6716, section 3.1. The first byte names the frame size, the channels and the frame count.
  static func isMono20Milliseconds(_ toc: UInt8) -> Bool {
    let configuration = toc >> 3
    let twentyMilliseconds =
      configuration < 12
      ? configuration % 4 == 1 : configuration < 16 ? configuration % 2 == 1 : configuration % 4 == 3
    return twentyMilliseconds && toc & 0b100 == 0 && toc & 0b11 == 0
  }
}

/// The next packets of one continuous stream. Another ID begins a new one.
public struct StreamRequest: Decodable, Sendable {
  public let streamId: String
  public let opus: String

  public static func decode(_ line: String) throws -> StreamRequest {
    let request = try JSONDecoder().decode(StreamRequest.self, from: Data(line.utf8))
    try AudioRequest.validateID(request.streamId)
    return request
  }
}
