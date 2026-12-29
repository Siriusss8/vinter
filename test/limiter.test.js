'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Limiter, DEFAULTS, parseRetryAfter } = require('../vinter/src/lib/limiter.js');

const START = 1_000_000;

// Virtual clock: tick() advances timers and lets promise callbacks run.
function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  const limiter = new Limiter();
  const log = [];
  return {
    limiter,
    log,
    ask: (tab, priority, active) =>
      limiter.request(tab, priority, active).then((r) => log.push([tab, r.granted ? Date.now() - START : 'withdrawn'])),
    async tick(ms) {
      for (let left = ms; left > 0; left -= 100) {
        t.mock.timers.tick(Math.min(100, left));
        await new Promise((r) => setImmediate(r));
      }
    },
  };
}

test('grants are spaced by the interval, and background work by twice that', async (t) => {
  const { ask, tick, log } = setup(t);
  ask(1, 0);
  await tick(100);
  ask(1, 0);
  await tick(2000);
  ask(1, DEFAULTS.backgroundFrom);
  await tick(3000);
  const at = log.map(([, ms]) => ms);
  assert.ok(at[1] - at[0] >= 1000, `${at}`);
  assert.ok(at[2] - at[1] >= 2000, `${at}`);
});

test('lower priority goes first, then the active tab, then the oldest', async (t) => {
  const { ask, tick, log } = setup(t);
  ask(1, 1, true);
  ask(2, 0, false);
  ask(3, 0, true);
  ask(4, 0, true);
  await tick(5000);
  assert.deepEqual(log.map(([tab]) => tab), [3, 4, 2, 1]);
});

test('a tab holds one outstanding slot, and withdraw releases it', async (t) => {
  const { ask, tick, log, limiter } = setup(t);
  ask(1, 1);
  ask(1, 0);
  ask(2, 1);
  limiter.withdraw(2);
  await tick(3000);
  assert.deepEqual(log.map(([tab, r]) => [tab, r === 'withdrawn']), [[1, true], [2, true], [1, false]]);
});

test('rate limiting doubles the interval and backs off exponentially', (t) => {
  const { limiter } = setup(t);
  assert.deepEqual(limiter.report('limited'), { interval: 2000, pausedUntil: START + DEFAULTS.baseBackoff });
  assert.deepEqual(limiter.report('limited'), { interval: 4000, pausedUntil: START + 2 * DEFAULTS.baseBackoff });
  for (let i = 0; i < 20; i++) limiter.report('limited');
  assert.deepEqual(limiter.status(), { interval: DEFAULTS.maxInterval, pausedUntil: START + DEFAULTS.maxBackoff });
});

test('Retry-After replaces the backoff, but a challenge pauses for its minimum', (t) => {
  const { limiter } = setup(t);
  assert.equal(limiter.report('limited', 60000).pausedUntil, START + 60000);
  assert.equal(limiter.report('challenge', 1000).pausedUntil, START + DEFAULTS.challengePause);
});

test('no slot is granted during a pause', async (t) => {
  const { ask, tick, log, limiter } = setup(t);
  limiter.report('limited', 5000);
  ask(1, 0);
  await tick(4900);
  assert.deepEqual(log, []);
  await tick(200);
  assert.equal(log.length, 1);
});

test('the interval recovers with successes but not below the floor', (t) => {
  const { limiter } = setup(t);
  limiter.report('limited');
  for (let i = 0; i < DEFAULTS.streak; i++) limiter.report('ok');
  assert.equal(limiter.interval, 2000 - DEFAULTS.stepDown);
  for (let i = 0; i < 500; i++) limiter.report('ok');
  assert.equal(limiter.interval, DEFAULTS.minInterval);
});

test('a restored limiter keeps its pause and clamps bad values', (t) => {
  const { limiter } = setup(t);
  limiter.report('limited');
  const copy = new Limiter();
  copy.restore(limiter.snapshot());
  assert.deepEqual(copy.snapshot(), limiter.snapshot());
  copy.restore({ interval: 1, pausedUntil: 1e15, failures: -3, lastGrant: 1e15 });
  assert.deepEqual(copy.snapshot(), {
    interval: DEFAULTS.minInterval, pausedUntil: START + DEFAULTS.maxBackoff, failures: 0, lastGrant: START,
  });
  copy.restore(undefined);
});

test('parseRetryAfter reads seconds and dates', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  assert.equal(parseRetryAfter('60', now), 60000);
  assert.equal(parseRetryAfter('Tue, 01 Dec 2026 00:00:30 GMT', now), 30000);
  assert.equal(parseRetryAfter('Mon, 30 Nov 2026 00:00:00 GMT', now), 0);
  assert.equal(parseRetryAfter('soon', now), null);
  assert.equal(parseRetryAfter(null, now), null);
});
