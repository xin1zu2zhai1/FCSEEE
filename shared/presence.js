// だれがいま「つながっているか」を数える。
//
// 端末は5つのサーバーへ同時につなぐので、1つのサーバーとの接続が切れても
// （そのサーバーから遺言＝bye が届いても）、ほかのサーバーでつながっていれば
// オフラインにはしない。全サーバーから bye が届いたか、しばらく便りがないときだけ
// オフラインにする。
//
//   key    … 相手を表す文字列（ページを開くたびに作る inst など）
//   broker … どのサーバーから届いたか

export class Presence {
  constructor(ttlMs = 150000) {
    this.ttlMs = ttlMs;
    this.map = new Map();
  }

  // key から（broker 経由で）便りが届いた。info は最新のものに置きかえる。
  seen(key, brokerId, info = null, now = Date.now()) {
    let e = this.map.get(key);
    if (!e) {
      e = { key, brokers: new Set(), info: null, firstSeen: now, lastSeen: now };
      this.map.set(key, e);
    }
    e.brokers.add(brokerId);
    e.lastSeen = now;
    if (info) e.info = info;
    return e;
  }

  // key の、broker との接続が切れた（遺言が届いた）。
  bye(key, brokerId) {
    const e = this.map.get(key);
    if (e) e.brokers.delete(brokerId);
  }

  // 自分と broker の接続が切れた。その broker では、だれの便りも聞こえなくなる。
  dropBroker(brokerId) {
    for (const e of this.map.values()) e.brokers.delete(brokerId);
  }

  isOnline(key, now = Date.now()) {
    const e = this.map.get(key);
    return !!e && e.brokers.size > 0 && now - e.lastSeen < this.ttlMs;
  }

  get(key) {
    return this.map.get(key) || null;
  }

  // いまつながっている相手の一覧
  online(now = Date.now()) {
    return [...this.map.values()].filter((e) => e.brokers.size > 0 && now - e.lastSeen < this.ttlMs);
  }

  forget(key) {
    this.map.delete(key);
  }

  // 長いあいだ便りのない相手を忘れる（記録がふくらまないように）。
  prune(now = Date.now(), maxAgeMs = 30 * 60 * 1000) {
    for (const [key, e] of this.map) {
      if (now - e.lastSeen > maxAgeMs) this.map.delete(key);
    }
  }
}
