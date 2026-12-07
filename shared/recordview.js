// グループの記録の表示（チーム端末のネタばれタイムと、ホストの印刷で共通）。
// 文字は textContent で入れ、絵は検査した描画データだけを SVG にする（artThumb）。
//
// rec   … reveal.js の groupRecord() の形
// artOf … 絵の番号（ship-A など）から描画データを返す。まだ届いていなければ null。
// me    … 見ているチーム（'A' | 'B'）。null なら「チームA」「チームB」と書く。
// print … 印刷用（話し合いの記録もふくめる）

import { el } from './ui.js';
import { cardEl, artThumb } from './cardview.js';
import { STAGES, settingLabel } from './setting.js';
import { ruleFor, ruleText, PATTERNS, otherTeam } from './approach.js';
import { isValidDrawing } from './drawing.js';

const CHOICE = { yes: '接触する', no: '接触しない' };
const str = (v) => (typeof v === 'string' ? v : '');

export function recordView(rec, artOf, { me = null, print = false } = {}) {
  const species = (t) => {
    const f = rec.teams[t].fields.find((x) => x.id === 'species');
    return f && f.value.trim() ? `「${f.value.trim()}」` : '';
  };
  const who = (t) => {
    if (!me) return `チーム${t}`;
    return t === me ? '自分たち' : '相手';
  };
  const name = (t) => `${me ? `${who(t)}（チーム${t}）` : `チーム${t}`}${species(t)}`;
  const short = (t) => (me ? who(t) : `チーム${t}`); // 通信の記録では短く

  const art = (id, title) => {
    if (!rec.arts.includes(id)) return null;
    const data = artOf(id);
    if (isValidDrawing(data)) return el('div', { class: 'art', 'data-art': id }, artThumb(data, title));
    return el('div', { class: 'art', 'data-art': id }, el('div', { class: 'thumb empty' }, '絵を受け取っています…'));
  };

  const root = el('div', { class: 'record', 'data-group': String(rec.g) });
  root.append(head(rec, name));

  const teams = el('div', { class: 'rec-teams' });
  const order = me ? [me === 'A' ? 'B' : 'A', me] : ['A', 'B']; // チーム端末では、相手を先に
  for (const t of order) teams.append(teamView(rec, t, name, art, print));
  root.append(teams);

  root.append(timelineView(rec, short, art));
  return root;
}

function head(rec, name) {
  const s = rec.settings || {};
  const result = rec.contact === true ? '接触した' : rec.contact === false ? 'すれ違った（接触しなかった）' : '';
  const choices = ['A', 'B'].map((t) => `${name(t)}：${CHOICE[rec.teams[t].choice] || '選ばなかった'}`).join('　');
  return el('section', { class: 'rec-head' },
    el('h3', {}, `グループ${rec.g}の記録`),
    el('p', { class: 'muted' }, [
      settingLabel(rec.setting),
      PATTERNS[s.pattern] ? PATTERNS[s.pattern].label : '',
      s.rule ? `制限${s.rule === 'B' ? 'B' : 'A'}` : '',
    ].filter(Boolean).join('　・　')),
    s.rule ? el('p', { class: 'muted small' }, `通信のルール：${ruleText(ruleFor(s))}`) : null,
    result ? el('p', { class: 'rec-result' }, `結果：${result}`) : null,
    el('p', { class: 'small' }, `接触するか：${choices}`));
}

function teamView(rec, t, name, art, print) {
  const r = rec.teams[t];
  const box = el('section', { class: `rec-team team-${t}`, 'data-team': t },
    el('h3', {}, name(t)),
    r.home ? el('p', { class: 'tag' }, '母星で迎える側') : null);

  const cards = el('div', { class: 'cards rec-cards' });
  if (r.deal.ship) cards.append(cardEl('ship', r.deal.ship, { hints: false }));
  if (r.deal.appearance) cards.append(cardEl('appearance', r.deal.appearance, { hints: false }));
  if (r.deal.purpose) cards.append(cardEl('purpose', r.deal.purpose, { hints: false }));
  for (const a of r.deal.attributes) cards.append(cardEl('attribute', a, { hints: false }));
  box.append(el('h4', {}, 'カード'), cards);

  const arts = el('div', { class: 'rec-arts' },
    r.deal.ship ? figure('宇宙船', art(`ship-${t}`, `${name(t)}の宇宙船`)) : null,
    figure('異星人の姿', art(`alien-${t}`, `${name(t)}の姿`)));
  box.append(arts);

  for (const stage of [1, 2, 3]) {
    const fs = r.fields.filter((f) => f.stage === stage);
    if (!fs.length) continue;
    const dl = el('dl', { class: 'rec-fields' });
    for (const f of fs) {
      dl.append(el('dt', {}, f.label), el('dd', {}, f.value.trim() ? f.value : el('span', { class: 'muted' }, '（書いていません）')));
    }
    box.append(el('h4', {}, `段階${stage}（${STAGES[stage].name}）`), dl);
  }

  if (r.heard || r.thought) {
    box.append(el('h4', {}, '接触フェーズの記録'), el('dl', { class: 'rec-fields' },
      el('dt', {}, '相手が言ったこと'), el('dd', {}, r.heard || '―'),
      el('dt', {}, 'そこから考えたこと'), el('dd', {}, r.thought || '―')));
  }
  if (print) {
    box.append(el('h4', {}, 'ネタばれタイムの話し合い'),
      el('p', { class: 'rec-discuss' }, str(r.discuss).trim() ? r.discuss : el('span', { class: 'muted' }, '（書いていません）')));
  }
  return box;
}

function figure(label, node) {
  if (!node) return el('figure', {}, el('div', { class: 'art' }, el('div', { class: 'thumb empty' }, '（絵はありません）')),
    el('figcaption', {}, label));
  return el('figure', {}, node, el('figcaption', {}, label));
}

function timelineView(rec, name, art) {
  const sec = el('section', { class: 'rec-timeline' }, el('h3', {}, '通信の記録（古い順）'),
    el('p', { class: 'muted small' }, '「伝えたかったこと」は送った側のチームの中だけ、「受け取った意味」と「予想」は受け取った側のチームの中だけに書いたものです。'));
  const list = el('ol', { class: 'rec-list' });
  for (const e of rec.timeline) list.append(e.kind === 'notice' ? noticeView(e, name) : sendView(e, name, art));
  if (!rec.timeline.length) list.append(el('li', { class: 'muted' }, '記録はまだありません。'));
  sec.append(list);
  return sec;
}

function noticeView(e, name) {
  const what = e.what === 'planet' ? '相手の星を見つけた（宇宙船はない）' : '相手の宇宙船を見つけた';
  return el('li', { class: 'rec-notice', 'data-team': e.t }, `第${e.turn}ターン　${name(e.t)}が${what}`);
}

function sendView(e, name, art) {
  const to = otherTeam(e.t);
  const li = el('li', { class: `rec-send from-${e.t} ${e.choice}`, 'data-team': e.t, 'data-step': String(e.step) },
    el('p', { class: 'entry-head' }, `第${e.turn}ターン（${e.long ? '遠距離・同時' : '近距離'}）　${name(e.t)} → ${name(to)}`));
  if (e.guess) li.append(el('p', { class: 'rec-guess' }, `${name(to)}の予想：「${e.guess}」`));
  if (e.choice === 'unaware') {
    li.append(el('p', { class: 'muted' }, 'まだ相手に気づいていなかった'));
    return li;
  }
  if (e.choice === 'none') {
    li.append(el('p', {}, e.decided ? '何も送らないと決めた' : '決めないまま時間になった（何も送らなかった）'));
    if (e.intent) li.append(el('p', { class: 'intent' }, `そのわけ：${e.intent}`));
    return li;
  }
  const msg = el('div', { class: 'msg own' });
  if (Array.isArray(e.words) && e.words.length) {
    msg.append(el('p', { class: 'msg-words' }, e.words.map((w) => el('span', { class: 'word' }, str(w)))));
  }
  if (str(e.text)) msg.append(el('p', { class: 'msg-text' }, e.text));
  const pic = e.art ? art(e.art, '通信につけた絵') : null;
  if (pic) msg.append(pic);
  li.append(msg, el('div', { class: 'rec-pair' },
    el('div', { class: 'rec-intent' }, el('span', { class: 'kind' }, `伝えたかったこと（${name(e.t)}）`),
      el('p', {}, e.intent || el('span', { class: 'muted' }, '（書いていません）'))),
    el('div', { class: 'rec-mean' }, el('span', { class: 'kind' }, `受け取った意味（${name(to)}）`),
      el('p', {}, e.mean || el('span', { class: 'muted' }, '（書いていません）')))));
  return li;
}
