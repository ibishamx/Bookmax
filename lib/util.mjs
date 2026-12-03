import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

export const pdf = (buf, name, inline = true) =>
  new Response(buf, { status: 200, headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store', 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"` } });

export const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();

export function normalizePhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('0092')) d = d.slice(4);
  else if (d.startsWith('92') && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.startsWith('3')) d = '0' + d;
  return d;
}

export const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function cookies(req) {
  const out = {};
  for (const part of (req.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function appSecret() {
  const s = process.env.APP_SECRET;
  if (!s || s.length < 16) throw new HttpError(500, 'APP_SECRET is not set. In Netlify: Site configuration → Environment variables → add APP_SECRET (32+ random characters), then redeploy.', { setup: 'APP_SECRET' });
  return s;
}

/* AES-256-GCM for API keys at rest */
const encKey = () => crypto.createHash('sha256').update(appSecret() + ':bookmax-enc').digest();
export function encrypt(text) {
  if (!text) return '';
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}
export function decrypt(blob) {
  if (!blob) return '';
  try {
    const [, iv, tag, data] = blob.split(':');
    const d = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
  } catch (_) { return ''; }
}
export const mask = k => (k ? (k.length > 8 ? k.slice(0, 4) + '••••••••' + k.slice(-4) : '••••••••') : '');

/** today in Pakistan time, YYYY-MM-DD */
export function pkDate(d = new Date()) {
  return new Date(d.getTime() + 5 * 3600e3).toISOString().slice(0, 10);
}

/** courier fetch with a hard timeout so the function always answers before Netlify's limit */
export async function fetchWithTimeout(url, opts = {}, ms = 8500) {
  try {
    return await fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
  } catch (e) {
    if (e.name === 'TimeoutError') throw new HttpError(504, 'The courier did not answer in time. Try again.');
    throw new HttpError(502, `Could not reach the courier (${e.message})`);
  }
}

export const isPdf = buf => buf.length > 4 && buf.subarray(0, 5).toString() === '%PDF-';
