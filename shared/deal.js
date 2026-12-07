// カードの配布。
//   宇宙船・外見・目的 … 各チーム1枚ずつ
//   属性 … 「6枚配って3枚選ぶ」（初期設定）か「3枚引く」
// 配る属性どうしは両立するものだけにするので、どの3枚を選んでも矛盾しない。

import { SHIPS, PURPOSES, APPEARANCES, ATTRIBUTES, hasConflict, conflicts } from './cards.js';
import { randomInt } from './protocol.js';

export const ATTRIBUTE_PICK = 3;

export const ATTRIBUTE_MODES = {
  choose: { id: 'choose', label: '6枚配って3枚選ぶ', offer: 6 },
  draw: { id: 'draw', label: '3枚引く', offer: 3 },
};

// 遭遇状況
//   space … 宇宙空間で宇宙船同士が遭遇（接触には両チームの合意が必要）
//   visit … 一方の母星にもう一方の宇宙船がやってきた（迎える側は宇宙船カードなし）
//   same  … 互いに同じ惑星に向かっていた
export const SCENARIOS = {
  space: { id: 'space', label: '宇宙空間で宇宙船同士が遭遇', contactNeedsAgreement: true },
  visit: { id: 'visit', label: '一方の母星にもう一方の宇宙船がやってきた', contactNeedsAgreement: false },
  same: { id: 'same', label: '互いに同じ惑星に向かっていた', contactNeedsAgreement: false },
};

// 暗号用の乱数（0以上1未満）。テストでは決まった乱数を渡せる。
export function cryptoRandom() {
  return randomInt(0x100000000) / 0x100000000;
}

function pickOne(list, rand) {
  return list[Math.floor(rand() * list.length)];
}

function shuffle(list, rand) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 互いに両立する属性を count 枚選ぶ。
export function offerAttributes(count, rand = cryptoRandom) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const picked = [];
    for (const card of shuffle(ATTRIBUTES, rand)) {
      if (picked.every((id) => !conflicts(id, card.id))) picked.push(card.id);
      if (picked.length === count) return picked;
    }
  }
  throw new Error('属性カードを配れませんでした');
}

// 1チーム分。withShip=false なら宇宙船カードを配らない（母星で迎える側）。
export function dealTeam({ mode = 'choose', withShip = true } = {}, rand = cryptoRandom) {
  const m = ATTRIBUTE_MODES[mode];
  if (!m) throw new Error(`配り方が不正です: ${mode}`);
  const offer = offerAttributes(m.offer, rand);
  return {
    ship: withShip ? pickOne(SHIPS, rand).id : null,
    appearance: pickOne(APPEARANCES, rand).id,
    purpose: pickOne(PURPOSES, rand).id,
    attributeOffer: offer,
    // 「3枚引く」なら選ぶ必要がないので、そのまま確定する。
    attributes: m.offer === ATTRIBUTE_PICK ? offer.slice() : [],
  };
}

// 1グループ（2チーム）分。visit のときは home のチームに宇宙船カードを配らない。
export function dealGroup({ scenario = 'space', home = 'B', mode = 'choose' } = {}, rand = cryptoRandom) {
  if (!SCENARIOS[scenario]) throw new Error(`遭遇状況が不正です: ${scenario}`);
  return {
    A: dealTeam({ mode, withShip: !(scenario === 'visit' && home === 'A') }, rand),
    B: dealTeam({ mode, withShip: !(scenario === 'visit' && home === 'B') }, rand),
  };
}

// チームが選んだ属性が正しいか。正しければ null、だめなら理由を返す。
export function checkAttributeChoice(offer, chosen) {
  if (!Array.isArray(chosen)) return '選んだカードがありません';
  if (new Set(chosen).size !== chosen.length) return '同じカードを2回選んでいます';
  if (chosen.length !== ATTRIBUTE_PICK) return `属性カードは${ATTRIBUTE_PICK}枚選んでください`;
  if (!chosen.every((id) => offer.includes(id))) return '配られていないカードがあります';
  if (hasConflict(chosen)) return '両立しないカードがあります';
  return null;
}
