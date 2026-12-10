const axios = require('axios');
const path = require('path');
const fs = require('fs');
const db = require('../config/database');

const WAHA_URL = process.env.WAHA_BASE_URL || 'http://localhost:3001';
const WAHA_API_KEY = process.env.WAHA_API_KEY || '';
const WEBHOOK_URL = process.env.WAHA_WEBHOOK_URL || `http://${process.env.DOCKER_GATEWAY || '172.17.0.1'}:${process.env.PORT || 5000}/api/whatsapp/webhook`;

// Pre-configured Axios instance for WAHA
const wahaClient = axios.create({
  baseURL: WAHA_URL,
  timeout: 25000,
  headers: WAHA_API_KEY ? { 'X-Api-Key': WAHA_API_KEY } : {}
});

/**
 * Sanitizes session name so it only contains [a-zA-Z0-9_-], replacing spaces with underscores.
 */
function sanitizeSessionName(name) {
  if (!name || typeof name !== 'string') return 'default';
  const clean = name.trim().replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_-]/g, '');
  return clean || 'default';
}

/**
 * Gets currently active session name from SQLite settings or .env fallback
 */
function getActiveSessionName() {
  try {
    const row = db.prepare(`SELECT value FROM settings WHERE key = 'waha_session'`).get();
    if (row && row.value && row.value.trim() !== '') {
      return sanitizeSessionName(row.value);
    }
  } catch (err) {
    console.warn('[Session DB Warning]:', err.message);
  }
  return sanitizeSessionName(process.env.WAHA_SESSION || 'default');
}

/**
 * Saves and updates the active session name in SQLite settings
 */
function setActiveSessionName(name) {
  const cleanName = sanitizeSessionName(name);
  db.prepare(`
    INSERT INTO settings (key, value) VALUES ('waha_session', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(cleanName);
  return cleanName;
}

/**
 * Restarts an existing session in WAHA
 */
async function restartSession(sessionName = null) {
  const session = sanitizeSessionName(sessionName || getActiveSessionName());
  try {
    const res = await wahaClient.post(`/api/sessions/${session}/restart`, {});
    return { success: true, session, data: res.data };
  } catch (err) {
    const errorMsg = err.response?.data?.message || err.message;
    return { success: false, session, error: errorMsg };
  }
}

/**
 * Initializes or starts a WhatsApp session in WAHA with Admin Bot Webhook integration
 */
async function startSession(sessionName = null) {
  const session = sanitizeSessionName(sessionName || getActiveSessionName());
  const sessionConfig = {
    webhooks: [
      {
        url: WEBHOOK_URL,
        events: ['message', 'message.any', 'poll.response']
      }
    ]
  };

  try {
    // 1. Check current status first to avoid unnecessary restarts when already SCAN_QR_CODE or WORKING
    const currentStatus = await getSessionStatus(session);
    if (currentStatus === 'SCAN_QR_CODE' || currentStatus === 'WORKING') {
      await wahaClient.put(`/api/sessions/${session}`, { config: sessionConfig }).catch(() => { });
      return { success: true, session, status: currentStatus };
    }

    // 2. Try starting existing session
    const res = await wahaClient.post('/api/sessions/start', {
      name: session
    });
    // Update webhook config
    await wahaClient.put(`/api/sessions/${session}`, { config: sessionConfig }).catch(() => { });
    return { success: true, session, data: res.data };
  } catch (err) {
    // If session is already started or failed, restart it
    if (err.response?.data?.message?.includes('already started')) {
      await wahaClient.put(`/api/sessions/${session}`, { config: sessionConfig }).catch(() => { });
      return { success: true, session };
    }

    if (err.response?.status === 404 || err.response?.status === 422) {
      try {
        await wahaClient.post('/api/sessions', {
          name: session,
          config: sessionConfig
        }).catch(() => { });

        const startRes = await wahaClient.post('/api/sessions/start', { name: session });
        return { success: true, session, data: startRes.data };
      } catch (innerErr) {
        return await restartSession(session);
      }
    }

    const errorMsg = err.response?.data?.message || err.message;
    return { success: false, session, error: errorMsg };
  }
}

/**
 * Stops or logs out the specified or active session
 */
async function stopSession(sessionName = null) {
  const session = sanitizeSessionName(sessionName || getActiveSessionName());
  try {
    const res = await wahaClient.post(`/api/sessions/${session}/stop`, {});
    return { success: true, session, data: res.data };
  } catch (err) {
    const errorMsg = err.response?.data?.message || err.message;
    return { success: false, session, error: errorMsg };
  }
}

/**
 * Gets live session connection status
 */
async function getSessionStatus(sessionName = null) {
  const session = sanitizeSessionName(sessionName || getActiveSessionName());
  try {
    const res = await wahaClient.get(`/api/sessions/${session}`);
    return res.data?.status || 'UNKNOWN';
  } catch (err) {
    if (err.code === 'ECONNREFUSED') {
      return 'CONTAINER_OFFLINE';
    }
    if (err.response?.status === 404) {
      return 'STOPPED';
    }
    if (err.response?.status === 401) {
      return 'AUTH_ERROR';
    }
    return 'DISCONNECTED';
  }
}

/**
 * Retrieves the base64 QR Code with automatic session auto-start and multi-attempt polling
 */
async function getQrCode(sessionName = null) {
  const session = sanitizeSessionName(sessionName || getActiveSessionName());

  // 1. Check status; if stopped or failed, auto-start (skip if already STARTING or SCAN_QR_CODE)
  const status = await getSessionStatus(session);
  if (status === 'STOPPED' || status === 'FAILED' || status === 'UNKNOWN' || status === 'DISCONNECTED') {
    console.log(`[WAHA QR] Session '${session}' is ${status}. Auto-starting session...`);
    await startSession(session);
  }

  // 2. Quick 2-attempt check (frontend handles continuous fast polling)
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await wahaClient.get(`/api/${session}/auth/qr`, {
        responseType: 'arraybuffer'
      });
      if (res.data && res.data.length > 0) {
        return Buffer.from(res.data).toString('base64');
      }
    } catch (err) {
      // Continue polling
    }
    if (attempt < 2) await new Promise(r => setTimeout(r, 400));
  }

  return null;
}

/**
 * Fetches all WhatsApp groups that the connected phone belongs to
 */
async function getGroups(sessionName = null) {
  const session = sanitizeSessionName(sessionName || getActiveSessionName());
  try {
    const res = await wahaClient.get(`/api/${session}/groups`);
    return res.data || [];
  } catch (err) {
    console.warn(`[WAHA Get Groups Error for session '${session}']:`, err.response?.data?.message || err.message);
    return [];
  }
}

/**
 * Sends a message (and optional image) to a single WhatsApp Chat / Group
 */
async function sendToGroup(chatId, text, imageRelativePath = null, sessionName = null) {
  const session = sanitizeSessionName(sessionName || getActiveSessionName());
  try {
    // 1. Simulate human presence: composing / typing indicator
    await wahaClient.post(`/api/${session}/presence`, {
      chatId: chatId,
      presence: 'composing'
    }).catch(() => { });

    // Brief 2.5s realistic typing pause
    await new Promise(r => setTimeout(r, 2500));

    // 2. Dispatch Media or Plain Text
    if (imageRelativePath) {
      const serverPort = process.env.PORT || 5000;
      const dockerGateway = process.env.DOCKER_GATEWAY || '172.17.0.1';
      let mediaUrl = imageRelativePath.startsWith('http')
        ? imageRelativePath
        : `http://${dockerGateway}:${serverPort}${imageRelativePath}`;

      // Translate localhost/127.0.0.1 to Docker gateway so WAHA container can reach host
      mediaUrl = mediaUrl
        .replace('://localhost:', `://${dockerGateway}:`)
        .replace('://127.0.0.1:', `://${dockerGateway}:`);

      return await wahaClient.post('/api/sendImage', {
        session: session,
        chatId: chatId,
        file: { url: mediaUrl },
        caption: text
      });
    } else {
      return await wahaClient.post('/api/sendText', {
        session: session,
        chatId: chatId,
        text: text
      });
    }
  } catch (err) {
    const errorDetails = err.response?.data || err.message;
    console.error(`[WAHA Send Error] Chat ${chatId} (Session: ${session}):`, errorDetails);
    throw new Error(typeof errorDetails === 'object' ? JSON.stringify(errorDetails) : errorDetails);
  }
}

function formatForWhatsAppReadability(text) {
  if (!text) return '';

  // 1. Normalize time expressions with dots (e.g. 11.30 மணியளவில், 04.15 மணி, 10.30 am) to standard colons (11:30)
  let cleanText = text
    .replace(/(\b\d{1,2})\.(\d{2})(\s*(?:மணி|மணியளவில்|மு\.ப|பி\.ப|காலை|மாலை|இரவு|நண்பகல்|am|pm)\b)/gi, '$1:$2$3')
    .replace(/(முற்பகல்|பிற்பகல்|காலை|மாலை|இரவு)\s*(\d{1,2})\.(\d{2})/gi, '$1 $2:$3');

  const rawParagraphs = cleanText.split(/\r?\n+/).map(p => p.trim()).filter(Boolean);
  const resultChunks = [];

  for (const para of rawParagraphs) {
    // If the paragraph is already short and readable (under 220 chars), preserve it as is
    if (para.length <= 220) {
      resultChunks.push(para);
      continue;
    }

    // Safe sentence split: split on punctuation followed by space, but NOT when preceded by digits (times/decimals)
    const sentences = para.split(/(?<=[^\d][.!?])\s+/g);
    let currentChunk = [];

    for (const s of sentences) {
      const trimmed = s.trim();
      if (!trimmed) continue;
      currentChunk.push(trimmed);
      if (currentChunk.length >= 2 || currentChunk.join(' ').length >= 160) {
        resultChunks.push(currentChunk.join(' '));
        currentChunk = [];
      }
    }
    if (currentChunk.length > 0) {
      resultChunks.push(currentChunk.join(' '));
    }
  }

  return resultChunks.join('\n\n');
}

// Global broadcast mutex & in-flight ID lock to guarantee a news item is NEVER broadcast twice concurrently
const inFlightBroadcastIds = new Set();
let broadcastLockPromise = Promise.resolve();

function withBroadcastLock(fn) {
  const run = broadcastLockPromise.then(fn, fn);
  broadcastLockPromise = run.catch(() => {});
  return run;
}

/**
 * Broadcasts an approved news item to all enabled WhatsApp groups with anti-ban delay.
 * Serialized with a global lock + in-flight & DB status guards to prevent duplicate concurrent sends.
 */
async function broadcastNewsItem(newsItem, sessionName = null, options = {}) {
  return withBroadcastLock(async () => {
    return await _broadcastNewsItemInternal(newsItem, sessionName, options);
  });
}

async function _broadcastNewsItemInternal(newsItem, sessionName = null, options = {}) {
  if (!newsItem || !newsItem.id) {
    return { success: false, reason: 'INVALID_NEWS_ITEM' };
  }

  if (inFlightBroadcastIds.has(newsItem.id)) {
    console.log(`[Broadcast Lock] News #${newsItem.id} is already in-flight. Skipping duplicate call.`);
    return { success: false, reason: 'ALREADY_IN_FLIGHT' };
  }

  // Re-verify live DB status before doing any AI work or sending
  const freshRow = db.prepare('SELECT status FROM news WHERE id = ?').get(newsItem.id);
  if (!freshRow || (freshRow.status !== 'pending' && !options.force)) {
    console.log(`[Broadcast Guard] News #${newsItem.id} status is '${freshRow?.status || 'missing'}' (not pending). Skipping.`);
    return { success: false, reason: 'ALREADY_PROCESSED' };
  }

  inFlightBroadcastIds.add(newsItem.id);
  try {
    const session = sanitizeSessionName(sessionName || getActiveSessionName());
    const activeGroups = db.prepare('SELECT id, name FROM target_groups WHERE is_active = 1').all();

    if (activeGroups.length === 0) {
      console.log('[Broadcast] No active groups enabled in dashboard. Skipping broadcast.');
      return { success: false, reason: 'NO_ACTIVE_GROUPS' };
    }

  // Safety check: ensure news is in pure Sri Lankan Tamil (never broadcast raw Sinhala, raw English, or fallback)
  const foreignScriptRegex = /[\u0D80-\u0DFF\u0C00-\u0C7F\u0980-\u09FF\u0900-\u097F\u0C80-\u0CFF\u0D00-\u0D7F]/;
  const hasTamilScript = /[\u0B80-\u0BFF]/.test(newsItem.tamil_summary || '');
  const containsForeignScript = foreignScriptRegex.test(newsItem.tamil_summary || '') || foreignScriptRegex.test(newsItem.tamil_headline || '');
  const isFallbackHeadline = (newsItem.tamil_headline || '').includes('செய்தி அறிக்கை');
  const hasBoilerplate = /Share Post|No comments|COLOMBO \(News 1st\)/i.test(newsItem.tamil_summary || '');
  const hasBrokenSpacing = /\s[\u0BBE-\u0BCD]/.test(newsItem.tamil_headline || '') || /\s[\u0BBE-\u0BCD]/.test(newsItem.tamil_summary || '');

  if (containsForeignScript || isFallbackHeadline || !hasTamilScript || hasBoilerplate || hasBrokenSpacing) {
    console.log(`[Broadcast Safety] News #${newsItem.id} has untranslated or broken text. Re-translating with Gemini 3.8 Flash before broadcast...`);
    try {
      const { processNewsWithGemini } = require('./gemini');
      const translated = await processNewsWithGemini(newsItem.original_content, newsItem.language);
      if (translated.is_advertisement) {
        db.prepare("UPDATE news SET status = 'skipped', skip_reason = '🤖 விளம்பரம் / Promotional பதிவு என்பதால் தவிர்க்கப்பட்டது' WHERE id = ?").run(newsItem.id);
        return { success: false, reason: 'SKIPPED_ADVERTISEMENT' };
      }
      if (translated.headline && !translated.headline.includes('செய்தி அறிக்கை') && /[\u0B80-\u0BFF]/.test(translated.body || '')) {
        newsItem.tamil_headline = translated.headline;
        newsItem.tamil_summary = translated.body;
        db.prepare('UPDATE news SET tamil_headline = ?, tamil_summary = ? WHERE id = ?')
          .run(translated.headline, translated.body, newsItem.id);
      }
    } catch (e) {
      console.warn(`[Broadcast Safety Warning]:`, e.message);
    }

    // Hard block: NEVER broadcast a news item to WhatsApp if it is still untranslated after retry.
    // Skip it so it does NOT jam the broadcast queue (Head-of-Line Blocking) and advance to the next pending item.
    const stillFallback = (newsItem.tamil_headline || '').includes('செய்தி அறிக்கை');
    const stillForeign = foreignScriptRegex.test(newsItem.tamil_summary || '') || foreignScriptRegex.test(newsItem.tamil_headline || '');
    const stillNoTamil = !/[\u0B80-\u0BFF]/.test(newsItem.tamil_summary || '');
    if (stillFallback || stillForeign || stillNoTamil) {
      console.warn(`[Broadcast Guard] 🛑 Skipped untranslated News #${newsItem.id} to prevent queue jam.`);
      db.prepare("UPDATE news SET status = 'skipped', is_breaking = 0, skip_reason = ? WHERE id = ?")
        .run('⚠️ AI மொழிபெயர்ப்பு முழுமையடையாததால் வரிசையைத் தடுக்காமல் தவிர்க்கப்பட்டது (Translation Failed)', newsItem.id);

      const nextPending = db.prepare("SELECT * FROM news WHERE status = 'pending' ORDER BY is_breaking DESC, id ASC LIMIT 1").get();
      if (nextPending && nextPending.id !== newsItem.id) {
        console.log(`[Broadcast Guard] Advancing queue to next pending News #${nextPending.id}...`);
        return await _broadcastNewsItemInternal(nextPending, sessionName);
      }
      return { success: false, reason: 'TRANSLATION_INCOMPLETE_SKIPPED_AND_UNBLOCKED' };
    }
  }

  // PRE-BROADCAST GATEKEEPER (Method 1):
  // Check if this exact story was already broadcasted to WhatsApp today
  try {
    const { checkPreBroadcastDuplicate } = require('./gemini');
    const dupCheck = await checkPreBroadcastDuplicate(newsItem);

    if (dupCheck.isDuplicate) {
      console.log(`====================================================`);
      console.log(`[PRE-BROADCAST GATEKEEPER] 🛑 BLOCKED DUPLICATE NEWS #${newsItem.id}`);
      console.log(`Headline: "${newsItem.tamil_headline}"`);
      console.log(`Matches Already Sent Story #${dupCheck.matchedId}: ${dupCheck.reason}`);
      console.log(`====================================================`);

      // Mark candidate as skipped with AI reason and matched news ID so it is visible in the Dashboard
      const skipReasonText = `🤖 AI Tool Check: ஏற்கனவே பகிரப்பட்ட செய்தி #${dupCheck.matchedId || '?'} உடன் பொருந்துகிறது — ${dupCheck.reason}`;
      db.prepare("UPDATE news SET status = 'skipped', skip_reason = ?, matched_news_id = ? WHERE id = ?")
        .run(skipReasonText, dupCheck.matchedId || null, newsItem.id);

      // Log into cron_logs
      db.prepare(`
        INSERT INTO cron_logs (job_type, status, message, items_processed)
        VALUES ('BROADCAST', 'SKIPPED_DUPLICATE', ?, 0)
      `).run(`Skipped duplicate News #${newsItem.id} (Matches #${dupCheck.matchedId}: ${dupCheck.reason})`);

      // Advance to the NEXT genuine pending news item in queue!
      const nextPending = db.prepare("SELECT * FROM news WHERE status = 'pending' ORDER BY is_breaking DESC, id ASC LIMIT 1").get();
      if (nextPending && nextPending.id !== newsItem.id) {
        console.log(`[PRE-BROADCAST GATEKEEPER] Advancing queue to next pending News #${nextPending.id}...`);
        return await _broadcastNewsItemInternal(nextPending, sessionName);
      } else {
        console.log(`[PRE-BROADCAST GATEKEEPER] No further pending news left in queue.`);
        return { success: false, reason: 'DUPLICATE_SKIPPED_NO_MORE_PENDING' };
      }
    }
  } catch (dupErr) {
    console.warn('[Pre-Broadcast Gatekeeper Warning]:', dupErr.message);
  }

  // Get live Join Group Link from SQLite settings
  let joinLink = '';
  try {
    const { getJoinGroupLink } = require('./adminBot');
    joinLink = getJoinGroupLink();
  } catch {
    joinLink = process.env.JOIN_GROUP_LINK || '';
  }

  const channelName = process.env.CHANNEL_NAME || 'KH FLASH NEWS TAMIL';
  const formattedSummary = formatForWhatsAppReadability(newsItem.tamil_summary);

  // Format published date in Sri Lankan standard format (DD-MM-YYYY)
  let newsDateFormatted = '';
  if (newsItem.published_date) {
    const parts = newsItem.published_date.split('-');
    if (parts.length === 3) {
      newsDateFormatted = `${parts[2]}-${parts[1]}-${parts[0]}`;
    } else {
      newsDateFormatted = newsItem.published_date;
    }
  } else {
    const today = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Colombo' }).format(new Date());
    newsDateFormatted = today.replace(/\//g, '-');
  }

  // Format professional WhatsApp layout with emojis, bold headlines, clean spacing, and CTA link
  const messageText = [
    `*${newsItem.tamil_headline}*`,
    '',
    `${formattedSummary}`,
    '',
    '━━━━━━━━━━━━━━━',
    `📢 *உடனுக்குடன் செய்திகளைப் பெற எமது குழுவில் இணையுங்கள்:*`,
    `👉 ${joinLink}`,
    '',
    `_© ${channelName}_`,
    `📅 *செய்தித் திகதி:* ${newsDateFormatted}`
  ].join('\n');

  let delaySec = 45;
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'group_delay_seconds'").get();
    if (row && row.value) {
      delaySec = parseInt(row.value, 10);
    } else {
      delaySec = parseInt(process.env.GROUP_BROADCAST_DELAY_SEC || '45', 10);
    }
  } catch {
    delaySec = 45;
  }
  delaySec = Math.max(5, delaySec);

  console.log(`====================================================`);
  console.log(`[BROADCAST START] News #${newsItem.id} via session '${session}' to ${activeGroups.length} groups (Delay: ${delaySec}s)`);
  console.log(`Headline: ${newsItem.tamil_headline}`);
  console.log(`====================================================`);

  let successCount = 0;

  for (let i = 0; i < activeGroups.length; i++) {
    const group = activeGroups[i];
    console.log(`[Broadcast] Sending to group [${group.name}] (${i + 1}/${activeGroups.length})...`);

    try {
      await sendToGroup(group.id, messageText, newsItem.watermarked_image_path, session);
      db.prepare('UPDATE target_groups SET last_sent_at = CURRENT_TIMESTAMP WHERE id = ?').run(group.id);
      successCount++;
    } catch (err) {
      console.error(`[Broadcast Error] Failed to send to ${group.name}: ${err.message}`);
    }

    // Anti-ban delay: Wait random jitter around delaySec before messaging the next group
    if (i < activeGroups.length - 1) {
      const jitterSec = delaySec + Math.floor(Math.random() * Math.max(5, Math.round(delaySec * 0.35)));
      console.log(`[Anti-Ban Protection] Pausing for ${jitterSec} seconds (randomized from ${delaySec}s) before next group...`);
      await new Promise(resolve => setTimeout(resolve, jitterSec * 1000));
    }
  }

  // Update news record status to 'sent' and persist summary in dispatched_news_memory for AI Tool Calling
  db.prepare(`
    UPDATE news SET status = 'sent', sent_at = CURRENT_TIMESTAMP WHERE id = ?
  `).run(newsItem.id);

  try {
    const { saveDispatchedNewsMemory } = require('./gemini');
    saveDispatchedNewsMemory(newsItem);
  } catch (memErr) {
    console.warn('[Dispatched Memory Store Warning]:', memErr.message);
  }

  // Log to cron_logs
  db.prepare(`
    INSERT INTO cron_logs (job_type, status, message, items_processed)
    VALUES ('BROADCAST', 'SUCCESS', ?, ?)
  `).run(`News #${newsItem.id} sent via ${session} to ${successCount} groups`, successCount);

  console.log(`[BROADCAST COMPLETE] Successfully broadcasted to ${successCount}/${activeGroups.length} groups.`);
  return { success: true, count: successCount };
  } finally {
    inFlightBroadcastIds.delete(newsItem.id);
  }
}

/**
 * Sends a direct WhatsApp notification to the configured Admin phone when AI Breaking Watcher
 * detects an urgent breaking news story.
 */
async function notifyAdminBreakingNews(newsItem, reason, dispatchStatusText, sessionName = null) {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'admin_phone_number'").get();
    const adminPhone = (row && row.value ? row.value.trim() : '') || process.env.ADMIN_PHONE || '';
    if (!adminPhone) return false;

    const cleanPhone = adminPhone.replace(/[^0-9]/g, '');
    if (!cleanPhone) return false;

    const chatId = `${cleanPhone}@c.us`;
    const session = sanitizeSessionName(sessionName || getActiveSessionName());
    const sourceRow = newsItem.source_id
      ? db.prepare('SELECT name FROM sources WHERE id = ?').get(newsItem.source_id)
      : null;

    const alertText = [
      `🚨 *BREAKING NEWS ALERT (AI Watcher)*`,
      ``,
      `📰 *செய்தி #${newsItem.id}* (${sourceRow?.name || 'Portal'})`,
      `*${newsItem.tamil_headline}*`,
      ``,
      `🤖 *AI காரணம்:* ${reason || newsItem.breaking_reason || 'உடனடி முக்கிய செய்தி'}`,
      `📡 *நிலை:* ${dispatchStatusText}`,
      ``,
      `🔗 ${newsItem.original_url}`
    ].join('\n');

    await sendToGroup(chatId, alertText, null, session);
    console.log(`[Admin Breaking Alert] Sent notification for News #${newsItem.id} to ${cleanPhone}`);
    return true;
  } catch (err) {
    console.warn(`[Admin Breaking Alert Warning]:`, err.message);
    return false;
  }
}

module.exports = {
  sanitizeSessionName,
  getActiveSessionName,
  setActiveSessionName,
  startSession,
  restartSession,
  stopSession,
  getQrCode,
  getSessionStatus,
  getGroups,
  sendToGroup,
  broadcastNewsItem,
  notifyAdminBreakingNews
};
