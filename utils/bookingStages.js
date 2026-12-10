// Booking stages and how sessions move a booking along.
//
//   new → matched → scheduled → in_progress → completed      (cancelled at any point)
//
// Staff can always set the stage by hand; after a session change the stage is
// recalculated so it follows what actually happened.
const STAGES = ['new', 'matched', 'scheduled', 'in_progress', 'completed', 'cancelled'];
const SESSION_STATUSES = ['scheduled', 'completed', 'no_show', 'cancelled', 'rescheduled'];
const PAYMENT_METHODS = ['paystack', 'squad', 'bank_transfer', 'cash', 'pos', 'other'];
const CURRENCIES = ['NGN', 'USD', 'GBP'];

/** Stage implied by the booking's sessions (cancelled bookings stay cancelled). */
function deriveStage(booking) {
  const current = booking.status || 'new';
  if (current === 'cancelled') return 'cancelled';
  const sessions = booking.sessions || [];
  const total = Math.max(1, booking.sessionsTotal || 1);
  const completed = sessions.filter((s) => s.status === 'completed').length;
  if (completed >= total) return 'completed';
  if (completed > 0) return 'in_progress';
  if (sessions.some((s) => s.status === 'scheduled' && s.scheduledAt)) return 'scheduled';
  // No live sessions: matched if a therapist has been confirmed, otherwise new
  if (booking.matchedTherapist || current === 'matched' || ['scheduled', 'in_progress', 'completed'].includes(current)) {
    return booking.matchedTherapist || booking.therapistName ? 'matched' : 'new';
  }
  return 'new';
}

/** Package size from its name (6- or 12-session packages), otherwise 1. */
function sessionsForPackage(packageName) {
  const m = /(\d+)\s*-?\s*(week|session)/i.exec(packageName || '');
  return m ? Math.min(Math.max(parseInt(m[1], 10), 1), 24) : 1;
}

module.exports = { STAGES, SESSION_STATUSES, PAYMENT_METHODS, CURRENCIES, deriveStage, sessionsForPackage };
