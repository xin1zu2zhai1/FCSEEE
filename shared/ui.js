// 画面づくりの小さな道具（ホストとチーム端末で共通）。
// 文字は textContent で入れるので、届いた文がそのまま HTML として動くことはない。

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c);
  }
  return node;
}

export const $ = (id) => document.getElementById(id);

export function fmtTime(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function fmtDate(ms) {
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

// 通信サーバーのつながり（●●●○○ 3/5）
export function serverMeter(statuses) {
  const online = statuses.filter((s) => s.state === 'online').length;
  const total = statuses.length;
  const dots = statuses.map((s) => (s.state === 'online' ? '●' : '○')).join('');
  let cls = 'tag ok';
  if (online === 0) cls = 'tag bad';
  else if (online === 1) cls = 'tag warn';
  return el('span', { class: cls, title: statuses.map((s) => `${s.host}: ${s.state}`).join('\n') },
    `通信 ${dots} ${online}/${total}`);
}

// 区切りを入れた参加番号（123 456）
export function spacedCode(code) {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

export function show(id, visible = true) {
  const node = document.getElementById(id);
  if (node) node.hidden = !visible;
}
