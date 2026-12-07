// お絵かき画面（ペン、8色、太さ、消しゴム、1つ戻す、全部消す）。
//   const data = await openPad({ title: '宇宙船の絵', data });  // やめたら null
// 描いた線は shared/drawing.js の形（800×600 の中の整数の座標）にして返す。

import {
  DRAWING_W, DRAWING_H, MAX_DRAWING_BYTES, MAX_STROKES, PEN_COLORS, PEN_WIDTHS, ERASER, ERASER_WIDTH, BACKGROUND,
  emptyDrawing, simplifyPoints, drawingBytes, strokeColor, isValidDrawing,
} from '../shared/drawing.js';
import { el } from '../shared/ui.js';

let pad = null;

function build() {
  const dialog = el('dialog', { class: 'pad', 'aria-labelledby': 'pad-title' });
  const title = el('h2', { id: 'pad-title' });
  const canvas = el('canvas', { class: 'pad-canvas', width: DRAWING_W * 2, height: DRAWING_H * 2, 'aria-label': 'お絵かきの紙' });
  const note = el('p', { class: 'pad-note', role: 'status' });
  const colors = el('div', { class: 'pad-colors', role: 'radiogroup', 'aria-label': '色' });
  const tools = el('div', { class: 'pad-tools' });
  const done = el('button', { type: 'button', class: 'pad-done' }, 'できた');
  const cancel = el('button', { type: 'button', class: 'secondary' }, 'やめる');
  const undo = el('button', { type: 'button', class: 'secondary' }, '1つ戻す');
  const clear = el('button', { type: 'button', class: 'secondary' }, '全部消す');
  dialog.append(
    el('div', { class: 'pad-head' }, title, el('div', { class: 'row' }, cancel, done)),
    el('div', { class: 'pad-paper' }, canvas),
    colors, tools, el('div', { class: 'row pad-edit' }, undo, clear), note,
  );
  document.body.append(dialog);

  const ctx = canvas.getContext('2d');
  ctx.scale(2, 2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const p = {
    dialog, title, canvas, ctx, note, colors, tools,
    data: emptyDrawing(),
    history: [],
    color: 0,
    width: PEN_WIDTHS[0].w,
    eraser: false,
    current: null,
    resolve: null,
  };

  const toolButtons = [];
  PEN_COLORS.forEach((c, i) => {
    const b = el('button', {
      type: 'button', class: 'swatch', role: 'radio', 'aria-label': c.name, title: c.name, 'data-color': String(i),
      style: `background:${c.hex}`,
      onclick: () => { p.color = i; p.eraser = false; sync(); },
    });
    colors.append(b);
  });
  PEN_WIDTHS.forEach((w) => {
    const b = el('button', {
      type: 'button', class: 'secondary tool', 'data-width': String(w.w),
      onclick: () => { p.width = w.w; p.eraser = false; sync(); },
    }, el('span', { class: 'dot', style: `width:${Math.max(6, w.w)}px;height:${Math.max(6, w.w)}px` }), w.name);
    toolButtons.push(b);
    tools.append(b);
  });
  const eraserBtn = el('button', {
    type: 'button', class: 'secondary tool', 'data-eraser': '1',
    onclick: () => { p.eraser = true; sync(); },
  }, '消しゴム');
  tools.append(eraserBtn);

  function sync() {
    for (const b of colors.children) {
      const on = !p.eraser && Number(b.dataset.color) === p.color;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    for (const b of toolButtons) b.setAttribute('aria-pressed', !p.eraser && Number(b.dataset.width) === p.width ? 'true' : 'false');
    eraserBtn.setAttribute('aria-pressed', p.eraser ? 'true' : 'false');
    undo.disabled = p.history.length === 0;
    clear.disabled = p.data.s.length === 0;
  }
  p.sync = sync;

  function redraw() {
    ctx.fillStyle = BACKGROUND;
    ctx.fillRect(0, 0, DRAWING_W, DRAWING_H);
    for (const st of p.data.s) drawStroke(ctx, st);
  }
  p.redraw = redraw;

  function toPaper(e) {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left) * (DRAWING_W / r.width), (e.clientY - r.top) * (DRAWING_H / r.height)];
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (p.current || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const [x, y] = toPaper(e);
    p.current = {
      id: e.pointerId, pts: [x, y],
      c: p.eraser ? ERASER : p.color, w: p.eraser ? ERASER_WIDTH : p.width,
    };
    ctx.strokeStyle = strokeColor(p.current.c);
    ctx.lineWidth = p.current.w;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 0.1, y);
    ctx.stroke();
    note.textContent = '';
  });
  canvas.addEventListener('pointermove', (e) => {
    const cur = p.current;
    if (!cur || e.pointerId !== cur.id) return;
    e.preventDefault();
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    for (const ev of (events.length ? events : [e])) {
      const [x, y] = toPaper(ev);
      const n = cur.pts.length;
      ctx.beginPath();
      ctx.moveTo(cur.pts[n - 2], cur.pts[n - 1]);
      ctx.lineTo(x, y);
      ctx.stroke();
      cur.pts.push(x, y);
    }
  });
  const finish = (e) => {
    const cur = p.current;
    if (!cur || e.pointerId !== cur.id) return;
    p.current = null;
    const stroke = { c: cur.c, w: cur.w, p: simplifyPoints(cur.pts) };
    const next = { ...p.data, s: [...p.data.s, stroke] };
    if (next.s.length > MAX_STROKES || drawingBytes(next) > MAX_DRAWING_BYTES) {
      note.textContent = 'これ以上はかけません。「1つ戻す」か「全部消す」で減らしてください。';
      redraw();
      return;
    }
    p.history.push(p.data.s);
    p.data = next;
    sync();
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);

  undo.addEventListener('click', () => {
    if (!p.history.length) return;
    p.data = { ...p.data, s: p.history.pop() };
    note.textContent = '';
    redraw();
    sync();
  });
  clear.addEventListener('click', () => {
    if (!p.data.s.length || !window.confirm('全部消しますか？（「1つ戻す」で元に戻せます）')) return;
    p.history.push(p.data.s);
    p.data = { ...p.data, s: [] };
    note.textContent = '';
    redraw();
    sync();
  });
  done.addEventListener('click', () => close(p.data));
  cancel.addEventListener('click', () => {
    if (p.history.length && !window.confirm('かいた絵を保存しないで、やめますか？')) return;
    close(null);
  });
  dialog.addEventListener('cancel', (e) => { // Esc キー
    e.preventDefault();
    cancel.click();
  });

  function close(result) {
    const r = p.resolve;
    p.resolve = null;
    p.current = null;
    dialog.close();
    if (r) r(result);
  }
  return p;
}

function drawStroke(ctx, st) {
  const pts = st.p;
  ctx.strokeStyle = strokeColor(st.c);
  ctx.lineWidth = st.w;
  ctx.beginPath();
  ctx.moveTo(pts[0], pts[1]);
  if (pts.length === 2) ctx.lineTo(pts[0] + 0.1, pts[1]);
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
  ctx.stroke();
}

export function openPad({ title, data }) {
  if (!pad) pad = build();
  if (pad.resolve) pad.resolve(null);
  pad.title.textContent = title;
  pad.data = isValidDrawing(data) ? { ...data, s: data.s.slice() } : emptyDrawing();
  pad.history = [];
  pad.note.textContent = '';
  pad.redraw();
  pad.sync();
  pad.dialog.showModal();
  return new Promise((resolve) => { pad.resolve = resolve; });
}
