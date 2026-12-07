import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { MultiBroker } from '../shared/net.js';

// mqtt.js の代わり。接続・購読・送信を記録するだけ。
function fakeMqtt() {
  const clients = [];
  return {
    clients,
    connect(url, options) {
      const c = new EventEmitter();
      c.url = url;
      c.options = options;
      c.subscribed = [];
      c.published = [];
      c.ended = false;
      c.reconnects = 0;
      c.subscribe = (topic, opts) => { c.subscribed.push([topic, opts.qos]); };
      c.unsubscribe = (topic) => { c.subscribed = c.subscribed.filter(([t]) => t !== topic); };
      c.publish = (topic, payload, opts, cb) => { c.published.push({ topic, payload, opts }); if (cb) cb(); };
      c.end = () => { c.ended = true; };
      c.reconnect = () => { c.reconnects += 1; };
      clients.push(c);
      return c;
    },
  };
}

const BROKERS = [
  { id: 'a', host: 'a.example', port: 443, path: '/mqtt' },
  { id: 'b', host: 'b.example', port: 8084, path: '/mqtt', username: 'u', password: 'p' },
];

test('全サーバーにつなぎ、つながったところへだけ送る', () => {
  const mqtt = fakeMqtt();
  const net = new MultiBroker({ mqtt, brokers: BROKERS });
  net.start();
  assert.equal(mqtt.clients.length, 2);
  assert.equal(mqtt.clients[0].url, 'wss://a.example:443/mqtt');
  assert.equal(mqtt.clients[1].options.username, 'u');
  assert.notEqual(mqtt.clients[0].options.clientId, mqtt.clients[1].options.clientId);

  mqtt.clients[0].emit('connect');
  assert.equal(net.onlineCount, 1);
  assert.equal(net.publish('t', new Uint8Array([1]), { retain: true }), 1);
  assert.equal(mqtt.clients[0].published[0].opts.retain, true);
  assert.equal(mqtt.clients[1].published.length, 0);
});

test('購読はつながったとき（つなぎ直したときも）に行う', () => {
  const mqtt = fakeMqtt();
  const net = new MultiBroker({ mqtt, brokers: BROKERS });
  net.start();
  net.subscribe('room/state');
  const c = mqtt.clients[0];
  assert.deepEqual(c.subscribed, []);
  c.emit('connect');
  assert.deepEqual(c.subscribed, [['room/state', 1]]);
  c.emit('offline');
  c.emit('reconnect');
  c.emit('connect');
  assert.equal(c.subscribed.length, 2);
});

test('受信には、どのサーバーから届いたかがつく', () => {
  const mqtt = fakeMqtt();
  const net = new MultiBroker({ mqtt, brokers: BROKERS });
  const got = [];
  net.addEventListener('message', (e) => got.push(e.detail));
  net.start();
  mqtt.clients[1].emit('message', 'room/state', Buffer.from([7, 8]), { retain: true });
  assert.equal(got.length, 1);
  assert.equal(got[0].brokerId, 'b');
  assert.equal(got[0].retain, true);
  assert.ok(got[0].payload instanceof Uint8Array);
  assert.deepEqual(Array.from(got[0].payload), [7, 8]);
});

test('状態の移り変わり', () => {
  const mqtt = fakeMqtt();
  const net = new MultiBroker({ mqtt, brokers: BROKERS });
  let last = null;
  net.addEventListener('status', (e) => { last = e.detail; });
  net.start();
  assert.deepEqual(last.map((s) => s.state), ['connecting', 'connecting']);
  const c = mqtt.clients[0];
  c.emit('connect');
  assert.equal(last[0].state, 'online');
  c.emit('close');
  assert.equal(last[0].state, 'offline');
  c.emit('reconnect');
  assert.equal(last[0].state, 'connecting');
  assert.equal(last[0].attempts, 2);
  c.emit('error', new Error('boom'));
  assert.equal(last[0].error, 'boom');
  net.stop();
  assert.deepEqual(last.map((s) => s.state), ['stopped', 'stopped']);
  assert.equal(c.ended, true);
  c.emit('reconnect'); // 止めたあとの知らせは無視する
  assert.equal(net.statuses()[0].state, 'stopped');
});

test('接続テスト用（再接続しない）は、切れたら failed', async () => {
  const mqtt = fakeMqtt();
  const net = new MultiBroker({ mqtt, brokers: BROKERS, reconnect: false });
  net.start();
  assert.equal(mqtt.clients[0].options.reconnectPeriod, 0);
  mqtt.clients[0].emit('close');
  assert.equal(net.statuses()[0].state, 'failed');
  await assert.rejects(net.publishTo('a', 't', new Uint8Array([1])));
  mqtt.clients[1].emit('connect');
  await net.publishTo('b', 't', new Uint8Array([1]));
  assert.equal(mqtt.clients[1].published.length, 1);
});

test('画面に戻ったとき、切れているサーバーだけつなぎ直す', () => {
  const mqtt = fakeMqtt();
  const net = new MultiBroker({ mqtt, brokers: BROKERS });
  net.start();
  mqtt.clients[0].emit('connect');
  mqtt.clients[0].emit('offline');
  net.nudge();
  assert.equal(mqtt.clients[0].reconnects, 1);
  assert.equal(mqtt.clients[1].reconnects, 0); // 接続中のものはそのまま
});

test('遺言メッセージをつなぐたびに作る', () => {
  const mqtt = fakeMqtt();
  let n = 0;
  const net = new MultiBroker({ mqtt, brokers: BROKERS, will: () => ({ topic: 'p', payload: new Uint8Array([n += 1]), qos: 1, retain: false }) });
  net.start();
  assert.equal(n, 2);
  assert.equal(mqtt.clients[0].options.will.topic, 'p');
});

test('mqtt.js がないときは止める', () => {
  assert.throws(() => new MultiBroker({ mqtt: null, brokers: BROKERS }), /mqtt\.js/);
});
