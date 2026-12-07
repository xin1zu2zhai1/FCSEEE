// 接続テスト画面を、本物のブラウザ（Playwright の Chromium）と手元のMQTTサーバーで確かめる。
//
//   npm install            # aedes と ws（devDependencies）
//   npm run test:e2e       # playwright が必要（npx playwright install chromium など）
//
// 手元に次の5つの接続先を用意し、?brokers= で差し替えて check.html を開く
// （この差し替えは localhost で開いたときだけ効く）。
//   1, 2 … ふつうのサーバー
//   3    … 大きいデータを捨てるサーバー（「大きいデータ 届かない」になるはず）
//   4    … 保持（retain）しないサーバー（「保持 使えない」になるはず）
//   5    … だれも待っていないポート（「つながらない」「接続を断られました」になるはず）
// 期待：使えるのは3つ → 「この端末・このネットワークで使えます」。
// そのあと、組み合わせを変えて「余裕がありません」「使えません」「注意があります」や、
// WebSocket はつながるのに MQTT の応答がないサーバー（サーバー側の不調）の見分けも確かめる。
//
// FCSEEE-HOST が隣のフォルダにあれば、ホストのページが共通部分を読み込めるかも確かめる。

import assert from 'node:assert/strict';
import {
  chromium, HOST_DIR, startStatic, startBroker, deadUrl, runner, watchErrors,
} from './helpers.js';

async function runCheck(page, base, urls) {
  await page.goto(`${base}/FCSEEE/check.html?brokers=${encodeURIComponent(urls.join(','))}`);
  await page.waitForFunction(() => !document.getElementById('retry').disabled, null, { timeout: 60000 });
  const verdict = (await page.textContent('#verdict')).trim();
  const rows = await page.$$eval('#brokers tr', (trs) => trs.map((tr) => Array.from(tr.cells, (td) => td.textContent.trim())));
  const hints = await page.$$eval('#hints > li', (lis) => lis.map((li) => li.textContent.trim()));
  return { verdict, rows, hints };
}

const started = Date.now();
const staticServer = await startStatic();
const { base } = staticServer;
const good1 = await startBroker();
const good2 = await startBroker();
const lossy = await startBroker({ dropBig: true });
const noRetain1 = await startBroker({ noRetain: true });
const noRetain2 = await startBroker({ noRetain: true });
const silent = await startBroker({ silent: true });
const dead1 = await deadUrl();
const dead2 = await deadUrl();

const browser = await chromium.launch();
const page = await browser.newPage();
const consoleErrors = [];
watchErrors(page, consoleErrors);
const t = runner();
const step = (name, fn) => t.step(name, fn);

try {
  await step('トップページから接続テストへ行ける', async () => {
    await page.goto(`${base}/FCSEEE/`);
    await page.waitForFunction(() => /通信の版 \d+/.test(document.getElementById('ver').textContent));
    await page.click('a[href="check.html"]');
    await page.waitForURL(/check\.html$/);
  });

  await step('3つ使える → 使えます（大きいデータ・保持・つながらないを見分ける）', async () => {
    const r = await runCheck(page, base, [good1.url, good2.url, lossy.url, noRetain1.url, dead1]);
    console.log('  ', r.verdict);
    for (const row of r.rows) console.log('   ', row.join(' | '));
    for (const h of r.hints) console.log('   *', h);
    assert.match(r.verdict, /この端末・このネットワークで使えます/);
    assert.match(r.verdict, /5つの通信サーバーのうち3つ/);
    assert.match(r.rows[0][1], /OK/);
    assert.match(r.rows[0][2], /秒/);
    assert.match(r.rows[0][3], /OK/);
    assert.match(r.rows[0][4], /OK/);
    assert.match(r.rows[2][1], /OK/);
    assert.match(r.rows[2][3], /届かない/);
    assert.match(r.rows[2][4], /OK/);
    assert.match(r.rows[3][3], /OK/);
    assert.match(r.rows[3][4], /使えない/);
    assert.match(r.rows[4][0], /接続を断られました/);
    assert.match(r.rows[4][1], /つながらない/);
    assert.ok(r.hints.some((h) => h.includes('大きいデータ')));
    assert.ok(r.hints.some((h) => h.includes('「保持」が使えませんでした。ほかのサーバーで補えます')));
    assert.ok(r.hints.some((h) => h.includes('テザリング')));
  });

  await step('結果をコピーできる', async () => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    await page.click('#copy');
    await page.waitForSelector('#copied:not([hidden])');
    const text = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(text, /FCSEEE 接続テスト結果/);
    assert.match(text, /5つ中3つ使える/);
    assert.match(text, /保持できない/);
    assert.match(text, /WebSocket: 接続を断られました/);
  });

  await step('1つだけ → 余裕がありません', async () => {
    const r = await runCheck(page, base, [good1.url, dead1]);
    assert.match(r.verdict, /余裕がありません/);
  });

  await step('どれもつながらない → 使えません（接続先の一覧を出す）', async () => {
    const r = await runCheck(page, base, [dead1, dead2]);
    assert.match(r.verdict, /使えません/);
    assert.ok(r.hints.some((h) => h.includes('情報担当') && h.includes('127.0.0.1')));
  });

  await step('WebSocket は届くのに応答がない → サーバー側の不調と伝える', async () => {
    const r = await runCheck(page, base, [silent.url, good1.url, good2.url]);
    for (const row of r.rows) console.log('   ', row.join(' | '));
    assert.match(r.verdict, /使えます/);
    assert.match(r.rows[0][1], /つながらない/);
    assert.match(r.rows[0][0], /サーバーまでは届いています/);
    assert.ok(r.hints.some((h) => h.includes('サーバー側の一時的な不調')));
    assert.ok(!r.hints.some((h) => h.includes('テザリング')));
  });

  await step('使えるサーバーのどれも保持しない → 注意があります', async () => {
    const r = await runCheck(page, base, [noRetain1.url, noRetain2.url]);
    assert.match(r.verdict, /使えます（注意があります）/);
    assert.ok(r.hints.some((h) => h.includes('使えるサーバーのどれでも「保持」が使えませんでした')));
  });

  await step('もう一度テストできる', async () => {
    await runCheck(page, base, [good1.url, good2.url]);
    await page.click('#retry');
    await page.waitForFunction(() => document.getElementById('retry').disabled === true);
    await page.waitForFunction(() => !document.getElementById('retry').disabled, null, { timeout: 60000 });
    assert.match(await page.textContent('#verdict'), /使えます/);
  });

  await step('公開サイトでは ?brokers= の差し替えが効かない', async () => {
    const { resolveBrokers, BROKERS } = await import('../../shared/brokers.js');
    const list = resolveBrokers(new URL('https://xin1zu2zhai1.github.io/FCSEEE/check.html?brokers=ws://evil.example:1'));
    assert.deepEqual(list, BROKERS);
  });

  if (HOST_DIR) {
    await step('ホストのページが FCSEEE の共通部分を読み込める', async () => {
      await page.goto(`${base}/FCSEEE-HOST/`);
      await page.waitForSelector('#screen-setup:not([hidden])', { timeout: 10000 });
    });
  } else {
    console.log('# FCSEEE-HOST が見つからないので、ホストのページは確かめません');
  }

  await step('ブラウザのエラーがない', async () => {
    assert.deepEqual(consoleErrors, []);
  });
} finally {
  await browser.close();
  await Promise.all([good1, good2, lossy, noRetain1, noRetain2, silent].map((b) => b.close()));
  await staticServer.close();
}

const failed = t.failed;
console.log(`# ${failed ? 'FAILED' : 'passed'} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
process.exit(failed ? 1 : 0);
