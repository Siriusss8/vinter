'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SEED, evidenceFromUser, AgeEstimator, DAY } = require('../vinter/src/lib/age.js');

const NOW = Date.parse('2026-12-01T00:00:00Z');

test('seed anchors increase in both id and date', () => {
  for (let i = 1; i < SEED.length; i++) {
    assert.ok(SEED[i][0] > SEED[i - 1][0] && SEED[i][1] > SEED[i - 1][1], `anchor ${i}`);
  }
});

test('createdAt matches anchors, interpolates between them and never exceeds now', () => {
  const e = new AgeEstimator();
  const [[id0, t0], [id1, t1]] = [SEED[4], SEED[5]];
  assert.equal(e.createdAt(id0, NOW), t0);
  assert.equal(e.createdAt((id0 + id1) / 2, NOW), (t0 + t1) / 2);
  assert.equal(e.createdAt(9e9, NOW), NOW);
  assert.equal(e.ageDays(9e9, NOW), 0);
});

test('estimates around the December 2025 ID jump match accounts not in the table', () => {
  const e = new AgeEstimator();
  const samples = [
    [316_300_002, '2025-12-07'], [3_128_000_005, '2026-01-03'], [3_129_000_002, '2026-01-08'],
    [3_133_000_005, '2026-01-27'], [3_134_000_007, '2026-02-01'],
  ];
  for (const [id, date] of samples) {
    const days = Math.abs(e.createdAt(id, NOW) - Date.parse(`${date}T00:00:00Z`)) / DAY;
    assert.ok(days <= 3, `${id}: off by ${days} days`);
  }
});

test('evidence tightens the estimate for that id and lower ones only', () => {
  const e = new AgeEstimator();
  const id = 215_000_000;
  const evidence = Date.parse('2024-01-01T00:00:00Z');
  assert.equal(e.learn(id, evidence, NOW), true);
  assert.equal(e.createdAt(id, NOW), evidence);
  assert.equal(e.createdAt(id - 1000, NOW), evidence);
  assert.ok(e.createdAt(id + 1000, NOW) > evidence);
  assert.equal(e.learn(id, evidence, NOW), false, 'nothing new');
});

test('learn rejects invalid or very recent evidence', () => {
  const e = new AgeEstimator();
  assert.equal(e.learn(3_200_000_000, NOW - DAY, NOW), false);
  assert.equal(e.learn(1000, null, NOW), false);
  assert.equal(e.learn(0, 1, NOW), false);
});

test('learned points survive a save and reload', () => {
  const e = new AgeEstimator();
  e.learn(215_000_000, Date.parse('2024-01-01T00:00:00Z'), NOW);
  const copy = new AgeEstimator(JSON.parse(JSON.stringify(e)));
  assert.equal(copy.createdAt(214_000_000, NOW), e.createdAt(214_000_000, NOW));
  assert.deepEqual(new AgeEstimator([null, [1], 'x']).toJSON(), []);
});

test('evidenceFromUser returns the earliest valid date', () => {
  const user = {
    verification: { google: { verified_at: '2022-01-01T00:00:00Z' }, email: { valid: true }, phone: null },
    last_loged_on_ts: '2026-01-01T00:00:00Z',
    photo: { high_resolution: { timestamp: Date.parse('2021-01-01T00:00:00Z') / 1000 } },
  };
  assert.equal(evidenceFromUser(user), Date.parse('2021-01-01T00:00:00Z'));
  assert.equal(evidenceFromUser({ last_loged_on_ts: 'garbage' }), null);
  assert.equal(evidenceFromUser(null), null);
});

test('learned points that a better one covers are dropped', () => {
  const e = new AgeEstimator();
  const at = (d) => Date.parse(`${d}T00:00:00Z`);
  e.insert(100, at('2020-01-01'));
  e.insert(300, at('2022-01-01'));
  e.insert(200, at('2023-01-01')); // 300 already proves an earlier date
  assert.deepEqual(e.toJSON().map(([id]) => id), [100, 300]);
  e.insert(400, at('2021-01-01')); // covers 300 as well
  assert.deepEqual(e.toJSON().map(([id]) => id), [100, 400]);
  e.insert(400, at('2020-06-01'));
  assert.deepEqual(e.toJSON(), [[100, at('2020-01-01')], [400, at('2020-06-01')]]);
});

test('learning about an old account still works once the learned table is full', () => {
  const e = new AgeEstimator();
  const start = Date.parse('2023-01-01T00:00:00Z');
  for (let i = 0; i < 1000; i++) e.learn(200_000_000 + i * 1000, start + i * 3600_000, NOW);
  const size = e.toJSON().length;
  assert.ok(size <= 400, `${size}`);
  const evidence = Date.parse('2015-01-01T00:00:00Z');
  assert.equal(e.learn(50_000_000, evidence, NOW), true);
  assert.equal(e.createdAt(50_000_000, NOW), evidence);
  assert.equal(e.toJSON().length, size);
});

test('dropping points from a full table costs little accuracy', () => {
  const e = new AgeEstimator();
  const start = Date.parse('2023-01-01T00:00:00Z');
  const id = (i) => 200_000_000 + i * 1000;
  for (let i = 0; i < 1000; i++) e.learn(id(i), start + i * 3600_000, NOW);
  for (let i = 0; i < 1000; i++) {
    const error = e.createdAt(id(i), NOW) - (start + i * 3600_000);
    assert.ok(error >= 0 && error < 2 * DAY, `${i}: ${error / DAY} days`);
  }
});
