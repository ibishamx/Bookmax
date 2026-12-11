/* BookMax — WhatsApp Booking: turn pasted chat messages into editable orders (PostEx or Trax).
   Uses globals from app.js (state, $, $$, esc, norm, matchCity, normalizePhone, validate, newRow, renderBulk, toast, NAME). */
'use strict';

const WA = {
  HEADER: /^\s*\[?\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]\.?\s?m\.?)?\]?\s*(?:-\s*)?(?:[^:\n]{1,40}:\s*)?/i,
  PHONE: /(?:\+?92[\s\-.]?|0092[\s\-.]?|0)?3\d{2}[\s\-.]?\d{3}[\s\-.]?\d{4}(?!\d)|(?:\+?92|0)?3\d{9}(?!\d)/g,
  SEP: /^\s*([-=_*~•.]{3,}|#{3,})\s*$/,
  SKIP: /^(<media omitted>|this message was deleted|you deleted this message|image omitted|sticker omitted|‎?<attached:.*>)$/i,
  LABELS: [
    ['customerName', 'customer\\s*name|c\\.?\\s*name|full\\s*name|receiver(?:\\s*name)?|consignee|naam|name|nam'],
    ['customerEmail', 'e-?mail|email\\s*address'],
    ['customerPhone', 'phone\\s*(?:no|number|#)?|ph|mobile\\s*(?:no|number|#)?|mob|cell|contact\\s*(?:no|number|#)?|whats\\s*app(?:\\s*no)?|wa|number|num|tel'],
    ['address', 'complete\\s*address|full\\s*address|delivery\\s*address|address|adress|addres|addr|add|location|pata'],
    ['city', 'city|shehar|sheher|shahar|district'],
    ['cod', 'cod\\s*amount|cod|amount|price|total\\s*amount|total|bill|payment|rs|pkr|rupees|collect(?:ion)?'],
    ['items', 'qty|quantity|pcs|pieces|no\\.?\\s*of\\s*items|items\\s*count'],
    ['description', 'products?|items?|article|order|parcel|description|details?|size|colou?r|design|code'],
    ['notes', 'notes?|remarks?|instructions?'],
  ],
  PRODUCT: /\b(\d+\s*x\b|x\s*\d+|size|colou?r|(?:suit|shirt|t-?shirt|kurta|kurti|trouser|pant|jeans|shoe|sandal|slipper|watch|bag|wallet|belt|dress|lawn|cotton|frock|abaya|hijab|dupatta|shawl|cream|serum|oil|lotion|perfume|attar|soap|shampoo|bottle|pack|box|piece|article|design|cap|glass(?:es)?|ring|bracelet|necklace|earring|toy|book)s?|pcs|small|medium|large|xl|xxl|kg|gram|ml)\b/i,
  ADDR_WORDS: /(\b(house|h\s*#|h\.?\s*no|street|st|road|rd|block|sector|phase|mohall?a|muhall?a|gali|near|town|colony|flat|plot|village|vill|chak|tehsil|teh|district|distt|chowk|bazaa?r|market|society|apartment|apt|floor|lane|scheme|opp|opposite|behind|mouza|post\s*office|p\.?o|nagar|abad|cantt|dha|bahria|gulshan|gulberg|defence|mandi|stop|korangi|clifton|nazimabad|johar|township|satellite)\b|#)/i,
  GREETING: /^(assalam\S*|asalam\S*|aoa|salam|slam|hi+|hello|hey|ok(ay)?|thanks?|thank\s*you|jazak\S*|ji|sir|madam|dear|bhai|order\s*(please|plz|kar\s*dein|confirm)?|please|plz|kindly|done|confirm(ed)?)([\s,.!]+(o|w|wa|alaikum|alikum|alaykum|u|sir|madam|bhai|jee|ji|g))*[\s,.!?]*$/i,
  ADDRESS: /(\b(house|h\s*#|h\.?\s*no|street|st|road|rd|block|sector|phase|mohall?a|muhall?a|gali|near|town|colony|flat|plot|village|vill|tehsil|teh|district|distt|chowk|bazaa?r|market|society|apartment|apt|floor|lane|scheme|opp|opposite|behind|mouza|post\s*office|p\.?o|nagar|abad|cantt|dha|bahria|gulshan|gulberg|model|defence|sharif|mandi|stop)\b|#|\d)/i,
  FALLBACK_CITIES: ['Karachi', 'Lahore', 'Islamabad', 'Rawalpindi', 'Faisalabad', 'Multan', 'Peshawar', 'Quetta', 'Gujranwala', 'Sialkot', 'Hyderabad', 'Bahawalpur', 'Sargodha', 'Sukkur', 'Larkana', 'Abbottabad', 'Mardan', 'Sahiwal', 'Okara', 'Gujrat', 'Jhelum', 'Sheikhupura', 'Kasur', 'Rahim Yar Khan', 'Dera Ghazi Khan', 'Dera Ismail Khan', 'Mirpur', 'Muzaffarabad', 'Wah Cantt', 'Attock', 'Chakwal', 'Mianwali', 'Nawabshah', 'Mirpur Khas', 'Swat', 'Mingora', 'Kohat', 'Bannu', 'Chiniot', 'Jhang', 'Vehari', 'Khanewal', 'Pakpattan', 'Narowal', 'Hafizabad', 'Mandi Bahauddin', 'Toba Tek Singh', 'Burewala'],
};
WA.labelRe = new RegExp(`^(${WA.LABELS.map(l => l[1]).join('|')})\\s*[:=\\-–>]+\\s*`, 'i');
WA.inlineSplit = new RegExp(`\\s+(?=(?:${WA.LABELS.map(l => l[1]).join('|')})\\s*[:=])`, 'gi');

function waLabelField(word) {
  for (const [field, alt] of WA.LABELS) if (new RegExp(`^(?:${alt})$`, 'i').test(word.trim())) return field;
  return null;
}
const waClean = s => String(s).replace(/[*_~`]/g, '').replace(/^[^\p{L}\p{N}+#(]+/u, '').replace(/\s+/g, ' ').trim();
const waHasPhone = text => { WA.PHONE.lastIndex = 0; return WA.PHONE.test(text); };
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const waLoaded = () => COURIER_KEYS.some(c => state.meta[c].cities.length);
const waMatch = t => matchCity(null, t)?.name || null;
function waCityList() { return waLoaded() ? [...new Set(COURIER_KEYS.flatMap(c => state.meta[c].cities).map(c => c.name))] : WA.FALLBACK_CITIES; }
function waFindCity(text) {
  const exact = waMatch(text);
  if (exact) return exact;
  if (!waLoaded()) { const f = WA.FALLBACK_CITIES.find(c => norm(c) === norm(text)); if (f) return f; }
  const cities = [...waCityList()].sort((a, b) => b.length - a.length);
  let best = null, bestPos = -1;
  for (const c of cities) {
    const re = new RegExp(`(^|[^\\p{L}])${reEsc(c)}(?![\\p{L}])`, 'giu');
    let m; while ((m = re.exec(text))) { if (m.index > bestPos) { bestPos = m.index; best = c; } }
  }
  if (best) return best;
  for (const word of text.split(/[^\p{L}.]+/u)) { const m = waMatch(word); if (m && word.length >= 3) return m; }
  return null;
}

/* 1. split pasted text into one chunk per order */
function waSplit(text) {
  const blocks = []; let cur = [];
  const flush = () => { if (cur.length) blocks.push(cur); cur = []; };
  for (let line of String(text).replace(/\r/g, '').split('\n')) {
    const h = line.match(WA.HEADER);
    if (h && h[0].length > 6) { flush(); line = line.slice(h[0].length); }
    if (WA.SEP.test(line)) { flush(); continue; }
    const t = line.trim();
    if (!t) { flush(); continue; }
    if (WA.SKIP.test(t)) continue;
    cur.push(t);
  }
  flush();
  // Pieces without a phone number belong to a neighbour: extra info (price/product) → previous order,
  // name/address written before the phone → next order.
  const out = []; let pending = [];
  for (const b of blocks) {
    const txt = b.join(' ');
    if (waHasPhone(txt)) { out.push([...pending, ...b]); pending = []; continue; }
    const trailing = /\b(cod|rs|pkr|amount|price|total|product|item|qty|size|colou?r|note|remarks?)\b|^\d[\d,]*\/?-?$/i.test(txt) || WA.PRODUCT.test(txt);
    if (trailing && out.length && !pending.length) out[out.length - 1].push(...b);
    else pending.push(...b);
  }
  if (pending.length) { if (out.length) out[out.length - 1].push(...pending); else out.push(pending); }
  return out;
}

/* 2. read one chunk into order fields */
function waParseBlock(lines) {
  const o = { customerName: '', customerPhone: '', customerPhone2: '', customerEmail: '', address: '', city: '', cod: '', items: '', description: '', notes: '' };
  const addr = [], desc = [], notes = [], names = [], phones = [];
  let segs = [];
  for (const l of lines) {
    const plain = l.replace(/[*_~`]/g, '');
    if (WA.GREETING.test(plain.trim())) continue;
    segs.push(...plain.split(WA.inlineSplit));
  }
  // one long comma-separated line ("Ali, House 5 Gulberg Lahore, 0300..., 2 shirts, 3500")
  if (segs.length <= 2 && segs.some(s => (s.match(/,/g) || []).length >= 3) && !segs.some(s => WA.labelRe.test(waClean(s)))) {
    segs = segs.flatMap(s => s.split(/\s*[,|;]\s*/));
  }

  for (let raw of segs) {
    let s = waClean(raw);
    if (!s) continue;

    // labelled: "Name: Ali", "*Address* - House 5"
    const lm = s.match(WA.labelRe);
    if (lm) {
      const field = waLabelField(lm[1]);
      const val = s.slice(lm[0].length).trim();
      if (!val) continue;
      if (field === 'customerPhone') { (val.match(WA.PHONE) || [val]).forEach(p => phones.push(p)); continue; }
      if (field === 'address') { addr.push(val); continue; }
      if (field === 'customerEmail') { const m = val.match(/[\w.+-]+@[\w-]+\.[\w.]+/); if (m) o.customerEmail = m[0]; continue; }
      if (field === 'description') { desc.push(lm[1].match(/size|colou?r|design|code/i) ? `${lm[1]}: ${val}` : val); continue; }
      if (field === 'notes') { notes.push(val); continue; }
      if (field === 'cod') { const n = val.replace(/,/g, '').match(/\d+(\.\d+)?/); if (n) o.cod = String(Math.round(+n[0])); continue; }
      if (field === 'items') { const n = val.match(/\d+/); if (n) o.items = n[0]; continue; }
      if (field === 'city') { o.city = waFindCity(val) || val; continue; }
      if (field === 'customerName' && !o.customerName) { o.customerName = val; continue; }
      continue;
    }

    // unlabelled: email addresses
    const em = s.match(/[\w.+-]+@[\w-]+\.[\w.]+/);
    if (em) { if (!o.customerEmail) o.customerEmail = em[0]; s = s.replace(em[0], ' ').trim(); if (!s) continue; }

    // unlabelled: pull out phone numbers
    const ph = s.match(WA.PHONE);
    if (ph) {
      ph.forEach(p => phones.push(p));
      const parts = s.split(WA.PHONE).map(x => x.replace(/^[\s,:\-/|]+|[\s,:\-/|]+$/g, '')).filter(Boolean);
      if (parts.length > 1) { segs.splice(segs.indexOf(raw) + 1, 0, ...parts.slice(1)); }
      s = parts[0] || '';
      if (!s) continue;
    }

    // amount: "Rs 3500", "3,500/-", "COD 2000", "Total = 4500"
    const am = s.match(/(?:\b(?:rs|pkr|cod|amount|price|total|bill)\.?\s*[:=\-]?\s*)(\d[\d,]*(?:\.\d+)?)/i) || s.match(/(\d[\d,]*)\s*(?:\/-|rs\b|pkr\b|rupees\b)/i);
    if (am) {
      if (!o.cod) o.cod = String(Math.round(+am[1].replace(/,/g, '')));
      s = s.replace(am[0], ' ').replace(/\s+/g, ' ').replace(/^[\s,:\-/]+|[\s,:\-/]+$/g, '');
      if (!s) continue;
    }
    // pure number line after products → treat as amount if ≥ 100
    if (/^\d[\d,]*$/.test(s) && +s.replace(/,/g, '') >= 100 && !o.cod) { o.cod = s.replace(/,/g, ''); continue; }

    const qty = s.match(/\b(\d+)\s*(?:pcs|pc|pieces|piece|items|nos)\b/i);
    if (qty && !o.items) o.items = qty[1];

    // a line that is only a city
    const cityOnly = waMatch(s) || (!waLoaded() && WA.FALLBACK_CITIES.find(c => norm(c) === norm(s)));
    if (cityOnly && s.split(' ').length <= 3) { o.city = cityOnly; continue; }

    // product phrase stuck to the end of an address line: "... Korangi Karachi 2 pcs cream"
    const tail = s.match(/\s(\d+\s*(?:pcs|pc|pieces|piece|x)\b\s*[\p{L}\- ]{2,40})$/iu);
    if (tail && WA.ADDR_WORDS.test(s.slice(0, tail.index))) { desc.push(tail[1].trim()); s = s.slice(0, tail.index).trim(); }

    const words = s.split(' ').length;
    const isName = /^[\p{L}.' ]+$/u.test(s) && words <= 4 && !WA.ADDR_WORDS.test(s) && !WA.PRODUCT.test(s) && !waMatch(s);
    if (WA.PRODUCT.test(s) && !WA.ADDR_WORDS.test(s)) desc.push(s);
    else if (isName && !o.customerName && !names.length) names.push(s);
    else if (WA.ADDR_WORDS.test(s) || /\d/.test(s) || words >= 4) addr.push(s);
    else if (isName && !addr.length) names.push(s);
    else if (isName) addr.push(s);
    else notes.push(s);
  }

  if (!o.customerName && names.length) o.customerName = names.shift();
  if (names.length) addr.unshift(...names);
  o.address = addr.join(', ').replace(/\s*,\s*,/g, ',').replace(/^,|,$/g, '').trim();
  if (!o.city) o.city = waFindCity(o.address) || '';
  const normPhones = [...new Set(phones.map(normalizePhone).filter(p => /^03\d{9}$/.test(p)))];
  o.customerPhone = normPhones[0] || (phones[0] ? normalizePhone(phones[0]) : '');
  if (normPhones.length > 1) { o.customerPhone2 = normPhones[1]; notes.unshift('Alt phone: ' + normPhones.slice(1).join(', ')); }
  o.description = desc.join(', ');
  if (!o.items) {
    const q = desc.reduce((t, d) => { const m = d.match(/^(\d+)\s*(?:x\b|pcs\b|pc\b|pieces?\b)?\s*\p{L}/iu) || d.match(/\bx\s*(\d+)\b/i); return t + (m ? +m[1] : 0); }, 0);
    if (q) o.items = String(q);
  }
  o.notes = notes.join(' · ');
  o.customerName = o.customerName.replace(/\b\w/g, c => c.toUpperCase());
  return o;
}

/* 3. page */
state.wa = [];
const WA_FIELDS = [
  ['customerName', 'Name'], ['customerPhone', 'Phone'], ['address', 'Address', 'wide'], ['city', 'City', '', c => `dl-cities-${c.courier}`],
  ['cod', 'COD Rs'], ['items', 'Items'], ['description', 'Description', 'wide'], ['notes', 'Notes', 'wide'], ['customerEmail', 'Email', 'wide'],
];
const waValidate = c => validate({ ...c, _src: 'wa', weightKg: state.settings?.general.defaultWeight || 0.5 });

function waPickCourier(o, chosen) {
  const def = state.settings?.general.defaultCourier || 'postex';
  let c = chosen || def;
  // with auto-switch (or no explicit choice) prefer a courier that delivers to the city
  if ((!chosen || state.settings?.general.autoSwitch) && o.city && !deliversTo(c, o.city)) c = otherCouriers(c).find(x => deliversTo(x, o.city)) || c;
  return c;
}

function waAnalyse() {
  const text = $('#wa-text').value;
  if (!text.trim()) return toast('Paste WhatsApp messages first', 'bad');
  const blocks = waSplit(text);
  const g = state.settings?.general || {};
  const d = new Date(Date.now() + 5 * 3600e3), pad = x => String(x).padStart(2, '0');
  const iso = d.toISOString();
  const stamp = `${iso.slice(2, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
  const used = new Set(state.rows.map(r => r.orderRef));
  let n = 1;
  const nextRef = () => { let r; do { r = `WA${stamp}-${n++}`; } while (used.has(r)); used.add(r); return r; };
  const chosen = $('#wa-courier').value;
  state.wa = blocks.map(b => {
    const o = waParseBlock(b);
    if (g.defaultNotes) o.notes = o.notes ? `${o.notes} · ${g.defaultNotes}` : g.defaultNotes;
    const courier = waPickCourier(o, chosen);
    const m = matchCity(courier, o.city); if (m) o.city = m.name;
    const card = { ...o, courier, ptype: defaultPtype(courier), orderRef: nextRef(), items: o.items || String(g.defaultItems || 1), _raw: b.join('\n'), _sel: true };
    card._errs = waValidate(card);
    return card;
  });
  renderWa();
  const bad = state.wa.filter(c => Object.keys(c._errs).length).length;
  toast(`Found ${state.wa.length} order(s)${bad ? ` — ${bad} need a check (red)` : ''}`, bad ? '' : 'ok');
}

function waCardHtml(c, i) {
  const errs = Object.keys(c._errs).length;
  return `<div class="wa-card ${errs ? 'has-err' : ''}" data-i="${i}">
    <div class="wa-raw"><label class="inl"><input type="checkbox" class="wa-sel" ${c._sel ? 'checked' : ''}> <b>#${i + 1}</b> <span class="muted sm">${esc(c.orderRef)}</span></label>
      <select class="wa-cour sm" style="margin-top:6px">${COURIER_KEYS.map(k => `<option value="${k}" ${c.courier === k ? 'selected' : ''}>${NAME[k]}</option>`).join('')}</select>
      <pre>${esc(c._raw)}</pre></div>
    <div class="wa-fields">
      ${WA_FIELDS.map(([k, label, cls, list]) => `<label class="${cls || ''} ${c._errs[k] ? 'bad' : ''}"><span>${label} <small class="why">${c._errs[k] ? '— ' + esc(c._errs[k]) : ''}</small></span>
        <input data-k="${k}" value="${esc(c[k])}" ${list ? `list="${list(c)}"` : ''}></label>`).join('')}
    </div>
    <button class="x wa-del" title="Remove">×</button>
  </div>`;
}
function renderWa() {
  $('#wa-results').innerHTML = state.wa.length ? state.wa.map(waCardHtml).join('') : '<div class="empty muted">Parsed orders will appear here.</div>';
  waSummary();
}
function waSummary() {
  const sel = state.wa.filter(c => c._sel);
  const bad = sel.filter(c => Object.keys(c._errs).length).length;
  const by = cc => sel.filter(c => c.courier === cc).length;
  $('#wa-summary').textContent = state.wa.length ? `${state.wa.length} found · ${sel.length} selected (${COURIER_KEYS.filter(k => by(k)).map(k => `${by(k)} ${NAME[k]}`).join(', ') || 'none'}) · ${bad} need fixing` : '';
  $('#wa-send').textContent = `Send ${sel.length} to booking grid →`;
}
function waRefreshCard(card, c) {
  c._errs = waValidate(c);
  card.classList.toggle('has-err', Object.keys(c._errs).length > 0);
  for (const inp of $$('.wa-fields input', card)) {
    const k = inp.dataset.k, lab = inp.closest('label'), f = WA_FIELDS.find(x => x[0] === k);
    lab.classList.toggle('bad', !!c._errs[k]);
    $('.why', lab).textContent = c._errs[k] ? '— ' + c._errs[k] : '';
    if (f[3]) inp.setAttribute('list', f[3](c));
    if (document.activeElement !== inp && inp.value !== String(c[k] ?? '')) inp.value = c[k] ?? '';
  }
  // errors on fields not shown as inputs (e.g. pickup/email defaults) → show on Name label
  const hidden = Object.entries(c._errs).filter(([k]) => !WA_FIELDS.some(f => f[0] === k));
  if (hidden.length) { const lab = $('.wa-fields label', card); lab.classList.add('bad'); $('.why', lab).textContent = '— ' + hidden.map(h => h[1]).join('; '); }
  waSummary();
}
$('#wa-results').addEventListener('input', e => {
  const card = e.target.closest('.wa-card'); if (!card) return;
  const c = state.wa[+card.dataset.i];
  if (e.target.classList.contains('wa-sel')) { c._sel = e.target.checked; return waSummary(); }
  const k = e.target.dataset.k; if (!k) return;
  c[k] = e.target.value; waRefreshCard(card, c);
});
$('#wa-results').addEventListener('change', e => {
  if (!e.target.classList.contains('wa-cour')) return;
  const card = e.target.closest('.wa-card'), c = state.wa[+card.dataset.i];
  c.courier = e.target.value; c.ptype = defaultPtype(c.courier);
  const m = matchCity(c.courier, c.city); if (m) c.city = m.name;
  waRefreshCard(card, c);
});
$('#wa-results').addEventListener('focusout', e => {
  const k = e.target.dataset?.k; if (!k) return;
  const card = e.target.closest('.wa-card'), c = state.wa[+card.dataset.i];
  if (k === 'city') { const m = matchCity(c.courier, c.city); if (m) c.city = m.name; }
  if (k === 'customerPhone') { const p = normalizePhone(c.customerPhone); if (p) c.customerPhone = p; }
  waRefreshCard(card, c);
});
$('#wa-results').addEventListener('click', e => {
  if (!e.target.classList.contains('wa-del')) return;
  state.wa.splice(+e.target.closest('.wa-card').dataset.i, 1); renderWa();
});
$('#wa-analyse').onclick = waAnalyse;
$('#wa-clear').onclick = () => { $('#wa-text').value = ''; state.wa = []; renderWa(); try { localStorage.removeItem('bm2_wa_text'); } catch (_) {} };
$('#wa-text').addEventListener('input', () => { try { localStorage.setItem('bm2_wa_text', $('#wa-text').value); } catch (_) {} });
try { $('#wa-text').value = localStorage.getItem('bm2_wa_text') || ''; } catch (_) {}
$('#wa-sample').onclick = () => {
  $('#wa-text').value = `[03/12/2026, 10:14 AM] Ayesha: Name: Ayesha Khan
Address: House 12, Street 4, Gulberg III
City: Lahore
Phone: 0300-1234567
2x Lawn suit (M)
COD 4500

[03/12/2026, 10:20 AM] +92 321 7654321: Bilal Ahmed
Flat 5, Block 7, Clifton karachi
+92 321 7654321
1 watch black Rs 3,200/-
bilal.ahmed@gmail.com

*Naam:* Sana Riaz *Mobile:* 3331112223 *Address:* Mohalla Islampura gali 3 near masjid, Sialkot
Article: Kurti blue size L
Total = 2,750

Usman, H# 45 Sector G-11/2, isb, 03451239876, 3 pcs perfume, 5400`;
  waAnalyse();
};
$('#wa-send').onclick = () => {
  const sel = state.wa.filter(c => c._sel);
  if (!sel.length) return toast('Select at least one order', 'bad');
  state.rows.forEach(r => { r._sel = false; });
  for (const c of sel) {
    const data = {}; for (const k of FIELDS) if (c[k] !== undefined && c[k] !== '') data[k] = c[k];
    const r = newRow(data);
    r._src = 'wa'; r._sel = true;
    if (String(c.cod ?? '').trim() === '') r.cod = '';
    r.notes = c.notes || '';
    r._errs = validate(r);
    state.rows.push(r);
  }
  state.wa = state.wa.filter(c => !c._sel);
  renderWa();
  state.filter = 'all'; state.cfilter = ''; state.search = ''; $('#bulk-search').value = '';
  location.hash = '#bulk'; renderBulk();
  toast(`${sel.length} WhatsApp order(s) added and selected — review, then press "Book selected"`, 'ok');
};
renderWa();
