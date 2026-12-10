const sharp = require('sharp');
const axios = require('axios');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { uploadImageToMinio } = require('./minio');

// Force IPv4 for reliable image downloads across all CDN hosts
const httpAgent = new http.Agent({ family: 4, keepAlive: true });
const httpsAgent = new https.Agent({ family: 4, keepAlive: true });

const uploadDir = path.join(__dirname, '../../frontend/processed_images');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const logoPath = path.join(__dirname, '../assets/logo_circle.png');

/**
 * Returns resized logo as Base64 data URL for embedding inside SVG
 */
async function getLogoBase64(size = 56) {
  try {
    if (fs.existsSync(logoPath)) {
      const resized = await sharp(logoPath).resize(size, size).png().toBuffer();
      return `data:image/png;base64,${resized.toString('base64')}`;
    }
  } catch (err) {
    console.warn('[Watermark] Failed to load logo asset:', err.message);
  }
  return null;
}

/**
 * Downloads a news article image and overlays a branded broadcast banner at the bottom.
 * Includes the official channel logo badge, channel name, and live updates tagline.
 * Helps prevent copyright disputes and enhances channel branding.
 */
async function watermarkNewsImage(imageUrl, newsId) {
  if (!imageUrl || !imageUrl.startsWith('http')) {
    return null;
  }

  try {
    const validUrl = encodeURI(imageUrl);
    const response = await axios.get(validUrl, {
      responseType: 'arraybuffer',
      timeout: 15000,
      httpAgent,
      httpsAgent,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });

    const inputBuffer = Buffer.from(response.data);
    const image = sharp(inputBuffer, { failOn: 'none' });
    const metadata = await image.metadata();

    const targetWidth = Math.min(metadata.width || 800, 1000);
    const bannerHeight = Math.max(68, Math.round(targetWidth * 0.095));
    const channelName = process.env.CHANNEL_NAME || 'KH FLASH NEWS TAMIL';

    const logoSize = Math.max(46, Math.round(bannerHeight * 0.76));
    const logoRadius = Math.round(logoSize / 2);
    const logoX = 16;
    const logoY = Math.round((bannerHeight - logoSize) / 2);
    const logoGlowRadius = logoRadius + 2;
    const logoCenterX = logoX + logoRadius;
    const logoCenterY = logoY + logoRadius;

    const textX = logoX + logoSize + 14;
    const titleFontSize = Math.max(16, Math.round(bannerHeight * 0.30));
    const subFontSize = Math.max(10, Math.round(bannerHeight * 0.17));
    const titleY = Math.round(bannerHeight * 0.50);
    const subY = Math.round(bannerHeight * 0.77);

    const logoBase64 = await getLogoBase64(logoSize);

    const svgBanner = `
      <svg width="${targetWidth}" height="${bannerHeight}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="redGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="#800000" stop-opacity="0.96"/>
            <stop offset="35%" stop-color="#B30000" stop-opacity="0.96"/>
            <stop offset="70%" stop-color="#8B0000" stop-opacity="0.96"/>
            <stop offset="100%" stop-color="#600000" stop-opacity="0.96"/>
          </linearGradient>
        </defs>
        <rect width="${targetWidth}" height="${bannerHeight}" fill="url(#redGrad)" />
        <rect x="0" y="0" width="${targetWidth}" height="3" fill="#FFFFFF" opacity="0.9" />

        ${logoBase64 ? `
          <!-- Logo White Circle Outline Glow -->
          <circle cx="${logoCenterX}" cy="${logoCenterY}" r="${logoGlowRadius}" fill="#FFFFFF" opacity="0.95" />
          <!-- Embedded Official Logo -->
          <image href="${logoBase64}" x="${logoX}" y="${logoY}" width="${logoSize}" height="${logoSize}" />
        ` : `
          <text x="20" y="${Math.round(bannerHeight * 0.65)}" font-family="Arial, sans-serif" font-size="${titleFontSize}" fill="#FFFFFF">🔴</text>
        `}

        <!-- Channel Name & Live Tagline -->
        <text x="${logoBase64 ? textX : 50}" y="${titleY}" font-family="'DejaVu Sans', 'Noto Sans', Arial, sans-serif" font-size="${titleFontSize}" font-weight="900" fill="#FFFFFF" letter-spacing="1.1">
          ${channelName.toUpperCase()}
        </text>
        <text x="${logoBase64 ? textX : 50}" y="${subY}" font-family="'Lohit Tamil', 'Samyak Tamil', 'Noto Sans Tamil', 'DejaVu Sans', sans-serif" font-size="${subFontSize}" font-weight="700" fill="#FFE0E0" letter-spacing="0.6">
          🔴 24/7 LIVE UPDATES • இலங்கை செய்திகள்
        </text>

        <!-- Right Pill Badge (for wide banners) -->
        ${targetWidth >= 550 ? `
          <g transform="translate(${targetWidth - 116}, ${Math.round((bannerHeight - 28) / 2)})">
            <rect width="98" height="28" rx="14" fill="#FFFFFF" />
            <text x="49" y="19" font-family="'DejaVu Sans', Arial, sans-serif" font-size="11" font-weight="900" fill="#B30000" text-anchor="middle" letter-spacing="0.8">
              ⚡ BREAKING
            </text>
          </g>
        ` : ''}
      </svg>
    `;

    const outputPath = path.join(uploadDir, `news_${newsId}.jpg`);

    await sharp(inputBuffer, { failOn: 'none' })
      .resize({ width: targetWidth, withoutEnlargement: true })
      .composite([{
        input: Buffer.from(svgBanner),
        gravity: 'south'
      }])
      .jpeg({ quality: 88, mozjpeg: true })
      .toFile(outputPath);

    // Upload to MinIO S3 Object Storage in background
    uploadImageToMinio(outputPath, `news_${newsId}.jpg`).catch(() => {});

    return `/processed_images/news_${newsId}.jpg`;
  } catch (err) {
    console.warn(`[Watermark Warning] Could not process image for news #${newsId}:`, err.message);
    return null;
  }
}

module.exports = { watermarkNewsImage };
