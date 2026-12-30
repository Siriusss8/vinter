'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { RequestQueue, RetryLater, Cancelled } = require('../vinter/src/lib/queue.js');

const makeQueue = (options) => new RequestQueue({ minInterval: 0, ...options });

test('runs one job at a time, by priority and then in order', async () => {
  const q = makeQueue();
  const order = [];
  let active = 0;
  const job = (name) => async () => {
    assert.equal(++active, 1);
    await new Promise((r) => setImmediate(r));
    active--;
    order.push(name);
  };
  q.suspend();
  const all = [q.add('a', job('a'), 2), q.add('b', job('b'), 1), q.add('c', job('c'), 2), q.add('d', job('d'), 3)];
  q.setPriority('d', 0);
  q.resume();
  await Promise.all(all);
  assert.deepEqual(order, ['d', 'b', 'a', 'c']);
  assert.equal(q.size, 0);
});

test('adding a queued key again shares the job and can only raise its priority', () => {
  const q = makeQueue();
  q.suspend();
  const first = q.add('a', async () => {}, 2);
  assert.equal(q.add('a', async () => {}, 1), first);
  q.add('a', async () => {}, 5);
  assert.equal(q.next().priority, 1);
  assert.equal(q.size, 1);
});

test('RetryLater is retried up to maxAttempts; other errors are final', async () => {
  const q = makeQueue({ maxAttempts: 3 });
  let tries = 0;
  const flaky = q.add('flaky', async () => {
    if (++tries < 3) throw new RetryLater('again');
    return 'ok';
  });
  assert.equal(await flaky, 'ok');

  tries = 0;
  await assert.rejects(q.add('down', async () => { tries++; throw new RetryLater('again'); }), RetryLater);
  assert.equal(tries, 3);

  tries = 0;
  await assert.rejects(q.add('bug', async () => { tries++; throw new Error('bad'); }), /bad/);
  assert.equal(tries, 1);
  assert.equal(q.size, 0);
});

test('retain cancels waiting jobs but lets the running one finish', async () => {
  const q = makeQueue();
  let release;
  const running = q.add('running', () => new Promise((r) => (release = r)));
  const waiting = q.add('waiting', async () => assert.fail('must not run'));
  await new Promise((r) => setImmediate(r));
  assert.equal(q.retain(() => false), 1);
  await assert.rejects(waiting, Cancelled);
  release('done');
  assert.equal(await running, 'done');
});

test('the best job is chosen after the slot is acquired', async () => {
  let grant;
  const order = [];
  const q = makeQueue({ acquire: () => new Promise((r) => (grant = r)) });
  const low = q.add('low', async () => order.push('low'), 5);
  const high = q.add('high', async () => order.push('high'), 0);
  grant();
  await high;
  await new Promise((r) => setImmediate(r));
  grant();
  await low;
  assert.deepEqual(order, ['high', 'low']);
});

const startTimes = async (options) => {
  const q = makeQueue({ minInterval: 60, ...options });
  const times = [];
  await Promise.all(['a', 'b', 'c'].map((key) => q.add(key, async () => times.push(Date.now()))));
  return times[2] - times[0];
};

test('the local interval applies without a gate or when it fails, but not on top of it', async () => {
  assert.ok((await startTimes()) >= 110);
  assert.ok((await startTimes({ acquire: async () => { throw new Error('worker gone'); } })) >= 110);
  assert.ok((await startTimes({ acquire: async () => {} })) < 60);
});
