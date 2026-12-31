const express = require('express');
const createAppSettings = require('../models/appSettings');
const middleware = require('../middleware/middleware');
const { BOOKING_SWITCHES, SWITCH_KEYS, switchesFromSettings } = require('../utils/bookingSwitches');

// Settings the generic PUT /settings/:key may change. All are on/off switches.
const EDITABLE_KEYS = new Set(SWITCH_KEYS);

module.exports = (therapistConnection, usersConnection) => {
  const router = express.Router();
  const AppSettings = createAppSettings(therapistConnection);
  const { userExtractor } = middleware(usersConnection);

  const readMap = async () => {
    const settings = await AppSettings.find({});
    const map = {};
    settings.forEach((s) => { map[s.key] = s.value; });
    return map;
  };

  const actorOf = (req) => req.staff?.email || req.user?.username || req.user?.email || 'admin';

  const saveSwitch = (key, value, req, description) => AppSettings.findOneAndUpdate(
    { key },
    { value, updatedBy: actorOf(req), ...(description !== undefined && { description }) },
    { new: true, upsert: true, runValidators: true }
  );

  // GET /api/v1/config/settings — public, no auth required
  // The website reads this to know which bookings are open. Booking switches
  // that were never set are reported as on (true).
  router.get('/settings', async (req, res) => {
    try {
      const map = await readMap();
      const switches = switchesFromSettings(map);
      for (const [name, { key }] of Object.entries(BOOKING_SWITCHES)) map[key] = switches[name];
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, settings: map });
    } catch (error) {
      console.error('Error fetching app settings:', error.message);
      res.status(500).json({ success: false, message: 'Failed to fetch settings' });
    }
  });

  // GET /api/v1/config/bookings — public, no auth required
  // { all, nigerian, international } plus what each kind of client can do now.
  router.get('/bookings', async (req, res) => {
    try {
      const switches = switchesFromSettings(await readMap());
      res.set('Cache-Control', 'no-store');
      res.json({
        success: true,
        bookings: {
          ...switches,
          nigerianClientsCanBook: switches.all && switches.nigerian,
          internationalClientsCanBook: switches.all && switches.international,
        },
      });
    } catch (error) {
      console.error('Error fetching booking switches:', error.message);
      res.status(500).json({ success: false, message: 'Failed to fetch booking settings' });
    }
  });

  // PUT /api/v1/config/bookings/:scope  body { enabled: boolean }
  // scope = all | international | nigerian. Needs settings.edit (guard in app.js).
  router.put('/bookings/:scope', userExtractor, async (req, res) => {
    const sw = Object.prototype.hasOwnProperty.call(BOOKING_SWITCHES, req.params.scope)
      ? BOOKING_SWITCHES[req.params.scope] : null;
    if (!sw) {
      return res.status(404).json({ success: false, message: `Unknown booking switch. Use one of: ${Object.keys(BOOKING_SWITCHES).join(', ')}.` });
    }
    const { enabled } = req.body || {};
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ success: false, message: '`enabled` must be true or false.' });
    }
    try {
      await saveSwitch(sw.key, enabled, req, sw.description);
      const switches = switchesFromSettings(await readMap());
      res.json({ success: true, scope: req.params.scope, enabled, bookings: switches });
    } catch (error) {
      console.error('Error updating booking switch:', error.message);
      res.status(500).json({ success: false, message: 'Failed to update booking setting' });
    }
  });

  // PUT /api/v1/config/settings/:key — auth required (settings.edit, guard in app.js)
  // Only known on/off settings can be changed, and only to true or false.
  router.put('/settings/:key', userExtractor, async (req, res) => {
    try {
      const { key } = req.params;
      const { value, description } = req.body || {};

      if (!EDITABLE_KEYS.has(key)) {
        return res.status(404).json({ success: false, message: 'Unknown setting' });
      }
      if (typeof value !== 'boolean') {
        return res.status(400).json({ success: false, message: 'value must be true or false' });
      }
      if (description !== undefined && typeof description !== 'string') {
        return res.status(400).json({ success: false, message: 'description must be text' });
      }

      const setting = await saveSwitch(key, value, req, description);
      res.json({ success: true, setting });
    } catch (error) {
      console.error('Error updating app setting:', error.message);
      res.status(500).json({ success: false, message: 'Failed to update setting' });
    }
  });

  return router;
};
