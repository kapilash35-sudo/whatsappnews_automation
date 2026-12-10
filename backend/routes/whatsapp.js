const express = require('express');
const router = express.Router();
const db = require('../config/database');
const {
  sanitizeSessionName,
  getActiveSessionName,
  setActiveSessionName,
  startSession,
  stopSession,
  getQrCode,
  getSessionStatus,
  getGroups
} = require('../services/waha');
const {
  getAdminNumber,
  setAdminNumber,
  getJoinGroupLink,
  setJoinGroupLink,
  handleWebhookEvent
} = require('../services/adminBot');

/**
 * WAHA Webhook Handler for Interactive WhatsApp Admin Bot
 */
router.post('/webhook', async (req, res) => {
  try {
    // Process incoming message asynchronously
    console.log("[WEBHOOK PAYLOAD]:", JSON.stringify(req.body)); handleWebhookEvent(req.body).catch(err => {
      console.error('[Webhook Processing Error]:', err.message);
    });
    res.status(200).json({ status: 'ok' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Get / Save Admin Phone Number
 */
router.get('/admin-phone', (req, res) => {
  res.json({ adminPhone: getAdminNumber() });
});

router.post('/admin-phone', (req, res) => {
  try {
    const { adminPhone } = req.body;
    const saved = setAdminNumber(adminPhone);
    res.json({ success: true, adminPhone: saved });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * Get / Save Join Group Invite Link
 */
router.get('/group-link', (req, res) => {
  res.json({ link: getJoinGroupLink() });
});

router.post('/group-link', (req, res) => {
  try {
    const { link } = req.body;
    const saved = setJoinGroupLink(link);
    res.json({ success: true, link: saved });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * Get current active session name and status
 */
router.get('/session/current', async (req, res) => {
  try {
    const sessionName = getActiveSessionName();
    const status = await getSessionStatus(sessionName);
    res.json({ sessionName, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Save new session name into settings
 */
router.post('/session/save', (req, res) => {
  try {
    const { sessionName } = req.body;
    if (!sessionName || sessionName.trim() === '') {
      return res.status(400).json({ error: 'Session name is required' });
    }
    const savedName = setActiveSessionName(sessionName);
    res.json({ success: true, sessionName: savedName });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * Start/Initialize WAHA session
 */
router.post('/session/start', async (req, res) => {
  try {
    const rawSession = req.body.sessionName || getActiveSessionName();
    const session = sanitizeSessionName(rawSession);
    setActiveSessionName(session);
    const result = await startSession(session);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Stop/Disconnect WAHA session
 */
router.post('/session/stop', async (req, res) => {
  try {
    const session = req.body.sessionName || getActiveSessionName();
    const result = await stopSession(session);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Check WAHA WhatsApp connection status
 */
router.get('/status', async (req, res) => {
  try {
    const session = req.query.sessionName || getActiveSessionName();
    const status = await getSessionStatus(session);
    res.json({ sessionName: session, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Fetch base64 QR code image
 */
router.get('/qr', async (req, res) => {
  try {
    const session = req.query.sessionName || getActiveSessionName();
    const base64 = await getQrCode(session);
    if (base64) {
      res.json({ session, qr: `data:image/png;base64,${base64}` });
    } else {
      res.status(404).json({ error: `QR Code not ready for session '${session}'. Please click 'Start Session & Show QR Code' to generate a fresh QR code.` });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Sync & get WhatsApp groups
 */
router.get('/groups', async (req, res) => {
  try {
    const session = req.query.sessionName || getActiveSessionName();
    const wahaGroups = await getGroups(session);

    // Normalize whether WAHA returns an Array or an Object/Map of groups
    const groupsList = Array.isArray(wahaGroups)
      ? wahaGroups
      : (wahaGroups && typeof wahaGroups === 'object' ? Object.values(wahaGroups) : []);

    if (groupsList.length > 0) {
      const insertOrIgnore = db.prepare(`
        INSERT OR IGNORE INTO target_groups (id, name, is_active) VALUES (?, ?, 1)
      `);
      const updateName = db.prepare(`
        UPDATE target_groups SET name = ? WHERE id = ?
      `);

      const syncTx = db.transaction((groups) => {
        for (const g of groups) {
          const groupId = g.id || g.chatId || g.jid;
          const groupName = g.subject || g.name || 'WhatsApp Group';
          if (groupId) {
            insertOrIgnore.run(groupId, groupName);
            updateName.run(groupName, groupId);
          }
        }
      });
      syncTx(groupsList);
    }

    const savedGroups = db.prepare('SELECT * FROM target_groups ORDER BY is_active DESC, name ASC').all();
    res.json(savedGroups);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Toggle active broadcasting status for a group
 */
router.post('/groups/:id/toggle', (req, res) => {
  try {
    db.prepare('UPDATE target_groups SET is_active = CASE WHEN is_active = 1 THEN 0 ELSE 1 END WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Enable or Disable all groups in bulk
 */
router.post('/groups/bulk-toggle', (req, res) => {
  const { enable } = req.body;
  try {
    db.prepare('UPDATE target_groups SET is_active = ?').run(enable ? 1 : 0);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
