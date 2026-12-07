import test from 'node:test';
import assert from 'node:assert/strict';
import { dealTeam, dealGroup, offerAttributes, checkAttributeChoice, redraw } from '../shared/deal.js';
import { hasConflict, getShip, getAppearance, getPurpose, getAttribute } from '../shared/cards.js';

// 決まった並びの乱数（テストを毎回同じにする）
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('配る属性は互いに両立する（何度配っても）', () => {
  const rand = seeded(1);
  for (let i = 0; i < 2000; i += 1) {
    const offer = offerAttributes(6, rand);
    assert.equal(offer.length, 6);
    assert.equal(new Set(offer).size, 6);
    assert.equal(hasConflict(offer), false);
  }
});

test('1チーム分：6枚配って3枚選ぶ', () => {
  const t = dealTeam({ mode: 'choose' }, seeded(2));
  assert.ok(getShip(t.ship));
  assert.ok(getAppearance(t.appearance));
  assert.ok(getPurpose(t.purpose));
  assert.equal(t.attributeOffer.length, 6);
  assert.ok(t.attributeOffer.every((id) => getAttribute(id)));
  assert.deepEqual(t.attributes, []);
});

test('1チーム分：3枚引くならそのまま確定する', () => {
  const t = dealTeam({ mode: 'draw' }, seeded(3));
  assert.equal(t.attributeOffer.length, 3);
  assert.deepEqual(t.attributes, t.attributeOffer);
});

test('母星に来訪する設定では、迎える側に宇宙船カードを配らない', () => {
  const g = dealGroup({ scenario: 'visit', home: 'B' }, seeded(4));
  assert.ok(getShip(g.A.ship));
  assert.equal(g.B.ship, null);
  const g2 = dealGroup({ scenario: 'visit', home: 'A' }, seeded(5));
  assert.equal(g2.A.ship, null);
  assert.ok(getShip(g2.B.ship));
  const g3 = dealGroup({ scenario: 'space' }, seeded(6));
  assert.ok(g3.A.ship && g3.B.ship);
});

test('不正な指定は止める', () => {
  assert.throws(() => dealTeam({ mode: 'x' }));
  assert.throws(() => dealGroup({ scenario: 'x' }));
});

test('選んだ属性の確認', () => {
  const offer = ['glow', 'short_life', 'aquatic', 'flying', 'tough', 'comm_sound'];
  assert.equal(checkAttributeChoice(offer, ['glow', 'short_life', 'aquatic']), null);
  assert.match(checkAttributeChoice(offer, ['glow', 'short_life']), /3枚/);
  assert.match(checkAttributeChoice(offer, ['glow', 'glow', 'aquatic']), /2回/);
  assert.match(checkAttributeChoice(offer, ['glow', 'short_life', 'long_life']), /配られていない/);
  assert.match(checkAttributeChoice(['short_life', 'long_life', 'glow'], ['short_life', 'long_life', 'glow']), /両立しない/);
});

test('引き直し：宇宙船・外見・目的は、いまとちがうカードになる', () => {
  const rand = seeded(7);
  for (let i = 0; i < 200; i += 1) {
    const d = dealTeam({ mode: 'choose' }, rand);
    for (const kind of ['ship', 'appearance', 'purpose']) {
      const n = redraw(d, kind, { mode: 'choose' }, rand);
      assert.notEqual(n[kind], d[kind]);
      for (const other of ['ship', 'appearance', 'purpose'].filter((k) => k !== kind)) assert.equal(n[other], d[other]);
    }
  }
});

test('引き直し：属性は配り直し、「選ぶ」なら選び直し、「引く」ならそのまま確定', () => {
  const rand = seeded(8);
  const d = { ...dealTeam({ mode: 'choose' }, rand) };
  d.attributes = d.attributeOffer.slice(0, 3);
  const n = redraw(d, 'attributes', { mode: 'choose' }, rand);
  assert.equal(n.attributeOffer.length, 6);
  assert.deepEqual(n.attributes, []);
  assert.equal(hasConflict(n.attributeOffer), false);
  assert.ok(n.attributeOffer.every((id) => !d.attributeOffer.includes(id))); // なるべく別のカード
  assert.deepEqual(d.attributes.length, 3); // もとの配り方は変えない
  const dd = dealTeam({ mode: 'draw' }, rand);
  const nd = redraw(dd, 'attributes', { mode: 'draw' }, rand);
  assert.equal(nd.attributes.length, 3);
  assert.deepEqual(nd.attributes, nd.attributeOffer);
});

test('引き直し：宇宙船カードのないチームは宇宙船を引き直せない', () => {
  const d = dealTeam({ mode: 'choose', withShip: false }, seeded(9));
  assert.throws(() => redraw(d, 'ship', {}, seeded(1)));
  assert.throws(() => redraw(d, 'photo', {}, seeded(1)));
});
