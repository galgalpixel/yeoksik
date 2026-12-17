'use strict';
/* 역식 — 만화·웹툰 번역 식자 웹앱 */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const stage = $('#stage'), world = $('#world');
const imgC = $('#imgC'), paintC = $('#paintC'), overC = $('#overC');
const imgX = imgC.getContext('2d'), paintX = paintC.getContext('2d'), overX = overC.getContext('2d');
const snapC = document.createElement('canvas'), snapX = snapC.getContext('2d');
const measC = document.createElement('canvas'), measX = measC.getContext('2d');

/* ---------------- IndexedDB ---------------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('yeoksik', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('pages', { keyPath: 'id' });
        d.createObjectStore('blobs');
        d.createObjectStore('fonts', { keyPath: 'family' });
        d.createObjectStore('meta');
      };
      r.onsuccess = () => { DB.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = DB.db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      let out;
      if (req) req.onsuccess = () => { out = req.result; };
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  },
  all: s => DB.tx(s, 'readonly', o => o.getAll()),
  get: (s, k) => DB.tx(s, 'readonly', o => o.get(k)),
  put: (s, v, k) => DB.tx(s, 'readwrite', o => (k === undefined ? o.put(v) : o.put(v, k))),
  del: (s, k) => DB.tx(s, 'readwrite', o => o.delete(k)),
  clear: s => DB.tx(s, 'readwrite', o => o.clear()),
};

/* ---------------- 상태 ---------------- */
const FONTS = [
  ['Noto Sans KR', '노토 산스'], ['Nanum Gothic', '나눔고딕'], ['Nanum Myeongjo', '나눔명조'],
  ['Black Han Sans', '검은고딕'], ['Do Hyeon', '도현체'], ['Jua', '주아체'], ['Gowun Dodum', '고운돋움'],
  ['Gaegu', '개구체'], ['Nanum Pen Script', '나눔손글씨 펜'], ['Gamja Flower', '감자꽃'],
  ['sans-serif', '기기 기본 고딕'], ['serif', '기기 기본 명조'],
];
const GENERIC = new Set(['sans-serif', 'serif', 'monospace', 'cursive']);
const OCR_LANGS = [
  ['jpn_vert', '일본어 (세로쓰기)'], ['jpn', '일본어 (가로쓰기)'], ['eng', '영어'],
  ['chi_sim', '중국어 간체'], ['chi_sim_vert', '중국어 간체 (세로)'], ['chi_tra', '중국어 번체'], ['kor', '한국어'],
];
const TOOL_NAMES = { hand: '화면 이동', text: '글상자', bucket: '말풍선 지우기', brush: '붓으로 칠하기', rect: '사각형 칠하기', eraser: '원본 복원', picker: '색 찍기', ocr: '원문 영역' };

const S = {
  pages: [], cur: null, tool: 'text', tab: 'tool',
  zoom: 1, tx: 0, ty: 0,
  brush: { size: 24, color: '#ffffff' },
  fill: { tol: 60, grow: 2, sampled: true },
  settings: { penOnly: false, ocrLang: 'jpn_vert', autoOcr: true, lastPage: null },
  style: null, // 마지막으로 쓴 글상자 모양
  sel: null, activeNote: null,
  undo: [], redo: [],
  userFonts: [],
  temp: null, // 드래그 중인 사각형 등
};

/* ---------------- 유틸 ---------------- */
let toastT;
function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
function canvasBlob(c, type = 'image/png', q) { return new Promise(r => c.toBlob(r, type, q)); }
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function stem(name) { return (name || 'page').replace(/\.[^.]+$/, ''); }
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src));
    document.head.appendChild(s);
  });
}
async function saveSettings() { try { await DB.put('meta', { settings: S.settings, brush: S.brush, fill: S.fill, style: S.style }, 'settings'); } catch (e) {} }

/* ---------------- 글상자 그리기 ---------------- */
const ROT_V = new Set([...'…‥ー－—―-~〜～()（）[]［］{}｛｝「」『』【】〔〕<>〈〉《》＝=:：;；→←⋯']);
const SHIFT_V = new Set([...'、。，．,.']);

function famCss(f) { return GENERIC.has(f) ? f : `"${f}"`; }
function fontStr(b) { return `${b.italic ? 'italic ' : ''}${b.bold ? 700 : 400} ${b.size}px ${famCss(b.font)}, sans-serif`; }

const fontReady = new Set();
function ensureFont(b) {
  if (GENERIC.has(b.font)) return;
  const key = b.font + (b.bold ? '7' : '4');
  if (fontReady.has(key)) return;
  fontReady.add(key);
  document.fonts.load(fontStr(b), '가나다あア').then(() => redrawOver()).catch(() => {});
}

function layoutBox(b) {
  const ctx = measX;
  ctx.font = fontStr(b);
  const lines = (b.text || '').split('\n');
  if (!b.vertical) {
    ctx.letterSpacing = (b.ls || 0) + 'px';
    const widths = lines.map(l => ctx.measureText(l).width);
    const w = Math.max(b.size * 0.5, ...widths);
    const lineH = b.size * b.lh;
    return { lines, widths, w, h: lineH * lines.length, lineH };
  }
  const colW = b.size * b.lh, adv = b.size + (b.ls || 0);
  const lens = lines.map(l => [...l].length);
  const maxLen = Math.max(1, ...lens);
  return { lines, w: colW * lines.length, h: maxLen * adv - (b.ls || 0), colW, adv };
}

function drawBox(ctx, b) {
  const L = layoutBox(b);
  ctx.save();
  ctx.translate(b.x, b.y);
  ctx.rotate((b.rot || 0) * Math.PI / 180);
  ctx.font = fontStr(b);
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round'; ctx.miterLimit = 2;
  const passes = b.strokeW > 0 ? ['s', 'f'] : ['f'];
  for (const p of passes) {
    if (p === 's') { ctx.strokeStyle = b.stroke; ctx.lineWidth = b.strokeW * 2; }
    else ctx.fillStyle = b.color;
    const put = (t, x, y) => (p === 's' ? ctx.strokeText(t, x, y) : ctx.fillText(t, x, y));
    if (!b.vertical) {
      ctx.letterSpacing = (b.ls || 0) + 'px';
      ctx.textAlign = 'left';
      L.lines.forEach((ln, i) => {
        const lw = L.widths[i];
        const x = b.align === 'left' ? -L.w / 2 : b.align === 'right' ? L.w / 2 - lw : -lw / 2;
        put(ln, x, -L.h / 2 + L.lineH * (i + 0.5));
      });
    } else {
      ctx.letterSpacing = '0px';
      ctx.textAlign = 'center';
      L.lines.forEach((ln, i) => {
        const cx = L.w / 2 - L.colW * (i + 0.5);
        const chars = [...ln];
        const colH = chars.length * L.adv - (b.ls || 0);
        const y0 = b.align === 'left' ? -L.h / 2 : b.align === 'right' ? L.h / 2 - colH : -colH / 2;
        chars.forEach((ch, k) => {
          const cy = y0 + L.adv * k + b.size / 2;
          if (ROT_V.has(ch)) {
            ctx.save(); ctx.translate(cx, cy); ctx.rotate(Math.PI / 2); put(ch, 0, 0); ctx.restore();
          } else if (SHIFT_V.has(ch)) put(ch, cx + b.size * 0.36, cy - b.size * 0.36);
          else put(ch, cx, cy);
        });
      });
    }
  }
  ctx.restore();
  return L;
}

function boxSize(b) {
  const L = layoutBox(b);
  const pad = (b.strokeW || 0) + b.size * 0.15;
  return { w: L.w + pad * 2, h: L.h + pad * 2 };
}
function toLocal(b, x, y) {
  const a = -(b.rot || 0) * Math.PI / 180, dx = x - b.x, dy = y - b.y;
  return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
}
function hitBox(x, y) {
  const bs = S.cur.boxes;
  for (let i = bs.length - 1; i >= 0; i--) {
    const b = bs[i], p = toLocal(b, x, y), s = boxSize(b);
    if (Math.abs(p.x) <= s.w / 2 && Math.abs(p.y) <= s.h / 2) return b;
  }
  return null;
}
function hitHandle(b, x, y) {
  const p = toLocal(b, x, y), s = boxSize(b);
  return Math.hypot(p.x - s.w / 2, p.y - s.h / 2) <= 22 / S.zoom;
}
function selBox() { return S.cur && S.cur.boxes.find(b => b.id === S.sel) || null; }

function defaultStyle() {
  const base = S.style || {};
  const w = S.cur ? S.cur.w : 1000;
  return {
    font: base.font || 'Noto Sans KR', size: base.size || Math.round(clamp(w / 30, 14, 90)),
    color: base.color || '#111111', stroke: base.stroke || '#ffffff', strokeW: base.strokeW ?? 0,
    lh: base.lh || 1.25, ls: base.ls ?? 0, vertical: !!base.vertical, align: base.align || 'center',
    bold: !!base.bold, italic: false, rot: 0,
  };
}
function rememberStyle(b) {
  const { font, size, color, stroke, strokeW, lh, ls, vertical, align, bold } = b;
  S.style = { font, size, color, stroke, strokeW, lh, ls, vertical, align, bold };
  saveSettings();
}

/* ---------------- 화면(뷰) ---------------- */
function applyView() {
  world.style.transform = `translate(${S.tx}px,${S.ty}px) scale(${S.zoom})`;
  $('#zoomInfo').textContent = S.cur ? Math.round(S.zoom * 100) + '%' : '';
}
function fitView() {
  if (!S.cur) return;
  const r = stage.getBoundingClientRect(), m = 16;
  const { w, h } = S.cur;
  if (h / w > 2.2) { // 세로로 긴 웹툰은 폭에 맞춤
    S.zoom = Math.min((r.width - m * 2) / w, 2);
    S.tx = (r.width - w * S.zoom) / 2; S.ty = m;
  } else {
    S.zoom = Math.min((r.width - m * 2) / w, (r.height - m * 2) / h);
    S.tx = (r.width - w * S.zoom) / 2; S.ty = (r.height - h * S.zoom) / 2;
  }
  applyView(); redrawOver();
}
function zoomAt(cx, cy, nz) {
  nz = clamp(nz, 0.05, 8);
  S.tx = cx - (cx - S.tx) * (nz / S.zoom);
  S.ty = cy - (cy - S.ty) * (nz / S.zoom);
  S.zoom = nz; applyView();
}
function toImg(e) {
  const r = stage.getBoundingClientRect();
  return { x: (e.clientX - r.left - S.tx) / S.zoom, y: (e.clientY - r.top - S.ty) / S.zoom };
}

/* ---------------- 오버레이 ---------------- */
function showNotes() { return S.tab === 'memo' || S.tool === 'ocr'; }
let overQueued = false;
function redrawOver() {
  if (overQueued) return;
  overQueued = true;
  requestAnimationFrame(() => { overQueued = false; drawOver(); });
}
function drawOver() {
  if (!S.cur) return;
  const ctx = overX, z = S.zoom;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, overC.width, overC.height);
  for (const b of S.cur.boxes) { ensureFont(b); drawBox(ctx, b); }

  if (showNotes()) {
    ctx.save();
    ctx.font = `700 ${Math.round(14 / z)}px sans-serif`;
    ctx.textBaseline = 'top';
    for (const n of S.cur.notes) {
      if (!n.rect) continue;
      const [x, y, w, h] = n.rect, on = n.id === S.activeNote;
      ctx.lineWidth = (on ? 3 : 2) / z;
      ctx.strokeStyle = on ? '#f2b53a' : 'rgba(64,150,255,.9)';
      ctx.fillStyle = on ? 'rgba(242,181,58,.12)' : 'rgba(64,150,255,.08)';
      ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h);
      const label = String(n.n), pw = ctx.measureText(label).width + 10 / z, ph = 20 / z;
      ctx.fillStyle = on ? '#f2b53a' : 'rgb(64,150,255)';
      ctx.fillRect(x, y - ph, pw, ph);
      ctx.fillStyle = on ? '#1b1407' : '#fff';
      ctx.fillText(label, x + 5 / z, y - ph + 3 / z);
    }
    ctx.restore();
  }

  const b = selBox();
  if (b && S.tool === 'text') {
    const s = boxSize(b);
    ctx.save();
    ctx.translate(b.x, b.y); ctx.rotate((b.rot || 0) * Math.PI / 180);
    ctx.lineWidth = 1.5 / z;
    ctx.setLineDash([6 / z, 4 / z]);
    ctx.strokeStyle = '#1e88ff';
    ctx.strokeRect(-s.w / 2, -s.h / 2, s.w, s.h);
    ctx.setLineDash([]);
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#1e88ff'; ctx.lineWidth = 2 / z;
    ctx.beginPath(); ctx.arc(s.w / 2, s.h / 2, 9 / z, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  if (S.temp && S.temp.rect) {
    const [x, y, w, h] = normRect(S.temp.rect);
    ctx.save();
    ctx.lineWidth = 2 / z; ctx.setLineDash([6 / z, 4 / z]);
    if (S.tool === 'rect') { ctx.fillStyle = S.brush.color; ctx.globalAlpha = 0.85; ctx.fillRect(x, y, w, h); ctx.globalAlpha = 1; }
    ctx.strokeStyle = S.tool === 'ocr' ? 'rgb(64,150,255)' : '#1e88ff';
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }
}
function normRect([x0, y0, x1, y1]) {
  const x = Math.min(x0, x1), y = Math.min(y0, y1);
  return [Math.round(x), Math.round(y), Math.round(Math.abs(x1 - x0)), Math.round(Math.abs(y1 - y0))];
}

/* ---------------- 되돌리기 ---------------- */
const UNDO_MAX = 60;
function pushUndo(u) { S.undo.push(u); if (S.undo.length > UNDO_MAX) S.undo.shift(); S.redo = []; updUndo(); }
function snapBoxes() { pushUndo({ t: 'boxes', snap: JSON.stringify(S.cur.boxes) }); }
let lastEdit = { key: null, t: 0, id: null };
function editBox(key, fn) {
  const b = selBox(); if (!b) return;
  const now = Date.now();
  if (lastEdit.key !== key || lastEdit.id !== b.id || now - lastEdit.t > 1200) snapBoxes();
  lastEdit = { key, t: now, id: b.id };
  fn(b); rememberStyle(b); redrawOver(); markDirty();
}
function applyUndo(u, dir) {
  if (u.t === 'paint') {
    const d = dir === 'undo' ? u.before : u.after;
    paintX.putImageData(d, u.x, u.y); snapX.putImageData(d, u.x, u.y);
    markDirty(true);
  } else if (u.t === 'boxes') {
    const now = JSON.stringify(S.cur.boxes);
    S.cur.boxes = JSON.parse(u.snap); u.snap = now;
    if (!selBox()) S.sel = null;
    renderPanel(); markDirty();
  }
  redrawOver();
}
function undo() { const u = S.undo.pop(); if (!u) return; applyUndo(u, 'undo'); S.redo.push(u); updUndo(); }
function redo() { const u = S.redo.pop(); if (!u) return; applyUndo(u, 'redo'); S.undo.push(u); updUndo(); }
function updUndo() { $('#undoBtn').disabled = !S.undo.length; $('#redoBtn').disabled = !S.redo.length; }

/* 칠하기 레이어 변경 확정: snap(직전 상태)과 비교해 바뀐 영역만 기록 */
function commitPaint(x0, y0, x1, y1) {
  const W = paintC.width, H = paintC.height;
  const x = clamp(Math.floor(x0), 0, W), y = clamp(Math.floor(y0), 0, H);
  const w = clamp(Math.ceil(x1), 0, W) - x, h = clamp(Math.ceil(y1), 0, H) - y;
  if (w <= 0 || h <= 0) return;
  const before = snapX.getImageData(x, y, w, h);
  const after = paintX.getImageData(x, y, w, h);
  snapX.putImageData(after, x, y);
  pushUndo({ t: 'paint', x, y, before, after });
  markDirty(true);
}
function revertPaint(x0, y0, x1, y1) {
  const x = Math.max(0, Math.floor(x0)), y = Math.max(0, Math.floor(y0));
  const w = Math.ceil(x1) - x, h = Math.ceil(y1) - y;
  if (w <= 0 || h <= 0) return;
  paintX.save(); paintX.globalCompositeOperation = 'source-over';
  paintX.clearRect(x, y, w, h); paintX.drawImage(snapC, x, y, w, h, x, y, w, h);
  paintX.restore();
}

/* ---------------- 저장 ---------------- */
let dirtyPaint = false, dirtyMeta = false, saveTimer = null;
function markDirty(paint) {
  if (paint) dirtyPaint = true;
  dirtyMeta = true;
  clearTimeout(saveTimer); saveTimer = setTimeout(flushSave, 900);
}
async function flushSave() {
  clearTimeout(saveTimer);
  const m = S.cur; if (!m) return;
  const p = dirtyPaint, md = dirtyMeta;
  dirtyPaint = dirtyMeta = false;
  if (!p && !md) return;
  try {
    if (p) await DB.put('blobs', await canvasBlob(paintC), m.id + ':paint');
    m.thumb = curThumb();
    await DB.put('pages', m);
    const el = $(`.thumb[data-id="${m.id}"] img`); if (el) el.src = m.thumb;
  } catch (e) { console.error(e); toast('저장 중 문제가 생겼어요: ' + e.message); }
}
function makeThumb(src, w, h) {
  const tw = 120, s = tw / w, th = Math.min(160, Math.round(h * s));
  const c = document.createElement('canvas'); c.width = tw; c.height = th;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, tw, th);
  const list = Array.isArray(src) ? src : [src];
  for (const s0 of list) x.drawImage(s0, 0, 0, w, h, 0, 0, tw, h * s);
  return c.toDataURL('image/jpeg', 0.7);
}
function curThumb() {
  const { w, h } = S.cur, tw = 120, s = tw / w, th = Math.min(160, Math.round(h * s));
  const c = document.createElement('canvas'); c.width = tw; c.height = th;
  const x = c.getContext('2d');
  x.drawImage(imgC, 0, 0, w, h, 0, 0, tw, h * s); x.drawImage(paintC, 0, 0, w, h, 0, 0, tw, h * s);
  x.scale(s, s); for (const b of S.cur.boxes) drawBox(x, b);
  return c.toDataURL('image/jpeg', 0.7);
}

/* ---------------- 폴더 ---------------- */
S.folders = []; S.picking = false; const picked = new Set();
const fview = () => { const v = S.settings.folderView || 'all'; return v === 'all' || v === 'none' || S.folders.some(f => f.id === v) ? v : 'all'; };
const inFolder = p => { const v = fview(); return v === 'all' || (v === 'none' ? !p.folderId : p.folderId === v); };
const vis = () => S.pages.filter(inFolder);
const saveFolders = () => DB.put('meta', S.folders, 'folders');
function renderFolderSel() {
  const v = fview(), cnt = id => S.pages.filter(p => (id === 'all' ? true : id === 'none' ? !p.folderId : p.folderId === id)).length;
  const cur = S.folders.find(f => f.id === v);
  $('#folderSel').innerHTML = `<option value="all"${v === 'all' ? ' selected' : ''}>전체 (${cnt('all')})</option>
    <option value="none"${v === 'none' ? ' selected' : ''}>폴더 없음 (${cnt('none')})</option>
    ${S.folders.map(f => `<option value="${f.id}"${v === f.id ? ' selected' : ''}>📁 ${esc(f.name)} (${cnt(f.id)})</option>`).join('')}
    <option value="__new">＋ 새 폴더…</option>
    ${cur ? '<option value="__rename">✎ 이 폴더 이름 바꾸기</option><option value="__del">🗑 이 폴더 삭제</option>' : ''}`;
  $('#pickMove').innerHTML = '<option value="">폴더로 옮기기…</option><option value="__none">폴더 없음</option>' +
    S.folders.map(f => `<option value="${f.id}">📁 ${esc(f.name)}</option>`).join('') + '<option value="__new">＋ 새 폴더 만들어 옮기기</option>';
}
function newFolder() {
  const n = prompt('새 폴더 이름', ''); if (n === null) return null;
  const f = { id: uid(), name: n.trim() || '새 폴더' }; S.folders.push(f); saveFolders(); return f;
}
async function setView(v) {
  S.settings.folderView = v; saveSettings();
  picked.clear(); renderFolderSel(); renderThumbs();
  const list = vis();
  if (S.cur && inFolder(S.cur)) return;
  if (list.length) await openPage(list[0].id); else { await flushSave(); showEmpty(); }
}
$('#folderSel').addEventListener('change', async e => {
  const v = e.target.value, cur = S.folders.find(f => f.id === fview());
  if (v === '__new') { const f = newFolder(); if (f) await setView(f.id); else renderFolderSel(); return; }
  if (v === '__rename' && cur) { const n = prompt('폴더 이름', cur.name); if (n !== null) { cur.name = n.trim() || cur.name; saveFolders(); } renderFolderSel(); return; }
  if (v === '__del' && cur) {
    const n = S.pages.filter(p => p.folderId === cur.id).length;
    if (!confirm(`'${cur.name}' 폴더를 지울까요?` + (n ? `\n안의 이미지 ${n}장은 지우지 않고 '폴더 없음'으로 옮겨요.` : ''))) { renderFolderSel(); return; }
    for (const p of S.pages) if (p.folderId === cur.id) { p.folderId = ''; await DB.put('pages', p); }
    S.folders = S.folders.filter(f => f !== cur); saveFolders(); await setView('all'); return;
  }
  await setView(v);
});
function setPicking(on) {
  S.picking = on; if (!on) picked.clear();
  $('#pickbar').hidden = !on; $('#pickBtn').textContent = on ? '선택 중' : '선택';
  $('#pickBtn').classList.toggle('primary', on);
  renderThumbs();
}
function updPickCnt() { $('#pickCnt').textContent = `${picked.size}장 선택`; }
$('#pickBtn').addEventListener('click', () => setPicking(!S.picking));
$('#pickbar').addEventListener('click', async e => {
  const b = e.target.closest('[data-pk]'); if (!b) return;
  const k = b.dataset.pk;
  if (k === 'all') vis().forEach(p => picked.add(p.id));
  else if (k === 'none') picked.clear();
  else if (k === 'done') { setPicking(false); return; }
  else if (k === 'del') { if (!picked.size) { toast('지울 이미지를 먼저 고르세요'); return; } await deletePages([...picked]); }
  renderThumbs();
});
$('#pickMove').addEventListener('change', async e => {
  let to = e.target.value; e.target.value = ''; if (!to) return;
  if (!picked.size) { toast('옮길 이미지를 먼저 고르세요'); return; }
  if (to === '__new') { const f = newFolder(); if (!f) return; to = f.id; }
  const fid = to === '__none' ? '' : to, n = picked.size;
  for (const p of S.pages) if (picked.has(p.id)) { p.folderId = fid; await DB.put('pages', p); }
  const name = fid ? S.folders.find(f => f.id === fid).name : '폴더 없음';
  setPicking(false); renderFolderSel();
  toast(`${n}장을 '${name}'(으)로 옮겼어요`);
  if (S.cur && !inFolder(S.cur)) { const l = vis(); if (l.length) await openPage(l[0].id); else showEmpty(); }
});
async function deletePages(ids) {
  const list = S.pages.filter(p => ids.includes(p.id)); if (!list.length) return;
  const msg = list.length === 1 ? `'${list[0].name}' 이미지와 그 작업(지운 칠, 글상자, 메모)을 지울까요?` : `고른 이미지 ${list.length}장과 그 작업(지운 칠, 글상자, 메모)을 지울까요?`;
  if (!confirm(msg + '\n되돌릴 수 없어요.')) return;
  const curGone = S.cur && ids.includes(S.cur.id);
  const vl = vis(), ci = S.cur ? vl.indexOf(S.cur) : -1;
  if (curGone) { clearTimeout(saveTimer); dirtyPaint = dirtyMeta = false; }
  for (const p of list) { await DB.del('pages', p.id); await DB.del('blobs', p.id + ':img'); await DB.del('blobs', p.id + ':paint'); picked.delete(p.id); }
  S.pages = S.pages.filter(p => !ids.includes(p.id));
  if (curGone) {
    S.cur = null;
    const rest = vis(); const next = rest[Math.min(Math.max(ci, 0), rest.length - 1)];
    if (next) await openPage(next.id); else showEmpty();
  }
  renderFolderSel(); renderThumbs(); updPickCnt();
  toast(`${list.length}장을 지웠어요`);
}

/* ---------------- 페이지 ---------------- */
async function addFiles(fileList) {
  const files = [...fileList].filter(f => /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(f.name));
  if (!files.length) { toast('이미지 파일(PNG·JPG·WEBP 등)을 골라 주세요'); return; }
  files.sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
  toast(`${files.length}장 불러오는 중…`, 60000);
  let order = S.pages.reduce((m, p) => Math.max(m, p.order), 0);
  let first = null;
  for (const f of files) {
    try {
      const blob = new Blob([await f.arrayBuffer()], { type: f.type || 'image/png' });
      const bmp = await createImageBitmap(blob);
      const fv = fview();
      const m = { id: uid(), order: ++order, name: f.name, w: bmp.width, h: bmp.height, boxes: [], notes: [], thumb: makeThumb(bmp, bmp.width, bmp.height), folderId: fv !== 'all' && fv !== 'none' ? fv : '' };
      bmp.close && bmp.close();
      await DB.put('blobs', blob, m.id + ':img');
      await DB.put('pages', m);
      S.pages.push(m);
      first = first || m;
    } catch (e) { console.error(e); toast(`${f.name}을(를) 열 수 없어요`); }
  }
  renderFolderSel(); renderThumbs();
  toast(`${files.length}장을 불러왔어요`);
  if (first && !S.cur) openPage(first.id);
}

async function openPage(id) {
  await flushSave();
  const m = S.pages.find(p => p.id === id); if (!m) return;
  const imgBlob = await DB.get('blobs', id + ':img');
  if (!imgBlob) { toast('이미지를 찾을 수 없어요'); return; }
  const bmp = await createImageBitmap(imgBlob);
  S.cur = m; S.sel = null; S.activeNote = null; S.undo = []; S.redo = []; S.temp = null;
  for (const c of [imgC, paintC, overC, snapC]) { c.width = m.w; c.height = m.h; }
  world.style.width = m.w + 'px'; world.style.height = m.h + 'px';
  imgX.drawImage(bmp, 0, 0); bmp.close && bmp.close();
  const pb = await DB.get('blobs', id + ':paint');
  if (pb) { const pbm = await createImageBitmap(pb); paintX.drawImage(pbm, 0, 0); snapX.drawImage(pbm, 0, 0); }
  world.classList.remove('hidden');
  $('#empty').style.display = 'none';
  S.settings.lastPage = id; saveSettings();
  fitView(); updUndo(); renderPanel(); renderMemo(); renderThumbs(); updPageInfo();
}

function updPageInfo() {
  const l = vis(), i = l.indexOf(S.cur);
  $('#pageInfo').textContent = S.cur ? `${i + 1} / ${l.length} · ${S.cur.name}` : '';
}
function renderThumbs() {
  const el = $('#thumbs');
  el.innerHTML = vis().map((p, i) =>
    `<div class="thumb${S.cur && p.id === S.cur.id ? ' on' : ''}${S.picking && picked.has(p.id) ? ' picked' : ''}" data-id="${p.id}"><img src="${p.thumb || ''}" alt=""><b>${i + 1}</b>${S.picking ? '<i class="ck"></i>' : ''}</div>`).join('');
  if (S.picking) updPickCnt();
  const on = el.querySelector('.thumb.on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  updPageInfo();
}
$('#thumbs').addEventListener('click', e => {
  const t = e.target.closest('.thumb'); if (!t) return;
  if (S.picking) { const id = t.dataset.id; if (picked.has(id)) picked.delete(id); else picked.add(id); t.classList.toggle('picked', picked.has(id)); updPickCnt(); return; }
  if (!S.cur || t.dataset.id !== S.cur.id) openPage(t.dataset.id);
});

async function movePage(d) {
  if (!S.cur) return;
  const l = vis(), i = l.indexOf(S.cur), j = i + d;
  if (j < 0 || j >= l.length) return;
  const a = l[i], b = l[j];
  [a.order, b.order] = [b.order, a.order];
  S.pages.sort((x, y) => x.order - y.order);
  await DB.put('pages', a); await DB.put('pages', b);
  renderThumbs();
}
async function deletePage() {
  if (S.cur) await deletePages([S.cur.id]);
}
async function resetAll() {
  if (!confirm('모든 페이지와 작업 내용을 지우고 새로 시작할까요? 되돌릴 수 없어요.')) return;
  clearTimeout(saveTimer); dirtyPaint = dirtyMeta = false;
  await DB.clear('pages'); await DB.clear('blobs');
  S.pages = []; S.cur = null; S.folders = []; saveFolders(); S.settings.folderView = 'all'; saveSettings();
  showEmpty(); renderFolderSel(); renderThumbs(); renderMemo();
}
function showEmpty() {
  world.classList.add('hidden'); $('#empty').style.display = '';
  $('#emptyTitle').textContent = S.pages.length ? '이 폴더에는 아직 이미지가 없어요' : '만화·웹툰 이미지를 불러오세요';
  S.cur = null; updPageInfo(); renderPanel(); renderMemo(); applyView();
}

/* ---------------- 말풍선 지우기 (영역 채우기) ---------------- */
function compositeData(x = 0, y = 0, w = paintC.width, h = paintC.height) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const cx = c.getContext('2d', { willReadFrequently: true });
  cx.drawImage(imgC, -x, -y); cx.drawImage(paintC, -x, -y);
  return cx.getImageData(0, 0, w, h).data;
}
function sampleColor(px, py) {
  const d = compositeData(Math.floor(px), Math.floor(py), 1, 1);
  return '#' + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join('');
}
function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }

function bubbleFill(px, py) {
  const W = paintC.width, H = paintC.height;
  px = Math.floor(px); py = Math.floor(py);
  if (px < 0 || py < 0 || px >= W || py >= H) return;
  const d = compositeData();
  const i0 = (py * W + px) * 4, r0 = d[i0], g0 = d[i0 + 1], b0 = d[i0 + 2];
  const tol = S.fill.tol, t2 = tol * tol * 3;
  const mask = new Uint8Array(W * H);
  const stack = new Int32Array(W * H);
  let sp = 0, area = 0, minx = px, maxx = px, miny = py, maxy = py;
  const ok = p => { const k = p * 4, dr = d[k] - r0, dg = d[k + 1] - g0, db = d[k + 2] - b0; return dr * dr + dg * dg + db * db <= t2; };
  stack[sp++] = py * W + px; mask[py * W + px] = 1;
  while (sp) {
    const p = stack[--sp]; area++;
    const x = p % W, y = (p / W) | 0;
    if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
    if (x > 0 && !mask[p - 1] && ok(p - 1)) { mask[p - 1] = 1; stack[sp++] = p - 1; }
    if (x < W - 1 && !mask[p + 1] && ok(p + 1)) { mask[p + 1] = 1; stack[sp++] = p + 1; }
    if (y > 0 && !mask[p - W] && ok(p - W)) { mask[p - W] = 1; stack[sp++] = p - W; }
    if (y < H - 1 && !mask[p + W] && ok(p + W)) { mask[p + W] = 1; stack[sp++] = p + W; }
  }
  // 영역 안에 갇힌 글자(구멍) 채우기: 상자 테두리에서 닿지 않는 작은 덩어리만
  const g = S.fill.grow;
  const bx = Math.max(0, minx - 1 - g), by = Math.max(0, miny - 1 - g);
  const bx2 = Math.min(W - 1, maxx + 1 + g), by2 = Math.min(H - 1, maxy + 1 + g);
  const bw = bx2 - bx + 1, bh = by2 - by + 1;
  const vis = new Uint8Array(bw * bh);
  const ix = (x, y) => (y - by) * bw + (x - bx);
  sp = 0;
  const pushOut = (x, y) => { const q = ix(x, y); if (!vis[q] && !mask[y * W + x]) { vis[q] = 1; stack[sp++] = q; } };
  for (let x = bx; x <= bx2; x++) { pushOut(x, by); pushOut(x, by2); }
  for (let y = by; y <= by2; y++) { pushOut(bx, y); pushOut(bx2, y); }
  const flood = () => {
    while (sp) {
      const q = stack[--sp], x = q % bw + bx, y = ((q / bw) | 0) + by;
      if (x > bx) pushOut(x - 1, y); if (x < bx2) pushOut(x + 1, y);
      if (y > by) pushOut(x, y - 1); if (y < by2) pushOut(x, y + 1);
    }
  };
  flood();
  const limit = Math.max(400, Math.min(area * 0.35, W * H * 0.03));
  const comp = [];
  for (let y = by; y <= by2; y++) for (let x = bx; x <= bx2; x++) {
    const q = ix(x, y);
    if (vis[q] || mask[y * W + x]) continue;
    comp.length = 0; vis[q] = 1; stack[0] = q; sp = 1;
    while (sp) {
      const c = stack[--sp]; comp.push(c);
      const cx = c % bw + bx, cy = ((c / bw) | 0) + by;
      const nb = [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]];
      for (const [nx, ny] of nb) {
        if (nx < bx || nx > bx2 || ny < by || ny > by2) continue;
        const nq = ix(nx, ny);
        if (!vis[nq] && !mask[ny * W + nx]) { vis[nq] = 1; stack[sp++] = nq; }
      }
    }
    if (comp.length <= limit) for (const c of comp) mask[(((c / bw) | 0) + by) * W + (c % bw) + bx] = 1;
  }
  // 넓히기 (글자 가장자리 번짐까지 덮기)
  const local = new Uint8Array(bw * bh);
  for (let y = by; y <= by2; y++) for (let x = bx; x <= bx2; x++) local[ix(x, y)] = mask[y * W + x];
  let cur = local;
  for (let k = 0; k < g; k++) {
    const nx = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const q = y * bw + x;
      if (cur[q] || (x > 0 && cur[q - 1]) || (x < bw - 1 && cur[q + 1]) || (y > 0 && cur[q - bw]) || (y < bh - 1 && cur[q + bw])
        || (x > 0 && y > 0 && cur[q - bw - 1]) || (x < bw - 1 && y < bh - 1 && cur[q + bw + 1])
        || (x > 0 && y < bh - 1 && cur[q + bw - 1]) || (x < bw - 1 && y > 0 && cur[q - bw + 1])) nx[q] = 1;
    }
    cur = nx;
  }
  const [fr, fg, fb] = S.fill.sampled ? [r0, g0, b0] : hexRgb(S.brush.color);
  const id = paintX.getImageData(bx, by, bw, bh), pd = id.data;
  let n = 0;
  for (let q = 0; q < bw * bh; q++) if (cur[q]) { const k = q * 4; pd[k] = fr; pd[k + 1] = fg; pd[k + 2] = fb; pd[k + 3] = 255; n++; }
  paintX.putImageData(id, bx, by);
  commitPaint(bx, by, bx + bw, by + bh);
  if (area > W * H * 0.4) toast('넓은 영역이 칠해졌어요. 잘못됐다면 되돌리기를 누르세요');
}

/* ---------------- 포인터 입력 ---------------- */
const ptrs = new Map();
let act = null; // 진행 중인 동작
let pinch = null;

function isDrawTool(t) { return ['brush', 'eraser', 'bucket', 'rect', 'picker', 'ocr', 'text'].includes(t); }

stage.addEventListener('pointerdown', e => {
  if (!S.cur) return;
  stage.setPointerCapture(e.pointerId);
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size === 2) { cancelAct(); startPinch(); return; }
  if (ptrs.size > 2) return;
  const p = toImg(e);
  const panOnly = S.tool === 'hand' || e.button === 1 || (S.settings.penOnly && e.pointerType === 'touch' && isDrawTool(S.tool));
  if (panOnly) { act = { type: 'pan', sx: e.clientX, sy: e.clientY, tx: S.tx, ty: S.ty }; return; }
  toolDown(p, e);
});
stage.addEventListener('pointermove', e => {
  moveCursor(e);
  if (!ptrs.has(e.pointerId)) return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && ptrs.size >= 2) { doPinch(); return; }
  if (!act) return;
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  if (act.type === 'stroke') { for (const ce of (evs.length ? evs : [e])) toolMove(toImg(ce), ce); }
  else toolMove(toImg(e), e);
});
const endPtr = e => {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  if (pinch) { if (ptrs.size < 2) pinch = null; return; }
  if (act) toolUp(toImg(e), e);
  act = null;
};
stage.addEventListener('pointerup', endPtr);
stage.addEventListener('pointercancel', e => { ptrs.delete(e.pointerId); cancelAct(); if (ptrs.size < 2) pinch = null; });
stage.addEventListener('pointerleave', () => { $('#cursor').style.display = 'none'; });
stage.addEventListener('wheel', e => {
  if (!S.cur) return;
  e.preventDefault();
  const r = stage.getBoundingClientRect();
  const k = e.deltaMode === 1 ? 30 : 1;
  if (e.ctrlKey || e.metaKey) {
    zoomAt(e.clientX - r.left, e.clientY - r.top, S.zoom * Math.exp(-e.deltaY * k * 0.004));
  } else if (e.shiftKey) {
    S.tx -= (e.deltaX || e.deltaY) * k; applyView();
  } else {
    S.tx -= e.deltaX * k; S.ty -= e.deltaY * k; applyView();
  }
  redrawOver();
}, { passive: false });

function startPinch() {
  const [a, b] = [...ptrs.values()];
  const r = stage.getBoundingClientRect();
  pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top, z: S.zoom, tx: S.tx, ty: S.ty };
}
function doPinch() {
  const [a, b] = [...ptrs.values()];
  const r = stage.getBoundingClientRect();
  const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
  const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
  const nz = clamp(pinch.z * d / pinch.d, 0.05, 8);
  // 처음 중심점이 가리키던 이미지 위치를 지금 중심점으로
  const ix = (pinch.mx - pinch.tx) / pinch.z, iy = (pinch.my - pinch.ty) / pinch.z;
  S.zoom = nz; S.tx = mx - ix * nz; S.ty = my - iy * nz;
  applyView(); redrawOver();
}
function cancelAct() {
  if (!act) return;
  if (act.type === 'stroke') { paintX.restore(); revertPaint(...act.bb); }
  if (act.type === 'move' && act.moved) { /* 이미 기록됨 */ }
  S.temp = null; act = null; redrawOver();
}

function moveCursor(e) {
  const c = $('#cursor');
  if (!S.cur || !(S.tool === 'brush' || S.tool === 'eraser') || e.pointerType === 'touch') { c.style.display = 'none'; return; }
  const r = stage.getBoundingClientRect(), d = S.brush.size * S.zoom;
  c.style.display = 'block';
  c.style.width = c.style.height = d + 'px';
  c.style.left = (e.clientX - r.left) + 'px'; c.style.top = (e.clientY - r.top) + 'px';
}

function toolDown(p, e) {
  const t = S.tool;
  if (t === 'brush' || t === 'eraser') {
    const r = S.brush.size / 2;
    paintX.save();
    paintX.globalCompositeOperation = t === 'eraser' ? 'destination-out' : 'source-over';
    paintX.strokeStyle = paintX.fillStyle = S.brush.color;
    paintX.lineWidth = S.brush.size; paintX.lineCap = paintX.lineJoin = 'round';
    paintX.beginPath(); paintX.arc(p.x, p.y, r, 0, Math.PI * 2); paintX.fill();
    act = { type: 'stroke', last: p, bb: [p.x - r, p.y - r, p.x + r, p.y + r] };
  } else if (t === 'bucket') {
    act = { type: 'tap', p };
  } else if (t === 'picker') {
    act = { type: 'tap', p };
  } else if (t === 'rect' || t === 'ocr') {
    S.temp = { rect: [p.x, p.y, p.x, p.y] };
    act = { type: 'rect' };
  } else if (t === 'text') {
    const sb = selBox();
    if (sb && hitHandle(sb, p.x, p.y)) {
      const lp = toLocal(sb, p.x, p.y);
      act = { type: 'scale', b: sb, d0: Math.hypot(lp.x, lp.y) || 1, s0: sb.size, moved: false };
      return;
    }
    const b = hitBox(p.x, p.y);
    if (b) {
      if (S.sel !== b.id) { S.sel = b.id; renderPanel(); }
      act = { type: 'move', b, ox: p.x - b.x, oy: p.y - b.y, sx: p.x, sy: p.y, moved: false };
      redrawOver();
    } else {
      act = { type: 'textTap', p, sx: e.clientX, sy: e.clientY };
    }
  }
}
function toolMove(p, e) {
  if (!act) return;
  if (act.type === 'pan') { S.tx = act.tx + e.clientX - act.sx; S.ty = act.ty + e.clientY - act.sy; applyView(); return; }
  if (act.type === 'stroke') {
    paintX.beginPath(); paintX.moveTo(act.last.x, act.last.y); paintX.lineTo(p.x, p.y); paintX.stroke();
    const r = S.brush.size / 2, bb = act.bb;
    bb[0] = Math.min(bb[0], p.x - r); bb[1] = Math.min(bb[1], p.y - r); bb[2] = Math.max(bb[2], p.x + r); bb[3] = Math.max(bb[3], p.y + r);
    act.last = p; return;
  }
  if (act.type === 'rect') { S.temp.rect[2] = p.x; S.temp.rect[3] = p.y; redrawOver(); return; }
  if (act.type === 'move') {
    if (!act.moved && Math.hypot(p.x - act.sx, p.y - act.sy) * S.zoom < 3) return;
    if (!act.moved) { snapBoxes(); act.moved = true; }
    act.b.x = p.x - act.ox; act.b.y = p.y - act.oy; redrawOver(); return;
  }
  if (act.type === 'scale') {
    if (!act.moved) { snapBoxes(); act.moved = true; }
    const lp = toLocal(act.b, p.x, p.y);
    act.b.size = Math.round(clamp(act.s0 * Math.hypot(lp.x, lp.y) / act.d0, 6, 800));
    syncSizeInput(); redrawOver(); return;
  }
  if (act.type === 'textTap') {
    if (Math.hypot(e.clientX - act.sx, e.clientY - act.sy) > 8) act = { type: 'pan', sx: e.clientX, sy: e.clientY, tx: S.tx, ty: S.ty };
  }
}
function toolUp(p, e) {
  if (!act) return;
  const t = act.type;
  if (t === 'stroke') { paintX.restore(); commitPaint(...act.bb); }
  else if (t === 'tap' && S.tool === 'bucket') {
    const tp = act.p;
    toast('지우는 중…', 800);
    setTimeout(() => bubbleFill(tp.x, tp.y), 10);
  }
  else if (t === 'tap' && S.tool === 'picker') {
    S.brush.color = sampleColor(p.x, p.y); saveSettings();
    toast('색을 찍었어요: ' + S.brush.color);
    setTool(S.prevTool && S.prevTool !== 'picker' ? S.prevTool : 'brush');
  }
  else if (t === 'rect') {
    const [x, y, w, h] = normRect(S.temp.rect);
    S.temp = null;
    if (w * S.zoom < 4 || h * S.zoom < 4) { redrawOver(); return; }
    if (S.tool === 'rect') {
      paintX.save(); paintX.globalCompositeOperation = 'source-over';
      paintX.fillStyle = S.brush.color; paintX.fillRect(x, y, w, h); paintX.restore();
      commitPaint(x, y, x + w, y + h);
    } else addNote([x, y, w, h]);
    redrawOver();
  }
  else if (t === 'move' || t === 'scale') { if (act.moved) { if (t === 'scale') rememberStyle(act.b); markDirty(); } }
  else if (t === 'textTap') {
    if (S.sel) { S.sel = null; renderPanel(); redrawOver(); }
    else newBox(act.p.x, act.p.y, '');
  }
}

/* ---------------- 글상자 ---------------- */
function newBox(x, y, text, extra = {}) {
  snapBoxes();
  const b = Object.assign({ id: uid(), x, y, text: text || '텍스트' }, defaultStyle(), extra);
  S.cur.boxes.push(b);
  S.sel = b.id;
  if (S.tool !== 'text') setTool('text', !!text); else renderPanel();
  if (S.tab !== 'tool' && !text) switchTab('tool');
  redrawOver(); markDirty();
  if (!text) setTimeout(() => { const ta = $('#boxText'); if (ta) { ta.focus(); ta.select(); } }, 30);
  return b;
}
function wrapToWidth(text, b, maxW) {
  measX.font = fontStr(b); measX.letterSpacing = (b.ls || 0) + 'px';
  const out = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (line && measX.measureText(test).width > maxW) { out.push(line); line = w; } else line = test;
    }
    out.push(line);
  }
  return out.join('\n');
}

/* ---------------- 원문·번역 메모 ---------------- */
function addNote(rect) {
  const n = (S.cur.notes.reduce((m, x) => Math.max(m, x.n), 0)) + 1;
  const note = { id: uid(), n, rect, src: '', tr: '' };
  S.cur.notes.push(note);
  S.activeNote = note.id;
  markDirty(); renderMemo(); redrawOver();
  if (rect && S.settings.autoOcr) runOcr(note);
  return note;
}
function renderMemo() {
  const el = $('#tabMemo');
  const notes = S.cur ? S.cur.notes : [];
  $('#memoCnt').textContent = notes.length;
  if (!S.cur) { el.innerHTML = '<div class="empty-memo">이미지를 먼저 불러오세요.</div>'; return; }
  let h = `<div class="memohead">
    <button class="btn small" data-m="add">+ 메모 추가</button>
    <button class="btn small" data-m="area">원문 영역 지정</button>
    <button class="btn small" data-m="txt">원문 TXT</button>
  </div>`;
  if (!notes.length) h += `<div class="empty-memo">왼쪽의 <b>원문</b> 도구로 말풍선을 드래그하면 영역이 메모로 등록되고 글자를 자동으로 읽어요.<br><br>인식이 안 되면 원문을 직접 적어도 돼요.</div>`;
  for (const n of notes) {
    h += `<div class="note${n.id === S.activeNote ? ' on' : ''}" data-id="${n.id}">
      <div class="nh"><span class="num">${n.n}</span><span class="sp"></span>
        ${n.rect ? `<button class="btn small" data-m="ocr">글자 인식</button>` : ''}
        <button class="btn small" data-m="box">글상자로</button>
        <button class="btn small danger" data-m="del">삭제</button></div>
      <label>원문</label><textarea data-f="src" rows="2">${esc(n.src)}</textarea>
      <label>번역</label><textarea data-f="tr" rows="2">${esc(n.tr)}</textarea>
    </div>`;
  }
  el.innerHTML = h;
}
$('#tabMemo').addEventListener('input', e => {
  const ta = e.target.closest('textarea[data-f]'); if (!ta) return;
  const n = S.cur.notes.find(x => x.id === ta.closest('.note').dataset.id); if (!n) return;
  n[ta.dataset.f] = ta.value; markDirty();
});
$('#tabMemo').addEventListener('click', e => {
  const card = e.target.closest('.note');
  if (card && S.activeNote !== card.dataset.id) {
    S.activeNote = card.dataset.id;
    $$('.note', $('#tabMemo')).forEach(c => c.classList.toggle('on', c === card));
    redrawOver();
  }
  const btn = e.target.closest('[data-m]'); if (!btn) return;
  const m = btn.dataset.m;
  const n = card && S.cur.notes.find(x => x.id === card.dataset.id);
  if (m === 'add') { addNote(null); setTimeout(() => { const t = $('#tabMemo .note:last-child textarea'); t && t.focus(); }, 20); }
  else if (m === 'area') setTool('ocr');
  else if (m === 'txt') exportTxt('src');
  else if (m === 'ocr' && n) runOcr(n);
  else if (m === 'del' && n) {
    if ((n.src || n.tr) && !confirm(`${n.n}번 메모를 지울까요?`)) return;
    S.cur.notes = S.cur.notes.filter(x => x !== n); markDirty(); renderMemo(); redrawOver();
  } else if (m === 'box' && n) noteToBox(n);
});
function noteToBox(n) {
  const text = (n.tr || '').trim() || (n.src || '').trim();
  if (!text) { toast('번역문을 먼저 적어 주세요'); return; }
  let x, y;
  if (n.rect) { x = n.rect[0] + n.rect[2] / 2; y = n.rect[1] + n.rect[3] / 2; }
  else { const r = stage.getBoundingClientRect(); x = (r.width / 2 - S.tx) / S.zoom; y = (r.height / 2 - S.ty) / S.zoom; }
  const st = defaultStyle();
  let t = text;
  if (n.rect && !st.vertical && !text.includes('\n')) t = wrapToWidth(text, st, Math.max(n.rect[2] * 0.82, st.size * 3));
  const b = newBox(x, y, t, { noteId: n.id });
  toast(`${n.n}번 번역을 글상자로 넣었어요`);
  return b;
}

/* ---------------- 글자 인식 (Tesseract.js) ---------------- */
let ocrWorker = null, ocrLang = null, ocrBusy = Promise.resolve();
async function getOcr(lang) {
  if (!window.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
  if (ocrWorker && ocrLang === lang) return ocrWorker;
  if (ocrWorker) { try { await ocrWorker.terminate(); } catch (e) {} ocrWorker = null; }
  toast('글자 인식 준비 중… (처음에는 언어 데이터를 내려받아요)', 60000);
  ocrWorker = await Tesseract.createWorker(lang, 1, {
    logger: m => { if (m.status && m.progress != null && /load|initializ/.test(m.status)) toast(`인식 준비 ${Math.round(m.progress * 100)}%`, 60000); },
  });
  await ocrWorker.setParameters({ tessedit_pageseg_mode: lang.endsWith('_vert') ? '5' : '6' });
  ocrLang = lang;
  return ocrWorker;
}
function cleanOcr(t, lang) {
  t = (t || '').trim();
  if (/^(jpn|chi)/.test(lang)) t = t.replace(/[ \t\u3000]+/g, '').replace(/\n+/g, '');
  else t = t.replace(/\s*\n\s*/g, ' ').replace(/\s{2,}/g, ' ');
  return t;
}
function runOcr(note) {
  ocrBusy = ocrBusy.then(() => doOcr(note)).catch(() => {});
  return ocrBusy;
}
/* 글자 인식 전처리: 말풍선 테두리·바깥 그림·스크린톤·후리가나를 지우고 글자만 남김 */
function prepOcr(rect, lang, debug) {
  let [x, y, w, h] = rect.map(Math.round);
  x = clamp(x, 0, imgC.width - 1); y = clamp(y, 0, imgC.height - 1);
  w = Math.min(w, imgC.width - x); h = Math.min(h, imgC.height - y);
  const N = w * h, src = imgX.getImageData(x, y, w, h).data;
  const g = new Uint8Array(N), hist = new Uint32Array(256);
  for (let i = 0; i < N; i++) { const k = i * 4; g[i] = (src[k] * 299 + src[k + 1] * 587 + src[k + 2] * 114) / 1000; hist[g[i]]++; }
  // 오츠 이진화
  let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sB = 0, wB = 0, best = 0, th = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue; const wF = N - wB; if (!wF) break;
    sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; th = t; }
  }
  const dark = new Uint8Array(N); let nd = 0;
  for (let i = 0; i < N; i++) if (g[i] <= th) { dark[i] = 1; nd++; }
  if (nd > N * 0.6) { for (let i = 0; i < N; i++) { dark[i] ^= 1; g[i] = 255 - g[i]; } nd = N - nd; } // 어두운 바탕의 흰 글씨

  const stack = new Int32Array(N);
  // 1) 가장 큰 밝은 덩어리(말풍선 안쪽)를 찾고, 그 안에 갇힌 부분만 글자로 봄
  const lab = new Int32Array(N); let L = 0, bestL = 0, bestA = 0;
  for (let i = 0; i < N; i++) {
    if (dark[i] || lab[i]) continue;
    L++; let a = 0, sp = 0; lab[i] = L; stack[sp++] = i;
    while (sp) {
      const p = stack[--sp]; a++; const px = p % w;
      if (px > 0 && !dark[p - 1] && !lab[p - 1]) { lab[p - 1] = L; stack[sp++] = p - 1; }
      if (px < w - 1 && !dark[p + 1] && !lab[p + 1]) { lab[p + 1] = L; stack[sp++] = p + 1; }
      if (p >= w && !dark[p - w] && !lab[p - w]) { lab[p - w] = L; stack[sp++] = p - w; }
      if (p < N - w && !dark[p + w] && !lab[p + w]) { lab[p + w] = L; stack[sp++] = p + w; }
    }
    if (a > bestA) { bestA = a; bestL = L; }
  }
  const out = new Uint8Array(N); // 1 = 말풍선 바깥(테두리에서 닿음)
  let sp = 0;
  const seed = p => { if (!out[p] && lab[p] !== bestL) { out[p] = 1; stack[sp++] = p; } };
  for (let i = 0; i < w; i++) { seed(i); seed(N - w + i); }
  for (let j = 0; j < h; j++) { seed(j * w); seed(j * w + w - 1); }
  while (sp) {
    const p = stack[--sp], px = p % w;
    if (px > 0) seed(p - 1); if (px < w - 1) seed(p + 1); if (p >= w) seed(p - w); if (p < N - w) seed(p + w);
  }
  let darkIn = 0;
  for (let i = 0; i < N; i++) if (dark[i] && !out[i] && lab[i] !== bestL) darkIn++;
  const useMask = bestL && darkIn > nd * 0.15 && darkIn > 20;
  const keep = new Uint8Array(N);
  for (let i = 0; i < N; i++) keep[i] = dark[i] && (!useMask || !out[i]) ? 1 : 0;

  // 2) 후리가나 지우기: 세로쓰기는 가로 방향, 가로쓰기는 세로 방향으로 잉크를 투영해서
  //    본문 줄보다 훨씬 가는 줄이 본문 줄 바로 옆에 붙어 있으면 후리가나로 봄
  if (/^(jpn|chi)/.test(lang)) {
    const vert0 = lang.endsWith('_vert'), len = vert0 ? w : h;
    const prof = new Uint32Array(len);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (keep[j * w + i]) prof[vert0 ? i : j]++;
    const runs = []; let st = -1;
    for (let k = 0; k <= len; k++) {
      const on = k < len && prof[k] > 0;
      if (on && st < 0) st = k;
      if (!on && st >= 0) { runs.push({ a: st, b: k - 1, w: k - st }); st = -1; }
    }
    const maxW = Math.max(0, ...runs.map(q => q.w));
    const mains = runs.filter(q => q.w >= maxW * 0.6);
    const mainW = mains.length ? mains.map(q => q.w).sort((a, b) => a - b)[Math.floor(mains.length / 2)] : 0;
    for (const q of runs) {
      if (!mainW || q.w >= mainW * 0.6) continue;
      const near = mains.some(m => Math.min(Math.abs(q.a - m.b), Math.abs(m.a - q.b)) <= mainW * 0.35);
      if (!near) continue;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const k = vert0 ? i : j; if (k >= q.a && k <= q.b) keep[j * w + i] = 0; }
    }
  }

  // 3) 획을 글자 단위로 묶어 크기를 재고, 작은 점(노이즈)과 후리가나를 지움
  const r = Math.max(2, Math.round(Math.min(w, h) * 0.012));
  const dil = new Uint8Array(N);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    if (!keep[j * w + i]) continue;
    for (let dj = -r; dj <= r; dj++) { const yy = j + dj; if (yy < 0 || yy >= h) continue;
      for (let di = -r; di <= r; di++) { const xx = i + di; if (xx >= 0 && xx < w) dil[yy * w + xx] = 1; } }
  }
  const blab = new Int32Array(N), blobs = [];
  for (let i = 0; i < N; i++) {
    if (!dil[i] || blab[i]) continue;
    const b = { x0: w, y0: h, x1: 0, y1: 0, ink: 0 }; blobs.push(b); const id = blobs.length;
    sp = 0; blab[i] = id; stack[sp++] = i;
    while (sp) {
      const p = stack[--sp], px = p % w, py = (p / w) | 0;
      if (px < b.x0) b.x0 = px; if (px > b.x1) b.x1 = px; if (py < b.y0) b.y0 = py; if (py > b.y1) b.y1 = py;
      if (keep[p]) b.ink++;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = px + dx, ny = py + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx; if (dil[q] && !blab[q]) { blab[q] = id; stack[sp++] = q; }
      }
    }
  }
  for (const b of blobs) b.s = Math.max(b.x1 - b.x0, b.y1 - b.y0) - 2 * r + 1;
  const sizes = blobs.filter(b => b.ink > 8).map(b => b.s).sort((a, b) => a - b);
  const main = sizes.length ? sizes[Math.floor(sizes.length * 0.75)] : Math.min(w, h) / 4;
  const drop = new Uint8Array(blobs.length + 1);
  blobs.forEach((b, k) => {
    if (b.ink < 4) { drop[k + 1] = 1; return; }
  });

  // 4) 글자만 남긴 그림을 글자 높이 약 50px이 되도록 키워서 넘김
  const id = new ImageData(w, h), d = id.data;
  for (let i = 0; i < N; i++) {
    const on = dil[i] && !drop[blab[i]] && g[i] < 235 && (keep[i] || (dark[i] ? false : (useMask ? !out[i] : true)));
    const v = on ? g[i] : 255;
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255;
  }
  const tmp = document.createElement('canvas'); tmp.width = w; tmp.height = h; tmp.getContext('2d').putImageData(id, 0, 0);
  const sc = clamp(50 / Math.max(main, 1), 1, 4), pad = 24;
  const c = document.createElement('canvas');
  c.width = Math.round(w * sc) + pad * 2; c.height = Math.round(h * sc) + pad * 2;
  const cx = c.getContext('2d');
  cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(tmp, pad, pad, w * sc, h * sc);
  return c;
}
async function doOcr(note) {
  if (!note.rect || !S.cur || !S.cur.notes.includes(note)) return;
  if (!navigator.onLine && !ocrWorker) { toast('글자 인식은 처음 한 번 인터넷 연결이 필요해요'); return; }
  const lang = S.settings.ocrLang;
  try {
    const w = await getOcr(lang);
    const c = prepOcr(note.rect, lang);
    toast(`${note.n}번 글자 읽는 중…`, 60000);
    const { data } = await w.recognize(c);
    note.src = cleanOcr(data.text, lang);
    markDirty();
    if (S.cur.notes.includes(note)) {
      const ta = $(`#tabMemo .note[data-id="${note.id}"] textarea[data-f="src"]`);
      if (ta) ta.value = note.src; else renderMemo();
    }
    toast(note.src ? `${note.n}번 원문을 읽었어요` : `${note.n}번에서 글자를 찾지 못했어요`);
  } catch (e) {
    console.error(e);
    ocrWorker = null; ocrLang = null;
    toast('글자 인식에 실패했어요. 인터넷 연결을 확인하거나 원문을 직접 적어 주세요', 3500);
  }
}

/* ---------------- 도구 패널 ---------------- */
function setTool(t, keepTab) {
  if (S.tool !== t) S.prevTool = S.tool;
  S.tool = t;
  $$('#tools button').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  stage.style.cursor = t === 'hand' ? 'grab' : t === 'text' ? 'default' : 'crosshair';
  if (S.tab !== 'tool' && t !== 'ocr' && !keepTab) switchTab('tool');
  renderPanel(); redrawOver();
}
$('#tools').addEventListener('click', e => { const b = e.target.closest('[data-tool]'); if (b) setTool(b.dataset.tool); });

function switchTab(tab) {
  S.tab = tab;
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  $('#tabTool').hidden = tab !== 'tool'; $('#tabMemo').hidden = tab !== 'memo';
  redrawOver();
}
$('.tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) switchTab(b.dataset.tab); });

const rng = (label, key, v, min, max, step = 1, src = 'b') =>
  `<div class="row"><label>${label}</label><input type="range" data-${src}="${key}" min="${min}" max="${max}" step="${step}" value="${v}"><output>${v}</output></div>`;
const swatches = (key, src) => ['#000000', '#ffffff', '#111111', '#e53935', '#1e88e5']
  .map(c => `<span class="sw" style="background:${c}" data-sw="${src}:${key}:${c}"></span>`).join('');

function fontOptions(cur) {
  const all = [...FONTS, ...S.userFonts.map(f => [f, f + ' (추가)'])];
  if (!all.some(f => f[0] === cur)) all.push([cur, cur]);
  return all.map(([f, n]) => `<option value="${esc(f)}"${f === cur ? ' selected' : ''}>${esc(n)}</option>`).join('');
}

function renderPanel() {
  const el = $('#tabTool');
  if (!S.cur) { el.innerHTML = `<h3>시작하기</h3><p class="hint">위쪽 <b>열기</b>로 이미지를 불러오면 도구를 쓸 수 있어요.</p>`; return; }
  const t = S.tool;
  let h = `<h3>${TOOL_NAMES[t]}</h3>`;
  if (t === 'hand') {
    h += `<p class="hint">드래그해서 화면을 옮겨요. 어느 도구에서든 두 손가락으로 확대·이동할 수 있고, 마우스는 Ctrl+휠로 확대해요.</p>`;
  } else if (t === 'bucket') {
    h += `<p class="hint">말풍선 안의 빈 곳을 한 번 누르면 말풍선 안 글자까지 한꺼번에 지워요. 덜 지워지면 오차를 올리고, 바깥까지 번지면 내려 보세요.</p>`;
    h += rng('허용 오차', 'tol', S.fill.tol, 0, 160, 1, 'f');
    h += rng('넓히기', 'grow', S.fill.grow, 0, 8, 1, 'f');
    h += `<label class="chk"><input type="checkbox" data-f="sampled"${S.fill.sampled ? ' checked' : ''}>누른 곳의 색으로 칠하기</label>`;
    if (!S.fill.sampled) h += colorRow();
  } else if (t === 'brush' || t === 'eraser') {
    if (t === 'eraser') h += `<p class="hint">칠한 부분을 지워서 원본 그림을 되살려요.</p>`;
    else h += `<p class="hint">말풍선 밖 글자나 효과음 자리를 직접 칠해요. 배경색은 <b>색찍기</b>로 가져오면 편해요.</p>`;
    h += rng('굵기', 'size', S.brush.size, 2, 300, 1, 'k');
    if (t === 'brush') h += colorRow();
  } else if (t === 'rect') {
    h += `<p class="hint">드래그한 사각형을 아래 색으로 채워요. 네모난 나레이션 칸 지우기에 좋아요.</p>` + colorRow();
  } else if (t === 'picker') {
    h += `<p class="hint">그림에서 색을 한 번 누르면 붓 색으로 가져오고 이전 도구로 돌아가요.</p>` + colorRow();
  } else if (t === 'ocr') {
    h += `<p class="hint">말풍선을 드래그하면 원문 영역이 메모로 등록돼요. 메모는 <b>원문·번역</b> 탭에서 고치고 번역을 적을 수 있어요.</p>`;
    h += `<div class="row"><label>원문 언어</label><select data-st="ocrLang">${OCR_LANGS.map(([v, n]) => `<option value="${v}"${v === S.settings.ocrLang ? ' selected' : ''}>${n}</option>`).join('')}</select></div>`;
    h += `<label class="chk"><input type="checkbox" data-st="autoOcr"${S.settings.autoOcr ? ' checked' : ''}>영역을 지정하면 바로 글자 인식</label>`;
    h += `<p class="hint">글자 인식은 언어마다 처음 한 번 인터넷으로 데이터를 내려받아요. 만화 글씨는 틀리게 읽히는 경우가 많으니 꼭 확인해 주세요.</p>`;
    h += `<div class="btnrow"><button class="btn" data-a="memo">원문·번역 탭 열기</button></div>`;
  } else if (t === 'text') {
    const b = selBox();
    if (!b) {
      h += `<p class="hint">빈 곳을 누르면 글상자가 생겨요. 글상자를 끌어 옮기고, 오른쪽 아래 동그라미를 끌면 크기가 바뀌어요. 원문·번역 탭에서 <b>글상자로</b>를 누르면 번역문이 그 말풍선 자리에 들어가요.</p>`;
    } else {
      h += `<textarea id="boxText" data-b="text" placeholder="번역문 (엔터로 줄바꿈)">${esc(b.text)}</textarea>`;
      h += `<h4>글꼴</h4><div class="row"><select data-b="font">${fontOptions(b.font)}</select></div>
        <div class="btnrow" style="margin:-2px 0 12px"><button class="btn small" data-a="addfont">글꼴 파일 추가</button></div>`;
      h += `<div class="row"><label>크기</label><input type="range" data-b="size" id="sizeIn" min="6" max="300" value="${b.size}"><output id="sizeOut">${b.size}</output></div>`;
      h += `<div class="row"><label>모양</label><div class="seg">
        <button data-set="bold:${!b.bold}" class="${b.bold ? 'on' : ''}"><b>굵게</b></button>
        <button data-set="vertical:${!b.vertical}" class="${b.vertical ? 'on' : ''}">세로쓰기</button></div></div>`;
      const al = b.vertical ? ['위', '가운데', '아래'] : ['왼쪽', '가운데', '오른쪽'];
      h += `<div class="row"><label>정렬</label><div class="seg">${['left', 'center', 'right'].map((a, i) => `<button data-set="align:${a}" class="${b.align === a ? 'on' : ''}">${al[i]}</button>`).join('')}</div></div>`;
      h += `<div class="row"><label>글자색</label><input type="color" data-b="color" value="${b.color}">${swatches('color', 'b')}</div>`;
      h += `<h4>테두리</h4>`;
      h += `<div class="row"><label>색</label><input type="color" data-b="stroke" value="${b.stroke}">${swatches('stroke', 'b')}</div>`;
      h += rng('두께', 'strokeW', b.strokeW, 0, 30, 0.5);
      h += `<h4>간격·회전</h4>`;
      h += rng('줄 간격', 'lh', b.lh, 0.7, 2.5, 0.05);
      h += rng('자간', 'ls', b.ls, -20, 40, 0.5);
      h += rng('회전', 'rot', b.rot, -45, 45, 1);
      h += `<div class="btnrow"><button class="btn" data-a="dup">복제</button><button class="btn" data-a="front">맨 앞으로</button><button class="btn danger" data-a="delbox">삭제</button></div>`;
    }
  }
  h += `<h4>공통 설정</h4><label class="chk"><input type="checkbox" data-st="penOnly"${S.settings.penOnly ? ' checked' : ''}>펜으로만 그리기 (손가락은 화면 이동)</label>`;
  el.innerHTML = h;
}
function colorRow() {
  return `<div class="row"><label>색</label><input type="color" data-k="color" value="${S.brush.color}">${swatches('color', 'k')}
    <button class="btn small" data-a="pick">색찍기</button></div>`;
}
function syncSizeInput() {
  const b = selBox(), i = $('#sizeIn'), o = $('#sizeOut');
  if (b && i) { i.value = b.size; o.textContent = b.size; }
}

const tabTool = $('#tabTool');
tabTool.addEventListener('input', e => {
  const inp = e.target;
  const val = inp.type === 'checkbox' ? inp.checked : (inp.type === 'range' || inp.type === 'number') ? +inp.value : inp.value;
  const out = inp.nextElementSibling; if (out && out.tagName === 'OUTPUT') out.textContent = val;
  if (inp.dataset.b) editBox(inp.dataset.b, b => { b[inp.dataset.b] = val; });
  else if (inp.dataset.k) { S.brush[inp.dataset.k] = val; saveSettings(); }
  else if (inp.dataset.f) { S.fill[inp.dataset.f] = val; saveSettings(); if (inp.dataset.f === 'sampled') renderPanel(); }
  else if (inp.dataset.st) {
    S.settings[inp.dataset.st] = val; saveSettings();
  }
});
tabTool.addEventListener('click', e => {
  const sw = e.target.closest('[data-sw]');
  if (sw) {
    const [src, key, c] = sw.dataset.sw.split(':');
    if (src === 'b') editBox(key, b => { b[key] = c; });
    else { S.brush[key] = c; saveSettings(); }
    renderPanel(); return;
  }
  const st = e.target.closest('[data-set]');
  if (st) {
    const [k, v] = st.dataset.set.split(':');
    editBox(k + '!', b => { b[k] = v === 'true' ? true : v === 'false' ? false : v; });
    renderPanel(); return;
  }
  const a = e.target.closest('[data-a]'); if (!a) return;
  const b = selBox();
  switch (a.dataset.a) {
    case 'pick': setTool('picker'); break;
    case 'memo': switchTab('memo'); break;
    case 'addfont': $('#fontIn').click(); break;
    case 'dup': if (b) { snapBoxes(); const c = Object.assign({}, b, { id: uid(), x: b.x + b.size, y: b.y + b.size }); delete c.noteId; S.cur.boxes.push(c); S.sel = c.id; renderPanel(); redrawOver(); markDirty(); } break;
    case 'front': if (b) { snapBoxes(); S.cur.boxes = S.cur.boxes.filter(x => x !== b).concat(b); redrawOver(); markDirty(); } break;
    case 'delbox': deleteSel(); break;
  }
});
function deleteSel() {
  const b = selBox(); if (!b) return;
  snapBoxes(); S.cur.boxes = S.cur.boxes.filter(x => x !== b); S.sel = null;
  renderPanel(); redrawOver(); markDirty();
}

/* ---------------- 글꼴 파일 추가 ---------------- */
async function registerFont(family, data) {
  const ff = new FontFace(family, data);
  await ff.load(); document.fonts.add(ff);
  if (!S.userFonts.includes(family)) S.userFonts.push(family);
}
$('#fontIn').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const family = stem(f.name).replace(/["\\]/g, '');
  try {
    const data = await f.arrayBuffer();
    await registerFont(family, data);
    await DB.put('fonts', { family, data });
    const b = selBox(); if (b) editBox('font', x => { x.font = family; });
    renderPanel(); toast(`'${family}' 글꼴을 추가했어요`);
  } catch (err) { console.error(err); toast('이 글꼴 파일은 쓸 수 없어요'); }
});

/* ---------------- 내보내기 ---------------- */
async function renderPage(m) {
  const c = document.createElement('canvas'); c.width = m.w; c.height = m.h;
  const x = c.getContext('2d');
  if (S.cur && m.id === S.cur.id) { x.drawImage(imgC, 0, 0); x.drawImage(paintC, 0, 0); }
  else {
    const ib = await DB.get('blobs', m.id + ':img');
    const bm = await createImageBitmap(ib); x.drawImage(bm, 0, 0); bm.close && bm.close();
    const pb = await DB.get('blobs', m.id + ':paint');
    if (pb) { const pm = await createImageBitmap(pb); x.drawImage(pm, 0, 0); pm.close && pm.close(); }
  }
  await Promise.all(m.boxes.map(b => GENERIC.has(b.font) ? 0 : document.fonts.load(fontStr(b), b.text || '가').catch(() => {})));
  for (const b of m.boxes) drawBox(x, b);
  return c;
}
async function exportPng() {
  if (!S.cur) return;
  await flushSave();
  toast('PNG 만드는 중…', 30000);
  const c = await renderPage(S.cur);
  download(await canvasBlob(c), stem(S.cur.name) + '_역식.png');
  toast('PNG를 저장했어요');
}
const folderName = () => { const f = S.folders.find(x => x.id === fview()); return f ? f.name : ''; };
async function exportZip() {
  const list = vis(); if (!list.length) return;
  await flushSave();
  const files = [];
  for (let i = 0; i < list.length; i++) {
    toast(`PNG 묶는 중… ${i + 1} / ${list.length}`, 60000);
    const c = await renderPage(list[i]);
    const blob = await canvasBlob(c);
    files.push({ name: stem(list[i].name) + '_역식.png', data: new Uint8Array(await blob.arrayBuffer()) });
  }
  download(makeZip(files), '역식_' + (folderName() ? folderName() + '_' : '') + new Date().toISOString().slice(0, 10) + '.zip');
  toast(`${files.length}장을 ZIP으로 저장했어요`);
}
function exportTxt(kind) {
  const lines = [];
  vis().forEach((p, i) => {
    const notes = p.notes.filter(n => (kind === 'tr' ? n.tr : kind === 'src' ? n.src : n.src || n.tr));
    if (!notes.length) return;
    lines.push(`■ ${i + 1}쪽 (${p.name})`);
    for (const n of notes) {
      if (kind === 'both') { lines.push(`${n.n}. 원문: ${n.src || ''}`); lines.push(`   번역: ${n.tr || ''}`); }
      else lines.push(`${n.n}. ${kind === 'src' ? n.src : n.tr}`);
    }
    lines.push('');
  });
  if (!lines.length) { toast(kind === 'tr' ? '적힌 번역문이 없어요' : '적힌 원문이 없어요'); return; }
  const name = { src: '원문', tr: '번역', both: '원문_번역' }[kind];
  download(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/plain;charset=utf-8' }), `역식_${folderName() ? folderName() + '_' : ''}${name}.txt`);
  toast(`${name} TXT를 저장했어요`);
}

/* 번역 노트에서 만든 번역 TXT를 메모에 채우기 */
function parseTrTxt(text) {
  text = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const blocks = []; let cur = { page: null, pageName: '', items: [] }; blocks.push(cur); let last = null;
  for (const raw of text.split('\n')) {
    const l = raw.replace(/\s+$/, '');
    const h = l.match(/^■\s*(\d+)\s*쪽\s*(?:\((.*)\))?/);
    if (h) { cur = { page: +h[1], pageName: h[2] || '', items: [] }; blocks.push(cur); last = null; continue; }
    const both = l.match(/^\s*(\d+)\.\s*원문:\s?(.*)$/);
    if (both) { last = { n: +both[1], src: both[2], tr: '' }; cur.items.push(last); continue; }
    const t = l.match(/^\s*번역:\s?(.*)$/);
    if (t && last) { last.tr = t[1]; continue; }
    const m = l.match(/^\s*(\d+)\.\s?(.*)$/);
    if (m) { last = { n: +m[1], tr: m[2] }; cur.items.push(last); }
  }
  return blocks.filter(b => b.items.length);
}
$('#trIn').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f || !S.cur) return;
  await flushSave();
  const blocks = parseTrTxt(await f.text());
  if (!blocks.length) { toast('"1. 번역문" 형식의 줄을 찾지 못했어요'); return; }
  let filled = 0, made = 0, skipped = 0; const touched = new Set();
  for (const b of blocks) {
    const p = (b.pageName && (vis().find(x => x.name === b.pageName) || S.pages.find(x => x.name === b.pageName))) || (b.page != null ? vis()[b.page - 1] : S.cur);
    if (!p) { skipped += b.items.filter(i => (i.tr || '').trim()).length; continue; }
    for (const it of b.items) {
      if (!(it.tr || '').trim()) continue;
      let n = p.notes.find(x => x.n === it.n);
      if (!n) { n = { id: uid(), n: it.n, rect: null, src: it.src || '', tr: '' }; p.notes.push(n); p.notes.sort((a, c) => a.n - c.n); made++; }
      n.tr = it.tr; filled++; touched.add(p);
    }
  }
  for (const p of touched) { if (p === S.cur) markDirty(); else await DB.put('pages', p); }
  renderMemo(); switchTab('memo');
  toast(`번역 ${filled}줄을 채웠어요` + (made ? ` (새 메모 ${made}개)` : '') + (skipped ? ` · 맞는 페이지가 없어 ${skipped}줄은 건너뜀` : ''), 3500);
});

/* ZIP (무압축) */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(d) { let c = 0xffffffff; for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function makeZip(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  const now = new Date();
  const dtime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const ddate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const used = new Set();
  for (const f of files) {
    let nm = f.name, k = 2;
    while (used.has(nm)) nm = f.name.replace(/(\.png)$/, `_${k++}$1`);
    used.add(nm);
    const name = enc.encode(nm), crc = crc32(f.data), size = f.data.length;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dtime, true); lh.setUint16(12, ddate, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(lh.buffer, name, f.data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true); ch.setUint16(12, dtime, true); ch.setUint16(14, ddate, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, name.length, true);
    ch.setUint16(30, 0, true); ch.setUint16(32, 0, true); ch.setUint16(34, 0, true); ch.setUint16(36, 0, true);
    ch.setUint32(38, 0, true); ch.setUint32(42, off, true);
    central.push(ch.buffer, name);
    off += 30 + name.length + size;
  }
  const csize = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, csize, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

/* ---------------- 메뉴·단축키 ---------------- */
const menu = $('#menu');
$('#menuBtn').addEventListener('click', e => { e.stopPropagation(); menu.hidden = !menu.hidden; });
document.addEventListener('pointerdown', e => { if (!menu.hidden && !menu.contains(e.target) && !e.target.closest('#menuBtn')) menu.hidden = true; });
menu.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  menu.hidden = true;
  const a = b.dataset.act;
  if (!S.cur && a !== 'reset' && !(a === 'page-pick' && S.pages.length)) { toast('이미지를 먼저 불러오세요'); return; }
  ({ png: exportPng, zip: exportZip, 'txt-src': () => exportTxt('src'), 'txt-tr': () => exportTxt('tr'), 'txt-both': () => exportTxt('both'),
     'txt-import': () => $('#trIn').click(),
     'page-prev': () => movePage(-1), 'page-next': () => movePage(1), 'page-del': deletePage, 'page-pick': () => setPicking(true), reset: resetAll })[a]();
});
$('#undoBtn').addEventListener('click', undo);
$('#redoBtn').addEventListener('click', redo);
$('#fitBtn').addEventListener('click', fitView);
for (const id of ['#fileIn', '#fileIn2', '#fileIn3']) $(id).addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });

document.addEventListener('keydown', e => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); redo(); return; }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && selBox()) { e.preventDefault(); deleteSel(); return; }
  const map = { h: 'hand', t: 'text', f: 'bucket', b: 'brush', r: 'rect', e: 'eraser', i: 'picker', o: 'ocr' };
  if (map[e.key]) setTool(map[e.key]);
  if (e.key === 'PageDown' || e.key === 'PageUp') {
    const l = vis(), i = l.indexOf(S.cur) + (e.key === 'PageDown' ? 1 : -1);
    if (l[i]) openPage(l[i].id);
  }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
window.addEventListener('pagehide', flushSave);
window.addEventListener('resize', () => { if (S.cur) applyView(); });

/* ---------------- 시작 ---------------- */
(async function init() {
  try {
    await DB.open();
    const meta = await DB.get('meta', 'settings');
    if (meta) {
      Object.assign(S.settings, meta.settings || {});
      Object.assign(S.brush, meta.brush || {});
      Object.assign(S.fill, meta.fill || {});
      S.style = meta.style || null;
    }
    for (const f of await DB.all('fonts')) { try { await registerFont(f.family, f.data); } catch (e) {} }
    S.pages = (await DB.all('pages')).sort((a, b) => a.order - b.order);
    S.folders = (await DB.get('meta', 'folders')) || [];
    renderFolderSel();
    setTool('text');
    renderThumbs(); renderMemo(); updUndo();
    const l = vis();
    if (l.length) {
      const last = l.find(p => p.id === S.settings.lastPage) || l[0];
      await openPage(last.id);
    } else showEmpty();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) {
    console.error(e); toast('시작 중 문제가 생겼어요: ' + e.message, 5000);
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch(() => {});
    // 새 버전이 설치되면 한 번 새로고침해서 바로 반영
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', async () => {
      if (!had || reloaded) return;
      reloaded = true; await flushSave(); location.reload();
    });
  }
})();
