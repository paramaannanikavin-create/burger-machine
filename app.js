/* Burger Machine Cashier POS
 * Cashier-only app. Orders are created FIRST (UNPAID); payment is entered later in Order Hub.
 * Storage: IndexedDB only (no server, no sync). All money is handled as integer centavos.
 */
(() => {
'use strict';

const APP_VERSION = '1.0.0';
const DB_NAME = 'burger-machine-pos';
const DB_VERSION = 1;
const STATUSES = ['Confirmed', 'Preparing', 'Ready', 'Completed', 'Cancelled'];
const ACTIVE = ['Confirmed', 'Preparing', 'Ready'];
const QUICK = [50, 100, 200, 500, 1000];

/* ================= Money helpers ================= */
function parseCents(str) {
  if (str == null) return null;
  const s = String(str).replace(/[₱,\s]/g, '');
  if (s === '' || s === '.' || !/^\d*\.?\d*$/.test(s)) return null;
  let [w, f = ''] = s.split('.');
  if (w === '') w = '0';
  if (w.length > 9) return null;
  let cents = parseInt(w, 10) * 100 + parseInt((f + '00').slice(0, 2), 10);
  if (f.length > 2 && f.charCodeAt(2) >= 53) cents += 1; // round half up
  return cents;
}
function fmt(c) {
  const neg = c < 0;
  c = Math.abs(Math.round(c));
  const w = Math.floor(c / 100);
  const f = String(c % 100).padStart(2, '0');
  return (neg ? '-' : '') + '₱' + String(w).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + f;
}
function centsToInput(c) {
  if (c == null) return '';
  const w = Math.floor(c / 100), f = c % 100;
  return f === 0 ? String(w) : w + '.' + String(f).padStart(2, '0');
}
function computePay(total, cash) {
  if (cash == null) return { cash: null, change: 0, balance: total, status: total === 0 ? 'PAID' : 'UNPAID' };
  if (cash >= total) return { cash, change: cash - total, balance: 0, status: 'PAID' };
  if (cash > 0) return { cash, change: 0, balance: total - cash, status: 'PARTIAL' };
  return { cash, change: 0, balance: total, status: 'UNPAID' };
}
const PAY_LABEL = { UNPAID: 'UNPAID', PARTIAL: 'PARTIALLY PAID', PAID: 'PAID' };

/* ================= Misc helpers ================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cssEsc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/"/g, '\\"'));
const fmtDate = (ts) => ts ? new Date(ts).toLocaleString('en-PH', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
const newId = (p) => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const clone = (o) => JSON.parse(JSON.stringify(o));

let toastTimer = null;
function toast(msg, kind) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (kind ? ' ' + kind : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 2400);
}

/* ================= IndexedDB ================= */
const MIGRATIONS = {
  1(db) {
    if (!db.objectStoreNames.contains('categories')) db.createObjectStore('categories', { keyPath: 'id' });
    if (!db.objectStoreNames.contains('menu')) db.createObjectStore('menu', { keyPath: 'id' });
    if (!db.objectStoreNames.contains('orders')) db.createObjectStore('orders', { keyPath: 'id' });
    if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
  },
  // Future versions: add MIGRATIONS[2](db, tx) etc. Migrations only ADD; they never delete data.
};
function openDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB is not available in this browser.'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      for (let v = e.oldVersion + 1; v <= DB_VERSION; v++) if (MIGRATIONS[v]) MIGRATIONS[v](req.result, req.transaction);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); toast('Database updated in another tab. Please reload.', 'err'); };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Database is blocked by another open tab. Close other tabs and reload.'));
  });
}
const rp = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const txDone = (t) => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('Transaction aborted')); });

const DB = {
  db: null,
  async getAll(store) { return rp(this.db.transaction(store).objectStore(store).getAll()); },
  async getMeta(key) { const r = await rp(this.db.transaction('meta').objectStore('meta').get(key)); return r ? r.value : undefined; },
  async setMeta(key, value) { const t = this.db.transaction('meta', 'readwrite'); t.objectStore('meta').put({ key, value }); return txDone(t); },
  async put(store, obj) { const t = this.db.transaction(store, 'readwrite'); t.objectStore(store).put(obj); return txDone(t); },
  async del(store, key) { const t = this.db.transaction(store, 'readwrite'); t.objectStore(store).delete(key); return txDone(t); },
  async putMany(store, arr) { const t = this.db.transaction(store, 'readwrite'); arr.forEach((o) => t.objectStore(store).put(o)); return txDone(t); },
  /* Atomically take the next order number and save the order. Counter never goes down. */
  async createOrder(data) {
    const t = this.db.transaction(['meta', 'orders'], 'readwrite');
    const meta = t.objectStore('meta'), orders = t.objectStore('orders');
    const last = (await rp(meta.get('lastOrderNo')))?.value || 0;
    const cur = await rp(orders.openKeyCursor(null, 'prev'));
    const maxKey = cur ? cur.key : 0;
    const no = Math.max(last, maxKey) + 1;
    const order = Object.assign({ id: no }, data);
    meta.put({ key: 'lastOrderNo', value: no });
    orders.put(order);
    await txDone(t);
    return order;
  },
};

/* ================= Seed menu ================= */
const SEED = [
  ['regular', 'Regular Burgers', [
    ['Jumbo Burger', 61], ['BM Classic Burger', 36], ['Double Chicken Burger', 62], ['Double Longganisa Burger', 63],
    ['Double Bartburger', 68], ['Club Burger', 62], ['Ultimate Double Burger', 82]]],
  ['double', 'Buy 1 Take 1 – Double Burgers', [
    ['Double Bart Burger', 90], ['Double Burger with Egg', 92], ['Double Burger with Bacon', 92], ['Double Burger with Cheese', 92],
    ['Double Cheesy Bacon', 108], ['Double Bart with Egg', 120], ['Double Burger with Egg & Cheese', 122],
    ['Double Burger with Egg & Bacon', 122], ['Double Burger with Chili & Bacon', 122], ['Double Ultimate Burger', 138]]],
  ['jumbo', 'Buy 1 Take 1 – Jumbo Burgers', [
    ['Jumbo Cheese Burger', 91], ['Jumbo Egg Burger', 91], ['Jumbo Burger with Bacon', 91], ['Jumbo Bart with Cheese', 119],
    ['Jumbo Bart with Egg', 119], ['Jumbo Burger with Egg & Cheese', 121], ['Jumbo Burger with Egg & Bacon', 121],
    ['Jumbo Burger with Chili & Cheese', 121]]],
  ['addons', 'Add-ons', [['Chili Con Carne', 15], ['Egg', 15], ['Sliced Cheese', 15], ['Bacon Bits', 15], ['Coleslaw', 14]]],
  ['snacks', 'Snacks', [['Sanrival', 28]]],
  ['drinks', 'Drinks', [['Soft Drinks', 31], ['Mango Cooler', 30], ['Calamansi Chill', 30], ['Bottled Water 500ml', 25], ['3-in-1 Coffee', 30], ['Hot Choco', 35]]],
  ['sauces', 'Sauces', [['Spicy Barbecue', 0], ['Pepper Sauce', 0], ['Catsup & Mayo', 0]]],
];
async function seedIfNeeded() {
  if (await DB.getMeta('seeded')) return;
  const cats = [], items = [];
  SEED.forEach(([id, name, list], ci) => {
    cats.push({ id, name, sort: ci + 1 });
    list.forEach(([n, price], i) => items.push({ id: `${id}-${i + 1}`, name: n, price: price * 100, categoryId: id, sort: i + 1 }));
  });
  const t = DB.db.transaction(['categories', 'menu', 'meta'], 'readwrite');
  cats.forEach((c) => t.objectStore('categories').put(c));
  items.forEach((m) => t.objectStore('menu').put(m));
  t.objectStore('meta').put({ key: 'seeded', value: true });
  await txDone(t);
}

/* ================= State ================= */
const S = {
  cats: [], menu: [], orders: [],
  cart: {}, customer: '', notes: '',
  tab: 'new', sheetOpen: false, busy: false,
  histQuery: '', histFilter: 'all', quickMode: 'set', flashId: null,
};
const menuById = () => new Map(S.menu.map((m) => [m.id, m]));
const catName = (id) => (S.cats.find((c) => c.id === id) || {}).name || '';
const sortedCats = () => S.cats.slice().sort((a, b) => a.sort - b.sort);
const itemsOf = (cid) => S.menu.filter((m) => m.categoryId === cid).sort((a, b) => a.sort - b.sort);
const orderById = (id) => S.orders.find((o) => o.id === id);
const activeOrders = () => S.orders.filter((o) => ACTIVE.includes(o.status)).sort((a, b) => a.id - b.id);

async function loadState() {
  [S.cats, S.menu, S.orders] = await Promise.all([DB.getAll('categories'), DB.getAll('menu'), DB.getAll('orders')]);
  const draft = await DB.getMeta('draft');
  if (draft) { S.cart = draft.cart || {}; S.customer = draft.customer || ''; S.notes = draft.notes || ''; }
  cleanCart();
  try { S.quickMode = localStorage.getItem('bm-quickmode') === 'add' ? 'add' : 'set'; } catch (e) { /* ignore */ }
}
function cleanCart() {
  const ids = menuById();
  for (const id of Object.keys(S.cart)) {
    const q = S.cart[id];
    if (!ids.has(id) || !Number.isInteger(q) || q < 1) delete S.cart[id];
  }
}
let draftTimer = null;
function saveDraftSoon() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraftNow, 300);
}
function saveDraftNow() {
  clearTimeout(draftTimer);
  if (!DB.db) return Promise.resolve();
  return DB.setMeta('draft', { cart: S.cart, customer: S.customer, notes: S.notes }).catch(() => {});
}

/* ================= Cart math ================= */
function cartLines() {
  const m = menuById();
  return Object.entries(S.cart).map(([id, qty]) => (m.has(id) ? { item: m.get(id), qty } : null)).filter(Boolean);
}
const cartCount = () => cartLines().reduce((s, l) => s + l.qty, 0);
const cartTotal = () => cartLines().reduce((s, l) => s + l.item.price * l.qty, 0);
const orderTotal = (o) => o.items.reduce((s, i) => s + i.price * i.qty, 0);

/* ================= Modal ================= */
let modalKeyHandler = null;
function closeModalDom() {
  $('#modal-root').innerHTML = '';
  if (modalKeyHandler) { document.removeEventListener('keydown', modalKeyHandler); modalKeyHandler = null; }
  if (!S.sheetOpen) document.body.classList.remove('noscroll');
}
function openModal({ title, body, buttons, onOpen }) {
  return new Promise((resolve) => {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <h2>${esc(title)}</h2><div class="modal-body">${body || ''}</div><div class="modal-error" hidden></div>
      <div class="modal-actions">${buttons.map((b, i) => `<button type="button" class="btn ${b.cls || ''}" data-mb="${i}">${esc(b.label)}</button>`).join('')}</div></div></div>`;
    document.body.classList.add('noscroll');
    const modal = $('.modal', root);
    const finish = (v) => { closeModalDom(); resolve(v); };
    buttons.forEach((b, i) => {
      $(`[data-mb="${i}"]`, root).addEventListener('click', () => {
        const r = b.onClick ? b.onClick(modal) : undefined;
        if (r && r.error) { const e = $('.modal-error', modal); e.textContent = r.error; e.hidden = false; return; }
        finish(r && 'value' in r ? r.value : b.value);
      });
    });
    $('.modal-backdrop', root).addEventListener('click', (e) => { if (e.target.classList.contains('modal-backdrop')) finish(null); });
    modalKeyHandler = (e) => { if (e.key === 'Escape') finish(null); };
    document.addEventListener('keydown', modalKeyHandler);
    if (onOpen) onOpen(modal);
  });
}
const confirmModal = (title, bodyHTML, okLabel, okCls) => openModal({
  title, body: bodyHTML,
  buttons: [{ label: 'Cancel', value: false }, { label: okLabel, cls: okCls || 'primary', value: true }],
});

/* ================= Navigation ================= */
const TABS = ['new', 'hub', 'history', 'menu'];
async function go(tab) {
  await flushPending();
  if (location.hash === '#' + tab) render(); else location.hash = '#' + tab;
}
function tabFromHash() { const h = location.hash.replace('#', ''); return TABS.includes(h) ? h : 'new'; }
window.addEventListener('hashchange', () => { flushPending().then(() => { S.tab = tabFromHash(); closeSheet(true); render(); }); });

function render() {
  S.tab = tabFromHash();
  $$('.nav-btn').forEach((b) => { if (b.dataset.tab === S.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  const v = $('#view');
  if (S.tab === 'new') renderNew(v);
  else if (S.tab === 'hub') renderHub(v);
  else if (S.tab === 'history') renderHistory(v);
  else renderMenu(v);
  renderCartbar();
  updateHubBadge();
  window.scrollTo(0, 0);
}
function updateHubBadge() {
  const n = activeOrders().length, b = $('#hub-badge');
  b.textContent = n; b.hidden = n === 0;
}

/* ================= NEW ORDER ================= */
function renderNew(v) {
  const cats = sortedCats();
  v.innerHTML = `
    <div class="page-head"><h1>New Order</h1><p class="sub">Tap items to add. Payment is taken later in Order Hub.</p></div>
    <div class="searchrow"><input id="new-search" type="search" placeholder="Search menu…" autocomplete="off" aria-label="Search menu"></div>
    <div class="catbar"><div class="chips">${cats.map((c) => `<button type="button" class="chip" data-act="cat" data-id="${esc(c.id)}">${esc(c.name)}</button>`).join('')}</div></div>
    <div id="menu-sections">${cats.map((c) => {
      const items = itemsOf(c.id);
      return `<section class="pcat" id="cat-${esc(c.id)}" data-cat="${esc(c.id)}"><h2>${esc(c.name)}</h2>
        ${items.length ? `<div class="grid">${items.map(tileHTML).join('')}</div>` : '<p class="sub">No products yet. Add some in Menu &amp; Prices.</p>'}</section>`;
    }).join('') || '<div class="empty">The menu is empty. Add categories and products in Menu &amp; Prices.</div>'}</div>`;
}
function tileHTML(m) {
  const q = S.cart[m.id] || 0;
  return `<button type="button" class="tile${q ? ' in' : ''}" data-act="add" data-id="${esc(m.id)}" data-name="${esc(m.name.toLowerCase())}">
    <span class="t-name">${esc(m.name)}</span><span class="t-price">${fmt(m.price)}</span>${q ? `<span class="t-qty">${q}</span>` : ''}</button>`;
}
function updateTile(id) {
  const el = $(`.tile[data-id="${cssEsc(id)}"]`);
  if (!el) return;
  const q = S.cart[id] || 0;
  el.classList.toggle('in', q > 0);
  let b = $('.t-qty', el);
  if (q > 0) { if (!b) { b = document.createElement('span'); b.className = 't-qty'; el.appendChild(b); } b.textContent = q; }
  else if (b) b.remove();
}
function filterMenu(q) {
  q = q.trim().toLowerCase();
  $$('.pcat').forEach((sec) => {
    let any = false;
    $$('.tile', sec).forEach((t) => { const show = !q || t.dataset.name.includes(q); t.hidden = !show; if (show) any = true; });
    sec.hidden = !!q && !any;
  });
}
function renderCartbar() {
  const bar = $('#cartbar');
  if (S.tab !== 'new') { bar.hidden = true; return; }
  bar.hidden = false;
  const n = cartCount();
  if (!n) { bar.className = 'cartbar empty'; bar.disabled = true; bar.innerHTML = 'Tap menu items to build the order'; }
  else { bar.className = 'cartbar'; bar.disabled = false; bar.innerHTML = `<span class="cb-count">${n}</span><span class="cb-label">View order</span><strong>${fmt(cartTotal())}</strong>`; }
}
function addToCart(id, delta) {
  const m = menuById().get(id);
  if (!m) return;
  const q = Math.min(999, (S.cart[id] || 0) + delta);
  if (q < 1) delete S.cart[id]; else S.cart[id] = q;
  updateTile(id); renderCartbar(); saveDraftSoon();
}

/* ---- Cart sheet ---- */
function openSheet() {
  if (!cartCount()) return;
  S.sheetOpen = true;
  document.body.classList.add('noscroll');
  renderSheet();
}
function closeSheet(silent) {
  S.sheetOpen = false;
  $('#sheet-root').innerHTML = '';
  if (!$('#modal-root').innerHTML) document.body.classList.remove('noscroll');
  if (!silent) renderCartbar();
}
function lineHTML(l) {
  const m = l.item;
  return `<div class="line" data-line="${esc(m.id)}">
    <div class="l-name">${esc(m.name)}<small>${fmt(m.price)} each</small></div>
    <div class="l-total" data-lt>${fmt(m.price * l.qty)}</div>
    <div class="l-ctrl stepper"><button type="button" data-act="dec" data-id="${esc(m.id)}" aria-label="Decrease">−</button>
      <input class="qty-input" data-act="qty" data-id="${esc(m.id)}" inputmode="numeric" value="${l.qty}" aria-label="Quantity">
      <button type="button" data-act="inc" data-id="${esc(m.id)}" aria-label="Increase">+</button></div>
    <button type="button" class="icon-btn danger" data-act="rm" data-id="${esc(m.id)}" aria-label="Remove ${esc(m.name)}">🗑</button></div>`;
}
function renderSheet() {
  const lines = cartLines();
  if (!lines.length) { closeSheet(); return; }
  $('#sheet-root').innerHTML = `<div class="sheet-backdrop" data-act="closesheet"></div>
  <section class="sheet" role="dialog" aria-label="Current order">
    <header><h2>Current Order</h2><button type="button" class="icon-btn" data-act="closesheet" aria-label="Close">✕</button></header>
    <div class="sheet-body">
      <div id="cart-lines">${lines.map(lineHTML).join('')}</div>
      <label class="field">Customer name (optional)<input id="cust" data-act="cust" maxlength="60" autocomplete="off" value="${esc(S.customer)}"></label>
      <label class="field">Order notes (optional)<textarea id="notes" data-act="notes" rows="2" maxlength="300">${esc(S.notes)}</textarea></label>
    </div>
    <footer>
      <div class="totals">
        <div class="row sub"><span>Items</span><span id="t-count">${cartCount()}</span></div>
        <div class="row sub"><span>Subtotal</span><span id="t-sub">${fmt(cartTotal())}</span></div>
        <div class="row grand"><span>Grand Total</span><strong id="t-grand">${fmt(cartTotal())}</strong></div>
      </div>
      <div class="foot-actions">
        <button type="button" class="btn danger-outline" data-act="clearcart">Clear</button>
        <button type="button" class="btn primary big" data-act="confirm">Confirm Order</button>
      </div>
      <p class="hint">Saved as UNPAID. Collect payment later in Order Hub.</p>
    </footer></section>`;
}
function refreshSheetTotals() {
  $('#t-count') && ($('#t-count').textContent = cartCount());
  $('#t-sub') && ($('#t-sub').textContent = fmt(cartTotal()));
  $('#t-grand') && ($('#t-grand').textContent = fmt(cartTotal()));
}
function refreshLine(id) {
  const line = $(`.line[data-line="${cssEsc(id)}"]`);
  const m = menuById().get(id);
  if (!line || !m) return;
  const q = S.cart[id] || 0;
  $('.qty-input', line).value = q;
  $('[data-lt]', line).textContent = fmt(m.price * q);
}
function changeQty(id, delta) {
  const cur = S.cart[id] || 0;
  const q = Math.max(1, Math.min(999, cur + delta));
  if (q === cur) return;
  S.cart[id] = q;
  updateTile(id); refreshLine(id); refreshSheetTotals(); renderCartbar(); saveDraftSoon();
}
function removeLine(id) {
  delete S.cart[id];
  updateTile(id); saveDraftSoon();
  if (!cartCount()) { closeSheet(); } else { renderSheet(); renderCartbar(); }
}
async function clearCart() {
  const ok = await confirmModal('Clear this order?', '<p>All items in the current order will be removed.</p>', 'Clear', 'danger');
  if (!ok) return;
  S.cart = {}; S.customer = ''; S.notes = '';
  closeSheet(); saveDraftNow(); render();
}
async function confirmOrder() {
  if (S.busy) return;
  const lines = cartLines();
  if (!lines.length) return;
  S.busy = true;
  try {
    const items = lines.map((l) => ({ itemId: l.item.id, name: l.item.name, category: catName(l.item.categoryId), price: l.item.price, qty: l.qty }));
    const total = items.reduce((s, i) => s + i.price * i.qty, 0);
    const now = Date.now();
    const pay = computePay(total, null);
    const order = await DB.createOrder({
      createdAt: now, updatedAt: now, customer: S.customer.trim(), notes: S.notes.trim(),
      items, total, status: 'Confirmed',
      cashReceived: null, change: 0, balance: total, payStatus: total === 0 ? 'PAID' : 'UNPAID', paymentUpdatedAt: null, closedAt: null,
    });
    void pay;
    S.orders.push(order);
    S.cart = {}; S.customer = ''; S.notes = '';
    await saveDraftNow();
    closeSheet(true);
    render();
    const choice = await openModal({
      title: 'Order saved',
      body: `<div class="bignum"><div class="n">#${order.id}</div></div>
        <p style="text-align:center"><span class="badge pay-${order.payStatus}">${PAY_LABEL[order.payStatus]}</span></p>
        <p style="text-align:center">Total <strong>${fmt(order.total)}</strong></p>
        <p style="text-align:center">It is now in Order Hub. Enter the customer's cash there when they pay.</p>`,
      buttons: [{ label: 'Next order', value: 'new' }, { label: 'Open Order Hub', cls: 'primary', value: 'hub' }],
    });
    if (choice === 'hub') { S.flashId = order.id; await go('hub'); }
  } catch (err) {
    console.error(err);
    toast('Could not save the order: ' + err.message, 'err');
  } finally { S.busy = false; }
}

/* ================= ORDER CARDS ================= */
function payResultHTML(total, p) {
  let box;
  if (p.status === 'PAID') {
    box = `<div class="result paid"><div class="r-label">Change</div><div class="r-big">${fmt(p.change)}</div><div class="r-small">PAID${p.change === 0 ? ' — exact amount' : ''}</div></div>`;
  } else if (p.status === 'PARTIAL') {
    box = `<div class="result partial"><div class="r-label">Remaining balance</div><div class="r-big">${fmt(p.balance)}</div><div class="r-small">PARTIALLY PAID</div></div>`;
  } else {
    box = `<div class="result unpaid"><div class="r-label">Amount due</div><div class="r-big">${fmt(total)}</div><div class="r-small">UNPAID — enter cash received</div></div>`;
  }
  return `<div class="rline"><span>Order total</span><strong>${fmt(total)}</strong></div>
    <div class="rline"><span>Cash received</span><strong>${p.cash == null ? '—' : fmt(p.cash)}</strong></div>${box}`;
}
function itemsHTML(o) {
  return `<ul class="items">${o.items.map((i) => `<li><span class="q">${i.qty}×</span><span>${esc(i.name)}${i.qty > 1 ? `<small>${fmt(i.price)} each</small>` : ''}</span><span class="p">${fmt(i.price * i.qty)}</span></li>`).join('')}</ul>`;
}
function payBlockHTML(o) {
  const p = computePay(o.total, o.cashReceived);
  return `<section class="pay" data-pay="${o.id}">
    <div class="pay-head"><h3>Payment</h3><span class="save-ind" id="save-${o.id}"></span></div>
    <label class="cash-label" for="cash-${o.id}">Cash received (₱)</label>
    <input id="cash-${o.id}" class="cash-input" data-act="cash" data-id="${o.id}" type="text" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${esc(centsToInput(o.cashReceived))}">
    <div class="quick">${QUICK.map((a) => `<button type="button" class="qbtn" data-act="quick" data-id="${o.id}" data-amt="${a}">₱${a.toLocaleString('en-US')}</button>`).join('')}
      <button type="button" class="qbtn exact" data-act="exact" data-id="${o.id}">Exact</button></div>
    <div class="pay-result" id="res-${o.id}">${payResultHTML(o.total, p)}</div>
    <button type="button" class="btn danger-outline clear" data-act="clearpay" data-id="${o.id}">Clear Payment</button>
  </section>`;
}
function paySummaryHTML(o) {
  const p = computePay(o.total, o.cashReceived);
  return `<div class="pay"><div class="pay-head"><h3>Payment</h3><span class="badge pay-${o.payStatus}">${PAY_LABEL[o.payStatus]}</span></div>
    <div class="rline"><span>Total</span><strong>${fmt(o.total)}</strong></div>
    <div class="rline"><span>Cash received</span><strong>${o.cashReceived == null ? '—' : fmt(o.cashReceived)}</strong></div>
    <div class="rline"><span>Change</span><strong>${fmt(p.change)}</strong></div>
    <div class="rline"><span>Balance</span><strong>${fmt(p.balance)}</strong></div></div>`;
}
function cardHTML(o, history) {
  return `<article class="order-card st-${o.status}" id="order-${o.id}" data-order="${o.id}">
    <div class="oc-head"><div><span class="ono">Order #${o.id}</span><span class="otime">${fmtDate(o.createdAt)}</span></div>
      <div class="badges"><span class="badge st-${o.status}" data-st-badge>${o.status}</span><span class="badge pay-${o.payStatus}" data-pay-badge>${PAY_LABEL[o.payStatus]}</span></div></div>
    ${o.customer ? `<p class="cust">👤 ${esc(o.customer)}</p>` : ''}
    ${o.notes ? `<p class="note">📝 ${esc(o.notes)}</p>` : ''}
    ${itemsHTML(o)}
    <div class="total-row"><span>Total</span><strong>${fmt(o.total)}</strong></div>
    ${history ? paySummaryHTML(o) : payBlockHTML(o)}
    ${history
      ? `<p class="otime" style="margin-top:8px">${o.status === 'Cancelled' ? 'Cancelled' : 'Completed'}: ${fmtDate(o.closedAt || o.updatedAt)}</p>
         <div class="hist-actions"><button type="button" class="btn" data-act="reopen" data-id="${o.id}">Reopen</button><button type="button" class="btn danger-outline" data-act="delete" data-id="${o.id}">Delete</button></div>`
      : `<div class="statusbar" role="group" aria-label="Order status">${STATUSES.map((s) => `<button type="button" class="seg st-${s}${o.status === s ? ' on' : ''}" data-act="status" data-id="${o.id}" data-status="${s}">${s}</button>`).join('')}</div>
         <div class="card-actions" style="grid-template-columns:1fr"><button type="button" class="btn danger-outline" data-act="delete" data-id="${o.id}">Delete Order</button></div>`}
  </article>`;
}

/* ================= ORDER HUB ================= */
function renderHub(v) {
  const list = activeOrders();
  const due = list.reduce((s, o) => s + computePay(o.total, o.cashReceived).balance, 0);
  v.innerHTML = `<div class="page-head"><h1>Order Hub</h1><p class="sub">${list.length} active order${list.length === 1 ? '' : 's'} · oldest first${list.length ? ` · ${fmt(due)} still to collect` : ''}</p></div>
    <div class="quickmode"><span>Quick cash buttons:</span><div class="seg-group">
      <button type="button" class="seg${S.quickMode === 'set' ? ' on' : ''}" data-act="qmode" data-mode="set">Set amount</button>
      <button type="button" class="seg${S.quickMode === 'add' ? ' on' : ''}" data-act="qmode" data-mode="add">Add to amount</button></div></div>
    <div id="hub-list">${list.length ? list.map((o) => cardHTML(o, false)).join('') : hubEmptyHTML()}</div>`;
  if (S.flashId != null) {
    const el = $(`#order-${S.flashId}`);
    if (el) { el.classList.add('flash'); el.scrollIntoView({ block: 'center' }); }
    S.flashId = null;
  }
}
const hubEmptyHTML = () => `<div class="empty"><p>No active orders.</p><button type="button" class="btn primary" data-act="nav" data-tab="new">Create an order</button></div>`;
function replaceCard(id) {
  const o = orderById(id), el = $(`#order-${id}`);
  if (!el) return;
  if (!o) { el.remove(); }
  else if (S.tab === 'hub' && ACTIVE.includes(o.status)) el.outerHTML = cardHTML(o, false);
  else if (S.tab === 'history' && !ACTIVE.includes(o.status)) el.outerHTML = cardHTML(o, true);
  else el.remove();
  if (S.tab === 'hub' && !$('#hub-list .order-card')) $('#hub-list').innerHTML = hubEmptyHTML();
  updateHubBadge();
}

/* ---- Payment handling ---- */
const pending = new Map(); // orderId -> {cents, timer}
function livePay(order, cents) {
  const p = computePay(order.total, cents);
  const res = $(`#res-${order.id}`);
  if (res) res.innerHTML = payResultHTML(order.total, p);
  const card = $(`#order-${order.id}`);
  if (card) {
    const b = $('[data-pay-badge]', card);
    if (b) { b.className = 'badge pay-' + p.status; b.textContent = PAY_LABEL[p.status]; }
  }
  const si = $(`#save-${order.id}`);
  if (si) { si.textContent = 'Saving…'; si.className = 'save-ind'; }
  return p;
}
function scheduleSave(id, cents) {
  const prev = pending.get(id);
  if (prev) clearTimeout(prev.timer);
  const entry = { cents, timer: setTimeout(() => { flushOne(id); }, 350) };
  pending.set(id, entry);
}
async function flushOne(id) {
  const e = pending.get(id);
  if (!e) return;
  clearTimeout(e.timer);
  pending.delete(id);
  await savePayment(id, e.cents);
}
async function flushPending() {
  await Promise.all(Array.from(pending.keys()).map(flushOne));
}
async function savePayment(id, cents) {
  const o = orderById(id);
  if (!o) return;
  const p = computePay(o.total, cents);
  o.cashReceived = p.cash; o.change = p.change; o.balance = p.balance; o.payStatus = p.status; o.paymentUpdatedAt = Date.now(); o.updatedAt = Date.now();
  try {
    await DB.put('orders', o);
    const si = $(`#save-${id}`);
    if (si) { si.textContent = 'Saved ✓'; si.className = 'save-ind saved'; }
  } catch (err) {
    console.error(err);
    toast('Could not save payment: ' + err.message, 'err');
  }
}
function setCash(id, cents, immediate) {
  const o = orderById(id);
  if (!o) return;
  const input = $(`#cash-${id}`);
  if (input) input.value = centsToInput(cents);
  livePay(o, cents);
  o.cashReceived = cents; // keep memory in sync for instant re-render
  const p = computePay(o.total, cents);
  o.change = p.change; o.balance = p.balance; o.payStatus = p.status;
  if (immediate) { pending.delete(id); return savePayment(id, cents); }
  scheduleSave(id, cents);
}
function onCashInput(input) {
  const id = Number(input.dataset.id);
  let val = input.value.replace(/[^0-9.]/g, '');
  const dot = val.indexOf('.');
  if (dot !== -1) val = val.slice(0, dot + 1) + val.slice(dot + 1).replace(/\./g, '').slice(0, 2);
  if (val.replace('.', '').length > 11) val = val.slice(0, 11);
  if (val !== input.value) input.value = val;
  const cents = val === '' || val === '.' ? null : parseCents(val);
  setCash(id, cents, false);
}
function quickCash(id, amt) {
  const o = orderById(id); if (!o) return;
  const add = amt * 100;
  const cur = S.quickMode === 'add' ? (o.cashReceived || 0) : 0;
  setCash(id, cur + add, true);
}
async function clearPayment(id) {
  setCash(id, null, true);
  toast('Payment cleared');
}

/* ---- Status / delete ---- */
async function setStatus(id, status) {
  await flushPending();
  const o = orderById(id);
  if (!o || o.status === status) return;
  if (status === 'Cancelled') {
    const ok = await confirmModal(`Cancel Order #${id}?`, '<p>The order will move to History as Cancelled. You can reopen it later.</p>', 'Cancel order', 'danger');
    if (!ok) return;
  } else if (status === 'Completed' && o.payStatus !== 'PAID') {
    const p = computePay(o.total, o.cashReceived);
    const ok = await confirmModal(`Complete Order #${id}?`, `<p>This order is <strong>${PAY_LABEL[o.payStatus]}</strong>${p.balance ? ` — balance <strong>${fmt(p.balance)}</strong>` : ''}.</p><p>Complete it anyway?</p>`, 'Complete anyway', 'primary');
    if (!ok) return;
  }
  o.status = status; o.updatedAt = Date.now();
  o.closedAt = (status === 'Completed' || status === 'Cancelled') ? Date.now() : null;
  try { await DB.put('orders', o); } catch (err) { toast('Could not save: ' + err.message, 'err'); return; }
  replaceCard(id);
  if (!ACTIVE.includes(status)) toast(`Order #${id} moved to History`, 'ok');
}
async function reopenOrder(id) {
  const o = orderById(id); if (!o) return;
  o.status = 'Confirmed'; o.closedAt = null; o.updatedAt = Date.now();
  await DB.put('orders', o);
  replaceCard(id);
  if (S.tab === 'history' && !$('#hist-list .order-card')) renderHistoryList();
  updateHubBadge();
  toast(`Order #${id} reopened in Order Hub`, 'ok');
}
async function deleteOrder(id) {
  await flushPending();
  const o = orderById(id); if (!o) return;
  const ok = await confirmModal(`Delete Order #${id}?`,
    `<p>This permanently removes the order and its payment record (${fmt(o.total)}).</p><p>Order number #${id} will <strong>not</strong> be reused.</p>`, 'Delete', 'danger');
  if (!ok) return;
  try { await DB.del('orders', id); } catch (err) { toast('Could not delete: ' + err.message, 'err'); return; }
  S.orders = S.orders.filter((x) => x.id !== id);
  pending.delete(id);
  if (S.tab === 'history') { renderHistoryList(); } else replaceCard(id);
  updateHubBadge();
  toast(`Order #${id} deleted`);
}

/* ================= HISTORY ================= */
function renderHistory(v) {
  v.innerHTML = `<div class="page-head"><h1>History</h1><p class="sub">Completed and cancelled orders</p></div>
    <div class="searchrow"><input id="hist-search" type="search" placeholder="Search order number or customer…" autocomplete="off" value="${esc(S.histQuery)}" aria-label="Search history"></div>
    <div class="chips">${['all', 'Completed', 'Cancelled'].map((f) => `<button type="button" class="chip${S.histFilter === f ? ' on' : ''}" data-act="histfilter" data-f="${f}">${f === 'all' ? 'All' : f}</button>`).join('')}</div>
    <div id="hist-list"></div>`;
  renderHistoryList();
}
function historyOrders() {
  const q = S.histQuery.trim().toLowerCase().replace(/^#/, '');
  return S.orders.filter((o) => !ACTIVE.includes(o.status))
    .filter((o) => S.histFilter === 'all' || o.status === S.histFilter)
    .filter((o) => !q || String(o.id).includes(q) || (o.customer || '').toLowerCase().includes(q))
    .sort((a, b) => b.id - a.id);
}
function renderHistoryList() {
  const list = historyOrders(), el = $('#hist-list');
  if (!el) return;
  el.innerHTML = list.length ? list.map((o) => cardHTML(o, true)).join('')
    : `<div class="empty">${S.histQuery ? 'No orders match your search.' : 'No completed or cancelled orders yet.'}</div>`;
}

/* ================= MENU & PRICES ================= */
async function renderMenu(v) {
  const cats = sortedCats();
  const nextNo = Math.max((await DB.getMeta('lastOrderNo')) || 0, ...S.orders.map((o) => o.id)) + 1;
  const lastBackup = await DB.getMeta('lastBackupAt');
  let persisted = 'unknown';
  try { if (navigator.storage && navigator.storage.persisted) persisted = (await navigator.storage.persisted()) ? 'yes' : 'no'; } catch (e) { /* ignore */ }
  if (S.tab !== 'menu') return;
  v.innerHTML = `<div class="page-head"><h1>Menu &amp; Prices</h1><p class="sub">Changes affect new orders only. Past orders keep their original names and prices.</p></div>
    <div class="toolbar"><button type="button" class="btn primary" data-act="addprod">+ Add product</button><button type="button" class="btn" data-act="addcat">+ Add category</button></div>
    ${cats.map((c) => {
      const items = itemsOf(c.id);
      return `<section class="mcat"><header><h3>${esc(c.name)}</h3><div><button type="button" class="btn small" data-act="rencat" data-id="${esc(c.id)}">Rename</button> <button type="button" class="btn small danger-outline" data-act="delcat" data-id="${esc(c.id)}">Delete</button></div></header>
        ${items.map((m) => `<div class="mrow"><span class="m-name">${esc(m.name)}</span><span class="m-price">${fmt(m.price)}</span>
          <span><button type="button" class="icon-btn" data-act="editprod" data-id="${esc(m.id)}" aria-label="Edit ${esc(m.name)}">✏️</button> <button type="button" class="icon-btn danger" data-act="rmprod" data-id="${esc(m.id)}" aria-label="Remove ${esc(m.name)}">🗑</button></span></div>`).join('') || '<p class="sub">No products in this category.</p>'}
        ${c.id === 'sauces' ? '<p class="sub">Sauces start at ₱0.00. Tap ✏️ to set a price if you charge for them.</p>' : ''}
      </section>`;
    }).join('')}
    <div class="panel"><h3>Backup &amp; Restore</h3>
      <p>Your data is stored only on this device. Export a backup regularly and keep it safe (e.g. Google Drive or send to yourself).</p>
      <p class="sub">Last backup: ${lastBackup ? fmtDate(lastBackup) : 'never'}</p>
      <button type="button" class="btn dark" data-act="export">Export backup (JSON)</button>
      <button type="button" class="btn" data-act="import">Import backup…</button>
      <input type="file" id="import-file" accept=".json,application/json" hidden></div>
    <div class="panel"><h3>About this app</h3>
      <div class="kv"><span>Version</span><strong>${APP_VERSION}</strong></div>
      <div class="kv"><span>Next order number</span><strong>#${nextNo}</strong></div>
      <div class="kv"><span>Saved orders</span><strong>${S.orders.length}</strong></div>
      <div class="kv"><span>Protected storage</span><strong>${persisted}</strong></div>
      <p>There is <strong>no online sync</strong>. Each phone keeps its own separate data. To move data to another phone, use Export / Import.</p></div>`;
}
const catOptions = (sel) => sortedCats().map((c) => `<option value="${esc(c.id)}"${c.id === sel ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
async function productForm(item) {
  if (!S.cats.length) { toast('Add a category first', 'err'); return; }
  const editing = !!item;
  const r = await openModal({
    title: editing ? 'Edit product' : 'Add product',
    body: `<label class="field">Name<input id="pf-name" maxlength="60" value="${esc(editing ? item.name : '')}" autocomplete="off"></label>
      <label class="field">Price (₱)<input id="pf-price" inputmode="decimal" value="${editing ? esc(centsToInput(item.price)) : ''}" placeholder="0.00" autocomplete="off"></label>
      <label class="field">Category<select id="pf-cat">${catOptions(editing ? item.categoryId : (S.cats[0] || {}).id)}</select></label>`,
    buttons: [{ label: 'Cancel', value: null }, {
      label: 'Save', cls: 'primary',
      onClick: (m) => {
        const name = $('#pf-name', m).value.trim();
        const price = parseCents($('#pf-price', m).value);
        if (!name) return { error: 'Please enter a name.' };
        if (price == null) return { error: 'Please enter a valid price (0 or more).' };
        return { value: { name, price, categoryId: $('#pf-cat', m).value } };
      },
    }],
  });
  if (!r) return;
  if (editing) {
    if (r.categoryId !== item.categoryId) item.sort = Math.max(0, ...itemsOf(r.categoryId).map((m) => m.sort)) + 1;
    Object.assign(item, r);
    await DB.put('menu', item);
  } else {
    const m = { id: newId('p'), name: r.name, price: r.price, categoryId: r.categoryId, sort: Math.max(0, ...itemsOf(r.categoryId).map((x) => x.sort)) + 1 };
    S.menu.push(m);
    await DB.put('menu', m);
  }
  toast('Saved', 'ok'); render();
}
async function removeProduct(id) {
  const m = menuById().get(id); if (!m) return;
  const ok = await confirmModal('Remove product?', `<p><strong>${esc(m.name)}</strong> will be removed from the menu.</p><p>Past orders keep their original item names and prices.</p>`, 'Remove', 'danger');
  if (!ok) return;
  await DB.del('menu', id);
  S.menu = S.menu.filter((x) => x.id !== id);
  delete S.cart[id]; saveDraftSoon();
  toast('Product removed'); render();
}
async function categoryForm(cat) {
  const r = await openModal({
    title: cat ? 'Rename category' : 'Add category',
    body: `<label class="field">Category name<input id="cf-name" maxlength="60" value="${esc(cat ? cat.name : '')}" autocomplete="off"></label>`,
    buttons: [{ label: 'Cancel', value: null }, { label: 'Save', cls: 'primary', onClick: (m) => { const n = $('#cf-name', m).value.trim(); return n ? { value: n } : { error: 'Please enter a name.' }; } }],
  });
  if (!r) return;
  if (cat) { cat.name = r; await DB.put('categories', cat); }
  else { const c = { id: newId('c'), name: r, sort: Math.max(0, ...S.cats.map((x) => x.sort)) + 1 }; S.cats.push(c); await DB.put('categories', c); }
  toast('Saved', 'ok'); render();
}
async function deleteCategory(id) {
  const c = S.cats.find((x) => x.id === id); if (!c) return;
  if (itemsOf(id).length) { await openModal({ title: 'Category not empty', body: '<p>Move or remove its products first, then delete the category.</p>', buttons: [{ label: 'OK', cls: 'primary', value: true }] }); return; }
  const ok = await confirmModal('Delete category?', `<p><strong>${esc(c.name)}</strong> will be deleted.</p>`, 'Delete', 'danger');
  if (!ok) return;
  await DB.del('categories', id);
  S.cats = S.cats.filter((x) => x.id !== id);
  toast('Category deleted'); render();
}

/* ================= BACKUP / RESTORE ================= */
async function buildBackup() {
  const [categories, menu, orders, last] = await Promise.all([DB.getAll('categories'), DB.getAll('menu'), DB.getAll('orders'), DB.getMeta('lastOrderNo')]);
  const lastOrderNo = Math.max(last || 0, ...orders.map((o) => o.id));
  return { app: 'burger-machine-pos', schema: 1, appVersion: APP_VERSION, exportedAt: new Date().toISOString(), lastOrderNo, categories, menu, orders };
}
function downloadJSON(obj) {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  const name = `burger-machine-backup-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`;
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return name;
}
async function exportBackup() {
  const b = await buildBackup();
  const name = downloadJSON(b);
  await DB.setMeta('lastBackupAt', Date.now());
  toast('Backup saved: ' + name, 'ok');
  if (S.tab === 'menu') render();
}
function validateBackup(o) {
  const isInt = Number.isInteger;
  if (!o || o.app !== 'burger-machine-pos') throw new Error('This is not a Burger Machine POS backup file.');
  if (!Array.isArray(o.categories) || !Array.isArray(o.menu) || !Array.isArray(o.orders)) throw new Error('Backup file is missing data.');
  o.categories.forEach((c) => { if (typeof c.id !== 'string' || typeof c.name !== 'string') throw new Error('Backup has an invalid category.'); c.sort = isInt(c.sort) ? c.sort : 0; });
  o.menu.forEach((m) => { if (typeof m.id !== 'string' || typeof m.name !== 'string' || !isInt(m.price) || m.price < 0) throw new Error('Backup has an invalid product.'); m.sort = isInt(m.sort) ? m.sort : 0; });
  o.orders.forEach((r) => {
    if (!isInt(r.id) || r.id < 1 || !Array.isArray(r.items) || !isInt(r.total) || !STATUSES.includes(r.status)) throw new Error('Backup has an invalid order.');
    r.items.forEach((i) => { if (!isInt(i.price) || !isInt(i.qty) || typeof i.name !== 'string') throw new Error('Backup has an invalid order item.'); });
    const p = computePay(r.total, r.cashReceived == null ? null : r.cashReceived);
    r.change = p.change; r.balance = p.balance; r.payStatus = p.status;
  });
  return o;
}
async function importBackup(file) {
  let data;
  try { data = validateBackup(JSON.parse(await file.text())); }
  catch (err) { await openModal({ title: 'Cannot import', body: `<p>${esc(err instanceof SyntaxError ? 'That file is not valid JSON.' : err.message)}</p><p>Your current data was not changed.</p>`, buttons: [{ label: 'OK', cls: 'primary', value: true }] }); return; }
  const ok = await openModal({
    title: 'Replace all data?',
    body: `<p>This will <strong>replace</strong> everything on this device with the backup:</p>
      <div class="kv"><span>Backup orders</span><strong>${data.orders.length}</strong></div>
      <div class="kv"><span>Backup products</span><strong>${data.menu.length}</strong></div>
      <div class="kv"><span>Backup date</span><strong>${data.exportedAt ? esc(fmtDate(Date.parse(data.exportedAt))) : 'unknown'}</strong></div>
      <div class="kv"><span>Current orders (will be replaced)</span><strong>${S.orders.length}</strong></div>
      <p>Order numbers never go backwards: new orders continue after the highest number ever used.</p>
      <label class="check"><input type="checkbox" id="imp-safe" checked> Download a backup of my current data first</label>`,
    buttons: [{ label: 'Cancel', value: false }, { label: 'Replace data', cls: 'danger', onClick: (m) => ({ value: $('#imp-safe', m).checked ? 'safe' : 'go' }) }],
  });
  if (!ok) return;
  try {
    await flushPending();
    if (ok === 'safe') downloadJSON(await buildBackup());
    const cur = (await DB.getMeta('lastOrderNo')) || 0;
    const maxId = Math.max(0, ...S.orders.map((o) => o.id), ...data.orders.map((o) => o.id));
    const counter = Math.max(cur, maxId, Number.isInteger(data.lastOrderNo) ? data.lastOrderNo : 0);
    const t = DB.db.transaction(['categories', 'menu', 'orders', 'meta'], 'readwrite');
    ['categories', 'menu', 'orders'].forEach((s) => t.objectStore(s).clear());
    data.categories.forEach((c) => t.objectStore('categories').put(c));
    data.menu.forEach((m) => t.objectStore('menu').put(m));
    data.orders.forEach((o) => t.objectStore('orders').put(o));
    t.objectStore('meta').put({ key: 'lastOrderNo', value: counter });
    t.objectStore('meta').put({ key: 'seeded', value: true });
    await txDone(t);
    [S.cats, S.menu, S.orders] = await Promise.all([DB.getAll('categories'), DB.getAll('menu'), DB.getAll('orders')]);
    cleanCart(); await saveDraftNow();
    toast('Backup restored', 'ok');
    render();
  } catch (err) {
    console.error(err);
    toast('Restore failed: ' + err.message, 'err');
  }
}

/* ================= Events ================= */
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-act]');
  if (!t || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') return;
  const act = t.dataset.act, id = t.dataset.id;
  const num = Number(id);
  Promise.resolve().then(async () => {
    switch (act) {
      case 'nav': return go(t.dataset.tab);
      case 'add': return addToCart(id, 1);
      case 'cat': { const el = $(`#cat-${cssEsc(id)}`); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      case 'inc': return changeQty(id, 1);
      case 'dec': return changeQty(id, -1);
      case 'rm': return removeLine(id);
      case 'closesheet': return closeSheet();
      case 'clearcart': return clearCart();
      case 'confirm': return confirmOrder();
      case 'status': return setStatus(num, t.dataset.status);
      case 'delete': return deleteOrder(num);
      case 'reopen': return reopenOrder(num);
      case 'quick': return quickCash(num, Number(t.dataset.amt));
      case 'exact': { const o = orderById(num); if (o) setCash(num, o.total, true); return; }
      case 'clearpay': return clearPayment(num);
      case 'qmode': S.quickMode = t.dataset.mode; try { localStorage.setItem('bm-quickmode', S.quickMode); } catch (er) { /* ignore */ } $$('[data-act="qmode"]').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.quickMode)); return;
      case 'histfilter': S.histFilter = t.dataset.f; $$('[data-act="histfilter"]').forEach((b) => b.classList.toggle('on', b.dataset.f === S.histFilter)); return renderHistoryList();
      case 'addprod': return productForm(null);
      case 'editprod': return productForm(menuById().get(id));
      case 'rmprod': return removeProduct(id);
      case 'addcat': return categoryForm(null);
      case 'rencat': return categoryForm(S.cats.find((c) => c.id === id));
      case 'delcat': return deleteCategory(id);
      case 'export': return exportBackup();
      case 'import': return $('#import-file').click();
      default: return undefined;
    }
  }).catch((err) => { console.error(err); toast('Error: ' + err.message, 'err'); });
});
$('#cartbar').addEventListener('click', openSheet);

document.addEventListener('input', (e) => {
  const t = e.target;
  switch (t.dataset.act) {
    case 'cash': return onCashInput(t);
    case 'cust': S.customer = t.value; return saveDraftSoon();
    case 'notes': S.notes = t.value; return saveDraftSoon();
    default:
  }
  if (t.id === 'new-search') filterMenu(t.value);
  if (t.id === 'hist-search') { S.histQuery = t.value; renderHistoryList(); }
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.act === 'cash') { flushOne(Number(t.dataset.id)); const v = parseCents(t.value); if (v != null) t.value = centsToInput(v); }
  if (t.dataset.act === 'qty') {
    const id = t.dataset.id, n = parseInt(t.value, 10);
    if (Number.isInteger(n) && n >= 1 && n <= 999) { S.cart[id] = n; updateTile(id); renderCartbar(); saveDraftSoon(); }
    refreshLine(id); refreshSheetTotals();
  }
  if (t.id === 'import-file' && t.files && t.files[0]) { const f = t.files[0]; t.value = ''; importBackup(f); }
});
document.addEventListener('focusout', (e) => { if (e.target.dataset && e.target.dataset.act === 'cash') flushOne(Number(e.target.dataset.id)); });
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset && e.target.dataset.act === 'cash') e.target.blur(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { flushPending(); saveDraftNow(); } });
window.addEventListener('pagehide', () => { flushPending(); saveDraftNow(); });

/* ================= Service worker / updates ================= */
function setupServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  const showUpdate = (worker) => {
    const bar = $('#update-banner');
    bar.hidden = false;
    $('#update-btn').onclick = async () => { await flushPending(); await saveDraftNow(); worker.postMessage({ type: 'SKIP_WAITING' }); };
  };
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      if (!nw) return;
      nw.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdate(nw); });
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch((err) => console.warn('Service worker registration failed:', err));
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true; location.reload();
  });
}

/* ================= Init ================= */
async function init() {
  try {
    DB.db = await openDB();
    await seedIfNeeded();
    await loadState();
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* ignore */ }
  } catch (err) {
    console.error(err);
    $('#view').innerHTML = `<div class="fatal"><h2>Storage problem</h2><p>${esc(err.message)}</p><p>This app needs browser storage (IndexedDB) to save orders. Do not use a private/incognito window. Close other copies of the app and reload.</p></div>`;
    return;
  }
  S.tab = tabFromHash();
  render();
  setupServiceWorker();
  window.__BM_READY = true;
}
window.BM_TEST = { parseCents, fmt, computePay, centsToInput };
init();
})();
