// Account age estimation.
//
// Vinted does not expose a creation date, but user IDs are allocated in increasing
// order. The table below maps sampled IDs to the earliest date each account provably
// existed (verification date, profile photo upload or last login of abandoned
// accounts), sampled in October and December 2026. Values are upper bounds on the creation date,
// so estimates err on the "younger" side.
//
// Note the jump: in December 2025 new IDs went from ~317 million straight to ~3.12 billion.
// Nothing was found in between, so the table needs an anchor close to each side.
//
// The estimator also learns from every seller it looks up: an account's evidence
// date is an upper bound on the creation date of every account with a lower ID.
(function (root) {
  'use strict';
  const V = (root.Vinter = root.Vinter || {});

  const DAY = 86400000;
  const MAX_LEARNED = 400;

  const SEED = [
    [1, '2008-10-01'],
    [31_000_000, '2019-11-07'],
    [51_000_000, '2021-02-09'],
    [91_000_000, '2021-08-28'],
    [111_000_000, '2022-09-27'],
    [121_000_000, '2022-11-28'],
    [131_000_000, '2023-02-04'],
    [151_000_000, '2023-06-30'],
    [180_000_000, '2024-01-21'],
    [215_000_000, '2024-08-14'],
    [231_000_000, '2024-09-23'],
    [241_000_000, '2024-11-09'],
    [251_000_000, '2025-01-14'],
    [261_000_000, '2025-03-25'],
    [271_000_000, '2025-06-03'],
    [281_000_000, '2025-07-23'],
    [291_000_000, '2025-09-15'],
    [314_000_000, '2025-11-25'],
    [315_000_000, '2025-11-30'],
    [316_600_000, '2025-12-08'],
    [3_126_000_000, '2025-12-23'],
    [3_131_000_000, '2026-01-17'],
    [3_136_000_000, '2026-02-11'],
    [3_140_000_000, '2026-03-06'],
    [3_150_000_000, '2026-04-18'],
    [3_160_000_000, '2026-06-02'],
    [3_180_000_000, '2026-08-27'],
    [3_195_000_000, '2026-10-06'],
    [3_200_180_000, '2026-10-17'],
    [3_205_000_000, '2026-10-27'],
    [3_212_000_000, '2026-11-09'],
    [3_220_000_000, '2026-11-25'],
    [3_230_000_000, '2026-12-18'],
  ].map(([id, d]) => [id, Date.parse(d + 'T00:00:00Z')]);

  function interpolate(table, id) {
    if (id <= table[0][0]) return table[0][1];
    for (let i = 1; i < table.length; i++) {
      const [id1, t1] = table[i];
      if (id <= id1) {
        const [id0, t0] = table[i - 1];
        return t0 + ((id - id0) / (id1 - id0)) * (t1 - t0);
      }
    }
    // Past the last anchor: extend the most recent growth rate.
    const [id0, t0] = table[table.length - 2];
    const [id1, t1] = table[table.length - 1];
    return t1 + ((id - id1) / (id1 - id0)) * (t1 - t0);
  }

  // Earliest timestamp in a raw /api/v2/users payload that proves the account existed.
  function evidenceFromUser(user) {
    if (!user) return null;
    const dates = [];
    const v = user.verification || {};
    for (const k of Object.keys(v)) if (v[k] && v[k].verified_at) dates.push(Date.parse(v[k].verified_at));
    if (user.last_loged_on_ts) dates.push(Date.parse(user.last_loged_on_ts));
    const ts = user.photo && user.photo.high_resolution && user.photo.high_resolution.timestamp;
    if (typeof ts === 'number' && ts > 0) dates.push(ts * 1000);
    const valid = dates.filter((d) => Number.isFinite(d) && d > 0);
    return valid.length ? Math.min(...valid) : null;
  }

  class AgeEstimator {
    constructor(learned = []) {
      // [id, upperBoundMs] pairs, increasing in both id and date.
      this.learned = [];
      for (const p of learned) if (Array.isArray(p) && p.length === 2) this.insert(p[0], p[1]);
    }

    // A point bounds every lower id, so one with a higher id and an earlier (or equal)
    // date makes another redundant. Only points that still add something are kept.
    insert(id, ms) {
      const at = this.learned.findIndex(([lid]) => lid >= id);
      const higher = at < 0 ? [] : this.learned.slice(at);
      if (higher.length && higher[0][1] <= ms) return;
      const lower = (at < 0 ? this.learned : this.learned.slice(0, at)).filter(([, lms]) => lms < ms);
      this.learned = [...lower, [id, ms], ...higher.filter(([lid]) => lid !== id)];
      if (this.learned.length > MAX_LEARNED) this.dropLeastUseful();
    }

    // Without a point, the ids it covered fall back to the next one's date. Drop the one
    // that leaves the shortest time gap, so the table stays evenly spread.
    dropLeastUseful() {
      const date = (i) => (i < 0 ? SEED[0][1] : this.learned[i][1]);
      const gapWithout = (i) => date(i + 1) - date(i - 1);
      let drop = 0;
      for (let i = 1; i < this.learned.length - 1; i++) if (gapWithout(i) < gapWithout(drop)) drop = i;
      this.learned.splice(drop, 1);
    }

    // Returns true when the point added information worth persisting.
    learn(id, evidenceMs, now = Date.now()) {
      if (!id || !Number.isFinite(evidenceMs) || evidenceMs > now - 2 * DAY) return false;
      if (evidenceMs >= this.createdAt(id, now)) return false; // nothing new
      this.insert(id, evidenceMs);
      return true;
    }

    // Estimated creation timestamp (an upper bound, never in the future).
    createdAt(id, now = Date.now(), evidenceMs = null) {
      let t = interpolate(SEED, id);
      for (const [lid, lt] of this.learned) if (lid >= id && lt < t) t = lt;
      if (Number.isFinite(evidenceMs) && evidenceMs < t) t = evidenceMs;
      return Math.min(t, now);
    }

    ageDays(id, now = Date.now(), evidenceMs = null) {
      return (now - this.createdAt(id, now, evidenceMs)) / DAY;
    }

    toJSON() {
      return this.learned;
    }
  }

  V.age = { SEED, interpolate, evidenceFromUser, AgeEstimator, DAY };
  if (typeof module === 'object' && module.exports) module.exports = V.age;
})(globalThis);
