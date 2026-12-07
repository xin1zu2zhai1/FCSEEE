import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, claimSlot, publicState, summarize } from '../shared/lobby.js';
import { startSetting, endSetting, recordSheet, recordArt, DEFAULT_SETTING } from '../shared/setting.js';
import { emptyDrawing } from '../shared/drawing.js';
import {
  normalizePlaySettings, buildSchedule, totalMinutes, ruleFor, ruleText, cleanMeetingUrl, TIME_PRESETS,
  leftMs, pauseTimer, resumeTimer, extendTimer, timeUp,
  startApproach, advance, currentStep, undecided, startContact, endContact, undoApproach, setMeeting, returnSend,
  recordSend, recordNote, recordChoice, noteMax, publicPlay, privatePlay, minePayload, inboxPayload, missingInbox,
  playOutboxDone, contactLabel,
} from '../shared/approach.js';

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

// 設定フェーズを終えたルーム（グループ1だけ端末がある）
function readyRoom(setting = DEFAULT_SETTING) {
  const room = newRoom({ code: '123456', groups: 2, now: NOW });
  claimSlot(room, 'g1A', 'devA', NOW);
  claimSlot(room, 'g1B', 'devB', NOW);
  assert.equal(startSetting(room, setting, seeded(3), NOW + 1), true);
  for (const [slot, device, ship, alien] of [['g1A', 'devA', 'まるい船', '足が6本'], ['g1B', 'devB', 'ほそい船', '目が1つ']]) {
    assert.equal(recordSheet(room, slot, device, { rev: NOW + 2, fields: { shipDesc: ship, alienDesc: alien } }, NOW + 2), 'changed');
    assert.equal(recordArt(room, slot, device, { kind: 'alien', rev: NOW + 2, data: drawing() }, NOW + 2).result, 'changed');
  }
  assert.equal(endSetting(room, NOW + 3), true);
  return room;
}

const inbox = (room, slot) => room.teams[slot].play.inbox;
const types = (room, slot) => inbox(room, slot).map((i) => i.type);

let rev = NOW + 100;
const nextRev = () => { rev += 1; return rev; };
const send = (room, slot, device, body, now) => recordSend(room, slot, device, {
  step: room.play.step, rev: nextRev(), confirmed: true, choice: 'message', intent: '', ...body,
}, now);

test('時間割：同時発見は遠距離2ターン＋近距離の交互、一方が先に発見は交互5ターン（どちらも50分）', () => {
  const sim = normalizePlaySettings({});
  const s1 = buildSchedule(sim);
  assert.equal(s1.length, 8);
  assert.deepEqual(s1.slice(0, 2).map((st) => [st.turn, st.kind, st.actors.join('')]), [[1, 'long', 'AB'], [2, 'long', 'AB']]);
  assert.deepEqual(s1.slice(2).map((st) => st.actors[0]), ['A', 'B', 'A', 'B', 'A', 'B']);
  assert.equal(totalMinutes(sim), 50);

  const one = normalizePlaySettings({ pattern: 'oneSided', first: 'B', longTurns: 2 });
  assert.equal(one.longTurns, 0);
  const s2 = buildSchedule(one);
  assert.equal(s2.length, 10);
  assert.deepEqual(s2.slice(0, 4).map((st) => `${st.turn}${st.actors[0]}`), ['1B', '1A', '2B', '2A']);
  assert.equal(totalMinutes(one), 50);

  assert.equal(totalMinutes(normalizePlaySettings({ ...TIME_PRESETS.lesson45 })), 40);
  const odd = normalizePlaySettings({ turns: 3, longTurns: 9, noticeTurn: 9, maxChars: 1, pattern: 'x', rule: 'C', first: 'Z' });
  assert.equal(odd.longTurns, 1); // 半分まで
  assert.equal(odd.noticeTurn, 3);
  assert.equal(odd.maxChars, 5);
  assert.equal(odd.pattern, 'simultaneous');
  assert.equal(odd.rule, 'A');
  assert.equal(odd.first, 'A');
});

test('通信のルール：制限B の文字数はホストが決める', () => {
  const b = ruleFor(normalizePlaySettings({ rule: 'B', maxChars: 30 }));
  assert.equal(b.mode, 'text');
  assert.equal(b.maxChars, 30);
  assert.equal(ruleFor(normalizePlaySettings({})).mode, 'words');
  assert.match(ruleText(b), /30文字/);
  assert.match(ruleText(ruleFor(normalizePlaySettings({}))), /5こまで/);
});

test('Web会議のアドレスは https だけ', () => {
  assert.equal(cleanMeetingUrl(' https://meet.google.com/abc-defg-hij '), 'https://meet.google.com/abc-defg-hij');
  assert.equal(cleanMeetingUrl('http://example.com/'), null);
  assert.equal(cleanMeetingUrl('javascript:alert(1)'), null);
  assert.equal(cleanMeetingUrl('meet.google.com/abc'), null);
  assert.equal(cleanMeetingUrl(`https://example.com/${'a'.repeat(600)}`), null);
  assert.equal(cleanMeetingUrl(''), null);

  const room = readyRoom();
  assert.equal(setMeeting(room, 1, 'https://zoom.us/j/123', NOW), true);
  assert.equal(setMeeting(room, 2, 'http://zoom.us/j/123', NOW), false);
  assert.equal(setMeeting(room, 3, 'https://zoom.us/j/123', NOW), false); // グループがない
  assert.equal(room.meetings[1], 'https://zoom.us/j/123');
  assert.equal(setMeeting(room, 1, '', NOW), true);
  assert.equal(room.meetings[1], undefined);
});

test('タイマー：止める・再開・延長・時間切れ', () => {
  const room = readyRoom();
  startApproach(room, {}, NOW);
  assert.equal(leftMs(room.play.timer, NOW + MIN), 9 * MIN);
  assert.equal(pauseTimer(room, NOW + MIN), true);
  assert.equal(pauseTimer(room, NOW + MIN), false);
  assert.equal(leftMs(room.play.timer, NOW + 5 * MIN), 9 * MIN); // 止まっている間は減らない
  assert.equal(extendTimer(room, MIN, NOW + 5 * MIN), true);
  assert.equal(leftMs(room.play.timer, NOW + 5 * MIN), 10 * MIN);
  assert.equal(resumeTimer(room, NOW + 6 * MIN), true);
  assert.equal(resumeTimer(room, NOW + 6 * MIN), false);
  assert.equal(extendTimer(room, MIN, NOW + 7 * MIN), true);
  assert.equal(leftMs(room.play.timer, NOW + 7 * MIN), 10 * MIN);
  assert.equal(timeUp(room, NOW + 16 * MIN), false);
  assert.equal(timeUp(room, NOW + 17 * MIN), true);
  assert.equal(leftMs(room.play.timer, NOW + 20 * MIN), 0);
});

test('同時発見：最初から両方が気づき、同時に送り、ステップの終わりに届く', () => {
  const room = readyRoom();
  assert.equal(startApproach(room, { rule: 'A' }, NOW + 5).length > 0, true);
  assert.equal(startApproach(room, {}, NOW + 5), null); // 2回は始めない
  assert.equal(room.phase, 'approach');
  for (const slot of ['g1A', 'g1B', 'g2A', 'g2B']) {
    assert.equal(room.teams[slot].play.aware, true);
    assert.deepEqual(types(room, slot), ['ship']);
  }
  assert.equal(inbox(room, 'g1A')[0].desc, 'ほそい船'); // 相手の宇宙船の説明
  assert.deepEqual(inbox(room, 'g1A')[0].art, { setting: 'g1B', kind: 'ship' });
  assert.deepEqual(currentStep(room).actors, ['A', 'B']);

  // 通信文（制限A）
  const r1 = send(room, 'g1A', 'devA', { words: ['こんにちは', '１２３'], intent: 'あいさつ' }, NOW + 10);
  assert.equal(r1.result, 'changed');
  const sA = room.teams.g1A.play.sends[0];
  assert.equal(sA.status, 'confirmed');
  assert.deepEqual(sA.words, ['こんにちは', '123']); // 全角数字はそろえる
  assert.equal(sA.intent, 'あいさつ');
  // ルールに合わないものは送れない（書き直し）
  const bad = send(room, 'g1B', 'devB', { words: ['hello'] }, NOW + 11);
  assert.equal(bad.result, 'changed');
  assert.equal(room.teams.g1B.play.sends[0].status, 'rejected');
  assert.equal(room.teams.g1B.play.sends[0].confirmed, false);
  assert.ok(room.teams.g1B.play.sends[0].note);
  // 絵だけでもよい。こわれた絵はだめ
  assert.equal(send(room, 'g1B', 'devB', { words: [], art: { v: 1, s: 'x' } }, NOW + 12).result, 'changed');
  assert.equal(room.teams.g1B.play.sends[0].status, 'rejected');
  const withArt = send(room, 'g1B', 'devB', { words: [], art: drawing() }, NOW + 13);
  assert.equal(withArt.result, 'changed');
  assert.ok(withArt.art);
  assert.equal(room.teams.g1B.play.sends[0].hasArt, true);
  // 古い rev・別の端末・別のステップ
  assert.equal(recordSend(room, 'g1B', 'devB', { step: 0, rev: NOW, confirmed: true, choice: 'none' }).result, 'stale');
  assert.equal(recordSend(room, 'g1B', 'devA', { step: 0, rev: nextRev(), confirmed: true, choice: 'none' }).result, 'invalid');
  assert.equal(recordSend(room, 'g1B', 'devB', { step: 1, rev: nextRev(), confirmed: true, choice: 'none' }).result, 'stale');

  assert.deepEqual(undecided(room), []); // 両チームが決めた。端末のないグループ2は数えない

  const items = advance(room, NOW + 20);
  assert.ok(items.some((i) => i.slot === 'g1B' && i.n === 2));
  assert.deepEqual(types(room, 'g1A'), ['ship', 'message']);
  assert.deepEqual(types(room, 'g1B'), ['ship', 'message']);
  const got = inbox(room, 'g1B')[1];
  assert.deepEqual(got.words, ['こんにちは', '123']);
  assert.equal(got.from, 'g1A');
  assert.equal(got.intent, undefined); // 伝えたかったことは相手に送らない
  assert.deepEqual(inbox(room, 'g1A')[1].art, { send: 'g1B', step: 0 });
  assert.equal(room.teams.g1A.play.sends[0].status, 'delivered');
  // 決めていなかったチームは「何も送らない」になり、相手には「反応はなかった」と届く
  assert.deepEqual(types(room, 'g2A'), ['ship', 'none']);
  assert.equal(room.teams.g2A.play.sends[0].status, 'none');
  assert.equal(room.play.step, 1);
  assert.equal(room.play.timer.running, true);
  assert.equal(leftMs(room.play.timer, NOW + 20), 10 * MIN);

  // 何も送らない、と決める
  assert.equal(recordSend(room, 'g1A', 'devA', { step: 1, rev: nextRev(), confirmed: true, choice: 'none', intent: 'ようすを見る' }).result, 'changed');
  advance(room, NOW + 30);
  assert.equal(inbox(room, 'g1B').at(-1).type, 'none');
  assert.equal(room.teams.g1A.play.sends[1].intent, 'ようすを見る');

  // 近距離：先手（A）だけ
  assert.equal(currentStep(room).kind, 'short');
  assert.deepEqual(currentStep(room).actors, ['A']);
  assert.equal(recordSend(room, 'g1B', 'devB', { step: 2, rev: nextRev(), confirmed: true, choice: 'none' }).result, 'stale');
  assert.equal(leftMs(room.play.timer, NOW + 30), 5 * MIN);
});

test('ホストが「書き直してもらう」と、確定が取り消される', () => {
  const room = readyRoom();
  startApproach(room, {}, NOW);
  send(room, 'g1A', 'devA', { words: ['あ'] }, NOW + 1);
  assert.equal(returnSend(room, 'g1A', 'ことばを1つに', NOW + 2), true);
  const s = room.teams.g1A.play.sends[0];
  assert.equal(s.confirmed, false);
  assert.equal(s.status, 'returned');
  assert.equal(s.note, 'ことばを1つに');
  assert.equal(returnSend(room, 'g1A', '', NOW + 3), false); // 確定していない
  assert.equal(returnSend(room, 'g1B', '', NOW + 3), false);
  // 書き直さないまま時間切れ → 何も送らない
  advance(room, NOW + 4);
  assert.equal(room.teams.g1A.play.sends[0].status, 'none');
  assert.equal(inbox(room, 'g1B').at(-1).type, 'none');
});

test('制限B：文字数と使える字', () => {
  const room = readyRoom();
  startApproach(room, { rule: 'B', maxChars: 10 }, NOW);
  send(room, 'g1A', 'devA', { text: '１＋１＝２。' }, NOW + 1);
  assert.equal(room.teams.g1A.play.sends[0].status, 'confirmed');
  assert.equal(room.teams.g1A.play.sends[0].text, '1+1=2。');
  send(room, 'g1B', 'devB', { text: '1234567890１' }, NOW + 1);
  assert.equal(room.teams.g1B.play.sends[0].status, 'rejected');
  send(room, 'g1B', 'devB', { text: 'あ' }, NOW + 1);
  assert.equal(room.teams.g1B.play.sends[0].status, 'rejected');
  advance(room, NOW + 2);
  assert.equal(inbox(room, 'g1B').at(-1).text, '1+1=2。');
});

test('一方が先に発見：相手は最初の発信で気づく', () => {
  const room = readyRoom();
  startApproach(room, { pattern: 'oneSided', first: 'B' }, NOW);
  assert.equal(room.teams.g1B.play.aware, true);
  assert.equal(room.teams.g1A.play.aware, false);
  assert.deepEqual(types(room, 'g1B'), ['ship']);
  assert.deepEqual(types(room, 'g1A'), []);
  assert.deepEqual(undecided(room), ['g1B']);

  // 第1ターン：発見側は何も送らない → まだ気づかない（「反応はなかった」も届かない）
  advance(room, NOW + 1);
  assert.deepEqual(types(room, 'g1A'), []);
  assert.equal(room.teams.g1A.play.aware, false);
  // 気づいていない側の番：送れない。発見側には「反応はなかった」
  assert.deepEqual(currentStep(room).actors, ['A']);
  assert.deepEqual(undecided(room), []);
  assert.equal(recordSend(room, 'g1A', 'devA', { step: 1, rev: nextRev(), confirmed: true, choice: 'none' }).result, 'stale');
  advance(room, NOW + 2);
  assert.deepEqual(types(room, 'g1B'), ['ship', 'none']);
  assert.equal(room.teams.g1A.play.sends[1], undefined);
  // 第2ターン：発見側が送る → 相手は宇宙船を見つけ、通信を受け取る
  send(room, 'g1B', 'devB', { words: ['やあ'] }, NOW + 3);
  advance(room, NOW + 4);
  assert.deepEqual(types(room, 'g1A'), ['ship', 'message']);
  assert.equal(inbox(room, 'g1A')[0].desc, 'ほそい船');
  assert.equal(room.teams.g1A.play.aware, true);
  // グループ2はだれも送らないまま
  assert.equal(room.teams.g2A.play.aware, false);
  assert.deepEqual(types(room, 'g2B'), ['ship', 'none']);
});

test('一方が先に発見：発信がなくても「気づくターン」の探知で気づく', () => {
  const room = readyRoom();
  startApproach(room, { pattern: 'oneSided', first: 'A', noticeTurn: 3 }, NOW);
  for (let i = 0; i < 4; i += 1) advance(room, NOW + i + 1); // 第1・2ターン
  assert.equal(room.teams.g2B.play.aware, false);
  advance(room, NOW + 10); // 第3ターンの発見側の番が終わる
  assert.deepEqual(currentStep(room), { turn: 3, kind: 'short', actors: ['B'], ms: 5 * MIN });
  assert.equal(room.teams.g2B.play.aware, true); // 自分の番の探知で気づく
  assert.deepEqual(types(room, 'g2B'), ['ship']);
  assert.equal(inbox(room, 'g2B')[0].afterStep, 4);
  assert.deepEqual(undecided(room), ['g1B']);
});

test('惑星への来訪：迎える側の宇宙船はないので、星が見える', () => {
  const room = readyRoom({ scenario: 'visit', home: 'B', mode: 'choose' });
  startApproach(room, {}, NOW);
  assert.deepEqual(types(room, 'g1A'), ['planet']);
  assert.deepEqual(types(room, 'g1B'), ['ship']);
});

function toDecide(room) {
  while (room.play.stage === 'turns') advance(room, NOW + 100);
}

test('最終ターンのあと「接触する／しない」を選び、宇宙空間では両方「する」で接触', () => {
  const room = readyRoom();
  startApproach(room, {}, NOW);
  setMeeting(room, 1, 'https://meet.google.com/aaa-bbbb-ccc', NOW);
  setMeeting(room, 2, 'https://meet.google.com/aaa-bbbb-ccc', NOW);
  assert.equal(recordChoice(room, 'g1A', 'devA', { rev: nextRev(), value: 'yes' }), 'stale'); // まだ選べない
  assert.equal(startContact(room, NOW), null);
  toDecide(room);
  assert.equal(room.play.stage, 'decide');
  assert.equal(currentStep(room), null);
  assert.equal(advance(room, NOW), null);
  assert.equal(recordChoice(room, 'g1A', 'devA', { rev: nextRev(), value: 'yes' }), 'changed');
  assert.equal(recordChoice(room, 'g1B', 'devB', { rev: nextRev(), value: 'no' }), 'changed');
  assert.equal(recordChoice(room, 'g1B', 'devB', { rev: NOW, value: 'yes' }), 'stale');
  assert.equal(recordChoice(room, 'g1B', 'devB', { rev: nextRev(), value: 'yes' }), 'changed');
  assert.equal(recordChoice(room, 'g1B', 'devA', { rev: nextRev(), value: 'yes' }), 'invalid');
  assert.equal(privatePlay(room, 'g1A').oppChoice, null); // 相手の選択はまだ見えない
  assert.equal(privatePlay(room, 'g1A').meeting, null);

  const items = startContact(room, NOW + 200);
  assert.equal(room.phase, 'contact');
  assert.equal(room.play.groups[1].contact, true);
  assert.equal(room.play.groups[2].contact, false); // 選んでいない → すれ違い
  assert.equal(contactLabel(room, 1), '接触');
  assert.equal(contactLabel(room, 2), 'すれ違い');
  assert.deepEqual(items.map((i) => i.slot), ['g1A', 'g1B']);
  const alien = inbox(room, 'g1A').at(-1);
  assert.equal(alien.type, 'alien');
  assert.equal(alien.desc, '目が1つ');
  assert.equal(alien.card, room.teams.g1B.setup.deal.appearance);
  const p1 = privatePlay(room, 'g1A');
  assert.equal(p1.meeting, 'https://meet.google.com/aaa-bbbb-ccc');
  assert.equal(p1.contact, true);
  assert.equal(p1.oppChoice, 'yes');
  assert.equal(privatePlay(room, 'g2A').meeting, null); // すれ違ったグループには出さない
  assert.equal(leftMs(room.play.timer, NOW + 200), 60 * MIN);
  assert.equal(publicPlay(room, NOW + 200).stage, 'contact');

  // 記録欄
  assert.equal(recordNote(room, 'g1A', 'devA', { rev: nextRev(), key: 'heard', text: 'ゆっくり話した' }), 'changed');
  assert.equal(room.teams.g1A.play.notes.heard.text, 'ゆっくり話した');

  assert.equal(endContact(room, NOW + 300), true);
  assert.equal(endContact(room, NOW + 300), false);
  assert.equal(room.play.stage, 'ended');
});

test('惑星への来訪：選択は記録するが、必ず接触する', () => {
  const room = readyRoom({ scenario: 'visit', home: 'A', mode: 'choose' });
  startApproach(room, {}, NOW);
  toDecide(room);
  recordChoice(room, 'g1A', 'devA', { rev: nextRev(), value: 'no' });
  startContact(room, NOW);
  assert.equal(room.play.groups[1].contact, true);
  assert.equal(room.play.groups[2].contact, true);
  assert.equal(room.teams.g1A.play.choice.value, 'no');
});

test('メモ：チーム内だけ。決まった欄だけ、長さを切る', () => {
  const room = readyRoom();
  assert.equal(noteMax('mean:3'), 100);
  assert.equal(noteMax('guess:12'), 100);
  assert.equal(noteMax('thought'), 600);
  assert.equal(noteMax('mean:x'), 0);
  assert.equal(noteMax('__proto__'), 0);
  assert.equal(recordNote(room, 'g1A', 'devA', { rev: nextRev(), key: 'mean:2', text: 'x' }), 'invalid'); // まだ始まっていない
  startApproach(room, {}, NOW);
  const r = nextRev();
  assert.equal(recordNote(room, 'g1A', 'devA', { rev: r, key: 'mean:2', text: 'あ'.repeat(150) }), 'changed');
  assert.equal(Array.from(room.teams.g1A.play.notes['mean:2'].text).length, 100);
  assert.equal(recordNote(room, 'g1A', 'devA', { rev: r, key: 'mean:2', text: 'y' }), 'stale');
  assert.equal(recordNote(room, 'g1A', 'devA', { rev: nextRev(), key: 'other', text: 'y' }), 'invalid');
  assert.equal(recordNote(room, 'g1A', 'devB', { rev: nextRev(), key: 'heard', text: 'y' }), 'invalid');
  const m = minePayload(room, 'g1A');
  assert.equal(playOutboxDone.note(m, { key: 'mean:2', rev: r, playId: room.play.id }), true);
  assert.equal(playOutboxDone.note(m, { key: 'mean:2', rev: r + 1, playId: room.play.id }), false);
  assert.equal(playOutboxDone.note(m, { key: 'mean:2', rev: r + 1, playId: 1 }), true); // やり直した前の分
  assert.equal(JSON.stringify(privatePlay(room, 'g1B')).includes('あああ'), false); // 相手には送らない
});

test('送るもの：進行状態・mine・受信箱。名乗りから送り直すものを決める', () => {
  const room = readyRoom();
  startApproach(room, {}, NOW);
  const body = { step: 0, rev: nextRev(), confirmed: true, choice: 'message', words: ['あ'], art: drawing(), playId: room.play.id };
  assert.equal(recordSend(room, 'g1A', 'devA', body, NOW + 1).result, 'changed');

  const st = { ...publicState(room, summarize(room, []), NOW + MIN), play: publicPlay(room, NOW + MIN) };
  assert.equal(st.phase, 'approach');
  assert.equal(st.play.turn, 1);
  assert.equal(st.play.steps, 8);
  assert.equal(st.play.left, 9 * MIN);
  assert.equal(JSON.stringify(st).includes('"words"'), false); // 通信の中身は全員には送らない

  const m = minePayload(room, 'g1A', NOW + 2);
  assert.equal(m.kind, 'mine');
  assert.equal(m.play.step, 0);
  assert.equal(m.play.inboxCount, 1);
  assert.equal(m.play.sends[0].status, 'confirmed');
  assert.equal(playOutboxDone.send(m, body), true);
  assert.equal(playOutboxDone.send(m, { ...body, rev: body.rev + 1 }), false);
  assert.equal(playOutboxDone.choice(m, { rev: 1, playId: room.play.id }), true); // 選ぶときではない

  advance(room, NOW + 3);
  const m2 = minePayload(room, 'g1A', NOW + 3);
  assert.ok(m2.rev > m.rev); // 進むたびに mine も新しくなる
  assert.equal(playOutboxDone.send(m2, { ...body, rev: body.rev + 1 }), true); // ステップが進んだ

  const arts = { 'g1A:0': drawing() };
  const artOf = (ref) => (ref.send ? arts[`${ref.send}:${ref.step}`] : null);
  const p = inboxPayload(room, 'g1B', 2, artOf);
  assert.equal(p.kind, 'inbox');
  assert.equal(p.n, 2);
  assert.equal(p.type, 'message');
  assert.equal(p.playId, room.play.id);
  assert.equal(p.dealId, room.dealId);
  assert.deepEqual(p.art, drawing());
  assert.equal(inboxPayload(room, 'g1B', 1, artOf).art, null); // 宇宙船の絵がない
  assert.equal(inboxPayload(room, 'g1B', 3, artOf), null);

  assert.deepEqual(missingInbox(room, 'g1B', 0), [1, 2]);
  assert.deepEqual(missingInbox(room, 'g1B', 1), [2]);
  assert.deepEqual(missingInbox(room, 'g1B', 2), []);
  assert.deepEqual(missingInbox(room, 'g1B', 'x'), [1, 2]);
  assert.deepEqual(missingInbox(room, 'g1B', 0, 1), [1]);
});

test('ホストが止まっていた間に時間切れ：届けて、次のステップは止めたまま始める', () => {
  const room = readyRoom();
  startApproach(room, {}, NOW);
  assert.equal(timeUp(room, NOW + 11 * MIN), true);
  advance(room, NOW + 11 * MIN, { running: false });
  assert.equal(room.play.step, 1);
  assert.equal(room.play.timer.running, false);
  assert.equal(leftMs(room.play.timer, NOW + 30 * MIN), 10 * MIN);
});

test('接近フェーズをやり直す：受信箱を消して、始める前にもどる', () => {
  const room = readyRoom();
  setMeeting(room, 1, 'https://meet.google.com/aaa-bbbb-ccc', NOW);
  startApproach(room, {}, NOW);
  advance(room, NOW + 1);
  const cleared = undoApproach(room, NOW + 2);
  assert.deepEqual(cleared.find((c) => c.slot === 'g1A'), { slot: 'g1A', count: 2 });
  assert.equal(room.phase, 'ready');
  assert.equal(room.play, null);
  assert.equal(room.teams.g1A.play, undefined);
  assert.equal(room.meetings[1], 'https://meet.google.com/aaa-bbbb-ccc'); // 会議のアドレスは残す
  assert.equal(minePayload(room, 'g1A').play, null);
  assert.equal(publicPlay(room), null);
  assert.equal(undoApproach(room, NOW + 3), null);
  startApproach(room, {}, NOW + 4);
  assert.equal(room.play.id, NOW + 4);
});
