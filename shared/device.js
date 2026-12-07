// 端末まわりの手助け：画面を消さない、画面に戻ったときの処理、機能の確認。

// 画面を消さない（Wake Lock）。画面に戻るたびに取り直す。
// 対応していない端末では何もしない。戻り値の release() で解除。
export function keepAwake() {
  let lock = null;
  let active = true;
  const supported = typeof navigator !== 'undefined' && 'wakeLock' in navigator;

  async function acquire() {
    if (!supported || !active || document.visibilityState !== 'visible') return;
    try {
      lock = await navigator.wakeLock.request('screen');
    } catch {
      lock = null;
    }
  }
  const onVisible = () => { acquire(); };
  if (supported) {
    document.addEventListener('visibilitychange', onVisible);
    acquire();
  }
  return {
    supported,
    get held() { return !!lock && !lock.released; },
    release() {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
      if (lock) lock.release().catch(() => {});
      lock = null;
    },
  };
}

// 画面に戻ったとき（タブを裏から表に戻した、スリープから復帰した）に fn を呼ぶ。
export function onVisible(fn) {
  const handler = () => { if (document.visibilityState === 'visible') fn(); };
  document.addEventListener('visibilitychange', handler);
  window.addEventListener('pageshow', handler);
  window.addEventListener('online', fn);
  return () => {
    document.removeEventListener('visibilitychange', handler);
    window.removeEventListener('pageshow', handler);
    window.removeEventListener('online', fn);
  };
}

// この端末で使える機能の一覧（接続テスト画面で表示する）。
export function diagnose() {
  let storage = false;
  try {
    const k = '__fcseee_probe__';
    localStorage.setItem(k, '1');
    localStorage.removeItem(k);
    storage = true;
  } catch {
    storage = false;
  }
  return {
    secureContext: !!globalThis.isSecureContext,
    webCrypto: !!(globalThis.crypto && globalThis.crypto.subtle),
    storage,
    wakeLock: typeof navigator !== 'undefined' && 'wakeLock' in navigator,
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
  };
}
