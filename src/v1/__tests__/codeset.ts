import { describe, expect, test } from 'vitest';

import { CodeSet } from '../codeset';
import { postalCodes, sets } from './fixtures/codesets';

// Formulas tell every code of each fixture, but for the postal ones, a slice
// of KEN_ALL listed with them.

function fixture(name: string): Uint8Array {
  return Uint8Array.from(atob(sets[name]), (c) => c.charCodeAt(0));
}

const pad = (code: number, width: number) => String(code).padStart(width, '0');

function synthetic(code: number): boolean {
  const [p, s] = [Math.floor(code / 1000), code % 1000];
  return (
    p % 5 !== 2 &&
    Math.floor(s / 10) % 10 <= p % 7 &&
    s % 10 <= (Math.floor(s / 100) + p) % 10
  );
}

function serial(code: number): boolean {
  const [p, s] = [Math.floor(code / 1_000_000), code % 1_000_000];
  switch (p) {
    case 101:
    case 102:
      return 1 <= s && s <= 20_000 && (Math.floor(s / 4) * 7 + p) % 10 < 7;
    case 555:
      return s === 1 || s === 500_000 || s === 999_999;
    case 700:
      return 1 <= s && s <= 100;
    default:
      return false;
  }
}

const STEP = 202_313;
const ORIGIN = 6_570_193;
const MODULUS = 10_000_000;

/** The s-th code under 81 is 81 followed by (ORIGIN - STEP * s) mod 10**7. */
const scrambled = (s: number) =>
  (ORIGIN + MODULUS - ((STEP * s) % MODULUS)) % MODULUS;

function permuted(code: number, multiplier: number): boolean {
  const [p, x] = [Math.floor(code / MODULUS), code % MODULUS];
  if (p === 81) {
    const s = (((x + MODULUS - ORIGIN) % MODULUS) * multiplier) % MODULUS;
    return s < 20_000 && Math.floor((s * 7) / 3) % 10 < 8;
  }
  const [q, s] = [Math.floor(code / 1_000_000), code % 1_000_000];
  if (q === 900) {
    return 1 <= s && s <= 1_000 && s % 3 !== 0;
  }
  return q === 555 && (s === 1 || s === 500_000 || s === 999_999);
}

describe.each([
  'postal-108-113',
  'postal-108-113-frozen',
])('the postal set %s', (name) => {
  const set = new CodeSet(fixture(name));

  test('holds the codes it was built from', () => {
    expect(set.label).toBe('fixture');
    expect(set.width).toBe(7);
    expect(set.size).toBe(postalCodes.length);
    expect(set.codes()).toEqual(postalCodes);
  });

  test('has them and none other', () => {
    const codes = new Set(postalCodes);
    for (let n = 1_050_000; n < 1_160_000; n++) {
      const code = pad(n, 7);
      expect(set.has(code)).toBe(codes.has(code));
    }
  });
});

test('the synthetic set: several blocks under the top levels', () => {
  const set = new CodeSet(fixture('synthetic'));
  expect(set.label).toBe('synthetic');
  let size = 0;
  for (let c = 0; c < 1_000_000; c++) {
    const expected = synthetic(c);
    size += expected ? 1 : 0;
    if (set.has(pad(c, 6)) !== expected) {
      expect.fail(`${pad(c, 6)}`);
    }
  }
  expect(set.size).toBe(size);
  expect(set.codes()).toHaveLength(size);
});

test('the serial set: two serial groups and a block', () => {
  const set = new CodeSet(fixture('serial'));
  const codes: string[] = [];
  for (const p of [100, 101, 102, 103, 555, 700, 701]) {
    for (let s = 0; s < 1_000_000; s++) {
      const c = p * 1_000_000 + s;
      const expected = serial(c);
      if (expected) {
        codes.push(pad(c, 9));
      }
      if (set.has(pad(c, 9)) !== expected) {
        expect.fail(`${c}`);
      }
    }
  }
  expect(set.codes()).toEqual(codes);
});

test('the permuted set: a permuted group, unscrambled', () => {
  let multiplier = 1;
  while (((MODULUS - STEP) * multiplier) % MODULUS !== 1) {
    multiplier++;
  }
  const set = new CodeSet(fixture('permuted'));
  const codes = [
    ...Array.from({ length: 20_000 }, (_, s) => s)
      .filter((s) => Math.floor((s * 7) / 3) % 10 < 8)
      .map((s) => 81 * MODULUS + scrambled(s)),
    ...Array.from({ length: 1_000 }, (_, i) => i + 1)
      .filter((s) => s % 3 !== 0)
      .map((s) => 900_000_000 + s),
    ...[1, 500_000, 999_999].map((s) => 555_000_000 + s),
  ].sort((a, b) => a - b);
  expect(set.codes()).toEqual(codes.map((c) => pad(c, 9)));
  const probes: number[] = [];
  for (let s = 0; s < 21_000; s++) {
    probes.push(81 * MODULUS + scrambled(s));
  }
  for (let c = 800_000_000; c < 830_000_000; c += 997) {
    probes.push(c);
  }
  for (const p of [555, 899, 900, 901]) {
    for (let s = 0; s < 1_100; s++) {
      probes.push(p * 1_000_000 + s);
    }
    probes.push(p * 1_000_000 + 500_000, p * 1_000_000 + 999_999);
  }
  for (const c of probes) {
    if (set.has(pad(c, 9)) !== permuted(c, multiplier)) {
      expect.fail(`${c}`);
    }
  }
});

test('a malformed code is not in the set', () => {
  const set = new CodeSet(fixture('postal-108-113'));
  const code = postalCodes[0];
  expect(set.has(code)).toBe(true);
  for (const malformed of [
    code.slice(0, 6),
    `${code}1`,
    `${code.slice(0, 3)}-${code.slice(3)}`,
    code.replace(/[0-9]/g, (d) => String.fromCharCode(0xff10 + Number(d))),
    ` ${code}`,
    'abcdefg',
    '',
  ]) {
    expect(set.has(malformed)).toBe(false);
  }
});

test('a damaged set is refused', () => {
  const data = fixture('synthetic');
  const versioned = data.slice();
  versioned[4] = 99;
  const long = new Uint8Array(data.length + 1);
  long.set(data);
  for (const damaged of [
    Uint8Array.from([...new TextEncoder().encode('XDCS'), ...data.slice(4)]),
    versioned,
    data.slice(0, data.length - 1),
    long,
    data.slice(0, 20),
    new Uint8Array(),
  ]) {
    expect(() => new CodeSet(damaged)).toThrow();
  }
});
