// Trax (Sonic API v2.0) client. Every exported call makes one upstream request.
import { HttpError, fetchWithTimeout, isPdf, clean, pkDate } from './util.mjs';
import { secretOf } from './settings.mjs';

export const SHIPPING_MODES = { 1: 'Rush', 2: 'Saver Plus', 3: 'Swift', 4: 'Same Day' };
export const PRODUCT_TYPES = {
  1: 'Apparel', 2: 'Automotive Parts', 3: 'Accessories', 4: 'Personal Electronics', 5: 'Electronics Accessories', 6: 'Gadgets',
  7: 'Jewellery', 8: 'Cosmetics', 9: 'Stationery', 10: 'Handicrafts', 11: 'Home-made Items', 12: 'Footwear', 13: 'Watches',
  14: 'Leather Items', 15: 'Organic & Health', 16: 'Appliances & Consumer Electronics', 17: 'Home Decor', 18: 'Toys',
  19: 'Pet Supplies', 20: 'Athletics & Fitness', 21: 'Vouchers & Coupons', 22: 'Marketplace', 23: 'Documents & Letters', 24: 'Other',
};

function base(s) {
  if (s.trax.baseUrl) return s.trax.baseUrl.replace(/\/+$/, '');
  return s.trax.env === 'test' ? 'http://app.sonic.pk' : 'https://sonic.pk';
}

/** x-www-form-urlencoded with PHP-style brackets: a[]=1, items[0][x]=y */
function toForm(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === '') continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => {
      if (item && typeof item === 'object') toForm(item, `${key}[${i}]`, out);
      else out.append(`${key}[]`, item);
    });
    else if (typeof v === 'object') toForm(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

function errorText(j, fallback) {
  const parts = [];
  if (j?.message) parts.push(typeof j.message === 'string' ? j.message : JSON.stringify(j.message));
  if (j?.errors && typeof j.errors === 'object') for (const [k, v] of Object.entries(j.errors)) parts.push(`${k}: ${[].concat(v).join(', ')}`);
  return parts.join(' — ') || fallback;
}

async function call(s, method, path, { query, body, raw } = {}) {
  const key = secretOf(s, 'trax');
  if (!key) throw new HttpError(400, 'Trax API key is not set. Add it in Settings.');
  const url = new URL(base(s) + path);
  for (const [k, v] of Object.entries(query || {})) {
    if (Array.isArray(v)) v.forEach(x => url.searchParams.append(`${k}[]`, x));
    else if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  const headers = { Authorization: key, Accept: raw ? 'application/pdf, application/json' : 'application/json' };
  let payload;
  if (body) {
    if (s.trax.bodyFormat === 'json') { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    else { headers['Content-Type'] = 'application/x-www-form-urlencoded'; payload = toForm(body).toString(); }
  }
  const res = await fetchWithTimeout(url, { method, headers, body: payload });
  if (raw) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (res.ok && isPdf(buf)) return buf;
    let msg = `Trax returned ${res.status}`;
    try { msg = errorText(JSON.parse(buf.toString()), msg); } catch (_) {}
    throw new HttpError(res.status === 404 ? 404 : 502, msg);
  }
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch (_) {
    throw new HttpError(502, res.status === 401 || res.status === 403 ? 'Trax rejected the API key' : `Trax returned ${res.status}: ${text.replace(/<[^>]+>/g, ' ').slice(0, 160)}`);
  }
  if (!res.ok || Number(j.status) !== 0) throw new HttpError(res.status === 404 ? 404 : 502, errorText(j, `Trax error (${res.status})`), j);
  return j;
}

export async function meta(s) {
  const [c, a] = await Promise.allSettled([call(s, 'GET', '/api/cities'), call(s, 'GET', '/api/pickup_addresses')]);
  if (c.status === 'rejected') throw c.reason;
  const cities = (c.value.cities || []).map(x => {
    // delivery missing entirely → unknown (allow); delivery present but no Regular modes → not deliverable
    const hasDelivery = x.delivery && typeof x.delivery === 'object';
    const reg = hasDelivery ? (x.delivery.Regular || x.delivery.regular) : null;
    return { id: x.id, name: clean(x.name), modes: hasDelivery ? (Array.isArray(reg) ? reg : []) : null, pickup: !!x.pickup };
  }).filter(x => x.modes === null || x.modes.length).sort((a, b) => a.name.localeCompare(b.name));
  const addresses = a.status === 'fulfilled' ? (a.value.pickup_addresses || []).filter(x => x.status === undefined || Number(x.status) === 1).map(x => ({
    id: String(x.id), city: x.city?.name || '', cityId: x.city?.id, address: x.address, type: x.default ? 'Pickup (default)' : 'Pickup', contact: x.person_of_contact || '',
  })) : [];
  return {
    cities, addresses,
    productTypes: Object.entries(PRODUCT_TYPES).map(([id, name]) => ({ id: +id, name })),
    shippingModes: Object.entries(SHIPPING_MODES).map(([id, name]) => ({ id: +id, name })),
  };
}

export async function test(s) { const j = await call(s, 'GET', '/api/cities'); return { ok: true, info: `${(j.cities || []).length} cities` }; }

export async function book(s, o) {
  const t = s.trax;
  const cod = Math.round(Number(o.cod) || 0);
  const body = {
    service_type_id: 1,
    pickup_address_id: o.pickupId || t.defaultPickup,
    information_display: t.informationDisplay ? 1 : 0,
    consignee_city_id: o.cityId,
    consignee_name: o.customerName.slice(0, 100),
    consignee_address: o.address.slice(0, 190),
    consignee_phone_number_1: o.customerPhone,
    consignee_phone_number_2: o.customerPhone2 || undefined,
    consignee_email_address: o.customerEmail || t.defaultEmail,
    order_id: o.orderRef.slice(0, 100),
    item_product_type_id: o.productTypeId || t.productTypeId || 24,
    item_description: (o.description || 'Items').slice(0, 190),
    item_quantity: o.items,
    item_insurance: t.insurance ? 1 : 0,
    item_price: t.insurance ? cod : undefined,
    pickup_date: o.pickupDate || pkDate(),
    special_instructions: (o.notes || '').slice(0, 190) || undefined,
    estimated_weight: o.weightKg,
    shipping_mode_id: o.shippingModeId || t.shippingModeId || 1,
    same_day_timing_id: Number(o.shippingModeId || t.shippingModeId) === 4 ? 2 : undefined,
    amount: cod,
    payment_mode_id: cod > 0 ? 1 : 4,
    charges_mode_id: t.chargesModeId || 4,
    delivery_type_id: Number(t.chargesModeId) === 3 ? (t.deliveryTypeId || 1) : undefined,
    open_shipment: (o.openShipment ?? t.openShipment) ? 1 : 0,
    pieces_quantity: o.pieces || undefined,
    shipper_reference_number_1: o.orderRef.slice(0, 190),
  };
  if (!body.pickup_address_id) throw new HttpError(400, 'Choose a Trax pickup address (Settings → Trax → Default pickup address).');
  if (!body.consignee_email_address) throw new HttpError(400, 'Trax needs an email for every order. Set "Default email" in Settings → Trax.');
  const j = await call(s, 'POST', '/api/shipment/book', { body });
  const tn = j['tracking number'] ?? j.tracking_number ?? j.trackingNumber ?? j.data?.tracking_number;
  if (!tn) throw new HttpError(502, 'Trax did not return a tracking number');
  return String(tn).trim();
}

export const label = (s, tn) => call(s, 'GET', '/api/shipment/air_waybill', { query: { tracking_number: tn, type: 1 }, raw: true });

export async function receivingSheetCreate(s, tns) {
  const j = await call(s, 'POST', '/api/receiving_sheet/create', { body: { tracking_numbers: tns } });
  return j.receiving_sheet_id;
}
export const receivingSheetView = (s, id) => call(s, 'GET', '/api/receiving_sheet/view', { query: { receiving_sheet_id: id, type: 1 }, raw: true });

export async function status(s, tn) { return (await call(s, 'GET', '/api/shipment/status', { query: { tracking_number: tn, type: 0 } })).current_status || ''; }

export async function track(s, tn) {
  const d = (await call(s, 'GET', '/api/shipment/track', { query: { tracking_number: tn, type: 0 } })).details || {};
  const oi = d.order_information || {};
  const hist = (d.tracking_history || []).map(h => ({ status: h.status, reason: h.status_reason || '', at: h.date_time || '' }));
  return {
    courier: 'trax', trackingNumber: tn, status: hist[0]?.status || '', orderRef: d.order_id, customerName: d.consignee?.name,
    customerPhone: [d.consignee?.phone_number_1, d.consignee?.phone_number_2].filter(Boolean).join(' / '),
    address: d.consignee?.address, city: d.consignee?.destination, cod: oi.amount,
    description: (oi.items || []).map(i => `${i.quantity}x ${i.description}`).join(', '),
    items: (oi.items || []).reduce((t, i) => t + (Number(i.quantity) || 0), 0), weight: oi.weight, shippingMode: oi.shipping_mode,
    booked: hist[hist.length - 1]?.at || '', history: hist,
  };
}

export async function charges(s, tn) {
  const c = (await call(s, 'GET', '/api/shipment/charges', { query: { tracking_number: tn } })).charges || {};
  return Object.entries(c).map(([k, v]) => [k.replace(/_/g, ' '), v]);
}
export async function payment(s, tn) {
  const [st, p] = await Promise.allSettled([
    call(s, 'GET', '/api/shipment/payment_status', { query: { tracking_number: tn } }),
    call(s, 'GET', '/api/shipment/payments', { query: { tracking_number: tn } }),
  ]);
  const rows = [['Payment status', st.status === 'fulfilled' ? st.value.current_payment_status || '—' : '—']];
  if (p.status === 'fulfilled') for (const x of p.value.payments || []) rows.push([`Payment #${x.id}`, `${x.datetime} · Rs ${x.payable}`]);
  return rows;
}
export async function cancel(s, tn) { await call(s, 'POST', '/api/shipment/cancel', { body: { tracking_number: tn } }); }

export async function rate(s, { originCityId, destinationCityId, weight, shippingModeId, amount }) {
  const j = await call(s, 'POST', '/api/charges_calculate', {
    body: {
      service_type_id: 1, origin_city_id: originCityId, destination_city_id: destinationCityId,
      estimated_weight: weight || 0.5, shipping_mode_id: shippingModeId || 1, amount: Math.round(Number(amount) || 0),
    },
  });
  return j.information || {};
}

/** type: 1 return confirm, 2 re-attempt, 3 intercept/rebook */
export async function request(s, b) {
  const body = { tracking_number: b.trackingNumber, type: b.type, remarks: b.remarks };
  if (Number(b.type) === 3) Object.assign(body, {
    consignee_type: b.consigneeType || 1, consignee_address: b.address, consignee_phone_number_1: b.phone,
    ...(Number(b.consigneeType) === 2 ? { consignee_name: b.name, consignee_city_id: b.cityId, amount: Math.round(Number(b.amount) || 0), consignee_phone_number_2: b.phone2 } : {}),
  });
  const j = await call(s, 'POST', '/api/request/rcp', { body });
  return j.message || 'Request submitted';
}

export async function addPickup(s, b) {
  const j = await call(s, 'POST', '/api/pickup_address/add', {
    body: { person_of_contact: b.contact, phone_number: b.phone, Email_address: b.email, address: b.address, city_id: b.cityId },
  });
  return j.id;
}
