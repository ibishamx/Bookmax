// BookMax API — one Netlify Function (v2) that handles every /api/* route.
// Rule: each request talks to a courier at most once (or a few calls in parallel), so it always
// finishes inside Netlify's time limit. Bulk loops run in the browser.
import { HttpError, json, pdf, appSecret, clean } from '../../lib/util.mjs';
import { loadSettings, publicSettings, updateSettings, getAuth, setAuth } from '../../lib/settings.mjs';
import { readSession, requireSession, sessionCookie, clearCookie, checkPassword, hashPassword, checkRate, noteFail, clearRate, setupAdmin } from '../../lib/auth.mjs';
import { courierOf, getMeta, bookOrder, checkDuplicates, listBookings, markCancelled, saveStatus } from '../../lib/orders.mjs';
import { store } from '../../lib/store.mjs';
import * as postex from '../../lib/postex.mjs';
import * as trax from '../../lib/trax.mjs';
import * as flaship from '../../lib/flaship.mjs';
import crypto from 'node:crypto';

const routes = [];
const on = (method, pattern, handler, { open = false } = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, open });
};
const body = async req => { try { return await req.json(); } catch (_) { return {}; } };
const tnList = v => [...new Set(String(v || '').split(/[\s,]+/).map(clean).filter(Boolean))];

/* ---------------- auth ---------------- */
on('GET', '/api/auth/state', async ({ req }) => {
  const auth = await getAuth();
  const sess = await readSession(req);
  return json({ setupRequired: !auth, loggedIn: !!sess, user: sess?.u || null });
}, { open: true });

on('POST', '/api/auth/setup', async ({ req }) => {
  const b = await body(req);
  const a = await setupAdmin(b.username, b.password);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(req, a.user, a.version) });
}, { open: true });

on('POST', '/api/auth/login', async ({ req, context }) => {
  const key = await checkRate(req, context);
  const b = await body(req);
  const a = await getAuth();
  if (!a || String(b.username || '').trim() !== a.user || !checkPassword(b.password || '', a.hash)) {
    await noteFail(key);
    throw new HttpError(401, 'Wrong username or password');
  }
  await clearRate(key);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(req, a.user, a.version) });
}, { open: true });

on('POST', '/api/auth/logout', async ({ req }) => json({ ok: true }, 200, { 'Set-Cookie': clearCookie(req) }), { open: true });

/* ---------------- settings ---------------- */
on('GET', '/api/settings', async ({ req }) => json(withWebhook(req, publicSettings(await loadSettings(true)))));
on('PUT', '/api/settings', async ({ req }) => json(withWebhook(req, publicSettings(await updateSettings(await body(req))))));
on('POST', '/api/settings/password', async ({ req }) => {
  const b = await body(req);
  const a = await getAuth();
  if (!checkPassword(b.current || '', a.hash)) throw new HttpError(400, 'Current password is wrong');
  if (!b.next || String(b.next).length < 6) throw new HttpError(400, 'New password must be at least 6 characters');
  const next = { user: clean(b.username) || a.user, hash: hashPassword(String(b.next)), version: crypto.randomBytes(6).toString('hex') };
  await setAuth(next);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(req, next.user, next.version) });
});
function withWebhook(req, ps) {
  const origin = new URL(req.url).origin;
  ps.trax.webhookUrl = `${origin}/api/webhooks/trax/${ps.trax.webhookSecret}`;
  delete ps.trax.webhookSecret;
  return ps;
}

/* ---------------- lookups ---------------- */
on('GET', '/api/meta/:courier', async ({ s, p, url }) => json(await getMeta(s, p.courier, url.searchParams.get('refresh') === '1')));
on('GET', '/api/test/:courier', async ({ s, p }) => {
  const r = await courierOf(p.courier).test(s);
  return json({ ...r, env: s[p.courier].env });
});

/* ---------------- booking ---------------- */
on('POST', '/api/orders', async ({ s, req }) => json({ ok: true, record: await bookOrder(s, await body(req)) }));
on('POST', '/api/orders/check-duplicates', async ({ req }) => {
  const b = await body(req);
  return json(await checkDuplicates(Array.isArray(b.list) ? b.list : []));
});
on('GET', '/api/bookings', async ({ url }) => {
  const date = url.searchParams.get('date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new HttpError(400, 'date=YYYY-MM-DD required');
  return json(await listBookings(date, url.searchParams.get('courier') || ''));
});
on('GET', '/api/postex/orders', async ({ s, url }) => {
  const q = url.searchParams;
  if (!q.get('from') || !q.get('to')) throw new HttpError(400, 'from and to dates are required');
  return json(await postex.list(s, q.get('from'), q.get('to'), q.get('status') || '0'));
});

on('GET', '/api/flaship/orders', async ({ s, url }) => {
  const q = url.searchParams;
  if (!q.get('from') || !q.get('to')) throw new HttpError(400, 'from and to dates are required');
  return json(await flaship.list(s, q.get('from'), q.get('to'), q.get('status') || '', Math.max(1, parseInt(q.get('page'), 10) || 1)));
});

/* ---------------- tracking & actions ---------------- */
on('GET', '/api/track/:courier/:tn', async ({ s, p }) => json(await courierOf(p.courier).track(s, decodeURIComponent(p.tn))));
on('GET', '/api/status/:courier/:tn', async ({ s, p }) => {
  const tn = decodeURIComponent(p.tn);
  const st = await courierOf(p.courier).status(s, tn);
  if (st) await saveStatus(tn, st);
  return json({ trackingNumber: tn, status: st });
});
on('GET', '/api/payment/:courier/:tn', async ({ s, p }) => json(await courierOf(p.courier).payment(s, decodeURIComponent(p.tn))));
on('GET', '/api/trax/charges/:tn', async ({ s, p }) => json(await trax.charges(s, decodeURIComponent(p.tn))));
on('POST', '/api/cancel', async ({ s, req }) => {
  const b = await body(req);
  const tn = clean(b.trackingNumber);
  await courierOf(b.courier).cancel(s, tn);
  await markCancelled(b.courier, tn, b.date);
  return json({ ok: true });
});
on('POST', '/api/trax/request', async ({ s, req }) => json({ ok: true, message: await trax.request(s, await body(req)) }));
on('POST', '/api/flaship/advice', async ({ s, req }) => json({ ok: true, message: await flaship.advice(s, await body(req)) }));
on('POST', '/api/trax/rate', async ({ s, req }) => json(await trax.rate(s, await body(req))));
on('POST', '/api/trax/pickup-address', async ({ s, req }) => {
  const id = await trax.addPickup(s, await body(req));
  await getMeta(s, 'trax', true);
  return json({ ok: true, id });
});

/* ---------------- printing (one courier request per call) ---------------- */
on('GET', '/api/labels/postex', async ({ s, url }) => {
  const tns = tnList(url.searchParams.get('tns'));
  if (!tns.length || tns.length > 10) throw new HttpError(400, 'Send 1–10 PostEx tracking numbers');
  return pdf(await postex.labels(s, tns), 'postex-slips.pdf');
});
on('GET', '/api/labels/trax', async ({ s, url }) => {
  const tn = clean(url.searchParams.get('tn'));
  if (!tn) throw new HttpError(400, 'tn required');
  return pdf(await trax.label(s, tn), `trax-${tn}.pdf`);
});
on('GET', '/api/labels/flaship', async ({ s, url }) => {
  const tns = tnList(url.searchParams.get('tns'));
  if (!tns.length || tns.length > 25) throw new HttpError(400, 'Send 1–25 Flaship tracking numbers');
  return pdf(await flaship.labels(s, tns), 'flaship-slips.pdf');
});
on('POST', '/api/flaship/load-sheet', async ({ s, req }) => {
  const b = await body(req);
  const tns = tnList([].concat(b.trackingNumbers || []).join(','));
  if (!tns.length || tns.length > 200) throw new HttpError(400, 'Send 1–200 tracking numbers per Flaship loadsheet');
  return pdf(await flaship.loadSheet(s, tns), 'flaship-loadsheet.pdf');
});
on('POST', '/api/postex/load-sheet', async ({ s, req }) => {
  const b = await body(req);
  const tns = tnList([].concat(b.trackingNumbers || []).join(','));
  if (!tns.length || tns.length > 100) throw new HttpError(400, 'Send 1–100 tracking numbers per load sheet call');
  return pdf(await postex.loadSheet(s, tns, clean(b.pickupAddress)), 'postex-load-sheet.pdf');
});
on('POST', '/api/trax/receiving-sheet', async ({ s, req }) => {
  const b = await body(req);
  const tns = tnList([].concat(b.trackingNumbers || []).join(','));
  if (!tns.length || tns.length > 300) throw new HttpError(400, 'Send 1–300 tracking numbers per receiving sheet');
  return json({ id: await trax.receivingSheetCreate(s, tns) });
});
on('GET', '/api/trax/receiving-sheet/:id', async ({ s, p }) => pdf(await trax.receivingSheetView(s, p.id), `trax-receiving-sheet-${p.id}.pdf`));

/* ---------------- Trax webhook (no login; secret in URL) ---------------- */
on('POST', '/api/webhooks/trax/:secret', async ({ req, p }) => {
  const s = await loadSettings();
  const a = Buffer.from(String(p.secret)), b = Buffer.from(String(s.trax.webhookSecret));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(404, 'Not found');
  let data = {};
  const ct = req.headers.get('content-type') || '';
  try { data = ct.includes('json') ? await req.json() : Object.fromEntries(new URLSearchParams(await req.text())); } catch (_) {}
  const tn = clean(data.tracking_number);
  if (tn) {
    await store('events').setJSON(`${Date.now()}-${tn}`, { ...data, receivedAt: new Date().toISOString() });
    if (data.status) await saveStatus(tn, clean(data.status), 'webhook');
  }
  return json({ ok: true });
}, { open: true });

/* ---------------- handler ---------------- */
export default async (req, context) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '');
  try {
    appSecret();
    const r = routes.find(x => x.method === req.method && x.re.test(path));
    if (!r) throw new HttpError(404, 'Not found');
    const m = path.match(r.re);
    const p = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
    if (!r.open) await requireSession(req);
    const s = r.open ? null : await loadSettings();
    return await r.handler({ req, context, url, p, s });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500 && !(e instanceof HttpError)) console.error(e);
    return json({ error: e.message || 'Server error', details: e.details }, status);
  }
};

export const config = { path: '/api/*' };
