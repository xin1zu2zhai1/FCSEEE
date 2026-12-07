import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyDrawing, simplifyPoints, isValidDrawing, isEmptyDrawing, drawingToSvg, drawingBytes,
  ERASER, MAX_DRAWING_BYTES, DRAWING_W, DRAWING_H, PEN_COLORS,
} from '../shared/drawing.js';

test('点の間引き：近すぎる点を捨て、まっすぐな部分をまとめ、座標を整数にして枠に収める', () => {
  const pts = [];
  for (let x = 0; x <= 100; x += 0.5) pts.push(x + 10.4, 50.2);
  const out = simplifyPoints(pts);
  assert.deepEqual(out, [10, 50, 110, 50]);
  const clamp = simplifyPoints([-20, -5, 900, 700]);
  assert.deepEqual(clamp, [0, 0, DRAWING_W, DRAWING_H]);
  const zig = simplifyPoints([0, 0, 50, 50, 100, 0]);
  assert.deepEqual(zig, [0, 0, 50, 50, 100, 0]);
  assert.deepEqual(simplifyPoints([5, 5]), [5, 5]); // 点だけ
});

test('絵の形を確かめる', () => {
  const d = emptyDrawing();
  assert.equal(isValidDrawing(d), true);
  assert.equal(isEmptyDrawing(d), true);
  d.s.push({ c: 1, w: 5, p: [1, 2, 3, 4] });
  assert.equal(isValidDrawing(d), true);
  assert.equal(isEmptyDrawing(d), false);
  const bad = (patch) => isValidDrawing({ ...emptyDrawing(), ...patch });
  assert.equal(bad({ w: 1000 }), false);
  assert.equal(bad({ s: [{ c: 9, w: 5, p: [1, 2] }] }), false); // 色の番号の外
  assert.equal(bad({ s: [{ c: '#fff', w: 5, p: [1, 2] }] }), false);
  assert.equal(bad({ s: [{ c: 0, w: 5, p: [1, 2, 3] }] }), false); // 座標が半端
  assert.equal(bad({ s: [{ c: 0, w: 5, p: [1.5, 2] }] }), false); // 整数でない
  assert.equal(bad({ s: [{ c: 0, w: 5, p: [801, 2] }] }), false); // 枠の外
  assert.equal(bad({ s: [{ c: 0, w: 0, p: [1, 2] }] }), false);
  assert.equal(isValidDrawing(null), false);
  // 消しゴムだけなら空の絵
  assert.equal(isEmptyDrawing({ ...emptyDrawing(), s: [{ c: ERASER, w: 32, p: [1, 2, 3, 4] }] }), true);
});

test('大きすぎる絵は受け取らない', () => {
  const d = emptyDrawing();
  const p = [];
  for (let i = 0; i < 1200; i += 1) p.push(i % 800, (i * 7) % 600);
  d.s.push({ c: 0, w: 5, p });
  for (let i = 0; i < 10; i += 1) d.s.push({ c: 0, w: 5, p: p.slice() });
  assert.ok(drawingBytes(d) > MAX_DRAWING_BYTES);
  assert.equal(isValidDrawing(d), false);
});

test('SVG：決まった色と数字だけになり、おかしな絵は白紙で出す', () => {
  const d = emptyDrawing();
  d.s.push({ c: 1, w: 5, p: [10, 20, 30, 40] }, { c: ERASER, w: 32, p: [5, 5] });
  const svg = drawingToSvg(d, { title: '宇宙船の絵 <b>' });
  assert.ok(svg.startsWith('<svg'));
  assert.ok(svg.includes(`stroke="${PEN_COLORS[1].hex}"`));
  assert.ok(svg.includes('M10 20L30 40'));
  assert.ok(svg.includes('stroke="#ffffff"'));
  assert.ok(!svg.includes('<b>'));
  const evil = { ...emptyDrawing(), s: [{ c: '"/><script>', w: 5, p: [1, 2] }] };
  const out = drawingToSvg(evil);
  assert.ok(!out.includes('script'));
  assert.ok(!out.includes('<path'));
});
