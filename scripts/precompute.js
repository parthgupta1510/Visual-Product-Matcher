#!/usr/bin/env node
/**
 * scripts/precompute.js
 *
 * Pre-computes CLIP embeddings for every product and saves them to
 * data/embeddings.json so the server never has to call HF on startup.
 *
 * Usage:
 *   HF_API_TOKEN=hf_xxxx node scripts/precompute.js
 *   - or set HF_API_TOKEN in .env and run: node scripts/precompute.js
 *
 * Re-running is safe: existing embeddings are preserved, only missing
 * products are fetched. Pass --force to recompute everything.
 */

'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const axios  = require('axios');
const sharp  = require('sharp');
const fs     = require('fs');
const path   = require('path');

const HF_TOKEN      = process.env.HF_API_TOKEN;
const CLIP_URL      = 'https://api-inference.huggingface.co/models/openai/clip-vit-base-patch32';
const PRODUCTS_PATH = path.join(__dirname, '..', 'data', 'products.json');
const OUT_PATH      = path.join(__dirname, '..', 'data', 'embeddings.json');
const FORCE         = process.argv.includes('--force');

if (!HF_TOKEN) {
  console.error('\n❌  HF_API_TOKEN is not set.');
  console.error('    Create a free account at https://huggingface.co, generate a token,');
  console.error('    then set it in .env:  HF_API_TOKEN=hf_xxxx\n');
  process.exit(1);
}

const products = JSON.parse(fs.readFileSync(PRODUCTS_PATH, 'utf-8'));
let   existing = {};

if (!FORCE && fs.existsSync(OUT_PATH)) {
  existing = JSON.parse(fs.readFileSync(OUT_PATH, 'utf-8'));
  const n = Object.keys(existing).length;
  if (n > 0) console.log(`\n📦 Loaded ${n} existing embeddings (use --force to recompute all)\n`);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function fetchImage(url, retries = 2) {
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 15000,
        headers: { 'User-Agent': 'VisualProductMatcher-Precompute/1.0' }
      });
      return Buffer.from(res.data);
    } catch (err) {
      if (i === retries) throw err;
      await sleep(500 * (i + 1));
    }
  }
}

async function getClipEmbedding(imageBuffer, productName, retries = 4) {
  const payload = await sharp(imageBuffer)
    .resize(224, 224, { fit: 'cover' })
    .jpeg({ quality: 85 })
    .toBuffer();

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await axios.post(CLIP_URL, payload, {
        headers: {
          Authorization:  `Bearer ${HF_TOKEN}`,
          'Content-Type': 'application/octet-stream'
        },
        timeout: 60000
      });

      const data = res.data;
      return Array.isArray(data[0]) ? data[0] : data;

    } catch (err) {
      const status = err.response?.status;

      if (status === 503 && attempt < retries) {
        const secs = Math.min(err.response?.data?.estimated_time ?? 20, 30);
        console.log(`    ⏳ Model loading — waiting ${secs}s… (${productName})`);
        await sleep(secs * 1000);

      } else if (status === 429 && attempt < retries) {
        const wait = 8000 * (attempt + 1);
        console.log(`    ⏳ Rate limited — waiting ${wait / 1000}s…`);
        await sleep(wait);

      } else if (attempt < retries) {
        await sleep(2000 * (attempt + 1));

      } else {
        const msg = err.response?.data?.error || err.message;
        throw new Error(`HF API error (${status}): ${msg}`);
      }
    }
  }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const toProcess = products.filter(p => FORCE || !existing[p.id]);

  if (toProcess.length === 0) {
    console.log(`✅  All ${products.length} products already have embeddings. Nothing to do.\n`);
    return;
  }

  console.log(`🧠  Computing CLIP embeddings for ${toProcess.length} product(s)…`);
  console.log(`    Model: openai/clip-vit-base-patch32  (512 dimensions)\n`);

  const embeddings = { ...existing };
  let   ok = 0, fail = 0;

  // Process one at a time to respect HF rate limits
  for (let i = 0; i < toProcess.length; i++) {
    const product = toProcess[i];
    const tag = `[${i + 1}/${toProcess.length}]`;
    process.stdout.write(`  ${tag} ${product.name}… `);

    try {
      const imgBuf    = await fetchImage(product.image);
      const embedding = await getClipEmbedding(imgBuf, product.name);
      embeddings[product.id] = embedding;
      ok++;
      process.stdout.write(`✓ (dim=${embedding.length})\n`);
    } catch (err) {
      fail++;
      process.stdout.write(`✗ ${err.message}\n`);
    }

    // Small pause between requests to be polite to the HF API
    if (i < toProcess.length - 1) await sleep(300);
  }

  // Save
  fs.writeFileSync(OUT_PATH, JSON.stringify(embeddings, null, 2));

  const total = Object.keys(embeddings).length;
  console.log(`\n✅  Done — ${ok} computed, ${fail} failed.`);
  console.log(`   Saved ${total}/${products.length} embeddings → data/embeddings.json`);
  console.log('\n   Restart the server to activate CLIP mode.\n');
}

main().catch(err => {
  console.error('\n❌  Fatal error:', err.message);
  process.exit(1);
});
