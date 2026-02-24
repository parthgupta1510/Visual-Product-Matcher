'use strict';

require('dotenv').config();

const express = require('express');
const multer  = require('multer');
const sharp   = require('sharp');
const axios   = require('axios');
const path    = require('path');
const fs      = require('fs');

const app  = express();
const PORT = process.env.PORT || 3000;

// ─── Config ───────────────────────────────────────────────────────────────────
const HF_API_TOKEN    = process.env.HF_API_TOKEN || '';
const CLIP_MODEL_URL  = 'https://api-inference.huggingface.co/models/openai/clip-vit-base-patch32';
const EMBEDDINGS_PATH = path.join(__dirname, 'data', 'embeddings.json');

// ─── Determine matching mode ──────────────────────────────────────────────────
// CLIP mode: HF_API_TOKEN is set AND embeddings.json exists with entries
// Color mode: fallback (no token or no embeddings file)
let USE_CLIP      = false;
let clipEmbeddings = {}; // { productId: Float32Array }

if (HF_API_TOKEN) {
  if (fs.existsSync(EMBEDDINGS_PATH)) {
    const raw   = JSON.parse(fs.readFileSync(EMBEDDINGS_PATH, 'utf-8'));
    const count = Object.keys(raw).length;
    if (count > 0) {
      clipEmbeddings = raw;
      USE_CLIP = true;
      console.log(`\n🧠 CLIP mode active — ${count} embeddings loaded from embeddings.json`);
    } else {
      console.log('\n⚠️  HF_API_TOKEN set but embeddings.json is empty.');
      console.log('    Run: node scripts/precompute.js  then restart the server.\n');
    }
  } else {
    console.log('\n⚠️  HF_API_TOKEN set but no embeddings.json found.');
    console.log('    Run: node scripts/precompute.js  then restart the server.\n');
  }
} else {
  console.log('\nℹ️  No HF_API_TOKEN — using colour-histogram matching (fallback).');
  console.log('    Set HF_API_TOKEN in .env + run scripts/precompute.js to enable CLIP.\n');
}

// ─── Multer ───────────────────────────────────────────────────────────────────
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Only image files are allowed'));
  }
});

// ─── Products ─────────────────────────────────────────────────────────────────
const products = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'data', 'products.json'), 'utf-8')
);

// ─── Feature cache (colour-histogram mode) ────────────────────────────────────
const featureCache = new Map();
let   featuresReady  = USE_CLIP; // In CLIP mode we don't need to pre-fetch images
let   processedCount = USE_CLIP ? Object.keys(clipEmbeddings).length : 0;

// ═══════════════════════════════════════════════════════════════
//  CLIP EMBEDDING  (Hugging Face Inference API)
// ═══════════════════════════════════════════════════════════════

/**
 * Get a 512-dim CLIP embedding for an image buffer.
 * Handles model warm-up (503) automatically.
 */
async function getClipEmbedding(imageBuffer, retries = 3) {
  // Normalise input: resize + JPEG to keep payload small
  const payload = await sharp(imageBuffer)
    .resize(224, 224, { fit: 'cover' })
    .jpeg({ quality: 85 })
    .toBuffer();

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await axios.post(CLIP_MODEL_URL, payload, {
        headers: {
          Authorization:  `Bearer ${HF_API_TOKEN}`,
          'Content-Type': 'application/octet-stream'
        },
        timeout: 60000
      });

      // HF returns [[...512 floats...]] or [...512 floats...]
      const data = res.data;
      return Array.isArray(data[0]) ? data[0] : data;

    } catch (err) {
      const status = err.response?.status;

      if (status === 503 && attempt < retries) {
        // Model is cold-starting; wait the suggested time then retry
        const waitSecs = Math.min(err.response?.data?.estimated_time ?? 20, 30);
        console.log(`  ⏳ CLIP model loading (attempt ${attempt + 1}) — waiting ${waitSecs}s…`);
        await new Promise(r => setTimeout(r, waitSecs * 1000));

      } else if (status === 429 && attempt < retries) {
        // Rate-limited — back off exponentially
        const wait = 5000 * (attempt + 1);
        console.log(`  ⏳ Rate limited — waiting ${wait / 1000}s…`);
        await new Promise(r => setTimeout(r, wait));

      } else if (attempt < retries) {
        await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));

      } else {
        throw err;
      }
    }
  }
}

// ═══════════════════════════════════════════════════════════════
//  COLOUR HISTOGRAM  (fallback, no API key needed)
// ═══════════════════════════════════════════════════════════════

async function extractColorFeatures(imageBuffer) {
  const BINS = 32;
  const { data, info } = await sharp(imageBuffer)
    .resize(96, 96, { fit: 'cover' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const histogram = new Float32Array(BINS * 3);
  const step = 256 / BINS;

  for (let i = 0; i < data.length; i += 3) {
    histogram[Math.floor(data[i]       / step)]++;
    histogram[BINS     + Math.floor(data[i + 1] / step)]++;
    histogram[BINS * 2 + Math.floor(data[i + 2] / step)]++;
  }

  const total = info.width * info.height;
  for (let i = 0; i < histogram.length; i++) histogram[i] /= total;

  return histogram;
}

// ─── Cosine similarity (works for both CLIP and colour vectors) ───────────────
function cosineSimilarity(a, b) {
  let dot = 0, na = 0, nb = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na  += a[i] * a[i];
    nb  += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

// ─── Fetch remote image with retries ─────────────────────────────────────────
async function fetchImageBuffer(url, retries = 2) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 12000,
        headers: { 'User-Agent': 'VisualProductMatcher/1.0' }
      });
      return Buffer.from(res.data);
    } catch (err) {
      if (attempt === retries) throw err;
      await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
    }
  }
}

// ─── Pre-compute colour histograms (colour-histogram mode only) ───────────────
async function precomputeColorFeatures() {
  console.log(`\n🎨 Pre-computing colour histograms for ${products.length} products…\n`);
  const BATCH = 5;

  for (let i = 0; i < products.length; i += BATCH) {
    const batch = products.slice(i, i + BATCH);
    await Promise.allSettled(
      batch.map(async (product) => {
        try {
          const buf      = await fetchImageBuffer(product.image);
          const features = await extractColorFeatures(buf);
          featureCache.set(product.id, features);
          processedCount++;
          process.stdout.write(`  ✓ [${processedCount}/${products.length}] ${product.name}\n`);
        } catch (err) {
          process.stdout.write(`  ✗ [skip] ${product.name}: ${err.message}\n`);
        }
      })
    );
  }

  featuresReady = true;
  console.log(`\n✅ Colour histograms ready — ${featureCache.size}/${products.length} products indexed.\n`);
}

// ═══════════════════════════════════════════════════════════════
//  Express app
// ═══════════════════════════════════════════════════════════════
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '1mb' }));

// ─── GET /api/products ────────────────────────────────────────────────────────
app.get('/api/products', (_req, res) => res.json(products));

// ─── GET /api/status ──────────────────────────────────────────────────────────
app.get('/api/status', (_req, res) => {
  res.json({
    mode:           USE_CLIP ? 'clip' : 'color',
    featuresReady,
    processedCount,
    totalCount:     products.length
  });
});

// ─── POST /api/search ─────────────────────────────────────────────────────────
app.post('/api/search', upload.single('image'), async (req, res) => {
  try {
    // ── 1. Get image buffer ───────────────────────────────────────────────────
    let imageBuffer;
    if (req.file) {
      imageBuffer = req.file.buffer;
    } else if (req.body?.url) {
      try {
        imageBuffer = await fetchImageBuffer(req.body.url);
      } catch {
        return res.status(400).json({ error: 'Could not fetch image from that URL. Check the URL and try again.' });
      }
    } else {
      return res.status(400).json({ error: 'No image provided. Upload a file or supply an image URL.' });
    }

    // ── 2. Extract query features ─────────────────────────────────────────────
    let queryFeatures;

    if (USE_CLIP) {
      try {
        queryFeatures = await getClipEmbedding(imageBuffer);
      } catch (err) {
        const msg = err.response?.data?.error || err.message;
        console.error('CLIP embedding failed:', msg);
        return res.status(502).json({
          error: `CLIP embedding failed: ${msg}. Check your HF_API_TOKEN or try again later.`
        });
      }
    } else {
      try {
        queryFeatures = await extractColorFeatures(imageBuffer);
      } catch {
        return res.status(422).json({ error: 'Could not process image. Make sure it is a valid image file.' });
      }
    }

    // ── 3. Compare against product features ───────────────────────────────────
    const results = [];

    if (USE_CLIP) {
      for (const product of products) {
        const embedding = clipEmbeddings[product.id];
        if (embedding) {
          const similarity = cosineSimilarity(queryFeatures, embedding);
          results.push({ ...product, similarity: Math.round(similarity * 100) });
        }
      }
    } else {
      for (const product of products) {
        const features = featureCache.get(product.id);
        if (features) {
          const similarity = cosineSimilarity(queryFeatures, features);
          results.push({ ...product, similarity: Math.round(similarity * 100) });
        }
      }
    }

    results.sort((a, b) => b.similarity - a.similarity);

    res.json({
      results,
      mode:         USE_CLIP ? 'clip' : 'color',
      indexedCount: USE_CLIP ? Object.keys(clipEmbeddings).length : featureCache.size,
      totalCount:   products.length
    });

  } catch (err) {
    console.error('Search error:', err);
    res.status(500).json({ error: 'Internal server error during search.' });
  }
});

// ─── GET /api/proxy ───────────────────────────────────────────────────────────
app.get('/api/proxy', async (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).send('Missing url parameter');
  try {
    const upstream = await axios.get(url, {
      responseType: 'stream',
      timeout: 10000,
      headers: { 'User-Agent': 'VisualProductMatcher/1.0' }
    });
    res.set('Content-Type', upstream.headers['content-type'] || 'image/jpeg');
    res.set('Cache-Control', 'public, max-age=3600');
    upstream.data.pipe(res);
  } catch {
    res.status(502).send('Could not fetch image');
  }
});

// ─── Error handler ────────────────────────────────────────────────────────────
app.use((err, _req, res, _next) => {
  if (err.code === 'LIMIT_FILE_SIZE')
    return res.status(413).json({ error: 'Image too large. Maximum size is 10 MB.' });
  console.error('Unhandled error:', err);
  res.status(500).json({ error: err.message || 'Something went wrong.' });
});

// ─── Start ────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n🚀 Visual Product Matcher → http://localhost:${PORT}`);
  console.log(`   Matching mode: ${USE_CLIP ? '🧠 CLIP (semantic)' : '🎨 Colour histogram (fallback)'}\n`);

  if (!USE_CLIP) {
    // Colour mode: pre-fetch product images in background
    precomputeColorFeatures().catch(console.error);
  } else {
    // CLIP mode: embeddings already loaded — nothing else to do
    console.log(`   Indexed ${Object.keys(clipEmbeddings).length}/${products.length} products. Ready.\n`);
  }
});
