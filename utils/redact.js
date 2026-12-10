// Remove personal data and secrets from anything written to the logs.
// Being a therapy client is sensitive, and logs are kept and widely readable,
// so logs carry references and IDs — never names, emails or concerns.
const EMAIL_RE = /([A-Za-z0-9._%+-]{1,2})[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

const maskEmail = (v) => (typeof v === 'string' ? v.replace(EMAIL_RE, '$1***@$2') : v);
const initials = (v) => (typeof v === 'string' && v.trim()
  ? v.trim().split(/\s+/).map((w) => `${w[0].toUpperCase()}.`).join('')
  : v);

const DROP = /^(password|pass|passwordhash|token|accesstoken|refreshtoken|idtoken|authorization|cookie|secret|secretkey|apikey|api_key|internal_api_key|x-internal-key|mongodb_uri|uri)$/i;
const HIDE = /(complaint|concern|presenting|substance|dob|dateofbirth|birth|therapypreference|notes?$|description|reason_for)/i;
const NAME = /^(first_?name|last_?name|full_?name|fullname|customer_?(first|last)?_?name|client_?name|spouse_?name|child_?(full_?)?name|caregiver_?(full_?)?name|name)$/i;
const PHONE = /(phone|mobile|msisdn)/i;

function redact(value, depth = 0) {
  if (depth > 8) return '[…]';
  if (typeof value === 'string') return maskEmail(value);
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value instanceof Error) return { name: value.name, message: maskEmail(value.message), code: value.code };
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (DROP.test(k)) continue;
    if (HIDE.test(k)) out[k] = v ? '[hidden]' : v;
    else if (NAME.test(k)) out[k] = initials(v);
    else if (PHONE.test(k) && typeof v === 'string') out[k] = v.length > 4 ? `***${v.slice(-3)}` : '***';
    else out[k] = redact(v, depth + 1);
  }
  return out;
}

module.exports = { redact, maskEmail };
