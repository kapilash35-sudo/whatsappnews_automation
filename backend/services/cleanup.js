const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const { deleteImageFromMinio, isMinioAvailable } = require('./minio');

const imagesDir = path.join(__dirname, '../../frontend/processed_images');

/**
 * Automatically purges processed news images older than specified retention days (default 4 days)
 * to save server disk space and MinIO storage.
 */
async function cleanupOldImages(customDays = null) {
  const days = customDays !== null 
    ? parseInt(customDays, 10) 
    : parseInt(process.env.IMAGE_RETENTION_DAYS || '4', 10);

  const thresholdMs = Date.now() - (days * 24 * 60 * 60 * 1000);
  let deletedFiles = 0;
  let freedBytes = 0;

  console.log(`====================================================`);
  console.log(`[CLEANUP] Starting auto-cleanup of news images older than ${days} days...`);
  console.log(`Directory: ${imagesDir}`);
  console.log(`====================================================`);

  if (!fs.existsSync(imagesDir)) {
    console.log('[CLEANUP] Images directory does not exist. Nothing to clean.');
    return { success: true, deletedFiles: 0, freedBytes: 0 };
  }

  try {
    const files = fs.readdirSync(imagesDir);

    for (const file of files) {
      if (file === '.gitkeep' || !file.startsWith('news_')) {
        continue;
      }

      const filePath = path.join(imagesDir, file);

      try {
        const stats = fs.statSync(filePath);

        if (stats.mtimeMs < thresholdMs) {
          freedBytes += stats.size;
          fs.unlinkSync(filePath);
          deletedFiles++;

          // Extract news ID from file name news_123.jpg
          const match = file.match(/^news_(\d+)\.jpg$/);
          if (match && match[1]) {
            const newsId = parseInt(match[1], 10);
            db.prepare(`UPDATE news SET watermarked_image_path = NULL WHERE id = ?`).run(newsId);
          }

          // Also remove from MinIO storage if available
          if (isMinioAvailable()) {
            deleteImageFromMinio(file).catch(() => {});
          }
        }
      } catch (fileErr) {
        console.warn(`[CLEANUP Warning] Could not inspect/delete ${file}:`, fileErr.message);
      }
    }

    // Also purge dispatched_news_memory cache entries older than retention days (default 4 days)
    let deletedMemoryRows = 0;
    try {
      const memRes = db.prepare(`
        DELETE FROM dispatched_news_memory
        WHERE dispatched_at < datetime('now', '-' || ? || ' days')
      `).run(days);
      deletedMemoryRows = memRes.changes || 0;
    } catch (memErr) {
      console.warn('[CLEANUP Memory Warning]:', memErr.message);
    }

    const freedMB = (freedBytes / (1024 * 1024)).toFixed(2);
    const summaryMsg = `Cleaned ${deletedFiles} image(s) (Freed: ${freedMB} MB) and ${deletedMemoryRows} AI dispatched memory record(s) older than ${days} days.`;

    db.prepare(`
      INSERT INTO cron_logs (job_type, status, message, items_processed)
      VALUES ('CLEANUP', 'SUCCESS', ?, ?)
    `).run(summaryMsg, deletedFiles + deletedMemoryRows);

    console.log(`[CLEANUP COMPLETE] ${summaryMsg}`);
    return { success: true, deletedFiles, deletedMemoryRows, freedMB };
  } catch (err) {
    console.error('[CLEANUP Error]:', err.message);
    db.prepare(`
      INSERT INTO cron_logs (job_type, status, message, items_processed)
      VALUES ('CLEANUP', 'ERROR', ?, 0)
    `).run(err.message);
    return { success: false, error: err.message };
  }
}

module.exports = { cleanupOldImages };
