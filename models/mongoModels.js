const mongoose = require('mongoose');
const db = require('../utils/mongoConnect');

// A session within a booking (packages have several). Added Dec 2026.
const sessionSchema = new mongoose.Schema({
  number: Number,
  scheduledAt: Date,
  therapistName: String, // who delivered / will deliver it
  mode: { type: String, enum: ['Virtual', 'Physical'] },
  status: { type: String, enum: ['scheduled', 'completed', 'no_show', 'cancelled', 'rescheduled'], default: 'scheduled' },
  notes: String,
  updatedBy: String,
}, { timestamps: true });

// Define the schema for bookings.
// The original fields are unchanged. Everything from `source` down was added
// in Dec 2026 for booking management and is optional: existing bookings
// simply don't have these fields and are treated as website bookings at the
// 'new' stage with no sessions.
const bookingSchema = new mongoose.Schema({
  firstName: String,
  lastName: String,
  email: String,
  meetingType: String,
  location: String,
  appointmentDate: { type: Date, default: Date.now }, // when the booking was made
  therapistName: String,                              // therapist chosen at booking
  receiptUrl: String,
  paymentReference: String,
  packageName: String,

  source: { type: String, enum: ['website', 'offline'] },
  status: { type: String, enum: ['new', 'matched', 'scheduled', 'in_progress', 'completed', 'cancelled'] },
  cancelReason: String,
  matchedTherapist: String,     // therapist confirmed by the client manager, if different
  phone: String,
  sessionsTotal: Number,        // 1 for a single session, 6/12 for packages
  sessions: { type: [sessionSchema], default: undefined },
  payment: {
    method: { type: String },   // paystack | squad | bank_transfer | cash | pos | other
    amount: Number,             // in whole units of `currency`
    currency: String,           // NGN | USD | GBP
    paidAt: Date,
  },
  adminNotes: String,
  createdBy: String,
  updatedBy: String,
  stageChangedAt: Date,
});

// Create a Mongoose model
const Booking = mongoose.model('Booking', bookingSchema);

module.exports = Booking;
