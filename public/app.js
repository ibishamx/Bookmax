/* BookMax — PostEx + Trax + Flaship booking portal (browser). No build step. */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const pkToday = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
const pkDaysAgo = n => new Date(Date.now() + 5 * 3600e3 - n * 864e5).toISOString().slice(0, 10);
const NAME = { postex: 'PostEx', trax: 'Trax', flaship: 'Flaship' };
const COURIER_KEYS = ['postex', 'trax', 'flaship'];
const cbadge = c => `<span class="cbadge ${c}">${NAME[c] || c}</span>`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const state = {
  settings: null,
  meta: {
    postex: { cities: [], addresses: [], orderTypes: ['Normal', 'Reversed', 'Replacement', 'Overland'] },
    trax: { cities: [], addresses: [], productTypes: [], shippingModes: [] },
    flaship: { cities: [], addresses: [], couriers: [], services: {}, serviceTypes: [], options: [] },
  },
  cityIndex: { postex: new Map(), trax: new Map(), flaship: new Map() },
  rows: [], nextId: 1, filter: 'all', cfilter: '', search: '', stop: false, running: false,
  orders: [], ordSel: new Set(), ordSearch: '', ordCourier: 'postex',
  history: [], histSel: new Set(), histSearch: '', histBatch: '',
};

/* ---------------- API ---------------- */
async function api(method, url, body, opts = {}) {
  let res;
  try {
    res = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch (e) { const er = new Error('Network error — check your internet'); er.status = 0; throw er; }
  if (opts.raw && res.ok) return res;
  let data = null;
  try { data = await res.json(); } catch (_) {}
  if (res.status === 401 && !url.startsWith('/api/auth')) showAuth(false);
  if (!res.ok) { const e = new Error(data?.error || `Error ${res.status}`); e.status = res.status; e.data = data; throw e; }
  return data;
}
function toast(msg, kind = '') {
  const t = document.createElement('div'); t.className = `toast ${kind}`; t.textContent = msg;
  $('#toasts').appendChild(t); setTimeout(() => t.remove(), kind === 'bad' ? 6500 : 3500);
}
function modal(html) { $('#modal-body').innerHTML = html; $('#modal').classList.remove('hidden'); return $('#modal-body'); }
function closeModal() { if ($('#modal').dataset.lock) return; $('#modal').classList.add('hidden'); $('#modal-body').innerHTML = ''; }
$('#modal-x').onclick = closeModal;
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

/* ---------------- auth & boot ---------------- */
const authState = { signupNeedsCode: false };
async function boot() {
  let st;
  try { st = await api('GET', '/api/auth/state'); }
  catch (e) {
    if (e.data?.details?.setup === 'APP_SECRET' || /APP_SECRET/.test(e.message)) { $('#fatal-msg').textContent = e.message; $('#fatal').classList.remove('hidden'); return; }
    throw e;
  }
  authState.signupNeedsCode = st.signupNeedsCode;
  if (!st.loggedIn) return showAuth(!st.hasUsers);
  state.account = st.user;
  $('#auth').classList.add('hidden'); $('#app').classList.remove('hidden');
  restoreDraft();
  try { $('#wa-text').value = localStorage.getItem('bm2_wa_text:' + state.account) || ''; } catch (_) {}
  await loadSettings();
  route();
  await Promise.all(COURIER_KEYS.map(c => loadMeta(c)));
  setSingleCourier(state.settings.general.defaultCourier);
}
function setAuthMode(mode) {
  const signup = mode === 'signup';
  $(`#auth-mode [value=${mode}]`).checked = true;
  $$('.signup-only').forEach(el => el.classList.toggle('hidden', !signup || (el.classList.contains('code-only') && !authState.signupNeedsCode)));
  $('#auth-btn').textContent = signup ? 'Create account' : 'Sign in';
  $('#auth-sub').textContent = signup ? 'Your own account: your own PostEx & Trax keys, settings and orders.' : '';
  $('#auth-form').password.autocomplete = signup ? 'new-password' : 'current-password';
  $('#auth-err').textContent = '';
}
function showAuth(firstRun) {
  // leaving an account: forget everything that belonged to it on this screen
  state.account = null; state.settings = null; state.rows = []; state.history = []; state.orders = []; state.wa = [];
  state.ordSel.clear(); state.histSel.clear();
  $('#wa-text').value = ''; $('#wa-results').innerHTML = ''; $('#print-list').value = '';
  $('#single-results').className = 'muted'; $('#single-results').textContent = 'Nothing booked yet.';
  $('#ord-table tbody').innerHTML = ''; $('#hist-table tbody').innerHTML = ''; closeModal();
  $('#app').classList.add('hidden'); $('#auth').classList.remove('hidden');
  setAuthMode(firstRun ? 'signup' : 'login');
}
$('#auth-mode').addEventListener('change', e => setAuthMode(e.target.value));
$('#auth-form').addEventListener('submit', async e => {
  e.preventDefault(); $('#auth-err').textContent = '';
  const f = new FormData(e.target), signup = f.get('mode') === 'signup';
  if (signup && f.get('password') !== f.get('password2')) return ($('#auth-err').textContent = 'Passwords do not match');
  try {
    await api('POST', signup ? '/api/auth/signup' : '/api/auth/login', { username: f.get('username'), password: f.get('password'), code: f.get('code') });
    e.target.reset(); setAuthMode('login'); boot();
  } catch (err) { $('#auth-err').textContent = err.message; }
});
$('#logout').onclick = async () => { await api('POST', '/api/auth/logout'); location.hash = ''; showAuth(false); };

function route() {
  const v = (location.hash || '#bulk').slice(1);
  $$('.view').forEach(s => s.classList.toggle('active', s.id === 'view-' + v));
  $$('.side nav a').forEach(a => a.classList.toggle('active', a.dataset.view === v));
  if (v === 'settings') fillSettings();
  if (v === 'history' && !state.history.length) loadHistory();
}
window.addEventListener('hashchange', route);

/* ---------------- settings & meta ---------------- */
async function loadSettings() {
  state.settings = await api('GET', '/api/settings');
  const s = state.settings;
  refPlaceholder();
  const active = COURIER_KEYS.filter(c => s[c].keySet);
  $('#env-badges').innerHTML = `<span class="acct">👤 ${esc(s.account || state.account || '')}</span>` + active.map(c => `<span>${cbadge(c)} <span class="badge ${s[c].env === 'test' ? 'uat' : 'live'}">${s[c].env === 'test' ? 'TEST' : 'LIVE'}</span></span>`).join('');
  const ban = $('#banner');
  if (!active.length) { ban.innerHTML = '⚠️ No courier connected yet — <a href="#settings">open Settings</a> and add a PostEx, Trax or Flaship API key.'; ban.classList.remove('hidden'); }
  else if (!s[s.general.defaultCourier]?.keySet) { ban.innerHTML = `⚠️ Your default courier (${NAME[s.general.defaultCourier]}) has no API key — <a href="#settings">open Settings</a>.`; ban.classList.remove('hidden'); }
  else ban.classList.add('hidden');
}

async function loadMeta(c, refresh) {
  if (!state.settings?.[c]?.keySet) { fillLookups(); return; }
  try { state.meta[c] = await api('GET', `/api/meta/${c}${refresh ? '?refresh=1' : ''}`); }
  catch (e) { toast(`${NAME[c]}: could not load cities — ${e.message}`, 'bad'); }
  state.cityIndex[c] = new Map(state.meta[c].cities.map(x => [norm(x.name), x]));
  fillLookups();
  revalidateAll();
}

function addrLabel(a) { return `${a.id} · ${a.city} — ${String(a.address).slice(0, 60)}${a.type ? ` [${a.type}]` : ''}`; }
function addrOptions(c, cur, blank = '(courier default)') {
  return `<option value="">${blank}</option>` + state.meta[c].addresses.map(a => `<option value="${esc(a.id)}" ${String(a.id) === String(cur) ? 'selected' : ''}>${esc(addrLabel(a))}</option>`).join('');
}
function fillLookups() {
  const s = state.settings || { postex: {}, trax: {}, flaship: {} };
  for (const c of COURIER_KEYS) {
    const m = state.meta[c];
    $(`#dl-cities-${c}`).innerHTML = m.cities.map(x => `<option value="${esc(x.name)}">`).join('');
    $(`#dl-pick-${c}`).innerHTML = m.addresses.map(a => `<option value="${esc(a.id)}">${esc(a.city)} — ${esc(a.address)}</option>`).join('');
    $$(`.sel-pickups-${c}`).forEach(el => { el.innerHTML = addrOptions(c, el.name.endsWith('defaultReturn') ? s.postex.defaultReturn : s[c].defaultPickup); });
  }
  $('#dl-ptype-postex').innerHTML = state.meta.postex.orderTypes.map(t => `<option value="${esc(t)}">`).join('');
  $('#dl-ptype-trax').innerHTML = (state.meta.trax.productTypes || []).map(t => `<option value="${esc(t.name)}">`).join('');
  $('#dl-ptype-flaship').innerHTML = flOptions().map(o => `<option value="${esc(o.label)}">`).join('');
  const fm = state.meta.flaship;
  $$('.sel-fl-couriers').forEach(el => { el.innerHTML = '<option value="">(choose)</option>' + fm.couriers.map(c => `<option value="${esc(c.code)}" ${c.code === s.flaship?.courierCode ? 'selected' : ''}>${esc(c.name)}</option>`).join(''); });
  $$('.sel-fl-services').forEach(el => { const list = fm.serviceTypes?.length ? fm.serviceTypes : ['overnight', 'overland', 'detain']; el.innerHTML = list.map(v => `<option value="${esc(v)}" ${v === s.flaship?.serviceType ? 'selected' : ''}>${esc(v)}</option>`).join(''); });
  $$('.sel-px-types').forEach(el => { el.innerHTML = state.meta.postex.orderTypes.map(t => `<option ${t === s.postex.orderType ? 'selected' : ''}>${esc(t)}</option>`).join(''); });
  $$('.sel-trax-ptypes').forEach(el => { el.innerHTML = (state.meta.trax.productTypes || []).map(t => `<option value="${t.id}" ${t.id == s.trax.productTypeId ? 'selected' : ''}>${esc(t.name)}</option>`).join(''); });
  $$('.sel-trax-modes').forEach(el => { el.innerHTML = (state.meta.trax.shippingModes || []).map(t => `<option value="${t.id}" ${t.id == s.trax.shippingModeId ? 'selected' : ''}>${esc(t.name)}</option>`).join(''); });
  $('#rate-origin').innerHTML = state.meta.trax.addresses.map(a => `<option value="${a.cityId}" ${String(a.id) === String(s.trax.defaultPickup) ? 'selected' : ''}>${esc(a.city)} — ${esc(a.address).slice(0, 40)}</option>`).join('');
  for (const c of COURIER_KEYS) {
    $(`#addr-${c}`).innerHTML = state.meta[c].addresses.length
      ? state.meta[c].addresses.map(a => `<div class="bk"><span><b>${esc(a.id)}</b> · ${esc(a.city)} — ${esc(a.address)}</span><span class="pill">${esc(a.type)}</span></div>`).join('')
      : '<span class="muted">No addresses loaded.</span>';
  }
  refreshSingleLookups();
}

function fillSettings() {
  const s = state.settings; if (!s) return;
  const f = $('#settings-form');
  for (const el of f.elements) {
    if (!el.name || !el.name.includes('.')) continue;
    const [sec, k] = el.name.split('.');
    if (k === 'token' || k === 'apiKey') { el.value = ''; continue; }
    if (el.type === 'checkbox') el.checked = !!s[sec][k];
    else el.value = s[sec][k] ?? '';
  }
  $('#px-key-state').textContent = s.postex.keySet ? `saved: ${s.postex.keyMasked} (blank = keep)` : 'not set';
  $('#tx-key-state').textContent = s.trax.keySet ? `saved: ${s.trax.keyMasked} (blank = keep)` : 'not set';
  refPreview();
  $('#fl-key-state').textContent = s.flaship.keySet ? `saved: ${s.flaship.keyMasked} (blank = keep)` : 'not set';
  $('#tx-webhook').value = s.trax.webhookUrl || '';
  $('#acct-name2').textContent = s.account || '';
  $('[data-clear=postex]').classList.toggle('hidden', !s.postex.keySet);
  $('[data-clear=trax]').classList.toggle('hidden', !s.trax.keySet);
  $('[data-clear=flaship]').classList.toggle('hidden', !s.flaship.keySet);
  fillLookups();
}
$('#settings-form').addEventListener('submit', async e => {
  e.preventDefault();
  const out = { postex: {}, trax: {}, flaship: {}, general: {} };
  for (const el of e.target.elements) {
    if (!el.name || !el.name.includes('.')) continue;
    const [sec, k] = el.name.split('.');
    out[sec][k] = el.type === 'checkbox' ? el.checked : el.value;
  }
  try {
    const envs = () => JSON.stringify(COURIER_KEYS.map(c => [state.settings[c].env, state.settings[c].baseUrl]));
    const before = envs();
    await api('PUT', '/api/settings', out);
    await loadSettings(); fillSettings();
    $('#settings-msg').textContent = 'Saved ✓'; toast('Settings saved', 'ok');
    const after = envs();
    await Promise.all(COURIER_KEYS.map(c => loadMeta(c, before !== after || !!out[c].token || !!out[c].apiKey)));
  } catch (err) { $('#settings-msg').textContent = err.message; toast(err.message, 'bad'); }
});
function refPreview() {
  const f = $('#settings-form'), p = f['general.refPrefix'].value.replace(/[^A-Za-z0-9_\-\/#.]/g, ''), n = Math.max(1, parseInt(f['general.refNext'].value, 10) || 1);
  $('#ref-preview').textContent = `Next orders: ${p}${n}, ${p}${n + 1}, ${p}${n + 2}…`;
}
$('#settings-form').addEventListener('input', e => { if (/^general\.ref/.test(e.target.name || '')) refPreview(); });
$('#settings-form').addEventListener('click', async e => {
  const t = e.target.closest('[data-test]'), r = e.target.closest('[data-reload]'), cl = e.target.closest('[data-clear]');
  if (cl) {
    const c = cl.dataset.clear;
    if (!confirm(`Remove the saved ${NAME[c]} key from your account? You can paste a new one any time.`)) return;
    try {
      await api('PUT', '/api/settings', { [c]: { clearKey: true } });
      await loadSettings(); fillSettings();
      state.meta[c] = c === 'postex' ? { cities: [], addresses: [], orderTypes: state.meta.postex.orderTypes }
        : c === 'flaship' ? { cities: [], addresses: [], couriers: [], services: {}, serviceTypes: [], options: [] }
        : { cities: [], addresses: [], productTypes: [], shippingModes: [] };
      state.cityIndex[c] = new Map(); fillLookups();
      toast(`${NAME[c]} key removed`, 'ok');
    } catch (err) { toast(err.message, 'bad'); }
    return;
  }
  if (t) {
    const c = t.dataset.test, out = $('#test-' + c); out.textContent = 'Testing…';
    try { const x = await api('GET', `/api/test/${c}`); out.innerHTML = `<span style="color:var(--ok)">✓ Connected (${x.env.toUpperCase()})</span> — ${esc(x.info)}`; }
    catch (err) { out.innerHTML = `<span style="color:var(--bad)">✗ ${esc(err.message)}</span>`; }
  }
  if (r) { await loadMeta(r.dataset.reload, true); toast(`${NAME[r.dataset.reload]}: ${state.meta[r.dataset.reload].cities.length} cities, ${state.meta[r.dataset.reload].addresses.length} addresses`, 'ok'); }
});
$('#copy-webhook').onclick = () => { navigator.clipboard?.writeText($('#tx-webhook').value).then(() => toast('Webhook URL copied', 'ok'), () => $('#tx-webhook').select()); };
$('#pw-form').addEventListener('submit', async e => {
  e.preventDefault();
  try { await api('POST', '/api/settings/password', Object.fromEntries(new FormData(e.target))); e.target.reset(); $('#pw-msg').textContent = 'Login updated ✓'; }
  catch (err) { $('#pw-msg').textContent = err.message; }
});
$('#tx-addr-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  const city = matchCity('trax', f.city);
  if (!city) return ($('#tx-addr-msg').textContent = 'Pick a Trax city from the list');
  try { await api('POST', '/api/trax/pickup-address', { ...f, cityId: city.id }); e.target.reset(); $('#tx-addr-msg').textContent = 'Added ✓'; await loadMeta('trax', true); }
  catch (err) { $('#tx-addr-msg').textContent = err.message; }
});

/* ---------------- shared rules ---------------- */
const CITY_ALIASES = {
  isb: 'Islamabad', isd: 'Islamabad', pindi: 'Rawalpindi', rwp: 'Rawalpindi', khi: 'Karachi', lhr: 'Lahore',
  fsd: 'Faisalabad', lyallpur: 'Faisalabad', mul: 'Multan', mux: 'Multan', pesh: 'Peshawar', pew: 'Peshawar',
  grw: 'Gujranwala', gujranwalla: 'Gujranwala', skt: 'Sialkot', hyd: 'Hyderabad', qta: 'Quetta',
  dgk: 'Dera Ghazi Khan', dgkhan: 'Dera Ghazi Khan', dik: 'Dera Ismail Khan', dikhan: 'Dera Ismail Khan',
  ryk: 'Rahim Yar Khan', bwp: 'Bahawalpur', sgd: 'Sargodha', abt: 'Abbottabad', abbotabad: 'Abbottabad',
};
/** returns the courier's city object or null; courier omitted → any courier */
function matchCity(c, input) {
  if (!c) { const d = state.settings?.general.defaultCourier || 'postex'; return [d, ...COURIER_KEYS.filter(x => x !== d)].reduce((hit, x) => hit || matchCity(x, input), null); }
  const n = norm(input); if (!n) return null;
  const idx = state.cityIndex[c];
  if (idx.has(n)) return idx.get(n);
  const a = CITY_ALIASES[n];
  if (a && idx.has(norm(a))) return idx.get(norm(a));
  const starts = state.meta[c].cities.filter(x => norm(x.name).startsWith(n));
  if (starts.length === 1 && n.length >= 4) return starts[0];
  return null;
}
/** the other couriers that have an API key and loaded cities */
const otherCouriers = c => COURIER_KEYS.filter(x => x !== c && state.settings?.[x]?.keySet && state.meta[x].cities.length);
/** does courier c deliver to the city? (Flaship: does any courier on the account?) */
const deliversTo = (c, city) => { const m = matchCity(c, city); return !!m && (c !== 'flaship' || !m.couriers?.length || m.couriers.some(x => state.meta.flaship.couriers.some(k => k.code === x))); };
/** Flaship row whose courier doesn't serve its city: move it to one that does, keeping the service when possible */
function flFixCourier(r) {
  const m = matchCity('flaship', r.city), f = flParse(r.ptype);
  if (!m || !f || flCityOk(m, f.courierCode)) return false;
  const ok = flOptions().filter(o => flCityOk(m, o.code));
  const o = ok.find(x => x.service === f.serviceType) || ok[0];
  if (!o) return false;
  r.ptype = o.label; r._switched = true; return true;
}
function normalizePhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('0092')) d = d.slice(4);
  else if (d.startsWith('92') && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.startsWith('3')) d = '0' + d;
  return d;
}
/** CX-… is always PostEx. Other numbers are Trax, or — when the Print page says so — Flaship (whose numbers are the courier's own CNs). */
const digitsCourier = () => $('#print-digits')?.value || (state.settings?.trax.keySet || !state.settings?.flaship.keySet ? 'trax' : 'flaship');
const courierFromTn = tn => (/^cx-/i.test(tn) ? 'postex'
  : digitsCourier() === 'flaship' ? (/^[a-z0-9][a-z0-9-]{5,29}$/i.test(tn) ? 'flaship' : null)
  : /^\d{8,16}$/.test(tn) ? 'trax' : null);
/* Flaship: the Type column holds "<courier> <service>", e.g. "Leopard overland" */
const flOptions = () => state.meta.flaship.options || [];
const flCourierName = code => state.meta.flaship.couriers.find(c => c.code === code)?.name || String(code || '').toUpperCase();
function flParse(v) {
  const s = state.settings?.flaship || {}, m = state.meta.flaship, n = norm(v);
  if (!n) return { courierCode: s.courierCode || '', serviceType: s.serviceType || 'overnight' };
  const o = flOptions().find(x => norm(x.label) === n || norm(x.code + x.service) === n);
  if (o) return { courierCode: o.code, serviceType: o.service };
  const c = m.couriers.find(x => norm(x.name) === n || norm(x.code) === n);
  if (c) { const sv = m.services[c.code] || []; return { courierCode: c.code, serviceType: sv.includes(s.serviceType) ? s.serviceType : (sv[0] || s.serviceType || 'overnight') }; }
  return null;
}
const flLabel = (code, service) => flOptions().find(o => o.code === code && o.service === service)?.label || (code ? `${flCourierName(code)} ${service || ''}`.trim() : '');
const flCityOk = (city, code) => !code || !city?.couriers?.length || city.couriers.includes(code);
const traxTypeId = name => {
  const n = String(name || '').trim(); if (!n) return undefined;
  if (/^\d+$/.test(n)) return +n;
  const t = (state.meta.trax.productTypes || []).find(x => norm(x.name) === norm(n));
  return t ? t.id : null;
};
const traxModeName = id => (state.meta.trax.shippingModes || []).find(x => x.id == id)?.name || 'Rush';

const FIELDS = ['courier', 'orderRef', 'customerName', 'customerPhone', 'customerPhone2', 'customerEmail', 'address', 'city', 'cod', 'items',
  'description', 'weightKg', 'pickupId', 'ptype', 'notes'];

function validate(o) {
  const e = {}, c = o.courier, s = state.settings;
  if (!NAME[c]) e.courier = 'PostEx, Trax or Flaship';
  if (!String(o.customerName || '').trim()) e.customerName = 'Name missing';
  if (!/^03\d{9}$/.test(normalizePhone(o.customerPhone))) e.customerPhone = 'Phone must be 03xxxxxxxxx';
  if (!String(o.address || '').trim()) e.address = 'Address missing';
  if (!String(o.city || '').trim()) e.city = 'City missing';
  else if (NAME[c] && state.meta[c].cities.length) {
    const city = matchCity(c, o.city);
    const alt = !city && otherCouriers(c).find(x => matchCity(x, o.city));
    if (!city) e.city = `Not a ${NAME[c]} city${alt ? ` (${NAME[alt]} delivers here)` : ''}`;
    else if (c === 'trax' && city.modes) {
      const mode = traxModeName(s?.trax.shippingModeId);
      if (!city.modes.some(m => norm(m) === norm(mode))) e.city = `Trax ${mode} not available here (${city.modes.join(', ') || 'no service'})`;
    }
  }
  if (o.cod !== '' && o.cod != null && isNaN(Number(String(o.cod).replace(/,/g, '')))) e.cod = 'Amount must be a number';
  if (o._src === 'wa' && String(o.cod ?? '').trim() === '') e.cod = 'COD missing (0 if prepaid)';
  if (o.items !== '' && o.items != null && !(parseInt(o.items, 10) >= 1)) e.items = 'Items must be 1 or more';
  if (o.weightKg !== '' && o.weightKg != null && !(Number(o.weightKg) > 0)) e.weightKg = 'Weight must be > 0';
  if (c === 'postex' && o.ptype && !state.meta.postex.orderTypes.includes(o.ptype)) e.ptype = 'Use: ' + state.meta.postex.orderTypes.join(', ');
  if (c === 'flaship') {
    const f = flParse(o.ptype), city = matchCity('flaship', o.city);
    if (!f) e.ptype = 'Pick a courier + service from the list (e.g. ' + (flOptions()[0]?.label || 'Leopard overnight') + ')';
    else if (!f.courierCode) e.ptype = 'Choose a courier — Type column or Settings → Flaship';
    else if (city && !flCityOk(city, f.courierCode)) e.city = `${flCourierName(f.courierCode)} doesn't deliver here via Flaship`;
    if (!o.pickupId && !s?.flaship.defaultPickup && state.settings?.flaship.keySet && !state.meta.flaship.addresses.length) e.pickupId = 'Add a pickup location on Flaship';
  }
  if (c === 'trax') {
    if (o.ptype && traxTypeId(o.ptype) === null) e.ptype = 'Pick a Trax product type';
    if (!String(o.customerEmail || '').trim() && !s?.trax.defaultEmail) e.customerEmail = 'Trax needs an email — set a default in Settings';
    if (!o.pickupId && !s?.trax.defaultPickup) e.pickupId = 'Choose a Trax pickup address';
  }
  if (o.pickupId && NAME[c] && state.meta[c].addresses.length && !state.meta[c].addresses.some(a => String(a.id) === String(o.pickupId))) e.pickupId = `Not a ${NAME[c]} address code`;
  return e;
}
function toPayload(o) {
  const p = {};
  for (const k of FIELDS) p[k] = o[k] ?? '';
  p.customerPhone = normalizePhone(p.customerPhone);
  p.cod = String(p.cod).replace(/,/g, '');
  const m = matchCity(p.courier, p.city); if (m) p.city = m.name;
  if (p.courier === 'postex') { p.orderType = p.ptype || undefined; if (o.invoiceDivision) p.invoiceDivision = o.invoiceDivision; }
  else if (p.courier === 'flaship') { const f = flParse(p.ptype) || {}; p.courierCode = f.courierCode; p.serviceType = f.serviceType; }
  else { p.productTypeId = traxTypeId(p.ptype) || undefined; if (o.shippingModeId) p.shippingModeId = o.shippingModeId; if (o.openShipment !== undefined) p.openShipment = o.openShipment; }
  delete p.ptype;
  return p;
}
/** move an order to the other courier when the auto-switch setting is on and only the other one delivers there */
function autoSwitch(r) {
  if (!state.settings?.general.autoSwitch || !r.city) return false;
  const c = r.courier;
  if (!state.meta[c].cities.length || deliversTo(c, r.city)) return c === 'flaship' && flFixCourier(r);
  const o = otherCouriers(c).find(x => deliversTo(x, r.city));
  if (!o) return false;
  r.courier = o; r.pickupId = ''; r.ptype = defaultPtype(o); r._switched = true;
  if (o === 'flaship') flFixCourier(r);
  return true;
}
const defaultPtype = c => (c === 'postex' ? (state.settings?.postex.orderType || 'Normal')
  : c === 'flaship' ? flLabel(state.settings?.flaship.courierCode, state.settings?.flaship.serviceType)
  : ((state.meta.trax.productTypes || []).find(t => t.id == state.settings?.trax.productTypeId)?.name || 'Other'));
const ptypeOk = (c, v) => (c === 'postex' ? state.meta.postex.orderTypes.includes(v) : c === 'trax' ? traxTypeId(v) !== null : flParse(v) !== null);

/* ---------------- printing (all in the browser) ---------------- */
function itemsFrom(list) {
  // list of tracking numbers or {courier, trackingNumber}
  const out = [], seen = new Set();
  for (const x of list) {
    const tn = String(typeof x === 'string' ? x : x.trackingNumber).trim();
    const c = typeof x === 'string' ? courierFromTn(tn) : x.courier;
    if (!tn || !c || seen.has(c + tn)) continue;
    seen.add(c + tn); out.push({ courier: c, tn, date: x.date, via: x.via || '' });
  }
  return out;
}
async function fetchPdf(url, opts) {
  const res = await api(opts ? 'POST' : 'GET', url, opts, { raw: true });
  return new Uint8Array(await res.arrayBuffer());
}
async function withRetry(fn, tries = 3) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) { if (i >= tries - 1 || e.status === 400 || e.status === 404 || e.status === 401) throw e; await sleep(700 * (i + 1)); }
  }
}
async function runPool(tasks, limit, onDone) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (i < tasks.length) { const t = tasks[i++]; await t(); onDone && onDone(); }
  }));
}
async function mergePdfs(parts) {
  const out = await PDFLib.PDFDocument.create();
  for (const bytes of parts) {
    if (!bytes) continue;
    const src = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    (await out.copyPages(src, src.getPageIndices())).forEach(p => out.addPage(p));
  }
  return out.getPageCount() ? out.save() : null;
}
function pdfLinks(files) {
  return files.map(f => {
    const url = URL.createObjectURL(new Blob([f.bytes], { type: 'application/pdf' }));
    return `<div class="actions" style="margin-top:8px"><b style="min-width:120px">${esc(f.label)}</b><a class="btn primary" target="_blank" href="${url}">Open & Print</a><a class="btn" href="${url}" download="${esc(f.name)}">Download</a></div>`;
  }).join('');
}
const stamp = () => { const d = new Date(Date.now() + 5 * 3600e3).toISOString(); return d.slice(0, 10) + '-' + d.slice(11, 16).replace(':', ''); };

async function printSlips(list) {
  const items = itemsFrom(list);
  if (!items.length) return toast('Nothing to print — select booked orders first', 'bad');
  const px = items.filter(x => x.courier === 'postex'), tx = items.filter(x => x.courier === 'trax'), fl = items.filter(x => x.courier === 'flaship');
  const conc = state.settings?.general.printConcurrency || 4;
  const chunk = (l, n) => { const g = []; for (let i = 0; i < l.length; i += n) g.push(l.slice(i, i + n)); return g; };
  const pxGroups = chunk(px, 10), flGroups = chunk(fl, 20);
  const pxParts = new Array(pxGroups.length), txParts = new Array(tx.length), flParts = new Array(flGroups.length), errors = [];
  let done = 0; const total = items.length;
  $('#modal').dataset.lock = '1';
  const what = [px.length && `${px.length} PostEx (10 per request)`, tx.length && `${tx.length} Trax (1 per request)`, fl.length && `${fl.length} Flaship (20 per request)`].filter(Boolean).join(' · ');
  /** one request per group; if a group fails, retry its numbers one by one so a bad number doesn't block the rest */
  const groupTask = (groups, parts, url, label) => groups.map((g, i) => async () => {
    try { parts[i] = [await withRetry(() => fetchPdf(url + encodeURIComponent(g.map(x => x.tn).join(','))))]; }
    catch (e) {
      if (e.status === 401) throw e;
      parts[i] = [];
      for (const x of g) {
        try { parts[i].push(await withRetry(() => fetchPdf(url + encodeURIComponent(x.tn)), 2)); }
        catch (e2) { errors.push([x.tn, label, e2.message]); }
      }
    }
    tick(g.length);
  });
  modal(`<h2>Printing ${total} slips</h2><p class="muted">${what}. Keep this tab open.</p>
    <div class="progress" id="pj-bar"><div></div><span>0 / ${total}</span></div><div id="pj-out" style="margin-top:14px"></div>`);
  const tick = n => { done += n; $('#pj-bar > div').style.width = (done / total * 100) + '%'; $('#pj-bar > span').textContent = `${done} / ${total}`; };
  const tasks = [
    ...groupTask(pxGroups, pxParts, '/api/labels/postex?tns=', 'PostEx'),
    ...groupTask(flGroups, flParts, '/api/labels/flaship?tns=', 'Flaship'),
    ...tx.map((x, i) => async () => {
      try { txParts[i] = await withRetry(() => fetchPdf('/api/labels/trax?tn=' + encodeURIComponent(x.tn))); }
      catch (e) { errors.push([x.tn, 'Trax', e.message]); }
      tick(1);
    }),
  ];
  try {
    await runPool(tasks, conc);
    $('#pj-bar > span').textContent = 'Merging PDF…';
    const files = [];
    const pxFlat = pxParts.flat().filter(Boolean), txFlat = txParts.filter(Boolean), flFlat = flParts.flat().filter(Boolean);
    if (state.settings?.general.mergeCouriers !== false) {
      const all = await mergePdfs([...pxFlat, ...txFlat, ...flFlat]);
      if (all) files.push({ label: 'All slips', bytes: all, name: `bookmax-slips-${stamp()}.pdf` });
    } else {
      for (const [c, flat] of [['postex', pxFlat], ['trax', txFlat], ['flaship', flFlat]]) {
        const m = await mergePdfs(flat);
        if (m) files.push({ label: `${NAME[c]} slips`, bytes: m, name: `${c}-slips-${stamp()}.pdf` });
      }
    }
    const errHtml = errors.length ? `<div class="errlist"><b>${errors.length} could not be printed:</b><br>${errors.map(x => `${esc(x[0])} (${x[1]}) — ${esc(x[2])}`).join('<br>')}</div>` : '';
    $('#pj-bar > span').textContent = `${total - errors.length} / ${total} ready`;
    $('#pj-out').innerHTML = (files.length ? `<p><b style="color:var(--ok)">✓ Ready</b></p>${pdfLinks(files)}` : '<p class="err">Nothing could be printed.</p>') + errHtml;
  } catch (e) { $('#pj-out').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  finally { delete $('#modal').dataset.lock; }
}

async function sheets(list) {
  const items = itemsFrom(list);
  if (!items.length) return toast('Select booked orders first', 'bad');
  const px = items.filter(x => x.courier === 'postex'), tx = items.filter(x => x.courier === 'trax'), fl = items.filter(x => x.courier === 'flaship');
  modal(`<h2>Pickup sheets</h2>
    ${px.length ? `<p>${cbadge('postex')} Load sheet for <b>${px.length}</b> orders</p>
      <label>Pickup address (optional)<select id="ls-addr"><option value="">(default)</option>${state.meta.postex.addresses.map(a => `<option value="${esc(a.address)}">${esc(addrLabel(a))}</option>`).join('')}</select></label>` : ''}
    ${tx.length ? `<p style="margin-top:12px">${cbadge('trax')} Receiving sheet for <b>${tx.length}</b> orders</p>` : ''}
    ${fl.length ? `<p style="margin-top:12px">${cbadge('flaship')} Loadsheet for <b>${fl.length}</b> orders <span class="muted sm">(one per courier)</span></p>` : ''}
    <div class="actions" style="margin-top:14px"><button class="btn primary" id="ls-go">Generate</button></div><div id="ls-out"></div>`);
  $('#ls-go').onclick = async () => {
    $('#ls-go').disabled = true; $('#ls-out').innerHTML = '<p class="muted">Generating…</p>';
    const files = [], errs = [];
    try {
      if (px.length) {
        const parts = [];
        for (let i = 0; i < px.length; i += 50) {
          try { parts.push(await withRetry(() => fetchPdf('/api/postex/load-sheet', { trackingNumbers: px.slice(i, i + 50).map(x => x.tn), pickupAddress: $('#ls-addr').value }))); }
          catch (e) { errs.push(`PostEx ${i + 1}–${Math.min(i + 50, px.length)}: ${e.message}`); }
        }
        const m = await mergePdfs(parts); if (m) files.push({ label: 'PostEx load sheet', bytes: m, name: `postex-load-sheet-${stamp()}.pdf` });
      }
      if (tx.length) {
        const parts = [];
        for (let i = 0; i < tx.length; i += 200) {
          try {
            const { id } = await api('POST', '/api/trax/receiving-sheet', { trackingNumbers: tx.slice(i, i + 200).map(x => x.tn) });
            parts.push(await withRetry(() => fetchPdf('/api/trax/receiving-sheet/' + encodeURIComponent(id))));
          } catch (e) { errs.push(`Trax ${i + 1}–${Math.min(i + 200, tx.length)}: ${e.message}`); }
        }
        const m = await mergePdfs(parts); if (m) files.push({ label: 'Trax receiving sheet', bytes: m, name: `trax-receiving-sheet-${stamp()}.pdf` });
      }
      if (fl.length) {
        const parts = [], groups = new Map();
        for (const x of fl) { if (!groups.has(x.via)) groups.set(x.via, []); groups.get(x.via).push(x); }
        for (const [via, list] of groups) for (let i = 0; i < list.length; i += 200) {
          const name = via ? flCourierName(via) : 'orders';
          try { parts.push(await withRetry(() => fetchPdf('/api/flaship/load-sheet', { trackingNumbers: list.slice(i, i + 200).map(x => x.tn) }))); }
          catch (e) { errs.push(`Flaship ${name} ${i + 1}–${Math.min(i + 200, list.length)}: ${e.message}`); }
        }
        const m = await mergePdfs(parts); if (m) files.push({ label: 'Flaship loadsheet', bytes: m, name: `flaship-loadsheet-${stamp()}.pdf` });
      }
      $('#ls-out').innerHTML = pdfLinks(files) + (errs.length ? `<div class="errlist">${errs.map(esc).join('<br>')}</div>` : '');
    } catch (e) { $('#ls-out').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    $('#ls-go').disabled = false;
  };
}

async function trackModal(courier, tn) {
  modal(`<h2>${cbadge(courier)} ${esc(tn)}</h2><p class="muted">Loading…</p>`);
  try {
    const d = await api('GET', `/api/track/${courier}/${encodeURIComponent(tn)}`);
    const hist = (d.history || []).map(h => `<li>${esc(h.status)}${h.reason ? ` — <i>${esc(h.reason)}</i>` : ''} <span class="muted sm">${esc(h.at)}</span></li>`).join('');
    modal(`<h2>${cbadge(courier)} ${esc(tn)}</h2>
      <div class="kv">
        <b>Status</b><span>${statusPill(d.status)}</span><b>Order ref</b><span>${esc(d.orderRef)}</span>
        <b>Customer</b><span>${esc(d.customerName)} · ${esc(d.customerPhone)}</span><b>Address</b><span>${esc(d.address)}, ${esc(d.city)}</span>
        <b>COD</b><span>Rs ${esc(d.cod)}</span><b>Items</b><span>${esc(d.description || '')} ${d.items ? `(${esc(d.items)})` : ''}</span><b>Booked</b><span>${esc(d.booked)}</span>
        ${d.via ? `<b>Courier</b><span>${esc(flCourierName(d.via))} (via Flaship)</span>` : ''}${d.weight ? `<b>Weight</b><span>${esc(d.weight)}</span>` : ''}
      </div>
      <h3>Journey</h3><ul class="timeline">${hist || '<li class="muted">No updates yet</li>'}</ul>
      <div class="actions"><button class="btn primary" id="tm-print">🖨 Print slip</button><button class="btn" id="tm-pay">Payment</button>
        ${courier === 'trax' ? '<button class="btn" id="tm-charges">Charges</button><button class="btn" id="tm-req">Request…</button>' : ''}
        ${courier === 'flaship' ? '<button class="btn" id="tm-advice">Shipper advice…</button>' : ''}</div>
      <div id="tm-out"></div>`);
    $('#tm-print').onclick = () => { delete $('#modal').dataset.lock; printSlips([{ courier, trackingNumber: tn }]); };
    const kvt = rows => `<table class="kvt">${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>`;
    $('#tm-pay').onclick = async () => { try { $('#tm-out').innerHTML = kvt(await api('GET', `/api/payment/${courier}/${encodeURIComponent(tn)}`)); } catch (e) { $('#tm-out').innerHTML = `<p class="err">${esc(e.message)}</p>`; } };
    if (courier === 'flaship') {
      $('#tm-advice').onclick = () => {
        $('#tm-out').innerHTML = `<form id="adv" class="form" style="margin-top:12px">
          <p class="muted sm">For a shipment the courier is holding for your instructions.</p>
          <label>Instruction<select name="status"><option value="REATTEMPT">Re-attempt delivery</option><option value="RETURN">Return to me</option><option value="HOLD">Hold (not all couriers)</option></select></label>
          <label>Reason<select name="reason"><option value="1">Same address</option><option value="0">New address (enter below)</option><option value="2">Fake attempt</option><option value="3">Hold</option><option value="5">Return</option></select></label>
          <label>Remarks<input name="remarks"></label>
          <div class="row2"><label>New address<input name="address"></label><label>New phone<input name="phone"></label></div>
          <button class="btn primary sm">Send to courier</button><span class="muted sm" id="adv-msg"></span></form>`;
        const f = $('#adv');
        f.onsubmit = async ev => {
          ev.preventDefault();
          try { const r = await api('POST', '/api/flaship/advice', { trackingNumber: tn, ...Object.fromEntries(new FormData(f)), phone: normalizePhone(f.phone.value) }); $('#adv-msg').textContent = '✓ ' + r.message; }
          catch (e) { $('#adv-msg').textContent = e.message; }
        };
      };
    }
    if (courier === 'trax') {
      $('#tm-charges').onclick = async () => { try { $('#tm-out').innerHTML = kvt(await api('GET', `/api/trax/charges/${encodeURIComponent(tn)}`)); } catch (e) { $('#tm-out').innerHTML = `<p class="err">${esc(e.message)}</p>`; } };
      $('#tm-req').onclick = () => {
        $('#tm-out').innerHTML = `<form id="rq" class="form" style="margin-top:12px">
          <label>Request<select name="type"><option value="2">Re-attempt delivery</option><option value="1">Return confirm</option><option value="3">Intercept / rebook (new address)</option></select></label>
          <label>Remarks<input name="remarks"></label>
          <div class="row2 rq3 hidden"><label>New address<input name="address"></label><label>New phone<input name="phone"></label></div>
          <button class="btn primary sm">Submit</button><span class="muted sm" id="rq-msg"></span></form>`;
        const f = $('#rq');
        f.type.onchange = () => $('.rq3', f).classList.toggle('hidden', f.type.value !== '3');
        f.onsubmit = async ev => {
          ev.preventDefault();
          try { const r = await api('POST', '/api/trax/request', { trackingNumber: tn, ...Object.fromEntries(new FormData(f)), phone: normalizePhone(f.phone.value) }); $('#rq-msg').textContent = '✓ ' + r.message; }
          catch (e) { $('#rq-msg').textContent = e.message; }
        };
      };
    }
  } catch (e) { modal(`<h2>${cbadge(courier)} ${esc(tn)}</h2><p class="err">${esc(e.message)}</p>`); }
}
document.addEventListener('click', e => { const t = e.target.closest('[data-track]'); if (t) trackModal(t.dataset.courier || courierFromTn(t.dataset.track), t.dataset.track); });

function statusPill(s) {
  const t = String(s || '');
  const cls = /delivered/i.test(t) && !/under|out for|unsuccess/i.test(t) ? 'green' : /return|cancel|expired|unsuccess/i.test(t) ? 'red' : 'amber';
  return `<span class="pill ${cls}">${esc(t || '—')}</span>`;
}
function downloadCsv(name, header, rows) {
  const q = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + [header, ...rows].map(r => r.map(q).join(',')).join('\n')], { type: 'text/csv' }));
  a.download = name; a.click();
}
async function cancelMany(items) {
  if (!items.length) return toast('Select orders first', 'bad');
  if (!confirm(`Cancel ${items.length} order(s) with the courier? This cannot be undone.`)) return false;
  let ok = 0; const bad = [];
  for (const x of items) {
    try { await api('POST', '/api/cancel', { courier: x.courier, trackingNumber: x.trackingNumber, date: x.date }); ok++; }
    catch (e) { bad.push(`${x.trackingNumber}: ${e.message}`); }
  }
  toast(`Cancelled ${ok}${bad.length ? `, failed ${bad.length} — ${bad[0]}` : ''}`, bad.length ? 'bad' : 'ok');
  return true;
}

/* ---------------- Single booking ---------------- */
const sf = $('#single-form');
function setSingleCourier(c) {
  sf.dataset.courier = c;
  sf.querySelector(`[name=courier][value=${c}]`).checked = true;
  refreshSingleLookups();
}
function refreshSingleLookups() {
  const c = sf.dataset.courier || state.settings?.general.defaultCourier || 'postex';
  const s = state.settings; if (!s) return;
  sf.city.setAttribute('list', `dl-cities-${c}`);
  sf.pickupId.innerHTML = addrOptions(c, s[c].defaultPickup);
  const flDef = defaultPtype('flaship');
  sf.ptype.innerHTML = c === 'postex'
    ? state.meta.postex.orderTypes.map(t => `<option ${t === s.postex.orderType ? 'selected' : ''}>${esc(t)}</option>`).join('')
    : c === 'flaship'
      ? (flOptions().length ? flOptions().map(o => `<option value="${esc(o.label)}" ${o.label === flDef ? 'selected' : ''}>${esc(o.label)}</option>`).join('') : '<option value="">(add the Flaship key in Settings)</option>')
      : (state.meta.trax.productTypes || []).map(t => `<option value="${esc(t.name)}" ${t.id == s.trax.productTypeId ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
  sf.shippingModeId.innerHTML = (state.meta.trax.shippingModes || []).map(t => `<option value="${t.id}" ${t.id == s.trax.shippingModeId ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
  sf.openShipment.checked = !!s.trax.openShipment;
  if (!sf.weightKg.value) sf.weightKg.value = s.general.defaultWeight;
  if (!sf.notes.value && s.general.defaultNotes) sf.notes.value = s.general.defaultNotes;
  sf.invoiceDivision.value = s.postex.invoiceDivision || 1;
}
$('#single-courier').addEventListener('change', e => { if (e.target.name === 'courier') setSingleCourier(e.target.value); });
sf.city.addEventListener('blur', e => { const m = matchCity(sf.dataset.courier, e.target.value); if (m) e.target.value = m.name; });
sf.customerPhone.addEventListener('blur', e => { const p = normalizePhone(e.target.value); if (p) e.target.value = p; });
sf.addEventListener('reset', () => setTimeout(() => setSingleCourier(sf.dataset.courier), 0));
/** "auto: BM-1001" hint in the Order Ref box */
function refPlaceholder() {
  const g = state.settings?.general; if (!g) return;
  sf.orderRef.placeholder = `auto: ${g.refPrefix || ''}${g.refNext}`;
}
function singleOrder() {
  const o = Object.fromEntries(new FormData(sf));
  o.courier = sf.dataset.courier;
  o.openShipment = sf.openShipment.checked ? 1 : 0;
  return o;
}
sf.addEventListener('submit', async e => {
  e.preventDefault();
  const o = singleOrder(), errs = validate(o);
  $('#single-err').textContent = Object.values(errs).join(' · ');
  if (Object.keys(errs).length) return;
  const btn = sf.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Booking…';
  try {
    let r;
    try { r = await api('POST', '/api/orders', toPayload(o)); }
    catch (err) {
      if (err.status === 409 && confirm(`"${o.orderRef}" was already booked on ${NAME[o.courier]} (${err.data.details.trackingNumber}). Book it again?`)) r = await api('POST', '/api/orders', { ...toPayload(o), force: true });
      else throw err;
    }
    const rec = r.record;
    toast(`Booked ${rec.trackingNumber}`, 'ok');
    const box = $('#single-results');
    if (box.classList.contains('muted')) { box.classList.remove('muted'); box.innerHTML = ''; }
    box.insertAdjacentHTML('afterbegin', `<div class="bk"><span>${cbadge(rec.courier)} <span class="tn" data-track="${esc(rec.trackingNumber)}" data-courier="${rec.courier}">${esc(rec.trackingNumber)}</span><br>
      <span class="muted sm">${esc(rec.orderRef)} · ${esc(rec.customerName)} · ${esc(rec.city)} · Rs ${esc(rec.cod)}</span></span>
      <button class="btn sm primary" data-print="${esc(rec.trackingNumber)}" data-courier="${rec.courier}">🖨 Print</button></div>`);
    sf.reset();
    if (!o.orderRef) { await loadSettings().catch(() => {}); refPlaceholder(); }
  } catch (err) { $('#single-err').textContent = err.message; }
  finally { btn.disabled = false; btn.textContent = 'Book Order'; }
});
$('#single-results').addEventListener('click', e => { const b = e.target.closest('[data-print]'); if (b) printSlips([{ courier: b.dataset.courier, trackingNumber: b.dataset.print }]); });
async function traxRate(destName, weight, modeId, amount, originCityId) {
  const dest = matchCity('trax', destName);
  if (!dest) throw new Error('Pick a Trax destination city');
  const origin = originCityId || state.meta.trax.addresses.find(a => String(a.id) === String(state.settings.trax.defaultPickup))?.cityId || state.meta.trax.addresses[0]?.cityId;
  if (!origin) throw new Error('No Trax pickup address loaded');
  const r = await api('POST', '/api/trax/rate', { originCityId: origin, destinationCityId: dest.id, weight, shippingModeId: modeId, amount });
  const ch = r.charges || {};
  return `<table class="kvt"><tr><td>Route</td><td>${esc(r.origin?.city || '')} → ${esc(r.destination?.city || dest.name)}</td></tr>
    ${Object.entries(ch).map(([k, v]) => `<tr><td>${esc(k.replace(/_/g, ' '))}</td><td>${esc(typeof v === 'number' ? 'Rs ' + v.toLocaleString('en-PK', { maximumFractionDigits: 2 }) : v)}</td></tr>`).join('')}
    ${r.chargeable_weight ? `<tr><td>Chargeable weight</td><td>${esc(r.chargeable_weight)} kg</td></tr>` : ''}</table>`;
}
$('#single-rate').onclick = async () => {
  try { $('#single-rate-out').innerHTML = await traxRate(sf.city.value, sf.weightKg.value, sf.shippingModeId.value, sf.cod.value, sf.pickupId.value ? state.meta.trax.addresses.find(a => a.id === sf.pickupId.value)?.cityId : null); }
  catch (e) { $('#single-rate-out').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
};
$('#rate-form').addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target; $('#rate-err').textContent = '';
  try { $('#rate-out').innerHTML = '<h3>Result</h3>' + await traxRate(f.dest.value, f.weight.value, f.mode.value, f.amount.value, f.origin.value); }
  catch (err) { $('#rate-err').textContent = err.message; }
});

/* ---------------- Bulk booking ---------------- */
const COLS = [
  { key: 'orderRef', label: 'Order Ref', w: 96 },
  { key: 'customerName', label: 'Customer', w: 135 },
  { key: 'customerPhone', label: 'Phone', w: 108 },
  { key: 'address', label: 'Address', w: 240 },
  { key: 'city', label: 'City', w: 120, list: r => `dl-cities-${r.courier}` },
  { key: 'cod', label: 'COD Rs', w: 72 },
  { key: 'items', label: 'Items', w: 50 },
  { key: 'description', label: 'Description', w: 180 },
  { key: 'weightKg', label: 'Kg', w: 50 },
  { key: 'pickupId', label: 'Pickup', w: 70, list: r => `dl-pick-${r.courier}` },
  { key: 'ptype', label: 'Type', w: 110, list: r => `dl-ptype-${r.courier}` },
  { key: 'notes', label: 'Notes', w: 140 },
  { key: 'customerEmail', label: 'Email', w: 130 },
];
const BULK_FIELDS = [['courier', 'Courier'], ...COLS.filter(c => !['orderRef', 'customerName', 'customerPhone'].includes(c.key)).map(c => [c.key, c.label])];
$('#bulk-field').innerHTML = BULK_FIELDS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('');
const syncBulkList = () => {
  const k = $('#bulk-field').value;
  const dc = state.settings?.general.defaultCourier || 'postex';
  const map = { courier: 'dl-courier', city: `dl-cities-${dc}`, ptype: `dl-ptype-${dc}`, pickupId: `dl-pick-${dc}` };
  $('#bulk-value').setAttribute('list', map[k] || '');
};
$('#bulk-field').onchange = syncBulkList;

function newRow(data = {}) {
  const s = state.settings || { general: {}, postex: {}, trax: {} };
  const courier = (data.courier && NAME[String(data.courier).toLowerCase()] ? String(data.courier).toLowerCase() : null)
    || (/^trax|sonic/i.test(data.courier || '') ? 'trax' : /^post/i.test(data.courier || '') ? 'postex' : /^flash/i.test(data.courier || '') ? 'flaship' : null)
    || s.general.defaultCourier || 'postex';
  const r = {
    id: state.nextId++, _sel: true, _status: 'draft', _tracking: '', _error: '', _note: '',
    courier, orderRef: '', customerName: '', customerPhone: '', customerPhone2: '', customerEmail: '', address: '', city: '',
    cod: '', items: s.general.defaultItems || 1, description: '', weightKg: s.general.defaultWeight || 0.5,
    pickupId: '', ptype: defaultPtype(courier), notes: s.general.defaultNotes || '',
  };
  for (const k of FIELDS) if (k !== 'courier' && data[k] !== undefined && data[k] !== '') r[k] = String(data[k]).trim();
  if (r.customerPhone) r.customerPhone = normalizePhone(r.customerPhone) || r.customerPhone;
  autoSwitch(r);
  const m = matchCity(r.courier, r.city); if (m) r.city = m.name;
  r._errs = validate(r);
  return r;
}
function rowVisible(r) {
  const f = state.filter, bad = Object.keys(r._errs).length;
  if (state.cfilter && r.courier !== state.cfilter) return false;
  if (f === 'ready' && !(r._status === 'draft' && !bad)) return false;
  if (f === 'errors' && !(r._status !== 'booked' && bad)) return false;
  if (f === 'booked' && r._status !== 'booked') return false;
  if (f === 'failed' && r._status !== 'failed') return false;
  if (state.search) {
    const q = state.search.toLowerCase();
    if (!FIELDS.some(k => String(r[k] ?? '').toLowerCase().includes(q)) && !r._tracking.toLowerCase().includes(q)) return false;
  }
  return true;
}
function statusHtml(r) {
  if (r._status === 'booked') return `<span class="st ok">✓ <span class="tn" data-track="${esc(r._tracking)}" data-courier="${r.courier}">${esc(r._tracking)}</span></span>${r._note ? ` <span class="muted sm">${esc(r._note)}</span>` : ''}`;
  if (r._status === 'booking') return '<span class="st busy">⏳ Booking…</span>';
  if (r._status === 'failed') return `<span class="st bad" title="${esc(r._error)}">✗ <span class="why">${esc(r._error)}</span></span>`;
  const n = Object.keys(r._errs).length;
  return (n ? `<span class="st bad" title="${esc(Object.values(r._errs).join('\n'))}">✗ ${n} issue${n > 1 ? 's' : ''}</span>` : '<span class="st ready">● Ready</span>')
    + (r._switched ? ` <span class="switched" title="Moved to ${r.courier === 'flaship' ? esc(r.ptype) + ' via Flaship' : NAME[r.courier]} because the default courier doesn't deliver to ${esc(r.city)}">auto-switched</span>` : '');
}
function rowHtml(r, i) {
  const locked = r._status === 'booked' || r._status === 'booking';
  return `<tr data-id="${r.id}" class="${r._status}">
    <td class="c-sel"><input type="checkbox" class="rsel" ${r._sel ? 'checked' : ''}></td><td class="c-n">${i + 1}</td>
    <td class="c-cour ${r.courier}"><select data-k="courier" ${locked ? 'disabled' : ''}>${COURIER_KEYS.map(c => `<option value="${c}" ${r.courier === c ? 'selected' : ''}>${NAME[c]}</option>`).join('')}</select></td>
    ${COLS.map(c => `<td class="${r._errs[c.key] && !locked ? 'bad' : ''}" ${r._errs[c.key] ? `title="${esc(r._errs[c.key])}"` : ''}><input data-k="${c.key}" value="${esc(r[c.key])}" ${c.key === 'orderRef' ? 'placeholder="auto"' : ''} ${c.list ? `list="${c.list(r)}"` : ''} ${locked ? 'readonly' : ''} style="width:${c.w}px"></td>`).join('')}
    <td class="c-st">${statusHtml(r)}</td></tr>`;
}
function renderBulk() {
  $('#bulk-grid thead').innerHTML = `<tr><th class="c-sel"><input type="checkbox" id="bulk-all"></th><th>#</th><th>Courier</th>${COLS.map(c => `<th>${c.label}</th>`).join('')}<th>Status</th></tr>`;
  const vis = state.rows.filter(rowVisible);
  const pos = new Map(state.rows.map((r, i) => [r.id, i]));
  $('#bulk-grid tbody').innerHTML = vis.map(r => rowHtml(r, pos.get(r.id))).join('');
  $('#bulk-empty').classList.toggle('hidden', state.rows.length > 0);
  $('#bulk-all').checked = vis.length > 0 && vis.every(r => r._sel);
  $('#bulk-all').onchange = e => { vis.forEach(r => { r._sel = e.target.checked; }); $$('#bulk-grid .rsel').forEach(cb => { cb.checked = e.target.checked; }); updateSummary(); };
  updateSummary();
}
function updateRowDom(r) {
  const tr = $(`#bulk-grid tr[data-id="${r.id}"]`); if (!tr) return;
  const locked = r._status === 'booked' || r._status === 'booking';
  tr.className = r._status;
  const cc = $('.c-cour', tr); cc.className = `c-cour ${r.courier}`; const sel = $('select', cc); sel.value = r.courier; sel.disabled = locked;
  $$('td input[data-k]', tr).forEach(inp => {
    const k = inp.dataset.k, td = inp.parentElement, col = COLS.find(c => c.key === k);
    td.classList.toggle('bad', !!r._errs[k] && !locked); td.title = r._errs[k] || '';
    inp.readOnly = locked;
    if (col?.list) inp.setAttribute('list', col.list(r));
    if (document.activeElement !== inp && inp.value !== String(r[k] ?? '')) inp.value = r[k] ?? '';
  });
  $('.c-st', tr).innerHTML = statusHtml(r);
}
function counts() {
  const c = { all: state.rows.length, ready: 0, errors: 0, booked: 0, failed: 0, postex: 0, trax: 0, flaship: 0 };
  for (const r of state.rows) {
    c[r.courier]++;
    if (r._status === 'booked') c.booked++; else if (r._status === 'failed') c.failed++;
    if (r._status !== 'booked' && Object.keys(r._errs).length) c.errors++; else if (r._status === 'draft') c.ready++;
  }
  return c;
}
function updateSummary() {
  const c = counts(), sel = state.rows.filter(r => r._sel);
  $('#bulk-chips').innerHTML = [['all', 'All'], ['ready', 'Ready'], ['errors', 'Needs fixing'], ['booked', 'Booked'], ['failed', 'Failed']]
    .map(([k, l]) => `<span class="chip ${state.filter === k ? 'active' : ''}" data-f="${k}">${l}<span class="n">${c[k]}</span></span>`).join('');
  $('#bulk-cchips').innerHTML = [['', 'All couriers'], ...COURIER_KEYS.filter(k => c[k] || state.settings?.[k]?.keySet).map(k => [k, NAME[k]])]
    .map(([k, l]) => `<span class="chip ${state.cfilter === k ? 'active' : ''}" data-cf="${k}">${l}${k ? `<span class="n">${c[k]}</span>` : ''}</span>`).join('');
  const bookable = sel.filter(r => r._status !== 'booked' && !Object.keys(r._errs).length);
  const bookedSel = sel.filter(r => r._status === 'booked').length;
  const by = cc => bookable.filter(r => r.courier === cc).length;
  $('#bulk-summary').textContent = `${sel.length} selected · ready: ${COURIER_KEYS.filter(k => by(k) || state.settings?.[k]?.keySet).map(k => `${by(k)} ${NAME[k]}`).join(', ') || '0'} · ${c.booked} booked`;
  $('#bulk-book').textContent = `Book selected (${bookable.length})`;
  $('#bulk-print').textContent = `🖨 Print slips (${bookedSel || c.booked})`;
  saveDraft();
}
$('.chips').addEventListener('click', e => {
  const f = e.target.closest('[data-f]'), cf = e.target.closest('[data-cf]');
  if (f) state.filter = f.dataset.f; if (cf) state.cfilter = cf.dataset.cf;
  if (f || cf) renderBulk();
});
$('#bulk-search').addEventListener('input', e => { state.search = e.target.value.trim(); renderBulk(); });

const rowById = id => state.rows.find(r => r.id === Number(id));
function changeCourier(r, c) {
  if (r.courier === c) return;
  r.courier = c; r._switched = false; r.pickupId = '';
  if (!r.ptype || !ptypeOk(c, r.ptype)) r.ptype = defaultPtype(c);
  const m = matchCity(c, r.city); if (m) r.city = m.name;
}
$('#bulk-grid').addEventListener('change', e => {
  if (e.target.dataset.k !== 'courier') return;
  const r = rowById(e.target.closest('tr').dataset.id); if (!r) return;
  changeCourier(r, e.target.value);
  if (r._status === 'failed') { r._status = 'draft'; r._error = ''; }
  r._errs = validate(r); updateRowDom(r); updateSummary();
});
$('#bulk-grid').addEventListener('input', e => {
  const inp = e.target, tr = inp.closest('tr'); if (!tr) return;
  const r = rowById(tr.dataset.id); if (!r) return;
  if (inp.classList.contains('rsel')) { r._sel = inp.checked; updateSummary(); return; }
  if (!inp.dataset.k || inp.dataset.k === 'courier' || r._status === 'booked') return;
  r[inp.dataset.k] = inp.value;
  if (r._status === 'failed') { r._status = 'draft'; r._error = ''; }
  r._errs = validate(r); updateRowDom(r); updateSummary();
});
$('#bulk-grid').addEventListener('focusout', e => {
  const k = e.target.dataset?.k; if (!k || k === 'courier') return;
  const r = rowById(e.target.closest('tr').dataset.id); if (!r || r._status === 'booked') return;
  if (k === 'city') { autoSwitch(r); const m = matchCity(r.courier, r.city); if (m) r.city = m.name; }
  if (k === 'customerPhone') { const p = normalizePhone(r.customerPhone); if (p) r.customerPhone = p; }
  r._errs = validate(r); updateRowDom(r); updateSummary();
});
$('#bulk-grid').addEventListener('keydown', e => {
  const k = e.target.dataset?.k;
  if (!k || k === 'courier' || !['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
  if (e.key !== 'Enter' && e.target.getAttribute('list')) return;
  const tr = e.target.closest('tr'), next = e.key === 'ArrowUp' ? tr.previousElementSibling : tr.nextElementSibling;
  if (next) { e.preventDefault(); $(`[data-k="${k}"]`, next).focus(); }
});
$('#bulk-add').onclick = () => { state.rows.push(newRow()); state.filter = 'all'; renderBulk(); $('#bulk-grid tbody tr:last-child input[data-k]')?.focus(); };
$('#bulk-del').onclick = () => {
  const sel = state.rows.filter(r => r._sel && rowVisible(r));
  if (!sel.length) return toast('Select rows first', 'bad');
  if (!confirm(`Delete ${sel.length} row(s) from the grid? (Booked orders stay booked with the courier.)`)) return;
  const ids = new Set(sel.map(r => r.id)); state.rows = state.rows.filter(r => !ids.has(r.id)); renderBulk();
};
$('#bulk-clear').onclick = () => { if (state.rows.length && confirm('Clear the whole grid?')) { state.rows = []; renderBulk(); } };
$('#bulk-apply').onclick = () => {
  const k = $('#bulk-field').value; const v = $('#bulk-value').value.trim();
  const sel = state.rows.filter(r => r._sel && r._status !== 'booked' && rowVisible(r));
  if (!sel.length) return toast('Select rows first', 'bad');
  if (k === 'courier') {
    const c = /trax|sonic/i.test(v) ? 'trax' : /post/i.test(v) ? 'postex' : /flash/i.test(v) ? 'flaship' : null;
    if (!c) return toast('Type PostEx, Trax or Flaship', 'bad');
    sel.forEach(r => changeCourier(r, c));
  } else {
    sel.forEach(r => { r[k] = v; if (k === 'city') { r._switched = false; autoSwitch(r); const m = matchCity(r.courier, v); if (m) r.city = m.name; } });
  }
  sel.forEach(r => { if (r._status === 'failed') r._status = 'draft'; r._errs = validate(r); });
  renderBulk(); toast(`Updated ${sel.length} row(s)`, 'ok');
};

/* import */
const ALIASES = {
  courier: ['courier', 'carrier', 'service', 'couriername'],
  orderRef: ['orderref', 'orderrefnumber', 'ref', 'refno', 'reference', 'orderno', 'ordernumber', 'orderid', 'order', 'invoiceno'],
  customerName: ['customername', 'customer', 'name', 'consigneename', 'consignee', 'receiver', 'receivername', 'fullname'],
  customerPhone: ['phone', 'customerphone', 'mobile', 'mobileno', 'contact', 'phoneno', 'phonenumber', 'contactno', 'cell', 'consigneephone', 'whatsapp', 'phone1'],
  customerPhone2: ['phone2', 'altphone', 'alternatephone', 'mobile2', 'secondphone'],
  customerEmail: ['email', 'customeremail', 'emailaddress'],
  address: ['address', 'deliveryaddress', 'customeraddress', 'shippingaddress', 'consigneeaddress', 'fulladdress'],
  city: ['city', 'cityname', 'destination', 'destinationcity', 'deliverycity', 'shippingcity'],
  cod: ['codamount', 'cod', 'codrs', 'amount', 'invoicepayment', 'price', 'total', 'collectamount', 'collectableamount'],
  items: ['items', 'qty', 'quantity', 'pieces', 'noofitems', 'totalitems'],
  description: ['description', 'orderdetail', 'orderdetails', 'details', 'product', 'products', 'productdetail', 'itemdetail', 'productname'],
  weightKg: ['weight', 'bookingweight', 'weightkg', 'kg'],
  pickupId: ['pickup', 'pickupaddresscode', 'pickupcode', 'pickupid'],
  ptype: ['ordertype', 'type', 'producttype'],
  notes: ['notes', 'transactionnotes', 'remarks', 'note', 'instructions', 'specialinstructions'],
};
function fromGeneric(raw) {
  const headers = Object.keys(raw[0]), map = {};
  for (const [field, names] of Object.entries(ALIASES)) for (const n of names) {
    const h = headers.find(h => norm(h) === n);
    if (h && !Object.values(map).includes(h)) { map[field] = h; break; }
  }
  const missing = ['customerName', 'customerPhone', 'address', 'city'].filter(f => !map[f]);
  if (missing.length) toast('Columns not found: ' + missing.join(', ') + '. Use the template headers.', 'bad');
  return raw.filter(r => Object.values(r).some(v => String(v).trim()))
    .map(r => { const o = {}; for (const [f, h] of Object.entries(map)) o[f] = r[h]; return o; });
}
function fromShopify(raw) {
  const get = (r, n) => { const h = Object.keys(r).find(h => norm(h) === n); return h ? String(r[h] ?? '').trim() : ''; };
  const groups = new Map();
  for (const r of raw) {
    const name = get(r, 'name'); if (!name) continue;
    if (!groups.has(name)) groups.set(name, { first: r, lines: [] });
    const li = get(r, 'lineitemname');
    if (li) groups.get(name).lines.push({ qty: parseInt(get(r, 'lineitemquantity'), 10) || 1, name: li, sku: get(r, 'lineitemsku') });
  }
  return [...groups].map(([name, { first: r, lines }]) => {
    const fin = get(r, 'financialstatus').toLowerCase(), total = get(r, 'total').replace(/,/g, ''), outst = get(r, 'outstandingbalance').replace(/,/g, '');
    const cod = outst !== '' ? outst : (fin === 'paid' ? '0' : total);
    return {
      orderRef: name.replace(/^#/, ''), customerName: get(r, 'shippingname') || get(r, 'billingname'),
      customerPhone: get(r, 'shippingphone') || get(r, 'phone') || get(r, 'billingphone'), customerEmail: get(r, 'email'),
      address: [get(r, 'shippingaddress1'), get(r, 'shippingaddress2')].filter(Boolean).join(', ') || get(r, 'shippingstreet'),
      city: get(r, 'shippingcity'), cod: cod ? String(Math.round(Number(cod) || 0)) : '',
      items: lines.reduce((s, l) => s + l.qty, 0) || 1,
      description: lines.map(l => `${l.qty}x ${l.name}${l.sku ? ` (${l.sku})` : ''}`).join(', '), notes: get(r, 'notes'),
    };
  });
}
async function markBookedEarlier() {
  const drafts = state.rows.filter(r => r._status === 'draft' && String(r.orderRef || '').trim());
  if (!drafts.length) return;
  try {
    const res = await api('POST', '/api/orders/check-duplicates', { list: drafts.map(r => ({ courier: r.courier, orderRef: r.orderRef })) });
    res.forEach((tn, i) => { if (tn) { const r = drafts[i]; r._status = 'booked'; r._tracking = tn; r._note = 'booked earlier'; r._sel = false; } });
  } catch (_) {}
}
$('#bulk-file').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  try {
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: false });
    const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: false });
    if (!raw.length) return toast('The file is empty', 'bad');
    const hn = Object.keys(raw[0]).map(norm);
    const shopify = hn.includes('lineitemname') && (hn.includes('shippingname') || hn.includes('shippingaddress1'));
    const data = shopify ? fromShopify(raw) : fromGeneric(raw);
    const existing = new Set(state.rows.map(r => r.courier + '|' + r.orderRef));
    let skipped = 0, switched = 0;
    for (const d of data) {
      const r = newRow(d);
      if (r.orderRef && existing.has(r.courier + '|' + r.orderRef)) { skipped++; state.nextId--; continue; }
      if (r._switched) switched++;
      state.rows.push(r);
    }
    await markBookedEarlier();
    state.filter = 'all'; renderBulk();
    const c = counts();
    toast(`${shopify ? 'Shopify export' : 'File'}: added ${data.length - skipped}${skipped ? `, skipped ${skipped} duplicates` : ''}${switched ? `, ${switched} auto-switched courier` : ''}. ${c.errors} need fixing.`, c.errors ? '' : 'ok');
  } catch (err) { toast('Could not read file: ' + err.message, 'bad'); }
});
$('#bulk-template').onclick = () => {
  const head = ['Courier', 'Order Ref', 'Customer Name', 'Phone', 'Address', 'City', 'COD Amount', 'Items', 'Description', 'Weight (kg)', 'Pickup Code', 'Type', 'Notes', 'Email'];
  const ws = XLSX.utils.aoa_to_sheet([head,
    ['PostEx', '1001', 'Ayesha Khan', '03001234567', 'House 12, Street 4, Gulberg III', 'Lahore', 3500, 2, '2x Lawn Suit (M)', 0.5, '', 'Normal', 'Call before delivery', ''],
    ['Trax', '1002', 'Bilal Ahmed', '03211234567', 'Flat 5, Block 7, Clifton', 'Karachi', 0, 1, '1x Watch (prepaid)', 0.5, '', 'Watches', '', 'bilal@example.com'],
    ['Flaship', '1003', 'Sana Malik', '03331234567', 'House 9, F-7/2', 'Islamabad', 2200, 1, '1x Handbag', 0.8, '', flOptions()[0]?.label || 'Leopard overnight', '', '']]);
  ws['!cols'] = [8, 10, 18, 14, 40, 14, 12, 7, 30, 11, 11, 12, 24, 20].map(wch => ({ wch }));
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Orders'); XLSX.writeFile(wb, 'bookmax-template.xlsx');
};

/* book */
$('#bulk-book').onclick = async () => {
  if (state.running) return;
  const queue = state.rows.filter(r => r._sel && r._status !== 'booked' && !Object.keys(r._errs).length);
  if (!queue.length) return toast('Nothing ready to book. Select rows and fix the red cells.', 'bad');
  const s = state.settings, n = c => queue.filter(r => r.courier === c).length;
  const parts = COURIER_KEYS.filter(n).map(c => `${n(c)} on ${NAME[c]} ${s[c].env === 'test' ? 'TEST' : 'LIVE'}`);
  if (!confirm(`Book ${parts.join(' and ')}?`)) return;
  const blank = queue.filter(r => !String(r.orderRef || '').trim());
  if (blank.length) {
    try { const res = await api('POST', '/api/refs/reserve', { count: blank.length }); blank.forEach((r, i) => { r.orderRef = res.refs[i]; updateRowDom(r); }); state.settings.general.refNext = res.next; refPlaceholder(); saveDraft(); }
    catch (e) { return toast('Could not create order refs: ' + e.message, 'bad'); }
  }
  state.running = true; state.stop = false;
  const batch = 'B' + new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 19).replace(/\D/g, '');
  $('#bulk-book').disabled = true; $('#bulk-stop').classList.remove('hidden');
  const bar = $('#bulk-progress'); bar.classList.remove('hidden');
  let done = 0, ok = 0, fail = 0;
  const tick = () => { bar.firstElementChild.style.width = (done / queue.length * 100) + '%'; bar.lastElementChild.textContent = `${done} / ${queue.length} · ✓ ${ok} · ✗ ${fail}`; };
  tick();
  let idx = 0;
  const worker = async () => {
    while (idx < queue.length && !state.stop) {
      const r = queue[idx++];
      r._status = 'booking'; updateRowDom(r);
      try {
        let res;
        for (let attempt = 0; ; attempt++) {
          try { res = await api('POST', '/api/orders', { ...toPayload(r), batch }); break; }
          catch (e) { if (attempt < 1 && (e.status === 0 || e.status === 504 || e.status === 502 && /reach|answer/i.test(e.message))) { await sleep(1200); continue; } throw e; }
        }
        r._status = 'booked'; r._tracking = res.record.trackingNumber; r._note = res.record.via ? flCourierName(res.record.via) : ''; r._date = res.record.date; r._via = res.record.via || ''; ok++;
      } catch (e) {
        if (e.status === 409 && e.data?.details?.trackingNumber) { r._status = 'booked'; r._tracking = e.data.details.trackingNumber; r._note = 'booked earlier'; ok++; }
        else { r._status = 'failed'; r._error = e.message; fail++; if (e.status === 401) state.stop = true; }
      }
      done++; updateRowDom(r); tick();
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, s.general.bookingConcurrency || 4) }, worker));
  queue.forEach(r => { if (r._status === 'booking') r._status = 'draft'; });
  state.running = false; $('#bulk-book').disabled = false; $('#bulk-stop').classList.add('hidden');
  renderBulk();
  toast(`Booked ${ok}${fail ? `, failed ${fail} (see red rows)` : ''}${state.stop ? ' — stopped' : ''}`, fail ? 'bad' : 'ok');
  setTimeout(() => bar.classList.add('hidden'), 4000);
};
$('#bulk-stop').onclick = () => { state.stop = true; toast('Stopping after current orders…'); };
const bookedRows = () => { const b = state.rows.filter(r => r._status === 'booked'), sel = b.filter(r => r._sel); return (sel.length ? sel : b).map(r => ({ courier: r.courier, trackingNumber: r._tracking, date: r._date, via: r._via })); };
$('#bulk-print').onclick = () => printSlips(bookedRows());
$('#bulk-sheet').onclick = () => sheets(bookedRows());
$('#bulk-export').onclick = () => {
  if (!state.rows.length) return;
  downloadCsv(`bookmax-bulk-${pkToday()}.csv`, ['Status', 'Courier', 'Tracking', ...COLS.map(c => c.label), 'Error'],
    state.rows.map(r => [r._status, NAME[r.courier], r._tracking, ...COLS.map(c => r[c.key]), r._error || Object.values(r._errs).join('; ')]));
};
let draftT;
function saveDraft() {
  clearTimeout(draftT);
  draftT = setTimeout(() => { try { if (state.account) localStorage.setItem('bm2_bulk:' + state.account, JSON.stringify(state.rows.map(({ _errs, ...rest }) => rest))); } catch (_) {} }, 500);
}
function restoreDraft() {
  try {
    state.rows = []; state.nextId = 1;
    const d = JSON.parse(localStorage.getItem('bm2_bulk:' + state.account) || '[]');
    if (!Array.isArray(d) || !d.length) { renderBulk(); return; }
    state.rows = d.map(x => ({ ...x, _status: x._status === 'booking' ? 'draft' : x._status, _errs: {} }));
    state.nextId = Math.max(...state.rows.map(r => r.id)) + 1;
    renderBulk();
  } catch (_) {}
}
function revalidateAll() { state.rows.forEach(r => { r._errs = validate(r); }); renderBulk(); }

/* ---------------- Orders ---------------- */
$('#ord-from').value = pkDaysAgo(7); $('#ord-to').value = pkToday();
$('#ord-tabs').addEventListener('change', e => {
  state.ordCourier = e.target.value; state.orders = []; state.ordSel.clear();
  $('#ord-status').classList.toggle('hidden', state.ordCourier !== 'postex');
  $('#ord-fstatus').classList.toggle('hidden', state.ordCourier !== 'flaship');
  $('#ord-refresh').classList.toggle('hidden', state.ordCourier !== 'trax');
  $('#ord-empty').textContent = 'Pick a date range and press Load.'; renderOrders();
});
const ORD_COLS = [['trackingNumber', 'Tracking'], ['orderRef', 'Ref'], ['customerName', 'Customer'], ['customerPhone', 'Phone'], ['city', 'City'], ['cod', 'COD'], ['status', 'Status'], ['date', 'Date']];
const ordVisible = () => { const q = state.ordSearch.toLowerCase(); return state.orders.filter(o => !q || ORD_COLS.some(([k]) => String(o[k] ?? '').toLowerCase().includes(q))); };
/* ---------- WhatsApp order-fulfilment message ---------- */
/* tracking numbers already messaged, kept per account in this browser */
const waSentKey = () => 'bm2_wa_sent:' + (state.account || '');
const waSentSet = () => { try { return new Set(JSON.parse(localStorage.getItem(waSentKey()) || '[]')); } catch (_) { return new Set(); } };
const waSent = { has: tn => waSentSet().has(tn) };
function markWaSent(tn) { const s = waSentSet(); s.add(tn); try { localStorage.setItem(waSentKey(), JSON.stringify([...s].slice(-5000))); } catch (_) {} }
const canMessage = o => !o.cancelled && !/cancel|return|expired/i.test(o.status || '');
/** 03xxxxxxxxx → 923xxxxxxxxx for wa.me; null if it isn't a Pakistani mobile number */
const waPhone = p => { const d = normalizePhone(p); return /^03\d{9}$/.test(d) ? '92' + d.slice(1) : null; };
function trackLink(courier, tn) {
  const g = state.settings?.general || {}, pat = { postex: g.trackUrlPostex, trax: g.trackUrlTrax, flaship: g.trackUrlFlaship }[courier];
  return pat ? pat.replace(/\{tn\}/gi, encodeURIComponent(tn)) : '';
}
function fulfilmentMessage(o) {
  const link = trackLink(o.courier, o.trackingNumber);
  const items = clean(o.description) || (o.items ? `${o.items} item${o.items > 1 ? 's' : ''}` : 'your items');
  const cod = Number(o.cod) || 0;
  const v = {
    name: clean(o.customerName) || 'there', trackingnumber: o.trackingNumber, trackingid: o.trackingNumber, trackinglink: link || o.trackingNumber,
    'trackingid/trackinglink': link || o.trackingNumber, items, totalamount: cod ? `Rs ${cod.toLocaleString('en-PK')}` : 'Rs 0 (paid)',
    total: cod ? `Rs ${cod.toLocaleString('en-PK')}` : 'Rs 0 (paid)', city: clean(o.city), destination: clean(o.city), orderref: clean(o.orderRef), order: clean(o.orderRef),
    courier: o.via ? flCourierName(o.via) : NAME[o.courier] || '',
  };
  const tpl = state.settings?.general.waTemplate || '';
  return tpl.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (m, k) => { const key = k.toLowerCase().replace(/\s+/g, ''); return key in v ? v[key] : m; });
}
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim();
async function openWhatsApp(o) {
  // live order lists don't include the products — fetch them from tracking once
  if (!o.description && !o._detailed) {
    try { const d = await api('GET', `/api/track/${o.courier}/${encodeURIComponent(o.trackingNumber)}`); for (const k of ['description', 'items', 'customerName', 'city', 'cod', 'customerPhone']) if (!o[k] && d[k]) o[k] = d[k]; } catch (_) {}
    o._detailed = true;
  }
  const phone = waPhone(o.customerPhone);
  modal(`<h2>💬 WhatsApp ${esc(o.customerName || '')}</h2>
    <p class="muted sm">${phone ? `To +${phone}` : `<span class="err">"${esc(o.customerPhone || '')}" isn't a valid mobile number — fix it below.</span>`} · ${cbadge(o.courier)} ${esc(o.trackingNumber)}</p>
    <div class="form">
      <label>Phone<input id="wa-to" value="${esc(normalizePhone(o.customerPhone) || o.customerPhone || '')}" inputmode="tel"></label>
      <label>Message <small class="muted">(edit the template in Settings → WhatsApp message)</small><textarea id="wa-msg" rows="12">${esc(fulfilmentMessage(o))}</textarea></label>
      <div class="actions"><a class="btn primary" id="wa-open" target="_blank" rel="noopener">Open in WhatsApp</a><button class="btn ghost" id="wa-copy" type="button">Copy message</button></div>
      <p class="muted sm">WhatsApp opens with the message filled in — press Send there.</p>
    </div>`);
  const upd = () => { const p = waPhone($('#wa-to').value); $('#wa-open').href = p ? `https://wa.me/${p}?text=${encodeURIComponent($('#wa-msg').value)}` : '#'; $('#wa-open').classList.toggle('disabled', !p); };
  $('#wa-to').oninput = upd; $('#wa-msg').oninput = upd; upd();
  $('#wa-open').onclick = e => { if (!waPhone($('#wa-to').value)) { e.preventDefault(); return toast('Enter a valid mobile number (03xxxxxxxxx)', 'bad'); } markWaSent(o.trackingNumber); renderOrders(); };
  $('#wa-copy').onclick = async () => { try { await navigator.clipboard.writeText($('#wa-msg').value); toast('Message copied', 'ok'); } catch (_) { toast('Copy failed — select the text and copy it', 'bad'); } };
}
$('#ord-table').addEventListener('click', e => {
  const b = e.target.closest('[data-wa]'); if (!b) return;
  const o = state.orders.find(x => x.trackingNumber === b.dataset.wa); if (o) openWhatsApp(o);
});

function renderOrders() {
  const vis = ordVisible();
  $('#ord-table thead').innerHTML = `<tr><th class="c-sel"><input type="checkbox" id="ord-all"></th>${ORD_COLS.map(c => `<th>${c[1]}</th>`).join('')}<th></th></tr>`;
  $('#ord-table tbody').innerHTML = vis.map(o => `<tr><td class="c-sel"><input type="checkbox" data-tn="${esc(o.trackingNumber)}" ${state.ordSel.has(o.trackingNumber) ? 'checked' : ''}></td>
    <td><span class="tn" data-track="${esc(o.trackingNumber)}" data-courier="${o.courier}">${esc(o.trackingNumber)}</span>${o.viaName ? ` <span class="muted sm">${esc(o.viaName)}</span>` : ''}${o.cancelled ? ' <span class="pill red">cancelled</span>' : ''}</td><td>${esc(o.orderRef)}</td><td>${esc(o.customerName)}</td>
    <td>${esc(o.customerPhone)}</td><td>${esc(o.city)}</td><td>${esc(o.cod)}</td><td>${statusPill(o.status)}</td><td>${esc(String(o.date || '').slice(0, 16))}</td>
    <td>${canMessage(o) ? `<button class="btn sm wa-btn ${waSent.has(o.trackingNumber) ? 'sent' : ''}" data-wa="${esc(o.trackingNumber)}" title="Send the order-on-its-way message on WhatsApp">${waSent.has(o.trackingNumber) ? '✓ Sent' : '💬 WhatsApp'}</button>` : ''}</td></tr>`).join('');
  $('#ord-empty').classList.toggle('hidden', state.orders.length > 0);
  $('#ord-all').checked = vis.length > 0 && vis.every(o => state.ordSel.has(o.trackingNumber));
  $('#ord-all').onchange = e => { vis.forEach(o => (e.target.checked ? state.ordSel.add(o.trackingNumber) : state.ordSel.delete(o.trackingNumber))); renderOrders(); };
  $('#ord-summary').textContent = `${state.orders.length} orders · ${state.ordSel.size} selected`;
}
$('#ord-table').addEventListener('change', e => { const tn = e.target.dataset.tn; if (!tn) return; e.target.checked ? state.ordSel.add(tn) : state.ordSel.delete(tn); $('#ord-summary').textContent = `${state.orders.length} orders · ${state.ordSel.size} selected`; });
$('#ord-search').addEventListener('input', e => { state.ordSearch = e.target.value.trim(); renderOrders(); });
function datesBetween(a, b) {
  const out = []; let d = new Date(a + 'T00:00:00Z'); const end = new Date(b + 'T00:00:00Z');
  while (d <= end && out.length < 93) { out.push(d.toISOString().slice(0, 10)); d = new Date(d.getTime() + 864e5); }
  return out.reverse();
}
async function bookingsInRange(from, to, courier) {
  const days = datesBetween(from, to), all = [];
  await runPool(days.map(day => async () => { all.push(...(await api('GET', `/api/bookings?date=${day}${courier ? '&courier=' + courier : ''}`))); }), 4);
  return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
$('#ord-load').onclick = async () => {
  const btn = $('#ord-load'); btn.disabled = true; btn.textContent = 'Loading…';
  try {
    if (state.ordCourier === 'postex') state.orders = await api('GET', `/api/postex/orders?from=${$('#ord-from').value}&to=${$('#ord-to').value}&status=${$('#ord-status').value}`);
    else if (state.ordCourier === 'flaship') {
      const all = [];
      for (let page = 1; page <= 50; page++) {
        const r = await api('GET', `/api/flaship/orders?from=${$('#ord-from').value}&to=${$('#ord-to').value}&status=${$('#ord-fstatus').value}&page=${page}`);
        all.push(...r.results);
        btn.textContent = `Loading… ${all.length}${r.count ? ' / ' + r.count : ''}`;
        if (!r.results.length || all.length >= r.count) break;
      }
      state.orders = all.map(o => ({ ...o, viaName: flCourierName(o.via) }));
    }
    else state.orders = (await bookingsInRange($('#ord-from').value, $('#ord-to').value, 'trax')).map(r => ({ ...r, status: r.cancelled ? 'Cancelled' : (r.status || 'Booked'), date: r.createdAt.replace('T', ' ') }));
    state.ordSel.clear(); renderOrders();
    if (!state.orders.length) $('#ord-empty').textContent = 'No orders in this range.';
  } catch (e) { toast(e.message, 'bad'); }
  finally { btn.disabled = false; btn.textContent = 'Load'; }
};
$('#ord-refresh').onclick = async () => {
  const list = state.orders.filter(o => !o.cancelled && (!state.ordSel.size || state.ordSel.has(o.trackingNumber)));
  if (!list.length) return toast('Load Trax orders first', 'bad');
  const bar = $('#ord-progress'); bar.classList.remove('hidden'); let done = 0;
  await runPool(list.map(o => async () => {
    try { o.status = (await api('GET', `/api/status/trax/${encodeURIComponent(o.trackingNumber)}`)).status || o.status; } catch (_) {}
    done++; bar.firstElementChild.style.width = (done / list.length * 100) + '%'; bar.lastElementChild.textContent = `Refreshing ${done} / ${list.length}`;
  }), state.settings.general.printConcurrency || 4);
  renderOrders(); setTimeout(() => bar.classList.add('hidden'), 1500);
};
const ordItems = () => state.orders.filter(o => state.ordSel.has(o.trackingNumber)).map(o => ({ courier: o.courier, trackingNumber: o.trackingNumber, date: o.date?.slice(0, 10), via: o.via }));
$('#ord-print').onclick = () => printSlips(ordItems());
$('#ord-sheet').onclick = () => sheets(ordItems());
$('#ord-cancel').onclick = async () => { if (await cancelMany(ordItems())) $('#ord-load').click(); };
$('#ord-export').onclick = () => downloadCsv(`${state.ordCourier}-orders-${pkToday()}.csv`, ORD_COLS.map(c => c[1]), ordVisible().map(o => ORD_COLS.map(([k]) => o[k])));

/* ---------------- History ---------------- */
$('#hist-from').value = pkDaysAgo(6); $('#hist-to').value = pkToday();
const HIST_COLS = [['courier', 'Courier'], ['trackingNumber', 'Tracking'], ['orderRef', 'Ref'], ['customerName', 'Customer'], ['customerPhone', 'Phone'], ['city', 'City'], ['cod', 'COD'], ['items', 'Items'], ['description', 'Description'], ['status', 'Last status'], ['createdAt', 'Booked at']];
async function loadHistory() {
  try { state.history = await bookingsInRange($('#hist-from').value, $('#hist-to').value, $('#hist-courier').value); }
  catch (e) { return toast(e.message, 'bad'); }
  const batches = new Map();
  state.history.forEach(h => { if (h.batch) batches.set(h.batch, (batches.get(h.batch) || 0) + 1); });
  const fmt = b => { const d = b.slice(1); return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)} ${d.slice(8, 10)}:${d.slice(10, 12)}`; };
  $('#hist-batch').innerHTML = `<option value="">All batches</option>${[...batches].map(([b, n]) => `<option value="${esc(b)}">Bulk ${fmt(b)} (${n})</option>`).join('')}`;
  $('#hist-batch').value = batches.has(state.histBatch) ? state.histBatch : '';
  state.histSel.clear(); renderHistory();
}
const histVisible = () => {
  const q = state.histSearch.toLowerCase(), b = $('#hist-batch').value;
  return state.history.filter(h => (!b || h.batch === b) && (!q || HIST_COLS.some(([k]) => String(h[k] ?? '').toLowerCase().includes(q))));
};
function renderHistory() {
  const vis = histVisible();
  $('#hist-table thead').innerHTML = `<tr><th class="c-sel"><input type="checkbox" id="hist-all"></th>${HIST_COLS.map(c => `<th>${c[1]}</th>`).join('')}</tr>`;
  $('#hist-table tbody').innerHTML = vis.slice(0, 5000).map(h => `<tr><td class="c-sel"><input type="checkbox" data-tn="${esc(h.trackingNumber)}" ${state.histSel.has(h.trackingNumber) ? 'checked' : ''}></td>
    <td>${cbadge(h.courier)}${h.via ? ` <span class="muted sm">${esc(flCourierName(h.via))}</span>` : ''}</td><td><span class="tn" data-track="${esc(h.trackingNumber)}" data-courier="${h.courier}">${esc(h.trackingNumber)}</span>${h.cancelled ? ' <span class="pill red">cancelled</span>' : ''}</td>
    <td>${esc(h.orderRef)}</td><td>${esc(h.customerName)}</td><td>${esc(h.customerPhone)}</td><td>${esc(h.city)}</td><td>${esc(h.cod)}</td><td>${esc(h.items)}</td>
    <td style="max-width:240px;overflow:hidden;text-overflow:ellipsis">${esc(h.description)}</td><td>${h.status ? statusPill(h.status) : '<span class="muted">—</span>'}</td><td>${esc(new Date(h.createdAt).toLocaleString())}</td></tr>`).join('');
  $('#hist-empty').classList.toggle('hidden', vis.length > 0);
  $('#hist-all').checked = vis.length > 0 && vis.every(h => state.histSel.has(h.trackingNumber));
  $('#hist-all').onchange = e => { vis.forEach(h => (e.target.checked ? state.histSel.add(h.trackingNumber) : state.histSel.delete(h.trackingNumber))); renderHistory(); };
  $('#hist-summary').textContent = `${vis.length} shown · ${state.histSel.size} selected`;
}
$('#hist-table').addEventListener('change', e => { const tn = e.target.dataset.tn; if (!tn) return; e.target.checked ? state.histSel.add(tn) : state.histSel.delete(tn); $('#hist-summary').textContent = `${histVisible().length} shown · ${state.histSel.size} selected`; });
$('#hist-load').onclick = loadHistory;
$('#hist-batch').onchange = e => { state.histBatch = e.target.value; state.histSel = new Set(histVisible().map(h => h.trackingNumber)); renderHistory(); };
$('#hist-search').addEventListener('input', e => { state.histSearch = e.target.value.trim(); renderHistory(); });
const histItems = () => (state.histSel.size ? state.history.filter(h => state.histSel.has(h.trackingNumber)) : histVisible()).filter(h => !h.cancelled).map(h => ({ courier: h.courier, trackingNumber: h.trackingNumber, date: h.date, via: h.via }));
$('#hist-print').onclick = () => printSlips(histItems());
$('#hist-sheet').onclick = () => sheets(histItems());
$('#hist-cancel').onclick = async () => { if (!state.histSel.size) return toast('Select orders to cancel', 'bad'); if (await cancelMany(histItems())) loadHistory(); };
$('#hist-export').onclick = () => downloadCsv(`bookmax-booked-${pkToday()}.csv`, HIST_COLS.map(c => c[1]), histVisible().map(h => HIST_COLS.map(([k]) => (k === 'courier' ? NAME[h[k]] : h[k]))));

/* ---------------- Print by tracking ---------------- */
const parseTns = () => [...new Set($('#print-list').value.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean))];
function printCount() {
  const l = parseTns(), n = c => l.filter(t => courierFromTn(t) === c).length, unk = l.length - COURIER_KEYS.reduce((a, c) => a + n(c), 0);
  $('#print-count').textContent = `${COURIER_KEYS.map(c => `${n(c)} ${NAME[c]}`).join(' · ')}${unk ? ` · ${unk} not recognised` : ''}`;
}
$('#print-list').addEventListener('input', printCount);
$('#print-digits').addEventListener('change', printCount);
$('#print-go').onclick = () => printSlips(parseTns());
$('#print-sheet').onclick = () => sheets(parseTns());

/* ---------------- start ---------------- */
document.addEventListener('DOMContentLoaded', () => { boot().catch(e => toast('Could not start: ' + e.message, 'bad')); });
window.addEventListener('load', () => { renderBulk(); syncBulkList(); });
