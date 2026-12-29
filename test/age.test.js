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

test.todo('learning about an old account still works once the learned table is full');
