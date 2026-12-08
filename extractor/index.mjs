#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════
//  extractor — بيشتغل على جهازك (مش على كلاودفلير)
//
//  بيسأل البوت: فيه ملفات محتاجة نص؟ بينزّل كل ملف من تيليجرام،
//  بيستخرج النص، ويرجّعه للفهرس عشان البحث يلاقيه.
//
//  التشغيل:
//    1) حط الإعدادات في extractor/.env  (شوف .env.example)
//    2) node extractor/index.mjs --once      ← لفة واحدة
//       node extractor/index.mjs             ← يفضل شغال
//
//  مفيش أي مكتبات: Node بس + pdftotext للـ PDF + ffmpeg للترجمة المدمجة.
// ═══════════════════════════════════════════════════════════════════════

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractText } from './extract-text.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

// ── إعدادات من البيئة أو من .env جنبه ──
function loadEnv() {
  const env = { ...process.env };
  try {
    const raw = readFileSync(join(HERE, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq === -1) continue;
      const k = t.slice(0, eq).trim();
      const v = t.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (!(k in env)) env[k] = v;
    }
  } catch {
    // مفيش .env، بنمشي على البيئة
  }
  return env;
}

const env = loadEnv();
const WORKER_URL = String(env.WORKER_URL || '').replace(/\/+$/, '');
const EXTRACT_TOKEN = env.EXTRACT_TOKEN || '';
const BOT_TOKEN = env.TELEGRAM_BOT_TOKEN || '';
const API_BASE = String(env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
const MAX_MB = Number(env.MAX_MB || 20);
const SLEEP_SECONDS = Number(env.SLEEP_SECONDS || 60);

const args = process.argv.slice(2);
const ONCE = args.includes('--once');
const DRY = args.includes('--dry-run');
const LIMIT = Number((args.find((a) => a.startsWith('--limit=')) || '').split('=')[1] || 10);

if (!WORKER_URL || !EXTRACT_TOKEN) {
  console.error('ناقص WORKER_URL أو EXTRACT_TOKEN. شوف extractor/.env.example');
  process.exit(1);
}

const log = (...a) => console.log(`[${new Date().toLocaleTimeString('ar-EG')}]`, ...a);

async function fetchJobs() {
  const res = await fetch(`${WORKER_URL}/jobs?limit=${LIMIT}`, {
    headers: { 'x-extract-token': EXTRACT_TOKEN },
  });
  if (!res.ok) throw new Error(`/jobs رجّع ${res.status}`);
  const data = await res.json();
  return data.jobs || [];
}

async function post(path, body) {
  const res = await fetch(`${WORKER_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-extract-token': EXTRACT_TOKEN },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} رجّع ${res.status}`);
  return res.json();
}

async function download(fileId) {
  if (!BOT_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN ناقص في .env');
  const r = await fetch(`${API_BASE}/bot${BOT_TOKEN}/getFile`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ file_id: fileId }),
  });
  const info = await r.json();
  if (!info.ok) throw new Error(`getFile: ${info.description || 'فشل'}`);

  const path = info.result.file_path;
  const size = info.result.file_size || 0;
  if (size > MAX_MB * 1024 * 1024) throw new Error(`الملف ${Math.round(size / 1048576)} ميجا، أكبر من الحد`);

  const fileRes = await fetch(`${API_BASE}/file/bot${BOT_TOKEN}/${path}`);
  if (!fileRes.ok) throw new Error(`تحميل الملف رجّع ${fileRes.status}`);
  return Buffer.from(await fileRes.arrayBuffer());
}

async function runOnePass() {
  const jobs = await fetchJobs();
  if (!jobs.length) {
    log('مفيش ملفات محتاجة استخراج دلوقتي.');
    return 0;
  }
  log(`فيه ${jobs.length} ملف محتاج استخراج.`);

  let done = 0;
  for (const job of jobs) {
    const label = `${job.uid} · ${job.clean_title || job.title}`;
    try {
      log(`بشتغل على: ${label}`);
      if (DRY) {
        log('  (تجربة بس، مش هحمّل)');
        continue;
      }
      const buffer = await download(job.file_id);
      const { text, method } = extractText({ buffer, ext: job.ext, mime: job.mime_type });
      const r = await post('/ingest', { uid: job.uid, text });
      if (r.status === 'done') {
        log(`  ✅ ${r.chars} حرف (${method})`);
        done += 1;
      } else {
        log(`  ⚠️ اتخطى: ${r.error || 'مفيش نص'}`);
      }
    } catch (err) {
      const reason = String(err?.message || err).slice(0, 250);
      log(`  ❌ ${reason}`);
      try {
        await post('/extract-fail', { uid: job.uid, reason });
      } catch (e2) {
        log(`  ❌ ومعرفتش أسجل الفشل: ${e2.message}`);
      }
    }
  }
  return done;
}

async function main() {
  log(`extractor شغال على ${WORKER_URL}${ONCE ? ' (لفة واحدة)' : ''}`);
  if (ONCE) {
    const n = await runOnePass();
    log(`خلصت. ${n} ملف اتضاف نصهم.`);
    return;
  }
  for (;;) {
    try {
      await runOnePass();
    } catch (err) {
      log(`خطأ في اللفة: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, SLEEP_SECONDS * 1000));
  }
}

main().catch((err) => {
  console.error('CRASH', err);
  process.exit(1);
});
