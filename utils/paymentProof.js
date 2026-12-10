// Proof of payment for public endpoints.
//
// The website calls several endpoints straight from the client's browser
// (save booking, send booking emails, append to Google Sheets). A secret
// can't live in the browser, so instead each request must carry a payment
// reference that Paystack or Squad confirms as a successful payment.
//
// Server-to-server callers (the website's own API routes, e.g. the admin
// offline-booking route) authenticate with INTERNAL_API_KEY instead.
//
// PAYMENT_PROOF_MODE:
//   "report"  (default) — log what would be blocked, but allow it through
//   "enforce"           — block requests without a valid payment
const axios = require('axios');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { paymentLogger } = require('./logger');

const REFERENCE_PATTERN = /^[A-Za-z0-9_.-]{6,100}$/;
const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map(); // reference -> { at, payment }

const isEnforcing = () => process.env.PAYMENT_PROOF_MODE === 'enforce';

// ── Internal (server-to-server) key ─────────────────────────────────────────
function isInternalRequest(req) {
  const expected = process.env.INTERNAL_API_KEY;
  const given = req.get('x-internal-key');
  if (!expected || expected.length < 32 || typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requireInternal(req, res, next) {
  if (isInternalRequest(req)) return next();
  return res.status(401).json({ success: false, message: 'Unauthorised' });
}

// ── Provider lookups ────────────────────────────────────────────────────────
const notFound = (err) => [400, 404].includes(err.response?.status);

async function lookupPaystack(reference) {
  const key = process.env.ENVIRONMENT === 'production'
    ? process.env.SECRET_KEY
    : process.env.PAYSTACK_TEST_SECRET_KEY;
  if (!key) return null;
  try {
    const res = await axios.get(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      { headers: { Authorization: `Bearer ${key}` }, timeout: 10000 }
    );
    const d = res.data?.data;
    if (!d) return null;
    return {
      provider: 'paystack',
      reference,
      status: String(d.status || '').toLowerCase(),
      amount: Number(d.amount) / 100,
      currency: d.currency || null,
      email: d.customer?.email || null,
      paidAt: d.paid_at || null,
    };
  } catch (err) {
    if (notFound(err)) return null;
    throw err;
  }
}

async function lookupSquad(reference) {
  const key = process.env.SQUAD_SECRET_KEY;
  if (!key) return null;
  const base = (process.env.SQUAD_ENV_BASE_URL || 'https://api-d.squadco.com').replace(/\/+$/, '');
  try {
    const res = await axios.get(
      `${base}/transaction/verify/${encodeURIComponent(reference)}`,
      { headers: { Authorization: `Bearer ${key}` }, timeout: 10000 }
    );
    const d = res.data?.data;
    if (!d) return null;
    return {
      provider: 'squad',
      reference,
      status: String(d.transaction_status || '').toLowerCase(),
      amount: Number(d.transaction_amount) / 100,
      currency: d.transaction_currency_id || d.currency || null,
      email: d.email || null,
      paidAt: d.created_at || null,
    };
  } catch (err) {
    if (notFound(err)) return null;
    throw err;
  }
}

/**
 * Check a payment reference with Paystack, then Squad.
 * Returns { ok, reason, payment }. Never throws for a bad reference;
 * throws only if both providers are unreachable.
 */
async function verifyReference(reference) {
  if (typeof reference !== 'string' || !REFERENCE_PATTERN.test(reference)) {
    return { ok: false, reason: 'missing or malformed payment reference', payment: null };
  }

  const hit = cache.get(reference);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return { ok: true, reason: null, payment: hit.payment };
  }

  let payment = null;
  let lastError = null;
  for (const lookup of [lookupPaystack, lookupSquad]) {
    try {
      payment = await lookup(reference);
      if (payment) break;
    } catch (err) {
      lastError = err;
    }
  }

  if (!payment) {
    if (lastError) throw lastError;
    return { ok: false, reason: 'payment reference not found', payment: null };
  }
  if (payment.status !== 'success') {
    return { ok: false, reason: `payment status is "${payment.status}"`, payment };
  }

  cache.set(reference, { at: Date.now(), payment });
  return { ok: true, reason: null, payment };
}

// ── One-time actions per payment (e.g. send emails once) ───────────────────
const paymentActionSchema = new mongoose.Schema({
  reference: { type: String, required: true },
  action: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
});
paymentActionSchema.index({ reference: 1, action: 1 }, { unique: true });
const PaymentAction = mongoose.models.PaymentAction
  || mongoose.model('PaymentAction', paymentActionSchema);

/** Returns true the first time (reference, action) is claimed, false after. */
async function claimAction(reference, action) {
  try {
    await PaymentAction.create({ reference, action });
    return true;
  } catch (err) {
    if (err.code === 11000) return false;
    throw err;
  }
}

/**
 * Gate for a public endpoint. Resolves to true when the request may proceed.
 * In report mode it always proceeds, but logs what enforcement would block.
 */
async function allowWithPaymentProof(req, reference, endpoint) {
  if (isInternalRequest(req)) return { allowed: true, internal: true, payment: null };

  let result;
  try {
    result = await verifyReference(reference);
  } catch (err) {
    // Providers unreachable: don't block real clients because Paystack is down.
    paymentLogger.error('Payment proof lookup failed — allowing request', {
      endpoint, reference, error: err.message,
    });
    return { allowed: true, internal: false, payment: null };
  }

  if (result.ok) return { allowed: true, internal: false, payment: result.payment };

  paymentLogger.warn(`Payment proof ${isEnforcing() ? 'BLOCKED' : 'would block (report mode)'}`, {
    endpoint, reference: typeof reference === 'string' ? reference.slice(0, 100) : null, reason: result.reason,
  });
  return { allowed: !isEnforcing(), internal: false, payment: result.payment, reason: result.reason };
}

module.exports = {
  REFERENCE_PATTERN,
  isEnforcing,
  isInternalRequest,
  requireInternal,
  verifyReference,
  claimAction,
  allowWithPaymentProof,
};
