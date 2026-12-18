import { store, pool } from './store.mjs';
import { HttpError, clean, normalizePhone, norm, pkDate } from './util.mjs';
import * as postex from './postex.mjs';
import * as trax from './trax.mjs';
import * as flaship from './flaship.mjs';
import { loadSettings, updateSettings } from './settings.mjs';

export const COURIERS = { postex, trax, flaship };
export const NAMES = { postex: 'PostEx', trax: 'Trax', flaship: 'Flaship' };
export const courierOf = c => {
  if (!COURIERS[c]) throw new HttpError(400, `Unknown courier "${c}"`);
  return COURIERS[c];
};

/* ---------- cached lookups ---------- */
export async function getMeta(s, courier, refresh = false, ns = '') {
  const key = `meta:${ns}${courier}:${s[courier].env}:${s[courier].baseUrl || ''}`;
  const st = store('cache');
  if (!refresh) {
    const hit = await st.get(key, { type: 'json' });
    if (hit && Date.now() - hit.at < 3600e3) return hit.data;
  }
  const data = await courierOf(courier).meta(s);
  await st.setJSON(key, { at: Date.now(), data });
  return data;
}

/* ---------- city matching (same rules as the browser) ---------- */
export const CITY_ALIASES = {
  isb: 'Islamabad', isd: 'Islamabad', pindi: 'Rawalpindi', rwp: 'Rawalpindi', khi: 'Karachi', lhr: 'Lahore',
  fsd: 'Faisalabad', lyallpur: 'Faisalabad', mul: 'Multan', mux: 'Multan', pesh: 'Peshawar', pew: 'Peshawar',
  grw: 'Gujranwala', gujranwalla: 'Gujranwala', skt: 'Sialkot', hyd: 'Hyderabad', qta: 'Quetta',
  dgk: 'Dera Ghazi Khan', dgkhan: 'Dera Ghazi Khan', dik: 'Dera Ismail Khan', dikhan: 'Dera Ismail Khan',
  ryk: 'Rahim Yar Khan', bwp: 'Bahawalpur', sgd: 'Sargodha', abt: 'Abbottabad', abbotabad: 'Abbottabad',
};
export function matchCity(cities, input) {
  const n = norm(input);
  if (!n) return null;
  const by = new Map(cities.map(c => [norm(c.name), c]));
  if (by.has(n)) return by.get(n);
  const alias = CITY_ALIASES[n];
  if (alias && by.has(norm(alias))) return by.get(norm(alias));
  const starts = cities.filter(c => norm(c.name).startsWith(n));
  if (starts.length === 1 && n.length >= 4) return starts[0];
  return null;
}

/* ---------- booking ---------- */
const refKey = (ns, courier, ref) => `${ns}${courier}:${ref}`;

export function normalizeOrder(b, s) {
  const g = s.general;
  return {
    courier: b.courier || g.defaultCourier,
    orderRef: clean(b.orderRef),
    customerName: clean(b.customerName),
    customerPhone: normalizePhone(b.customerPhone),
    customerPhone2: b.customerPhone2 ? normalizePhone(b.customerPhone2) : '',
    customerEmail: clean(b.customerEmail),
    address: clean(b.address),
    city: clean(b.city),
    cod: Number(String(b.cod ?? '').replace(/[^\d.]/g, '')) || 0,
    items: parseInt(b.items, 10) || Number(g.defaultItems) || 1,
    description: clean(b.description).slice(0, 500),
    weightKg: Number(b.weightKg) || Number(g.defaultWeight) || 0.5,
    notes: clean(b.notes).slice(0, 500),
    pickupId: clean(b.pickupId),
    returnId: clean(b.returnId),
    orderType: clean(b.orderType),
    invoiceDivision: parseInt(b.invoiceDivision, 10) || undefined,
    productTypeId: parseInt(b.productTypeId, 10) || undefined,
    shippingModeId: parseInt(b.shippingModeId, 10) || undefined,
    openShipment: b.openShipment === undefined || b.openShipment === '' ? undefined : (String(b.openShipment) === '1' || b.openShipment === true),
    pickupDate: /^\d{4}-\d{2}-\d{2}$/.test(b.pickupDate || '') ? b.pickupDate : undefined,
    courierCode: clean(b.courierCode).toLowerCase(),
    serviceType: clean(b.serviceType).toLowerCase(),
  };
}

/**
 * Hands out the next order refs from the account's format (prefix + running number, e.g. BM-1001),
 * skipping any ref already booked from BookMax on any courier, and moves the counter past them.
 */
export async function reserveRefs(ns, count = 1) {
  const s = await loadSettings(ns, true);
  const prefix = s.general.refPrefix ?? '';
  let n = Math.max(1, Math.floor(Number(s.general.refNext)) || 1);
  const refs = store('refs'), out = [];
  while (out.length < count) {
    const batch = Array.from({ length: Math.min(50, count - out.length + 5) }, (_, i) => prefix + (n + i));
    n += batch.length;
    const used = await pool(batch, 25, async ref => (await Promise.all(Object.keys(COURIERS).map(c => refs.get(refKey(ns, c, ref))))).some(Boolean));
    for (let i = 0; i < batch.length && out.length < count; i++) if (!used[i]) out.push(batch[i]);
    if (out.length === count) n = Number(out[out.length - 1].slice(prefix.length)) + 1;
  }
  await updateSettings(ns, { general: { refNext: n } });
  return { refs: out, next: n };
}

export async function bookOrder(s, body, ns = '') {
  const o = normalizeOrder(body, s);
  courierOf(o.courier);
  if (!o.orderRef) o.orderRef = (await reserveRefs(ns, 1)).refs[0];
  const errs = [];
  if (!o.orderRef) errs.push('Order ref missing');
  if (!o.customerName) errs.push('Customer name missing');
  if (!/^03\d{9}$/.test(o.customerPhone)) errs.push('Phone must be 03xxxxxxxxx');
  if (o.customerPhone2 && !/^03\d{9}$/.test(o.customerPhone2)) o.customerPhone2 = '';
  if (!o.address) errs.push('Address missing');
  if (!o.city) errs.push('City missing');
  if (errs.length) throw new HttpError(400, errs.join(', '));

  const meta = await getMeta(s, o.courier, false, ns);
  const city = matchCity(meta.cities, o.city);
  if (!city) throw new HttpError(400, `"${o.city}" is not a ${NAMES[o.courier]} delivery city`);
  o.city = city.name;
  if (o.courier === 'trax') {
    o.cityId = city.id;
    const mode = trax.SHIPPING_MODES[o.shippingModeId || s.trax.shippingModeId || 1];
    if (city.modes && !city.modes.some(m => norm(m) === norm(mode))) throw new HttpError(400, `Trax ${mode} is not available for ${city.name} (available: ${city.modes.join(', ')})`);
  }
  if (o.courier === 'flaship') {
    o.courierCode = o.courierCode || s.flaship.courierCode;
    o.serviceType = o.serviceType || s.flaship.serviceType || 'overnight';
    if (!o.courierCode) throw new HttpError(400, 'Choose which courier Flaship should use (Type column, or Settings → Flaship)');
    const via = meta.couriers?.find(c => c.code === o.courierCode);
    if (meta.couriers?.length && !via) throw new HttpError(400, `"${o.courierCode}" is not a courier on your Flaship account (${meta.couriers.map(c => c.name).join(', ')})`);
    if (city.couriers?.length && !city.couriers.includes(o.courierCode)) throw new HttpError(400, `${via?.name || o.courierCode} (via Flaship) does not deliver to ${city.name}`);
    if (!o.pickupId && !s.flaship.defaultPickup) o.defaultPickupId = meta.addresses?.find(a => a.isDefault)?.id || meta.addresses?.[0]?.id;
  }

  const refs = store('refs');
  if (!body.force) {
    const prev = await refs.get(refKey(ns, o.courier, o.orderRef), { type: 'json' });
    if (prev?.trackingNumber) throw new HttpError(409, 'Already booked from BookMax', { trackingNumber: prev.trackingNumber, courier: o.courier });
  }

  const tn = await courierOf(o.courier).book(s, o);
  const date = pkDate();
  const rec = {
    courier: o.courier, trackingNumber: tn, orderRef: o.orderRef, customerName: o.customerName, customerPhone: o.customerPhone,
    city: o.city, cod: o.cod, items: o.items, description: o.description, notes: o.notes, batch: clean(body.batch) || null,
    env: s[o.courier].env, date, createdAt: new Date().toISOString(),
    ...(o.courier === 'flaship' ? { via: o.courierCode, service: o.serviceType } : {}),
  };
  await Promise.all([
    store('bookings').setJSON(`${ns}${date}/${o.courier}/${tn}`, rec),
    refs.setJSON(refKey(ns, o.courier, o.orderRef), { trackingNumber: tn, date }),
  ]);
  return rec;
}

export async function checkDuplicates(list, ns = '') {
  const refs = store('refs');
  return pool(list.slice(0, 2000), 40, async x => {
    const r = await refs.get(refKey(ns, x.courier, clean(x.orderRef)), { type: 'json' });
    return r?.trackingNumber || null;
  });
}

export async function listBookings(date, courier, ns = '') {
  const st = store('bookings');
  const { blobs } = await st.list({ prefix: `${ns}${date}/${courier ? courier + '/' : ''}` });
  const recs = (await pool(blobs, 40, b => st.get(b.key, { type: 'json' }))).filter(Boolean);
  const statuses = await pool(recs, 40, r => store('status').get(`${ns}${r.trackingNumber}`, { type: 'json' }));
  recs.forEach((r, i) => { if (statuses[i]) { r.status = statuses[i].status; r.statusAt = statuses[i].at; } });
  return recs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function markCancelled(courier, tn, date, ns = '') {
  const st = store('bookings');
  let hit = date ? { key: `${ns}${date}/${courier}/${tn}` } : null;
  if (hit && !(await st.get(hit.key, { type: 'json' }))) hit = null;
  if (!hit) {
    const { blobs } = await st.list({ prefix: ns });
    hit = blobs.find(b => b.key.endsWith(`/${courier}/${tn}`) && (ns || !b.key.startsWith('u/')));
  }
  if (hit) {
    const rec = await st.get(hit.key, { type: 'json' });
    if (rec) {
      rec.cancelled = true;
      await st.setJSON(hit.key, rec);
      await store('refs').delete(refKey(ns, courier, rec.orderRef));
    }
  }
  await store('status').setJSON(`${ns}${tn}`, { status: 'Cancelled', at: new Date().toISOString() });
}

export const saveStatus = (ns, tn, status, source = 'refresh') => store('status').setJSON(`${ns}${tn}`, { status, at: new Date().toISOString(), source });
