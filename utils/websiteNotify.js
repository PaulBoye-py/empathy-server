// Send the standard booking emails (client receipt, therapist, team) and add
// the Google Sheets row for an offline booking, using the website's own
// routes — the same ones a website booking uses. Authenticated with the
// shared INTERNAL_API_KEY, so no payment reference is needed.
const axios = require('axios');

const SHEETS = {
  'Joint Couples Therapy': 'OlolufeBooking',
  'Individual Couples Therapy': 'OlolufeBooking',
  '6-Week Sober Up Program': 'soberup',
  '12-Week Sober Up Program': 'soberup',
};

const siteUrl = () => (process.env.SITE_URL || 'https://www.myempathyspace.com').replace(/\/+$/, '');
const headers = () => ({ 'Content-Type': 'application/json', 'x-internal-key': process.env.INTERNAL_API_KEY || '' });

/**
 * @returns {Promise<{ receiptUrl: string|null, errors: string[] }>}
 */
async function sendOfflineBookingNotifications({ booking, therapistEmail, notifyClient, notifyTherapist, addToSheet = true }) {
  const errors = [];
  let receiptUrl = null;
  if (!process.env.INTERNAL_API_KEY) return { receiptUrl, errors: ['INTERNAL_API_KEY not set on the server'] };

  const amount = booking.payment?.amount || 0;
  const currency = booking.payment?.currency || 'NGN';
  const therapist = booking.matchedTherapist || booking.therapistName || 'Unassigned';

  if (notifyClient || notifyTherapist) {
    try {
      const res = await axios.post(`${siteUrl()}/api`, {
        firstName: booking.firstName,
        lastName: booking.lastName,
        email: booking.email,
        SelectedTherapist: therapist,
        therapistEmail: notifyTherapist ? (therapistEmail || null) : null,
        location: booking.location,
        meetingType: booking.meetingType,
        // The email route expects NGN in kobo and other currencies in whole units
        amount: currency === 'NGN' ? Math.round(amount * 100) : amount,
        Change: currency !== 'NGN',
        discountCode: 0,
        discountName: '',
        patientComplaint: '',
        notifyClient: !!notifyClient,
      }, { headers: headers(), timeout: 60000 });
      if (res.data?.success) receiptUrl = res.data.s3Url || null;
      else errors.push(`Emails: ${res.data?.message || 'not sent'}`);
    } catch (err) {
      errors.push(`Emails: ${err.response?.data?.message || err.message}`);
    }
  }

  if (!addToSheet) return { receiptUrl, errors };
  try {
    const res = await axios.post(`${siteUrl()}/api/spreadsheet/append`, {
      sheetName: SHEETS[booking.packageName] || 'RegularBooking',
      data: [
        new Date(booking.payment?.paidAt || booking.appointmentDate || Date.now()).toLocaleString('en-US'),
        booking.firstName, booking.lastName, booking.email, booking.location,
        therapist, amount, booking.meetingType, 'Offline booking',
      ],
    }, { headers: headers(), timeout: 30000 });
    if (!res.data?.success) errors.push(`Sheets: ${res.data?.error || 'not added'}`);
  } catch (err) {
    errors.push(`Sheets: ${err.response?.data?.error || err.message}`);
  }

  return { receiptUrl, errors };
}

module.exports = { sendOfflineBookingNotifications };
