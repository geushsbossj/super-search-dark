// ═══════════════════════════════════════════════════════════════════
//  الحدود بين المنطق والمنصة (ports)
//
//  كل حاجة في src/core/ مبتعرفش حاجة عن كلاودفلير: لا D1 ولا Workers
//  ولا تيليجرام. بتتكلم مع العالم من خلال الاتنين دول بس:
//
//     store     → التخزين (D1 النهارده، أي داتابيز تانية بكره)
//     messenger → تيليجرام (أو أي شات تاني لو حبيت)
//
//  عشان تنقل البوت على منصة تانية (Node + SQLite، Deno، VPS، Supabase…)
//  بتكتب ملف واحد بينفّذ واجهة store وملف لواجهة messenger، وبتغيّر
//  src/index.js بس. مفيش سطر في core بيتغير.
//  التفاصيل في README.md قسم "النقل لمنصة تانية".
// ═══════════════════════════════════════════════════════════════════

/**
 * واجهة التخزين. كل الدوال async.
 *
 * الإعدادات
 *   getSetting(key) → string|null
 *   setSetting(key, value) → void
 *   delSetting(key) → void
 *
 * الملفات
 *   addItem({file_id, file_unique_id, kind, title, mime_type, size, tags,
 *            chat_id, message_id, added_by}) → {uid, duplicate}
 *      لازم تكون atomic: ملف بنفس file_unique_id ما يتسجلش مرتين.
 *   getItem(uid) → row|null
 *   saveClassification(id, {clean_title, ext, category, tags, search_text,
 *                           confidence, needs_review, classified_at, title?}) → void
 *   deleteByUid(uid) → boolean
 *   retryByUid(uid) → boolean
 *
 * اللوب
 *   takeJobs(limit) → [{uid, file_id, title, clean_title, mime_type, size, ext, kind}]
 *      الملفات اللي مستنية استخراج نص (text_status = 'queued').
 *   ingestText(uid, {status, text_excerpt?, text_chars?, search_text?, extracted_at?, error?})
 *      بتخزن نتيجة الاستخراج. لو search_text اتحدث، فهرس البحث لازم يتحدث معاه.
 *
 * اللوب
 *   claimNext(staleBefore) → row|null
 *      لازم تكون atomic: صف واحد بس لكل لفة، حتى لو اتنين شغالين في نفس اللحظة.
 *      بتاخد أقدم صف pending، أو صف working اتقفل عليه وعدّى staleBefore.
 *      بترجّع الصف كامل + ticks متزودة بواحد.
 *   finishItem(id, {status, result?, cursor?, error?, attempts?}) → void
 *      لازم تفضي locked_at.
 *
 * البحث
 *   searchCandidates({tokens, mode, filters, limit}) → rows
 *      tokens: كلمات مطبعّة. mode: 'all' (كلها موجودة) أو 'any' (أي واحدة).
 *      filters: {category?, ext?, kind?, tag?}
 *      الصف لازم يشمل: uid, clean_title, title, size, status, category,
 *      ext, tags, search_text, confidence, added_at, kind.
 *      المتوقع إنها سريعة على مئات الآلاف من الصفوف (فهرس نص كامل).
 *   recent(limit) → rows   (بنفس الحقول، الأحدث الأول)
 *   listRecent(limit) → rows
 *   listByCategory(category, limit) → rows
 *   listReview(limit) → rows  (needs_review = 1)
 *   stats() → {total, bytes, pending, working, done, failed, categories:[{category,n}], lastTickAt, lastTick, lastError}
 *
 * سجل
 *   log(level, event, detail) → void
 */

/**
 * واجهة المراسلة.
 *
 *   sendText(chatId, text) → {ok, description?}
 *   sendItem(chatId, item) → {ok, description?}      (بيبعت الملف نفسه بالـ file_id)
 *   setWebhook(url, secretToken) → {ok, description?}
 *   getMe() → {ok, username?, description?}
 */

/**
 * قراءة الإعدادات من البيئة. أي منصة عندها env بشكل مختلف بتترجمه هنا.
 */
function splitList(raw) {
  return String(raw || '')
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function readConfig(env = {}) {
  const num = (v, d) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : d;
  };
  return {
    setupCode: String(env.SETUP_CODE || '').trim(),
    ownerId: String(env.OWNER_ID || '').trim(),
    allowedIds: [String(env.OWNER_IDS || env.ALLOWED_IDS || ''), String(env.OWNER_IDS_EXTRA || '')]
      .join(',')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    allowedChannels: String(env.ALLOWED_CHANNELS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    maxAttempts: num(env.MAX_ATTEMPTS, 5),
    maxTicks: num(env.MAX_TICKS, 500),
    leaseSeconds: num(env.LEASE_SECONDS, 300),
    // كام ملف يتصنّف في اللفة الواحدة. 5 آمن مع حدود البلان المجاني
    // (كل ملف ≈ 5 استعلامات، والحد 50 استعلام في اللفة).
    batchSize: Math.max(1, num(env.BATCH_SIZE, 500)),
    // حد التحميل: 20 ميجا مع السيرفر الرسمي، وبيتفتح للسيرفر المحلي
    maxDownloadBytes: num(env.MAX_DOWNLOAD_MB, 0) > 0 ? num(env.MAX_DOWNLOAD_MB, 0) * 1024 * 1024 : Infinity,
    // سقف النص المحفوظ من كل ملف. ده اللي بيحدد مساحة الداتابيز:
    // 1200 حرف ≈ 2.5 كيلو بايت للصف، يعني ≈ 200 ألف ملف في 500 ميجا.
    extractMaxChars: Math.min(num(env.EXTRACT_MAX_CHARS, 20000), 20000),
    extractToken: String(env.EXTRACT_TOKEN || ''),
    // باسوردات الأرشيف: من البيئة أو من ملف محلي (مش في الريبو).
    // بتتقري مرة واحدة وقت التشغيل، وما بتتطبعش ولا تتسجل أبداً.
    archivePasswords: splitList(env.ARCHIVE_PASSWORDS || ''),
  };
}
