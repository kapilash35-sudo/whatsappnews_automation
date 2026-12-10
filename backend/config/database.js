const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const dbDir = path.join(__dirname, '../../database');
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new Database(path.join(dbDir, 'news_system.db'));

// Execute Schema Initialization
db.exec(`
  CREATE TABLE IF NOT EXISTS sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL UNIQUE,
    language TEXT NOT NULL CHECK(language IN ('ta', 'si', 'en')),
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS news (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id INTEGER,
    original_title TEXT,
    original_url TEXT UNIQUE,
    original_content TEXT,
    language TEXT,
    image_url TEXT,
    watermarked_image_path TEXT,
    tamil_headline TEXT,
    tamil_summary TEXT,
    status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'sent', 'skipped')),
    published_date TEXT,
    scraped_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    sent_at DATETIME,
    FOREIGN KEY(source_id) REFERENCES sources(id)
  );

  CREATE TABLE IF NOT EXISTS target_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    is_active INTEGER DEFAULT 1,
    last_sent_at DATETIME
  );

  CREATE TABLE IF NOT EXISTS cron_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_type TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT,
    details TEXT,
    items_processed INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS dispatched_news_memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    news_id INTEGER UNIQUE,
    source_name TEXT,
    tamil_headline TEXT,
    ai_summary TEXT,
    published_date TEXT,
    dispatched_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

try {
  db.prepare('ALTER TABLE cron_logs ADD COLUMN details TEXT').run();
} catch {}

try {
  db.prepare('ALTER TABLE news ADD COLUMN skip_reason TEXT').run();
} catch {}

try {
  db.prepare('ALTER TABLE news ADD COLUMN matched_news_id INTEGER').run();
} catch {}

try {
  db.prepare('ALTER TABLE news ADD COLUMN is_breaking INTEGER DEFAULT 0').run();
} catch {}

try {
  db.prepare('ALTER TABLE news ADD COLUMN breaking_reason TEXT').run();
} catch {}

// Backfill only recent (last 4 days) sent news into dispatched_news_memory and purge entries older than 4 days
try {
  db.prepare(`DELETE FROM dispatched_news_memory WHERE dispatched_at < datetime('now', '-4 days')`).run();
  db.prepare(`
    INSERT OR IGNORE INTO dispatched_news_memory (news_id, source_name, tamil_headline, ai_summary, published_date, dispatched_at)
    SELECT n.id, COALESCE(s.name, 'Portal'), n.tamil_headline, SUBSTR(n.tamil_summary, 1, 600), n.published_date, COALESCE(n.sent_at, n.scraped_at)
    FROM news n
    LEFT JOIN sources s ON n.source_id = s.id
    WHERE n.status = 'sent'
      AND COALESCE(n.sent_at, n.scraped_at) >= datetime('now', '-4 days')
  `).run();
} catch (err) {
  console.warn('[Dispatched Memory Init Warning]:', err.message);
}

// Initialize default session name and dynamic timing intervals
db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('waha_session', 'kh_flash_news')`).run();
db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('scraper_interval_minutes', '150')`).run();
db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('broadcast_min_minutes', '7')`).run();
db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('broadcast_interval_minutes', '15')`).run();
db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('group_delay_seconds', '45')`).run();
db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('scrape_limit_per_source', '6')`).run();
db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('breaking_watcher_minutes', '12')`).run();

// Pre-populate leading Sri Lankan news outlets across Sinhala, Tamil, and English
const defaultSources = [
  { name: 'Ada Derana (Sinhala)', url: 'https://sinhala.adaderana.lk', language: 'si' },
  { name: 'Virakesari (Tamil)', url: 'https://www.virakesari.lk', language: 'ta' },
  { name: 'Hiru News (Sinhala)', url: 'https://www.hirunews.lk/sinhala', language: 'si' },
  { name: 'Tamilwin (Tamil)', url: 'https://www.tamilwin.com', language: 'ta' },
  { name: 'NewsFirst (English)', url: 'https://www.newsfirst.lk', language: 'en' }
];

const insertSource = db.prepare(`
  INSERT OR IGNORE INTO sources (name, url, language) VALUES (@name, @url, @language)
`);
defaultSources.forEach(s => insertSource.run(s));

module.exports = db;
