'use strict';
// ─── One address: www → bare domain ─────────────────────────────────────────
// A visit to https://www.ironandinktheology.com/<path>?<query> is sent, with a
// permanent redirect, to https://ironandinktheology.com/<path>?<query>.
//
// How the app learns the address: req.hostname. With app.set('trust proxy', 1)
// Express 5 takes it from X-Forwarded-Host when nginx sends one, otherwise from
// the Host header nginx passes on. Only the exact www name is redirected, and
// the target is a fixed address (never built from the request's host), so:
//   - it cannot loop: the target's host is never the www name;
//   - it cannot be used to send anyone to another site;
//   - localhost and any other name pass through untouched.
// GET/HEAD get 301; other methods get 308, which keeps the method and body.

const FROM = 'www.ironandinktheology.com';
const TO   = 'https://ironandinktheology.com';

function canonicalHost(req, res, next) {
  const host = String(req.hostname || '').toLowerCase().replace(/\.$/, '');
  if (host !== FROM) return next();
  const pathAndQuery = req.originalUrl && req.originalUrl.startsWith('/') ? req.originalUrl : '/';
  const status = (req.method === 'GET' || req.method === 'HEAD') ? 301 : 308;
  res.redirect(status, TO + pathAndQuery);
}

module.exports = { canonicalHost, FROM, TO };
