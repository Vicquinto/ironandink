'use strict';
// Keep a slow JSON answer's connection alive. Used by study generation and by
// the highlight panel's AI answers: one study or answer can take minutes (or,
// with continuations, run past a minute), and the browser (Firefox gives up
// after 300s with no response), nginx's proxy_read_timeout and any other proxy
// give up on a silent connection.
//
// startKeepAlive(res) starts the response at once (status 200, JSON) and sends
// a space every 15 seconds until send(body) ends it with the JSON. Leading
// whitespace is valid JSON, so res.json() in the browser reads it as before.
// From here on the status is 200: a failure goes in the body
// ({ success: false, error } or { error }), which is what the clients check.
// Nothing but spaces is written until send(): never any partial answer.

const HEARTBEAT_MS = 15000;

function startKeepAlive(res) {
  res.status(200);
  res.set('Content-Type', 'application/json; charset=utf-8');
  res.set('Cache-Control', 'no-store');
  res.set('X-Accel-Buffering', 'no'); // nginx: pass the spaces through, don't buffer
  res.flushHeaders();
  const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(' '); }, HEARTBEAT_MS);
  res.on('close', () => clearInterval(heartbeat));
  return {
    send(body) {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end(JSON.stringify(body));
    },
  };
}

module.exports = { startKeepAlive, HEARTBEAT_MS };
