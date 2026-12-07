// お絵かきのデータ（画面の部品は js/drawpad.js）。
//
// 絵は「線の集まり」として持つ。写真とちがって軽く、どの端末でもきれいに表示できる。
//   { v: 1, w: 800, h: 600, s: [ { c: 色の番号, w: 太さ, p: [x0, y0, x1, y1, …] }, … ] }
//   c … 0〜7 は PEN_COLORS の色、ERASER は消しゴム（白で上からぬる）
//   p … 800×600 の中の整数の座標
// 受け取った絵は isValidDrawing で確かめてから表示する（色は番号なので、変な文字は入らない）。

export const DRAWING_W = 800;
export const DRAWING_H = 600;
export const MAX_DRAWING_BYTES = 20 * 1024; // 1枚の大きさの上限（JSON の文字数）
export const MAX_STROKES = 400;

export const PEN_COLORS = [
  { name: '黒', hex: '#1b2233' },
  { name: '赤', hex: '#d62828' },
  { name: 'だいだい', hex: '#f77f00' },
  { name: '黄', hex: '#f2c500' },
  { name: '緑', hex: '#2a9d3f' },
  { name: '青', hex: '#1f5fd6' },
  { name: '紫', hex: '#7b3fb8' },
  { name: '茶', hex: '#8a5a2b' },
];
export const ERASER = 8;
export const BACKGROUND = '#ffffff';

export const PEN_WIDTHS = [
  { name: '細い', w: 5 },
  { name: '太い', w: 14 },
];
export const ERASER_WIDTH = 32;
const MAX_WIDTH = 60;

export function emptyDrawing() {
  return { v: 1, w: DRAWING_W, h: DRAWING_H, s: [] };
}

export function strokeColor(c) {
  return c === ERASER ? BACKGROUND : (PEN_COLORS[c] ? PEN_COLORS[c].hex : PEN_COLORS[0].hex);
}

// 点を間引く：前に残した点から近すぎる点を捨て、ほぼまっすぐな部分を1本にまとめる。
//   points … [x0, y0, x1, y1, …]（小数でもよい）→ 整数の座標の並み
export function simplifyPoints(points, { minGap = 2.5, tolerance = 1.2 } = {}) {
  const pts = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const x = clamp(Math.round(points[i]), 0, DRAWING_W);
    const y = clamp(Math.round(points[i + 1]), 0, DRAWING_H);
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(x - last[0], y - last[1]) >= minGap) pts.push([x, y]);
  }
  // 最後の点はかならず残す（線の終わりがずれないように）
  const lx = clamp(Math.round(points[points.length - 2]), 0, DRAWING_W);
  const ly = clamp(Math.round(points[points.length - 1]), 0, DRAWING_H);
  if (pts.length > 0 && (pts[pts.length - 1][0] !== lx || pts[pts.length - 1][1] !== ly)) pts.push([lx, ly]);
  const kept = pts.length > 2 ? rdp(pts, tolerance) : pts;
  return kept.flat();
}

// Ramer–Douglas–Peucker（線をなるべく形を変えずに少ない点で表す）
function rdp(pts, tol) {
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxD = 0;
    let idx = -1;
    for (let i = a + 1; i < b; i += 1) {
      const d = distToSegment(pts[i], pts[a], pts[b]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (idx >= 0 && maxD > tol) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

function distToSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2, 0, 1);
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

export function drawingBytes(d) {
  return JSON.stringify(d).length;
}

export function isEmptyDrawing(d) {
  return !d || !Array.isArray(d.s) || d.s.filter((st) => st.c !== ERASER).length === 0;
}

// 受け取った絵が正しい形か（ホストは、チーム端末から届いた絵をこれで確かめる）。
export function isValidDrawing(d) {
  if (!d || typeof d !== 'object' || d.v !== 1 || d.w !== DRAWING_W || d.h !== DRAWING_H) return false;
  if (!Array.isArray(d.s) || d.s.length > MAX_STROKES) return false;
  for (const st of d.s) {
    if (!st || typeof st !== 'object') return false;
    if (!Number.isInteger(st.c) || st.c < 0 || st.c > ERASER) return false;
    if (!Number.isInteger(st.w) || st.w < 1 || st.w > MAX_WIDTH) return false;
    if (!Array.isArray(st.p) || st.p.length < 2 || st.p.length % 2 !== 0) return false;
    for (let i = 0; i < st.p.length; i += 1) {
      const v = st.p[i];
      if (!Number.isInteger(v) || v < 0 || v > (i % 2 === 0 ? DRAWING_W : DRAWING_H)) return false;
    }
  }
  return drawingBytes(d) <= MAX_DRAWING_BYTES;
}

// SVG の文字列にする（中身は数字と決まった色だけなので、そのまま innerHTML に入れてよい）。
export function drawingToSvg(d, { title = '' } = {}) {
  const safe = isValidDrawing(d) ? d : emptyDrawing();
  const paths = safe.s.map((st) => {
    const p = st.p;
    let path = `M${p[0]} ${p[1]}`;
    if (p.length === 2) path += `L${p[0] + 0.1} ${p[1]}`; // 点だけの線も見えるように
    for (let i = 2; i < p.length; i += 2) path += `L${p[i]} ${p[i + 1]}`;
    return `<path d="${path}" stroke="${strokeColor(st.c)}" stroke-width="${st.w}"/>`;
  }).join('');
  const label = title ? ` role="img" aria-label="${escapeAttr(title)}"` : ' aria-hidden="true"';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${DRAWING_W} ${DRAWING_H}"${label}>`
    + `<rect width="${DRAWING_W}" height="${DRAWING_H}" fill="${BACKGROUND}"/>`
    + `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>`;
}

function escapeAttr(s) {
  return String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
