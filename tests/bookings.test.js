// Booking management: offline bookings, stages, sessions, permissions.
// Uses the real Booking schema (validation, enums); storage is in memory and
// website notifications are captured instead of sent. Run: npm test
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Module = require('module');

const SRV = path.resolve(__dirname, '..');
const srvRequire = Module.createRequire(path.join(SRV, 'app.js'));
const r = (p) => require.resolve(path.join(SRV, p));
function stub(p, exports) { const m = new Module(r(p)); m.exports = exports; m.loaded = true; m.filename = r(p); require.cache[r(p)] = m; }

const express = srvRequire('express');
const mongoose = srvRequire('mongoose');
stub('utils/mongoConnect.js', {});

// Notifications: captured
const sent = [];
stub('utils/websiteNotify.js', { sendOfflineBookingNotifications: async (args) => { sent.push(args); return { receiptUrl: args.notifyClient ? 'https://empathy-space-assets.s3.us-east-1.amazonaws.com/r.pdf' : null, errors: [] }; } });
// Activity log: captured
const activity = [];
stub('middleware/access.js', {
  requirePermission: (p) => (req, res, next) => ((req.permissions || []).includes(p) ? next() : res.status(403).json({ error: `no ${p}` })),
  logActivity: (req, action, target, details) => activity.push({ action, target, details }),
});

// Real Booking model, in-memory storage
const Booking = require(path.join(SRV, 'models/mongoModels.js'));
const store = new Map();
Booking.prototype.save = async function () { const err = this.validateSync(); if (err) throw err; store.set(String(this._id), this); return this; };
Booking.findById = async (id) => store.get(String(id)) || null;
Booking.deleteOne = async ({ _id }) => { store.delete(String(_id)); };

const therapistConn = { model: () => ({ findOne: ({ prof_name }) => ({ select: () => ({ lean: () => Promise.resolve(prof_name === 'Tunde Ayanyemi' ? { email: 'tunde@example.com' } : null) }) }) }) };
const routes = require(path.join(SRV, 'routes/bookingAdminRoutes.js'))(therapistConn);
const { deriveStage, sessionsForPackage } = require(path.join(SRV, 'utils/bookingStages.js'));

const ALL = ['bookings.view', 'bookings.create', 'bookings.edit', 'bookings.delete'];
const app = express();
app.use(express.json());
app.use((req, res, next) => { req.permissions = (req.get('x-perms') || '').split(',').filter(Boolean); req.staff = { email: 'cm@example.com' }; next(); });
app.use('/admin', routes);
let base, server;
test.before(() => { server = app.listen(0); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());
const call = async (method, url, body, perms = ALL) => {
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', 'x-perms': perms.join(',') }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const offline = (extra = {}) => ({
  firstName: 'Amaka', lastName: 'Okafor', email: 'Amaka@Example.com', location: 'Nigeria', therapistName: 'Tunde Ayanyemi', meetingType: 'Virtual',
  payment: { method: 'bank_transfer', amount: 45000, currency: 'NGN', paidAt: '2026-11-03' }, ...extra,
});

// ── Stage rules ──────────────────────────────────────────────────────────────
test('stage rules: sessions move a booking along; cancelled stays cancelled', () => {
  assert.equal(deriveStage({ status: 'new', sessions: [] }), 'new');
  assert.equal(deriveStage({ status: 'matched', therapistName: 'X', sessions: [] }), 'matched');
  assert.equal(deriveStage({ status: 'matched', therapistName: 'X', sessions: [{ status: 'scheduled', scheduledAt: new Date() }] }), 'scheduled');
  assert.equal(deriveStage({ sessionsTotal: 6, sessions: [{ status: 'completed' }, { status: 'scheduled', scheduledAt: new Date() }] }), 'in_progress');
  assert.equal(deriveStage({ sessionsTotal: 1, sessions: [{ status: 'completed' }] }), 'completed');
  assert.equal(deriveStage({ status: 'cancelled', sessions: [{ status: 'completed' }] }), 'cancelled');
  assert.equal(deriveStage({ status: 'scheduled', therapistName: 'X', sessions: [{ status: 'no_show' }] }), 'matched', 'no-show with nothing else scheduled');
  assert.equal(sessionsForPackage('6-Week Sober Up Program'), 6);
  assert.equal(sessionsForPackage('12-Session Child & Adolescent'), 12);
  assert.equal(sessionsForPackage('Joint Couples Therapy'), 1);
});

// ── Offline bookings ─────────────────────────────────────────────────────────
let id;
test('offline booking: created as matched, with payment, no emails unless asked', async () => {
  sent.length = 0;
  const res = await call('POST', '/admin', offline({ addToSheet: false }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const b = res.body.booking; id = b._id;
  assert.equal(b.source, 'offline'); assert.equal(b.status, 'matched'); assert.equal(b.email, 'amaka@example.com');
  assert.equal(b.payment.amount, 45000); assert.equal(b.payment.method, 'bank_transfer');
  assert.equal(new Date(b.appointmentDate).toISOString().slice(0, 10), '2026-11-03', 'booking date = payment date');
  assert.equal(b.sessionsTotal, 1); assert.equal(sent.length, 0);
});
test('offline booking with emails: client + therapist notified, receipt attached', async () => {
  sent.length = 0;
  const res = await call('POST', '/admin', offline({ notifyClient: true, notifyTherapist: true, firstSession: { scheduledAt: '2026-12-15T10:00:00Z' } }));
  assert.equal(res.status, 201);
  assert.equal(sent.length, 1); assert.equal(sent[0].therapistEmail, 'tunde@example.com'); assert.equal(sent[0].notifyClient, true);
  assert.ok(res.body.booking.receiptUrl);
  assert.equal(res.body.booking.status, 'scheduled', 'a first session date makes it scheduled');
  assert.equal(res.body.booking.sessions[0].therapistName, 'Tunde Ayanyemi');
});
test('offline booking: unknown therapist email is reported as a warning, booking still saved', async () => {
  const res = await call('POST', '/admin', offline({ therapistName: 'Someone New', notifyTherapist: true, addToSheet: false }));
  assert.equal(res.status, 201); assert.match(res.body.warnings.join(' '), /email not found/);
});
test('offline booking: validation', async () => {
  assert.equal((await call('POST', '/admin', offline({ email: 'nope' }))).status, 400);
  assert.equal((await call('POST', '/admin', offline({ therapistName: '' }))).status, 400);
  assert.equal((await call('POST', '/admin', offline({ payment: { method: 'crypto', amount: 1 } }))).status, 400);
  assert.equal((await call('POST', '/admin', offline({ payment: { method: 'cash' } }))).status, 400, 'amount required');
  assert.equal((await call('POST', '/admin', offline({ payment: { method: 'cash', amount: -5 } }))).status, 400);
});
test('package booking gets the right number of sessions', async () => {
  const res = await call('POST', '/admin', offline({ packageName: '6-Week Sober Up Program', addToSheet: false }));
  assert.equal(res.body.booking.sessionsTotal, 6);
});

// ── Managing a booking ───────────────────────────────────────────────────────
test('sessions: add, complete, and the stage follows', async () => {
  let res = await call('POST', `/admin/${id}/sessions`, { scheduledAt: '2026-11-05T15:00:00Z' });
  assert.equal(res.status, 201); assert.equal(res.body.booking.status, 'scheduled');
  const sid = res.body.booking.sessions[0]._id;
  assert.equal(res.body.booking.sessions[0].number, 1);
  res = await call('PATCH', `/admin/${id}/sessions/${sid}`, { status: 'completed', therapistName: 'Dr. Obatomi Alalade', notes: 'Covered for Tunde' });
  assert.equal(res.status, 200); assert.equal(res.body.booking.status, 'completed');
  assert.equal(res.body.booking.sessions[0].therapistName, 'Dr. Obatomi Alalade', 'therapist who delivered it');
  assert.equal((await call('PATCH', `/admin/${id}/sessions/${sid}`, { status: 'done-ish' })).status, 400);
  assert.equal((await call('POST', `/admin/${id}/sessions`, {})).status, 400, 'session needs a date');
});
test('stage: set by hand; cancelling needs a typed reason; reopening clears it', async () => {
  assert.equal((await call('PATCH', `/admin/${id}`, { status: 'cancelled' })).status, 400);
  let res = await call('PATCH', `/admin/${id}`, { status: 'cancelled', cancelReason: 'Client moved abroad' });
  assert.equal(res.body.booking.status, 'cancelled'); assert.equal(res.body.booking.cancelReason, 'Client moved abroad');
  res = await call('PATCH', `/admin/${id}`, { status: 'matched' });
  assert.equal(res.body.booking.status, 'matched'); assert.equal(res.body.booking.cancelReason, undefined);
  assert.equal((await call('PATCH', `/admin/${id}`, { status: 'paid' })).status, 400, 'unknown stage');
});
test('offline payment and client details are editable; website bookings are locked', async () => {
  let res = await call('PATCH', `/admin/${id}`, { payment: { amount: 50000 }, phone: '+2348000000000', adminNotes: 'Prefers evenings' });
  assert.equal(res.status, 200); assert.equal(res.body.booking.payment.amount, 50000); assert.equal(res.body.booking.payment.method, 'bank_transfer', 'other payment fields kept');
  const web = new Booking({ firstName: 'Web', lastName: 'Client', email: 'w@example.com', paymentReference: '1796900000001' }); await web.save();
  assert.equal((await call('PATCH', `/admin/${web._id}`, { payment: { amount: 1 } })).status, 400);
  assert.equal((await call('PATCH', `/admin/${web._id}`, { email: 'x@y.com' })).status, 400);
  res = await call('PATCH', `/admin/${web._id}`, { matchedTherapist: 'Tunde Ayanyemi', status: 'matched', adminNotes: 'Called client' });
  assert.equal(res.status, 200, 'website bookings can still be matched and noted'); assert.equal(res.body.booking.status, 'matched');
});

// ── Permissions & safety ─────────────────────────────────────────────────────
test('permissions: view-only staff cannot add, edit or delete', async () => {
  const viewOnly = ['bookings.view'];
  assert.equal((await call('POST', '/admin', offline(), viewOnly)).status, 403);
  assert.equal((await call('PATCH', `/admin/${id}`, { adminNotes: 'x' }, viewOnly)).status, 403);
  assert.equal((await call('POST', `/admin/${id}/sessions`, { scheduledAt: '2026-12-01' }, viewOnly)).status, 403);
  assert.equal((await call('DELETE', `/admin/${id}`, null, ['bookings.view', 'bookings.edit'])).status, 403, 'delete needs its own permission');
});
test('bad ids and delete', async () => {
  assert.equal((await call('PATCH', '/admin/not-an-id', { adminNotes: 'x' })).status, 404);
  assert.equal((await call('PATCH', `/admin/${new mongoose.Types.ObjectId()}`, { adminNotes: 'x' })).status, 404);
  assert.equal((await call('DELETE', `/admin/${id}`)).status, 200);
  assert.equal((await call('PATCH', `/admin/${id}`, { adminNotes: 'x' })).status, 404);
});
test('every change is in the activity log, without full client names', () => {
  const actions = activity.map((a) => a.action);
  for (const a of ['booking.created', 'booking.updated', 'session.added', 'session.updated', 'booking.deleted']) assert.ok(actions.includes(a), a);
  assert.ok(activity.every((a) => !String(a.target).includes('Okafor')), 'surname abbreviated');
});
