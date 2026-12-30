'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { STRINGS, detectLang, translator, formatDuration, formatRating, formatCountry } = require('../vinter/src/lib/i18n.js');

const placeholders = (s) => (s.match(/\{\w+\}/g) || []).sort();

for (const lang of Object.keys(STRINGS)) {
  test(`${lang} has the same keys and placeholders as en`, () => {
    assert.deepEqual(Object.keys(STRINGS[lang]).sort(), Object.keys(STRINGS.en).sort());
    for (const key of Object.keys(STRINGS.en)) {
      assert.deepEqual(placeholders(STRINGS[lang][key]), placeholders(STRINGS.en[key]), key);
    }
  });
}

test('detectLang uses the primary subtag and falls back to en', () => {
  assert.equal(detectLang('it-IT'), 'it');
  assert.equal(detectLang('FR'), 'fr');
  assert.equal(detectLang('pl'), 'en');
  assert.equal(detectLang(''), 'en');
});

test('translator fills placeholders and falls back to the key', () => {
  const t = translator('en');
  assert.equal(t('status', { hidden: 2, pending: 3 }), '2 filtered · 3 sellers to check');
  assert.equal(t('nope'), 'nope');
});

test('durations pick a sensible unit and never show zero', () => {
  assert.equal(formatDuration(0.2, 'en'), '1 day');
  assert.equal(formatDuration(29, 'en'), '29 days');
  assert.equal(formatDuration(90, 'en'), '3 months');
  assert.equal(formatDuration(730, 'en'), '2 years');
});

test('countries are named in the page language', () => {
  assert.equal(formatCountry('DE', 'en'), 'Germany');
  assert.equal(formatCountry('DE', 'it'), 'Germania');
  assert.equal(formatCountry('not a code', 'en'), 'not a code');
});

test('ratings use the locale decimal separator', () => {
  assert.equal(formatRating(4.5, 'en'), '4.5 ★');
  assert.equal(formatRating(4.5, 'it'), '4,5 ★');
});
