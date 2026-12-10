const Minio = require('minio');
const fs = require('fs');
const path = require('path');

const MINIO_HOST = process.env.MINIO_HOST || 'localhost';
const MINIO_PORT = parseInt(process.env.MINIO_PORT || '9000', 10);
const MINIO_USE_SSL = process.env.MINIO_USE_SSL === 'true';
const MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY || 'minioadmin';
const MINIO_SECRET_KEY = process.env.MINIO_SECRET_KEY || 'minioadmin';
const BUCKET_NAME = process.env.MINIO_BUCKET || 'kh-flash-news';

let minioClient = null;
let isMinioAvailable = false;

try {
  minioClient = new Minio.Client({
    endPoint: MINIO_HOST,
    port: MINIO_PORT,
    useSSL: MINIO_USE_SSL,
    accessKey: MINIO_ACCESS_KEY,
    secretKey: MINIO_SECRET_KEY
  });
} catch (err) {
  console.warn('[MinIO Init Warning]:', err.message);
}

/**
 * Initializes MinIO Bucket and ensures public read access for news images
 */
async function initMinio() {
  if (!minioClient) return false;
  try {
    const exists = await minioClient.bucketExists(BUCKET_NAME).catch(() => false);
    if (!exists) {
      await minioClient.makeBucket(BUCKET_NAME, 'us-east-1');
      console.log(`[MinIO] Created bucket '${BUCKET_NAME}'`);

      const publicPolicy = JSON.stringify({
        Version: '2012-10-17',
        Statement: [
          {
            Action: ['s3:GetObject'],
            Effect: 'Allow',
            Principal: { AWS: ['*'] },
            Resource: [`arn:aws:s3:::${BUCKET_NAME}/*`]
          }
        ]
      });
      await minioClient.setBucketPolicy(BUCKET_NAME, publicPolicy);
    }
    isMinioAvailable = true;
    console.log(`[MinIO] Connected to Object Storage at ${MINIO_HOST}:${MINIO_PORT} (Bucket: ${BUCKET_NAME})`);
    return true;
  } catch (err) {
    console.warn('[MinIO Connection Notice]:', err.message);
    isMinioAvailable = false;
    return false;
  }
}

/**
 * Uploads a local file buffer or disk file to MinIO S3 storage
 */
async function uploadImageToMinio(filePath, objectName) {
  if (!minioClient || !isMinioAvailable) {
    return null;
  }

  try {
    const metaData = {
      'Content-Type': 'image/jpeg',
      'x-amz-acl': 'public-read'
    };

    await minioClient.fPutObject(BUCKET_NAME, objectName, filePath, metaData);
    const minioUrl = `http://${MINIO_HOST}:${MINIO_PORT}/${BUCKET_NAME}/${objectName}`;
    console.log(`[MinIO] Uploaded image: ${minioUrl}`);
    return minioUrl;
  } catch (err) {
    console.warn(`[MinIO Upload Error for ${objectName}]:`, err.message);
    return null;
  }
}

/**
 * Deletes an object from MinIO to save S3 storage
 */
async function deleteImageFromMinio(objectName) {
  if (!minioClient || !isMinioAvailable) {
    return false;
  }

  try {
    await minioClient.removeObject(BUCKET_NAME, objectName);
    console.log(`[MinIO] Deleted expired object: ${objectName}`);
    return true;
  } catch (err) {
    console.warn(`[MinIO Delete Warning for ${objectName}]:`, err.message);
    return false;
  }
}

// Auto-initialize on module load
initMinio();

module.exports = {
  initMinio,
  uploadImageToMinio,
  deleteImageFromMinio,
  isMinioAvailable: () => isMinioAvailable
};
