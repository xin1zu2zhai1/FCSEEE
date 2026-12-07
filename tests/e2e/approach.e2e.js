// 作る順番の4番目と5番目（接近フェーズ・接触フェーズ・ネタばれタイムと記録の印刷）を、
// 本物のブラウザと手元のMQTTサーバーで確かめる。
// サーバーは「保持（retain）をしない」1台だけにする（いちばん厳しい場合）。
// 受信箱は、名乗りの「持っている数」から送り直す仕組みで届く。
//
//   npm run test:e2e   （FCSEEE-HOST を隣のフォルダに置いておく）

import assert from 'node:assert/strict';
import { chromium, HOST_DIR, startStatic, startBroker, runner, watchErrors } from './helpers.js';

if (!HOST_DIR) {
  console.log('# FCSEEE-HOST が隣のフォルダにないので、接近フェーズのテストはしません');
  process.exit(0);
}

const started = Date.now();
const web = await startStatic();
const b1 = await startBroker({ noRetain: true });
const brokers = `?brokers=${encodeURIComponent(b1.url)}`;
const hostUrl = `${web.base}/FCSEEE-HOST/${brokers}`;
const browser = await chromium.launch();
const errors = [];
const t = runner();

async function newPage({ clock = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 800 } });
  if (clock) await ctx.clock.install(); // 時間を早送りできるようにする（ふだんどおりに進む）
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept()); // 確認はすべて「OK」
  watchErrors(page, errors);
  return { ctx, page };
}

const text = (page, sel) => page.textContent(sel).then((s) => (s || '').trim());
const visible = (page, sel, timeout = 15000) => page.waitForSelector(`${sel}:not([hidden])`, { timeout });
async function waitText(page, sel, re, timeout = 15000) {
  try {
    await page.waitForFunction(([s, src]) => {
      const n = document.querySelector(s);
      return !!n && new RegExp(src).test(n.textContent);
    }, [sel, re.source], { timeout });
  } catch (err) {
    const now = await page.evaluate((s) => document.querySelector(s)?.textContent ?? '(なし)', sel).catch(() => '(読めない)');
    throw new Error(`${sel} が ${re} になりません。いま：「${String(now).trim().slice(0, 300)}」`);
  }
}
async function waitValue(page, sel, value, timeout = 15000) {
  await page.waitForFunction(([s, v]) => {
    const n = document.querySelector(s);
    return !!n && n.value === v;
  }, [sel, value], { timeout });
}
const count = (page, sel) => page.$$eval(sel, (ns) => ns.length);

async function join(p, url, slot, role = 'team') {
  await p.page.goto(url);
  await visible(p.page, '#screen-choose');
  if (role === 'viewer') await p.page.check('input[name=role][value=viewer]');
  await p.page.click(`[data-slot="${slot}"]`);
}

// お絵かき画面で線を1本ひいて「できた」
async function draw(page, button) {
  await page.click(button);
  await page.waitForSelector('dialog.pad[open]');
  const box = await page.locator('dialog.pad canvas').boundingBox();
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  await page.mouse.move(...at(0.2, 0.3));
  await page.mouse.down();
  await page.mouse.move(...at(0.7, 0.6), { steps: 10 });
  await page.mouse.up();
  await page.click('dialog.pad .pad-done');
  await page.waitForSelector('dialog.pad', { state: 'hidden' });
}

const host = await newPage({ clock: true });
const teamA = await newPage();
const teamB = await newPage();
const viewer = await newPage();
let joinUrl = '';

async function hostResume() {
  host.page = await host.ctx.newPage();
  host.page.on('dialog', (d) => d.accept());
  watchErrors(host.page, errors);
  await host.page.goto(hostUrl);
  await visible(host.page, '#resume');
  await host.page.click('#resume-btn');
  await visible(host.page, '#screen-room', 20000);
}

try {
  await t.step('準備：2チームと閲覧端末が参加し、設定フェーズで絵と説明を書いて終える', async () => {
    await host.page.goto(hostUrl);
    await visible(host.page, '#screen-setup');
    await host.page.selectOption('#groups', '1');
    await host.page.click('#create-btn');
    await visible(host.page, '#screen-room', 20000);
    joinUrl = await host.page.getAttribute('#join-url', 'href');
    await join(teamA, joinUrl, 'g1A');
    await visible(teamA.page, '#lobby-greet');
    await join(teamB, joinUrl, 'g1B');
    await visible(teamB.page, '#lobby-greet');
    await join(viewer, joinUrl, 'g1A', 'viewer');
    await visible(viewer.page, '#lobby-viewer');
    await host.page.waitForFunction(() => /参加 2\/2/.test(document.querySelector('#counts').textContent));
    await host.page.selectOption('#scenario', 'space');
    await host.page.selectOption('#mode', 'draw');
    await host.page.click('#start-setting');
    for (const [p, ship, alien] of [[teamA, 'まるくて青い船', '足が6本ある'], [teamB, 'ほそながい銀の船', '目が1つで大きい']]) {
      await visible(p.page, '#set-body');
      await p.page.fill('#f-shipDesc', ship);
      await p.page.fill('#f-alienDesc', alien);
      await draw(p.page, '#draw-ship');
      await draw(p.page, '#draw-alien');
    }
    for (const p of [teamA, teamB]) await waitText(p.page, '#save-state', /先生の端末にも保存しました/);
    await host.page.click('#end-setting');
    await waitText(host.page, '#phase-name', /設定フェーズのあと/);
    await visible(host.page, '#approach-form');
    await waitText(teamA.page, '#set-notice', /設定フェーズが終わりました/);
  });

  await t.step('Web会議のアドレス：https のものだけ保存できる', async () => {
    await visible(host.page, '#meetings-box');
    await host.page.fill('#meet-1', 'http://meet.example.com/abc');
    await host.page.click('#meetings-save');
    await waitText(host.page, '#meetings-error', /https:\/\//);
    await host.page.fill('#meet-1', 'https://meet.example.com/abc-defg');
    await host.page.click('#meetings-save');
    await waitText(host.page, '#meetings-saved', /保存しました/);
    assert.equal(await text(host.page, '#meetings-error'), '');
  });

  await t.step('一方が先に発見（Bが発見）で始めると、Bだけが相手の宇宙船を見つける', async () => {
    await host.page.selectOption('#pattern', 'oneSided');
    await host.page.selectOption('#first', 'B');
    await host.page.selectOption('#time-preset', 'lesson45');
    await host.page.fill('#turns', '2');
    await waitText(host.page, '#approach-total', /合計16分/);
    assert.match(await text(host.page, '#first-label'), /先に発見するチーム/);
    await host.page.click('#start-approach');
    await waitText(host.page, '#play-step', /第1ターン.*チームB/);
    await waitText(host.page, '#play-clock', /残り [34]:\d\d/);
    await visible(teamB.page, '#screen-play');
    await visible(teamB.page, '#compose');
    await waitText(teamB.page, '#play-turn', /あなたたちの番/);
    await teamB.page.waitForSelector('#timeline article[data-type="ship"]');
    assert.match(await text(teamB.page, '#timeline article[data-type="ship"]'), /まるくて青い船/);
    assert.equal(await count(teamB.page, '#timeline article[data-type="ship"] svg'), 1);
    await visible(teamA.page, '#unaware');
    await waitText(teamA.page, '#play-turn', /まだ何も探知していません/);
    assert.equal(await count(teamA.page, '#timeline article'), 0);
    await visible(viewer.page, '#unaware');
    await waitText(teamB.page, '#play-timer', /残り [34]:\d\d/);
  });

  await t.step('ルールに合わない通信文は、赤で知らせて決められない', async () => {
    await teamB.page.fill('#w-0', 'hello');
    await waitText(teamB.page, '#msg-errors', /アルファベットは使えません/);
    assert.ok(await teamB.page.isDisabled('#msg-send'));
    assert.match(await teamB.page.getAttribute('#w-0', 'class'), /bad/);
    await teamB.page.fill('#w-0', 'こんにちは');
    await teamB.page.fill('#w-1', '１２３');
    await teamB.page.waitForFunction(() => document.querySelector('#msg-errors').children.length === 0);
    assert.ok(!(await teamB.page.isDisabled('#msg-send')));
  });

  await t.step('絵と「伝えたかったこと」をつけて決めると、先生の画面に出る', async () => {
    await teamB.page.fill('#msg-intent', 'あいさつしたい');
    await draw(teamB.page, '#msg-draw');
    await teamB.page.waitForSelector('#msg-art svg');
    await teamB.page.click('#msg-send');
    await visible(teamB.page, '#decided');
    await waitText(teamB.page, '#decided', /時間になったら、相手に届きます/);
    const row = '#sends li[data-slot="g1B"]';
    await waitText(host.page, row, /こんにちは/);
    assert.match(await text(host.page, row), /伝えたかったこと：あいさつしたい/);
    assert.equal(await count(host.page, `${row} svg`), 1);
    await waitText(host.page, '#next-step', /全チームが決めました/);
  });

  await t.step('先生が「書き直してもらう」と、チームに戻り、もう一度決められる', async () => {
    await host.page.fill('#sends li[data-slot="g1B"] input', 'えをもっとおおきく');
    await host.page.click('button[data-return="g1B"]');
    await waitText(teamB.page, '#play-notice', /えをもっとおおきく/);
    await visible(teamB.page, '#compose');
    await waitValue(teamB.page, '#w-0', 'こんにちは');
    await waitText(host.page, '#sends li[data-slot="g1B"]', /書き直し中/);
    await teamB.page.click('#msg-send');
    await visible(teamB.page, '#decided');
    await teamB.page.waitForSelector('#play-notice', { state: 'hidden' });
    await waitText(host.page, '#sends li[data-slot="g1B"]', /決めた/);
  });

  await t.step('次へ：Aは最初の通信で気づき、宇宙船と通信を受け取る', async () => {
    await host.page.click('#next-step');
    await waitText(host.page, '#play-step', /第1ターン.*チームA/);
    await teamA.page.waitForSelector('#timeline article[data-type="message"]');
    assert.match(await text(teamA.page, '#timeline article[data-type="ship"]'), /ほそながい銀の船/);
    const words = await teamA.page.$$eval('#timeline article[data-type="message"] .word', (ns) => ns.map((n) => n.textContent));
    assert.deepEqual(words, ['こんにちは', '123']);
    assert.equal(await count(teamA.page, '#timeline article[data-type="message"] svg'), 1);
    assert.doesNotMatch(await text(teamA.page, '#timeline'), /あいさつしたい/); // 伝えたかったことは届かない
    await visible(teamA.page, '#compose');
    await waitText(teamA.page, '#play-turn', /あなたたちの番/);
    await visible(teamB.page, '#waiting');
    await waitText(teamB.page, '#play-turn', /相手の番/);
    await teamB.page.waitForSelector('#timeline article[data-entry="s0"]');
    assert.match(await text(teamB.page, '#timeline article[data-entry="s0"]'), /届けた/);
  });

  await t.step('メモ：受け取った意味と、返事の予想（チームの中だけ）', async () => {
    await teamA.page.fill('textarea[data-note="mean:2"]', 'あいさつかな');
    await teamB.page.fill('textarea[data-note="guess:1"]', 'きっとへんじがくる');
    await viewer.page.waitForSelector('#timeline article[data-type="message"]');
    assert.ok(await viewer.page.isDisabled('textarea[data-note="mean:2"]'));
    await waitValue(viewer.page, 'textarea[data-note="mean:2"]', 'あいさつかな');
    await visible(viewer.page, '#compose');
    await waitText(viewer.page, '#compose', /チーム端末で通信文を作っています/);
  });

  await t.step('「何も送らない」を選ぶと、相手には「反応はなかった」と届く', async () => {
    await teamA.page.click('#msg-none');
    await visible(teamA.page, '#decided');
    await waitText(teamA.page, '#decided', /何も送らない/);
    await waitText(host.page, '#next-step', /全チームが決めました/);
    await host.page.click('#next-step');
    await waitText(host.page, '#play-step', /第2ターン.*チームB/);
    await teamB.page.waitForSelector('#timeline article[data-type="none"]');
    await visible(teamB.page, '#compose');
  });

  await t.step('時間切れ：決めなかったチームは「何も送らない」になり、次のステップが始まる', async () => {
    await host.page.clock.fastForward('04:05');
    await waitText(host.page, '#play-step', /第2ターン.*チームA/, 20000);
    await teamA.page.waitForFunction(() => document.querySelectorAll('#timeline article[data-type="none"]').length === 1);
    await visible(teamA.page, '#compose');
    await waitText(teamA.page, '#play-timer', /残り [34]:\d\d/);
  });

  await t.step('ホストの画面が閉じている間に決めた通信も、ホストが戻ると届く', async () => {
    await host.page.close();
    await teamA.page.fill('#w-0', 'ばいばい');
    await teamA.page.click('#msg-send');
    await visible(teamA.page, '#decided');
    await waitText(teamA.page, '#decided', /送っています/);
    await hostResume();
    await waitText(host.page, '#sends li[data-slot="g1A"]', /ばいばい/, 20000);
    await waitText(teamA.page, '#decided', /時間になったら、相手に届きます/, 20000);
    await teamA.page.reload(); // 再読み込みしても、決めたものは残る
    await visible(teamA.page, '#decided', 20000);
    assert.match(await text(teamA.page, '#decided'), /ばいばい/);
  });

  await t.step('最終ターンのあと、両チームが「接触する」を選ぶ', async () => {
    await host.page.click('#next-step');
    await visible(host.page, '#decide-controls');
    await visible(teamA.page, '#decide');
    await teamB.page.waitForSelector('#timeline article[data-type="message"]');
    assert.match(await text(teamB.page, '#timeline'), /ばいばい/);
    await teamA.page.click('#decide [data-choice="yes"]');
    await teamB.page.click('#decide [data-choice="no"]');
    await waitText(teamB.page, '#choice-state', /接触しない/);
    await teamB.page.click('#decide [data-choice="yes"]');
    await waitText(teamA.page, '#choice-state', /✓「接触する」/);
    await waitText(teamB.page, '#choice-state', /✓「接触する」/);
    await host.page.waitForFunction(() => (document.querySelector('#choices').textContent.match(/接触する/g) || []).length === 2);
  });

  await t.step('接触フェーズ：会議のボタンと、相手の姿が出る', async () => {
    await host.page.click('#start-contact');
    await waitText(host.page, '#phase-name', /接触フェーズ/);
    await waitText(host.page, '#contact-groups', /接触/);
    for (const p of [teamA, teamB, viewer]) {
      await visible(p.page, '#contact');
      await p.page.waitForSelector('#meet-link');
      assert.equal(await p.page.getAttribute('#meet-link', 'href'), 'https://meet.example.com/abc-defg');
      assert.equal(await p.page.getAttribute('#meet-link', 'target'), '_blank');
      assert.match(await p.page.getAttribute('#meet-link', 'rel'), /noopener/);
    }
    await teamA.page.waitForSelector('#timeline article[data-type="alien"]');
    const alien = await text(teamA.page, '#timeline article[data-type="alien"]');
    assert.match(alien, /目が1つで大きい/);
    assert.match(alien, /外見カード：\S/);
    assert.match(await text(teamA.page, '#contact'), /カメラはオフ/);
    await waitText(teamA.page, '#play-timer', /接触フェーズ　残り/);
  });

  await t.step('書記の記録は、先生の画面でも見られる', async () => {
    await teamA.page.fill('textarea[data-note="heard"]', 'ゆっくり話していた');
    await host.page.click('#groups-grid [data-slot="g1A"] button:has-text("見る")');
    await waitText(host.page, '#detail-body', /ゆっくり話していた/, 20000);
    const detail = await text(host.page, '#detail-body');
    assert.match(detail, /受け取った意味：あいさつかな/);
    assert.match(detail, /ばいばい/);
    await host.page.click('#detail-close');
    await host.page.click('#end-contact');
    await waitText(teamA.page, '#play-turn', /接触フェーズが終わりました/);
  });

  await t.step('接触フェーズの間も、自分たちの設定を見られる（見るだけ）', async () => {
    await teamA.page.click('#play-sheet');
    await visible(teamA.page, '#screen-setting');
    await waitText(teamA.page, '#set-notice', /見るだけ/);
    assert.ok(await teamA.page.isDisabled('#f-values'));
    await teamA.page.click('#set-back');
    await visible(teamA.page, '#screen-play');
  });

  await t.step('やり直して、同時発見・制限Bで始める（前の通信は消える）', async () => {
    await host.page.click('#undo-contact');
    await waitText(host.page, '#phase-name', /設定フェーズのあと/);
    await visible(teamA.page, '#screen-setting');
    await host.page.selectOption('#pattern', 'simultaneous');
    await host.page.selectOption('#rule', 'B');
    await host.page.fill('#max-chars', '10');
    await host.page.fill('#reveal-min', '20');
    await waitText(host.page, '#approach-total', /ネタばれタイム 20分/);
    await host.page.click('#start-approach');
    await waitText(host.page, '#play-step', /両チーム/);
    for (const p of [teamA, teamB]) await visible(p.page, '#compose');
    await teamA.page.waitForSelector('#msg-text');
    for (const k of ['1', '+', '1', '=', '2']) await teamA.page.click(`#compose .key[data-key="${k}"]`);
    await waitValue(teamA.page, '#msg-text', '1+1=2');
    await waitText(teamA.page, '#msg-count', /5\/10文字/);
    await teamA.page.fill('#msg-text', '1+1=2海');
    await waitText(teamA.page, '#msg-errors', /「海」は使える漢字にありません/);
    await teamA.page.fill('#msg-text', '1+1=2。');
    await teamA.page.waitForFunction(() => document.querySelector('#msg-errors').children.length === 0);
    await teamA.page.fill('#msg-intent', 'かずをしらせたい');
    await draw(teamA.page, '#msg-draw');
    await teamA.page.waitForSelector('#msg-art svg');
    await teamA.page.click('#msg-send');
    await visible(teamA.page, '#decided');
    await teamB.page.click('#msg-none');
    await visible(teamB.page, '#decided');
    await waitText(host.page, '#next-step', /全チームが決めました/);
    await host.page.click('#next-step');
    await teamB.page.waitForFunction(() => document.querySelectorAll('#timeline article[data-type="message"]').length === 1);
    assert.match(await text(teamB.page, '#timeline article[data-type="message"]'), /1\+1=2。/);
    assert.equal(await count(teamB.page, '#timeline article[data-type="ship"]'), 1);
    assert.doesNotMatch(await text(teamB.page, '#timeline'), /ばいばい/);
    await teamA.page.waitForSelector('#timeline article[data-type="none"]');
    await teamB.page.fill('textarea[data-note="mean:2"]', 'たしざんのもんだい');
  });

  await t.step('最後まで進めて接触し、ネタばれタイムを始めると、おたがいの記録が出る', async () => {
    // 残りのステップは、だれも決めずに「次へ」（何も送らない）
    for (let i = 0; i < 10 && await host.page.isHidden('#decide-controls'); i += 1) {
      const before = await text(host.page, '#play-step');
      await host.page.click('#next-step');
      await host.page.waitForFunction((b) => !document.querySelector('#decide-controls').hidden
        || document.querySelector('#play-step').textContent.trim() !== b, before);
    }
    await visible(host.page, '#decide-controls');
    for (const p of [teamA, teamB]) {
      await visible(p.page, '#decide');
      await p.page.click('#decide [data-choice="yes"]');
      await waitText(p.page, '#choice-state', /✓「接触する」/);
    }
    await host.page.waitForFunction(() => (document.querySelector('#choices').textContent.match(/接触する/g) || []).length === 2);
    await host.page.click('#start-contact');
    await waitText(host.page, '#contact-groups', /接触/);
    await visible(host.page, '#questions-box');
    await visible(host.page, '#print-box');
    await teamA.page.fill('textarea[data-note="thought"]', 'なかよくなれそう');
    await host.page.click('#groups-grid [data-slot="g1A"] button:has-text("見る")');
    await waitText(host.page, '#detail-body', /なかよくなれそう/, 20000); // 接触フェーズの記録が先生の端末に届いてから
    await host.page.click('#detail-close');
    await host.page.click('#start-reveal');
    await waitText(host.page, '#phase-name', /ネタばれタイム/);
    await visible(host.page, '#reveal-controls');
    await waitText(host.page, '#reveal-clock', /残り (19:\d\d|20:00)/);
    for (const p of [teamA, teamB, viewer]) {
      await visible(p.page, '#reveal-body', 20000);
      await p.page.waitForSelector('#reveal-record .record', { timeout: 20000 });
      await waitText(p.page, '#play-timer', /ネタばれタイム　残り/);
    }
    // おたがいの設定シートが全部（段階3も）見える
    const rec = await text(teamA.page, '#reveal-record');
    assert.match(rec, /ほそながい銀の船/);
    assert.match(rec, /目が1つで大きい/);
    assert.match(rec, /結果：接触した/);
    assert.match(rec, /自分たち（チームA）/);
    assert.match(rec, /相手（チームB）/);
    assert.match(rec, /段階3（ネタばれ）/);
    assert.match(rec, /なかよくなれそう/);
    // 通信ごとに「伝えたかったこと」と「受け取った意味」が並ぶ
    const sendA = '#reveal-record li.rec-send[data-team="A"][data-step="0"]';
    await teamB.page.waitForSelector(sendA);
    assert.match(await text(teamB.page, `${sendA} .rec-intent`), /かずをしらせたい/);
    assert.match(await text(teamB.page, `${sendA} .rec-mean`), /たしざんのもんだい/);
    assert.match(await text(teamB.page, sendA), /1\+1=2。/);
    assert.match(await text(teamB.page, '#reveal-record li.rec-send[data-team="B"][data-step="0"]'), /何も送らないと決めた/);
    // 絵：宇宙船2・姿2・通信1（あとから1枚ずつ届く）
    await teamB.page.waitForFunction(() => document.querySelectorAll('#reveal-record .record svg').length === 5, null, { timeout: 20000 });
    assert.equal(await count(teamB.page, '#reveal-record .thumb.empty'), 0);
    // 会議のボタンと話し合いの問い
    await teamA.page.waitForSelector('#reveal-meet');
    assert.equal(await teamA.page.getAttribute('#reveal-meet', 'href'), 'https://meet.example.com/abc-defg');
    assert.match(await teamA.page.getAttribute('#reveal-meet', 'rel'), /noopener/);
    assert.match(await text(teamA.page, '#reveal-top'), /カメラはオフ/);
    assert.equal(await count(teamA.page, '#reveal-questions li'), 4);
  });

  await t.step('話し合いの問いを変えると、チーム端末の問いも変わる', async () => {
    await host.page.fill('#questions', 'どこで食い違った？\n\nもう一度やるなら？');
    await host.page.click('#questions-save');
    await waitText(host.page, '#questions-saved', /保存しました/);
    for (const p of [teamA, teamB]) {
      await p.page.waitForFunction(() => document.querySelectorAll('#reveal-questions li').length === 2);
      assert.match(await text(p.page, '#reveal-questions'), /どこで食い違った？/);
    }
  });

  await t.step('話し合いの記録はチーム端末で書き、閲覧端末と先生の画面に出る', async () => {
    await teamA.page.fill('textarea[data-note="discuss"]', 'かずのつもりが、たしざんだと思われていた');
    await waitValue(viewer.page, 'textarea[data-note="discuss"]', 'かずのつもりが、たしざんだと思われていた', 20000);
    assert.ok(await viewer.page.isDisabled('textarea[data-note="discuss"]'));
    await waitText(host.page, '#reveal-groups', /話し合いの記録 1\/2チーム/, 20000);
  });

  await t.step('ネタばれタイム中に再読み込みしても、記録と絵がまた届く（保持しないサーバーでも）', async () => {
    await teamB.page.reload();
    await visible(teamB.page, '#reveal-body', 20000);
    await teamB.page.waitForSelector('#reveal-record .record', { timeout: 20000 });
    await teamB.page.waitForFunction(() => document.querySelectorAll('#reveal-record .record svg').length === 5, null, { timeout: 20000 });
    assert.equal(await count(teamB.page, '#reveal-questions li'), 2);
  });

  await t.step('記録の印刷：全部の記録（チームの中だけのメモと話し合いもふくむ）が出る', async () => {
    const pr = await host.ctx.newPage();
    watchErrors(pr, errors);
    await pr.goto(`${web.base}/FCSEEE-HOST/print.html?g=1`);
    await pr.waitForSelector('#records .record');
    const all = await text(pr, '#records');
    for (const re of [/かずをしらせたい/, /たしざんのもんだい/, /かずのつもりが、たしざんだと思われていた/, /なかよくなれそう/, /まるくて青い船/]) {
      assert.match(all, re);
    }
    assert.equal(await count(pr, '#records svg'), 5);
    assert.match(await text(pr, '#print-questions'), /どこで食い違った？/);
    assert.match(await text(pr, '#print-title'), /グループ1/);
    assert.ok(!(await pr.isDisabled('#print-btn')));
    await pr.close();
  });

  await t.step('ネタばれタイムをやめると接触フェーズにもどり、もう一度始められる。終えると「終わりました」', async () => {
    await host.page.click('#undo-reveal');
    await waitText(host.page, '#phase-name', /接触フェーズ/);
    for (const p of [teamA, teamB]) {
      await visible(p.page, '#contact', 20000);
      await waitText(p.page, '#play-turn', /接触フェーズが終わりました/);
    }
    await host.page.click('#start-reveal');
    for (const p of [teamA, teamB]) {
      await visible(p.page, '#reveal-body', 20000);
      await p.page.waitForSelector('#reveal-record .record', { timeout: 20000 });
    }
    await waitValue(teamA.page, 'textarea[data-note="discuss"]', 'かずのつもりが、たしざんだと思われていた');
    await host.page.click('#end-reveal');
    await visible(host.page, '#reveal-ended');
    for (const p of [teamA, teamB]) {
      await visible(p.page, '#reveal-done', 20000);
      await waitText(p.page, '#play-turn', /ネタばれタイムが終わりました/);
      await p.page.waitForSelector('#play-timer', { state: 'hidden' });
    }
  });

  await t.step('ルームを閉じると、チーム端末の下書きとホストの絵も消える', async () => {
    const before = await teamA.page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(':draft:')));
    assert.equal(before.length, 2); // 設定シートと、接近フェーズ
    await host.page.click('#close-btn');
    await visible(host.page, '#screen-setup');
    await waitText(teamA.page, '#message-title', /閉じられました/);
    const after = await teamA.page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(':draft:')));
    assert.deepEqual(after, []);
    const left = await host.page.evaluate(() => Object.keys(localStorage).filter((k) => /^fcseee-host:(send)?art:/.test(k)));
    assert.deepEqual(left, []);
  });

  await t.step('ブラウザのエラーがない', async () => {
    assert.deepEqual(errors, []);
  });
} finally {
  await browser.close();
  await Promise.all([b1.close(), web.close()]);
}

console.log(`# ${t.failed ? 'FAILED' : 'passed'} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
process.exit(t.failed ? 1 : 0);
