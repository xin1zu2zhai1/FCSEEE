import test from 'node:test';
import assert from 'node:assert/strict';
import { KANJI_150, PRESETS, validateMessage, normalize, makeCustomRule } from '../shared/rules.js';

const A = PRESETS.A;
const B = PRESETS.B;
const messages = (r) => r.errors.map((e) => e.message);

test('指定の漢字は150字で、重なりがない', () => {
  const chars = Array.from(KANJI_150);
  assert.equal(chars.length, 150);
  assert.equal(new Set(chars).size, 150);
});

test('制限A：ひらがな・カタカナ・数字・句読点は使える', () => {
  const r = validateMessage(A, { words: ['こんにちは', 'ワレワレ', '3', 'ほし。', 'ラーメン'] });
  assert.equal(r.ok, true, messages(r).join());
});

test('制限A：全角数字や半角カナはそろえて受け付ける', () => {
  const r = validateMessage(A, { words: ['１２３', 'ｱｲｳ'] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.normalized.words, ['123', 'アイウ']);
});

test('制限A：漢字・アルファベット・空白・中黒は使えない', () => {
  assert.deepEqual(messages(validateMessage(A, { words: ['星'] })), ['漢字は使えません']);
  assert.deepEqual(messages(validateMessage(A, { words: ['hi'] })), ['アルファベットは使えません']);
  assert.deepEqual(messages(validateMessage(A, { words: ['あ い'] })), ['空白は使えません']);
  assert.deepEqual(messages(validateMessage(A, { words: ['ア・イ'] })), ['「・」は使えない文字です']);
  assert.match(messages(validateMessage(A, { words: ['ら-めん'] }))[0], /のばす音/);
});

test('制限A：1つのことばは5文字まで、ことばは5こまで', () => {
  assert.deepEqual(messages(validateMessage(A, { words: ['あいうえおか'] })), ['1つのことばは5文字までです']);
  assert.deepEqual(messages(validateMessage(A, { words: ['あ', 'い', 'う', 'え', 'お', 'か'] })), ['ことばは5こまでです']);
  // 空の欄は数えない
  assert.equal(validateMessage(A, { words: ['あ', '', ' ', 'い'] }).ok, true);
});

test('制限A：何も書かず絵もないと送れない。絵だけなら送れる', () => {
  assert.equal(validateMessage(A, { words: ['', ''] }).ok, false);
  assert.equal(validateMessage(A, { words: [], images: 1 }).ok, true);
  assert.deepEqual(messages(validateMessage(A, { words: ['あ'], images: 2 })), ['絵は1枚までです']);
});

test('制限B：指定の漢字・数字・記号は使える', () => {
  const r = validateMessage(B, { text: '私友。2＋3＝5、星来' });
  assert.equal(r.ok, true, messages(r).join());
  assert.equal(r.normalized.text, '私友。2+3=5、星来');
  assert.equal(validateMessage(B, { text: '10×2÷4－1' }).ok, true);
});

test('制限B：指定外の漢字とひらがなは使えない', () => {
  assert.deepEqual(messages(validateMessage(B, { text: '海' })), ['「海」は使える漢字にありません']);
  assert.deepEqual(messages(validateMessage(B, { text: '私は' })), ['ひらがなは使えません']);
});

test('制限B：20文字まで', () => {
  const ok = '大'.repeat(20);
  const ng = '大'.repeat(21);
  assert.equal(validateMessage(B, { text: ok }).ok, true);
  assert.match(messages(validateMessage(B, { text: ng }))[0], /20文字まで/);
});

test('同じ理由は1回だけ伝える', () => {
  const r = validateMessage(A, { words: ['星星星'] });
  assert.equal(r.errors.length, 1);
});

test('ゆれをそろえる', () => {
  assert.equal(normalize('１＋２−３'), '1+2-3');
  assert.equal(normalize(null), '');
});

test('自由設定は安全な範囲に整える', () => {
  const r = makeCustomRule({ mode: 'words', charsets: ['hiragana', 'nope'], maxWords: 99, maxWordLen: 0, maxImages: 5 });
  assert.deepEqual(r.charsets, ['hiragana']);
  assert.equal(r.maxWords, 20);
  assert.equal(r.maxWordLen, 1);
  assert.equal(r.maxImages, 2);
  assert.throws(() => makeCustomRule({ charsets: [] }));
  const t = makeCustomRule({ mode: 'text', charsets: ['digit'], maxChars: 'x' });
  assert.equal(t.maxChars, 20);
});
