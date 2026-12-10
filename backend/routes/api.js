const express = require('express');
const router = express.Router();
const db = require('../config/database');
const { runScraperJob } = require('../services/scraper');
const { broadcastNewsItem } = require('../services/waha');

/**
 * Returns overall dashboard KPI metrics
 */
router.get('/metrics', (req, res) => {
  try {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date());

    const scrapedToday = db.prepare('SELECT COUNT(*) as count FROM news WHERE DATE(scraped_at) = DATE(?) OR published_date = ?').get(today, today)?.count || 0;
    const pendingCount = db.prepare("SELECT COUNT(*) as count FROM news WHERE status = 'pending'").get()?.count || 0;
    const sentCount = db.prepare("SELECT COUNT(*) as count FROM news WHERE status = 'sent'").get()?.count || 0;
    const skippedCount = db.prepare("SELECT COUNT(*) as count FROM news WHERE status = 'skipped'").get()?.count || 0;
    const breakingCount = db.prepare("SELECT COUNT(*) as count FROM news WHERE is_breaking = 1").get()?.count || 0;
    const activeSources = db.prepare('SELECT COUNT(*) as count FROM sources WHERE is_active = 1').get()?.count || 0;
    const activeGroups = db.prepare('SELECT COUNT(*) as count FROM target_groups WHERE is_active = 1').get()?.count || 0;

    res.json({
      scrapedToday,
      pendingCount,
      sentCount,
      skippedCount,
      breakingCount,
      activeSources,
      activeGroups,
      today
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Retrieves news articles with optional status filter
 */
router.get('/news', (req, res) => {
  try {
    const status = req.query.status;
    const breakingOnly = req.query.breaking === '1';
    let query = `
      SELECT n.*, s.name as source_name,
             m.tamil_headline as matched_headline,
             ms.name as matched_source_name
      FROM news n 
      LEFT JOIN sources s ON n.source_id = s.id
      LEFT JOIN news m ON n.matched_news_id = m.id
      LEFT JOIN sources ms ON m.source_id = ms.id
    `;
    const params = [];
    const conditions = [];

    if (status && ['pending', 'sent', 'skipped'].includes(status)) {
      conditions.push(`n.status = ?`);
      params.push(status);
    }
    if (breakingOnly) {
      conditions.push(`n.is_breaking = 1`);
    }

    if (conditions.length > 0) {
      query += ` WHERE ${conditions.join(' AND ')} `;
    }

    query += ` ORDER BY n.id DESC LIMIT 100 `;
    const items = db.prepare(query).all(...params);
    res.json(items);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Manually broadcast a specific news item
 */
router.post('/news/:id/send', async (req, res) => {
  try {
    const item = db.prepare('SELECT * FROM news WHERE id = ?').get(req.params.id);
    if (!item) return res.status(404).json({ error: 'News item not found' });

    const result = await broadcastNewsItem(item, null, { force: item.status === 'skipped' });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Skip a news item (remove from queue without sending)
 */
router.post('/news/:id/skip', (req, res) => {
  try {
    const reason = req.body?.reason || '👤 Admin-ஆல் நேரடியாக தவிர்க்கப்பட்டது (Manually Skipped)';
    db.prepare("UPDATE news SET status = 'skipped', skip_reason = COALESCE(skip_reason, ?) WHERE id = ?").run(reason, req.params.id);
    res.json({ success: true, message: 'News item marked as skipped' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Scan pending queue with AI Tool-Calling Gatekeeper against Dispatched News Memory
 */
router.post('/news/scan-duplicates', async (req, res) => {
  try {
    const { checkPreBroadcastDuplicate } = require('../services/gemini');
    const pendingList = db.prepare("SELECT * FROM news WHERE status = 'pending' ORDER BY id ASC LIMIT 10").all();
    let skippedNow = 0;
    const skippedItems = [];

    for (const item of pendingList) {
      const check = await checkPreBroadcastDuplicate(item);
      if (check.isDuplicate) {
        const skipReasonText = `🤖 AI Tool Check: ஏற்கனவே பகிரப்பட்ட செய்தி #${check.matchedId || '?'} உடன் பொருந்துகிறது — ${check.reason}`;
        db.prepare("UPDATE news SET status = 'skipped', skip_reason = ?, matched_news_id = ? WHERE id = ?")
          .run(skipReasonText, check.matchedId || null, item.id);
        skippedNow++;
        skippedItems.push({ id: item.id, headline: item.tamil_headline, matchedId: check.matchedId, reason: check.reason });
      }
    }

    res.json({
      success: true,
      scanned: pendingList.length,
      skippedCount: skippedNow,
      skippedItems
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Trigger scraper manually from dashboard
 */
router.post('/scraper/run', async (req, res) => {
  try {
    const result = await runScraperJob();
    res.json({
      success: true,
      newArticles: typeof result === 'object' ? result.totalNew : result,
      breakdown: typeof result === 'object' ? result.breakdown : []
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Trigger Low-Token AI Breaking News Watcher manually from dashboard
 */
router.post('/breaking/scan', async (req, res) => {
  try {
    const { runBreakingWatcherJob } = require('../services/scraper');
    const result = await runBreakingWatcherJob();
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Trigger immediate broadcast of next pending news item
 */
router.post('/broadcast/next', async (req, res) => {
  try {
    const nextItem = db.prepare(`SELECT * FROM news WHERE status = 'pending' ORDER BY id ASC LIMIT 1`).get();
    if (!nextItem) {
      return res.json({ success: false, message: 'Queue is empty. No pending news found.' });
    }
    const result = await broadcastNewsItem(nextItem);
    res.json({ success: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Sources Management
 */
router.get('/sources', (req, res) => {
  try {
    const sources = db.prepare('SELECT * FROM sources ORDER BY id ASC').all();
    res.json(sources);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sources', (req, res) => {
  const { name, url, language } = req.body;
  if (!name || !url || !language) {
    return res.status(400).json({ error: 'Name, URL, and Language are required' });
  }

  try {
    db.prepare('INSERT INTO sources (name, url, language, is_active) VALUES (?, ?, ?, 1)').run(name.trim(), url.trim(), language);
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/sources/:id/toggle', (req, res) => {
  try {
    db.prepare('UPDATE sources SET is_active = CASE WHEN is_active = 1 THEN 0 ELSE 1 END WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/sources/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM sources WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Trigger manual 4-day image retention cleanup
 */
router.post('/cleanup/run', async (req, res) => {
  try {
    const { cleanupOldImages } = require('../services/cleanup');
    const result = await cleanupOldImages(req.body?.days);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get dynamic scheduling settings (intervals & anti-ban delay)
 */
router.get('/settings/schedule', (req, res) => {
  try {
    const { getScheduleSettings } = require('../services/cron');
    res.json(getScheduleSettings());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Update dynamic scheduling settings & restart timers in memory
 */
router.post('/settings/schedule', (req, res) => {
  try {
    const { updateScheduleSettings } = require('../services/cron');
    const settings = updateScheduleSettings(req.body);
    res.json({ success: true, settings });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Wipe all old news cache/data and perform a completely fresh scrape
 */
router.post('/news/reset-fresh', async (req, res) => {
  try {
    const fs = require('fs');
    const path = require('path');
    const { runScraperJob } = require('../services/scraper');

    console.log('[RESET-FRESH] Wiping all old news, sequence and image cache...');
    db.prepare('DELETE FROM news').run();
    try {
      db.prepare("DELETE FROM sqlite_sequence WHERE name = 'news'").run();
    } catch {}

    // Clean local processed images
    const imgDir = path.join(__dirname, '../../frontend/processed_images');
    if (fs.existsSync(imgDir)) {
      const files = fs.readdirSync(imgDir);
      for (const f of files) {
        if (f.startsWith('news_') || f === 'sample_preview.jpg') {
          try { fs.unlinkSync(path.join(imgDir, f)); } catch {}
        }
      }
    }

    console.log('[RESET-FRESH] Running fresh scrape cycle across all portals...');
    const result = await runScraperJob();

    res.json({
      success: true,
      message: 'All old news cache successfully wiped! Fresh news scraped from scratch.',
      newArticles: typeof result === 'object' ? result.totalNew : result,
      breakdown: typeof result === 'object' ? result.breakdown : []
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Cron Logs History (Preserves continuous daily scraper history without deletion)
 */
router.get('/logs', (req, res) => {
  try {
    const type = req.query.type;
    let query = 'SELECT * FROM cron_logs';
    const params = [];
    if (type) {
      query += ' WHERE job_type = ? ORDER BY id DESC';
      params.push(type.toUpperCase());
    } else {
      query += ' ORDER BY id DESC LIMIT 200';
    }
    const logs = db.prepare(query).all(...params);
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
