// Flaship (partners.flaship.pk) Integration API client. One API key reaches every courier assigned to the
// business on Flaship (TCS, Leopard, M&P, Trax…). Each exported call makes one (or a few parallel) upstream requests.
import { HttpError, fetchWithTimeout, isPdf, clean } from './util.mjs';
import { secretOf } from './settings.mjs';

export const DEFAULT_BASE = 'https://partners.flaship.pk/api/integration';
const base = s => (s.flaship.baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
const enc = encodeURIComponent;

/** "IN_TRANSIT" → "In transit" */
export const pretty = v => {
  const t = clean(String(v ?? '').replace(/_/g, ' '));
  return t && t === t.toUpperCase() ? t.charAt(0) + t.slice(1).toLowerCase() : t;
};

function errMsg(j, status) {
  if (!j || typeof j !== 'object') return `Flaship returned ${status}`;
  const m = [j.error, j.message, j.detail].find(x => typeof x === 'string' && x.trim()) || '';
  const fe = j.field_errors || j.errors;
  const fes = fe && typeof fe === 'object' && !Array.isArray(fe)
    ? Object.entries(fe).map(([k, v]) => `${k}: ${[].concat(v).join(', ')}`).join('; ')
    : Array.isArray(fe) ? fe.join('; ') : '';
  return [m, fes].filter(Boolean).join(' — ') || `Flaship returned ${status}`;
}
const httpStatus = st => (st === 404 ? 404 : st >= 400 && st < 500 ? 400 : 502);

async function call(s, method, path, { query, body, raw } = {}) {
  const key = secretOf(s, 'flaship');
  if (!key) throw new HttpError(400, 'Flaship API key is not set. Add it in Settings.');
  const url = new URL(base(s) + path);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  return send(url, key, method, body, raw);
}

async function send(url, key, method = 'GET', body, raw) {
  const res = await fetchWithTimeout(url, {
    method,
    headers: {
      'X-API-KEY': key,
      Accept: raw ? 'application/pdf, application/json' : 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (res.ok && isPdf(buf)) return buf;
    let j = null; try { j = JSON.parse(buf.toString()); } catch (_) {}
    if (res.status === 401 || res.status === 403) throw new HttpError(400, 'Flaship rejected the API key');
    throw new HttpError(res.ok ? 502 : httpStatus(res.status), j ? errMsg(j, res.status) : `Flaship returned ${res.status} (not a PDF)`);
  }
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch (_) { throw new HttpError(502, `Flaship returned ${res.status}: ${text.slice(0, 160)}`); }
  if (res.status === 401 || res.status === 403) throw new HttpError(400, 'Flaship rejected the API key — check it in Settings', j);
  if (!res.ok || j.success === false) throw new HttpError(httpStatus(res.status), errMsg(j, res.status), j);
  return j;
}

/* ---------------- lookups ---------------- */
export async function meta(s) {
  const [cat, cit] = await Promise.all([call(s, 'GET', '/catalog/'), call(s, 'GET', '/cities/').catch(() => null)]);
  const couriers = (cat.couriers || []).map(c => ({ code: String(c.code), name: c.display_name || c.name || String(c.code).toUpperCase() }));
  const allServices = cat.service_types?.length ? cat.service_types : ['overnight', 'overland', 'detain'];
  const services = {};
  for (const c of couriers) services[c.code] = cat.rate_cards?.[c.code]?.length ? cat.rate_cards[c.code] : allServices;

  let cities = (cit?.cities || []).map(c => ({ name: clean(c.name), couriers: (c.couriers || []).map(x => String(x.code)) }));
  if (!cities.length) { // fall back to catalog.operational_cities { code: [city…] }
    const by = new Map();
    for (const [code, list] of Object.entries(cat.operational_cities || {})) for (const n of list || []) {
      const name = clean(n); if (!name) continue;
      if (!by.has(name)) by.set(name, { name, couriers: [] });
      by.get(name).couriers.push(code);
    }
    cities = [...by.values()];
  }
  cities = cities.filter(c => c.name).sort((a, b) => a.name.localeCompare(b.name));

  const addresses = (cat.pickups || []).map(p => ({
    id: String(p.id), city: p.city, address: p.address, contact: p.name || '', isDefault: !!p.is_default,
    type: [p.name, p.is_default ? 'default' : ''].filter(Boolean).join(' · '),
  }));
  const options = couriers.flatMap(c => services[c.code].map(sv => ({ code: c.code, service: sv, label: `${c.name} ${sv}` })));
  return { cities, addresses, couriers, services, serviceTypes: allServices, options };
}

export async function test(s) {
  const j = await call(s, 'GET', '/catalog/');
  const names = (j.couriers || []).map(c => c.display_name || c.name || c.code);
  return { ok: true, info: `${names.length} courier(s): ${names.join(', ') || 'none assigned'} · ${(j.pickups || []).length} pickup location(s)` };
}

/* ---------------- booking ---------------- */
export async function book(s, o) {
  const pickup = Number(o.pickupId || s.flaship.defaultPickup || o.defaultPickupId);
  if (!pickup) throw new HttpError(400, 'Choose a Flaship pickup location (Settings → Flaship)');
  const courier = o.courierCode || s.flaship.courierCode;
  if (!courier) throw new HttpError(400, 'Choose which courier Flaship should use (Type column, or Settings → Flaship)');
  const body = {
    pickup_id: pickup,
    courier_code: courier,
    service_type: o.serviceType || s.flaship.serviceType || 'overnight',
    product_name: o.description || `${o.items} item${o.items > 1 ? 's' : ''}`,
    net_weight: Number(o.weightKg || 0.5).toFixed(3),
    pieces: 1,
    quantity: o.items,
    cod_amount: Number(o.cod || 0).toFixed(2),
    consignee_name: o.customerName,
    consignee_phone_primary: o.customerPhone,
    consignee_phone_secondary: o.customerPhone2 || '',
    consignee_address: o.address,
    consignee_city: o.city,
    special_instruction: o.notes || '',
    external_ref_no: o.orderRef,
  };
  const j = await call(s, 'POST', '/bookings/', { body });
  if (!j.tracking_number) throw new HttpError(502, 'Flaship did not return a tracking number');
  return String(j.tracking_number);
}

/* ---------------- orders & tracking ---------------- */
const fromOrder = x => ({
  courier: 'flaship', via: x.courier_code, trackingNumber: x.tracking_number, orderRef: x.external_ref_no, customerName: x.consignee_name,
  customerPhone: x.consignee_phone, city: x.consignee_city, cod: x.cod_amount, status: pretty(x.status), date: when(x.created_at),
});

export async function list(s, from, to, status = '', page = 1) {
  const j = await call(s, 'GET', '/orders/', { query: { start_date: from, end_date: to, status, page, page_size: 100 } });
  return { count: Number(j.count) || 0, page: Number(j.page) || page, results: (j.results || []).map(fromOrder) };
}

export async function track(s, tn) {
  const [t, d] = await Promise.allSettled([call(s, 'GET', `/orders/${enc(tn)}/tracking/`), call(s, 'GET', `/orders/${enc(tn)}/`)]);
  if (t.status === 'rejected' && d.status === 'rejected') throw t.reason;
  const tr = t.status === 'fulfilled' ? t.value : {}, od = d.status === 'fulfilled' ? d.value.order || {} : {};
  const st = pretty(tr.status || od.status);
  const live = clean(tr.live_courier_status);
  return {
    courier: 'flaship', via: od.courier_code || '', trackingNumber: tn,
    status: live && norm(live) !== norm(st) ? `${st} (${live})` : st,
    orderRef: od.external_ref_no, customerName: od.consignee_name, customerPhone: od.consignee_phone,
    address: od.consignee_address || '', city: od.consignee_city, cod: od.cod_amount, description: od.product_name || '',
    items: od.quantity || '', booked: when(od.created_at),
    weight: [tr.booked_weight && `booked ${tr.booked_weight} kg`, tr.arrival_weight && `arrival ${tr.arrival_weight} kg`].filter(Boolean).join(' · '),
    history: (tr.tracking || []).map(h => ({ status: pretty(h.status), reason: '', at: when(h.time) })),
  };
}
const when = v => String(v || '').replace('T', ' ').replace(/(\.\d+)?(Z|[+-]\d\d:?\d\d)?$/, '');
const norm = v => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

export async function status(s, tn) {
  const j = await call(s, 'GET', `/orders/${enc(tn)}/tracking/`);
  return pretty(j.status) || clean(j.live_courier_status);
}

export async function payment(s, tn) {
  let p;
  try { p = (await call(s, 'GET', `/payments/${enc(tn)}/`)).payment || {}; }
  catch (e) { if (e.status === 404) return [['Settlement', 'No settlement record yet']]; throw e; }
  const rs = v => (v === null || v === undefined || v === '' ? '—' : `Rs ${v}`);
  return [
    ['Settlement', p.settlement_status || '—'], ['Settlement date', p.settlement_date || '—'],
    ['Shipment status', pretty(p.shipment_status) || '—'], ['COD', rs(p.cod_amount)],
    ['Delivery charges', rs(p.delivery_charges)], ['Service charges', rs(p.service_charges)], ['OSA charges', rs(p.osa_charges)],
    ['Income tax (2%)', rs(p.income_tax)], ['Withholding tax (2%)', rs(p.withholding_tax)], ['Total charges', rs(p.total_charges)],
    ['Net payable', rs(p.line_net)], ['Paid amount', rs(p.paid_amount)], ['Cheque no', p.cheque_no || '—'],
    ['Arrival weight', p.arrival_weight ? `${p.arrival_weight} kg` : '—'],
  ];
}

export async function cancel(s, tn) { await call(s, 'POST', `/orders/${enc(tn)}/cancel/`, { body: {} }); }

/** shipper advice for an undelivered shipment: status RETURN | REATTEMPT | HOLD */
export async function advice(s, b) {
  const st = String(b.status || '').toUpperCase();
  if (!['RETURN', 'REATTEMPT', 'HOLD'].includes(st)) throw new HttpError(400, 'Choose Re-attempt, Return or Hold');
  const tn = clean(b.trackingNumber);
  if (!tn) throw new HttpError(400, 'Tracking number missing');
  const body = { tracking_number: tn, status: st, reason: clean(b.reason), remarks: clean(b.remarks), address: clean(b.address), phone: clean(b.phone) };
  const j = await call(s, 'POST', '/advice/', { body });
  return j.api_success === false ? 'Saved on Flaship, but the courier did not confirm it yet' : `Sent — now ${pretty(j.order_status) || 'updated'}`;
}

/* ---------------- printing ---------------- */
const paperOf = s => (s.flaship.paper === 'thermal' ? 'thermal' : 'a4');
export const labels = (s, tns) => call(s, 'GET', '/labels/download/', {
  query: { tracking_numbers: tns.join(','), paper: paperOf(s), per_page: s.flaship.perPage || (paperOf(s) === 'thermal' ? 1 : 2) }, raw: true,
});

/** creates a Flaship loadsheet, then downloads its PDF; falls back to the print pack (labels + loadsheet copies) */
export async function loadSheet(s, tns) {
  const j = await call(s, 'POST', '/loadsheets/', { body: { tracking_numbers: tns } });
  const link = j.loadsheet_download_url || j.url;
  if (link) {
    try { return await send(new URL(link, base(s) + '/'), secretOf(s, 'flaship'), 'GET', undefined, true); }
    catch (_) { /* fall through to print pack */ }
  }
  return call(s, 'GET', '/print-pack/download/', {
    query: { tracking_numbers: tns.join(','), loadsheet_id: j.loadsheet_id, paper: paperOf(s), per_page: s.flaship.perPage || 2 }, raw: true,
  });
}
