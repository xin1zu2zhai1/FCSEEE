// 通信文のルール（文字制限）の判定。チーム端末の入力画面と、ホストの再チェックの両方で使う。

// 原案「制限の例②」の指定の漢字150字。
export const KANJI_150 = [
  '体目耳口手足頭肉毛羽声生心息命男女親子幼',
  '卵見言聞歩立動作使来行入出会交合分休変持',
  '好嫌楽和愛歌求食売買壊守助反防勝負害知思',
  '問答学伝比話読書数語文図白黒色円角形半面',
  '線点球時音熱量力有無物個気理化実何不可仮',
  '大中小少多強弱重遠近細良悪新古早今毎日月',
  '星年上下前後内外名君友客家水木土川野石虫',
  '火金技車光集従難戦私',
].join('');

const KANJI_SET = new Set(Array.from(KANJI_150));

// 文字の種類
export const CHARSETS = {
  digit: { label: '数字', test: (c) => c >= '0' && c <= '9' },
  hiragana: { label: 'ひらがな', test: (c) => (c >= 'ぁ' && c <= 'ゖ') || c === 'ゝ' || c === 'ゞ' || c === 'ー' },
  katakana: { label: 'カタカナ', test: (c) => (c >= 'ァ' && c <= 'ヺ') || c === 'ー' || c === 'ヽ' || c === 'ヾ' },
  punct: { label: '「、」「。」', test: (c) => c === '、' || c === '。' },
  math: { label: '＋－×÷＝', test: (c) => '+-×÷='.includes(c) },
  kanji150: { label: '指定の漢字150字', test: (c) => KANJI_SET.has(c) },
};

// ルールの組み合わせ
//   words … 単語ごとの入力欄（maxWords 個まで、1つ maxWordLen 文字まで）
//   text  … 1つの文（maxChars 文字まで）
export const PRESETS = {
  A: {
    id: 'A',
    label: '制限A（数字・ひらがな・カタカナ）',
    mode: 'words',
    maxWords: 5,
    maxWordLen: 5,
    charsets: ['digit', 'hiragana', 'katakana', 'punct'],
    maxImages: 1,
  },
  B: {
    id: 'B',
    label: '制限B（数字・記号・指定の漢字150字）',
    mode: 'text',
    maxChars: 20,
    charsets: ['digit', 'math', 'punct', 'kanji150'],
    maxImages: 1,
  },
};

// 入力のゆれをそろえる：全角数字→半角、半角カナ→全角、全角記号→半角など。
export function normalize(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/[−‐-―]/g, '-') // いろいろな横線 → マイナス
    .replace(/[＋]/g, '+');
}

function isKanji(c) {
  return /\p{Script=Han}/u.test(c);
}

function isLatin(c) {
  return /[A-Za-z]/.test(c);
}

// 1文字がルールで使えるか。使えなければ子ども向けの理由を返す。
function charProblem(c, rule) {
  if (rule.charsets.some((name) => CHARSETS[name] && CHARSETS[name].test(c))) return null;
  if (/\s/.test(c)) return '空白は使えません';
  if (isKanji(c)) {
    return rule.charsets.includes('kanji150')
      ? `「${c}」は使える漢字にありません`
      : '漢字は使えません';
  }
  if (isLatin(c)) return 'アルファベットは使えません';
  if (CHARSETS.hiragana.test(c)) return 'ひらがなは使えません';
  if (CHARSETS.katakana.test(c)) return 'カタカナは使えません';
  if (c === '-' && rule.charsets.includes('katakana')) return '「-」は使えません（のばす音は「ー」）';
  return `「${c}」は使えない文字です`;
}

// 通信文を調べる。
//   draft … { words: string[] } または { text: string }、images: 絵の枚数
// 戻り値 … { ok, errors: [{ where, index?, char?, message }], normalized }
//   where は 'word'（index は何番目の単語か）, 'text', 'images', 'message'
export function validateMessage(rule, draft) {
  const errors = [];
  const images = Number(draft.images || 0);
  let normalized;

  if (rule.mode === 'words') {
    const words = (draft.words || []).map((w) => normalize(w).trim()).filter((w) => w.length > 0);
    normalized = { words };
    if (words.length > rule.maxWords) {
      errors.push({ where: 'message', message: `ことばは${rule.maxWords}こまでです` });
    }
    words.forEach((w, index) => {
      const chars = Array.from(w);
      if (chars.length > rule.maxWordLen) {
        errors.push({ where: 'word', index, message: `1つのことばは${rule.maxWordLen}文字までです` });
      }
      for (const c of chars) {
        const problem = charProblem(c, rule);
        if (problem) errors.push({ where: 'word', index, char: c, message: problem });
      }
    });
    if (words.length === 0 && images === 0) {
      errors.push({ where: 'message', message: 'ことばを書くか、絵をつけてください' });
    }
  } else {
    const text = normalize(draft.text).trim();
    normalized = { text };
    const chars = Array.from(text);
    if (chars.length > rule.maxChars) {
      errors.push({ where: 'text', message: `${rule.maxChars}文字までです（いま${chars.length}文字）` });
    }
    for (const c of chars) {
      const problem = charProblem(c, rule);
      if (problem) errors.push({ where: 'text', char: c, message: problem });
    }
    if (chars.length === 0 && images === 0) {
      errors.push({ where: 'message', message: '文を書くか、絵をつけてください' });
    }
  }

  if (images > rule.maxImages) {
    errors.push({ where: 'images', message: `絵は${rule.maxImages}枚までです` });
  }

  // 同じ場所の同じ理由は1回だけ伝える（「hi」でもアルファベットの注意は1回）。
  // 文字ごとに理由が変わるもの（「海」は使える漢字にありません）は文に文字が入るので別々に残る。
  const seen = new Set();
  const unique = errors.filter((e) => {
    const k = `${e.where}|${e.index ?? ''}|${e.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  return { ok: unique.length === 0, errors: unique, normalized };
}

// ホストが作る自由設定のルールを、安全な範囲に整える。
export function makeCustomRule(input) {
  const charsets = (input.charsets || []).filter((n) => CHARSETS[n]);
  if (charsets.length === 0) throw new Error('使える文字を1つ以上選んでください');
  const clamp = (v, lo, hi, d) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  const base = {
    id: 'custom',
    label: '自由設定',
    charsets,
    maxImages: clamp(input.maxImages, 0, 2, 1),
  };
  if (input.mode === 'words') {
    return { ...base, mode: 'words', maxWords: clamp(input.maxWords, 1, 20, 5), maxWordLen: clamp(input.maxWordLen, 1, 20, 5) };
  }
  return { ...base, mode: 'text', maxChars: clamp(input.maxChars, 1, 100, 20) };
}
