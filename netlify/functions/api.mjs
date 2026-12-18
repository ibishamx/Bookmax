// BookMax API — one Netlify Function (v2) that handles every /api/* route.
// Rule: each request talks to a courier at most once (or a few calls in parallel), so it always
// finishes inside Netlify's time limit. Bulk loops run in the browser.
import { HttpError, json, pdf, appSecret, clean } from '../../lib/util.mjs';
import { loadSettings, publicSettings, updateSettings, webhookOwner } from '../../lib/settings.mjs';
import { readSession, requireSession, sessionCookie, clearCookie, checkRate, noteFail, clearRate } from '../../lib/auth.mjs';
import { getUser, saveUser, anyUsers, createUser, checkPassword, hashPassword, signupNeedsCode } from '../../lib/users.mjs';
import { reserveRefs, courierOf, getMeta, bookOrder, checkDuplicates, listBookings, markCancelled, saveStatus } from '../../lib/orders.mjs';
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

/* ---------------- accounts ---------------- */
on('GET', '/api/auth/state', async ({ req }) => {
  const sess = await readSession(req);
  return json({ loggedIn: !!sess, user: sess?.user.id || null, hasUsers: await anyUsers(), signupNeedsCode: signupNeedsCode() });
}, { open: true });

on('POST', '/api/auth/signup', async ({ req, context }) => {
  const key = await checkRate(req, context, 'signup');
  const b = await body(req);
  let u;
  try { u = await createUser(b); }
  catch (e) { if (e.status === 403) await noteFail(key); throw e; }
  return json({ ok: true, user: u.id }, 200, { 'Set-Cookie': sessionCookie(req, u) });
}, { open: true });

on('POST', '/api/auth/login', async ({ req, context }) => {
  const key = await checkRate(req, context);
  const b = await body(req);
  const u = await getUser(b.username);
  if (!u || !checkPassword(b.password || '', u.hash)) {
    await noteFail(key);
    throw new HttpError(401, 'Wrong username or password');
  }
  await clearRate(key);
  return json({ ok: true, user: u.id }, 200, { 'Set-Cookie': sessionCookie(req, u) });
}, { open: true });

on('POST', '/api/auth/logout', async ({ req }) => json({ ok: true }, 200, { 'Set-Cookie': clearCookie(req) }), { open: true });

/* ---------------- settings (per account) ---------------- */
on('GET', '/api/settings', async ({ req, ns, user }) => json(withWebhook(req, publicSettings(await loadSettings(ns, true)), user)));
on('PUT', '/api/settings', async ({ req, ns, user }) => json(withWebhook(req, publicSettings(await updateSettings(ns, await body(req))), user)));
on('POST', '/api/settings/password', async ({ req, user }) => {
  const b = await body(req);
  if (!checkPassword(b.current || '', user.hash)) throw new HttpError(400, 'Current password is wrong');
  if (!b.next || String(b.next).length < 6) throw new HttpError(400, 'New password must be at least 6 characters');
  user.hash = hashPassword(String(b.next));
  user.version = crypto.randomBytes(6).toString('hex'); // signs out this account everywhere else
  await saveUser(user);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(req, user) });
});
function withWebhook(req, ps, user) {
  ps.trax.webhookUrl = `${new URL(req.url).origin}/api/webhooks/trax/${ps.trax.webhookSecret}`;
  delete ps.trax.webhookSecret;
  ps.account = user.id;
  return ps;
}

/* ---------------- lookups ---------------- */
on('GET', '/api/meta/:courier', async ({ s, p, url, ns }) => json(await getMeta(s, p.courier, url.searchParams.get('refresh') === '1', ns)));
on('GET', '/api/test/:courier', async ({ s, p }) => {
  const r = await courierOf(p.courier).test(s);
  return json({ ...r, env: s[p.courier].env });
});

/* ---------------- booking ---------------- */
on('POST', '/api/refs/reserve', async ({ req, ns }) => {
  const b = await body(req);
  return json(await reserveRefs(ns, Math.min(2000, Math.max(1, parseInt(b.count, 10) || 1))));
});
on('POST', '/api/orders', async ({ s, req, ns }) => json({ ok: true, record: await bookOrder(s, await body(req), ns) }));
on('POST', '/api/orders/check-duplicates', async ({ req, ns }) => {
  const b = await body(req);
  return json(await checkDuplicates(Array.isArray(b.list) ? b.list : [], ns));
});
on('GET', '/api/bookings', async ({ url, ns }) => {
  const date = url.searchParams.get('date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new HttpError(400, 'date=YYYY-MM-DD required');
  return json(await listBookings(date, url.searchParams.get('courier') || '', ns));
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
on('GET', '/api/status/:courier/:tn', async ({ s, p, ns }) => {
  const tn = decodeURIComponent(p.tn);
  const st = await courierOf(p.courier).status(s, tn);
  if (st) await saveStatus(ns, tn, st);
  return json({ trackingNumber: tn, status: st });
});
on('GET', '/api/payment/:courier/:tn', async ({ s, p }) => json(await courierOf(p.courier).payment(s, decodeURIComponent(p.tn))));
on('GET', '/api/trax/charges/:tn', async ({ s, p }) => json(await trax.charges(s, decodeURIComponent(p.tn))));
on('POST', '/api/cancel', async ({ s, req, ns }) => {
  const b = await body(req);
  const tn = clean(b.trackingNumber);
  await courierOf(b.courier).cancel(s, tn);
  await markCancelled(b.courier, tn, b.date, ns);
  return json({ ok: true });
});
on('POST', '/api/trax/request', async ({ s, req }) => json({ ok: true, message: await trax.request(s, await body(req)) }));
on('POST', '/api/flaship/advice', async ({ s, req }) => json({ ok: true, message: await flaship.advice(s, await body(req)) }));
on('POST', '/api/trax/rate', async ({ s, req }) => json(await trax.rate(s, await body(req))));
on('POST', '/api/trax/pickup-address', async ({ s, req, ns }) => {
  const id = await trax.addPickup(s, await body(req));
  await getMeta(s, 'trax', true, ns);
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
  const owner = /^[a-f0-9]{24}$/.test(p.secret) ? await webhookOwner(p.secret) : null;
  if (!owner) throw new HttpError(404, 'Not found');
  const s = await loadSettings(owner.ns);
  const a = Buffer.from(String(p.secret)), b = Buffer.from(String(s.trax.webhookSecret));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(404, 'Not found');
  let data = {};
  const ct = req.headers.get('content-type') || '';
  try { data = ct.includes('json') ? await req.json() : Object.fromEntries(new URLSearchParams(await req.text())); } catch (_) {}
  const tn = clean(data.tracking_number);
  if (tn) {
    await store('events').setJSON(`${owner.ns}${Date.now()}-${tn}`, { ...data, receivedAt: new Date().toISOString() });
    if (data.status) await saveStatus(owner.ns, tn, clean(data.status), 'webhook');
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
    const sess = r.open ? null : await requireSession(req);
    const ns = sess?.ns ?? null;
    const s = r.open ? null : await loadSettings(ns);
    return await r.handler({ req, context, url, p, s, ns, user: sess?.user });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500 && !(e instanceof HttpError)) console.error(e);
    return json({ error: e.message || 'Server error', details: e.details }, status);
  }
};

export const config = { path: '/api/*' };
