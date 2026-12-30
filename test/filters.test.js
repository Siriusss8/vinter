'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const filters = require('../vinter/src/lib/filters.js');

const DAY = 86400000;
const NOW = Date.parse('2026-12-01T00:00:00Z');
const settings = (over) => ({ ...filters.DEFAULTS, ...over });
const seller = (over) => ({ id: 1, reviews: 50, rating: 4.8, lastSeen: NOW, country: 'IT', evidence: null, fetchedAt: NOW, ...over });
const reasonKeys = (s, over, opts) =>
  filters.evaluate(s, settings(over), { now: NOW, ...opts }).reasons.map((r) => r.key);

test('sanitize keeps valid options and replaces everything else with defaults', () => {
  assert.deepEqual(filters.sanitize(null), filters.DEFAULTS);
  assert.deepEqual(
    filters.sanitize({ minReviews: 10, minRating: 3.14, mode: 'explode', flagReusedPhotos: 'yes', extra: 1 }),
    settings({ minReviews: 10 })
  );
});

test('sanitize keeps known countries once each, in a fixed order', () => {
  const countries = (raw) => filters.sanitize({ countries: raw }).countries;
  assert.deepEqual(countries(['IT', 'FR', 'IT', 'XX', 5]), ['FR', 'IT']);
  for (const bad of [undefined, null, 'IT', {}, ['it']]) assert.deepEqual(countries(bad), [], JSON.stringify(bad));
});

test('every site in the manifest has a selectable country', () => {
  const { content_scripts: scripts } = require('../vinter/manifest.json');
  const sites = scripts[0].matches.map((m) => filters.siteCountry(new URL(m.replace('*', '')).hostname));
  assert.deepEqual(sites.sort(), [...filters.COUNTRIES].sort());
  assert.equal(filters.siteCountry('www.vinted.co.uk'), 'GB');
  assert.equal(filters.siteCountry('www.vinted.com'), 'US');
  assert.equal(filters.siteCountry('localhost'), null);
});

test('every default is an offered option', () => {
  for (const key of Object.keys(filters.OPTIONS)) assert.ok(filters.OPTIONS[key].includes(filters.DEFAULTS[key]), key);
});

test('activeCount, isActive and needsSeller agree on which filters are on', () => {
  assert.equal(filters.isActive(settings()), false);
  assert.equal(filters.activeCount(settings({ mode: 'dim' })), 0);
  const photosOnly = settings({ flagReusedPhotos: true });
  assert.equal(filters.isActive(photosOnly), true);
  assert.equal(filters.needsSeller(photosOnly), false);
  for (const key of ['minReviews', 'minRating', 'minAgeDays', 'maxInactiveDays', 'minRecentRating']) {
    const s = settings({ [key]: filters.OPTIONS[key][1] });
    assert.equal(filters.needsSeller(s), true, key);
    assert.equal(filters.activeCount(s), 1, key);
  }
  const countries = settings({ countries: ['FR', 'IT'] });
  assert.equal(filters.needsSeller(countries), true);
  assert.equal(filters.activeCount(countries), 1);
});

test('normalizeUser converts reputation to stars and tolerates empty fields', () => {
  const user = { id: 7, feedback_count: 12, feedback_reputation: 0.95, last_loged_on_ts: '2026-11-30T00:00:00Z', country_code: 'IT' };
  assert.deepEqual(filters.normalizeUser(user, 123, NOW), {
    id: 7, reviews: 12, rating: 4.8, lastSeen: NOW - DAY, country: 'IT', evidence: 123, fetchedAt: NOW,
  });
  const empty = filters.normalizeUser({ id: 7, feedback_count: null }, null, NOW);
  assert.deepEqual([empty.reviews, empty.rating, empty.lastSeen, empty.country], [0, null, null, null]);
  const country = (over) => filters.normalizeUser({ id: 7, ...over }, null, NOW).country;
  assert.equal(country({ country_code: 'UK', country_iso_code: 'GB' }), 'GB', 'the ISO code wins');
  assert.equal(country({ country_code: 18 }), null);
});

test('userFromPayload accepts a user and rejects a changed response shape', () => {
  const user = { id: 7, feedback_count: 0 };
  assert.equal(filters.userFromPayload({ user }), user);
  assert.ok(filters.userFromPayload({ user: { id: 7, feedback_count: null } }));
  for (const bad of [null, [], {}, { profile: user }, { user: null }, { user: { id: 7 } }, { user: { feedback_count: 3 } }]) {
    assert.equal(filters.userFromPayload(bad), null, JSON.stringify(bad));
  }
});

test('evaluate applies each threshold at its boundary', () => {
  assert.deepEqual(reasonKeys(seller({ reviews: 9 }), { minReviews: 10 }), ['rReviews']);
  assert.deepEqual(reasonKeys(seller({ reviews: 10 }), { minReviews: 10 }), []);
  assert.deepEqual(reasonKeys(seller({ rating: 4.4 }), { minRating: 4.5 }), ['rRating']);
  assert.deepEqual(reasonKeys(seller({ rating: 4.5 }), { minRating: 4.5 }), []);
  assert.deepEqual(reasonKeys(seller(), { minAgeDays: 90 }, { ageDays: 89 }), ['rAge']);
  assert.deepEqual(reasonKeys(seller(), { minAgeDays: 90 }, { ageDays: 90 }), []);
  assert.deepEqual(reasonKeys(seller({ lastSeen: NOW - 8 * DAY }), { maxInactiveDays: 7 }), ['rInactive']);
  assert.deepEqual(reasonKeys(seller({ lastSeen: NOW - 7 * DAY }), { maxInactiveDays: 7 }), []);
});

test('evaluate shows only the chosen countries', () => {
  const over = { countries: ['FR', 'IT'] };
  assert.deepEqual(reasonKeys(seller(), over), []);
  assert.deepEqual(reasonKeys(seller({ country: 'DE' }), over), ['rCountry']);
  assert.deepEqual(reasonKeys(seller({ country: 'AU' }), over), ['rCountry'], 'a country without a site');
  assert.deepEqual(reasonKeys(seller({ country: 'DE' }), {}), []);
  assert.equal(filters.evaluate(seller({ country: 'DE' }), settings({ ...over, minRecentRating: 4 })).needsRecent, false);
});

test('a seller without a country is shown and reported as unchecked', () => {
  const unknown = seller({ country: null });
  assert.deepEqual(reasonKeys(unknown, { countries: ['IT'] }), []);
  assert.equal(filters.lacksCountry(unknown, settings({ countries: ['IT'] })), true);
  assert.equal(filters.lacksCountry(unknown, settings()), false);
  assert.equal(filters.lacksCountry(seller(), settings({ countries: ['IT'] })), false);
});

test('evaluate does not filter on data it does not have', () => {
  const unknown = seller({ rating: null, lastSeen: null });
  assert.deepEqual(reasonKeys(unknown, { minRating: 4.9, minAgeDays: 730, maxInactiveDays: 7 }), []);
  assert.deepEqual(reasonKeys(seller({ reviews: 0, rating: 0 }), { minRating: 4 }), []);
  assert.deepEqual(filters.evaluate(null, settings({ minReviews: 1 })), { reasons: [], needsRecent: false });
});

test('evaluate asks for recent reviews only when they can change the outcome', () => {
  const needsRecent = (s, over) => filters.evaluate(s, settings({ minRecentRating: 4, ...over }), { now: NOW }).needsRecent;
  assert.equal(needsRecent(seller()), true);
  assert.equal(needsRecent(seller(), { minReviews: 100 }), false, 'already filtered');
  assert.equal(needsRecent(seller({ reviews: 10 })), false, 'lifetime rating is enough');
  assert.equal(needsRecent(seller({ recent: { avg: 4.5, n: 10, reviews: 50 } })), false, 'already fetched');
  assert.equal(needsRecent(seller({ recent: { avg: 4.5, n: 10, reviews: 49 } })), true, 'new review since');
});

test('evaluate filters on the recent average, or the lifetime rating for few reviews', () => {
  assert.deepEqual(reasonKeys(seller({ recent: { avg: 3.9, n: 10, reviews: 50 } }), { minRecentRating: 4 }), ['rRecent']);
  assert.deepEqual(reasonKeys(seller({ recent: { avg: null, n: 1, reviews: 50 } }), { minRecentRating: 4 }), []);
  assert.deepEqual(reasonKeys(seller({ reviews: 5, rating: 3 }), { minRecentRating: 4 }), ['rRecent']);
});

test('recentFromFeedbacks averages the newest written reviews', () => {
  const r = (rating, system_feedback = false) => ({ rating, system_feedback });
  assert.deepEqual(filters.recentFromFeedbacks([r(5), r(4), r(1, true), r(0), r(4)]), { avg: 4.3, n: 3 });
  assert.deepEqual(filters.recentFromFeedbacks([r(1), r(1)]), { avg: null, n: 2 });
  assert.deepEqual(filters.recentFromFeedbacks([...Array(10).fill(r(5)), r(1)]), { avg: 5, n: 10 });
  assert.deepEqual(filters.recentFromFeedbacks(undefined), { avg: null, n: 0 });
});

test('passesOnId only when account age is the sole seller filter and already met', () => {
  const pass = (over, ageDays) => filters.passesOnId(settings(over), ageDays);
  assert.equal(pass({ minAgeDays: 90 }, 90), true);
  assert.equal(pass({ minAgeDays: 90, flagReusedPhotos: true }, 90), true);
  assert.equal(pass({ minAgeDays: 90 }, 89), false, 'a profile may still prove it older');
  assert.equal(pass({ minAgeDays: 90 }, null), false);
  assert.equal(pass({}, 9999), false);
  for (const key of ['minReviews', 'minRating', 'maxInactiveDays', 'minRecentRating']) {
    assert.equal(pass({ minAgeDays: 90, [key]: filters.OPTIONS[key][1] }, 9999), false, key);
  }
  assert.equal(pass({ minAgeDays: 90, countries: ['IT'] }, 9999), false);
});

const stale = (s, over, opts) => {
  const { reasons, refresh } = filters.evaluateStale(s, settings(over), { now: NOW, ...opts });
  return [reasons.map((r) => r.key).join(), refresh];
};

test('evaluateStale needs no refresh when a new lookup cannot change the verdict', () => {
  assert.deepEqual(stale(seller(), { minReviews: 10 }), ['', 'none']);
  assert.deepEqual(stale(seller(), { maxInactiveDays: 7 }), ['', 'none']);
  assert.deepEqual(stale(seller(), { minAgeDays: 90 }, { ageDays: 100 }), ['', 'none']);
  assert.deepEqual(stale(seller(), { minAgeDays: 90 }, { ageDays: 10 }), ['rAge', 'none']);
  assert.deepEqual(stale(seller({ reviews: 1 }), { minReviews: 10, minAgeDays: 90 }, { ageDays: 10 }), ['rReviews,rAge', 'none']);
});

test('evaluateStale trusts an old country, but looks again if there was none', () => {
  const over = { countries: ['IT'] };
  assert.deepEqual(stale(seller(), over), ['', 'none']);
  assert.deepEqual(stale(seller({ country: 'DE' }), over), ['rCountry', 'none']);
  assert.deepEqual(stale(seller({ country: null }), over), ['', 'later']);
});

test('evaluateStale uses verdicts that may have changed, but asks for a refresh', () => {
  assert.deepEqual(stale(seller({ reviews: 9 }), { minReviews: 10 }), ['rReviews', 'later']);
  assert.deepEqual(stale(seller(), { minRating: 4.5 }), ['', 'later']);
  assert.deepEqual(stale(seller({ rating: 4 }), { minRating: 4.5 }), ['rRating', 'later']);
  assert.deepEqual(stale(seller({ recent: { avg: 3, n: 10, reviews: 50 } }), { minRecentRating: 4 }), ['rRecent', 'later']);
});

test('evaluateStale never calls a seller inactive from an old profile', () => {
  const idle = { lastSeen: NOW - 20 * DAY };
  assert.deepEqual(stale(seller(idle), { maxInactiveDays: 7 }), ['', 'now']);
  assert.deepEqual(stale(seller({ ...idle, reviews: 1 }), { maxInactiveDays: 7, minReviews: 10 }), ['rReviews', 'later']);
});

test('evaluateStale waits for a lookup when the recent average is unknown', () => {
  assert.deepEqual(stale(seller(), { minRecentRating: 4 }), ['', 'now']);
});
