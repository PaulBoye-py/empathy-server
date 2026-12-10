// Logs must not contain client names, emails, concerns or secrets.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Module = require('module');
const SRV = path.resolve(__dirname, '..');
const winston = Module.createRequire(path.join(SRV, 'app.js'))('winston');
const { Writable } = require('stream');
const { redact, maskEmail } = require(path.join(SRV, 'utils/redact.js'));

test('masks emails anywhere in text', () => {
  assert.equal(maskEmail('amaka.okafor@gmail.com'), 'am***@gmail.com');
  assert.equal(maskEmail('Follow-up to ngozi@example.com failed'), 'Follow-up to ng***@example.com failed');
});

test('redacts names, emails, phones, concerns and secrets in nested data', () => {
  const out = redact({
    reference: '1796924267615', amount: 60000,
    customer: { first_name: 'Amaka', last_name: 'Okafor', email: 'amaka.okafor@gmail.com', phone: '+2348012345678' },
    metadata: { customer_first_name: 'Amaka', therapist_name: 'Dr. Kafayah Ogunsola', patientComplaint: 'panic attacks', DateOfBirth: '1990-01-01' },
    headers: { authorization: 'Bearer abc.def.ghi' }, token: 'eyJ...', password: 'x',
  });
  const s = JSON.stringify(out);
  for (const leak of ['Amaka', 'Okafor', 'amaka.okafor', '012345', 'panic', '1990-01-01', 'Bearer', 'eyJ']) assert.ok(!s.includes(leak), `leaked ${leak}: ${s}`);
  assert.equal(out.reference, '1796924267615', 'references kept for tracing');
  assert.equal(out.customer.first_name, 'A.');
  assert.equal(out.customer.email, 'am***@gmail.com');
  assert.equal(out.metadata.therapist_name, 'Dr. Kafayah Ogunsola', 'staff names kept');
  assert.equal(out.customer.phone, '***678');
});

test('the real logger writes redacted entries', async () => {
  const { paymentLogger, logger } = require(path.join(SRV, 'utils/logger.js'));
  let written = '';
  const sink = new winston.transports.Stream({ stream: new Writable({ write(c, e, cb) { written += c; cb(); } }) });
  logger.add(sink);
  paymentLogger.info('Prepared Squad session data for chidi.eze@example.com', { customerEmail: 'chidi.eze@example.com', customerFirstName: 'Chidi', fullName: 'Chidi Eze', concern: 'grief', transactionRef: 'SQ123' });
  await new Promise((r) => setTimeout(r, 50));
  logger.remove(sink);
  for (const leak of ['chidi.eze@', 'Chidi', 'grief']) assert.ok(!written.includes(leak), `leaked ${leak}: ${written}`);
  assert.ok(written.includes('SQ123') && written.includes('ch***@example.com'));
});
