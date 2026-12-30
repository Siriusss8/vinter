// Seller cache rules: how long lookups stay valid, how two copies of a seller are
// combined, and how sellers are laid out in extension storage.
(function (root) {
  'use strict';
  const V = (root.Vinter = root.Vinter || {});

  const HOUR = 3600 * 1000;
  const SELLER_TTL = 24 * HOUR; // up to date
  const KEEP_TTL = 30 * 24 * HOUR; // out of date but still useful, see filters.evaluateStale()
  const MISSING_TTL = 6 * HOUR;
  const MAX_SELLERS = 5000;

  // One storage key per seller, so saving a lookup neither rewrites the whole cache nor
  // overwrites what other tabs saved.
  const PREFIX = 'seller:';
  const storageKey = (id) => PREFIX + id;

  // Entries are normalized sellers (see filters.js) or { id, missing: true, fetchedAt }.
  // Sellers saved before countries were recorded don't count, so they are looked up again.
  const isComplete = (s) => Boolean(s && s.id) && (s.missing || 'country' in s);
  const youngerThan = (s, ttl, now) => isComplete(s) && now - s.fetchedAt < (s.missing ? MISSING_TTL : ttl);
  const isFresh = (s, now = Date.now()) => youngerThan(s, SELLER_TTL, now);
  const isUsable = (s, now = Date.now()) => youngerThan(s, KEEP_TTL, now);

  const recentIsCurrent = (s) => Boolean(s.recent) && s.recent.reviews === s.reviews;

  // The newer of two copies; returns `mine` itself when the other copy adds nothing.
  // The recent-review average is fetched separately and does not touch fetchedAt, so
  // the newer profile may lack an average that the other copy has.
  function merge(mine, other) {
    if (!mine) return other;
    const [older, newer] = other.fetchedAt > mine.fetchedAt ? [mine, other] : [other, mine];
    if (newer.missing || !older.recent || recentIsCurrent(newer)) return newer;
    if (newer.recent && older.recent.reviews !== newer.reviews) return newer;
    return { ...newer, recent: older.recent };
  }

  // Splits a full storage dump into the sellers to use and the keys to delete.
  function readAll(data, now = Date.now()) {
    const keys = Object.keys(data).filter((k) => k.startsWith(PREFIX));
    const sellers = keys
      .map((k) => data[k])
      .filter((s) => isUsable(s, now))
      .sort((a, b) => b.fetchedAt - a.fetchedAt)
      .slice(0, MAX_SELLERS);
    const kept = new Set(sellers.map((s) => storageKey(s.id)));
    const expired = keys.filter((k) => !kept.has(k));
    if ('sellers' in data) expired.push('sellers'); // single-key cache used by 0.1.0
    return { sellers, expired };
  }

  V.cache = { SELLER_TTL, KEEP_TTL, MISSING_TTL, MAX_SELLERS, PREFIX, storageKey, isFresh, isUsable, merge, readAll };
  if (typeof module === 'object' && module.exports) module.exports = V.cache;
})(globalThis);
