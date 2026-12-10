const axios = require('axios');
const cheerio = require('cheerio');
const http = require('http');
const https = require('https');
const db = require('../config/database');
const { isDuplicateNews, processNewsWithGemini, identifyBreakingHeadlinesWithTools } = require('./gemini');
const { watermarkNewsImage } = require('./watermark');

// Force IPv4 to avoid ENETUNREACH / ETIMEDOUT on sites with broken IPv6 (e.g. Hiru News)
const httpAgent = new http.Agent({ family: 4, keepAlive: true });
const httpsAgent = new https.Agent({ family: 4, keepAlive: true });

function getTodayInSriLanka() {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' });
  return formatter.format(new Date()); // e.g. "2026-11-19"
}

/**
 * Resolves a transparent Google Web Proxy URL for portals protected by CloudFront WAF (Ada Derana & Virakesari)
 */
function getGoogleProxyUrl(targetUrl, lang = 'ta') {
  try {
    const u = new URL(targetUrl);
    const proxiedHost = u.hostname.replace(/\./g, '-') + '.translate.goog';
    const params = new URLSearchParams(u.search);
    params.set('_x_tr_sl', 'auto');
    params.set('_x_tr_tl', lang);
    return `https://${proxiedHost}${u.pathname}?${params.toString()}`;
  } catch {
    return targetUrl;
  }
}

/**
 * Strips .translate.goog artifacts to restore clean canonical original URL for storage and WhatsApp link
 */
function cleanProxiedUrl(url) {
  try {
    if (!url || !url.includes('.translate.goog')) return url;
    const u = new URL(url);
    const originalHost = u.hostname.replace('.translate.goog', '').replace(/-/g, '.');
    const params = new URLSearchParams(u.search);
    for (const key of Array.from(params.keys())) {
      if (key.startsWith('_x_tr_')) {
        params.delete(key);
      }
    }
    const query = params.toString() ? `?${params.toString()}` : '';
    return `https://${originalHost}${u.pathname}${query}`;
  } catch {
    return url;
  }
}

/**
 * Fast HTML fetcher with standard browser User-Agent, automatic Google Proxy Gateway for 403 WAF-blocked portals,
 * and rate-limit backoff handling.
 */
async function fetchHtml(url, lang = 'ta', retries = 2) {
  let targetUrl = url;
  const isCloudFrontBlocked = url.includes('adaderana.lk') || url.includes('virakesari.lk');
  if (isCloudFrontBlocked) {
    targetUrl = getGoogleProxyUrl(url, lang);
  }

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await axios.get(targetUrl, {
        httpAgent,
        httpsAgent,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9,ta;q=0.8,si;q=0.7'
        },
        timeout: 15000
      });
      return res.data;
    } catch (err) {
      const status = err.response?.status;
      // If direct fetch hit 403 WAF, automatically fallback to Google Proxy Gateway
      if ((status === 403 || err.message.includes('403')) && !targetUrl.includes('.translate.goog')) {
        targetUrl = getGoogleProxyUrl(url, lang);
        console.log(`[Scraper 403 Fallback] Routing ${url} via Google Proxy Gateway...`);
        continue;
      }
      // If Google Proxy encounters 429 (burst rate limit), pause and retry
      if (status === 429 && attempt < retries) {
        console.log(`[Scraper 429 Delay] Proxy rate limit reached. Pausing 3s before retry (${attempt + 1}/${retries})...`);
        await new Promise(r => setTimeout(r, 3000));
        continue;
      }
      if (attempt === retries) throw err;
    }
  }
}

/**
 * Optional Firecrawl scrape integration
 */
async function scrapeWithFirecrawl(url) {
  const firecrawlUrl = process.env.FIRECRAWL_API_URL || 'http://localhost:3002/v1/scrape';
  try {
    const res = await axios.post(firecrawlUrl, {
      url: url,
      elements: ['title', 'content', 'metadata']
    }, { timeout: 20000 });
    return res.data?.data || null;
  } catch (err) {
    console.warn(`[Firecrawl API unavailable or failed for ${url}]:`, err.message);
    return null;
  }
}

/**
 * Extracts and normalizes article publication date (YYYY-MM-DD) from metadata, time tags, or content
 */
function extractArticleDate(publishedTime, content, title) {
  const combined = `${publishedTime || ''} ${title || ''} ${(content || '').slice(0, 300)}`;

  // 1. Check ISO pattern: YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = combined.match(/\b(20\d{2})[-/](0[1-9]|1[0-2])[-/](0[1-9]|[12]\d|3[01])\b/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  // 2. Check DD-MM-YYYY or DD/MM/YYYY
  const dmyMatch = combined.match(/\b(0[1-9]|[12]\d|3[01])[-/](0[1-9]|1[0-2])[-/](20\d{2})\b/);
  if (dmyMatch) {
    return `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
  }

  // 3. Check English month format: "19 Nov, 2026", "20 November 2026", "Nov 19, 2026"
  const months = {
    jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
    jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12'
  };
  const m1 = combined.match(/\b(0?[1-9]|[12]\d|3[01])\s+([A-Za-z]{3,9})[,\s]+(20\d{2})\b/i);
  if (m1) {
    const d = m1[1].padStart(2, '0');
    const mon = m1[2].slice(0, 3).toLowerCase();
    const y = m1[3];
    if (months[mon]) return `${y}-${months[mon]}-${d}`;
  }
  const m2 = combined.match(/\b([A-Za-z]{3,9})\s+(0?[1-9]|[12]\d|3[01])[,\s]+(20\d{2})\b/i);
  if (m2) {
    const mon = m2[1].slice(0, 3).toLowerCase();
    const d = m2[2].padStart(2, '0');
    const y = m2[3];
    if (months[mon]) return `${y}-${months[mon]}-${d}`;
  }

  return null;
}

/**
 * Strict advertisement and non-news URL/text filter
 */
function isAdvertisementOrInvalidUrl(url, text, sourceUrl) {
  try {
    const cleanUrl = cleanProxiedUrl(url);
    const parsed = new URL(cleanUrl);
    const srcParsed = new URL(sourceUrl);

    // 1. Strict domain check: Discard links redirecting to third-party domains (e.g. lankasri.com on tamilwin.com)
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const srcHost = srcParsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host.includes(srcHost) && !srcHost.includes(host)) {
      return true; // External domain or ad network!
    }

    // 2. Blacklisted URL paths and query parameters
    const lowerPath = (parsed.pathname + parsed.search).toLowerCase();
    const blacklistPaths = [
      '/contact', '/about', '/privacy', '/terms', '/advertise', '/advertising',
      '/ads', '/promo', '/sponsor', '/deals', '/shop', '/store', '/market',
      '/matrimonial', '/classified', '/jobs', '/vacancy', '/e-paper', '/epaper',
      '/subscribe', '/feedback', '/complaints', '/disclaimer', '/gallery',
      '/video', '/videos', '/login', '/register', '/user', '/author',
      '/category', '/tag', '/section', '/archive'
    ];

    for (const bp of blacklistPaths) {
      if (lowerPath === bp || lowerPath.startsWith(bp + '/') || lowerPath.includes(bp)) {
        return true;
      }
    }

    // 3. Blacklisted title/anchor keywords
    const lowerText = text.toLowerCase();
    const blacklistKeywords = [
      'contact us', 'about us', 'privacy policy', 'terms of', 'advertise with',
      'தொடர்பு', 'எங்களைப்பற்றி', 'விளம்பரம்', 'விளம்பரங்கள்', 'வணிக விளம்பரம்',
      'matrimonial', 'classifieds', 'buy & sell', 'deals & offers', 'shopping',
      'job vacancies', 'வேலைவாய்ப்பு'
    ];

    for (const kw of blacklistKeywords) {
      if (lowerText.includes(kw)) {
        return true;
      }
    }

    return false;
  } catch {
    return true;
  }
}

/**
 * Collects clean candidate article links from a news source homepage
 */
async function collectCandidateLinks(source) {
  const html = await fetchHtml(source.url, source.language);
  const $ = cheerio.load(html);
  const candidateLinks = [];

  $('a').each((_, el) => {
    const href = $(el).attr('href');
    const text = $(el).text().replace(/\s+/g, ' ').trim();

    if (href && text.length >= 18 && !href.startsWith('#') && !href.startsWith('javascript:')) {
      let fullUrl = href;
      try {
        fullUrl = href.startsWith('http') ? href : new URL(href, source.url).href;
        fullUrl = cleanProxiedUrl(fullUrl);
      } catch {
        return;
      }

      const isNotHome = fullUrl !== source.url && fullUrl !== `${source.url}/`;
      if (isNotHome && !isAdvertisementOrInvalidUrl(fullUrl, text, source.url)) {
        if (!candidateLinks.some(c => c.url === fullUrl)) {
          candidateLinks.push({ url: fullUrl, title: text });
        }
      }
    }
  });

  return candidateLinks;
}

/**
 * Scrapes a single news source, filters for today's news, and stages it for broadcast.
 */
async function scrapeSingleWebsite(source, overrideCandidates = null) {
  const todaySL = getTodayInSriLanka();
  let addedCount = 0;

  // Dynamically read scrape limit per website from SQLite settings (0 = Paused)
  const envLimit = parseInt(process.env.SCRAPE_LIMIT_PER_SOURCE ?? '6', 10);
  let scrapeLimit = isNaN(envLimit) ? 6 : envLimit;
  try {
    const limitRow = db.prepare("SELECT value FROM settings WHERE key = 'scrape_limit_per_source'").get();
    if (limitRow && limitRow.value !== undefined && limitRow.value !== '') {
      const parsedL = parseInt(limitRow.value, 10);
      if (!isNaN(parsedL)) scrapeLimit = Math.max(0, Math.min(50, parsedL));
    }
  } catch {}

  if (!overrideCandidates && scrapeLimit === 0) {
    console.log(`[Scraper] Skipped [${source.name}] (Scrape Limit is set to 0 / Paused).`);
    return 0;
  }

  console.log(`[Scraper] Visiting [${source.name}] (${source.language.toUpperCase()}): ${source.url}`);

  try {
    const candidateLinks = overrideCandidates || await collectCandidateLinks(source);

    const itemsToProcess = overrideCandidates ? candidateLinks : candidateLinks.slice(0, scrapeLimit);
    console.log(`[Scraper] Found ${candidateLinks.length} valid article links on ${source.name}. Processing ${itemsToProcess.length}...`);
    for (const item of itemsToProcess) {
      // 1. Check if already in database
      const existing = db.prepare('SELECT id FROM news WHERE original_url = ?').get(item.url);
      if (existing) {
        continue;
      }

      // Small throttle delay between requests to prevent proxy burst rate limiting
      await new Promise(r => setTimeout(r, 1000));

      // 2. Fetch full article content
      let articleData = null;
      if (process.env.USE_FIRECRAWL === 'true') {
        articleData = await scrapeWithFirecrawl(item.url);
      }

      let imageUrl = '';
      let fullContent = '';
      let publishedTime = '';

      if (articleData && articleData.content) {
        fullContent = articleData.content;
        imageUrl = articleData.metadata?.ogImage || '';
      } else {
        const articleHtml = await fetchHtml(item.url, source.language).catch(() => null);
        if (!articleHtml) continue;

        const $art = cheerio.load(articleHtml);

        // Extract image & publication date BEFORE stripping <script> (JSON-LD) and <header>
        imageUrl = $art('meta[property="og:image"]').attr('content') ||
                   $art('meta[name="twitter:image"]').attr('content') || '';

        let jsonLdDate = '';
        $art('script[type="application/ld+json"]').each((_, el) => {
          if (jsonLdDate) return;
          const rawJson = $art(el).html() || '';
          const m = rawJson.match(/"datePublished"\s*:\s*"([^"]+)"/i);
          if (m && m[1]) jsonLdDate = m[1];
        });

        publishedTime = jsonLdDate ||
                        $art('meta[property="article:published_time"]').attr('content') ||
                        $art('meta[name="publish-date"]').attr('content') ||
                        $art('meta[property="og:updated_time"]').attr('content') ||
                        $art('time').first().attr('datetime') ||
                        $art('time').first().text().trim() ||
                        $art('.date, .post-date, .published, .date-header, abbr.published').first().text().trim() || '';

        // Strip non-content elements
        $art('script, style, iframe, noscript, nav, footer, header, .advertisement, .ads, .sidebar').remove();

        if (!imageUrl) {
          imageUrl = $art('article img').first().attr('src') || '';
        }

        // Multi-template body selector: Supports Blogger (.post-body), WordPress (.entry-content), HTML5 article, Virakesari, NewsFirst
        const mainContainer = $art('.post-body, .entry-content, article, .article-content, .news-content, .story-body, .content-detail').first();

        if (mainContainer.length > 0) {
          mainContainer.find('p, div').each((_, el) => {
            const t = $art(el).text().replace(/\s+/g, ' ').trim();
            if (t.length > 25 && !t.includes('Copyright') && !t.includes('All rights reserved')) {
              if (!fullContent.includes(t)) {
                fullContent += t + '\n\n';
              }
            }
          });

          if (fullContent.length < 80) {
            fullContent = mainContainer.text().replace(/\s+/g, ' ').trim();
          }
        }

        // Fallback to all page <p> tags if container not found
        if (fullContent.length < 80) {
          $art('p').each((_, p) => {
            const t = $art(p).text().replace(/\s+/g, ' ').trim();
            if (t.length > 25 && !t.includes('Copyright') && !t.includes('All rights reserved')) {
              fullContent += t + '\n\n';
            }
          });
        }
      }

      if (fullContent.length < 80) {
        continue;
      }

      // Clean proxied image URLs and fix relative image URLs
      if (imageUrl) {
        imageUrl = cleanProxiedUrl(imageUrl);
        if (!imageUrl.startsWith('http')) {
          try {
            imageUrl = new URL(imageUrl, source.url).href;
          } catch {
            imageUrl = '';
          }
        }
      }

      // 3. Strict Today-Only Filter: Skip any news published yesterday or earlier
      const detectedDate = extractArticleDate(publishedTime, fullContent, item.title);
      if (detectedDate && detectedDate < todaySL) {
        console.log(`[Today-Only Filter] Skipped older article (${detectedDate} < ${todaySL}): "${item.title.slice(0, 50)}..."`);
        continue;
      }
      const finalPublishedDate = (detectedDate && detectedDate === todaySL) ? detectedDate : todaySL;

      // 4. Localize & Summarize with Gemini AI (Cross-source duplicates are verified via AI Tool Calling against Dispatched Memory before WhatsApp broadcast)
      console.log(`[Gemini AI] Processing & localizing: "${item.title.slice(0, 50)}..."`);
      const geminiResult = await processNewsWithGemini(fullContent, source.language);

      // Skip if AI detected it as a commercial advertisement / promo
      if (geminiResult.is_advertisement === true) {
        console.log(`[Ad Filter] Discarded advertisement / promotional item: "${item.title.slice(0, 50)}"`);
        continue;
      }

      const isBreakingFlag = (item.isBreaking || geminiResult.is_breaking) ? 1 : 0;
      let finalHeadline = geminiResult.headline;
      if (isBreakingFlag && finalHeadline && !/BREAKING/i.test(finalHeadline)) {
        const cleanTitlePart = finalHeadline.includes('|') ? finalHeadline.split('|').slice(1).join('|').trim() : finalHeadline;
        finalHeadline = `🚨 BREAKING NEWS | ${cleanTitlePart}`;
      }

      // 5. Save to Database
      const insertStmt = db.prepare(`
        INSERT INTO news (
          source_id, original_title, original_url, original_content, language,
          image_url, tamil_headline, tamil_summary, published_date, status, is_breaking, breaking_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
      `);

      const res = insertStmt.run(
        source.id,
        item.title,
        item.url,
        fullContent,
        source.language,
        imageUrl,
        finalHeadline,
        geminiResult.body,
        finalPublishedDate,
        isBreakingFlag,
        item.breakingReason || (geminiResult.is_breaking ? 'AI detected urgent public news' : null)
      );

      const newsId = res.lastInsertRowid;

      // 6. Watermark / Brand the image
      if (imageUrl) {
        const watermarkedPath = await watermarkNewsImage(imageUrl, newsId);
        if (watermarkedPath) {
          db.prepare('UPDATE news SET watermarked_image_path = ? WHERE id = ?').run(watermarkedPath, newsId);
        }
      }

      if (item.onStaged) {
        await item.onStaged(newsId);
      }

      addedCount++;
    }

    return addedCount;
  } catch (err) {
    console.error(`[Scraper Error] Failed for source ${source.name}:`, err.message);
    return 0;
  }
}

/**
 * Runs scraper across all active sources and logs result with per-source breakdown.
 */
async function runScraperJob() {
  const sources = db.prepare('SELECT * FROM sources WHERE is_active = 1').all();
  let totalNew = 0;
  const breakdown = [];

  console.log(`====================================================`);
  console.log(`[SCRAPER CYCLE] Starting scrape across ${sources.length} active news sources`);
  console.log(`====================================================`);

  try {
    for (const src of sources) {
      try {
        const count = await scrapeSingleWebsite(src);
        totalNew += count;
        breakdown.push({
          id: src.id,
          name: src.name,
          language: src.language,
          count: count
        });
      } catch (err) {
        console.error(`[Scraper Error] Source ${src.name}:`, err.message);
        breakdown.push({
          id: src.id,
          name: src.name,
          language: src.language,
          count: 0,
          error: err.message
        });
      }
    }
  } finally {
    // ALWAYS record scraper execution history into cron_logs
    if (breakdown.length > 0) {
      const breakdownStr = breakdown.map(b => `${b.name}: ${b.count}`).join(' • ');
      const summaryMessage = `Scraped ${totalNew} articles (${breakdownStr})`;

      try {
        db.prepare(`
          INSERT INTO cron_logs (job_type, status, message, details, items_processed)
          VALUES ('SCRAPER', 'SUCCESS', ?, ?, ?)
        `).run(summaryMessage, JSON.stringify(breakdown), totalNew);
        console.log(`[SCRAPER CYCLE] Finished. Added ${totalNew} new articles.`);
        console.log(`[SCRAPER BREAKDOWN] ${breakdownStr}`);
      } catch (dbErr) {
        console.error('[Scraper Log Error]:', dbErr.message);
      }
    }
  }

  return { totalNew, breakdown };
}

/**
 * Low-Token AI Tool-Calling Breaking News Watcher:
 * 1. Scans ONLY top 4 unseen headlines from each active portal (no full article scraping yet).
 * 2. Sends unseen headlines in ONE batch to Gemini Tool Calling (`identifyBreakingHeadlinesWithTools`).
 * 3. Scrapes, translates, watermarks, notifies Admin on WhatsApp, and fast-tracks up to 2 breaking stories
 *    with an Anti-Ban 3-minute cooldown guard.
 */
async function runBreakingWatcherJob() {
  const sources = db.prepare('SELECT * FROM sources WHERE is_active = 1').all();
  const unseenCandidates = [];

  console.log(`[BREAKING WATCHER] Scanning top headlines across ${sources.length} portals...`);

  for (const src of sources) {
    try {
      const links = await collectCandidateLinks(src);
      let addedFromSrc = 0;
      for (const link of links) {
        if (addedFromSrc >= 4) break;
        const exists = db.prepare('SELECT id FROM news WHERE original_url = ?').get(link.url);
        if (!exists) {
          unseenCandidates.push({
            source: src,
            sourceName: src.name,
            title: link.title,
            url: link.url
          });
          addedFromSrc++;
        }
      }
    } catch (err) {
      console.warn(`[Breaking Watcher] Could not scan ${src.name}:`, err.message);
    }
  }

  if (unseenCandidates.length === 0) {
    console.log('[BREAKING WATCHER] No unseen headlines found (0 Gemini tokens used).');
    return { checked: 0, found: 0, breakingItems: [] };
  }

  console.log(`[BREAKING WATCHER] Evaluating ${unseenCandidates.length} unseen headlines via Low-Token AI Tool Calling...`);
  const selected = await identifyBreakingHeadlinesWithTools(unseenCandidates);

  if (!selected || selected.length === 0) {
    console.log('[BREAKING WATCHER] No urgent breaking news detected in this cycle.');
    return { checked: unseenCandidates.length, found: 0, breakingItems: [] };
  }

  const { broadcastNewsItem, notifyAdminBreakingNews } = require('./waha');
  const processedItems = [];

  // Cap at max 2 breaking items per cycle to avoid WhatsApp burst bans
  for (const pick of selected.slice(0, 2)) {
    const { candidate, reason } = pick;
    let stagedNewsId = null;

    await scrapeSingleWebsite(candidate.source, [{
      url: candidate.url,
      title: candidate.title,
      isBreaking: true,
      breakingReason: reason,
      onStaged: async (newsId) => {
        stagedNewsId = newsId;
      }
    }]);

    if (!stagedNewsId) continue;

    const newsItem = db.prepare('SELECT * FROM news WHERE id = ?').get(stagedNewsId);
    if (!newsItem) continue;

    // Anti-Ban Cooldown Check: At least 3 mins since last broadcast AND max 2 breaking broadcasts in last 60 mins
    const lastSuccess = db.prepare(`
      SELECT created_at FROM cron_logs
      WHERE job_type = 'BROADCAST' AND status = 'SUCCESS'
      ORDER BY id DESC LIMIT 1
    `).get();
    const recentBreakingCount = db.prepare(`
      SELECT COUNT(*) as cnt FROM news
      WHERE is_breaking = 1 AND status = 'sent' AND sent_at >= datetime('now', '-60 minutes')
    `).get()?.cnt || 0;

    let minutesSinceLast = 999;
    if (lastSuccess && lastSuccess.created_at) {
      const lastTime = new Date(lastSuccess.created_at.replace(' ', 'T') + 'Z').getTime();
      minutesSinceLast = (Date.now() - lastTime) / 60000;
    }

    let dispatchStatusText = '⏳ Anti-Ban Cooldown காரணமாக வரிசையில் முதலிடத்தில் உள்ளது (அடுத்த சுழற்சியில் உடனே அனுப்பப்படும்)';

    if (minutesSinceLast >= 3 && recentBreakingCount < 2) {
      console.log(`[BREAKING FAST-TRACK] Dispatching Breaking News #${newsItem.id} immediately (Last broadcast ${minutesSinceLast.toFixed(1)}m ago)...`);
      const sendRes = await broadcastNewsItem(newsItem);
      if (sendRes?.success && sendRes.count > 0) {
        dispatchStatusText = `✅ உடனடியாக ${sendRes.count} WhatsApp குழுக்களுக்கு அனுப்பப்பட்டது!`;
      } else if (sendRes?.reason) {
        dispatchStatusText = `ℹ️ நிலை: ${sendRes.reason}`;
      }
    } else {
      console.log(`[BREAKING COOLDOWN] Holding News #${newsItem.id} at top of queue (Last broadcast ${minutesSinceLast.toFixed(1)}m ago, recent breaking: ${recentBreakingCount}/2).`);
    }

    await notifyAdminBreakingNews(newsItem, reason, dispatchStatusText);
    processedItems.push({ id: newsItem.id, headline: newsItem.tamil_headline, reason, status: dispatchStatusText });
  }

  if (processedItems.length > 0) {
    db.prepare(`
      INSERT INTO cron_logs (job_type, status, message, items_processed)
      VALUES ('BREAKING_WATCHER', 'SUCCESS', ?, ?)
    `).run(`Detected ${processedItems.length} Breaking News: ${processedItems.map(p => `#${p.id}`).join(', ')}`, processedItems.length);
  }

  return { checked: unseenCandidates.length, found: processedItems.length, breakingItems: processedItems };
}

module.exports = {
  runScraperJob,
  scrapeSingleWebsite,
  runBreakingWatcherJob,
  getTodayInSriLanka
};
