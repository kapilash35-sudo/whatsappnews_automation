-- SQLite Database Schema for Sri Lankan News Automation & WhatsApp Broadcasting Hub

-- 1. News Sources Configuration
CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  language TEXT NOT NULL CHECK(language IN ('ta', 'si', 'en')),
  is_active INTEGER DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 2. News Articles & Processed Content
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

-- 3. WhatsApp Target Groups
CREATE TABLE IF NOT EXISTS target_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  is_active INTEGER DEFAULT 1,
  last_sent_at DATETIME
);

-- 4. Background Job & Cron Execution History
CREATE TABLE IF NOT EXISTS cron_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_type TEXT NOT NULL,
  status TEXT NOT NULL,
  message TEXT,
  details TEXT,
  items_processed INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 5. System Configuration Settings (e.g. active WhatsApp session name)
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
INSERT OR IGNORE INTO settings (key, value) VALUES ('waha_session', 'kh_flash_news');
INSERT OR IGNORE INTO settings (key, value) VALUES ('scraper_interval_minutes', '90');
INSERT OR IGNORE INTO settings (key, value) VALUES ('broadcast_interval_minutes', '15');
INSERT OR IGNORE INTO settings (key, value) VALUES ('group_delay_seconds', '45');
