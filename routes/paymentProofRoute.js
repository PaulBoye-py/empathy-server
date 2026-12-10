// Internal-only: lets the website's server-side API routes check that a
// payment reference is a real, successful payment before sending booking
// emails or writing to Google Sheets, and that each action happens once.
const express = require('express');
const router = express.Router();
const { requireInternal, verifyReference, claimAction, isEnforcing } = require('../utils/paymentProof');
const { paymentLogger } = require('../utils/logger');

const ACTIONS = new Set(['email', 'package-email', 'sheet']);

router.post('/', requireInternal, async (req, res) => {
  const { reference, action } = req.body || {};
  if (action !== undefined && !ACTIONS.has(action)) {
    return res.status(400).json({ success: false, message: 'Unknown action' });
  }

  let result;
  try {
    result = await verifyReference(reference);
  } catch (err) {
    paymentLogger.error('Payment proof lookup failed', { error: err.message });
    return res.status(503).json({ success: false, ok: false, unavailable: true, message: 'Payment provider unreachable' });
  }

  let firstUse = null;
  if (result.ok && action) {
    firstUse = await claimAction(reference, action);
  }

  return res.json({
    success: true,
    ok: result.ok,
    reason: result.reason,
    firstUse,
    enforce: isEnforcing(),
    payment: result.payment && {
      provider: result.payment.provider,
      status: result.payment.status,
      amount: result.payment.amount,
      currency: result.payment.currency,
    },
  });
});

module.exports = router;
