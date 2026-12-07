// 接近フェーズと接触フェーズ（作る順番の4番目）。
//
// 接近フェーズ：1ターンは「探知 → 協議 → 発信」。全グループが同じ時間割で進む。
//   同時発見   … 第1〜（遠距離のターン数）ターンは両チームが同時に考えて送る（行き違い、次のターンの最初に届く）。
//                 そのあとは先手 → 後手の交互。
//   一方が先に発見 … 発見側 → 相手側の交互。相手側は、発見側の最初の発信か、
//                 「気づくターン」の自分の探知で気づく（それまでは何も見えない）。
// 送ったものはホストが受け取り、その番（ステップ）が終わると相手の受信箱（inbox）に配る。
// 決めていなかったチームは「何も送らない」になり、相手には「反応はなかった」と届く。
// 最終ターンのあと、両チームが「接触する／しない」を選ぶ。宇宙空間での遭遇では両方「する」で接触。
//
// 接触フェーズ：ホストが用意した Web 会議で、連絡員が交互に声で話す（カメラはオフ）。
// 始まると、相手の「異星人の姿」（段階2）が届き、会議のアドレスがそのグループの2チームにだけ出る。
//
// ここには通信を含まない決まりだけを置き、ホストとチーム端末の両方から使う。

import { PRESETS, validateMessage } from './rules.js';
import { isValidDrawing, isEmptyDrawing } from './drawing.js';
import { cleanText, sheetValue, bump, bumpAll, privateState } from './setting.js';
import { slotId } from './protocol.js';

const MIN = 60 * 1000;

export const PLAY_DEFAULTS = {
  pattern: 'simultaneous', // 'simultaneous' 同時発見 | 'oneSided' 一方が先に発見
  first: 'A', // 同時発見：近距離の先手　一方が先に発見：先に発見するチーム
  turns: 5,
  longTurns: 2, // 同時発見の遠距離のターン数（全ターンの半数以下）
  longMin: 10,
  shortMin: 5,
  noticeTurn: 3, // 一方が先に発見：発信がなくても、このターンの探知で気づく
  rule: 'A',
  maxChars: 20, // 制限B の1回の文字数
  contactMin: 60,
  talkMin: 3, // 接触フェーズで、話す前に協議する目安
  revealMin: 30,
};

export const TIME_PRESETS = {
  original: { label: '原案どおり（遠距離10分・近距離5分・接触60分・ネタばれ30分）', longMin: 10, shortMin: 5, contactMin: 60, revealMin: 30 },
  lesson45: { label: '45分授業版（遠距離8分・近距離4分・接触35分・ネタばれ25分）', longMin: 8, shortMin: 4, contactMin: 35, revealMin: 25 },
};

export const PATTERNS = {
  simultaneous: { label: '同時発見', firstLabel: '近距離で先に送るチーム' },
  oneSided: { label: '一方が先に発見', firstLabel: '先に発見するチーム' },
};

export const NOTE_MAX = { mean: 100, guess: 100, heard: 600, thought: 600, discuss: 1000 };
export const INTENT_MAX = 200;
export const MEETING_URL_MAX = 500;
export const STATE_TICK_MS = 5 * 1000; // ターン中に進行状態を送り直す間隔（残り時間を配る）
export const ITEM_TYPES = {
  ship: '探知：相手の宇宙船が見えた',
  planet: '探知：相手の星が見えた（宇宙船はない）',
  message: '相手からの通信',
  none: '反応はなかった',
  alien: '接触：相手の姿',
};

const other = (t) => (t === 'A' ? 'B' : 'A');
const clampInt = (v, lo, hi, d) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

// ---- 設定 -------------------------------------------------------------------

export function normalizePlaySettings(input = {}) {
  const s = { ...PLAY_DEFAULTS, ...input };
  const turns = clampInt(s.turns, 2, 8, PLAY_DEFAULTS.turns);
  const pattern = PATTERNS[s.pattern] ? s.pattern : PLAY_DEFAULTS.pattern;
  return {
    pattern,
    first: s.first === 'B' ? 'B' : 'A',
    turns,
    longTurns: pattern === 'simultaneous' ? clampInt(s.longTurns, 0, Math.floor(turns / 2), 2) : 0,
    longMin: clampInt(s.longMin, 1, 30, PLAY_DEFAULTS.longMin),
    shortMin: clampInt(s.shortMin, 1, 20, PLAY_DEFAULTS.shortMin),
    noticeTurn: clampInt(s.noticeTurn, 2, turns, Math.min(PLAY_DEFAULTS.noticeTurn, turns)),
    rule: s.rule === 'B' ? 'B' : 'A',
    maxChars: clampInt(s.maxChars, 5, 100, PLAY_DEFAULTS.maxChars),
    contactMin: clampInt(s.contactMin, 5, 120, PLAY_DEFAULTS.contactMin),
    talkMin: clampInt(s.talkMin, 1, 10, PLAY_DEFAULTS.talkMin),
    revealMin: clampInt(s.revealMin, 5, 90, PLAY_DEFAULTS.revealMin),
  };
}

// 通信文のルール（制限B は文字数をホストが決める）
export function ruleFor(settings) {
  return settings.rule === 'B' ? { ...PRESETS.B, maxChars: settings.maxChars } : PRESETS.A;
}

export function ruleText(rule) {
  if (rule.mode === 'words') {
    return `数字・ひらがな・カタカナ・「、」「。」が使えます。ことばは${rule.maxWords}こまで、1つのことばは${rule.maxWordLen}文字まで。`
      + `絵は${rule.maxImages}枚まで。`;
  }
  return `数字・＋－×÷＝・「、」「。」・指定の漢字150字が使えます。1回${rule.maxChars}文字まで。絵は${rule.maxImages}枚まで。`;
}

// 時間割（ステップの並び）。1ステップ＝決まったチームが考えて送る時間。
export function buildSchedule(settings) {
  const s = settings;
  const steps = [];
  for (let turn = 1; turn <= s.turns; turn += 1) {
    if (s.pattern === 'simultaneous' && turn <= s.longTurns) {
      steps.push({ turn, kind: 'long', actors: ['A', 'B'], ms: s.longMin * MIN });
    } else {
      steps.push({ turn, kind: 'short', actors: [s.first], ms: s.shortMin * MIN });
      steps.push({ turn, kind: 'short', actors: [other(s.first)], ms: s.shortMin * MIN });
    }
  }
  return steps;
}

export function totalMinutes(settings) {
  return buildSchedule(settings).reduce((n, st) => n + st.ms, 0) / MIN;
}

// Web 会議のアドレス。https のものだけ受け付ける。
export function cleanMeetingUrl(s) {
  const v = String(s || '').trim();
  if (!v || v.length > MEETING_URL_MAX) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname ? u.toString() : null;
  } catch {
    return null;
  }
}

// ---- タイマー ------------------------------------------------------------------

export function leftMs(timer, now = Date.now()) {
  if (!timer) return 0;
  return timer.running ? Math.max(0, timer.endsAt - now) : Math.max(0, timer.left);
}

export function startTimer(ms, running, now) {
  return running ? { running: true, endsAt: now + ms, left: ms } : { running: false, endsAt: null, left: ms };
}

export function pauseTimer(room, now = Date.now()) {
  const t = room.play && room.play.timer;
  if (!t || !t.running) return false;
  room.play.timer = { running: false, endsAt: null, left: leftMs(t, now) };
  room.updatedAt = now;
  return true;
}

export function resumeTimer(room, now = Date.now()) {
  const t = room.play && room.play.timer;
  if (!t || t.running) return false;
  room.play.timer = { running: true, endsAt: now + t.left, left: t.left };
  room.updatedAt = now;
  return true;
}

export function extendTimer(room, ms, now = Date.now()) {
  const t = room.play && room.play.timer;
  if (!t) return false;
  if (t.running) t.endsAt = Math.max(t.endsAt, now) + ms;
  else t.left += ms;
  room.updatedAt = now;
  return true;
}

export function timeUp(room, now = Date.now()) {
  const t = room.play && room.play.timer;
  return !!t && t.running && now >= t.endsAt;
}

// ---- 進行（ホスト） --------------------------------------------------------------

function newPlay(aware) {
  return { aware, sends: {}, inbox: [], notes: {}, choice: { value: null, rev: 0 } };
}

function groupSlots(room) {
  const out = [];
  for (let g = 1; g <= room.groups; g += 1) out.push({ g, A: slotId(g, 'A'), B: slotId(g, 'B') });
  return out;
}

function pushItem(room, slot, item, now) {
  const p = room.teams[slot].play;
  const n = p.inbox.length + 1;
  p.inbox.push({ n, at: now, ...item });
  return { slot, n };
}

// 相手の宇宙船（段階1）を見つけた
function revealShip(room, slot, opp, afterStep, turn, now) {
  const s = room.teams[opp].setup;
  if (!s || !s.deal.ship) return pushItem(room, slot, { type: 'planet', from: opp, afterStep, turn }, now);
  return pushItem(room, slot, {
    type: 'ship', from: opp, afterStep, turn, desc: sheetValue(s, 'shipDesc'), art: { setting: opp, kind: 'ship' },
  }, now);
}

// 相手の姿（段階2）が見えた
function revealAlien(room, slot, opp, afterStep, now) {
  const s = room.teams[opp].setup;
  return pushItem(room, slot, {
    type: 'alien', from: opp, afterStep, turn: null,
    desc: s ? sheetValue(s, 'alienDesc') : '', card: s ? s.deal.appearance : null, art: { setting: opp, kind: 'alien' },
  }, now);
}

// 接近フェーズを始める。新しく受信箱に入ったもの [{ slot, n }] を返す。
export function startApproach(room, input, now = Date.now()) {
  if (room.phase !== 'ready') return null;
  const settings = normalizePlaySettings(input);
  const schedule = buildSchedule(settings);
  room.play = {
    id: now, // 接近フェーズを始めるたびに変わる番号（やり直す前の受信箱をまぜない）
    settings,
    schedule,
    stage: 'turns',
    step: 0,
    timer: startTimer(schedule[0].ms, true, now),
    groups: {},
  };
  if (!room.meetings) room.meetings = {};
  const items = [];
  for (const { g, A, B } of groupSlots(room)) {
    room.play.groups[g] = { contact: null };
    for (const [me, t] of [[A, 'A'], [B, 'B']]) {
      const aware = settings.pattern === 'simultaneous' || settings.first === t;
      room.teams[me].play = newPlay(aware);
    }
    for (const [me, opp] of [[A, B], [B, A]]) {
      if (room.teams[me].play.aware) items.push(revealShip(room, me, opp, -1, 1, now));
    }
  }
  room.phase = 'approach';
  items.push(...beginStep(room, 0, true, now));
  bumpAll(room, now);
  room.updatedAt = now;
  return items;
}

// ステップの始まり：「気づくターン」になった、まだ気づいていないチームが相手の宇宙船を見つける。
function beginStep(room, idx, running, now) {
  const p = room.play;
  const st = p.schedule[idx];
  p.step = idx;
  p.timer = startTimer(st.ms, running, now);
  const items = [];
  for (const gs of groupSlots(room)) {
    for (const t of st.actors) {
      const me = gs[t];
      const mp = room.teams[me].play;
      if (!mp.aware && st.turn >= p.settings.noticeTurn) {
        mp.aware = true;
        items.push(revealShip(room, me, gs[other(t)], idx - 1, st.turn, now));
      }
    }
  }
  return items;
}

export function currentStep(room) {
  const p = room.play;
  return p && p.stage === 'turns' ? p.schedule[p.step] : null;
}

// いまのステップで、決めていないチーム（気づいていて、チーム端末があるのに）
export function undecided(room) {
  const st = currentStep(room);
  if (!st) return [];
  const out = [];
  for (const gs of groupSlots(room)) {
    for (const t of st.actors) {
      const team = room.teams[gs[t]];
      const s = team.play.sends[room.play.step];
      if (team.play.aware && team.device && !(s && s.confirmed)) out.push(gs[t]);
    }
  }
  return out;
}

// ステップを終えて配り、次のステップへ進む（最後なら「接触するか選ぶ」へ）。
// 新しく受信箱に入ったもの [{ slot, n }] を返す。
export function advance(room, now = Date.now(), { running = true } = {}) {
  const p = room.play;
  const st = currentStep(room);
  if (room.phase !== 'approach' || !st) return null;
  const idx = p.step;
  const items = [];
  for (const gs of groupSlots(room)) {
    for (const t of st.actors) {
      const me = gs[t];
      const opp = gs[other(t)];
      const mp = room.teams[me].play;
      const op = room.teams[opp].play;
      const s = mp.sends[idx];
      if (mp.aware && s && s.confirmed && s.choice === 'message') {
        s.status = 'delivered';
        if (!op.aware) { // 最初の発信で気づく
          op.aware = true;
          items.push(revealShip(room, opp, me, idx, st.turn, now));
        }
        const msg = { type: 'message', from: me, afterStep: idx, turn: st.turn, step: idx };
        if (s.words) msg.words = s.words;
        if (typeof s.text === 'string') msg.text = s.text;
        if (s.hasArt) msg.art = { send: me, step: idx };
        items.push(pushItem(room, opp, msg, now));
      } else {
        // 「何も送らない」と決めたときも、決めていなかったときも、相手には「反応はなかった」
        if (mp.aware) mp.sends[idx] = { ...(s || { rev: 0 }), confirmed: !!(s && s.confirmed), status: 'none' };
        if (op.aware) items.push(pushItem(room, opp, { type: 'none', from: me, afterStep: idx, turn: st.turn }, now));
      }
    }
  }
  if (idx + 1 < p.schedule.length) {
    items.push(...beginStep(room, idx + 1, running, now));
  } else {
    p.stage = 'decide';
    p.timer = { running: false, endsAt: null, left: 0 };
  }
  bumpAll(room, now);
  room.updatedAt = now;
  return items;
}

// 接触フェーズを始める。新しく受信箱に入ったもの [{ slot, n }] を返す。
export function startContact(room, now = Date.now()) {
  const p = room.play;
  if (room.phase !== 'approach' || !p || p.stage !== 'decide') return null;
  const needAgree = room.setting && room.setting.scenario === 'space';
  const items = [];
  for (const { g, A, B } of groupSlots(room)) {
    const yes = (slot) => room.teams[slot].play.choice.value === 'yes';
    const contact = !needAgree || (yes(A) && yes(B));
    p.groups[g] = { contact };
    if (contact) {
      items.push(revealAlien(room, A, B, p.schedule.length, now));
      items.push(revealAlien(room, B, A, p.schedule.length, now));
    }
  }
  room.phase = 'contact';
  p.stage = 'contact';
  p.timer = startTimer(p.settings.contactMin * MIN, true, now);
  bumpAll(room, now);
  room.updatedAt = now;
  return items;
}

// 接近フェーズをやめて、始める前（設定フェーズの後）にもどす。
// 消す受信箱 [{ slot, count }] を返す。
export function undoApproach(room, now = Date.now()) {
  if (room.phase !== 'approach' && room.phase !== 'contact') return null;
  const cleared = [];
  for (const [slot, team] of Object.entries(room.teams)) {
    if (team.play) cleared.push({ slot, count: team.play.inbox.length });
    delete team.play;
  }
  room.play = null;
  room.phase = 'ready';
  bumpAll(room, now);
  room.updatedAt = now;
  return cleared;
}

export function endContact(room, now = Date.now()) {
  const p = room.play;
  if (room.phase !== 'contact' || p.stage !== 'contact') return false;
  p.stage = 'ended';
  p.timer = { running: false, endsAt: null, left: 0 };
  bumpAll(room, now);
  room.updatedAt = now;
  return true;
}

// Web 会議のアドレス（グループごと）。空にすると消す。
export function setMeeting(room, g, url, now = Date.now()) {
  if (!Number.isInteger(g) || g < 1 || g > room.groups) return false;
  if (!room.meetings) room.meetings = {};
  const clean = url ? cleanMeetingUrl(url) : null;
  if (url && !clean) return false;
  if (room.meetings[g] === (clean || undefined)) return true;
  if (clean) room.meetings[g] = clean;
  else delete room.meetings[g];
  if (room.phase === 'contact') bumpAll(room, now);
  if (room.phase === 'reveal') room.play.revealRev = Math.max(now, room.play.revealRev + 1); // ネタばれの記録に会議のアドレスがのる
  room.updatedAt = now;
  return true;
}

// ホストが「書き直してもらう」（ステップの途中、配る前だけ）
export function returnSend(room, slot, note, now = Date.now()) {
  const st = currentStep(room);
  const mp = room.teams[slot] && room.teams[slot].play;
  if (!st || !mp) return false;
  const s = mp.sends[room.play.step];
  if (!s || !s.confirmed) return false;
  s.confirmed = false;
  s.status = 'returned';
  s.note = cleanText(note, 100).trim() || '書き直してください';
  bump(room.teams[slot].setup, now);
  room.updatedAt = now;
  return true;
}

// ---- チーム端末から届いたもの（ホスト） --------------------------------------
// 戻り値は setting.js と同じ：changed / stale / invalid。send は { result, art } を返す。

function ownerPlay(room, slot, device) {
  const team = room.teams[slot];
  if (!team || !team.play || typeof device !== 'string' || team.device !== device) return null;
  return team;
}

const isRev = (r) => Number.isFinite(r) && r > 0;

// 通信文を決めた（confirmed）／取り消した。
//   body … { step, rev, confirmed, choice: 'message' | 'none', words?, text?, art?, intent }
export function recordSend(room, slot, device, body, now = Date.now()) {
  const team = ownerPlay(room, slot, device);
  if (!team || !body || !isRev(body.rev)) return { result: 'invalid' };
  const p = room.play;
  const st = currentStep(room);
  const t = slot.slice(-1);
  if (!st || body.step !== p.step || !st.actors.includes(t) || !team.play.aware) return { result: 'stale' };
  const prev = team.play.sends[p.step];
  if (prev && body.rev <= prev.rev) return { result: 'stale' };
  if (!body.confirmed) {
    team.play.sends[p.step] = { rev: body.rev, confirmed: false, status: 'draft' };
  } else if (body.choice === 'none') {
    team.play.sends[p.step] = {
      rev: body.rev, confirmed: true, choice: 'none', status: 'confirmed', intent: cleanText(body.intent, INTENT_MAX),
    };
  } else {
    const rule = ruleFor(p.settings);
    const hasArt = body.art != null;
    const artOk = !hasArt || (isValidDrawing(body.art) && !isEmptyDrawing(body.art));
    const draft = rule.mode === 'words'
      ? { words: Array.isArray(body.words) ? body.words.slice(0, 20).map((w) => String(w).slice(0, 40)) : [] }
      : { text: String(body.text || '').slice(0, 200) };
    const check = validateMessage(rule, { ...draft, images: hasArt ? 1 : 0 });
    if (!check.ok || !artOk) {
      team.play.sends[p.step] = {
        rev: body.rev, confirmed: false, status: 'rejected',
        note: artOk ? check.errors[0].message : '絵が正しくありません',
      };
    } else {
      team.play.sends[p.step] = {
        rev: body.rev, confirmed: true, choice: 'message', status: 'confirmed',
        ...check.normalized, hasArt, intent: cleanText(body.intent, INTENT_MAX),
      };
      bump(team.setup, now);
      room.updatedAt = now;
      return { result: 'changed', art: hasArt ? body.art : null };
    }
  }
  bump(team.setup, now);
  room.updatedAt = now;
  return { result: 'changed', art: null };
}

// チーム内だけのメモ
//   mean:{n}   … 受け取った通信 n の「どういう意味だと思う？」
//   guess:{step} … 待っている間の「相手はどう返してくると思う？」
//   heard / thought … 接触フェーズの記録（相手が言ったこと／そこから考えたこと）
//   discuss … ネタばれタイムの話し合いの記録（ネタばれタイムの間だけ書ける。ほかのメモはそのとき確定）
export function noteMax(key) {
  const m = /^(mean|guess):(\d{1,3})$/.exec(key);
  if (m) return NOTE_MAX[m[1]];
  return ['heard', 'thought', 'discuss'].includes(key) ? NOTE_MAX[key] : 0;
}

// いま書けるメモか
export function noteOpen(phase, key) {
  if (phase === 'reveal') return key === 'discuss';
  return (phase === 'approach' || phase === 'contact') && key !== 'discuss';
}

export function recordNote(room, slot, device, body, now = Date.now()) {
  const team = ownerPlay(room, slot, device);
  if (!team || !body || !isRev(body.rev) || typeof body.key !== 'string') return 'invalid';
  const max = noteMax(body.key);
  if (!max) return 'invalid';
  if (!noteOpen(room.phase, body.key)) return 'stale';
  const prev = team.play.notes[body.key];
  if (prev && body.rev <= prev.rev) return 'stale';
  team.play.notes[body.key] = { rev: body.rev, text: cleanText(body.text, max) };
  bump(team.setup, now);
  room.updatedAt = now;
  return 'changed';
}

// 「接触する／しない」
export function recordChoice(room, slot, device, body, now = Date.now()) {
  const team = ownerPlay(room, slot, device);
  if (!team || !body || !isRev(body.rev)) return 'invalid';
  if (room.phase !== 'approach' || room.play.stage !== 'decide') return 'stale';
  if (body.rev <= team.play.choice.rev) return 'stale';
  const value = body.value === 'yes' || body.value === 'no' ? body.value : null;
  team.play.choice = { value, rev: body.rev };
  bump(team.setup, now);
  room.updatedAt = now;
  return 'changed';
}

// ---- 送るもの -------------------------------------------------------------------

// 全員に送る進行状態の、接近・接触フェーズの部分
export function publicPlay(room, now = Date.now()) {
  const p = room.play;
  if (!p || !p.schedule) return null;
  const st = currentStep(room);
  return {
    stage: p.stage,
    step: p.step,
    steps: p.schedule.length,
    turn: st ? st.turn : null,
    kind: st ? st.kind : null,
    actors: st ? st.actors : [],
    left: leftMs(p.timer, now),
    running: !!p.timer && p.timer.running,
    settings: p.settings,
    revealRev: p.revealRev || 0, // ネタばれタイムの記録の版（チーム端末が、持っている記録が古いかを知る）
  };
}

// チームの mine に入れる、接近・接触フェーズの部分
export function privatePlay(room, slot) {
  const p = room.play;
  const team = room.teams[slot];
  if (!p || !p.schedule || !team || !team.play) return null;
  const g = Number(slot.slice(1, -1));
  const gs = p.groups[g] || { contact: null };
  const opp = slotId(g, other(slot.slice(-1)));
  const sends = {};
  for (const [step, s] of Object.entries(team.play.sends)) {
    sends[step] = { ...s };
  }
  return {
    id: p.id,
    stage: p.stage,
    step: p.step,
    aware: team.play.aware,
    sends,
    inboxCount: team.play.inbox.length,
    notes: team.play.notes,
    choice: team.play.choice,
    oppChoice: room.phase === 'contact' ? room.teams[opp].play.choice.value : null, // 接触フェーズになったら相手の選択もわかる
    contact: gs.contact,
    meeting: room.phase === 'contact' && gs.contact && room.meetings ? (room.meetings[g] || null) : null,
  };
}

// mine（設定フェーズの中身に、接近・接触フェーズの中身を足したもの）
export function minePayload(room, slot, now = Date.now()) {
  const m = privateState(room, slot, now);
  if (m) m.play = privatePlay(room, slot);
  return m;
}

// 受信箱の1通（宛先 inbox/{n}、保持つき）。絵は artOf(ref) で取り出す。
export function inboxPayload(room, slot, n, artOf) {
  const team = room.teams[slot];
  const item = team && team.play && team.play.inbox[n - 1];
  if (!item) return null;
  const { art, ...rest } = item;
  const data = art ? artOf(art) : null;
  return {
    kind: 'inbox', slot, dealId: room.dealId, playId: room.play.id, ...rest, art: isValidDrawing(data) ? data : null,
  };
}

// 名乗りの「持っている受信箱の数」から、送り直すものを決める（多すぎるときは古いほうから）。
export function missingInbox(room, slot, have, limit = 20) {
  const team = room.teams[slot];
  if (!team || !team.play) return [];
  const got = Number.isInteger(have) && have >= 0 ? have : 0;
  const out = [];
  for (let n = got + 1; n <= team.play.inbox.length && out.length < limit; n += 1) out.push(n);
  return out;
}

// チーム端末が mine を見て、送り直しをやめてよいか（setting.js の outboxDone に足す）。
//   送ったときの接近フェーズの番号（playId）が変わっていたら、もう送らない。
export const playOutboxDone = {
  send: (m, body) => !m.play || m.play.id !== body.playId || m.play.stage !== 'turns' || m.play.step !== body.step
    || (!!m.play.sends[body.step] && m.play.sends[body.step].rev >= body.rev),
  note: (m, body) => !m.play || m.play.id !== body.playId || !noteOpen(m.phase, body.key)
    || (!!m.play.notes[body.key] && m.play.notes[body.key].rev >= body.rev),
  choice: (m, body) => !m.play || m.play.id !== body.playId || m.play.stage !== 'decide' || m.play.choice.rev >= body.rev,
};

// 接触の結果のことば
export function contactLabel(room, g) {
  const p = room.play;
  const c = p && p.groups[g] ? p.groups[g].contact : null;
  if (c === true) return '接触';
  if (c === false) return 'すれ違い';
  return '';
}

export { other as otherTeam };
