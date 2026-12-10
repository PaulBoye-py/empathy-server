// Isolated tests for Step 1 server changes. No network, no database, no cron jobs.
// Run: npm test
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Module = require('module');

const SRV = path.resolve(__dirname, '..');
const srvRequire = Module.createRequire(path.join(SRV, 'app.js'));
const r = (p) => require.resolve(path.join(SRV, p));
function stub(p, exports) { const m = new Module(r(p)); m.exports = exports; m.loaded = true; m.filename = r(p); require.cache[r(p)] = m; }

process.env.INTERNAL_API_KEY = 'k'.repeat(40);
process.env.SECRET_KEY = 'sk_live_x'; process.env.ENVIRONMENT = 'production';
process.env.SQUAD_SECRET_KEY = 'sq_x'; process.env.SQUAD_ENV_BASE_URL = 'https://squad.test';

// ── Fakes ────────────────────────────────────────────────────────────────────
const axios = srvRequire('axios');
let providers = {}; // url-substring -> fn
axios.get = async (url) => {
  for (const [k, fn] of Object.entries(providers)) if (url.includes(k)) return fn(url);
  const e = new Error('not found'); e.response = { status: 400 }; throw e;
};
const logs = [];
stub('utils/logger.js', { paymentLogger: { info() {}, warn: (m, d) => logs.push(['warn', m, d]), error: (m, d) => logs.push(['error', m, d]) } });

const bookings = []; let saved = [];
const FakeBooking = { findOne: (q) => ({ select: () => ({ lean: async () => bookings.find((b) => b.paymentReference === q.paymentReference) || null }) }) };
stub('utils/mongoConnect.js', {});
stub('models/mongoModels.js', FakeBooking);
stub('controllers/mongoController.js', { saveNewBooking: async (d) => { saved.push(d); return { success: true, status: 200, message: 'New booking created for the patient.' }; }, attachReceipt: async () => ({ status: 200 }) });

const proof = require(path.join(SRV, 'utils/paymentProof.js'));
const mongoose = srvRequire('mongoose');
const claims = new Set();
mongoose.models.PaymentAction.create = async ({ reference, action }) => { const k = reference + '|' + action; if (claims.has(k)) { const e = new Error('dup'); e.code = 11000; throw e; } claims.add(k); };

const paystackOk = (ref, status = 'success') => ({ data: { data: { status, amount: 7000000, currency: 'NGN', customer: { email: 'c@x.com', first_name: 'Secret' }, reference: ref, paid_at: '2026-12-10', authorization: { last4: '4081' } } } });
const squadOk = (ref) => ({ data: { data: { transaction_status: 'Success', transaction_amount: 6000, transaction_currency_id: 'USD', email: 'u@x.com' } } });

const express = srvRequire('express');
async function serve(mount, router, fn) {
  const app = express(); app.use(express.json()); app.use(mount, router);
  const s = app.listen(0); const base = `http://127.0.0.1:${s.address().port}`;
  try { await fn(base); } finally { s.close(); }
}
const post = (u, body, headers = {}) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

// ── verifyReference ──────────────────────────────────────────────────────────
test('paystack success is accepted with normalised amount', async () => {
  providers = { 'api.paystack.co': (u) => paystackOk('ref_ok_1') };
  const res = await proof.verifyReference('ref_ok_1');
  assert.equal(res.ok, true); assert.equal(res.payment.provider, 'paystack'); assert.equal(res.payment.amount, 70000);
});
test('falls back to squad when paystack does not know the reference', async () => {
  providers = { 'squad.test/transaction/verify': () => squadOk() };
  const res = await proof.verifyReference('SQ_ref_2');
  assert.equal(res.ok, true); assert.equal(res.payment.provider, 'squad'); assert.equal(res.payment.currency, 'USD');
});
test('unknown reference is rejected', async () => {
  providers = {};
  const res = await proof.verifyReference('nope_123');
  assert.equal(res.ok, false); assert.match(res.reason, /not found/);
});
test('failed / abandoned payment is rejected', async () => {
  providers = { 'api.paystack.co': () => paystackOk('ref_ab', 'abandoned') };
  const res = await proof.verifyReference('ref_abandoned');
  assert.equal(res.ok, false); assert.match(res.reason, /abandoned/);
});
test('malformed references are rejected without calling providers', async () => {
  let called = false; providers = { '': () => { called = true; } };
  for (const bad of [null, undefined, '', 'abc', { $ne: 1 }, '../../x', 'a'.repeat(101)]) {
    assert.equal((await proof.verifyReference(bad)).ok, false);
  }
  assert.equal(called, false);
});

// ── POST /booking ────────────────────────────────────────────────────────────
const mongoRoutes = require(path.join(SRV, 'routes/mongoRoutes.js'));
const body = (ref) => ({ firstName: 'A', lastName: 'B', email: 'a@b.com', appointmentDate: Date.now(), paymentReference: ref });

test('report mode: booking without payment is still allowed, but logged', async () => {
  delete process.env.PAYMENT_PROOF_MODE; providers = {}; saved = []; logs.length = 0;
  await serve('/api/v1/booking', mongoRoutes, async (b) => {
    const res = await post(`${b}/api/v1/booking/booking`, body(null));
    assert.equal(res.status, 200); assert.equal(saved.length, 1);
  });
  assert.ok(logs.some(([lvl, m]) => lvl === 'warn' && /would block/.test(m)));
});
test('enforce mode: booking without a valid payment is blocked', async () => {
  process.env.PAYMENT_PROOF_MODE = 'enforce'; providers = {}; saved = [];
  await serve('/api/v1/booking', mongoRoutes, async (b) => {
    const res = await post(`${b}/api/v1/booking/booking`, body('fake_ref_999'));
    assert.equal(res.status, 402); assert.equal(saved.length, 0);
  });
});
test('enforce mode: booking with a successful payment is saved', async () => {
  process.env.PAYMENT_PROOF_MODE = 'enforce'; providers = { 'api.paystack.co': () => paystackOk('ref_paid_7') }; saved = [];
  await serve('/api/v1/booking', mongoRoutes, async (b) => {
    const res = await post(`${b}/api/v1/booking/booking`, body('ref_paid_7'));
    assert.equal(res.status, 200); assert.equal(saved.length, 1);
  });
});
test('enforce mode: internal key allows offline booking with no reference', async () => {
  process.env.PAYMENT_PROOF_MODE = 'enforce'; providers = {}; saved = [];
  await serve('/api/v1/booking', mongoRoutes, async (b) => {
    const res = await post(`${b}/api/v1/booking/booking`, body(null), { 'x-internal-key': process.env.INTERNAL_API_KEY });
    assert.equal(res.status, 200); assert.equal(saved.length, 1);
    const wrong = await post(`${b}/api/v1/booking/booking`, body(null), { 'x-internal-key': 'k'.repeat(39) + 'z' });
    assert.equal(wrong.status, 402);
  });
});
test('duplicate success callbacks for one payment create only one booking', async () => {
  process.env.PAYMENT_PROOF_MODE = 'enforce'; providers = { 'api.paystack.co': () => paystackOk('ref_dup_1') }; saved = [];
  bookings.push({ paymentReference: 'ref_dup_1' });
  await serve('/api/v1/booking', mongoRoutes, async (b) => {
    const res = await post(`${b}/api/v1/booking/booking`, body('ref_dup_1'));
    assert.equal(res.status, 200); assert.equal((await res.json()).duplicate, true); assert.equal(saved.length, 0);
  });
});
test('provider outage does not block real clients', async () => {
  process.env.PAYMENT_PROOF_MODE = 'enforce'; saved = [];
  providers = { '': () => { const e = new Error('ECONNRESET'); throw e; } };
  await serve('/api/v1/booking', mongoRoutes, async (b) => {
    const res = await post(`${b}/api/v1/booking/booking`, body('ref_outage_1'));
    assert.equal(res.status, 200); assert.equal(saved.length, 1);
  });
});

// ── POST /payment/proof (internal) ───────────────────────────────────────────
const proofRoute = require(path.join(SRV, 'routes/paymentProofRoute.js'));
test('proof endpoint refuses callers without the internal key', async () => {
  await serve('/proof', proofRoute, async (b) => {
    assert.equal((await post(`${b}/proof`, { reference: 'ref_paid_7' })).status, 401);
  });
});
test('proof endpoint: each action is claimed only once per payment, no client data returned', async () => {
  providers = { 'api.paystack.co': () => paystackOk('ref_claim_1') };
  const h = { 'x-internal-key': process.env.INTERNAL_API_KEY };
  await serve('/proof', proofRoute, async (b) => {
    const first = await (await post(`${b}/proof`, { reference: 'ref_claim_1', action: 'email' }, h)).json();
    const second = await (await post(`${b}/proof`, { reference: 'ref_claim_1', action: 'email' }, h)).json();
    const sheet = await (await post(`${b}/proof`, { reference: 'ref_claim_1', action: 'sheet' }, h)).json();
    assert.equal(first.ok, true); assert.equal(first.firstUse, true);
    assert.equal(second.firstUse, false); assert.equal(sheet.firstUse, true);
    assert.equal(JSON.stringify(first).includes('c@x.com'), false);
    assert.equal((await post(`${b}/proof`, { reference: 'ref_claim_1', action: 'drop-db' }, h)).status, 400);
  });
});

// ── Login limiting ───────────────────────────────────────────────────────────
const bcrypt = srvRequire('bcryptjs');
const hash = bcrypt.hashSync('right-password', 4);
let findOneArgs = [];
stub('models/User.js', () => ({ findOne: async (q) => { findOneArgs.push(q); return q.email === 'admin@es.com' ? { id: 'u1', email: 'admin@es.com', passwordHash: hash } : null; } }));
stub('middleware/middleware.js', () => ({ userExtractor: (q, s, n) => n() }));
process.env.JWT_SECRET = 'test-secret';
const authRoutes = require(path.join(SRV, 'routes/authRoutes.js'))({});

test('login: correct password works', async () => {
  await serve('/auth', authRoutes, async (b) => {
    const res = await post(`${b}/auth/login`, { email: 'admin@es.com', password: 'right-password' }, { 'x-forwarded-for': '1.1.1.1' });
    assert.equal(res.status, 200); assert.ok((await res.json()).token);
  });
});
test('login: injection objects are refused before reaching the database', async () => {
  findOneArgs = [];
  await serve('/auth', authRoutes, async (b) => {
    const res = await post(`${b}/auth/login`, { email: { $ne: null }, password: { $ne: null } }, { 'x-forwarded-for': '2.2.2.2' });
    assert.equal(res.status, 400);
  });
  assert.equal(findOneArgs.length, 0);
});
test('login: 5 wrong passwords lock that email for 15 minutes, even with the right password', async () => {
  await serve('/auth', authRoutes, async (b) => {
    for (let i = 0; i < 5; i++) {
      const r1 = await post(`${b}/auth/login`, { email: 'admin@es.com', password: 'wrong' }, { 'x-forwarded-for': `3.3.3.${i}` });
      assert.equal(r1.status, 400);
    }
    const locked = await post(`${b}/auth/login`, { email: 'Admin@ES.com', password: 'right-password' }, { 'x-forwarded-for': '4.4.4.4' });
    assert.equal(locked.status, 429);
    const other = await post(`${b}/auth/login`, { email: 'someone@es.com', password: 'x' }, { 'x-forwarded-for': '5.5.5.5' });
    assert.equal(other.status, 400);
  });
});

// ── Public verifyPayment ─────────────────────────────────────────────────────
const notifications = [];
stub('utils/emailService.js', { sendPaymentStatusNotification: async (d, s) => notifications.push(s), sendCustomerFollowUpEmail: async () => {} });
const errorReports = [];
stub('middleware/errorReporting.js', { reportError: async (type, err, ctx) => { errorReports.push(ctx?.reference); } });
test('verifyPayment: no customer details returned; team notified once per payment', async () => {
  providers = { 'api.paystack.co': () => paystackOk('ref_pub_1') };
  const { verifyPayment } = require(path.join(SRV, 'controllers/paystack.js'));
  const call = async () => { let body, code; await verifyPayment({ params: { reference: 'ref_pub_1' } }, { status(c) { code = c; return this; }, json(b) { body = b; } }); await new Promise((r) => setTimeout(r, 20)); return { body, code }; };
  const a = await call(); const b = await call();
  assert.equal(a.code, 200); assert.equal(a.body.success, true); assert.equal(a.body.data.status, 'success');
  const txt = JSON.stringify(a.body);
  for (const leak of ['c@x.com', 'Secret', '4081']) assert.equal(txt.includes(leak), false, `leaked ${leak}`);
  assert.equal(notifications.length, 1);
});

test('verifyPayment: provider error is handled and reported, not a crash in the error handler', async () => {
  providers = { 'api.paystack.co': () => { const e = new Error('Paystack down'); e.response = { status: 503, data: 'down' }; throw e; } };
  const { verifyPayment } = require(path.join(SRV, 'controllers/paystack.js'));
  let code, body;
  await verifyPayment({ params: { reference: 'ref_err_1' } }, { status(c) { code = c; return this; }, json(b) { body = b; } });
  assert.equal(code, 500); assert.equal(body.success, false);
});

test('verifyPayment: malformed reference rejected without calling Paystack or emailing', async () => {
  let called = false; providers = { '': () => { called = true; } };
  const { verifyPayment } = require(path.join(SRV, 'controllers/paystack.js'));
  const before = errorReports.length;
  for (const bad of ['abc', '../../etc', 'a b c d e f', 'x'.repeat(101)]) {
    let code; await verifyPayment({ params: { reference: bad } }, { status(c) { code = c; return this; }, json() {} });
    assert.equal(code, 400);
  }
  assert.equal(called, false); assert.equal(errorReports.length, before);
});
test('verifyPayment: error emails capped — once per reference, at most 10 per hour', async () => {
  providers = {}; // every reference "not found"
  const { verifyPayment } = require(path.join(SRV, 'controllers/paystack.js'));
  const call = (ref) => verifyPayment({ params: { reference: ref } }, { status() { return this; }, json() {} });
  const start = errorReports.length;
  await call('ref_same_1'); await call('ref_same_1'); await call('ref_same_1');
  assert.equal(errorReports.length - start, 1, 'same reference reported once');
  for (let i = 0; i < 30; i++) await call(`ref_flood_${i}`);
  assert.ok(errorReports.length <= 10, `at most 10 emails per hour, got ${errorReports.length}`);
});
