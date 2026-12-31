// Website-wide booking switches, stored in AppSettings.
//
//   all           -> bookings_enabled                 (off = nobody can book online)
//   nigerian      -> nigerian_bookings_enabled        (off = clients in Nigeria can't book)
//   international -> international_bookings_enabled   (off = clients outside Nigeria can't book)
//
// A switch that has never been set counts as ON, so a missing record never
// blocks bookings by accident. Only the boolean `false` turns a switch off.

const BOOKING_SWITCHES = {
  all: {
    key: 'bookings_enabled',
    description: 'When false, no one can book a session on the website (local or international).',
  },
  nigerian: {
    key: 'nigerian_bookings_enabled',
    description: 'When false, clients in Nigeria cannot book any therapist on the website.',
  },
  international: {
    key: 'international_bookings_enabled',
    description: 'When false, clients outside Nigeria cannot book any therapist on the website.',
  },
};

const SWITCH_KEYS = Object.values(BOOKING_SWITCHES).map((s) => s.key);

const isOn = (value) => value !== false;

/** Settings map ({ key: value }) -> { all, nigerian, international } booleans. */
function switchesFromSettings(map = {}) {
  return {
    all: isOn(map[BOOKING_SWITCHES.all.key]),
    nigerian: isOn(map[BOOKING_SWITCHES.nigerian.key]),
    international: isOn(map[BOOKING_SWITCHES.international.key]),
  };
}

/** Whether a client can book right now, given the switches and where they are. */
function bookingAllowed(switches, { isNigerian }) {
  if (!switches.all) return { allowed: false, reason: 'all' };
  if (isNigerian && !switches.nigerian) return { allowed: false, reason: 'nigerian' };
  if (!isNigerian && !switches.international) return { allowed: false, reason: 'international' };
  return { allowed: true, reason: null };
}

module.exports = { BOOKING_SWITCHES, SWITCH_KEYS, switchesFromSettings, bookingAllowed };
