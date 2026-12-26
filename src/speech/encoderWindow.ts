/** Edits the Whisper encoder ONNX graph in memory so it accepts windows shorter than 30 s. Pure. */

/** Serialized Add(/Transpose_output_0, embed_positions.weight): field 1 of the second input follows. */
const PATTERN = '/Transpose_output_0';
const INPUT = 'embed_positions.weight';
const PATCHED_INPUT = 'embed_positions.weighu';

const utf8 = new TextEncoder();

function concat(parts: Uint8Array[]): Uint8Array {
  let size = 0;
  for (const part of parts) size += part.length;
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function varint(value: number): Uint8Array {
  const out: number[] = [];
  let v = value;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v) byte |= 0x80;
    out.push(byte);
  } while (v);
  return new Uint8Array(out);
}

function fieldBytes(num: number, data: Uint8Array): Uint8Array {
  return concat([varint((num << 3) | 2), varint(data.length), data]);
}

function fieldString(num: number, text: string): Uint8Array {
  return fieldBytes(num, utf8.encode(text));
}

function fieldVarint(num: number, value: number): Uint8Array {
  return concat([varint(num << 3), varint(value)]);
}

function node(inputs: string[], output: string, name: string, opType: string): Uint8Array {
  return concat([
    ...inputs.map((input) => fieldString(1, input)),
    fieldString(2, output),
    fieldString(3, name),
    fieldString(4, opType),
  ]);
}

function int64Initializer(name: string, value: number): Uint8Array {
  const raw = new Uint8Array(8);
  new DataView(raw.buffer).setBigInt64(0, BigInt(value), true);
  return concat([fieldVarint(1, 1), fieldVarint(2, 7), fieldString(8, name), fieldBytes(9, raw)]);
}

function graph(): Uint8Array {
  return concat([
    fieldBytes(1, node(['/Transpose_output_0'], 'win_shape', 'WinShape', 'Shape')),
    fieldBytes(1, node(['win_shape', 'win_1', 'win_2', 'win_0'], 'win_len', 'WinLength', 'Slice')),
    fieldBytes(
      1,
      node(['embed_positions.weight', 'win_0', 'win_len', 'win_0'], PATCHED_INPUT, 'WinPositions', 'Slice'),
    ),
    fieldBytes(5, int64Initializer('win_0', 0)),
    fieldBytes(5, int64Initializer('win_1', 1)),
    fieldBytes(5, int64Initializer('win_2', 2)),
  ]);
}

function find(bytes: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= bytes.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

/**
 * Renames the encoder's position tensor input and appends the nodes that cut the positions down to the
 * number of frames the encoder actually produced. Returns null when the expected graph nodes are missing.
 */
export function patchEncoder(bytes: Uint8Array): Uint8Array | null {
  const fixed = Uint8Array.from([...utf8.encode(PATTERN), 0x0a, 0x16, ...utf8.encode(INPUT)]);
  const at = find(bytes, fixed);
  if (at < 0) return null;
  const out = bytes.slice();
  out[at + fixed.length - 1] = 'u'.charCodeAt(0);
  return concat([out, fieldBytes(7, graph())]);
}

/** Whole seconds covering the recording plus a second of margin, clamped to Whisper's 10..30 s range. */
export function windowSeconds(samples: number, rate = 16000): number {
  return Math.max(10, Math.min(30, Math.ceil(samples / rate) + 1));
}
