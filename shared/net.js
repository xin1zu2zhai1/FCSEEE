// 5つの公開MQTTサーバーに同時につなぐ。
// 送信はつながっている全サーバーへ、受信はどのサーバーから届いても受け取る。
// 重複は上の層（封筒の id）で取り除く。
//
// 使い方:
//   const mqtt = (await import('../vendor/mqtt.esm.js')).default;
//   const net = new MultiBroker({ mqtt, brokers: resolveBrokers() });
//   net.addEventListener('message', (e) => { e.detail.topic, e.detail.payload, e.detail.brokerId });
//   net.addEventListener('status', () => net.statuses());
//   net.start(); net.subscribe(topic); net.publish(topic, bytes, { retain: true });

import { CONNECT_OPTIONS, brokerUrl } from './brokers.js';
import { randomBytes, toHex } from './crypto.js';

// 接続の状態
//   connecting … 接続中（再接続中を含む）
//   online     … つながっている
//   offline    … 切れた（自動で再接続する）
//   failed     … つながらなかった（再接続しない設定のとき）
//   stopped    … 止めた
export const STATES = ['connecting', 'online', 'offline', 'failed', 'stopped'];

export class MultiBroker extends EventTarget {
  // mqtt     … mqtt.js のモジュール（connect を持つもの）
  // brokers  … 接続先の一覧（brokers.js）
  // reconnect… false なら1回だけ試す（接続テスト用）
  // will     … () => ({ topic, payload, qos, retain }) 遺言メッセージを作る関数（任意）
  constructor({ mqtt, brokers, reconnect = true, will = null, clientIdPrefix = 'fcseee' }) {
    super();
    if (!mqtt || typeof mqtt.connect !== 'function') throw new Error('mqtt.js が読み込まれていません');
    this.mqtt = mqtt;
    this.brokers = brokers;
    this.reconnect = reconnect;
    this.will = will;
    this.clientIdPrefix = clientIdPrefix;
    this.entries = new Map();
    this.subs = new Map();
    this.running = false;
  }

  start() {
    if (this.running) return;
    this.running = true;
    for (const broker of this.brokers) this.#connect(broker);
    this.#emitStatus();
  }

  stop() {
    this.running = false;
    for (const entry of this.entries.values()) {
      entry.state = 'stopped';
      if (entry.client) {
        try { entry.client.end(true); } catch { /* 止めるときの失敗は無視する */ }
      }
    }
    this.#emitStatus();
  }

  #connect(broker) {
    const entry = { broker, client: null, state: 'connecting', error: null, connectedAt: null, attempts: 1 };
    this.entries.set(broker.id, entry);
    const options = {
      ...CONNECT_OPTIONS,
      reconnectPeriod: this.reconnect ? CONNECT_OPTIONS.reconnectPeriod : 0,
      clientId: `${this.clientIdPrefix}_${toHex(randomBytes(6))}`,
    };
    if (broker.username) options.username = broker.username;
    if (broker.password) options.password = broker.password;
    if (this.will) options.will = this.will();

    let client;
    try {
      client = this.mqtt.connect(brokerUrl(broker), options);
    } catch (err) {
      entry.state = 'failed';
      entry.error = String(err && err.message ? err.message : err);
      return;
    }
    entry.client = client;

    client.on('connect', () => {
      entry.state = 'online';
      entry.error = null;
      entry.connectedAt = Date.now();
      for (const [topic, qos] of this.subs) client.subscribe(topic, { qos });
      this.#emitStatus();
    });
    client.on('reconnect', () => {
      if (entry.state === 'stopped') return;
      entry.state = 'connecting';
      entry.attempts += 1;
      this.#emitStatus();
    });
    client.on('close', () => {
      if (entry.state === 'stopped') return;
      if (!this.reconnect) entry.state = 'failed';
      else if (entry.state === 'online') entry.state = 'offline';
      this.#emitStatus();
    });
    client.on('offline', () => {
      if (entry.state === 'stopped') return;
      entry.state = this.reconnect ? 'offline' : 'failed';
      this.#emitStatus();
    });
    client.on('error', (err) => {
      entry.error = String(err && err.message ? err.message : err);
      this.#emitStatus();
    });
    client.on('message', (topic, payload, packet) => {
      this.dispatchEvent(new CustomEvent('message', {
        detail: {
          topic,
          payload: new Uint8Array(payload),
          retain: !!(packet && packet.retain),
          brokerId: broker.id,
        },
      }));
    });
  }

  #emitStatus() {
    this.dispatchEvent(new CustomEvent('status', { detail: this.statuses() }));
  }

  statuses() {
    return this.brokers.map((b) => {
      const e = this.entries.get(b.id);
      return {
        id: b.id,
        host: b.host,
        port: b.port,
        state: e ? e.state : 'stopped',
        error: e ? e.error : null,
        connectedAt: e ? e.connectedAt : null,
        attempts: e ? e.attempts : 0,
      };
    });
  }

  get onlineCount() {
    let n = 0;
    for (const e of this.entries.values()) if (e.state === 'online') n += 1;
    return n;
  }

  subscribe(topic, qos = 1) {
    this.subs.set(topic, qos);
    for (const e of this.entries.values()) {
      if (e.state === 'online') e.client.subscribe(topic, { qos });
    }
  }

  unsubscribe(topic) {
    this.subs.delete(topic);
    for (const e of this.entries.values()) {
      if (e.state === 'online') e.client.unsubscribe(topic);
    }
  }

  // つながっている全サーバーへ送る。送れたサーバーの数を返す。
  publish(topic, payload, { qos = 1, retain = false } = {}) {
    let sent = 0;
    for (const e of this.entries.values()) {
      if (e.state !== 'online') continue;
      e.client.publish(topic, payload, { qos, retain });
      sent += 1;
    }
    return sent;
  }

  // 1つのサーバーだけに送る（接続テスト用）。サーバーが受け取ったら解決する。
  publishTo(brokerId, topic, payload, { qos = 1, retain = false } = {}) {
    const e = this.entries.get(brokerId);
    if (!e || e.state !== 'online') return Promise.reject(new Error('つながっていません'));
    return new Promise((resolve, reject) => {
      e.client.publish(topic, payload, { qos, retain }, (err) => (err ? reject(err) : resolve()));
    });
  }

  // 画面に戻ったときなど、切れているサーバーへすぐに再接続を試す。
  nudge() {
    if (!this.running || !this.reconnect) return;
    for (const e of this.entries.values()) {
      if (e.state === 'offline' && e.client) {
        try { e.client.reconnect(); } catch { /* 次の自動再接続にまかせる */ }
      }
    }
  }
}
