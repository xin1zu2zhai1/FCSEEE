import test from 'node:test';
import assert from 'node:assert/strict';
import {
  topics, envelope, isEnvelope, versionMismatch, SeenIds, generateCode, checkTopic, artKindOfTopic, inboxNumOfTopic,
} from '../shared/protocol.js';
import { APP_NS, PROTOCOL_VERSION } from '../shared/version.js';

const ROOM = '0123456789abcdef0123456789abcdef';

test('宛先の形', () => {
  const t = topics(ROOM);
  assert.equal(t.state, `${APP_NS}/${ROOM}/state`);
  assert.equal(t.presence, `${APP_NS}/${ROOM}/presence`);
  assert.equal(t.out(1, 'A'), `${APP_NS}/${ROOM}/g1/A/out`);
  assert.equal(t.inbox(2, 'B', 7), `${APP_NS}/${ROOM}/g2/B/inbox/7`);
  assert.equal(t.inboxAll(2, 'B'), `${APP_NS}/${ROOM}/g2/B/inbox/+`);
  assert.equal(t.mine(1, 'A'), `${APP_NS}/${ROOM}/g1/A/mine`);
  assert.equal(t.art(1, 'A', 'ship'), `${APP_NS}/${ROOM}/g1/A/art/ship`);
  assert.equal(t.artAll(1, 'A'), `${APP_NS}/${ROOM}/g1/A/art/+`);
  assert.throws(() => t.art(1, 'A', 'photo'));
  assert.equal(artKindOfTopic(t.art(3, 'B', 'alien')), 'alien');
  assert.equal(artKindOfTopic(`${APP_NS}/${ROOM}/g1/A/art/photo`), null);
  assert.equal(inboxNumOfTopic(t.inbox(2, 'A', 12)), 12);
  assert.equal(inboxNumOfTopic(`${APP_NS}/${ROOM}/g1/A/inbox/0`), null);
  assert.equal(inboxNumOfTopic(`${APP_NS}/${ROOM}/g1/A/inbox/+`), null);
  assert.equal(t.view(3, 'A'), `${APP_NS}/${ROOM}/g3/A/view`);
});

test('不正な宛先は作らない', () => {
  assert.throws(() => topics('nothex'));
  const t = topics(ROOM);
  assert.throws(() => t.out(0, 'A'));
  assert.throws(() => t.out(1, 'C'));
  assert.throws(() => t.out(1, '+'));
});

test('接続テストの宛先は毎回ちがう', () => {
  assert.notEqual(checkTopic(), checkTopic());
  assert.ok(checkTopic().startsWith(`${APP_NS}/check/`));
});

test('封筒', () => {
  const e = envelope('hello', { a: 1 }, 'g1A');
  assert.equal(e.v, PROTOCOL_VERSION);
  assert.equal(isEnvelope(e), true);
  assert.equal(versionMismatch(e), false);
  assert.equal(versionMismatch({ ...e, v: PROTOCOL_VERSION + 1 }), true);
  assert.equal(isEnvelope({}), false);
  assert.notEqual(envelope('x').id, envelope('x').id);
});

test('同じ id は1回だけ通す', () => {
  const s = new SeenIds(3);
  assert.equal(s.add('a'), true);
  assert.equal(s.add('a'), false);
  s.add('b'); s.add('c'); s.add('d'); // 古いものから忘れる
  assert.equal(s.add('a'), true);
});

test('参加番号は6桁で、最近使った番号を避ける', () => {
  const seq = [123, 123, 456];
  const rand = () => seq.shift();
  assert.equal(generateCode(['000123'], rand), '000456');
  for (let i = 0; i < 100; i += 1) assert.match(generateCode(), /^\d{6}$/);
});
