'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { W, H, MATCH_DISTANCE, fromGray, fromRGBA, distance, isInformative, PhotoIndex } = require('../vinter/src/lib/dhash.js');

const HASH = 'f0f0f0f00f0f0f0f';
const flip = (hex, bits) => {
  let n = BigInt(`0x${hex}`);
  for (let i = 0; i < bits; i++) n ^= 1n << BigInt(i * 5);
  return n.toString(16).padStart(16, '0');
};

test('hashes encode horizontal gradients', () => {
  const ramp = (sign) => Array.from({ length: W * H }, (_, i) => sign * (i % W));
  assert.equal(fromGray(ramp(1)), '0'.repeat(16));
  assert.equal(fromGray(ramp(-1)), 'f'.repeat(16));
  const rgba = ramp(-1).flatMap((v) => [v + 9, v + 9, v + 9, 255]);
  assert.equal(fromRGBA(rgba), 'f'.repeat(16));
});

test('distance counts differing bits across both halves', () => {
  assert.equal(distance(HASH, HASH), 0);
  assert.equal(distance('0'.repeat(16), 'f'.repeat(16)), 64);
  assert.equal(distance(HASH, flip(HASH, 9)), 9);
});

test('flat images are not informative', () => {
  assert.equal(isInformative('0'.repeat(16)), false);
  assert.equal(isInformative('f'.repeat(16)), false);
  assert.equal(isInformative(HASH), true);
});

test('PhotoIndex matches near-duplicates from other sellers only', () => {
  const index = new PhotoIndex();
  assert.deepEqual(index.add(1, 10, HASH), []);
  assert.deepEqual(index.add(2, 10, HASH), [], 'same seller');
  assert.deepEqual(index.add(3, 20, flip(HASH, MATCH_DISTANCE)), [1, 2]);
  assert.deepEqual(index.add(4, 30, flip(HASH, MATCH_DISTANCE + 6)), [3]);
  assert.deepEqual(index.add(3, 20, HASH), [], 'already indexed');
  assert.deepEqual(index.add(5, 40, '0'.repeat(16)), [], 'uninformative');
});
