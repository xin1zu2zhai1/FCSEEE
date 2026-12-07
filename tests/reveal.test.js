import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, claimSlot } from '../shared/lobby.js';
import { startSetting, endSetting, recordSheet, recordArt, DEFAULT_SETTING } from '../shared/setting.js';
import { emptyDrawing } from '../shared/drawing.js';
import {
  startApproach, advance, recordSend, recordNote, recordChoice, startContact, endContact, setMeeting,
  leftMs, minePayload, playOutboxDone,
} from '../shared/approach.js';
import {
  DEFAULT_QUESTIONS, QUESTIONS_MAX, questionsOf, setQuestions, startReveal, undoReveal, endReveal,
  groupRecord, artIdsOf, artRefOf, revealPayload, missingReveal, isNewerReveal,
} from '../shared/reveal.js';
import { REVEAL_ART_ID, revealArtIdOfTopic, topics } from '../shared/protocol.js';

const NOW = 1_800_000_000_000;
const MIN = 60 * 1000;

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const drawing = () => ({ ...emptyDrawing(), s: [{ c: 0, w: 5, p: [10, 10, 100, 100] }] });

function readyRoom(setting = DEFAULT_SETTING) {
  const room = newRoom({ code: '123456', groups: 2, now: NOW });
  claimSlot(room, 'g1A', 'devA', NOW);
  claimSlot(room, 'g1B', 'devB', NOW);
  startSetting(room, setting, seeded(3), NOW + 1);
  for (const [slot, device, ship, alien] of [['g1A', 'devA', 'まるい船', '足が6本'], ['g1B', 'devB', 'ほそい船', '目が1つ']]) {
    recordSheet(room, slot, device, {
      rev: NOW + 2, fields: { shipDesc: ship, alienDesc: alien, species: `${slot}族`, values: 'なかま' },
    }, NOW + 2);
    recordArt(room, slot, device, { kind: 'alien', rev: NOW + 2, data: drawing() }, NOW + 2);
  }
  recordArt(room, 'g1A', 'devA', { kind: 'ship', rev: NOW + 2, data: drawing() }, NOW + 2);
  endSetting(room, NOW + 3);
  return room;
}

let rev = NOW + 100;
const nextRev = () => { rev += 1; return rev; };

// 同時発見（遠距離2ターン＋近距離の交互 A, B, A, B, A, B）を最後まで進める
function playAll(room) {
  startApproach(room, {}, NOW);
  const step = () => room.play.step;
  // ステップ0：A は絵つきの通信、B は何も送らない
  recordSend(room, 'g1A', 'devA', {
    step: step(), rev: nextRev(), confirmed: true, choice: 'message', words: ['こんにちは'], art: drawing(), intent: 'あいさつ',
  }, NOW + 1);
  recordSend(room, 'g1B', 'devB', { step: step(), rev: nextRev(), confirmed: true, choice: 'none', intent: 'ようすを見る' }, NOW + 1);
  advance(room, NOW + 2);
  // B が受け取った A の通信の意味
  const got = room.teams.g1B.play.inbox.find((i) => i.type === 'message');
  recordNote(room, 'g1B', 'devB', { rev: nextRev(), key: `mean:${got.n}`, text: 'あいさつかな' }, NOW + 3);
  advance(room, NOW + 4); // ステップ1：どちらも決めない
  // ステップ2：A の番。B は予想メモ
  recordNote(room, 'g1B', 'devB', { rev: nextRev(), key: 'guess:2', text: 'また来る' }, NOW + 5);
  recordSend(room, 'g1A', 'devA', {
    step: step(), rev: nextRev(), confirmed: true, choice: 'message', words: ['なかま'], intent: 'なかよくしたい',
  }, NOW + 5);
  while (room.play.stage === 'turns') advance(room, NOW + 6);
}

function toContact(room) {
  playAll(room);
  recordChoice(room, 'g1A', 'devA', { rev: nextRev(), value: 'yes' }, NOW + 7);
  recordChoice(room, 'g1B', 'devB', { rev: nextRev(), value: 'yes' }, NOW + 7);
  startContact(room, NOW + 8);
  recordNote(room, 'g1A', 'devA', { rev: nextRev(), key: 'heard', text: 'ゆっくり話した' }, NOW + 9);
  recordNote(room, 'g1B', 'devB', { rev: nextRev(), key: 'thought', text: 'こわくなかった' }, NOW + 9);
}

test('ネタばれタイムは接触フェーズからだけ始まり、時間をはかる', () => {
  const room = readyRoom();
  playAll(room);
  assert.equal(startReveal(room, NOW + 10), false); // 選ぶ段階ではまだ
  recordChoice(room, 'g1A', 'devA', { rev: nextRev(), value: 'yes' }, NOW + 7);
  startContact(room, NOW + 8);
  assert.equal(startReveal(room, NOW + 10), true);
  assert.equal(room.phase, 'reveal');
  assert.equal(room.play.stage, 'reveal');
  assert.equal(leftMs(room.play.timer, NOW + 10), 30 * MIN);
  assert.equal(startReveal(room, NOW + 11), false);
  assert.equal(minePayload(room, 'g1A').play.stage, 'reveal');

  // やめると、接触フェーズ（終わったところ）にもどる
  assert.equal(undoReveal(room, NOW + 12), true);
  assert.equal(room.phase, 'contact');
  assert.equal(room.play.stage, 'ended');
  assert.equal(revealPayload(room, 1), null);
  assert.equal(startReveal(room, NOW + 13), true);

  assert.equal(endReveal(room, NOW + 20), true);
  assert.equal(room.play.stage, 'done');
  assert.equal(room.phase, 'reveal');
  assert.equal(room.play.timer.running, false);
  assert.equal(endReveal(room, NOW + 21), false);
});

test('話し合いのメモはネタばれタイムの間だけ書け、ほかのメモはそのとき確定', () => {
  const room = readyRoom();
  toContact(room);
  assert.equal(recordNote(room, 'g1A', 'devA', { rev: nextRev(), key: 'discuss', text: 'x' }, NOW + 10), 'stale');
  startReveal(room, NOW + 11);
  const r = nextRev();
  assert.equal(recordNote(room, 'g1A', 'devA', { rev: r, key: 'discuss', text: 'わかりあえた' }, NOW + 12), 'changed');
  assert.equal(recordNote(room, 'g1A', 'devA', { rev: nextRev(), key: 'heard', text: '変える' }, NOW + 12), 'stale');
  assert.equal(room.teams.g1A.play.notes.heard.text, 'ゆっくり話した');
  const m = minePayload(room, 'g1A');
  assert.equal(playOutboxDone.note(m, { key: 'discuss', rev: r, playId: room.play.id }), true);
  assert.equal(playOutboxDone.note(m, { key: 'discuss', rev: r + 1, playId: room.play.id }), false);
  assert.equal(playOutboxDone.note(m, { key: 'heard', rev: r + 1, playId: room.play.id }), true); // もう送らない
});

test('記録：両チームの設定シートと、通信ごとの「伝えたかったこと」と「受け取った意味」', () => {
  const room = readyRoom();
  toContact(room);
  setMeeting(room, 1, 'https://meet.google.com/aaa-bbbb-ccc', NOW + 9);
  startReveal(room, NOW + 10);
  recordNote(room, 'g1A', 'devA', { rev: nextRev(), key: 'discuss', text: '話し合い' }, NOW + 11);

  const rec = groupRecord(room, 1);
  assert.equal(rec.g, 1);
  assert.equal(rec.contact, true);
  assert.equal(rec.setting.scenario, 'space');
  const A = rec.teams.A;
  assert.equal(A.slot, 'g1A');
  assert.equal(A.choice, 'yes');
  assert.equal(A.heard, 'ゆっくり話した');
  assert.equal(rec.teams.B.thought, 'こわくなかった');
  assert.equal(A.discuss, undefined); // チームには送らない（印刷のときだけ）
  assert.equal(groupRecord(room, 1, { print: true }).teams.A.discuss, '話し合い');
  assert.deepEqual(A.deal.attributes, room.teams.g1A.setup.deal.attributes);
  const field = (t, id) => rec.teams[t].fields.find((f) => f.id === id);
  assert.equal(field('A', 'species').value, 'g1A族'); // 段階3（ネタばれ）も見える
  assert.equal(field('A', 'species').stage, 3);
  assert.equal(field('B', 'alienDesc').value, '目が1つ');
  assert.equal(field('A', 'planet'), undefined); // 宇宙空間では母星の欄はない

  const tl = rec.timeline;
  assert.deepEqual(tl.slice(0, 2).map((e) => [e.kind, e.t]), [['notice', 'A'], ['notice', 'B']]);
  const first = tl.find((e) => e.kind === 'send' && e.step === 0 && e.t === 'A');
  assert.equal(first.choice, 'message');
  assert.deepEqual(first.words, ['こんにちは']);
  assert.equal(first.intent, 'あいさつ');
  assert.equal(first.mean, 'あいさつかな');
  assert.equal(first.art, 'msg-A-0');
  const none = tl.find((e) => e.kind === 'send' && e.step === 0 && e.t === 'B');
  assert.equal(none.choice, 'none');
  assert.equal(none.decided, true);
  assert.equal(none.intent, 'ようすを見る');
  const skipped = tl.find((e) => e.kind === 'send' && e.step === 1 && e.t === 'A');
  assert.equal(skipped.decided, false); // 決めないまま時間切れ
  const s2 = tl.find((e) => e.kind === 'send' && e.step === 2);
  assert.equal(s2.t, 'A');
  assert.equal(s2.intent, 'なかよくしたい');
  assert.equal(s2.guess, 'また来る'); // 待っていた B の予想
  assert.equal(s2.art, null);
  assert.equal(tl.filter((e) => e.kind === 'send').length, 2 + 2 + 6);

  assert.deepEqual(rec.arts, ['ship-A', 'alien-A', 'alien-B', 'msg-A-0']); // B は宇宙船の絵をかいていない
  for (const id of rec.arts) assert.ok(REVEAL_ART_ID.test(id));
  assert.deepEqual(artRefOf(1, 'ship-A'), { setting: 'g1A', kind: 'ship' });
  assert.deepEqual(artRefOf(2, 'msg-B-3'), { send: 'g2B', step: 3 });
  assert.equal(artRefOf(1, 'msg-C-1'), null);
  assert.equal(artRefOf(1, '__proto__'), null);

  const pay = revealPayload(room, 1);
  assert.equal(pay.kind, 'reveal');
  assert.equal(pay.meeting, 'https://meet.google.com/aaa-bbbb-ccc');
  assert.deepEqual(pay.questions, DEFAULT_QUESTIONS);
  assert.equal(pay.rev, room.play.revealRev);
  assert.equal(JSON.stringify(pay).includes('話し合い'), false);
  // 端末のないグループ2も、記録はある（すれ違い）
  const p2 = revealPayload(room, 2);
  assert.equal(p2.record.contact, false);
  assert.equal(p2.meeting, null);
});

test('接近フェーズの途中の記録は、終わったステップまで', () => {
  const room = readyRoom();
  startApproach(room, {}, NOW);
  recordSend(room, 'g1A', 'devA', {
    step: 0, rev: nextRev(), confirmed: true, choice: 'message', words: ['あ'], art: drawing(), intent: 'x',
  }, NOW + 1);
  let rec = groupRecord(room, 1);
  assert.equal(rec.timeline.filter((e) => e.kind === 'send').length, 0);
  assert.deepEqual(rec.arts, ['ship-A', 'alien-A', 'alien-B']); // 届く前の絵は入れない
  advance(room, NOW + 2);
  rec = groupRecord(room, 1);
  assert.equal(rec.timeline.filter((e) => e.kind === 'send').length, 2);
  assert.ok(rec.arts.includes('msg-A-0'));
});

test('一方が先に発見：気づく前のステップは「まだ気づいていない」', () => {
  const room = readyRoom();
  startApproach(room, { pattern: 'oneSided', first: 'A' }, NOW);
  advance(room, NOW + 1); // A は何も送らない
  advance(room, NOW + 2); // B の番だが、まだ気づいていない
  const rec = groupRecord(room, 1);
  const b = rec.timeline.find((e) => e.kind === 'send' && e.t === 'B');
  assert.equal(b.choice, 'unaware');
  assert.deepEqual(rec.timeline.filter((e) => e.kind === 'notice').map((e) => e.t), ['A']);
});

test('話し合いの問い：1行に1つ、空ならはじめの問い。ネタばれタイム中に変えると送り直す', () => {
  const room = readyRoom();
  toContact(room);
  assert.deepEqual(questionsOf(room), DEFAULT_QUESTIONS);
  setQuestions(room, '  問い1 \n\n問い2\r\n', NOW + 9);
  assert.deepEqual(questionsOf(room), ['問い1', '問い2']);
  setQuestions(room, Array.from({ length: 12 }, (_, i) => `q${i}${'あ'.repeat(100)}`).join('\n'), NOW + 9);
  assert.equal(questionsOf(room).length, QUESTIONS_MAX);
  assert.equal(Array.from(questionsOf(room)[0]).length, 80);
  setQuestions(room, ' \n ', NOW + 9);
  assert.deepEqual(questionsOf(room), DEFAULT_QUESTIONS);

  startReveal(room, NOW + 10);
  const r0 = room.play.revealRev;
  setQuestions(room, 'どう思った？', NOW + 10);
  assert.ok(room.play.revealRev > r0);
  const r1 = room.play.revealRev;
  setMeeting(room, 1, 'https://zoom.us/j/123', NOW + 10);
  assert.ok(room.play.revealRev > r1);
  assert.equal(revealPayload(room, 1).meeting, 'https://zoom.us/j/123');
});

test('名乗りから送り直すもの、チーム端末が新しい記録かを見分ける', () => {
  const room = readyRoom();
  toContact(room);
  assert.deepEqual(missingReveal(room, 1, {}), { reveal: false, arts: [] });
  startReveal(room, NOW + 10);
  const all = missingReveal(room, 1, null);
  assert.equal(all.reveal, true);
  assert.deepEqual(all.arts, ['ship-A', 'alien-A', 'alien-B', 'msg-A-0']);
  const some = missingReveal(room, 1, { rev: room.play.revealRev, arts: ['ship-A', 'alien-B', 5] });
  assert.deepEqual(some, { reveal: false, arts: ['alien-A', 'msg-A-0'] });

  const pay = revealPayload(room, 1);
  const ctx = { dealId: room.dealId, playId: room.play.id, g: 1 };
  assert.equal(isNewerReveal(null, pay, ctx), true);
  assert.equal(isNewerReveal(pay, pay, ctx), false);
  assert.equal(isNewerReveal(pay, { ...pay, rev: pay.rev + 1 }, ctx), true);
  assert.equal(isNewerReveal(null, pay, { ...ctx, g: 2 }), false);
  assert.equal(isNewerReveal(null, { ...pay, playId: 1 }, ctx), false);
  assert.equal(isNewerReveal(null, { ...pay, record: null }, ctx), false);
});

test('宛先：グループごとの記録と絵', () => {
  const t = topics('0123456789abcdef0123456789abcdef');
  assert.equal(typeof t.reveal, 'function');
  const base = t.reveal(1);
  assert.ok(base.endsWith('g1/reveal'));
  assert.equal(t.revealArt(1, 'msg-A-12'), `${base}/art/msg-A-12`);
  assert.equal(revealArtIdOfTopic(t.revealArt(1, 'alien-B')), 'alien-B');
  assert.equal(revealArtIdOfTopic(`${base}/art/evil`), null);
  assert.throws(() => t.revealArt(1, '../x'));
});

test('惑星への来訪：母星の欄が記録に入り、接触は必ず', () => {
  const room = readyRoom({ scenario: 'visit', home: 'B', mode: 'choose' });
  playAll(room);
  startContact(room, NOW + 8);
  endContact(room, NOW + 9);
  assert.equal(startReveal(room, NOW + 10), true);
  const rec = groupRecord(room, 1);
  assert.equal(rec.contact, true);
  assert.equal(rec.teams.B.home, true);
  assert.ok(rec.teams.B.fields.some((f) => f.id === 'planet'));
  assert.equal(rec.teams.B.fields.some((f) => f.id === 'shipDesc'), false);
  assert.ok(!rec.arts.includes('ship-B'));
  assert.equal(rec.timeline.find((e) => e.kind === 'notice' && e.t === 'A').what, 'planet');
});
