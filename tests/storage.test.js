import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../shared/storage.js';

function memoryBackend() {
  const m = new Map();
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
  };
}

const throwing = {
  getItem() { throw new Error('denied'); },
  setItem() { throw new Error('denied'); },
  removeItem() { throw new Error('denied'); },
};

test('頭をつけて保存し、読み出せる', () => {
  const b = memoryBackend();
  const s = createStore('fcseee-team', b);
  assert.equal(s.available, true);
  assert.equal(s.set('room', { code: '123456' }), true);
  assert.deepEqual(s.get('room'), { code: '123456' });
  assert.ok(b.m.has('fcseee-team:room'));
  s.remove('room');
  assert.equal(s.get('room', 'none'), 'none');
});

test('ホストとチームの保存は混ざらない', () => {
  const b = memoryBackend();
  createStore('fcseee-host', b).set('x', 1);
  assert.equal(createStore('fcseee-team', b).get('x'), null);
});

test('保存できない環境でも止まらない', () => {
  const s = createStore('fcseee-team', throwing);
  assert.equal(s.available, false);
  assert.equal(s.set('a', 1), false);
  assert.equal(s.get('a', 'fallback'), 'fallback');
  s.remove('a');
  const none = createStore('fcseee-team', null);
  assert.equal(none.available, false);
  assert.equal(none.get('a', 2), 2);
});

test('壊れたデータは読み飛ばす', () => {
  const b = memoryBackend();
  b.setItem('fcseee-team:bad', '{not json');
  assert.equal(createStore('fcseee-team', b).get('bad', 'ok'), 'ok');
});

test('頭ごとにキーの一覧を出せる', () => {
  const b = memoryBackend();
  const team = createStore('fcseee-team', b);
  team.set('draft:123456:g1A', {});
  team.set('device', 'x');
  createStore('fcseee-host', b).set('room', {});
  assert.deepEqual(team.keys().sort(), ['device', 'draft:123456:g1A']);
  assert.deepEqual(createStore('fcseee-team', throwing).keys(), []);
  assert.deepEqual(createStore('fcseee-team', null).keys(), []);
});
