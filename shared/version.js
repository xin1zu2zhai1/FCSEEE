// ホスト（FCSEEE-HOST）とチーム端末（FCSEEE）の両方が読み込む共通の定数。
// 通信の形を変えたら PROTOCOL_VERSION を上げる。版が違う端末どうしは
// 「ページを再読み込みしてください」と表示して、混ざらないようにする。

export const APP_NAME = 'FCSEEE';
export const PROTOCOL_VERSION = 1;

// 公開MQTTサーバー上の宛先（トピック）の先頭。他のアプリと重ならない名前にする。
export const APP_NS = 'fcseee1';

// 操作のないルームを無効にするまでの日数（日をまたぐ授業に対応するため長め）。
export const SESSION_TTL_DAYS = 14;

// 1通の上限（暗号化前のJSONの大きさ）。5つのサーバーへ同時に送るので小さく保つ。
export const MAX_MESSAGE_BYTES = 30 * 1024;
