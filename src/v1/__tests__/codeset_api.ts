import { expect, test, vi } from 'vitest';

import { CodeSet, KENALL } from '..';
import { buildAugmentedFetch } from '../fetch_shim';
import { postalCodes, sets } from './fixtures/codesets';

vi.mock('../fetch_shim.js');

const postal = Uint8Array.from(atob(sets['postal-108-113']), (c) =>
  c.charCodeAt(0)
);

function served(etag: string): Response {
  return {
    arrayBuffer: vi
      .fn<Response['arrayBuffer']>()
      .mockResolvedValue(postal.slice().buffer),
    headers: new Headers({ ETag: etag }),
  } as unknown as Response;
}

/** What the fetch shim throws for a non-2xx response. */
function refused(status: number, headers: HeadersInit = {}): Error {
  const e = new Error(`HTTP error ${status}`);
  return Object.assign(e, {
    response: { status, headers: new Headers(headers) },
  });
}

function mockFetch() {
  const fetch = vi.fn<ReturnType<typeof buildAugmentedFetch>>();
  vi.mocked(buildAugmentedFetch).mockReturnValue(fetch);
  return fetch;
}

test('getPostalCodeSet method', async () => {
  const fetch = mockFetch();
  fetch.mockResolvedValue(served('"a"'));
  const set = await new KENALL('key').getPostalCodeSet({
    kind: 'kenall',
    version: '2026-11-28',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toBe('./postalcode/set/');
  expect(fetch.mock.calls[0][1]).toStrictEqual({
    method: 'GET',
    headers: {},
    params: { kind: 'kenall', version: '2026-11-28' },
  });
  expect(set.etag).toBe('"a"');
  expect(set.has(postalCodes[0])).toBe(true);
});

test.each([
  ['getCitySet', './cities/set/'],
  ['getNTACorporateNumberSet', './houjinbangou/set/'],
  ['getNTAQualifiedInvoiceIssuerNumberSet', './invoice/set/'],
] as const)('%s method', async (method, endpoint) => {
  const fetch = mockFetch();
  fetch.mockResolvedValue(served('"a"'));
  const ka = new KENALL('key');
  expect(await ka[method]()).toBeInstanceOf(CodeSet);
  expect(await ka[method]({ version: 'v' })).toBeInstanceOf(CodeSet);
  expect(fetch.mock.calls.map(([url, init]) => [url, init?.params])).toEqual([
    [endpoint, {}],
    [endpoint, { version: 'v' }],
  ]);
});

test('a set fetched before is revalidated', async () => {
  const fetch = mockFetch();
  fetch.mockResolvedValueOnce(served('"a"'));
  fetch.mockRejectedValueOnce(refused(304));
  fetch.mockResolvedValueOnce(served('"b"'));
  const ka = new KENALL('key');
  const previous = await ka.getPostalCodeSet();
  expect(await ka.getPostalCodeSet({ previous })).toBe(previous);
  const changed = await ka.getPostalCodeSet({ previous });
  expect(changed).not.toBe(previous);
  expect(changed.etag).toBe('"b"');
  expect(fetch.mock.calls.map(([, init]) => init?.headers)).toEqual([
    {},
    { 'If-None-Match': '"a"' },
    { 'If-None-Match': '"a"' },
  ]);
});

test('a set being built is asked for again', async () => {
  const fetch = mockFetch();
  fetch.mockRejectedValueOnce(refused(503, { 'Retry-After': '0' }));
  fetch.mockRejectedValueOnce(refused(503, { 'Retry-After': '0' }));
  fetch.mockResolvedValueOnce(served('"a"'));
  const set = await new KENALL('key').getCitySet();
  expect(set.etag).toBe('"a"');
  expect(fetch).toHaveBeenCalledTimes(3);
});

test('a set still being built is given up on', async () => {
  const fetch = mockFetch();
  fetch.mockRejectedValue(refused(503, { 'Retry-After': '0' }));
  await expect(new KENALL('key').getCitySet()).rejects.toThrow(
    'HTTP error 503'
  );
  expect(fetch).toHaveBeenCalledTimes(3);
});

test('other errors are not retried', async () => {
  const fetch = mockFetch();
  fetch.mockRejectedValue(refused(403));
  await expect(new KENALL('key').getNTACorporateNumberSet()).rejects.toThrow(
    'HTTP error 403'
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});
