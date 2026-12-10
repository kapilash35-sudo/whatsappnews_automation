let currentNewsFilter = 'all';
let qrPollingTimer = null;

function switchTab(tabId) {
  document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.tab-content').forEach(tab => tab.classList.remove('active'));

  const activeBtn = Array.from(document.querySelectorAll('.tab-btn')).find(b => b.getAttribute('onclick')?.includes(tabId));
  if (activeBtn) activeBtn.classList.add('active');

  const targetTab = document.getElementById(`tab-${tabId}`);
  if (targetTab) targetTab.classList.add('active');

  if (tabId === 'overview') {
    loadDashboard();
    loadLogs();
  } else if (tabId === 'whatsapp') {
    loadWhatsAppSessionInfo();
    loadScheduleSettings();
    loadGroupLink();
    loadAdminPhone();
    loadGroups();
  } else if (tabId === 'feed') {
    loadNewsFeed();
  } else if (tabId === 'sources') {
    loadSources();
  }
}

// -------------------------------------------------------------
// DASHBOARD & OVERVIEW
// -------------------------------------------------------------
async function loadDashboard() {
  try {
    const res = await fetch('/api/metrics');
    const data = await res.json();

    document.getElementById('metric-scraped').innerText = data.scrapedToday || 0;
    document.getElementById('metric-pending').innerText = data.pendingCount || 0;
    document.getElementById('metric-sent').innerText = data.sentCount || 0;
    const breakingEl = document.getElementById('metric-breaking');
    if (breakingEl) breakingEl.innerText = data.breakingCount || 0;
    const skippedEl = document.getElementById('metric-skipped');
    if (skippedEl) skippedEl.innerText = data.skippedCount || 0;
    document.getElementById('metric-sources').innerText = data.activeSources || 0;
    document.getElementById('metric-groups').innerText = data.activeGroups || 0;

    await loadWhatsAppStatus();
    await loadScheduleSettings();
    await loadBreakingOverview();
    await loadSkippedOverview();
    await loadLogs();
  } catch (err) {
    console.error('Failed to load dashboard metrics:', err);
  }
}

async function loadBreakingOverview() {
  const tbody = document.getElementById('breaking-overview-body');
  if (!tbody) return;
  try {
    const res = await fetch('/api/news?breaking=1');
    const items = await res.json();

    if (!items || items.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="text-muted text-center" style="padding: 18px;">No breaking news alerts detected yet. The Low-Token AI Breaking Watcher scans headlines every 12 minutes automatically.</td></tr>`;
      return;
    }

    tbody.innerHTML = items.slice(0, 10).map(n => {
      const statusBadge = n.status === 'sent'
        ? `<span class="badge badge-connected">SENT</span>`
        : (n.status === 'pending' ? `<span class="badge badge-pending">PRIORITY QUEUE</span>` : `<span class="badge badge-disconnected">${n.status.toUpperCase()}</span>`);

      return `
        <tr>
          <td style="max-width: 300px;">
            <span class="red-badge" style="font-size:0.7rem; margin-bottom:4px; display:inline-block;">🚨 ${n.source_name || 'Portal'}</span>
            <div style="font-weight:700; color:#111827; font-size:0.88rem;">#${n.id} — ${n.tamil_headline || n.original_title}</div>
            <small class="text-muted">${n.published_date || ''}</small>
          </td>
          <td style="max-width: 280px; font-size:0.84rem; color:#991B1B; background:#FEF2F2; padding:10px; border-radius:6px;">
            ${n.breaking_reason || '🚨 AI-detected high-priority breaking news'}
          </td>
          <td>${statusBadge}</td>
          <td>
            ${n.status === 'pending' ? `<button class="btn btn-sm btn-red" onclick="broadcastItem(${n.id}, this)">⚡ Send Now</button>` : `<a href="${n.original_url}" target="_blank" class="btn btn-sm btn-outline">Source ↗</a>`}
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="4" class="text-red text-center">Failed to load breaking news: ${err.message}</td></tr>`;
  }
}

async function triggerBreakingWatcherNow() {
  const btn = document.getElementById('btn-breaking-watcher');
  const orig = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '🚨 AI Watching Headlines...';
  }
  try {
    const res = await fetch('/api/breaking/scan', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      alert(`🚨 Low-Token AI Breaking Watcher Complete!\n• Unseen Headlines Checked: ${data.checked || 0}\n• Breaking News Detected: ${data.found || 0}`);
      await loadDashboard();
    } else {
      alert('Breaking Watcher error: ' + (data.error || 'Unknown error'));
    }
  } catch (err) {
    alert('Failed to run Breaking Watcher: ' + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = orig;
    }
  }
}

async function loadSkippedOverview() {
  const tbody = document.getElementById('skipped-overview-body');
  if (!tbody) return;
  try {
    const res = await fetch('/api/news?status=skipped');
    const items = await res.json();

    if (!items || items.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="text-muted text-center" style="padding: 18px;">No duplicate stories skipped yet. Click <strong>"🤖 AI Scan Queue Duplicates"</strong> or broadcast to auto-filter duplicates.</td></tr>`;
      return;
    }

    tbody.innerHTML = items.slice(0, 15).map(n => {
      const matchedInfo = n.matched_news_id
        ? `<span class="badge badge-connected" style="margin-bottom:4px; display:inline-block;">Matches Sent #${n.matched_news_id} (${n.matched_source_name || 'Sent'})</span><div style="font-size:0.8rem; color:#374151;">${n.matched_headline || ''}</div>`
        : `<span class="badge badge-pending">Manual / Pre-Filtered</span>`;
      const reasonText = n.skip_reason || '🤖 ஏற்கனவே வாட்ஸ்அப்பில் பகிரப்பட்ட செய்தி நிகழ்வு என்பதால் தவிர்க்கப்பட்டது.';

      return `
        <tr>
          <td style="max-width: 280px;">
            <span class="red-badge" style="font-size:0.7rem; margin-bottom:4px; display:inline-block;">${n.source_name || 'Portal'}</span>
            <div style="font-weight:700; color:#111827; font-size:0.88rem;">#${n.id} — ${n.tamil_headline || n.original_title}</div>
            <small class="text-muted">${n.published_date || ''}</small>
          </td>
          <td style="max-width: 240px;">${matchedInfo}</td>
          <td style="max-width: 320px; font-size:0.84rem; color:#92400E; background:#FFFBEB; padding:10px; border-radius:6px;">
            ${reasonText}
          </td>
          <td>
            <button class="btn btn-sm btn-outline" onclick="broadcastItem(${n.id}, this)">⚡ Force Send</button>
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="4" class="text-red text-center">Failed to load skipped news: ${err.message}</td></tr>`;
  }
}

async function triggerDuplicateScanNow() {
  const btn = document.getElementById('btn-scan-duplicates');
  const orig = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '🤖 AI Tool Scanning...';
  }
  try {
    const res = await fetch('/api/news/scan-duplicates', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      alert(`🤖 AI Duplicate Tool Scan Complete!\n• Scanned Pending Articles: ${data.scanned}\n• Duplicates Found & Skipped: ${data.skippedCount}`);
      await loadDashboard();
    } else {
      alert('Scan error: ' + (data.error || 'Unknown error'));
    }
  } catch (err) {
    alert('Failed to run duplicate scan: ' + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = orig;
    }
  }
}

async function loadScheduleSettings() {
  try {
    const res = await fetch('/api/settings/schedule');
    const data = await res.json();
    if (data) {
      const lInput = document.getElementById('input-scrape-limit');
      const bwInput = document.getElementById('input-breaking-watcher');
      const sInput = document.getElementById('input-scraper-interval') || document.getElementById('input-scrape-mins');
      const bMinInput = document.getElementById('input-broadcast-min');
      const bInput = document.getElementById('input-broadcast-interval') || document.getElementById('input-broadcast-mins');
      const dInput = document.getElementById('input-group-delay') || document.getElementById('input-delay-secs');

      if (lInput && data.scrapeLimitPerSource !== undefined) lInput.value = data.scrapeLimitPerSource;
      if (bwInput && data.breakingWatcherMinutes !== undefined) bwInput.value = data.breakingWatcherMinutes;
      if (sInput && data.scraperMinutes) sInput.value = data.scraperMinutes;
      if (bMinInput && data.broadcastMinMinutes !== undefined) bMinInput.value = data.broadcastMinMinutes;
      if (bInput && data.broadcastMinutes) bInput.value = data.broadcastMinutes;
      if (dInput && data.groupDelaySeconds) dInput.value = data.groupDelaySeconds;

      // Update pills
      const sPill = document.getElementById('status-pill-scraper');
      const bPill = document.getElementById('status-pill-broadcast');
      const dPill = document.getElementById('status-pill-delay');

      const minVal = data.broadcastMinMinutes !== undefined ? data.broadcastMinMinutes : 7;
      if (sPill && data.scraperMinutes) sPill.innerText = `Scraper: Every ${data.scraperMinutes}m (${(data.scraperMinutes / 60).toFixed(1)}h)`;
      if (bPill && data.broadcastMinutes) bPill.innerText = `Broadcast: Random ${minVal}-${data.broadcastMinutes}m`;
      if (dPill && data.groupDelaySeconds) dPill.innerText = `Anti-Ban: ${data.groupDelaySeconds}s+`;
    }
  } catch (err) {
    console.error('Error loading schedule settings:', err);
  }
}

async function saveScheduleSettings() {
  const lInput = document.getElementById('input-scrape-limit');
  const bwInput = document.getElementById('input-breaking-watcher');
  const sInput = document.getElementById('input-scraper-interval') || document.getElementById('input-scrape-mins');
  const bMinInput = document.getElementById('input-broadcast-min');
  const bInput = document.getElementById('input-broadcast-interval') || document.getElementById('input-broadcast-mins');
  const dInput = document.getElementById('input-group-delay') || document.getElementById('input-delay-secs');

  const parsedLimit = parseInt(lInput?.value, 10);
  const lCount = isNaN(parsedLimit) ? 6 : Math.max(0, Math.min(50, parsedLimit));
  const parsedBw = parseInt(bwInput?.value, 10);
  const bwMins = isNaN(parsedBw) ? 12 : (parsedBw <= 0 ? 0 : Math.max(5, Math.min(180, parsedBw)));
  const sMins = parseInt(sInput?.value, 10) || 150;
  const bMins = parseInt(bInput?.value, 10) || 20;
  const parsedMin = parseInt(bMinInput?.value, 10);
  const bMinMins = Math.max(0, Math.min(bMins, isNaN(parsedMin) ? 7 : parsedMin));
  const dSecs = parseInt(dInput?.value, 10) || 45;

  const btn = window.event?.target || document.getElementById('btn-save-schedule');
  const originalText = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '⏳ Saving...';
  }

  try {
    const res = await fetch('/api/settings/schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scrapeLimitPerSource: lCount,
        breakingWatcherMinutes: bwMins,
        scraperMinutes: sMins,
        broadcastMinMinutes: bMinMins,
        broadcastMinutes: bMins,
        groupDelaySeconds: dSecs
      })
    });
    const data = await res.json();
    if (data.success) {
      alert(`✅ Settings saved dynamically!\n• Max Scrape Limit: ${lCount === 0 ? '0 (Paused)' : `${lCount} news/site`}\n• AI Breaking Watcher: ${bwMins === 0 ? '0 (Paused)' : `Every ${bwMins} mins`}\n• Scraper cycle: Every ${sMins} mins (${(sMins / 60).toFixed(1)}h)\n• WhatsApp broadcast gap: Random ${bMinMins} - ${bMins} mins (Anti-Ban)\n• Group anti-ban pause: ${dSecs}s + random jitter`);
      await loadScheduleSettings();
    }
  } catch (err) {
    alert('Failed to save schedule settings: ' + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalText;
    }
  }
}

async function resetAndScrapeFresh() {
  if (!confirm('Are you sure you want to delete all cached news from the database and processed images folder, and scrape fresh from all 6 websites?')) {
    return;
  }

  const btn = document.getElementById('btn-reset-fresh');
  const originalText = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '⏳ Resetting & Scraping Fresh...';

  try {
    const res = await fetch('/api/news/reset-fresh', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      let msg = `✅ ${data.message}\nTotal fresh articles: ${data.newArticles || 0}`;
      if (data.breakdown && Array.isArray(data.breakdown)) {
        msg += '\n\nSource Breakdown:\n' + data.breakdown.map(b => `• ${b.name}: ${b.count}`).join('\n');
      }
      alert(msg);
    } else {
      alert('Reset issue: ' + (data.error || 'Check logs'));
    }
    loadDashboard();
    loadNewsFeed();
  } catch (err) {
    alert('Error during fresh reset: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalText;
  }
}

async function loadWhatsAppStatus() {
  try {
    const res = await fetch('/api/whatsapp/session/current');
    const data = await res.json();
    const badge = document.getElementById('waha-badge');

    const status = data.status || 'UNKNOWN';
    if (badge) {
      badge.innerText = status;
      if (status === 'WORKING' || status === 'CONNECTED') {
        badge.className = 'badge badge-connected';
      } else if (status === 'SCAN_QR_CODE' || status === 'STARTING') {
        badge.className = 'badge badge-pending';
      } else {
        badge.className = 'badge badge-disconnected';
      }
    }
  } catch (err) {
    console.error('Error fetching WAHA status:', err);
  }
}

async function triggerScraperNow() {
  const btn = document.getElementById('btn-run-scraper');
  const originalText = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '⏳ Scraping portals...';

  try {
    const res = await fetch('/api/scraper/run', { method: 'POST' });
    const data = await res.json();
    let msg = `Scraper finished! ${data.newArticles || 0} new article(s) ingested & translated.`;
    if (data.breakdown && Array.isArray(data.breakdown) && data.breakdown.length > 0) {
      msg += '\n\nSource Breakdown:\n' + data.breakdown.map(b => `• ${b.name}: ${b.count} news`).join('\n');
    }
    alert(msg);
    loadDashboard();
  } catch (err) {
    alert('Scraper failed: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalText;
  }
}

async function triggerBroadcastNext() {
  const btn = document.getElementById('btn-broadcast-next');
  const originalText = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '⏳ Broadcasting...';

  try {
    const res = await fetch('/api/broadcast/next', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      alert(`Broadcast successful! Sent to active groups.`);
    } else {
      alert(data.message || 'No pending news in queue.');
    }
    loadDashboard();
  } catch (err) {
    alert('Broadcast error: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalText;
  }
}

async function triggerCleanupNow() {
  const btn = document.getElementById('btn-cleanup-images');
  const originalText = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '⏳ Cleaning images...';

  try {
    const res = await fetch('/api/cleanup/run', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      alert(`Cleanup completed!\n• Deleted: ${data.deletedFiles} image(s)\n• Disk Space Freed: ${data.freedMB} MB`);
    } else {
      alert('Cleanup completed or error: ' + (data.error || 'Done'));
    }
    loadDashboard();
  } catch (err) {
    alert('Cleanup request error: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalText;
  }
}

function formatSriLankanTime(dateStr) {
  if (!dateStr) return '-';
  let iso = dateStr;
  if (!dateStr.includes('Z') && !dateStr.includes('+')) {
    iso = dateStr.replace(' ', 'T') + 'Z';
  }
  return new Date(iso).toLocaleString('en-GB', {
    timeZone: 'Asia/Colombo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
}

async function loadLogs() {
  try {
    const res = await fetch('/api/logs?type=SCRAPER');
    const logs = await res.json();
    const tbody = document.getElementById('logs-table-body');
    if (!tbody) return;

    // Filter strictly to scraper cron jobs as requested (Scraped Time & Scraped Count only)
    const scraperLogs = (logs || []).filter(l => l.job_type === 'SCRAPER');

    if (scraperLogs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="3" class="text-muted text-center" style="padding: 20px;">No scraper cron cycles recorded yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = scraperLogs.map(l => {
      const timeStr = formatSriLankanTime(l.created_at);

      let breakdownContent = '';
      let hasBreakdown = false;

      if (l.details) {
        try {
          const breakdown = JSON.parse(l.details);
          if (Array.isArray(breakdown) && breakdown.length > 0) {
            hasBreakdown = true;
            breakdownContent = `
              <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 8px;">
                ${breakdown.map(s => `
                  <div style="background: #FFFFFF; border: 1px solid ${s.count > 0 ? '#FECACA' : '#E5E7EB'}; border-radius: 6px; padding: 7px 12px; display: flex; justify-content: space-between; align-items: center; box-shadow: 0 1px 2px rgba(0,0,0,0.03);">
                    <span style="font-size: 0.84rem; font-weight: 500; color: #1F2937;">${s.name}</span>
                    <span style="font-size: 0.8rem; font-weight: 700; color: ${s.count > 0 ? '#C00000' : '#9CA3AF'}; background: ${s.count > 0 ? '#FEE2E2' : '#F3F4F6'}; padding: 2px 8px; border-radius: 12px;">
                      ${s.count} news
                    </span>
                  </div>
                `).join('')}
              </div>
            `;
          }
        } catch { }
      }

      if (!hasBreakdown) {
        breakdownContent = `
          <div style="font-size: 0.85rem; color: #4B5563; padding: 4px 0;">
            ${l.message || 'Scraped cycle completed.'}
          </div>
        `;
      }

      return `
        <tr onclick="toggleLogDetail(${l.id})" style="cursor: pointer; transition: background 0.15s ease;" title="Click to view/hide source breakdown" class="log-clickable-row">
          <td>
            <div style="display: flex; align-items: center; gap: 8px;">
              <span id="chevron-${l.id}" style="display: inline-block; color: #C00000; font-size: 0.75rem; transition: transform 0.2s ease;">▶</span>
              <strong style="color: #111827;">${timeStr}</strong>
            </div>
          </td>
          <td>
            <strong style="color: #C00000; font-size: 1.05rem;">${l.items_processed || 0} news scraped</strong>
            <span style="font-size: 0.75rem; color: #6B7280; margin-left: 8px; text-decoration: underline;">(Click for details)</span>
          </td>
          <td><span class="badge ${l.status === 'SUCCESS' ? 'badge-connected' : 'badge-disconnected'}">${l.status}</span></td>
        </tr>
        <tr id="log-detail-${l.id}" style="display: none; background: #FFF8F8;">
          <td colspan="3" style="padding: 12px 20px; border-bottom: 2px solid #FEE2E2;">
            <div style="margin-bottom: 8px; font-weight: 700; font-size: 0.84rem; color: #991B1B; display: flex; align-items: center; gap: 6px;">
              <span>🌐 Scraped News Breakdown by Website:</span>
            </div>
            ${breakdownContent}
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    console.error('Error loading logs:', err);
  }
}

function toggleLogDetail(id) {
  const row = document.getElementById(`log-detail-${id}`);
  const chevron = document.getElementById(`chevron-${id}`);
  if (!row) return;

  if (row.style.display === 'none' || row.style.display === '') {
    row.style.display = 'table-row';
    if (chevron) chevron.style.transform = 'rotate(90deg)';
  } else {
    row.style.display = 'none';
    if (chevron) chevron.style.transform = 'rotate(0deg)';
  }
}

// -------------------------------------------------------------
// WHATSAPP (WAHA) SESSION & QR CODE
// -------------------------------------------------------------
function sanitizeSessionName(name) {
  if (!name || typeof name !== 'string') return 'kh_flash_news';
  const clean = name.trim().replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase();
  return clean || 'kh_flash_news';
}

async function loadWhatsAppSessionInfo() {
  try {
    const res = await fetch('/api/whatsapp/session/current');
    const data = await res.json();

    const sessionName = data.sessionName || 'kh_flash_news';
    const status = data.status || 'UNKNOWN';

    const input = document.getElementById('input-session-name');
    if (input) {
      input.value = sessionName;
    }

    const label = document.getElementById('active-session-label');
    if (label) {
      label.innerText = sessionName;
    }

    const badge = document.getElementById('session-status-badge');
    if (badge) {
      badge.innerText = status;
      if (status === 'WORKING' || status === 'CONNECTED') {
        badge.className = 'badge badge-connected';
      } else if (status === 'SCAN_QR_CODE' || status === 'STARTING') {
        badge.className = 'badge badge-pending';
      } else {
        badge.className = 'badge badge-disconnected';
      }
    }

    await loadWhatsAppStatus();
  } catch (err) {
    console.error('Failed to load session info:', err);
  }
}

async function saveSessionName() {
  const input = document.getElementById('input-session-name');
  const raw = input.value.trim();
  const sessionName = sanitizeSessionName(raw);

  if (!sessionName) {
    alert('Please enter a valid session name.');
    return;
  }

  input.value = sessionName;

  try {
    const res = await fetch('/api/whatsapp/session/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionName })
    });
    const data = await res.json();

    if (data.success) {
      alert(`Session name saved as: "${data.sessionName}"! Now click "Start & Show QR Code".`);
      await loadWhatsAppSessionInfo();
    } else {
      alert('Failed to save session name: ' + (data.error || 'Unknown error'));
    }
  } catch (err) {
    alert('Error saving session: ' + err.message);
  }
}

async function startWahaSession() {
  const input = document.getElementById('input-session-name');
  const raw = input ? input.value.trim() : '';
  const sessionName = sanitizeSessionName(raw);
  if (input) input.value = sessionName;

  const btn = document.getElementById('btn-start-session');
  btn.disabled = true;
  btn.innerHTML = '⏳ Initializing...';

  try {
    await fetch('/api/whatsapp/session/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionName })
    });

    // Immediately open QR code view without waiting for extra status checks
    await showQrModal(true);
    loadWhatsAppSessionInfo();
  } catch (err) {
    alert('Failed to start session: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '🚀 Start & Show QR Code';
  }
}

async function showQrModal(autoRetry = true) {
  const container = document.getElementById('qr-container');
  const img = document.getElementById('qr-image');
  const spinner = document.getElementById('qr-spinner');
  const btn = document.getElementById('btn-get-qr');

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '⏳ Loading QR...';
  }

  container.style.display = 'flex';
  img.style.display = 'none';
  spinner.style.display = 'block';

  let attempts = 0;
  const maxAttempts = autoRetry ? 8 : 1;

  async function tryFetchQr() {
    attempts++;
    try {
      const res = await fetch('/api/whatsapp/qr');
      const data = await res.json();

      if (data.qr) {
        img.src = data.qr;
        spinner.style.display = 'none';
        img.style.display = 'block';
        await loadWhatsAppSessionInfo();
        return true;
      }
    } catch { }

    if (attempts < maxAttempts) {
      await new Promise(r => setTimeout(r, 700));
      return await tryFetchQr();
    }
    return false;
  }

  const success = await tryFetchQr();

  if (!success) {
    spinner.style.display = 'none';
    const statusRes = await fetch('/api/whatsapp/session/current').catch(() => null);
    const statusData = statusRes ? await statusRes.json() : {};

    if (statusData.status === 'WORKING' || statusData.status === 'CONNECTED') {
      alert('WhatsApp is already connected and active!');
      container.style.display = 'none';
    } else {
      alert('QR Code generation in progress. Click "Refresh QR" in 2 seconds.');
    }
  }

  if (btn) {
    btn.disabled = false;
    btn.innerHTML = '🔄 Refresh QR';
  }
}

async function stopWahaSession() {
  if (!confirm('Are you sure you want to stop/disconnect the active WhatsApp session?')) return;
  try {
    const res = await fetch('/api/whatsapp/session/stop', { method: 'POST' });
    const data = await res.json();
    alert(`Session "${data.session || ''}" stopped.`);
    document.getElementById('qr-container').style.display = 'none';
    await loadWhatsAppSessionInfo();
  } catch (err) {
    alert('Failed to stop session: ' + err.message);
  }
}

// -------------------------------------------------------------
// JOIN GROUP LINK & ADMIN BOT SETTINGS
// -------------------------------------------------------------
async function loadGroupLink() {
  try {
    const res = await fetch('/api/whatsapp/group-link');
    const data = await res.json();
    const input = document.getElementById('input-group-link');
    if (input && data.link) {
      input.value = data.link;
    }
  } catch (err) {
    console.error('Error loading group link:', err);
  }
}

async function saveGroupLink() {
  const input = document.getElementById('input-group-link');
  const link = input.value.trim();

  if (!link || !link.startsWith('http')) {
    alert('Please enter a valid link URL (e.g. https://chat.whatsapp.com/...)');
    return;
  }

  try {
    const res = await fetch('/api/whatsapp/group-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ link })
    });
    const data = await res.json();
    if (data.success) {
      alert('Group Invite Link saved successfully! All future broadcasts will use this link.');
    }
  } catch (err) {
    alert('Failed to save group link: ' + err.message);
  }
}

async function loadAdminPhone() {
  try {
    const res = await fetch('/api/whatsapp/admin-phone');
    const data = await res.json();
    const input = document.getElementById('input-admin-phone');
    if (input && data.adminPhone) {
      input.value = data.adminPhone;
    }
  } catch (err) {
    console.error('Error loading admin phone:', err);
  }
}

async function saveAdminPhone() {
  const input = document.getElementById('input-admin-phone');
  const adminPhone = input.value.trim();

  if (!adminPhone) {
    alert('Please enter a valid WhatsApp phone number (e.g. 94771234567)');
    return;
  }

  try {
    const res = await fetch('/api/whatsapp/admin-phone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adminPhone })
    });
    const data = await res.json();
    if (data.success) {
      alert(`Admin Phone Number (${data.adminPhone}) saved successfully!\nYou can now control your system by messaging this bot from your WhatsApp.`);
    }
  } catch (err) {
    alert('Failed to save admin number: ' + err.message);
  }
}

// -------------------------------------------------------------
// GROUPS MANAGEMENT
// -------------------------------------------------------------
async function loadGroups(notifyUser = false) {
  const tbody = document.getElementById('groups-table-body');
  const syncBtn = document.getElementById('btn-sync-groups');
  const originalText = syncBtn ? syncBtn.innerHTML : '';

  if (syncBtn && notifyUser) {
    syncBtn.disabled = true;
    syncBtn.innerHTML = '⏳ Syncing Groups...';
  }

  try {
    const res = await fetch('/api/whatsapp/groups');
    const groups = await res.json();

    if (!groups || groups.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="text-muted text-center">No WhatsApp groups detected yet. Connect WhatsApp and click "Sync Groups".</td></tr>`;
      if (notifyUser) alert('No WhatsApp groups detected yet. Please ensure WhatsApp is connected and you are a member of at least one group.');
      return;
    }

    if (notifyUser) {
      alert(`✅ Synced ${groups.length} WhatsApp group(s) successfully! You can toggle broadcast ON/OFF for each group below.`);
    }

    tbody.innerHTML = groups.map(g => `
      <tr>
        <td><strong>${g.name}</strong></td>
        <td><code>${g.id}</code></td>
        <td>
          <span class="badge ${g.is_active ? 'badge-connected' : 'badge-disconnected'}">
            ${g.is_active ? 'ACTIVE' : 'DISABLED'}
          </span>
        </td>
        <td>${g.last_sent_at ? new Date(g.last_sent_at).toLocaleTimeString() : 'Never'}</td>
        <td>
          <button class="btn btn-sm ${g.is_active ? 'btn-outline' : 'btn-red'}" onclick="toggleGroup('${g.id}')">
            ${g.is_active ? 'Disable' : 'Enable'}
          </button>
        </td>
      </tr>
    `).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="text-red text-center">Failed to fetch groups: ${err.message}</td></tr>`;
    if (notifyUser) alert('Failed to sync groups: ' + err.message);
  } finally {
    if (syncBtn && notifyUser) {
      syncBtn.disabled = false;
      syncBtn.innerHTML = originalText;
    }
  }
}

async function toggleGroup(id) {
  try {
    await fetch(`/api/whatsapp/groups/${encodeURIComponent(id)}/toggle`, { method: 'POST' });
    loadGroups();
    loadDashboard();
  } catch (err) {
    alert('Error toggling group: ' + err.message);
  }
}

async function bulkToggleGroups(enable) {
  try {
    await fetch('/api/whatsapp/groups/bulk-toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enable })
    });
    loadGroups();
    loadDashboard();
  } catch (err) {
    alert('Error updating groups: ' + err.message);
  }
}

// -------------------------------------------------------------
// NEWS FEED & BROADCAST QUEUE
// -------------------------------------------------------------
function filterNews(status) {
  currentNewsFilter = status;
  document.querySelectorAll('.filter-pills .pill').forEach(p => p.classList.remove('active'));
  const btn = Array.from(document.querySelectorAll('.filter-pills .pill')).find(p => p.getAttribute('onclick')?.includes(`'${status}'`));
  if (btn) btn.classList.add('active');
  loadNewsFeed();
}

async function loadNewsFeed() {
  const container = document.getElementById('news-list');
  try {
    let url = '/api/news';
    if (currentNewsFilter === 'breaking') {
      url = '/api/news?breaking=1';
    } else if (currentNewsFilter !== 'all') {
      url = `/api/news?status=${currentNewsFilter}`;
    }
    const res = await fetch(url);
    const items = await res.json();

    if (!items || items.length === 0) {
      container.innerHTML = `<div class="text-muted text-center" style="padding: 40px;">No articles found for filter "${currentNewsFilter.toUpperCase()}".</div>`;
      return;
    }

    container.innerHTML = items.map(n => {
      const imgPath = n.watermarked_image_path || n.image_url || 'https://via.placeholder.com/200x120?text=No+Image';
      const statusClass = n.status === 'sent' ? 'badge-connected' : (n.status === 'pending' ? 'badge-pending' : 'badge-disconnected');
      const skipBanner = n.status === 'skipped' ? `
        <div style="background:#FFFBEB; border-left:4px solid #F59E0B; padding:10px 12px; margin:8px 0; border-radius:4px; font-size:0.84rem; color:#92400E;">
          <strong>🚫 தவிர்க்கப்பட்ட காரணம் (Skipped Reason):</strong><br/>
          ${n.skip_reason || '🤖 ஏற்கனவே வாட்ஸ்அப்பில் பகிரப்பட்ட செய்தி என்பதால் தவிர்க்கப்பட்டது.'}
          ${n.matched_news_id ? `<div style="margin-top:4px; font-weight:600; color:#B45309;">🔗 பொருந்திய செய்தி: #${n.matched_news_id} (${n.matched_source_name || 'Sent'}) — ${n.matched_headline || ''}</div>` : ''}
        </div>
      ` : '';

      return `
        <div class="news-card">
          <img src="${imgPath}" alt="News Image" onerror="this.src='https://via.placeholder.com/200x120?text=Image+Unavailable'" />
          <div class="news-card-content">
            <div class="news-meta">
              <span class="red-badge">${n.source_name || 'Portal'}</span>
              ${n.is_breaking ? `<span class="badge" style="background:#DC2626; color:#FFFFFF;">🚨 BREAKING</span>` : ''}
              <span class="badge ${statusClass}">#${n.id} • ${n.status.toUpperCase()}</span>
              <span class="text-muted" style="font-size: 0.8rem;">${n.published_date || ''}</span>
            </div>
            <h3 class="news-headline">${n.tamil_headline || n.original_title}</h3>
            ${skipBanner}
            <p class="news-summary">${n.tamil_summary || n.original_content?.slice(0, 200)}</p>
            <div class="news-actions">
              ${n.status === 'pending' ? `
                <button class="btn btn-sm btn-red" onclick="broadcastItem(${n.id}, this)">⚡ Send Now</button>
                <button class="btn btn-sm btn-outline" onclick="skipItem(${n.id})">Skip Article</button>
              ` : ''}
              ${n.status === 'skipped' ? `
                <button class="btn btn-sm btn-outline" onclick="broadcastItem(${n.id}, this)">⚡ Force Send Anyway</button>
              ` : ''}
              <a href="${n.original_url}" target="_blank" class="btn btn-sm btn-outline">Original Source ↗</a>
            </div>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    container.innerHTML = `<div class="text-red text-center" style="padding: 20px;">Error loading news: ${err.message}</div>`;
  }
}

async function broadcastItem(id, btnElement) {
  if (!confirm('Broadcast this news item to all active WhatsApp groups now?')) return;
  const btn = btnElement || (window.event ? window.event.target : null);
  const originalText = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '⏳ Sending...';
  }

  try {
    const res = await fetch(`/api/news/${id}/send`, { method: 'POST' });
    const data = await res.json();
    if (data.success && data.count > 0) {
      alert(`✅ Broadcast complete! Successfully sent to ${data.count} WhatsApp group(s).`);
    } else if (data.reason === 'NO_ACTIVE_GROUPS') {
      alert('⚠️ Broadcast stopped: No active groups enabled. Please go to "WhatsApp & Bot" tab and enable your target news group.');
    } else {
      alert('⚠️ Broadcast result: ' + (data.reason || data.error || 'Sent to 0 groups. Please check group settings.'));
    }
    loadNewsFeed();
    loadDashboard();
  } catch (err) {
    alert('Error broadcasting: ' + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalText;
    }
  }
}

async function skipItem(id) {
  try {
    await fetch(`/api/news/${id}/skip`, { method: 'POST' });
    loadNewsFeed();
    loadDashboard();
  } catch (err) {
    alert('Error skipping item: ' + err.message);
  }
}

// -------------------------------------------------------------
// SOURCES MANAGEMENT
// -------------------------------------------------------------
async function loadSources() {
  const tbody = document.getElementById('sources-table-body');
  try {
    const res = await fetch('/api/sources');
    const sources = await res.json();

    if (!sources || sources.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="text-muted text-center">No news websites configured yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = sources.map(s => `
      <tr>
        <td><strong>${s.name}</strong></td>
        <td><a href="${s.url}" target="_blank" style="color:#C00000; text-decoration:none;">${s.url}</a></td>
        <td><span class="badge ${s.language === 'ta' ? 'badge-connected' : 'badge-pending'}">${s.language.toUpperCase()}</span></td>
        <td>
          <span class="badge ${s.is_active ? 'badge-connected' : 'badge-disconnected'}">
            ${s.is_active ? 'ACTIVE' : 'DISABLED'}
          </span>
        </td>
        <td>
          <button class="btn btn-sm btn-outline" onclick="toggleSource(${s.id})">
            ${s.is_active ? 'Disable' : 'Enable'}
          </button>
          <button class="btn btn-sm btn-outline" onclick="deleteSource(${s.id})">Delete</button>
        </td>
      </tr>
    `).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="text-red text-center">Error: ${err.message}</td></tr>`;
  }
}

async function addSource(e) {
  e.preventDefault();
  const name = document.getElementById('source-name').value;
  const url = document.getElementById('source-url').value;
  const language = document.getElementById('source-lang').value;

  try {
    const res = await fetch('/api/sources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, url, language })
    });
    const data = await res.json();
    if (data.success) {
      document.getElementById('add-source-form').reset();
      loadSources();
      loadDashboard();
    } else {
      alert('Error: ' + data.error);
    }
  } catch (err) {
    alert('Failed to add source: ' + err.message);
  }
}

async function toggleSource(id) {
  try {
    await fetch(`/api/sources/${id}/toggle`, { method: 'POST' });
    loadSources();
    loadDashboard();
  } catch (err) {
    alert('Error toggling source: ' + err.message);
  }
}

async function deleteSource(id) {
  if (!confirm('Are you sure you want to remove this news website?')) return;
  try {
    await fetch(`/api/sources/${id}`, { method: 'DELETE' });
    loadSources();
    loadDashboard();
  } catch (err) {
    alert('Error deleting source: ' + err.message);
  }
}

// -------------------------------------------------------------
// INITIALIZATION
// -------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  loadDashboard();
  loadWhatsAppSessionInfo();
  loadGroupLink();
  loadAdminPhone();
  setInterval(loadDashboard, 20000);
});
