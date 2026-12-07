// QRコードを SVG で作る（vendor/qrcode.mjs を使う）。
// 中身は参加ページのアドレスなので、英数字と記号だけ。

import qrcode from '../vendor/qrcode.mjs';

export function qrSvg(text, { margin = 4, level = 'M' } = {}) {
  const qr = qrcode(0, level);
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const size = n + margin * 2;
  let path = '';
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (qr.isDark(r, c)) path += `M${c + margin} ${r + margin}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="参加用のQRコード">`
    + `<rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

// チーム端末の参加ページのアドレス。参加番号はアドレスの「#」の後ろに入れる
// （「#」の後ろはサーバーへ送られない）。
//   base … 参加ページ（https://…/FCSEEE/）
//   extraSearch … 開発用の ?brokers= などを引き継ぐとき
export function joinUrl(base, code, extraSearch = '') {
  const u = new URL(base);
  if (extraSearch) u.search = extraSearch;
  u.hash = `c=${code}`;
  return u.toString();
}

// アドレスの「#c=123456」から参加番号を読む。
export function codeFromHash(hash) {
  const m = /(?:^#|&)c=(\d{6})(?:&|$)/.exec(String(hash || ''));
  return m ? m[1] : null;
}
