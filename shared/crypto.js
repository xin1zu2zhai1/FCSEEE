// 参加番号（6桁）から、通信の暗号化の鍵と、宛先に使うルーム識別子を作る。
// 宛先には参加番号そのものを出さないので、公開サーバーをのぞいた人には
// どのルームの通信かも中身もわからない。偽の通信も混ぜられない（AES-GCM）。
//
// 限界：6桁なので、時間をかけた総当たりには耐えられない。
// 「たまたま見た人に読まれない・いたずらされない」ための対策。

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const SALT = 'FCSEEE room key v1';
const ITERATIONS = 150000;

function subtle() {
  const s = globalThis.crypto && globalThis.crypto.subtle;
  if (!s) throw new Error('この端末（ブラウザ）では暗号化が使えません。https で開いているか確かめてください。');
  return s;
}

export function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomBytes(n) {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export function normalizeCode(code) {
  return String(code).normalize('NFKC').replace(/\D/g, '');
}

// 参加番号 → { key: AES-GCM の鍵, roomId: 宛先用の32桁の16進 }
export async function deriveRoom(code) {
  const digits = normalizeCode(code);
  if (!/^\d{6}$/.test(digits)) throw new Error('参加番号は6桁の数字です');
  const s = subtle();
  const base = await s.importKey('raw', encoder.encode(`fcseee:${digits}`), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await s.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(SALT), iterations: ITERATIONS },
    base,
    384,
  ));
  const key = await s.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { key, roomId: toHex(bits.slice(32, 48)) };
}

// 接続テストなど、参加番号を使わない場面で使う使い捨ての鍵。
export async function randomKey() {
  return subtle().importKey('raw', randomBytes(32), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// オブジェクト → [IV 12バイト | 暗号文]。宛先を追加認証データにするので、
// 別の宛先へ付け替えた通信は開けない。
export async function seal(key, topic, obj) {
  const iv = randomBytes(12);
  const plain = encoder.encode(JSON.stringify(obj));
  const ct = new Uint8Array(await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(topic) },
    key,
    plain,
  ));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv, 0);
  out.set(ct, iv.length);
  return out;
}

// 開けないもの（鍵ちがい、宛先ちがい、改ざん、空の保持データ）は null を返す。
export async function open(key, topic, bytes) {
  if (!bytes || bytes.length < 13 + 16) return null;
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    const plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: data.slice(0, 12), additionalData: encoder.encode(topic) },
      key,
      data.slice(12),
    );
    return JSON.parse(decoder.decode(plain));
  } catch {
    return null;
  }
}
