// 接続テスト画面。
// 5つの公開MQTTサーバーそれぞれについて、次を調べて「この端末・このネットワークで使えるか」を判定する。
//   接続        … つながるか
//   往復        … 送った通信が戻ってくるか、その時間
//   大きいデータ … 約30KB（本番の上限）が通るか
//   保持        … あとからつないだ端末に最新の状態を渡すしくみ（retain）が使えるか
// つながらなかったサーバーは、WebSocket だけで届くかも調べて、
// 「途中で止められている」のか「サーバーが応答しない」のかの見当をつける。

import { resolveBrokers, brokerUrl } from '../shared/brokers.js';
import { MultiBroker } from '../shared/net.js';
import { checkTopic } from '../shared/protocol.js';
import { randomKey, seal, open, toHex, randomBytes } from '../shared/crypto.js';
import { diagnose } from '../shared/device.js';
import { APP_NAME, PROTOCOL_VERSION, MAX_MESSAGE_BYTES } from '../shared/version.js';

window.__fcseeeCheck = true;

const CONNECT_WAIT_MS = 12000; // 1つのサーバーにつながるまで待つ時間
const PING_TRIES = 3; // 小さい通信を送る回数（購読が間に合わない場合に備えて）
const PING_WAIT_MS = 3000;
const BIG_WAIT_MS = 10000;
const ACK_WAIT_MS = 5000; // サーバーが受け取ったという返事を待つ時間
const RETAIN_WAIT_MS = 5000;
const PROBE_WAIT_MS = 8000; // WebSocket だけで届くかを待つ時間
const SLOW_MS = 1500; // これより遅い往復は「遅い」と伝える

const $ = (id) => document.getElementById(id);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

let current = null; // 実行中のテスト
let lastReport = '';

function errText(err) {
  return String(err && err.message ? err.message : err);
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('時間切れ')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(ms < 1000 ? 2 : 1)}秒`;
}

const names = (rows) => rows.map((r) => r.host).join('、');

// つながらなかったときの、WebSocket だけの確認の結果
const REACH_TEXT = {
  open: 'サーバーまでは届いていますが、サーバーが応答しません',
  error: '接続を断られました',
  timeout: 'サーバーまで届きません（応答なし）',
};

// ---- 表示 ---------------------------------------------------------------

function renderDevice(diag) {
  const items = [
    ['https で開いている', diag.secureContext, true],
    ['暗号化', diag.webCrypto, true],
    ['データの保存', diag.storage, true],
    ['画面を消さない機能', diag.wakeLock, false],
    ['ネットワーク', diag.online, true],
  ];
  const list = $('device');
  list.replaceChildren();
  for (const [label, ok, required] of items) {
    let tag;
    if (ok) tag = el('span', { class: 'tag ok' }, '○');
    else if (required) tag = el('span', { class: 'tag bad' }, '×');
    else tag = el('span', { class: 'tag warn' }, '×');
    const note = !ok && !required ? el('small', {}, '（なくても使えます。画面が消えたらタップして戻してください）') : '';
    list.append(el('li', {}, tag, ' ', label, ' ', note));
  }
  $('ua').textContent = diag.userAgent;
}

const WAIT = () => el('span', { class: 'tag wait' }, '…');

function connCell(r) {
  if (r.conn === 'ok') return el('span', { class: 'tag ok' }, 'OK');
  if (r.conn === 'fail') return el('span', { class: 'tag bad' }, 'つながらない');
  return el('span', { class: 'tag wait' }, 'しらべ中');
}

function rttCell(r) {
  if (r.rtt != null) {
    return el('span', { class: r.rtt > SLOW_MS ? 'tag warn' : 'tag ok' }, seconds(r.rtt));
  }
  if (r.echo === 'fail') return el('span', { class: 'tag bad' }, '戻らない');
  if (r.conn === 'fail') return '－';
  return WAIT();
}

function resultCell(value, failText) {
  if (value === 'ok') return el('span', { class: 'tag ok' }, 'OK');
  if (value === 'fail') return el('span', { class: 'tag bad' }, failText);
  if (value === 'skip') return '－';
  return WAIT();
}

function renderBrokers(rows) {
  const body = $('brokers');
  body.replaceChildren();
  for (const r of rows) {
    const name = el('td', {}, el('span', { class: 'host' }, `${r.host}:${r.port}`));
    if (r.conn === 'fail') {
      if (r.reach) name.append(el('br'), el('small', {}, REACH_TEXT[r.reach]));
      if (r.error) name.append(el('br'), el('small', { class: 'muted' }, r.error));
    }
    body.append(el('tr', {},
      name,
      el('td', {}, connCell(r)),
      el('td', { class: 'num' }, rttCell(r)),
      el('td', {}, resultCell(r.big, '届かない')),
      el('td', {}, resultCell(r.retain, '使えない')),
    ));
  }
}

function setVerdict(kind, title, detail) {
  const v = $('verdict');
  v.className = `verdict ${kind}`;
  v.replaceChildren(title);
  if (detail) v.append(el('small', {}, detail));
}

function renderHints(hints) {
  const list = $('hints');
  list.replaceChildren();
  for (const h of hints) {
    const li = el('li', {}, h.text);
    if (h.hosts) {
      const ul = el('ul', {});
      for (const host of h.hosts) ul.append(el('li', { class: 'host' }, host));
      li.append(ul);
    }
    list.append(li);
  }
  $('hints-section').hidden = hints.length === 0;
}

// ---- 判定 ---------------------------------------------------------------

function isUsable(r) {
  return r.conn === 'ok' && r.rtt != null && r.big === 'ok';
}

function judge({ diag, libError, rows }) {
  const usable = rows.filter(isUsable);
  const total = rows.length;
  const hints = [];
  let kind;
  let title;
  let detail;

  if (libError) {
    hints.push({ text: `通信用の部品を読み込めませんでした（${libError}）。広告ブロックなどの拡張機能や、学校のフィルタで止められていないか確かめてください。ページの再読み込みも試してください。` });
  }
  if (!diag.webCrypto || !diag.secureContext) {
    hints.push({ text: '暗号化の機能が使えません。アドレスが https:// で始まるページで開いてください。' });
  }
  if (!diag.online) {
    hints.push({ text: '端末がネットワークにつながっていないようです。Wi-Fi などを確かめてください。' });
  }

  const connected = rows.filter((r) => r.conn === 'ok');
  const failed = rows.filter((r) => r.conn === 'fail');
  // サーバーまでは届いたのに応答がない → サーバー側の不調
  const silent = failed.filter((r) => r.reach === 'open');
  // サーバーまで届かない → 途中で止められているか、サーバーが止まっている
  const unreached = failed.filter((r) => r.reach !== 'open');

  if (!libError && rows.length > 0 && connected.length === 0 && silent.length === 0) {
    hints.push({
      text: 'どの通信サーバーにもつながりませんでした。学校のネットワークのフィルタで止められている可能性があります。情報担当の方に、次の接続先への通信（WebSocket・TLS）を許可してもらってください。スマートフォンのテザリングなど別の回線で試すと、原因がネットワークかどうか確かめられます。',
      hosts: rows.map((r) => `${r.host}:${r.port}`),
    });
  } else if (unreached.length > 0) {
    const ok443 = connected.filter((r) => r.port === 443);
    const other = rows.filter((r) => r.port !== 443);
    const otherBlocked = other.length > 0 && other.every((r) => r.conn === 'fail' && r.reach !== 'open');
    if (ok443.length > 0 && otherBlocked) {
      hints.push({
        text: '443番以外のポートが止められているようです。いまは443番のサーバーで使えますが、余裕を持たせるには、情報担当の方に次の接続先への通信の許可をお願いしてください。',
        hosts: other.map((r) => `${r.host}:${r.port}`),
      });
    }
    const fail443 = unreached.filter((r) => r.port === 443);
    if (ok443.length > 0 && fail443.length > 0) {
      hints.push({ text: `${names(fail443)} は443番ですが、届きませんでした。サーバーが止まっているか、フィルタで止められている可能性があります。` });
    }
    hints.push({ text: '同じ端末をスマートフォンのテザリングなど別の回線につないでもう一度試すと、学校のネットワークで止められているのか、サーバーの不調なのかを見分けられます（別の回線ではつながる → 学校のネットワーク、別の回線でもつながらない → サーバーの不調）。' });
  }
  if (silent.length > 0) {
    hints.push({ text: `${names(silent)} は、サーバーまでは届きましたが応答がありませんでした。サーバー側の一時的な不調と考えられます（学校のネットワークの問題ではありません）。時間をおいてもう一度試してください。` });
  }

  const noEcho = rows.filter((r) => r.echo === 'fail');
  if (noEcho.length > 0) {
    hints.push({ text: `${names(noEcho)} はつながりましたが、送った通信が戻ってきませんでした。サーバーの混雑か、途中で止められている可能性があります。` });
  }
  const noBig = rows.filter((r) => r.rtt != null && r.big === 'fail');
  if (noBig.length > 0) {
    hints.push({ text: `${names(noBig)} では大きいデータ（絵など）が届きませんでした。` });
  }
  const noRetain = rows.filter((r) => r.retain === 'fail');
  const retainMissing = usable.length > 0 && !usable.some((r) => r.retain === 'ok');
  if (retainMissing) {
    hints.push({ text: '使えるサーバーのどれでも「保持」が使えませんでした。「保持」は、あとからつないだ端末やつなぎ直した端末に最新の状態を渡すしくみです。ホストがつながっていれば補えますが、つなぎ直したあと表示がそろうまで時間がかかることがあります。' });
  } else if (noRetain.length > 0) {
    hints.push({ text: `${names(noRetain)} では「保持」が使えませんでした。ほかのサーバーで補えます。` });
  }
  const rtts = usable.map((r) => r.rtt).sort((a, b) => a - b);
  if (rtts.length > 0 && rtts[0] > SLOW_MS) {
    hints.push({ text: `通信に時間がかかっています（往復 ${seconds(rtts[0])}）。使えますが、表示が遅れることがあります。` });
  }
  if (!diag.storage) {
    hints.push({ text: 'この端末ではデータを保存できません（プライベートブラウズや、保存を止める設定など）。使えますが、ページを再読み込みすると参加番号を入れ直す必要があります。' });
  }

  const blocked = libError || !diag.webCrypto || !diag.secureContext;
  if (blocked || usable.length === 0) {
    kind = 'bad';
    title = 'この端末・このネットワークでは使えません';
    detail = blocked ? '下の「わかったこと・対処」を見てください。' : `${total}つの通信サーバーのどれも使えませんでした。`;
  } else if (usable.length === 1) {
    kind = 'warn';
    title = '使えますが、余裕がありません';
    detail = `使える通信サーバーが${total}つのうち1つだけです。授業中にそのサーバーが止まると、通信できなくなります。`;
  } else if (!diag.storage || retainMissing) {
    kind = 'warn';
    title = '使えます（注意があります）';
    detail = `${total}つの通信サーバーのうち${usable.length}つが使えました。`;
  } else {
    kind = 'ok';
    title = 'この端末・このネットワークで使えます';
    detail = `${total}つの通信サーバーのうち${usable.length}つが使えました。`;
  }
  return { kind, title, detail, hints, usable: usable.length };
}

// ---- 結果の文章（コピー用） ---------------------------------------------

function makeReport({ diag, rows, result }) {
  const mark = (b) => (b ? '○' : '×');
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const lines = [
    `${APP_NAME} 接続テスト結果`,
    `日時: ${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`,
    `判定: ${result.title}（${rows.length}つ中${result.usable}つ使える）`,
    `ページ: ${location.origin}${location.pathname}`,
    `端末: ${diag.userAgent}`,
    `https ${mark(diag.secureContext)} / 暗号化 ${mark(diag.webCrypto)} / 保存 ${mark(diag.storage)} / 画面を消さない ${mark(diag.wakeLock)} / ネットワーク ${mark(diag.online)}`,
    '通信サーバー:',
  ];
  for (const r of rows) {
    let line;
    if (r.conn === 'ok') {
      const rtt = r.rtt != null ? `往復${seconds(r.rtt)}` : '戻らない';
      const big = r.big === 'ok' ? '大きいデータOK' : (r.big === 'fail' ? '大きいデータ届かない' : '－');
      const retain = r.retain === 'ok' ? '保持OK' : (r.retain === 'fail' ? '保持できない' : '－');
      line = `接続OK ${rtt} ${big} ${retain}`;
    } else {
      line = `接続できない${r.error ? `（${r.error}）` : ''}${r.reach ? ` WebSocket: ${REACH_TEXT[r.reach]}` : ''}`;
    }
    lines.push(`- ${r.host}:${r.port} ${line}`);
  }
  if (result.hints.length > 0) {
    lines.push('わかったこと:');
    for (const h of result.hints) lines.push(`- ${h.text}${h.hosts ? ` [${h.hosts.join(', ')}]` : ''}`);
  }
  lines.push(`（${APP_NAME} 通信の版 ${PROTOCOL_VERSION}）`);
  return lines.join('\n');
}

async function copyReport() {
  const area = $('report');
  let ok = false;
  try {
    await navigator.clipboard.writeText(lastReport);
    ok = true;
  } catch {
    area.value = lastReport;
    area.hidden = false;
    area.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
  }
  const msg = $('copied');
  msg.textContent = ok ? 'コピーしました' : '下の文章を選んでコピーしてください';
  msg.hidden = false;
  if (!ok) { area.value = lastReport; area.hidden = false; }
}

// ---- テスト本体 ---------------------------------------------------------

// 1つのサーバーが online か failed になるまで待つ。
function waitConnected(net, brokerId, ms) {
  return new Promise((resolve) => {
    const check = () => {
      const s = net.statuses().find((x) => x.id === brokerId);
      if (!s) return null;
      if (s.state === 'online') return 'online';
      if (s.state === 'failed' || s.state === 'stopped') return s.state;
      return null;
    };
    const first = check();
    if (first) { resolve(first); return; }
    const onStatus = () => {
      const st = check();
      if (st) { cleanup(); resolve(st); }
    };
    const timer = setTimeout(() => { cleanup(); resolve('timeout'); }, ms);
    function cleanup() {
      clearTimeout(timer);
      net.removeEventListener('status', onStatus);
    }
    net.addEventListener('status', onStatus);
  });
}

// 送った通信が、そのサーバーから戻ってくるのを待つ。戻った時刻か null を返す。
function waitEcho(run, brokerId, id, ms) {
  return new Promise((resolve) => {
    const key = `${brokerId}|${id}`;
    const timer = setTimeout(() => { run.pending.delete(key); resolve(null); }, ms);
    run.pending.set(key, (t) => { clearTimeout(timer); run.pending.delete(key); resolve(t); });
  });
}

// MQTT ではつながらなかったサーバーに、WebSocket だけでつないでみる。
//   open    … サーバーまでは届く（MQTT の応答がない＝サーバー側の不調）
//   error   … 断られた
//   timeout … 応答がない（途中で止められているか、サーバーが止まっている）
function probeWebSocket(url, ms) {
  return new Promise((resolve) => {
    let ws = null;
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (ws) ws.close(); } catch { /* 閉じるときの失敗は無視する */ }
      resolve(result);
    };
    const timer = setTimeout(() => done('timeout'), ms);
    try {
      ws = new WebSocket(url, 'mqtt');
    } catch {
      done('error');
      return;
    }
    ws.onopen = () => done('open');
    ws.onerror = () => done('error');
    ws.onclose = () => done('error');
  });
}

async function testBroker(run, row, render) {
  const state = await waitConnected(run.net, row.id, CONNECT_WAIT_MS);
  if (run.cancelled) return;
  if (state !== 'online') {
    row.conn = 'fail';
    const s = run.net.statuses().find((x) => x.id === row.id);
    row.error = (s && s.error) || (state === 'timeout' ? '時間切れ' : null);
    row.big = 'skip';
    row.retain = 'skip';
    render();
    row.reach = await probeWebSocket(brokerUrl(row.broker), PROBE_WAIT_MS);
    render();
    return;
  }
  row.conn = 'ok';
  render();

  // 小さい通信の往復
  for (let i = 0; i < PING_TRIES && row.rtt == null; i += 1) {
    const id = toHex(randomBytes(8));
    const payload = await run.encode({ id, kind: 'ping' });
    const echo = waitEcho(run, row.id, id, PING_WAIT_MS);
    const t0 = performance.now();
    run.net.publishTo(row.id, run.topic, payload, { qos: 1 }).catch((err) => { row.error = errText(err); });
    const t1 = await echo;
    if (run.cancelled) return;
    if (t1 != null) row.rtt = Math.max(1, Math.round(t1 - t0));
  }
  if (row.rtt == null) {
    row.echo = 'fail';
    row.big = 'skip';
    row.retain = 'skip';
    render();
    return;
  }
  render();

  // 大きいデータ：暗号化した本番の上限に近い大きさで送る。
  {
    const id = toHex(randomBytes(8));
    const pad = toHex(randomBytes(Math.floor((MAX_MESSAGE_BYTES - 200) / 2)));
    const payload = await run.encode({ id, kind: 'big', pad });
    const echo = waitEcho(run, row.id, id, BIG_WAIT_MS);
    run.net.publishTo(row.id, run.topic, payload, { qos: 1 }).catch((err) => { row.error = errText(err); });
    const t = await echo;
    if (run.cancelled) return;
    row.big = t != null ? 'ok' : 'fail';
    render();
  }

  // 保持：保持つきで送り、サーバーが受け取ってから購読して、届くかを見る。最後に消す。
  {
    const topic = `${run.topic}/r/${row.id}`;
    const id = toHex(randomBytes(8));
    const payload = await run.encode({ id, kind: 'retain' });
    try {
      await withTimeout(run.net.publishTo(row.id, topic, payload, { qos: 1, retain: true }), ACK_WAIT_MS);
    } catch { /* 返事がなくても、購読して確かめる */ }
    if (run.cancelled) return;
    const echo = waitEcho(run, row.id, id, RETAIN_WAIT_MS);
    run.net.subscribe(topic, 1);
    const t = await echo;
    if (run.cancelled) return;
    row.retain = t != null ? 'ok' : 'fail';
    render();
    try {
      await withTimeout(run.net.publishTo(row.id, topic, new Uint8Array(0), { qos: 1, retain: true }), ACK_WAIT_MS);
    } catch { /* 消せなくても、宛先は使い捨てなので害はない */ }
  }
}

async function loadMqtt() {
  const mod = await import('../vendor/mqtt.esm.js');
  const m = mod.default;
  if (m && typeof m.connect === 'function') return m;
  if (m && m.default && typeof m.default.connect === 'function') return m.default;
  throw new Error('connect がありません');
}

async function runTest() {
  if (current) {
    current.cancelled = true;
    if (current.net) current.net.stop();
  }
  const run = { cancelled: false, net: null, pending: new Map(), topic: checkTopic() };
  current = run;

  $('retry').disabled = true;
  $('copy').disabled = true;
  $('copied').hidden = true;
  $('report').hidden = true;
  $('hints-section').hidden = true;
  setVerdict('wait', 'しらべています…', '30秒ほどかかります。');

  const diag = diagnose();
  renderDevice(diag);

  const brokers = resolveBrokers();
  const rows = brokers.map((b) => ({
    id: b.id,
    host: b.host,
    port: b.port,
    broker: b,
    conn: 'wait',
    rtt: null,
    echo: null,
    big: 'wait',
    retain: 'wait',
    reach: null,
    error: null,
  }));
  let done = 0;
  const render = () => {
    if (run.cancelled) return;
    renderBrokers(rows);
    if (done < rows.length) setVerdict('wait', 'しらべています…', `${rows.length}つの通信サーバーのうち${done}つ終わりました。`);
  };
  render();

  // 暗号化が使えるなら本番と同じく暗号化して送る。使えない端末でも接続だけは調べる。
  if (diag.webCrypto) {
    const key = await randomKey();
    run.encode = (obj) => seal(key, run.topic, obj);
    run.decode = (bytes) => open(key, run.topic, bytes);
  } else {
    run.encode = async (obj) => encoder.encode(JSON.stringify(obj));
    run.decode = async (bytes) => { try { return JSON.parse(decoder.decode(bytes)); } catch { return null; } };
  }

  let libError = null;
  let mqtt = null;
  try {
    mqtt = await loadMqtt();
  } catch (err) {
    libError = errText(err);
  }

  if (mqtt) {
    try {
      run.net = new MultiBroker({ mqtt, brokers, reconnect: false, clientIdPrefix: 'fcseee_check' });
    } catch (err) {
      libError = errText(err);
    }
  }

  if (run.net) {
    run.net.addEventListener('message', async (e) => {
      const at = performance.now();
      const { brokerId, payload } = e.detail;
      const obj = await run.decode(payload);
      if (!obj || typeof obj.id !== 'string') return;
      const resolve = run.pending.get(`${brokerId}|${obj.id}`);
      if (resolve) resolve(at);
    });
    run.net.subscribe(run.topic, 1);
    run.net.start();
    await Promise.all(rows.map((row) => testBroker(run, row, render).finally(() => { done += 1; render(); })));
    run.net.stop();
  } else {
    for (const r of rows) { r.conn = 'fail'; r.big = 'skip'; r.retain = 'skip'; }
  }
  if (run.cancelled) return;

  renderBrokers(rows);
  const result = judge({ diag, libError, rows });
  setVerdict(result.kind, result.title, result.detail);
  renderHints(result.hints);
  lastReport = makeReport({ diag, rows, result });
  $('retry').disabled = false;
  $('copy').disabled = false;
  current = null;
}

$('ver').textContent = `通信の版 ${PROTOCOL_VERSION}`;
$('retry').addEventListener('click', () => { runTest(); });
$('copy').addEventListener('click', () => { copyReport(); });
window.addEventListener('unhandledrejection', (e) => {
  setVerdict('bad', 'テスト中に問題が起きました', errText(e.reason));
  $('retry').disabled = false;
});

runTest();
