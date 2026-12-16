'use strict';
/* 원문 아래 한글 발음: kuromoji(형태소 분석, IPADIC)로 읽는 법을 구한 뒤 한글로 옮김 */
const Yomi = (() => {
  let tk = null, loading = null;
  const cache = new Map();

  function load() {
    if (tk) return Promise.resolve(tk);
    if (!loading) {
      loading = new Promise((res, rej) => {
        const go = () => window.kuromoji.builder({ dicPath: 'lib/kdict/' }).build((err, t) => { if (err) { loading = null; rej(err); } else { tk = t; res(t); } });
        if (window.kuromoji) return go();
        const s = document.createElement('script'); s.src = 'lib/kuromoji.js';
        s.onload = go; s.onerror = () => { loading = null; rej(new Error('kuromoji')); };
        document.head.appendChild(s);
      });
    }
    return loading;
  }

  /* ---- 가나 → 한글 ---- */
  const K = {
    あ: '아', い: '이', う: '우', え: '에', お: '오', か: '카', き: '키', く: '쿠', け: '케', こ: '코', が: '가', ぎ: '기', ぐ: '구', げ: '게', ご: '고',
    さ: '사', し: '시', す: '스', せ: '세', そ: '소', ざ: '자', じ: '지', ず: '즈', ぜ: '제', ぞ: '조', た: '타', ち: '치', つ: '츠', て: '테', と: '토',
    だ: '다', ぢ: '지', づ: '즈', で: '데', ど: '도', な: '나', に: '니', ぬ: '누', ね: '네', の: '노', は: '하', ひ: '히', ふ: '후', へ: '헤', ほ: '호',
    ば: '바', び: '비', ぶ: '부', べ: '베', ぼ: '보', ぱ: '파', ぴ: '피', ぷ: '푸', ぺ: '페', ぽ: '포', ま: '마', み: '미', む: '무', め: '메', も: '모',
    や: '야', ゆ: '유', よ: '요', ら: '라', り: '리', る: '루', れ: '레', ろ: '로', わ: '와', ゐ: '이', ゑ: '에', を: '오', ゔ: '부',
    ぁ: '아', ぃ: '이', ぅ: '우', ぇ: '에', ぉ: '오', ゃ: '야', ゅ: '유', ょ: '요', ゎ: '와',
    きゃ: '캬', きゅ: '큐', きょ: '쿄', ぎゃ: '갸', ぎゅ: '규', ぎょ: '교', しゃ: '샤', しゅ: '슈', しょ: '쇼', じゃ: '자', じゅ: '주', じょ: '조',
    ちゃ: '차', ちゅ: '추', ちょ: '초', ぢゃ: '자', ぢゅ: '주', ぢょ: '조', にゃ: '냐', にゅ: '뉴', にょ: '뇨', ひゃ: '햐', ひゅ: '휴', ひょ: '효',
    びゃ: '뱌', びゅ: '뷰', びょ: '뵤', ぴゃ: '퍄', ぴゅ: '퓨', ぴょ: '표', みゃ: '먀', みゅ: '뮤', みょ: '묘', りゃ: '랴', りゅ: '류', りょ: '료',
    ふぁ: '화', ふぃ: '휘', ふぇ: '훼', ふぉ: '훠', てぃ: '티', でぃ: '디', とぅ: '투', どぅ: '두', うぃ: '위', うぇ: '웨', うぉ: '워',
    ゔぁ: '바', ゔぃ: '비', ゔぇ: '베', ゔぉ: '보', しぇ: '셰', じぇ: '제', ちぇ: '체', つぁ: '차', つぃ: '치', つぇ: '체', つぉ: '초', いぇ: '예',
    くぁ: '콰', ぐぁ: '과', てゅ: '튜', でゅ: '듀', ふゅ: '휴',
  };
  const PUNCT = { '、': ', ', '。': '. ', '！': '!', '？': '?', '!': '!', '?': '?', '…': '…', '‥': '‥', '「': '“', '」': '”', '『': '“', '』': '”', '～': '~', '〜': '~', '・': '·', '　': ' ' };
  const hira = s => s.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
  const addFinal = (syl, f) => {
    const c = syl.charCodeAt(0) - 0xac00;
    if (c < 0 || c > 11171 || c % 28) return null;
    return String.fromCharCode(0xac00 + c + f);
  };
  function kanaToHangul(kana) {
    const s = hira(kana.normalize('NFKC'));
    let out = '';
    for (let i = 0; i < s.length;) {
      const two = s.slice(i, i + 2), one = s[i];
      if (K[two]) { out += K[two]; i += 2; continue; }
      if (one === 'っ' || one === 'ッ') {
        const last = out.slice(-1), w = addFinal(last, 19); // ㅅ 받침
        if (w) out = out.slice(0, -1) + w; // 앞 글자에 이미 받침이 있으면 생략
        i++; continue;
      }
      if (one === 'ん') {
        const last = out.slice(-1), w = addFinal(last, 4); // ㄴ 받침
        if (w) out = out.slice(0, -1) + w; else out += '은';
        i++; continue;
      }
      if (one === 'ー' || one === '－') { out += '-'; i++; continue; }
      if (K[one]) { out += K[one]; i++; continue; }
      out += PUNCT[one] !== undefined ? PUNCT[one] : one; i++;
    }
    return out;
  }

  // 조사·조동사·접미사처럼 앞말에 붙는 것은 띄우지 않음
  const attach = t => t.pos === '助詞' || t.pos === '助動詞' || t.pos === '記号' || t.pos_detail_1 === '接尾' || t.pos_detail_1 === '非自立';
  const isKana = s => /^[ぁ-ゟ゠-ヿー～〜]+$/.test(s);

  function hangul(text) {
    if (!tk) return null;
    if (cache.has(text)) return cache.get(text);
    const parts = [];
    for (const line of text.split('\n')) {
      // 1) 낱말마다 읽는 법(가나) 구하기
      const items = [];
      for (const t of tk.tokenize(line)) {
        const sym = t.pos === '記号' || /^[\s\p{P}\p{S}]+$/u.test(t.surface_form);
        const pr = t.pronunciation && t.pronunciation !== '*' ? t.pronunciation : t.reading && t.reading !== '*' ? t.reading : null;
        const kana = sym ? null : pr || (isKana(t.surface_form) ? t.surface_form : null);
        let glue = items.length > 0 && attach(t);
        // やべえ의 え, あっ의 っ처럼 앞말에 붙은 짧은 가나는 띄우지 않음
        if (!glue && items.length && kana && /^[ぁ-ぉあいうえおァ-ォアイウエオーっッ]{1,2}$/.test(t.surface_form) && items[items.length - 1].kana) glue = true;
        items.push({ t, sym, kana, glue });
      }
      // 2) 낱말 첫머리의 っ·ん은 앞 낱말 받침으로 (って → 앞말+ㅅ 테, んだ → 앞말+ㄴ 다)
      for (let k = 1; k < items.length; k++) {
        const it = items[k], pv = items[k - 1];
        if (it.kana && pv.kana && /^[っッんン]/.test(it.kana)) { pv.kana += it.kana[0]; it.kana = it.kana.slice(1); it.glue = true; }
      }
      // 3) 한글로 바꾸고 띄어쓰기
      let out = '';
      for (const it of items) {
        let r;
        if (it.sym) r = [...it.t.surface_form].map(c => PUNCT[c] !== undefined ? PUNCT[c] : c).join('');
        else if (it.kana != null) r = kanaToHangul(it.kana);
        else r = it.t.surface_form; // 읽는 법을 모르는 한자는 그대로
        if (out && !it.glue && !it.sym && !/[\s“]$/.test(out)) out += ' ';
        out += r;
      }
      parts.push(out.replace(/\s+([,.!?…”])/g, '$1').replace(/\s{2,}/g, ' ').trim());
    }
    const res = parts.join('\n');
    if (cache.size > 2000) cache.clear();
    cache.set(text, res);
    return res;
  }
  // 낱말 경계: [{s, e, pos, pd1, surf}] (원문 글자 위치)
  const tokCache = new Map();
  function tokens(text) {
    if (!tk) return null;
    if (tokCache.has(text)) return tokCache.get(text);
    const out = []; let p = 0;
    for (const t of tk.tokenize(text)) {
      const i = text.indexOf(t.surface_form, p); if (i < 0) continue;
      out.push({ s: i, e: i + t.surface_form.length, pos: t.pos, pd1: t.pos_detail_1, surf: t.surface_form });
      p = i + t.surface_form.length;
    }
    if (tokCache.size > 500) tokCache.clear();
    tokCache.set(text, out);
    return out;
  }
  return { load, hangul, tokens, ready: () => !!tk, kanaToHangul };
})();
