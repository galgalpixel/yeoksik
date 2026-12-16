'use strict';
/* 오프라인 일본어 사전 (JMdict/EDICT, EDRDG, CC BY-SA 4.0)
   단어의 첫 글자를 기준으로 64개 파일로 나눠 두고, 필요한 파일만 받아서 씀 */
const Dict = (() => {
  const VER = 'v1', SHARDS = 64, BASE = 'dict/' + VER + '/';
  const shards = new Map(); // 번호 → Promise<Map(key → [line])>

  const kataToHira = s => s.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
  const key = s => kataToHira(s.normalize('NFKC').toLowerCase()).replace(/\s/g, '');
  const shardOf = k => k.codePointAt(0) % SHARDS;
  const file = i => BASE + 'd' + String(i).padStart(2, '0') + '.txt';

  function loadShard(i) {
    if (shards.has(i)) { const p = shards.get(i); shards.delete(i); shards.set(i, p); return p; } // 최근 사용 순서 갱신
    if (shards.size >= 12) shards.delete(shards.keys().next().value); // 메모리 아끼기
    {
      const p = fetch(file(i)).then(r => { if (!r.ok) throw new Error(r.status); return r.text(); }).then(text => {
        const idx = new Map();
        for (const line of text.split('\n')) {
          const m = line.match(/^(\S+)(?: \[([^\]]+)\])? \//); if (!m) continue;
          for (const k of new Set([key(m[1]), m[2] ? key(m[2]) : null])) {
            if (!k || shardOf(k) !== i) continue;
            const a = idx.get(k); if (a) a.push(line); else idx.set(k, [line]);
          }
        }
        return idx;
      });
      p.catch(() => shards.delete(i));
      shards.set(i, p);
    }
    return shards.get(i);
  }

  /* ---- 활용형 → 기본형 ---- */
  const V1 = 1, V5 = 2, VS = 4, VK = 8, ADJ = 16, MASU = 32, TE = 64, VSN = 128, ALL = 0xffff;
  const R = []; // [활용 어미, 기본 어미, 활용형의 성격, 기본형 품사, 설명]
  const r = (i, o, ti, to, why) => R.push([i, o, ti, to, why]);
  // 5단 동사: [기본, あ단, い단, え단, お단, て, た]
  const G = [['う', 'わ', 'い', 'え', 'お', 'って', 'った'], ['く', 'か', 'き', 'け', 'こ', 'いて', 'いた'], ['ぐ', 'が', 'ぎ', 'げ', 'ご', 'いで', 'いだ'],
    ['す', 'さ', 'し', 'せ', 'そ', 'して', 'した'], ['つ', 'た', 'ち', 'て', 'と', 'って', 'った'], ['ぬ', 'な', 'に', 'ね', 'の', 'んで', 'んだ'],
    ['ぶ', 'ば', 'び', 'べ', 'ぼ', 'んで', 'んだ'], ['む', 'ま', 'み', 'め', 'も', 'んで', 'んだ'], ['る', 'ら', 'り', 'れ', 'ろ', 'って', 'った']];
  for (const [u, a, i, e, o, te, ta] of G) {
    r(a + 'ない', u, ADJ, V5, '부정'); r(a + 'ず', u, ALL, V5, '부정(~하지 않고)'); r(a + 'ぬ', u, ALL, V5, '부정(문어)');
    r(a + 'ん', u, ALL, V5, '부정(구어)');
    r(i + 'ます', u, MASU, V5, '정중'); r(i, u, ALL, V5, '연용형');
    r(te, u, TE, V5, 'て형'); r(ta, u, ALL, V5, '과거');
    r(ta + 'ら', u, ALL, V5, '가정(~하면)'); r(ta + 'り', u, ALL, V5, '나열(~하거나)');
    r(e + 'る', u, V1, V5, '가능'); r(a + 'れる', u, V1, V5, '수동'); r(a + 'せる', u, V1, V5, '사역'); r(a + 'される', u, V1, V5, '사역수동');
    r(o + 'う', u, ALL, V5, '의지'); r(e, u, ALL, V5, '명령'); r(e + 'ば', u, ALL, V5, '가정');
    r(i + 'たい', u, ADJ, V5, '희망'); r(i + 'そう', u, ALL, V5, '~할 것 같다'); r(i + 'なさい', u, ALL, V5, '명령(정중)');
    r(i + 'すぎる', u, V1, V5, '지나침'); r(i + 'やがる', u, V5, V5, '비하(~하고 자빠졌다)');
  }
  r('って', 'く', TE, V5, 'て형'); r('った', 'く', ALL, V5, '과거'); // 行く
  // 1단 동사
  for (const [i, why, ti] of [['ない', '부정', ADJ], ['ず', '부정(~하지 않고)', ALL], ['ぬ', '부정(문어)', ALL], ['ん', '부정(구어)', ALL],
    ['ます', '정중', MASU], ['', '연용형', ALL], ['て', 'て형', TE], ['た', '과거', ALL], ['たら', '가정(~하면)', ALL], ['たり', '나열(~하거나)', ALL],
    ['られる', '수동·가능', V1], ['れる', '가능(구어)', V1], ['させる', '사역', V1], ['よう', '의지', ALL], ['ろ', '명령', ALL], ['よ', '명령', ALL],
    ['れば', '가정', ALL], ['たい', '희망', ADJ], ['そう', '~할 것 같다', ALL], ['なさい', '명령(정중)', ALL], ['すぎる', '지나침', V1], ['やがる', '비하', V5]])
    r(i + '', 'る', ti, V1, why);
  // する / 来る
  for (const [i, why, ti] of [['しない', '부정', ADJ], ['せず', '부정', ALL], ['します', '정중', MASU], ['し', '연용형', ALL], ['して', 'て형', TE], ['した', '과거', ALL],
    ['したら', '가정', ALL], ['させる', '사역', V1], ['される', '수동', V1], ['しよう', '의지', ALL], ['しろ', '명령', ALL], ['せよ', '명령', ALL], ['すれば', '가정', ALL], ['したい', '희망', ADJ]])
    r(i, 'する', ti, VS, why);
  for (const b of ['く', '来']) {
    const k = b === 'く' ? ['こ', 'き', 'く'] : ['来', '来', '来'];
    for (const [i, why, ti] of [[k[0] + 'ない', '부정', ADJ], [k[1] + 'ます', '정중', MASU], [k[1] + 'て', 'て형', TE], [k[1] + 'た', '과거', ALL], [k[1] + 'たら', '가정', ALL],
      [k[0] + 'よう', '의지', ALL], [k[0] + 'い', '명령', ALL], [k[2] + 'れば', '가정', ALL], [k[0] + 'られる', '수동·가능', V1], [k[0] + 'れる', '가능(구어)', V1], [k[1] + 'たい', '희망', ADJ]])
      r(i, b === 'く' ? 'くる' : '来る', ti, VK, why);
  }
  // い형용사
  for (const [i, why, ti] of [['くない', '부정', ADJ], ['かった', '과거', ALL], ['くて', 'て형', ALL], ['く', '부사형', ALL], ['ければ', '가정', ALL],
    ['さ', '명사형', ALL], ['そう', '~해 보인다', ALL], ['すぎる', '지나침', V1], ['かったら', '가정', ALL], ['くなる', '~해지다', V5]])
    r(i, 'い', ti, ADJ, why);
  // ます형의 활용
  for (const [i, why] of [['ました', '과거'], ['ません', '부정'], ['ませんでした', '과거 부정'], ['ましょう', '권유'], ['まして', 'て형'], ['ましたら', '가정']]) r(i, 'ます', ALL, MASU, why);
  // て형에 붙는 말
  for (const [i, o, ti, why] of [['ている', 'て', V1, '~하고 있다'], ['てる', 'て', V1, '~하고 있다(구어)'], ['ていた', 'て', ALL, '~하고 있었다'], ['てた', 'て', ALL, '~하고 있었다(구어)'],
    ['でいる', 'で', V1, '~하고 있다'], ['でる', 'で', V1, '~하고 있다(구어)'], ['でた', 'で', ALL, '~하고 있었다(구어)'],
    ['ておく', 'て', V5, '~해 두다'], ['とく', 'て', V5, '~해 두다(구어)'], ['どく', 'で', V5, '~해 두다(구어)'],
    ['てしまう', 'て', V5, '~해 버리다'], ['ちゃう', 'て', V5, '~해 버리다(구어)'], ['ちまう', 'て', V5, '~해 버리다(구어)'], ['じゃう', 'で', V5, '~해 버리다(구어)'],
    ['ちゃった', 'て', ALL, '~해 버렸다(구어)'], ['じゃった', 'で', ALL, '~해 버렸다(구어)'], ['てくれ', 'て', ALL, '~해 줘'], ['でくれ', 'で', ALL, '~해 줘'],
    ['てください', 'て', ALL, '~해 주세요'], ['でください', 'で', ALL, '~해 주세요'], ['てみる', 'て', V1, '~해 보다'], ['でみる', 'で', V1, '~해 보다'],
    ['ては', 'て', ALL, '~해서는'], ['ちゃ', 'て', ALL, '~해서는(구어)'], ['じゃ', 'で', ALL, '~해서는(구어)'], ['ても', 'て', ALL, '~해도'], ['でも', 'で', ALL, '~해도']])
    r(i, o, ti, TE, why);
  // 구어체: 〜ねえ(ない), 〜えー(〜あい·〜おい 형용사)
  for (const t of ['ねえ', 'ねぇ', 'ねー', 'ねエ']) r(t, 'ない', ALL, ADJ, '부정(구어)');
  r('なきゃ', 'なければ', ALL, ALL, '~해야(구어)'); r('なくちゃ', 'なくては', ALL, ALL, '~해야(구어)'); r('なくっちゃ', 'なくては', ALL, ALL, '~해야(구어)');
  r('なけりゃ', 'なければ', ALL, ALL, '~해야(구어)'); r('ないと', 'ない', ALL, ADJ, '~해야');
  r('くては', 'い', ALL, ADJ, '~하지 않으면'); r('ければ', 'い', ALL, ADJ, '가정');
  const E2A = { え: 'あ', け: 'か', げ: 'が', せ: 'さ', ぜ: 'ざ', て: 'た', で: 'だ', ね: 'な', へ: 'は', べ: 'ば', ぺ: 'ぱ', め: 'ま', れ: 'ら' };
  const E2O = { え: 'お', け: 'こ', げ: 'ご', せ: 'そ', ぜ: 'ぞ', て: 'と', で: 'ど', ね: 'の', へ: 'ほ', べ: 'ぼ', ぺ: 'ぽ', め: 'も', れ: 'ろ' };
  for (const e in E2A) for (const t of ['え', 'ぇ', 'ー']) { r(e + t, E2A[e] + 'い', ALL, ADJ, '구어체(~아이→~에)'); r(e + t, E2O[e] + 'い', ALL, ADJ, '구어체(~오이→~에)'); }
  r('ぇ', 'い', ALL, ADJ, '구어체'); r('ー', '', ALL, ALL, '장음 생략');
  R.sort((a, b) => b[0].length - a[0].length);

  function deinflect(word) {
    const out = [{ w: word, t: ALL, why: [] }], seen = new Map([[word, ALL]]);
    for (let k = 0; k < out.length && out.length < 300; k++) {
      const cur = out[k];
      if (cur.why.length >= 4) continue;
      for (const [i, o, ti, to, why] of R) {
        if (ti === ALL ? cur.t !== ALL : !(cur.t & ti)) continue; // 맨 끝 어미 규칙은 원래 낱말에만 (まみれに→まみれぬ→まみれる 같은 엉뚱한 연결 막기)
        if (i ? !cur.w.endsWith(i) : cur.why.length) continue; // 어미 없는 규칙(연용형)은 맨 처음에만
        const base = (i ? cur.w.slice(0, -i.length) : cur.w) + o;
        if (!base || base.length > cur.w.length + 3) continue;
        const prev = seen.get(base);
        if (prev !== undefined && (prev & to) === to) continue;
        seen.set(base, (prev || 0) | to);
        out.push({ w: base, t: to, why: [why, ...cur.why] });
      }
    }
    return out;
  }

  const POS = { v1: V1, 'v1-s': V1, vz: V1, 'vs-i': VS, 'vs-s': VS, 'vs-c': VS, vs: VSN, vk: VK, 'adj-i': ADJ, 'adj-ix': ADJ };
  function posMask(line) {
    let m = 0; const re = /\(([^)]*)\)/g; let x;
    while ((x = re.exec(line))) for (const p of x[1].split(',')) { if (POS[p]) m |= POS[p]; else if (/^v5/.test(p)) m |= V5; }
    return m;
  }
  function parse(line) {
    const m = line.match(/^(\S+)(?: \[([^\]]+)\])? \/(.*)\/$/);
    const body = m ? m[3] : '';
    const parts = body.split('/').filter(x => x && x !== '(P)');
    return { word: m ? m[1] : line, read: m && m[2] || '', common: /\/\(P\)\//.test(line), glosses: parts };
  }

  async function lookup(text, max = 6) {
    text = text.slice(0, 14);
    const sp = text.search(/\s/); if (sp >= 0) text = text.slice(0, sp); // 띄어쓰기는 낱말 경계
    if (!text) return [];
    const cands = [];
    for (let len = Math.min(text.length, 14); len >= 1; len--) {
      const sub = text.slice(0, len);
      for (const d of deinflect(sub)) {
        cands.push({ len, surf: sub, ...d, k: key(d.w) });
        // 勉強してる → 勉強する → 명사 勉強(する동사)
        if ((d.t & VS) && d.why.length && d.w.endsWith('する') && d.w.length > 2) cands.push({ len, surf: sub, w: d.w, t: VSN, why: d.why, k: key(d.w.slice(0, -2)) });
      }
    }
    const need = new Set(cands.filter(c => c.k).map(c => shardOf(c.k)));
    const idx = new Map();
    await Promise.all([...need].map(async i => idx.set(i, await loadShard(i))));
    const found = [], seenLine = new Map();
    for (const c of cands) {
      if (!c.k) continue;
      const lines = idx.get(shardOf(c.k)).get(c.k); if (!lines) continue;
      for (const line of lines) {
        if (c.t !== ALL && !(posMask(line) & c.t)) continue;
        if (seenLine.has(line)) { seenLine.get(line).lens.add(c.len); continue; }
        const item = { ...parse(line), len: c.len, lens: new Set([c.len]), surf: c.surf, base: c.w, why: c.why };
        seenLine.set(line, item); found.push(item);
      }
    }
    found.sort((a, b) => b.len - a.len || a.why.length - b.why.length || b.common - a.common);
    // 같은 뜻(다른 표기) 묶기
    const groups = [], byGloss = new Map();
    for (const f of found) {
      const g = f.glosses.join('/');
      const hit = byGloss.get(g);
      if (hit) { for (const L of f.lens) hit.lens.add(L); if (!hit.forms.some(x => x.word === f.word && x.read === f.read)) hit.forms.push({ word: f.word, read: f.read }); continue; }
      const grp = { forms: [{ word: f.word, read: f.read }], glosses: f.glosses, common: f.common, len: f.len, lens: new Set(f.lens), surf: f.surf, base: f.base, why: f.why };
      byGloss.set(g, grp); groups.push(grp);
      if (groups.length >= max) break;
    }
    return groups;
  }

  async function downloadAll(progress) {
    let done = 0;
    // 파일만 받아 두면 앱 저장본(서비스 워커)에 들어가서 인터넷 없이도 찾을 수 있음
    for (let i = 0; i < SHARDS; i++) {
      const r = await fetch(file(i)); if (!r.ok) throw new Error('사전 파일 ' + i + ' 받기 실패');
      await r.arrayBuffer(); progress && progress(++done, SHARDS);
    }
  }
  async function cachedCount() {
    if (!('caches' in self)) return 0;
    let n = 0; const c = await caches.open('note-dict-' + VER);
    for (let i = 0; i < SHARDS; i++) if (await c.match(new URL(file(i), location.href).href)) n++;
    return n;
  }
  // 한자 낱말의 읽기 (용어집에 한자로 넣은 말을 가나로 써도 찾게)
  async function readings(word) {
    const k = key(word); if (!k) return [];
    const idx = await loadShard(shardOf(k));
    const lines = (idx.get(k) || []).map(parse).filter(e => e.word === word && e.read);
    const common = lines.filter(e => e.common);
    return [...new Set((common.length ? common : lines).map(e => e.read))];
  }
  const naver = w => 'https://ja.dict.naver.com/#/search?query=' + encodeURIComponent(w);
  return { lookup, downloadAll, deinflect, cachedCount, readings, naver, SHARDS };
})();
