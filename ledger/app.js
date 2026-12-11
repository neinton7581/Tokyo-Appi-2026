window.APP_VERSION="v202612110645";
/* 東京＋安比高原 2026 行程＋記帳 PWA（無建置、單檔） */
(() => {
'use strict';
const CFG = window.APP_CONFIG || {};
const LS_PREFIX = 'tk26_';
// 只記帳版（ledger/index.html 會設 APP_MODE）：同一本帳，但密碼不同、只解得開日期，看不到行程。
// 完整版密碼解開的資料裡附了記帳版密碼（ledgerKey），所以拿到完整版密碼的人兩邊都能開。
const LEDGER_ONLY = window.APP_MODE === 'ledger';
const PASS_KEY = LEDGER_ONLY ? 'pass_ledger' : 'pass';
// iPhone：整個 app 不讓畫面放大（點兩下、雙指都不行），版面才不會跑掉。
// 新版 iOS 不理 CSS 的 touch-action 和 viewport 的 user-scalable，所以用觸控事件擋：
// 雙指：擋掉 gesture 事件和多指移動；點兩下：擋掉第二下的放大，並照常送出那一下點擊。
['gesturestart', 'gesturechange', 'gestureend'].forEach(n => document.addEventListener(n, e => e.preventDefault(), { passive: false }));
document.addEventListener('touchmove', e => { if (e.touches.length > 1 || (e.scale && e.scale !== 1)) e.preventDefault(); }, { passive: false });
// iPhone 的 Safari「頁面縮放」不是 100%（例如 85%）時，主畫面 app 也會整個縮小，
// 但狀態列的留白沒跟著換算，標題就被擠進動態島底下的霧面。偵測到就把整頁放大回 100%。
function fixPageZoom() {
  const vv = window.visualViewport; if (!vv || !/iPhone/.test(navigator.userAgent)) return;
  // 雙指放大已經被擋掉，所以畫面比例小於 1 只會是「頁面縮放」造成的；用 CSS zoom 抵銷回 100%
  document.documentElement.style.zoom = vv.scale < 0.98 ? (1 / vv.scale).toFixed(3) : '';
}
fixPageZoom(); window.addEventListener('resize', fixPageZoom); window.visualViewport && visualViewport.addEventListener('resize', fixPageZoom);
(() => {
  let lastEnd = 0, sx = 0, sy = 0, moved = false;
  document.addEventListener('touchstart', e => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; moved = e.touches.length > 1; }, { passive: true });
  document.addEventListener('touchmove', e => { const t = e.touches[0]; if (Math.abs(t.clientX - sx) > 10 || Math.abs(t.clientY - sy) > 10) moved = true; }, { passive: true });
  document.addEventListener('touchend', e => {
    if (moved || e.touches.length) return;
    const now = Date.now(), t = e.target;
    if (now - lastEnd < 350 && t instanceof Element && !t.closest('input,textarea,select,[contenteditable="true"]')) {
      e.preventDefault();
      t.click();
    }
    lastEnd = now;
  }, { passive: false });
})();
const ls = {
  get(k, d) { try { const v = localStorage.getItem(LS_PREFIX + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(LS_PREFIX + k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(LS_PREFIX + k); } catch {} }
};
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = n => Math.round(n || 0).toLocaleString('en-US');
function toast(msg, ms = 2200) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => t.hidden = true, ms); }

/* ── 日本時間 ── */
function jstNow() { const d = new Date(Date.now() + 9 * 3600e3); return { date: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() }; }
const toMin = t => { if (!t) return null; const [h, m] = t.split(':').map(Number); return h * 60 + m; };

/* ── 解密行程資料 ── */
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const b64d = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function tripIdFor(pass) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('trip:' + pass))).slice(0, 32); }
async function decryptTrip(pass, E = window.TRIP_ENC) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64d(E.salt), iterations: E.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(E.iv) }, key, b64d(E.data));
  return JSON.parse(new TextDecoder().decode(pt));
}
// 讀另一個版本的加密檔（完整版 ↔ 記帳版），用來認出使用者輸入的是哪一組密碼
async function otherEnc() {
  const t = await (await fetch(LEDGER_ONLY ? '../trip.enc.js' : 'ledger/trip.enc.js', { cache: 'no-store' })).text();
  return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
}

let TRIP = null, TRIP_ID = 'preview';
const CATS = ['吃吃喝喝', '交通', '伴手禮', '送自己的', '住宿', '滑雪', '門票'];
const PAYS = [['現金', '💴'], ['信用卡', '💳'], ['Suica', '🍉'], ['PayPay', '📱'], ['其他', '💫']];

/* ── 資料層：本機優先，有 Firebase 就同步 ──
   防窺：每筆記帳有「參與的人」(uids)，Firestore 規則只讓這些人讀得到，
   所以沒被勾到的人手機上根本收不到這筆資料（不是只是畫面上藏起來）。 */
const FB_ON = !!CFG.firebase;
const Store = {
  key: 'ledger',
  items: new Map(),
  meta: Object.assign({ members: ['念滕', '朋友'], rate: 0.21 }, ls.get('meta', {})),
  people: [],            // 雲端模式：已加入的人 [{uid, name}]
  self: null,            // 雲端模式：自己 {uid, name}
  pendingDel: new Set(),
  remote: null, status: FB_ON ? 'connecting' : 'local',
  subs: new Set(),
  load(key) { this.key = key; this.items = new Map(Object.entries(ls.get(key, {}))); this.pendingDel = new Set(ls.get(key + '_del', [])); },
  on(f) { this.subs.add(f); },
  emit() { ls.set(this.key, Object.fromEntries(this.items)); ls.set('meta', this.meta); ls.set(this.key + '_del', [...this.pendingDel]); this.subs.forEach(f => f()); },
  list() { return [...this.items.values()].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.ts || 0) - (a.ts || 0)); },
  members() { return FB_ON ? this.people.map(p => p.name) : this.meta.members; },
  uidOf(name) { const p = this.people.find(x => x.name === name); return p ? p.uid : null; },
  async put(e) {
    e.ts = e.ts || Date.now(); e.updated = Date.now();
    const prev = this.items.get(e.id);
    if (this.remote) { e._local = false; this.items.set(e.id, e); this.emit(); try { await this.remote.put(e); } catch (err) { console.warn(err);
      // 雲端規則擋下（不是付錢的人）：改回原本的樣子，不要留在手機上一直重送
      if (err && err.code === 'permission-denied') { if (prev) this.items.set(e.id, prev); else this.items.delete(e.id); this.emit(); toast(prev ? '只有付錢的人能修改這筆' : '這筆存不進去，請重新打開 App 再試'); return; }
      e._local = true; this.emit(); toast('這筆先存在手機，等一下會再同步'); } }
    else { e._local = true; this.items.set(e.id, e); this.emit(); }
  },
  async del(id) {
    const prev = this.items.get(id);
    this.items.delete(id);
    if (this.remote) { try { await this.remote.del(id); } catch (err) {
      if (err && err.code === 'permission-denied') { if (prev) this.items.set(id, prev); this.emit(); toast('只有付錢的人能刪除這筆'); return; }
      this.pendingDel.add(id); } } else if (FB_ON) this.pendingDel.add(id);
    this.emit();
  },
  async setMeta(patch) { Object.assign(this.meta, patch); this.emit(); }
};
Store.load('ledger');
if (ls.get('fx', null)) Store.meta.rate = ls.get('fx').rate;
if (!FB_ON) Store.pendingDel.clear();
// 舊格式（split）轉成參與的人（parts）
const partsOf = e => Array.isArray(e.parts) && e.parts.length ? e.parts
  : e.split === 'self' ? [e.payer] : e.split?.startsWith('for:') ? [e.split.slice(4)] : Store.members();

const FBV = '12.19.0';
const FB = { app: null, A: null, F: null, auth: null, db: null, ready: null };
const fbUrl = n => new URL(`fb/firebase-${n}.js`, location.href).href;
const emailFor = async name => `m${hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name.trim()))).slice(0, 16)}.${TRIP_ID.slice(0, 10)}@example.com`;

async function connectFirebase() {
  if (!FB_ON) return;
  FB.ready = (async () => {
    const [{ initializeApp }, A, F] = await Promise.all([import(fbUrl('app')), import(fbUrl('auth')), import(fbUrl('firestore'))]);
    FB.A = A; FB.F = F;
    FB.app = initializeApp(CFG.firebase);
    FB.auth = A.getAuth(FB.app);
    try { FB.db = F.initializeFirestore(FB.app, { localCache: F.persistentLocalCache() }); } catch { FB.db = F.getFirestore(FB.app); }
  })();
  try { await FB.ready; } catch (err) { console.warn('firebase load', err); Store.status = 'error'; Store.emit(); return; }
  let unsub = [];
  FB.A.onAuthStateChanged(FB.auth, async user => {
    unsub.forEach(u => u()); unsub = []; Store.remote = null;
    if (!user || !user.email || !user.email.endsWith(`.${TRIP_ID.slice(0, 10)}@example.com`)) {
      if (user) await FB.A.signOut(FB.auth);
      Store.self = null; Store.people = []; Store.status = 'signedout'; Store.load('ledger_none'); Store.emit(); return;
    }
    const F = FB.F, uid = user.uid;
    const tripRef = F.doc(FB.db, 'trips', TRIP_ID);
    const meRef = F.doc(tripRef, 'members', uid);
    Store.load('ledger_' + uid);
    Store.self = { uid, name: ls.get('name_' + uid, '') || FB.pendingName || user.displayName || '' };
    try {
      const snap = await F.getDoc(meRef).catch(() => null);
      if ((!snap || !snap.exists()) && Store.self.name) await F.setDoc(meRef, { name: Store.self.name, ts: Date.now() });
      else { Store.self.name = snap.data().name; ls.set('name_' + uid, Store.self.name); }
    } catch (err) { console.warn('member', err); }
    const col = F.collection(tripRef, 'expenses');
    // 舊版存在手機、還沒同步的帳沒有 payerUid：補上付款人的 uid（找不到就照舊，規則會用名字對）
    const clean = e => { const o = { ...e }; delete o._local; if (!o.payerUid) { const pu = Store.uidOf(o.payer); if (pu) o.payerUid = pu; else delete o.payerUid; } return o; };
    Store.remote = {
      put: e => F.setDoc(F.doc(col, e.id), clean(e)),
      del: id => F.deleteDoc(F.doc(col, id))
    };
    unsub.push(F.onSnapshot(F.collection(tripRef, 'members'), s => {
      Store.people = s.docs.map(d => ({ uid: d.id, name: d.data().name || '' })).filter(p => p.name).sort((a, b) => (a.name > b.name ? 1 : -1));
      const mine = Store.people.find(p => p.uid === uid); if (mine) Store.self.name = mine.name;
      Store.emit();
    }, err => console.warn('members', err)));
    let first = true;
    const q = F.query(col, F.where('uids', 'array-contains', uid));
    unsub.push(F.onSnapshot(q, { includeMetadataChanges: true }, snap => {
      Store.status = snap.metadata.fromCache ? 'cache' : 'online';
      const localOnly = [...Store.items.values()].filter(e => e._local);
      const map = new Map();
      snap.docs.forEach(d => map.set(d.id, d.data()));
      localOnly.forEach(e => { if (!map.has(e.id)) map.set(e.id, e); });
      Store.pendingDel.forEach(id => map.delete(id));
      Store.items = map; Store.emit();
      if (first && !snap.metadata.fromCache) {
        first = false;
        // 重送時被規則擋（不是付錢的人改的、刪的）：放棄這次修改，以雲端為準
        const denied = err => err && err.code === 'permission-denied';
        localOnly.forEach(e => Store.remote.put(e).then(() => { const x = Store.items.get(e.id); if (x) { x._local = false; Store.emit(); } })
          .catch(err => { if (!denied(err)) return; const x = Store.items.get(e.id); if (x && x._local) { Store.items.delete(e.id); Store.emit(); } }));
        [...Store.pendingDel].forEach(id => Store.remote.del(id).then(() => { Store.pendingDel.delete(id); Store.emit(); })
          .catch(err => { if (denied(err)) { Store.pendingDel.delete(id); Store.emit(); } }));
      }
    }, err => { console.warn('expenses', err); Store.status = 'error'; Store.emit(); }));
  });
}
async function joinTrip(name, code, isNew) {
  await FB.ready;
  const email = await emailFor(name);
  const A = FB.A;
  FB.pendingName = name.trim();
  try {
    let cred;
    if (isNew) { cred = await A.createUserWithEmailAndPassword(FB.auth, email, code); }
    else cred = await A.signInWithEmailAndPassword(FB.auth, email, code);
    ls.set('name_' + cred.user.uid, name.trim());
    if (isNew) { try { await A.updateProfile(cred.user, { displayName: name.trim() }); } catch {} }
    return '';
  } catch (err) {
    const c = err.code || '';
    if (c.includes('email-already-in-use')) return '這個名字已經有人加入了。如果是你，請按「我加入過了」；不是的話換個名字。';
    if (c.includes('weak-password')) return '個人密碼至少要 6 個字。';
    if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found')) return '名字或個人密碼不對。第一次用請按「第一次加入」。';
    if (c.includes('too-many-requests')) return '試太多次了，等幾分鐘再試。';
    if (c.includes('network')) return '連不上網路，連上後再試。';
    if (c.includes('operation-not-allowed')) return 'Firebase 還沒開啟「電子郵件／密碼」登入。';
    return '登入失敗（' + c + '）';
  }
}
const syncLabel = () => ({ local: ['', '只存在這支手機'], connecting: ['', '連線中…'], signedout: ['', '還沒加入記帳'], online: ['on', '已同步'], cache: ['', '離線，連上網會自動同步'], error: ['off', '同步失敗，資料先存在手機'] })[Store.status];
// 頂欄的小字：只講記帳狀態，一句話講完（不要「記帳還沒加入記帳」這種重複）
const topLabel = () => ({ local: '記帳只存在這支手機', connecting: '記帳連線中…', signedout: '還沒加入記帳', online: '記帳已同步', cache: '離線中，連上網會自動同步', error: '記帳同步失敗，先存在手機' })[Store.status];

/* ── 匯率：自動抓國際匯率（中間價，來源每天更新，這裡每小時檢查一次）──
   每筆日幣記帳存下當時的匯率（e.rate），之後匯率變動不會改到舊帳，分帳金額才不會一直跳。 */
const FX_SRC = [
  ['https://open.er-api.com/v6/latest/JPY', d => d.rates && d.rates.TWD],
  ['https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/jpy.min.json', d => d.jpy && d.jpy.twd]
];
let fxBusy = null;
function refreshFx(force) {
  const f = ls.get('fx', null);
  if (!force && f && Date.now() - f.ts < 60 * 60e3) return Promise.resolve(true);
  if (!fxBusy) fxBusy = (async () => {
    for (const [url, pick] of FX_SRC) {
      try {
        const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) continue;
        const v = Number(pick(await r.json()));
        if (v > 0.05 && v < 1) { const rate = +v.toFixed(4); ls.set('fx', { rate, ts: Date.now() }); Store.meta.rate = rate; Store.emit(); return true; }
      } catch {}
    }
    return false;
  })().finally(() => { fxBusy = null; });
  return fxBusy;
}
const liveRate = () => ls.get('fx', null) ? Store.meta.rate : 0;   // 0 = 還沒抓到過即時匯率
const rateOf = e => e.rate || Store.meta.rate || 0.21;
const twd = e => e.currency === 'TWD' ? (e.amt || 0) : Math.round((e.amt || 0) * rateOf(e));
const dayLabel = d => { const x = TRIP.days.find(v => v.date === d); return d ? `${+d.slice(5, 7)}/${+d.slice(8)}${x ? ' ' + x.wd : ''}` : '未分日'; };

/* ── 行程 ── */
let curDay = null;
function viewTrip() {
  const now = jstNow();
  if (!curDay) curDay = TRIP.days.some(d => d.date === now.date) ? now.date : 'overview';
  let h = `<div class="days"><button class="daychip ${curDay === 'overview' ? 'on' : ''}" data-day="overview"><b>總覽</b><span>注意</span></button>`;
  TRIP.days.forEach(d => { h += `<button class="daychip ${curDay === d.date ? 'on' : ''} ${now.date === d.date ? 'today' : ''}" data-day="${d.date}"><b>${+d.date.slice(5, 7)}/${+d.date.slice(8)}</b><span>${esc(d.wd)}</span></button>`; });
  h += '</div>';
  if (curDay === 'overview') {
    const days = Math.ceil((new Date(TRIP.start + 'T00:00:00+09:00') - Date.now()) / 864e5);
    h += `<div class="card">${days > 0 ? `<div class="muted">距離出發</div><div class="count">${days} 天</div>` : `<div class="count">旅行中 ✈️</div>`}<div class="muted">時間都是日本時間（比台灣快 1 小時）</div></div>`;
    h += `<div class="card"><h3>要特別注意</h3>${TRIP.notes.map(n => `<div class="note-row"><div class="i">${esc(n.icon)}</div><div><b>${esc(n.title)}</b><div class="muted">${esc(n.text)}</div></div></div>`).join('')}</div>`;
    h += `<div class="card"><h3>每天一覽</h3>${TRIP.days.map(d => `<div class="note-row" data-day="${d.date}"><div class="i">${now.date === d.date ? '📍' : '•'}</div><div><b>${dayLabel(d.date)}</b>　${esc(d.title)}</div></div>`).join('')}</div>`;
  } else {
    const d = TRIP.days.find(x => x.date === curDay);
    h += `<div class="day-head">${dayLabel(d.date)}　${esc(d.title)}</div><div class="tl">`;
    const isToday = now.date === d.date;
    let nextMarked = false;
    d.items.forEach(it => {
      const m = toMin(it.time), em = toMin(it.end);
      let cls = '';
      if (isToday && m != null) { if ((em ?? m + 60) < now.min) cls = 'past'; else if (!nextMarked) { cls = 'next'; nextMarked = true; } }
      if (now.date > d.date) cls = 'past';
      const mapQ = it.map ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(it.map)}` : '';
      h += `<div class="item ${cls}"><div class="t">${esc(it.time || '—')}${it.end ? `<small>→ ${esc(it.end)}</small>` : ''}</div><div class="b"><div class="h">${esc(it.title)}${it.mark ? `<span class="badge">${esc(it.mark)}</span>` : ''}</div>${it.note ? `<div class="n">${esc(it.note)}</div>` : ''}${mapQ ? `<div class="acts"><a class="pill" href="${mapQ}" target="_blank" rel="noopener">📍 地圖</a></div>` : ''}</div></div>`;
    });
    h += '</div><div class="muted" style="text-align:center;margin-top:6px">✅ 有確認信　❓ 還沒找到確認</div>';
  }
  $('#view').innerHTML = h;
  $('#view').querySelectorAll('[data-day]').forEach(b => b.onclick = () => { curDay = b.dataset.day; viewTrip(); window.scrollTo(0, 0); });
  const on = $('.daychip.on'); if (on) on.scrollIntoView({ inline: 'center', block: 'nearest' });
}

/* ── 安全的四則計算 ── */
function calc(expr) {
  const s = expr.replace(/[×]/g, '*').replace(/[÷]/g, '/').replace(/[^0-9+\-*/().]/g, '');
  let i = 0;
  const peek = () => s[i];
  function num() { if (peek() === '(') { i++; const v = add(); if (peek() === ')') i++; return v; } if (peek() === '-') { i++; return -num(); } let j = i; while (/[0-9.]/.test(s[i] || '')) i++; return parseFloat(s.slice(j, i)) || 0; }
  function mul() { let v = num(); while (peek() === '*' || peek() === '/') { const o = s[i++]; const r = num(); v = o === '*' ? v * r : (r ? v / r : 0); } return v; }
  function add() { let v = mul(); while (peek() === '+' || peek() === '-') { const o = s[i++]; const r = mul(); v = o === '+' ? v + r : v - r; } return v; }
  if (!s) return 0; const v = add(); return isFinite(v) ? v : 0;
}

/* ── 記帳 ── */
const me = () => FB_ON ? (Store.self?.name || '') : ls.get('me', '');
// 誰能改、能刪這筆：只有付錢的人（新資料看 payerUid；舊資料沒有，就用付款人的名字對）。其他人只能看。
const ownerUid = e => e.payerUid || Store.uidOf(e.payer);
const canEdit = e => !FB_ON || !Store.self || ownerUid(e) === Store.self.uid;
function blankForm() {
  const now = jstNow();
  const date = TRIP.days.some(d => d.date === now.date) ? now.date : (now.date < TRIP.start ? '' : TRIP.end);
  return { id: '', date, cat: '吃吃喝喝', store: '', name: '', amt: '', currency: 'JPY', pay: ls.get('lastPay', '現金'), payer: me() || Store.members()[0] || '', parts: null, thumb: null };
}
let form = null;
function joinCard(msg) {
  return `<div class="card lock"><div style="font-size:36px">🔐</div><h3>加入記帳</h3>
  <div class="muted" style="margin-bottom:10px">每個人用自己的名字和個人密碼加入。之後換手機、或從主畫面打開，都用同一組登入。<br>記帳只有被勾到的人看得到。</div>
  <input class="in" id="jName" maxlength="20" placeholder="你的名字（例如 念滕）" value="${esc(ls.get('lastName', ''))}">
  <input class="in" id="jCode" type="password" autocomplete="current-password" placeholder="個人密碼（至少 6 個字，自己記得就好）" style="margin-top:8px">
  <div class="muted" id="jErr" style="color:#b42318;min-height:20px;margin:6px 0">${esc(msg || '')}</div>
  <div class="row"><button class="btn" id="jNew">第一次加入</button><button class="btn ghost" id="jOld">我加入過了</button></div></div>`;
}
function bindJoin(rerender) {
  const go = async isNew => {
    const n = $('#jName').value.trim(), c = $('#jCode').value;
    if (!n) { $('#jErr').textContent = '請填名字'; return; }
    if (c.length < 6) { $('#jErr').textContent = '個人密碼至少要 6 個字'; return; }
    if (Store.status === 'error') { $('#jErr').textContent = '連不上雲端，等網路正常再試'; return; }
    $('#jErr').textContent = '處理中…'; ls.set('lastName', n);
    const err = await joinTrip(n, c, isNew);
    if (err) $('#jErr').textContent = err; else { form = null; toast(isNew ? `歡迎加入，${n}` : `歡迎回來，${n}`); rerender(); }
  };
  $('#jNew').onclick = () => go(true); $('#jOld').onclick = () => go(false);
}
const needJoin = () => FB_ON && !Store.self;
function viewLedger() {
  if (needJoin()) { $('#view').innerHTML = Store.status === 'connecting' ? '<div class="empty">連線中…</div>' : joinCard(); if (Store.status !== 'connecting') bindJoin(viewLedger); return; }
  if (!form) form = blankForm();
  if (form.id) { const cur = Store.items.get(form.id); if (cur && !canEdit(cur)) form = blankForm(); }
  const f = form, members = Store.members();
  if (!f.partsTouched || !f.parts) f.parts = members.slice();
  f.parts = f.parts.filter(p => members.includes(p));
  const [dot, lab] = syncLabel();
  let h = `<div class="card">
   <div class="row" style="margin-bottom:6px"><h3 style="margin:0">${f.id ? '修改這筆' : '新增記帳'}</h3><span class="sync" style="justify-content:flex-end"><i class="dot ${dot}"></i>${lab}</span></div>
   <div class="row"><button class="btn scan" id="fScan">🧾 掃收據自動填</button></div>
   <div class="row"><select class="in" id="fDate"><option value="">行前</option>${TRIP.days.map(d => `<option value="${d.date}" ${f.date === d.date ? 'selected' : ''}>${dayLabel(d.date)}</option>`).join('')}</select>
   <select class="in" id="fPay">${PAYS.map(([p, i]) => `<option value="${p}" ${f.pay === p ? 'selected' : ''}>${i} ${p}</option>`).join('')}</select></div>
   <div class="chips" id="fCat">${CATS.map(c => `<button class="chip ${f.cat === c ? 'on' : ''}" data-v="${c}">${c}</button>`).join('')}</div>
   <div class="row"><input class="in" id="fStore" placeholder="店名（選填）" value="${esc(f.store)}"></div>
   <div class="row"><input class="in" id="fName" placeholder="品項名稱" value="${esc(f.name)}"></div>
   <div class="row"><button class="cur ${f.currency === 'TWD' ? 'twd' : ''}" id="fCur">${f.currency === 'JPY' ? '¥ 日幣' : 'NT$ 台幣'}</button>
     <input class="in" id="fAmt" type="number" inputmode="decimal" placeholder="金額" value="${esc(f.amt)}">
     <button class="calc-btn" id="fCalc" aria-label="計算機">🧮</button>
     ${f.thumb ? `<img class="thumb" id="fThumb" src="${f.thumb}" alt="">` : ''}</div>
   <div class="muted" id="fConv" style="margin:-4px 0 8px 2px"></div>
   ${members.length > 1 ? `<label class="lb">誰付的</label><select class="in" id="fPayer" style="margin-bottom:8px">${members.map(m => `<option ${f.payer === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
   ${FB_ON && f.payer && f.payer !== me() ? `<div class="muted" id="fOwnHint" style="margin:-4px 0 8px">🔒 存了之後只有 ${esc(f.payer)} 能修改或刪除這筆。</div>` : ''}
   <label class="lb">算誰的${FB_ON ? '（只有勾到的人和付錢的人看得到這筆）' : ''}</label>
   <div class="chips" id="fParts">${members.map(m => `<button class="chip ${f.parts.includes(m) ? 'on' : ''}" data-v="${esc(m)}">${f.parts.includes(m) ? '✓ ' : ''}${esc(m)}</button>`).join('')}<button class="chip" data-v="__all">全部</button></div>` : ''}
   ${FB_ON && members.length < 2 ? '<div class="muted" style="margin-bottom:8px">朋友加入記帳後，這裡就能選要跟誰分。</div>' : ''}
   <div class="row"><label class="btn ghost" style="text-align:center">📷 附圖<input type="file" accept="image/*" id="fPhoto" hidden></label>
   ${f.id ? '<button class="btn danger" id="fDel">刪除</button>' : ''}</div>
   <div class="row"><button class="btn" id="fSave">${f.id ? '儲存修改' : '儲存記帳'}</button>${f.id ? '<button class="btn ghost" id="fCancel">取消</button>' : ''}</div>
   <input type="file" accept="image/*" id="fScanFile" hidden>
  </div>`;
  const list = Store.list();
  const total = list.reduce((s, e) => s + twd(e), 0);
  h += `<div class="card total"><span>${FB_ON ? '你看得到的' : '消費記錄'} ${list.length} 筆</span><b>NT$${fmt(total)}</b></div>`;
  if (!list.length) h += '<div class="empty">還沒有記帳項目</div>';
  const groups = {};
  list.forEach(e => (groups[e.date || ''] ||= []).push(e));
  Object.keys(groups).sort().reverse().forEach(d => {
    const g = groups[d];
    h += `<div class="grp-h"><span>${dayLabel(d)}</span><span>NT$${fmt(g.reduce((s, e) => s + twd(e), 0))}</span></div>`;
    g.forEach(e => {
      const ps = partsOf(e);
      const who = members.length > 1 ? `<span class="tag w">${esc(e.payer || '')}付・${ps.length === members.length ? '大家分' : ps.length === 1 && ps[0] === e.payer ? '自己' : esc(ps.join('、'))}</span>` : '';
      h += `<div class="exp" data-id="${esc(e.id)}"><div class="b"><div class="nm">${esc(e.name)}${e.store ? `<span class="muted">・${esc(e.store)}</span>` : ''}</div><div class="tags"><span class="tag">${esc(e.cat)}</span><span class="tag p">${esc(e.pay)}</span>${who}${e._local && Store.remote ? '<span class="tag">待同步</span>' : ''}</div></div>
      <div class="amt">${e.currency !== 'TWD' ? `<div class="j">¥${fmt(e.amt)}</div>` : ''}<div class="tw">NT$${fmt(twd(e))}</div></div>${e.thumb ? `<img class="thumb" src="${e.thumb}" data-lbx alt="">` : ''}</div>`;
    });
  });
  $('#view').innerHTML = h;
  bindLedger();
}
function readForm() {
  form.date = $('#fDate').value; form.pay = $('#fPay').value; form.store = $('#fStore').value; form.name = $('#fName').value;
  form.amt = $('#fAmt').value; const p = $('#fPayer'); form.payer = p ? p.value : (me() || Store.members()[0] || '');
}
function updConv() {
  const a = parseFloat($('#fAmt').value) || 0, r = rateOf(form);
  $('#fConv').textContent = a ? (form.currency === 'JPY' ? `≈ NT$${fmt(a * r)}（匯率 ${r}）` : `≈ ¥${fmt(a / r)}`) : '';
}
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
// 組出一筆記帳；雲端模式會附上看得到的人 uids
function buildExp(base) {
  const members = Store.members();
  let parts = (base.parts || members).filter(p => members.includes(p));
  if (!parts.length) parts = [base.payer || me()];
  const e = { id: base.id || newId(), date: base.date, cat: base.cat, store: (base.store || '').trim(), name: (base.name || '').trim(), amt: Math.round(base.amt), currency: base.currency, pay: base.pay, payer: base.payer || me(), parts, thumb: base.thumb || null, by: me() || '' };
  // 日幣：存下記帳當時的匯率（改舊帳時沿用原本的匯率）；還沒抓到過即時匯率就先不存，之後顯示用最新匯率
  const r = base.rate || liveRate();
  if (e.currency !== 'TWD' && r) e.rate = r;
  if (FB_ON && Store.self) {
    const u = new Set([Store.self.uid]); parts.concat([e.payer]).forEach(n => { const x = Store.uidOf(n); if (x) u.add(x); });
    e.uids = [...u]; e.byUid = Store.self.uid;
    // 付錢的人的 uid：雲端規則靠它決定只有付錢的人能改、能刪
    const pu = Store.uidOf(e.payer); if (pu) e.payerUid = pu;
  }
  return e;
}
function bindLedger() {
  $('#fCat').onclick = e => { const b = e.target.closest('.chip'); if (!b) return; readForm(); form.cat = b.dataset.v; viewLedger(); };
  const fp = $('#fParts'); if (fp) fp.onclick = e => { const b = e.target.closest('.chip'); if (!b) return; readForm(); const v = b.dataset.v;
    form.partsTouched = true;
    if (v === '__all') form.parts = Store.members().slice(); else form.parts = form.parts.includes(v) ? form.parts.filter(x => x !== v) : form.parts.concat(v);
    viewLedger(); };
  $('#fCur').onclick = () => { readForm(); form.currency = form.currency === 'JPY' ? 'TWD' : 'JPY'; viewLedger(); };
  const fpy = $('#fPayer'); if (fpy) fpy.onchange = () => { readForm(); viewLedger(); };
  $('#fAmt').oninput = updConv; updConv();
  $('#fCalc').onclick = () => { readForm(); openCalc(); };
  $('#fPhoto').onchange = ev => { const file = ev.target.files[0]; if (!file) return; readForm(); shrink(file).then(u => { form.thumb = u; viewLedger(); }); };
  $('#fScan').onclick = () => { readForm(); $('#fScanFile').click(); };
  $('#fScanFile').onchange = ev => { const file = ev.target.files[0]; if (file) startScan(file); };
  const th = $('#fThumb'); if (th) th.onclick = () => lightbox(form.thumb);
  $('#fSave').onclick = async () => {
    readForm();
    const amt = calc(String(form.amt));
    if (!form.name.trim() || !amt) { toast('請填寫品項與金額'); return; }
    if (Store.members().length > 1 && !form.parts.length) { toast('「算誰的」至少要勾一個人'); return; }
    const e = buildExp({ ...form, amt });
    const old = Store.items.get(e.id); if (old) e.ts = old.ts;
    ls.set('lastPay', form.pay);
    const editing = !!form.id;
    const keep = { date: form.date, currency: form.currency };
    form = Object.assign(blankForm(), keep);
    await Store.put(e);
    toast(editing ? '已更新' : '已記下 ✓');
  };
  const del = $('#fDel'); if (del) del.onclick = async () => { if (!(await ask('刪除這筆？看得到這筆的人手機上都會刪掉', '刪除'))) return; const id = form.id; form = blankForm(); await Store.del(id); toast('已刪除'); };
  const cc = $('#fCancel'); if (cc) cc.onclick = () => { form = blankForm(); viewLedger(); };
  $('#view').querySelectorAll('.exp').forEach(el => el.onclick = ev => {
    if (ev.target.matches('[data-lbx]')) { lightbox(ev.target.src); return; }
    const e = Store.items.get(el.dataset.id); if (!e) return;
    if (!canEdit(e)) { showExp(e); return; }
    form = { ...e, amt: String(e.amt), parts: partsOf(e).slice(), partsTouched: true }; viewLedger(); window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}
// 別人付的帳：只能看，不能改、不能刪
function showExp(e) {
  const ps = partsOf(e), who = esc(e.payer || '付錢的人');
  const row = (k, v) => `<div><span>${k}</span><b>${v}</b></div>`;
  openSheet(`<div class="sheet-h"><b>${esc(e.name)}</b><button class="x" data-close>✕</button></div>
   <div class="kv">${row('日期', esc(dayLabel(e.date || '')))}${e.store ? row('店名', esc(e.store)) : ''}${row('分類', esc(e.cat))}${row('付款方式', esc(e.pay))}
   ${row('金額', (e.currency !== 'TWD' ? `¥${fmt(e.amt)}・` : '') + `NT$${fmt(twd(e))}`)}${e.currency !== 'TWD' ? row('匯率', rateOf(e)) : ''}
   ${row('誰付的', esc(e.payer || ''))}${row('算誰的', esc(ps.join('、')))}</div>
   ${e.thumb ? `<img class="thumb" id="xThumb" src="${e.thumb}" alt="" style="margin-top:10px">` : ''}
   <div class="muted" id="xLock" style="margin:12px 0">🔒 這筆是 ${who} 付的，只有 ${who} 能修改或刪除。</div>
   <div class="row"><button class="btn ghost" data-close>關閉</button></div>`, () => { const t = $('#xThumb'); if (t) t.onclick = () => lightbox(e.thumb); });
}

function shrink(file) {
  return new Promise(res => { const r = new FileReader(); r.onload = ev => { const img = new Image(); img.onload = () => { const MAX = 480; let w = img.width, h = img.height; const k = Math.min(1, MAX / Math.max(w, h)); w = Math.round(w * k); h = Math.round(h * k); const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0, w, h); res(c.toDataURL('image/jpeg', .7)); }; img.src = ev.target.result; }; r.readAsDataURL(file); });
}
function lightbox(src) { const d = document.createElement('div'); d.className = 'lbx'; d.innerHTML = `<img src="${src}" alt="">`; d.onclick = () => d.remove(); document.body.appendChild(d); }

function ask(msg, okLabel = '確定') {
  return new Promise(res => {
    openSheet(`<div class="sheet-h"><b>${esc(msg)}</b><button class="x" data-close>✕</button></div><div class="row"><button class="btn ghost" id="aNo">取消</button><button class="btn" id="aOk">${esc(okLabel)}</button></div>`, () => {
      $('#aOk').onclick = () => { closeSheet(); res(true); };
      $('#aNo').onclick = () => { closeSheet(); res(false); };
    }, () => res(false));
  });
}
function openSheet(html, bind, onDismiss) { $('#sheetCard').innerHTML = html; $('#sheet').hidden = false; $('#sheet').onclick = e => { if (e.target.id === 'sheet' || e.target.closest('[data-close]')) { closeSheet(); onDismiss && onDismiss(); } }; bind && bind(); }
function closeSheet() { $('#sheet').hidden = true; $('#sheetCard').innerHTML = ''; }
function openCalc() {
  let ex = String(form.amt || '');
  const keys = ['C', '(', ')', '÷', '7', '8', '9', '×', '4', '5', '6', '-', '1', '2', '3', '+', '0', '00', '.', '='];
  openSheet(`<div class="sheet-h"><b>計算機（${form.currency === 'JPY' ? '日幣' : '台幣'}）</b><button class="x" data-close>✕</button></div>
   <div class="calc-disp"><div class="e" id="cE"></div><div class="r" id="cR"></div><div class="muted" id="cT"></div></div>
   <div class="calc-grid">${keys.map(k => `<button data-k="${k}" class="${'C()÷×-+'.includes(k) ? 'op' : k === '=' ? 'eq' : ''}">${k}</button>`).join('')}<button data-k="⌫" class="op">⌫</button><button data-k="use" class="eq s2">↓ 填入金額</button><button data-k="÷2" class="op">÷ 2 人</button></div>`, () => {
    const upd = () => { const v = calc(ex); $('#cE').textContent = ex || '—'; $('#cR').textContent = (form.currency === 'JPY' ? '¥ ' : 'NT$ ') + fmt(v); const r = rateOf(form); $('#cT').textContent = form.currency === 'JPY' ? `≈ NT$ ${fmt(v * r)}` : `≈ ¥ ${fmt(v / r)}`; };
    upd();
    $('.calc-grid').onclick = e => { const k = e.target.dataset.k; if (!k) return;
      if (k === 'C') ex = ''; else if (k === '⌫') ex = ex.slice(0, -1); else if (k === '=') ex = String(Math.round(calc(ex) * 100) / 100);
      else if (k === '÷2') ex = String(Math.round(calc(ex) / 2)); else if (k === 'use') { form.amt = String(Math.round(calc(ex))); closeSheet(); viewLedger(); return; } else ex += k;
      upd(); };
  });
}

/* ── 收據掃描 ──
   優先用 Firebase AI Logic（不用任何金鑰）；沒開的話，可以在設定填自己的 Gemini 金鑰（只存在這支手機）。 */
const AI_MODEL = (CFG.ai && CFG.ai.model) || 'gemini-2.5-flash';
const CLAUDE_MODEL = (CFG.ai && CFG.ai.claudeModel) || 'claude-haiku-5-5';
// 這支手機選的辨識方式：auto（預設）／firebase／gemini／claude
const scanPref = () => ls.get('scan_pref', 'auto');
const scanAvail = () => ({ firebase: !!(FB_ON && CFG.ai && CFG.ai.firebase), key: !!ls.get('gemini_key', ''), claude: !!ls.get('claude_key', '') });
const scanMode = () => {
  const a = scanAvail(), p = scanPref();
  if (p === 'claude' && a.claude) return 'claude';
  if (p === 'gemini' && a.key) return 'key';
  if (p === 'firebase' && a.firebase) return 'firebase';
  return a.firebase ? 'firebase' : a.key ? 'key' : a.claude ? 'claude' : '';
};
const RECEIPT_PROMPT = `你是日本收據辨識助手。讀這張收據照片，只回傳 JSON，不要其他文字：
{"store":"店名（原文，可附中文）","date":"YYYY-MM-DD，看不到就空字串","currency":"JPY 或 TWD","total":含稅總金額數字,
 "items":[{"name":"品項（翻成繁體中文，後面括號附日文原文）","amt":數字}]}
規則：金額都是整數、不含逗號和貨幣符號。品項價格用實際付的金額（有折扣就扣掉）。
如果消費稅是另外列的（外税），加一個 {"name":"消費稅","amt":稅額}，讓 items 加總等於 total。
看不清楚的品項寫「看不清楚」，金額照收據。不是收據的話回傳 {"error":"不是收據"}。`;
function fileToB64(file, max = 1600) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onerror = rej; r.onload = ev => { const img = new Image(); img.onerror = rej; img.onload = () => { let w = img.width, h = img.height; const k = Math.min(1, max / Math.max(w, h)); w = Math.round(w * k); h = Math.round(h * k); const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0, w, h); res(c.toDataURL('image/jpeg', .85).split(',')[1]); }; img.src = ev.target.result; }; r.readAsDataURL(file); });
}
function parseJsonLoose(t) { const m = String(t || '').match(/\{[\s\S]*\}/); if (!m) throw new Error('沒有讀到結果'); return JSON.parse(m[0]); }
async function runScan(b64) {
  const mode = scanMode();
  if (mode === 'firebase') {
    await FB.ready;
    const AI = await import(fbUrl('ai'));
    const ai = AI.getAI(FB.app, { backend: new AI.GoogleAIBackend() });
    const model = AI.getGenerativeModel(ai, { model: AI_MODEL, generationConfig: { responseMimeType: 'application/json', temperature: 0.1 } });
    const r = await model.generateContent([RECEIPT_PROMPT, { inlineData: { data: b64, mimeType: 'image/jpeg' } }]);
    return parseJsonLoose(r.response.text());
  }
  if (mode === 'key') {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(AI_MODEL)}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': ls.get('gemini_key', '') },
      body: JSON.stringify({ contents: [{ parts: [{ text: RECEIPT_PROMPT }, { inline_data: { mime_type: 'image/jpeg', data: b64 } }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.1 } })
    });
    if (!res.ok) { const t = await res.text().catch(() => ''); throw new Error(res.status === 400 || res.status === 403 ? '金鑰不對或沒有權限' : res.status === 429 ? '今天用太多次了，等一下再試' : '辨識服務錯誤 ' + res.status + (t ? '' : '')); }
    const d = await res.json();
    return parseJsonLoose(d.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || '');
  }
  if (mode === 'claude') {
    // 瀏覽器直接呼叫 Claude API：金鑰只存在這支手機，由手機主人自己付費
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': ls.get('claude_key', ''), 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: 8000, output_config: { effort: 'low' },
        messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } }, { type: 'text', text: RECEIPT_PROMPT }] }] })
    });
    if (!res.ok) { throw new Error(res.status === 401 || res.status === 403 ? 'Claude 金鑰不對或沒有權限' : res.status === 429 || res.status === 529 ? 'Claude 現在太忙或用量到上限，等一下再試' : res.status === 400 ? 'Claude 請求被拒（可能是帳戶沒有額度）' : 'Claude 服務錯誤 ' + res.status); }
    const d = await res.json();
    if (d.stop_reason === 'refusal') throw new Error('Claude 沒有辨識這張圖，請手動輸入');
    return parseJsonLoose((d.content || []).filter(b => b.type === 'text').map(b => b.text).join(''));
  }
  throw new Error('NO_SCAN');
}
async function startScan(file) {
  if (!scanMode()) {
    openSheet(`<div class="sheet-h"><b>收據掃描還沒開</b><button class="x" data-close>✕</button></div><div class="muted" style="margin-bottom:10px">到「設定 → 收據掃描」填你自己的 Gemini 或 Claude 金鑰就能用，金鑰只存在這支手機。</div><div class="row"><button class="btn" id="goSet">去設定</button></div>`, () => { $('#goSet').onclick = () => { closeSheet(); document.querySelector('#tabs [data-tab="settings"]').click(); }; });
    return;
  }
  openSheet(`<div class="sheet-h"><b>辨識收據中…</b><button class="x" data-close>✕</button></div><div class="empty">📄 大約 5～15 秒</div>`);
  let thumb = null, result;
  try {
    const [b64, t] = await Promise.all([fileToB64(file), shrink(file)]); thumb = t;
    result = await runScan(b64);
  } catch (err) { console.warn(err); if ($('#sheet').hidden) return; openSheet(`<div class="sheet-h"><b>沒辨識成功</b><button class="x" data-close>✕</button></div><div class="muted" style="margin-bottom:10px">${esc(err.message || '請再試一次，或手動輸入')}</div><div class="row"><button class="btn" data-close>好</button></div>`); return; }
  if ($('#sheet').hidden) return;
  if (result.error) { openSheet(`<div class="sheet-h"><b>${esc(result.error)}</b><button class="x" data-close>✕</button></div><div class="row"><button class="btn" data-close>好</button></div>`); return; }
  reviewReceipt(result, thumb);
}
function reviewReceipt(r, thumb) {
  const items = (Array.isArray(r.items) ? r.items : []).map(x => ({ name: String(x.name || '').slice(0, 60), amt: Math.round(Number(String(x.amt).replace(/[^\d.-]/g, '')) || 0), on: true })).filter(x => x.name || x.amt);
  const total = Math.round(Number(String(r.total).replace(/[^\d.-]/g, '')) || 0) || items.reduce((s, x) => s + x.amt, 0);
  const st = { store: String(r.store || '').slice(0, 40), date: TRIP.days.some(d => d.date === r.date) ? r.date : form.date, currency: r.currency === 'TWD' ? 'TWD' : 'JPY', mode: 'one', items, total };
  const draw = () => {
    const sum = st.items.filter(x => x.on).reduce((s, x) => s + x.amt, 0);
    openSheet(`<div class="sheet-h"><b>確認收據內容</b><button class="x" data-close>✕</button></div>
    <div class="row"><input class="in" id="rStore" placeholder="店名" value="${esc(st.store)}"><select class="in" id="rDate"><option value="">行前</option>${TRIP.days.map(d => `<option value="${d.date}" ${st.date === d.date ? 'selected' : ''}>${dayLabel(d.date)}</option>`).join('')}</select></div>
    <div class="chips"><button class="chip ${st.mode === 'one' ? 'on' : ''}" data-m="one">合成一筆 ${st.currency === 'JPY' ? '¥' : 'NT$'}${fmt(st.total)}</button><button class="chip ${st.mode === 'each' ? 'on' : ''}" data-m="each">每個品項分開記</button></div>
    <div id="rItems">${st.items.map((x, i) => `<div class="ritem ${x.on ? '' : 'off'}"><input type="checkbox" data-i="${i}" ${x.on ? 'checked' : ''} ${st.mode === 'one' ? 'disabled' : ''}><input class="in" data-n="${i}" value="${esc(x.name)}"><input class="in amt" data-a="${i}" type="number" inputmode="numeric" value="${x.amt}"></div>`).join('') || '<div class="muted">沒有讀到品項，會用總金額記一筆。</div>'}</div>
    ${st.mode === 'each' ? `<div class="muted" style="margin:4px 0">勾選的品項合計 ${fmt(sum)}${sum !== st.total ? `（收據總額 ${fmt(st.total)}）` : ''}</div>` : `<div class="row"><label class="lb" style="flex:0 0 auto;margin:auto 0">總金額</label><input class="in" id="rTotal" type="number" inputmode="numeric" value="${st.total}"></div>`}
    <div class="muted" style="margin:6px 0 8px">分類、付款方式、誰付的和算誰的，會用記帳頁目前選的（${esc(form.cat)}・${esc(form.pay)}・${esc(form.payer || me())}付）。</div>
    <div class="row"><button class="btn" id="rSave">記下來</button></div>`, () => {
      const sync = () => { st.store = $('#rStore').value; st.date = $('#rDate').value; const t = $('#rTotal'); if (t) st.total = Math.round(Number(t.value) || 0);
        document.querySelectorAll('#rItems [data-n]').forEach(el => st.items[el.dataset.n].name = el.value);
        document.querySelectorAll('#rItems [data-a]').forEach(el => st.items[el.dataset.a].amt = Math.round(Number(el.value) || 0)); };
      document.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { sync(); st.mode = b.dataset.m; draw(); });
      document.querySelectorAll('#rItems [data-i]').forEach(c => c.onchange = () => { sync(); st.items[c.dataset.i].on = c.checked; draw(); });
      $('#rSave').onclick = async () => {
        sync();
        const base = { date: st.date, cat: form.cat, store: st.store, currency: st.currency, pay: form.pay, payer: form.payer || me(), parts: form.parts, thumb };
        const list = st.mode === 'one' || !st.items.length
          ? [{ ...base, name: st.items.length === 1 ? st.items[0].name : (st.store || '收據') + (st.items.length > 1 ? ` 等 ${st.items.length} 項` : ''), amt: st.total }]
          : st.items.filter(x => x.on && x.amt).map(x => ({ ...base, name: x.name || '品項', amt: x.amt }));
        if (!list.length || list.some(x => !x.amt)) { toast('金額不能是 0'); return; }
        if (Store.members().length > 1 && !(form.parts || []).length) { toast('「算誰的」至少要勾一個人'); return; }
        closeSheet(); ls.set('lastPay', form.pay);
        for (const x of list) await Store.put(buildExp(x));
        toast(`已記下 ${list.length} 筆 ✓`);
      };
    });
  };
  draw();
}

/* ── 統計 ── */
// 兩兩之間誰欠誰：每筆裡，參與的人各自欠付款人一份
function pairDebts(list) {
  const net = {}; // net[a][b] > 0：a 要給 b
  const add = (a, b, v) => { if (a === b) return; (net[a] ||= {})[b] = (net[a][b] || 0) + v; (net[b] ||= {})[a] = (net[b][a] || 0) - v; };
  list.forEach(e => { const ps = partsOf(e); if (!ps.length || !e.payer) return; const share = twd(e) / ps.length; ps.forEach(p => add(p, e.payer, share)); });
  const out = []; const seen = new Set();
  Object.keys(net).forEach(a => Object.keys(net[a]).forEach(b => { const k = [a, b].sort().join('|'); if (seen.has(k)) return; seen.add(k); const v = net[a][b]; if (v > 0.5) out.push([a, b, v]); else if (v < -0.5) out.push([b, a, -v]); }));
  return out;
}
const stripPriv = e => { const o = Object.assign({}, e); o.uids = undefined; o.byUid = undefined; return JSON.parse(JSON.stringify(o)); };
function viewStats() {
  if (needJoin()) { $('#view').innerHTML = Store.status === 'connecting' ? '<div class="empty">連線中…</div>' : joinCard(); if (Store.status !== 'connecting') bindJoin(viewStats); return; }
  const list = Store.list(), members = Store.members(), self = me();
  const total = list.reduce((s, e) => s + twd(e), 0);
  const by = key => { const m = {}; list.forEach(e => { const k = e[key] || '其他'; m[k] = (m[k] || 0) + twd(e); }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  const bars = arr => { const mx = Math.max(1, ...arr.map(a => a[1])); return arr.map(([k, v]) => `<div class="bar"><span class="nm">${esc(k)}</span><span class="tr"><i style="width:${(v / mx * 100).toFixed(1)}%"></i></span><span class="v">NT$${fmt(v)}</span></div>`).join('') || '<div class="muted">還沒有資料</div>'; };
  let myPaid = 0, myShare = 0;
  list.forEach(e => { const v = twd(e), ps = partsOf(e); if (e.payer === self) myPaid += v; if (ps.includes(self)) myShare += v / ps.length; });
  let tx = pairDebts(list);
  if (FB_ON && self) tx = tx.filter(([a, b]) => a === self || b === self);
  const top = list.slice().sort((a, b) => twd(b) - twd(a)).slice(0, 10);
  let h = `<div class="card"><div class="muted">${FB_ON ? '你看得到的總支出' : '旅行總支出'}</div><div class="count">NT$${fmt(total)}</div><div class="muted">${list.length} 筆・日幣用每筆記帳當時的匯率</div></div>`;
  if (members.length > 1) h += `<div class="card"><h3>分帳結算</h3>${self ? `<div class="muted" style="margin-bottom:6px">${esc(self)}：付了 NT$${fmt(myPaid)}・自己該出 NT$${fmt(myShare)}</div>` : ''}
    <div style="font-weight:600">${tx.length ? tx.map(([a, b, v]) => `${a === self ? '你' : esc(a)} 要給 ${b === self ? '你' : esc(b)} NT$${fmt(v)}`).join('<br>') : '目前兩清 👍'}</div>
    ${FB_ON ? '<div class="muted" style="margin-top:6px">只算有你參與的帳，所以每個人看到的是自己跟別人之間的結果。</div>' : ''}</div>`;
  h += `<div class="card"><h3>每天</h3>${bars(TRIP.days.map(d => [dayLabel(d.date), list.filter(e => e.date === d.date).reduce((s, e) => s + twd(e), 0)]).filter(a => a[1]))}</div>`;
  h += `<div class="card"><h3>分類</h3>${bars(by('cat'))}</div><div class="card"><h3>付款方式</h3>${bars(by('pay'))}</div>`;
  h += `<div class="card"><h3>花最多的前十筆</h3>${top.map((e, k) => `<div class="bar"><span style="flex:0 0 20px;color:var(--sub)">${k + 1}</span><span style="flex:1">${esc(e.name)}</span><span class="v">NT$${fmt(twd(e))}</span></div>`).join('') || '<div class="muted">還沒有資料</div>'}</div>`;
  $('#view').innerHTML = h;
}

/* ── 設定 ── */
function viewSettings() {
  const [dot, lab] = syncLabel();
  const m = Store.meta, sm = scanMode();
  let h = '';
  if (FB_ON) h += `<div class="card"><h3>記帳帳號</h3>${Store.self ? `<div>目前登入：<b>${esc(Store.self.name)}</b></div><div class="muted" style="margin:4px 0 8px">已加入的人：${esc(Store.members().join('、') || '—')}</div><button class="btn ghost sm" id="sOut">登出記帳帳號</button>` : '<div class="muted">還沒加入，到「記帳」頁用名字和個人密碼加入。</div>'}</div>`;
  else h += `<div class="card"><h3>我是誰</h3><div class="muted" style="margin-bottom:6px">記帳時「誰付的」會預設選你。</div><select class="in" id="sMe"><option value="">（還沒選）</option>${m.members.map(x => `<option ${me() === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
  <div class="card"><h3>一起記帳的人</h3><div class="muted" style="margin-bottom:6px">用逗號分開。</div><input class="in" id="sMembers" value="${esc(m.members.join(', '))}"></div>`;
  const fx = ls.get('fx', null), fxT = fx ? new Date(fx.ts).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  h += `<div class="card"><h3>日幣匯率</h3><div>1 日圓 ≈ <b>${fx ? fx.rate : '—'}</b> 台幣</div><div class="muted" style="margin:4px 0 8px">${fx ? `自動抓國際匯率，每小時更新（${fxT} 抓的）。` : '還沒抓到即時匯率，連上網就會自動更新。'}每筆日幣記帳會存下當時的匯率，之後匯率變動不會改到舊帳。</div><button class="btn ghost sm" id="sFx">立刻更新匯率</button></div>
  ${FB_ON ? '' : '<div class="row"><button class="btn" id="sSave">儲存設定</button></div>'}`;
  h += `
  <div class="card"><h3>收據掃描</h3><div class="muted" style="margin-bottom:6px">${sm === 'firebase' ? '目前用：內建 Gemini（不用金鑰）✓' : sm === 'key' ? '目前用：你自己的 Gemini 金鑰 ✓' : sm === 'claude' ? '目前用：你自己的 Claude 金鑰 ✓' : '還沒開啟。'}</div>
   ${(() => { const a = scanAvail(), opts = [['auto', '自動'], ...(a.firebase ? [['firebase', '內建 Gemini']] : []), ...(a.key ? [['gemini', '我的 Gemini 金鑰']] : []), ...(a.claude ? [['claude', '我的 Claude 金鑰']] : [])]; return opts.length > 2 ? `<div class="chips" id="sPref">${opts.map(([v, l]) => `<button class="chip ${scanPref() === v ? 'on' : ''}" data-p="${v}">${l}</button>`).join('')}</div>` : ''; })()}
   <div class="muted" style="margin:6px 0">可以另外貼自己的 Gemini 或 Claude API 金鑰。金鑰只存在這支手機，不會同步、不會給別人，費用算在金鑰主人的帳號。</div>
   ${ls.get('gemini_key', '') ? '<div class="row"><span style="margin:auto 0">Gemini 金鑰已存 ✓</span><button class="btn ghost sm" id="sKeyDel" style="flex:0 0 auto">移除</button></div>' : '<div class="row"><input class="in" id="sKey" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Gemini API 金鑰"><button class="btn sm" id="sKeySave" style="flex:0 0 auto">儲存</button></div>'}
   ${ls.get('claude_key', '') ? '<div class="row"><span style="margin:auto 0">Claude 金鑰已存 ✓</span><button class="btn ghost sm" id="sCKeyDel" style="flex:0 0 auto">移除</button></div>' : '<div class="row"><input class="in" id="sCKey" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Claude API 金鑰（sk-ant-…）"><button class="btn sm" id="sCKeySave" style="flex:0 0 auto">儲存</button></div>'}</div>
  <div class="card"><h3>同步狀態</h3><span class="sync"><i class="dot ${dot}"></i>${lab}</span>${!FB_ON ? '<div class="muted" style="margin-top:4px">目前沒有開雲端同步，記帳只存在這支手機。</div>' : ''}</div>
  ${window.TRIP_PLAIN ? '<div class="card muted">這是預覽版，記帳只存在這個瀏覽器，匯出備份在正式版才能用。</div>' : ''}<div class="card" ${window.TRIP_PLAIN ? 'hidden' : ''}><h3>備份</h3><div class="row"><button class="btn ghost sm" id="sExport">匯出 CSV</button><button class="btn ghost sm" id="sJson">匯出備份檔</button>${FB_ON ? '' : '<label class="btn ghost sm" style="text-align:center">匯入備份<input type="file" accept="application/json,.json" id="sImport" hidden></label>'}</div></div>
  ${window.TRIP_ENC && (!LEDGER_ONLY || ls.get('pass', '')) ? `<div class="card"><h3>版本</h3><div class="muted" style="margin-bottom:8px">${LEDGER_ONLY ? '這是「只記帳」版。' : '這是完整版（行程＋記帳）。'}兩個版本共用同一本帳，記帳用同一組名字和個人密碼。</div><a class="btn ghost sm" id="sSwitch" href="${LEDGER_ONLY ? '../' : 'ledger/'}" style="display:block;text-align:center;text-decoration:none">${LEDGER_ONLY ? '打開完整版（含行程）' : '打開只記帳版'}</a></div>` : ''}
  <div class="card muted">加到主畫面：用 Safari 打開 → 分享按鈕 → 加入主畫面。${window.navigator.standalone ? '（你現在就是從主畫面打開的 👍）' : ''}<br>版本 ${esc(window.APP_VERSION || 'preview')}</div>
  ${window.TRIP_ENC ? '<div class="row"><button class="btn danger" id="sLock">鎖起來（要重新輸入旅行密碼）</button></div>' : ''}`;
  $('#view').innerHTML = h;
  const sMe = $('#sMe'); if (sMe) sMe.onchange = e => { ls.set('me', e.target.value); form = null; toast('已設定'); };
  const so = $('#sOut'); if (so) so.onclick = async () => { if (await ask('登出記帳帳號？之後用同一個名字和個人密碼就能登回來', '登出')) { form = null; await FB.A.signOut(FB.auth); toast('已登出'); } };
  const ss = $('#sSave'); if (ss) ss.onclick = async () => { const mi = $('#sMembers'); const mem = mi ? mi.value.split(/[,，、]/).map(s => s.trim()).filter(Boolean) : m.members; if (!mem.length) { toast('請填一起記帳的人'); return; } await Store.setMeta({ members: mem }); form = null; toast('設定已儲存'); viewSettings(); };
  $('#sFx').onclick = async () => { toast('更新中…'); toast(await refreshFx(true) ? '匯率已更新' : '連不上匯率網站，等一下再試'); viewSettings(); };
  const ks = $('#sKeySave'); if (ks) ks.onclick = () => { const k = $('#sKey').value.trim(); if (k.length < 20) { toast('金鑰看起來不完整'); return; } ls.set('gemini_key', k); toast('已存在這支手機'); viewSettings(); };
  const kd = $('#sKeyDel'); if (kd) kd.onclick = () => { ls.del('gemini_key'); toast('已移除'); viewSettings(); };
  const cks = $('#sCKeySave'); if (cks) cks.onclick = () => { const k = $('#sCKey').value.trim(); if (!k.startsWith('sk-ant-') || k.length < 30) { toast('Claude 金鑰應該是 sk-ant- 開頭'); return; } ls.set('claude_key', k); ls.set('scan_pref', 'claude'); toast('已存在這支手機，收據掃描改用 Claude'); viewSettings(); };
  const ckd = $('#sCKeyDel'); if (ckd) ckd.onclick = () => { ls.del('claude_key'); if (scanPref() === 'claude') ls.set('scan_pref', 'auto'); toast('已移除'); viewSettings(); };
  const sp = $('#sPref'); if (sp) sp.onclick = e => { const p = e.target.dataset.p; if (!p) return; ls.set('scan_pref', p); toast('已切換'); viewSettings(); };
  const dl = (name, text, type) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };
  $('#sExport').onclick = () => { const rows = [['日期', '分類', '店名', '品項', '幣別', '金額', '匯率', '台幣', '付款方式', '誰付', '算誰的']].concat(Store.list().map(e => [e.date, e.cat, e.store, e.name, e.currency, e.amt, e.currency === 'TWD' ? '' : rateOf(e), twd(e), e.pay, e.payer, partsOf(e).join('、')])); dl('東京安比記帳.csv', '﻿' + rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv'); };
  $('#sJson').onclick = () => dl('東京安比記帳備份.json', JSON.stringify({ meta: Store.meta, items: Store.list().map(stripPriv) }), 'application/json');
  const si = $('#sImport'); if (si) si.onchange = ev => { const f = ev.target.files[0]; if (!f) return; f.text().then(async t => { try { const d = JSON.parse(t); const arr = (d.items || []).filter(x => x && x.id && x.name); if (!(await ask(`匯入 ${arr.length} 筆？同一筆以備份檔為準`, '匯入'))) return; for (const x of arr) await Store.put({ ...x, amt: Number(x.amt) || 0 }); toast('匯入完成'); } catch { toast('檔案格式不對'); } }); };
  const lk = $('#sLock'); if (lk) lk.onclick = async () => { if (await ask('鎖起來後要重新輸入旅行密碼，記帳資料不會不見', '鎖起來')) { ls.del(PASS_KEY); location.reload(); } };
}

/* ── 導覽 ── */
let tab = LEDGER_ONLY ? 'ledger' : 'trip';
const VIEWS = { trip: viewTrip, ledger: viewLedger, stats: viewStats, settings: viewSettings };
function render() { VIEWS[tab](); }
function bindTabs() {
  document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => { tab = b.dataset.tab; document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x === b)); window.scrollTo(0, 0); render(); });
  Store.on(() => { if (tab === 'stats') viewStats(); else if (tab === 'ledger' && !document.activeElement?.matches('input,select,textarea')) viewLedger(); else if (tab === 'settings' && !document.activeElement?.matches('input,select')) viewSettings(); updSub(); });
}
function updSub() { $('#topSub').textContent = topLabel(); }

async function start(trip, id) {
  TRIP = trip; TRIP_ID = id;
  $('#topTitle').textContent = LEDGER_ONLY ? trip.title + '・記帳' : trip.title;
  if (LEDGER_ONLY) {
    const tb = document.querySelector('#tabs [data-tab="trip"]'); if (tb) tb.remove();
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  }
  bindTabs(); updSub(); render();
  connectFirebase();
  refreshFx();
  setInterval(() => { refreshFx(); if (tab === 'trip') viewTrip(); }, 60e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshFx(); });
  window.addEventListener('online', () => refreshFx());
}

function lockScreen(msg) {
  $('#tabs').hidden = true;
  $('#view').innerHTML = `<div class="lock card"><div style="font-size:40px">🗝️</div><h3>輸入旅行密碼</h3><div class="muted" style="margin-bottom:10px">念滕會傳給你。只要輸入一次，這支手機會記住。</div><input class="in" id="pw" autocomplete="off" autocapitalize="off" placeholder="旅行密碼"><div class="muted" id="pwErr" style="color:#b42318;min-height:20px;margin:6px 0">${esc(msg || '')}</div><button class="btn" id="pwGo">打開</button></div>`;
  const go = async () => { const p = $('#pw').value.trim().toLowerCase(); if (!p) return; $('#pwErr').textContent = '確認中…'; const r = await unlock(p); if (r === 'ok') $('#tabs').hidden = false; else if (!r) $('#pwErr').textContent = '密碼不對，再確認一下'; };
  $('#pwGo').onclick = go; $('#pw').onkeydown = e => { if (e.key === 'Enter') go(); };
}

// 用一組密碼打開：先試這個版本；不對的話，看看是不是另一個版本的密碼
//  - 完整版輸入記帳版密碼 → 轉去記帳版
//  - 記帳版輸入完整版密碼 → 用附在裡面的記帳版密碼打開
async function unlock(pass, depth = 0) {
  try {
    const t = await decryptTrip(pass);
    ls.set(PASS_KEY, pass);
    if (!LEDGER_ONLY && t.ledgerKey) ls.set('pass_ledger', t.ledgerKey);
    start(t, t.tripId || await tripIdFor(pass));
    return 'ok';
  } catch {}
  if (depth) return '';
  try {
    const o = await decryptTrip(pass, await otherEnc());
    if (LEDGER_ONLY) { if (!o.ledgerKey) return ''; ls.set('pass', pass); return unlock(o.ledgerKey, 1); }
    ls.set('pass_ledger', pass); location.replace('ledger/'); return 'redirect';
  } catch {}
  return '';
}

async function boot() {
  if (window.TRIP_PLAIN) return start(window.TRIP_PLAIN, 'preview');
  const norm = v => String(v || '').trim().toLowerCase();
  const fromHash = norm(new URLSearchParams(location.hash.slice(1)).get('k'));
  const saved = norm(ls.get(PASS_KEY, ''));
  // 主畫面圖示的網址可能還帶著舊密碼，所以連結裡的不對時，再試這支手機記住的
  if (fromHash && await unlock(fromHash)) return;
  if (saved && saved !== fromHash && await unlock(saved)) return;
  if (saved) ls.del(PASS_KEY);
  lockScreen(fromHash || saved ? '旅行密碼換新了，請輸入念滕新給的密碼' : '');
}

/* ── Service worker（離線可用＋更新提示）── */
if ('serviceWorker' in navigator && !window.TRIP_PLAIN && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').then(reg => {
    reg.addEventListener('updatefound', () => { const w = reg.installing; w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) { const t = $('#toast'); t.textContent = '有新版本，點這裡更新'; t.hidden = false; t.onclick = () => { w.postMessage('skip'); }; } }); });
    setInterval(() => reg.update().catch(() => {}), 30 * 60e3);
  }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
}
if (window.__TEST) window.__T = { reviewReceipt, runScan, buildExp, pairDebts, Store };
boot();
})();
