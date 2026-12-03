// PostEx Merchant API client. Every exported call makes one (or a few parallel) upstream requests.
import { HttpError, fetchWithTimeout, isPdf, clean } from './util.mjs';
import { secretOf } from './settings.mjs';

function base(s) {
  if (s.postex.baseUrl) return s.postex.baseUrl.replace(/\/+$/, '');
  return s.postex.env === 'test' ? 'https://stg-api.postex.pk' : 'https://api.postex.pk';
}

async function call(s, method, endpoint, { query, body, raw } = {}) {
  const token = secretOf(s, 'postex');
  if (!token) throw new HttpError(400, 'PostEx API token is not set. Add it in Settings.');
  const url = new URL(`${base(s)}/services/integration/api/order/${endpoint}`);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  const res = await fetchWithTimeout(url, {
    method,
    headers: { token, 'Content-Type': 'application/json', Accept: raw ? 'application/pdf, application/json' : 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (res.ok && isPdf(buf)) return buf;
    let msg = `PostEx returned ${res.status}`;
    try { const j = JSON.parse(buf.toString()); msg = j.statusMessage || j.message || msg; } catch (_) {}
    throw new HttpError(res.ok ? 502 : (res.status === 404 ? 404 : 502), msg);
  }
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch (_) { throw new HttpError(502, `PostEx returned ${res.status}: ${text.slice(0, 160)}`); }
  const code = j.statusCode != null ? String(j.statusCode) : String(res.status);
  if (!res.ok || code !== '200') throw new HttpError(res.status === 401 ? 400 : 502, j.statusMessage || j.message || `PostEx error ${code}`, j);
  return j;
}

export async function meta(s) {
  const types = ['', 1, 2, 3];
  const [c, t, ...addr] = await Promise.allSettled([
    call(s, 'GET', 'v2/get-operational-city'),
    call(s, 'GET', 'v1/get-order-types'),
    ...types.map(at => call(s, 'GET', 'v1/get-merchant-address', { query: at ? { addressTypeId: at } : {} })),
  ]);
  if (c.status === 'rejected') throw c.reason;
  const cities = [...new Set((c.value.dist || [])
    .filter(x => x.isDeliveryCity === undefined || String(x.isDeliveryCity) === 'true')
    .map(x => clean(x.operationalCityName)).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map(name => ({ name }));
  const seen = new Map();
  for (const a of addr) if (a.status === 'fulfilled') for (const x of a.value.dist || []) {
    const key = `${x.addressCode}|${x.address}`;
    if (!seen.has(key)) seen.set(key, { id: String(x.addressCode), city: x.cityName, address: x.address, type: x.addressType || '', contact: x.contactPersonName || '' });
    else if (x.addressType && !seen.get(key).type.includes(x.addressType)) seen.get(key).type += ' / ' + x.addressType;
  }
  const orderTypes = t.status === 'fulfilled' && Array.isArray(t.value.dist) && t.value.dist.length ? t.value.dist : ['Normal', 'Reversed', 'Replacement', 'Overland'];
  return { cities, addresses: [...seen.values()], orderTypes };
}

export async function test(s) { const j = await call(s, 'GET', 'v1/get-order-types'); return { ok: true, info: (j.dist || []).join(', ') }; }

export async function book(s, o) {
  const body = {
    orderRefNumber: o.orderRef,
    invoicePayment: o.cod,
    orderDetail: o.description,
    customerName: o.customerName,
    customerPhone: o.customerPhone,
    deliveryAddress: o.address,
    transactionNotes: o.notes,
    cityName: o.city,
    invoiceDivision: o.invoiceDivision || s.postex.invoiceDivision || 1,
    items: o.items,
    pickupAddressCode: o.pickupId || s.postex.defaultPickup,
    returnAddressCode: o.returnId || s.postex.defaultReturn,
    orderType: o.orderType || s.postex.orderType || 'Normal',
    bookingWeight: o.weightKg,
  };
  for (const k of ['orderDetail', 'transactionNotes', 'pickupAddressCode', 'returnAddressCode']) if (!body[k]) delete body[k];
  const j = await call(s, 'POST', 'v3/create-order', { body });
  const tn = j.dist?.trackingNumber;
  if (!tn) throw new HttpError(502, 'PostEx did not return a tracking number');
  return tn;
}

export const labels = (s, tns) => call(s, 'GET', 'v1/get-invoice', { query: { trackingNumbers: tns.join(',') }, raw: true });
export const loadSheet = (s, tns, pickupAddress) => call(s, 'POST', 'v2/generate-load-sheet', { body: { trackingNumbers: tns, ...(pickupAddress ? { pickupAddress } : {}) }, raw: true });

export async function list(s, from, to, status = '0') {
  const j = await call(s, 'GET', 'v1/get-all-order', { query: { orderStatusID: status, orderStatusId: status, fromDate: from, toDate: to, startDate: from, endDate: to } });
  return (j.dist || []).map(x => x.trackingResponse || x).map(x => ({
    courier: 'postex', trackingNumber: x.trackingNumber, orderRef: x.orderRefNumber, customerName: x.customerName,
    customerPhone: x.customerPhone, city: x.cityName, cod: x.invoicePayment, status: x.transactionStatus, date: x.transactionDate,
  }));
}

export async function track(s, tn) {
  const d = (await call(s, 'GET', `v1/track-order/${encodeURIComponent(tn)}`)).dist || {};
  return {
    courier: 'postex', trackingNumber: tn, status: d.transactionStatus, orderRef: d.orderRefNumber, customerName: d.customerName,
    customerPhone: d.customerPhone, address: d.deliveryAddress, city: d.cityName, cod: d.invoicePayment, description: d.orderDetail,
    items: d.items, booked: d.transactionDate,
    history: (d.transactionStatusHistory || []).map(h => ({ status: h.transactionStatusMessage, reason: '', at: h.updatedAt || h.modifiedDatetime || '' })),
  };
}
export async function status(s, tn) { const t = await track(s, tn); return t.status || ''; }
export async function payment(s, tn) {
  const p = (await call(s, 'GET', `v1/payment-status/${encodeURIComponent(tn)}`)).dist || {};
  return [
    ['Settled', p.settle ? 'Yes' : 'No'], ['Settlement date', p.settlementDate || '—'],
    ['Upfront payment', [p.upfrontPaymentDate, p.cprNumber_1].filter(Boolean).join(' · ') || '—'],
    ['Reserve payment', [p.reservePaymentDate, p.cprNumber_2].filter(Boolean).join(' · ') || '—'],
  ];
}
export async function cancel(s, tn) { await call(s, 'PUT', 'v1/cancel-order', { body: { trackingNumber: tn } }); }
