// ブラウザテストの共通部分：GitHub Pages と同じ並びでページを配る小さなサーバーと、
// 手元の MQTT サーバー（WebSocket）。

import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const Aedes = require('aedes');
const { WebSocketServer, createWebSocketStream } = require('ws');
export const { chromium } = require('playwright');

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');
export const HOST_DIR = [process.env.FCSEEE_HOST_DIR, path.resolve(ROOT, '../FCSEEE-HOST'), path.resolve(ROOT, '../fcseee-host')]
  .find((d) => d && fs.existsSync(path.join(d, 'index.html')));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.md': 'text/plain; charset=utf-8',
};

// /FCSEEE/… と /FCSEEE-HOST/… でページを配る。
export function startStatic() {
  const mounts = { '/FCSEEE/': ROOT };
  if (HOST_DIR) mounts['/FCSEEE-HOST/'] = HOST_DIR;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const mount = Object.keys(mounts).find((m) => url.pathname.startsWith(m));
    if (!mount) { res.writeHead(404).end(); return; }
    let rel = decodeURIComponent(url.pathname.slice(mount.length));
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(mounts[mount], rel);
    if (!file.startsWith(mounts[mount]) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    server,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r)),
  })));
}

// WebSocket で待つ MQTT サーバー。
//   dropBig  … 10KB を超える通信を捨てる
//   noRetain … 保持（retain）しない
//   silent   … WebSocket はつながるが、MQTT には応答しない（サーバー側の不調のまね）
export function startBroker({ dropBig = false, noRetain = false, silent = false } = {}) {
  const aedes = Aedes();
  if (dropBig) {
    aedes.authorizePublish = (client, packet, cb) => {
      if (packet.payload && packet.payload.length > 10000) packet.topic = 'dropped/big';
      cb(null);
    };
  }
  if (noRetain) {
    aedes.persistence.storeRetained = (packet, cb) => cb();
  }
  const httpServer = http.createServer();
  const wss = new WebSocketServer({ server: httpServer });
  wss.on('connection', (ws) => {
    if (silent) return;
    aedes.handle(createWebSocketStream(ws));
  });
  return new Promise((resolve) => httpServer.listen(0, '127.0.0.1', () => {
    resolve({
      url: `ws://127.0.0.1:${httpServer.address().port}`,
      close: () => new Promise((r) => {
        for (const c of wss.clients) c.terminate();
        wss.close();
        aedes.close(() => httpServer.close(() => r()));
      }),
    });
  }));
}

// だれも待っていないポート（いったん開いてすぐ閉じる）
export async function deadUrl() {
  const s = http.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return `ws://127.0.0.1:${port}`;
}

// 小さなテストの進め方：1つ失敗しても続け、最後にまとめて終わりかたを決める。
export function runner() {
  let failed = false;
  return {
    async step(name, fn) {
      try {
        await fn();
        console.log(`ok - ${name}`);
      } catch (err) {
        failed = true;
        console.log(`not ok - ${name}\n${err && err.stack ? err.stack : err}`);
      }
    },
    get failed() { return failed; },
  };
}

// つながらないサーバーへの接続失敗はブラウザが表示するので、エラーの数から除く。
export function watchErrors(page, list) {
  page.on('pageerror', (e) => list.push(`${page.url()} ${e}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/WebSocket connection to 'ws:\/\/127\.0\.0\.1/.test(text)) return;
    list.push(`${page.url()} ${text}`);
  });
}
