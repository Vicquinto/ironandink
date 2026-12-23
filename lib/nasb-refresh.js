// ─── Daily NASB cache refresh ────────────────────────────────────────────────
// The rule: no cached NASB 1995 chapter is ever older than 30 days (the
// API.Bible / Lockman caching limit). Once a day, at a quiet hour, every cached
// chapter older than 25 days is re-fetched, whether or not anyone has opened it,
// so a failed chapter gets five more daily tries before the limit. A chapter
// that still reaches 30 days is expired: reads already ignore it (verses fall
// back to ASV) and the run removes it from the cache (lib/nasb.js).
//
// Gentle on the API: one chapter at a time, a pause between calls (default 2 s,
// NASB_REFRESH_DELAY_MS), and the cached copy is kept until the new one is
// safely saved (lib/nasb.fetchChapter). A failed chapter keeps its copy and is
// retried on the next day's run. Uncached chapters are never fetched here (the
// reader and `npm run warm-nasb` do that).
//
// After a parser change (PARSER_VERSION in lib/nasb.js) the nightly run also
// re-fetches the chapters the older parser made. The catch-up run after a restart
// does not, so a deploy or a restart never starts a full refresh.
//
// It stops early when API.Bible keeps refusing (such as the monthly limit) or can't
// be reached; every chapter not reached keeps its copy until the next night.
//
// One log line per run:
//   [nasb-refresh] checked:1189 refreshed:46 failed:0 oldest:24.9d (Romans 9)
// (plus " to redo:N" while chapters from an older parser are still waiting)
// (failed chapters, if any, are named at the end of that line), plus a WARNING line when any chapter is 28+ days old, and one when expired
// chapters were removed.
//
// Alert email: when a run logs the 28-day warning or removes a chapter at 30
// days, the admin (ADMIN_NOTIFY_EMAIL, the same address routes/invite.js uses)
// is also emailed through the existing relay (lib/mailer.js), at most once per
// calendar day (America/Denver). It names chapters and ages only — never any
// verse text. A failed send is logged and tried again on a later run that day.
//
// Survives restarts: the schedule is registered every time the server starts
// (pm2 reload, reboot), and the time of the last completed run is kept in
// data/nasb-refresh-state.json. If no run has completed in the last 23 hours
// when the server starts (a run was missed, or was cut short by a restart), a
// catch-up run starts shortly after startup. A lock file stops two runs at once
// (a catch-up and the schedule, or two server processes).

const fs   = require('fs');
const path = require('path');
const nasb = require('./nasb');

const DAY_MS          = 24 * 60 * 60 * 1000;
const SCHEDULE        = '30 2 * * *';            // 02:30 every day
const TIMEZONE        = 'America/Denver';
const CATCH_UP_AFTER  = 23 * 60 * 60 * 1000;     // no completed run this long → catch up at start
const CATCH_UP_DELAY  = 2 * 60 * 1000;           // let the server finish starting first
const LOCK_STALE_MS   = 6 * 60 * 60 * 1000;      // a lock older than this was left by a crash
const WARN_DAYS       = 28;

const dataDir    = () => path.dirname(nasb.CACHE_PATH);
const STATE_PATH = () => process.env.NASB_REFRESH_STATE_PATH || path.join(dataDir(), 'nasb-refresh-state.json');
const LOCK_PATH  = () => STATE_PATH().replace(/\.json$/, '') + '.lock';

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH(), 'utf8')) || {}; } catch { return {}; }
}
function writeState(patch) {
  const state = Object.assign(readState(), patch);
  const p = STATE_PATH();
  const tmp = p + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, p);
}

// Lock: a file created exclusively. A lock left by a crashed run (older than
// LOCK_STALE_MS) is taken over.
function takeLock() {
  const p = LOCK_PATH();
  try {
    fs.writeFileSync(p, JSON.stringify({ pid: process.pid, at: new Date(Date.now()).toISOString() }), { flag: 'wx' });
    return true;
  } catch (err) {
    if (err && err.code !== 'EEXIST') return false;
    try {
      const held = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (Date.now() - Date.parse(held.at) > LOCK_STALE_MS) {
        fs.unlinkSync(p);
        return takeLock();
      }
    } catch { /* unreadable lock: leave it; it goes stale by mtime below */
      try {
        if (Date.now() - fs.statSync(p).mtimeMs > LOCK_STALE_MS) { fs.unlinkSync(p); return takeLock(); }
      } catch { /* gone already */ }
    }
    return false;
  }
}
function releaseLock() {
  try { fs.unlinkSync(LOCK_PATH()); } catch { /* already gone */ }
}

const days = ms => (ms / DAY_MS).toFixed(1) + 'd';

// The calendar day in Denver, e.g. "2027-01-05" (the alert's once-a-day key).
function denverDay(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

// The default sender: the existing relay, to the admin notification address.
async function relaySend(msg) {
  const { sendMail } = require('./mailer');
  const to = process.env.ADMIN_NOTIFY_EMAIL || require('../routes/invite').ADMIN_NOTIFY_EMAIL;
  return sendMail(Object.assign({ tag: 'nasbAlert', to }, msg));
}

// Email the admin about old / removed chapters, at most once a Denver day.
// Chapter names and ages only.
async function sendAlert({ old, expired, summary, log, send }) {
  const today = denverDay(Date.now());
  if (readState().lastAlertDay === today) {
    log.log('[nasb-refresh] alert email already sent today — not sent again');
    return { sent: false, reason: 'already-today' };
  }
  const lines = [];
  if (old.length) lines.push(`${old.length} chapter(s) are ${WARN_DAYS}+ days old and will be removed at ${nasb.MAX_CACHE_DAYS} days if they are not refreshed:`, ...old.map(x => `  ${x.book} ${x.chapter} — ${days(x.ageMs)}`), '');
  if (expired.length) lines.push(`${expired.length} chapter(s) reached ${nasb.MAX_CACHE_DAYS} days and were removed from the cache (their verses use the ASV until re-fetched):`, ...expired.map(x => `  ${x.book} ${x.chapter}`), '');
  lines.push(`Last run: checked ${summary.checked}, refreshed ${summary.refreshed}, failed ${summary.failed}.`,
    'Each day\'s run retries failed chapters. If this keeps happening, check API_BIBLE_KEY and the API.Bible service.', '', 'Iron & Ink');
  const text = lines.join('\n');
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let result;
  try {
    result = await (send || relaySend)({
      subject: 'Iron & Ink: NASB cache needs attention',
      text,
      html: '<pre style="font-family:inherit;white-space:pre-wrap;">' + esc(text) + '</pre>',
    });
  } catch (err) {
    result = { ok: false, error: err && err.message ? err.message : String(err) };
  }
  if (result && result.ok) {
    try { writeState({ lastAlertDay: today, lastAlertAt: new Date(Date.now()).toISOString() }); } catch { /* logged below via state write */ }
    log.log('[nasb-refresh] alert email sent to the admin');
    return { sent: true };
  }
  log.error('[nasb-refresh] alert email FAILED: ' + (result && result.error ? result.error : 'unknown') + ' — will try again on the next run');
  return { sent: false, reason: 'send-failed' };
}

// One run. Returns the summary (or { skipped }) and never throws.
let running = false;
async function runDailyRefresh(opts) {
  const o = opts || {};
  const log = o.log || console;
  if (running || !takeLock()) {
    log.log('[nasb-refresh] another refresh is already running — skipped');
    return { skipped: 'locked' };
  }
  running = true;
  try {
    if (!process.env.API_BIBLE_KEY && !o.fetchChapter) {
      log.warn('[nasb-refresh] WARNING: API_BIBLE_KEY not set — nothing refreshed');
      return { skipped: 'no-key' };
    }
    nasb.reloadCache();
    const envDelay = parseInt(process.env.NASB_REFRESH_DELAY_MS, 10);
    const delayMs = o.delayMs != null ? o.delayMs : (Number.isFinite(envDelay) && envDelay >= 0 ? envDelay : 2000);
    const r = await nasb.refreshStale({ delayMs, fetchChapter: o.fetchChapter, outdated: o.outdated });

    const expired = nasb.purgeExpired();
    const left = nasb.cachedChapters();             // oldest first
    const oldest = left[0];
    // The one line per run. Failed chapters (each kept its cached copy and is
    // retried tomorrow) are named on it, up to 20.
    const failedNames = r.failed ? ' — failed, kept cached copy, retry tomorrow: ' + r.failedList.slice(0, 20).join(', ') +
      (r.failedList.length > 20 ? `, +${r.failedList.length - 20} more` : '') : '';
    log.log(`[nasb-refresh] checked:${r.checked} refreshed:${r.refreshed} failed:${r.failed} oldest:` +
      (oldest ? `${days(oldest.ageMs)} (${oldest.book} ${oldest.chapter})` : 'none') + (r.outdatedLeft ? ` to redo:${r.outdatedLeft}` : '') + failedNames);
    if (r.stopped) {
      log.warn(`[nasb-refresh] WARNING: stopped early: ${r.stopped}. Chapters not reached keep their cached copy until the next run`);
    }
    const old = left.filter(x => x.ageMs >= WARN_DAYS * DAY_MS);
    if (old.length) {
      log.warn(`[nasb-refresh] WARNING: ${old.length} chapter(s) are ${WARN_DAYS}+ days old and will expire at ` +
        `${nasb.MAX_CACHE_DAYS} days if not refreshed: ` + old.map(x => `${x.book} ${x.chapter} (${days(x.ageMs)})`).join(', '));
    }
    if (expired.length) {
      log.warn(`[nasb-refresh] WARNING: ${expired.length} chapter(s) reached ${nasb.MAX_CACHE_DAYS} days and were removed ` +
        '(their verses use ASV until re-fetched): ' + expired.map(x => `${x.book} ${x.chapter}`).join(', '));
    }
    const summary = { at: new Date(Date.now()).toISOString(), checked: r.checked, refreshed: r.refreshed,
      failed: r.failed, toRedo: r.outdatedLeft, stopped: r.stopped, expired: expired.length, oldestDays: oldest ? +(oldest.ageMs / DAY_MS).toFixed(2) : null };
    try { writeState({ lastRunAt: summary.at, last: summary }); }
    catch (err) { log.error('[nasb-refresh] could not record the run:', err && err.message ? err.message : err); }
    if (old.length || expired.length) {
      summary.alert = await sendAlert({ old, expired, summary, log, send: o.sendAlert });
    }
    return summary;
  } catch (err) {
    log.error('[nasb-refresh] unexpected error:', err && err.message ? err.message : err);
    return { error: String(err && err.message || err) };
  } finally {
    running = false;
    releaseLock();
  }
}

// True when no run has completed in the last 23 hours (or ever).
function isRunDue() {
  const last = Date.parse(readState().lastRunAt);
  return !Number.isFinite(last) || (Date.now() - last) >= CATCH_UP_AFTER;
}

// Register the daily schedule and, if a run is due, a catch-up shortly after
// start. Called once at server start.
function scheduleNasbRefresh(cron, opts) {
  const o = opts || {};
  const log = o.log || console;
  cron.schedule(SCHEDULE, () => { runDailyRefresh(o); }, { timezone: TIMEZONE });
  log.log(`[nasb-refresh] scheduled daily at 02:30 ${TIMEZONE}`);
  let timer = null;
  if (isRunDue()) {
    const last = readState().lastRunAt;
    log.log('[nasb-refresh] ' + (last ? 'last completed run ' + last : 'no completed run on record') +
      ' — catch-up run in ' + Math.round((o.catchUpDelayMs != null ? o.catchUpDelayMs : CATCH_UP_DELAY) / 1000) + 's');
    timer = setTimeout(() => { runDailyRefresh(Object.assign({}, o, { outdated: false })); }, o.catchUpDelayMs != null ? o.catchUpDelayMs : CATCH_UP_DELAY);
    if (timer.unref) timer.unref();
  }
  return { catchUp: !!timer, timer };
}

module.exports = { denverDay, runDailyRefresh, scheduleNasbRefresh, isRunDue, readState, SCHEDULE, TIMEZONE, WARN_DAYS, STATE_PATH, LOCK_PATH };
