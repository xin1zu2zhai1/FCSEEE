import test from 'node:test';
import assert from 'node:assert/strict';
import { Presence } from '../shared/presence.js';

test('1つのサーバーから bye が届いても、ほかでつながっていればオンライン', () => {
  const p = new Presence(1000);
  p.seen('a', 'b1', { role: 'team' }, 0);
  p.seen('a', 'b2', null, 0);
  p.bye('a', 'b1');
  assert.equal(p.isOnline('a', 10), true);
  assert.deepEqual(p.get('a').info, { role: 'team' });
  p.bye('a', 'b2');
  assert.equal(p.isOnline('a', 10), false);
  p.seen('a', 'b1', null, 20); // 戻ってきた
  assert.equal(p.isOnline('a', 30), true);
});

test('しばらく便りがなければオフライン', () => {
  const p = new Presence(1000);
  p.seen('a', 'b1', null, 0);
  assert.equal(p.isOnline('a', 999), true);
  assert.equal(p.isOnline('a', 1000), false);
  assert.deepEqual(p.online(500).map((e) => e.key), ['a']);
  assert.deepEqual(p.online(1500), []);
});

test('自分とサーバーの接続が切れたら、そのサーバー経由の便りは数えない', () => {
  const p = new Presence(1000);
  p.seen('a', 'b1', null, 0);
  p.seen('c', 'b1', null, 0);
  p.seen('c', 'b2', null, 0);
  p.dropBroker('b1');
  assert.equal(p.isOnline('a', 1), false);
  assert.equal(p.isOnline('c', 1), true);
});

test('古い記録を忘れる', () => {
  const p = new Presence(1000);
  p.seen('a', 'b1', null, 0);
  p.seen('b', 'b1', null, 5000);
  p.prune(6000, 2000);
  assert.equal(p.get('a'), null);
  assert.ok(p.get('b'));
  p.forget('b');
  assert.equal(p.get('b'), null);
});
