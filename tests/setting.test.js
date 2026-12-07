import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, claimSlot, publicState, summarize } from '../shared/lobby.js';
import {
  startSetting, undoSetting, endSetting, reopenSetting, hasProgress, unfinished,
  recordPick, recordReroll, approveReroll, denyReroll, recordSheet, recordArt, recordSubmit, recordWithdraw,
  reviewOk, reviewRedo, privateState, missingFor, isNewerMine, outboxDone, locked12, stage12Complete,
  fieldsFor, artKindsFor, progress, cleanText, textLength, settingLabel, DEFAULT_SETTING, SHEET_FIELDS,
} from '../shared/setting.js';
import { emptyDrawing } from '../shared/drawing.js';
import { ATTRIBUTE_PICK } from '../shared/deal.js';

const NOW = 1_800_000_000_000;

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function setupRoom(setting = DEFAULT_SETTING) {
  const room = newRoom({ code: '123456', groups: 2, now: NOW });
  claimSlot(room, 'g1A', 'devA', NOW);
  claimSlot(room, 'g1B', 'devB', NOW);
  assert.equal(startSetting(room, setting, seeded(3), NOW + 1), true);
  return room;
}

const drawing = () => ({ ...emptyDrawing(), s: [{ c: 0, w: 5, p: [10, 10, 100, 100] }] });

// 段階1・2をそろえる
function fillStage12(room, slot, device, t = NOW + 10) {
  const s = room.teams[slot].setup;
  const fields = { shipDesc: 'まるい船', alienDesc: '足が6本' };
  assert.equal(recordSheet(room, slot, device, { rev: t, fields }, t), 'changed');
  for (const kind of artKindsFor(s)) {
    assert.equal(recordArt(room, slot, device, { kind, rev: t, data: drawing() }, t).result, 'changed');
  }
}

test('カードを配ると、全チームに設定ができ、設定フェーズになる', () => {
  const room = setupRoom();
  assert.equal(room.phase, 'setting');
  assert.ok(room.dealId);
  for (const team of Object.values(room.teams)) {
    assert.ok(team.setup.deal.ship); // 宇宙空間：全チームに宇宙船
    assert.equal(team.setup.deal.attributeOffer.length, 6);
    assert.deepEqual(team.setup.deal.attributes, []);
    assert.equal(team.setup.home, false);
  }
  assert.equal(startSetting(room, DEFAULT_SETTING, seeded(1), NOW), false); // 2回は配らない
  assert.throws(() => startSetting(newRoom({ code: '1', groups: 1 }), { scenario: 'x', home: 'A', mode: 'choose' }));
  const st = publicState(room, summarize(room, []), NOW + 2);
  assert.equal(st.phase, 'setting');
  assert.deepEqual(st.setting, DEFAULT_SETTING);
  assert.equal(st.dealId, room.dealId);
  assert.equal(JSON.stringify(st).includes('attributeOffer'), false); // カードは全員には送らない
});

test('惑星への来訪：迎える側は宇宙船カードがなく、母星の様子を書く', () => {
  const room = setupRoom({ scenario: 'visit', home: 'B', mode: 'draw' });
  const a = room.teams.g1A.setup;
  const b = room.teams.g1B.setup;
  assert.ok(a.deal.ship);
  assert.equal(b.deal.ship, null);
  assert.equal(b.home, true);
  assert.equal(a.deal.attributes.length, ATTRIBUTE_PICK); // 3枚引く
  assert.ok(fieldsFor(b).some((f) => f.id === 'planet'));
  assert.ok(!fieldsFor(b).some((f) => f.id === 'shipDesc'));
  assert.ok(!fieldsFor(a).some((f) => f.id === 'planet'));
  assert.deepEqual(artKindsFor(b), ['alien']);
  assert.equal(progress(b).stage1, null);
  assert.match(settingLabel(room.setting), /一方の母星.*チームBが母星で迎える側.*3枚引く/);
});

test('属性を3枚選ぶ：担当の端末だけ、配られたカードから、1回だけ', () => {
  const room = setupRoom();
  const s = room.teams.g1A.setup;
  const pick = s.deal.attributeOffer.slice(0, 3);
  assert.equal(recordPick(room, 'g1A', 'devB', { attributes: pick }), 'invalid');
  assert.equal(recordPick(room, 'g1A', 'devA', { attributes: pick.slice(0, 2) }), 'stale');
  assert.equal(recordPick(room, 'g1A', 'devA', { attributes: ['x', ...pick.slice(0, 2)] }), 'stale');
  const rev = s.rev;
  assert.equal(recordPick(room, 'g1A', 'devA', { attributes: pick }, NOW + 5), 'changed');
  assert.deepEqual(s.deal.attributes, pick);
  assert.ok(s.rev > rev);
  assert.equal(recordPick(room, 'g1A', 'devA', { attributes: s.deal.attributeOffer.slice(3) }), 'stale');
  const m = privateState(room, 'g1A');
  assert.equal(outboxDone.pick(m), true);
});

test('引き直し：申し出 → 許可で1回だけ引き直す。断ったら同じ申し出は受けない', () => {
  const room = setupRoom();
  const s = room.teams.g1A.setup;
  const before = s.deal.appearance;
  assert.equal(recordReroll(room, 'g1A', 'devA', { kind: 'photo', req: 'r1' }), 'stale');
  assert.equal(recordReroll(room, 'g1A', 'devA', { kind: 'appearance', req: 'r1' }), 'changed');
  assert.equal(recordReroll(room, 'g1A', 'devA', { kind: 'appearance', req: 'r1' }), 'stale');
  assert.equal(denyReroll(room, 'g1A'), true);
  assert.deepEqual(s.reroll.denied, ['r1']);
  assert.equal(outboxDone.reroll(privateState(room, 'g1A'), { req: 'r1' }), true);
  assert.equal(recordReroll(room, 'g1A', 'devA', { kind: 'appearance', req: 'r1' }), 'stale');
  assert.equal(recordReroll(room, 'g1A', 'devA', { kind: 'appearance', req: 'r2' }), 'changed');
  assert.equal(outboxDone.reroll(privateState(room, 'g1A'), { req: 'r2' }), true);
  assert.equal(approveReroll(room, 'g1A', seeded(5)), true);
  assert.notEqual(s.deal.appearance, before);
  assert.equal(s.reroll.used, true);
  assert.equal(s.reroll.request, null);
  assert.equal(recordReroll(room, 'g1A', 'devA', { kind: 'purpose', req: 'r3' }), 'stale'); // 1回だけ
  assert.equal(approveReroll(room, 'g1A'), false);
  assert.equal(hasProgress(room), true);
});

test('属性の引き直し：選び直しになる', () => {
  const room = setupRoom();
  const s = room.teams.g1A.setup;
  recordPick(room, 'g1A', 'devA', { attributes: s.deal.attributeOffer.slice(0, 3) });
  recordReroll(room, 'g1A', 'devA', { kind: 'attributes', req: 'r1' });
  approveReroll(room, 'g1A', seeded(9));
  assert.deepEqual(s.deal.attributes, []);
  assert.equal(s.deal.attributeOffer.length, 6);
});

test('設定シート：新しいものだけ受け取り、長さと文字を整える', () => {
  const room = setupRoom();
  const s = room.teams.g1A.setup;
  const long = 'あ'.repeat(300);
  assert.equal(recordSheet(room, 'g1A', 'devA', { rev: 5, fields: { values: long, species: 'ク\nルル\u0007', zzz: 'x' } }, NOW + 5), 'changed');
  assert.equal(textLength(s.sheet.fields.values), 200);
  assert.equal(s.sheet.fields.species, 'ク ルル');
  assert.equal(s.sheet.fields.zzz, undefined);
  assert.equal(s.sheet.fields.planet, undefined); // 迎える側ではない
  assert.equal(recordSheet(room, 'g1A', 'devA', { rev: 5, fields: { values: 'x' } }), 'stale');
  assert.equal(recordSheet(room, 'g1A', 'devA', { rev: 4, fields: { values: 'x' } }), 'stale');
  assert.equal(recordSheet(room, 'g1A', 'devB', { rev: 9, fields: {} }), 'invalid');
  assert.equal(recordSheet(room, 'g1A', 'devA', { rev: 'x', fields: {} }), 'invalid');
  assert.equal(outboxDone.sheet(privateState(room, 'g1A'), { rev: 5 }), true);
  assert.equal(outboxDone.sheet(privateState(room, 'g1A'), { rev: 6 }), false);
  assert.equal(cleanText('a\r\nb', 10), 'a\nb');
  assert.equal(cleanText(null, 10), '');
  assert.equal(textLength('👽👽'), 2);
});

test('絵：正しい形の新しい絵だけ受け取る。宇宙船のないチームは宇宙船の絵を送れない', () => {
  const room = setupRoom({ scenario: 'visit', home: 'B', mode: 'choose' });
  const a = room.teams.g1A.setup;
  assert.equal(recordArt(room, 'g1A', 'devA', { kind: 'ship', rev: 3, data: drawing() }).result, 'changed');
  assert.equal(a.art.ship.rev, 3);
  assert.equal(a.art.ship.ok, true);
  assert.equal(recordArt(room, 'g1A', 'devA', { kind: 'ship', rev: 3, data: drawing() }).result, 'stale');
  assert.equal(recordArt(room, 'g1A', 'devA', { kind: 'alien', rev: 4, data: { v: 2 } }).result, 'stale');
  assert.equal(recordArt(room, 'g1A', 'devA', { kind: 'alien', rev: 4, data: emptyDrawing() }).result, 'changed');
  assert.equal(a.art.alien.ok, false); // 白紙
  assert.equal(recordArt(room, 'g1B', 'devB', { kind: 'ship', rev: 4, data: drawing() }).result, 'stale');
  assert.equal(recordArt(room, 'g1B', 'devB', { kind: 'photo', rev: 4, data: drawing() }).result, 'invalid');
  const m = privateState(room, 'g1A');
  assert.deepEqual(m.art, { ship: 3, alien: 4 });
  assert.equal(outboxDone.art(m, { kind: 'ship', rev: 3 }), true);
  assert.equal(outboxDone.art(m, { kind: 'ship', rev: 9 }), false);
});

test('先生の確認：そろってから出せる → 確認待ちの間は段階1・2を変えられない → 書き直し → OK', () => {
  const room = setupRoom();
  const s = room.teams.g1A.setup;
  assert.equal(recordSubmit(room, 'g1A', 'devA', { req: 'q1', revs: {} }), 'stale'); // まだそろっていない
  fillStage12(room, 'g1A', 'devA');
  assert.equal(stage12Complete(s), true);
  // 届いていない版を出そうとしても受けない
  assert.equal(recordSubmit(room, 'g1A', 'devA', { req: 'q1', revs: { sheet: NOW + 99 } }), 'stale');
  assert.equal(recordSubmit(room, 'g1A', 'devA', { req: 'q1', revs: { sheet: NOW + 10, ship: NOW + 10, alien: NOW + 10 } }), 'changed');
  assert.equal(s.review.status, 'waiting');
  assert.equal(locked12(room, s), true);
  assert.equal(outboxDone.submit(privateState(room, 'g1A'), { req: 'q1' }), true);
  // 確認待ちの間：段階1・2は前のまま、段階3は書ける。絵は受け取らない
  assert.equal(recordSheet(room, 'g1A', 'devA', { rev: NOW + 20, fields: { shipDesc: '四角', alienDesc: 'x', values: '平和' } }), 'changed');
  assert.equal(s.sheet.fields.shipDesc, 'まるい船');
  assert.equal(s.sheet.fields.values, '平和');
  assert.equal(recordArt(room, 'g1A', 'devA', { kind: 'ship', rev: NOW + 21, data: drawing() }).result, 'stale');
  assert.equal(outboxDone.art(privateState(room, 'g1A'), { kind: 'ship', rev: NOW + 21 }), true); // 送り直しをやめる
  // 書き直し
  assert.equal(reviewRedo(room, 'g1A', '  もう少しくわしく  '), true);
  assert.equal(s.review.status, 'redo');
  assert.equal(s.review.note, 'もう少しくわしく');
  assert.equal(locked12(room, s), false);
  assert.equal(recordSheet(room, 'g1A', 'devA', { rev: NOW + 30, fields: { shipDesc: '四角い船', alienDesc: '足が6本' } }), 'changed');
  assert.equal(s.sheet.fields.shipDesc, '四角い船');
  assert.equal(recordSubmit(room, 'g1A', 'devA', { req: 'q2', revs: { sheet: NOW + 30 } }), 'changed');
  // 取り下げ
  assert.equal(recordWithdraw(room, 'g1A', 'devA', { req: 'w1' }), 'changed');
  assert.equal(s.review.status, 'none');
  assert.equal(outboxDone.withdraw(privateState(room, 'g1A'), { req: 'w1' }), true);
  assert.equal(recordSubmit(room, 'g1A', 'devA', { req: 'q3', revs: {} }), 'changed');
  assert.equal(reviewOk(room, 'g1A'), true);
  assert.equal(s.review.status, 'ok');
  assert.equal(recordWithdraw(room, 'g1A', 'devA', { req: 'w2' }), 'stale');
  assert.equal(reviewRedo(room, 'g1A', 'やっぱり'), true); // 確認ずみでも書き直してもらえる
  assert.equal(reviewOk(room, 'g1B'), false); // そろっていないチームはOKにできない
});

test('外見を引き直すと、もう一度見てもらう', () => {
  const room = setupRoom();
  const s = room.teams.g1A.setup;
  fillStage12(room, 'g1A', 'devA');
  recordSubmit(room, 'g1A', 'devA', { req: 'q1', revs: {} });
  reviewOk(room, 'g1A');
  recordReroll(room, 'g1A', 'devA', { kind: 'appearance', req: 'r1' });
  approveReroll(room, 'g1A', seeded(2));
  assert.equal(s.review.status, 'none');
});

test('設定フェーズを終えると段階1・2が確定し、段階3は書ける。もどすこともできる', () => {
  const room = setupRoom();
  const s = room.teams.g1A.setup;
  fillStage12(room, 'g1A', 'devA');
  recordReroll(room, 'g1A', 'devA', { kind: 'purpose', req: 'r1' });
  const left = unfinished(room);
  assert.ok(left.some((u) => u.slot === 'g1A' && u.notes.some((n) => /引き直し/.test(n))));
  assert.ok(left.some((u) => u.slot === 'g2B' && u.notes.some((n) => /属性/.test(n))));
  const rev = s.rev;
  assert.equal(endSetting(room, NOW + 50), true);
  assert.equal(room.phase, 'ready');
  assert.ok(s.rev > rev); // 全チームに知らせる
  assert.equal(s.reroll.request, null);
  assert.equal(locked12(room, s), true);
  assert.equal(recordSheet(room, 'g1A', 'devA', { rev: NOW + 60, fields: { shipDesc: '変更', values: 'あとから' } }), 'changed');
  assert.equal(s.sheet.fields.shipDesc, 'まるい船');
  assert.equal(s.sheet.fields.values, 'あとから');
  assert.equal(recordReroll(room, 'g1A', 'devA', { kind: 'purpose', req: 'r2' }), 'stale');
  assert.equal(recordPick(room, 'g1A', 'devA', { attributes: s.deal.attributeOffer.slice(0, 3) }), 'changed'); // 選び忘れは後からでも
  assert.equal(reviewOk(room, 'g1A'), false);
  assert.equal(privateState(room, 'g1A').locked12, true);
  assert.equal(reopenSetting(room, NOW + 70), true);
  assert.equal(room.phase, 'setting');
  assert.equal(locked12(room, s), false);
});

test('配り直し：まだだれも何も書いていないときだけ、参加と練習に戻せる', () => {
  const room = setupRoom();
  assert.equal(hasProgress(room), false);
  assert.equal(undoSetting(room), true);
  assert.equal(room.phase, 'lobby');
  assert.equal(room.teams.g1A.setup, undefined);
  assert.equal(room.dealId, null);
  const room2 = setupRoom();
  recordSheet(room2, 'g1A', 'devA', { rev: 1, fields: { values: 'x' } });
  assert.equal(undoSetting(room2), false);
  // 「3枚引く」なら、属性が決まっていても配り直せる
  const room3 = setupRoom({ scenario: 'same', home: 'B', mode: 'draw' });
  assert.equal(undoSetting(room3), true);
});

test('名乗りの「持っているもの」から、送り直すものを決める', () => {
  const room = setupRoom();
  const s = room.teams.g1A.setup;
  fillStage12(room, 'g1A', 'devA');
  assert.deepEqual(missingFor(room, 'g1A', null), { mine: true, art: ['ship', 'alien'] });
  assert.deepEqual(missingFor(room, 'g1A', { mine: s.rev, ship: s.art.ship.rev, alien: 0 }), { mine: false, art: ['alien'] });
  assert.deepEqual(missingFor(room, 'g1A', { mine: s.rev, ship: s.art.ship.rev, alien: s.art.alien.rev }), { mine: false, art: [] });
  assert.deepEqual(missingFor(room, 'g2A', {}), { mine: true, art: [] }); // まだ絵がない
  assert.deepEqual(missingFor(newRoom({ code: '1', groups: 1 }), 'g1A', {}), { mine: false, art: [] });
});

test('チーム端末：新しい mine だけを使う', () => {
  const room = setupRoom();
  const m1 = privateState(room, 'g1A', NOW + 1);
  assert.equal(isNewerMine(null, m1, room.dealId), true);
  assert.equal(isNewerMine(null, m1, 'other'), false); // 別の配布（配り直す前）のもの
  recordSheet(room, 'g1A', 'devA', { rev: 1, fields: {} }, NOW + 100);
  const m2 = privateState(room, 'g1A', NOW + 2);
  assert.equal(isNewerMine(m1, m2, room.dealId), true);
  assert.equal(isNewerMine(m2, m1, room.dealId), false);
  assert.equal(isNewerMine(m2, m2, room.dealId), false);
  assert.equal(privateState(room, 'g9A'), null);
});

test('設定シートの項目は段階1〜3に分かれ、文字数が決まっている', () => {
  for (const f of SHEET_FIELDS) {
    assert.ok([1, 2, 3].includes(f.stage));
    assert.ok(f.max > 0 && f.max <= 400);
  }
  const total = SHEET_FIELDS.reduce((n, f) => n + f.max, 0);
  assert.ok(total * 3 < 8 * 1024); // UTF-8 でも mine が小さいまま
});
