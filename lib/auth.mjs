import crypto from 'node:crypto';
import { appSecret, cookies, HttpError } from './util.mjs';
import { getAuth, setAuth } from './settings.mjs';
import { store } from './store.mjs';

const DAYS = 14;

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
export function checkPassword(pw, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split(':');
  const a = crypto.scryptSync(String(pw), salt, 64), b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const sign = v => crypto.createHmac('sha256', appSecret()).update(v).digest('base64url');

export function sessionCookie(req, user, version) {
  const payload = Buffer.from(JSON.stringify({ u: user, v: version, e: Date.now() + DAYS * 864e5 })).toString('base64url');
  return cookieHeader(req, `${payload}.${sign(payload)}`, DAYS * 86400);
}
export function clearCookie(req) { return cookieHeader(req, '', 0); }
function cookieHeader(req, value, maxAge) {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `bm_sess=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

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
    const auth = await getAuth();
    if (!auth || auth.version !== d.v) return null; // password change logs out old sessions
    return d;
  } catch (_) { return null; }
}

export async function requireSession(req) {
  const s = await readSession(req);
  if (!s) throw new HttpError(401, 'Not logged in');
  return s;
}

/* login rate limit: 8 failures per IP → 15 min block */
const ipOf = (req, context) => context?.ip || req.headers.get('x-nf-client-connection-ip') || req.headers.get('x-forwarded-for')?.split(',')[0] || 'local';
export async function checkRate(req, context) {
  const key = 'login:' + ipOf(req, context);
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

export async function setupAdmin(username, password) {
  if (await getAuth()) throw new HttpError(400, 'Already set up');
  if (!username || !password || String(password).length < 6) throw new HttpError(400, 'Username and a password of at least 6 characters are required');
  const a = { user: String(username).trim(), hash: hashPassword(String(password)), version: crypto.randomBytes(6).toString('hex') };
  await setAuth(a);
  return a;
}
