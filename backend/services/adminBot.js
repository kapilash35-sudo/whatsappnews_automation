require('dotenv').config();
const db = require('../config/database');
const { getActiveSessionName } = require('./waha');
const axios = require('axios');

const WAHA_URL = process.env.WAHA_BASE_URL || 'http://localhost:3001';
const WAHA_API_KEY = process.env.WAHA_API_KEY || '';

const wahaClient = axios.create({
  baseURL: WAHA_URL,
  timeout: 20000,
  headers: WAHA_API_KEY ? { 'X-Api-Key': WAHA_API_KEY } : {}
});

/**
 * Retrieves the configured Admin WhatsApp phone number
 */
function getAdminNumber() {
  try {
    const row = db.prepare(`SELECT value FROM settings WHERE key = 'admin_phone_number'`).get();
    if (row && row.value && row.value.trim() !== '') {
      return row.value.trim();
    }
  } catch {}
  return process.env.ADMIN_PHONE || '';
}

/**
 * Sets and persists the Admin WhatsApp phone number in SQLite settings
 */
function setAdminNumber(phone) {
  if (!phone || phone.trim() === '') throw new Error('Admin phone number cannot be empty');
  const clean = phone.trim().replace(/[^0-9]/g, '');
  db.prepare(`
    INSERT INTO settings (key, value) VALUES ('admin_phone_number', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(clean);
  return clean;
}

/**
 * Retrieves the active Join Group Invite Link
 */
function getJoinGroupLink() {
  try {
    const row = db.prepare(`SELECT value FROM settings WHERE key = 'join_group_link'`).get();
    if (row && row.value && row.value.trim() !== '') {
      return row.value.trim();
    }
  } catch {}
  return process.env.JOIN_GROUP_LINK || 'https://chat.whatsapp.com/your-invite-code';
}

/**
 * Sets and persists the Join Group Link
 */
function setJoinGroupLink(link) {
  if (!link || link.trim() === '') throw new Error('Join group link cannot be empty');
  const clean = link.trim();
  db.prepare(`
    INSERT INTO settings (key, value) VALUES ('join_group_link', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(clean);
  return clean;
}

/**
 * Sends a plain text message to a specific WhatsApp chat
 */
async function sendReply(chatId, text, sessionName = null) {
  const session = sessionName || getActiveSessionName();
  try {
    await wahaClient.post('/api/sendText', {
      session,
      chatId,
      text
    });
  } catch (err) {
    console.error(`[Admin Bot Reply Error] To ${chatId}:`, err.response?.data || err.message);
  }
}

/**
 * Sends an interactive WhatsApp Poll for Admin Quick Actions
 */
async function sendAdminPoll(chatId, sessionName = null) {
  const session = sessionName || getActiveSessionName();
  try {
    await wahaClient.post('/api/sendPoll', {
      session,
      chatId,
      poll: {
        name: '📊 KH Flash News - Admin Control Menu',
        options: [
          '📊 1. இன்றைய நிலவரம் (Status)',
          '📰 2. நிலுவை செய்திகள் (Pending Queue)',
          '⏱️ 3. Cron & System நிலை',
          '🚀 4. புதிய செய்திகளை சேகரி (Scrape Now)',
          '📢 5. அடுத்த செய்தியை அனுப்பு (Send Next)',
          '🧹 6. பழைய படங்களை நீக்கு (Clean Images)'
        ],
        multipleAnswers: false
      }
    });
  } catch (err) {
    console.warn('[Admin Bot Poll fallback]:', err.response?.data?.message || err.message);
  }
}

/**
 * Handles incoming WhatsApp webhook events from WAHA
 */
async function handleWebhookEvent(eventData) {
  if (!eventData) return;

  // Normalize WAHA event structure
  const event = eventData.event;
  const payload = eventData.payload;

  if (!payload || payload.fromMe) return;

  // Extract rawSender across text messages and poll votes
  const rawSender =
    payload.vote?.from ||
    payload.vote?.participant ||
    payload.voter ||
    payload.from ||
    payload.author ||
    payload.chatId ||
    '';
  const senderNumber = rawSender.replace(/[^0-9]/g, '');

  const configuredAdminRaw = getAdminNumber();
  const adminList = (configuredAdminRaw || '')
    .split(',')
    .map(s => s.trim().replace(/[^0-9]/g, ''))
    .filter(Boolean);

  // Known WhatsApp Privacy LIDs for the Admin devices
  const knownAdminLids = ['220255100088430', '205622297514186'];

  const isMatch = adminList.some(admin => (
    senderNumber === admin ||
    (senderNumber.length >= 9 && admin.length >= 9 && senderNumber.slice(-9) === admin.slice(-9))
  )) || knownAdminLids.includes(senderNumber) || (rawSender.includes('@lid') && knownAdminLids.some(lid => rawSender.includes(lid)));

  if (!isMatch) {
    if (senderNumber) {
      console.log(`[Admin Bot Ignore] Incoming from ${senderNumber} (${rawSender}) does not match admin list [${adminList.join(', ')}]`);
    }
    return;
  }

  const replyTarget = rawSender.includes('@') ? rawSender : `${senderNumber}@c.us`;
  const session = eventData.session || getActiveSessionName();

  // Extract text from regular messages or interactive poll vote selections
  let text = '';
  if (event === 'poll.vote' || event === 'poll' || payload.vote) {
    const rawSelected =
      payload.vote?.selectedOptions?.[0] ||
      payload.selectedOptions?.[0] ||
      payload._data?.selectedOptions?.[0]?.name ||
      payload._data?.selectedOptions?.[0] ||
      payload.selectedOption ||
      '';
    text = (typeof rawSelected === 'string' ? rawSelected : (rawSelected?.name || '')).trim();
    console.log(`[Admin Bot Poll Vote] Admin (${senderNumber}) selected: "${text}"`);
  } else {
    text = (payload.body || '').trim();
  }

  if (!text) {
    console.warn(`[Admin Bot] Empty text received from ${senderNumber} (Event: ${event})`);
    return;
  }

  console.log(`[Admin Bot] Received message from Admin (${senderNumber}): "${text}"`);

  const lower = text.toLowerCase();

  // 1. HELP / MENU / START / POLL
  if (['menu', 'help', 'start', '/start', 'வணக்கம்', 'hi', 'hello'].includes(lower)) {
    const menuMsg = [
      '🤖 *KH FLASH NEWS TAMIL - Admin Bot*',
      'வணக்கம் Admin! உங்கள் கட்டளைகளைத் தேர்ந்தெடுக்கவும்:',
      '',
      '1️⃣ *1* அல்லது *status* - இன்றைய முழு நிலவரம்',
      '2️⃣ *2* அல்லது *pending* - வரிசையில் உள்ள நிலுவை செய்திகள்',
      '3️⃣ *3* அல்லது *cron* - Cron Jobs & System நிலை',
      '4️⃣ *4* அல்லது *scrape* - புதிய செய்திகளை உடனே சேகரி',
      '5️⃣ *5* அல்லது *send* - அடுத்த செய்தியை உடனே அனுப்பு',
      '6️⃣ *6* அல்லது *clean* - 4 நாட்களுக்கு முந்தைய படங்களை நீக்கு',
      '7️⃣ *link <புதிய_லிங்க்>* - Group Invite Link மாற்ற',
      '',
      '👉 _விரும்பிய எண்ணையோ அல்லது கட்டளையையோ அனுப்பவும்._'
    ].join('\n');

    await sendReply(replyTarget, menuMsg, session);
    await sendAdminPoll(replyTarget, session);
    return;
  }

  // 2. STATUS REPORT (Option 1)
  if (lower === '1' || lower === 'status' || lower.includes('நிலவரம்') || lower.includes('இன்றைய நிலவரம்')) {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date());
    const scrapedToday = db.prepare('SELECT COUNT(*) as count FROM news WHERE DATE(scraped_at) = DATE(?) OR published_date = ?').get(today, today)?.count || 0;
    const pendingCount = db.prepare("SELECT COUNT(*) as count FROM news WHERE status = 'pending'").get()?.count || 0;
    const sentCount = db.prepare("SELECT COUNT(*) as count FROM news WHERE status = 'sent'").get()?.count || 0;
    const activeSources = db.prepare('SELECT COUNT(*) as count FROM sources WHERE is_active = 1').get()?.count || 0;
    const activeGroups = db.prepare('SELECT COUNT(*) as count FROM target_groups WHERE is_active = 1').get()?.count || 0;
    const currentLink = getJoinGroupLink();

    const report = [
      '📊 *KH FLASH NEWS TAMIL - இன்றைய நிலவரம்*',
      `📅 *தேதி (இலங்கை நேரம்):* ${today}`,
      '',
      `📰 *இன்று சேகரிக்கப்பட்டவை:* ${scrapedToday} செய்திகள்`,
      `⏳ *வரிசையில் உள்ளவை (Queue):* ${pendingCount} செய்திகள்`,
      `✅ *அனுப்பப்பட்டவை (Sent):* ${sentCount} செய்திகள்`,
      `🌐 *செயல்படும் செய்தி தளங்கள்:* ${activeSources}`,
      `👥 *செயல்படும் WhatsApp குரூப்கள்:* ${activeGroups}`,
      '',
      `🔗 *குரூப் லிங்க்:* ${currentLink}`,
      '',
      '_மேலும் கட்டளைகளுக்கு "menu" என அனுப்பவும்._'
    ].join('\n');

    await sendReply(replyTarget, report, session);
    return;
  }

  // 3. PENDING QUEUE (Option 2)
  if (lower === '2' || lower === 'pending' || lower.includes('நிலுவை')) {
    const pendingItems = db.prepare(`
      SELECT id, tamil_headline, source_id FROM news 
      WHERE status = 'pending' 
      ORDER BY id ASC LIMIT 5
    `).all();

    if (pendingItems.length === 0) {
      await sendReply(replyTarget, '✅ தற்போது வரிசையில் எந்த செய்தியும் இல்லை (Queue is empty). புதிய செய்திகளை எடுக்க "scrape" என அனுப்பவும்.', session);
      return;
    }

    const listText = pendingItems.map((n, i) => `${i + 1}️⃣ *#${n.id}:* ${n.tamil_headline}`).join('\n\n');
    const msg = [
      `📰 *வரிசையில் உள்ள நிலுவைச் செய்திகள் (${pendingItems.length} காட்டப்படுகிறது):*`,
      '',
      listText,
      '',
      '👉 _அடுத்த செய்தியை அனுப்ப "send" என அனுப்பவும்._'
    ].join('\n');

    await sendReply(replyTarget, msg, session);
    return;
  }

  // 4. CRON STATUS (Option 3)
  if (lower === '3' || lower === 'cron' || lower.includes('cron & system')) {
    const { getScheduleSettings } = require('./cron');
    const settings = getScheduleSettings();
    const logs = db.prepare('SELECT * FROM cron_logs ORDER BY id DESC LIMIT 4').all();
    const logText = logs.map(l => {
      const timeStr = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Colombo',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true
      }).format(new Date(l.created_at));
      return `• *${l.job_type}* [${l.status}]: ${l.message || ''} (${timeStr})`;
    }).join('\n');

    const nextScrapeStr = settings.nextScraperRunTime
      ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Colombo', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(settings.nextScraperRunTime))
      : 'அட்டவணைப்படுத்தப்படுகிறது...';

    const nextBroadcastStr = settings.nextBroadcastRunTime
      ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Colombo', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(settings.nextBroadcastRunTime))
      : 'அட்டவணைப்படுத்தப்படுகிறது...';

    const msg = [
      '⏱️ *தானியங்கி பணிகளின் நிலை (Cron Jobs & Timers):*',
      `• *Scraper சுழற்சி:* ஒவ்வொரு ${settings.scraperMinutes} நிமிடங்களுக்கும் (${(settings.scraperMinutes / 60).toFixed(1)} மணிநேரம்)`,
      `  ↳ அடுத்த சேகரிப்பு: *${nextScrapeStr}*`,
      `• *WhatsApp Broadcast:* ஒவ்வொரு ${settings.broadcastMinutes} நிமிடங்களுக்கும்`,
      `  ↳ அடுத்த பிராட்காஸ்ட்: *${nextBroadcastStr}*`,
      `• *குரூப் தாமத இடைவெளி:* ${settings.groupDelaySeconds} நொடிகள் (Anti-Ban)`,
      '',
      '📋 *சமீபத்திய பணிகள் வரலாறு (SLST):*',
      logText || 'பதிவுகள் இல்லை.',
      '',
      `WAHA Session: *${session}* (Active)`
    ].join('\n');

    await sendReply(replyTarget, msg, session);
    return;
  }

  // 5. TRIGGER SCRAPER (Option 4)
  if (lower === '4' || lower === 'scrape' || lower.includes('சேகரி')) {
    await sendReply(replyTarget, '🚀 *Scraper இயக்கப்பட்டது!* செய்தித் தளங்களிலிருந்து செய்திகள் சேகரிக்கப்பட்டுத் தமிழாக்கப்படுகின்றன. தயவுசெய்து சிறிது நேரம் காத்திருக்கவும்...', session);

    const { runScraperJob } = require('./scraper');
    runScraperJob().then(res => {
      const count = typeof res === 'object' ? res.totalNew : res;
      let textMsg = `✅ *Scraping முடிந்தது!* ${count} புதிய செய்திகள் சேகரிக்கப்பட்டு வரிசையில் சேர்க்கப்பட்டன.`;
      if (res.breakdown && Array.isArray(res.breakdown)) {
        textMsg += '\n\n📊 *தளங்கள் வாரியான செய்தி விவரம்:*' + res.breakdown.map(b => `\n• ${b.name}: ${b.count} செய்திகள்`).join('');
      }
      sendReply(replyTarget, textMsg, session);
    }).catch(err => {
      sendReply(replyTarget, `❌ Scraper பிழை: ${err.message}`, session);
    });
    return;
  }

  // 6. TRIGGER BROADCAST (Option 5)
  if (lower === '5' || lower === 'send' || lower.includes('அனுப்பு')) {
    const nextItem = db.prepare(`SELECT * FROM news WHERE status = 'pending' ORDER BY id ASC LIMIT 1`).get();
    if (!nextItem) {
      await sendReply(replyTarget, 'ℹ️ அனுப்ப எந்த செய்தியும் வரிசையில் இல்லை. "scrape" என அனுப்பி புதிய செய்திகளைச் சேகரிக்கவும்.', session);
      return;
    }

    await sendReply(replyTarget, `📢 *செய்தி #${nextItem.id} பிராட்காஸ்ட் செய்யப்படுகிறது:*\n"${nextItem.tamil_headline}"\n\n45 நொடிகள் தாமத இடைவெளியில் குரூப்களுக்கு அனுப்பப்படுகிறது...`, session);

    const { broadcastNewsItem } = require('./waha');
    broadcastNewsItem(nextItem, session).then(res => {
      sendReply(replyTarget, `✅ *பிராட்காஸ்ட் முடிந்தது!* ${res.count || 0} குரூப்களுக்கு வெற்றிகரமாக அனுப்பப்பட்டது.`, session);
    }).catch(err => {
      sendReply(replyTarget, `❌ பிராட்காஸ்ட் பிழை: ${err.message}`, session);
    });
    return;
  }

  // 7. CLEANUP OLD IMAGES (Option 6)
  if (lower === '6' || lower === 'clean' || lower === 'cleanup' || lower.includes('படங்களை நீக்கு') || lower.includes('க்ளீன்')) {
    await sendReply(replyTarget, '🧹 4 நாட்களுக்கு முந்தைய பழைய படங்களை நீக்கும் பணி தொடங்குகிறது...', session);
    const { cleanupOldImages } = require('./cleanup');
    cleanupOldImages().then(res => {
      if (res.success) {
        sendReply(replyTarget, `✅ *படங்கள் சுத்திகரிப்பு முடிந்தது!*\n• நீக்கப்பட்டவை: ${res.deletedFiles} படங்கள்\n• மீட்கப்பட்ட Disk Space: ${res.freedMB} MB`, session);
      } else {
        sendReply(replyTarget, `❌ Cleanup பிழை: ${res.error}`, session);
      }
    }).catch(err => {
      sendReply(replyTarget, `❌ Cleanup பிழை: ${err.message}`, session);
    });
    return;
  }

  // 8. CHANGE GROUP INVITE LINK
  if (lower.startsWith('link ') || lower.startsWith('லிங்க் ')) {
    const newLink = text.replace(/^(link|லிங்க்)\s+/i, '').trim();
    if (newLink.startsWith('http')) {
      setJoinGroupLink(newLink);
      await sendReply(replyTarget, `✅ *Group Invite Link வெற்றிகரமாக மாற்றப்பட்டது!*\n👉 ${newLink}\n\nஇனி அனுப்பப்படும் அனைத்துச் செய்திகளிலும் இந்த புதிய லிங்க் இணைக்கப்படும்.`, session);
    } else {
      await sendReply(replyTarget, '⚠️ தவறான லிங்க் வடிவம். "link https://chat.whatsapp.com/..." என அனுப்பவும்.', session);
    }
    return;
  }

  // Unrecognized command
  await sendReply(replyTarget, '❓ புரியாத கட்டளை. வழிகாட்டலுக்கு *"menu"* அல்லது *"1"* என அனுப்பவும்.', session);
}

module.exports = {
  getAdminNumber,
  setAdminNumber,
  getJoinGroupLink,
  setJoinGroupLink,
  handleWebhookEvent,
  sendReply,
  sendAdminPoll
};
