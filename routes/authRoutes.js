const bcrypt = require('bcryptjs');
const express = require('express');
const createUserModel = require('../models/User');
const middleware = require('../middleware/middleware')
const jwt = require('jsonwebtoken');
require('dotenv').config();

// ── Login attempt limiting ───────────────────────────────────────────────────
// In-memory, per server instance: max 5 failed attempts per email and 20 per
// IP address in a 15-minute window. Successful login clears the email counter.
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS_PER_EMAIL = 5;
const MAX_FAILS_PER_IP = 20;
const loginFailures = new Map(); // key -> { count, first }

const clientIp = (req) =>
  String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || 'unknown';

function failureCount(key) {
  const entry = loginFailures.get(key);
  if (!entry) return 0;
  if (Date.now() - entry.first > LOGIN_WINDOW_MS) { loginFailures.delete(key); return 0; }
  return entry.count;
}
function recordFailure(key) {
  const count = failureCount(key);
  loginFailures.set(key, { count: count + 1, first: count ? loginFailures.get(key).first : Date.now() });
}
setInterval(() => {
  for (const [key, entry] of loginFailures) if (Date.now() - entry.first > LOGIN_WINDOW_MS) loginFailures.delete(key);
}, LOGIN_WINDOW_MS).unref();

module.exports = (connection) => {
  const router = express.Router();
  const User = createUserModel(connection);
  const { userExtractor } = middleware(connection);

  // Register a new user
  router.post('/register', async (req, res) => {
    try {
      const { firstName, lastName, phoneNumber, position, username, password, email, role, title } = req.body;

      // Check for existing user by email or username
      const existingUserByEmail = await User.findOne({ email });
      if (existingUserByEmail) {
        return res.status(400).json({ msg: 'Email already in use' });
      }

      const existingUserByUsername = await User.findOne({ username });
      if (existingUserByUsername) {
        return res.status(400).json({ msg: 'Username already in use' });
      }

      const saltRounds = 10;
      const passwordHash = await bcrypt.hash(password, saltRounds);

      const user = new User({
        username,
        firstName,
        lastName,
        phoneNumber,
        position,
        passwordHash,
        email,
        role,
        title
      });

      const savedUser = await user.save();
      const token = jwt.sign({ id: savedUser.id, role: savedUser.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
      res.status(201).json
      ({ token, user: 
        { id: savedUser.id, 
        email: savedUser.email, 
        username: savedUser.username, 
        role: savedUser.role, 
        firstName: savedUser.firstName, 
        lastName: savedUser.lastName, 
        phoneNumber: savedUser.phoneNumber,
        title: savedUser.title, 
        position: savedUser.position } });
      // res.status(201).json(savedUser);
      console.log('New user created successfully!')
    } catch (error) {
      console.log(`error adding a new user: ${error}`);
      res.status(500).json({ msg: 'Server error when creating a new user', error: error });
    }
  });

  // Login an existing user
  router.post('/login', async (req, res) => {
        try {
          const { email, password } = req.body || {};
          // Only plain strings — blocks query-operator injection like {"$ne": null}
          if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
            return res.status(400).json({ msg: 'Invalid credentials' });
          }

          const emailKey = `email:${email.trim().toLowerCase()}`;
          const ipKey = `ip:${clientIp(req)}`;
          if (failureCount(emailKey) >= MAX_FAILS_PER_EMAIL || failureCount(ipKey) >= MAX_FAILS_PER_IP) {
            return res.status(429).json({ msg: 'Too many failed attempts. Please wait 15 minutes and try again.' });
          }

          let user = await User.findOne({ email });
          const isMatch = user ? await bcrypt.compare(password, user.passwordHash) : false;
          if (!isMatch) {
            recordFailure(emailKey);
            recordFailure(ipKey);
            return res.status(400).json({ msg: 'Invalid credentials' });
          }
          loginFailures.delete(emailKey);

          const token = jwt.sign({ id: user.id}, process.env.JWT_SECRET, { expiresIn: '1h' });
          res.json({ token, user: 
            { id: user.id, 
            email: user.email, 
            username: user.username, 
            role: user.role, 
            firstName: user.firstName, 
            lastName: user.lastName, 
            phoneNumber: user.phoneNumber,
            title: user.title, 
            position: user.position } });
        } catch (err) {
          console.error(err.message);
          res.status(500).send('Server error');
        }
      });

  // Get current user 
  router.get('/current-user', userExtractor, (req, res) => {
          if (req.user) {
            res.send(req.user);
          } else {
            res.status(404).send({ error: 'User not found' });
          }
  });

  return router;
};
