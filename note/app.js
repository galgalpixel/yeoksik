'use strict';
/* 번역 노트 — 번역기 없이 쓰는 나만의 용어집·번역 기록 */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const KINDS = ['속어', '은어', '말버릇', '고유명사', '효과음', '호칭', '기타'];
const COMMON = 'common';

/* ---------------- 저장소 ---------------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('beonyeok-note', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const s of ['works', 'terms', 'chars', 'tm']) d.createObjectStore(s, { keyPath: 'id' });
        d.createObjectStore('drafts', { keyPath: 'workId' });
        d.createObjectStore('meta');
      };
      r.onsuccess = () => { DB.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  run(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = DB.db.transaction(store, mode); const req = fn(t.objectStore(store)); let out;
      if (req) req.onsuccess = () => { out = req.result; };
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  },
  all: s => DB.run(s, 'readonly', o => o.getAll()),
  get: (s, k) => DB.run(s, 'readonly', o => o.get(k)),
  put: (s, v, k) => DB.run(s, 'readwrite', o => (k === undefined ? o.put(v) : o.put(v, k))),
  del: (s, k) => DB.run(s, 'readwrite', o => o.delete(k)),
  putMany: (s, arr) => DB.run(s, 'readwrite', o => { for (const v of arr) o.put(v); }),
};

const S = {
  works: [], terms: [], chars: [], tm: [], drafts: {},
  cur: null, tab: 'work',
  settings: { crossWork: false },
  termScope: 'work', termQ: '', editTerm: null,
  tmQ: '', tmChar: '', tmLimit: 150,
};
const draft = () => (S.drafts[S.cur] ||= { workId: S.cur, ep: '', segs: [] });
const work = () => S.works.find(w => w.id === S.cur);
const charsOf = id => S.chars.filter(c => c.workId === id);
const termsFor = id => S.terms.filter(t => t.workId === id || t.workId === COMMON);

let toastT;
function toast(m, ms = 2200) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms); }
function download(text, name, type = 'text/plain;charset=utf-8') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const timers = {};
function later(key, fn, ms = 500) { clearTimeout(timers[key]); timers[key] = setTimeout(fn, ms); }
const saveDraft = () => later('draft', () => DB.put('drafts', draft()));
const saveSettings = () => DB.put('meta', { settings: S.settings, cur: S.cur }, 'settings');

/* ---------------- 일본어 정규화·찾기 ---------------- */
// 전각/반각, 대소문자, 가타카나/히라가나 차이를 무시하고 비교
function normChar(c) {
  let n = c.normalize('NFKC').toLowerCase();
  return n.replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}
function normMap(s, keepSpace) {
  let out = ''; const map = []; let pos = 0;
  for (const c of s) {
    const n = normChar(c);
    if (/^\s+$/.test(n)) { if (keepSpace) { out += ' '; map.push(pos); } } // 띄어쓰기는 낱말 경계로 남김
    else for (const k of n) { out += k; map.push(pos); }
    pos += c.length;
  }
  map.push(pos);
  return { n: out, map };
}
const norm = s => normMap(s || '').n;
const fuzzKey = s => norm(s).replace(/[\p{P}\p{S}ー〜～…・]/gu, '');

function patternsFor(workId, charId) {
  const pats = [];
  const add = (text, info) => { const k = norm(text); if (k) pats.push({ k, info }); };
  for (const t of termsFor(workId)) {
    const info = { type: 'term', id: t.id, src: t.src, tr: t.tr, kind: t.kind, note: t.note, common: t.workId === COMMON };
    add(t.src, info); for (const a of t.alts || []) add(a, info);
  }
  for (const c of charsOf(workId)) {
    if (c.name && c.nameTr) add(c.name, { type: 'name', id: c.id, src: c.name, tr: c.nameTr, kind: '인물' });
    for (const a of c.nameAlts || []) if (c.nameTr) add(a, { type: 'name', id: c.id, src: a, tr: c.nameTr, kind: '인물' });
  }
  const ch = charId && S.chars.find(c => c.id === charId);
  if (ch) for (const p of ch.phrases || []) add(p.src, { type: 'phrase', id: ch.id + p.src, src: p.src, tr: p.tr, kind: ch.name + '의 표현' });
  return pats;
}
/* 한 줄의 용어 표시: 자동으로 찾은 것 중
   ① 형태소 분석상 낱말 중간에서 끊기는 활용형·짧은 가나(つき合い 속의 つき)는 빼고
   ② 직접 확정한 더 긴 낱말 범위 안에 든 것도 빼고
   ③ 사용자가 지운 표시도 뺌 */
function unitRanges(src) {
  const { n, map } = normMap(src, true), out = [];
  for (const u of (work() && work().units) || []) { let i = n.indexOf(u); while (i >= 0) { out.push([map[i], map[i + u.length]]); i = n.indexOf(u, i + 1); } }
  return out;
}
const hideKey = h => `${h.info.type}:${h.info.id}@${h.s}`;
function segHits(s) {
  let hits = findTerms(s.src, patternsFor(S.cur, s.charId));
  const toks = Yomi.tokens(s.src);
  if (toks) {
    const starts = new Set(toks.map(t => t.s)), ends = new Set(toks.map(t => t.e));
    hits = hits.filter(h => {
      const surf = s.src.slice(h.s, h.e);
      const weak = h.info.why || /^[\u3041-\u30ff\u30fc]{1,3}$/.test(surf);
      return !weak || (starts.has(h.s) && ends.has(h.e));
    });
  }
  const ur = unitRanges(s.src);
  if (ur.length) hits = hits.filter(h => !ur.some(([a, b]) => a <= h.s && h.e <= b && b - a > h.e - h.s));
  if ((s.hide || []).length) hits = hits.filter(h => !s.hide.includes(hideKey(h)));
  return hits;
}
const INFL_END = /[うくぐすつぬぶむるい]$/;
const A2E = { か: 'け', が: 'げ', さ: 'せ', ざ: 'ぜ', た: 'て', だ: 'で', な: 'ね', ば: 'べ', ま: 'め', ら: 'れ', あ: 'え',
  こ: 'け', ご: 'げ', そ: 'せ', ぞ: 'ぜ', と: 'て', ど: 'で', の: 'ね', ぼ: 'べ', も: 'め', ろ: 'れ', お: 'え' };
// 활용 설명: 겉에 붙은 것부터 (예: 行かなきゃ → ~해야(구어)), 중간 단계 표시는 생략
function whyText(w) {
  let a = [...w].reverse();
  if (a.length > 1) a = a.filter(x => x !== 'て형');
  if (a.some(x => x.startsWith('~해야'))) a = a.filter(x => x !== '가정' && x !== '부정');
  return a.join(' · ');
}
function findTerms(src, pats) {
  const { n, map } = normMap(src, true);
  const hits = [];
  for (const p of pats) {
    let i = n.indexOf(p.k);
    while (i >= 0) { hits.push({ s: i, e: i + p.k.length, info: p.info }); i = n.indexOf(p.k, i + 1); }
  }
  // 동사·형용사는 기본형으로 넣어 두면 활용형도 찾음 (しゃぶる → しゃぶってる, やばい → やべえ)
  if (typeof Dict !== 'undefined') for (const p of pats) {
    const k = p.k;
    if (k.length < 2 || !INFL_END.test(k)) continue;
    const stems = [k.slice(0, -1)];
    if (k.endsWith('い') && k.length >= 3 && A2E[k[k.length - 2]]) stems.push(k.slice(0, -2) + A2E[k[k.length - 2]]);
    if (k.endsWith('する') && k.length >= 3) stems.push(k.slice(0, -2)); // 勉強する → 勉強して
    for (const st of stems) {
      let i = n.indexOf(st);
      while (i >= 0) {
        for (let len = Math.min(n.length - i, st.length + 10); len > st.length; len--) {
          const sub = n.slice(i, i + len);
          if (sub.includes(' ')) continue;
          if (sub === k) break;
          const d = Dict.deinflect(sub).find(x => x.why.length && x.w === k);
          if (d) { hits.push({ s: i, e: i + len, info: Object.assign({}, p.info, { why: d.why }) }); break; }
        }
        i = n.indexOf(st, i + 1);
      }
    }
  }
  // 같은 자리·같은 길이면 덜 활용된 쪽(なれた: なれる 과거 > なる 가능·과거)
  const steps = h => (h.info.why ? h.info.why.length : 0);
  hits.sort((a, b) => a.s - b.s || (b.e - b.s) - (a.e - a.s) || steps(a) - steps(b));
  const out = []; let end = -1;
  for (const h of hits) {
    if (h.s < end) continue;
    const os = map[h.s], oe = map[h.e];
    if (/\s/.test(src.slice(os, oe))) continue; // 띄어쓰기를 넘어서는 건 한 낱말로 보지 않음
    out.push({ s: os, e: oe, info: h.info }); end = h.e;
  }
  return out;
}

/* 비슷한 문장 찾기 (글자 2개씩 묶어 겹치는 정도) */
function grams(s) {
  const m = new Map(); let n = 0;
  if (s.length === 1) { m.set(s, 1); return { m, n: 1 }; }
  for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); n++; }
  return { m, n };
}
function dice(a, b) {
  if (!a.n || !b.n) return 0;
  let inter = 0; const [x, y] = a.m.size < b.m.size ? [a.m, b.m] : [b.m, a.m];
  for (const [k, v] of x) { const w = y.get(k); if (w) inter += Math.min(v, w); }
  return 2 * inter / (a.n + b.n);
}
function tmGrams(e) { if (!e._g || e._k !== e.src) { e._k = e.src; e._f = fuzzKey(e.src); e._g = grams(e._f); } return e._g; }
function similar(src, charId, workId, limit = 3) {
  const f = fuzzKey(src); if (!f) return [];
  const g = grams(f), res = [];
  for (const e of S.tm) {
    if (!S.settings.crossWork && e.workId !== workId) continue;
    const eg = tmGrams(e);
    let sc = e._f === f ? 1 : dice(g, eg);
    if (sc < 0.45) continue;
    if (sc < 1 && charId && e.charId === charId) sc = Math.min(0.999, sc + 0.03);
    res.push({ e, sc });
  }
  res.sort((a, b) => b.sc - a.sc || (b.e.updated || 0) - (a.e.updated || 0));
  return res.slice(0, limit);
}
/* 예전 원문에서 지금 문장과 다른 글자 표시 */
function diffHtml(old, cur) {
  const a = [...old], b = [...cur];
  if (a.length * b.length > 40000) return esc(old);
  const na = a.map(normChar), nb = b.map(normChar);
  const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    dp[i][j] = na[i] === nb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  let i = 0, j = 0, out = '';
  while (i < a.length) {
    if (j < b.length && na[i] === nb[j]) { out += esc(a[i]); i++; j++; }
    else if (j < b.length && dp[i][j + 1] >= dp[i + 1][j]) j++;
    else { out += `<ins>${esc(a[i])}</ins>`; i++; }
  }
  return out;
}

/* ---------------- 원문 넣기 ---------------- */
function parseText(text) {
  text = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const structured = lines.some(l => /^■\s*\d+\s*쪽/.test(l));
  const segs = [];
  if (!structured) {
    for (const l of lines) { const t = l.trim(); if (t) segs.push({ src: t }); }
    return segs;
  }
  let page = null, pageName = '', last = null;
  for (const raw of lines) {
    const l = raw.replace(/\s+$/, '');
    const h = l.match(/^■\s*(\d+)\s*쪽\s*(?:\((.*)\))?/);
    if (h) { page = +h[1]; pageName = h[2] || ''; last = null; continue; }
    const both = l.match(/^\s*(\d+)\.\s*원문:\s?(.*)$/);
    if (both) { last = { src: both[2], meta: { page, pageName, n: +both[1] } }; segs.push(last); continue; }
    const trl = l.match(/^\s*번역:\s?(.*)$/);
    if (trl && last) { last.tr = trl[1]; continue; }
    const m = l.match(/^\s*(\d+)\.\s?(.*)$/);
    if (m) { last = { src: m[2], meta: { page, pageName, n: +m[1] } }; segs.push(last); continue; }
    if (l.trim() && last) last.src += '\n' + l.trim();
  }
  return segs.filter(s => s.src.trim() || s.tr);
}
function addSegs(list) {
  const d = draft(); let auto = 0; const batch = Date.now();
  for (const x of list) {
    const seg = { id: uid(), src: x.src.trim(), tr: x.tr || '', charId: '', done: false, from: '', meta: x.meta || null, batch, folderId: (view() !== 'all' && view() !== 'none') ? view() : '' };
    if (!seg.tr) {
      const best = similar(seg.src, '', S.cur, 1)[0];
      if (best && best.sc === 1) { seg.tr = best.e.tr; seg.charId = best.e.charId || ''; seg.from = 'tm'; auto++; }
    }
    d.segs.push(seg);
  }
  saveDraft(); renderWork(); window.scrollTo(0, 0);
  toast(`${list.length}줄을 넣었어요` + (auto ? ` · ${auto}줄은 예전 번역으로 채웠어요` : ''), 3000);
}
$('#addSrc').addEventListener('click', () => {
  const v = $('#srcIn').value; const segs = parseText(v);
  if (!segs.length) { toast('원문을 먼저 적어 주세요'); return; }
  addSegs(segs); $('#srcIn').value = ''; $('#inBox').open = false;
});
$('#txtIn').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const segs = parseText(await f.text());
  if (!segs.length) { toast('읽을 수 있는 원문이 없어요'); return; }
  addSegs(segs); $('#inBox').open = false;
});
$('#epIn').addEventListener('input', e => { draft().ep = e.target.value; saveDraft(); });

/* ---------------- 번역 화면 ---------------- */
/* ---------------- 폴더 ---------------- */
const view = () => { const d = draft(); d.folders ||= []; if (!d.view || (d.view !== 'all' && d.view !== 'none' && !d.folders.some(f => f.id === d.view))) d.view = 'all'; return d.view; };
const inView = s => { const v = view(); return v === 'all' || (v === 'none' ? !s.folderId : s.folderId === v); };
const visibleSegs = () => draft().segs.filter(inView);
const selected = new Set(); let selMode = false;
function newFolder(name) {
  const f = { id: uid(), name: name.trim() || '새 폴더' }; draft().folders.push(f); saveDraft(); return f;
}
function folderBar() {
  const d = draft(), v = view();
  const cnt = id => d.segs.filter(x => (id === 'all' ? true : id === 'none' ? !x.folderId : x.folderId === id)).length;
  const chip = (id, label) => `<button class="fchip${v === id ? ' on' : ''}" data-fv="${id}">${label} <small>${cnt(id)}</small></button>`;
  const cur = d.folders.find(f => f.id === v);
  return `<div class="folders">${chip('all', '전체')}${chip('none', '폴더 없음')}${d.folders.map(f => chip(f.id, '📁 ' + esc(f.name))).join('')}
    <button class="fchip add" data-fa="new">＋ 새 폴더</button>
    ${cur ? `<span class="sp"></span><button class="btn sm ghost" data-fa="rename">이름 바꾸기</button><button class="btn sm ghost danger" data-fa="del">폴더 삭제</button>` : ''}</div>`;
}
function selBar() {
  const d = draft();
  return `<div class="selbar"><b>${selected.size}줄 선택</b>
    <button class="btn sm" data-sel="all">보이는 줄 모두 선택</button><button class="btn sm" data-sel="none">선택 해제</button>
    <span class="sp"></span>
    <select id="moveTo" style="width:auto"><option value="">폴더로 옮기기…</option><option value="__none">폴더 없음</option>${d.folders.map(f => `<option value="${f.id}">📁 ${esc(f.name)}</option>`).join('')}<option value="__new">＋ 새 폴더 만들어 옮기기</option></select>
    <button class="btn sm danger" data-sel="del">지우기</button>
    <button class="btn sm pri" data-sel="done">선택 끝</button></div>`;
}

function segLabel(s, i) { return s.meta && s.meta.page != null ? `${s.meta.page}쪽-${s.meta.n}` : `#${i + 1}`; }
function renderWork() {
  const d = draft(); view();
  $('#epIn').value = d.ep || '';
  const segs = visibleSegs();
  const done = segs.filter(s => s.done).length;
  for (const id of [...selected]) if (!d.segs.some(x => x.id === id)) selected.delete(id);
  $('#workBar').innerHTML = (d.segs.length || d.folders.length ? folderBar() : '') + (segs.length ? `
    <div class="row" style="width:100%"><span class="info">${segs.length}줄 · 확정 ${done}줄</span><span class="sp"></span>
    <button class="btn sm${selMode ? ' pri' : ''}" data-w="select">${selMode ? '선택 중' : '여러 줄 선택'}</button>
    <button class="btn sm" data-w="confirmAll">번역 있는 줄 모두 확정</button>
    <button class="btn sm" data-w="exportTr">역식용 번역 TXT</button>
    <button class="btn sm" data-w="exportBoth">원문+번역 TXT</button>
    <button class="btn sm ghost danger" data-w="clear">${view() === 'all' ? '목록 비우기' : '이 폴더 줄 지우기'}</button></div>` : '') + (selMode ? selBar() : '');
  if (!segs.length) {
    if (d.segs.length) { $('#segs').innerHTML = `<div class="empty">이 폴더에는 아직 대사가 없어요.<br>위의 <b>여러 줄 선택</b>으로 다른 줄을 옮겨 오거나, 이 폴더를 연 채로 원문을 넣으면 바로 여기에 들어가요.</div>`; return; }
    $('#segs').innerHTML = `<div class="empty">위의 <b>원문 넣기</b>를 열어 대사를 붙여 넣거나 TXT를 불러오세요.<br>용어집과 번역 기록이 쌓일수록 옆에서 더 많이 도와줘요.</div>`;
    $('#inBox').open = true; return;
  }
  // 최근에 넣은 묶음이 위로, 한 묶음 안에서는 원래 순서대로.
  // 이 기능 전에 넣은 줄(묶음 정보 없음)은 나중에 넣은 줄이 위로 오게 뒤집어서 맨 아래에
  const order = d.segs.map((s, i) => [s, i]).filter(([s]) => inView(s)).sort((a, b) => (b[0].batch || 0) - (a[0].batch || 0) || (a[0].batch ? a[1] - b[1] : b[1] - a[1]));
  $('#segs').innerHTML = order.map(([s, i]) => segHtml(s, i)).join('');
  fillYomi();
}
const PARTICLES = [['から', '~부터 / ~니까'], ['まで', '~까지'], ['より', '~보다'], ['しか', '~밖에'], ['だけ', '~만'], ['ばかり', '~만 / ~뿐'], ['ほど', '~정도'],
  ['くらい', '~정도'], ['ぐらい', '~정도'], ['など', '~등'], ['なんか', '~같은 거'], ['なんて', '~따위 / ~라니'], ['って', '~라고 / ~란'], ['じゃん', '~잖아'],
  ['けど', '~지만'], ['のに', '~는데도'], ['ので', '~니까'], ['こそ', '~야말로'], ['でも', '~라도'], ['とか', '~라든가'],
  ['に', '~에 / ~에게 / ~로(변화)'], ['を', '~을/를'], ['は', '~은/는'], ['が', '~이/가'], ['の', '~의'], ['で', '~에서 / ~로'], ['と', '~와/과 / ~라고'],
  ['も', '~도'], ['へ', '~로 / ~에'], ['や', '~랑'], ['よ', '~야 / ~요 (강조)'], ['ね', '~네 / ~지?'], ['な', '~군 / ~마(금지)'], ['か', '~까?'], ['ぞ', '~다 (강조)'],
  ['ぜ', '~다 / ~자 (강조)'], ['わ', '~네 / ~거든'], ['さ', '~말이야']];
function particleAt(text, i) {
  // 문장 끝의 の·か·よ 등은 문말 표현으로
  if (text.startsWith('の', i) && /^(の)([？?！!。…、]|$)/.test(text.slice(i))) return { p: 'の', m: '~거야? / ~는 거야 (문말)' };
  for (const [p, m] of PARTICLES) if (text.startsWith(p, i)) return { p, m };
  return null;
}
function srcHtml(text, hits, tap) {
  const N = text.length, mk = new Int16Array(N).fill(-1), tp = new Uint8Array(N);
  hits.forEach((h, k) => { for (let i = h.s; i < h.e; i++) mk[i] = k; });
  if (tap) {
    for (let i = tap.s; i < tap.e; i++) tp[i] = 1;
    if (tap.stem) for (let i = tap.s + tap.stem; i < tap.e; i++) tp[i] = 3; // 활용 어미
    for (let i = tap.ps || 0; i < (tap.pe || 0); i++) tp[i] = 2;
  }
  let out = '', i = 0;
  while (i < N) {
    let j = i + 1; while (j < N && mk[j] === mk[i] && tp[j] === tp[i]) j++;
    let seg = esc(text.slice(i, j));
    if (tp[i] === 1) seg = `<span class="tw">${seg}</span>`; else if (tp[i] === 3) seg = `<span class="tx">${seg}</span>`; else if (tp[i] === 2) seg = `<span class="tp">${seg}</span>`;
    if (mk[i] >= 0) seg = `<mark class="${hits[mk[i]].info.type === 'name' ? 'name' : ''}" data-h="${mk[i]}">${seg}</mark>`;
    out += seg; i = j;
  }
  return out;
}
/* ---------------- AI 번역 (Gemini) ---------------- */
function aiBoxHtml(s) {
  const a = s.ai; if (!a || a.hidden) return '';
  if (a.loading && !aiRuns.has(s.id)) return `<div class="aibox err"><div>번역이 중간에 끊겼어요.</div><div class="acts"><button class="btn sm" data-a="aire">다시 시도</button><button class="btn sm ghost" data-a="aiclose">닫기</button></div></div>`;
  if (a.loading) return `<div class="aibox"><span class="hint" style="margin:0">${esc(a.note || 'AI가 번역하는 중…')}</span>
    <div class="acts"><button class="btn sm" data-a="aistop">번역 중지</button><button class="btn sm" data-a="aire">처음부터 다시</button></div></div>`;
  if (a.err) return `<div class="aibox err"><div>${esc(a.err)}</div><div class="acts"><button class="btn sm" data-a="aire">다시 시도</button>${/키|설정/.test(a.err) ? '<button class="btn sm" data-a="aiset">설정 열기</button>' : ''}<button class="btn sm ghost" data-a="aiclose">닫기</button></div></div>`;
  return `<div class="aibox"><div class="ail">✦ AI 번역 <small>${esc(a.model || '')}</small></div><div class="ait">${esc(a.text)}</div>
    <div class="acts"><button class="btn sm pri" data-a="aiuse">번역 칸에 넣기</button><button class="btn sm" data-a="aire">다시 번역</button><button class="btn sm ghost" data-a="aiclose">닫기</button></div></div>`;
}
function aiPrompt(s) {
  const d = draft(), i = d.segs.indexOf(s), w = work();
  const hits = segHits(s);
  const seen = new Set(), gl = [];
  for (const h of hits) { const k = h.info.type + h.info.id; if (seen.has(k)) continue; seen.add(k); gl.push(`- ${h.info.src} → ${h.info.tr}${h.info.note ? ' (' + h.info.note + ')' : ''}${h.info.why ? ' [원문에서는 「' + s.src.slice(h.s, h.e) + '」로 활용됨]' : ''}`); }
  const ch = s.charId && S.chars.find(c => c.id === s.charId);
  const sims = similar(s.src, s.charId, S.cur, 3).map(({ e }) => `- ${e.src} → ${e.tr}`);
  const ctx = [];
  for (let k = Math.max(0, i - 3); k <= Math.min(d.segs.length - 1, i + 2); k++) {
    if (k === i) continue; const o = d.segs[k]; if ((o.batch || 0) !== (s.batch || 0)) continue;
    const who = o.charId && S.chars.find(c => c.id === o.charId);
    ctx.push(`- ${k < i ? '앞' : '뒤'}${who ? ' [' + who.name + ']' : ''}: ${o.src}${(o.tr || '').trim() ? ' → ' + o.tr.trim() : ''}`);
  }
  return [
    '너는 일본어 만화 대사를 한국어로 옮기는 번역가야. 말풍선에 들어갈 자연스러운 한국어 구어체로 번역해.',
    '규칙: 번역문만 출력해. 설명, 따옴표, 원문, 발음은 쓰지 마. 용어집이 있으면 그 번역어를 그대로 써. 말투 메모가 있으면 따라. 원문에 줄바꿈이 있을 때만 줄을 바꿔.',
    w ? `작품: ${w.name}` : '',
    ch ? `말하는 사람: ${ch.name}${ch.nameTr ? ' (' + ch.nameTr + ')' : ''}${ch.speech ? '\n말투 메모: ' + ch.speech : ''}${(ch.phrases || []).length ? '\n자주 쓰는 표현: ' + ch.phrases.map(p => p.src + ' → ' + p.tr).join(', ') : ''}` : '',
    gl.length ? '용어집:\n' + gl.join('\n') : '',
    sims.length ? '예전에 확정한 비슷한 번역 (말투와 용어를 맞출 것):\n' + sims.join('\n') : '',
    ctx.length ? '앞뒤 대사 (문맥 참고용, 번역하지 말 것):\n' + ctx.join('\n') : '',
    `번역할 대사: ${s.src}`,
  ].filter(Boolean).join('\n\n');
}
let aiModels = null;
const aiRuns = new Map(); // 줄 id → 진행 중인 요청의 AbortController
async function runAI(s, again) {
  const prev = aiRuns.get(s.id); if (prev) prev.abort();
  const ctl = new AbortController(); aiRuns.set(s.id, ctl);
  const live = () => aiRuns.get(s.id) === ctl; // 다시 누르면 이전 요청 결과는 버림
  try { await runAI2(s, again, ctl.signal, live); } finally { if (live()) aiRuns.delete(s.id); }
  if (live() || !aiRuns.has(s.id)) { saveDraft(); rerenderSeg(s.id); }
}
async function runAI2(s, again, signal, live) {
  if (s.ai && s.ai.text && !again && s.ai.hidden) { s.ai.hidden = false; saveDraft(); rerenderSeg(s.id); return; }
  const key = (S.settings.aiKey || '').trim();
  if (!key) { s.ai = { err: 'AI 번역을 쓰려면 설정·백업 탭에서 Gemini API 키를 먼저 넣어 주세요' }; rerenderSeg(s.id); return; }
  s.ai = { loading: true }; rerenderSeg(s.id);
  const set = v => { if (live()) { s.ai = v; rerenderSeg(s.id); } };
  try {
    if (!aiModels) aiModels = await AI.models(key).catch(() => []);
    let model = S.settings.aiModel;
    if (!model) { if (!aiModels.length) throw new Error('쓸 수 있는 모델이 없어요'); model = S.settings.aiModel = aiModels[0].id; saveSettings(); }
    // 붐비거나 한도에 걸리면: 같은 모델로 한 번 더, 그래도 안 되면 다른 모델로 차례로
    const order = [model, model, ...aiModels.map(m => m.id).filter(id => id !== model)].slice(0, 5);
    const prompt = aiPrompt(s); let last;
    for (let k = 0; k < order.length; k++) {
      try {
        if (k > 0) {
          set({ loading: true, note: order[k] === model ? '붐벼서 다시 시도하는 중…' : `${model}이(가) 붐벼서 ${order[k]}(으)로 시도하는 중…` });
          await new Promise(r => setTimeout(r, order[k] === model ? 2000 : 600));
          if (signal.aborted || !live()) return;
        }
        const text = await AI.translate({ key, model: order[k], prompt, signal });
        if (!live()) return;
        s.ai = { text, model: order[k], at: Date.now() }; last = null; break;
      } catch (e) { last = e; if (e.stopped || !live()) break; if (!e.busy && !e.limit) break; }
    }
    if (last) throw last.busy ? new Error(last.message + '. 잠시 뒤에 다시 시도해 주세요') : last;
  } catch (e) { if (live()) s.ai = { err: e.message }; }
}

function yomiHtml(text) {
  if (S.settings.yomi === false) return '';
  const h = Yomi.hangul(text);
  return h == null ? '<div class="yomi wait">한글 발음 준비 중…</div>' : `<div class="yomi">${esc(h)}</div>`;
}
function fillYomi() {
  if (S.settings.yomi === false || Yomi.ready()) return;
  Yomi.load().then(() => {
    const act = document.activeElement;
    for (const card of $$('.seg')) {
      const sg = segOf(card); if (!sg) continue;
      if (act && card.contains(act)) { const y = $('.yomi', card); if (y) { y.classList.remove('wait'); y.textContent = Yomi.hangul(sg.src); } }
      else rerenderSeg(sg.id); // 낱말 경계를 알게 됐으니 용어 표시도 다시
    }
  }).catch(() => { for (const y of $$('.seg .yomi.wait')) y.textContent = '발음 데이터를 받지 못했어요. 인터넷에 연결된 상태에서 한 번 열어 주세요.'; });
}
function segHtml(s, i) {
  const chars = charsOf(S.cur);
  const hits = segHits(s);
  const src = srcHtml(s.src, hits);
  const seen = new Set(), chips = [];
  hits.forEach((h, k) => {
    const key = h.info.type + h.info.id + (h.info.why ? s.src.slice(h.s, h.e) : ''); if (seen.has(key)) return; seen.add(key);
    chips.push(`<span class="chip ${h.info.type === 'name' ? 'name' : ''}" data-h="${k}"><button class="chx" data-hide="${k}" title="이 줄에서 이 표시 지우기">✕</button><span class="jp">${esc(h.info.src)}</span><span class="arrow">→</span><b>${esc(h.info.tr)}</b>${h.info.kind ? `<small>${esc(h.info.kind)}</small>` : ''}${h.info.why ? `<small>${esc(s.src.slice(h.s, h.e))}: ${esc(whyText(h.info.why))}</small>` : ''}</span>`);
  });
  const ch = s.charId && S.chars.find(c => c.id === s.charId);
  const sims = similar(s.src, s.charId, S.cur, 4).filter(({ e, sc }) => !(sc === 1 && e.tr === (s.tr || '').trim())).slice(0, 3);
  const simHtml = sims.map(({ e, sc }) => {
    const who = e.charId && S.chars.find(c => c.id === e.charId);
    return `<div class="sim"><span class="pct ${sc === 1 ? 'full' : ''}">${sc === 1 ? '같음' : Math.round(sc * 100) + '%'}</span>
      <div class="t"><div class="s jp">${sc === 1 ? esc(e.src) : diffHtml(e.src, s.src)}</div><div>${esc(e.tr)}</div>
      <div class="who">${who ? esc(who.name) + ' · ' : ''}${e.ep ? esc(e.ep) + ' · ' : ''}${e.workId !== S.cur ? esc((S.works.find(w => w.id === e.workId) || {}).name || '') : ''}</div></div>
      <button class="btn sm" data-a="use" data-tm="${e.id}">적용</button></div>`;
  }).join('');
  return `<div class="seg ${s.done ? 'done' : ''}${selMode && selected.has(s.id) ? ' picked' : ''}" data-id="${s.id}">
    <div class="top">${selMode ? `<input type="checkbox" class="pick" ${selected.has(s.id) ? 'checked' : ''}>` : ''}<span class="no">${segLabel(s, i)}</span>
      ${view() === 'all' && s.folderId ? `<span class="ftag">📁 ${esc((draft().folders.find(f => f.id === s.folderId) || {}).name || '')}</span>` : ''}
      <select class="who" data-a="who"><option value="">말하는 사람</option>${chars.map(c => `<option value="${c.id}"${c.id === s.charId ? ' selected' : ''}>${esc(c.name)}${c.nameTr ? ' (' + esc(c.nameTr) + ')' : ''}</option>`).join('')}</select>
      ${s.done ? '<span class="state">✓ 확정</span>' : s.from === 'tm' ? '<span class="state tm">예전 번역에서 채움</span>' : ''}
      <span class="sp"></span>
      <button class="btn sm ghost" data-a="editsrc" title="원문 고치기">✎ 원문</button>
      <button class="btn sm ghost" data-a="addterm">＋용어</button>
      <button class="btn sm ghost danger" data-a="del" title="이 줄 지우기">✕</button>
    </div>
    <div class="src jp">${src}</div>
    ${yomiHtml(s.src)}
    <div class="look" hidden></div>
    ${chips.length || (s.hide || []).length ? `<div class="chips">${chips.join('')}${(s.hide || []).length ? `<button class="chip unhide" data-a="unhide">지운 표시 ${s.hide.length}개 되살리기</button>` : ''}</div>` : ''}
    ${ch && (ch.speech || '').trim() ? `<div class="speech"><b>${esc(ch.name)}</b> ${esc(ch.speech)}</div>` : ''}
    ${simHtml ? `<div class="sims">${simHtml}</div>` : ''}
    <textarea class="tr" rows="2" placeholder="번역">${esc(s.tr)}</textarea>
    <div class="acts"><button class="btn sm pri" data-a="ok">${s.done ? '다시 확정' : '확정해서 기록에 저장'}</button>
      <button class="btn sm" data-a="ai">✦ AI 번역</button></div>
    ${aiBoxHtml(s)}
    <div class="addslot"></div>
  </div>`;
}
function rerenderSeg(id) {
  const d = draft(), i = d.segs.findIndex(s => s.id === id); if (i < 0) return;
  const el = $(`.seg[data-id="${id}"]`); if (!el) return;
  const t = document.createElement('div'); t.innerHTML = segHtml(d.segs[i], i);
  el.replaceWith(t.firstElementChild);
}
function segOf(el) { const c = el.closest('.seg'); return c && draft().segs.find(s => s.id === c.dataset.id); }

let lastSel = '';
$('#segs').addEventListener('pointerdown', e => {
  if (e.target.closest('[data-a="addterm"]')) {
    const sel = window.getSelection(); lastSel = sel && sel.rangeCount && sel.toString().trim() || '';
  }
});
$('#segs').addEventListener('input', e => {
  if (!e.target.classList.contains('tr')) return;
  const s = segOf(e.target); if (!s) return;
  s.tr = e.target.value; s.from = s.from === 'tm' ? 'tm' : '';
  saveDraft();
});
$('#segs').addEventListener('change', e => {
  if (e.target.classList.contains('pick')) {
    const s = segOf(e.target); if (!s) return;
    if (e.target.checked) selected.add(s.id); else selected.delete(s.id);
    e.target.closest('.seg').classList.toggle('picked', e.target.checked);
    const b = $('.selbar b'); if (b) b.textContent = `${selected.size}줄 선택`;
    return;
  }
  if (e.target.dataset.a !== 'who') return;
  const s = segOf(e.target); if (!s) return;
  s.charId = e.target.value; saveDraft(); rerenderSeg(s.id);
});
$('#segs').addEventListener('click', async e => {
  if (selMode && !e.target.closest('textarea, select, button, input')) {
    const card = e.target.closest('.seg'); if (!card) return;
    const cb = $('.pick', card); cb.checked = !cb.checked; cb.dispatchEvent(new Event('change', { bubbles: true })); return;
  }
  const hb = e.target.closest('[data-hide]');
  if (hb) {
    const sg = segOf(hb); const h = segHits(sg)[+hb.dataset.hide]; if (!h) return;
    (sg.hide ||= []).push(hideKey(h)); saveDraft(); rerenderSeg(sg.id);
    toast(`이 줄에서 「${sg.src.slice(h.s, h.e)}」 표시를 지웠어요`); return;
  }
  const chip = e.target.closest('.chip[data-h]');
  if (chip) { const s = segOf(chip); const h = segHits(s)[+chip.dataset.h]; if (h) showLook(chip.closest('.seg'), s, h.s, h); return; }
  const srcEl = e.target.closest('.src');
  if (srcEl) {
    const sel = window.getSelection(); if (sel && !sel.isCollapsed && sel.toString().trim()) return; // 길게 눌러 고르는 중
    const off = caretOffset(srcEl, e.clientX, e.clientY); if (off < 0) return;
    const s = segOf(srcEl); showLook(srcEl.closest('.seg'), s, off); return;
  }
  const b = e.target.closest('[data-a]'); if (!b || b.tagName === 'SELECT') return;
  const s = segOf(b); if (!s) return;
  const a = b.dataset.a;
  if (a === 'use') {
    const t = S.tm.find(x => x.id === b.dataset.tm); if (!t) return;
    s.tr = t.tr; if (!s.charId && t.charId) s.charId = t.charId; s.from = 'tm';
    saveDraft(); rerenderSeg(s.id);
    const ta = $(`.seg[data-id="${s.id}"] textarea.tr`); ta && ta.focus();
  } else if (a === 'ok') {
    if (await confirmSeg(s)) { for (const o of draft().segs) rerenderSeg(o.id); renderBar(); }
  } else if (a === 'del') {
    const head = s.src.length > 30 ? s.src.slice(0, 30) + '…' : s.src;
    if (!confirm(`이 줄을 지울까요?\n\n${head}\n\n(확정해서 번역 기록에 저장된 건 남아요)`)) return;
    const d = draft(); d.segs = d.segs.filter(x => x !== s); saveDraft(); renderWork();
  } else if (a === 'unhide') {
    s.hide = []; saveDraft(); rerenderSeg(s.id);
  } else if (a === 'ai' || a === 'aire') {
    if (a === 'ai' && aiRuns.has(s.id)) return; // 이미 번역 중
    runAI(s, a === 'aire');
  } else if (a === 'aistop') {
    const c = aiRuns.get(s.id); aiRuns.delete(s.id); if (c) c.abort();
    s.ai = { err: '번역을 중지했어요' }; saveDraft(); rerenderSeg(s.id);
  } else if (a === 'aiuse') {
    if ((s.tr || '').trim() && s.tr.trim() !== s.ai.text && !confirm('번역 칸에 적힌 내용을 AI 번역으로 바꿀까요?')) return;
    s.tr = s.ai.text; s.from = ''; s.ai.hidden = true; saveDraft(); rerenderSeg(s.id);
    const ta = $(`.seg[data-id="${s.id}"] textarea.tr`); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  } else if (a === 'aiclose') {
    if (s.ai && s.ai.text) s.ai.hidden = true; else delete s.ai;
    saveDraft(); rerenderSeg(s.id);
  } else if (a === 'aiset') {
    $('nav.tabs [data-tab="set"]').click();
    setTimeout(() => { const k = $('#aiKey'); if (k) { k.scrollIntoView({ block: 'center' }); k.focus(); } }, 50);
  } else if (a === 'editsrc') {
    const card = b.closest('.seg');
    if ($('.srcedit', card)) return;
    for (const el of $$('.src, .yomi, .look', card)) el.hidden = true;
    const ed = document.createElement('div'); ed.className = 'srcedit';
    ed.innerHTML = `<textarea class="jp" rows="2">${esc(s.src)}</textarea>
      <div class="acts"><button class="btn sm pri" data-a="savesrc">원문 저장</button><button class="btn sm" data-a="cancelsrc">취소</button></div>`;
    $('.src', card).after(ed);
    const ta = $('textarea', ed); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  } else if (a === 'savesrc') {
    const v = $('.srcedit textarea', b.closest('.seg')).value.trim();
    if (!v) { toast('원문이 비어 있어요'); return; }
    if (v !== s.src) {
      s.src = v; s.from = ''; s.hide = [];
      if (s.done) { s.done = false; toast('원문이 바뀌어서 확정을 풀었어요. 번역을 확인하고 다시 확정해 주세요', 3500); }
      else toast('원문을 고쳤어요');
      saveDraft();
    }
    rerenderSeg(s.id); fillYomi();
  } else if (a === 'cancelsrc') {
    rerenderSeg(s.id);
  } else if (a === 'addterm') {
    const slot = $('.addslot', b.closest('.seg'));
    if (slot.innerHTML) { slot.innerHTML = ''; return; }
    slot.innerHTML = `<div class="addterm">
      <input type="text" class="jp" data-f="src" placeholder="원문 단어·표현" value="${esc(lastSel)}">
      <input type="text" data-f="tr" placeholder="이렇게 번역">
      <select data-f="scope"><option value="work">이 작품</option><option value="common">공통</option></select>
      <button class="btn sm pri" data-a="saveterm">저장</button></div>`;
    $(lastSel ? '[data-f=tr]' : '[data-f=src]', slot).focus();
  } else if (a === 'saveterm') {
    const slot = b.closest('.addterm');
    const src = $('[data-f=src]', slot).value.trim(), tr = $('[data-f=tr]', slot).value.trim();
    if (!src || !tr) { toast('원문과 번역을 모두 적어 주세요'); return; }
    await saveTerm({ id: uid(), workId: $('[data-f=scope]', slot).value === 'common' ? COMMON : S.cur, src, tr, alts: [], kind: '', note: '' });
    toast(`용어집에 넣었어요: ${src} → ${tr}`);
    renderWork();
  }
});
/* ---------------- 사전 찾기 ---------------- */
function caretOffset(el, x, y) {
  let node, off;
  if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); if (!p) return -1; node = p.offsetNode; off = p.offset; }
  else if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); if (!r) return -1; node = r.startContainer; off = r.startOffset; }
  else return -1;
  if (!el.contains(node) || node.nodeType !== 3) return -1;
  // 누른 글자의 오른쪽 절반이면 캐럿이 글자 뒤에 오므로 한 칸 앞 글자로
  const inside = o => { if (o < 0 || o >= node.length) return false; const r = document.createRange(); r.setStart(node, o); r.setEnd(node, o + 1); const b = r.getBoundingClientRect(); return x >= b.left - 1 && x <= b.right + 1 && y >= b.top - 2 && y <= b.bottom + 2; };
  if (!inside(off) && inside(off - 1)) off--;
  const r = document.createRange(); r.setStart(el, 0); r.setEnd(node, off);
  return r.toString().length;
}
function meanHtml(glosses) {
  return glosses.slice(0, 10).map(g => esc(g).replace(/\(([^)]{1,24})\)/g, '<small>($1)</small>')).join(' · ');
}
function myEntHtml(h, src) {
  const i = h.info;
  const badge = i.type === 'name' ? '캐릭터 이름' : i.type === 'phrase' ? esc(i.kind) : i.common ? '공통 용어집' : '내 용어집';
  return `<div class="ent mine"><span class="hw jp">${esc(i.src)}</span><span class="mybadge">${badge}</span>
    ${i.why ? `<span class="why">${esc(whyText(i.why))}</span>` : ''}${i.kind && i.type === 'term' ? `<span class="cm" style="color:var(--tx3)">${esc(i.kind)}</span>` : ''}
    ${i.why ? `<div class="rd jp" style="margin:0">원문: ${esc(src.slice(h.s, h.e))}</div>` : ''}
    <div class="mean"><b>${esc(i.tr)}</b>${i.note ? ` <span style="color:var(--tx2)">· ${esc(i.note)}</span>` : ''}</div>
    <div class="ea"><button class="btn sm" data-naver="${esc(i.src)}">네이버</button>${i.type === 'term' ? `<button class="btn sm" data-editterm="${i.id}">용어 고치기</button>` : ''}<button class="btn sm ghost" data-hidek="${esc(hideKey(h))}">이 줄에서 표시 지우기</button></div></div>`;
}
let lookSeq = 0;
/* 낱말 뒤의 조사 찾기: 형태소 분석이 준비돼 있으면 그 결과(조사인지)를 따르고,
   아니면 그 자리에서 더 긴 낱말이 사전에 있는지로 판단 (もらえれば의 も를 조사로 보지 않게) */
async function particleAfter(src, we) {
  const cand = particleAt(src, we); if (!cand) return null;
  const toks = Yomi.tokens(src);
  if (toks) {
    const t = toks.find(x => x.s === we);
    if (!t || t.pos !== '助詞' || t.pd1 === '接続助詞') return null;
    // 붙어 나오는 조사는 묶어서 (には, では, って…)
    let e = t.e; for (const x of toks) if (x.s === e && x.pos === '助詞' && x.pd1 !== '接続助詞') e = x.e;
    const p = src.slice(we, e), known = PARTICLES.find(([q]) => q === p);
    return { p, m: known ? known[1] : cand.p === p ? cand.m : (cand.m + ' 등') };
  }
  try { const nx = await Dict.lookup(src.slice(we), 1); if (nx[0] && nx[0].len > cand.p.length) return null; } catch (e) {}
  return cand;
}
/* 직접 정한 낱말 범위 (작품별) */
const units = () => (work().units ||= []);
function unitAt(src, off) {
  const { n, map } = normMap(src, true); let best = null;
  for (const u of units()) {
    let i = n.indexOf(u);
    while (i >= 0) {
      const os = map[i], oe = map[i + u.length];
      if (off >= os && off < oe && !/\s/.test(src.slice(os, oe)) && (!best || oe - os > best.e - best.s)) best = { s: os, e: oe, u };
      i = n.indexOf(u, i + 1);
    }
  }
  return best;
}
/* 활용형을 어간과 어미로 나누기: もらえれば → もら + えれば (기본형 もらう) */
function splitInfl(surf, base, why) {
  if (!base || !why || !why.length) return null;
  const a = [...surf], b = [...base]; let i = 0;
  while (i < a.length && i < b.length && normChar(a[i]) === normChar(b[i])) i++;
  if (i === 0 || i >= a.length) return null;
  const chain = (why.length > 1 ? why.filter(x => x !== 'て형') : why);
  return { stem: a.slice(0, i).join('').length, base, chain };
}
async function showLook(card, s, off, termHit, range) {
  const box = $('.look', card); if (!box) return;
  const text = s.src.slice(off);
  if (!text.trim() || (!range && /^[\s\p{P}\p{S}]/u.test(text))) { box.hidden = true; return; }
  const hits = segHits(s);
  // 내 용어집에 있는 말(활용형 포함)이면 그 낱말 단위를 그대로 씀
  let h = termHit || hits.find(x => off >= x.s && off < x.e);
  let unit = null;
  if (!range && !termHit) { unit = unitAt(s.src, off); if (unit) range = { s: unit.s, e: unit.e }; } // 직접 확정한 범위가 가장 우선
  else if (range) unit = units().includes(norm(s.src.slice(range.s, range.e))) ? range : null;
  if (range && h && (h.s !== range.s || h.e !== range.e)) h = null;
  const mine = h ? myEntHtml(h, s.src) : '';
  const seq = ++lookSeq;
  box.hidden = false;
  if (!range) box.innerHTML = mine + '<div class="hint" style="margin:0">사전 찾는 중…</div>';
  const from = range ? range.s : h ? h.s : off;
  let groups = [], failed = false;
  try {
    if (range) groups = await Dict.lookup(s.src.slice(range.s, range.e)); // 직접 고른 범위 안에서만
    else {
      groups = await Dict.lookup(s.src.slice(from));
      // 형태소 분석이 준비돼 있으면 낱말 경계에서 끝나는 가장 긴 뜻을 고름 (犯らせても → 犯らせて + もらえれば)
      const toks = !h && Yomi.tokens(s.src);
      if (toks && groups.length) {
        const ends = new Set(toks.map(t => t.e)); ends.add(s.src.length);
        const lens = [...new Set(groups.flatMap(g => [...(g.lens || [g.len])]))].filter(L => ends.has(from + L));
        const best = lens.length ? Math.max(...lens) : 0;
        if (best && best !== groups[0].len) groups = await Dict.lookup(s.src.slice(from, from + best));
      }
    }
  } catch (err) { failed = true; }
  { // 고른 길이와 딱 맞는 뜻을 먼저
    const L = range ? range.e - range.s : groups[0] ? groups[0].len : 0;
    groups = groups.filter(g => g.len === L).concat(groups.filter(g => g.len !== L));
  }
  if (seq !== lookSeq) return;
  // 누른 낱말과 뒤에 붙은 조사를 원문에서 따로 표시
  const ws = from, we = range ? range.e : h ? h.e : groups[0] ? ws + groups[0].len : off + 1;
  const surf = s.src.slice(ws, we);
  const part = await particleAfter(s.src, we);
  if (seq !== lookSeq) return;
  box.dataset.ws = ws; box.dataset.we = we;
  let split = null;
  if (h && h.info.why) split = splitInfl(surf, h.info.src, h.info.why);
  else {
    const full = groups.filter(g => g.len === we - ws && g.why.length);
    // 가장 많이 풀어낸 것(가장 기본에 가까운 형태)을 기준으로: 貰える보다 貰う
    if (full.length) { const g = full.reduce((a, b) => (b.why.length > a.why.length ? b : a)); split = splitInfl(surf, g.base, g.why); }
  }
  const srcEl = $('.src', card);
  if (srcEl) srcEl.innerHTML = srcHtml(s.src, hits, { s: ws, e: we, stem: split ? split.stem : 0, ps: we, pe: part ? we + part.p.length : 0 });
  const ents = groups.map(g => {
    const f = g.forms[0];
    const others = g.forms.slice(1, 4).map(x => x.word + (x.read && x.read !== f.read ? '【' + x.read + '】' : '')).join(', ');
    return `<div class="ent"><span class="hw jp">${esc(f.word)}</span>${f.read ? `<span class="rd jp">【${esc(f.read)}】</span>` : ''}
      ${g.why.length ? `<span class="why">${esc(whyText(g.why))}</span>` : ''}${g.common ? '<span class="cm">★ 자주 쓰임</span>' : ''}
      ${range && g.len !== range.e - range.s ? `<span class="cm" style="color:var(--tx3)">앞 ${g.len}글자만</span>` : ''}
      ${others ? `<div class="rd jp" style="margin:0">${esc(others)}</div>` : ''}
      <div class="mean">${meanHtml(g.glosses)}</div>
      <div class="ea"><button class="btn sm" data-naver="${esc(f.word)}">네이버</button><button class="btn sm" data-toterm="${esc(g.len === we - ws ? (g.base || g.surf) : surf)}">용어집에 넣기</button></div></div>`;
  }).join('');
  const none = failed ? '<div class="hint" style="margin:6px 0 0">사전 파일을 받지 못했어요. 인터넷에 연결하거나 설정·백업 탭에서 사전을 미리 내려받아 주세요.</div>'
    : h ? '' : `<div class="hint" style="margin:0">사전에 없는 말이에요. 속어·신조어라면 네이버에서 찾아보고 기본형으로 용어집에 넣어 두세요. 그다음부터는 활용형도 찾아요.</div>
      <div class="ea"><button class="btn sm" data-toterm="${esc(surf)}">「${esc(surf)}」 용어집에 넣기</button></div>`;
  const surfHtml = split ? `<span class="hs">${esc(surf.slice(0, split.stem))}</span><span class="he">${esc(surf.slice(split.stem))}</span>` : esc(surf);
  box.innerHTML = `<div class="lh"><b class="jp">「${surfHtml}」</b>${part ? `<span class="pt"><span class="jp">＋${esc(part.p)}</span> 조사 · ${esc(part.m)}</span>` : ''}<span class="sp"></span>
      <button class="btn sm" data-naver="${esc(surf)}">네이버에서 찾기</button><button class="btn sm ghost" data-a="closelook">닫기</button></div>
    ${split ? `<div class="brk">기본형 <b class="jp">${esc(split.base)}</b> ＋ 어미 <b class="jp he">${esc(surf.slice(split.stem))}</b> : ${split.chain.map(esc).join(' → ')}</div>` : ''}
    <div class="rng"><span>범위 조절</span>
      <button class="btn sm" data-rg="s-" title="앞으로 한 글자 늘리기">◀ 앞</button><button class="btn sm" data-rg="s+" title="앞에서 한 글자 줄이기">앞 ▶</button>
      <span class="jp rsurf">${esc(surf)}</span>
      <button class="btn sm" data-rg="e-" title="뒤에서 한 글자 줄이기">◀ 뒤</button><button class="btn sm" data-rg="e+" title="뒤로 한 글자 늘리기">뒤 ▶</button>
      ${unit ? '<span class="fixed">✓ 확정한 범위</span><button class="btn sm ghost" data-rg="unset">확정 풀기</button>' : '<button class="btn sm pri" data-rg="ok">이 범위로 확정</button>'}</div>
    ${mine}${ents || none}
    ${ents ? '<div class="foot">사전 뜻은 영어로 나와요 · 사전 데이터: <a href="https://www.edrdg.org/edrdg/licence.html" target="_blank" rel="noopener">JMdict/EDICT (EDRDG, CC BY-SA 4.0)</a></div>' : ''}`;
}
$('#segs').addEventListener('click', e => {
  const nv = e.target.closest('[data-naver]');
  if (nv) { window.open(Dict.naver(nv.dataset.naver), '_blank', 'noopener'); return; }
  const tt = e.target.closest('[data-toterm]');
  if (tt) {
    const card = tt.closest('.seg'); const slot = $('.addslot', card);
    lastSel = tt.dataset.toterm;
    if (slot.innerHTML) slot.innerHTML = '';
    $('[data-a="addterm"]', card).click();
    return;
  }
  const hk = e.target.closest('[data-hidek]');
  if (hk) { const sg = segOf(hk); if (!sg) return; (sg.hide ||= []).push(hk.dataset.hidek); saveDraft(); rerenderSeg(sg.id); toast('이 줄에서 표시를 지웠어요'); return; }
  const rg = e.target.closest('[data-rg]');
  if (rg) {
    const box = rg.closest('.look'), card = rg.closest('.seg'), sg = segOf(rg); if (!sg) return;
    let ws = +box.dataset.ws, we = +box.dataset.we; const n = sg.src.length, k = rg.dataset.rg;
    if (k === 'ok' || k === 'unset') {
      const w = work(), key = norm(sg.src.slice(ws, we)); if (!key) return;
      if (k === 'ok') { if (!units().includes(key)) units().push(key); toast(`앞으로 「${sg.src.slice(ws, we)}」는 한 낱말로 끊어 읽을게요`, 3000); }
      else { w.units = units().filter(x => x !== key); toast('확정을 풀었어요'); }
      DB.put('works', w);
      showLook(card, sg, ws, null, { s: ws, e: we });
      return;
    }
    const step = (i, d) => { i += d; if (d < 0 && /[\udc00-\udfff]/.test(sg.src[i] || '')) i--; if (d > 0 && /[\udc00-\udfff]/.test(sg.src[i] || '')) i++; return i; };
    if (k === 's-' && ws > 0) ws = step(ws, -1);
    if (k === 's+' && ws < we - 1) ws = step(ws, 1);
    if (k === 'e-' && we > ws + 1) we = step(we, -1);
    if (k === 'e+' && we < n) we = step(we, 1);
    showLook(card, sg, ws, null, { s: ws, e: Math.min(we, n) });
    return;
  }
  const et = e.target.closest('[data-editterm]');
  if (et) {
    const t = S.terms.find(x => x.id === et.dataset.editterm); if (!t) return;
    S.termScope = t.workId === COMMON ? 'common' : 'work'; S.editTerm = t.id; S.termQ = '';
    $('nav.tabs [data-tab="terms"]').click();
    setTimeout(() => { const f = $('#termForm'); f && f.scrollIntoView({ block: 'start' }); }, 30);
    return;
  }
  if (e.target.closest('[data-a="closelook"]')) { const l = e.target.closest('.look'); l.hidden = true; l.innerHTML = ''; const sg = segOf(l); if (sg) rerenderSeg(sg.id); }
});

function renderBar() {
  const segs = draft().segs, done = segs.filter(s => s.done).length;
  const info = $('#workBar .info'); if (info) info.textContent = `${segs.length}줄 · 확정 ${done}줄`;
}
async function confirmSeg(s, quiet) {
  const tr = (s.tr || '').trim();
  if (!tr) { if (!quiet) toast('번역을 먼저 적어 주세요'); return false; }
  const key = fuzzKey(s.src);
  let e = S.tm.find(x => x.workId === S.cur && fuzzKey(x.src) === key && (x.charId || '') === (s.charId || ''));
  const now = Date.now();
  if (e) { e.src = s.src; e.tr = tr; e.updated = now; e.ep = draft().ep || e.ep; }
  else { e = { id: uid(), workId: S.cur, src: s.src, tr, charId: s.charId || '', ep: draft().ep || '', created: now, updated: now }; S.tm.push(e); }
  await DB.put('tm', cleanTm(e));
  s.done = true; s.from = ''; saveDraft();
  // 같은 원문인데 아직 비어 있는 줄은 바로 채움
  for (const o of draft().segs) if (o !== s && !o.done && !(o.tr || '').trim() && fuzzKey(o.src) === key) { o.tr = tr; o.from = 'tm'; rerenderSeg(o.id); }
  updCounts();
  if (!quiet) toast('번역 기록에 저장했어요');
  return true;
}
const cleanTm = e => ({ id: e.id, workId: e.workId, src: e.src, tr: e.tr, charId: e.charId, ep: e.ep, created: e.created, updated: e.updated });

$('#workBar').addEventListener('change', e => {
  if (e.target.id !== 'moveTo' || !e.target.value) return;
  const d = draft(); let to = e.target.value;
  if (!selected.size) { toast('옮길 줄을 먼저 고르세요'); renderWork(); return; }
  if (to === '__new') { const n = prompt('새 폴더 이름', ''); if (n === null) { renderWork(); return; } to = newFolder(n).id; }
  const fid = to === '__none' ? '' : to, n = selected.size;
  for (const x of d.segs) if (selected.has(x.id)) x.folderId = fid;
  const name = fid ? d.folders.find(f => f.id === fid).name : '폴더 없음';
  selected.clear(); selMode = false; saveDraft(); renderWork();
  toast(`${n}줄을 '${name}'(으)로 옮겼어요`);
});
$('#workBar').addEventListener('click', async e => {
  const d = draft();
  const fv = e.target.closest('[data-fv]');
  if (fv) { d.view = fv.dataset.fv; saveDraft(); renderWork(); return; }
  const fa = e.target.closest('[data-fa]');
  if (fa) {
    const cur = d.folders.find(f => f.id === d.view);
    if (fa.dataset.fa === 'new') { const n = prompt('새 폴더 이름', ''); if (n === null) return; const f = newFolder(n); d.view = f.id; saveDraft(); renderWork(); toast(`'${f.name}' 폴더를 만들었어요`); }
    else if (fa.dataset.fa === 'rename' && cur) { const n = prompt('폴더 이름', cur.name); if (n === null) return; cur.name = n.trim() || cur.name; saveDraft(); renderWork(); }
    else if (fa.dataset.fa === 'del' && cur) {
      const n = d.segs.filter(x => x.folderId === cur.id).length;
      if (!confirm(`'${cur.name}' 폴더를 지울까요?` + (n ? `\n안에 있는 ${n}줄은 지우지 않고 '폴더 없음'으로 옮겨요.` : ''))) return;
      for (const x of d.segs) if (x.folderId === cur.id) x.folderId = '';
      d.folders = d.folders.filter(f => f !== cur); d.view = 'all'; saveDraft(); renderWork();
    }
    return;
  }
  const sb = e.target.closest('[data-sel]');
  if (sb) {
    const a = sb.dataset.sel;
    if (a === 'all') visibleSegs().forEach(x => selected.add(x.id));
    else if (a === 'none') selected.clear();
    else if (a === 'done') { selMode = false; selected.clear(); }
    else if (a === 'del') {
      if (!selected.size) { toast('지울 줄을 먼저 고르세요'); return; }
      if (!confirm(`선택한 ${selected.size}줄을 목록에서 지울까요? (번역 기록에 저장된 건 남아요)`)) return;
      d.segs = d.segs.filter(x => !selected.has(x.id)); selected.clear(); saveDraft();
    }
    renderWork(); return;
  }
  const b = e.target.closest('[data-w]'); if (!b) return;
  if (b.dataset.w === 'select') { selMode = !selMode; if (!selMode) selected.clear(); renderWork(); return; }
  if (b.dataset.w === 'confirmAll') {
    let n = 0; for (const s of visibleSegs()) if (!s.done && (s.tr || '').trim()) { if (await confirmSeg(s, true)) n++; }
    renderWork(); toast(n ? `${n}줄을 확정했어요` : '확정할 번역이 없어요');
  } else if (b.dataset.w === 'exportTr') exportTxt(false);
  else if (b.dataset.w === 'exportBoth') exportTxt(true);
  else if (b.dataset.w === 'clear') {
    const vis = visibleSegs();
    const left = vis.filter(s => !s.done && (s.tr || '').trim()).length;
    const what = view() === 'all' ? '목록을 비울까요?' : `이 폴더의 ${vis.length}줄을 지울까요?`;
    if (!confirm(left ? `확정하지 않은 번역이 ${left}줄 있어요. ` + what : what + ' (번역 기록은 그대로 남아요)')) return;
    const gone = new Set(vis.map(x => x.id)); d.segs = d.segs.filter(x => !gone.has(x.id)); saveDraft(); renderWork();
  }
});
function exportTxt(both) {
  const segs = visibleSegs(); if (!segs.length) return;
  const fname = (draft().folders.find(f => f.id === view()) || {}).name;
  const lines = []; let lastPage;
  segs.forEach((s, i) => {
    const m = s.meta;
    if (m && m.page != null && m.page !== lastPage) { if (lines.length) lines.push(''); lines.push(`■ ${m.page}쪽${m.pageName ? ` (${m.pageName})` : ''}`); lastPage = m.page; }
    const n = m && m.n != null ? m.n : i + 1;
    if (both) { lines.push(`${n}. 원문: ${s.src.replace(/\n/g, ' ')}`); lines.push(`   번역: ${(s.tr || '').replace(/\n/g, ' ')}`); }
    else lines.push(`${n}. ${(s.tr || '').replace(/\n/g, ' ')}`);
  });
  const name = (work().name || '번역') + (draft().ep ? '_' + draft().ep : '') + (fname ? '_' + fname : '') + (both ? '_원문번역' : '_번역') + '.txt';
  download('﻿' + lines.join('\r\n') + '\r\n', name.replace(/[\\/:*?"<>|]/g, '_'));
  toast('TXT를 저장했어요');
}

/* ---------------- 용어집 ---------------- */
async function saveTerm(t) {
  const i = S.terms.findIndex(x => x.id === t.id);
  if (i >= 0) S.terms[i] = t; else S.terms.push(t);
  await DB.put('terms', t); updCounts();
  addReading(t);
}
/* 한자로 넣은 용어에 사전 읽기를 '다른 표기'로 자동 추가 (慣れる → なれる) */
const HAS_KANJI = /[\u3400-\u9fff々]/;
async function addReading(t, quiet) {
  if (!HAS_KANJI.test(t.src) || t.autoRead) return false;
  let rs = [];
  try { rs = await Dict.readings(t.src); } catch (e) { return false; } // 오프라인이면 다음에
  t.autoRead = true;
  const have = new Set([norm(t.src), ...(t.alts || []).map(norm)]);
  const add = rs.filter(r => !have.has(norm(r)));
  if (add.length) { t.alts = [...(t.alts || []), ...add]; if (!quiet) toast(`'${t.src}'의 읽기 ${add.join(', ')}도 찾게 했어요`); }
  await DB.put('terms', t);
  if (add.length && S.tab === 'work') renderWork();
  return add.length > 0;
}
const termSel = new Set(); let termPick = false;
function visibleTerms() {
  const scopeId = S.termScope === 'common' ? COMMON : S.cur;
  const q = norm(S.termQ);
  const hit = t => !q || norm(t.src + ' ' + (t.alts || []).join(' ')).includes(q) || norm(t.tr).includes(q) || norm(t.note || '').includes(q) || norm(t.kind || '').includes(q);
  return S.terms.filter(t => t.workId === scopeId && hit(t));
}
function termPickBar() {
  const here = S.termScope === 'common' ? COMMON : S.cur;
  const dests = [[COMMON, '모든 작품 공통'], ...S.works.map(w => [w.id, w.name])].filter(([id]) => id !== here);
  return `<div class="selbar" id="termPickBar"><b>${termSel.size}개 선택</b>
    <button class="btn sm" data-tp="all">보이는 것 모두 선택</button><button class="btn sm" data-tp="none">선택 해제</button>
    <span class="sp"></span>
    <select id="termMove" style="width:auto"><option value="">다른 곳으로 옮기기…</option>${dests.map(([id, n]) => `<option value="${id}">${id === COMMON ? '🌐 ' : '📘 '}${esc(n)}</option>`).join('')}</select>
    <button class="btn sm danger" data-tp="del">지우기</button><button class="btn sm pri" data-tp="done">선택 끝</button></div>`;
}
function termListHtml() {
  const scopeId = S.termScope === 'common' ? COMMON : S.cur;
  const q = norm(S.termQ);
  const hit = t => !q || norm(t.src + ' ' + (t.alts || []).join(' ')).includes(q) || norm(t.tr).includes(q) || norm(t.note || '').includes(q) || norm(t.kind || '').includes(q);
  const list = S.terms.filter(t => t.workId === scopeId && hit(t)).sort((a, b) => a.src.localeCompare(b.src, 'ja'));
  const other = q ? S.terms.filter(t => t.workId === (scopeId === COMMON ? S.cur : COMMON) && hit(t)).length : 0;
  return (q ? `<p class="hint" style="margin:4px 2px 8px">${list.length}개 찾음${other ? ` · ${S.termScope === 'common' ? '이 작품' : '공통'} 용어집에도 ${other}개 있어요` : ''}</p>` : '') +
    (list.length ? list.map(t => `<div class="item${termPick && termSel.has(t.id) ? ' picked' : ''}" data-t="${t.id}">
      ${termPick ? `<input type="checkbox" class="tpick"${termSel.has(t.id) ? ' checked' : ''}>` : ''}
      <div class="a"><span class="jp">${esc(t.src)}</span>${(t.alts || []).length ? ` <span class="m jp">(${esc(t.alts.join(', '))})</span>` : ''}<span class="arrow">→</span><b>${esc(t.tr)}</b>${t.note ? `<div class="m">${esc(t.note)}</div>` : ''}</div>
      ${t.kind ? `<span class="k">${esc(t.kind)}</span>` : ''}</div>`).join('') : `<div class="empty">${q ? '찾는 용어가 없어요.' : '아직 용어가 없어요.'}</div>`);
}
function renderTerms() {
  const el = $('#tab-terms');
  const ed = S.editTerm ? S.terms.find(t => t.id === S.editTerm) : null;
  el.innerHTML = `
    <div class="row" style="margin-bottom:12px"><h2 style="margin:0">용어집</h2><span class="sp"></span>
      <div class="seg2"><button data-sc="work" class="${S.termScope === 'work' ? 'on' : ''}">${esc(work().name)}</button><button data-sc="common" class="${S.termScope === 'common' ? 'on' : ''}">모든 작품 공통</button></div></div>
    <p class="hint">${S.termScope === 'common' ? '공통 용어는 모든 작품의 번역 화면에 나와요. 자주 쓰는 속어나 말투를 넣어 두세요.' : '이 작품에서만 쓰는 고유명사, 기술 이름, 은어 등을 넣어 두세요.'} 가타카나·히라가나, 전각·반각 차이는 알아서 맞춰 찾아요. 동사·형용사는 <b>기본형</b>(しゃぶる, やばい)으로 넣으면 しゃぶってる, やべえ 같은 활용형도 찾아요.</p>
    <div class="box" id="termForm">
      <div class="grid2">
        <div><span class="lbl">원문</span><input type="text" class="jp" id="tSrc" value="${esc(ed ? ed.src : '')}" placeholder="예: マジ"></div>
        <div><span class="lbl">번역</span><input type="text" id="tTr" value="${esc(ed ? ed.tr : '')}" placeholder="예: 진짜"></div>
        <div><span class="lbl">다른 표기 (쉼표로 구분)</span><input type="text" class="jp" id="tAlts" value="${esc(ed ? (ed.alts || []).join(', ') : '')}" placeholder="예: まじで, マジで"></div>
        <div><span class="lbl">분류</span><select id="tKind"><option value="">(없음)</option>${KINDS.map(k => `<option${ed && ed.kind === k ? ' selected' : ''}>${k}</option>`).join('')}</select></div>
      </div>
      <span class="lbl">메모 (뉘앙스, 쓰는 상황 등)</span><input type="text" id="tNote" value="${esc(ed ? ed.note : '')}" placeholder="예: 놀랄 때. 문장 끝이면 '실화냐'도 가능">
      <div class="row" style="margin-top:10px"><button class="btn pri" id="tSave">${ed ? '고치기' : '추가'}</button>${ed ? '<button class="btn" id="tCancel">취소</button><button class="btn danger" id="tDel">삭제</button>' : ''}</div>
    </div>
    <details class="box"><summary>여러 개 한꺼번에 넣기</summary>
      <p class="hint">한 줄에 하나씩 <b>원문 = 번역</b> 형식으로 적어요. 뒤에 <b># 메모</b>를 붙일 수 있어요.</p>
      <textarea id="tBulk" class="jp" rows="6" placeholder="マジ = 진짜&#10;ヤバい = 미쳤다 # 좋을 때도 나쁠 때도&#10;先輩 = 선배"></textarea>
      <div class="row" style="margin-top:8px"><button class="btn pri" id="tBulkAdd">모두 추가</button></div>
    </details>
    ${S.termScope === 'work' && units().length ? `<details class="box"><summary>직접 확정한 낱말 범위 (${units().length})</summary>
      <p class="hint">사전 창의 <b>이 범위로 확정</b>으로 정한 낱말이에요. 이 작품에서 이 말이 나오면 이 범위로 끊어 읽어요.</p>
      <div class="chips">${units().map(u => `<span class="chip jp">${esc(u)} <button class="x" data-unitdel="${esc(u)}" style="border:0;background:none;color:var(--tx3);cursor:pointer">✕</button></span>`).join('')}</div></details>` : ''}
    <input type="search" id="tQ" placeholder="원문·번역(한국어)·메모로 찾기" value="${esc(S.termQ)}" style="margin:4px 0 8px">
    <div class="row" style="margin:0 0 6px"><span class="sp"></span><button class="btn sm${termPick ? ' pri' : ''}" id="termPickBtn">${termPick ? '선택 중' : '여러 개 선택'}</button></div>
    ${termPick ? termPickBar() : ''}
    <div class="list" id="termList">${termListHtml()}</div>`;
}
$('#tab-terms').addEventListener('click', async e => {
  const ud = e.target.closest('[data-unitdel]');
  if (ud) { const w = work(); w.units = units().filter(x => x !== ud.dataset.unitdel); await DB.put('works', w); renderTerms(); return; }
  const sc = e.target.closest('[data-sc]');
  if (sc) { S.termScope = sc.dataset.sc; S.editTerm = null; termSel.clear(); renderTerms(); return; }
  if (e.target.id === 'termPickBtn') { termPick = !termPick; termSel.clear(); renderTerms(); return; }
  const tp = e.target.closest('[data-tp]');
  if (tp) {
    const k = tp.dataset.tp;
    if (k === 'all') visibleTerms().forEach(t => termSel.add(t.id));
    else if (k === 'none') termSel.clear();
    else if (k === 'done') { termPick = false; termSel.clear(); }
    else if (k === 'del') {
      if (!termSel.size) { toast('지울 용어를 먼저 고르세요'); return; }
      if (!confirm(`고른 용어 ${termSel.size}개를 지울까요? 되돌릴 수 없어요.`)) return;
      for (const id of termSel) await DB.del('terms', id);
      S.terms = S.terms.filter(t => !termSel.has(t.id)); const n = termSel.size; termSel.clear(); updCounts(); toast(`${n}개를 지웠어요`);
    }
    renderTerms(); return;
  }
  if (termPick) {
    const row = e.target.closest('[data-t]'); if (!row) return;
    const id = row.dataset.t; if (termSel.has(id)) termSel.delete(id); else termSel.add(id);
    row.classList.toggle('picked', termSel.has(id)); const cb = $('.tpick', row); if (cb) cb.checked = termSel.has(id);
    const b = $('#termPickBar b'); if (b) b.textContent = `${termSel.size}개 선택`;
    return;
  }
  const it = e.target.closest('[data-t]');
  if (it) { S.editTerm = it.dataset.t; renderTerms(); $('#termForm').scrollIntoView({ block: 'nearest' }); $('#tTr').focus(); return; }
  const id = e.target.id;
  if (id === 'tSave') {
    const src = $('#tSrc').value.trim(), tr = $('#tTr').value.trim();
    if (!src || !tr) { toast('원문과 번역을 모두 적어 주세요'); return; }
    const old = S.editTerm && S.terms.find(t => t.id === S.editTerm);
    const t = { id: old ? old.id : uid(), workId: old ? old.workId : (S.termScope === 'common' ? COMMON : S.cur), src, tr,
      alts: $('#tAlts').value.split(/[,、，]/).map(x => x.trim()).filter(Boolean), kind: $('#tKind').value, note: $('#tNote').value.trim() };
    const dup = !old && S.terms.find(x => x.workId === t.workId && norm(x.src) === norm(src));
    if (dup && !confirm(`'${dup.src} → ${dup.tr}'가 이미 있어요. 하나 더 넣을까요?`)) return;
    await saveTerm(t); S.editTerm = null; renderTerms(); toast(old ? '고쳤어요' : '추가했어요');
  } else if (id === 'tCancel') { S.editTerm = null; renderTerms(); }
  else if (id === 'tDel') {
    const t = S.terms.find(x => x.id === S.editTerm); if (!t || !confirm(`'${t.src}'를 지울까요?`)) return;
    S.terms = S.terms.filter(x => x !== t); await DB.del('terms', t.id); S.editTerm = null; updCounts(); renderTerms();
  } else if (id === 'tBulkAdd') {
    const scopeId = S.termScope === 'common' ? COMMON : S.cur; const add = [];
    for (const line of $('#tBulk').value.split('\n')) {
      const m = line.match(/^\s*(.+?)\s*[=＝→]\s*(.+?)\s*(?:#\s*(.*))?$/); if (!m) continue;
      add.push({ id: uid(), workId: scopeId, src: m[1], tr: m[2], alts: [], kind: '', note: (m[3] || '').trim() });
    }
    if (!add.length) { toast('"원문 = 번역" 형식으로 적어 주세요'); return; }
    S.terms.push(...add); await DB.putMany('terms', add); updCounts(); renderTerms(); toast(`${add.length}개를 추가했어요`);
    let n = 0; for (const t of add) if (await addReading(t, true)) n++;
    if (n) { renderTerms(); toast(`${add.length}개를 추가했어요 · 한자 용어 ${n}개는 읽기(가나)로 써도 찾게 했어요`, 3500); }
  }
});
$('#tab-terms').addEventListener('change', async e => {
  if (e.target.id !== 'termMove' || !e.target.value) return;
  const to = e.target.value; e.target.value = '';
  if (!termSel.size) { toast('옮길 용어를 먼저 고르세요'); return; }
  const name = to === COMMON ? '모든 작품 공통' : (S.works.find(w => w.id === to) || {}).name;
  const moving = S.terms.filter(t => termSel.has(t.id));
  const dup = moving.filter(t => S.terms.some(x => x !== t && x.workId === to && norm(x.src) === norm(t.src))).length;
  if (!confirm(`고른 용어 ${moving.length}개를 '${name}'(으)로 옮길까요?` + (dup ? `\n그중 ${dup}개는 옮길 곳에 같은 원문의 용어가 이미 있어요. 둘 다 남겨요.` : ''))) return;
  for (const t of moving) { t.workId = to; await DB.put('terms', t); }
  termSel.clear(); termPick = false; updCounts(); renderTerms();
  toast(`${moving.length}개를 '${name}'(으)로 옮겼어요`);
});
$('#tab-terms').addEventListener('input', e => {
  if (e.target.id === 'tQ') { S.termQ = e.target.value; later('tq', () => { $('#termList').innerHTML = termListHtml(); }, 150); }
});

/* ---------------- 캐릭터 ---------------- */
function renderChars() {
  const list = charsOf(S.cur);
  $('#tab-chars').innerHTML = `
    <div class="row" style="margin-bottom:6px"><h2 style="margin:0">캐릭터 말투</h2><span class="sp"></span><button class="btn pri" id="cAdd">＋ 캐릭터</button></div>
    <p class="hint">이름은 번역 화면에서 자동으로 표시되고, 대사마다 말하는 사람을 고르면 아래 말투 메모와 그 캐릭터의 자주 쓰는 표현이 함께 떠요.</p>
    ${list.length ? list.map(c => `<div class="char" data-c="${c.id}">
      <div class="grid2">
        <div><span class="lbl">이름 (원문)</span><input type="text" class="jp" data-k="name" value="${esc(c.name)}" placeholder="예: 坂本"></div>
        <div><span class="lbl">이름 (번역)</span><input type="text" data-k="nameTr" value="${esc(c.nameTr)}" placeholder="예: 사카모토"></div>
      </div>
      <span class="lbl">이름의 다른 표기 (쉼표로 구분)</span><input type="text" class="jp" data-k="nameAlts" value="${esc((c.nameAlts || []).join(', '))}" placeholder="예: 坂本くん, サカモト">
      <span class="lbl">말투 메모</span><textarea data-k="speech" rows="2" placeholder="예: 반말. 1인칭 俺→'나'. 문장 끝에 '~거든'을 자주 씀. 화나면 욕 섞임">${esc(c.speech)}</textarea>
      <span class="lbl">자주 쓰는 표현 (한 줄에 원문 = 번역)</span><textarea data-k="phrases" class="jp" rows="2" placeholder="だぜ = ~다고&#10;しょうがねぇな = 어쩔 수 없지">${esc((c.phrases || []).map(p => p.src + ' = ' + p.tr).join('\n'))}</textarea>
      <div class="row" style="margin-top:8px"><span class="m" style="color:var(--tx3);font-size:12px">${S.tm.filter(t => t.charId === c.id).length}개 대사 기록</span><span class="sp"></span><button class="btn sm danger" data-cdel>삭제</button></div>
    </div>`).join('') : '<div class="empty">아직 캐릭터가 없어요.</div>'}`;
}
$('#tab-chars').addEventListener('click', async e => {
  if (e.target.id === 'cAdd') {
    const c = { id: uid(), workId: S.cur, name: '', nameTr: '', nameAlts: [], speech: '', phrases: [] };
    S.chars.push(c); await DB.put('chars', c); updCounts(); renderChars();
    const el = $(`.char[data-c="${c.id}"] input`); el && el.focus(); return;
  }
  if (e.target.closest('[data-cdel]')) {
    const id = e.target.closest('.char').dataset.c, c = S.chars.find(x => x.id === id);
    if (!confirm(`'${c.name || '이름 없음'}' 캐릭터를 지울까요? (대사 기록은 남아요)`)) return;
    S.chars = S.chars.filter(x => x !== c); await DB.del('chars', id); updCounts(); renderChars();
  }
});
$('#tab-chars').addEventListener('input', e => {
  const k = e.target.dataset.k; if (!k) return;
  const id = e.target.closest('.char').dataset.c, c = S.chars.find(x => x.id === id); if (!c) return;
  const v = e.target.value;
  if (k === 'nameAlts') c.nameAlts = v.split(/[,、，]/).map(x => x.trim()).filter(Boolean);
  else if (k === 'phrases') c.phrases = v.split('\n').map(l => l.match(/^\s*(.+?)\s*[=＝→]\s*(.+?)\s*$/)).filter(Boolean).map(m => ({ src: m[1], tr: m[2] }));
  else c[k] = v;
  later('char' + id, () => DB.put('chars', c), 400);
});

/* ---------------- 번역 기록 ---------------- */
function tmListHtml() {
  const q = norm(S.tmQ);
  const list = S.tm.filter(t => t.workId === S.cur && (!S.tmChar || t.charId === S.tmChar) && (!q || norm(t.src).includes(q) || norm(t.tr).includes(q)))
    .sort((a, b) => (b.updated || 0) - (a.updated || 0));
  return list.length ? list.slice(0, S.tmLimit).map(t => {
      const c = t.charId && S.chars.find(x => x.id === t.charId);
      return `<div class="item" data-m="${t.id}"><div class="a"><div class="jp">${esc(t.src)}</div>
        <textarea class="mtr" rows="1" style="margin-top:4px">${esc(t.tr)}</textarea>
        <div class="m">${c ? esc(c.name) + ' · ' : ''}${t.ep ? esc(t.ep) + ' · ' : ''}${new Date(t.updated || t.created).toLocaleDateString('ko-KR')}</div></div>
        <button class="x" data-mdel title="지우기">✕</button></div>`;
    }).join('') + (list.length > S.tmLimit ? `<div class="row" style="justify-content:center;padding:12px"><button class="btn" id="mMore">더 보기 (${list.length - S.tmLimit})</button></div>` : '')
    : `<div class="empty">${q || S.tmChar ? '찾는 기록이 없어요.' : '아직 기록이 없어요. 번역 화면에서 확정하면 쌓여요.'}</div>`;
}
function renderTm() {
  const chars = charsOf(S.cur);
  $('#tab-tm').innerHTML = `
    <h2>번역 기록</h2>
    <p class="hint">확정한 대사가 여기에 쌓여요. 새 대사를 넣으면 똑같은 문장은 자동으로 채우고, 비슷한 문장은 옆에 보여 줘요. 고칠 내용은 눌러서 바로 고칠 수 있어요.</p>
    <div class="row" style="margin-bottom:8px">
      <input type="search" id="mQ" placeholder="원문이나 번역(한국어)으로 찾기" value="${esc(S.tmQ)}" style="flex:1;min-width:160px">
      <select id="mChar" style="width:auto"><option value="">모든 캐릭터</option>${chars.map(c => `<option value="${c.id}"${c.id === S.tmChar ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
    </div>
    <div class="list" id="tmList">${tmListHtml()}</div>`;
}
$('#tab-tm').addEventListener('input', e => {
  if (e.target.id === 'mQ') { S.tmQ = e.target.value; later('mq', () => { $('#tmList').innerHTML = tmListHtml(); }, 150); }
  if (e.target.classList.contains('mtr')) {
    const t = S.tm.find(x => x.id === e.target.closest('[data-m]').dataset.m); if (!t) return;
    t.tr = e.target.value; t.updated = Date.now(); later('tm' + t.id, () => DB.put('tm', cleanTm(t)), 500);
  }
});
$('#tab-tm').addEventListener('change', e => { if (e.target.id === 'mChar') { S.tmChar = e.target.value; $('#tmList').innerHTML = tmListHtml(); } });
$('#tab-tm').addEventListener('click', async e => {
  if (e.target.id === 'mMore') { S.tmLimit += 300; $('#tmList').innerHTML = tmListHtml(); return; }
  if (e.target.closest('[data-mdel]')) {
    const id = e.target.closest('[data-m]').dataset.m; const t = S.tm.find(x => x.id === id);
    if (!confirm(`이 기록을 지울까요?\n${t.src}\n→ ${t.tr}`)) return;
    S.tm = S.tm.filter(x => x !== t); await DB.del('tm', id); updCounts(); renderTm();
  }
});

/* ---------------- 설정·백업 ---------------- */
function renderSet() {
  const w = work();
  const n = { terms: S.terms.filter(t => t.workId === S.cur).length, chars: charsOf(S.cur).length, tm: S.tm.filter(t => t.workId === S.cur).length };
  $('#tab-set').innerHTML = `
    <h2>작품</h2>
    <div class="box">
      <span class="lbl">작품 이름</span>
      <div class="row"><input type="text" id="wName" value="${esc(w.name)}" style="flex:1"><button class="btn" id="wRename">이름 바꾸기</button></div>
      <p class="hint" style="margin-top:10px">이 작품: 용어 ${n.terms}개 · 캐릭터 ${n.chars}명 · 번역 기록 ${n.tm}개 · 공통 용어 ${S.terms.filter(t => t.workId === COMMON).length}개</p>
      <div class="row"><button class="btn" id="wNew">＋ 새 작품</button><button class="btn danger" id="wDel">이 작품 삭제</button></div>
    </div>
    <h2>찾기 설정</h2>
    <div class="box"><label class="chk"><input type="checkbox" id="crossWork"${S.settings.crossWork ? ' checked' : ''}>비슷한 문장을 다른 작품의 번역 기록에서도 찾기</label></div>
    <h2>AI 번역 (Google Gemini)</h2>
    <div class="box">
      <p class="hint">번역 화면에서 줄마다 <b>✦ AI 번역</b>을 누를 때만 번역 초안을 받아요. 그 줄의 용어집, 말하는 사람의 말투 메모, 비슷한 예전 번역, 앞뒤 대사를 같이 보내서 내 방식에 가깝게 번역하게 해요.</p>
      <span class="lbl">Gemini API 키</span>
      <div class="row"><input type="password" id="aiKey" value="${esc(S.settings.aiKey || '')}" placeholder="AQ. 또는 AIza로 시작하는 키를 붙여 넣으세요" autocomplete="off" style="flex:1;min-width:180px"><button class="btn" id="aiShow">보기</button><button class="btn pri" id="aiTest">연결 확인</button></div>
      <span class="lbl">모델</span>
      <select id="aiModel">${S.settings.aiModel ? `<option value="${esc(S.settings.aiModel)}">${esc(S.settings.aiModel)}</option>` : '<option value="">(연결 확인을 누르면 목록이 나와요)</option>'}</select>
      <p class="hint" id="aiStat" style="margin:8px 0 0"></p>
      <p class="hint" style="margin:8px 0 0;font-size:12px">키는 이 기기 안에만 저장되고 백업 파일에도 들어가지 않아요. 무료 등급에서는 보낸 대사가 구글 서비스 개선에 쓰일 수 있고, 하루·분당 사용 한도가 있어요. 성적이거나 폭력적인 대사는 번역을 거부할 수 있어요.</p>
    </div>
    <h2>한글 발음</h2>
    <div class="box"><label class="chk"><input type="checkbox" id="yomiOn"${S.settings.yomi !== false ? ' checked' : ''}>번역 화면에서 원문 아래에 한글 발음 보기</label>
      <p class="hint" style="margin:6px 0 0">형태소 분석기(kuromoji, IPADIC)로 한자 읽는 법을 찾아 한글로 바꿔요. 처음 한 번 약 18MB를 내려받고, 그다음부터는 인터넷 없이 돼요. 사람 이름이나 특이한 읽기는 틀릴 수 있어요.</p></div>
    <h2>오프라인 사전</h2>
    <div class="box">
      <p class="hint">번역 화면에서 원문 글자를 누르면 그 자리부터 단어를 찾아 뜻을 보여 줘요. 食べちゃった를 누르면 食べる로 찾는 식으로 활용형도 기본형으로 돌려서 찾아요. 뜻은 영어로 나오고, 각 단어에서 네이버 일본어사전(한국어 뜻)으로 바로 넘어갈 수 있어요.</p>
      <p class="hint" id="dictStat">저장 상태 확인 중…</p>
      <div class="row"><button class="btn pri" id="dictDl">사전 전체 내려받기 (약 14MB)</button></div>
      <p class="hint" style="margin:10px 0 0;font-size:12px">내려받지 않아도 찾은 단어의 사전 파일은 그때그때 저장돼요. 인터넷 없이 쓰려면 한 번 전체를 받아 두세요.<br>사전 데이터: <a href="https://www.edrdg.org/edrdg/licence.html" target="_blank" rel="noopener" style="color:var(--tx2)">JMdict/EDICT — Electronic Dictionary Research and Development Group, CC BY-SA 4.0</a></p>
    </div>
    <h2>백업</h2>
    <div class="box">
      <p class="hint">모든 데이터는 이 기기 안에만 저장돼요. 브라우저 데이터를 지우거나 기기를 바꾸면 사라지니, 가끔 백업 파일을 저장해서 구글 드라이브에 올려 두세요.</p>
      <div class="row"><button class="btn pri" id="bOut">전체 백업 저장</button><button class="btn" id="bIn">백업 불러오기 (합치기)</button></div>
    </div>`;
  updDictStat();
}
async function updDictStat() {
  const el = $('#dictStat'); if (!el) return;
  try { const n = await Dict.cachedCount(); el.textContent = n >= Dict.SHARDS ? '사전 전체가 이 기기에 저장돼 있어요. 인터넷 없이 찾을 수 있어요.' : `사전 파일 ${Dict.SHARDS}개 중 ${n}개가 저장돼 있어요.`; }
  catch (e) { el.textContent = ''; }
}
$('#tab-set').addEventListener('click', async e => {
  const id = e.target.id;
  if (id === 'aiShow') { const k = $('#aiKey'); k.type = k.type === 'password' ? 'text' : 'password'; e.target.textContent = k.type === 'password' ? '보기' : '숨기기'; return; }
  if (id === 'aiTest') {
    const key = $('#aiKey').value.trim(); const st = $('#aiStat');
    if (!key) { st.textContent = '키를 먼저 붙여 넣어 주세요.'; return; }
    S.settings.aiKey = key; saveSettings();
    st.textContent = '확인하는 중…'; e.target.disabled = true;
    try {
      const ms = await AI.models(key); aiModels = ms;
      if (!ms.length) throw new Error('번역에 쓸 모델이 목록에 없어요');
      if (!ms.some(m => m.id === S.settings.aiModel)) S.settings.aiModel = ms[0].id;
      saveSettings();
      $('#aiModel').innerHTML = ms.map(m => `<option value="${esc(m.id)}"${m.id === S.settings.aiModel ? ' selected' : ''}>${esc(m.label)} (${esc(m.id)})</option>`).join('');
      st.textContent = `연결됐어요. 모델 ${ms.length}개를 쓸 수 있어요. 기본은 ${S.settings.aiModel}이고, 한도에 자주 걸리면 이름에 lite가 들어간 모델을 골라 보세요.`;
    } catch (err) { st.textContent = '연결하지 못했어요: ' + err.message; }
    e.target.disabled = false; return;
  }
  if (id === 'dictDl') {
    const b = e.target; b.disabled = true;
    try { await Dict.downloadAll((d, n) => { b.textContent = `내려받는 중… ${d} / ${n}`; }); toast('사전을 모두 내려받았어요'); }
    catch (err) { toast('내려받다 멈췄어요. 인터넷 연결을 확인해 주세요', 3500); }
    b.disabled = false; b.textContent = '사전 전체 내려받기 (약 14MB)'; updDictStat(); return;
  }
  if (id === 'wRename') { const w = work(); w.name = $('#wName').value.trim() || w.name; await DB.put('works', w); renderWorkSel(); toast('이름을 바꿨어요'); }
  else if (id === 'wNew') newWork();
  else if (id === 'wDel') {
    const w = work();
    if (S.works.length < 2) { toast('작품이 하나뿐이라 지울 수 없어요'); return; }
    if (!confirm(`'${w.name}'의 용어·캐릭터·번역 기록을 모두 지울까요? 되돌릴 수 없어요.`)) return;
    for (const t of S.terms.filter(x => x.workId === w.id)) await DB.del('terms', t.id);
    for (const c of charsOf(w.id)) await DB.del('chars', c.id);
    for (const t of S.tm.filter(x => x.workId === w.id)) await DB.del('tm', t.id);
    await DB.del('drafts', w.id); await DB.del('works', w.id);
    S.terms = S.terms.filter(x => x.workId !== w.id); S.chars = S.chars.filter(x => x.workId !== w.id); S.tm = S.tm.filter(x => x.workId !== w.id);
    delete S.drafts[w.id]; S.works = S.works.filter(x => x !== w);
    switchWork(S.works[0].id);
  } else if (id === 'bOut') {
    const data = { app: 'beonyeok-note', version: 1, saved: new Date().toISOString(), works: S.works, terms: S.terms, chars: S.chars, tm: S.tm.map(cleanTm), drafts: Object.values(S.drafts) };
    download(JSON.stringify(data), `번역노트_백업_${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
    toast('백업 파일을 저장했어요');
  } else if (id === 'bIn') $('#backupIn').click();
});
$('#tab-set').addEventListener('change', e => {
  if (e.target.id === 'aiModel' && e.target.value) { S.settings.aiModel = e.target.value; saveSettings(); }
  if (e.target.id === 'aiKey') { S.settings.aiKey = e.target.value.trim(); saveSettings(); }
  if (e.target.id === 'crossWork') { S.settings.crossWork = e.target.checked; saveSettings(); }
  if (e.target.id === 'yomiOn') { S.settings.yomi = e.target.checked; saveSettings(); if (S.settings.yomi) Yomi.load().catch(() => {}); }
});
$('#backupIn').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d.app !== 'beonyeok-note') throw new Error('번역 노트 백업 파일이 아니에요');
    let n = 0;
    const merge = async (store, arr, key = 'id') => {
      const have = new Set(S[store].map(x => x[key])); const add = (arr || []).filter(x => !have.has(x[key]));
      if (add.length) { S[store].push(...add); await DB.putMany(store, add); n += add.length; }
    };
    await merge('works', d.works); await merge('terms', d.terms); await merge('chars', d.chars); await merge('tm', d.tm);
    for (const dr of d.drafts || []) if (!S.drafts[dr.workId] || !S.drafts[dr.workId].segs.length) { S.drafts[dr.workId] = dr; await DB.put('drafts', dr); }
    renderWorkSel(); updCounts(); renderTab(); toast(`백업에서 ${n}개 항목을 합쳤어요`, 3000);
  } catch (err) { toast('불러오지 못했어요: ' + err.message, 3500); }
});

/* ---------------- 작품·탭 ---------------- */
async function newWork() {
  const name = prompt('새 작품 이름', ''); if (name === null) { renderWorkSel(); return; }
  const w = { id: uid(), name: name.trim() || '새 작품', created: Date.now() };
  S.works.push(w); await DB.put('works', w); switchWork(w.id);
}
function renderWorkSel() {
  $('#workSel').innerHTML = S.works.map(w => `<option value="${w.id}"${w.id === S.cur ? ' selected' : ''}>${esc(w.name)}</option>`).join('') + '<option value="__new">＋ 새 작품…</option>';
}
$('#workSel').addEventListener('change', e => { if (e.target.value === '__new') newWork(); else switchWork(e.target.value); });
function switchWork(id) {
  S.cur = id; S.editTerm = null; S.tmChar = ''; S.tmLimit = 150; termSel.clear();
  saveSettings(); renderWorkSel(); updCounts(); renderTab();
}
function updCounts() {
  $('#cTerms').textContent = S.terms.filter(t => t.workId === S.cur || t.workId === COMMON).length || '';
  $('#cChars').textContent = charsOf(S.cur).length || '';
  $('#cTm').textContent = S.tm.filter(t => t.workId === S.cur).length || '';
}
function renderTab() {
  ({ work: renderWork, terms: renderTerms, chars: renderChars, tm: renderTm, set: renderSet })[S.tab]();
}
$('nav.tabs').addEventListener('click', e => {
  const b = e.target.closest('[data-tab]'); if (!b) return;
  S.tab = b.dataset.tab;
  $$('nav.tabs button').forEach(x => x.classList.toggle('on', x === b));
  $$('main > section').forEach(s => { s.hidden = s.id !== 'tab-' + S.tab; });
  renderTab(); window.scrollTo(0, 0);
});

(async function init() {
  try {
    await DB.open();
    const [works, terms, chars, tm, drafts, meta] = await Promise.all([DB.all('works'), DB.all('terms'), DB.all('chars'), DB.all('tm'), DB.all('drafts'), DB.get('meta', 'settings')]);
    Object.assign(S, { works, terms, chars, tm });
    for (const d of drafts) S.drafts[d.workId] = d;
    if (meta) { Object.assign(S.settings, meta.settings || {}); S.cur = meta.cur; }
    if (!S.works.length) { const w = { id: uid(), name: '첫 작품', created: Date.now() }; S.works.push(w); await DB.put('works', w); }
    if (!S.works.some(w => w.id === S.cur)) S.cur = S.works[0].id;
    renderWorkSel(); updCounts(); renderTab();
    // 예전에 한자로 넣은 용어에도 읽기 채워 넣기 (조용히)
    (async () => { let n = 0; for (const t of S.terms) if (await addReading(t, true)) n++; if (n) toast(`한자 용어 ${n}개를 읽기(가나)로 써도 찾게 했어요`, 3000); })();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) { console.error(e); toast('시작 중 문제가 생겼어요: ' + e.message, 5000); }
  if ('serviceWorker' in navigator) {
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch(() => {});
    let done = false;
    navigator.serviceWorker.addEventListener('controllerchange', async () => { if (had && !done) { done = true; clearTimeout(timers.draft); if (S.cur) await DB.put('drafts', draft()); location.reload(); } });
  }
})();
