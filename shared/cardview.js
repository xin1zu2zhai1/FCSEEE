// カードと絵の表示（チーム端末とホストで共通）。
import { getShip, getAppearance, getPurpose, getAttribute } from './cards.js';
import { drawingToSvg, isValidDrawing } from './drawing.js';
import { el } from './ui.js';

export const CARD_KINDS = {
  ship: { label: '宇宙船カード', get: getShip },
  appearance: { label: '外見カード', get: getAppearance },
  purpose: { label: '目的カード', get: getPurpose },
  attribute: { label: '属性カード', get: getAttribute },
};

export function cardName(kind, id) {
  const c = CARD_KINDS[kind] && CARD_KINDS[kind].get(id);
  return c ? c.name : '';
}

// カード1枚。tag: 'button' で選べるカードにする。
export function cardEl(kind, id, { tag = 'div', hints = true, attrs = {} } = {}) {
  const k = CARD_KINDS[kind];
  const c = k && k.get(id);
  if (!c) return el('div', { class: 'card' }, '（カードが見つかりません）');
  return el(tag, { ...attrs, class: `card ${kind}`, 'data-card': id, ...(tag === 'button' ? { type: 'button' } : {}) },
    el('span', { class: 'kind' }, k.label),
    el('span', { class: 'name' }, c.name),
    el('span', { class: 'text' }, c.text),
    hints && c.hints.length ? el('ul', { 'aria-label': '考えるヒント' }, c.hints.map((h) => el('li', {}, h))) : null);
}

// 絵の小さな表示。
export function artThumb(data, title) {
  const box = el('div', { class: 'thumb' });
  if (isValidDrawing(data) && data.s.length > 0) {
    box.innerHTML = drawingToSvg(data, { title }); // 数字と決まった色だけの SVG
  } else {
    box.classList.add('empty');
    box.textContent = 'まだかいていません';
  }
  return box;
}
