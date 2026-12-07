import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { RoomLink } from '../shared/link.js';
import { open, seal } from '../shared/crypto.js';
import { envelope } from '../shared/protocol.js';
import { PROTOCOL_VERSION } from '../shared/version.js';
import { qrSvg, joinUrl, codeFromHash } from '../shared/qr.js';

// 送ったものを、同じサーバーにつないだ全員へ配る、小さなまねのサーバー。
function fakeServers() {
  const subs = []; // { client, filter }
  const retained = new Map();
  const match = (filter, topic) => {
    const f = filter.split('/');
    const t = topic.split('/');
    if (f.length !== t.length) return false;
    return f.every((x, i) => x === '+' || x === t[i]);
  };
  const mqtt = {
    clients: [],
    connect(url, options) {
      const c = new EventEmitter();
      c.url = url;
      c.options = options;
      c.subscribe = (filter) => {
        subs.push({ client: c, filter });
        for (const [topic, payload] of retained) {
          if (match(filter, topic)) setImmediate(() => c.emit('message', topic, payload, { retain: true }));
        }
      };
      c.unsubscribe = () => {};
      c.publish = (topic, payload, opts, cb) => {
        const buf = Buffer.from(payload);
        if (opts.retain) {
          if (buf.length === 0) retained.delete(topic);
          else retained.set(topic, buf);
        }
        for (const s of subs) {
          if (match(s.filter, topic)) setImmediate(() => s.client.emit('message', topic, buf, { retain: false }));
        }
        if (cb) cb();
      };
      c.end = () => {};
      c.reconnect = () => {};
      mqtt.clients.push(c);
      setImmediate(() => c.emit('connect'));
      return c;
    },
  };
  return { mqtt, retained };
}

const BROKERS = [{ id: 'one', host: 'one.example', port: 443, path: '/mqtt' }];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function collect(link, type) {
  const got = [];
  link.addEventListener(type, (e) => got.push(e.detail));
  return got;
}

test('同じ参加番号どうしで、暗号化した通信をやり取りできる', async () => {
  const { mqtt } = fakeServers();
  const host = await new RoomLink({ mqtt, brokers: BROKERS, from: 'host' }).open('123456');
  const team = await new RoomLink({ mqtt, brokers: BROKERS, from: 'dev1' }).open('123456');
  assert.equal(host.t.state, team.t.state);
  const got = collect(team, 'envelope');
  team.subscribe(team.t.state);
  host.start();
  team.start();
  assert.equal(await team.waitOnline(1000), true);
  await wait(5);
  const { env, sent } = await host.send(host.t.state, 'state', { phase: 'lobby' }, { retain: true });
  assert.equal(sent, 1);
  await wait(20);
  assert.equal(got.length, 1);
  assert.equal(got[0].env.id, env.id);
  assert.equal(got[0].env.from, 'host');
  assert.deepEqual(got[0].env.body, { phase: 'lobby' });
  assert.equal(got[0].first, true);
  assert.equal(got[0].mismatch, false);
});

test('あとから来た端末は保持データを受け取る。同じ通信の2回目は first=false', async () => {
  const { mqtt } = fakeServers();
  const host = await new RoomLink({ mqtt, brokers: BROKERS, from: 'host' }).open('123456');
  host.start();
  await host.waitOnline(1000);
  const packed = await host.pack(host.t.state, 'state', { n: 1 });
  host.sendBytes(host.t.state, packed.bytes, { retain: true });

  const team = await new RoomLink({ mqtt, brokers: BROKERS, from: 'dev1' }).open('123456');
  const got = collect(team, 'envelope');
  team.subscribe(team.t.state);
  team.start();
  await wait(20);
  assert.equal(got.length, 1);
  assert.equal(got[0].retain, true);
  host.sendBytes(host.t.state, packed.bytes, { retain: true }); // 送り直し
  await wait(20);
  assert.equal(got.length, 2);
  assert.equal(got[1].first, false);
});

test('ちがう参加番号の通信は開けず、無視する', async () => {
  const { mqtt } = fakeServers();
  const a = await new RoomLink({ mqtt, brokers: BROKERS, from: 'a' }).open('111111');
  const b = await new RoomLink({ mqtt, brokers: BROKERS, from: 'b' }).open('222222');
  const raw = collect(b, 'raw');
  const got = collect(b, 'envelope');
  b.subscribe(a.t.state); // わざと相手の宛先を購読しても
  a.start();
  b.start();
  await wait(5);
  await a.send(a.t.state, 'state', { x: 1 });
  await wait(20);
  assert.equal(raw.length, 1);
  assert.equal(got.length, 0);
});

test('保持データを消すと、購読している端末に「空」が届く', async () => {
  const { mqtt, retained } = fakeServers();
  const host = await new RoomLink({ mqtt, brokers: BROKERS, from: 'host' }).open('123456');
  const team = await new RoomLink({ mqtt, brokers: BROKERS, from: 'dev1' }).open('123456');
  const empty = collect(team, 'empty');
  team.subscribe(team.t.state);
  host.start();
  team.start();
  await wait(5);
  await host.send(host.t.state, 'state', {}, { retain: true });
  assert.equal(retained.size, 1);
  host.clearRetained(host.t.state);
  await wait(20);
  assert.equal(retained.size, 0);
  assert.equal(empty.length, 1);
});

test('版のちがう封筒には mismatch がつく', async () => {
  const { mqtt } = fakeServers();
  const host = await new RoomLink({ mqtt, brokers: BROKERS, from: 'host' }).open('123456');
  const team = await new RoomLink({ mqtt, brokers: BROKERS, from: 'dev1' }).open('123456');
  const got = collect(team, 'envelope');
  team.subscribe(team.t.state);
  host.start();
  team.start();
  await wait(5);
  const env = { ...envelope('state', {}, 'host'), v: PROTOCOL_VERSION + 1 };
  host.sendBytes(host.t.state, await seal(host.key, host.t.state, env));
  await wait(20);
  assert.equal(got[0].mismatch, true);
});

test('遺言は、参加番号の鍵で暗号化した bye になる', async () => {
  const { mqtt } = fakeServers();
  const team = await new RoomLink({ mqtt, brokers: BROKERS, from: 'dev1' }).open('123456', {
    will: { type: 'bye', body: { inst: 'i1' } },
  });
  team.start();
  await wait(5);
  const will = mqtt.clients[0].options.will;
  assert.equal(will.topic, team.t.presence);
  const env = await open(team.key, team.t.presence, will.payload);
  assert.equal(env.type, 'bye');
  assert.deepEqual(env.body, { inst: 'i1' });
});

test('QRコードと参加ページのアドレス', () => {
  const svg = qrSvg('https://xin1zu2zhai1.github.io/FCSEEE/#c=123456');
  assert.match(svg, /^<svg [^>]*viewBox="0 0 \d+ \d+"/);
  assert.ok(svg.includes('<path d="M'));
  assert.equal(joinUrl('https://x.example/FCSEEE/', '012345'), 'https://x.example/FCSEEE/#c=012345');
  assert.equal(joinUrl('http://localhost:8000/FCSEEE/', '012345', '?brokers=ws://a'), 'http://localhost:8000/FCSEEE/?brokers=ws://a#c=012345');
  assert.equal(codeFromHash('#c=012345'), '012345');
  assert.equal(codeFromHash('#x=1&c=012345'), '012345');
  assert.equal(codeFromHash('#c=12345'), null);
  assert.equal(codeFromHash(''), null);
});
