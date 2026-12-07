// 宛先（トピック）と、通信の封筒（共通の外側の形）。
import { APP_NS, PROTOCOL_VERSION } from './version.js';
import { randomBytes, toHex } from './crypto.js';

// 宛先の一覧。roomId は deriveRoom() が参加番号から作る値。
export function topics(roomId) {
  if (!/^[0-9a-f]{32}$/.test(roomId)) throw new Error('roomId が不正です');
  const base = `${APP_NS}/${roomId}`;
  const group = (g) => {
    if (!Number.isInteger(g) || g < 1) throw new Error('グループ番号が不正です');
    return `${base}/g${g}`;
  };
  const team = (g, t) => {
    if (t !== 'A' && t !== 'B') throw new Error('チームは A か B です');
    return `${group(g)}/${t}`;
  };
  return {
    base,
    state: `${base}/state`, // ホスト → 全員（保持）
    presence: `${base}/presence`, // 全員（hello・bye・rollcall）
    out: (g, t) => `${team(g, t)}/out`, // チーム → ホスト
    outAll: `${base}/+/+/out`, // ホストが全チームの送信をまとめて受け取る
    inbox: (g, t, n) => `${team(g, t)}/inbox/${n}`, // ホスト → チーム（1通ずつ保持）
    inboxAll: (g, t) => `${team(g, t)}/inbox/+`,
    view: (g, t) => `${team(g, t)}/view`, // ホスト → チーム（公開段階に達した相手の情報、保持）
    mine: (g, t) => `${team(g, t)}/mine`, // ホスト → チーム（自分のチームのカードと設定シート、保持）
    art: (g, t, kind) => { // ホスト → チーム（自分のチームの絵 1枚、保持）
      if (!ART_KINDS.includes(kind)) throw new Error('絵の種類が不正です');
      return `${team(g, t)}/art/${kind}`;
    },
    artAll: (g, t) => `${team(g, t)}/art/+`,
    // ネタばれタイム：グループの記録（両チームで同じもの、保持）と、その絵（1枚ずつ保持）
    reveal: (g) => `${group(g)}/reveal`,
    revealArt: (g, id) => {
      if (!REVEAL_ART_ID.test(id)) throw new Error('絵の番号が不正です');
      return `${group(g)}/reveal/art/${id}`;
    },
    revealArtAll: (g) => `${group(g)}/reveal/art/+`,
  };
}

// 設定シートの絵：宇宙船（段階1）と異星人の姿（段階2）
export const ART_KINDS = ['ship', 'alien'];

// 絵の宛先（…/g1/A/art/ship）から、絵の種類を読み取る。
export function artKindOfTopic(topic) {
  const m = /\/art\/([a-z]+)$/.exec(topic);
  return m && ART_KINDS.includes(m[1]) ? m[1] : null;
}

// ネタばれタイムの絵の番号：ship-A、alien-B、msg-A-3（チームAがステップ3で送った通信の絵）
export const REVEAL_ART_ID = /^(?:(?:ship|alien)-[AB]|msg-[AB]-\d{1,3})$/;

export function revealArtIdOfTopic(topic) {
  const m = /\/reveal\/art\/([^/]+)$/.exec(topic);
  return m && REVEAL_ART_ID.test(m[1]) ? m[1] : null;
}

// 受信箱の宛先（…/g1/A/inbox/3）から、何通目かを読み取る。
export function inboxNumOfTopic(topic) {
  const m = /\/inbox\/([1-9]\d{0,2})$/.exec(topic);
  return m ? Number(m[1]) : null;
}

// チームの呼び名（スロット）：グループ番号とチーム（A か B）で 'g1A' のように表す。
export function slotId(g, t) {
  if (!Number.isInteger(g) || g < 1) throw new Error('グループ番号が不正です');
  if (t !== 'A' && t !== 'B') throw new Error('チームは A か B です');
  return `g${g}${t}`;
}

export function parseSlot(slot) {
  const m = /^g([1-9]\d?)([AB])$/.exec(String(slot));
  return m ? { g: Number(m[1]), t: m[2] } : null;
}

// チームの送信の宛先（…/g1/A/out）から、どのチームかを読み取る。
export function slotOfOutTopic(base, topic) {
  if (!topic.startsWith(`${base}/`)) return null;
  const m = /^g([1-9]\d?)\/([AB])\/out$/.exec(topic.slice(base.length + 1));
  return m ? slotId(Number(m[1]), m[2]) : null;
}

// 接続テスト用の、使い捨ての宛先。
export function checkTopic() {
  return `${APP_NS}/check/${toHex(randomBytes(12))}`;
}

export function newId() {
  return toHex(randomBytes(8));
}

// すべての通信をこの形で包む。id で重複を除き、ts で古い状態を無視する。
export function envelope(type, body, from) {
  return { v: PROTOCOL_VERSION, id: newId(), ts: Date.now(), type, from, body };
}

export function isEnvelope(x) {
  return !!x && typeof x === 'object' && typeof x.v === 'number' && typeof x.id === 'string'
    && typeof x.ts === 'number' && typeof x.type === 'string';
}

export function versionMismatch(x) {
  return isEnvelope(x) && x.v !== PROTOCOL_VERSION;
}

// 同じ通信が複数のサーバーから届いても、1回だけ処理するための記録。
export class SeenIds {
  constructor(limit = 2000) {
    this.limit = limit;
    this.set = new Set();
  }

  // 初めて見た id なら true。
  add(id) {
    if (this.set.has(id)) return false;
    this.set.add(id);
    if (this.set.size > this.limit) {
      const first = this.set.values().next().value;
      this.set.delete(first);
    }
    return true;
  }
}

// 6桁の参加番号を作る。recent（最近使った番号）と重ならないものを選ぶ。
export function generateCode(recent = [], rand = randomInt) {
  const used = new Set(recent);
  for (let i = 0; i < 1000; i += 1) {
    const code = String(rand(1000000)).padStart(6, '0');
    if (!used.has(code)) return code;
  }
  throw new Error('参加番号を作れませんでした');
}

export function randomInt(n) {
  // 偏りのない乱数（0 以上 n 未満）
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % n;
  }
}
