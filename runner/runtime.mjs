// ═══════════════════════════════════════════════════════════════════════
//  الـ runtime المشترك: نفس الكود بيشتغل على جهازك وعلى GitHub Actions.
//  الفرق الوحيد إن اللي بيشغّله هو اللي بيحدد امتى يقف (deadline).
//
//  كل حاجة هنا فوق طبقة التخزين (store) والمراسلة (messenger):
//  لو حبيت تنقل لـ D1 أو أي حاجة تانية، بتغيّر adapter واحد بس.
// ═══════════════════════════════════════════════════════════════════════

import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { installCommands as coreInstallCommands } from '../src/core/commands.js';
import { readConfig } from '../src/core/ports.js';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { createTelegramMessenger } from '../src/adapters/telegram-api.js';
import { extractInWorker } from './extract-pool.mjs';
import { extractText } from '../extractor/extract-text.mjs';
import { applyExtractedText } from '../src/core/extract.js';

// فوق الحجم ده بنفكّ في worker لوحده (القياس في bench/extract-throughput.mjs)
const WORKER_MIN_BYTES = Number(process.env.EXTRACT_WORKER_MIN_BYTES || 1048576);

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ── قراءة الإعدادات: من البيئة، وبتكمّل من .env لو موجود ──
export function loadEnv() {
  const env = { ...process.env };
  // data/.env هو المكان الافتراضي للأسرار (data/ مستثنى من git)
  for (const file of [join(ROOT, 'data', '.env'), join(ROOT, '.env'), join(ROOT, 'runner', '.env')]) {
    try {
      for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        const eq = t.indexOf('=');
        if (eq === -1) continue;
        const k = t.slice(0, eq).trim();
        const v = t.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
        if (!(k in env)) env[k] = v;
      }
    } catch {
      // مفيش ملف، ماشي
    }
  }
  return env;
}

export function createRuntime(envIn) {
  const env = envIn || loadEnv();
  if (!env.TELEGRAM_BOT_TOKEN) {
    throw new Error('ناقص TELEGRAM_BOT_TOKEN. حطه في .env في جذر المشروع.');
  }

  const DB_PATH = env.DB_PATH || join(ROOT, 'data', 'reven.db');
  mkdirSync(dirname(DB_PATH), { recursive: true });

  const store = createSqliteStore(DB_PATH, { searchMode: env.SEARCH_MODE });
  // في النسخة الملف الواحد (bundle) الـ schema بيتحط جوه الكود وقت البناء
  const schemaSql =
    typeof __REVEN_SCHEMA__ === 'string'
      ? __REVEN_SCHEMA__
      : readFileSync(join(ROOT, 'schema.sql'), 'utf8');
  ensureSchema(store._db, schemaSql);

  const config = readConfig(env);
  const rawMessenger = createTelegramMessenger(env);
  // بنسجّل كل رد بيتبعت، عشان اللوج يثبت مين اتكلم وإمتى
  const messenger = {
    ...rawMessenger,
    async sendText(chatId, text) {
      const r = await rawMessenger.sendText(chatId, text);
      log(`رد → ${chatId} (${String(text || '').length} حرف): ${String(text || '').replace(/\s+/g, ' ').slice(0, 80)}`);
      return r;
    },
    async sendDocument(chatId, doc) {
      const r = await rawMessenger.sendDocument(chatId, doc);
      log(`ملف → ${chatId}: ${doc?.filename || ''} ${r?.ok ? 'تم' : `فشل — ${r?.description || 'من غير سبب'}`}`);
      return r;
    },
    async sendItem(chatId, item) {
      const r = await rawMessenger.sendItem(chatId, item);
      log(`ملف الفهرسة → ${chatId}: ${item?.uid || ''} ${r?.ok ? 'تم' : `فشل — ${r?.description || 'من غير سبب'}`}`);
      return r;
    },
  };
  const app = createApp({ store, messenger, config });

  // باسوردات الأرشيف: من البيئة أو من data/archive-passwords.txt (مش في الريبو).
  // ما بتتطبعش ولا تتسجل في اللوج أبداً.
  function loadPasswords() {
    const fromEnv = String(env.ARCHIVE_PASSWORDS || '');
    const raw = fromEnv || (() => {
      try {
        return readFileSync(join(ROOT, 'data', 'archive-passwords.txt'), 'utf8');
      } catch {
        return '';
      }
    })();
    return String(raw)
      .split(/[\n,]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  }
  const passwords = loadPasswords();

  const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);

  // منيو الأوامر في تيليجرام — بتتظبط في كل تشغيل
  const installCommands = () => coreInstallCommands(messenger, log);
  const now = () => Math.floor(Date.now() / 1000);

  // ── تنزيل ملف من تيليجرام (نفس حد الـ 20 ميجا على أي استضافة) ──
  async function downloadFile(fileId) {
    const api = String(env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
    const token = env.TELEGRAM_BOT_TOKEN;
    const info = await (
      await fetch(`${api}/bot${token}/getFile`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ file_id: fileId }),
      })
    ).json();
    if (!info.ok) throw new Error(info.description || 'getFile فشل');
    const res = await fetch(`${api}/file/bot${token}/${info.result.file_path}`);
    if (!res.ok) throw new Error(`تحميل الملف رجّع ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  // ── استخراج النص: في نفس العملية، مفيش حد 10 مللي ثانية ──
  // استخراج بمجموعة عمّال: كذا ملف في نفس الوقت، والطابور بيتفضّى باستمرار.
  // كل ملف بيتحفظ لوحده أول ما يخلص، فإعادة التشغيل بتكمّل من مكانها.
  async function extractionPass(limit = 5, concurrency = Number(env.EXTRACT_CONCURRENCY || 1)) {
    const jobs = await store.takeJobs(limit);
    if (!jobs.length) return 0;
    const workers = Math.max(1, Math.min(concurrency, jobs.length));
    log(`استخراج: ${jobs.length} ملف · ${workers} في نفس الوقت`);
    let done = 0;
    const queue = [...jobs];
    const work = async (job) => {
      const label = `${job.uid} · ${job.clean_title || job.title}`;
      try {
        const buffer = await downloadFile(job.file_id);
        // الملفات الصغيرة: الاستخراج فيها أسرع من تكلفة فتح worker (القياس في bench).
        // الكبيرة: في worker لوحدها عشان pdftotext/7z ما يمسكوش الـ thread الرئيسي
        // ويسيبوا البوت مش قادر يرد.
        const payload = { buffer, ext: job.ext, mime: job.mime_type, passwords };
        const { text, method, files } = buffer.length > WORKER_MIN_BYTES
          ? await extractInWorker(payload)
          : extractText(payload);
        const applied = applyExtractedText(job, text, config.extractMaxChars);
        // كل ملف جوه الأرشيف بيتسجل: نجح ولا فشل وليه (مفيش حاجة بتضيع في صمت)
        const detail = files ? { result: JSON.stringify(files).slice(0, 900) } : {};
        await store.ingestText(job.uid, { ...applied, ...detail, extracted_at: now() });
        if (applied.status === 'done') {
          log(`  ✅ ${label} — ${applied.text_chars} حرف (${method})`);
          done += 1;
        } else {
          log(`  ⚠️ ${label} — ${applied.error}`);
        }
      } catch (err) {
        const reason = String(err?.message || err).slice(0, 250);
        log(`  ❌ ${label} — ${reason}`);
        await store.ingestText(job.uid, { status: 'skipped', error: reason, extracted_at: now() });
      }
    };
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (;;) {
          const job = queue.shift();
          if (!job) return;
          await work(job);
        }
      }),
    );
    return done;
  }

  // ── سحب الرسائل (long polling) ──
  //  الـ offset بيتحفظ في الداتابيز بعد كل دفعة، فلو العملية وقفت
  //  في أي لحظة، اللي بعدها بيكمّل من نفس المكان بالظبط: مفيش رسالة
  //  بتتعالج مرتين ومفيش رسالة بتضيع (تيليجرام بيحتفظ بيها 24 ساعة).
  const state = { stop: false };
  function requestStop() {
    state.stop = true;
  }

  async function pollLoop({ until = Infinity, onCycle } = {}) {
    let offset = Number(await store.getSetting('tg_offset')) || 0;
    const cleared = await messenger.deleteWebhook();
    if (cleared.ok) log('الويبهوك اتلغى، هسحب الرسائل بنفسي (long polling).');
    log(`السحب بدأ من update_id ${offset}`);

    while (!state.stop && Date.now() < until) {
      try {
        const r = await messenger.getUpdates(offset, 25);
        if (r.ok && Array.isArray(r.result) && r.result.length) {
          for (const update of r.result) {
            offset = update.update_id + 1;
            try {
              const kind = update.channel_post ? 'channel_post' : update.message ? 'message' : Object.keys(update).filter((k) => k !== 'update_id')[0] || 'other';
              const who = update.message?.from?.id ?? update.channel_post?.chat?.id ?? '?';
              const body = update.message?.text ?? (update.channel_post?.caption || update.channel_post?.document?.file_name || '');
              log(`تحديث ${update.update_id} · ${kind} · من ${who}: ${String(body).replace(/\s+/g, ' ').slice(0, 60)}`);
              await app.handleUpdate(update);
            } catch (err) {
              log(`خطأ في تحديث ${update.update_id}: ${err.message}`);
            }
            // بعد كل تحديث: لو العملية هتتقفل، ما نضيّعش اللي بعده
            await store.setSetting('tg_offset', offset);
          }
        } else if (!r.ok) {
          log(`getUpdates: ${r.description || 'فشل'}`);
          await new Promise((res) => setTimeout(res, 5000));
        }
      } catch (err) {
        log(`خطأ في السحب: ${err.message}`);
        await new Promise((res) => setTimeout(res, 5000));
      }
      if (onCycle) await onCycle();
    }
    log(`السحب وقف عند update_id ${offset}`);
    return offset;
  }

  return {
    env, DB_PATH, store, config, messenger, app, passwords,
    log, now, downloadFile, extractionPass, pollLoop, requestStop, installCommands,
  };
}
