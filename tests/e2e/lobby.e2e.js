// 作る順番の2番目（参加・練習のあいさつ・接続状態）を、本物のブラウザと手元のMQTTサーバー2つで確かめる。
// ホスト1台、チーム端末3台、閲覧端末1台を、別々のブラウザ（保存場所が別）として動かす。
//
//   npm run test:e2e   （FCSEEE-HOST を隣のフォルダに置いておく）

import assert from 'node:assert/strict';
import { chromium, HOST_DIR, startStatic, startBroker, runner, watchErrors } from './helpers.js';

if (!HOST_DIR) {
  console.log('# FCSEEE-HOST が隣のフォルダにないので、参加のテストはしません');
  process.exit(0);
}

const started = Date.now();
const web = await startStatic();
const b1 = await startBroker();
const b2 = await startBroker();
const brokers = `?brokers=${encodeURIComponent([b1.url, b2.url].join(','))}`;
const browser = await chromium.launch();
const errors = [];
const t = runner();

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept()); // 確認はすべて「OK」
  watchErrors(page, errors);
  return { ctx, page };
}

const text = (page, sel) => page.textContent(sel).then((s) => (s || '').trim());
const slotText = (page, slot) => text(page, `#groups-grid [data-slot="${slot}"]`);
const visible = (page, sel, timeout = 15000) => page.waitForSelector(`${sel}:not([hidden])`, { timeout });
async function waitText(page, sel, re, timeout = 15000) {
  await page.waitForFunction(([s, src]) => {
    const n = document.querySelector(s);
    return !!n && new RegExp(src).test(n.textContent);
  }, [sel, re.source], { timeout });
}

const host = await newPage();
const teamA = await newPage();
const teamB = await newPage();
const teamC = await newPage();
const viewer = await newPage();
let code = '';
let join = '';

try {
  await t.step('ホストがルームを作ると、参加番号とQRコードが出る', async () => {
    await host.page.goto(`${web.base}/FCSEEE-HOST/${brokers}`);
    await visible(host.page, '#screen-setup');
    await host.page.selectOption('#groups', '2');
    await host.page.click('#create-btn');
    await visible(host.page, '#screen-room', 20000);
    code = (await text(host.page, '#room-code')).replace(/\s/g, '');
    assert.match(code, /^\d{6}$/);
    join = await host.page.getAttribute('#join-url', 'href');
    assert.ok(join.includes(`#c=${code}`));
    assert.ok(join.includes('brokers='));
    assert.ok(await host.page.$('#qr svg path'));
    assert.equal((await host.page.$$('#groups-grid .slot')).length, 4);
    assert.match(await text(host.page, '#counts'), /参加 0\/4/);
  });

  await t.step('チーム端末：QRのアドレスから開き、グループ1・チームAを選ぶ', async () => {
    await teamA.page.goto(join);
    await visible(teamA.page, '#screen-choose');
    assert.equal(await teamA.page.evaluate(() => location.hash), ''); // 番号はアドレスに残さない
    await teamA.page.click('[data-slot="g1A"]');
    await visible(teamA.page, '#lobby-greet');
    assert.equal(await text(teamA.page, '#lobby-title'), 'グループ1・チームA');
    await waitText(teamA.page, '#status', /ホスト ○/);
    await waitText(host.page, '#groups-grid [data-slot="g1A"]', /○ つながっている/);
  });

  await t.step('練習のあいさつがホストに届き、チーム端末に「届きました」と出る', async () => {
    await teamA.page.click('#greet-btn');
    await waitText(teamA.page, '#greet-status', /ホストに届きました/);
    await waitText(host.page, '#groups-grid [data-slot="g1A"]', /あいさつ ✓ .*こんにちは！/);
  });

  await t.step('チーム端末：参加番号を手で入れて、グループ1・チームBに参加する', async () => {
    await teamB.page.goto(`${web.base}/FCSEEE/${brokers}`);
    await visible(teamB.page, '#screen-code');
    await teamB.page.fill('#code-input', `${code.slice(0, 3)} ${code.slice(3)}`); // 空白入りでもよい
    await teamB.page.click('#code-form button[type=submit]');
    await visible(teamB.page, '#screen-choose');
    assert.match(await text(teamB.page, '[data-slot="g1A"]'), /使っています/);
    await teamB.page.click('[data-slot="g1B"]');
    await visible(teamB.page, '#lobby-greet');
    await waitText(host.page, '#groups-grid [data-slot="g1B"]', /○ つながっている/);
    await waitText(host.page, '#counts', /参加 2\/4/);
  });

  await t.step('閲覧端末：見るだけで参加し、チームの様子が見える', async () => {
    await viewer.page.goto(join);
    await visible(viewer.page, '#screen-choose');
    await viewer.page.check('input[name=role][value=viewer]');
    await viewer.page.click('[data-slot="g1A"]');
    await visible(viewer.page, '#lobby-viewer');
    await waitText(viewer.page, '#viewer-team', /つながっています.*あいさつ：届きました/);
    assert.equal(await viewer.page.isVisible('#lobby-greet'), false);
    await waitText(host.page, '#groups-grid [data-slot="g1A"]', /見るだけ 1台/);
  });

  await t.step('チーム端末を再読み込みしても、同じチームのまま戻る', async () => {
    await teamA.page.reload();
    await visible(teamA.page, '#lobby-greet');
    assert.equal(await text(teamA.page, '#lobby-title'), 'グループ1・チームA');
    await waitText(teamA.page, '#greet-status', /ホストに届きました/);
    await waitText(host.page, '#groups-grid [data-slot="g1A"]', /○ つながっている/);
  });

  await t.step('使われているチームに別の端末が入ると、ホストの許可で交代する', async () => {
    await teamC.page.goto(join);
    await visible(teamC.page, '#screen-choose');
    await teamC.page.click('[data-slot="g1A"]');
    await visible(teamC.page, '#lobby-wait');
    await waitText(teamC.page, '#lobby-wait-text', /許可を待っています/);
    await visible(host.page, '#requests-box');
    await host.page.click('#requests button:has-text("交代を許可")');
    await visible(teamC.page, '#lobby-greet');
    await visible(teamA.page, '#screen-choose');
    await waitText(teamA.page, '#choose-note', /別の端末に交代しました/);
    await waitText(host.page, '#groups-grid [data-slot="g1A"]', /あいさつ まだ/); // 新しい端末で送り直す
    assert.equal(await host.page.isVisible('#requests-box'), false);
  });

  await t.step('ホストが交代を断ると、その端末に伝わる', async () => {
    await teamA.page.click('[data-slot="g1A"]');
    await visible(teamA.page, '#lobby-wait');
    await visible(host.page, '#requests-box');
    await host.page.click('#requests button:has-text("断る")');
    await visible(teamA.page, '#screen-choose');
    await waitText(teamA.page, '#choose-note', /許可しませんでした/);
    await host.page.waitForSelector('#requests-box', { state: 'hidden' });
  });

  await t.step('チーム端末のページを閉じると、ホストに「切れている」と出る', async () => {
    await teamB.ctx.close();
    await waitText(host.page, '#groups-grid [data-slot="g1B"]', /× 切れている/, 20000);
  });

  await t.step('ホストが担当を外すと、空きに戻る', async () => {
    await host.page.click('#groups-grid [data-slot="g1B"] button:has-text("外す")');
    await waitText(host.page, '#groups-grid [data-slot="g1B"]', /まだ参加していない/);
  });

  await t.step('「参加をやめる」で、チームが空く', async () => {
    await teamC.page.click('#leave-btn');
    await visible(teamC.page, '#screen-choose');
    await waitText(host.page, '#groups-grid [data-slot="g1A"]', /まだ参加していない/);
    assert.match(await slotText(host.page, 'g1A'), /見るだけ 1台/);
  });

  await t.step('ホストを再読み込みしても、続きから再開できる', async () => {
    await teamA.page.click('[data-slot="g2A"]');
    await visible(teamA.page, '#lobby-greet');
    await waitText(host.page, '#groups-grid [data-slot="g2A"]', /○ つながっている/);
    await host.page.reload();
    await visible(host.page, '#resume');
    assert.ok((await text(host.page, '#resume-text')).includes(code));
    await host.page.click('#resume-btn');
    await visible(host.page, '#screen-room');
    assert.equal((await text(host.page, '#room-code')).replace(/\s/g, ''), code);
    // 名乗り直しを頼むので、つながっている端末がすぐにそろう
    await waitText(host.page, '#groups-grid [data-slot="g2A"]', /○ つながっている/);
    await waitText(host.page, '#groups-grid [data-slot="g1A"]', /見るだけ 1台/);
    await waitText(teamA.page, '#status', /ホスト ○/);
  });

  await t.step('ホストがルームを閉じると、チーム端末に伝わり、その番号では入れない', async () => {
    await host.page.click('#close-btn');
    await visible(host.page, '#screen-setup');
    await visible(teamA.page, '#screen-message');
    await waitText(teamA.page, '#message-title', /閉じられました/);
    await waitText(viewer.page, '#message-title', /閉じられました/);
    await teamA.page.click('#message-btn');
    await teamA.page.fill('#code-input', code);
    await teamA.page.click('#code-form button[type=submit]');
    await waitText(teamA.page, '#message-title', /見つかりません/, 20000);
  });

  await t.step('ブラウザのエラーがない', async () => {
    assert.deepEqual(errors, []);
  });
} finally {
  await browser.close();
  await Promise.all([b1.close(), b2.close(), web.close()]);
}

console.log(`# ${t.failed ? 'FAILED' : 'passed'} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
process.exit(t.failed ? 1 : 0);
