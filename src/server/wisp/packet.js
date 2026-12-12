// Wisp packet parsing / serialization.
//
// Yoroxy patch: payloads are views (subarray) into the received frame, not
// copies, and serialize() writes header and payload into one buffer.
// Invalid input throws TypeError; nothing is logged here.

const text_encoder = new TextEncoder();
const text_decoder = new TextDecoder();

export class WispBuffer {
  constructor(data) {
    if (data instanceof Uint8Array) {
      this.bytes = data;
    } else if (typeof data === "number") {
      this.bytes = new Uint8Array(data);
    } else if (typeof data === "string") {
      this.bytes = text_encoder.encode(data);
    } else {
      throw new TypeError("invalid data type passed to wisp buffer constructor");
    }
    this.size = this.bytes.length;
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
  }

  // A view into the same memory: callers must not retain it past the
  // lifetime of the frame it came from, and must not mutate it.
  slice(index, size) {
    const end = size == null ? undefined : index + size;
    return new WispBuffer(this.bytes.subarray(index, end));
  }
}

export class WispPacket {
  static min_size = 5;
  constructor({ type, stream_id, payload, payload_bytes }) {
    this.type = type;
    this.stream_id = stream_id;
    this.payload_bytes = payload_bytes;
    this.payload = payload;
  }
  static parse(buffer) {
    return new WispPacket({
      type: buffer.view.getUint8(0),
      stream_id: buffer.view.getUint32(1, true),
      payload_bytes: buffer.slice(5),
    });
  }
  static parse_all(buffer) {
    if (buffer.size < WispPacket.min_size) {
      throw new TypeError("packet too small");
    }
    const packet = WispPacket.parse(buffer);
    const payload_class = packet_classes[packet.type];
    if (typeof payload_class === "undefined") {
      throw new TypeError("invalid packet type");
    }
    if (packet.payload_bytes.size < payload_class.min_payload_size) {
      throw new TypeError("payload too small");
    }
    // Fixed-size payloads must be exact: trailing bytes are a malformed
    // packet, not something to silently ignore.
    if (
      payload_class.exact_payload_size !== undefined &&
      packet.payload_bytes.size !== payload_class.exact_payload_size
    ) {
      throw new TypeError("payload has trailing bytes");
    }
    packet.payload = payload_class.parse(packet.payload_bytes);
    return packet;
  }
  serialize() {
    const payload = this.payload.serialize();
    const bytes = new Uint8Array(5 + payload.length);
    const view = new DataView(bytes.buffer);
    view.setUint8(0, this.type);
    view.setUint32(1, this.stream_id, true);
    bytes.set(payload, 5);
    return bytes;
  }
}

export class ConnectPayload {
  static min_payload_size = 3;
  static type = 0x01;
  constructor({ stream_type, port, hostname }) {
    this.stream_type = stream_type;
    this.port = port;
    this.hostname = hostname;
  }
  static parse(buffer) {
    return new ConnectPayload({
      stream_type: buffer.view.getUint8(0),
      port: buffer.view.getUint16(1, true),
      hostname: text_decoder.decode(buffer.slice(3).bytes),
    });
  }
  serialize() {
    const hostname = text_encoder.encode(this.hostname);
    const bytes = new Uint8Array(3 + hostname.length);
    const view = new DataView(bytes.buffer);
    view.setUint8(0, this.stream_type);
    view.setUint16(1, this.port, true);
    bytes.set(hostname, 3);
    return bytes;
  }
}

export class DataPayload {
  static min_payload_size = 0;
  static type = 0x02;
  constructor({ data }) {
    this.data = data;
  }
  static parse(buffer) {
    return new DataPayload({ data: buffer });
  }
  serialize() {
    return this.data.bytes;
  }
}

export class ContinuePayload {
  static min_payload_size = 4;
  static exact_payload_size = 4;
  static type = 0x03;
  constructor({ buffer_remaining }) {
    this.buffer_remaining = buffer_remaining;
  }
  static parse(buffer) {
    return new ContinuePayload({
      buffer_remaining: buffer.view.getUint32(0, true),
    });
  }
  serialize() {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, this.buffer_remaining, true);
    return bytes;
  }
}

export class ClosePayload {
  static min_payload_size = 1;
  static exact_payload_size = 1;
  static type = 0x04;
  constructor({ reason }) {
    this.reason = reason;
  }
  static parse(buffer) {
    return new ClosePayload({
      reason: buffer.view.getUint8(0),
    });
  }
  serialize() {
    return new Uint8Array([this.reason]);
  }
}

export class InfoPayload {
  static min_payload_size = 2;
  static type = 0x05;
  constructor({ major_ver, minor_ver, extensions }) {
    this.major_ver = major_ver;
    this.minor_ver = minor_ver;
    this.extensions = extensions;
  }
  static parse(buffer) {
    return new InfoPayload({
      major_ver: buffer.view.getUint8(0),
      minor_ver: buffer.view.getUint8(1),
      extensions: buffer.slice(2),
    });
  }
  serialize() {
    const extensions = this.extensions ? this.extensions.bytes : new Uint8Array(0);
    const bytes = new Uint8Array(2 + extensions.length);
    bytes[0] = this.major_ver;
    bytes[1] = this.minor_ver;
    bytes.set(extensions, 2);
    return bytes;
  }
}

export const packet_classes = {
  0x01: ConnectPayload,
  0x02: DataPayload,
  0x03: ContinuePayload,
  0x04: ClosePayload,
  0x05: InfoPayload,
};

export const stream_types = {
  TCP: 0x01,
  UDP: 0x02,
};

export const close_reasons = {
  Unknown: 0x01,
  Voluntary: 0x02,
  NetworkError: 0x03,
  IncompatibleExtensions: 0x04,

  InvalidInfo: 0x41,
  UnreachableHost: 0x42,
  NoResponse: 0x43,
  ConnRefused: 0x44,
  TransferTimeout: 0x47,
  HostBlocked: 0x48,
  ConnThrottled: 0x49,

  ClientError: 0x81,
};
