/// Bounded sliding context; lookahead is assessed but never emitted twice. A span flush
/// drains its remaining samples without retaining them into the next text insertion.
public struct SpeakerWindows: Sendable {
  public struct Window: Sendable {
    public let audio: [Float]
    public let output: Range<Int>
  }

  public static let stride = 12_800  // 800 ms center at 16 kHz
  public static let context = 6_400  // 400 ms left and right
  public static let size = stride + 2 * context
  private var history: [Float] = []
  private var pending: [Float] = []

  public init() {}

  public mutating func append(_ samples: [Float]) throws {
    // One bounded wire batch (at most ten seconds), plus the partial window from last time.
    guard samples.count <= 160_000, pending.count < Self.stride + Self.context else {
      throw ProtocolError.invalidRequest
    }
    pending += samples
  }

  public mutating func next(final: Bool) -> Window? {
    guard !pending.isEmpty, final || pending.count >= Self.stride + Self.context else {
      return nil
    }
    let count = min(Self.stride, pending.count)
    let window = Window(
      audio: history + pending.prefix(count + Self.context),
      output: history.count..<(history.count + count))
    history = Array((history + pending.prefix(count)).suffix(Self.context))
    pending.removeFirst(count)
    if final && pending.isEmpty { history = [] }
    return window
  }
}
