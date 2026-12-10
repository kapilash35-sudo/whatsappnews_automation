const cron = require('node-cron');
const db = require('../config/database');
const { runScraperJob, runBreakingWatcherJob, getTodayInSriLanka } = require('./scraper');
const { broadcastNewsItem } = require('./waha');
const { cleanupOldImages } = require('./cleanup');

let scraperIntervalTimer = null;
let broadcastIntervalTimer = null;
let breakingWatcherTimer = null;
let cleanupCronTask = null;
let schedulerEpoch = 0;

let lastScraperRunTime = null;
let lastBroadcastRunTime = null;
let nextScraperRunTime = null;
let nextBroadcastRunTime = null;

/**
 * Retrieves the currently configured dynamic schedule settings from SQLite
 */
function getScheduleSettings() {
  let scraperMinutes = 150;
  let broadcastMinMinutes = 7;
  let broadcastMinutes = 15;
  let groupDelaySeconds = 45;
  let scrapeLimitPerSource = parseInt(process.env.SCRAPE_LIMIT_PER_SOURCE || '6', 10) || 6;

  try {
    const sRow = db.prepare("SELECT value FROM settings WHERE key = 'scraper_interval_minutes'").get();
    if (sRow && sRow.value) scraperMinutes = parseInt(sRow.value, 10);

    const bMinRow = db.prepare("SELECT value FROM settings WHERE key = 'broadcast_min_minutes'").get();
    if (bMinRow && bMinRow.value !== undefined && bMinRow.value !== '') broadcastMinMinutes = parseInt(bMinRow.value, 10);

    const bRow = db.prepare("SELECT value FROM settings WHERE key = 'broadcast_interval_minutes'").get();
    if (bRow && bRow.value) broadcastMinutes = parseInt(bRow.value, 10);

    const gRow = db.prepare("SELECT value FROM settings WHERE key = 'group_delay_seconds'").get();
    if (gRow && gRow.value) groupDelaySeconds = parseInt(gRow.value, 10);

    const lRow = db.prepare("SELECT value FROM settings WHERE key = 'scrape_limit_per_source'").get();
    if (lRow && lRow.value) scrapeLimitPerSource = parseInt(lRow.value, 10);
  } catch (err) {
    console.warn('[Schedule Settings Load Notice]:', err.message);
  }

  const maxB = Math.max(1, broadcastMinutes || 15);
  const minB = Math.max(0, Math.min(maxB, isNaN(broadcastMinMinutes) ? 7 : broadcastMinMinutes));

  return {
    scraperMinutes: Math.max(5, scraperMinutes || 150),
    broadcastMinMinutes: minB,
    broadcastMinutes: maxB,
    groupDelaySeconds: Math.max(5, groupDelaySeconds || 45),
    scrapeLimitPerSource: Math.max(1, Math.min(50, scrapeLimitPerSource || 6)),
    lastScraperRunTime,
    lastBroadcastRunTime,
    nextScraperRunTime,
    nextBroadcastRunTime
  };
}

/**
 * Updates dynamic schedule settings in SQLite and restarts active in-memory timers
 */
function updateScheduleSettings({ scraperMinutes, broadcastMinMinutes, broadcastMinutes, groupDelaySeconds, scrapeLimitPerSource }) {
  const current = getScheduleSettings();
  const sMins = Math.max(5, parseInt(scraperMinutes, 10) || current.scraperMinutes || 150);
  const bMaxMins = Math.max(1, parseInt(broadcastMinutes, 10) || current.broadcastMinutes || 15);
  const parsedMin = parseInt(broadcastMinMinutes, 10);
  const bMinMins = Math.max(0, Math.min(bMaxMins, isNaN(parsedMin) ? current.broadcastMinMinutes : parsedMin));
  const gSecs = Math.max(5, parseInt(groupDelaySeconds, 10) || current.groupDelaySeconds || 45);
  const lCount = Math.max(1, Math.min(50, parseInt(scrapeLimitPerSource, 10) || current.scrapeLimitPerSource || 6));

  const upsert = db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  const tx = db.transaction(() => {
    upsert.run('scraper_interval_minutes', sMins.toString());
    upsert.run('broadcast_min_minutes', bMinMins.toString());
    upsert.run('broadcast_interval_minutes', bMaxMins.toString());
    upsert.run('group_delay_seconds', gSecs.toString());
    upsert.run('scrape_limit_per_source', lCount.toString());
  });
  tx();

  process.env.SCRAPE_LIMIT_PER_SOURCE = lCount.toString();

  console.log(`[SCHEDULE CONFIG UPDATED]:`);
  console.log(` - Scraper Cycle:    Every ${sMins} minutes (${(sMins / 60).toFixed(1)} hrs)`);
  console.log(` - Scrape Limit:     Max ${lCount} news per website`);
  console.log(` - News Broadcast:   Random ${bMinMins} - ${bMaxMins} minutes`);
  console.log(` - Group Delay:      ${gSecs} seconds`);

  // Restart active timers immediately in memory
  restartSchedulers();

  return {
    scraperMinutes: sMins,
    broadcastMinMinutes: bMinMins,
    broadcastMinutes: bMaxMins,
    groupDelaySeconds: gSecs,
    scrapeLimitPerSource: lCount
  };
}

/**
 * Schedules the next news broadcast after a random delay between broadcastMinMinutes and broadcastMinutes
 * to mimic natural human posting and prevent WhatsApp bot-pattern bans.
 */
function scheduleNextBroadcast(expectedEpoch = schedulerEpoch) {
  if (expectedEpoch !== schedulerEpoch) return;
  if (broadcastIntervalTimer) clearTimeout(broadcastIntervalTimer);

  const { broadcastMinMinutes, broadcastMinutes } = getScheduleSettings();
  const maxMs = Math.max(1, broadcastMinutes) * 60 * 1000;
  const minMs = Math.max(15000, Math.min(maxMs, broadcastMinMinutes * 60 * 1000));
  const randomMs = minMs + Math.floor(Math.random() * Math.max(1, maxMs - minMs));

  nextBroadcastRunTime = new Date(Date.now() + randomMs);
  console.log(` - Next Random Broadcast: in ${(randomMs / 60000).toFixed(2)} mins (${broadcastMinMinutes}-${broadcastMinutes}m random window) at ${nextBroadcastRunTime.toLocaleTimeString()}`);

  broadcastIntervalTimer = setTimeout(() => {
    runBroadcastCycle(expectedEpoch);
  }, randomMs);
}

/**
 * Runs a single news broadcast cycle: sends next pending news item, then schedules next random slot
 */
async function runBroadcastCycle(expectedEpoch = schedulerEpoch) {
  lastBroadcastRunTime = new Date();

  console.log(`\n[CRON TRIGGER] Checking broadcast queue for next pending news...`);
  try {
    // Auto-expire any stale pending news from previous days so old backlog is never sent on a new day
    const todaySL = getTodayInSriLanka();
    const expiredRes = db.prepare(`
      UPDATE news
      SET status = 'skipped',
          skip_reason = '🗓️ பழைய திகதி செய்தி (Auto-expired from previous day queue)'
      WHERE status = 'pending' AND published_date IS NOT NULL AND published_date < ?
    `).run(todaySL);
    if (expiredRes.changes > 0) {
      console.log(`[Queue Auto-Expire] Skipped ${expiredRes.changes} stale pending article(s) older than ${todaySL}.`);
    }

    const nextItem = db.prepare(`
      SELECT * FROM news 
      WHERE status = 'pending' 
      ORDER BY is_breaking DESC, id ASC 
      LIMIT 1
    `).get();

    if (nextItem) {
      console.log(`[CRON Broadcast] Dispatching news #${nextItem.id}...`);
      await broadcastNewsItem(nextItem);
    } else {
      console.log('[CRON Broadcast] Queue is empty. No pending news to send.');
    }
  } catch (err) {
    console.error('[CRON Broadcast Error]:', err.message);
    db.prepare(`
      INSERT INTO cron_logs (job_type, status, message, items_processed)
      VALUES ('BROADCAST', 'ERROR', ?, 0)
    `).run(err.message);
  } finally {
    scheduleNextBroadcast(expectedEpoch);
  }
}

/**
 * Runs a single scraper cycle
 */
async function runScraperCycle() {
  lastScraperRunTime = new Date();
  const { scraperMinutes } = getScheduleSettings();
  nextScraperRunTime = new Date(Date.now() + scraperMinutes * 60 * 1000);

  console.log(`\n[CRON TRIGGER] Running Scheduled Scraper Cycle...`);
  try {
    await runScraperJob();
  } catch (err) {
    console.error('[CRON Scraper Error]:', err.message);
    db.prepare(`
      INSERT INTO cron_logs (job_type, status, message, items_processed)
      VALUES ('SCRAPER', 'ERROR', ?, 0)
    `).run(err.message);
  }
}

/**
 * Restarts background timers with current settings
 */
function restartSchedulers() {
  schedulerEpoch += 1;
  const currentEpoch = schedulerEpoch;
  const { scraperMinutes, broadcastMinMinutes, broadcastMinutes, groupDelaySeconds } = getScheduleSettings();

  // Clear existing active timers
  if (scraperIntervalTimer) clearInterval(scraperIntervalTimer);
  if (broadcastIntervalTimer) clearTimeout(broadcastIntervalTimer);
  if (breakingWatcherTimer) clearInterval(breakingWatcherTimer);

  const scraperMs = scraperMinutes * 60 * 1000;
  let breakingWatcherMins = 12;
  try {
    const bwRow = db.prepare("SELECT value FROM settings WHERE key = 'breaking_watcher_minutes'").get();
    if (bwRow && bwRow.value) breakingWatcherMins = Math.max(5, parseInt(bwRow.value, 10) || 12);
  } catch {}
  const breakingMs = breakingWatcherMins * 60 * 1000;

  const now = Date.now();
  nextScraperRunTime = new Date(now + scraperMs);

  console.log(`[TIMERS ACTIVE]:`);
  console.log(` - Scraper Timer:   Every ${scraperMinutes} mins (${scraperMs} ms) - Next: ${nextScraperRunTime.toLocaleTimeString()}`);
  console.log(` - Breaking AI:     Every ${breakingWatcherMins} mins (Low-Token Headline Triage)`);
  console.log(` - Broadcast Mode:  Random ${broadcastMinMinutes} - ${broadcastMinutes} mins (Anti-Ban Jitter)`);
  console.log(` - Group Delay:     ${groupDelaySeconds}s (+ random jitter) between groups`);

  scraperIntervalTimer = setInterval(runScraperCycle, scraperMs);
  breakingWatcherTimer = setInterval(() => {
    runBreakingWatcherJob().catch(err => console.error('[Breaking Watcher Error]:', err.message));
  }, breakingMs);
  scheduleNextBroadcast(currentEpoch);
}

function initCronJobs() {
  const settings = getScheduleSettings();
  console.log(`[CRON] Initializing Dynamic Schedulers:`);
  console.log(` - Scraper Interval:   ${settings.scraperMinutes} minutes`);
  console.log(` - Broadcast Interval: ${settings.broadcastMinutes} minutes`);
  console.log(` - Group Delay:        ${settings.groupDelaySeconds} seconds`);

  // Start dynamic interval timers
  restartSchedulers();

  // Daily Image Auto-Cleanup (4 days retention at 03:00 AM)
  const cleanupCronExpr = process.env.CLEANUP_CRON || '0 3 * * *';
  if (cron.validate(cleanupCronExpr)) {
    cleanupCronTask = cron.schedule(cleanupCronExpr, async () => {
      console.log(`\n[CRON TRIGGER] Running Scheduled 4-day Image Cleanup...`);
      try {
        await cleanupOldImages();
      } catch (err) {
        console.error('[CRON Cleanup Error]:', err.message);
      }
    });
  }

  // Run cleanup once on startup in background
  setTimeout(() => {
    cleanupOldImages().catch(e => console.warn('[Startup Cleanup Notice]:', e.message));
  }, 5000);
}

module.exports = {
  initCronJobs,
  getScheduleSettings,
  updateScheduleSettings,
  restartSchedulers
};
