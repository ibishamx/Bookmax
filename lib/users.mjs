// Accounts: every user has their own login, API keys, settings and history.
// Storage namespace per user: "u/<id>/". The very first admin from the single-user version keeps
// the old un-prefixed keys (namespace "") so nothing has to be moved.
import crypto from 'node:crypto';
import { store } from './store.mjs';
import { HttpError } from './util.mjs';

export const nsOf = u => (u.legacy ? '' : `u/${u.id}/`);
export const normId = s => String(s || '').trim().toLowerCase();

export async function getUser(id) {
  await migrateLegacy();
  return id ? store('users').get(normId(id), { type: 'json' }) : null;
}
export const saveUser = u => store('users').setJSON(u.id, u);

export async function anyUsers() {
  await migrateLegacy();
  const { blobs } = await store('users').list({ prefix: '' });
  return blobs.length > 0;
}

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

export const signupNeedsCode = () => !!process.env.SIGNUP_CODE;

export async function createUser({ username, password, code }) {
  const id = normId(username);
  if (!/^[a-z0-9._-]{3,32}$/.test(id)) throw new HttpError(400, 'Username: 3–32 letters, numbers, dot, dash or underscore');
  if (!password || String(password).length < 6) throw new HttpError(400, 'Password must be at least 6 characters');
  if (signupNeedsCode()) {
    const want = Buffer.from(String(process.env.SIGNUP_CODE)), got = Buffer.from(String(code || ''));
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) throw new HttpError(403, 'Wrong invite code');
  }
  if (await getUser(id)) throw new HttpError(409, 'That username is taken');
  const u = { id, hash: hashPassword(String(password)), version: crypto.randomBytes(6).toString('hex'), createdAt: new Date().toISOString() };
  await saveUser(u);
  return u;
}

/* one-time: turn the old single-admin login into the first account */
let migrated = false;
async function migrateLegacy() {
  if (migrated) return;
  const st = store('settings');
  const old = await st.get('auth', { type: 'json' });
  if (old && old.user && old.hash) {
    const id = normId(old.user);
    const exists = await store('users').get(id, { type: 'json' });
    if (!exists) await store('users').setJSON(id, { id, hash: old.hash, version: old.version, legacy: true, createdAt: new Date().toISOString() });
    await st.delete('auth');
  }
  migrated = true;
}
