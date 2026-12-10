// Offline-booking notifications: what is sent to the website. No network.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Module = require('module');
const SRV = path.resolve(__dirname, '..');
const axios = Module.createRequire(path.join(SRV, 'app.js'))('axios');
const posts = [];
axios.post = async (url, body, opts) => { posts.push({ url, body, key: opts.headers['x-internal-key'] }); return { data: url.endsWith('/api') ? { success: true, s3Url: 'https://x/r.pdf' } : { success: true } }; };
process.env.INTERNAL_API_KEY = 'k'.repeat(40);
const { sendOfflineBookingNotifications } = require(path.join(SRV, 'utils/websiteNotify.js'));
const booking = { firstName: 'Ada', lastName: 'Obi', email: 'ada@example.com', location: 'Nigeria', meetingType: 'Virtual', therapistName: 'Tunde Ayanyemi', packageName: '6-Week Sober Up Program', payment: { amount: 45000, currency: 'NGN', paidAt: '2026-11-03' } };

test('client + therapist + sheet: naira sent in kobo, internal key used, correct sheet tab', async () => {
  posts.length = 0;
  const r = await sendOfflineBookingNotifications({ booking, therapistEmail: 't@example.com', notifyClient: true, notifyTherapist: true });
  assert.equal(r.receiptUrl, 'https://x/r.pdf'); assert.deepEqual(r.errors, []);
  const email = posts.find((p) => p.url.endsWith('/api'));
  assert.equal(email.body.amount, 4500000); assert.equal(email.body.Change, false); assert.equal(email.body.therapistEmail, 't@example.com');
  assert.equal(email.key, 'k'.repeat(40));
  const sheet = posts.find((p) => p.url.endsWith('/spreadsheet/append'));
  assert.equal(sheet.body.sheetName, 'soberup'); assert.equal(sheet.body.data[6], 45000);
});
test('therapist only: client email suppressed; USD sent as whole dollars', async () => {
  posts.length = 0;
  await sendOfflineBookingNotifications({ booking: { ...booking, payment: { amount: 60, currency: 'USD' } }, therapistEmail: 't@example.com', notifyClient: false, notifyTherapist: true, addToSheet: false });
  assert.equal(posts.length, 1); assert.equal(posts[0].body.notifyClient, false); assert.equal(posts[0].body.amount, 60); assert.equal(posts[0].body.Change, true);
});
test('nothing selected except sheet: no email call', async () => {
  posts.length = 0;
  await sendOfflineBookingNotifications({ booking, notifyClient: false, notifyTherapist: false });
  assert.equal(posts.length, 1); assert.ok(posts[0].url.endsWith('/spreadsheet/append'));
});
