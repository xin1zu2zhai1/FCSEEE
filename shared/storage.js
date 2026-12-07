// 端末への保存（localStorage）。2つのサイトは同じドメイン（xin1zu2zhai1.github.io）に
// あり保存場所を共有するので、キーの頭に「fcseee-host:」「fcseee-team:」をつけて分ける。
// プライベートブラウズなどで保存できなくても、止まらずに動く。

export function createStore(prefix, backend = defaultBackend()) {
  const full = (key) => `${prefix}:${key}`;
  return {
    get available() {
      return probe(backend);
    },
    get(key, fallback = null) {
      try {
        const raw = backend && backend.getItem(full(key));
        return raw == null ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try {
        backend.setItem(full(key), JSON.stringify(value));
        return true;
      } catch {
        return false;
      }
    },
    // この頭（prefix）のキーの一覧（頭を除いたもの）
    keys() {
      const out = [];
      try {
        for (let i = 0; i < backend.length; i += 1) {
          const k = backend.key(i);
          if (k && k.startsWith(`${prefix}:`)) out.push(k.slice(prefix.length + 1));
        }
      } catch {
        /* 保存できない環境では空 */
      }
      return out;
    },
    remove(key) {
      try {
        backend.removeItem(full(key));
      } catch {
        /* 保存できない環境では何もしない */
      }
    },
  };
}

function defaultBackend() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function probe(backend) {
  if (!backend) return false;
  try {
    const k = '__fcseee_probe__';
    backend.setItem(k, '1');
    backend.removeItem(k);
    return true;
  } catch {
    return false;
  }
}
