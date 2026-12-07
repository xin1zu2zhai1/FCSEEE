import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHIPS, PURPOSES, APPEARANCES, ATTRIBUTES, EXCLUSIVE_GROUPS, CONFLICT_PAIRS,
  conflicts, hasConflict, getAttribute,
} from '../shared/cards.js';

test('原案どおりの枚数がある', () => {
  assert.equal(SHIPS.length, 3);
  assert.equal(PURPOSES.length, 7);
  assert.equal(APPEARANCES.length, 7);
  assert.equal(ATTRIBUTES.length, 34);
});

test('id は重ならず、名前・説明・ヒントがそろっている', () => {
  const all = [...SHIPS, ...PURPOSES, ...APPEARANCES, ...ATTRIBUTES];
  assert.equal(new Set(all.map((c) => c.id)).size, all.length);
  for (const c of all) {
    assert.ok(c.name, c.id);
    assert.ok(c.text.length > 5, c.id);
    assert.ok(Array.isArray(c.hints) && c.hints.length >= 1, c.id);
  }
});

test('両立しない組は実在するカードだけを指す', () => {
  for (const id of [...EXCLUSIVE_GROUPS.flat(), ...CONFLICT_PAIRS.flat()]) {
    assert.ok(getAttribute(id), id);
  }
});

test('両立の判定', () => {
  assert.equal(conflicts('short_life', 'long_life'), true);
  assert.equal(conflicts('long_life', 'short_life'), true);
  assert.equal(conflicts('aquatic', 'underground'), true);
  assert.equal(conflicts('sex_many', 'asexual'), true);
  assert.equal(conflicts('asexual', 'sex_none'), false);
  assert.equal(conflicts('glow', 'comm_light'), false);
  assert.equal(hasConflict(['glow', 'short_life', 'aquatic']), false);
  assert.equal(hasConflict(['glow', 'short_life', 'long_life']), true);
});
