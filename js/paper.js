// 紙の予備：設定シートと伝達カードの白紙を作って印刷する（通信はしない）。
// 項目と通信のルールは、アプリと同じもの（shared/setting.js・shared/rules.js）から作る。

import { el, $ } from '../shared/ui.js';
import { SHEET_FIELDS, STAGES } from '../shared/setting.js';
import { PRESETS, KANJI_150 } from '../shared/rules.js';
import { ruleText } from '../shared/approach.js';

function rule() {
  const id = $('paper-rule').value === 'B' ? 'B' : 'A';
  const chars = Math.min(100, Math.max(5, Math.round(Number($('paper-chars').value)) || 20));
  return id === 'B' ? { ...PRESETS.B, maxChars: chars } : PRESETS.A;
}

const blank = (w = '4em') => el('span', { class: 'blank', style: `min-width:${w}` }, ' ');
const lines = (n) => el('div', { class: 'lines', style: `height:${(n * 1.9).toFixed(1)}em` });
const cells = (n) => el('div', { class: 'cells' }, Array.from({ length: n }, () => el('span')));

function settingSheet() {
  const box = el('section', { class: 'sheet' },
    el('h2', {}, '設定シート'),
    el('p', {}, 'グループ ', blank('3em'), '　チーム ', blank('3em'), '　（母星で迎える側のときは ○ ）', blank('2em')),
    el('p', { class: 'help' }, 'チームの人の名前は書きません。'),
    el('h3', {}, 'カード'),
    el('div', { class: 'cardbox' }, ['宇宙船カード', '外見カード', '目的カード', '属性カード'].map((k) => el('div', {}, k))));
  for (const stage of [1, 2, 3]) {
    box.append(el('h3', {}, `段階${stage}（${STAGES[stage].name}）`), el('p', { class: 'help' }, STAGES[stage].when));
    if (stage === 1) box.append(el('div', { class: 'draws' }, el('div', {}, el('div', { class: 'drawbox' }, '宇宙船の絵（母星で迎える側はかかない）'))));
    if (stage === 2) box.append(el('div', { class: 'draws' }, el('div', {}, el('div', { class: 'drawbox' }, '異星人の姿の絵'))));
    for (const f of SHEET_FIELDS.filter((x) => x.stage === stage)) {
      const note = f.ship ? '（宇宙船カードがあるチームだけ）' : f.home ? '（母星で迎える側だけ）' : '';
      box.append(...[
        el('p', { style: 'margin:6px 0 0;font-weight:700' }, `${f.label}${note}`),
        f.help ? el('p', { class: 'help' }, f.help) : null,
        f.presets ? el('p', { class: 'help' }, `例：${f.presets.join('／')}`) : null,
        lines(f.single ? 1 : Math.min(4, Math.max(2, Math.ceil(f.max / 90)))),
      ].filter(Boolean)); // append は null を「null」という字にしてしまう
    }
  }
  return box;
}

function messageCard(r) {
  const card = el('div', { class: 'msg-card' },
    el('p', { style: 'margin-top:0;font-weight:700' }, '伝達カード　第', blank('2em'), 'ターン　チーム', blank('2em'), ' → チーム', blank('2em')),
    el('p', { class: 'help' }, `${r.label}：${ruleText(r)}`));
  if (r.mode === 'words') {
    card.append(el('div', { class: 'word-row' }, Array.from({ length: r.maxWords }, () => cells(r.maxWordLen))));
  } else {
    card.append(cells(r.maxChars));
  }
  card.append(
    el('div', { class: 'draws', style: 'margin-top:8px' }, el('div', {}, el('div', { class: 'drawbox', style: 'max-width:300px' }, `絵（${r.maxImages}枚まで）`))),
    el('div', { class: 'cut' }),
    el('p', { style: 'margin:0;font-weight:700' }, '控え（チームで保管）　第', blank('2em'), 'ターン　□ 何も送らない'),
    el('p', { class: 'help' }, '本当は何を伝えたかったか（相手には見せない。ネタばれで見せ合う）'),
    lines(2));
  return card;
}

function cardsSheet(r) {
  return el('section', { class: 'sheet' }, el('h2', {}, '伝達カード'), messageCard(r), messageCard(r));
}

function memoSheet() {
  const rows = Array.from({ length: 8 }, () => el('tr', {},
    el('td', {}, ' '), el('td', {}, ' '), el('td', {}, ' '), el('td', {}, ' ')));
  const table = el('table', { style: 'width:100%;border-collapse:collapse;table-layout:fixed' },
    el('colgroup', {}, el('col', { style: 'width:3.5em' }), el('col'), el('col'), el('col')),
    el('thead', {}, el('tr', {}, ['ターン', '届いたもの（反応なし・通信）', 'どういう意味だと思う？', '相手はどう返してくると思う？（予想）']
      .map((h) => el('th', { style: 'border:1px solid #6b7588;padding:4px;font-size:0.85rem;text-align:left' }, h)))),
    el('tbody', {}, rows));
  for (const td of table.querySelectorAll('td')) td.setAttribute('style', 'border:1px solid #6b7588;height:4.2em;vertical-align:top');
  for (const tr of table.querySelectorAll('tbody tr')) tr.firstChild.setAttribute('style', 'border:1px solid #6b7588;height:4.2em;width:3.5em');
  return el('section', { class: 'sheet' },
    el('h2', {}, '受け取りメモ（チームの中だけ）'),
    el('p', {}, 'グループ ', blank('3em'), '　チーム ', blank('3em')),
    table,
    el('h3', {}, '接触フェーズの記録'),
    el('p', { style: 'margin:6px 0 0;font-weight:700' }, '相手が言ったこと'), lines(4),
    el('p', { style: 'margin:6px 0 0;font-weight:700' }, 'そこから考えたこと'), lines(4));
}

function kanjiSheet() {
  return el('section', { class: 'sheet' },
    el('h2', {}, '制限B で使える漢字（150字）'),
    el('p', { class: 'help' }, 'このほかに、数字・＋－×÷＝・「、」「。」が使えます。'),
    el('p', { class: 'kanji' }, KANJI_150));
}

function render() {
  const r = rule();
  $('paper-chars-row').hidden = r.id !== 'B';
  const out = [];
  if ($('paper-sheet').checked) out.push(settingSheet());
  if ($('paper-cards').checked) out.push(cardsSheet(r));
  if ($('paper-memo').checked) out.push(memoSheet());
  if ($('paper-kanji').checked) out.push(kanjiSheet());
  $('paper').replaceChildren(...out);
}

for (const id of ['paper-rule', 'paper-chars', 'paper-sheet', 'paper-cards', 'paper-memo', 'paper-kanji']) {
  $(id).addEventListener('input', render);
  $(id).addEventListener('change', render);
}
$('paper-print').addEventListener('click', () => window.print());
const q = new URLSearchParams(location.search);
if (q.get('rule') === 'B') $('paper-rule').value = 'B';
if (q.get('chars')) $('paper-chars').value = q.get('chars');
render();
