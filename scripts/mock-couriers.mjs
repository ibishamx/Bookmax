// Fake PostEx (:4000), Trax (:4001) and Flaship (:4002) for testing BookMax without real accounts.
//   npm run mock
// Settings → PostEx base URL: http://localhost:4000   Trax base URL: http://localhost:4001
//            Flaship base URL: http://localhost:4002/api/integration   (any key)
import express from 'express';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function slipPdf(list, brand) {
  const doc = await PDFDocument.create(); const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const o of list) {
    const p = doc.addPage([288, 432]);
    p.drawRectangle({ x: 10, y: 10, width: 268, height: 412, borderColor: rgb(0, 0, 0), borderWidth: 1 });
    p.drawText(`${brand} (MOCK)`, { x: 20, y: 395, size: 14, font });
    p.drawText(String(o.tn), { x: 20, y: 360, size: 16, font });
    p.drawText(`${o.name} | ${o.city}`.slice(0, 40), { x: 20, y: 330, size: 10, font });
    p.drawText(`COD Rs ${o.cod}  Ref ${o.ref}`.slice(0, 40), { x: 20, y: 312, size: 10, font });
  }
  return Buffer.from(await doc.save());
}

/* ---------------- PostEx ---------------- */
{
  const app = express(); app.use(express.json());
  const orders = new Map(); let seq = 10000000000;
  const ok = (dist, m = 'SUCCESSFULLY OPERATED') => ({ statusCode: '200', statusMessage: m, dist });
  const b = '/services/integration/api/order';
  app.use((q, r, n) => q.headers.token ? n() : r.status(401).json({ statusCode: '401', statusMessage: 'Invalid token' }));
  app.get(`${b}/v2/get-operational-city`, (q, r) => r.json(ok(['Lahore', 'Karachi', 'Islamabad', 'Rawalpindi', 'Faisalabad', 'Multan', 'Peshawar', 'Gujranwala', 'Sialkot', 'Hyderabad', 'Quetta', 'Abbottabad', 'Bahawalpur', 'Sargodha']
    .map(c => ({ operationalCityName: c, isPickupCity: 'true', isDeliveryCity: 'true' })))));
  const ADDR = [
    { addressCode: '001', cityName: 'Lahore', address: 'Warehouse 1, Model Town', addressType: 'Pickup Address', t: 2 },
    { addressCode: '003', cityName: 'Lahore', address: 'Shop 7, Hall Road', addressType: 'Pickup Address', t: 2 },
    { addressCode: '004', cityName: 'Karachi', address: 'Unit 2, SITE Area', addressType: 'Pickup Address', t: 2 },
    { addressCode: '002', cityName: 'Lahore', address: 'Returns desk, Model Town', addressType: 'Return Address', t: 1 }];
  app.get(`${b}/v1/get-merchant-address`, (q, r) => { const t = +q.query.addressTypeId; r.json(ok((t ? ADDR.filter(a => a.t === t) : ADDR.slice(0, 1)).map(({ t, ...a }) => a))); });
  app.get(`${b}/v1/get-order-types`, (q, r) => r.json(ok(['Normal', 'Reversed', 'Replacement', 'Overland'])));
  app.post(`${b}/v3/create-order`, async (q, r) => {
    const o = q.body;
    if (String(o.customerName).toLowerCase().includes('fail')) return r.status(400).json({ statusCode: '400', statusMessage: 'Customer blocked (test)' });
    const tn = 'CX-' + seq++;
    orders.set(tn, { ...o, trackingNumber: tn, transactionStatus: 'Unbooked', transactionDate: new Date().toISOString() });
    await sleep(60 + Math.random() * 100);
    r.json(ok({ trackingNumber: tn, orderStatus: 'UnBooked' }, 'ORDER HAS BEEN CREATED'));
  });
  app.get(`${b}/v1/get-invoice`, async (q, r) => {
    const list = String(q.query.trackingNumbers || '').split(',').filter(Boolean);
    if (list.length > 10) return r.status(400).json({ statusCode: '400', statusMessage: 'Max 10' });
    if (list.some(t => !orders.has(t))) return r.status(404).json({ statusCode: '404', statusMessage: 'Order not found' });
    await sleep(120);
    r.type('application/pdf').send(await slipPdf(list.map(t => { const o = orders.get(t); return { tn: t, name: o.customerName, city: o.cityName, cod: o.invoicePayment, ref: o.orderRefNumber }; }), 'PostEx'));
  });
  app.post(`${b}/v2/generate-load-sheet`, async (q, r) => {
    const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
    d.addPage().drawText(`POSTEX LOAD SHEET (MOCK) — ${q.body.trackingNumbers.length} parcels`, { x: 40, y: 760, size: 13, font: f });
    r.type('application/pdf').send(Buffer.from(await d.save()));
  });
  app.get(`${b}/v1/get-all-order`, (q, r) => r.json(ok([...orders.values()].map(o => ({ trackingResponse: o })))));
  app.get(`${b}/v1/track-order/:tn`, (q, r) => {
    const o = orders.get(q.params.tn); if (!o) return r.status(404).json({ statusCode: '404', statusMessage: 'Order Not Found' });
    r.json(ok({ ...o, transactionStatusHistory: [{ transactionStatusMessage: "At Merchant's Warehouse", updatedAt: o.transactionDate }] }));
  });
  app.get(`${b}/v1/payment-status/:tn`, (q, r) => r.json(ok({ settle: false })));
  app.put(`${b}/v1/cancel-order`, (q, r) => orders.delete(q.body.trackingNumber) ? r.json(ok(null)) : r.status(404).json({ statusCode: '404', statusMessage: 'Order Not Found' }));
  app.listen(4000, () => console.log('Mock PostEx  http://localhost:4000'));
}

/* ---------------- Trax / Sonic ---------------- */
{
  const app = express(); app.use(express.urlencoded({ extended: true })); app.use(express.json());
  const ships = new Map(); let seq = 202212000000; const sheets = new Map(); let sheetSeq = 6000;
  const okx = (extra, m) => ({ status: 0, message: m, ...extra });
  const bad = (r, code, message, errors) => r.status(code).json({ status: 1, message, ...(errors ? { errors } : {}) });
  app.use((q, r, n) => q.headers.authorization ? n() : bad(r, 401, 'Unauthenticated'));
  const CITIES = [
    [202, 'Karachi', ['Rush', 'Saver Plus', 'Same Day']], [201, 'Lahore', ['Rush', 'Saver Plus']], [203, 'Islamabad', ['Rush', 'Saver Plus']],
    [204, 'Rawalpindi', ['Rush', 'Saver Plus']], [205, 'Faisalabad', ['Rush', 'Saver Plus']], [206, 'Multan', ['Rush']], [207, 'Peshawar', ['Rush']],
    [208, 'Gujranwala', ['Rush', 'Saver Plus']], [209, 'Sialkot', ['Rush']], [210, 'Hyderabad', ['Rush']], [211, 'Quetta', ['Rush']],
    [212, 'Sukkur', ['Rush']], [213, 'Larkana', ['Rush']], [214, 'Gilgit', null], [215, 'Abbottabad', ['Rush', 'Saver Plus']],
    [216, 'Mardan', ['Rush']], [217, 'Sahiwal', ['Rush']], [218, 'Okara', ['Rush']], [219, 'Mirpur Khas', ['Rush']], [220, 'Turbat', []],
  ];
  app.get('/api/cities', (q, r) => r.json(okx({ cities: CITIES.map(([id, name, modes]) => ({ id, name, hub: { id, name }, zone: { id: 1, name: 'Z' }, pickup: true, delivery: modes === null ? {} : { Regular: modes, Replacement: ['Rush'] } })) }, 'Pickup and Delivery Information of Cities')));
  const PICK = [
    { id: 3012, person_of_contact: 'Ali', phone_number: '0300-1234567', Email_address: 'a@x.pk', address: 'Gulshan-e-Iqbal Block 13', status: 1, default: true, city: { id: 202, name: 'Karachi' } },
    { id: 3015, person_of_contact: 'Omar', phone_number: '0321-1234567', Email_address: 'o@x.pk', address: 'Shop 7, Hall Road', status: 1, default: false, city: { id: 201, name: 'Lahore' } }];
  app.get('/api/pickup_addresses', (q, r) => r.json(okx({ pickup_addresses: PICK }, 'Pickup Addresses')));
  app.post('/api/pickup_address/add', (q, r) => { const id = 3000 + PICK.length * 7; PICK.push({ id, ...q.body, status: 1, city: CITIES.filter(c => c[0] == q.body.city_id).map(c => ({ id: c[0], name: c[1] }))[0] }); r.json(okx({ id }, 'Pickup Address has been added')); });
  app.post('/api/shipment/book', async (q, r) => {
    const b = q.body;
    const req = ['service_type_id', 'pickup_address_id', 'information_display', 'consignee_city_id', 'consignee_name', 'consignee_address', 'consignee_phone_number_1', 'consignee_email_address', 'item_product_type_id', 'item_description', 'item_quantity', 'item_insurance', 'pickup_date', 'estimated_weight', 'shipping_mode_id', 'amount', 'payment_mode_id', 'charges_mode_id'];
    const missing = req.filter(k => b[k] === undefined || b[k] === '');
    if (missing.length) return bad(r, 422, 'The given data was invalid.', Object.fromEntries(missing.map(k => [k, [`The ${k} field is required.`]])));
    if (!/^\d+$/.test(String(b.amount))) return bad(r, 422, 'The given data was invalid.', { amount: ['must be an integer'] });
    if (String(b.consignee_name).toLowerCase().includes('fail')) return bad(r, 422, 'Consignee blocked (test)');
    const tn = String(seq++);
    ships.set(tn, { ...b, tn, status: 'Shipment - Booked', city: CITIES.find(c => c[0] == b.consignee_city_id)?.[1] });
    await sleep(60 + Math.random() * 100);
    r.json({ status: 0, message: 'Shipment has been Booked!', 'tracking number': tn });
  });
  app.get('/api/shipment/air_waybill', async (q, r) => {
    const s = ships.get(String(q.query.tracking_number));
    if (!s) return bad(r, 404, 'Shipment not found');
    await sleep(80);
    r.type('application/pdf').send(await slipPdf([{ tn: s.tn, name: s.consignee_name, city: s.city, cod: s.amount, ref: s.order_id }], 'Trax'));
  });
  app.post('/api/receiving_sheet/create', (q, r) => {
    const list = [].concat(q.body.tracking_numbers || []);
    if (!list.length) return bad(r, 422, 'tracking_numbers required');
    const id = sheetSeq++; sheets.set(String(id), list); r.json(okx({ receiving_sheet_id: id }, 'Receiving Sheet has been Created'));
  });
  app.get('/api/receiving_sheet/view', async (q, r) => {
    const list = sheets.get(String(q.query.receiving_sheet_id)); if (!list) return bad(r, 404, 'Not found');
    const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
    d.addPage().drawText(`TRAX RECEIVING SHEET #${q.query.receiving_sheet_id} (MOCK) — ${list.length} parcels`, { x: 40, y: 760, size: 13, font: f });
    r.type('application/pdf').send(Buffer.from(await d.save()));
  });
  const need = (q, r) => { const s = ships.get(String(q.query.tracking_number || q.body?.tracking_number)); if (!s) bad(r, 404, 'Shipment not found'); return s; };
  app.get('/api/shipment/status', (q, r) => { const s = need(q, r); if (s) r.json(okx({ current_status: s.status }, 'Status')); });
  app.get('/api/shipment/track', (q, r) => {
    const s = need(q, r); if (!s) return;
    r.json(okx({ details: { tracking_number: s.tn, order_id: s.order_id, consignee: { name: s.consignee_name, phone_number_1: s.consignee_phone_number_1, destination: s.city, address: s.consignee_address },
      order_information: { items: [{ description: s.item_description, quantity: +s.item_quantity }], weight: +s.estimated_weight, shipping_mode: 'Rush', amount: +s.amount },
      tracking_history: [{ date_time: '03/12/2026 11:00 AM', status: s.status, status_reason: null }] } }, 'Tracking'));
  });
  app.get('/api/shipment/charges', (q, r) => { if (need(q, r)) r.json(okx({ charges: { weight_charges: '250.00', fuel_surcharge: '32.50', gst: '36.73', total_charges: '282.50', net_payable: '717.50' } })); });
  app.get('/api/shipment/payment_status', (q, r) => { if (need(q, r)) r.json(okx({ current_payment_status: 'Payment - Pending' })); });
  app.get('/api/shipment/payments', (q, r) => { if (need(q, r)) r.json(okx({ payments: [] })); });
  app.post('/api/shipment/cancel', (q, r) => { const s = need(q, r); if (s) { s.status = 'Shipment - Cancelled'; r.json(okx({}, `Shipment #${s.tn} is Cancelled`)); } });
  app.post('/api/charges_calculate', (q, r) => r.json(okx({ information: { origin: { city: 'Karachi' }, destination: { city: CITIES.find(c => c[0] == q.body.destination_city_id)?.[1] }, charges: { weight: 250, cash_handling: 0, fuel_surcharge: 57.5, total_charges: 307.5, gst: 39.97, net_payable: +q.body.amount - 347.47 }, chargeable_weight: +q.body.estimated_weight } }, 'Charges Calculated')));
  app.post('/api/request/rcp', (q, r) => { if (need(q, r)) r.json(okx({}, `Request type ${q.body.type} submitted`)); });
  app.listen(4001, () => console.log('Mock Trax    http://localhost:4001'));
}


/* ---------------- Flaship ---------------- */
{
  const app = express(); app.use(express.json());
  const b = '/api/integration';
  const orders = new Map(); let seq = 70000001, id = 1;
  const sheets = new Map(); let sheetSeq = 900;
  const bad = (r, code, error, field_errors) => r.status(code).json({ success: false, error, ...(field_errors ? { field_errors } : {}) });
  app.use((q, r, n) => q.headers['x-api-key'] ? n() : bad(r, 401, 'Invalid API key'));
  const COURIERS = [{ code: 'tcs', name: 'TCS', display_name: 'TCS' }, { code: 'leopard', name: 'Leopard', display_name: 'Leopard' }, { code: 'mnp', name: 'M&P', display_name: 'M&P' }];
  const CITY = { Lahore: ['tcs', 'leopard', 'mnp'], Karachi: ['tcs', 'leopard', 'mnp'], Islamabad: ['tcs', 'leopard', 'mnp'], Rawalpindi: ['tcs', 'leopard'],
    Faisalabad: ['tcs', 'leopard', 'mnp'], Multan: ['tcs', 'leopard'], Peshawar: ['tcs', 'mnp'], Quetta: ['tcs'], Sialkot: ['leopard'], Gilgit: ['tcs'], Skardu: ['tcs'] };
  const PICK = [
    { id: 11, is_default: true, name: 'Main warehouse', phone_primary: '03001234567', address: 'Plot 4, Sundar Industrial Estate', city: 'Lahore', courier_refs: COURIERS.map(c => ({ courier_code: c.code, courier_name: c.name })) },
    { id: 12, is_default: false, name: 'Karachi store', phone_primary: '03211234567', address: 'Unit 2, SITE Area', city: 'Karachi', courier_refs: [] }];
  app.get(`${b}/catalog/`, (q, r) => r.json({ success: true, pickups: PICK, couriers: COURIERS, service_types: ['overnight', 'overland', 'detain'],
    rate_cards: { tcs: ['overnight', 'overland', 'detain'], leopard: ['overnight', 'overland'], mnp: ['overnight'] },
    operational_cities: Object.fromEntries(COURIERS.map(c => [c.code, Object.keys(CITY).filter(n => CITY[n].includes(c.code))])) }));
  app.get(`${b}/cities/`, (q, r) => r.json({ success: true, cities: Object.entries(CITY).map(([name, cs], i) => ({ id: i + 1, name, normalized_name: name.toLowerCase(),
    couriers: cs.map(code => ({ code, name: COURIERS.find(c => c.code === code).name, courier_city_name: name.toUpperCase(), terminal_code: name.slice(0, 3).toUpperCase() })) })) }));
  app.post(`${b}/bookings/`, async (q, r) => {
    const o = q.body;
    const req = ['pickup_id', 'courier_code', 'service_type', 'product_name', 'net_weight', 'cod_amount', 'consignee_name', 'consignee_phone_primary', 'consignee_address', 'consignee_city'];
    const missing = req.filter(k => o[k] === undefined || o[k] === '' || o[k] === null);
    if (missing.length) return bad(r, 400, 'Validation failed', Object.fromEntries(missing.map(k => [k, ['This field is required.']])));
    if (!PICK.some(p => p.id === o.pickup_id)) return bad(r, 400, 'Validation failed', { pickup_id: ['Unknown pickup'] });
    if (!(CITY[o.consignee_city] || []).includes(o.courier_code)) return bad(r, 400, `${o.courier_code} does not serve ${o.consignee_city}`);
    if (typeof o.net_weight !== 'string' || typeof o.cod_amount !== 'string') return bad(r, 400, 'Validation failed', { net_weight: ['Send weight and COD as strings'] });
    if (String(o.consignee_name).toLowerCase().includes('fail')) return bad(r, 400, 'Consignee blocked (test)');
    const tn = (o.courier_code === 'leopard' ? 'LE' : o.courier_code === 'mnp' ? 'MP' : '') + seq++;
    orders.set(tn, { ...o, id: id++, tracking_number: tn, status: 'BOOKED', created_at: new Date().toISOString() });
    await sleep(60 + Math.random() * 100);
    r.status(201).json({ success: true, id: orders.get(tn).id, tracking_number: tn, sub_tracking_numbers: [], courier_code: o.courier_code, status: 'BOOKED', external_ref_no: o.external_ref_no, courier_label_url: null });
  });
  const pub = o => ({ id: o.id, tracking_number: o.tracking_number, status: o.status, courier_code: o.courier_code, consignee_name: o.consignee_name, consignee_phone: o.consignee_phone_primary,
    consignee_city: o.consignee_city, cod_amount: o.cod_amount, external_ref_no: o.external_ref_no, created_at: o.created_at });
  app.get(`${b}/orders/`, (q, r) => {
    const size = Math.min(100, +q.query.page_size || 20), page = +q.query.page || 1;
    const all = [...orders.values()].filter(o => !q.query.status || o.status === q.query.status).reverse();
    r.json({ success: true, count: all.length, page, page_size: size, results: all.slice((page - 1) * size, page * size).map(pub) });
  });
  const need = (q, r) => { const o = orders.get(q.params.tn); if (!o) bad(r, 404, 'Order not found'); return o; };
  app.get(`${b}/orders/:tn/`, (q, r) => { const o = need(q, r); if (o) r.json({ success: true, order: { ...pub(o), consignee_address: o.consignee_address, product_name: o.product_name, quantity: o.quantity } }); });
  app.get(`${b}/orders/:tn/tracking/`, (q, r) => { const o = need(q, r); if (o) r.json({ success: true, status: o.status, live_courier_status: o.status === 'BOOKED' ? 'Booked' : 'Cancelled',
    tracking: [{ status: 'BOOKED', time: o.created_at }], message: '', booked_weight: o.net_weight, arrival_weight: null }); });
  app.post(`${b}/orders/:tn/cancel/`, (q, r) => { const o = need(q, r); if (!o) return; if (o.status !== 'BOOKED') return bad(r, 400, 'Only booked orders can be cancelled'); o.status = 'CANCELLED'; r.json({ success: true, status: 'CANCELLED', message: 'Order cancelled' }); });
  app.get(`${b}/payments/:tn/`, (q, r) => { const o = need(q, r); if (o) r.json({ success: true, payment: { settlement_status: 'Pending', cod_amount: o.cod_amount, delivery_charges: '220.00', service_charges: '0.00', total_charges: '250.80', line_net: String(+o.cod_amount - 250.8), shipment_status: o.status } }); });
  app.post(`${b}/advice/`, (q, r) => { const o = orders.get(q.body.tracking_number); if (!o) return bad(r, 404, 'Order not found'); r.json({ success: true, api_success: true, order_status: q.body.status === 'RETURN' ? 'RETURN_IN_TRANSIT' : 'IN_TRANSIT' }); });
  const labels = async (q, r) => {
    const list = String(q.query.tracking_numbers || q.body?.tracking_numbers || '').split(',').filter(Boolean);
    if (!list.length) return bad(r, 400, 'tracking_numbers required');
    const miss = list.filter(t => !orders.has(t)); if (miss.length) return bad(r, 404, `Not found: ${miss.join(', ')}`);
    await sleep(100);
    r.type('application/pdf').send(await slipPdf(list.map(t => { const o = orders.get(t); return { tn: t, name: o.consignee_name, city: o.consignee_city, cod: o.cod_amount, ref: o.external_ref_no }; }), 'Flaship ' + orders.get(list[0]).courier_code.toUpperCase()));
  };
  app.get(`${b}/labels/download/`, labels);
  app.post(`${b}/loadsheets/`, (q, r) => {
    const list = [].concat(q.body.tracking_numbers || []); if (!list.length) return bad(r, 400, 'tracking_numbers required');
    const lid = sheetSeq++; sheets.set(String(lid), list);
    r.status(201).json({ success: true, loadsheet_id: lid, url: `${b}/loadsheets/${lid}/download/`, loadsheet_download_url: `${b}/loadsheets/${lid}/download/` });
  });
  app.get(`${b}/loadsheets/:id/download/`, async (q, r) => {
    const list = sheets.get(q.params.id); if (!list) return bad(r, 404, 'Not found');
    const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
    d.addPage().drawText(`FLASHIP LOADSHEET #${q.params.id} (MOCK) — ${list.length} parcels`, { x: 40, y: 760, size: 13, font: f });
    r.type('application/pdf').send(Buffer.from(await d.save()));
  });
  app.listen(4002, () => console.log('Mock Flaship http://localhost:4002/api/integration'));
}
