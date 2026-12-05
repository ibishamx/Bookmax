import crypto from 'node:crypto';
import { appSecret, cookies, HttpError } from './util.mjs';
import { store } from './store.mjs';
import { getUser, nsOf } from './users.mjs';

const DAYS = 14;
const sign = v => crypto.createHmac('sha256', appSecret()).update(v).digest('base64url');

export function sessionCookie(req, user) {
  const payload = Buffer.from(JSON.stringify({ u: user.id, v: user.version, e: Date.now() + DAYS * 864e5 })).toString('base64url');
  return cookieHeader(req, `${payload}.${sign(payload)}`, DAYS * 86400);
}
export function clearCookie(req) { return cookieHeader(req, '', 0); }
function cookieHeader(req, value, maxAge) {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `bm_sess=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

/** → { user, ns } or null */
export async function readSession(req) {
  const raw = cookies(req).bm_sess;
  if (!raw) return null;
  const [payload, sig] = raw.split('.');
  if (!payload || !sig) return null;
  const good = sign(payload);
  if (good.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(good), Buffer.from(sig))) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (d.e < Date.now()) return null;
    const user = await getUser(d.u);
    if (!user || user.version !== d.v) return null; // password change logs out other sessions
    return { user, ns: nsOf(user) };
  } catch (_) { return null; }
}
export async function requireSession(req) {
  const s = await readSession(req);
  if (!s) throw new HttpError(401, 'Not logged in');
  return s;
}

/* rate limit: 8 failures per IP per action → 15 min block */
const ipOf = (req, context) => context?.ip || req.headers.get('x-nf-client-connection-ip') || req.headers.get('x-forwarded-for')?.split(',')[0] || 'local';
export async function checkRate(req, context, action = 'login') {
  const key = `${action}:${ipOf(req, context)}`;
  const r = await store('cache').get(key, { type: 'json' });
  if (r && r.count >= 8 && Date.now() < r.until) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
  return key;
}
export async function noteFail(key) {
  const st = store('cache');
  const r = (await st.get(key, { type: 'json' })) || { count: 0 };
  if (r.until && Date.now() > r.until) r.count = 0;
  r.count += 1; r.until = Date.now() + 15 * 60e3;
  await st.setJSON(key, r);
}
export const clearRate = key => store('cache').delete(key);
