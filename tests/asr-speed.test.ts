import { describe, expect, test } from 'vitest';
import { checkDraft } from '../src/speech/draft';
import { patchEncoder, windowSeconds } from '../src/speech/encoderWindow';

const utf8 = new TextEncoder();
const text = new TextDecoder();

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const varint = (value: number): Uint8Array => {
  const out: number[] = [];
  let v = value;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v) byte |= 0x80;
    out.push(byte);
  } while (v);
  return new Uint8Array(out);
};

const fieldBytes = (num: number, data: Uint8Array) =>
  concat(varint((num << 3) | 2), varint(data.length), data);
const fieldString = (num: number, value: string) => fieldBytes(num, utf8.encode(value));
const fieldVarint = (num: number, value: number) => concat(varint(num << 3), varint(value));

type Field = { num: number; wire: number; value?: number; bytes?: Uint8Array };

function readFields(buf: Uint8Array): Field[] {
  const out: Field[] = [];
  let at = 0;
  const readVarint = () => {
    let value = 0;
    let shift = 0;
    for (;;) {
      const byte = buf[at++]!;
      value += (byte & 0x7f) * 2 ** shift;
      if (!(byte & 0x80)) return value;
      shift += 7;
    }
  };
  while (at < buf.length) {
    const tag = readVarint();
    const num = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const len = readVarint();
      out.push({ num, wire, bytes: buf.slice(at, at + len) });
      at += len;
    } else if (wire === 0) {
      out.push({ num, wire, value: readVarint() });
    } else {
      throw new Error(`unsupported wire type ${wire}`);
    }
  }
  return out;
}

const one = (fields: Field[], num: number): Field => {
  const found = fields.filter((f) => f.num === num);
  expect(found).toHaveLength(1);
  return found[0]!;
};
const strings = (fields: Field[], num: number) =>
  fields.filter((f) => f.num === num).map((f) => text.decode(f.bytes));

const node = (inputs: string[], output: string, name: string, op: string) =>
  concat(
    ...inputs.map((input) => fieldString(1, input)),
    fieldString(2, output),
    fieldString(3, name),
    fieldString(4, op),
  );

const tensor = (name: string, raw: number[], dims: number[] = [1], dataType = 1) =>
  concat(
    ...dims.map((d) => fieldVarint(1, d)),
    fieldVarint(2, dataType),
    fieldString(8, name),
    fieldBytes(9, Uint8Array.from(raw)),
  );

/** A minimal model: one graph with the Add node and the real position initializer. */
const fakeModel = () =>
  concat(
    fieldBytes(
      7,
      concat(
        fieldBytes(1, node(['/Transpose_output_0', 'embed_positions.weight'], 'add_out', '/Add_2', 'Add')),
        fieldBytes(5, tensor('embed_positions.weight', [1, 2, 3, 4])),
      ),
    ),
  );

describe('encoder window patch', () => {
  test('renames the Add input and leaves the initializer and the original bytes alone', () => {
    const model = fakeModel();
    const before = Uint8Array.from(model);
    const patched = patchEncoder(model);
    expect(patched).not.toBeNull();
    expect(Array.from(model)).toEqual(Array.from(before));

    const graphs = readFields(patched!).filter((f) => f.num === 7);
    expect(graphs).toHaveLength(2);
    const original = readFields(graphs[0]!.bytes!);
    const add = readFields(one(original, 1).bytes!);
    expect(strings(add, 1)).toEqual(['/Transpose_output_0', 'embed_positions.weighu']);
    const initializer = readFields(one(original, 5).bytes!);
    expect(text.decode(one(initializer, 8).bytes)).toBe('embed_positions.weight');
  });

  test('appends the Shape and two Slice nodes with the window initializers', () => {
    const patched = patchEncoder(fakeModel())!;
    const graphs = readFields(patched).filter((f) => f.num === 7);
    const extra = readFields(graphs[1]!.bytes!);
    const nodes = extra.filter((f) => f.num === 1).map((f) => readFields(f.bytes!));
    expect(nodes.map((n) => text.decode(one(n, 4).bytes))).toEqual(['Shape', 'Slice', 'Slice']);
    expect(nodes.map((n) => strings(n, 1))).toEqual([
      ['/Transpose_output_0'],
      ['win_shape', 'win_1', 'win_2', 'win_0'],
      ['embed_positions.weight', 'win_0', 'win_len', 'win_0'],
    ]);
    expect(nodes.map((n) => text.decode(one(n, 2).bytes))).toEqual([
      'win_shape',
      'win_len',
      'embed_positions.weighu',
    ]);

    const initializers = extra.filter((f) => f.num === 5).map((f) => readFields(f.bytes!));
    expect(initializers.map((t) => text.decode(one(t, 8).bytes))).toEqual(['win_0', 'win_1', 'win_2']);
    expect(initializers.map((t) => one(t, 2).value)).toEqual([7, 7, 7]);
    expect(initializers.map((t) => one(t, 1).value)).toEqual([1, 1, 1]);
    expect(initializers.map((t) => Array.from(one(t, 9).bytes!))).toEqual([
      [0, 0, 0, 0, 0, 0, 0, 0],
      [1, 0, 0, 0, 0, 0, 0, 0],
      [2, 0, 0, 0, 0, 0, 0, 0],
    ]);
  });

  test('returns null when the expected Add node is missing', () => {
    const other = concat(fieldBytes(7, fieldBytes(5, tensor('embed_positions.weight', [1, 2, 3, 4]))));
    expect(patchEncoder(other)).toBeNull();
    expect(patchEncoder(new Uint8Array(0))).toBeNull();
  });
});

describe('windowSeconds', () => {
  test.each([
    [0.5, 10],
    [9.2, 11],
    [9.0, 10],
    [40, 30],
  ])('%s s of audio -> %i s window', (seconds, expected) => {
    expect(windowSeconds(seconds * 16000)).toBe(expected);
  });
});

describe('checkDraft', () => {
  const vocab = 6;
  const eos = 3;

  /** One row per logits row; only the listed token ids get high scores, all others are -1. */
  const rows = (peaks: number[], promptLength: number, draftLength: number) => {
    const out = new Float32Array((promptLength + draftLength) * vocab).fill(-1);
    peaks.forEach((id, k) => {
      out[(promptLength - 1 + k) * vocab + id] = 100;
    });
    return out;
  };

  test('full match then eos', () => {
    const logits = rows([1, 2, eos], 2, 2);
    expect(checkDraft(logits, vocab, 2, [1, 2], eos)).toEqual({ tokens: [1, 2], done: true });
  });

  test('full match and one more word', () => {
    const logits = rows([1, 2, 2], 2, 2);
    expect(checkDraft(logits, vocab, 2, [1, 2], eos)).toEqual({ tokens: [1, 2, 2], done: false });
  });

  test('mismatch in the middle', () => {
    const logits = rows([1, 0], 2, 3);
    expect(checkDraft(logits, vocab, 2, [1, 2, 4], eos)).toEqual({ tokens: [1, 0], done: false });
  });

  test('first token wrong', () => {
    const logits = rows([2], 2, 1);
    expect(checkDraft(logits, vocab, 2, [1], eos)).toEqual({ tokens: [2], done: false });
  });

  test('empty draft', () => {
    const logits = rows([2], 2, 0);
    expect(checkDraft(logits, vocab, 2, [], eos)).toEqual({ tokens: [2], done: false });
  });

  test('ignores ids above eos even with the highest logit', () => {
    const logits = rows([5], 2, 1);
    const row = (2 - 1 + 0) * vocab;
    logits[row + 5] = 1000;
    logits[row + 2] = 10;
    expect(checkDraft(logits, vocab, 2, [1], eos)).toEqual({ tokens: [2], done: false });
  });
});
