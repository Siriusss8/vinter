'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Limiter, DEFAULTS, classifyFailure, parseRetryAfter } = require('../vinter/src/lib/limiter.js');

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

const { backgroundFrom, burst, burstInterval, maxPerWindow, window: WINDOW } = DEFAULTS;
const gaps = (times) => times.slice(1).map((ms, i) => ms - times[i]);
const mostInWindow = (times) => Math.max(...times.map((a) => times.filter((b) => b >= a && b < a + WINDOW).length));

// Like a tab's queue: asks for the next slot as soon as it gets one. Returns grant times.
async function drain({ limiter, tick }, priorities, ms) {
  const times = [];
  (async () => {
    for (const p of priorities) {
      await limiter.request(1, p);
      times.push(Date.now() - START);
    }
  })();
  await tick(ms);
  return times;
}
const jobs = (near, background) => [...Array(near).fill(0), ...Array(background).fill(backgroundFrom)];

test('the first on-screen requests go out as a burst, then at the normal interval', async (t) => {
  const times = await drain(setup(t), jobs(burst + 3, 0), 15000);
  assert.equal(times.length, burst + 3);
  assert.ok(gaps(times.slice(0, burst)).every((g) => g >= burstInterval && g < burstInterval + 100), `${times}`);
  assert.ok(gaps(times.slice(burst - 1)).every((g) => g >= 1000), `${times}`);
});

test('background work never bursts', async (t) => {
  const times = await drain(setup(t), jobs(0, 5), 12000);
  assert.equal(times.length, 5);
  assert.ok(gaps(times).every((g) => g >= 2000), `${times}`);
});

test('no minute exceeds the cap, whatever the mix', async (t) => {
  const page = await drain(setup(t), jobs(20, 75), 210000);
  assert.equal(page.length, 95, 'a whole page finishes in 3.5 minutes');
  assert.equal(mostInWindow(page), maxPerWindow);
  t.mock.timers.reset();
  const scrolling = await drain(setup(t), jobs(80, 0), 180000);
  assert.equal(scrolling.length, 80);
  assert.equal(mostInWindow(scrolling), maxPerWindow);
});

test('there is no burst while recovering from a 429', async (t) => {
  const env = setup(t);
  env.limiter.report('limited', 100);
  const times = await drain(env, jobs(4, 0), 10000);
  assert.ok(gaps(times).every((g) => g >= 2000), `${times}`);
});

test('a restarted worker remembers what was already sent', async (t) => {
  const env = setup(t);
  assert.equal((await drain(env, jobs(burst, 0), 8000)).length, burst);
  const restarted = new Limiter();
  restarted.restore(JSON.parse(JSON.stringify(env.limiter.snapshot())));
  const times = await drain({ ...env, limiter: restarted }, jobs(3, 0), 5000);
  assert.ok(gaps(times).every((g) => g >= 1000), `${times}`);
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
  copy.restore({ interval: 1, pausedUntil: 1e15, failures: -3, lastGrant: 1e15, grants: [null, { at: 1e15 }, 'x'] });
  assert.deepEqual(copy.snapshot(), {
    interval: DEFAULTS.minInterval, pausedUntil: START + DEFAULTS.maxBackoff, failures: 0, lastGrant: START, grants: [],
  });
  copy.restore(undefined);
});

test('repeated errors pause longer until something succeeds', (t) => {
  const { limiter } = setup(t);
  const pause = () => limiter.report('error').pausedUntil - START;
  assert.deepEqual([pause(), pause(), pause()], [5000, 10000, 20000]);
  for (let i = 0; i < 10; i++) pause();
  assert.equal(pause(), DEFAULTS.maxErrorPause);
  limiter.report('ok');
  limiter.pausedUntil = 0;
  assert.equal(pause(), 5000);
  assert.equal(limiter.interval, DEFAULTS.minInterval, 'errors do not slow the normal pace');
});

test('classifyFailure retries only what may succeed next time', () => {
  const of = (status, info) => Object.values(classifyFailure(status, info));
  assert.deepEqual(of(429, { json: true }), ['limited', true]);
  assert.deepEqual(of(403, { json: true }), ['limited', true]);
  assert.deepEqual(of(403, { json: false }), ['challenge', true]);
  assert.deepEqual(of(503, { challenged: true }), ['challenge', true]);
  for (const status of [408, 500, 502, 503]) assert.deepEqual(of(status), ['error', true], `${status}`);
  for (const status of [400, 401, 410, 422]) assert.deepEqual(of(status), ['error', false], `${status}`);
});

test('parseRetryAfter reads seconds and dates', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  assert.equal(parseRetryAfter('60', now), 60000);
  assert.equal(parseRetryAfter('Tue, 01 Dec 2026 00:00:30 GMT', now), 30000);
  assert.equal(parseRetryAfter('Mon, 30 Nov 2026 00:00:00 GMT', now), 0);
  assert.equal(parseRetryAfter('soon', now), null);
  assert.equal(parseRetryAfter(null, now), null);
});
