// QR auto-pairing: extracting the pairing code from the page URL (#pair= / ?pair= / amp;pair). Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPairParam, parseCode } from '../app/src/pairing.ts';

const TOKEN = 'abcDEF123_-xyzABC789';
const CODE = 'eho2.' + Buffer.from(JSON.stringify({ b: ['http://100.64.0.2:8787'], k: TOKEN })).toString('base64url');

test('extractPairParam: #pair=<code> in the hash', () => {
  const r = extractPairParam(`#pair=${CODE}`, '');
  assert.deepEqual(r, { found: true, value: CODE, search: '' });
  assert.deepEqual(parseCode(r.value), { bases: ['http://100.64.0.2:8787'], token: TOKEN });
});

test('extractPairParam: ?pair=<code> in the query keeps the other query params', () => {
  assert.deepEqual(extractPairParam('', `?pair=${CODE}`), { found: true, value: CODE, search: '' });
  assert.deepEqual(extractPairParam('', `?a=1&pair=${CODE}&b=2`), { found: true, value: CODE, search: '?a=1&b=2' });
});

test('extractPairParam: evenhub-escaped "amp;pair" is accepted', () => {
  assert.deepEqual(extractPairParam('', `?a=1&amp;pair=${CODE}`), { found: true, value: CODE, search: '?a=1' });
  assert.deepEqual(extractPairParam(`#amp;pair=${CODE}`, ''), { found: true, value: CODE, search: '' });
});

test('extractPairParam: URL-encoded values are decoded (once, and double-encoded too)', () => {
  assert.equal(extractPairParam(`#pair=${encodeURIComponent(CODE)}`, '').value, CODE);
  assert.equal(extractPairParam('', `?pair=${encodeURIComponent(encodeURIComponent(CODE))}`).value, CODE);
});

test('extractPairParam: hash wins over query, and both are removed', () => {
  const other = CODE.slice(0, -2) + 'AA';
  const r = extractPairParam(`#pair=${CODE}`, `?pair=${other}&x=y`);
  assert.equal(r.value, CODE);
  assert.equal(r.search, '?x=y');
});

test('extractPairParam: missing / empty values', () => {
  assert.deepEqual(extractPairParam('', ''), { found: false, value: null, search: '' });
  assert.deepEqual(extractPairParam('', '?code=demo&x=1'), { found: false, value: null, search: '?code=demo&x=1' });
  assert.deepEqual(extractPairParam('#other=1', ''), { found: false, value: null, search: '' });
  // present but empty: found (so it is wiped from the URL) with no value
  assert.deepEqual(extractPairParam('#pair=', '?pair=&x=1'), { found: true, value: null, search: '?x=1' });
  assert.deepEqual(extractPairParam(undefined, undefined), { found: false, value: null, search: '' });
});

test('extractPairParam: invalid values are still reported as found (so they get wiped) but fail parseCode', () => {
  for (const bad of ['garbage', 'eho2.%%%%', 'demo', 'eho2.' + Buffer.from(JSON.stringify({ b: ['http://8.8.8.8:8787'], k: TOKEN })).toString('base64url')]) {
    const r = extractPairParam(`#pair=${bad}`, '');
    assert.equal(r.found, true);
    assert.equal(parseCode(r.value), null, bad);
  }
  // malformed percent-encoding does not throw
  assert.equal(extractPairParam('', '?pair=%E0%A4%A').found, true);
});
