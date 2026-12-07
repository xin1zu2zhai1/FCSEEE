// チーム端末（と閲覧端末）の画面：参加番号 → グループとチームを選ぶ → 練習のあいさつ → 待つ。
//
// 通信のしくみ
//   - ホストの「進行状態（state）」を受け取り（保持つき）、自分が担当になれたか、あいさつが届いたかを知る。
//   - つながるたび・1分ごと・ホストに頼まれたとき（rollcall）に名乗る（hello）。
//   - 切れたときは、サーバーが遺言（bye）をホストへ送る。
//   - あいさつは、ホストの進行状態に載るまで5秒ごとに送り直す。

import { resolveBrokers } from '../shared/brokers.js';
import { RoomLink, loadMqtt } from '../shared/link.js';
import { newId, parseSlot } from '../shared/protocol.js';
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

const store = createStore('fcseee-team');
// タブごとの保存（同じブラウザで2つのチームを開いて試すときに、混ざらないように）
const tabStore = createStore('fcseee-team', (() => { try { return globalThis.sessionStorage || null; } catch { return null; } })());

// つないだ直後は、ホストからの便りを待つ（その間は「×」と出さない）
const HOST_GRACE_MS = 10 * 1000;

const SCREENS = ['screen-code', 'screen-connecting', 'screen-choose', 'screen-lobby', 'screen-message'];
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
  link.addEventListener('empty', (e) => { if (e.detail.topic === link.t.state) roomClosed(); });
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
  if (app.link) app.link.stop();
  app.link = null;
  renderStatus();
}

function startTimers() {
  app.timers.push(setInterval(() => sendHello(), HEARTBEAT_MS));
  app.timers.push(setInterval(() => { renderStatus(); if (app.greet && !app.greet.done) renderGreet(); }, 5000));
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
  }
}

async function sendHello() {
  const link = app.link;
  if (!link || !link.t || link.onlineCount === 0) return;
  const m = app.me;
  try {
    await link.send(link.t.presence, 'hello', {
      inst: app.inst, device: app.device, role: m.role, slot: m.slot, want: m.role === 'team', req: m.req,
    });
  } catch { /* 次の名乗りにまかせる */ }
}

function sendHelloSoon(delay = 300) {
  clearTimeout(app.helloTimer);
  app.helloTimer = setTimeout(() => sendHello(), delay);
}

function roomClosed() {
  clearSession();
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
  switch (status) {
    case 'owner':
      app.me.wasOwner = true;
      saveSession();
      if (app.greet && !app.greet.done && st.teams[app.me.slot].greet?.id === app.greet.env.id) stopGreet(true);
      renderLobby(status);
      keepAwakeOnce();
      break;
    case 'viewer':
      saveSession();
      renderLobby(status);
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
