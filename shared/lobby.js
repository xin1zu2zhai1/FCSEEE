// ルームへの参加（作る順番の2番目）：ルーム、チームの割り当て、練習のあいさつ、接続状態。
//
// ホストはルームの記録（正本）を持ち、変わるたびに「進行状態（state）」を全員へ送る（保持つき）。
// チーム端末は state を見て、自分が担当になれたか、あいさつが届いたかを知る。
// ここには通信を含まない決まりだけを置き、ホストとチーム端末の両方から使う。

import { SESSION_TTL_DAYS } from './version.js';
import { slotId, parseSlot } from './protocol.js';

export const MAX_GROUPS = 8;
export const TEAMS = ['A', 'B'];

export const HEARTBEAT_MS = 60 * 1000; // 端末が名乗り直す間隔
export const PRESENCE_TTL_MS = 150 * 1000; // これだけ便りがなければオフライン
export const STATE_INTERVAL_MS = 60 * 1000; // ホストが進行状態を送り直す間隔（待っている間）
export const GREET_RESEND_MS = 5 * 1000; // あいさつが届いたと確かめられるまで送り直す間隔
export const JOIN_WAIT_MS = 10 * 1000; // 参加番号のルームを探す時間
export const CODE_CHECK_MS = 1500; // 参加番号を決める前に、ほかで使われていないか待つ時間
export const CODE_TRIES = 5;
export const DENIED_KEEP = 20;

export const GREETING_TEXT = 'こんにちは！';

const DAY_MS = 24 * 60 * 60 * 1000;

export function slotsFor(groups) {
  const out = [];
  for (let g = 1; g <= groups; g += 1) for (const t of TEAMS) out.push(slotId(g, t));
  return out;
}

export function slotLabel(slot) {
  const s = parseSlot(slot);
  return s ? `グループ${s.g}・チーム${s.t}` : '';
}

export function shortDevice(device) {
  return String(device || '').slice(0, 4);
}

// ---- ホストの記録 -----------------------------------------------------

export function newRoom({ code, groups, now = Date.now() }) {
  const n = Number(groups);
  if (!Number.isInteger(n) || n < 1 || n > MAX_GROUPS) throw new Error(`グループ数は1〜${MAX_GROUPS}です`);
  const teams = {};
  for (const slot of slotsFor(n)) teams[slot] = { device: null, joinedAt: null, greet: null };
  return {
    code, createdAt: now, updatedAt: now, groups: n, phase: 'lobby', setting: null, dealId: null, teams, denied: [],
  };
}

export function expiresAt(room) {
  return room.updatedAt + SESSION_TTL_DAYS * DAY_MS;
}

export function isExpired(room, now = Date.now()) {
  return now >= expiresAt(room);
}

function touch(room, now) {
  room.updatedAt = now;
}

// チーム端末が担当になろうとした。
//   assigned … 空いていたので担当にした
//   owner    … もともと担当
//   conflict … 別の端末が担当（交代にはホストの許可が要る）
//   invalid  … そのチームはない
export function claimSlot(room, slot, device, now = Date.now()) {
  const team = room.teams[slot];
  if (!team || !device) return 'invalid';
  if (team.device === device) return 'owner';
  if (team.device) return 'conflict';
  team.device = device;
  team.joinedAt = now;
  team.greet = null;
  touch(room, now);
  return 'assigned';
}

// ホストが交代を許可した。前の端末のあいさつは消す（新しい端末で送り直す）。
export function approveSwap(room, slot, device, now = Date.now()) {
  const team = room.teams[slot];
  if (!team || !device) return false;
  team.device = device;
  team.joinedAt = now;
  team.greet = null;
  room.denied = room.denied.filter((d) => d.device !== device);
  touch(room, now);
  return true;
}

// ホストが交代を断った。断ったのは、その申し出（req）だけ。
export function denySwap(room, device, req, now = Date.now()) {
  room.denied = [...room.denied.filter((d) => !(d.device === device && d.req === req)), { device, req }]
    .slice(-DENIED_KEEP);
  touch(room, now);
}

// ホストがチームの担当を外した（空きにする）。
export function releaseSlot(room, slot, now = Date.now()) {
  const team = room.teams[slot];
  if (!team || !team.device) return false;
  team.device = null;
  team.joinedAt = null;
  team.greet = null;
  touch(room, now);
  return true;
}

// 担当の端末からあいさつが届いた。担当でない端末からのものは無視する。
export function recordGreet(room, slot, device, env, now = Date.now()) {
  const team = room.teams[slot];
  if (!team || !team.device || team.device !== device) return false;
  if (team.greet && team.greet.id === env.id) return false;
  const text = typeof env.body?.text === 'string' ? env.body.text.slice(0, 40) : GREETING_TEXT;
  team.greet = { id: env.id, at: now, text };
  touch(room, now);
  return true;
}

// 担当の端末が「参加をやめる」を押した。
export function recordLeave(room, slot, device, now = Date.now()) {
  const team = room.teams[slot];
  if (!team || team.device !== device) return false;
  return releaseSlot(room, slot, now);
}

// ---- つながりのまとめ（ホスト） ------------------------------------------

// presence（Presence のつながっている一覧）から、チームごとの様子をまとめる。
//   entries … [{ key, info: { role, slot, device, want, req, v } }]
export function summarize(room, entries) {
  const teams = {};
  for (const slot of Object.keys(room.teams)) teams[slot] = { online: false, viewers: 0 };
  const requests = [];
  const idle = [];
  const deniedSet = new Set(room.denied.map((d) => `${d.device}|${d.req}`));
  for (const e of entries) {
    const info = e.info || {};
    const team = room.teams[info.slot];
    if (info.role === 'team' && team) {
      if (team.device && team.device === info.device) {
        teams[info.slot].online = true;
      } else if (info.req && !deniedSet.has(`${info.device}|${info.req}`)) {
        requests.push({ slot: info.slot, device: info.device, req: info.req, key: e.key });
      }
    } else if (info.role === 'viewer' && team) {
      teams[info.slot].viewers += 1;
    } else if (info.role === 'idle') {
      idle.push(e.key);
    }
  }
  return { teams, requests, idle: idle.length };
}

// 全員に送る進行状態。端末の番号（ランダム）は送るが、名前などは含まない。
export function publicState(room, summary, now = Date.now()) {
  const teams = {};
  for (const [slot, t] of Object.entries(room.teams)) {
    const s = summary.teams[slot] || { online: false, viewers: 0 };
    teams[slot] = {
      device: t.device,
      online: !!t.device && s.online,
      viewers: s.viewers,
      greet: t.greet ? { id: t.greet.id, at: t.greet.at } : null,
    };
  }
  return {
    kind: 'state',
    at: now,
    phase: room.phase,
    setting: room.setting || null, // 遭遇状況など（全チームに知らせる）
    dealId: room.dealId || null, // カードを配るたびに変わる番号
    groups: room.groups,
    expiresAt: expiresAt(room),
    teams,
    denied: room.denied,
  };
}

// ---- チーム端末から見た自分の様子 ------------------------------------------

// state … ホストから届いた進行状態
// me    … { role: 'team' | 'viewer', slot, device, req, wasOwner }
// 戻り値：
//   owner    … 自分が担当
//   joining  … 空きを選んだので、担当になるのを待っている
//   waiting  … 別の端末が担当。ホストの許可を待っている
//   denied   … ホストが交代を断った
//   replaced … 担当だったが、別の端末に交代した
//   released … 担当だったが、ホストが外した
//   viewer   … 見るだけで参加している
//   invalid  … そのチームはこのルームにない
export function teamStatus(state, me) {
  const team = state && state.teams ? state.teams[me.slot] : null;
  if (!team) return 'invalid';
  if (me.role === 'viewer') return 'viewer';
  if (team.device === me.device) return 'owner';
  if (me.wasOwner) return team.device ? 'replaced' : 'released';
  if ((state.denied || []).some((d) => d.device === me.device && d.req === me.req)) return 'denied';
  return team.device ? 'waiting' : 'joining';
}

// 新しい進行状態か（古いものや同じものは無視する）。
export function isNewerState(prev, next) {
  if (!next || typeof next.at !== 'number') return false;
  return !prev || next.at > prev.at;
}
