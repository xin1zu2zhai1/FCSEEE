// 1つのルームとの通信。参加番号から鍵と宛先を作り、5つのサーバーへ同時につなぎ、
// 送るものは封筒に入れて暗号化し、届いたものは開いて渡す。ホストとチーム端末の両方が使う。
//
//   const link = new RoomLink({ mqtt, brokers, from: 'host' });
//   await link.open('123456', { will: { type: 'bye', body: { inst } } });
//   link.addEventListener('envelope', (e) => { e.detail.topic, e.detail.env, e.detail.first, ... });
//   link.subscribe(link.t.state); link.start();
//   await link.send(link.t.state, 'state', {...}, { retain: true });

import { MultiBroker } from './net.js';
import { deriveRoom, seal, open, normalizeCode } from './crypto.js';
import { topics, envelope, isEnvelope, SeenIds } from './protocol.js';
import { PROTOCOL_VERSION, MAX_MESSAGE_BYTES } from './version.js';

export class RoomLink extends EventTarget {
  constructor({ mqtt, brokers, from, clientIdPrefix = 'fcseee' }) {
    super();
    this.mqtt = mqtt;
    this.brokers = brokers;
    this.from = from;
    this.clientIdPrefix = clientIdPrefix;
    this.seen = new SeenIds();
    this.net = null;
    this.key = null;
    this.t = null;
    this.code = null;
  }

  // 参加番号から鍵と宛先を作り、接続の準備をする（まだつながない）。
  // will … つながりが切れたときにサーバーが代わりに送る知らせ { type, body }（任意）
  async open(code, { will = null } = {}) {
    this.code = normalizeCode(code);
    const { key, roomId } = await deriveRoom(this.code);
    this.key = key;
    this.t = topics(roomId);
    let willBytes = null;
    if (will) willBytes = await seal(key, this.t.presence, envelope(will.type, will.body, this.from));
    this.net = new MultiBroker({
      mqtt: this.mqtt,
      brokers: this.brokers,
      clientIdPrefix: this.clientIdPrefix,
      will: willBytes ? () => ({ topic: this.t.presence, payload: willBytes, qos: 1, retain: false }) : null,
    });
    this.net.addEventListener('status', (e) => this.#emit('status', e.detail));
    this.net.addEventListener('message', (e) => { this.#onMessage(e.detail); });
    return this;
  }

  start() {
    this.net.start();
  }

  stop() {
    if (this.net) this.net.stop();
  }

  statuses() {
    return this.net ? this.net.statuses() : [];
  }

  get onlineCount() {
    return this.net ? this.net.onlineCount : 0;
  }

  subscribe(topic) {
    this.net.subscribe(topic, 1);
  }

  unsubscribe(topic) {
    this.net.unsubscribe(topic);
  }

  // どれか1つのサーバーにつながるまで待つ。つながれば true。
  waitOnline(ms) {
    if (this.onlineCount > 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const onStatus = () => {
        if (this.onlineCount > 0) { cleanup(); resolve(true); }
      };
      const timer = setTimeout(() => { cleanup(); resolve(false); }, ms);
      const cleanup = () => {
        clearTimeout(timer);
        this.net.removeEventListener('status', onStatus);
      };
      this.net.addEventListener('status', onStatus);
    });
  }

  // 封筒を作って暗号化したもの（送り直し用に、同じものを何度でも送れる）。
  async pack(topic, type, body) {
    const env = envelope(type, body, this.from);
    const bytes = await seal(this.key, topic, env);
    if (bytes.length > MAX_MESSAGE_BYTES + 1024) throw new Error('通信が大きすぎます');
    return { env, bytes };
  }

  // 送る。つながっているサーバーの数と、封筒を返す。
  async send(topic, type, body, { retain = false } = {}) {
    const { env, bytes } = await this.pack(topic, type, body);
    const sent = this.net.publish(topic, bytes, { qos: 1, retain });
    return { env, sent };
  }

  sendBytes(topic, bytes, { retain = false } = {}) {
    return this.net.publish(topic, bytes, { qos: 1, retain });
  }

  // 保持データを消す（ルームを閉じるとき）。
  clearRetained(topic) {
    return this.net.publish(topic, new Uint8Array(0), { qos: 1, retain: true });
  }

  // 画面に戻ったときなど、切れているサーバーへすぐ再接続を試す。
  nudge() {
    if (this.net) this.net.nudge();
  }

  async #onMessage({ topic, payload, retain, brokerId }) {
    if (payload.length === 0) {
      // 保持データが消された（ルームが閉じられた）
      this.#emit('empty', { topic, retain, brokerId });
      return;
    }
    this.#emit('raw', { topic, size: payload.length, retain, brokerId });
    const env = await open(this.key, topic, payload);
    if (!isEnvelope(env)) return; // 鍵ちがい・改ざん・ほかのアプリ
    const first = this.seen.add(env.id);
    this.#emit('envelope', {
      topic, env, retain, brokerId, first, mismatch: env.v !== PROTOCOL_VERSION,
    });
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}

// mqtt.js（vendor/mqtt.esm.js）を読み込む。学校のフィルタなどで読めないときは例外になる。
export async function loadMqtt() {
  const mod = await import('../vendor/mqtt.esm.js');
  const m = mod.default;
  if (m && typeof m.connect === 'function') return m;
  if (m && m.default && typeof m.default.connect === 'function') return m.default;
  throw new Error('mqtt.js の connect が見つかりません');
}
