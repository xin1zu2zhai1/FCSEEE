// 作る順番の3番目（設定フェーズ）を、本物のブラウザと手元のMQTTサーバーで確かめる。
// サーバーは「保持（retain）をしない」1台だけにする（学校で1つしかつながらず、
// そのサーバーが保持をしない、いちばん厳しい場合）。名乗りの「持っているもの」で送り直す仕組みを確かめる。
//
//   npm run test:e2e   （FCSEEE-HOST を隣のフォルダに置いておく）

import assert from 'node:assert/strict';
import { chromium, HOST_DIR, startStatic, startBroker, runner, watchErrors } from './helpers.js';

if (!HOST_DIR) {
  console.log('# FCSEEE-HOST が隣のフォルダにないので、設定フェーズのテストはしません');
  process.exit(0);
}

const started = Date.now();
const web = await startStatic();
const b1 = await startBroker({ noRetain: true });
const brokers = `?brokers=${encodeURIComponent(b1.url)}`;
const browser = await chromium.launch();
const errors = [];
const t = runner();

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 800 } });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept()); // 確認はすべて「OK」
  watchErrors(page, errors);
  return { ctx, page };
}

const text = (page, sel) => page.textContent(sel).then((s) => (s || '').trim());
const visible = (page, sel, timeout = 15000) => page.waitForSelector(`${sel}:not([hidden])`, { timeout });
async function waitText(page, sel, re, timeout = 15000) {
  await page.waitForFunction(([s, src]) => {
    const n = document.querySelector(s);
    return !!n && new RegExp(src).test(n.textContent);
  }, [sel, re.source], { timeout });
}
async function waitValue(page, sel, value, timeout = 15000) {
  await page.waitForFunction(([s, v]) => {
    const n = document.querySelector(s);
    return !!n && n.value === v;
  }, [sel, value], { timeout });
}
const hostSlot = (slot) => `#groups-grid [data-slot="${slot}"]`;

async function join(p, url, slot, role = 'team') {
  await p.page.goto(url);
  await visible(p.page, '#screen-choose');
  if (role === 'viewer') await p.page.check('input[name=role][value=viewer]');
  await p.page.click(`[data-slot="${slot}"]`);
}

// お絵かき画面で線を2本ひいて「できた」
async function draw(page, kind) {
  await page.click(`#draw-${kind}`);
  await page.waitForSelector('dialog.pad[open]');
  const box = await page.locator('dialog.pad canvas').boundingBox();
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  await page.mouse.move(...at(0.2, 0.3));
  await page.mouse.down();
  await page.mouse.move(...at(0.7, 0.6), { steps: 12 });
  await page.mouse.move(...at(0.4, 0.8), { steps: 8 });
  await page.mouse.up();
  await page.click('dialog.pad [data-color="1"]'); // 赤
  await page.mouse.move(...at(0.5, 0.2));
  await page.mouse.down();
  await page.mouse.move(...at(0.8, 0.25), { steps: 6 });
  await page.mouse.up();
  await page.click('dialog.pad .pad-done');
  await page.waitForSelector('dialog.pad', { state: 'hidden' });
}

const host = await newPage();
const teamA = await newPage();
const teamB = await newPage();
const viewer = await newPage();
const teamC = await newPage();
let joinUrl = '';
let firstAppearance = '';

try {
  await t.step('準備：ルームを作り、2チームと閲覧端末が参加する', async () => {
    await host.page.goto(`${web.base}/FCSEEE-HOST/${brokers}`);
    await visible(host.page, '#screen-setup');
    await host.page.selectOption('#groups', '1');
    await host.page.click('#create-btn');
    await visible(host.page, '#screen-room', 20000);
    joinUrl = await host.page.getAttribute('#join-url', 'href');
    await visible(host.page, '#setting-form');
    await join(teamA, joinUrl, 'g1A');
    await visible(teamA.page, '#lobby-greet');
    await join(teamB, joinUrl, 'g1B');
    await visible(teamB.page, '#lobby-greet');
    await join(viewer, joinUrl, 'g1A', 'viewer');
    await visible(viewer.page, '#lobby-viewer');
    await host.page.waitForFunction(() => /参加 2\/2/.test(document.querySelector('#counts').textContent));
  });

  await t.step('配り直し：だれも書いていなければ、参加と練習にもどせる', async () => {
    await host.page.selectOption('#scenario', 'space');
    await host.page.click('#start-setting');
    await visible(teamA.page, '#set-body');
    assert.doesNotMatch(await text(teamB.page, '#cards .card.ship .name'), /なし/); // 宇宙空間：両方に宇宙船
    await visible(host.page, '#undo-setting');
    await host.page.click('#undo-setting');
    await visible(host.page, '#setting-form');
    await visible(teamA.page, '#lobby-greet');
    await visible(viewer.page, '#lobby-viewer');
  });

  await t.step('ホストが遭遇状況を選んでカードを配ると、各チームに設定シートが出る', async () => {
    await host.page.selectOption('#scenario', 'visit');
    await visible(host.page, '#home-row');
    await host.page.selectOption('#home', 'B');
    await host.page.selectOption('#mode', 'choose');
    await host.page.click('#start-setting');
    await waitText(host.page, '#phase-name', /設定フェーズ/);
    await visible(host.page, '#setting-controls');
    assert.match(await text(host.page, '#phase-setting-label'), /チームBが母星で迎える側/);
    await visible(teamA.page, '#set-body');
    await visible(teamB.page, '#set-body');
    await visible(viewer.page, '#set-body');
    assert.match(await text(teamA.page, '#set-sub'), /一方の母星/);
    // A は訪れる側（宇宙船カードあり）、B は迎える側（宇宙船なし・母星の様子を書く）
    assert.doesNotMatch(await text(teamA.page, '#cards .card.ship .name'), /なし/);
    assert.match(await text(teamB.page, '#cards .card.ship .name'), /なし/);
    assert.match(await text(teamB.page, '#stage1'), /母星で迎える側/);
    assert.ok(await teamB.page.$('#f-planet'));
    assert.equal(await teamA.page.$('#f-planet'), null);
    assert.equal((await teamA.page.$$('#offer button.card')).length, 6);
    assert.equal((await viewer.page.$$('#offer button.card')).length, 0); // 閲覧端末は選べない
    assert.ok(await teamA.page.isDisabled('#pick-btn'));
    assert.match(await text(host.page, hostSlot('g1A')), /属性 －/);
  });

  await t.step('属性カードを3枚選んで決めると、ホストに届く', async () => {
    for (let i = 0; i < 3; i += 1) await teamA.page.locator('#offer button.card').nth(i).click(); // 押すたびに作り直す
    assert.ok(await teamA.page.isDisabled('#offer button.card[aria-pressed="false"]')); // 4枚目は選べない
    await teamA.page.click('#pick-btn');
    await visible(teamA.page, '#chosen-attrs');
    assert.equal((await teamA.page.$$('#chosen-attrs .card')).length, 3);
    await waitText(host.page, hostSlot('g1A'), /属性 ✓/);
    await visible(viewer.page, '#chosen-attrs');
  });

  await t.step('引き直し：チームがたのみ、ホストが許可すると、そのカードだけ変わる（1回だけ）', async () => {
    firstAppearance = await text(teamA.page, '#cards .card.appearance .name');
    await teamA.page.selectOption('#reroll-kind', 'appearance');
    await teamA.page.click('#reroll-btn');
    await waitText(teamA.page, '#reroll-box', /先生の返事を待っています/);
    await visible(host.page, '#rerolls-box');
    assert.match(await text(host.page, '#rerolls'), /グループ1・チームA が、外見カードの引き直し/);
    await host.page.click('#rerolls button:has-text("引き直す")');
    await waitText(teamA.page, '#reroll-box', /引き直しは使いました/);
    assert.notEqual(await text(teamA.page, '#cards .card.appearance .name'), firstAppearance);
    assert.equal((await teamA.page.$$('#chosen-attrs .card')).length, 3); // 属性はそのまま
    await host.page.waitForSelector('#rerolls-box', { state: 'hidden' });
  });

  await t.step('設定シートを書き、絵をかくと、先生の端末にも保存される', async () => {
    await teamA.page.fill('#f-shipDesc', 'まるくて青い船');
    await teamA.page.fill('#f-alienDesc', '足が6本ある');
    await teamA.page.fill('#f-species', 'クルル');
    await teamA.page.click('[data-preset="decide"]:has-text("全員一致")');
    await draw(teamA.page, 'ship');
    await draw(teamA.page, 'alien');
    assert.ok(await teamA.page.$('#art-ship svg path'));
    await waitText(teamA.page, '#save-state', /先生の端末にも保存しました/, 20000);
    assert.equal(await teamA.page.inputValue('#f-decide'), '全員一致で決める');
    await waitText(host.page, hostSlot('g1A'), /段階1 ✓.*段階2 ✓/);
    assert.match(await text(host.page, hostSlot('g1A')), /段階3 2\/7/);
  });

  await t.step('閲覧端末にも、書いた内容と絵が見える（書きかえはできない）', async () => {
    await waitValue(viewer.page, '#f-shipDesc', 'まるくて青い船');
    await waitValue(viewer.page, '#f-species', 'クルル');
    assert.ok(await viewer.page.isDisabled('#f-species'));
    await viewer.page.waitForSelector('#art-alien svg path');
    assert.equal(await viewer.page.isVisible('#draw-ship'), false);
    assert.equal(await viewer.page.isVisible('#submit-btn'), false);
  });

  await t.step('チーム端末を再読み込みしても、書いた内容と絵が残っている', async () => {
    await teamA.page.reload();
    await visible(teamA.page, '#set-body');
    await waitValue(teamA.page, '#f-species', 'クルル');
    assert.equal(await teamA.page.inputValue('#f-shipDesc'), 'まるくて青い船');
    assert.ok(await teamA.page.$('#art-ship svg path'));
  });

  await t.step('先生に見てもらう → 書き直し → もう一度 → OK', async () => {
    await teamA.page.click('#submit-btn');
    await waitText(host.page, hostSlot('g1A'), /確認待ち！/);
    await waitText(teamA.page, '#review-box', /先生の確認待ち/);
    assert.ok(await teamA.page.isDisabled('#f-shipDesc'));
    assert.ok(await teamA.page.isDisabled('#draw-ship'));
    assert.equal(await teamA.page.isDisabled('#f-species'), false); // 段階3は書ける

    await host.page.click(`${hostSlot('g1A')} button:has-text("見る")`);
    await host.page.waitForSelector('#detail[open]');
    await waitText(host.page, '#detail-body', /まるくて青い船/);
    assert.ok(await host.page.$('#detail-body [data-art="ship"] svg path'));
    assert.ok(await host.page.$('#detail-body [data-art="alien"] svg path'));
    await host.page.fill('#redo-note', '色をもう少しくわしく');
    await host.page.click('#review-redo');
    await waitText(teamA.page, '#review-note', /色をもう少しくわしく/);
    assert.equal(await teamA.page.isDisabled('#f-shipDesc'), false);

    await teamA.page.fill('#f-shipDesc', 'まるくて青い船。窓が黄色く光る');
    await waitText(teamA.page, '#save-state', /先生の端末にも保存しました/, 20000);
    await teamA.page.waitForSelector('#submit-btn:not([disabled])');
    await teamA.page.click('#submit-btn');
    await waitText(host.page, '#detail-body', /窓が黄色く光る/);
    await host.page.waitForSelector('#review-ok:not([disabled])');
    await host.page.click('#review-ok');
    await waitText(teamA.page, '#review-box', /先生の確認が済みました/);
    assert.ok(await teamA.page.isDisabled('#f-shipDesc'));
    await host.page.click('#detail-close');
    await waitText(host.page, hostSlot('g1A'), /確認ずみ/);
  });

  await t.step('端末を交代すると、新しい端末にチームの設定が引きつがれる', async () => {
    await join(teamC, joinUrl, 'g1A');
    await visible(host.page, '#requests-box');
    await host.page.click('#requests button:has-text("交代を許可")');
    await visible(teamC.page, '#set-body', 20000);
    await waitValue(teamC.page, '#f-species', 'クルル');
    assert.equal(await teamC.page.inputValue('#f-shipDesc'), 'まるくて青い船。窓が黄色く光る');
    await teamC.page.waitForSelector('#art-ship svg path');
    assert.ok(await teamC.page.isDisabled('#f-shipDesc')); // 確認ずみのまま
    await waitText(teamA.page, '#choose-note', /別の端末に交代しました/);
  });

  await t.step('設定フェーズを終えると、段階1・2は確定し、段階3は書き足せる', async () => {
    await host.page.click('#end-setting');
    await waitText(host.page, '#phase-name', /設定フェーズのあと/);
    await visible(teamC.page, '#set-notice');
    await waitText(teamC.page, '#set-notice', /設定フェーズが終わりました/);
    assert.ok(await teamC.page.isDisabled('#f-shipDesc'));
    assert.equal(await teamC.page.isVisible('#reroll-box'), false);
    assert.equal(await teamC.page.isDisabled('#f-values'), false);
    await teamC.page.fill('#f-values', '約束を守ること');
    await waitText(teamC.page, '#save-state', /先生の端末にも保存しました/, 20000);
    // 迎える側のチームBは、絵がないまま確定する
    await waitText(teamB.page, '#review-box', /確定しました/);
    assert.ok(await teamB.page.isDisabled('#draw-alien'));
  });

  await t.step('ホストを再読み込みしても、チームの設定と絵が残っている', async () => {
    await host.page.reload();
    await visible(host.page, '#resume');
    await host.page.click('#resume-btn');
    await visible(host.page, '#screen-room');
    await visible(host.page, '#ready-controls');
    await host.page.click(`${hostSlot('g1A')} button:has-text("見る")`);
    await host.page.waitForSelector('#detail[open]');
    await waitText(host.page, '#detail-body', /約束を守ること/);
    assert.ok(await host.page.$('#detail-body [data-art="ship"] svg path'));
    await host.page.click('#detail-close');
  });

  await t.step('ホストの画面が閉じている間に書いたものも、ホストが戻ると届く', async () => {
    await host.page.close();
    await waitText(teamC.page, '#status', /ホスト ×/, 20000);
    await teamC.page.fill('#f-dislikes', 'さわがしいこと');
    await waitText(teamC.page, '#save-state', /この端末に保存しました。つながったら/);
    host.page = await host.ctx.newPage();
    host.page.on('dialog', (d) => d.accept());
    watchErrors(host.page, errors);
    await host.page.goto(`${web.base}/FCSEEE-HOST/${brokers}`);
    await visible(host.page, '#resume');
    await host.page.click('#resume-btn');
    await visible(host.page, '#screen-room');
    await waitText(teamC.page, '#save-state', /先生の端末にも保存しました/, 20000);
    await host.page.click(`${hostSlot('g1A')} button:has-text("見る")`);
    await waitText(host.page, '#detail-body', /さわがしいこと/);
    await host.page.click('#detail-close');
  });

  await t.step('設定フェーズにもどすと、確認ずみのまま、また直せる状態になる', async () => {
    await host.page.click('#reopen-setting');
    await waitText(host.page, '#phase-name', /^設定フェーズ$/);
    await teamC.page.waitForSelector('#set-notice', { state: 'hidden' });
    await waitText(teamC.page, '#review-box', /先生の確認が済みました/);
    await host.page.click('#end-setting');
    await waitText(host.page, '#phase-name', /設定フェーズのあと/);
  });

  await t.step('ルームを閉じると、チーム端末の下書きも消える', async () => {
    const before = await teamC.page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(':draft:')));
    assert.equal(before.length, 1);
    await host.page.click('#close-btn');
    await visible(host.page, '#screen-setup');
    await waitText(teamC.page, '#message-title', /閉じられました/);
    await waitText(viewer.page, '#message-title', /閉じられました/);
    const after = await teamC.page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(':draft:')));
    assert.deepEqual(after, []);
    const art = await host.page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('fcseee-host:art:')));
    assert.deepEqual(art, []);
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
