// 設定フェーズ（作る順番の3番目）：カード配布、属性選び、引き直し、設定シート、絵、ホストの確認。
//
// ホストがルームの記録（正本）に、チームごとの「設定」（room.teams[slot].setup）を持つ。
// チーム端末は書いたものをホストへ送り（out）、ホストは受け取った結果を
// チームごとの宛先（mine：カードと設定シート、art：絵）に保持つきで送り返す。
// チーム端末は、送ったものが mine に載るまで送り直す。
// ここには通信を含まない決まりだけを置き、ホストとチーム端末の両方から使う。

import { dealGroup, redraw, checkAttributeChoice, SCENARIOS, ATTRIBUTE_MODES, REROLL_KINDS, cryptoRandom } from './deal.js';
import { newId, ART_KINDS } from './protocol.js';
import { isValidDrawing, isEmptyDrawing } from './drawing.js';

export const PHASE_LABELS = {
  lobby: '参加と練習',
  setting: '設定フェーズ',
  ready: '設定フェーズのあと',
  approach: '接近フェーズ',
  contact: '接触フェーズ',
  reveal: 'ネタばれタイム',
};

export const DEFAULT_SETTING = { scenario: 'space', home: 'B', mode: 'choose' };

export const SHEET_SAVE_MS = 1200; // 書くのをやめてから送るまで
export const OUTBOX_RESEND_MS = 5000; // ホストに届いたと確かめられるまで送り直す間隔
export const REROLL_DENIED_KEEP = 5;
export const REVIEW_NOTE_MAX = 100;

// 公開段階（相手にいつ見えるか）
export const STAGES = {
  1: { name: '観測', when: '接近フェーズの最初の探知で、相手に見えます' },
  2: { name: '対面', when: '接触フェーズの始めに、相手に見えます' },
  3: { name: 'ネタばれ', when: 'ネタばれタイムまで、相手には見えません' },
};

export const DECIDE_PRESETS = ['長老が決める', '全員一致で決める', '多数決で決める', '代表がひとりで決める', 'くじや占いで決める'];

// 設定シートの項目。
//   ship … 宇宙船カードがあるチームだけ　home … 母星で迎えるチームだけ
export const SHEET_FIELDS = [
  { id: 'shipDesc', stage: 1, ship: true, max: 100, label: '宇宙船の形・大きさ・色',
    help: '相手が最初に観測する、宇宙船の見た目です。' },
  { id: 'alienDesc', stage: 2, max: 100, label: '異星人の見た目',
    help: '外見カードをもとに、体の形、大きさ、色などを書きます。' },
  { id: 'species', stage: 3, max: 20, single: true, label: '種族の名前',
    help: '自分たちの名前ではなく、種族（異星人）の名前をつけます。' },
  { id: 'purposeWhy', stage: 3, max: 200, label: '目的とその理由' },
  { id: 'values', stage: 3, max: 200, label: '大切にしていること' },
  { id: 'dislikes', stage: 3, max: 200, label: '苦手なこと・いやなこと' },
  { id: 'decide', stage: 3, max: 100, label: '物事の決め方', presets: DECIDE_PRESETS,
    help: 'このあとのチームの話し合いも、この決め方でやってみよう。' },
  { id: 'attitude', stage: 3, max: 200, label: '初めて会う相手への態度' },
  { id: 'planet', stage: 3, home: true, max: 200, label: '母星の様子',
    help: '相手の宇宙船がやってくる、自分たちの星のようすです。' },
  { id: 'notes', stage: 3, max: 400, label: 'カードから考えたこと（そのほか）' },
];

export const REVIEW_LABELS = {
  none: 'まだ見てもらっていない',
  waiting: '先生の確認待ち',
  ok: '確認ずみ',
  redo: '書き直し',
};

// ---- 文字 -------------------------------------------------------------------

export function textLength(s) {
  return Array.from(String(s || '')).length;
}

// 制御文字を除き、改行をそろえ、長さを切る。
export function cleanText(s, max, { single = false } = {}) {
  let v = typeof s === 'string' ? s : '';
  v = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029]/g, '');
  if (single) v = v.replace(/\n/g, ' ');
  return Array.from(v).slice(0, max).join('');
}

// ---- チームの設定 -------------------------------------------------------------

export function fieldsFor(setup) {
  return SHEET_FIELDS.filter((f) => (!f.ship || !!setup.deal.ship) && (!f.home || !!setup.home));
}

export function artKindsFor(setup) {
  return ART_KINDS.filter((k) => k !== 'ship' || !!setup.deal.ship);
}

export function rerollKindsFor(setup) {
  return REROLL_KINDS.filter((k) => k !== 'ship' || !!setup.deal.ship);
}

function newSetup(deal, home, now) {
  return {
    rev: now,
    deal,
    home,
    reroll: { used: false, request: null, denied: [] },
    sheet: null,
    art: { ship: { rev: 0, ok: false }, alien: { rev: 0, ok: false } },
    review: { status: 'none', note: '', req: null, at: 0 },
  };
}

export function bump(setup, now) {
  setup.rev = Math.max(now, setup.rev + 1);
}

function touch(room, now) {
  room.updatedAt = now;
}

export function bumpAll(room, now) {
  for (const team of Object.values(room.teams)) if (team.setup) bump(team.setup, now);
}

export function sheetValue(setup, id) {
  return (setup.sheet && typeof setup.sheet.fields[id] === 'string') ? setup.sheet.fields[id] : '';
}

// 段階1・2（相手に見せる絵と説明）が変えられないか。
// 設定フェーズが終わったあとと、ホストの確認待ち・確認ずみの間は変えられない。
export function locked12(room, setup) {
  return room.phase !== 'setting' || setup.review.status === 'waiting' || setup.review.status === 'ok';
}

// 段階1・2がそろっているか（先生に見てもらえるか）。
export function stage12Complete(setup) {
  const has = (id) => sheetValue(setup, id).trim() !== '';
  if (setup.deal.ship && !(has('shipDesc') && setup.art.ship.ok)) return false;
  return has('alienDesc') && setup.art.alien.ok;
}

// 進み具合（ホストの画面用）
export function progress(setup) {
  const stage3 = fieldsFor(setup).filter((f) => f.stage === 3);
  const filled = stage3.filter((f) => sheetValue(setup, f.id).trim() !== '').length;
  const has = (id) => sheetValue(setup, id).trim() !== '';
  return {
    picked: setup.deal.attributes.length > 0,
    stage1: setup.deal.ship ? has('shipDesc') && setup.art.ship.ok : null,
    stage2: has('alienDesc') && setup.art.alien.ok,
    stage3: { filled, total: stage3.length },
  };
}

// ---- ホストの操作 -------------------------------------------------------------

export function validSetting(s) {
  return !!s && !!SCENARIOS[s.scenario] && (s.home === 'A' || s.home === 'B') && !!ATTRIBUTE_MODES[s.mode];
}

// カードを配って、設定フェーズを始める。
export function startSetting(room, setting, rand = cryptoRandom, now = Date.now()) {
  if (room.phase !== 'lobby') return false;
  if (!validSetting(setting)) throw new Error('設定が正しくありません');
  room.setting = { scenario: setting.scenario, home: setting.home, mode: setting.mode };
  room.dealId = newId();
  for (let g = 1; g <= room.groups; g += 1) {
    const d = dealGroup(room.setting, rand);
    for (const t of ['A', 'B']) {
      const home = room.setting.scenario === 'visit' && room.setting.home === t;
      room.teams[`g${g}${t}`].setup = newSetup(d[t], home, now);
    }
  }
  room.phase = 'setting';
  touch(room, now);
  return true;
}

// まだだれも何も書いていないか（配り直してよいか）。
export function hasProgress(room) {
  const choose = room.setting && room.setting.mode === 'choose';
  return Object.values(room.teams).some((team) => {
    const s = team.setup;
    if (!s) return false;
    return !!s.sheet || s.art.ship.rev > 0 || s.art.alien.rev > 0 || s.reroll.used || !!s.reroll.request
      || (choose && s.deal.attributes.length > 0) || s.review.status !== 'none';
  });
}

// 配ったカードを消して、参加と練習に戻る（まだだれも何も書いていないときだけ）。
export function undoSetting(room, now = Date.now()) {
  if (room.phase !== 'setting' || hasProgress(room)) return false;
  for (const team of Object.values(room.teams)) delete team.setup;
  room.setting = null;
  room.dealId = null;
  room.phase = 'lobby';
  touch(room, now);
  return true;
}

export function endSetting(room, now = Date.now()) {
  if (room.phase !== 'setting') return false;
  room.phase = 'ready';
  for (const team of Object.values(room.teams)) {
    const s = team.setup;
    if (!s) continue;
    if (s.reroll.request) s.reroll.request = null; // 返事をしていない申し出は取り下げ
  }
  bumpAll(room, now);
  touch(room, now);
  return true;
}

export function reopenSetting(room, now = Date.now()) {
  if (room.phase !== 'ready') return false;
  room.phase = 'setting';
  bumpAll(room, now);
  touch(room, now);
  return true;
}

// まだ終わっていないこと（設定フェーズを終える前の確かめ）
export function unfinished(room) {
  const out = [];
  for (const [slot, team] of Object.entries(room.teams)) {
    const s = team.setup;
    if (!s) continue;
    const notes = [];
    if (s.deal.attributes.length === 0) notes.push('属性カードを選んでいない');
    if (s.review.status !== 'ok') notes.push(`段階1・2が「${REVIEW_LABELS[s.review.status]}」`);
    if (s.reroll.request) notes.push('引き直しの申し出に返事をしていない');
    if (notes.length) out.push({ slot, notes });
  }
  return out;
}

export function approveReroll(room, slot, rand = cryptoRandom, now = Date.now()) {
  const s = room.teams[slot]?.setup;
  if (!s || room.phase !== 'setting' || !s.reroll.request || s.reroll.used) return false;
  const { kind } = s.reroll.request;
  s.deal = redraw(s.deal, kind, { mode: room.setting.mode }, rand);
  s.reroll.used = true;
  s.reroll.request = null;
  // 相手に見せるもとになるカードが変わったら、もう一度見てもらう
  if ((kind === 'ship' || kind === 'appearance') && s.review.status !== 'none') {
    s.review = { status: 'none', note: '', req: s.review.req, at: now };
  }
  bump(s, now);
  touch(room, now);
  return true;
}

export function denyReroll(room, slot, now = Date.now()) {
  const s = room.teams[slot]?.setup;
  if (!s || !s.reroll.request) return false;
  s.reroll.denied = [...s.reroll.denied, s.reroll.request.req].slice(-REROLL_DENIED_KEEP);
  s.reroll.request = null;
  bump(s, now);
  touch(room, now);
  return true;
}

export function reviewOk(room, slot, now = Date.now()) {
  const s = room.teams[slot]?.setup;
  if (!s || room.phase !== 'setting' || !stage12Complete(s)) return false;
  s.review = { status: 'ok', note: '', req: s.review.req, at: now };
  bump(s, now);
  touch(room, now);
  return true;
}

export function reviewRedo(room, slot, note, now = Date.now()) {
  const s = room.teams[slot]?.setup;
  if (!s || room.phase !== 'setting' || s.review.status === 'none' || s.review.status === 'redo') return false;
  s.review = { status: 'redo', note: cleanText(note, REVIEW_NOTE_MAX).trim(), req: s.review.req, at: now };
  bump(s, now);
  touch(room, now);
  return true;
}

// ---- チーム端末から届いたもの（ホスト） ----------------------------------------
// 戻り値
//   changed … 記録を変えた（mine を送る）
//   stale   … 変えなかった（古い・済んでいる・今はできない）。チーム端末は mine を見て
//             送り直しをやめるので、mine を送り直す。
//   invalid … 担当でない端末や、形のおかしいもの。何もしない。

function ownerSetup(room, slot, device) {
  const team = room.teams[slot];
  if (!team || !team.setup || typeof device !== 'string' || team.device !== device) return null;
  return team.setup;
}

const isReq = (r) => typeof r === 'string' && r.length > 0 && r.length <= 32;
const isRev = (r) => Number.isFinite(r) && r > 0;

export function recordPick(room, slot, device, body, now = Date.now()) {
  const s = ownerSetup(room, slot, device);
  if (!s || !body) return 'invalid';
  if (room.phase === 'lobby' || s.deal.attributes.length > 0) return 'stale';
  if (checkAttributeChoice(s.deal.attributeOffer, body.attributes) !== null) return 'stale';
  s.deal = { ...s.deal, attributes: body.attributes.slice() };
  bump(s, now);
  touch(room, now);
  return 'changed';
}

export function recordReroll(room, slot, device, body, now = Date.now()) {
  const s = ownerSetup(room, slot, device);
  if (!s || !body || !isReq(body.req)) return 'invalid';
  if (room.phase !== 'setting' || s.reroll.used || !rerollKindsFor(s).includes(body.kind)) return 'stale';
  if (s.reroll.request?.req === body.req || s.reroll.denied.includes(body.req)) return 'stale';
  s.reroll.request = { kind: body.kind, req: body.req, at: now };
  bump(s, now);
  touch(room, now);
  return 'changed';
}

export function recordSheet(room, slot, device, body, now = Date.now()) {
  const s = ownerSetup(room, slot, device);
  if (!s || !body || !isRev(body.rev) || !body.fields || typeof body.fields !== 'object') return 'invalid';
  if (room.phase === 'lobby' || (s.sheet && body.rev <= s.sheet.rev)) return 'stale';
  const lock = locked12(room, s);
  const fields = {};
  for (const f of fieldsFor(s)) {
    fields[f.id] = (lock && f.stage < 3) ? sheetValue(s, f.id) : cleanText(body.fields[f.id], f.max, f);
  }
  s.sheet = { rev: body.rev, fields };
  bump(s, now);
  touch(room, now);
  return 'changed';
}

// 絵。changed のときは { result, data } の data を保存して送る。
export function recordArt(room, slot, device, body, now = Date.now()) {
  const s = ownerSetup(room, slot, device);
  if (!s || !body || !isRev(body.rev) || !ART_KINDS.includes(body.kind)) return { result: 'invalid' };
  if (!artKindsFor(s).includes(body.kind) || locked12(room, s)) return { result: 'stale' };
  if (body.rev <= s.art[body.kind].rev || !isValidDrawing(body.data)) return { result: 'stale' };
  s.art[body.kind] = { rev: body.rev, ok: !isEmptyDrawing(body.data) };
  bump(s, now);
  touch(room, now);
  return { result: 'changed', data: body.data };
}

// 「先生に見てもらう」。送った時点の設定シートと絵がホストに届いていることを確かめる。
export function recordSubmit(room, slot, device, body, now = Date.now()) {
  const s = ownerSetup(room, slot, device);
  if (!s || !body || !isReq(body.req)) return 'invalid';
  if (room.phase !== 'setting' || s.review.req === body.req) return 'stale';
  if (s.review.status !== 'none' && s.review.status !== 'redo') return 'stale';
  const revs = body.revs || {};
  if ((revs.sheet || 0) > (s.sheet ? s.sheet.rev : 0)) return 'stale'; // まだ届いていない分がある
  for (const k of ART_KINDS) if ((revs[k] || 0) > s.art[k].rev) return 'stale';
  if (!stage12Complete(s)) return 'stale';
  s.review = { status: 'waiting', note: '', req: body.req, at: now };
  bump(s, now);
  touch(room, now);
  return 'changed';
}

// 確認待ちを取り下げて、直す。
export function recordWithdraw(room, slot, device, body, now = Date.now()) {
  const s = ownerSetup(room, slot, device);
  if (!s || !body || !isReq(body.req)) return 'invalid';
  if (room.phase !== 'setting' || s.review.req === body.req || s.review.status !== 'waiting') return 'stale';
  s.review = { status: 'none', note: '', req: body.req, at: now };
  bump(s, now);
  touch(room, now);
  return 'changed';
}

// ---- チーム端末に送るもの -------------------------------------------------------

// 自分のチームの設定（宛先 mine、保持つき）。
export function privateState(room, slot, now = Date.now()) {
  const s = room.teams[slot]?.setup;
  if (!s) return null;
  return {
    kind: 'mine',
    at: now,
    rev: s.rev,
    slot,
    dealId: room.dealId,
    phase: room.phase,
    setting: room.setting,
    home: s.home,
    deal: s.deal,
    reroll: s.reroll,
    sheet: s.sheet,
    art: { ship: s.art.ship.rev, alien: s.art.alien.rev },
    review: s.review,
    locked12: locked12(room, s),
  };
}

// チーム端末が名乗ったときの「持っているもの」（have）から、送り直すものを決める。
//   have … { mine: rev, ship: rev, alien: rev }
export function missingFor(room, slot, have) {
  const s = room.teams[slot]?.setup;
  if (!s) return { mine: false, art: [] };
  const h = have && typeof have === 'object' ? have : {};
  return {
    mine: h.mine !== s.rev,
    art: artKindsFor(s).filter((k) => s.art[k].rev > 0 && (Number(h[k]) || 0) < s.art[k].rev),
  };
}

// ---- チーム端末の側 ---------------------------------------------------------------

// 新しい mine か（古いもの・同じもの・別の配布のものは使わない）。
export function isNewerMine(prev, next, dealId) {
  if (!next || next.kind !== 'mine' || !isRev(next.rev) || next.dealId !== dealId) return false;
  return !prev || prev.dealId !== dealId || next.rev > prev.rev;
}

// チーム端末が mine を見て、送り直しをやめてよいか。
export const outboxDone = {
  sheet: (m, body) => !!m.sheet && m.sheet.rev >= body.rev,
  art: (m, body) => m.locked12 || (m.art[body.kind] || 0) >= body.rev,
  pick: (m) => m.phase === 'lobby' || m.deal.attributes.length > 0,
  reroll: (m, body) => m.phase !== 'setting' || m.reroll.used || m.reroll.request?.req === body.req
    || m.reroll.denied.includes(body.req),
  submit: (m, body) => m.phase !== 'setting' || m.review.req === body.req || m.review.status === 'ok'
    || m.review.status === 'waiting',
  withdraw: (m, body) => m.phase !== 'setting' || m.review.req === body.req || m.review.status !== 'waiting',
};

export function homeLabel(setting) {
  if (!setting || setting.scenario !== 'visit') return '';
  return `チーム${setting.home}が母星で迎える側`;
}

export function settingLabel(setting) {
  if (!setting) return '';
  const sc = SCENARIOS[setting.scenario];
  const mode = ATTRIBUTE_MODES[setting.mode];
  const home = homeLabel(setting);
  return [sc ? sc.label : '', home, mode ? `属性カード：${mode.label}` : ''].filter(Boolean).join('　・　');
}
