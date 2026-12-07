// チーム端末の「ネタばれタイム」の画面（作る順番の5番目）。
//
// 受け取るもの（グループの宛先。同じグループの2チームで同じもの）
//   - reveal（保持）……… グループの記録、話し合いの問い、Web会議のアドレス
//   - reveal/art/{番号}（保持）… 記録に出てくる絵、1枚ずつ
// 書くもの：話し合いの記録（メモ discuss。teamplay.js のメモと同じしくみで、mine に載るまで送り直す）
// 保持をしないサーバーでも届くように、名乗り（hello）の have に持っているものを書き、ホストに足りない分を送ってもらう。

import { el, $ } from '../shared/ui.js';
import { parseSlot } from '../shared/protocol.js';
import { cleanReveal, isNewerReveal } from '../shared/reveal.js';
import { cleanMeetingUrl } from '../shared/approach.js';
import { isValidDrawing } from '../shared/drawing.js';
import { recordView } from '../shared/recordview.js';

const ASK_MS = 4000;

let ctx = null; // team.js からもらう { app, sendHelloSoon, noteField, updateNotes }

const R = {
  pay: null, // 届いた記録（cleanReveal したもの）
  arts: new Map(), // 絵の番号 → { playId, data }
  built: '', // 上の欄（会議・問い・話し合いの記録）を作った組み合わせ
  recKey: '', // 記録を作った組み合わせ
  lastAsk: 0,
};

export function revealInit(c) {
  ctx = c;
}

const app = () => ctx.app;
const myGroup = () => (parseSlot(app().me.slot) || {}).g;

export function revealReset() {
  R.pay = null;
  R.arts = new Map();
  R.built = '';
  R.recKey = '';
  for (const id of ['reveal-top', 'reveal-record']) { const b = $(id); if (b) b.replaceChildren(); }
}

// 記録が届いた。新しければ true
export function onReveal(body) {
  const st = app().state;
  if (!st || !body || body.kind !== 'reveal') return false;
  const c = cleanReveal(body);
  const m = app().mine;
  const playId = m && m.play ? m.play.id : (c && c.playId);
  if (!c || !isNewerReveal(R.pay, c, { dealId: st.dealId, playId, g: myGroup() })) return false;
  if (R.pay && R.pay.playId !== c.playId) R.arts = new Map();
  R.pay = c;
  return true;
}

// 絵が届いた
export function onRevealArt(id, body) {
  const st = app().state;
  if (!id || !st || !body || body.kind !== 'revealart' || body.id !== id || body.g !== myGroup()) return false;
  if (body.dealId !== st.dealId || !Number.isFinite(body.playId) || !isValidDrawing(body.data)) return false;
  const prev = R.arts.get(id);
  if (prev && prev.playId === body.playId && JSON.stringify(prev.data) === JSON.stringify(body.data)) return false;
  R.arts.set(id, { playId: body.playId, data: body.data });
  return true;
}

// ホストが記録や絵を消した（ネタばれタイムをやめた、ルームを閉じた）
export function onRevealEmpty(id) {
  if (id) R.arts.delete(id);
  else {
    R.pay = null;
    R.recKey = '';
  }
}

// 名乗りにつける「持っているもの」
export function haveReveal() {
  if (!R.pay) return null;
  const arts = [...R.arts].filter(([, a]) => a.playId === R.pay.playId).map(([id]) => id);
  return { rev: R.pay.rev, arts };
}

function artOf(id) {
  const a = R.arts.get(id);
  return a && R.pay && a.playId === R.pay.playId ? a.data : null;
}

// ---- 画面 -------------------------------------------------------------------------

export function renderReveal(st, m, viewer) {
  const p = st.play;
  const pay = R.pay && m.play && R.pay.playId === m.play.id ? R.pay : null;
  askIfMissing(st, pay);
  renderTop(st, m, pay, viewer);
  renderRecord(pay);
  ctx.updateNotes(m, viewer);
  $('reveal-wait').hidden = !!pay;
  $('reveal-done').hidden = p.stage !== 'done';
}

// 記録がない・古い、絵が足りないときは、名乗り直してホストに送ってもらう
function askIfMissing(st, pay) {
  const want = st.play.revealRev || 0;
  const stale = !pay || pay.rev < want;
  const lacks = pay && pay.record.arts.some((id) => !artOf(id));
  if ((stale || lacks) && Date.now() - R.lastAsk > ASK_MS) {
    R.lastAsk = Date.now();
    ctx.sendHelloSoon(stale ? 600 : 1500);
  }
}

function renderTop(st, m, pay, viewer) {
  const box = $('reveal-top');
  const meeting = pay ? cleanMeetingUrl(pay.meeting) : null; // https のアドレスだけをリンクにする
  const questions = pay ? pay.questions : [];
  const key = [m.play.id, st.play.stage, meeting || '', questions.join('\n'), viewer, !!pay].join('|');
  if (R.built === key) return;
  R.built = key;
  const done = st.play.stage === 'done';
  box.replaceChildren(
    el('h3', {}, done ? 'ネタばれタイム（終わりました）' : 'ネタばれタイム'),
    el('p', {}, 'おたがいの設定シートと、通信ごとの「伝えたかったこと」と「受け取った意味」を見くらべて、相手のチームと話し合いましょう。'),
    meeting
      ? el('div', {},
        el('p', {}, el('a', {
          class: 'button', id: 'reveal-meet', href: meeting, target: '_blank', rel: 'noopener noreferrer',
        }, 'Web会議に参加する（相手のチームと話し合い）')),
        el('ul', { class: 'rules' },
          el('li', {}, 'カメラはオフのまま、声だけで話します。'),
          el('li', {}, '会議は録画しません。'),
          el('li', {}, '1人ずつ、順番に話しましょう。')))
      : el('p', { class: 'muted', id: 'reveal-no-meet' }, pay ? '先生の指示にしたがって、相手のチームと話し合いましょう。' : ''),
    questions.length ? el('div', { id: 'reveal-questions' }, el('h4', {}, '話し合いの問い'),
      el('ol', {}, questions.map((q) => el('li', {}, q)))) : null,
    ctx.noteField('discuss', '話し合いでわかったこと（チームの記録・先生の印刷に入ります）', viewer),
  );
}

function renderRecord(pay) {
  const box = $('reveal-record');
  if (!pay) {
    if (R.recKey) { box.replaceChildren(); R.recKey = ''; }
    return;
  }
  const have = pay.record.arts.filter((id) => artOf(id)).join(',');
  const key = `${pay.playId}|${pay.rev}|${have}`;
  if (R.recKey === key) return;
  R.recKey = key;
  box.replaceChildren(recordView(pay.record, artOf, { me: app().me.slot.slice(-1) }));
}
