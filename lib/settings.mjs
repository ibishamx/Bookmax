import crypto from 'node:crypto';
import { store } from './store.mjs';
import { encrypt, decrypt, mask } from './util.mjs';

export const DEFAULTS = {
  general: {
    defaultCourier: 'postex', autoSwitch: false, defaultWeight: 0.5, defaultItems: 1, defaultNotes: '',
    bookingConcurrency: 4, printConcurrency: 4, mergeCouriers: true,
    waTemplate: "Hi {{Name}}, your order {{Tracking ID/Tracking Link}} is on its way! 🚀\n\nItems: {{Items}}\nTotal: {{Total Amount}}\nTracking Number: {{Tracking Number}}\nDestination: {{City}}\nEstimated Delivery: 2-4 days\n\nThanks for shopping with us! 😊\nPlease Join Our Community / Save our Number to Get Daily Updates! ❤️",
    trackUrlPostex: '', trackUrlTrax: '', trackUrlFlaship: '',
    refPrefix: 'BM-', refNext: 1001,
  },
  postex: {
    enabled: true, env: 'live', baseUrl: '', token: '', defaultPickup: '', defaultReturn: '',
    orderType: 'Normal', invoiceDivision: 1,
  },
  trax: {
    enabled: true, env: 'live', baseUrl: '', apiKey: '', bodyFormat: 'form', defaultPickup: '',
    productTypeId: 24, shippingModeId: 1, chargesModeId: 4, deliveryTypeId: 1, insurance: 0,
    openShipment: 0, informationDisplay: 0, defaultEmail: '', webhookSecret: '',
  },
  flaship: {
    enabled: true, env: 'live', baseUrl: '', apiKey: '', defaultPickup: '', courierCode: '', serviceType: 'overnight',
    paper: 'a4', perPage: 2,
  },
};

const NUM = new Set(['defaultWeight', 'defaultItems', 'bookingConcurrency', 'printConcurrency', 'invoiceDivision',
  'productTypeId', 'shippingModeId', 'chargesModeId', 'deliveryTypeId', 'insurance', 'openShipment', 'informationDisplay', 'perPage', 'refNext']);
const BOOL = new Set(['autoSwitch', 'mergeCouriers', 'enabled']);
const SECRET = { postex: 'token', trax: 'apiKey', flaship: 'apiKey' };
export const COURIER_KEYS = ['postex', 'trax', 'flaship'];

// one settings document per account: key "<ns>settings" (ns "" = the original single-user install)
const memo = new Map(), mapped = new Set();
export async function loadSettings(ns, fresh = false) {
  const hit = memo.get(ns);
  if (!fresh && hit && Date.now() - hit.at < 3000) return hit.s;
  const raw = (await store('settings').get(`${ns}settings`, { type: 'json' })) || {};
  const s = {};
  for (const sec of Object.keys(DEFAULTS)) s[sec] = { ...DEFAULTS[sec], ...(raw[sec] || {}) };
  if (!s.trax.webhookSecret) {
    s.trax.webhookSecret = crypto.randomBytes(12).toString('hex');
    await saveRaw(ns, s);
  }
  // webhook secret → which account it belongs to (checked once per instance)
  if (!mapped.has(ns)) {
    const key = `webhook:${s.trax.webhookSecret}`;
    if (!(await store('settings').get(key, { type: 'json' }))) await store('settings').setJSON(key, { ns });
    mapped.add(ns);
  }
  memo.set(ns, { s, at: Date.now() });
  return s;
}
async function saveRaw(ns, s) { await store('settings').setJSON(`${ns}settings`, s); memo.set(ns, { s, at: Date.now() }); }
export async function webhookOwner(secret) { return store('settings').get(`webhook:${secret}`, { type: 'json' }); }

/** decrypted credentials for server use only */
export function secretOf(s, courier) { return decrypt(s[courier][SECRET[courier]]); }

export function publicSettings(s) {
  const out = JSON.parse(JSON.stringify(s));
  for (const [c, k] of Object.entries(SECRET)) {
    const plain = decrypt(s[c][k]);
    out[c][k] = '';
    out[c].keySet = !!plain;
    out[c].keyMasked = mask(plain);
  }
  return out;
}

export async function updateSettings(ns, patch) {
  const s = await loadSettings(ns, true);
  for (const sec of Object.keys(DEFAULTS)) {
    const p = patch?.[sec];
    if (!p || typeof p !== 'object') continue;
    for (const [k, v] of Object.entries(p)) {
      if (!(k in DEFAULTS[sec]) || k === 'webhookSecret') continue;
      if (SECRET[sec] === k) { if (String(v || '').trim()) s[sec][k] = encrypt(String(v).trim()); continue; }
      if (NUM.has(k)) s[sec][k] = Number(v) || DEFAULTS[sec][k];
      else if (BOOL.has(k)) s[sec][k] = v === true || v === 'true' || v === 'on' || v === '1';
      else s[sec][k] = String(v ?? '').trim();
    }
    if (p.clearKey) s[sec][SECRET[sec]] = '';
  }
  for (const c of COURIER_KEYS) {
    if (!['live', 'test'].includes(s[c].env)) s[c].env = 'live';
    if (s[c].baseUrl && !/^https?:\/\//.test(s[c].baseUrl)) s[c].baseUrl = '';
  }
  if (!COURIER_KEYS.includes(s.general.defaultCourier)) s.general.defaultCourier = 'postex';
  s.flaship.env = 'live';
  s.flaship.courierCode = s.flaship.courierCode.toLowerCase();
  if (!['a4', 'thermal'].includes(s.flaship.paper)) s.flaship.paper = 'a4';
  s.flaship.perPage = Math.min(4, Math.max(1, s.flaship.perPage));
  if (!['form', 'json'].includes(s.trax.bodyFormat)) s.trax.bodyFormat = 'form';
  if (!s.general.waTemplate) s.general.waTemplate = DEFAULTS.general.waTemplate;
  s.general.refPrefix = String(s.general.refPrefix ?? '').replace(/[^A-Za-z0-9_\-\/#.]/g, '').slice(0, 12);
  s.general.refNext = Math.min(999999999, Math.max(1, Math.floor(Number(s.general.refNext) || 1)));
  for (const k of ['trackUrlPostex', 'trackUrlTrax', 'trackUrlFlaship']) if (s.general[k] && !/^https?:\/\//.test(s.general[k])) s.general[k] = '';
  s.general.bookingConcurrency = Math.min(8, Math.max(1, s.general.bookingConcurrency));
  s.general.printConcurrency = Math.min(8, Math.max(1, s.general.printConcurrency));
  await saveRaw(ns, s);
  return s;
}

