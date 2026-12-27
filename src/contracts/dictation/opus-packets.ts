/** The largest packet of RFC 6716. */
const MAX_PACKET_BYTES = 1275;

/** Joins packets, each behind its size as a big-endian 16-bit number. */
export function framePackets(packets: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const framed = new Uint8Array(packets.reduce((total, packet) => total + 2 + packet.length, 0));
  let offset = 0;
  for (const packet of packets) {
    framed[offset] = packet.length >> 8;
    framed[offset + 1] = packet.length & 0xff;
    framed.set(packet, offset + 2);
    offset += 2 + packet.length;
  }
  return framed;
}

/** Returns undefined unless the bytes are complete packets of a valid size. */
export function unframePackets(framed: Uint8Array): Uint8Array[] | undefined {
  const packets: Uint8Array[] = [];
  let offset = 0;
  while (offset < framed.length) {
    const size = (framed[offset]! << 8) | (framed[offset + 1] ?? 0);
    const end = offset + 2 + size;
    if (size === 0 || size > MAX_PACKET_BYTES || end > framed.length) return undefined;
    packets.push(framed.subarray(offset + 2, end));
    offset = end;
  }
  return packets;
}
