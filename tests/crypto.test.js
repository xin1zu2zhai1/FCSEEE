import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveRoom, seal, open, normalizeCode, randomKey } from '../shared/crypto.js';

test('同じ参加番号からは同じ鍵とルーム識別子ができる', async () => {
  const a = await deriveRoom('123456');
  const b = await deriveRoom('１２３４５６'); // 全角でも同じ
  assert.match(a.roomId, /^[0-9a-f]{32}$/);
  assert.equal(a.roomId, b.roomId);
  const sealed = await seal(a.key, 't', { x: 1 });
  assert.deepEqual(await open(b.key, 't', sealed), { x: 1 });
});

test('参加番号がちがえば、ルーム識別子も鍵もちがう', async () => {
  const a = await deriveRoom('123456');
  const c = await deriveRoom('123457');
  assert.notEqual(a.roomId, c.roomId);
  const sealed = await seal(a.key, 't', { x: 1 });
  assert.equal(await open(c.key, 't', sealed), null);
});

test('ルーム識別子に参加番号そのものは出ない', async () => {
  const a = await deriveRoom('000000');
  assert.ok(!a.roomId.includes('000000'));
});

test('6桁でない番号は受け付けない', async () => {
  await assert.rejects(deriveRoom('12345'));
  await assert.rejects(deriveRoom('abcdef'));
  assert.equal(normalizeCode(' 12-34 56 '), '123456');
});

test('宛先を付け替えた通信や、改ざんされた通信は開けない', async () => {
  const key = await randomKey();
  const sealed = await seal(key, 'room/state', { phase: 'setup' });
  assert.deepEqual(await open(key, 'room/state', sealed), { phase: 'setup' });
  assert.equal(await open(key, 'room/other', sealed), null);
  const tampered = sealed.slice();
  tampered[tampered.length - 1] ^= 1;
  assert.equal(await open(key, 'room/state', tampered), null);
});

test('空の保持データ（ルームを閉じたあと）や短すぎるデータは null', async () => {
  const key = await randomKey();
  assert.equal(await open(key, 't', new Uint8Array(0)), null);
  assert.equal(await open(key, 't', new Uint8Array(10)), null);
});

test('同じ内容でも毎回ちがう暗号文になる', async () => {
  const key = await randomKey();
  const a = await seal(key, 't', { x: 1 });
  const b = await seal(key, 't', { x: 1 });
  assert.notDeepEqual(Array.from(a), Array.from(b));
});
