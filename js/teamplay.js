// チーム端末の「接近フェーズ」と「接触フェーズ」の画面（作る順番の4番目）。
// ネタばれタイムの画面は js/teamreveal.js（ここの renderPlay から ctx.renderReveal で呼ぶ）。
//
// 受け取るもの
//   - 進行状態（state.play）：いまのターン、だれの番か、残り時間
//   - mine.play：自分のチームの送ったもの・メモ・選択（ホストが持つ正本）
//   - 受信箱（inbox/{n}）：相手から届いたもの、探知したもの。1通ずつ保持つきで届く
// 送るもの（team.js の outbox で、mine に載るまで送り直す）
//   - send   … 通信文を決めた／取り消した
//   - note   … チーム内だけのメモ（意味の予想、返事の予想、接触の記録）
//   - choice … 接触する／しない
// 書いたものは、まずこの端末に保存する（draft:{参加番号}:{チーム}:play）。

import { el, $, show } from '../shared/ui.js';
import { PHASE_LABELS, SHEET_SAVE_MS, textLength, cleanText, settingLabel } from '../shared/setting.js';
import { ruleFor, ruleText, ITEM_TYPES, noteMax, noteOpen, INTENT_MAX, PATTERNS, cleanMeetingUrl } from '../shared/approach.js';
import { validateMessage, CHARSETS, KANJI_150 } from '../shared/rules.js';
import { isValidDrawing, isEmptyDrawing } from '../shared/drawing.js';
import { artThumb, cardName } from '../shared/cardview.js';
import { slotLabel } from '../shared/lobby.js';
import { openPad } from './drawpad.js';

const WORD_INPUT_MAX = 12; // 1つのことばの入力欄に入る文字数（ルールより少し多く。超えたら赤で知らせる）
const TEXT_INPUT_MAX = 120;
const MAX_INBOX = 300;
const ASK_INBOX_MS = 3000;

let ctx = null; // team.js からもらう { app, store, queue, pending, isOwner, sendHelloSoon, refresh, renderReveal }

const P = {
  inbox: new Map(), // n → 届いたもの
  local: null, // この端末の下書き { playId, sends: { [step]: draft }, notes: { key: { rev, text, dirty } }, choice: { value, rev } }
  noteTimers: new Map(),
  clock: null, // { left, running, at, stage, step, playId }
  built: {}, // 作った入力欄の組み合わせ（作り直すと入力中の文字やカーソルが消えるので、変わったときだけ作る）
  tl: new Map(), // 通信の記録 key → { node, sig }
  beeped: new Set(),
  lastAsk: 0,
  talk: null, // 接触フェーズの協議タイマー { endsAt }
};

export function playInit(c) {
  ctx = c;
  addEventListener('pointerdown', unlockAudio, { once: true });
  addEventListener('keydown', unlockAudio, { once: true });
}

const app = () => ctx.app;
const isTeam = () => app().me.role === 'team';
const canWrite = () => isTeam() && ctx.isOwner();

// ---- 下書き --------------------------------------------------------------------

function localKey() {
  return `draft:${app().code}:${app().me.slot}:play`;
}

function savePlayLocal() {
  if (!isTeam() || !P.local) return;
  ctx.store.set(localKey(), { ...P.local, at: Date.now() });
}

function cleanDraft(d) {
  if (!d || typeof d !== 'object' || !Number.isFinite(d.rev)) return null;
  return {
    rev: d.rev,
    confirmed: !!d.confirmed,
    choice: d.choice === 'none' ? 'none' : 'message',
    words: Array.isArray(d.words) ? d.words.slice(0, 5).map((w) => String(w).slice(0, WORD_INPUT_MAX)) : [],
    text: typeof d.text === 'string' ? d.text.slice(0, TEXT_INPUT_MAX) : '',
    art: isValidDrawing(d.art) ? d.art : null,
    intent: typeof d.intent === 'string' ? d.intent.slice(0, INTENT_MAX) : '',
  };
}

export function playLoad() {
  P.local = null;
  const d = ctx.store.get(localKey());
  if (!d || !Number.isFinite(d.playId) || !d.sends || !d.notes || typeof d.sends !== 'object') return;
  const sends = {};
  for (const [k, v] of Object.entries(d.sends)) {
    const c = cleanDraft(v);
    if (c && /^\d{1,3}$/.test(k)) sends[k] = c;
  }
  const notes = {};
  for (const [k, v] of Object.entries(d.notes)) {
    if (noteMax(k) && v && Number.isFinite(v.rev) && typeof v.text === 'string') notes[k] = { rev: v.rev, text: v.text, dirty: !!v.dirty };
  }
  const ch = d.choice && Number.isFinite(d.choice.rev) ? d.choice : { value: null, rev: 0 };
  P.local = { playId: d.playId, sends, notes, choice: { value: ch.value === 'yes' || ch.value === 'no' ? ch.value : null, rev: ch.rev } };
}

export function playReset() {
  for (const t of P.noteTimers.values()) clearTimeout(t);
  P.noteTimers.clear();
  P.inbox = new Map();
  P.local = null;
  P.built = {};
  P.tl = new Map();
  P.talk = null;
  const tl = $('timeline');
  if (tl) tl.replaceChildren();
  for (const id of ['compose', 'decided', 'waiting', 'decide', 'contact']) { const b = $(id); if (b) b.replaceChildren(); }
}

// ---- 受信箱 ----------------------------------------------------------------------

function cleanItem(b) {
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const int = (v) => (Number.isInteger(v) ? v : null);
  return {
    n: b.n,
    playId: b.playId,
    at: Number.isFinite(b.at) ? b.at : 0,
    type: b.type,
    from: str(b.from, 8),
    afterStep: int(b.afterStep) ?? -1,
    turn: int(b.turn),
    step: int(b.step),
    words: Array.isArray(b.words) ? b.words.slice(0, 10).map((w) => str(w, 20)) : null,
    text: typeof b.text === 'string' ? str(b.text, 200) : null,
    desc: str(b.desc, 200),
    card: str(b.card, 40),
    art: isValidDrawing(b.art) ? b.art : null,
  };
}

export function onInbox(n, body) {
  const st = app().state;
  if (!n || !body || body.kind !== 'inbox' || body.slot !== app().me.slot || body.n !== n) return;
  if (!Number.isFinite(body.playId) || !Object.hasOwn(ITEM_TYPES, body.type) || n > MAX_INBOX) return;
  if (st && body.dealId !== st.dealId) return;
  const m = app().mine;
  if (m && m.play && body.playId !== m.play.id) return; // やり直す前のもの
  const prev = P.inbox.get(n);
  if (prev && prev.playId === body.playId && prev.at === body.at) return;
  P.inbox.set(n, cleanItem(body));
}

export function onInboxEmpty(n) {
  if (n) P.inbox.delete(n);
}

// 持っている受信箱の数（1通目から続いている分）。名乗りにつけると、ホストが足りない分を送り直す。
export function haveInbox() {
  const m = app().mine;
  const id = m && m.play ? m.play.id : null;
  let n = 0;
  while (P.inbox.has(n + 1) && (id == null || P.inbox.get(n + 1).playId === id)) n += 1;
  return n;
}

// ---- mine が届いたとき：下書きと合わせる ----------------------------------------

function sendBody(step, d) {
  const m = app().mine;
  const body = {
    device: app().device, playId: m.play.id, step, rev: d.rev, confirmed: d.confirmed, choice: d.choice, intent: d.intent,
  };
  if (d.confirmed && d.choice === 'message') {
    const rule = ruleFor(ctx.app.state.play ? ctx.app.state.play.settings : {});
    if (rule.mode === 'words') body.words = d.words;
    else body.text = d.text;
    if (d.art && !isEmptyDrawing(d.art)) body.art = d.art;
  }
  return body;
}

function fromHost(hs) {
  return cleanDraft({
    rev: hs.rev, confirmed: hs.confirmed, choice: hs.choice, words: hs.words || [], text: hs.text || '', intent: hs.intent || '',
  });
}

export function playReconcile() {
  const m = app().mine;
  const p = m && m.play;
  if (!p) return;
  for (const [n, it] of P.inbox) if (it.playId !== p.id) P.inbox.delete(n);
  if (haveInbox() < p.inboxCount && Date.now() - P.lastAsk > ASK_INBOX_MS) {
    P.lastAsk = Date.now();
    ctx.sendHelloSoon(800); // 足りない受信箱をホストに頼む
  }
  if (!isTeam()) return;
  if (!P.local || P.local.playId !== p.id) {
    P.local = { playId: p.id, sends: {}, notes: {}, choice: { value: null, rev: 0 } };
    P.built = {};
  }
  const L = P.local;
  if (p.stage === 'turns') {
    const step = p.step;
    const hs = p.sends[step];
    const ls = L.sends[step];
    const hr = hs ? hs.rev : 0;
    if (ls && ls.rev > hr) {
      ctx.queue(`send:${step}`, 'send', sendBody(step, ls));
    } else if (hs && (!ls || hr > ls.rev)) {
      L.sends[step] = { ...fromHost(hs), art: ls ? ls.art : null }; // 別の端末で決めたもの
    } else if (ls && hs && hr === ls.rev && ls.confirmed && !hs.confirmed) {
      ls.confirmed = false; // 先生が書き直しを頼んだ／ルールに合わなかった
    }
  }
  for (const [key, hn] of Object.entries(p.notes || {})) {
    const ln = L.notes[key];
    if (!ln || (!ln.dirty && hn.rev > ln.rev)) L.notes[key] = { rev: hn.rev, text: hn.text, dirty: false };
  }
  for (const [key, ln] of Object.entries(L.notes)) {
    const hn = p.notes ? p.notes[key] : null;
    if (!ln.dirty && ln.rev > (hn ? hn.rev : 0)) {
      ctx.queue(`note:${key}`, 'note', { device: app().device, playId: p.id, key, rev: ln.rev, text: ln.text });
    }
  }
  if (p.stage === 'decide') {
    if (L.choice.rev > p.choice.rev) ctx.queue('choice', 'choice', { device: app().device, playId: p.id, ...L.choice });
    else if (p.choice.rev > L.choice.rev) L.choice = { ...p.choice };
  } else if (p.choice.rev > L.choice.rev) {
    L.choice = { ...p.choice };
  }
  savePlayLocal();
}

// ---- 時計 -------------------------------------------------------------------------

export function onPlayState(st) {
  const p = st && st.play;
  P.clock = p ? { left: p.left, running: p.running, at: Date.now(), stage: p.stage, step: p.step } : null;
}

function clockLeft() {
  const c = P.clock;
  if (!c) return 0;
  return c.running ? Math.max(0, c.left - (Date.now() - c.at)) : c.left;
}

function fmtLeft(ms) {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

let audio = null;
function unlockAudio() {
  try {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!audio && AC) audio = new AC();
    if (audio && audio.state === 'suspended') audio.resume();
  } catch { /* 音が出せなくても続ける */ }
}

function beep(times = 1) {
  if (!audio || audio.state !== 'running') return;
  const t0 = audio.currentTime;
  for (let i = 0; i < times; i += 1) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    const t = t0 + i * 0.35;
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.2, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.3);
  }
}

// 1秒ごと：時計の表示と、残り1分・時間切れの音
export function tickPlay() {
  if ($('screen-play').hidden || !P.clock) return;
  renderClock();
  const st = app().state;
  const m = app().mine;
  if (!st || !st.play || !m || !m.play) return;
  const left = clockLeft();
  const mineTurn = st.play.stage === 'turns' && st.play.actors.includes(myTeam()) && m.play.aware;
  const watch = mineTurn || st.play.stage === 'contact' || st.play.stage === 'reveal';
  if (watch && P.clock.running) {
    const key = `${m.play.id}|${st.play.stage}|${st.play.step}`;
    if (left <= 60 * 1000 && left > 50 * 1000 && !P.beeped.has(`${key}|60`)) { P.beeped.add(`${key}|60`); beep(1); }
    if (left === 0 && !P.beeped.has(`${key}|0`)) { P.beeped.add(`${key}|0`); beep(3); }
  }
  if (P.talk) renderTalk();
}

function renderClock() {
  const box = $('play-timer');
  const st = app().state;
  if (!st || !st.play || ['decide', 'ended', 'done'].includes(st.play.stage)) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const left = clockLeft();
  const label = { contact: '接触フェーズ', reveal: 'ネタばれタイム' }[st.play.stage] || 'このステップ';
  box.textContent = `${label}　残り ${fmtLeft(left)}${P.clock.running ? '' : '（止まっています）'}`;
  box.classList.toggle('low', left <= 60 * 1000);
}

// ---- 画面 -------------------------------------------------------------------------

function myTeam() {
  return app().me.slot.slice(-1);
}

function rule() {
  const st = app().state;
  return ruleFor(st && st.play ? st.play.settings : {});
}

export function renderPlay(status) {
  const st = app().state;
  const m = app().mine;
  const viewer = status === 'viewer';
  $('play-title').textContent = slotLabel(app().me.slot);
  const s = st.play && st.play.settings;
  $('play-sub').textContent = [
    viewer ? '見るだけ（閲覧端末）' : 'チーム端末',
    PHASE_LABELS[st.phase],
    settingLabel(st.setting),
    s ? PATTERNS[s.pattern].label : '',
    s ? (s.rule === 'B' ? '制限B' : '制限A') : '',
  ].filter(Boolean).join('　・　');
  $('play-leave').textContent = viewer ? '見るのをやめる' : '参加をやめる';
  const ready = !!(m && m.play && st.play && m.play.id != null);
  const reveal = ready && (st.play.stage === 'reveal' || st.play.stage === 'done');
  show('play-wait', !ready);
  show('play-body', ready && !reveal);
  show('reveal-body', reveal);
  $('play-sheet').hidden = reveal; // ネタばれタイムでは、自分たちの設定も記録の中にある
  if (!ready) return;
  renderClock();
  renderTurn(st, m);
  if (reveal) {
    $('play-notice').hidden = true;
    ctx.renderReveal(st, m, viewer);
    return;
  }
  renderMain(st, m, viewer);
  renderTimeline(m, viewer);
}

function renderTurn(st, m) {
  const p = st.play;
  const box = $('play-turn');
  const mine = p.actors.includes(myTeam());
  let text = '';
  if (p.stage === 'turns') {
    const head = `第${p.turn}ターン（${p.kind === 'long' ? '遠距離' : '近距離'}）`;
    if (!m.play.aware) text = `${head}　まだ何も探知していません`;
    else if (p.actors.length > 1) text = `${head}　両チームが同時に考えて送ります`;
    else text = mine ? `${head}　あなたたちの番です` : `${head}　相手の番です`;
  } else if (p.stage === 'decide') {
    text = '最終ターンが終わりました。相手と接触するかを選びましょう';
  } else if (p.stage === 'contact') {
    text = m.play.contact ? '接触フェーズ：Web会議で、相手と声で話します' : '接触フェーズ';
  } else if (p.stage === 'ended') {
    text = '接触フェーズが終わりました。先生の指示を待ちましょう';
  } else if (p.stage === 'reveal') {
    text = 'ネタばれタイム：おたがいの記録を見くらべて、話し合います';
  } else if (p.stage === 'done') {
    text = 'ネタばれタイムが終わりました';
  }
  box.textContent = text;
  box.classList.toggle('mine', p.stage === 'turns' && mine && m.play.aware);
}

function renderMain(st, m, viewer) {
  const p = st.play;
  const mp = m.play;
  // 進行状態（state）は mine より少し先に届く。そろうまでは「受け取っています」にする
  // （ボタンを押しても受け付けられない、すれ違ったように見える、を防ぐ）。
  const synced = mp.stage === p.stage && (p.stage !== 'turns' || mp.step === p.step);
  const mineTurn = synced && p.stage === 'turns' && p.actors.includes(myTeam()) && mp.aware;
  const view = {
    compose: false, decided: false, waiting: false, unaware: false, decide: false, contact: false, syncing: false,
  };
  if (!synced) view.syncing = true;
  else if (p.stage === 'turns') {
    if (!mp.aware) view.unaware = true;
    else if (mineTurn) {
      const d = currentDraft(m);
      const pending = ctx.pending(`send:${mp.step}`);
      if (d && d.confirmed) view.decided = true;
      else if (!pending && mp.sends[mp.step] && mp.sends[mp.step].confirmed) view.decided = true;
      else view.compose = true;
    } else view.waiting = true;
  } else if (p.stage === 'decide') view.decide = true;
  else view.contact = true;
  for (const [id, on] of Object.entries(view)) show(id, on);
  if (view.compose) renderCompose(m, viewer);
  if (view.decided) renderDecided(m, viewer);
  if (view.waiting) renderWaiting(m, viewer);
  if (view.decide) renderDecide(st, m, viewer);
  if (view.contact) renderContact(st, m, viewer);
  const notice = $('play-notice');
  notice.hidden = true;
  const hs = mineTurn ? mp.sends[mp.step] : null;
  if (hs && !hs.confirmed && (hs.status === 'returned' || hs.status === 'rejected') && !ctx.pending(`send:${mp.step}`)
    && (!currentDraft(m) || currentDraft(m).rev === hs.rev)) {
    notice.textContent = hs.status === 'returned'
      ? `先生から：「${hs.note || '書き直してください'}」　直して、もう一度決めましょう。`
      : `送れませんでした：${hs.note || 'ルールに合っていません'}`;
    notice.hidden = false;
  }
}

// いまのステップの下書き（チーム端末）。閲覧端末はホストの版。
function currentDraft(m) {
  const step = m.play.step;
  if (isTeam() && P.local) return P.local.sends[step] || null;
  const hs = m.play.sends[step];
  return hs ? fromHost(hs) : null;
}

function ensureDraft(m) {
  const step = m.play.step;
  if (!P.local) return null;
  if (!P.local.sends[step]) {
    P.local.sends[step] = { rev: 0, confirmed: false, choice: 'message', words: [], text: '', art: null, intent: '' };
  }
  return P.local.sends[step];
}

// ---- 通信文を作る ------------------------------------------------------------------

function renderCompose(m, viewer) {
  const box = $('compose');
  const r = rule();
  const key = [m.play.id, m.play.step, r.mode, r.maxChars || '', viewer].join('|');
  if (viewer) {
    if (P.built.compose !== key) {
      box.replaceChildren(el('h3', {}, '通信文'), el('p', {}, 'チーム端末で通信文を作っています。決まると、ここに出ます。'));
      P.built.compose = key;
    }
    return;
  }
  if (P.built.compose !== key) {
    buildCompose(box, r);
    P.built.compose = key;
  }
  updateCompose(m, r);
}

function buildCompose(box, r) {
  box.replaceChildren(
    el('h3', {}, '通信文を作る'),
    el('p', { class: 'muted' }, ruleText(r)),
  );
  if (r.mode === 'words') {
    const row = el('div', { class: 'words' });
    for (let i = 0; i < r.maxWords; i += 1) {
      const input = el('input', {
        type: 'text', id: `w-${i}`, maxlength: String(WORD_INPUT_MAX), autocomplete: 'off', 'aria-label': `ことば${i + 1}`,
      });
      input.addEventListener('input', () => onComposeInput());
      row.append(input);
    }
    box.append(el('div', { class: 'field' }, el('label', { for: 'w-0' }, 'ことば（1つの欄に1つ）'), row),
      el('ul', { class: 'errors', id: 'msg-errors', 'aria-live': 'polite' }));
  } else {
    const ta = el('textarea', { id: 'msg-text', rows: '2', maxlength: String(TEXT_INPUT_MAX) });
    ta.addEventListener('input', () => onComposeInput());
    box.append(el('div', { class: 'field' },
      el('label', { for: 'msg-text' }, '通信文'),
      ta,
      el('small', { class: 'count', id: 'msg-count' })),
    el('ul', { class: 'errors', id: 'msg-errors', 'aria-live': 'polite' }));
    box.append(palette(r, ta));
  }
  box.append(
    el('div', { class: 'art' },
      el('div', { id: 'msg-art' }),
      el('span', { class: 'row' },
        el('button', { type: 'button', class: 'secondary', id: 'msg-draw', onclick: () => { drawMessageArt(); } }, '絵をつける'),
        el('button', { type: 'button', class: 'secondary', id: 'msg-unart', onclick: () => removeMessageArt() }, '絵を外す'))),
    el('div', { class: 'field' },
      el('label', { for: 'msg-intent' }, '本当は何を伝えたいか（チームの中だけのメモ。相手には届きません）'),
      el('textarea', { id: 'msg-intent', rows: '2', maxlength: String(INTENT_MAX) })),
    el('p', { class: 'row' },
      el('button', { type: 'button', id: 'msg-send', onclick: () => confirmSend('message') }, 'この内容に決める'),
      el('button', { type: 'button', class: 'secondary', id: 'msg-none', onclick: () => confirmSend('none') }, '何も送らない'),
      el('small', { class: 'muted', id: 'msg-state' })),
  );
  $('msg-intent').addEventListener('input', () => onComposeInput());
}

// 使える字の一覧（押すと入る）。制限B のとき。
function palette(r, ta) {
  const insert = (c) => {
    if (ta.disabled) return;
    const s = ta.selectionStart ?? ta.value.length;
    const e = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, s) + c + ta.value.slice(e);
    const pos = s + c.length;
    ta.setSelectionRange(pos, pos);
    ta.focus();
    onComposeInput();
  };
  const keys = (chars, label = (c) => c) => el('div', { class: 'keys' },
    Array.from(chars).map((c) => el('button', { type: 'button', class: 'key', 'data-key': c, onclick: () => insert(c) }, label(c))));
  const groups = [];
  if (r.charsets.includes('digit')) groups.push(['数字', keys('0123456789')]);
  if (r.charsets.includes('math')) groups.push(['記号', keys('+-×÷=', (c) => ({ '+': '＋', '-': '－' }[c] || c))]);
  if (r.charsets.includes('punct')) groups.push(['、。', keys('、。')]);
  if (r.charsets.includes('kanji150')) groups.push([CHARSETS.kanji150.label, keys(KANJI_150)]);
  return el('details', { class: 'palette', open: true },
    el('summary', {}, '使える字（押すと入ります）'),
    groups.map(([label, k]) => el('div', {}, el('small', { class: 'muted' }, label), k)));
}

function readCompose(r) {
  if (r.mode === 'words') {
    const words = [];
    for (let i = 0; i < r.maxWords; i += 1) words.push($(`w-${i}`).value);
    return { words };
  }
  return { text: $('msg-text').value };
}

function onComposeInput() {
  const m = app().mine;
  if (!m || !m.play || !canWrite()) return;
  const d = ensureDraft(m);
  if (!d || d.confirmed) return;
  const r = rule();
  Object.assign(d, readCompose(r), { intent: $('msg-intent').value.slice(0, INTENT_MAX) });
  savePlayLocal();
  showErrors(r, d);
}

function check(r, d) {
  const draft = r.mode === 'words' ? { words: d.words } : { text: d.text };
  return validateMessage(r, { ...draft, images: d.art && !isEmptyDrawing(d.art) ? 1 : 0 });
}

function showErrors(r, d) {
  const res = check(r, d);
  const list = $('msg-errors');
  const typed = r.mode === 'words' ? d.words.some((w) => w.trim()) : d.text.trim() !== '';
  const errors = res.errors.filter((e) => typed || (d.art && !isEmptyDrawing(d.art)) || e.where !== 'message');
  list.replaceChildren(...errors.map((e) => el('li', {},
    e.where === 'word' ? `ことば${e.index + 1}：${e.message}` : e.message)));
  if (r.mode === 'words') {
    // 空の欄を除いた番号と、入力欄の番号を合わせる
    const map = [];
    d.words.forEach((w, i) => { if (w.trim()) map.push(i); });
    for (let i = 0; i < r.maxWords; i += 1) $(`w-${i}`).classList.remove('bad');
    for (const e of res.errors) if (e.where === 'word' && map[e.index] != null) $(`w-${map[e.index]}`).classList.add('bad');
  } else {
    const n = textLength(res.normalized.text);
    const c = $('msg-count');
    c.textContent = `${n}/${r.maxChars}文字`;
    c.classList.toggle('over', n > r.maxChars);
    $('msg-text').classList.toggle('bad', res.errors.some((e) => e.where === 'text'));
  }
  const send = $('msg-send');
  send.disabled = !res.ok || !canWrite();
  $('msg-none').disabled = !canWrite();
  return res;
}

function updateCompose(m, r) {
  const d = currentDraft(m) || { words: [], text: '', art: null, intent: '' };
  const set = (input, v) => { if (document.activeElement !== input && input.value !== v) input.value = v; };
  if (r.mode === 'words') {
    for (let i = 0; i < r.maxWords; i += 1) set($(`w-${i}`), d.words[i] || '');
  } else set($('msg-text'), d.text || '');
  set($('msg-intent'), d.intent || '');
  const art = $('msg-art');
  const sig = d.art ? String(d.art.s.length) + JSON.stringify(d.art).length : 'none';
  if (art.dataset.sig !== sig) {
    art.replaceChildren(artThumb(d.art, '通信につける絵'));
    art.dataset.sig = sig;
  }
  const hasArt = !!d.art && !isEmptyDrawing(d.art);
  $('msg-draw').textContent = hasArt ? '絵をかき直す' : '絵をつける';
  $('msg-unart').hidden = !hasArt;
  const hs = m.play.sends[m.play.step];
  $('msg-state').textContent = hs && hs.hasArt && !d.art ? '（前の端末でつけた絵は、この端末にはありません）' : '';
  for (const input of document.querySelectorAll('#compose input, #compose textarea, #compose .key, #msg-draw, #msg-unart')) {
    input.disabled = !canWrite();
  }
  showErrors(r, { words: d.words || [], text: d.text || '', art: d.art });
}

async function drawMessageArt() {
  const m = app().mine;
  if (!m || !m.play || !canWrite()) return;
  const d = ensureDraft(m);
  const step = m.play.step;
  const data = await openPad({ title: '通信につける絵', data: d.art });
  if (!data) return;
  const m2 = app().mine;
  const d2 = P.local && P.local.sends[step];
  if (!m2 || !m2.play || m2.play.step !== step || m2.play.stage !== 'turns' || !d2 || d2.confirmed) {
    window.alert('この番は終わったため、絵をつけられませんでした。');
    return;
  }
  d2.art = isEmptyDrawing(data) ? null : data;
  savePlayLocal();
  ctx.refresh();
}

function removeMessageArt() {
  const m = app().mine;
  if (!m || !m.play || !canWrite()) return;
  const d = ensureDraft(m);
  if (!d || d.confirmed || !window.confirm('つけた絵を外しますか？')) return;
  d.art = null;
  savePlayLocal();
  ctx.refresh();
}

function previewText(r, d) {
  if (d.choice === 'none') return '何も送らない';
  const msg = r.mode === 'words' ? d.words.filter((w) => w.trim()).join('　') : d.text.trim();
  return [msg ? `「${msg}」` : '', d.art && !isEmptyDrawing(d.art) ? '＋絵1枚' : ''].filter(Boolean).join(' ');
}

function confirmSend(choice) {
  const m = app().mine;
  if (!m || !m.play || !canWrite()) return;
  onComposeInput();
  const d = ensureDraft(m);
  const r = rule();
  if (choice === 'message' && !check(r, d).ok) return;
  const q = choice === 'none'
    ? '今回は「何も送らない」にしますか？\n相手には「反応はなかった」と届きます。'
    : `この内容に決めますか？\n${previewText(r, { ...d, choice })}\n\n時間になると相手に届きます。それまでは取り消して直せます。`;
  if (!window.confirm(q)) return;
  const rev = Math.max(Date.now(), d.rev + 1, (m.play.sends[m.play.step]?.rev || 0) + 1);
  Object.assign(d, { rev, confirmed: true, choice });
  savePlayLocal();
  ctx.queue(`send:${m.play.step}`, 'send', sendBody(m.play.step, d));
  ctx.refresh();
}

function undoSend() {
  const m = app().mine;
  if (!m || !m.play || !canWrite()) return;
  const d = ensureDraft(m);
  const rev = Math.max(Date.now(), d.rev + 1, (m.play.sends[m.play.step]?.rev || 0) + 1);
  Object.assign(d, { rev, confirmed: false });
  savePlayLocal();
  ctx.queue(`send:${m.play.step}`, 'send', sendBody(m.play.step, d));
  P.built.compose = ''; // 入力欄を作り直して、下書きを入れ直す
  ctx.refresh();
}

function renderDecided(m, viewer) {
  const box = $('decided');
  const d = currentDraft(m) || fromHost(m.play.sends[m.play.step]);
  const r = rule();
  const pending = ctx.pending(`send:${m.play.step}`);
  box.replaceChildren(
    el('h3', {}, '送る内容を決めました'),
    el('p', { class: pending ? '' : 'big-check' }, pending ? '先生の端末に送っています…' : '✓ 時間になったら、相手に届きます'),
    sendView(r, d, d.choice === 'message' ? d.art : null, m.play.sends[m.play.step]),
    viewer ? null : el('p', {}, el('button', { type: 'button', class: 'secondary', id: 'undo-send', disabled: !canWrite(), onclick: undoSend },
      '取り消して直す')),
  );
}

// 送ったもの（決めたもの）の表示
function sendView(r, d, art, hs) {
  const box = el('div', { class: 'msg own' });
  if (d.choice === 'none') {
    box.append(el('p', { class: 'msg-text' }, '（何も送らない）'));
  } else {
    const words = d.words && d.words.length ? d.words.filter((w) => String(w).trim()) : null;
    if (r.mode === 'words' || words) {
      box.append(el('p', { class: 'msg-words' }, (words || []).map((w) => el('span', { class: 'word' }, w))));
    }
    if (d.text) box.append(el('p', { class: 'msg-text' }, d.text));
    if (art && !isEmptyDrawing(art)) box.append(el('div', { class: 'art' }, artThumb(art, '通信につけた絵')));
    else if (hs && hs.hasArt) box.append(el('p', { class: 'muted' }, '＋絵1枚'));
  }
  if (d.intent) box.append(el('p', { class: 'intent' }, `伝えたかったこと：${d.intent}`));
  return box;
}

// ---- 待っている間 ------------------------------------------------------------------

function renderWaiting(m, viewer) {
  const box = $('waiting');
  const key = `guess:${m.play.step}`;
  const bkey = [m.play.id, m.play.step, viewer].join('|');
  if (P.built.waiting !== bkey) {
    box.replaceChildren(
      el('h3', {}, '相手の番です'),
      el('p', {}, '相手が考えている間に、チームで話し合いましょう。'),
      noteField(key, '相手はどう返してくると思う？（予想メモ・チームの中だけ）', viewer),
    );
    P.built.waiting = bkey;
  }
  updateNotes(m, viewer);
}

// ---- メモ（チーム内だけ） -----------------------------------------------------------

export function noteField(key, label, viewer) {
  const id = `n-${key.replace(':', '-')}`;
  const ta = el('textarea', { id, rows: noteMax(key) > 200 ? '5' : '2', maxlength: String(noteMax(key)), 'data-note': key });
  ta.disabled = viewer || !canWrite();
  ta.addEventListener('input', () => onNoteInput(key, ta));
  return el('div', { class: 'field' }, el('label', { for: id }, label), ta, el('small', { class: 'count', 'data-count': key }));
}

function onNoteInput(key, ta) {
  const m = app().mine;
  if (!P.local || !m || !m.play || !canWrite() || !noteOpen(m.phase, key)) return;
  const prev = P.local.notes[key];
  P.local.notes[key] = { rev: prev ? prev.rev : 0, text: ta.value, dirty: true };
  savePlayLocal();
  updateNoteCount(key, ta.value);
  clearTimeout(P.noteTimers.get(key));
  P.noteTimers.set(key, setTimeout(() => commitNote(key), SHEET_SAVE_MS));
}

function commitNote(key) {
  clearTimeout(P.noteTimers.get(key));
  P.noteTimers.delete(key);
  const m = app().mine;
  const ln = P.local && P.local.notes[key];
  if (!ln || !ln.dirty || !m || !m.play) return;
  const hn = m.play.notes[key];
  const rev = Math.max(Date.now(), ln.rev + 1, (hn ? hn.rev : 0) + 1);
  P.local.notes[key] = { rev, text: cleanText(ln.text, noteMax(key)), dirty: false };
  savePlayLocal();
  ctx.queue(`note:${key}`, 'note', { device: app().device, playId: m.play.id, key, rev, text: P.local.notes[key].text });
}

// ページを閉じる・隠すときに、書きかけのメモを送る
export function commitPlayNotes() {
  if (!P.local) return;
  for (const [key, n] of Object.entries(P.local.notes)) if (n.dirty) commitNote(key);
}

function updateNoteCount(key, v) {
  const c = document.querySelector(`[data-count="${key}"]`);
  if (!c) return;
  c.textContent = `${textLength(v)}/${noteMax(key)}文字`;
}

function noteValue(m, key) {
  if (isTeam() && P.local && P.local.notes[key]) return P.local.notes[key].text;
  const hn = m.play.notes[key];
  return hn ? hn.text : '';
}

// メモの欄に、いまの内容を入れる。書けるのは、いまのフェーズで開いているメモだけ
// （ネタばれタイムでは話し合いの記録だけ。ほかのメモは確定）。
export function updateNotes(m, viewer) {
  for (const ta of document.querySelectorAll('#screen-play textarea[data-note]')) {
    const key = ta.dataset.note;
    const v = noteValue(m, key);
    if (document.activeElement !== ta && ta.value !== v) ta.value = v;
    ta.disabled = viewer || !canWrite() || !noteOpen(m.phase, key);
    updateNoteCount(key, ta.value);
  }
}

// ---- 接触する／しない --------------------------------------------------------------

function renderDecide(st, m, viewer) {
  const box = $('decide');
  const space = st.setting && st.setting.scenario === 'space';
  const L = P.local;
  const value = isTeam() && L ? L.choice.value : m.play.choice.value;
  const pending = ctx.pending('choice');
  const btn = (v, label) => el('button', {
    type: 'button',
    class: value === v ? 'chosen' : 'secondary',
    'data-choice': v,
    'aria-pressed': value === v ? 'true' : 'false',
    disabled: viewer || !canWrite(),
    onclick: () => choose(v),
  }, label);
  box.replaceChildren(
    el('h3', {}, '相手と接触しますか？'),
    el('p', {}, space
      ? '両方のチームが「接触する」を選んだときだけ、接触フェーズに進みます。相手がどちらを選んだかは、あとでわかります。'
      : '選んだことは記録されます。この遭遇状況では、このあと必ず接触フェーズに進みます。'),
    el('p', { class: 'row' }, btn('yes', '接触する'), btn('no', '接触しない')),
    el('p', { id: 'choice-state' }, value
      ? (pending ? el('span', { class: 'tag wait' }, '先生の端末に送っています…')
        : el('span', { class: 'tag ok' }, `✓「${value === 'yes' ? '接触する' : '接触しない'}」を選びました（先生が進めるまでは変えられます）`))
      : el('span', { class: 'muted' }, 'まだ選んでいません')),
  );
}

function choose(value) {
  const m = app().mine;
  if (!m || !m.play || m.play.stage !== 'decide' || !canWrite() || !P.local) return;
  const rev = Math.max(Date.now(), P.local.choice.rev + 1, m.play.choice.rev + 1);
  P.local.choice = { value, rev };
  savePlayLocal();
  ctx.queue('choice', 'choice', { device: app().device, playId: m.play.id, value, rev });
  ctx.refresh();
}

// ---- 接触フェーズ --------------------------------------------------------------------

function renderContact(st, m, viewer) {
  const box = $('contact');
  const mp = m.play;
  const s = st.play.settings;
  const meeting = cleanMeetingUrl(mp.meeting); // https のアドレスだけをリンクにする
  const key = [mp.id, mp.contact, meeting || '', st.play.stage, viewer].join('|');
  if (P.built.contact !== key) {
    P.built.contact = key;
    if (!mp.contact) {
      const both = mp.choice.value && mp.oppChoice
        ? `（あなたたち：${mp.choice.value === 'yes' ? '接触する' : '接触しない'}、相手：${mp.oppChoice === 'yes' ? '接触する' : '接触しない'}）`
        : '';
      box.replaceChildren(
        el('h3', {}, 'すれ違いました'),
        el('p', {}, `両方のチームが「接触する」を選ばなかったので、相手の宇宙船は遠ざかっていきました。${both}`),
        el('p', {}, 'このあとの「ネタばれ」で、相手がどんな種族だったかがわかります。先生の指示を待ちましょう。'),
      );
      return;
    }
    const meet = meeting
      ? el('a', {
        class: 'button', id: 'meet-link', href: meeting, target: '_blank', rel: 'noopener noreferrer',
      }, '会議に参加する')
      : el('p', { class: 'muted', id: 'meet-wait' }, '会議のアドレスを、先生が用意しています…');
    box.replaceChildren(
      el('h3', {}, st.play.stage === 'ended' ? '接触フェーズ（終わりました）' : '接触フェーズ'),
      st.play.stage === 'ended' ? null : el('p', {}, meet),
      el('ul', { class: 'rules' },
        el('li', {}, 'カメラはオフにして、声だけで話します。相手の姿は、下に届いた絵で知りましょう。'),
        el('li', {}, '話すのは連絡員だけです。両チームが交互に話します。'),
        el('li', {}, `話す前に、チームで協議します（目安 ${s.talkMin}分）。`),
        el('li', {}, '会議は録画しません。会議には、この端末とは別の端末を使うのがおすすめです。')),
      st.play.stage === 'ended' ? null : el('p', { class: 'row' },
        el('button', { type: 'button', class: 'secondary', id: 'talk-btn', onclick: () => startTalk(s.talkMin) }, `協議タイマー（${s.talkMin}分）`),
        el('span', { id: 'talk-left', class: 'clock-small', 'aria-live': 'polite' })),
      el('h4', {}, '書記の記録（チームの中だけ）'),
      noteField('heard', '相手が言ったこと', viewer),
      noteField('thought', 'そこから考えたこと', viewer),
    );
    renderTalk();
  }
  updateNotes(m, viewer);
}

function startTalk(min) {
  P.talk = { endsAt: Date.now() + min * 60 * 1000, done: false };
  renderTalk();
}

function renderTalk() {
  const box = $('talk-left');
  if (!box) return;
  if (!P.talk) { box.textContent = ''; return; }
  const left = Math.max(0, P.talk.endsAt - Date.now());
  if (left === 0) {
    box.textContent = '協議の時間です。連絡員が話しましょう';
    if (!P.talk.done) { P.talk.done = true; beep(2); }
  } else {
    box.textContent = `協議 残り ${fmtLeft(left)}`;
  }
}

// ---- 通信の記録（新しいものが上） ---------------------------------------------------

function timelineEntries(m) {
  const out = [];
  const p = m.play;
  for (const it of P.inbox.values()) {
    if (it.playId !== p.id) continue;
    out.push({ key: `i${it.n}`, order: it.afterStep + 0.5, n: it.n, item: it });
  }
  for (const [k, s] of Object.entries(p.sends)) {
    const step = Number(k);
    const done = s.status === 'delivered' || s.status === 'none';
    if (!done) continue; // いまのステップのものは上の欄に出す
    out.push({ key: `s${step}`, order: step, n: 0, send: s, step });
  }
  out.sort((a, b) => (b.order - a.order) || (b.n - a.n));
  return out;
}

function renderTimeline(m, viewer) {
  const box = $('timeline');
  const entries = timelineEntries(m);
  show('timeline-empty', entries.length === 0);
  const keep = new Set(entries.map((e) => e.key));
  for (const [key, t] of P.tl) {
    if (!keep.has(key)) { t.node.remove(); P.tl.delete(key); }
  }
  entries.forEach((e, i) => {
    const sig = entrySig(e);
    let t = P.tl.get(e.key);
    if (!t || t.sig !== sig) {
      const node = entryNode(e, m, viewer);
      if (t) t.node.replaceWith(node);
      t = { node, sig };
      P.tl.set(e.key, t);
    }
    if (box.children[i] !== t.node) box.insertBefore(t.node, box.children[i] || null);
  });
  updateNotes(m, viewer);
}

function entrySig(e) {
  if (e.item) return `${e.item.playId}|${e.item.at}`;
  const ld = P.local && P.local.sends[e.step];
  return `${e.send.rev}|${e.send.status}|${ld && ld.art ? 'a' : ''}`;
}

function turnLabel(turn) {
  return turn ? `第${turn}ターン` : '';
}

function entryNode(e, m, viewer) {
  if (e.send) {
    const st = app().state;
    const turn = st.play && st.play.settings ? stepTurn(e.step) : null;
    const ld = isTeam() && P.local ? P.local.sends[e.step] : null;
    const d = fromHost(e.send) || { choice: 'none', words: [], text: '', intent: '' };
    if (e.send.status === 'none' && !e.send.confirmed) d.choice = 'none';
    return el('article', { class: 'entry own', 'data-entry': e.key },
      el('p', { class: 'entry-head' }, `${turnLabel(turn)}　自分たちが送ったもの`,
        el('span', { class: 'tag' }, e.send.status === 'delivered' ? '届けた' : '何も送らなかった')),
      sendView(rule(), d, ld && ld.choice === 'message' ? ld.art : null, e.send));
  }
  const it = e.item;
  const head = [turnLabel(it.turn), ITEM_TYPES[it.type]].filter(Boolean).join('　');
  const node = el('article', { class: `entry ${it.type}`, 'data-entry': e.key, 'data-type': it.type },
    el('p', { class: 'entry-head' }, head));
  if (it.type === 'ship' || it.type === 'alien') {
    node.append(el('div', { class: 'art' }, artThumb(it.art, it.type === 'ship' ? '相手の宇宙船' : '相手の姿')));
    if (it.type === 'alien' && it.card) node.append(el('p', {}, `外見カード：${cardName('appearance', it.card)}`));
    if (it.desc) node.append(el('p', { class: 'desc' }, it.desc));
  } else if (it.type === 'planet') {
    node.append(el('p', {}, '相手の星が見えました。宇宙船はありません（相手は母星で迎える側です）。'));
  } else if (it.type === 'none') {
    node.append(el('p', {}, '相手からの反応はありませんでした。'));
  } else if (it.type === 'message') {
    const box = el('div', { class: 'msg in' });
    if (it.words) box.append(el('p', { class: 'msg-words' }, it.words.map((w) => el('span', { class: 'word' }, w))));
    if (it.text) box.append(el('p', { class: 'msg-text' }, it.text));
    if (it.art) box.append(el('div', { class: 'art' }, artThumb(it.art, '相手の絵')));
    node.append(box, noteField(`mean:${it.n}`, 'どういう意味だと思う？（チームの中だけ）', viewer));
  }
  return node;
}

function stepTurn(step) {
  const st = app().state;
  const s = st.play.settings;
  // 時間割を作り直さずに、ステップ番号からターンを求める
  const longs = s.pattern === 'simultaneous' ? s.longTurns : 0;
  if (step < longs) return step + 1;
  return longs + Math.floor((step - longs) / 2) + 1;
}
