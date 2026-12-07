// チーム端末（と閲覧端末）の画面：参加番号 → グループとチームを選ぶ → 練習のあいさつ → 設定フェーズ。
//
// 通信のしくみ
//   - ホストの「進行状態（state）」を受け取り（保持つき）、自分が担当になれたか、あいさつが届いたかを知る。
//   - つながるたび・1分ごと・ホストに頼まれたとき（rollcall）に名乗る（hello）。
//   - 切れたときは、サーバーが遺言（bye）をホストへ送る。
//   - あいさつは、ホストの進行状態に載るまで5秒ごとに送り直す。
//   - 設定フェーズでは、自分のチームの宛先（mine：カードと設定シート、art：絵）を受け取る。
//     書いたものはこの端末に保存してからホストへ送り、mine に載るまで送り直す（outbox）。
//   - 接近・接触フェーズでは、受信箱（inbox/{n}）も受け取る。画面は js/teamplay.js。
//   - ネタばれタイムでは、グループの記録（reveal）とその絵（reveal/art/{番号}）も受け取る。画面は js/teamreveal.js。

import { resolveBrokers } from '../shared/brokers.js';
import { RoomLink, loadMqtt } from '../shared/link.js';
import { newId, parseSlot, artKindOfTopic, inboxNumOfTopic, revealArtIdOfTopic, ART_KINDS } from '../shared/protocol.js';
import { Presence } from '../shared/presence.js';
import { createStore } from '../shared/storage.js';
import { keepAwake, onVisible } from '../shared/device.js';
import { normalizeCode, toHex, randomBytes } from '../shared/crypto.js';
import { PROTOCOL_VERSION } from '../shared/version.js';
import {
  slotLabel, shortDevice, teamStatus, isNewerState, TEAMS,
  HEARTBEAT_MS, PRESENCE_TTL_MS, GREET_RESEND_MS, JOIN_WAIT_MS, GREETING_TEXT,
} from '../shared/lobby.js';
import { codeFromHash } from '../shared/qr.js';
import { el, $, fmtTime, serverMeter, show } from '../shared/ui.js';
import {
  STAGES, REVIEW_LABELS, PHASE_LABELS, SHEET_SAVE_MS, OUTBOX_RESEND_MS,
  fieldsFor, rerollKindsFor, isNewerMine, outboxDone, textLength, cleanText, settingLabel,
} from '../shared/setting.js';
import { ATTRIBUTE_PICK } from '../shared/deal.js';
import { isValidDrawing, isEmptyDrawing } from '../shared/drawing.js';
import { cardEl, cardName, artThumb } from '../shared/cardview.js';
import { openPad } from './drawpad.js';
import { playOutboxDone } from '../shared/approach.js';
import {
  playInit, playLoad, playReset, onInbox, onInboxEmpty, haveInbox, playReconcile, onPlayState, tickPlay, renderPlay,
  commitPlayNotes, noteField, updateNotes,
} from './teamplay.js';
import { revealInit, revealReset, onReveal, onRevealArt, onRevealEmpty, haveReveal, renderReveal } from './teamreveal.js';

const store = createStore('fcseee-team');
// タブごとの保存（同じブラウザで2つのチームを開いて試すときに、混ざらないように）
const tabStore = createStore('fcseee-team', (() => { try { return globalThis.sessionStorage || null; } catch { return null; } })());

// つないだ直後は、ホストからの便りを待つ（その間は「×」と出さない）
const HOST_GRACE_MS = 10 * 1000;

const SCREENS = ['screen-code', 'screen-connecting', 'screen-choose', 'screen-lobby', 'screen-setting', 'screen-play', 'screen-message'];
const PLAY_PHASES = ['approach', 'contact', 'reveal'];
// 送り直しをやめてよいか（設定フェーズの分と、接近・接触フェーズの分）
const DONE = { ...outboxDone, ...playOutboxDone };
const DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const ART_TITLES = { ship: '宇宙船の絵', alien: '異星人の姿の絵' };
const IDLE = () => ({ role: 'idle', slot: null, req: null, wasOwner: false });

const app = {
  mqtt: null,
  brokers: resolveBrokers(),
  device: null, // この端末の番号（保存して使い続ける）
  inst: newId(), // このページを開くたびに変わる番号（つながりの記録用）
  link: null,
  code: null,
  state: null, // ホストから届いた最新の進行状態
  me: IDLE(),
  greet: null, // 送っているあいさつ { env, bytes, topic, sentAt, done, timer }
  host: new Presence(PRESENCE_TTL_MS),
  timers: [],
  joinTimer: null,
  helloTimer: null,
  prevOnline: new Set(),
  awake: null,
  startedAt: 0,
  status: null, // 自分の様子（teamStatus）
  // 設定フェーズ
  subs: [], // 自分のチームの宛先（mine と art）を受け取っているもの
  mine: null, // ホストから届いた自分のチームの設定（使っているもの）
  mineCand: null, // 届いた最新の mine（進行状態の配布番号と合えば使う）
  art: { ship: null, alien: null }, // ホストから届いた絵 { dealId, rev, data }
  local: null, // この端末の下書き（チーム端末のみ）{ dealId, sheet: { rev, fields }, art: { ship, alien } }
  dirty: false, // 書いている途中（まだ下書きの版を上げていない）
  sheetTimer: null,
  outbox: new Map(), // 送り直すもの key → { kind, body, sig }
  picking: new Set(), // 選んでいる属性カード
  lastReroll: null, // 自分が出した引き直しの申し出
  built: '', // 設定シートの入力欄を作ったときの組み合わせ
  viewSheet: false, // 接近・接触フェーズの間に、自分たちの設定を見ている
};

function errText(err) {
  return String(err && err.message ? err.message : err);
}

function showScreen(id) {
  for (const s of SCREENS) $(s).hidden = s !== id;
}

// ---- 保存 -----------------------------------------------------------------

function deviceId() {
  let d = store.get('device');
  if (typeof d !== 'string' || !/^[0-9a-f]{12}$/.test(d)) {
    d = toHex(randomBytes(6));
    store.set('device', d);
  }
  return d;
}

function saveSession() {
  const s = { code: app.code, slot: app.me.slot, role: app.me.role, at: Date.now() };
  store.set('session', s);
  tabStore.set('session', s);
}

function loadSession() {
  const s = tabStore.get('session') || store.get('session');
  if (!s || !/^\d{6}$/.test(s.code) || !parseSlot(s.slot) || !['team', 'viewer'].includes(s.role)) return null;
  return s;
}

function clearSession() {
  store.remove('session');
  tabStore.remove('session');
}

// ---- 下書き（設定シートと絵。日をまたいでも続けられるように、この端末に保存する） ----

function draftKey() {
  return `draft:${app.code}:${app.me.slot}`;
}

function saveLocal() {
  if (app.me.role !== 'team' || !app.local) return;
  store.set(draftKey(), { ...app.local, at: Date.now() });
}

function loadLocal() {
  const d = store.get(draftKey());
  if (!d || typeof d.dealId !== 'string' || !d.art || typeof d.art !== 'object') return null;
  const art = {};
  for (const k of ART_KINDS) {
    const a = d.art[k];
    art[k] = a && Number.isFinite(a.rev) && isValidDrawing(a.data) ? { rev: a.rev, data: a.data } : null;
  }
  const sheet = d.sheet && Number.isFinite(d.sheet.rev) && d.sheet.fields && typeof d.sheet.fields === 'object'
    ? { rev: d.sheet.rev, fields: { ...d.sheet.fields } } : null;
  return { dealId: d.dealId, sheet, art };
}

function removeDrafts(code) {
  for (const k of store.keys()) if (k.startsWith(`draft:${code}:`)) store.remove(k);
}

function pruneDrafts() {
  const now = Date.now();
  for (const k of store.keys()) {
    if (!k.startsWith('draft:')) continue;
    const d = store.get(k);
    if (!d || !Number.isFinite(d.at) || now - d.at > DRAFT_TTL_MS) store.remove(k);
  }
}

// ---- 画面 -----------------------------------------------------------------

function message(title, text, action) {
  showScreen('screen-message');
  $('message-title').textContent = title;
  $('message-text').textContent = text;
  const btn = $('message-btn');
  btn.hidden = !action;
  if (action) {
    btn.textContent = action.label;
    btn.onclick = action.fn;
  }
}

function showCode(error = '') {
  disconnect();
  showScreen('screen-code');
  $('code-input').value = app.code || '';
  $('code-error').textContent = error;
  $('code-input').focus();
}

function showBanner(text, action) {
  const b = $('banner');
  b.replaceChildren(text);
  if (action) b.append(el('button', { type: 'button', onclick: action.fn }, action.label));
  b.hidden = false;
}

function renderStatus() {
  const s = $('status');
  s.replaceChildren();
  s.hidden = !app.link;
  if (!app.link) return;
  s.append(serverMeter(app.link.statuses()));
  if (app.state) {
    const ok = app.host.isOnline('host');
    if (ok) s.append(el('span', { class: 'tag ok' }, 'ホスト ○'));
    else if (Date.now() - app.startedAt < HOST_GRACE_MS) s.append(el('span', { class: 'tag wait' }, 'ホスト …（確かめています）'));
    else s.append(el('span', { class: 'tag warn' }, 'ホスト ×（見えません）'));
  }
}

function renderChoose(note = '') {
  showScreen('screen-choose');
  const n = $('choose-note');
  n.textContent = note;
  n.hidden = !note;
  const pick = $('pick');
  pick.replaceChildren();
  const st = app.state;
  for (let g = 1; g <= st.groups; g += 1) {
    const row = el('div', { class: 'row' });
    for (const t of TEAMS) {
      const slot = `g${g}${t}`;
      const team = st.teams[slot] || {};
      const mine = team.device === app.device;
      const taken = !!team.device && !mine;
      let sub = 'あいています';
      if (mine) sub = 'この端末';
      else if (taken) sub = team.online ? '使っています' : '使っています（切れている）';
      row.append(el('button', {
        type: 'button',
        class: `pick-btn${taken ? ' taken' : ''}`,
        'data-slot': slot,
        onclick: () => choose(slot),
      }, `チーム${t}`, el('small', {}, sub)));
    }
    pick.append(el('div', { class: 'group' }, el('h3', {}, `グループ${g}`), row));
  }
}

function renderLobby(status) {
  showScreen('screen-lobby');
  const team = app.state.teams[app.me.slot];
  $('lobby-title').textContent = slotLabel(app.me.slot);
  $('lobby-role').textContent = status === 'viewer' ? '見るだけ（閲覧端末）' : 'チーム端末（送る係）';
  show('lobby-wait', status === 'joining' || status === 'waiting');
  if (status === 'joining') $('lobby-wait-text').textContent = '参加しています…';
  if (status === 'waiting') {
    $('lobby-wait-text').textContent = `このチームは、別の端末（${shortDevice(team.device)}）が使っています。`
      + '交代してよいか、ホスト（先生）の許可を待っています…';
  }
  show('lobby-greet', status === 'owner');
  show('lobby-viewer', status === 'viewer');
  show('lobby-ready', status === 'owner' || status === 'viewer');
  if (status === 'viewer') {
    let who = 'まだいません';
    if (team.device) who = team.online ? 'つながっています' : '切れています';
    const greet = team.greet ? `届きました（${fmtTime(team.greet.at)}）` : 'まだ';
    $('viewer-team').textContent = `このチームのチーム端末：${who}　・　あいさつ：${greet}`;
  }
  $('leave-btn').textContent = status === 'viewer' ? '見るのをやめる' : '参加をやめる';
  $('leave-btn').hidden = status === 'joining' || status === 'waiting';
  renderGreet();
}

function renderGreet() {
  const team = app.state?.teams?.[app.me.slot];
  const st = $('greet-status');
  st.replaceChildren();
  const pending = app.greet && !app.greet.done;
  if (pending) {
    const late = Date.now() - app.greet.sentAt > 20000;
    st.append(el('span', { class: late ? 'tag warn' : 'tag wait' },
      late ? 'まだ届いていません。送り直しています…' : '送っています…'));
  } else if (team && team.greet) {
    st.append(el('span', { class: 'big-check' }, `✓ ホストに届きました（${fmtTime(team.greet.at)}）`));
  }
  $('greet-btn').textContent = team && team.greet ? 'もう一度送る' : 'あいさつを送る';
  $('greet-btn').disabled = !!pending;
}

function showMismatch(v) {
  if (v > PROTOCOL_VERSION) {
    showBanner('アプリが新しくなりました。ページを再読み込みしてください。', { label: '再読み込み', fn: () => location.reload() });
  } else {
    showBanner('先生の画面（ホスト）が古い版です。先生にホストのページを再読み込みしてもらってください。');
  }
}

// ---- 通信 -----------------------------------------------------------------

async function connect(code, restore) {
  disconnect();
  app.code = normalizeCode(code);
  app.state = null;
  app.me = restore
    ? { role: restore.role, slot: restore.slot, req: null, wasOwner: restore.role === 'team' }
    : IDLE();
  app.host = new Presence(PRESENCE_TTL_MS);
  app.prevOnline = new Set();
  $('banner').hidden = true;
  showScreen('screen-connecting');
  $('connecting-text').textContent = '通信サーバーにつないでいます。';

  const link = new RoomLink({ mqtt: app.mqtt, brokers: app.brokers, from: app.device, clientIdPrefix: 'fcseee_team' });
  app.link = link;
  try {
    await link.open(app.code, { will: { type: 'bye', body: { inst: app.inst } } });
  } catch (err) {
    showCode(errText(err));
    return;
  }
  if (app.link !== link) return; // とちゅうで「やめる」を押した
  link.addEventListener('status', onStatus);
  link.addEventListener('envelope', onEnvelope);
  link.addEventListener('empty', (e) => {
    if (e.detail.topic === link.t.state) roomClosed();
    else if (e.detail.topic === app.subs[0]) clearMine(); // ホストが配ったカードを消した
    else if (app.subs[2] && e.detail.topic.startsWith(app.subs[2].slice(0, -1))) { // 受信箱を消した（やり直し）
      onInboxEmpty(inboxNumOfTopic(e.detail.topic));
      refreshView();
    } else if (app.subs[3] && e.detail.topic === app.subs[3]) { // ネタばれタイムの記録を消した
      onRevealEmpty(null);
      refreshView();
    } else if (app.subs[4] && e.detail.topic.startsWith(app.subs[4].slice(0, -1))) {
      const id = revealArtIdOfTopic(e.detail.topic);
      if (id) { onRevealEmpty(id); refreshView(); }
    }
  });
  link.subscribe(link.t.state);
  link.subscribe(link.t.presence);
  link.start();
  app.startedAt = Date.now();
  startTimers();
  renderStatus();

  const online = await link.waitOnline(15000);
  if (app.link !== link) return;
  if (!online) {
    disconnect();
    message('通信サーバーにつながりません',
      'ネットワークを確かめて、もう一度ためしてください。続くときは先生に知らせてください（接続テストで原因を調べられます）。',
      { label: 'もう一度ためす', fn: () => connect(app.code, restore) });
    return;
  }
  $('connecting-text').textContent = 'ルームをさがしています。';
  app.joinTimer = setTimeout(() => {
    if (app.link !== link || app.state) return;
    if (restore) clearSession();
    disconnect();
    message('ルームが見つかりません',
      `参加番号（${app.code}）が正しいか確かめてください。先生の画面（ホスト）でルームが開かれていないと見つかりません。`,
      { label: '参加番号を入れ直す', fn: () => showCode() });
  }, JOIN_WAIT_MS);
}

function disconnect() {
  for (const t of app.timers) clearInterval(t);
  app.timers = [];
  clearTimeout(app.joinTimer);
  clearTimeout(app.helloTimer);
  stopGreet();
  commitSheet();
  resetSlotData();
  if (app.link) app.link.stop();
  app.link = null;
  renderStatus();
}

function startTimers() {
  app.timers.push(setInterval(() => sendHello(), HEARTBEAT_MS));
  app.timers.push(setInterval(() => { renderStatus(); if (app.greet && !app.greet.done) renderGreet(); }, 5000));
  app.timers.push(setInterval(() => flushOutbox(), OUTBOX_RESEND_MS));
  app.timers.push(setInterval(() => tickPlay(), 1000));
}

function onStatus(e) {
  const now = new Set(e.detail.filter((s) => s.state === 'online').map((s) => s.id));
  let added = false;
  for (const id of now) if (!app.prevOnline.has(id)) added = true;
  for (const id of app.prevOnline) if (!now.has(id)) app.host.dropBroker(id);
  app.prevOnline = now;
  if (added) sendHelloSoon(300);
  renderStatus();
}

function onEnvelope(e) {
  const { topic, env, retain, brokerId, first, mismatch } = e.detail;
  const t = app.link && app.link.t;
  if (!t) return;
  if (topic === t.state) {
    if (env.type !== 'state') return;
    if (mismatch) { showMismatch(env.v); return; }
    if (!retain) app.host.seen('host', brokerId);
    if (first && isNewerState(app.state, env.body)) {
      app.state = env.body;
      onPlayState(app.state);
      clearTimeout(app.joinTimer);
      afterState();
    }
    renderStatus();
  } else if (topic === t.presence) {
    if (env.type === 'rollcall' && env.from === 'host') {
      app.host.seen('host', brokerId);
      if (first) sendHelloSoon(200 + Math.random() * 1500); // 全チームが同時に返さないように
      renderStatus();
    } else if (env.type === 'bye' && env.body && env.body.role === 'host') {
      app.host.bye('host', brokerId);
      renderStatus();
    }
  } else if (app.subs.length && !mismatch && first) {
    if (topic === app.subs[0] && env.type === 'mine') onMine(env.body);
    else if (topic.startsWith(app.subs[1].slice(0, -1)) && env.type === 'art') onArt(artKindOfTopic(topic), env.body);
    else if (topic.startsWith(app.subs[2].slice(0, -1)) && env.type === 'inbox') {
      onInbox(inboxNumOfTopic(topic), env.body);
      refreshView();
    } else if (topic === app.subs[3] && env.type === 'reveal') {
      if (onReveal(env.body)) refreshView();
    } else if (topic.startsWith(app.subs[4].slice(0, -1)) && env.type === 'revealart') {
      if (onRevealArt(revealArtIdOfTopic(topic), env.body)) refreshView();
    }
  }
}

async function sendHello() {
  const link = app.link;
  if (!link || !link.t || link.onlineCount === 0) return;
  const m = app.me;
  try {
    await link.send(link.t.presence, 'hello', {
      inst: app.inst, device: app.device, role: m.role, slot: m.slot, want: m.role === 'team', req: m.req, have: haveNow(),
    });
  } catch { /* 次の名乗りにまかせる */ }
}

function sendHelloSoon(delay = 300) {
  clearTimeout(app.helloTimer);
  app.helloTimer = setTimeout(() => sendHello(), delay);
}

function roomClosed() {
  clearSession();
  if (app.code) removeDrafts(app.code);
  disconnect();
  app.state = null;
  message('ルームが閉じられました', '先生がこのルームを閉じました。', { label: '参加番号を入れる', fn: () => showCode() });
}

// 進行状態が届くたびに、自分の様子を決めて画面を出す。
function afterState() {
  const st = app.state;
  if (st.expiresAt && Date.now() > st.expiresAt) { roomClosed(); return; }
  if (app.me.role === 'idle') { renderChoose($('choose-note').hidden ? '' : $('choose-note').textContent); return; }
  const status = teamStatus(st, { ...app.me, device: app.device });
  app.status = status;
  syncSubs(status);
  switch (status) {
    case 'owner':
      app.me.wasOwner = true;
      saveSession();
      if (app.greet && !app.greet.done && st.teams[app.me.slot].greet?.id === app.greet.env.id) stopGreet(true);
      showPhase(status);
      keepAwakeOnce();
      break;
    case 'viewer':
      saveSession();
      showPhase(status);
      keepAwakeOnce();
      break;
    case 'joining':
    case 'waiting':
      renderLobby(status);
      break;
    case 'denied':
      resetToChoose('ホスト（先生）が交代を許可しませんでした。ほかのチームを選ぶか、先生に聞いてください。');
      break;
    case 'replaced':
      clearSession();
      resetToChoose('このチームの担当は、別の端末に交代しました。');
      break;
    case 'released':
      clearSession();
      resetToChoose('先生がこのチームの担当を外しました。もう一度選んでください。');
      break;
    default:
      clearSession();
      resetToChoose();
  }
}

function resetToChoose(note = '') {
  stopGreet();
  commitSheet();
  resetSlotData();
  app.me = IDLE();
  sendHelloSoon(100);
  renderChoose(note);
}

function choose(slot) {
  const role = document.querySelector('input[name=role]:checked').value;
  const team = app.state.teams[slot];
  if (role === 'viewer') {
    app.me = { role: 'viewer', slot, req: null, wasOwner: false };
  } else {
    if (team.device && team.device !== app.device) {
      const ok = window.confirm(`${slotLabel(slot)} は、別の端末（${shortDevice(team.device)}）が使っています。\n`
        + '交代してよいか、ホスト（先生）に聞きますか？');
      if (!ok) return;
    }
    app.me = { role: 'team', slot, req: newId(), wasOwner: false };
  }
  $('choose-note').hidden = true;
  sendHello();
  afterState();
}

function isOwner() {
  return !!app.state && app.me.role === 'team' && app.state.teams[app.me.slot]?.device === app.device;
}

async function sendGreet() {
  if (!isOwner()) return;
  const p = parseSlot(app.me.slot);
  const topic = app.link.t.out(p.g, p.t);
  const { env, bytes } = await app.link.pack(topic, 'greet', { inst: app.inst, device: app.device, text: GREETING_TEXT });
  stopGreet();
  const greet = { env, bytes, topic, sentAt: Date.now(), done: false, timer: null };
  app.greet = greet;
  app.link.sendBytes(topic, bytes);
  greet.timer = setInterval(() => {
    if (app.greet !== greet || greet.done || !app.link) return;
    app.link.sendBytes(topic, bytes); // ホストに届いたと確かめられるまで送り直す
  }, GREET_RESEND_MS);
  renderGreet();
}

function stopGreet(done = false) {
  if (!app.greet) return;
  clearInterval(app.greet.timer);
  if (done) app.greet.done = true;
  else app.greet = null;
}

async function leave() {
  const viewer = app.me.role === 'viewer';
  const ok = window.confirm(viewer ? '見るのをやめますか？' : '参加をやめますか？\nこのチームの担当がいなくなります。');
  if (!ok) return;
  if (isOwner()) {
    const p = parseSlot(app.me.slot);
    try {
      await app.link.send(app.link.t.out(p.g, p.t), 'leave', { inst: app.inst, device: app.device });
    } catch { /* ホストの「外す」でも空けられる */ }
  }
  clearSession();
  resetToChoose();
}

function keepAwakeOnce() {
  if (!app.awake) app.awake = keepAwake();
}

// ---- 設定フェーズ：受け取り --------------------------------------------------------

function slotTopics() {
  const p = parseSlot(app.me.slot);
  return p && app.link && app.link.t
    ? [app.link.t.mine(p.g, p.t), app.link.t.artAll(p.g, p.t), app.link.t.inboxAll(p.g, p.t),
      app.link.t.reveal(p.g), app.link.t.revealArtAll(p.g)]
    : [];
}

// 自分のチームの宛先（mine・art・inbox）と、グループの宛先（reveal）を受け取る。担当か閲覧のときだけ。
function syncSubs(status) {
  const want = (status === 'owner' || status === 'viewer') ? slotTopics() : [];
  if (want.join('|') === app.subs.join('|')) return;
  resetSlotData();
  app.subs = want;
  for (const t of want) app.link.subscribe(t);
  if (status === 'owner') {
    app.local = loadLocal();
    playLoad();
  }
  // 受け取り始めたことをホストに知らせる（保持をしないサーバーでも、足りないものを送ってもらえる）
  if (want.length) sendHelloSoon(400);
}

function resetSlotData() {
  if (app.link && app.subs.length) for (const t of app.subs) app.link.unsubscribe(t);
  app.subs = [];
  clearTimeout(app.sheetTimer);
  app.dirty = false;
  app.mine = null;
  app.mineCand = null;
  app.art = { ship: null, alien: null };
  app.local = null;
  app.outbox = new Map();
  app.picking = new Set();
  app.lastReroll = null;
  app.built = '';
  app.viewSheet = false;
  playReset();
  revealReset();
}

// ホストが配ったカードを消した（参加と練習に戻った）。
function clearMine() {
  app.mine = null;
  app.mineCand = null;
  app.art = { ship: null, alien: null };
  app.outbox = new Map();
  app.picking = new Set();
  app.built = '';
  playReset();
  revealReset();
  if (app.state) afterState();
}

function onMine(body) {
  if (!body || body.slot !== app.me.slot) return;
  app.mineCand = body;
  if (applyMine()) refreshView();
}

// 進行状態の配布番号と合う、新しい mine なら使う。
function applyMine() {
  const st = app.state;
  if (!st || !app.mineCand || !isNewerMine(app.mine, app.mineCand, st.dealId)) return false;
  app.mine = app.mineCand;
  reconcile();
  playReconcile();
  return true;
}

function onArt(kind, body) {
  if (!kind || !body || body.kind !== kind || !Number.isFinite(body.rev) || typeof body.dealId !== 'string') return;
  if (!isValidDrawing(body.data)) return;
  const cur = app.art[kind];
  if (cur && cur.dealId === body.dealId && body.rev <= cur.rev) return;
  app.art[kind] = { dealId: body.dealId, rev: body.rev, data: body.data };
  reconcile();
  refreshView();
}

// ホストから届いた絵。exact なら、mine に載っている版と同じものだけ。
function hostArt(kind, exact = false) {
  const a = app.art[kind];
  const m = app.mine;
  if (!a || !m || a.dealId !== m.dealId) return null;
  return !exact || a.rev === (m.art[kind] || 0) ? a : null;
}

// 名乗りにつける「持っているもの」。ホストは足りないものを送り直す。
function haveNow() {
  const m = app.mine;
  if (!m) return null;
  const rev = (k) => (hostArt(k) ? hostArt(k).rev : 0);
  return { mine: m.rev, ship: rev('ship'), alien: rev('alien'), inbox: haveInbox(), reveal: haveReveal() };
}

// 届いた mine と、この端末の下書きを合わせる（チーム端末のみ）。
//   ホストの版が新しければ使い、下書きが新しければ送る。送り直しが済んだものは消す。
function reconcile() {
  const m = app.mine;
  if (!m || app.me.role !== 'team') return;
  if (!app.local || app.local.dealId !== m.dealId) {
    app.local = { dealId: m.dealId, sheet: null, art: { ship: null, alien: null } };
    app.dirty = false;
    clearTimeout(app.sheetTimer);
  }
  const L = app.local;
  const hs = m.sheet;
  if (hs && !app.dirty && (!L.sheet || hs.rev >= L.sheet.rev)) L.sheet = { rev: hs.rev, fields: { ...hs.fields } };
  if (L.sheet && L.sheet.rev > 0 && (!hs || L.sheet.rev > hs.rev)) {
    queue('sheet', 'sheet', { device: app.device, rev: L.sheet.rev, fields: L.sheet.fields });
  }
  for (const kind of ART_KINDS) {
    const hr = m.art[kind] || 0;
    const lr = L.art[kind] ? L.art[kind].rev : 0;
    const exact = hostArt(kind, true);
    if (hr > lr && exact) {
      L.art[kind] = { rev: hr, data: exact.data };
    } else if (lr > hr) {
      if (m.locked12) L.art[kind] = exact ? { rev: hr, data: exact.data } : null; // 確定したので、ホストの版にもどす
      else queue(`art:${kind}`, 'art', { device: app.device, kind, rev: lr, data: L.art[kind].data });
    }
  }
  for (const [key, e] of app.outbox) if (DONE[e.kind](m, e.body)) app.outbox.delete(key);
  saveLocal();
}

// ---- 設定フェーズ：送り直し（outbox） ----------------------------------------------

function entrySig(kind, body) {
  return `${kind}|${body.rev || ''}|${body.req || ''}|${Array.isArray(body.attributes) ? body.attributes.join(',') : ''}`;
}

function queue(key, kind, body) {
  const prev = app.outbox.get(key);
  if (prev && prev.sig === entrySig(kind, body)) return;
  const e = { kind, body, sig: entrySig(kind, body) };
  app.outbox.set(key, e);
  sendEntry(e);
}

async function sendEntry(e) {
  const link = app.link;
  if (!link || !link.t || link.onlineCount === 0 || !isOwner()) return;
  const p = parseSlot(app.me.slot);
  try {
    await link.send(link.t.out(p.g, p.t), e.kind, e.body); // 毎回新しい封筒（ホストは同じ版なら mine を送り直す）
  } catch { /* 次の送り直しにまかせる */ }
}

function flushOutbox() {
  if (!app.outbox.size) return;
  const m = app.mine;
  for (const [key, e] of app.outbox) {
    if (m && DONE[e.kind](m, e.body)) app.outbox.delete(key);
    else sendEntry(e);
  }
  refreshSaveState();
  if (!$('screen-play').hidden && app.state) renderPlay(app.status); // 「送っています…」の表示を更新
}

function savingNow() {
  return app.dirty || [...app.outbox.keys()].some((k) => k === 'sheet' || k.startsWith('art:'));
}

// ---- 設定フェーズ：画面 ----------------------------------------------------------

function showPhase(status) {
  app.status = status;
  applyMine();
  if (app.state.phase === 'lobby') renderLobby(status);
  else if (PLAY_PHASES.includes(app.state.phase) && !app.viewSheet) {
    showScreen('screen-play');
    renderPlay(status);
  } else renderSetting(status);
}

function refreshSetting() {
  if (!$('screen-setting').hidden && app.state) renderSetting(app.status);
}

// いま出ている画面（設定・接近・接触）を描き直す
function refreshView() {
  if (!app.state || !app.status) return;
  if (!$('screen-setting').hidden || !$('screen-play').hidden) showPhase(app.status);
}

function canEdit(m, stage) {
  if (app.me.role !== 'team' || !app.local || !isOwner()) return false;
  if (stage === 3) return m.phase === 'setting' || m.phase === 'ready';
  return !m.locked12 && !app.outbox.has('review');
}

function renderSetting(status) {
  showScreen('screen-setting');
  const st = app.state;
  const m = app.mine;
  const viewer = status === 'viewer';
  $('set-title').textContent = slotLabel(app.me.slot);
  $('set-sub').textContent = [viewer ? '見るだけ（閲覧端末）' : 'チーム端末', PHASE_LABELS[st.phase], settingLabel(st.setting)]
    .filter(Boolean).join('　・　');
  $('set-leave').textContent = viewer ? '見るのをやめる' : '参加をやめる';
  show('set-back-row', PLAY_PHASES.includes(st.phase));
  show('set-wait', !m);
  show('set-body', !!m);
  const notice = $('set-notice');
  notice.hidden = true;
  if (!m) return;
  if (m.phase === 'ready') {
    notice.textContent = '設定フェーズが終わりました。段階1と2は確定しました。段階3（ネタばれ）は、まだ書き足せます。'
      + '先生が次のフェーズを始めるまで待ちましょう。';
    notice.hidden = false;
  } else if (PLAY_PHASES.includes(m.phase)) {
    notice.textContent = `${PHASE_LABELS[m.phase]}の間は、設定は見るだけです。`;
    notice.hidden = false;
  }
  renderCards(m, viewer);
  renderReroll(m, viewer);
  const key = [app.me.slot, status, m.dealId, !!m.deal.ship, !!m.home].join('|');
  if (app.built !== key) {
    buildStages(m);
    app.built = key;
  }
  updateStages(m, viewer);
  renderReview(m, viewer);
  refreshSaveState();
}

function renderCards(m, viewer) {
  const d = m.deal;
  const cards = $('cards');
  cards.replaceChildren(
    d.ship ? cardEl('ship', d.ship) : el('div', { class: 'card ship' },
      el('span', { class: 'kind' }, '宇宙船カード'),
      el('span', { class: 'name' }, 'なし'),
      el('span', { class: 'text' }, '自分たちの母星で、相手の宇宙船を迎えます。')),
    cardEl('appearance', d.appearance),
    cardEl('purpose', d.purpose),
  );

  const box = $('attr-box');
  box.replaceChildren();
  if (d.attributes.length > 0) {
    box.append(el('div', { class: 'cards', id: 'chosen-attrs' }, d.attributes.map((id) => cardEl('attribute', id))));
    return;
  }
  const pending = app.outbox.has('pick');
  const canPick = !viewer && !pending && isOwner() && (m.phase === 'setting' || m.phase === 'ready');
  const picked = app.picking;
  for (const id of [...picked]) if (!d.attributeOffer.includes(id)) picked.delete(id);
  box.append(el('p', {}, viewer
    ? `チーム端末で、配られた${d.attributeOffer.length}枚から${ATTRIBUTE_PICK}枚を選んでいます。`
    : `配られた${d.attributeOffer.length}枚から、${ATTRIBUTE_PICK}枚を選んでください。どの組み合わせを選んでも矛盾しません。`));
  const grid = el('div', { class: 'cards', id: 'offer' });
  for (const id of d.attributeOffer) {
    if (viewer) {
      grid.append(cardEl('attribute', id));
      continue;
    }
    const on = picked.has(id);
    grid.append(cardEl('attribute', id, {
      tag: 'button',
      attrs: {
        'aria-pressed': on ? 'true' : 'false',
        disabled: !canPick || (!on && picked.size >= ATTRIBUTE_PICK),
        onclick: () => {
          if (picked.has(id)) picked.delete(id);
          else if (picked.size < ATTRIBUTE_PICK) picked.add(id);
          renderCards(app.mine, false);
        },
      },
    }));
  }
  box.append(grid);
  if (!viewer) {
    box.append(el('p', { class: 'row' },
      el('span', { class: 'pick-count' }, `選んだカード ${picked.size}/${ATTRIBUTE_PICK}`),
      el('button', { type: 'button', id: 'pick-btn', disabled: !canPick || picked.size !== ATTRIBUTE_PICK, onclick: confirmPick },
        `この${ATTRIBUTE_PICK}枚に決める`),
      pending ? el('span', { class: 'tag wait' }, '送っています…') : null));
  }
}

function confirmPick() {
  const ids = [...app.picking];
  if (ids.length !== ATTRIBUTE_PICK) return;
  const names = ids.map((id) => cardName('attribute', id)).join('、');
  if (!window.confirm(`属性カードを「${names}」に決めますか？\n決めたあとは変えられません。`)) return;
  queue('pick', 'pick', { device: app.device, attributes: ids });
  renderCards(app.mine, false);
}

const REROLL_LABELS = {
  ship: '宇宙船カード',
  appearance: '外見カード',
  purpose: '目的カード',
  attributes: '属性カード（配り直し）',
};

function renderReroll(m, viewer) {
  const box = $('reroll-box');
  box.replaceChildren(el('h3', { style: 'margin-top:0' }, 'カードの引き直し'));
  const r = m.reroll;
  const pending = app.outbox.get('reroll');
  const asked = r.request || (pending ? { kind: pending.body.kind } : null);
  box.hidden = m.phase !== 'setting'; // 引き直せるのは設定フェーズの間だけ
  if (box.hidden) return;
  if (r.used) {
    box.append(el('p', {}, '引き直しは使いました（1回だけです）。'));
    return;
  }
  if (asked) {
    box.append(el('p', {}, el('span', { class: 'tag wait' }, `先生の返事を待っています（${REROLL_LABELS[asked.kind] || ''}）`)));
    return;
  }
  if (app.lastReroll && r.denied.includes(app.lastReroll)) {
    box.append(el('p', { class: 'banner' }, '先生が引き直しを断りました。このカードで考えてみましょう。'));
  }
  if (viewer) {
    box.append(el('p', { class: 'muted' }, '引き直しは、チーム端末から先生にたのめます（1回だけ）。'));
    return;
  }
  const sel = el('select', { id: 'reroll-kind', 'aria-label': '引き直すカード' },
    rerollKindsFor(m).map((k) => el('option', { value: k }, REROLL_LABELS[k])));
  box.append(
    el('p', {}, 'どうしても考えにくいカードがあるときは、先生の許可をもらって1回だけ引き直せます。'),
    el('p', { class: 'row' }, sel,
      el('button', { type: 'button', class: 'secondary', id: 'reroll-btn', disabled: !isOwner(), onclick: requestReroll },
        '引き直しをたのむ')));
}

function requestReroll() {
  const kind = $('reroll-kind').value;
  if (!window.confirm(`${REROLL_LABELS[kind]}の引き直しを、先生にたのみますか？\n引き直しは1回だけです。`)) return;
  const req = newId();
  app.lastReroll = req;
  queue('reroll', 'reroll', { device: app.device, kind, req });
  renderReroll(app.mine, false);
}

function buildStages(m) {
  const fields = fieldsFor(m);
  for (const stage of [1, 2, 3]) {
    const box = $(`stage${stage}`);
    box.replaceChildren(
      el('h3', {}, `段階${stage}　${STAGES[stage].name}`),
      el('p', { class: 'when' }, STAGES[stage].when),
    );
    if (stage === 1 && !m.deal.ship) {
      box.append(el('p', {}, '母星で迎える側なので、宇宙船はありません。相手の宇宙船を観測するのを待ちます。'));
      continue;
    }
    if (stage === 2) box.append(el('p', { class: 'muted', id: 'stage2-card' }));
    const kind = { 1: 'ship', 2: 'alien' }[stage];
    if (kind) {
      box.append(el('div', { class: 'art' },
        el('div', { id: `art-${kind}` }),
        el('button', { type: 'button', class: 'secondary', id: `draw-${kind}`, onclick: () => { drawArt(kind); } }, '絵をかく')));
    }
    for (const f of fields.filter((x) => x.stage === stage)) box.append(fieldBlock(f));
  }
}

function fieldBlock(f) {
  const id = `f-${f.id}`;
  const input = f.single
    ? el('input', { type: 'text', id, maxlength: String(f.max), 'data-field': f.id, autocomplete: 'off' })
    : el('textarea', { id, maxlength: String(f.max), rows: f.max > 150 ? '4' : '2', 'data-field': f.id });
  input.addEventListener('input', () => onFieldInput(f, input));
  const presets = f.presets
    ? el('div', { class: 'presets' }, f.presets.map((p) => el('button', {
      type: 'button',
      class: 'secondary',
      'data-preset': f.id,
      onclick: () => {
        if (input.disabled) return;
        input.value = p;
        onFieldInput(f, input);
      },
    }, p)))
    : null;
  return el('div', { class: 'field' },
    el('label', { for: id }, f.label),
    f.help ? el('small', { class: 'help' }, f.help) : null,
    presets,
    input,
    el('small', { class: 'count', id: `c-${f.id}` }));
}

function updateCount(f, value) {
  const c = $(`c-${f.id}`);
  if (!c) return;
  const n = textLength(value);
  c.textContent = `${n}/${f.max}文字`;
  c.classList.toggle('over', n > f.max);
}

function onFieldInput(f, input) {
  const L = app.local;
  if (!L || !app.mine) return;
  if (!L.sheet) L.sheet = { rev: 0, fields: {} };
  L.sheet.fields = { ...L.sheet.fields, [f.id]: input.value };
  app.dirty = true;
  updateCount(f, input.value);
  saveLocal();
  clearTimeout(app.sheetTimer);
  app.sheetTimer = setTimeout(() => { commitSheet(); refreshSetting(); }, SHEET_SAVE_MS);
  refreshSaveState();
}

// 書きかけを確定して（版を上げて）ホストへ送る。
function commitSheet() {
  clearTimeout(app.sheetTimer);
  const L = app.local;
  const m = app.mine;
  if (!app.dirty || !L || !L.sheet || !m) {
    app.dirty = false;
    return;
  }
  app.dirty = false;
  const fields = {};
  for (const f of fieldsFor(m)) fields[f.id] = cleanText(L.sheet.fields[f.id], f.max, f);
  const rev = Math.max(Date.now(), L.sheet.rev + 1, (m.sheet ? m.sheet.rev : 0) + 1);
  L.sheet = { rev, fields };
  saveLocal();
  queue('sheet', 'sheet', { device: app.device, rev, fields });
}

// 表示する絵：チーム端末では、下書きとホストの版の新しいほう（確定したあとはホストの版）。
function displayArt(kind) {
  const m = app.mine;
  if (!m) return null;
  const host = hostArt(kind);
  if (app.me.role !== 'team' || !app.local) return host;
  const loc = app.local.art[kind];
  if (m.locked12) {
    const want = m.art[kind] || 0;
    if (host && host.rev === want) return host;
    return loc && loc.rev === want ? loc : host;
  }
  if (!loc) return host;
  if (!host) return loc;
  return loc.rev >= host.rev ? loc : host;
}

async function drawArt(kind) {
  const stage = kind === 'ship' ? 1 : 2;
  if (!app.mine || !canEdit(app.mine, stage)) return;
  const cur = displayArt(kind);
  const data = await openPad({ title: ART_TITLES[kind], data: cur ? cur.data : null });
  if (!data) return;
  const m = app.mine;
  const L = app.local;
  if (!m || !L || !canEdit(m, stage)) {
    window.alert('いまは絵を変えられないため、保存できませんでした。');
    return;
  }
  const rev = Math.max(Date.now(), (L.art[kind] ? L.art[kind].rev : 0) + 1, (m.art[kind] || 0) + 1);
  L.art[kind] = { rev, data };
  saveLocal();
  queue(`art:${kind}`, 'art', { device: app.device, kind, rev, data });
  refreshSetting();
}

function updateStages(m, viewer) {
  const values = (viewer ? m.sheet && m.sheet.fields : app.local && app.local.sheet && app.local.sheet.fields) || {};
  const fields = fieldsFor(m);
  for (const f of fields) {
    const input = $(`f-${f.id}`);
    if (!input) continue;
    input.disabled = !canEdit(m, f.stage);
    const v = typeof values[f.id] === 'string' ? values[f.id] : '';
    if (document.activeElement !== input && input.value !== v) input.value = v;
    updateCount(f, input.value);
  }
  for (const b of document.querySelectorAll('#set-body [data-preset]')) {
    const f = fields.find((x) => x.id === b.dataset.preset);
    b.disabled = !f || !canEdit(m, f.stage);
    b.hidden = viewer;
  }
  const card2 = $('stage2-card');
  if (card2) card2.textContent = `外見カード：${cardName('appearance', m.deal.appearance)}`;
  for (const kind of ART_KINDS) {
    const box = $(`art-${kind}`);
    if (!box) continue;
    const a = displayArt(kind);
    const sig = a ? String(a.rev) : 'none';
    if (box.dataset.sig !== sig) {
      box.replaceChildren(artThumb(a ? a.data : null, ART_TITLES[kind]));
      box.dataset.sig = sig;
    }
    const btn = $(`draw-${kind}`);
    btn.hidden = viewer;
    btn.disabled = !canEdit(m, kind === 'ship' ? 1 : 2);
    btn.textContent = a && !isEmptyDrawing(a.data) ? '絵をかき直す' : '絵をかく';
  }
}

// 段階1・2でそろっていないもの
function missing12(m) {
  const v = (id) => ((app.local && app.local.sheet && app.local.sheet.fields[id]) || '').trim() !== '';
  const drawn = (kind) => {
    const a = displayArt(kind);
    return !!a && !isEmptyDrawing(a.data);
  };
  const out = [];
  if (m.deal.ship) {
    if (!drawn('ship')) out.push('宇宙船の絵');
    if (!v('shipDesc')) out.push('宇宙船の説明');
  }
  if (!drawn('alien')) out.push('異星人の姿の絵');
  if (!v('alienDesc')) out.push('異星人の見た目の説明');
  return out;
}

function renderReview(m, viewer) {
  const box = $('review-box');
  box.replaceChildren(el('h3', { style: 'margin-top:0' }, '先生の確認（段階1と2）'));
  const r = m.review;
  const pending = app.outbox.get('review');
  box.dataset.status = r.status;
  if (m.phase !== 'setting') {
    box.append(el('p', {}, r.status === 'ok'
      ? '✓ 先生の確認が済み、段階1と2は確定しました。'
      : '設定フェーズが終わったので、段階1と2は確定しました。'));
    return;
  }
  if (pending) {
    box.append(el('p', {}, el('span', { class: 'tag wait' }, pending.kind === 'submit' ? '先生に送っています…' : '取り下げています…')));
    return;
  }
  if (r.status === 'waiting') {
    box.append(el('p', {}, '先生の確認待ちです。確認が終わるまで、段階1と2は直せません（段階3は書けます）。'));
    if (!viewer) {
      box.append(el('p', {}, el('button', { type: 'button', class: 'secondary', id: 'withdraw-btn', onclick: withdrawReview },
        '取り下げて直す')));
    }
    return;
  }
  if (r.status === 'ok') {
    box.append(el('p', { class: 'big-check' }, '✓ 先生の確認が済みました'),
      el('p', {}, '段階1と2は、このまま相手に見せます。'));
    return;
  }
  if (r.status === 'redo') {
    box.append(el('p', { class: 'banner', id: 'review-note' },
      `先生から：「${r.note || '書き直してください'}」　直したら、もう一度見てもらいましょう。`));
  }
  if (viewer) {
    box.append(el('p', { class: 'muted' }, REVIEW_LABELS[r.status]));
    return;
  }
  const missing = missing12(m);
  const busy = savingNow();
  box.append(
    el('p', {}, missing.length
      ? `そろっていないもの：${missing.join('、')}`
      : '段階1と2がそろいました。相手に見せる前に、先生に見てもらいましょう。'),
    el('p', { class: 'row' },
      el('button', { type: 'button', id: 'submit-btn', disabled: missing.length > 0 || busy || !isOwner(), onclick: submitReview },
        '先生に見てもらう'),
      busy && missing.length === 0 ? el('small', { class: 'muted' }, '保存が終わるのを待っています…') : null),
  );
}

function submitReview() {
  commitSheet();
  if (!window.confirm('段階1と2を、先生に見てもらいますか？\n確認が終わるまで、段階1と2は直せません。')) return;
  const L = app.local;
  const rev = (k) => (L.art[k] ? L.art[k].rev : 0);
  queue('review', 'submit', {
    device: app.device,
    req: newId(),
    revs: { sheet: L.sheet ? L.sheet.rev : 0, ship: rev('ship'), alien: rev('alien') },
  });
  refreshSetting();
}

function withdrawReview() {
  queue('review', 'withdraw', { device: app.device, req: newId() });
  refreshSetting();
}

function refreshSaveState() {
  const box = $('save-state');
  if (!box || !app.mine || $('screen-setting').hidden) return;
  box.replaceChildren();
  if (app.me.role !== 'team') {
    box.append(el('span', { class: 'muted' }, 'チーム端末が書いた内容です（この端末は見るだけ）。'));
    return;
  }
  if (savingNow()) {
    const online = app.link && app.link.onlineCount > 0 && app.host.isOnline('host');
    box.append(el('span', { class: 'tag wait' }, online
      ? '保存しています…'
      : 'この端末に保存しました。つながったら先生の端末に送ります。'));
  } else if (app.mine.sheet || app.mine.art.ship || app.mine.art.alien) {
    box.append(el('span', { class: 'tag ok' }, '✓ 先生の端末にも保存しました'));
  } else {
    box.append(el('span', { class: 'muted' }, '書いたものは、この端末と先生の端末に保存されます。'));
  }
}

// ---- はじめ -----------------------------------------------------------------

async function boot() {
  $('ver').textContent = `通信の版 ${PROTOCOL_VERSION}`;
  $('code-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = normalizeCode($('code-input').value);
    if (!/^\d{6}$/.test(code)) {
      $('code-error').textContent = '6けたの数字を入れてください。';
      return;
    }
    const saved = loadSession();
    connect(code, saved && saved.code === code ? saved : null);
  });
  $('connecting-cancel').addEventListener('click', () => showCode());
  $('choose-back').addEventListener('click', () => { clearSession(); showCode(); });
  $('lobby-wait-cancel').addEventListener('click', () => resetToChoose());
  $('greet-btn').addEventListener('click', () => { sendGreet(); });
  $('leave-btn').addEventListener('click', () => { leave(); });
  $('set-leave').addEventListener('click', () => { leave(); });
  $('play-leave').addEventListener('click', () => { leave(); });
  $('play-sheet').addEventListener('click', () => {
    commitPlayNotes();
    app.viewSheet = true;
    if (app.state && app.status) showPhase(app.status);
    scrollTo(0, 0);
  });
  $('set-back').addEventListener('click', () => {
    app.viewSheet = false;
    if (app.state && app.status) showPhase(app.status);
    scrollTo(0, 0);
  });
  playInit({
    app,
    store,
    queue,
    pending: (key) => app.outbox.has(key),
    isOwner,
    sendHelloSoon,
    refresh: () => refreshView(),
    renderReveal,
  });
  revealInit({ app, sendHelloSoon, noteField, updateNotes });
  // ページを閉じる・隠すときは、書きかけを下書きに入れる
  addEventListener('pagehide', () => { commitSheet(); commitPlayNotes(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { commitSheet(); commitPlayNotes(); }
  });
  onVisible(() => {
    if (!app.link) return;
    app.link.nudge();
    sendHelloSoon(500);
  });

  if (!(globalThis.crypto && globalThis.crypto.subtle)) {
    message('この画面では使えません', 'アドレスが https:// で始まるページで開いてください。');
    return;
  }
  try {
    app.mqtt = await loadMqtt();
  } catch (err) {
    message('通信の部品を読み込めませんでした',
      `ページを再読み込みしてください。直らないときは、フィルタや拡張機能で止められていないか確かめてください。（${errText(err)}）`,
      { label: '再読み込み', fn: () => location.reload() });
    return;
  }
  app.device = deviceId();
  $('device-label').textContent = `この端末の番号：${shortDevice(app.device)}`;
  $('set-device').textContent = `この端末の番号：${shortDevice(app.device)}`;
  $('play-device').textContent = `この端末の番号：${shortDevice(app.device)}`;
  pruneDrafts();

  const hashCode = codeFromHash(location.hash);
  if (hashCode) history.replaceState(null, '', location.pathname + location.search); // 番号をアドレスに残さない
  const session = loadSession();
  if (hashCode && (!session || session.code !== hashCode)) {
    connect(hashCode, null);
  } else if (session) {
    connect(session.code, session);
  } else {
    showCode();
  }
}

boot();
