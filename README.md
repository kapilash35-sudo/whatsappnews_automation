# 🇱🇰 KH Flash News Tamil — Automated Sri Lankan News & WhatsApp Broadcasting Platform

An end-to-end, AI-powered Sri Lankan news aggregation, Tamil localization, copyright-safe image branding, and anti-ban WhatsApp broadcasting platform.

The system continuously monitors leading Sri Lankan news portals across **Sinhala, Tamil, and English**, filters for today's genuine news, translates and formats stories into natural **Sri Lankan journalistic Tamil**, detects urgent **Breaking News** via low-token AI tool calling, blocks cross-source duplicates before dispatch, brands news photos, and broadcasts updates to WhatsApp groups using randomized human-like timing.

---

## 🎯 What This Project Is Used For

- **Automated 24/7 Tamil Newsroom:** Collects news from multiple Sri Lankan portals in Sinhala, Tamil, and English and delivers clean, unified Sri Lankan Tamil news updates without manual copy-pasting.
- **Instant Breaking News Alerts:** Detects high-impact breaking stories (exam results, exciting cricket match finishes, fuel/tariff changes, weather alerts, public holidays, major verdicts) within minutes and fast-tracks them ahead of the regular queue while alerting the Admin on WhatsApp.
- **Zero Duplicate Spam Across Portals:** Prevents the same real-world story reported by multiple websites from being sent repeatedly to WhatsApp groups.
- **Anti-Ban Safe WhatsApp Distribution:** Uses randomized min–max broadcast intervals, group-to-group jitter, and typing presence simulation so automated broadcasts mimic natural human behavior.

---

## 🏗️ System Architecture & Workflow

```text
[ Sri Lankan News Portals (Sinhala • Tamil • English) ]
   (Ada Derana, Virakesari, Hiru News, Tamilwin, NewsFirst, Battinews)
                          │
        ┌─────────────────┴─────────────────┐
        ▼                                   ▼
[ Breaking AI Watcher (12m) ]     [ Full Scraper Cycle (Configurable) ]
• Headlines-only lightweight scan • Direct fetch + Google Proxy Gateway
• 1-batch Low-Token AI Tool Call    (auto-bypass for 403 WAF portals)
• Flags urgent breaking stories   • Today-only filter (Asia/Colombo)
• Priority Queue Jump + Admin     • Dynamic per-site limit (Dashboard)
  WhatsApp Notification           • Boilerplate & Ad filtering
        │                                   │
        └─────────────────┬─────────────────┘
                          ▼
   [ Gemini AI Localization & Script Purity Engine ]
   • 5-Model Auto-Rotation (handles 429/503 spikes automatically)
   • Sinhala / English ➔ Formal Sri Lankan Media Tamil
   • Built-in SL Journalistic Glossary & Foreign-Script Repair
   • Mobile-friendly 2–3 line paragraph formatting + colon time format
                          │
                          ▼
   [ Sharp Image Watermarking & MinIO Object Storage ]
   • Downloads article/OG image & composites branded footer banner
   • Renders crisp Tamil & Latin typography + BREAKING badge
   • Stores locally & mirrors to MinIO S3 (auto-cleaned after 4 days)
                          │
                          ▼
   [ SQLite Database + AI Dispatched Memory (4-Day Rolling Cache) ]
   • `news` (Pending, Sent, Skipped, Priority `is_breaking`)
   • `dispatched_news_memory` (auto-purged after 4 days)
   • `cron_logs` (permanent continuous daily scraper history)
                          │
                          ▼
   [ Pre-Broadcast AI Tool-Calling Gatekeeper ]
   • Compares candidate against `dispatched_news_memory`
   • Blocks cross-source duplicates (`skipped` + Tamil reason shown in UI)
   • Hard Guard: blocks untranslated/fallback text from ever sending
                          │
                          ▼
   [ Randomized Anti-Ban Broadcaster (WAHA Engine) ]
   • Priority Order: Breaking News first (`is_breaking DESC, id ASC`)
   • Random Min–Max Queue Gap (e.g., 7–20 mins) + 3m Breaking Cooldown
   • Inter-group delay + random jitter + "Composing..." simulation
   • Appends Channel Copyright, News Date & Group Invite Link
                          │
                          ▼
   [ Target WhatsApp Groups & Admin WhatsApp Bot ]
```

---

## ✨ Complete Feature List

### 1. Multi-Source Web Scraping & Proxy Gateway (`backend/services/scraper.js`)
- **Multi-Lingual Portals:** Supports Tamil (`ta`), Sinhala (`si`), and English (`en`) Sri Lankan news sources.
- **Automatic Google Proxy Gateway:** Automatically routes WAF-protected portals (e.g., 403-blocked sites) through `.translate.goog` while keeping direct fetching for open portals and restoring clean canonical URLs in the database and WhatsApp messages.
- **Today-Only Date Filter (`Asia/Colombo`):** Extracts JSON-LD (`datePublished`), `meta` tags, and article timestamps before stripping page boilerplate, and skips yesterday's or older articles.
- **Previous-Day Queue Auto-Expire:** Automatically expires stale `pending` articles from previous days at broadcast time so old backlog is never sent on a new day.
- **Dynamic Scrape Limit:** Configure how many latest articles to inspect per website (`1–50`, default `6`) live from the dashboard.
- **Ad & Boilerplate Filtering:** Removes non-news links, external ad redirects, and website header/footer noise (`Share Post`, comment counters, etc.).

### 2. Low-Token AI Tool-Calling Breaking News Watcher (`backend/services/gemini.js`, `scraper.js`)
- **Headlines-Only Batch Triage:** Every 12 minutes, scans only unseen headlines across active portals (0 Gemini tokens used if no new headlines exist).
- **Autonomous AI Selection:** Uses Gemini Function Calling (`select_breaking_news`) to identify genuine breaking stories (exam results, thrilling cricket wins, disasters, fare/fuel updates, holidays, major court verdicts) without relying on a rigid keyword list.
- **Priority Queue & Tagging:** Marks selected stories with `is_breaking = 1`, prefixes `🚨 BREAKING NEWS | ...`, and jumps them to the front of the broadcast queue (`ORDER BY is_breaking DESC, id ASC`).
- **Anti-Ban Cooldown:** Enforces at least a 3-minute gap from the last broadcast and caps fast-tracked alerts at 2 per hour.
- **Instant Admin Alert:** Sends a WhatsApp notification directly to the Admin's configured phone number with the headline, AI urgency reason, and live dispatch status.

### 3. Multi-Model Gemini AI Translation & Script Purity (`backend/services/gemini.js`)
- **5-Model Auto-Rotation:** Automatically rotates across fallback Gemini models if any model returns `429` (quota) or `503` (high demand).
- **Sri Lankan Media Tamil Standard:** Uses a curated Sinhala-to-Tamil journalistic glossary for local names, places, and economic/legal terms.
- **Foreign-Script Repair & JSON Auto-Retry:** Detects if any Sinhala or non-Tamil Indic characters leak into a translation and automatically triggers an AI repair pass; if a JSON response is truncated or malformed, automatically retries with a fallback model.
- **Queue Unblock Auto-Advance:** If an article still fails translation after retries, it is safely skipped (`Broadcast Guard`) and the broadcaster immediately advances to the next pending item instead of stalling the queue.
- **WhatsApp Readability Formatting:** Breaks long text into crisp 2–3 line paragraphs and normalizes time expressions to `HH:MM` colon format.

### 4. Pre-Broadcast AI Tool-Calling Duplicate Gatekeeper (`backend/services/gemini.js`, `waha.js`)
- **Persistent AI Memory (`dispatched_news_memory`):** Stores concise summaries of broadcasted stories so the AI remembers what was already sent.
- **4-Day Rolling Auto-Cleanup:** Automatically purges memory entries older than 4 days to keep AI context lightweight and fast.
- **Tool-Calling Verification:** Before dispatching any pending item, Gemini calls `search_dispatched_news_memory` / `record_broadcast_decision` to check if the same real-world event was already sent from another portal.
- **Dashboard Visibility & Override:** Skipped duplicates appear in the dashboard with the matched sent story ID and Tamil explanation, plus a **"Force Send"** option if an admin wants to override.
- **Broadcast Concurrency Mutex & In-Flight Lock:** Serializes all broadcasts (`withBroadcastLock`), tracks in-flight article IDs, and re-verifies live DB status before sending so Breaking Watcher and Random Timer can never double-send the same article.
- **Untranslated Content Hard Guard:** Blocks any untranslated or fallback item from ever being sent to WhatsApp groups.

### 5. Anti-Ban WhatsApp Engine & Admin Bot (`backend/services/waha.js`, `cron.js`, `adminBot.js`)
- **Min–Max Random Broadcast Gap:** Instead of fixed robotic intervals, each next broadcast is scheduled at a random delay between configurable **Min** (default `7 mins`) and **Max** (e.g., `20 mins`) bounds.
- **Randomized Group Delay:** Adds random jitter on top of the configured inter-group pause when broadcasting to multiple groups.
- **Footer Metadata:** Appends the channel copyright, formatted Sri Lankan news date (`DD-MM-YYYY`), and dynamic group invite link.
- **Fast QR Pairing & Session Manager:** Starts/monitors WAHA sessions and serves QR codes directly on the dashboard.
- **Interactive Admin WhatsApp Bot:** Allows the configured Admin phone number to query stats and interact with the system via WhatsApp.

### 6. Image Watermarking & Storage (`backend/services/watermark.js`, `minio.js`, `cleanup.js`)
- **Branded Overlay Banner:** Uses `sharp` + SVG with Tamil & Latin fonts to composite a red-and-white channel banner, circular logo, live tagline, and `BREAKING` badge onto news images.
- **MinIO S3 + Local Storage:** Saves processed images locally and mirrors them to MinIO object storage.
- **4-Day Auto-Cleanup:** Scheduled daily cleanup purges processed images and `dispatched_news_memory` records older than 4 days while preserving permanent `cron_logs` scraper history.

### 7. 4-Tab Control Dashboard (`frontend/`)
- **📊 Overview:** Live KPIs (`Today's Scraped`, `Broadcast Queue`, `Sent to WhatsApp`, `🚨 Breaking Alerts`, `AI Skipped Duplicates`, `Active Websites`, `Enabled Groups`), Quick Operations buttons (`Run Scraper Now`, `Run Breaking AI Watcher`, `Broadcast Next Pending`, `AI Scan Queue Duplicates`, `Clean Old Images`), AI-Detected Breaking News table, AI-Skipped Duplicates table, and permanent Continuous Daily Scraper History with per-website breakdown.
- **💬 WhatsApp & Bot:** Session configuration, fast QR code viewer, Admin phone setup, Group invite link editor, dynamic **Scrape Limit**, **Min/Max Random Broadcast Gap**, **Scraper Interval**, and **Group Anti-Ban Delay** controls, plus WhatsApp group sync and enable/disable toggles.
- **📰 News Feed & Queue:** Filterable feed (`All`, `🚨 Breaking`, `Pending`, `Sent`, `Skipped`) with watermarked previews, AI skip/breaking reasons, manual **Send Now**, **Skip**, and **Force Send** actions.
- **⚙️ Sources:** Add, enable/disable, or delete Sri Lankan news portals with language tags (`ta`, `si`, `en`).

---

## 📁 Folder Structure

```text
my_company_2/
├── backend/
│   ├── assets/              # Official channel logo assets
│   ├── config/
│   │   └── database.js      # SQLite schema, migrations & default settings/sources
│   ├── routes/
│   │   ├── api.js           # Dashboard REST API (metrics, news, breaking scan, logs, settings)
│   │   └── whatsapp.js      # WAHA session, QR, groups & webhook routes
│   ├── services/
│   │   ├── adminBot.js      # Interactive Admin WhatsApp bot & dynamic settings helpers
│   │   ├── cleanup.js       # 4-day image & dispatched memory cleanup service
│   │   ├── cron.js          # Dynamic schedulers (Scraper, Breaking Watcher, Min–Max Random Broadcaster)
│   │   ├── gemini.js        # 5-model AI translation, script repair, tool-calling duplicate & breaking checks
│   │   ├── minio.js         # MinIO S3 object storage integration
│   │   ├── scraper.js       # Multi-portal scraper, Google Proxy Gateway & Breaking Watcher
│   │   ├── waha.js          # WAHA client, anti-ban dispatcher & Admin breaking alerts
│   │   └── watermark.js     # Sharp SVG banner & logo image branding engine
│   └── server.js            # Express server & scheduler bootstrap
├── frontend/
│   ├── index.html           # 4-tab dashboard UI
│   ├── style.css            # Clean Red & White UI styling
│   ├── app.js               # Dashboard AJAX, live QR polling, filters & dynamic settings
│   └── processed_images/    # Watermarked news images
├── database/
│   ├── schema.sql           # SQLite schema reference
│   └── news_system.db       # Local SQLite database (auto-created on startup)
├── docker/                  # WAHA patches & Docker support files
├── firecrawl/               # Optional Firecrawl scraping engine
├── docker-compose.yml       # Docker services configuration
├── .env.example             # Environment variable template
├── package.json             # Dependencies & scripts
└── README.md                # Project documentation
```

---

## 🚀 Setup & Running Locally

### 1. Prerequisites
- **Node.js** `v18+` (recommended `v20+`)
- **Docker & Docker Compose** (for WAHA WhatsApp HTTP API & optional MinIO)
- **Google Gemini API Key** from [Google AI Studio](https://aistudio.google.com/)
- System Tamil/Latin fonts (`fonts-noto-core`, `fonts-taml` / `Lohit Tamil`, `DejaVu Sans`) on Linux servers so watermark banners render Tamil text cleanly.

### 2. Install Dependencies
```bash
npm install
```

### 3. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your own values:
```env
PORT=5000
WAHA_BASE_URL=http://localhost:3001
WAHA_SESSION=your_session_name
WAHA_API_KEY=your_waha_api_key
GEMINI_API_KEY=YOUR_GEMINI_API_KEY_HERE
GEMINI_MODEL=gemini-robotics-er-2-preview
TIMEZONE=Asia/Colombo
SCRAPE_LIMIT_PER_SOURCE=6
GROUP_BROADCAST_DELAY_SEC=45
JOIN_GROUP_LINK=https://chat.whatsapp.com/your-invite-code
CHANNEL_NAME="KH FLASH NEWS TAMIL"
```

### 4. Start Services
```bash
# Start WAHA container
docker compose up -d

# Start backend & dashboard
npm start
```
Open `http://localhost:5000` in your browser to pair WhatsApp via QR code, sync your target groups, and adjust your scraping and random broadcast intervals.
