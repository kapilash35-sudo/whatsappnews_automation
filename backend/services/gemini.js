require('dotenv').config();
const axios = require('axios');
const db = require('../config/database');

function getGeminiApiKey() {
  const key = process.env.GEMINI_API_KEY;
  if (!key || key.trim() === '' || key === 'YOUR_GEMINI_API_KEY_HERE') {
    return null;
  }
  return key.trim();
}

let lastGeminiCallTime = 0;

const FALLBACK_MODEL_CHAIN = [
  'gemini-robotics-er-2-preview',
  'gemini-flash-lite-latest',
  'gemini-3.5-flash',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite'
];

async function callGemini(prompt, systemInstruction = null, retries = 5, overrideModel = null) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is missing or unconfigured in .env');
  }

  // Rate Limiter: Ensure at least 3.5s spacing between calls (stays comfortably within 15 RPM Free Tier quota)
  const now = Date.now();
  const timeSinceLast = now - lastGeminiCallTime;
  if (timeSinceLast < 3500) {
    await new Promise(r => setTimeout(r, 3500 - timeSinceLast));
  }
  lastGeminiCallTime = Date.now();

  const model = overrideModel || process.env.GEMINI_MODEL || 'gemini-robotics-er-2-preview';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const payload = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.15,
      maxOutputTokens: 2048,
      responseMimeType: 'application/json'
    }
  };

  if (systemInstruction) {
    payload.systemInstruction = {
      parts: [{ text: systemInstruction }]
    };
  }

  try {
    const res = await axios.post(endpoint, payload, { timeout: 30000 });
    const text = res.data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      throw new Error('Empty response from Gemini API');
    }
    return text.trim();
  } catch (err) {
    const status = err.response?.status;
    const errMsg = err.response?.data?.error?.message || err.message;

    // Automatic model rotation & backoff on 429 quota, 503 high demand, or transient timeouts
    if ((status === 429 || status === 503 || errMsg.includes('quota') || errMsg.includes('limit') || errMsg.includes('high demand') || errMsg.includes('timeout')) && retries > 0) {
      const currentIdx = FALLBACK_MODEL_CHAIN.indexOf(model);
      const nextModel = FALLBACK_MODEL_CHAIN[(currentIdx + 1) % FALLBACK_MODEL_CHAIN.length] || 'gemini-robotics-er-2-preview';
      console.warn(`[Gemini Temporary Delay] (${model} -> ${nextModel}) Pausing 2s before retry (retries left: ${retries})...`);
      await new Promise(r => setTimeout(r, 2000));
      return callGemini(prompt, systemInstruction, retries - 1, nextModel);
    }

    console.error(`[Gemini API Error] (${model}):`, errMsg);
    throw new Error(`Gemini API Error: ${errMsg}`);
  }
}

/**
 * Strips raw website boilerplate headers/footers ("Share Post", "on Monday, ... No comments", "Add Ada Derana on Google")
 */
function cleanRawArticleBoilerplate(text) {
  if (!text) return '';
  return text
    .replace(/^Share Post\s*/gim, '')
    .replace(/Add Ada Derana on Google(\s*Add on Google)?(\s*Share)?/gi, '')
    .replace(/on\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+[A-Za-z]+\s+\d{1,2},?\s+\d{4}\s+By\s+[^\n]+?(?:No comments|\d+\s*comments)\s*/gi, '')
    .replace(/^COLOMBO\s*\(News 1st\)\s*[;:]\s*/gim, '')
    .replace(/\bRead more\s*$/gim, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
}

/**
 * Checks if the news headline already matches recent stories scraped today.
 */
async function isDuplicateNews(newHeadline) {
  try {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date());
    const recentNews = db.prepare(`
      SELECT tamil_headline, original_title FROM news 
      WHERE DATE(scraped_at) = DATE(?) OR published_date = ?
      ORDER BY id DESC LIMIT 25
    `).all(today, today);

    if (recentNews.length === 0) return false;

    const existingList = recentNews
      .map((n, i) => `${i + 1}. ${n.tamil_headline || n.original_title}`)
      .join('\n');

    const prompt = `
Compare this NEW article headline:
"${newHeadline}"

Against today's existing headlines in Sri Lanka:
${existingList}

Question: Is this new headline reporting the exact same news story/event/incident as any of the existing headlines?
Return JSON strictly:
{"is_duplicate": true} or {"is_duplicate": false}
`;

    const raw = await callGemini(prompt);
    const parsed = JSON.parse(raw);
    return Boolean(parsed.is_duplicate);
  } catch (err) {
    console.warn('[Deduplication] Check bypassed due to error:', err.message);
    return false;
  }
}

/**
 * Translates (if Sinhala or English) and generates professional Sri Lankan Tamil news body & hook headline.
 */
async function processNewsWithGemini(articleText, sourceLanguage = 'ta') {
  const langLabel = sourceLanguage === 'si' ? 'Sinhala' : (sourceLanguage === 'en' ? 'English' : 'Tamil');
  const cleanedSourceText = cleanRawArticleBoilerplate(articleText);

  const systemInstruction = `
You are the chief editor of a premier Sri Lankan digital news media service broadcasting to WhatsApp groups.
Your duty is to produce professional, engaging, highly accurate Sri Lankan Tamil news updates.

Terminology & Language Purity rules (CRITICAL):
- Write in natural, formal Sri Lankan media Tamil (இலங்கை ஊடகத் தமிழ் நடை).
- Standard local vocabulary: கொழும்பு, பொலிஸார், ஜனாதிபதி, பிரதமர், அமைச்சரவை, பாராளுமன்றம், விசேட அறிவிப்பு, சற்றுமுன், இலங்கை ரூபா, வானிலை அவதான நிலையம், பணவீக்கம், தொழிலாளர் சட்டம், etc.
- Do NOT use robotic translation. The Tamil must sound like it was written directly by an experienced Sri Lankan journalist.
- 100% PURE TAMIL SCRIPT: NEVER leak, copy, or include ANY Sinhala (සිංහල), Telugu (తెలుగు), Bengali (বাংলা), Hindi, or Malayalam characters into the headline or body. Every single word must be written completely in Tamil script (or standard English acronyms like GMOA, GSP+, CID, ICC).
- NEVER write half-Tamil and half-Sinhala inside a word (e.g. NEVER write "அරුணி", "மாතර", "கම්கரு"). Write the complete word in pure Tamil ("அருணி", "மாத்தறை", "தொழிலாளர்").
- SRI LANKAN SINHALA-TO-TAMIL JOURNALISTIC GLOSSARY (MANDATORY):
  * "උද්ධමනය" -> ALWAYS translate as "பணவீக்கம்" (Inflation - NEVER write "உணம்" or "உமணம்").
  * "කම්කරු" / "කම්කරු නීති" -> ALWAYS translate as "தொழிலாளர்" / "தொழிலாளர் சட்டம்" (Labour laws).
  * "මාතර" -> "மாத்தறை", "ගාල්ල" -> "காலி", "හම්බන්තොට" -> "அம்பாந்தோட்டை", "කැලණිය" -> "களனி", "දළුගම" -> "தளுகம", "කඩුවෙල" -> "கடுவலை".
  * "බස්නාහිර පළාත" -> "மேல் மாகாணம்", "දකුණු පළාත" -> "தென் மாகாணம்", "මධ්‍යම පළාත" -> "மத்திய மாகாணம்", "උතුරු පළාත" -> "வட மாகாணம்", "නැගෙනහිර පළාත" -> "கிழக்கு மாகாணம்".
  * "අරුණි රණරාජා" -> "அருணி ரணராஜா", "විජිත හේරත්" -> "விஜித ஹேரத்", "හරිනි අමරසූරිය" -> "ஹரினி அமரசூரிய", "නලින්ද ජයතිස්ස" -> "நளிந்த ஜயதிஸ்ஸ".
  * "හදිසි" -> "அவசர", "විධායක" -> "நிறைவேற்று", "වෘත්තීය" / "වෘත්තීය සමිති" -> "தொழிற்சங்க", "සංකේත වැඩවර්ජනය" -> "அடையாள வேலைநிறுத்தம்", "එයාර් බස්" -> "ஏர்பஸ் (Airbus)".
- Remove all website header/footer boilerplate like "Share Post", "on Monday, ... By ... No comments", "Add Ada Derana on Google", "COLOMBO (News 1st);".

TIME FORMATTING RULE (CRITICAL):
- Never use a decimal dot for time (e.g. NEVER write "11.30" or "11." or "30 மணியளவில்").
- ALWAYS write time clearly using a colon (:) with clear time period indicators:
  * Examples: "முற்பகல் 11:30 மணி", "பிற்பகல் 03:45 மணி", "காலை 06:30 மணி", "மாலை 05:00 மணி", "இரவு 09:15 மணி".
  * If a date is mentioned, write clearly (e.g. "நவம்பர் 23" அல்லது "இன்று (23)").

HEADLINE HOOK SELECTION RULES (STRICT DIVERSITY):
- DO NOT repeatedly use "🚨 அவசர செய்தி"! Only reserve "🚨 அவசர செய்தி" for genuine life-threatening emergencies or extreme natural disasters (e.g. Tsunami, catastrophic cyclone).
- Choose the MOST RELEVANT hook and emoji matching the exact subject of the news:
  * பொலிஸ் / சோதனைகள் / கைதுகள்: "🚔 பொலிஸ் அதிரடி | ...", "🚨 கைது நடவடிக்கை | ...", "🛑 போதைப்பொருள் சுற்றிவளைப்பு | ...", "⚖️ நீதிமன்ற உத்தரவு | ...", "🔍 சிஐடி விசாரணை | ..."
  * வானிலை / மழை / புயல்: "🌧️ வானிலை அறிக்கை | ...", "⚠️ வானிலை எச்சரிக்கை | ...", "🌊 கடல்சார் அபாயம் | ...", "⛈️ சூறாவளி அபாயம் | ..."
  * விபத்துக்கள் / தீ விபத்து: "⚠️ விபத்துச் செய்தி | ...", "🔥 தீ விபத்து | ..."
  * அரசியல் / அரசாங்கம் / நாடாளுமன்றம்: "🏛️ அரசியல் களம் | ...", "📢 அரசாங்க அறிவிப்பு | ...", "🗳️ தேர்தல் களம் | ...", "📜 வரவு - செலவுத் திட்டம் | ...", "🏛️ பாராளுமன்றச் செய்தி | ..."
  * பொருளாதாரம் / விலைவாசி / நாணயம்: "💰 பொருளாதார நிலவரம் | ...", "⛽ எரிபொருள் விலை | ...", "🪙 தங்க நிலவரம் | ...", "💵 ரூபாயின் பெறுமதி | ...", "📉 விலை குறைப்பு | ...", "📈 விலை அதிகரிப்பு | ..."
  * கல்வி / தேர்வுகள்: "🎓 கல்விச் செய்தி | ...", "📝 தேர்வு முடிவுகள் | ..."
  * அத்தியாவசிய சேவைகள் / போக்குவரத்து: "⚡ மின்சார சபை அறிவிப்பு | ...", "💧 நீர் விநியோகத் தடை | ...", "🚌 போக்குவரத்து அறிவிப்பு | ..."
  * விளையாட்டு: "🏏 கிரிக்கெட் களம் | ...", "🏆 விளையாட்டுச் செய்தி | ..."
  * சர்வதேசம்: "🌍 உலக நடப்பு | ...", "🌐 சர்வதேச செய்தி | ..."
  * அறிவியல் & மருத்துவம்: "🔬 புதிய கண்டுபிடிப்பு | ...", "🏥 மருத்துவத் தகவல் | ..."
  * பொதுவான முக்கிய நிகழ்வுகள்: "⚡ சற்றுமுன் | ...", "📌 முக்கிய செய்தி | ...", "🔴 விசேட செய்தி | ...", "📢 விசேட அறிவிப்பு | ..."

Formatting requirements:
1. "headline": Catchy, topic-specific hook matching the rules above + short, impactful headline in 100% pure Tamil.
2. "body": Detailed, rich, and comprehensive Sri Lankan Tamil news report formatted for high WhatsApp reading engagement (வாசகர்கள் ஆர்வமாக வாசிக்கும் வடிவம்).
   - Content depth: Keep the FULL, rich details and background context (do not cut short the story).
   - READABILITY RULE (CRITICAL): Do NOT output 2 or 3 long, continuous paragraphs! Instead, BREAK DOWN the entire report into short, punchy 2 to 3-line snippets (ஒவ்வொரு பத்தியும் 2-3 வரிகள் மட்டுமே கொண்ட சிறு சிறு பந்திகளாக \n\n இடைவெளியுடன் உடைத்து எழுதப்பட வேண்டும்).
   - Each snippet must contain only 1 to 2 sentences (approx 2 to 3 lines on mobile WhatsApp).
   - Separate every snippet with a blank line (\n\n).
   - Standard 4-6 snippet structure:
     * Snippet 1 (2-3 lines): முதன்மையான பிரதான சம்பவம், இடம் மற்றும் நேரம் (நேரத்தை 11:30 என Colon-உடன் எழுதவும்).
     * Snippet 2 (2-3 lines): சம்பவம் எவ்வாறு நிகழ்ந்தது, பின்னணி விபரங்கள்.
     * Snippet 3 (2-3 lines): பொலிஸார், அமைச்சு அல்லது உத்தியோகபூர்வ அதிகாரிகள் வெளியிட்ட தகவல் / காரணம்.
     * Snippet 4 (2-3 lines): பாதிக்கப்பட்டோர், புள்ளிவிபரங்கள், நீதிமன்ற நடவடிக்கைகள் அல்லது பொதுமக்களுக்கான தாக்கம்.
     * Snippet 5 (2-3 lines): தற்போதைய கள நிலவரம் மற்றும் முன்னெடுக்கப்பட்டு வரும் அடுத்தகட்ட நடவடிக்கைகள்.
3. No marketing slogans or WhatsApp invite links inside this JSON (the system appends the invite link automatically).

Advertisement & Quality Filter:
- If this article is NOT a genuine news report (e.g. it is a commercial advertisement, sponsored product marketing, corporate promotion, mobile app promo, job vacancy, matrimonial ad, or website contact/about page), return STRICT JSON:
{"is_advertisement": true}
`;

  const prompt = `
Original Article (Language: ${langLabel}):
"""
${cleanedSourceText.slice(0, 3500)}
"""

Task:
Determine if this is genuine news or an advertisement.
- If it is an advertisement/promotion/contact page, return {"is_advertisement": true}.
- If it is genuine news, translate (if source is Sinhala or English) and format this into 100% pure, natural Sri Lankan Tamil news.
- Ensure ZERO Sinhala, Telugu, Bengali, or broken characters appear anywhere.
- Use a context-appropriate topic hook (e.g. 🚔 பொலிஸ் அதிரடி |, 🌧️ வானிலை அறிக்கை |, 💰 பொருளாதார நிலவரம் |, 🏛️ அரசியல் களம் | etc., and NOT always "அவசர செய்தி").
- Format all times with colon (:) such as "முற்பகல் 11:30 மணி" or "பிற்பகல் 04:00 மணி".
- Also set "is_breaking": true ONLY if this is an urgent high-public-impact breaking event (e.g. A/L or O/L exam results, school/public holidays, fuel/electricity/bus fare changes, tsunami/cyclone/flood alerts, major cricket match wins/thrilling finishes, curfews, or major arrests/verdicts); otherwise set "is_breaking": false.
Return STRICT JSON with keys "headline", "body", and "is_breaking" (or "is_advertisement": true).
`;

  try {
    let data = null;
    for (let parseAttempt = 0; parseAttempt < 2; parseAttempt++) {
      const modelOverride = parseAttempt === 0 ? null : 'gemini-3.5-flash';
      const raw = await callGemini(prompt, systemInstruction, 5, modelOverride);
      const stripped = raw.replace(/^```json/i, '').replace(/```$/i, '').trim();
      const jsonMatch = stripped.match(/\{[\s\S]*\}/);
      try {
        data = JSON.parse(jsonMatch ? jsonMatch[0] : stripped);
        break;
      } catch (jsonErr) {
        console.warn(`[Gemini JSON Parse Retry ${parseAttempt + 1}/2]:`, jsonErr.message);
        if (parseAttempt === 1) throw jsonErr;
      }
    }

    if (data.is_advertisement === true) {
      return { is_advertisement: true };
    }

    let headline = cleanRawArticleBoilerplate(data.headline || '🔴 முக்கிய செய்தி');
    let body = cleanRawArticleBoilerplate(data.body || cleanedSourceText.slice(0, 250));

    // Check if any non-Tamil Indic scripts (Sinhala, Telugu, Bengali, Devanagari, Kannada, Malayalam) leaked into the output
    const foreignIndicRegex = /[\u0D80-\u0DFF\u0C00-\u0C7F\u0980-\u09FF\u0900-\u097F\u0C80-\u0CFF\u0D00-\u0D7F]/;
    if (foreignIndicRegex.test(headline) || foreignIndicRegex.test(body)) {
      console.log('[Gemini Script Repair] Detected foreign Indic script in translation. Running AI pure-Tamil repair...');
      try {
        const repairPrompt = `
The following Tamil news translation contains some non-Tamil script letters (Sinhala/Telugu/Bengali) or broken words.
Rewrite the entire headline and body into 100% pure, complete, natural Sri Lankan Tamil words without cutting or abbreviating any names or places.

Draft Headline: ${headline}
Draft Body:
${body}

Original Source (${langLabel}) for reference:
${cleanedSourceText.slice(0, 1500)}

Return STRICT JSON: {"headline": "...", "body": "..."}
`;
        const repairedRaw = await callGemini(repairPrompt, systemInstruction, 4, 'gemini-robotics-er-2-preview');
        const repairedData = JSON.parse(repairedRaw.replace(/^```json/i, '').replace(/```$/i, '').trim());
        if (repairedData.headline && repairedData.body) {
          headline = cleanRawArticleBoilerplate(repairedData.headline);
          body = cleanRawArticleBoilerplate(repairedData.body);
        }
      } catch (repErr) {
        console.warn('[Gemini Script Repair Warning]:', repErr.message);
      }
    }

    // Final safety cleanup of any zero-width characters or orphaned combining marks
    headline = headline.replace(foreignIndicRegex, '').replace(/\s+([\u0BBE-\u0BCD])/g, '$1').replace(/\s{2,}/g, ' ').trim();
    body = body.replace(foreignIndicRegex, '').replace(/\s+([\u0BBE-\u0BCD])/g, '$1').trim();

    return {
      headline,
      body,
      is_breaking: Boolean(data.is_breaking)
    };
  } catch (err) {
    console.error('[Gemini Processing Failed]:', err.message);
    return {
      headline: `🔴 செய்தி அறிக்கை (${langLabel})`,
      body: cleanedSourceText.slice(0, 300) + '...',
      is_breaking: false
    };
  }
}

/**
 * Saves a dispatched news item's summary into the persistent AI memory table (dispatched_news_memory)
 * so future AI tool-calling checks can verify against all previously sent news.
 */
function saveDispatchedNewsMemory(newsItem) {
  try {
    let sourceName = newsItem.source_name || '';
    if (!sourceName && newsItem.source_id) {
      const src = db.prepare('SELECT name FROM sources WHERE id = ?').get(newsItem.source_id);
      if (src) sourceName = src.name;
    }
    const cleanSummary = (newsItem.tamil_summary || newsItem.original_content || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 600);

    db.prepare(`
      INSERT OR REPLACE INTO dispatched_news_memory (
        news_id, source_name, tamil_headline, ai_summary, published_date, dispatched_at
      ) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `).run(
      newsItem.id,
      sourceName || 'Portal',
      newsItem.tamil_headline || newsItem.original_title || '',
      cleanSummary,
      newsItem.published_date || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date())
    );

    // Automatically purge dispatched memory entries older than 4 days to keep AI context lightweight
    db.prepare(`DELETE FROM dispatched_news_memory WHERE dispatched_at < datetime('now', '-4 days')`).run();
  } catch (err) {
    console.warn('[Dispatched Memory Save Warning]:', err.message);
  }
}

/**
 * Helper to fetch recent dispatched news summaries from SQLite AI memory (auto-purges entries > 4 days old)
 */
function getDispatchedMemoryEntries(excludeNewsId = 0, hoursBack = 48, limit = 30) {
  try {
    // Purge expired cache older than 4 days
    db.prepare(`DELETE FROM dispatched_news_memory WHERE dispatched_at < datetime('now', '-4 days')`).run();

    // Ensure memory is synced only with sent news from the last 4 days
    db.prepare(`
      INSERT OR IGNORE INTO dispatched_news_memory (news_id, source_name, tamil_headline, ai_summary, published_date, dispatched_at)
      SELECT n.id, COALESCE(s.name, 'Portal'), n.tamil_headline, SUBSTR(n.tamil_summary, 1, 600), n.published_date, COALESCE(n.sent_at, n.scraped_at)
      FROM news n
      LEFT JOIN sources s ON n.source_id = s.id
      WHERE n.status = 'sent'
        AND COALESCE(n.sent_at, n.scraped_at) >= datetime('now', '-4 days')
    `).run();

    return db.prepare(`
      SELECT news_id as id, source_name, tamil_headline, ai_summary, published_date, dispatched_at
      FROM dispatched_news_memory
      WHERE news_id != ?
        AND dispatched_at >= datetime('now', ?)
      ORDER BY news_id DESC
      LIMIT ?
    `).all(excludeNewsId || 0, `-${Math.max(12, hoursBack)} hours`, limit);
  } catch (err) {
    console.warn('[Dispatched Memory Fetch Warning]:', err.message);
    return [];
  }
}

/**
 * Invokes Gemini API with native Tool Calling (functionDeclarations) support
 */
async function callGeminiWithTools(contents, tools, toolConfig = null, systemInstruction = null, retries = 4, overrideModel = null) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is missing or unconfigured in .env');
  }

  const now = Date.now();
  const timeSinceLast = now - lastGeminiCallTime;
  if (timeSinceLast < 3500) {
    await new Promise(r => setTimeout(r, 3500 - timeSinceLast));
  }
  lastGeminiCallTime = Date.now();

  const model = overrideModel || process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const payload = {
    contents,
    tools,
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 1024
    }
  };

  if (toolConfig) {
    payload.toolConfig = toolConfig;
  }

  if (systemInstruction) {
    payload.systemInstruction = {
      parts: [{ text: systemInstruction }]
    };
  }

  try {
    const res = await axios.post(endpoint, payload, { timeout: 25000 });
    const parts = res.data?.candidates?.[0]?.content?.parts || [];
    const fnCallPart = parts.find(p => p.functionCall);
    if (fnCallPart) {
      return { type: 'functionCall', functionCall: fnCallPart.functionCall, modelContent: res.data.candidates[0].content };
    }
    const textPart = parts.find(p => p.text);
    return { type: 'text', text: textPart ? textPart.text.trim() : '' };
  } catch (err) {
    const status = err.response?.status;
    const errMsg = err.response?.data?.error?.message || err.message;

    if ((status === 429 || status === 503 || errMsg.includes('quota') || errMsg.includes('limit') || errMsg.includes('high demand') || errMsg.includes('timeout')) && retries > 0) {
      const currentIdx = FALLBACK_MODEL_CHAIN.indexOf(model);
      const nextModel = FALLBACK_MODEL_CHAIN[(currentIdx + 1) % FALLBACK_MODEL_CHAIN.length] || 'gemini-robotics-er-2-preview';
      console.warn(`[Gemini Tool Call Delay] (${model} -> ${nextModel}) Pausing 2s before retry (retries left: ${retries})...`);
      await new Promise(r => setTimeout(r, 2000));
      return callGeminiWithTools(contents, tools, toolConfig, systemInstruction, retries - 1, nextModel);
    }

    throw new Error(`Gemini Tool Call Error: ${errMsg}`);
  }
}

/**
 * Pre-Broadcast Gatekeeper using Gemini AI Tool Calling (Function Calling):
 * 1. Exposes `search_dispatched_news_memory` and `record_broadcast_decision` tools to Gemini.
 * 2. Compares the candidate news against stored summaries of already-dispatched WhatsApp news.
 * 3. Returns structured duplicate verdict with matched news ID and Tamil explanation.
 */
async function checkPreBroadcastDuplicate(candidateNews) {
  try {
    const sentRecently = getDispatchedMemoryEntries(candidateNews.id, 48, 30);

    if (!sentRecently || sentRecently.length === 0) {
      return { isDuplicate: false };
    }

    const tools = [{
      functionDeclarations: [
        {
          name: 'search_dispatched_news_memory',
          description: 'Queries the SQLite dispatched_news_memory table to retrieve summaries of news stories already broadcasted to WhatsApp groups.',
          parameters: {
            type: 'OBJECT',
            properties: {
              hours_back: {
                type: 'INTEGER',
                description: 'Number of hours to look back in dispatched news memory (e.g. 48).'
              }
            }
          }
        },
        {
          name: 'record_broadcast_decision',
          description: 'Records the final AI verification decision on whether the candidate news story was already broadcasted to WhatsApp.',
          parameters: {
            type: 'OBJECT',
            properties: {
              is_duplicate: {
                type: 'BOOLEAN',
                description: 'True if the candidate news reports the same real-world event, incident, accident, court order, or political statement as any already-dispatched news item.'
              },
              matched_news_id: {
                type: 'INTEGER',
                description: 'The ID of the already-dispatched news item that covers the same story (if is_duplicate is true).'
              },
              reason_tamil: {
                type: 'STRING',
                description: 'Explanation in Tamil stating which previously sent news story it matches and why it is being skipped.'
              }
            },
            required: ['is_duplicate', 'reason_tamil']
          }
        }
      ]
    }];

    const memorySnapshot = sentRecently.map((n, i) =>
      `${i + 1}. [Dispatched News ID: #${n.id}] (Source: ${n.source_name || 'Portal'})\nHeadline: ${n.tamil_headline}\nSummary: ${(n.ai_summary || '').slice(0, 260)}`
    ).join('\n\n');

    const systemInstruction = `
You are an AI Editorial Gatekeeper equipped with tool calling for a Sri Lankan Tamil WhatsApp news broadcast network.
Multiple news websites (Ada Derana, Virakesari, Hiru News, Tamilwin, NewsFirst, Battinews) often publish articles about the EXACT SAME real-world event using slightly different headlines or phrasing.
Your job is to inspect the stored summaries of already-dispatched WhatsApp news and call the \`record_broadcast_decision\` tool to block any duplicate event from being dispatched a second time.
`;

    const userPrompt = `
Verify whether the following CANDIDATE NEWS has already been dispatched to WhatsApp groups.

CANDIDATE NEWS TO CHECK:
- Candidate ID: #${candidateNews.id}
- Headline: ${candidateNews.tamil_headline || candidateNews.original_title}
- Summary: ${(candidateNews.tamil_summary || candidateNews.original_content || '').slice(0, 500)}

STORED DISPATCHED NEWS MEMORY (Already Sent to WhatsApp):
${memorySnapshot}

Instructions:
- Compare the core event, incident, people involved, location, or announcement.
- Even if reported by a different news website with different wording, if it is about the SAME event/incident, set \`is_duplicate: true\`, provide the \`matched_news_id\`, and write a clear \`reason_tamil\` in Tamil.
- Call the \`record_broadcast_decision\` tool now.
`;

    let contents = [{ role: 'user', parts: [{ text: userPrompt }] }];
    let response = await callGeminiWithTools(
      contents,
      tools,
      { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['record_broadcast_decision'] } },
      systemInstruction
    );

    // Handle multi-turn tool call if model ever invokes search_dispatched_news_memory first
    if (response.type === 'functionCall' && response.functionCall.name === 'search_dispatched_news_memory') {
      const hours = response.functionCall.args?.hours_back || 48;
      const freshEntries = getDispatchedMemoryEntries(candidateNews.id, hours, 30);
      contents.push(response.modelContent);
      contents.push({
        role: 'function',
        parts: [{
          functionResponse: {
            name: 'search_dispatched_news_memory',
            response: { dispatched_news: freshEntries }
          }
        }]
      });
      response = await callGeminiWithTools(
        contents,
        tools,
        { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['record_broadcast_decision'] } },
        systemInstruction
      );
    }

    if (response.type === 'functionCall' && response.functionCall.name === 'record_broadcast_decision') {
      const args = response.functionCall.args || {};
      if (args.is_duplicate === true) {
        return {
          isDuplicate: true,
          matchedId: args.matched_news_id || null,
          reason: args.reason_tamil || 'ஏற்கனவே வாட்ஸ்அப்பில் பகிரப்பட்ட அதே செய்தி நிகழ்வு'
        };
      }
      return { isDuplicate: false };
    }

    // Fallback if plain JSON text was returned
    if (response.text) {
      const cleanJson = response.text.replace(/^```json/i, '').replace(/```$/i, '').trim();
      const data = JSON.parse(cleanJson);
      if (data.is_duplicate === true) {
        return {
          isDuplicate: true,
          matchedId: data.matched_news_id || data.matched_id || null,
          reason: data.reason_tamil || data.reason || 'ஏற்கனவே வாட்ஸ்அப்பில் பகிரப்பட்ட அதே செய்தி நிகழ்வு'
        };
      }
    }

    return { isDuplicate: false };
  } catch (err) {
    console.warn('[Pre-Broadcast Tool Deduplication Check Bypassed]:', err.message);
    return { isDuplicate: false };
  }
}

/**
 * Low-Token AI Tool Calling Breaking News Triage:
 * Evaluates a batch of fresh headlines (only titles, no full body) across all portals in ONE single API call
 * and uses Gemini Tool Calling (`select_breaking_news`) to autonomously decide which stories are urgent breaking news
 * (e.g., exam results, exciting cricket wins/scores, weather disasters, fuel/bus fare changes, holidays, major verdicts).
 */
async function identifyBreakingHeadlinesWithTools(candidates = []) {
  if (!candidates || candidates.length === 0) return [];

  try {
    const tools = [{
      functionDeclarations: [
        {
          name: 'select_breaking_news',
          description: 'Selects urgent breaking news items from the candidate headlines that Sri Lankan WhatsApp readers must receive immediately.',
          parameters: {
            type: 'OBJECT',
            properties: {
              breaking_items: {
                type: 'ARRAY',
                description: 'List of selected breaking news items (empty array if none are truly urgent breaking news).',
                items: {
                  type: 'OBJECT',
                  properties: {
                    index: {
                      type: 'INTEGER',
                      description: 'The 1-based index number from the candidate headline list.'
                    },
                    urgency_reason_tamil: {
                      type: 'STRING',
                      description: 'Brief 1-sentence reason in pure Tamil explaining why this is urgent breaking news.'
                    }
                  },
                  required: ['index', 'urgency_reason_tamil']
                }
              }
            },
            required: ['breaking_items']
          }
        }
      ]
    }];

    const listText = candidates
      .slice(0, 24)
      .map((c, i) => `${i + 1}. [${c.sourceName}] ${c.title}`)
      .join('\n');

    const systemInstruction = `
You are a fast-track Breaking News Chief Editor for Sri Lanka.
You are given ONLY headlines (low-token triage). Decide autonomously which headlines (if any) are GENUINE, URGENT breaking news that people want immediately:
- Exam results (A/L, O/L, Scholarship, University)
- Exciting sports/cricket match results, Sri Lanka match wins, records, or thrilling finishes
- Public/school holidays, curfews, or urgent government/transport/exam postponements
- Fuel, gas, electricity, or bus/train fare changes
- Severe weather alerts (tsunami, cyclone, landslides, floods, red alerts)
- Major arrests, Supreme Court/High Court verdicts, or major national incidents

IGNORE routine political speeches, opinion pieces, minor local crimes, or promotional items.
Do NOT force-select anything: if none are urgent breaking news, call select_breaking_news with breaking_items: [].
`;

    const userPrompt = `
Evaluate these fresh unseen headlines and call \`select_breaking_news\`:

${listText}
`;

    const response = await callGeminiWithTools(
      [{ role: 'user', parts: [{ text: userPrompt }] }],
      tools,
      { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['select_breaking_news'] } },
      systemInstruction
    );

    if (response.type === 'functionCall' && response.functionCall.name === 'select_breaking_news') {
      const items = response.functionCall.args?.breaking_items || [];
      return items
        .filter(it => Number.isInteger(it.index) && it.index >= 1 && it.index <= candidates.length)
        .map(it => ({
          candidate: candidates[it.index - 1],
          reason: it.urgency_reason_tamil || 'உடனடி முக்கிய செய்தி'
        }));
    }

    return [];
  } catch (err) {
    console.warn('[Breaking AI Tool Triage Notice]:', err.message);
    return [];
  }
}

module.exports = {
  isDuplicateNews,
  processNewsWithGemini,
  checkPreBroadcastDuplicate,
  identifyBreakingHeadlinesWithTools,
  saveDispatchedNewsMemory,
  getDispatchedMemoryEntries,
  callGemini,
  getGeminiApiKey
};
