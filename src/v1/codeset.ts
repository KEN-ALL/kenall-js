/**
 * The decoder of code sets: every code of a data version (postal codes, JIS X
 * 0402 municipality codes, corporate numbers and qualified invoice issuer
 * numbers) in a compact form, for checking codes offline. Opening a set
 * decodes only its top levels; a lookup decodes the block holding its code,
 * once, and keeps it.
 *
 * The codes form a digit trie whose nodes, the 10-bit masks of the digits
 * that follow them, are coded with a binary range coder (LZMA's) in context.
 * The trie is cut into a top stream and blocks that decode on their own;
 * codes made of a prefix and a dense serial number are kept instead as
 * presence bits of their serials, scrambled serials unscrambled first by an
 * affine map. The sets in `__tests__/fixtures/` pin the format.
 */

const MAGIC = [0x4b, 0x44, 0x43, 0x53]; // "KDCS"
const FORMAT_VERSION = 1;
const MAX_WIDTH = 15;
const MODE_ADAPTIVE = 0;
const MODE_FROZEN = 1;

const PROB_BITS = 12;
const ONE = 1 << PROB_BITS;
const TOP_BITS = 24;
/** Flips the sign bit so that `<` on int32s orders them as uint32s. */
const SIGN = -0x80000000;
const COUNT_LIMIT = 255;

const LEVEL_BITS = 5;
/** P(bit == 1) in 1/4096 of each level of a frozen table. */
const PROBABILITIES = [
  1, 2, 4, 6, 11, 18, 30, 50, 84, 138, 226, 366, 578, 884, 1293, 1785, 2311,
  2803, 3212, 3518, 3730, 3870, 3958, 4012, 4046, 4066, 4078, 4085, 4090, 4092,
  4094, 4095,
];
const SHAPES = 1 + 9 * 3;
const TABLE_CONTEXTS = 2 + 32;

const SERIAL_CHUNK = 16384;

/** The most subtree roots looked up in a table rather than by bisection. */
const MAX_ROOT_TABLE = 10_000;
const SERIAL_HISTORY = 4;

/** 10 ** n, exact up to n = 15, as every code is. */
const pow10 = (n: number): number => 10 ** n;

/**
 * `x mod m` for integers 0 <= `x` < 2 ** 53 and `m` > 0. Of doubles not known
 * to be int32, `%` is a call to the C library, several times slower than a
 * division. The quotient rounded up to `x / m`'s integer is the one error the
 * division makes; the remainder then comes out negative.
 */
function mod(x: number, m: number): number {
  const r = x - Math.floor(x / m) * m;
  return r < 0 ? r + m : r;
}

function contextIndex(
  depth: number,
  bit: number,
  lower: number,
  prevBit: number,
  incoming: number
): number {
  let shape = 0;
  if (bit > 0) {
    const below = (lower >> (bit - 1)) & 1 ? 2 : lower ? 1 : 0;
    shape = 1 + (bit - 1) * 3 + below;
  }
  return ((depth * SHAPES + shape) * 2 + prevBit) * 10 + incoming;
}

interface Model {
  p1(ctx: number): number;
  update(ctx: number, bit: number): void;
}

/** Counts that learn as the stream decodes, starting even. */
class Adaptive implements Model {
  private readonly zeros: Uint16Array;
  private readonly ones: Uint16Array;

  constructor(contexts: number) {
    this.zeros = new Uint16Array(contexts).fill(1);
    this.ones = new Uint16Array(contexts).fill(1);
  }

  p1(ctx: number): number {
    const total = this.zeros[ctx] + this.ones[ctx];
    const p = Math.floor((this.ones[ctx] * ONE + (total >> 1)) / total);
    return Math.min(ONE - 1, Math.max(1, p));
  }

  update(ctx: number, bit: number): void {
    if (bit) {
      this.ones[ctx] += 2;
    } else {
      this.zeros[ctx] += 2;
    }
    if (this.zeros[ctx] + this.ones[ctx] > COUNT_LIMIT) {
      this.zeros[ctx] = (this.zeros[ctx] + 1) >> 1;
      this.ones[ctx] = (this.ones[ctx] + 1) >> 1;
    }
  }
}

/** Probabilities fitted by the encoder and shipped with the set. */
class Frozen implements Model {
  constructor(private readonly probabilities: Uint16Array) {}

  p1(ctx: number): number {
    return this.probabilities[ctx];
  }

  update(): void {}
}

/**
 * LZMA's range decoder over one stream; reads past its end as zero bytes.
 * `range` and `code` are uint32s held as int32s of the same bits, which keeps
 * them small integers to the engine.
 */
class RangeDecoder {
  private pos = 4;
  private range = -1;
  private code = 0;

  constructor(private readonly data: Uint8Array) {
    for (let i = 0; i < 4; i++) {
      this.code = (this.code << 8) | (data[i] ?? 0);
    }
  }

  /** A bit coded with `model`'s probability for `ctx`, which then learns it. */
  get(model: Model, ctx: number): number {
    const bound = Math.imul(this.range >>> PROB_BITS, model.p1(ctx));
    let bit: number;
    if ((this.code ^ SIGN) < (bound ^ SIGN)) {
      this.range = bound;
      bit = 1;
    } else {
      this.code = (this.code - bound) | 0;
      this.range = (this.range - bound) | 0;
      bit = 0;
    }
    while (this.range >>> TOP_BITS === 0) {
      this.range <<= 8;
      this.code = (this.code << 8) | (this.data[this.pos++] ?? 0);
    }
    model.update(ctx, bit);
    return bit;
  }
}

class Reader {
  pos = 0;

  constructor(private readonly data: Uint8Array) {}

  take(n: number): Uint8Array {
    if (this.pos + n > this.data.length) {
      throw new Error('truncated code set');
    }
    const out = this.data.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  byte(): number {
    return this.take(1)[0];
  }

  /** A little-endian uint32. */
  u32(): number {
    const bytes = this.take(4);
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  }

  /** A LEB128 varint; every one the format has fits a double exactly. */
  varint(): number {
    let n = 0;
    for (let shift = 0; shift < 56; shift += 7) {
      const byte = this.byte();
      n += (byte & 0x7f) * 2 ** shift;
      if (!(byte & 0x80)) {
        if (!Number.isSafeInteger(n)) {
          break;
        }
        return n;
      }
    }
    throw new Error('malformed varint');
  }
}

function decodeTable(data: Uint8Array, contexts: number): Uint16Array {
  const model = new Adaptive(TABLE_CONTEXTS);
  const decoder = new RangeDecoder(data);
  const probabilities = new Uint16Array(contexts);
  let used = 0;
  for (let i = 0; i < contexts; i++) {
    used = decoder.get(model, used);
    if (!used) {
      probabilities[i] = PROBABILITIES[0]; // never read
      continue;
    }
    let node = 1;
    for (let j = 0; j < LEVEL_BITS; j++) {
      node = node * 2 + decoder.get(model, 2 + node);
    }
    probabilities[i] = PROBABILITIES[node - (1 << LEVEL_BITS)];
  }
  return probabilities;
}

/**
 * The presence bits of one chunk of a serial group, 32 to a word: the range
 * decoder and the adaptive model inlined, as the chunks are most of a large
 * set.
 */
function decodeSerials(data: Uint8Array, length: number): Uint32Array {
  const history = (1 << SERIAL_HISTORY) - 1;
  const zeros = new Uint16Array(1 << SERIAL_HISTORY).fill(1);
  const ones = new Uint16Array(1 << SERIAL_HISTORY).fill(1);
  const presence = new Uint32Array((length + 31) >>> 5);
  // uint32s held as int32s, as in RangeDecoder.
  let range = -1;
  let code = 0;
  let pos = 4;
  for (let i = 0; i < 4; i++) {
    code = (code << 8) | (data[i] ?? 0);
  }
  let ctx = 0;
  for (let i = 0; i < length; i++) {
    const total = zeros[ctx] + ones[ctx];
    const p1 = Math.min(
      ONE - 1,
      Math.max(1, Math.floor((ones[ctx] * ONE + (total >> 1)) / total))
    );
    const bound = Math.imul(range >>> PROB_BITS, p1);
    let bit: number;
    if ((code ^ SIGN) < (bound ^ SIGN)) {
      range = bound;
      bit = 1;
      ones[ctx] += 2;
      presence[i >>> 5] |= 1 << (i & 31);
    } else {
      code = (code - bound) | 0;
      range = (range - bound) | 0;
      bit = 0;
      zeros[ctx] += 2;
    }
    if (zeros[ctx] + ones[ctx] > COUNT_LIMIT) {
      zeros[ctx] = (zeros[ctx] + 1) >> 1;
      ones[ctx] = (ones[ctx] + 1) >> 1;
    }
    while (range >>> TOP_BITS === 0) {
      range <<= 8;
      code = (code << 8) | (data[pos++] ?? 0);
    }
    ctx = ((ctx << 1) | bit) & history;
  }
  return presence;
}

/** The serials from `first` to `first + span - 1`, one presence bit each. */
class SerialGroup {
  private readonly decoded: (Uint32Array | undefined)[];

  constructor(
    readonly first: number,
    readonly span: number,
    private readonly chunks: Uint8Array[]
  ) {
    this.decoded = chunks.map(() => undefined);
  }

  private chunk(index: number): Uint32Array {
    let presence = this.decoded[index];
    if (presence === undefined) {
      const length = Math.min(SERIAL_CHUNK, this.span - index * SERIAL_CHUNK);
      presence = decodeSerials(this.chunks[index], length);
      this.decoded[index] = presence;
    }
    return presence;
  }

  has(serial: number): boolean {
    const offset = serial - this.first;
    if (offset < 0 || offset >= this.span) {
      return false;
    }
    const index = Math.floor(offset / SERIAL_CHUNK);
    const at = offset - index * SERIAL_CHUNK;
    return ((this.chunk(index)[at >>> 5] >>> (at & 31)) & 1) === 1;
  }

  /** Hand `out` every serial present, in order. */
  members(out: (serial: number) => void): void {
    for (let index = 0; index < this.chunks.length; index++) {
      const base = this.first + index * SERIAL_CHUNK;
      const presence = this.chunk(index);
      for (let word = 0; word < presence.length; word++) {
        for (let bits = presence[word]; bits !== 0; bits &= bits - 1) {
          out(base + word * 32 + (31 - Math.clz32(bits & -bits)));
        }
      }
    }
  }
}

/**
 * `a * b mod m` for `a`, `b` < `m` <= 10 ** 15, exact in doubles: `b` is taken
 * in `chunks`, from its top, of `bits` bits each, few enough that neither
 * `r * 2 ** bits` nor `a * chunk` reaches 2 ** 51, and `mod` of their sum is
 * exact.
 */
class MulMod {
  private readonly chunks: number[] = [];
  private readonly scale: number;

  constructor(
    b: number,
    private readonly m: number
  ) {
    const bits = 51 - Math.ceil(Math.log2(m));
    this.scale = 2 ** bits;
    for (; b > 0; b = Math.floor(b / this.scale)) {
      this.chunks.unshift(b % this.scale);
    }
  }

  times(a: number): number {
    let r = 0;
    for (const chunk of this.chunks) {
      r = mod(r * this.scale + a * chunk, this.m);
    }
    return r;
  }
}

/**
 * A serial group whose serials are unscrambled first: the serial `s` is at the
 * index `(s * multiplier + offset) mod 10 ** digits`.
 */
class PermutedGroup {
  /** 10 ** digits. */
  readonly modulus: number;
  private readonly forward: MulMod;
  private readonly backward: MulMod;

  constructor(
    readonly prefix: number,
    digits: number,
    multiplier: number,
    private readonly offset: number,
    private readonly group: SerialGroup
  ) {
    this.modulus = pow10(digits);
    this.forward = new MulMod(multiplier, this.modulus);
    this.backward = new MulMod(
      modInverse(multiplier, this.modulus),
      this.modulus
    );
  }

  has(serial: number): boolean {
    return this.group.has(
      mod(this.forward.times(serial) + this.offset, this.modulus)
    );
  }

  /** Hand `out` every serial present, the map undone, in no order. */
  members(out: (serial: number) => void): void {
    const m = this.modulus;
    this.group.members((index) =>
      out(this.backward.times(mod(index + m - this.offset, m)))
    );
  }
}

/** `a`'s inverse mod `m`, for `a` prime to `m`. */
function modInverse(a: number, m: number): number {
  let [r0, r1] = [a, m];
  let [s0, s1] = [1, 0];
  while (r1 !== 0) {
    const q = Math.floor(r0 / r1);
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  return ((s0 % m) + m) % m;
}

type Read = (ctx: number) => number;

/**
 * Decode the subtree at `depth` whose path so far is the number `prefix`,
 * handing `out` each path that reaches `stop`.
 */
function decodeTree(
  read: Read,
  prefix: number,
  depth: number,
  incoming: number,
  stop: number,
  prev: number[],
  out: (path: number) => void
): void {
  let mask = 0;
  const prevMask = prev[depth];
  for (let bit = 0; bit < 10; bit++) {
    const ctx = contextIndex(depth, bit, mask, (prevMask >> bit) & 1, incoming);
    mask |= read(ctx) << bit;
  }
  prev[depth] = mask;
  for (let digit = 0; digit < 10; digit++) {
    if ((mask >> digit) & 1) {
      const path = prefix * 10 + digit;
      if (depth + 1 === stop) {
        out(path);
      } else {
        decodeTree(read, path, depth + 1, digit, stop, prev, out);
      }
    }
  }
}

/** Which postal codes: those of addresses, of large business offices, or either. */
export type PostalCodeSetKind = 'kenall' | 'jigyosyo' | 'both';

export interface CodeSetOptions {
  /** The version of the data; the latest when unspecified. */
  version?: string;
  /**
   * A set fetched before: when the one asked for is the same, the server says
   * so instead of sending it again, and this one is returned.
   */
  previous?: CodeSet;
}

export interface PostalCodeSetOptions extends CodeSetOptions {
  /** Which postal codes; `both` when unspecified. */
  kind?: PostalCodeSetKind;
}

/**
 * A set of fixed-width decimal codes, as `/postalcode/set/`, `/cities/set/`,
 * `/houjinbangou/set/` and `/invoice/set/` serve it.
 */
export class CodeSet {
  /** What the set holds, and of which version: `<kind>/<version>`. */
  readonly label: string;
  /** How many digits every code has. */
  readonly width: number;
  /** How many codes the set holds. */
  readonly size: number;
  /**
   * The validator the set was served with, which revalidates it; undefined
   * when it was not served or the browser does not expose the header.
   */
  readonly etag: string | undefined;

  private readonly topDepth: number;
  /** 10 ** (width - topDepth): a code divided by it is its subtree's root. */
  private readonly rootScale: number;
  /** 10 ** serialDigits: a code divided by it is its serial group's prefix. */
  private readonly serialScale: number;
  private readonly frozen: Uint16Array | undefined;
  private readonly blocks: Uint8Array[] = [];
  private readonly blockStarts: number[] = [];
  /** The subtree roots, in order. */
  private readonly roots: number[] = [];
  /**
   * The block of each subtree root, -1 for none, indexed by the root: when
   * there are at most `MAX_ROOT_TABLE` of them, else undefined.
   */
  private readonly rootBlocks: Int32Array | undefined = undefined;
  /** The codes of each block decoded, hashed. */
  private readonly decoded: (CodeTable | undefined)[];
  /** The prefixes of the serial groups, and the groups by their slots. */
  private readonly serialPrefixes: CodeTable;
  private readonly serials: SerialGroup[] = [];
  private readonly permuted: PermutedGroup[] = [];

  /**
   * Opens an encoded set.
   *
   * @param data The set's bytes.
   * @param etag The validator it was served with.
   * @throws Error when `data` is not a set this decoder reads.
   */
  constructor(data: Uint8Array, etag?: string) {
    this.etag = etag;
    const reader = new Reader(data);
    if (MAGIC.some((byte) => reader.byte() !== byte)) {
      throw new Error('not a code set');
    }
    if (reader.byte() !== FORMAT_VERSION) {
      throw new Error('unsupported code set version');
    }
    try {
      this.label = new TextDecoder('utf-8', { fatal: true }).decode(
        reader.take(reader.byte())
      );
    } catch (e) {
      if (e instanceof TypeError) {
        throw new Error('malformed code set label');
      }
      throw e;
    }
    const [width, topDepth, mode, serialDigits] = reader.take(4);
    if (
      width < 1 ||
      width > MAX_WIDTH ||
      topDepth >= width ||
      (mode !== MODE_ADAPTIVE && mode !== MODE_FROZEN) ||
      serialDigits >= width
    ) {
      throw new Error('malformed code set header');
    }
    this.width = width;
    this.topDepth = topDepth;
    this.rootScale = pow10(width - topDepth);
    this.serialScale = pow10(serialDigits);
    this.size = reader.u32();
    const numBlocks = reader.u32();
    const contexts = width * SHAPES * 2 * 10;
    this.frozen =
      mode === MODE_FROZEN
        ? decodeTable(reader.take(reader.varint()), contexts)
        : undefined;
    const top = reader.take(reader.varint());
    const sizes: [number, number][] = [];
    for (let i = 0; i < numBlocks; i++) {
      sizes.push([reader.varint(), reader.varint()]);
    }
    const chunkLengths = (span: number): number[] => {
      const lengths: number[] = [];
      for (let i = Math.ceil(span / SERIAL_CHUNK); i > 0; i--) {
        lengths.push(reader.varint());
      }
      return lengths;
    };
    const serialHeads: [number, number, number, number[]][] = [];
    for (let groups = reader.varint(); groups > 0; groups--) {
      const [prefix, first, span] = [
        reader.varint(),
        reader.varint(),
        reader.varint(),
      ];
      if (first + span > pow10(serialDigits)) {
        throw new Error('malformed serial group');
      }
      serialHeads.push([prefix, first, span, chunkLengths(span)]);
    }
    const permutedHeads: [number, number, number, number, number, number][] =
      [];
    const permutedLengths: number[][] = [];
    for (let groups = reader.varint(); groups > 0; groups--) {
      const head: [number, number, number, number, number, number] = [
        reader.varint(),
        reader.varint(),
        reader.varint(),
        reader.varint(),
        reader.varint(),
        reader.varint(),
      ];
      const [digits, prefix, multiplier, offset, first, span] = head;
      if (
        digits < 1 ||
        digits >= width ||
        prefix >= pow10(width - digits) ||
        multiplier <= 0 ||
        multiplier >= pow10(digits) ||
        multiplier % 2 === 0 ||
        multiplier % 5 === 0 ||
        offset >= pow10(digits) ||
        first + span > pow10(digits)
      ) {
        throw new Error('malformed permuted group');
      }
      permutedHeads.push(head);
      permutedLengths.push(chunkLengths(span));
    }
    for (const [, n] of sizes) {
      this.blocks.push(reader.take(n));
    }
    this.serialPrefixes = new CodeTable(serialHeads.map(([prefix]) => prefix));
    for (const [prefix, first, span, lengths] of serialHeads) {
      const chunks = lengths.map((n) => reader.take(n));
      this.serials[this.serialPrefixes.slot(prefix)] = new SerialGroup(
        first,
        span,
        chunks
      );
    }
    permutedHeads.forEach(
      ([digits, prefix, multiplier, offset, first, span], i) => {
        const chunks = permutedLengths[i].map((n) => reader.take(n));
        this.permuted.push(
          new PermutedGroup(
            prefix,
            digits,
            multiplier,
            offset,
            new SerialGroup(first, span, chunks)
          )
        );
      }
    );
    if (reader.pos !== data.length) {
      throw new Error('code set length mismatch');
    }

    if (topDepth > 0) {
      this.run(top, (read, prev) =>
        decodeTree(read, 0, 0, 0, topDepth, prev, (root) =>
          this.roots.push(root)
        )
      );
    } else if (numBlocks > 0) {
      this.roots.push(0);
    }
    let start = 0;
    for (const [subtrees] of sizes) {
      this.blockStarts.push(start);
      start += subtrees;
    }
    if (start !== this.roots.length) {
      throw new Error('code set blocks do not match its top levels');
    }
    if (pow10(topDepth) <= MAX_ROOT_TABLE) {
      this.rootBlocks = new Int32Array(pow10(topDepth)).fill(-1);
      for (let block = 0; block < sizes.length; block++) {
        const last = this.blockStarts[block] + sizes[block][0];
        for (let i = this.blockStarts[block]; i < last; i++) {
          this.rootBlocks[this.roots[i]] = block;
        }
      }
    }
    this.decoded = this.blocks.map(() => undefined);
  }

  /**
   * Whether `code`, exactly {@link width} ASCII digits, is in the set.
   * Anything else is not: a corporate number goes without its check digit,
   * the leading one, and an invoice issuer number without the T as well.
   */
  has(code: string): boolean {
    const width = this.width;
    if (code.length !== width) {
      return false;
    }
    // In two int32 pieces, the last 9 digits and the rest: a chain of double
    // multiplications over all of them costs more than the lookup after.
    const head = width > 9 ? width - 9 : 0;
    let high = 0;
    let low = 0;
    for (let i = 0; i < head; i++) {
      const digit = code.charCodeAt(i) - 48;
      if (digit >>> 0 > 9) {
        return false;
      }
      high = (high * 10 + digit) | 0;
    }
    for (let i = head; i < width; i++) {
      const digit = code.charCodeAt(i) - 48;
      if (digit >>> 0 > 9) {
        return false;
      }
      low = (low * 10 + digit) | 0;
    }
    const n = high * 1e9 + low;
    for (const permuted of this.permuted) {
      if (Math.floor(n / permuted.modulus) === permuted.prefix) {
        return permuted.has(mod(n, permuted.modulus));
      }
    }
    if (this.serials.length > 0) {
      const slot = this.serialPrefixes.slot(Math.floor(n / this.serialScale));
      if (slot >= 0) {
        return this.serials[slot].has(mod(n, this.serialScale));
      }
    }
    const block = this.blockOf(Math.floor(n / this.rootScale));
    return block >= 0 && this.block(block).slot(n) >= 0;
  }

  /** The block of the subtree `root`, or -1. */
  private blockOf(root: number): number {
    if (this.rootBlocks !== undefined) {
      return this.rootBlocks[root];
    }
    const ordinal = binarySearch(this.roots, root);
    if (ordinal < 0) {
      return -1;
    }
    let lo = 0;
    let hi = this.blockStarts.length;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.blockStarts[mid] <= ordinal) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  /** Every code, in order, zero-padded to {@link width} digits. */
  codes(): string[] {
    // In order without sorting them all: the blocks decode in order, and each
    // group's codes, a range of their own, are in order but for a permuted
    // group's. The groups' runs, in the order of their ranges, are merged
    // with the blocks'.
    const trie: number[] = [];
    for (let index = 0; index < this.blocks.length; index++) {
      this.decodeBlock(index, (code) => trie.push(code));
    }
    const runs: { start: number; serials: ArrayLike<number> }[] = [];
    this.serials.forEach((group, slot) => {
      const serials: number[] = [];
      group.members((serial) => serials.push(serial));
      runs.push({
        start: this.serialPrefixes.keys[slot] * this.serialScale,
        serials,
      });
    });
    for (const permuted of this.permuted) {
      const serials: number[] = [];
      permuted.members((serial) => serials.push(serial));
      runs.push({
        start: permuted.prefix * permuted.modulus,
        serials:
          permuted.modulus <= 2 ** 32
            ? radixSorted(serials)
            : Float64Array.from(serials).sort(),
      });
    }
    runs.sort((a, b) => a.start - b.start);
    const out: string[] = [];
    const add = (code: number) =>
      out.push(String(code).padStart(this.width, '0'));
    let next = 0;
    for (const { start, serials } of runs) {
      for (let i = 0; i < serials.length; i++) {
        const code = start + serials[i];
        while (next < trie.length && trie[next] < code) {
          add(trie[next++]);
        }
        add(code);
      }
    }
    while (next < trie.length) {
      add(trie[next++]);
    }
    return out;
  }

  /** Decode one stream with a fresh model. */
  private run(data: Uint8Array, body: (read: Read, prev: number[]) => void) {
    const decoder = new RangeDecoder(data);
    const model: Model =
      this.frozen !== undefined
        ? new Frozen(this.frozen)
        : new Adaptive(this.width * SHAPES * 2 * 10);
    body((ctx) => decoder.get(model, ctx), new Array(this.width + 1).fill(0));
  }

  private block(index: number): CodeTable {
    let codes = this.decoded[index];
    if (codes === undefined) {
      const out: number[] = [];
      this.decodeBlock(index, (code) => out.push(code));
      codes = new CodeTable(out);
      this.decoded[index] = codes;
    }
    return codes;
  }

  /** Hand `out` the codes of a block, in order. */
  private decodeBlock(index: number, out: (code: number) => void): void {
    const first = this.blockStarts[index];
    const last =
      index + 1 < this.blockStarts.length
        ? this.blockStarts[index + 1]
        : this.roots.length;
    this.run(this.blocks[index], (read, prev) => {
      for (const root of this.roots.slice(first, last)) {
        const incoming = this.topDepth > 0 ? root % 10 : 0;
        decodeTree(read, root, this.topDepth, incoming, this.width, prev, out);
      }
    });
  }
}

/**
 * Codes in an open-addressing hash table, at most half full, -1 marking a free
 * slot. A block's codes are kept in one: looking one up in its sorted codes by
 * bisection mispredicted a branch at nearly every step, and that was most of a
 * lookup's time.
 */
class CodeTable {
  readonly keys: Float64Array;
  private readonly bits: number;

  constructor(codes: ArrayLike<number>) {
    let bits = 1;
    while (1 << bits < codes.length * 2) {
      bits++;
    }
    this.bits = bits;
    this.keys = new Float64Array(1 << bits).fill(-1);
    const mask = this.keys.length - 1;
    for (let i = 0; i < codes.length; i++) {
      let slot = this.hash(codes[i]);
      while (this.keys[slot] >= 0) {
        slot = (slot + 1) & mask;
      }
      this.keys[slot] = codes[i];
    }
  }

  /** The slot of `code`, or -1. */
  slot(code: number): number {
    const mask = this.keys.length - 1;
    for (let slot = this.hash(code); ; slot = (slot + 1) & mask) {
      const key = this.keys[slot];
      if (key === code) {
        return slot;
      }
      if (key < 0) {
        return -1;
      }
    }
  }

  /** Fibonacci hashing of the code's low 32 bits. */
  private hash(code: number): number {
    return Math.imul(code | 0, 0x9e3779b1) >>> (32 - this.bits);
  }
}

/**
 * `values`, each below 2 ** 32, sorted by their 16-bit halves (LSD radix): a
 * permuted group's serials come out scrambled, millions of them for the sole
 * proprietors' invoice numbers, which a comparison sort takes several times
 * longer over.
 */
function radixSorted(values: number[]): Uint32Array {
  let from = Uint32Array.from(values);
  let to = new Uint32Array(from.length);
  for (let shift = 0; shift < 32; shift += 16) {
    const counts = new Uint32Array(1 << 16);
    for (let i = 0; i < from.length; i++) {
      counts[(from[i] >>> shift) & 0xffff]++;
    }
    let sum = 0;
    for (let digit = 0; digit < counts.length; digit++) {
      const count = counts[digit];
      counts[digit] = sum;
      sum += count;
    }
    for (let i = 0; i < from.length; i++) {
      to[counts[(from[i] >>> shift) & 0xffff]++] = from[i];
    }
    [from, to] = [to, from];
  }
  return from;
}

/** Where `value` is in the sorted `values`, or -1. */
function binarySearch(values: ArrayLike<number>, value: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < value) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo < values.length && values[lo] === value ? lo : -1;
}
