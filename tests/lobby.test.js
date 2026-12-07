import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newRoom, slotsFor, slotLabel, claimSlot, approveSwap, denySwap, releaseSlot, recordGreet, recordLeave,
  summarize, publicState, teamStatus, isNewerState, isExpired, expiresAt, MAX_GROUPS,
} from '../shared/lobby.js';
import { slotId, parseSlot, slotOfOutTopic, topics } from '../shared/protocol.js';

const NOW = 1_800_000_000_000;

test('チームの呼び名', () => {
  assert.equal(slotId(3, 'B'), 'g3B');
  assert.deepEqual(parseSlot('g12A'), { g: 12, t: 'A' });
  assert.equal(parseSlot('g0A'), null);
  assert.equal(parseSlot('g1C'), null);
  assert.deepEqual(slotsFor(2), ['g1A', 'g1B', 'g2A', 'g2B']);
  assert.equal(slotLabel('g2B'), 'グループ2・チームB');
  const t = topics('0123456789abcdef0123456789abcdef');
  assert.equal(slotOfOutTopic(t.base, t.out(4, 'B')), 'g4B');
  assert.equal(slotOfOutTopic(t.base, t.state), null);
  assert.equal(slotOfOutTopic(t.base, 'other/g1/A/out'), null);
});

test('ルームを作る', () => {
  const room = newRoom({ code: '123456', groups: 3, now: NOW });
  assert.equal(Object.keys(room.teams).length, 6);
  assert.equal(room.phase, 'lobby');
  assert.throws(() => newRoom({ code: '1', groups: 0 }));
  assert.throws(() => newRoom({ code: '1', groups: MAX_GROUPS + 1 }));
});

test('14日たつと時間切れ。操作があれば延びる', () => {
  const room = newRoom({ code: '123456', groups: 1, now: NOW });
  assert.equal(isExpired(room, NOW + 13 * 86400000), false);
  assert.equal(isExpired(room, NOW + 14 * 86400000), true);
  claimSlot(room, 'g1A', 'dev1', NOW + 10 * 86400000);
  assert.equal(isExpired(room, NOW + 14 * 86400000), false);
  assert.equal(expiresAt(room), NOW + 24 * 86400000);
});

test('空いているチームは、最初に名乗った端末が担当になる', () => {
  const room = newRoom({ code: '123456', groups: 1, now: NOW });
  assert.equal(claimSlot(room, 'g1A', 'dev1', NOW), 'assigned');
  assert.equal(claimSlot(room, 'g1A', 'dev1', NOW), 'owner');
  assert.equal(claimSlot(room, 'g1A', 'dev2', NOW), 'conflict');
  assert.equal(claimSlot(room, 'g9A', 'dev2', NOW), 'invalid');
  assert.equal(room.teams.g1A.device, 'dev1');
});

test('交代はホストが許可したときだけ。断ったのはその申し出だけ', () => {
  const room = newRoom({ code: '123456', groups: 1, now: NOW });
  claimSlot(room, 'g1A', 'dev1', NOW);
  recordGreet(room, 'g1A', 'dev1', { id: 'e1', body: { text: 'こんにちは！' } }, NOW);
  denySwap(room, 'dev2', 'r1', NOW);
  assert.deepEqual(room.denied, [{ device: 'dev2', req: 'r1' }]);
  assert.equal(approveSwap(room, 'g1A', 'dev2', NOW), true);
  assert.equal(room.teams.g1A.device, 'dev2');
  assert.equal(room.teams.g1A.greet, null); // あいさつは新しい端末で送り直す
  assert.deepEqual(room.denied, []);
});

test('断った記録はふくらまない', () => {
  const room = newRoom({ code: '123456', groups: 1, now: NOW });
  for (let i = 0; i < 30; i += 1) denySwap(room, `d${i}`, 'r', NOW);
  assert.equal(room.denied.length, 20);
  assert.equal(room.denied.at(-1).device, 'd29');
});

test('あいさつは担当の端末からだけ受け取り、同じものは1回だけ', () => {
  const room = newRoom({ code: '123456', groups: 1, now: NOW });
  claimSlot(room, 'g1A', 'dev1', NOW);
  assert.equal(recordGreet(room, 'g1A', 'dev2', { id: 'e1', body: {} }, NOW), false);
  assert.equal(recordGreet(room, 'g1A', 'dev1', { id: 'e1', body: { text: 'やあ' } }, NOW + 1), true);
  assert.equal(recordGreet(room, 'g1A', 'dev1', { id: 'e1', body: { text: 'やあ' } }, NOW + 2), false);
  assert.deepEqual(room.teams.g1A.greet, { id: 'e1', at: NOW + 1, text: 'やあ' });
  assert.equal(recordGreet(room, 'g1A', 'dev1', { id: 'e2', body: { text: 'x'.repeat(100) } }, NOW + 3), true);
  assert.equal(room.teams.g1A.greet.text.length, 40);
});

test('参加をやめる・ホストが外す', () => {
  const room = newRoom({ code: '123456', groups: 1, now: NOW });
  claimSlot(room, 'g1A', 'dev1', NOW);
  assert.equal(recordLeave(room, 'g1A', 'dev2', NOW), false);
  assert.equal(recordLeave(room, 'g1A', 'dev1', NOW), true);
  assert.equal(room.teams.g1A.device, null);
  claimSlot(room, 'g1B', 'dev3', NOW);
  assert.equal(releaseSlot(room, 'g1B', NOW), true);
  assert.equal(releaseSlot(room, 'g1B', NOW), false);
});

test('つながりのまとめ：担当・交代の申し出・見るだけ・未選択', () => {
  const room = newRoom({ code: '123456', groups: 2, now: NOW });
  claimSlot(room, 'g1A', 'dev1', NOW);
  denySwap(room, 'dev9', 'old', NOW);
  const entries = [
    { key: 'i1', info: { role: 'team', slot: 'g1A', device: 'dev1' } },
    { key: 'i2', info: { role: 'team', slot: 'g1A', device: 'dev2', req: 'r2' } },
    { key: 'i3', info: { role: 'team', slot: 'g1A', device: 'dev9', req: 'old' } }, // 断った申し出
    { key: 'i4', info: { role: 'viewer', slot: 'g1A', device: 'dev4' } },
    { key: 'i5', info: { role: 'viewer', slot: 'g1A', device: 'dev5' } },
    { key: 'i6', info: { role: 'idle', device: 'dev6' } },
    { key: 'i7', info: { role: 'team', slot: 'g7A', device: 'dev7', req: 'x' } }, // ないチーム
  ];
  const s = summarize(room, entries);
  assert.equal(s.teams.g1A.online, true);
  assert.equal(s.teams.g1A.viewers, 2);
  assert.equal(s.teams.g1B.online, false);
  assert.deepEqual(s.requests.map((r) => [r.slot, r.device]), [['g1A', 'dev2']]);
  assert.equal(s.idle, 1);

  const st = publicState(room, s, NOW + 5);
  assert.equal(st.at, NOW + 5);
  assert.equal(st.groups, 2);
  assert.equal(st.teams.g1A.online, true);
  assert.equal(st.teams.g1B.device, null);
  assert.equal(st.teams.g1B.online, false);
  assert.ok(!('text' in (st.teams.g1A.greet || {})));
});

test('チーム端末から見た自分の様子', () => {
  const room = newRoom({ code: '123456', groups: 1, now: NOW });
  const st = () => publicState(room, summarize(room, []), NOW);
  assert.equal(teamStatus(st(), { role: 'team', slot: 'g1A', device: 'dev1' }), 'joining');
  claimSlot(room, 'g1A', 'dev1', NOW);
  assert.equal(teamStatus(st(), { role: 'team', slot: 'g1A', device: 'dev1' }), 'owner');
  assert.equal(teamStatus(st(), { role: 'team', slot: 'g1A', device: 'dev2', req: 'r' }), 'waiting');
  denySwap(room, 'dev2', 'r', NOW);
  assert.equal(teamStatus(st(), { role: 'team', slot: 'g1A', device: 'dev2', req: 'r' }), 'denied');
  assert.equal(teamStatus(st(), { role: 'team', slot: 'g1A', device: 'dev2', req: 'r2' }), 'waiting');
  approveSwap(room, 'g1A', 'dev2', NOW);
  assert.equal(teamStatus(st(), { role: 'team', slot: 'g1A', device: 'dev1', wasOwner: true }), 'replaced');
  releaseSlot(room, 'g1A', NOW);
  assert.equal(teamStatus(st(), { role: 'team', slot: 'g1A', device: 'dev2', wasOwner: true }), 'released');
  assert.equal(teamStatus(st(), { role: 'viewer', slot: 'g1A', device: 'dev3' }), 'viewer');
  assert.equal(teamStatus(st(), { role: 'team', slot: 'g5A', device: 'dev3' }), 'invalid');
});

test('古い進行状態は無視する', () => {
  assert.equal(isNewerState(null, { at: 5 }), true);
  assert.equal(isNewerState({ at: 5 }, { at: 5 }), false);
  assert.equal(isNewerState({ at: 5 }, { at: 4 }), false);
  assert.equal(isNewerState({ at: 5 }, { at: 6 }), true);
  assert.equal(isNewerState({ at: 5 }, {}), false);
});
