// 接続先の公開MQTTサーバー（ビンゴと同じ5つ）。すべてに同時につなぐ。
// ポート443の2つは、特殊なポートが塞がれた学校や回線でもつながりやすい。

export const BROKERS = [
  { id: 'eclipse', host: 'mqtt.eclipseprojects.io', port: 443, path: '/mqtt' },
  { id: 'shiftr', host: 'public.cloud.shiftr.io', port: 443, path: '/', username: 'public', password: 'public' },
  { id: 'emqx', host: 'broker.emqx.io', port: 8084, path: '/mqtt' },
  { id: 'hivemq', host: 'broker.hivemq.com', port: 8884, path: '/mqtt' },
  { id: 'mosquitto', host: 'test.mosquitto.org', port: 8081, path: '/mqtt' },
];

// ビンゴと同じ接続設定。
export const CONNECT_OPTIONS = {
  protocolVersion: 4, // MQTT 3.1.1（どのサーバーでも使える）
  keepalive: 30,
  reconnectPeriod: 4000,
  connectTimeout: 10000,
  clean: true,
};

export function brokerUrl(broker) {
  const scheme = broker.scheme || 'wss';
  return `${scheme}://${broker.host}:${broker.port}${broker.path || '/'}`;
}

// 開発用：localhost で開いたときだけ、?brokers=ws://127.0.0.1:9101,ws://127.0.0.1:9102
// のように接続先を差し替えられる。公開サイトでは使えない。
export function resolveBrokers(loc = globalThis.location) {
  if (!loc) return BROKERS;
  const localHosts = ['localhost', '127.0.0.1', '[::1]'];
  if (!localHosts.includes(loc.hostname)) return BROKERS;
  const param = new URLSearchParams(loc.search).get('brokers');
  if (!param) return BROKERS;
  return param.split(',').filter(Boolean).map((raw, i) => {
    const u = new URL(raw);
    return {
      id: `dev${i + 1}`,
      host: u.hostname,
      port: Number(u.port) || (u.protocol === 'wss:' ? 443 : 80),
      path: u.pathname || '/',
      scheme: u.protocol.replace(':', ''),
    };
  });
}
