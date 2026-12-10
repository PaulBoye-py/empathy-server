// Booking management for the admin dashboard: offline bookings, stages,
// sessions, payment details and notes. Mounted at /api/v1/booking/admin
// behind userExtractor (see app.js); each route checks its own permission.
const express = require('express');
const mongoose = require('mongoose');
const Booking = require('../models/mongoModels');
const createTherapistModel = require('../models/therapist');
const { requirePermission, logActivity } = require('../middleware/access');
const { STAGES, SESSION_STATUSES, PAYMENT_METHODS, CURRENCIES, deriveStage, sessionsForPackage } = require('../utils/bookingStages');
const { sendOfflineBookingNotifications } = require('../utils/websiteNotify');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);
const date = (v) => { if (v === null || v === '') return null; const d = new Date(v); return isNaN(d.getTime()) ? undefined : d; };
const actor = (req) => req.staff?.email || req.user?.email || 'unknown';
const clientLabel = (b) => `${b.firstName || ''} ${(b.lastName || '').slice(0, 1)}`.trim() + (b.lastName ? '.' : '');

function parsePayment(p) {
  if (p === undefined) return { ok: true, value: undefined };
  if (!p || typeof p !== 'object') return { ok: false, error: 'Invalid payment details.' };
  const method = str(p.method, 30);
  const currency = str(p.currency, 3) || 'NGN';
  const amount = p.amount === '' || p.amount === undefined ? undefined : Number(p.amount);
  const paidAt = p.paidAt === undefined ? undefined : date(p.paidAt);
  if (method && !PAYMENT_METHODS.includes(method)) return { ok: false, error: 'Unknown payment method.' };
  if (!CURRENCIES.includes(currency)) return { ok: false, error: 'Unknown currency.' };
  if (amount !== undefined && (!Number.isFinite(amount) || amount < 0)) return { ok: false, error: 'Amount must be a positive number.' };
  if (paidAt === undefined && p.paidAt !== undefined) return { ok: false, error: 'Invalid payment date.' };
  return { ok: true, value: { method, amount, currency, paidAt } };
}

function parseSession(body, { partial = false } = {}) {
  const out = {};
  if (body.scheduledAt !== undefined) { const d = date(body.scheduledAt); if (d === undefined) return { error: 'Invalid session date.' }; out.scheduledAt = d; }
  if (body.therapistName !== undefined) out.therapistName = str(body.therapistName, 120);
  if (body.mode !== undefined) { if (!['Virtual', 'Physical'].includes(body.mode)) return { error: 'Session type must be Virtual or Physical.' }; out.mode = body.mode; }
  if (body.status !== undefined) { if (!SESSION_STATUSES.includes(body.status)) return { error: 'Unknown session status.' }; out.status = body.status; }
  if (body.notes !== undefined) out.notes = str(body.notes, 2000);
  if (!partial && !out.scheduledAt && out.status !== 'cancelled') return { error: 'Choose the session date and time.' };
  return { value: out };
}

module.exports = (therapistConnection) => {
  const router = express.Router();
  const Therapist = createTherapistModel(therapistConnection);

  const load = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) { res.status(404).json({ error: 'Booking not found.' }); return null; }
    const booking = await Booking.findById(req.params.id);
    if (!booking) res.status(404).json({ error: 'Booking not found.' });
    return booking;
  };
  const restage = (booking) => {
    const next = deriveStage(booking);
    if (next !== booking.status) { booking.status = next; booking.stageChangedAt = new Date(); }
  };

  // ── Add an offline booking ──────────────────────────────────────────────
  router.post('/', requirePermission('bookings.create'), async (req, res) => {
    const b = req.body || {};
    const firstName = str(b.firstName, 80), lastName = str(b.lastName, 80), email = (str(b.email, 200) || '').toLowerCase();
    const therapistName = str(b.therapistName, 120), location = str(b.location, 80);
    const meetingType = b.meetingType === 'Physical' ? 'Physical' : 'Virtual';
    if (!firstName || !lastName || !EMAIL.test(email) || !therapistName || !location) {
      return res.status(400).json({ error: 'Client name, a valid email, location and therapist are required.' });
    }
    const payment = parsePayment(b.payment || {});
    if (!payment.ok) return res.status(400).json({ error: payment.error });
    if (!payment.value.amount && payment.value.amount !== 0) return res.status(400).json({ error: 'Enter the amount paid.' });

    let firstSession = null;
    if (b.firstSession && (b.firstSession.scheduledAt || b.firstSession.status)) {
      const parsed = parseSession({ therapistName, mode: meetingType, ...b.firstSession });
      if (parsed.error) return res.status(400).json({ error: parsed.error });
      firstSession = { number: 1, therapistName, mode: meetingType, status: 'scheduled', ...parsed.value, updatedBy: actor(req) };
    }

    const packageName = str(b.packageName, 120) || '';
    const booking = new Booking({
      firstName, lastName, email, location, meetingType, therapistName, packageName,
      phone: str(b.phone, 40),
      appointmentDate: payment.value.paidAt || new Date(),
      source: 'offline',
      status: 'matched',
      sessionsTotal: Math.min(Math.max(parseInt(b.sessionsTotal, 10) || sessionsForPackage(packageName), 1), 24),
      sessions: firstSession ? [firstSession] : [],
      payment: { ...payment.value, method: payment.value.method || 'bank_transfer', paidAt: payment.value.paidAt || new Date() },
      paymentReference: str(b.paymentReference, 100) || undefined,
      adminNotes: str(b.adminNotes, 4000),
      createdBy: actor(req),
      updatedBy: actor(req),
      stageChangedAt: new Date(),
    });
    restage(booking);
    await booking.save();

    // Emails, receipt and Sheets row — same as a website booking
    let notify = { receiptUrl: null, errors: [] };
    const notifyClient = b.notifyClient === true, notifyTherapist = b.notifyTherapist === true, addToSheet = b.addToSheet !== false;
    if (notifyClient || notifyTherapist || addToSheet) {
      let therapistEmail = null;
      if (notifyTherapist) {
        const t = await Therapist.findOne({ prof_name: therapistName }).select('email').lean().catch(() => null);
        therapistEmail = t?.email || null;
        if (!therapistEmail) notify.errors.push('Therapist email not found, so the therapist wasn’t notified.');
      }
      const sent = await sendOfflineBookingNotifications({ booking, therapistEmail, notifyClient, notifyTherapist, addToSheet });
      notify = { receiptUrl: sent.receiptUrl, errors: [...notify.errors, ...sent.errors] };
      if (sent.receiptUrl) { booking.receiptUrl = sent.receiptUrl; await booking.save(); }
    }

    logActivity(req, 'booking.created', clientLabel(booking), { source: 'offline', notifyClient, notifyTherapist, addToSheet });
    res.status(201).json({ booking, warnings: notify.errors });
  });

  // ── Update stage, therapist, client details, payment, notes ────────────
  router.patch('/:id', requirePermission('bookings.edit'), async (req, res) => {
    const booking = await load(req, res);
    if (!booking) return;
    const b = req.body || {};
    const changes = [];

    if (b.status !== undefined) {
      if (!STAGES.includes(b.status)) return res.status(400).json({ error: 'Unknown stage.' });
      if (b.status === 'cancelled') {
        const reason = str(b.cancelReason, 500);
        if (!reason) return res.status(400).json({ error: 'Enter a reason for cancelling.' });
        booking.cancelReason = reason;
      } else if (booking.status === 'cancelled') {
        booking.cancelReason = undefined;
      }
      if (b.status !== (booking.status || 'new')) { booking.status = b.status; booking.stageChangedAt = new Date(); changes.push(`stage → ${b.status}`); }
    }
    if (b.matchedTherapist !== undefined) { booking.matchedTherapist = str(b.matchedTherapist, 120) || undefined; changes.push('therapist'); }
    if (b.adminNotes !== undefined) { booking.adminNotes = str(b.adminNotes, 4000); changes.push('notes'); }
    if (b.sessionsTotal !== undefined) {
      const n = parseInt(b.sessionsTotal, 10);
      if (!(n >= 1 && n <= 24)) return res.status(400).json({ error: 'Number of sessions must be between 1 and 24.' });
      booking.sessionsTotal = n; changes.push('number of sessions');
    }
    // Client and payment details: editable for offline bookings only
    // (website bookings come from the checkout and Paystack/Squad).
    const offline = booking.source === 'offline';
    for (const f of ['firstName', 'lastName', 'phone', 'location']) {
      if (b[f] !== undefined) {
        if (!offline) return res.status(400).json({ error: 'Client details of website bookings can’t be edited.' });
        booking[f] = str(b[f], 120); changes.push(f);
      }
    }
    if (b.email !== undefined) {
      if (!offline) return res.status(400).json({ error: 'Client details of website bookings can’t be edited.' });
      const e = (str(b.email, 200) || '').toLowerCase();
      if (!EMAIL.test(e)) return res.status(400).json({ error: 'Enter a valid email.' });
      booking.email = e; changes.push('email');
    }
    if (b.payment !== undefined) {
      if (!offline) return res.status(400).json({ error: 'Payments for website bookings come from Paystack or Squad and can’t be edited.' });
      const p = parsePayment(b.payment);
      if (!p.ok) return res.status(400).json({ error: p.error });
      const cur = booking.payment?.toObject ? booking.payment.toObject() : (booking.payment || {});
      booking.payment = { ...cur, ...Object.fromEntries(Object.entries(p.value).filter(([, v]) => v !== undefined)) };
      changes.push('payment');
    }
    if (b.status === undefined && changes.length) restage(booking);
    booking.updatedBy = actor(req);
    await booking.save();
    logActivity(req, 'booking.updated', clientLabel(booking), { changes });
    res.json({ booking });
  });

  // ── Sessions ────────────────────────────────────────────────────────────
  router.post('/:id/sessions', requirePermission('bookings.edit'), async (req, res) => {
    const booking = await load(req, res);
    if (!booking) return;
    const parsed = parseSession(req.body || {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const sessions = booking.sessions || [];
    const number = sessions.reduce((m, s) => Math.max(m, s.number || 0), 0) + 1;
    booking.sessions = [...sessions, {
      number,
      therapistName: booking.matchedTherapist || booking.therapistName,
      mode: booking.meetingType === 'Physical' ? 'Physical' : 'Virtual',
      status: 'scheduled',
      ...parsed.value,
      updatedBy: actor(req),
    }];
    if (!booking.sessionsTotal || booking.sessionsTotal < booking.sessions.length) booking.sessionsTotal = Math.max(booking.sessionsTotal || 1, booking.sessions.length);
    if (booking.status === 'cancelled' && req.body?.reopen) booking.status = 'matched';
    restage(booking);
    booking.updatedBy = actor(req);
    await booking.save();
    logActivity(req, 'session.added', clientLabel(booking), { number });
    res.status(201).json({ booking });
  });

  router.patch('/:id/sessions/:sessionId', requirePermission('bookings.edit'), async (req, res) => {
    const booking = await load(req, res);
    if (!booking) return;
    const session = (booking.sessions || []).find((s) => String(s._id) === req.params.sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found.' });
    const parsed = parseSession(req.body || {}, { partial: true });
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    Object.assign(session, parsed.value, { updatedBy: actor(req) });
    restage(booking);
    booking.updatedBy = actor(req);
    await booking.save();
    logActivity(req, 'session.updated', clientLabel(booking), { number: session.number, changes: Object.keys(parsed.value) });
    res.json({ booking });
  });

  router.delete('/:id/sessions/:sessionId', requirePermission('bookings.edit'), async (req, res) => {
    const booking = await load(req, res);
    if (!booking) return;
    const before = (booking.sessions || []).length;
    booking.sessions = (booking.sessions || []).filter((s) => String(s._id) !== req.params.sessionId);
    if (booking.sessions.length === before) return res.status(404).json({ error: 'Session not found.' });
    restage(booking);
    booking.updatedBy = actor(req);
    await booking.save();
    logActivity(req, 'session.removed', clientLabel(booking));
    res.json({ booking });
  });

  // ── Delete a booking ────────────────────────────────────────────────────
  router.delete('/:id', requirePermission('bookings.delete'), async (req, res) => {
    const booking = await load(req, res);
    if (!booking) return;
    await Booking.deleteOne({ _id: booking._id });
    logActivity(req, 'booking.deleted', clientLabel(booking), { source: booking.source || 'website' });
    res.json({ ok: true });
  });

  return router;
};
