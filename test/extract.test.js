'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { collectPairs, pairsFromFlightText, pairsFromScripts } = require('../vinter/src/lib/extract.js');

const entries = (map) => [...map.entries()];
const pushScript = (text) => `self.__next_f.push([1,${JSON.stringify(text)}])`;

test('collectPairs reads user.id and user_id from nested listings', () => {
  const data = { a: { items: [{ id: 1, title: 'x', user: { id: 10 } }, { id: 2, price: '5', user_id: 20 }] } };
  assert.deepEqual(entries(collectPairs(data)), [[1, 10], [2, 20]]);
});

test('collectPairs ignores objects that are not listings or have invalid ids', () => {
  const data = [
    { id: 1, user_id: 10 },
    { id: '2', title: 'x', user_id: 20 },
    { id: 3, title: 'x', user_id: -1 },
    { id: 4, title: 'x' },
    null,
  ];
  assert.equal(collectPairs(data).size, 0);
});

test('collectPairs assigns promoted closet items to the closet owner', () => {
  assert.deepEqual(entries(collectPairs({ user: { id: 9 }, items: [{ id: 1 }, { id: 2 }] })), [[1, 9], [2, 9]]);
});

test('pairsFromFlightText skips rows that are not valid JSON', () => {
  const text = ['1:I["chunk"]', '2:{"id":1,"title":"x","user_id":10}', '3:{"broken', 'no separator'].join('\n');
  assert.deepEqual(entries(pairsFromFlightText(text)), [[1, 10]]);
});

test('pairsFromScripts joins a row split across several pushes', () => {
  const row = '1:{"id":1,"title":"say \\"hi\\"","user_id":10}\n';
  const scripts = ['var unrelated = 1', null, pushScript(row.slice(0, 15)), pushScript(row.slice(15))];
  assert.deepEqual(entries(pairsFromScripts(scripts)), [[1, 10]]);
});

test('pairsFromScripts finds every push in a whole HTML document', () => {
  const html = `<script>${pushScript('1:{"id":1,"title":"x","user_id":10}\n')}</script>
    <script>${pushScript('2:{"id":2,"title":"y","user_id":20}\n')}</script>`;
  assert.deepEqual(entries(pairsFromScripts([html])), [[1, 10], [2, 20]]);
});
