// ネタばれタイムと記録（作る順番の5番目）。
//
// ネタばれタイムが始まると、グループごとの「記録」を両チームに見せる：
//   - 両チームの設定シート全部（段階1〜3）、カード、絵
//   - 全通信の時系列。通信ごとに、送った側の「伝えたかったこと」と、受け取った側の「受け取った意味」を並べる
//   - 予想メモと実際の返事、接触するかの選択、接触フェーズの記録
// 記録はホストが作り、グループの宛先（reveal、保持つき）に送る。絵は1枚ずつ（reveal/art/{番号}）。
// 印刷用の記録（ホストの print.html）も、同じ形の記録から作る。
//
// ここには通信を含まない決まりだけを置き、ホストとチーム端末の両方から使う。

import { fieldsFor, sheetValue, bumpAll, cleanText } from './setting.js';
import { slotId, REVEAL_ART_ID } from './protocol.js';
import { startTimer, otherTeam } from './approach.js';

const MIN = 60 * 1000;

export const DEFAULT_QUESTIONS = [
  '一番おどろいた食い違いは？',
  'どの通信で、わかりあえたと思った？',
  '相手の「伝えたかったこと」を知って、見方が変わったことは？',
  'もう一度やるなら、最初の通信をどう変える？',
];
export const QUESTIONS_MAX = 8;
export const QUESTION_LEN = 80;

export function questionsOf(room) {
  return Array.isArray(room.questions) && room.questions.length ? room.questions : DEFAULT_QUESTIONS;
}

// 話し合いの問い（1行に1つ）。空にすると、はじめの問いにもどる。
export function setQuestions(room, text, now = Date.now()) {
  const list = String(text || '').split(/\r?\n/)
    .map((q) => cleanText(q, QUESTION_LEN, { single: true }).trim())
    .filter(Boolean)
    .slice(0, QUESTIONS_MAX);
  room.questions = list.length ? list : null;
  if (room.phase === 'reveal') room.play.revealRev = Math.max(now, room.play.revealRev + 1);
  room.updatedAt = now;
  return true;
}

// ---- 進行（ホスト） ---------------------------------------------------------------

// 接触フェーズ（終わったあとも）から、ネタばれタイムを始める。
export function startReveal(room, now = Date.now()) {
  const p = room.play;
  if (room.phase !== 'contact' || !p) return false;
  p.stage = 'reveal';
  p.timer = startTimer(p.settings.revealMin * MIN, true, now);
  p.revealRev = now;
  room.phase = 'reveal';
  bumpAll(room, now);
  room.updatedAt = now;
  return true;
}

// ネタばれタイムをやめて、接触フェーズ（終わったところ）にもどす。
export function undoReveal(room, now = Date.now()) {
  const p = room.play;
  if (room.phase !== 'reveal' || !p) return false;
  room.phase = 'contact';
  p.stage = 'ended';
  p.timer = { running: false, endsAt: null, left: 0 };
  bumpAll(room, now);
  room.updatedAt = now;
  return true;
}

export function endReveal(room, now = Date.now()) {
  const p = room.play;
  if (room.phase !== 'reveal' || p.stage !== 'reveal') return false;
  p.stage = 'done';
  p.timer = { running: false, endsAt: null, left: 0 };
  p.revealRev = Math.max(now, p.revealRev + 1);
  bumpAll(room, now);
  room.updatedAt = now;
  return true;
}

// ---- 記録 -------------------------------------------------------------------------

function noteText(mp, key) {
  const n = mp && mp.notes[key];
  return n ? n.text : '';
}

function teamRecord(room, slot, { print }) {
  const team = room.teams[slot];
  const s = team.setup;
  const mp = team.play;
  const rec = {
    slot,
    t: slot.slice(-1),
    home: !!s.home,
    deal: { ship: s.deal.ship, appearance: s.deal.appearance, purpose: s.deal.purpose, attributes: [...s.deal.attributes] },
    fields: fieldsFor(s).map((f) => ({ id: f.id, label: f.label, stage: f.stage, value: sheetValue(s, f.id) })),
    choice: mp ? mp.choice.value : null,
    heard: noteText(mp, 'heard'),
    thought: noteText(mp, 'thought'),
  };
  if (print) rec.discuss = noteText(mp, 'discuss');
  return rec;
}

// 終わったステップの数（接近フェーズの途中で印刷するときは、そこまで）
function doneSteps(p) {
  return p.stage === 'turns' ? p.step : p.schedule.length;
}

// 時系列。entry.kind … notice（相手を見つけた）／send（送った・送らなかった・まだ気づいていなかった）
function timeline(room, g) {
  const p = room.play;
  const out = [];
  const slots = { A: slotId(g, 'A'), B: slotId(g, 'B') };
  for (const t of ['A', 'B']) {
    const mp = room.teams[slots[t]].play;
    const found = mp && mp.inbox.find((i) => i.type === 'ship' || i.type === 'planet');
    if (found) {
      out.push({ kind: 'notice', order: found.afterStep + 0.5, t, turn: found.turn, what: found.type });
    }
  }
  const upto = doneSteps(p);
  for (let s = 0; s < upto; s += 1) {
    const st = p.schedule[s];
    for (const t of st.actors) {
      const me = room.teams[slots[t]].play;
      const op = room.teams[slots[otherTeam(t)]].play;
      const snd = me.sends[s];
      const e = { kind: 'send', order: s, step: s, turn: st.turn, long: st.kind === 'long', t };
      if (!snd) {
        e.choice = 'unaware';
      } else if (snd.status === 'delivered') {
        e.choice = 'message';
        if (snd.words) e.words = snd.words;
        if (typeof snd.text === 'string') e.text = snd.text;
        e.art = snd.hasArt ? `msg-${t}-${s}` : null;
        e.intent = snd.intent || '';
        const item = op.inbox.find((i) => i.type === 'message' && i.step === s && i.from === slots[t]);
        e.mean = item ? noteText(op, `mean:${item.n}`) : '';
      } else {
        e.choice = 'none';
        e.intent = snd.confirmed ? (snd.intent || '') : '';
        e.decided = !!snd.confirmed; // 「何も送らない」と決めた（決めないまま時間切れではない）
      }
      if (!st.actors.includes(otherTeam(t))) e.guess = noteText(op, `guess:${s}`); // 相手を待つ間の予想
      out.push(e);
    }
  }
  out.sort((a, b) => a.order - b.order);
  return out.map(({ order, ...e }) => e);
}

// 記録に出てくる絵の番号（ホストが持っているかどうかは問わない）
export function artIdsOf(room, g) {
  const ids = [];
  for (const t of ['A', 'B']) {
    const s = room.teams[slotId(g, t)].setup;
    if (s.deal.ship && s.art.ship.rev > 0) ids.push(`ship-${t}`);
    if (s.art.alien.rev > 0) ids.push(`alien-${t}`);
  }
  const p = room.play;
  const upto = doneSteps(p);
  for (const t of ['A', 'B']) {
    const mp = room.teams[slotId(g, t)].play;
    for (let s = 0; s < upto; s += 1) {
      const snd = mp && mp.sends[s];
      if (snd && snd.status === 'delivered' && snd.hasArt) ids.push(`msg-${t}-${s}`);
    }
  }
  return ids;
}

// 絵の番号から、どの絵か
export function artRefOf(g, id) {
  if (!REVEAL_ART_ID.test(id)) return null;
  const [kind, t, step] = id.split('-');
  if (kind === 'msg') return { send: slotId(g, t), step: Number(step) };
  return { setting: slotId(g, t), kind };
}

// グループの記録。print … 印刷用（話し合いの記録もふくめる）
export function groupRecord(room, g, { print = false } = {}) {
  const p = room.play;
  if (!p || !p.schedule) return null;
  const A = slotId(g, 'A');
  const B = slotId(g, 'B');
  if (!room.teams[A] || !room.teams[A].setup || !room.teams[A].play || !room.teams[B].play) return null;
  return {
    g,
    setting: room.setting,
    settings: p.settings,
    contact: p.groups[g] ? p.groups[g].contact : null,
    teams: { A: teamRecord(room, A, { print }), B: teamRecord(room, B, { print }) },
    timeline: timeline(room, g),
    arts: artIdsOf(room, g),
  };
}

// グループの宛先 reveal に送るもの（保持つき）
export function revealPayload(room, g) {
  const p = room.play;
  const record = room.phase === 'reveal' ? groupRecord(room, g) : null;
  if (!record) return null;
  return {
    kind: 'reveal',
    g,
    dealId: room.dealId,
    playId: p.id,
    rev: p.revealRev,
    stage: p.stage,
    questions: questionsOf(room),
    meeting: (room.meetings && room.meetings[g]) || null,
    record,
  };
}

// 名乗りの「持っているもの」（{ rev, arts: [番号] }）から、送り直すものを決める。
export function missingReveal(room, g, have) {
  if (room.phase !== 'reveal' || !room.play) return { reveal: false, arts: [] };
  const h = have && typeof have === 'object' ? have : {};
  const got = new Set(Array.isArray(h.arts) ? h.arts.filter((x) => typeof x === 'string') : []);
  return {
    reveal: h.rev !== room.play.revealRev,
    arts: artIdsOf(room, g).filter((id) => !got.has(id)),
  };
}

// チーム端末の側：新しい記録か
export function isNewerReveal(prev, next, { dealId, playId, g }) {
  if (!next || next.kind !== 'reveal' || next.dealId !== dealId || next.playId !== playId || next.g !== g) return false;
  if (!Number.isFinite(next.rev) || !next.record || typeof next.record !== 'object') return false;
  return !prev || prev.playId !== playId || next.rev > prev.rev;
}

// チーム端末の側：届いた記録の形をそろえる（足りないもの・おかしなものは捨てる）。
// 表示は textContent で入れるので、ここでは形と長さだけを見る。
export function cleanReveal(b) {
  try {
    const s = (v, n) => (typeof v === 'string' ? Array.from(v).slice(0, n).join('') : '');
    const arr = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
    const int = (v) => (Number.isInteger(v) && v >= -1 && v < 1000 ? v : null);
    const team = (x, t) => ({
      slot: s(x.slot, 8),
      t,
      home: !!x.home,
      deal: {
        ship: s(x.deal.ship, 40) || null,
        appearance: s(x.deal.appearance, 40) || null,
        purpose: s(x.deal.purpose, 40) || null,
        attributes: arr(x.deal.attributes, 6).map((a) => s(a, 40)).filter(Boolean),
      },
      fields: arr(x.fields, 20).map((f) => ({
        id: s(f.id, 20), label: s(f.label, 40), stage: [1, 2, 3].includes(f.stage) ? f.stage : 3, value: s(f.value, 400),
      })),
      choice: x.choice === 'yes' || x.choice === 'no' ? x.choice : null,
      heard: s(x.heard, 600),
      thought: s(x.thought, 600),
    });
    const r = b.record;
    const timeline = arr(r.timeline, 200).map((e) => {
      const t = e.t === 'B' ? 'B' : 'A';
      if (e.kind === 'notice') return { kind: 'notice', t, turn: int(e.turn), what: e.what === 'planet' ? 'planet' : 'ship' };
      const out = {
        kind: 'send', t, step: int(e.step), turn: int(e.turn), long: !!e.long,
        choice: ['message', 'none', 'unaware'].includes(e.choice) ? e.choice : 'none',
        intent: s(e.intent, 200), decided: !!e.decided,
      };
      if (e.guess) out.guess = s(e.guess, 100);
      if (out.choice === 'message') {
        if (Array.isArray(e.words)) out.words = arr(e.words, 10).map((w) => s(w, 20));
        if (typeof e.text === 'string') out.text = s(e.text, 200);
        out.art = typeof e.art === 'string' && REVEAL_ART_ID.test(e.art) ? e.art : null;
        out.mean = s(e.mean, 100);
      }
      return out;
    });
    return {
      kind: 'reveal',
      g: b.g,
      dealId: b.dealId,
      playId: b.playId,
      rev: b.rev,
      stage: b.stage === 'done' ? 'done' : 'reveal',
      questions: arr(b.questions, QUESTIONS_MAX).map((q) => s(q, QUESTION_LEN)).filter(Boolean),
      meeting: s(b.meeting, 500) || null, // リンクにするときは cleanMeetingUrl で確かめる
      record: {
        g: b.g,
        setting: r.setting && typeof r.setting === 'object'
          ? { scenario: s(r.setting.scenario, 20), home: s(r.setting.home, 1), mode: s(r.setting.mode, 20) } : null,
        settings: r.settings && typeof r.settings === 'object' ? {
          pattern: s(r.settings.pattern, 20), rule: r.settings.rule === 'B' ? 'B' : 'A',
          maxChars: Number.isInteger(r.settings.maxChars) ? r.settings.maxChars : 20,
        } : {},
        contact: r.contact === true ? true : r.contact === false ? false : null,
        teams: { A: team(r.teams.A, 'A'), B: team(r.teams.B, 'B') },
        timeline,
        arts: arr(r.arts, 100).filter((id) => typeof id === 'string' && REVEAL_ART_ID.test(id)),
      },
    };
  } catch {
    return null;
  }
}
