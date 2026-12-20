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
// One log line per run:
//   [nasb-refresh] checked:1189 refreshed:46 failed:0 oldest:24.9d (Romans 9)
// (failed chapters, if any, are named at the end of that line), plus a WARNING line when any chapter is 28+ days old, and one when expired
// chapters were removed.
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
function writeState(state) {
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
    const r = await nasb.refreshStale({ delayMs, fetchChapter: o.fetchChapter });

    const expired = nasb.purgeExpired();
    const left = nasb.cachedChapters();             // oldest first
    const oldest = left[0];
    // The one line per run. Failed chapters (each kept its cached copy and is
    // retried tomorrow) are named on it, up to 20.
    const failedNames = r.failed ? ' — failed, kept cached copy, retry tomorrow: ' + r.failedList.slice(0, 20).join(', ') +
      (r.failedList.length > 20 ? `, +${r.failedList.length - 20} more` : '') : '';
    log.log(`[nasb-refresh] checked:${r.checked} refreshed:${r.refreshed} failed:${r.failed} oldest:` +
      (oldest ? `${days(oldest.ageMs)} (${oldest.book} ${oldest.chapter})` : 'none') + failedNames);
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
      failed: r.failed, expired: expired.length, oldestDays: oldest ? +(oldest.ageMs / DAY_MS).toFixed(2) : null };
    try { writeState({ lastRunAt: summary.at, last: summary }); }
    catch (err) { log.error('[nasb-refresh] could not record the run:', err && err.message ? err.message : err); }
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
    timer = setTimeout(() => { runDailyRefresh(o); }, o.catchUpDelayMs != null ? o.catchUpDelayMs : CATCH_UP_DELAY);
    if (timer.unref) timer.unref();
  }
  return { catchUp: !!timer, timer };
}

module.exports = { runDailyRefresh, scheduleNasbRefresh, isRunDue, readState, SCHEDULE, TIMEZONE, WARN_DAYS, STATE_PATH, LOCK_PATH };
