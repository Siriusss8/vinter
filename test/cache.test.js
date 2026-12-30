'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cache = require('../vinter/src/lib/cache.js');
const { SELLER_TTL, KEEP_TTL, MISSING_TTL, MAX_SELLERS, storageKey, isFresh, isUsable, merge, readAll } = cache;

const NOW = 1_800_000_000_000;
const seller = (id, age = 0, over = {}) => ({ id, reviews: 20, country: 'IT', fetchedAt: NOW - age, ...over });
const dump = (...sellers) => Object.fromEntries(sellers.map((s) => [storageKey(s.id), s]));
const ids = (list) => list.map((s) => s.id);

test('sellers go from fresh to usable to expired', () => {
  const states = (s) => [isFresh(s, NOW), isUsable(s, NOW)];
  assert.deepEqual(states(seller(1, SELLER_TTL - 1)), [true, true]);
  assert.deepEqual(states(seller(1, SELLER_TTL)), [false, true]);
  assert.deepEqual(states(seller(1, KEEP_TTL)), [false, false]);
  assert.deepEqual(states(undefined), [false, false]);
});

test('missing sellers expire early and are never used out of date', () => {
  const missing = (age) => seller(1, age, { missing: true });
  assert.equal(isFresh(missing(MISSING_TTL - 1), NOW), true);
  assert.equal(isUsable(missing(MISSING_TTL), NOW), false);
});

test('sellers saved without a country are looked up again', () => {
  const { country, ...old } = seller(1);
  assert.deepEqual([isFresh(old, NOW), isUsable(old, NOW)], [false, false]);
  assert.equal(isFresh(seller(1, 0, { country: null }), NOW), true, 'Vinted gave none');
});

test('merge returns my own copy when the other adds nothing', () => {
  const mine = seller(1);
  assert.equal(merge(mine, { ...mine }), mine);
  assert.equal(merge(mine, seller(1, 1000)), mine);
  const other = seller(1);
  assert.equal(merge(undefined, other), other);
});

test('merge prefers the newest lookup, whichever side it is on', () => {
  const older = seller(1, 1000, { reviews: 1 });
  const newer = seller(1, 0, { reviews: 2 });
  assert.equal(merge(older, newer), newer);
  assert.equal(merge(newer, older), newer);
});

test('merge does not lose a recent-review average the newer copy lacks', () => {
  const recent = { avg: 4, n: 10, reviews: 20 };
  const plain = seller(1);
  assert.deepEqual(merge(plain, seller(1, 0, { recent })).recent, recent);
  assert.deepEqual(merge(seller(1, 0, { recent }), plain).recent, recent);
  assert.deepEqual(merge(plain, seller(1, 1000, { recent })).recent, recent);
  assert.equal('recent' in plain, false, 'inputs are not modified');
  const missing = seller(1, 0, { missing: true });
  assert.equal(merge(missing, seller(1, 1000, { recent })), missing);
});

test('between two averages, the one matching the review count wins', () => {
  const at = (reviews) => seller(1, 0, { recent: { avg: 4, n: 10, reviews } });
  assert.equal(merge(at(19), at(20)).recent.reviews, 20);
  assert.equal(merge(at(20), at(19)).recent.reviews, 20);
});

test('readAll returns usable sellers and lists the keys to delete', () => {
  const data = {
    ...dump(seller(1), seller(2, SELLER_TTL), seller(3, KEEP_TTL), seller(4, MISSING_TTL, { missing: true })),
    'seller:bad': null,
    settings: { minReviews: 5 },
    ageLearned: [[1, 2]],
  };
  const { sellers, expired } = readAll(data, NOW);
  assert.deepEqual(ids(sellers), [1, 2]);
  assert.deepEqual(expired.sort(), ['seller:3', 'seller:4', 'seller:bad']);
  assert.deepEqual(readAll({}, NOW), { sellers: [], expired: [] });
});

test('readAll removes the 0.1.0 cache', () => {
  assert.deepEqual(readAll({ sellers: [seller(1)] }, NOW), { sellers: [], expired: ['sellers'] });
});

test('readAll caps the cache, dropping the oldest lookups', () => {
  const many = Array.from({ length: MAX_SELLERS + 2 }, (_, i) => seller(i + 1, i));
  const { sellers, expired } = readAll(dump(...many), NOW);
  assert.equal(sellers.length, MAX_SELLERS);
  assert.deepEqual(expired, [storageKey(MAX_SELLERS + 1), storageKey(MAX_SELLERS + 2)]);
});
