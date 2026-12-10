const express = require('express');
const router = express.Router();
const mongoController = require('../controllers/mongoController');
const Booking = require('../models/mongoModels');
const { allowWithPaymentProof } = require('../utils/paymentProof');

router.post('/booking', async (req, res) => {
  const allowedOrigins = [
    'https://www.myempathyspace.com',
    'https://myempathyspace.com',
    'https://test.myempathyspace.com',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:5174',
    'http://localhost:5173',
    'http://localhost:5174',
    'https://empathy-space-site-paulboye-py.vercel.app',
    'https://therapist-backend-update.vercel.app',
    'https://therapist-backend-update-paulboyepys-projects.vercel.app',
    'https://admin.myempathyspace.com',
    'https://main.dmotaszbywzfp.amplifyapp.com',
  ];

  const origin = req.headers.origin;
  if (allowedOrigins.includes(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
  }
  res.header('Access-Control-Allow-Credentials', 'true');

  try {
    const { firstName, lastName, email, meetingType, location, therapistName, appointmentDate, receiptUrl, paymentReference, packageName } = req.body;

    // Public endpoint (called from the checkout in the browser): require a
    // successful Paystack/Squad payment, or the internal server key.
    const gate = await allowWithPaymentProof(req, paymentReference, 'POST /booking');
    if (!gate.allowed) {
      return res.status(402).json({ success: false, status: 402, message: 'A successful payment is required to create a booking.' });
    }

    // The payment widget can report success more than once for one payment.
    // One payment = one booking: repeat calls return success without duplicating.
    if (typeof paymentReference === 'string' && paymentReference) {
      const existing = await Booking.findOne({ paymentReference }).select('_id').lean();
      if (existing) {
        return res.status(200).json({ success: true, status: 200, duplicate: true, message: 'Booking already recorded for this payment.' });
      }
    }

    const bookingDetails = {
      firstName,
      lastName,
      email,
      therapistName,
      meetingType,
      location,
      appointmentDate,
      receiptUrl,
      paymentReference,
      packageName,
    };
    const result = await mongoController.saveNewBooking(bookingDetails);
    res.status(result.status).json(result);
  } catch (error) {
    console.error('Error saving booking:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

router.patch('/booking/receipt', async (req, res) => {
  try {
    const { paymentReference, receiptUrl } = req.body;
    const result = await mongoController.attachReceipt({ paymentReference, receiptUrl });
    res.status(result.status).json(result);
  } catch (error) {
    console.error('Error attaching receipt to booking:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

router.get('/bookings', async (req, res) => {
  const allowedOrigins = [
    'https://www.myempathyspace.com',
    'https://myempathyspace.com',
    'https://test.myempathyspace.com',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:5174',
    'http://localhost:5173',
    'http://localhost:5174',
    'https://empathy-space-site-paulboye-py.vercel.app',
    'https://therapist-backend-update.vercel.app',
    'https://therapist-backend-update-paulboyepys-projects.vercel.app',
    'https://admin.myempathyspace.com',
    'https://main.dmotaszbywzfp.amplifyapp.com',
  ];

  const origin = req.headers.origin;
  if (allowedOrigins.includes(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
  }
  res.header('Access-Control-Allow-Credentials', 'true');

  try {
    const filters = {
      email: req.query.email,
      firstName: req.query.firstName,
      lastName: req.query.lastName,
      meetingType: req.query.meetingType,
      therapistName: req.query.therapistName,
      date: req.query.date,
    };
    const bookings = await mongoController.getBookings(filters);
    res.json(bookings);
  } catch (error) {
    console.error('Error fetching bookings:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ✅ Ensure this is uncommented
module.exports = router;
