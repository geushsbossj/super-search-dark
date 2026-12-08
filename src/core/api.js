// ═══════════════════════════════════════════════════════════════════════
//  واجهة الـ extractor (سكربت على جهازك) مع الوركر.
//  الوركر هنا بيعمل حاجتين بس: بيقول إيه الملفات اللي محتاجة نص،
//  وبيستقبل النص ويحطه في الفهرس. مفيش استخراج جوه الوركر.
// ═══════════════════════════════════════════════════════════════════════

import { applyExtractedText } from './extract.js';

export const MAX_JOBS_PER_CALL = 50;

export async function handleJobs({ store }, limit) {
  const n = Math.min(Math.max(Number(limit) || 20, 1), MAX_JOBS_PER_CALL);
  const jobs = await store.takeJobs(n);
  return { ok: true, count: jobs.length, jobs };
}

export async function handleIngest({ store, config }, body) {
  const uid = String(body?.uid || '');
  const text = String(body?.text || '');
  if (!uid) return { ok: false, error: 'uid ناقص' };

  const item = await store.getItem(uid);
  if (!item) return { ok: false, error: `مفيش ملف بالكود ${uid}` };

  const result = applyExtractedText(item, text, config.extractMaxChars);
  await store.ingestText(uid, {
    ...result,
    extracted_at: Math.floor(Date.now() / 1000),
  });

  return {
    ok: true,
    status: result.status,
    chars: result.text_chars || 0,
    error: result.error || null,
  };
}

export async function handleExtractFail({ store }, body) {
  const uid = String(body?.uid || '');
  if (!uid) return { ok: false, error: 'uid ناقص' };
  const item = await store.getItem(uid);
  if (!item) return { ok: false, error: `مفيش ملف بالكود ${uid}` };
  await store.ingestText(uid, {
    status: 'skipped',
    error: String(body?.reason || 'فشل الاستخراج').slice(0, 300),
    text_excerpt: '',
    text_chars: 0,
    extracted_at: Math.floor(Date.now() / 1000),
  });
  return { ok: true };
}
