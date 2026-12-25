// ═══════════════════════════════════════════════════════════════════════
//  التخزين على أي داتابيز SQLite-متوافقة (D1، SQLite محلي، LibSQL…)
//  بينفّذ واجهة store اللي في core/ports.js. ده الملف الوحيد في المشروع
//  اللي فيه SQL، وده اللي بيخلي نفس الكود يشتغل على كلاودفلير وعلى جهازك.
//
//  المتطلب الوحيد: prepare(sql).bind(...).all()/.first()/.run() بشكل D1.
//  عشان تضيف داتابيز جديدة، بتكتب ملف صغير بيترجم واجهتها للشكل ده
//  (شوف adapters/node/store-sqlite.mjs).
// ═══════════════════════════════════════════════════════════════════════

import { normalizeForSearch } from '../core/normalize.js';
import { splitChunks, chunkMaxCount } from '../core/entities.js';

const ROW_FIELDS =
  'i.uid, i.clean_title, i.title, i.size, i.status, i.category, i.ext, i.tags, ' +
  'i.search_text, i.confidence, i.added_at, i.kind, i.needs_review, ' +
  'i.text_status, i.text_excerpt, i.text_chars, i.lines, i.extract_error';

const ALLOWED_PATCH = [
  'title', 'clean_title', 'ext', 'category', 'tags', 'search_text',
  'confidence', 'needs_review', 'classified_at', 'mime_type', 'size',
  'text_status', 'text_excerpt', 'text_chars', 'lines', 'extracted_at', 'extract_error',
];

const now = () => Math.floor(Date.now() / 1000);

export function createSqlStore(db, options = {}) {
  // auto = جرّب FTS5 ولو فشل ارجع لـ LIKE. like = LIKE بس (للمقارنة والاختبار).
  const searchMode = String(options.searchMode || 'auto').toLowerCase();

  async function all(sql, ...binds) {
    const { results } = await db.prepare(sql).bind(...binds).all();
    return results || [];
  }

  async function first(sql, ...binds) {
    return db.prepare(sql).bind(...binds).first();
  }

  async function run(sql, ...binds) {
    return db.prepare(sql).bind(...binds).run();
  }

  // ── الإعدادات ──
  // قراية إعدادات بمفاتيح معروفة دفعة واحدة: خريطة «قطعة ← ملفات» محفوظة
  // في settings، والبحث محتاج أسماء ملفات القطع اللي الخريطة رشحتها — قراية
  // واحدة بدل مية استعلام.
  async function settingsByKeys(keys = []) {
    const list = (keys || []).map(String).filter(Boolean).slice(0, 2000);
    if (!list.length) return [];
    return all(`SELECT key, value FROM settings WHERE key IN (${list.map(() => '?').join(',')})`, ...list);
  }

  // أسماء ملفات دفعة واحدة: ترتيب مطابقات المحتوى محتاج عناوينها.
  async function itemsByUids(uids = []) {
    const list = (uids || []).map(String).filter(Boolean).slice(0, 400);
    if (!list.length) return [];
    return all(`SELECT uid, title, clean_title FROM items WHERE uid IN (${list.map(() => '?').join(',')})`, ...list);
  }

  // مفاتيح بنفس البداية: خريطة «قطعة ← ملفات» مفتاحها piece_uids_<رقم>،
  // ولازم نعرف القطع اللي عندها اسم واللي لسه من غير ما نقرا كل مفتاح لوحده.
  async function settingsPrefix(prefix, limit = 20000) {
    const p = String(prefix || '');
    if (!p) return [];
    return all('SELECT key, value FROM settings WHERE key LIKE ? LIMIT ?', `${p}%`, Number(limit) || 20000);
  }

  async function getSetting(key) {
    const row = await first('SELECT value FROM settings WHERE key = ?', key);
    return row ? row.value : null;
  }

  async function setSetting(key, value) {
    await run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      key,
      String(value),
      now(),
    );
  }

  async function delSetting(key) {
    await run('DELETE FROM settings WHERE key = ?', key);
  }

  // ── المالكين: قائمة، كل واحد بيتفعّل بكود التفعيل مرة واحدة ──
  async function getOwners() {
    const raw = await getSetting('owners');
    try {
      const list = JSON.parse(raw || '[]');
      return Array.isArray(list) ? list.map(String) : [];
    } catch {
      return [];
    }
  }

  async function addOwner(userId) {
    const id = String(userId);
    const list = await getOwners();
    // أول حساب اتسجل قبل ما القائمة تتوجد: بنضمه للقائمة الأول
    const legacy = await getSetting('owner_id');
    if (legacy && !list.includes(String(legacy))) list.unshift(String(legacy));
    if (!list.includes(id)) list.push(id);
    await setSetting('owners', JSON.stringify(list));
    await claimOwner(id); // أول واحد يبقى owner_id
    return list;
  }

  // شيل مالك. الحساب الأصلي (owner_id) ما بيتشالش: هو اللي بيمنع البوت
  // إنه يبدأ من الصفر لو القايمة اتلخبطت.
  async function delOwner(userId) {
    const id = String(userId || '').trim();
    if (!id) return { ok: false, why: 'no_id', list: await getOwners() };
    const original = String((await getSetting('owner_id')) || '');
    if (original && id === original) return { ok: false, why: 'original', list: await getOwners() };
    const list = (await getOwners()).filter((x) => String(x) !== id);
    await setSetting('owners', JSON.stringify(list));
    return { ok: true, list };
  }

  async function claimOwner(userId) {
    const existing = await getSetting('owner_id');
    if (existing) return existing;
    await run(
      `INSERT INTO settings (key, value, updated_at) VALUES ('owner_id', ?, ?)
       ON CONFLICT(key) DO NOTHING`,
      String(userId),
      now(),
    );
    return getSetting('owner_id');
  }

  // ── الملفات ──
  // نص بحث مبدئي من الاسم والكابشن، عشان الملف يبقى قابل للبحث
  // من أول ثانية حتى قبل ما اللوب يصنّفه.
  async function addItem(it) {
    const uid = randomHex(4);
    const t = now();
    const provisional = normalizeForSearch(`${it.title || ''} ${it.tags || ''}`);

    const res = await run(
      `INSERT OR IGNORE INTO items
         (uid, file_id, file_unique_id, kind, title, mime_type, size, tags,
          chat_id, message_id, added_by, added_at, status, search_text, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      uid,
      it.file_id,
      it.file_unique_id || null,
      it.kind || 'document',
      it.title,
      it.mime_type || '',
      it.size || 0,
      it.tags || '',
      it.chat_id ?? null,
      it.message_id ?? null,
      it.added_by ?? null,
      t,
      provisional,
      t,
    );

    if ((res?.meta?.changes ?? 0) > 0) return { uid, duplicate: false };

    const existing = it.file_unique_id
      ? await first('SELECT uid FROM items WHERE file_unique_id = ?', it.file_unique_id)
      : null;
    return { uid: existing ? existing.uid : uid, duplicate: true };
  }

  async function getItem(uid) {
    return first('SELECT * FROM items WHERE uid = ?', uid);
  }

  async function saveClassification(id, patch) {
    const sets = [];
    const binds = [];
    for (const key of ALLOWED_PATCH) {
      if (!(key in patch)) continue;
      sets.push(`${key} = ?`);
      let value = patch[key];
      if (Array.isArray(value)) value = value.join(' ');
      if (key === 'needs_review') value = value ? 1 : 0;
      binds.push(value ?? null);
    }
    if (!sets.length) return;
    sets.push('updated_at = ?');
    binds.push(now(), id);
    await run(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`, ...binds);
  }

  async function deleteByUid(uid) {
    const res = await run('DELETE FROM items WHERE uid = ?', uid);
    return (res?.meta?.changes ?? 0) > 0;
  }

  // ملف موجود عندنا بالفعل بس نصه ما اتعملش (فشل / اتخطى / نطاق غلط):
  // الزرار بيرجّعه الطابور بدل ما يعدّي عليه ويعمل نفسه مش شايفه.
  async function itemByUniqueId(fileUniqueId) {
    if (!fileUniqueId) return null;
    return first(
      'SELECT uid, chat_id, text_status, corpus_at, lines FROM items WHERE file_unique_id = ?',
      String(fileUniqueId),
    );
  }

  async function requeueExtract(uid, chatId = null) {
    const res = await run(
      `UPDATE items SET text_status = 'queued', extract_error = NULL, retry_after = 0,
              attempts = 0, updated_at = ?${chatId ? ', chat_id = ?' : ''}
        WHERE uid = ? AND COALESCE(text_status, '') NOT IN ('done', 'listed')`,
      ...(chatId ? [now(), Number(chatId), String(uid)] : [now(), String(uid)]),
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0) > 0;
  }

  // إعادة قراية ملف من الأول خالص (لإصلاح نص ضاع): الطابور والحالة مع بعض.
  // ⚠️ `retryByUid` مش كفاية: بيصفّر attempts بس ويسيب `ticks` — واللوب
  // بيسقط الملف فورًا لو ticks > maxTicks، فإعادة القراية كانت هتفشل في نفس
  // اللفة. وكمان لازم علامة «محفوظ في الكوربس» تتشال، وإلا الملف مايتعادش.
  async function reviveForRebuild(uid) {
    const res = await run(
      `UPDATE items SET status = 'pending', ticks = 0, attempts = 0, cursor = NULL,
              last_error = NULL, locked_at = NULL, retry_after = 0,
              corpus_at = 0, text_status = 'queued', updated_at = ?
        WHERE uid = ?`,
      now(),
      String(uid),
    );
    return (res?.meta?.changes ?? 0) > 0;
  }

  // الملفات اللي اتعلّمت فاشلة بسبب عدّاد اللفات: السبب ده مش عطل في الملف،
  // ده عدّاد التصنيف بيزيد على ملف مستني دوره في طابور الاستخراج. بترجع
  // الطابور بتصفير العدّاد، وتفضل في طابور النص زي ما هي.
  async function reviveTickFailed(limit = 500) {
    const res = await run(
      `UPDATE items SET status = 'pending', ticks = 0, attempts = 0, locked_at = NULL,
              retry_after = 0, updated_at = ?
        WHERE id IN (
          SELECT id FROM items
           WHERE status = 'failed' AND COALESCE(last_error, '') LIKE 'تجاوز حد اللفات%'
           ORDER BY COALESCE(size, 0) DESC LIMIT ?
        )`,
      now(),
      Number(limit) || 500,
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0);
  }

  // \u26a0\ufe0f \u0641\u0647\u0631\u0633 \u0627\u0644\u0628\u062d\u062b \u0627\u0644\u0646\u0635\u064a (FTS5) \u0645\u062a\u0632\u0627\u0645\u0646 \u0628\u0627\u0644\u0640triggers\u060c \u0644\u0643\u0646 \u0644\u0648 \u0627\u062a\u0639\u0645\u0644 \u0628\u0639\u062f \u0645\u0627
  // \u0627\u0644\u0635\u0641\u0648\u0641 \u0643\u0627\u0646\u062a \u0645\u0648\u062c\u0648\u062f\u0629 (\u0623\u0648 \u0627\u0633\u062a\u0631\u062c\u0627\u0639 \u062f\u0627\u062a\u0627\u0628\u064a\u0632 \u0646\u0627\u0642\u0635) \u0628\u064a\u0641\u0636\u0644 \u0641\u0627\u0636\u064a\u060c \u0648\u0643\u0644 \u0628\u062d\u062b
  // \u0628\u064a\u0631\u062c\u0651\u0639 \u0635\u0641\u0631 \u0648\u0627\u0644\u0645\u0644\u0641\u0627\u062a \u0645\u0648\u062c\u0648\u062f\u0629. \u062f\u0647 \u0627\u0644\u0644\u064a \u0634\u0641\u0646\u0627\u0647 \u0641\u064a \u0627\u0644\u0625\u0646\u062a\u0627\u062c: \u0635\u0641\u0631 \u0645\u0631\u0634\u062d
  // \u0639\u0644\u0649 \u00ab\u0643\u0648\u0631\u0633\u00bb \u0648\u0627\u0644\u0643\u0648\u0631\u0628\u0633 \u0634\u0627\u064a\u0641 1216 \u0642\u0637\u0639\u0629 \u0641\u064a\u0647\u0627 \u0627\u0644\u0643\u0644\u0645\u0629. \u0627\u0644\u0628\u0646\u0627\u0621 \u0645\u0646 \u0627\u0644\u062c\u062f\u0648\u0644
  // \u0646\u0641\u0633\u0647 \u0623\u0645\u0631 FTS5 \u0631\u0633\u0645\u064a ('rebuild')\u060c \u0648\u0628\u064a\u062a\u0646\u0641\u0630 \u0644\u0645\u0627 \u0646\u0644\u0627\u0642\u064a \u0627\u0644\u0641\u0647\u0631\u0633 \u0641\u0627\u0636\u064a \u0628\u0633.
  async function ftsFinds(table, probeRow) {
    if (!probeRow || !probeRow.text) return false;
    const w = String(probeRow.text).split(' ').filter(Boolean)[0];
    if (!w) return false;
    try {
      const hit = await first(`SELECT rowid FROM ${table} WHERE ${table} MATCH ? LIMIT 1`, `"${w}"*`);
      return Boolean(hit) && Number(hit.rowid) === Number(probeRow.id);
    } catch { return false; }
  }

  async function rebuildSearchIndex({ force = false } = {}) {
    const one = async (sql) => { try { const r = await first(sql); return Number(r?.n || 0); } catch { return -1; } };
    const items = await one('SELECT count(*) AS n FROM items');
    const withText = await one("SELECT count(*) AS n FROM items WHERE length(coalesce(search_text,''))>0");
    const chunks = await one('SELECT count(*) AS n FROM chunks');
    const out = { items, withText, chunks, fixedText: 0, rebuiltItems: false, rebuiltChunks: false, itemsOk: true, chunksOk: true };
    // نص البحث فاضي للكل: بنعيد بناءه من الاسم والتاجات والتصنيف (التطبيع في JS).
    if (items > 0 && withText === 0) {
      const rows = await all('SELECT id, title, clean_title, tags, category, ext FROM items');
      for (const r of rows) {
        const st = normalizeForSearch([r.clean_title || r.title || '', r.tags || '', r.category || '', r.ext || ''].join(' '));
        if (!st) continue;
        try { await run('UPDATE items SET search_text = ? WHERE id = ?', st, r.id); out.fixedText += 1; } catch { /* الصف اللي بيفشل ما يوقفش الباقي */ }
      }
    }
    // القياس الحقيقي: صف نعرفه موجود، والفهرس بيلاقيه ولا لأ.
    let probe = null;
    try { probe = await first("SELECT id, search_text AS text FROM items WHERE length(coalesce(search_text,''))>0 LIMIT 1"); } catch { probe = null; }
    out.itemsOk = !probe ? true : await ftsFinds('items_fts', probe);
    if (force || !out.itemsOk) {
      try { await run("INSERT INTO items_fts(items_fts) VALUES('rebuild')"); out.rebuiltItems = true; } catch { /* الفهرس مش موجود */ }
    }
    let cprobe = null;
    try { cprobe = await first("SELECT id, search_text AS text FROM chunks WHERE length(coalesce(search_text,''))>0 LIMIT 1"); } catch { cprobe = null; }
    out.chunksOk = !cprobe ? true : await ftsFinds('chunks_fts', cprobe);
    if (force || !out.chunksOk) {
      try { await run("INSERT INTO chunks_fts(chunks_fts) VALUES('rebuild')"); out.rebuiltChunks = true; } catch { /* الفهرس مش موجود */ }
    }
    return out;
  }

  // \u062a\u0631\u0642\u064a\u0629 \u0627\u0644\u0645\u0642\u0627\u0637\u0639 \u0644\u0644\u0645\u0644\u0641\u0627\u062a \u0627\u0644\u0642\u062f\u064a\u0645\u0629: \u0627\u0644\u0646\u0635 \u0645\u0648\u062c\u0648\u062f \u0641\u064a \u0627\u0644\u062f\u0627\u062a\u0627\u0628\u064a\u0632 \u0623\u0635\u0644\u0627\u064b
  // (text_excerpt \u0644\u062d\u062f ٢٠ \u0623\u0644\u0641 \u062d\u0631\u0641)\u060c \u0641\u0645\u0634 \u0645\u062d\u062a\u0627\u062c\u064a\u0646 \u0646\u0639\u064a\u062f \u0642\u0631\u0627\u064a\u0629 \u0623\u064a \u0645\u0644\u0641 \u2014
  // \u0628\u0646\u0642\u0633\u0651\u0645\u0647 \u0645\u0642\u0627\u0637\u0639 \u0645\u0646 \u062c\u062f\u064a\u062f \u0628\u0627\u0644\u0633\u0642\u0641 \u0627\u0644\u062c\u062f\u064a\u062f (\u0643\u0627\u0646\u062a ١٢٠٠ \u062d\u0631\u0641\u060c \u0628\u0642\u062a ٨٠٠٠).
  // \u0645\u0631\u0629 \u0648\u0627\u062d\u062f\u0629 \u0628\u0639\u0644\u0645 \u0641\u064a settings.
  async function backfillChunks({ limit = 3000 } = {}) {
    const want = String(chunkMaxCount());
    const flag = await first("SELECT value FROM settings WHERE key = 'chunks_cover'");
    if (String(flag?.value || '') === want) return { done: 0, skipped: true };
    // كل الدفعات، مش دفعة واحدة: ٣٠٠٠ ملف مش سقف للشغل، هو حجم الصفحة بس.
    // والقاعدة اللي اتكسرت قبل كده: مفيش سقف على عدد الملفات اللي بتتحسن.
    let done = 0;
    let chars = 0;
    let budgetHit = false;
    let last = 0;
    for (;;) {
      const rows = await all(
        "SELECT id, uid, text_excerpt FROM items WHERE id > ? AND length(coalesce(text_excerpt,'')) > 1200 ORDER BY id LIMIT ?",
        last,
        Number(limit) || 3000,
      );
      if (!rows.length) break;
      for (const r of rows) {
        last = r.id;
        const chunks = splitChunks(String(r.text_excerpt || ''));
        if (!chunks.length) continue;
        await run('DELETE FROM chunks WHERE item_id = ?', r.id);
        chunkCharsCache = null;
        const wrote = await writeChunks(r.id, chunks);
        chars += wrote;
        done += 1;
        if (!wrote) { budgetHit = true; break; }
      }
      if (budgetHit) break;
    }
    // إعادة بناء فهرس المقاطع بعد الحذف والإضافة: المقاطع الجديدة لازم تبقى
    // في الفهرس فورًا، مش بعد ما حد يلاحظ إن MATCH بيرجع صفر.
    let ftsRebuilt = false;
    try { await run("INSERT INTO chunks_fts(chunks_fts) VALUES('rebuild')"); ftsRebuilt = true; } catch { ftsRebuilt = false; }
    await run("INSERT INTO settings (key, value, updated_at) VALUES ('chunks_cover', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", want, now());
    return { done, chars, budgetHit, ftsRebuilt, skipped: false };
  }

  // ⚠️ ملف متعلّم «خلص» ونصه صفر = حالة مستحيلة: الاستخراج إما بيرجّع نص
  // (done + حروف) أو بيرجّعه skipped بسبب واضح. الحالة دي معناها إن النص ضاع
  // أو ما اتكتبش، والملف بيبقى غير موجود في البحث خالص. قِسنا ٨٨ ملف كده من
  // ٨٨٤. بيرجع للطابور لوحده، بحد أقصى محاولتين، عشان ما يلفّش للأبد.
  // ⚠️ ملف متعلّم «خلص» ونصه صفر = حالة مستحيلة: الاستخراج إما بيرجّع نص
  // (done + حروف) أو skipped بسبب واضح. الحالة دي معناها إن النص ضاع أو ما
  // اتكتبش، والملف بيبقى غير موجود في البحث خالص (قِسنا ٨٨ من ٨٨٤).
  // العدّاد هنا في settings بمفتاح خاص، **مش** stranded_tries: العمود ده
  // بيستخدمه منطق تاني (ترجيع الملفات المركونة)، وأول نسخة من الحارس
  // استخدمته فلقى ملفات عدّادها قديم وعلّمها فاشلة من غير محاولة حقيقية.
  async function requeueEmptyText({ limit = 200, maxTries = 2 } = {}) {
    const cap = Math.max(1, Number(maxTries) || 2);
    let tries = {};
    try { tries = JSON.parse((await getSetting('empty_text_tries')) || '{}') || {}; } catch { tries = {}; }
    const rows = await all(
      `SELECT id, uid FROM items
        WHERE status = 'done' AND COALESCE(text_chars, 0) = 0
        ORDER BY id LIMIT ?`,
      Math.max(1, Number(limit) || 200),
    );
    let requeued = 0;
    let dead = 0;
    const next = {};
    for (const r of rows) {
      const uid = String(r.uid);
      const t = Number(tries[uid] || 0);
      if (t >= cap) {
        await run("UPDATE items SET status = 'failed', last_error = 'نص صفر بعد محاولتين', updated_at = ? WHERE id = ?", now(), r.id);
        dead += 1;
        continue;
      }
      await run(
        `UPDATE items
            SET status = 'pending', attempts = 0, cursor = NULL, locked_at = NULL,
                last_error = NULL, retry_after = 0, updated_at = ?
          WHERE id = ?`,
        now(),
        r.id,
      );
      next[uid] = t + 1;
      requeued += 1;
    }
    // بنحفظ عدّاد الملفات اللي لسه في الحالة دي بس، عشان ما يكبرش للأبد.
    const alive = new Set(rows.map((r) => String(r.uid)));
    for (const [k, v] of Object.entries(tries)) if (!next[k] && alive.has(k) && Number(v) > 0) next[k] = Number(v);
    try { await setSetting('empty_text_tries', JSON.stringify(next)); } catch { /* مش قاتل */ }
    const leftRow = await first("SELECT count(*) AS n FROM items WHERE status = 'done' AND COALESCE(text_chars,0) = 0");
    return { requeued, dead, left: Number(leftRow?.n || 0) };
  }

  // تراجع عن تعليم «نص صفر بعد محاولتين» اللي حصل بالغلط من أول نسخة من
  // الحارس (كان بيقرا عدّاد مش بتاعه): الملفات ترجع للطابور بمحاولة نظيفة.
  async function reviveEmptyFailed() {
    const res = await run(
      "UPDATE items SET status = 'pending', attempts = 0, cursor = NULL, locked_at = NULL, last_error = NULL, retry_after = 0, updated_at = ? WHERE status = 'failed' AND last_error = 'نص صفر بعد محاولتين'",
      now(),
    );
    try { await setSetting('empty_text_tries', '{}'); } catch { /* مش قاتل */ }
    return res?.meta?.changes ?? 0;
  }

  // ⚠️ ملف النص بتاعه فشل (تنزيل ناقص EMPTY_PART، أو zip تالف) بيفضل فاشل
  // للأبد من غير ما حد يعيد محاولته، وبيتحسب في الطابور كأنه شغل جاري.
  // بنعيد المحاولة مرتين بفاصل، وبعد كده بنعلّمه «فشل نهائي» بعلامة في
  // extract_error عشان يبان في القايمة وميتحسبش شغل جاري.
  async function retryFailedText({ limit = 100, maxTries = 2, gapSeconds = 600 } = {}) {
    const cap = Math.max(1, Number(maxTries) || 2);
    const gap = Math.max(0, Number(gapSeconds) || 0);
    let tries = {};
    try { tries = JSON.parse((await getSetting('text_retry_tries')) || '{}') || {}; } catch { tries = {}; }
    const rows = await all(
      `SELECT id, uid, extract_error FROM items
        WHERE text_status = 'failed' AND COALESCE(extract_error, '') NOT LIKE 'final:%'
        ORDER BY COALESCE(size, 0) ASC, id ASC LIMIT ?`,
      Math.max(1, Number(limit) || 100),
    );
    let requeued = 0;
    let final = 0;
    for (const r of rows) {
      const uid = String(r.uid);
      const t = Number(tries[uid] || 0);
      if (t >= cap) {
        await run(
          "UPDATE items SET extract_error = ?, updated_at = ? WHERE id = ?",
          `final: ${String(r.extract_error || 'فشل').slice(0, 160)}`,
          now(),
          r.id,
        );
        final += 1;
        continue;
      }
      await run(
        `UPDATE items SET text_status = 'queued', extract_error = NULL, retry_after = ?, updated_at = ?
          WHERE id = ?`,
        now() + gap,
        now(),
        r.id,
      );
      tries[uid] = t + 1;
      requeued += 1;
    }
    try { await setSetting('text_retry_tries', JSON.stringify(tries)); } catch { /* مش قاتل */ }
    return { requeued, final };
  }

  // قايمة الفاشلين نهائي بأسمائهم وأحجامهم (للتقرير، مش للقراية).
  async function finalTextFailed(limit = 100) {
    return all(
      `SELECT uid, title, size, ext, extract_error FROM items
        WHERE text_status = 'failed' AND COALESCE(extract_error, '') LIKE 'final:%'
        ORDER BY COALESCE(size, 0) DESC LIMIT ?`,
      Math.max(1, Number(limit) || 100),
    );
  }

  async function retryByUid(uid) {
    const res = await run(
      `UPDATE items SET status = 'pending', attempts = 0, cursor = NULL,
              last_error = NULL, locked_at = NULL, updated_at = ?
        WHERE uid = ? AND status IN ('failed', 'done')`,
      now(),
      uid,
    );
    return (res?.meta?.changes ?? 0) > 0;
  }

  // ── اللوب ──
  // retry_after بيحترم دلوقتي: الملف اللي اتأجّل 45 دقيقة ما بيترجعش قبل
  // معاده، وإلا كان هيتاخد تاني في نفس اللحظة ويلف على نفسه.
  async function claimNext(staleBefore) {
    const t = now();
    return first(
      `UPDATE items
          SET status = 'working', locked_at = ?, ticks = ticks + 1, updated_at = ?
        WHERE id = (
          SELECT id FROM items
           WHERE (status = 'pending' AND COALESCE(retry_after, 0) <= ?)
              OR (status = 'working' AND COALESCE(locked_at, 0) < ?)
           ORDER BY id ASC
           LIMIT 1
        )
        RETURNING *`,
      t,
      t,
      t,
      staleBefore,
    );
  }

  // الملفات اللي نصها مستني استخراج وحالتها 'done' (اتأجلت في النسخ القديمة
  // ومحدش رجّعها): بترجع الطابور بدل ما تفضل مركونة للأبد.
  // ⚠️ حلقة: نفس الملفات بترجع كل دورة.
  // الشرط (status='done' والنص لسه مستني) بيفضل صح بعد الترجيع، فالدالة كانت
  // بترجّع **نفس أول ٦٠ صف** كل ٣٠ ثانية: التصنيف بيخلّصهم، الترجيع بيرجّعهم،
  // وهكذا للأبد — ونصّهم ما بيتقراش أصلًا. اتشافت في التشغيل 49091182568
  // وفي تشغيل القياس: "تصنيف: خلّص 60 ملف" و"♻️ 60 ملف ... رجع الطابور"
  // كل نص دقيقة.
  // الإصلاح: عدّاد محاولات (ticks) + تأجيل ١٠ دقايق بدل صفر، وبعد ٦ محاولات
  // الملف بيتعلّم فاشل بسبب مكتوب — يبان في الأرقام بدل ما يلفّ في الخفاء.
  async function requeueStranded(limit = 40) {
    const t = now();
    const MAX_TICKS = Math.max(1, Number(process.env.STRANDED_MAX_TICKS || 6));
    // دقيقتين مش عشر: التأجيل ده بيمنع التكرار، لكنه بيوقّف الملف عن طابور
    // الاستخراج كمان (takeJobs بتحترم retry_after)، فالتأجيل الطويل كان
    // بيسيب الطابور فاضي بدل ما يقرا.
    const DELAY = Math.max(0, Number(process.env.STRANDED_DELAY_SECONDS || 120));
    // إصلاح: أول نسخة من الإصلاح استخدمت `ticks` كعدّاد، و`ticks` بيزيد في
    // كل لفة تصنيف عادية — فوقعت ملفات سليمة "فاشلة". اللي اتعلّم بالسبب
    // ده ولسه ما استنفدش محاولات الترجيع بيرجع الطابور.
    await run(
      `UPDATE items SET text_status = 'queued', extract_error = NULL, retry_after = 0, updated_at = ?
        WHERE text_status = 'failed' AND extract_error LIKE 'stranded:%'
          AND COALESCE(stranded_tries, 0) < ?`,
      t,
      MAX_TICKS,
    );
    await run(
      `UPDATE items SET text_status = 'failed', extract_error = 'stranded: النص ما اتخزنش بعد محاولات', updated_at = ?
        WHERE status = 'done' AND text_status IN ('queued', 'coverage') AND COALESCE(stranded_tries, 0) >= ?`,
      t,
      MAX_TICKS,
    );
    const res = await run(
      `UPDATE items SET status = 'pending', retry_after = ?, locked_at = NULL,
              stranded_tries = COALESCE(stranded_tries, 0) + 1, updated_at = ?
        WHERE id IN (
          SELECT id FROM items
           WHERE status = 'done' AND text_status IN ('queued', 'coverage')
             AND COALESCE(stranded_tries, 0) < ?
           ORDER BY COALESCE(stranded_tries, 0) ASC, COALESCE(updated_at, 0) ASC LIMIT ?
        )`,
      t + DELAY,
      t,
      MAX_TICKS,
      Number(limit) || 40,
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0);
  }

  async function finishItem(id, patch) {
    const t = now();
    const sets = ['locked_at = NULL', 'updated_at = ?'];
    const binds = [t];

    if (patch.status) { sets.push('status = ?'); binds.push(patch.status); }
    if ('result' in patch) { sets.push('result = ?'); binds.push(patch.result); }
    if ('cursor' in patch) { sets.push('cursor = ?'); binds.push(patch.cursor); }
    if ('error' in patch) { sets.push('last_error = ?'); binds.push(patch.error); }
    if ('attempts' in patch) { sets.push('attempts = ?'); binds.push(patch.attempts); }

    binds.push(id);
    await run(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`, ...binds);
  }

  // ── البحث ──
  function filterClauses(filters) {
    const where = [];
    const binds = [];
    // نطاق الفهرس: قناة واحدة بس. أي بحث أو عدّ بيتقفل على القناة دي.
    if (filters.chat_id) { where.push('i.chat_id = ?'); binds.push(Number(filters.chat_id)); }
    if (filters.category) { where.push('i.category = ?'); binds.push(filters.category); }
    if (filters.ext) { where.push('i.ext = ?'); binds.push(filters.ext); }
    if (filters.kind) { where.push('i.kind = ?'); binds.push(filters.kind); }
    if (filters.tag) { where.push("i.tags LIKE ? ESCAPE '\\'"); binds.push(`%${filters.tag}%`); }
    return { where, binds };
  }

  async function searchFts(tokens, mode, filters, limit) {
    const { where, binds } = filterClauses(filters);
    const params = [];
    let sql = `SELECT ${ROW_FIELDS} FROM items_fts JOIN items i ON i.id = items_fts.rowid`;

    if (tokens.length) {
      const expr = tokens.map((t) => `${t}*`).join(mode === 'any' ? ' OR ' : ' AND ');
      where.unshift('items_fts MATCH ?');
      params.push(expr);
    }
    sql += ` WHERE ${where.length ? where.join(' AND ') : '1=1'}`;
    sql += tokens.length ? ' ORDER BY items_fts.rank LIMIT ?' : ' ORDER BY i.added_at DESC LIMIT ?';

    return all(sql, ...params, ...binds, limit);
  }

  async function searchLike(tokens, mode, filters, limit) {
    const { where, binds } = filterClauses(filters);
    const params = [];
    if (tokens.length) {
      const clauses = tokens.map(() => "i.search_text LIKE ? ESCAPE '\\'");
      where.unshift(`(${clauses.join(mode === 'any' ? ' OR ' : ' AND ')})`);
      for (const t of tokens) params.push(`%${String(t).slice(0, 15)}%`);
    }
    const sql = `SELECT ${ROW_FIELDS} FROM items i
                  WHERE ${where.length ? where.join(' AND ') : '1=1'}
                  ORDER BY i.added_at DESC LIMIT ?`;
    return all(sql, ...params, ...binds, limit);
  }

  async function searchCandidates({ tokens = [], mode = 'all', filters = {}, limit = 40 }) {
    if (searchMode === 'like') return searchLike(tokens, mode, filters, limit);
    try {
      return await searchFts(tokens, mode, filters, limit);
    } catch (err) {
      // لو الداتابيز مش فيها FTS5، بنكمل بالـ LIKE بدل ما البحث يقع
      await log('warn', 'fts_fallback', String(err?.message || err));
      return searchLike(tokens, mode, filters, limit);
    }
  }

  async function recent(limit = 300, filters = {}) {
    const f = filterClauses(filters);
    return all(
      `SELECT ${ROW_FIELDS} FROM items i
        WHERE ${f.where.length ? f.where.join(' AND ') : '1=1'}
        ORDER BY i.added_at DESC LIMIT ?`,
      ...f.binds,
      limit,
    );
  }

  async function listRecent(limit = 20) {
    return all(`SELECT ${ROW_FIELDS} FROM items i ORDER BY i.added_at DESC, i.id DESC LIMIT ?`, limit);
  }

  async function listByCategory(category, limit = 20) {
    return all(
      `SELECT ${ROW_FIELDS} FROM items i WHERE i.category = ? ORDER BY i.added_at DESC LIMIT ?`,
      category,
      limit,
    );
  }

  async function listReview(limit = 10) {
    return all(
      `SELECT ${ROW_FIELDS} FROM items i WHERE i.needs_review = 1 ORDER BY i.added_at DESC LIMIT ?`,
      limit,
    );
  }

  // ── طابور الاستخراج ──
  async function takeJobs(limit = 20, chatId = null, bucket = null) {
    // فلتر الامتدادات: تشغيل يتوجّه لنوع معيّن بس — أرشيفات، أو أجزاء مقسّمة
    // (.001 .002 ...) اللي مرحلة الأسماء ما بتشوفهاش أصلاً لأن ARCHIVE_EXT
    // مفيهاش أرقام الأجزاء. القايمة من QUEUE_ONLY_EXT بفواصل، وفاضية = زي الأول.
    const onlyExt = String(process.env.QUEUE_ONLY_EXT || '')
      // البادئة ext: بتيجي من مدخل trace_text في الوركفلو (سقف ٢٥ مدخل، مفيش
      // مكان لمدخل جديد)، فبنشيلها هنا عشان القيمة تفضل "001,002" في أي مكان تاني.
      .replace(/^\s*ext\s*:/i, '')
      .split(/[\s,]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
    const extClause = onlyExt.length
      ? ` AND LOWER(COALESCE(ext, '')) IN (${onlyExt.map(() => '?').join(',')})`
      : '';
    // ⚠️ التشغيل الموجّه (ext:) بيشيل استثناء «عنده نص خلاص». الاستثناء ده
    // بيحمي الملفات المقروءة من إعادة التنزيل في المرور العادي، لكنه كان
    // بيخلّي الأجزاء اللي اترجعت الطابور (requeuePartsByExt بتعملهم 'queued'
    // ونصّهم لسه مسجّل) مستحيل تتسحب: التشغيل الموجّه بيطلبها بالاسم، والفلتر
    // بيرميها. النتيجة: تشغيل موجّه يقعد ساعتين وما يلمسش ولا ملف.
    // نطاق الفهرس: ملفات القناة المتثبتة بس. ملفات أي قناة تانية ما بتدخلش
    // طابور الاستخراج أصلاً، فما بتتحمّلش وما بتتحفظش في الكوربس.
    const scope = chatId ? ' AND chat_id = ?' : '';
    // قسمين ثابتين عشان مفيش تجويع: قسم للملفات اللي ما اتقرتش ولا مرة،
    // وقسم للملفات اللي محتاجة تكمّل لآخر مدخل. بدون التقسيم ده، ملفات
    // جديدة بتوصل على طول = المرور العميق ما بيبدأش أبدًا.
    const part = bucket === 'unread' ? ' AND COALESCE(text_chars, 0) < 20000'
      : bucket === 'partial' ? ' AND COALESCE(text_chars, 0) >= 20000'
        // الجديد اللي لسه ما اتقراش: بيتسحب في قسم لوحده عشان يتقرا أول ما يوصل
        // ومستنيش ورا الأرشيفات القديمة.
        : bucket === 'fresh' ? ` AND COALESCE(text_chars, 0) < 20000 AND COALESCE(added_at, 0) >= ${Math.floor(Date.now() / 1000) - 86400}`
          : '';
    return all(
      `SELECT uid, chat_id, message_id, file_id, title, clean_title, mime_type, size, ext, kind, tags, attempts,
              COALESCE(text_chars, 0) AS text_chars, COALESCE(corpus_at, 0) AS corpus_at
         FROM items WHERE text_status IN ('queued', 'coverage', 'listed')${part}
           AND COALESCE(retry_after, 0) <= ?${scope}${extClause}
           -- ملف طلع منه نص خلاص ما يتنزّلش وما يتقريش تاني. المرور التاني
           -- (تغطية كل مدخلات الأرشيف) بيعلّمه 'coverage' وهو اللي بيعدي.
           -- إلا لو النص موجود بس لسه ما اترفعش للكوربس (محتاج يترفع عشان يبقى
           -- قابل للبحث)، أو ده مرور تغطية معلّم.
           -- 'listed' معناها: الاسم وقايمة اللي جوّه اتفهرسوا، والمحتوى لسه ما
           -- اتقراش. الملف ده لازم يرجع للطابور مهما كان فيه نص في الكوربس.
           ${onlyExt.length ? '' : `AND (COALESCE(text_chars, 0) = 0 OR text_status = 'coverage'
                OR text_status = 'listed' OR COALESCE(corpus_at, 0) = 0)`}
        -- التغطية قبل العمق: الملف اللي ما اتقراش ولا مرة الأول (أول شريحة)،
        -- بعده اللي نصه اتقرا ولسه مش في الكوربس، وأخيرًا المرور الأعمق.
        -- الترتيب جوه كل مجموعة بالـ id عشان أجزاء المجموعة تتسحب بالترتيب.
        -- الترتيب بالـ id: أجزاء المجموعة لازم تتسحب بترتيبها (اللزق بيعتمد
        -- على كده). أولوية الجديد بتتظبط في القسم اللي فوق، مش بالترتيب ده.
        -- الأحدث من ساعة الأول: الملف اللي المالك رافعه دلوقتي يتقرا على طول
        -- مهما كان حجمه (ده "الجديد الأول" اللي طلبه).
        ORDER BY (CASE WHEN COALESCE(added_at, 0) >= ${Math.floor(Date.now() / 1000) - 7 * 86400} THEN 0 ELSE 1 END),
                 (CASE WHEN COALESCE(added_at, 0) >= ${Math.floor(Date.now() / 1000) - 7 * 86400} THEN COALESCE(added_at, 0) ELSE 0 END) DESC,
                 (CASE WHEN COALESCE(text_chars, 0) < 20000 THEN 0 ELSE 1 END),
                 (CASE WHEN COALESCE(text_chars, 0) > 0 AND COALESCE(corpus_at, 0) = 0 THEN 0 ELSE 1 END),
                 -- الصغير قبل الكبير: العدّ اللي بيتابع المالك بيزيد بسرعة،
                 -- والعماليق (جيجا وجيجا) آخر الطابور. نفس الشغل بالظبط،
                 -- بس التقدّم اللي بيشوفه بيبان. أجزاء المجموعة بتتسحب
                 -- بترتيبها من قايمة المجموعة نفسها، فالترتيب ده ما بيكسرهاش.
                 (CASE WHEN COALESCE(size, 0) >= 1073741824 THEN 1 ELSE 0 END) ASC,
                 COALESCE(size, 0) ASC,
                 id ASC
        LIMIT ?`,
      now(), ...(chatId ? [Number(chatId)] : []), ...onlyExt, limit,
    );
  }

  // ── مرحلة الأسماء (pass one) ──
  // الملف اللي لسه ما اتلمسش خالص. اسمه مفهرس في البحث من لحظة تصنيفه
  // (search_text)، فالرخيص اللي ناقص هو قايمة اللي جوّه الأرشيف.
  async function takeListingJobs(limit = 20, chatId = null, archiveExts = []) {
    const exts = (archiveExts || []).map((e) => String(e || '').toLowerCase()).filter(Boolean);
    if (!exts.length) return [];
    const scope = chatId ? ' AND chat_id = ?' : '';
    const inList = `LOWER(COALESCE(ext, '')) IN (${exts.map(() => '?').join(',')})`;
    return all(
      `SELECT uid, chat_id, message_id, file_id, title, clean_title, mime_type, size, ext, kind, tags, attempts,
              COALESCE(text_chars, 0) AS text_chars, COALESCE(corpus_at, 0) AS corpus_at
         FROM items WHERE text_status = 'queued' AND ${inList}${scope}
           AND COALESCE(retry_after, 0) <= ?
        ORDER BY COALESCE(size, 0) ASC, id ASC
        LIMIT ?`,
      ...exts, ...(chatId ? [Number(chatId)] : []), now(), Number(limit) || 1,
    );
  }

  // الملفات اللي اتسجل اسمها ولسه محتاجة قراية المحتوى. المرحلة التانية
  // بتشتغل على دي بالتوازي مع تسجيل الأرشيف، عشان عدّاد السطور يتحرك من
  // غير ما نستنى طابور الأرشيف يخلص.
  async function takeListedJobs(limit = 20, chatId = null) {
    const scope = chatId ? ' AND chat_id = ?' : '';
    return all(
      `SELECT uid, chat_id, message_id, file_id, title, clean_title, mime_type, size, ext, kind, tags, attempts,
              COALESCE(text_chars, 0) AS text_chars, COALESCE(corpus_at, 0) AS corpus_at
         FROM items WHERE text_status = 'listed'${scope}
           AND COALESCE(retry_after, 0) <= ?
        ORDER BY COALESCE(size, 0) ASC, id ASC LIMIT ?`,
      ...(chatId ? [Number(chatId)] : []), now(), Number(limit) || 1,
    );
  }

  // كام أرشيف لسه ما اتسجلش (ومش مؤجّل). ده اللي بيقول إن مرحلة الأسماء
  // خلصت ولا لسه — والبوابة بتفتح للمرور الكامل لما يبقى صفر.
  async function archivePending(archiveExts = [], chatId = null) {
    const exts = (archiveExts || []).map((e) => String(e || '').toLowerCase()).filter(Boolean);
    if (!exts.length) return { n: 0, bytes: 0 };
    const scope = chatId ? ' AND chat_id = ?' : '';
    const inList = `LOWER(COALESCE(ext, '')) IN (${exts.map(() => '?').join(',')})`;
    const rows = await all(
      `SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items
        WHERE text_status = 'queued' AND ${inList}${scope}
          AND COALESCE(retry_after, 0) <= ?`,
      ...exts, ...(chatId ? [Number(chatId)] : []), now(),
    );
    return rows[0] || { n: 0, bytes: 0 };
  }

  // الملف اللي مش أرشيف: مفيش فيه حاجة رخيصة نضيفها — اسمه وحجمه ونوعه
  // مفهرسين بالفعل. بيتعلّم 'listed' عشان يبان إنه عدّى مرحلة الأسماء
  // ومستني القراية، ومش 'done' عشان محدش يحسبه مقروء.
  async function markListedNonArchives(archiveExts = [], chatId = null) {
    const exts = (archiveExts || []).map((e) => String(e || '').toLowerCase()).filter(Boolean);
    const scope = chatId ? ' AND chat_id = ?' : '';
    const notIn = exts.length ? ` AND LOWER(COALESCE(ext, '')) NOT IN (${exts.map(() => '?').join(',')})` : '';
    const res = await run(
      `UPDATE items SET text_status = 'listed', updated_at = ?
        WHERE text_status = 'queued'${notIn}${scope}`,
      ...(chatId ? [now(), ...exts, Number(chatId)] : [now(), ...exts]),
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0);
  }

  // أرشيف رجع بنص شبه فاضي = محتواه ممسوح: بيتعلّم للـ OCR
  async function markOcr(uid) {
    const res = await run(
      `UPDATE items SET result = COALESCE(result, '') || ' · OCR', updated_at = ?
        WHERE uid = ? AND COALESCE(result, '') NOT LIKE '%· OCR%'`,
      now(), String(uid),
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0) > 0;
  }

  // الأرشيفات اللي اتقرت قبل ما ميزة الـ OCR تتولد: نصها شبه فاضي، فبتتعلّم
  // مرة واحدة في أول دورة عشان طابور الـ OCR ما يبقاش فاضي.
  async function markOcrSweep(chatId = null) {
    const scope = chatId ? ' AND chat_id = ?' : '';
    const res = await run(
      `UPDATE items SET result = COALESCE(result, '') || ' · OCR', updated_at = ?
        WHERE text_status = 'done' AND COALESCE(text_chars, 0) < 2000
          AND result LIKE 'archive(%' AND COALESCE(result, '') NOT LIKE '%· OCR%'${scope}`,
      ...(chatId ? [now(), Number(chatId)] : [now()]),
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0);
  }

  async function ocrPending(limit = 20, chatId = null) {
    const scope = chatId ? ' AND chat_id = ?' : '';
    const rows = await all(
      `SELECT uid FROM items WHERE text_status = 'done' AND result LIKE '%· OCR%'${scope} LIMIT ?`,
      ...(chatId ? [Number(chatId), Number(limit)] : [Number(limit)]),
    );
    return rows.map((r) => r.uid);
  }

  // أرشيفات اتقرا منها جزء بس (200 من 12747): المرحلة التانية بترجّعها
  // الأرشيفات اللي اتقري منها أقل من كل مدخلاتها (X/Y ملف، X<Y).
  // before: نعمل حساب الملفات اللي آخر معالجة ليها قبل الوقت ده بس — عشان
  // الأرشيف اللي اتعاد استخراجه بالكود الجديد ما يفضلش يرجع الطابور للأبد.
  async function archiveLeftovers(limit = 50, chatId = null, before = 0) {
    const scope = chatId ? ' AND chat_id = ?' : '';
    const beforeSql = before ? ' AND COALESCE(updated_at, 0) < ?' : '';
    const rows = await all(
      `SELECT uid, result FROM items WHERE text_status = 'done' AND result LIKE 'archive(%'${scope}${beforeSql} LIMIT 500`,
      ...(chatId ? [Number(chatId)] : []),
      ...(before ? [Number(before)] : []),
    );
    const out = [];
    for (const r of rows) {
      const m = String(r.result || '').match(/(\d+)\s*\/\s*(\d+)/);
      if (m && Number(m[1]) < Number(m[2])) out.push(r.uid);
      if (out.length >= limit) break;
    }
    return out;
  }

  // الملفات اللي خلصت من وقت معين: الشريحة بتسجّلها والكاتب بيدمجها
  async function doneSince(chatId = null, since = 0) {
    const scope = chatId ? ' AND chat_id = ?' : '';
    return all(
      `SELECT uid, lines, text_chars, corpus_at FROM items
        WHERE text_status = 'done' AND COALESCE(extracted_at, 0) >= ?${scope}`,
      ...(chatId ? [Number(since), Number(chatId)] : [Number(since)]),
    );
  }

  // دمج نتيجة شريحة: نفس مسار ingestText عشان عدّاد السطور يفضل مظبوط
  async function applySliceDone(row) {
    const uid = String(row?.uid || '');
    if (!uid) return false;
    const cur = await first('SELECT text_status FROM items WHERE uid = ?', uid);
    if (!cur || cur.text_status === 'done') return false;
    const patch = {
      status: 'done',
      lines: Number(row.lines) || 0,
      text_chars: Number(row.text_chars) || 0,
      extracted_at: now(),
    };
    if (Number(row.corpus_at)) patch.corpus_at = Number(row.corpus_at);
    await ingestText(uid, patch);
    return true;
  }

  /**
   * ملف اتأجل: مش بيترجع للطابور غير بعد كام ثانية. الملف اللي تيليجرام مش
   * بيبعته دلوقتي كان بياخد اللفة كلها كل مرة ويقعد يجرب نفسه من غير ما
   * الملفات التانية تاخد فرصة. التأجيل بيرجّعه ورا وحده.
   */
  // ⚠️ الملف المؤجّل لازم يرجع 'pending': قبل كده كان بيتسجّل له وقت
  // إعادة المحاولة وبس، وحالته تفضل 'done'، فمحدش بياخده تاني أبدًا —
  // 762 ملف كانوا قاعدين كده والبوت فاضي وبيقعد ساكت لحد آخر التشغيل.
  async function deferItem(uid, seconds) {
    const secs = Math.max(0, Number(seconds) || 0);
    const t = now();
    const res = await run(
      "UPDATE items SET retry_after = ?, status = 'pending', locked_at = NULL, updated_at = ? WHERE uid = ?",
      t + secs, t, String(uid || ''),
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0);
  }

  // بيكتب نتيجة الاستخراج. لو النص اتخزن، search_text بيتحدث
  // والـ trigger بيحدّث فهرس البحث لوحده.
  // \u26a0\ufe0f \u0633\u0642\u0641 \u0627\u0644\u0646\u0635 \u0627\u0644\u0645\u0641\u0647\u0631\u0633 \u0643\u0644\u0647: \u0627\u0644\u0645\u0642\u0637\u0639 \u0628\u064a\u062a\u062e\u0632\u0646 \u0646\u0635 + \u0646\u0635 \u0628\u062d\u062b\u060c
  // \u0641\u0645\u0644\u064a\u0648\u0646 \u062d\u0631\u0641 \u0628\u064a\u0627\u062e\u062f \u062d\u0648\u0627\u0644\u064a ٢ \u0645\u064a\u062c\u0627 \u0641\u064a \u0627\u0644\u062f\u0627\u062a\u0627\u0628\u064a\u0632. \u0627\u0644\u0633\u0642\u0641 \u0627\u0644\u0627\u0641\u062a\u0631\u0627\u0636\u064a
  // ١٢ \u0645\u0644\u064a\u0648\u0646 \u062d\u0631\u0641 (\u2248٢٤ \u0645\u064a\u062c\u0627)\u060c \u0648\u0627\u0644\u0645\u0627\u0644\u0643 \u062d\u062f\u062f \u0625\u0646\u0646\u0627 \u0646\u0642\u0641 \u0644\u0648 \u0627\u0644\u062f\u0627\u062a\u0627\u0628\u064a\u0632 \u0639\u062f\u0651\u062a ٧٠ \u0645\u064a\u062c\u0627.
  const CHUNK_TOTAL_CHARS = Math.max(0, Number(process.env.CHUNK_TOTAL_CHARS || 12000000) || 12000000);
  let chunkCharsCache = null;
  async function chunkChars() {
    if (chunkCharsCache !== null) return chunkCharsCache;
    try { const r = await first('SELECT COALESCE(SUM(length(text)), 0) AS n FROM chunks'); chunkCharsCache = Number(r?.n || 0); } catch { chunkCharsCache = 0; }
    return chunkCharsCache;
  }
  // \u0628\u062a\u0643\u062a\u0628 \u0645\u0642\u0627\u0637\u0639 \u0645\u0644\u0641 \u0648\u0627\u062d\u062f \u0648\u0627\u0644\u0633\u0642\u0641 \u0627\u0644\u0643\u0644\u064a \u0628\u064a\u062a\u062d\u0633\u0628 \u0645\u0639\u0627\u0647.
  async function writeChunks(itemId, list) {
    chunkCharsCache = null;
    let budget = CHUNK_TOTAL_CHARS ? Math.max(0, CHUNK_TOTAL_CHARS - (await chunkChars())) : Number.POSITIVE_INFINITY;
    let n = 0;
    let wrote = 0;
    for (const c of list || []) {
      const txt = String(c.text || '');
      if (!txt.trim() || budget <= 0) continue;
      const cut = txt.length > budget ? txt.slice(0, budget) : txt;
      await run('INSERT INTO chunks (item_id, ord, char_start, text, search_text) VALUES (?, ?, ?, ?, ?)',
        itemId, Number(c.ord) || n, Number(c.char_start) || 0, cut, normalizeForSearch(cut));
      budget -= cut.length;
      wrote += cut.length;
      n += 1;
    }
    chunkCharsCache = null;
    // بترجّع عدد الحروف اللي اتكتبت (مش عدد المقاطع) عشان السقف الكلي يتحسب
    // صح في اللوج، ويعرف يفرّق بين «مفيش حاجة اتكتبت» و«اتكتبت مقاطع».
    return wrote;
  }

  async function ingestText(uid, patch) {
    const sets = [];
    const binds = [];
    const map = {
      status: 'text_status',
      text_excerpt: 'text_excerpt',
      text_chars: 'text_chars',
      lines: 'lines',
      search_text: 'search_text',
      extracted_at: 'extracted_at',
      error: 'extract_error',
      result: 'result',
      corpus_at: 'corpus_at',
    };
    for (const [key, column] of Object.entries(map)) {
      if (!(key in patch)) continue;
      sets.push(`${column} = ?`);
      binds.push(patch[key] ?? null);
    }
    if (!sets.length) return;
    // الإجمالي الجاري للسطور: بنطرح القديم ونضيف الجديد، من غير أي إعادة عدّ
    // ⚠️ الرقم ما بينزلش: إعادة قراءة أرشيف بترجّع شريحة تانية (400 مدخل في
    // المرة) وبتطلع سطور أقل، والرقم اللي بيتقال للمالك كان بينزل من غير ما
    // حاجة تضيع من الفهرس. بنحتفظ بأكبر قراءة حصلت للملف، وأي قراءة أكبر
    // بعدها بترفع الرقم.
    let oldLines = 0;
    if ('lines' in patch) {
      const prev = await first('SELECT lines FROM items WHERE uid = ?', uid);
      oldLines = Number(prev?.lines || 0);
      const next = Math.max(oldLines, Number(patch.lines || 0) || 0);
      patch = { ...patch, lines: next };
      const at = sets.indexOf('lines = ?');
      if (at >= 0) binds[at] = next;
    }
    sets.push('updated_at = ?');
    binds.push(now(), uid);
    await run(`UPDATE items SET ${sets.join(', ')} WHERE uid = ?`, ...binds);
    if ('lines' in patch) {
      const delta = Number(patch.lines || 0) - oldLines;
      if (delta !== 0) {
        await run(
          `INSERT INTO settings (key, value, updated_at) VALUES ('total_lines', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(settings.value AS INTEGER) + ? AS TEXT), updated_at = ?`,
          String(Math.max(0, delta)), now(), delta, now(),
        );
      }
    }

    // المقاطع والكيانات: بنمسح القديم ونكتب الجديد (عشان التكرار يبقى آمن)
    if (patch.chunks || patch.entities) {
      const row = await first('SELECT id FROM items WHERE uid = ?', uid);
      if (!row) return;
      await run('DELETE FROM chunks WHERE item_id = ?', row.id);
      await run('DELETE FROM entities WHERE item_id = ?', row.id);
      await writeChunks(row.id, patch.chunks);
      for (const e of patch.entities || []) {
        await run(
          'INSERT INTO entities (item_id, kind, value, norm, char_start, context) VALUES (?, ?, ?, ?, ?, ?)',
          row.id, e.kind, e.value, e.norm, e.char_start, e.context,
        );
      }
    }
  }

  // ── البحث جوه المحتوى والكيانات ──
  async function searchChunks({ tokens = [], mode = 'all', limit = 30, chat_id = null }) {
    if (!tokens.length) return [];
    const expr = tokens.map((t) => `${t}*`).join(mode === 'any' ? ' OR ' : ' AND ');
    const scope = chat_id ? ' AND i.chat_id = ?' : '';
    const scopeBind = chat_id ? [Number(chat_id)] : [];
    try {
      return await all(
        `SELECT c.char_start, c.text AS chunk_text, i.uid, i.clean_title, i.title,
                i.category, i.ext, i.size, i.added_at, i.status, i.text_status
           FROM chunks_fts
           JOIN chunks c ON c.id = chunks_fts.rowid
           JOIN items i ON i.id = c.item_id
          WHERE chunks_fts MATCH ?${scope}
          ORDER BY chunks_fts.rank LIMIT ?`,
        expr,
        ...scopeBind,
        limit,
      );
    } catch (err) {
      await log('warn', 'chunks_fts_fallback', String(err?.message || err));
      const clauses = tokens.map(() => "c.search_text LIKE ? ESCAPE '\\'");
      const binds = tokens.map((t) => `%${String(t).slice(0, 15)}%`);
      return all(
        `SELECT c.char_start, c.text AS chunk_text, i.uid, i.clean_title, i.title,
                i.category, i.ext, i.size, i.added_at, i.status, i.text_status
           FROM chunks c JOIN items i ON i.id = c.item_id
          WHERE ${clauses.join(mode === 'any' ? ' OR ' : ' AND ')}${scope} LIMIT ?`,
        ...binds,
        ...scopeBind,
        limit,
      );
    }
  }

  // الكيانات: مطابقة تامة أو بادئة.
  // مهم: LIKE 'x%' مش بيستخدم الفهرس إلا لو case_sensitive_like متظبط،
  // فبنستخدم مدى (>= x AND <= x+\uffff) وهو بيمشي على idx_entities_norm
  // مباشرة. ده الفرق بين 1.5 ثانية و20 مللي على 575 ألف كيان.
  async function searchEntities({ tokens = [], phrase = '', kinds = null, mode = 'all', limit = 30, chat_id = null }) {
    if (!tokens.length && !phrase) return [];
    // سقف 8 كلمات: تحمّل الغلطات بيولّد عشرات البدائل، وكل بديل استعلام.
    const t = tokens.slice(0, 8);
    const clauses = [];
    const binds = [];
    for (const tok of t) {
      const x = String(tok).slice(0, 20);
      clauses.push('(e.norm = ? OR (e.norm >= ? AND e.norm <= ?))');
      binds.push(x, x, `${x}\uffff`);
    }
    // العبارة كاملة (إيميل/لينك/رقم): تطابق تام، ولو كلمة واحدة ممكن "جواها".
    let phraseSql = '';
    if (phrase) {
      const ph = phrase.slice(0, 40);
      if (ph.includes(' ')) {
        phraseSql = 'e.norm = ?';
        binds.push(ph);
      } else {
        phraseSql = "(e.norm = ? OR e.norm LIKE ? ESCAPE '\\')";
        binds.push(ph, `%${ph.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
      }
    }
    const tokenSql = clauses.length ? clauses.join(mode === 'any' ? ' OR ' : ' AND ') : '0';
    let where = phraseSql ? `(${tokenSql} OR ${phraseSql})` : tokenSql;
    if (Array.isArray(kinds) && kinds.length) {
      where = `(${where}) AND e.kind IN (${kinds.map(() => '?').join(',')})`;
      binds.push(...kinds);
    }
    if (chat_id) {
      where = `(${where}) AND i.chat_id = ?`;
      binds.push(Number(chat_id));
    }
    return all(
      `SELECT e.kind, e.value, e.norm, e.char_start, e.context,
              i.uid, i.clean_title, i.title, i.category, i.size, i.added_at
         FROM entities e JOIN items i ON i.id = e.item_id
        WHERE ${where}
        ORDER BY i.added_at DESC LIMIT ?`,
      ...binds,
      limit,
    );
  }

  // العدد الحقيقي للملفات المطابقة، من غير سقف مرشحين.
  // الفهرسة بترجع أول N بس، والرقم ده بيقول للمستخدم النتيجة كاملة كام.
  async function countMatches({ tokens = [], kinds = null, chat_id = null }) {
    if (!tokens.length) return 0;
    const expr = tokens.map((t) => `${String(t).slice(0, 20)}*`).join(' AND ');
    const scopeSql = chat_id ? ' AND i.chat_id = ?' : '';
    const parts = [
      `SELECT i.id AS id FROM items_fts JOIN items i ON i.id = items_fts.rowid WHERE items_fts MATCH ?${scopeSql}`,
      `SELECT c.item_id AS id FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid JOIN items i ON i.id = c.item_id WHERE chunks_fts MATCH ?${scopeSql}`,
    ];
    const scopeBind = chat_id ? [Number(chat_id)] : [];
    const binds = [expr, ...scopeBind, expr, ...scopeBind];
    if (Array.isArray(kinds) && kinds.length) {
      const clauses = [];
      for (const tok of tokens.slice(0, 8)) {
        const x = String(tok).slice(0, 20);
        clauses.push('(e.norm = ? OR (e.norm >= ? AND e.norm <= ?))');
        binds.push(x, x, `${x}\uffff`);
      }
      const kindBinds = kinds;
      parts.push(`SELECT e.item_id AS id FROM entities e JOIN items i ON i.id = e.item_id WHERE ${clauses.join(' AND ')} AND e.kind IN (${kindBinds.map(() => '?').join(',')})${scopeSql}`);
      binds.push(...kindBinds, ...scopeBind);
    }
    const row = await first(
      `SELECT COUNT(*) AS n FROM (${parts.map((x) => `${x}`).join(' UNION ')})`,
      ...binds,
    );
    return Number(row?.n) || 0;
  }



  /** بيدخل ملفات معيّنة تاني في طابور الاستخراج (/big تشغيل) */
  async function queueExtraction(uids = []) {
    const list = (uids || []).filter(Boolean);
    if (!list.length) return 0;
    const marks = list.map(() => '?').join(', ');
    const res = await run(
      `UPDATE items SET text_status = 'queued', extract_error = NULL, retry_after = 0, attempts = 0, updated_at = ?
       WHERE uid IN (${marks})`,
      now(), ...list,
    );
    return Number(res?.meta?.changes ?? res?.changes ?? list.length);
  }

  /** أكبر ملفات القناة بالحجم — للعرض والطلب */
  async function topBySize(limit = 10) {
    return all(
      `SELECT ${ROW_FIELDS}, i.file_id FROM items i ORDER BY i.size DESC LIMIT ?`,
      Math.max(1, Math.min(100, Number(limit) || 10)),
    );
  }

  /** الإجمالي الجاري لسطور القناة (بيتحدّث مع كل استخراج) */
  async function lineTotal(chatId = null) {
    if (chatId) {
      // نطاق قناة: العدّ بيتحسب من صفوف القناة نفسها، مش من الإجمالي المحفوظ
      const r = await first(
        `SELECT COALESCE(SUM(lines), 0) AS lines,
                COUNT(*) FILTER (WHERE lines > 0) AS files,
                COUNT(*) FILTER (WHERE lines = 0 AND text_status = 'done') AS unknown
           FROM items WHERE chat_id = ?`,
        Number(chatId),
      );
      return { lines: Number(r?.lines || 0), files: Number(r?.files || 0), unknown: Number(r?.unknown || 0) };
    }
    const row = await first("SELECT value FROM settings WHERE key = 'total_lines'");
    const files = await first('SELECT COUNT(*) AS n FROM items WHERE lines > 0');
    const unknown = await first("SELECT COUNT(*) AS n FROM items WHERE lines = 0 AND text_status = 'done'");
    return { lines: Number(row?.value || 0), files: Number(files?.n || 0), unknown: Number(unknown?.n || 0) };
  }



  /**
   * نضيف رسايل الأخطاء المخزّنة من أي أثر للتوكن. رسالة خطأ واحدة كتبت مسار
   * السيرفر المحلي، والمسار ده فيه التوكن — الداتابيز مشفّرة، وبرضه بنشيله.
   * @param {(s:string)=>string} redact
   * @returns {Promise<number>} عدد الصفوف اللي اتغيرت
   */
  async function scrubErrorTokens(redact) {
    const rows = await all(
      "SELECT uid, extract_error FROM items WHERE extract_error LIKE '%telegram-bot-api/%' OR extract_error LIKE '%bot%d%:%'",
    );
    let n = 0;
    for (const r of rows) {
      const clean = redact(String(r.extract_error || ''));
      if (clean === r.extract_error) continue;
      await run('UPDATE items SET extract_error = ? WHERE uid = ?', clean, r.uid);
      n += 1;
    }
    return n;
  }

  /** ملفات اتقفلت بسبب 429 من تيليجرام: بترجع الطابور لوحدها */
  /**
   * الملفات اللي نصها المخزّن قايمة أسماء (مرحلة الأسماء) بترجع الطابور
   * عشان تتقرا محتوى. اتقاس ٢٠ ديسمبر إن الفهرس كله ٠.٠٤٪ عربي لأن الكوربس
   * اتبنى على القوايم دي.
   *
   * مش بنمسح النص القديم: بنحط text_status='queued' بس، فلو المرور الكامل
   * ما جابلوش نص أحسن، القديم لسه في text_excerpt ومش بنخسره. والـ uids
   * بتتسجل في الإعدادات عشان أي حد يقدر يرجعهم بحالة 'done' لو احتاج.
   */
  async function requeueNamesOnlyText(limit = 2000, archiveExts = []) {
    const rows = await all(
      `SELECT uid, text_excerpt FROM items
        WHERE COALESCE(text_status,'') = 'done'
          AND text_excerpt LIKE '%مدخل%' AND text_excerpt LIKE '%·%'
        LIMIT ?`, limit,
    );
    const shape = /^[^\n]*\n[^\n]*·\s*[\d.]+\s*ميجا\s*·\s*\d+\s*مدخل/m;
    const uids = rows.filter((r) => shape.test(String(r.text_excerpt || ''))).map((r) => String(r.uid));
    if (!uids.length) return { count: 0, uids: [] };
    const marks = uids.map(() => '?').join(',');
    // ⚠️ الأرشيف بيتعلّم 'listed' مش 'queued'. مرحلة الأسماء (takeListingJobs)
    // بتاخد 'queued' من نوع الأرشيف، فالأرشيف اللي رجع 'queued' كان بيتنزّل
    // مرتين: مرة تسجيل أسماء — وهي متسجلة أصلاً — ومرة قراية محتوى. 'listed'
    // بيوديه على طول لمرحلة القراية (takeListedJobs)، ونص التنزيل بيتبقى.
    const exts = (archiveExts || []).map((e) => String(e || '').toLowerCase()).filter(Boolean);
    const status = exts.length
      ? `CASE WHEN LOWER(COALESCE(ext, '')) IN (${exts.map(() => '?').join(',')}) THEN 'listed' ELSE 'queued' END`
      : `'queued'`;
    await run(
      // ⚠️ corpus_at = 0 كمان: من غيره الملف بيتقرا تاني في الداتابيز، بس
      // الكوربس بيفتكره متعمول (قطعة قديمة بنص القايمة) فما بيعيدش بناء القطعة،
      // والفهرس ما بيتكتبش خالص. ده اللي وقف الكتابة من ٢١:٢٥ يوم ١٩ ديسمبر.
      `UPDATE items SET text_status = ${status}, corpus_at = 0, extract_error = NULL, retry_after = 0, updated_at = ?
        WHERE uid IN (${marks})`, ...exts, Math.floor(Date.now() / 1000), ...uids,
    );
    const listed = exts.length
      ? (await all(
        `SELECT COUNT(*) AS n FROM items WHERE uid IN (${marks}) AND text_status = 'listed'`, ...uids,
      ))[0]?.n || 0
      : 0;
    return { count: uids.length, uids, listed: Number(listed), queued: uids.length - Number(listed) };
  }

  /**
   * دفعة الأسماء اللي رجعت الطابور قبل تعديل ٢٠ ديسمبر: أرشيفاتها بتتحوّل
   * 'listed' بدل 'queued'. السبب: takeListingJobs بتاخد 'queued' من نوع
   * الأرشيف، فكل أرشيف في الدفعة كان بيتنزّل مرتين — مرة يسجّل أسماءه وهي
   * متسجلة أصلاً، ومرة يقرا محتواه. 'listed' معناه الاسم معروف والمحتوى لسه،
   * وده بالظبط حالة الملف ده، وبيوديه على طول لمرحلة القراية (takeListedJobs).
   *
   * الشرط: أرشيف لسه 'queued' ونصه المخزّن بالشكل بتاع قايمة أسماء. الملف
   * اللي ما اتسجلش أسمه لسه (مفيش نص) بيفضل 'queued' ومرحلة الأسماء بتاخده
   * زي ما هي. وبترجّع اللي اتحرك عشان الرجوع عنه يبقى UPDATE واحد.
   */
  async function markArchivesListed(archiveExts = [], limit = 5000) {
    const exts = (archiveExts || []).map((e) => String(e || '').toLowerCase()).filter(Boolean);
    if (!exts.length) return { count: 0, uids: [] };
    const inList = `LOWER(COALESCE(ext, '')) IN (${exts.map(() => '?').join(',')})`;
    const rows = await all(
      `SELECT uid, text_excerpt FROM items
        WHERE text_status = 'queued' AND ${inList}
          AND text_excerpt LIKE '%مدخل%' AND text_excerpt LIKE '%·%'
        LIMIT ?`, ...exts, Number(limit) || 1,
    );
    const shape = /^[^\n]*\n[^\n]*·\s*[\d.]+\s*ميجا\s*·\s*\d+\s*مدخل/m;
    const uids = rows.filter((r) => shape.test(String(r.text_excerpt || ''))).map((r) => String(r.uid));
    if (!uids.length) return { count: 0, uids: [] };
    const marks = uids.map(() => '?').join(',');
    await run(
      `UPDATE items SET text_status = 'listed', updated_at = ? WHERE uid IN (${marks})`,
      Math.floor(Date.now() / 1000), ...uids,
    );
    return { count: uids.length, uids };
  }

  async function requeueFloodSkipped() {
    // (1) أعطال مؤقتة (429، الشبكة، الملف الكبير، مسار مش موجود): بترجع الطابور
    // من غير حد أقصى، لأنها بتنجح لما الظرف يتحسّن.
    const transient = await run(
      `UPDATE items SET text_status = 'queued', extract_error = NULL, retry_after = 0, attempts = 0, updated_at = ?
        WHERE text_status IN ('skipped','failed')
          AND (extract_error LIKE '%retry after%' OR extract_error LIKE '%Too Many Requests%'
               OR extract_error LIKE '%أكبر من 20 ميجا%' OR extract_error LIKE '%file is too big%'
               OR extract_error LIKE '%ENOENT%' OR extract_error LIKE '%wrong file_id%'
               OR extract_error LIKE '%file is temporarily unavailable%'
               OR extract_error LIKE '%fetch failed%'
               -- جزء أرشيف اتقال عليه "نوع مش دعم للاستخراج" قبل ما ضم الأجزاء يتصلح:
               -- الأجزاء (.001 .002 …) مدعومة دلوقتي، فبيرجع الطابور لوحده
               OR extract_error LIKE 'نوع مش دعم للاستخراج: 0%')`,
      now(),
    );
    // (2) أعطال اتصلحت في الكود نفسه (مسار السيرفر، listfile، errno=2): بنعيد
    // المحاولة 3 مرات بس. لو رجعت تاني بنفس السبب يبقى الملف نفسه هو المشكلة،
    // وما نلفّش على الفاضي كل تشغيل.
    const codeFixed = await run(
      `UPDATE items SET text_status = 'queued', extract_error = NULL, retry_after = 0, attempts = 0, updated_at = ?,
              extract_tries = COALESCE(extract_tries, 0) + 1
        WHERE text_status IN ('skipped','failed')
          AND COALESCE(extract_tries, 0) < 3
          AND (extract_error LIKE 'تحميل الملف رجّع 404%'
               -- فشل 7-Zip على اسم بيبدأ بـ @ (كان بيتقرا listfile) — اتصلح بـ -i!
               OR extract_error LIKE '%listfile%' OR extract_error LIKE '%errno=2%'
               -- حد السلسلة الواحدة: الملفات الكبيرة كانت بتفشل قبل ما تتقرا.
               -- القراءة بقت قطعة قطعة على الديسك، فترجع الطابور.
               OR extract_error LIKE '%Cannot create a string longer%')`,
      now(),
    );
    const changes = (r) => Number(r?.meta?.changes ?? r?.changes ?? 0);
    return changes(transient) + changes(codeFixed);
  }


  /** ملفات اتخطّت لأن نوعها ما كانش مدعوم — بنعيد عليها التخطيط مع كل تشغيل */
  async function listUnsupportedSkipped(limit = 5000) {
    return all(
      `SELECT uid, ext, mime_type, size, extract_error FROM items
        WHERE text_status = 'skipped' AND extract_error LIKE 'نوع مش مدعوم%'
        ORDER BY size DESC LIMIT ?`,
      Math.max(1, Math.min(20000, Number(limit) || 5000)),
    );
  }

  /** كل أجزاء مجموعة أرشيف واحدة (base مثل "x.zip") */
  async function listPartSet(base) {
    const b = String(base || '');
    if (!b) return [];
    return all(
      `SELECT uid, title, size, file_id, message_id, chat_id FROM items WHERE title GLOB ? ORDER BY title`,
      `${b}.[0-9][0-9][0-9]`,
    );
  }

  /** كام صف في الفهرس بيستخدم نفس الـ file_id (نسخة مكررة أو جزء من مجموعة) */
  async function countByFileId(fileId) {
    const row = await first('SELECT COUNT(*) AS n FROM items WHERE file_id = ?', String(fileId || ''));
    return Number(row?.n || 0);
  }

  /**
   * بعد ما مجموعة أجزاء اتضمت واتفتحت: باقي الأجزاء ما تتنزّلش تاني ولا تتحسب
   * تاني. كانت كل قطعة بتتعامل كملف لوحدها، فبتنزّل المجموعة كلها من أول وجديد
   * وبتضيف نفس السطور للعدّاد (6 جيجا تنزل 3 مرات لـ 3 أجزاء).
   */
  async function markPartsJoined(base, exceptUid) {
    const b = String(base || '');
    if (!b) return 0;
    const res = await run(
      `UPDATE items SET text_status = 'skipped', text_chars = 0, lines = 0, updated_at = ?,
              extract_error = ?
        WHERE title GLOB ? AND uid <> ? AND text_status IN ('queued','failed','skipped','none')
          AND COALESCE(extract_error, '') NOT LIKE 'اتضم مع مجموعة الأجزاء%'`,
      now(),
      `اتضم مع مجموعة الأجزاء (${String(exceptUid || '')}) — النص اتحسب مرة واحدة`,
      `${b}.[0-9][0-9][0-9]`,
      String(exceptUid || ''),
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0);
  }

  /**
   * نفس الحاجة بس على كل الداتابيز: أي مجموعة أجزاء فيها جزء خلص، باقي أجزائها
   * بتتعلّم مضمومة. بتتنادى مرة عند بداية التشغيل عشان تصلّح الحالة القديمة كمان.
   */
  async function markJoinedPartsAll() {
    const res = await run(
      `UPDATE items SET text_status = 'skipped', text_chars = 0, lines = 0, updated_at = ?,
              extract_error = 'اتضم مع مجموعة الأجزاء — النص اتحسب مرة واحدة'
        WHERE text_status IN ('queued','failed','skipped','none')
          AND COALESCE(extract_error, '') NOT LIKE 'اتضم مع مجموعة الأجزاء%'
          AND title GLOB '*.[0-9][0-9][0-9]'
          AND EXISTS (
            SELECT 1 FROM items d
             WHERE d.text_status = 'done'
               AND d.title GLOB '*.[0-9][0-9][0-9]'
               AND substr(d.title, 1, length(d.title) - 4) = substr(items.title, 1, length(items.title) - 4)
          )`,
      now(),
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0);
  }

  /** إعادة استخراج كل الملفات اللي عندها نص (بعد تغيير شكل النص) */
  /**
   * بروب التحويل: بيرجّع عدد صغير من الأرشيفات للقراية، الأصغر الأول، وبس فوق
   * حد أدنى للحجم — أرشيف صغير مش هيكون فيه محاضرات، والبروب بيحرق وقت
   * التحميل على الفاضي. الأرشيف بس: txt/csv/json مقروءة خلاص، وإرجاعها
   * ما بيثبتش حاجة. 'listed' مش 'queued' عشان يروح على طول لمرحلة القراية
   * من غير تنزيل تاني لتسجيل الأسماء.
   *
   * ⚠️ الطابور 'listed' بيتقرا الأصغر الأول، فلو سيبنا علامة البروب اللي قبله
   * كان هيفضل ياخد الصغيّر ويسب الكبير. عشان كده علامة البروب القديمة
   * (av_probe_uids) بترجع 'done' قبل ما نعلّم الدفعة الجديدة.
   */
  async function requeueArchiveProbe(limit = 20, minBytes = 50 * 1024 * 1024, exts = []) {
    const list = (exts || []).map((e) => String(e || '').toLowerCase()).filter(Boolean);
    if (!list.length) return { count: 0, uids: [] };
    let prev = [];
    try { prev = String((await getSetting('av_probe_uids')) || '').split(/\s+/).filter(Boolean); } catch { prev = []; }
    if (prev.length) {
      const pm = prev.map(() => '?').join(',');
      try {
        await run(`UPDATE items SET text_status = 'done' WHERE uid IN (${pm}) AND text_status = 'listed'`, ...prev);
      } catch { /* مش قاتل */ }
    }
    const marks = list.map(() => '?').join(',');
    const rows = await all(
      `SELECT uid FROM items
        WHERE COALESCE(text_status, '') = 'done'
          AND LOWER(COALESCE(ext, '')) IN (${marks})
          AND size >= ?
        ORDER BY size ASC
        LIMIT ?`, ...list, Number(minBytes), Number(limit),
    );
    const uids = (rows || []).map((r) => String(r.uid));
    if (!uids.length) { try { await setSetting('av_probe_uids', ''); } catch { /* مش قاتل */ } return { count: 0, uids: [] }; }
    const um = uids.map(() => '?').join(',');
    await run(
      `UPDATE items SET text_status = 'listed', corpus_at = 0, extract_error = NULL, retry_after = 0, updated_at = ?
        WHERE uid IN (${um})`, Math.floor(Date.now() / 1000), ...uids,
    );
    try { await setSetting('av_probe_uids', uids.join(' ')); } catch { /* مش قاتل */ }
    return { count: uids.length, uids };
  }

  /**
   * إرجاع أجزاء متخطّاة لنوع امتداد معيّن: الجزء اللي فشل تنزيله بيتعلّم
   * 'skipped'، وما بيرجعش لوحده لأن سببه (EMPTY_PART) مش في قايمة الأسباب
   * المؤقتة. ده بيرجّعه بنفس شكل الإرجاع، ومحدود بعدد صغير عشان ما يتنزّلش
   * ستاشر جيجا في لفة واحدة.
   */
  async function requeuePartsByExt(exts = [], limit = 3) {
    const list = (exts || []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean);
    if (!list.length) return { count: 0, uids: [] };
    const marks = list.map(() => '?').join(',');
    const rows = await all(
      `SELECT uid FROM items
        WHERE LOWER(COALESCE(ext, '')) IN (${marks})
          AND text_status IN ('skipped', 'failed')
        ORDER BY COALESCE(size, 0) ASC, id ASC
        LIMIT ?`, ...list, Number(limit) || 1,
    );
    const uids = (rows || []).map((r) => String(r.uid));
    if (!uids.length) return { count: 0, uids: [] };
    const um = uids.map(() => '?').join(',');
    // ⚠️ الترجيع لازم يكون كامل، مش تغيير حالة النص بس: الجزء اللي اتقرا جوّه
    // مجموعة سابقًا `status` بتاعه 'done' و`stranded_tries` عدّى السقف، فحارس
    // «النص ما اتخزنش» (requeueStranded) كان بيرجّعه 'failed' في نفس اللحظة —
    // والنتيجة إن التشغيل الموجّه بيرجّع ٣ أجزاء، وبعد دقيقة الطابور فاضي
    // ومفيش ملف اتقرا. الترجيع الصريح بيفتح المحاولة من الأول.
    await run(
      `UPDATE items SET text_status = 'queued', status = 'pending', locked_at = NULL,
              extract_error = NULL, retry_after = 0, attempts = 0, stranded_tries = 0, updated_at = ?
        WHERE uid IN (${um})`, Math.floor(Date.now() / 1000), ...uids,
    );
    return { count: uids.length, uids };
  }

  async function queueAllDone() {
    const res = await run(
      // الرقم ما بيتصفّرش: تصفيره كان بينزّل الإجمالي اللي بيتقال للمالك لحد
      // ما الملف يتقرا تاني. القراءة الجديدة بتحدّثه لو طلعت أكبر (ingestText).
      "UPDATE items SET text_status = 'queued', extract_error = NULL, retry_after = 0, updated_at = ? WHERE text_status = 'done'",
      now(),
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0);
  }

  /** عدّ السطور من النص المخزّن (للملفات اللي عندها نص بالفعل) */
  async function backfillLines() {
    const rows = await all(
      `SELECT i.id AS id, (SELECT group_concat(c.text, char(10)) FROM chunks c WHERE c.item_id = i.id) AS body
         FROM items i WHERE i.lines = 0 AND i.text_status = 'done'`,
    );
    let done = 0;
    for (const r of rows) {
      const body = String(r.body || '');
      if (!body) continue;
      const n = body.split('\n').length;
      await run('UPDATE items SET lines = ?, updated_at = ? WHERE id = ?', n, now(), r.id);
      done += 1;
    }
    const res = await reconcileLines();
    return { files: done, ...res };
  }

  /** مصالحة كاملة: بيعيد جمع سطور كل الملفات ويصحّح الإجمالي */
  async function reconcileLines() {
    const row = await first('SELECT COALESCE(SUM(lines), 0) AS n, COUNT(*) AS f FROM items WHERE lines > 0');
    const total = Number(row?.n || 0);
    const before = Number((await first("SELECT value FROM settings WHERE key = 'total_lines'"))?.value || 0);
    await run(
      `INSERT INTO settings (key, value, updated_at) VALUES ('total_lines', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      String(total), now(),
    );
    return { total, before, delta: total - before, files: Number(row?.f || 0) };
  }

  // توزيع الملفات على الامتدادات جوه نطاق واحد (أرقام بس: اللوج عام)
  /**
   * إجمالي الحروف المفهرسة. الرقم ده هو وحدة القياس الصح للطابور: الملفات
   * بتتفاوت من كيلو لحوالي ٦٥٠ مليون حرف، فـ«ملف في الساعة» بيخبّي الشغل
   * الحقيقي. بيتكتب على سطر stats كل عشر دقايق.
   */
  async function totalChars(chatId = null) {
    const scope = chatId ? ' WHERE chat_id = ?' : '';
    const row = await first(
      `SELECT COALESCE(SUM(text_chars), 0) AS c FROM items${scope}`,
      ...(chatId ? [Number(chatId)] : []),
    );
    return Number(row?.c || 0);
  }

  async function extBreakdown(chatId = null, limit = 12) {
    const scope = chatId ? 'WHERE chat_id = ?' : '';
    return all(
      `SELECT COALESCE(NULLIF(ext, ''), '?') AS ext, COUNT(*) AS n,
              COALESCE(SUM(size), 0) AS bytes
         FROM items ${scope} GROUP BY 1 ORDER BY bytes DESC LIMIT ?`,
      ...(chatId ? [Number(chatId)] : []),
      limit,
    );
  }

  // عيّنة النص: كام حرف بيرجع من كل جيجا مصدر، لكل نوع ولكل ملف كبير.
  // أرقام بس (مفيش أسماء ولا عناوين).
  async function charStats(chatId = null, limit = 10) {
    const scope = chatId ? 'AND chat_id = ?' : '';
    const byExt = await all(
      `SELECT COALESCE(NULLIF(ext, ''), '?') AS ext, COUNT(*) AS n,
              COALESCE(SUM(size), 0) AS bytes, COALESCE(SUM(text_chars), 0) AS chars
         FROM items WHERE COALESCE(text_chars, 0) > 0 ${scope}
        GROUP BY 1 ORDER BY bytes DESC`,
      ...(chatId ? [Number(chatId)] : []),
    );
    const top = await all(
      `SELECT uid, size, COALESCE(text_chars, 0) AS chars, COALESCE(NULLIF(ext, ''), '?') AS ext
         FROM items WHERE COALESCE(text_chars, 0) > 0 ${scope}
        ORDER BY size DESC LIMIT ?`,
      ...(chatId ? [Number(chatId)] : []),
      limit,
    );
    return { byExt, top };
  }

  // الطابور الحقيقي: اللي لسه ما طلعش منه نص خالص. ده الرقم اللي يتقال
  // للمالك، مش عدد الصفوف المعلّمة 'queued' (اللي بيشمل ملفات متنزّلة خلاص).
  // تفصيل الحالتين مع بعض: حالة الاستخراج × حالة النص.
  // ⚠️ السبب: سطر الحالات كان بيطبع «خلص 759» و«مقروء 157» جنب بعض، والفرق
  // بينهم كان بيتقري كإن ٦٠٠ ملف مضروب عليهم «خلص» وهو ما اتقروش. الحقيقة
  // إن «خلص» معناها إن شغل الاستخراج خلص (ومرحلة الأسماء بتخلّص برضه)، مش
  // إن النص اتقرا. السطر ده بيوضّح التقاطع بالأرقام بدل الاستنتاج.
  async function statusCrossTab(chatId = null, limit = 10) {
    const scope = chatId ? ' WHERE chat_id = ?' : '';
    return all(
      `SELECT COALESCE(status, '?') AS status, COALESCE(text_status, '?') AS text_status, COUNT(*) AS n
         FROM items${scope}
        GROUP BY 1, 2 ORDER BY n DESC LIMIT ?`,
      ...(chatId ? [Number(chatId)] : []),
      Number(limit) || 10,
    );
  }

  // أسباب الفشل: بنقرا رسالة كل ملف فاشل ونجمّعها في تصنيفات في الكود
  // (errorTag). الأعداد بس، ومفيش أسماء ملفات ولا نص رسالة في اللوج.
  async function failedItems(chatId = null, limit = 2000) {
    const scope = chatId ? ' AND chat_id = ?' : '';
    return all(
      // ⚠️ سبب الفشل مش دايمًا في extract_error: حلقة الاستخراج بتكتب رسالة
      // الخطأ في `last_error` (finishItem)، و`extract_error` بيفضل فاضي. كان
      // ده اللي بيخلّي ١١٩ ملف يتطبعوا «سبب تاني — التفاصيل في الداتابيز»
      // ومفيش تفصيلة أصلًا (عيّنة الأخطاء طلعت «مفيش» في تشغيل 49253967106).
      `SELECT uid, COALESCE(ext, '') AS ext, COALESCE(size, 0) AS size,
              COALESCE(NULLIF(extract_error, ''), last_error, '') AS extract_error,
              COALESCE(attempts, 0) AS attempts
         FROM items WHERE status = 'failed'${scope} LIMIT ?`,
      ...(chatId ? [Number(chatId)] : []),
      Number(limit) || 2000,
    );
  }

  async function realQueue(chatId = null) {
    const scope = chatId ? 'AND chat_id = ?' : '';
    const args = chatId ? [Number(chatId)] : [];
    // ⚠️ 'listed' مش داخلة هنا: الملف اللي عدّى مرحلة الأسماء اتسجل اسمه
    // وقايمة اللي جوّه، ومحتواه لسه ما اتقراش — فبيتحسب في عدّاد لوحده.
    // خلط الاتنين كان هيخلّي "الطابور وصل صفر" كذبة.
    const pend = await all(
      `SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items
        WHERE COALESCE(text_chars, 0) = 0 AND COALESCE(text_status, '') NOT IN ('skipped', 'listed') ${scope}`,
      ...args,
    );
    const skip = await all(
      `SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items
        WHERE COALESCE(text_chars, 0) = 0 AND COALESCE(text_status, '') = 'skipped' ${scope}`,
      ...args,
    );
    const mid = await all(
      `SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items
        WHERE COALESCE(text_chars, 0) > 0 AND COALESCE(corpus_at, 0) = 0 ${scope}`,
      ...args,
    );
    const inCorpus = await all(
      `SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items
        WHERE COALESCE(text_chars, 0) > 0 AND COALESCE(corpus_at, 0) > 0 ${scope}`,
      ...args,
    );
    const readFull = await all(
      `SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items
        WHERE text_status = 'done' ${scope}`,
      ...args,
    );
    // اللي عدّى مرحلة الأسماء بس: اسمه وقايمة اللي جوّه في الفهرس، ومحتواه
    // لسه ما اتقراش. ده مش "مقروء" ولا "مستني" — حالة لوحدها.
    const listed = await all(
      `SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items
        WHERE text_status = 'listed' ${scope}`,
      ...args,
    );
    return {
      pending: pend[0] || { n: 0, bytes: 0 },
      skipped: skip[0] || { n: 0, bytes: 0 },
      textNotInCorpus: mid[0] || { n: 0, bytes: 0 },
      inCorpus: inCorpus[0] || { n: 0, bytes: 0 },
      listed: listed[0] || { n: 0, bytes: 0 },
      readFull: readFull[0] || { n: 0, bytes: 0 },
    };
  }

  // تقسيم الطابور بالأعمار: الجديد آخر ٧ أيام والقديم، وكمان أكبر الأنواع
  // اللي لسه ما اتقريتش — عشان نعرف إذا كان الحجم كله شوية ملفات ضخمة.
  async function queueAge(chatId = null) {
    const scope = chatId ? 'AND chat_id = ?' : '';
    const args = chatId ? [Number(chatId)] : [];
    const base = `COALESCE(text_chars, 0) = 0 AND COALESCE(text_status, '') != 'skipped' ${scope}`;
    let maxRow = { m: 0 };
    try { maxRow = (await all(`SELECT COALESCE(MAX(added_at), 0) AS m FROM items WHERE ${base}`, ...args))[0] || { m: 0 }; } catch { /* مش قاتل */ }
    const scale = Number(maxRow.m) > 1e12 ? 1000 : 1; // added_at ممكن يكون بالمللي
    const now = Math.floor(Date.now() / 1000);
    const cut = now - 7 * 86400;
    const recent = (await all(`SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items WHERE ${base} AND COALESCE(added_at, 0) / ${scale} >= ?`, ...args, cut))[0] || { n: 0, bytes: 0 };
    const older = (await all(`SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items WHERE ${base} AND COALESCE(added_at, 0) / ${scale} < ?`, ...args, cut))[0] || { n: 0, bytes: 0 };
    const byExt = await all(
      `SELECT COALESCE(ext, '') AS ext, COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items WHERE ${base} GROUP BY COALESCE(ext, '') ORDER BY bytes DESC LIMIT 6`,
      ...args,
    );
    // تقسيم باللي بيدّي نص فعلًا: مستندات نص، فيديو وصوت (مش بيدّوا نص)،
    // ومضغوط (بيتفك وبيتقري جوّه، فبيدّي نص برضه)، والباقي.
    const T = "'pdf','docx','doc','pptx','ppt','xlsx','xls','txt','srt','vtt','epub','md','rtf','csv','html','htm','json','xml'";
    const M = "'mp4','mkv','avi','mov','m4v','webm','wmv','flv','mp3','m4a','wav','ogg','flac','aac','opus','amr','ts'";
    const A = "'zip','rar','7z','gz','tar','bz2','xz','001','002','003','004','005','006','007','008','009','010'";
    const bucketRow = async (label, list) => {
      const r = (await all(
        `SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items
          WHERE ${base} AND lower(COALESCE(ext, '')) IN (${list})`, ...args))[0] || { n: 0, bytes: 0 };
      return { label, n: Number(r.n) || 0, bytes: Number(r.bytes) || 0 };
    };
    const buckets = [
      await bucketRow('نص', T),
      await bucketRow('فيديو وصوت', M),
      await bucketRow('مضغوط', A),
    ];
    buckets.push({
      label: 'تاني',
      n: Number(recent.n) - buckets.reduce((a, b) => a + b.n, 0),
      bytes: Number(recent.bytes) - buckets.reduce((a, b) => a + b.bytes, 0),
    });
    return { recent, older, byExt, buckets };
  }

  async function stats() {
    const byStatus = await all(
      'SELECT status, COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items GROUP BY status',
    );
    const out = { total: 0, bytes: 0, pending: 0, working: 0, done: 0, failed: 0, categories: [] };
    for (const row of byStatus) {
      out.total += row.n;
      out.bytes += row.bytes;
      if (row.status in out) out[row.status] = row.n;
    }
    out.categories = await all(
      'SELECT category, COUNT(*) AS n FROM items GROUP BY category ORDER BY n DESC LIMIT 6',
    );
    out.text = { none: 0, queued: 0, listed: 0, done: 0, skipped: 0 };
    for (const row of await all('SELECT text_status, COUNT(*) AS n FROM items GROUP BY text_status')) {
      if (row.text_status in out.text) out.text[row.text_status] = row.n;
    }
    out.lastTickAt = Number(await getSetting('last_tick_at')) || 0;
    out.lastTick = (await getSetting('last_tick')) || '';
    out.lastError = (await getSetting('last_error')) || '';
    return out;
  }

  async function log(level, event, detail) {
    try {
      await run(
        'INSERT INTO log (ts, level, event, detail) VALUES (?, ?, ?, ?)',
        now(),
        level,
        event,
        String(detail ?? '').slice(0, 2000),
      );
    } catch {
      // لو اللوج نفسه فشل ما نكسرش البوت عشانه
    }
  }

  // ── كوربس النص الكامل ──
  // corpus_at = 0 معناها إن نص الملف الكامل مش محفوظ في الكوربس (اتقصّ على
  // مقتطف وقت ما كان النص بيتشال بعد العدّ). اللي بيتستخرج من دلوقتي بيتحفظ.
  async function markCorpus(uid) {
    await run('UPDATE items SET corpus_at = ?, updated_at = ? WHERE uid = ?', now(), now(), String(uid));
    return true;
  }
  async function needCorpus(limit = 20, chatId = null) {
    // بس الملفات اللي نصها اتقصّ فعلاً (أكبر من سقف المقتطف). الأصغر من كده
    // نصه الكامل موجود في الداتابيز أصلاً، فمش محتاج ننزّله تاني.
    const scope = chatId ? ' AND chat_id = ?' : '';
    // ⚠️ الترتيب بالأصغر الأول، مش بالأكبر. الترتيب القديم (سطور DESC) كان
    // بياخد أكبر الكتب كل مرة: كل ربع ساعة يرجّع كتب ٤ جيجا للطابور، التشغيل
    // يعدّي وهو بينزّل نفس الكتب، وعدد الملفات اللي دخلت الكوربس يتحرك
    // ببطء شديد (٥٦ → ١٤٧ في ساعة) — والعدّاد اللي المستخدم بيشوفه ينزل.
    // التغطية قبل العمق: نفس المبدأ اللي في الملف ده وفي الاستخراج (أول
    // شريحة الأول). كل ملف بيتقرا في الآخر — مفيش سقف ومفيش تخطي — بس
    // الأصغر بيرفع عدد الملفات المفهرسة أسرع، والكبير بياخد دوره.
    return all(
      `SELECT uid FROM items
        WHERE text_status = 'done' AND COALESCE(lines, 0) > 0 AND COALESCE(corpus_at, 0) = 0
          AND COALESCE(text_chars, 0) > 20000${scope}
        ORDER BY COALESCE(size, 0) ASC, id ASC LIMIT ?`,
      ...(chatId ? [Number(chatId)] : []),
      limit,
    );
  }
  // ── الزرار: كل ملف في القناة لسه ما اتقريش ──
  // ⚠️ ده سؤال مختلف عن needCorpus. needCorpus بيسأل "فيه نص مقصوص لسه ما
  // اترفعش للكوربس؟" — يعني ملفات اتقرت خلاص. الزرار كان بيستخدمه، فأي ملف
  // البوت ما فتحوش (جديد، أو مستني في الطابور، أو متسجل بالأسماء بس) كان
  // خارج العدّ، والزرار يقول "مفيش جديد" والملفات موجودة. السؤال الصح:
  // إيه اللي في القناة ولسه ما اتقراش؟
  async function unreadForIndex(limit = 500, chatId = null) {
    const scope = chatId ? ' AND chat_id = ?' : '';
    return all(
      `SELECT uid, size, COALESCE(text_status, '') AS text_status FROM items
        WHERE COALESCE(text_status, '') <> 'done'${scope}
        ORDER BY COALESCE(size, 0) ASC, id ASC LIMIT ?`,
      ...(chatId ? [Number(chatId)] : []), Number(limit) || 1,
    );
  }

  // بيدفع الملفات دي للاستخراج من غير ما يمسح اللي اتقدم:
  // 'none' (ملف ما دخلش الطابور) بيتحط 'queued'، واللي مستني ('queued' أو
  // 'listed' أو 'coverage') بيتشال تأجيله وبس — المتسجل بالأسماء ما بيرجعش
  // يتنزّل من الأول عشان ضغطة زرار.
  async function nudgeForIndex(uids = []) {
    const list = (uids || []).filter(Boolean).map(String);
    if (!list.length) return 0;
    const marks = list.map(() => '?').join(', ');
    const res = await run(
      `UPDATE items
          SET text_status = CASE WHEN COALESCE(text_status, '') IN ('', 'none') THEN 'queued' ELSE text_status END,
              retry_after = 0, updated_at = ?
        WHERE uid IN (${marks}) AND COALESCE(text_status, '') NOT IN ('done', 'skipped')`,
      now(), ...list,
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0);
  }

  // دفعة كانت اترجعت للطابور عشان نصها الكامل يتحفظ، بس نصها أصلاً كامل في
  // الداتابيز (أصغر من سقف المقتطف). بنرجّعها "خلصت" من غير تنزيل.
  async function unqueueSmallForCorpus(chatId = null) {
    const scope = chatId ? ' AND chat_id = ?' : '';
    const scopeBind = chatId ? [Number(chatId)] : [];
    const row = await first(
      `SELECT COUNT(*) AS n FROM items
        WHERE text_status = 'queued' AND COALESCE(corpus_at, 0) = 0
          AND COALESCE(text_chars, 0) > 0 AND COALESCE(text_chars, 0) <= 20000
          AND COALESCE(size, 0) <= 1048576${scope}`,
      ...scopeBind,
    );
    const n = Number(row?.n || 0);
    if (!n) return 0;
    await run(
      `UPDATE items SET text_status = 'done', updated_at = ?
        WHERE text_status = 'queued' AND COALESCE(corpus_at, 0) = 0
          AND COALESCE(text_chars, 0) > 0 AND COALESCE(text_chars, 0) <= 20000
          AND COALESCE(size, 0) <= 1048576${scope}`,
      now(),
      ...scopeBind,
    );
    return n;
  }

  // الملفات الصغيرة: نصها الكامل موجود في text_excerpt، فبتتحط في الكوربس
  // من غير ما ننزّل الملف تاني.
  async function smallCorpusItems(limit = 200, chatId = null) {
    const scope = chatId ? ' AND chat_id = ?' : '';
    return all(
      `SELECT uid, clean_title, title, ext, lines, text_excerpt, text_chars FROM items
        WHERE text_status = 'done' AND COALESCE(corpus_at, 0) = 0
          AND COALESCE(text_chars, 0) > 0 AND COALESCE(text_chars, 0) <= 20000
          AND COALESCE(size, 0) <= 1048576
          AND length(COALESCE(text_excerpt, '')) > 0${scope}
        ORDER BY text_chars DESC LIMIT ?`,
      ...(chatId ? [Number(chatId)] : []),
      limit,
    );
  }

  // مرجع الملف في تيليجرام بيبوظ مع الوقت. بنحفظ المرجع الجديد بعد ما نقرا
  // الرسالة الأصلية تاني.
  // الأرشيفات اللي وقفت عند سقف النص القديم: بترجع الطابور مرة واحدة عشان
  // تتقري تاني بالمسار الجديد اللي بيكتب على الديسك من غير سقف.
  async function requeueTruncated(chars = 249645198) {
    const res = await run(
      `UPDATE items SET text_status = 'queued', extract_error = NULL, retry_after = 0,
         attempts = 0, extract_tries = 0, corpus_at = 0, updated_at = ?
       WHERE text_chars = ?`,
      now(), Number(chars),
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0);
  }

  // مجموعات اتضمّت باسم امتداد غلط (اسم .zip والجوه rar) فـ7z رفض يفتحها.
  // بعد ما الاستخراج بقى يقرا النوع من البايتات، بنرجّعها الطابور مرة واحدة.
  async function requeueArchiveFormatErrors() {
    const res = await run(
      `UPDATE items SET text_status = 'queued', extract_error = NULL, retry_after = 0,
         attempts = 0, extract_tries = 0, corpus_at = 0, updated_at = ?
       WHERE text_status = 'failed' AND extract_error LIKE '%Is not archive%'`,
      now(),
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0);
  }

  // كل كتاب وقف عند سقف الـ250 مليون حرف: عدده في المدى ده بالظبط.
  // بيتقرا تاني كامل بعد ما السقف اتشال.
  async function requeueCapped() {
    const res = await run(
      `UPDATE items SET text_status = 'queued', extract_error = NULL, retry_after = 0,
         attempts = 0, extract_tries = 0, corpus_at = 0, updated_at = ?
       WHERE COALESCE(text_chars, 0) BETWEEN 240000000 AND 251000000`,
      now(),
    );
    return Number(res?.meta?.changes ?? res?.changes ?? 0);
  }

  // أرشيف كبير طلع منه نص شبه فاضي: الحروف كانت بتتعدّ ونص الأرشيف المتداخل
  // بيضيع قبل ما يتكتب على الديسك. بيرجع الطابور تاني بالمسار اللي بيكتب كل
  // النص في ملف. بحد زمني عشان اللي اتقرا بعد التصليح ما يرجعش تاني — يعني
  // كل أرشيف بيترجع مرة واحدة بس، والدفعة محدودة عشان التنزيل ما ياكلش التشغيل.
  async function requeueThinText(before = 0, limit = 3) {
    if (!Number(before)) return { n: 0, uids: [] };
    // العمود بالثواني: لو جالي مللي بنقسّمه، عشان ما يفضلش يطابق كل حاجة للأبد
    const cut = Number(before) > 1e11 ? Math.floor(Number(before) / 1000) : Number(before);
    const rows = await all(
      `SELECT uid FROM items
        WHERE text_status = 'done' AND COALESCE(size, 0) > 1048576
          AND COALESCE(text_chars, 0) < 20000
          AND COALESCE(updated_at, 0) < ?
        -- الأصغر الأول: الأرشيف الكبير (4 جيجا) بياخد تنزيل طويل وبيفشل كتير،
        -- وكان بيمسك الدفعة كلها فما فيش أرشيف بيخلص. الأصغر بيرجّع نصه بسرعة.
        ORDER BY COALESCE(size, 0) ASC LIMIT ?`,
      cut, Number(limit),
    );
    let n = 0;
    for (const r of rows) {
      const res = await run(
        // text_chars = 0 مقصودة: غير كده مسار الملفات الصغيرة بيفهرس المقتطف
        // القديم (23 حرف) ويعتبره خلص، والكتاب ما يتنزّلش تاني أبداً
        `UPDATE items SET text_status = 'queued', corpus_at = 0, extract_error = NULL,
           retry_after = 0, attempts = 0, text_chars = 0, updated_at = ?
         WHERE uid = ?`,
        now(), String(r.uid),
      );
      n += Number(res?.meta?.changes ?? res?.changes ?? 0);
    }
    return { n, uids: rows.map((r) => String(r.uid)) };
  }

  // كام حرف المفروض يكون مفهرس لكل كتاب (من سجل الاستخراج)
  async function textCharsByUid() {
    const rows = await all('SELECT uid, text_chars FROM items WHERE COALESCE(text_chars, 0) > 0');
    const m = new Map();
    for (const r of rows) m.set(String(r.uid), Number(r.text_chars));
    return m;
  }

  // اللي البوت فاكره إنه محفوظ في الكوربس
  // كل ملف عنده نص، بالبيانات اللي تشخيص «اللي ضاع من الفهرس» بيحتاجها:
  // الكلمات اللي في مقتطفه (منها بنعرف القطعة اللي كان فيها) وحجمه.
  async function itemsForDiagnostics(limit = 5000) {
    return all(
      `SELECT uid, COALESCE(text_excerpt, '') AS text_excerpt,
              COALESCE(text_chars, 0) AS text_chars, COALESCE(lines, 0) AS lines
         FROM items WHERE COALESCE(text_chars, 0) > 0 ORDER BY id LIMIT ?`,
      Number(limit) || 5000,
    );
  }

  // أكبر الملفات بالنص المستخرج (مش بحجم الملف الأصلي): القطع الضايعة
  // الضخمة بتتقابل مع الكتب الضخمة بالحجم، والعدد ده هو اللي بيتقارن.
  async function topByText(limit = 60) {
    return all(
      `SELECT uid, COALESCE(text_chars, 0) AS text_chars, COALESCE(lines, 0) AS lines,
              COALESCE(ext, '') AS ext, COALESCE(size, 0) AS size
         FROM items WHERE COALESCE(text_chars, 0) > 0 ORDER BY text_chars DESC LIMIT ?`,
      Math.max(1, Math.min(200, Number(limit) || 60)),
    );
  }

  async function corpusMarked() {
    const rows = await all('SELECT uid FROM items WHERE COALESCE(corpus_at, 0) > 0');
    return rows.map((r) => String(r.uid));
  }

  // ناس اتعلّموا إنهم محفوظين ونصهم مش موجود في القطع: بنشيل العلامة عشان
  // يرجعوا الطابور بدل ما يفضلوا ضايعين من البحث للأبد.
  async function unmarkCorpus(uids = []) {
    let n = 0;
    for (const uid of uids) {
      const res = await run('UPDATE items SET corpus_at = 0, updated_at = ? WHERE uid = ? AND COALESCE(corpus_at, 0) > 0', now(), String(uid));
      n += Number(res?.meta?.changes ?? res?.changes ?? 0);
    }
    return n;
  }

  // ⚠️ «النص ناقص في القطع»: القاعدة القديمة كانت بتشيل علامة التفهرس وتعيد
  // قراية الملف من الأول كل لفة — من غير حد. الملفات العملاقة بتتقرا على أجزاء
  // فنصها في القطع بيفضل أقل من نصّها في الداتابيز، فبتلف في حلقة مالهاش نهاية
  // (قِسنا: العدّاد بيرجع لورا، صافي ١.٦٦ ملف/ساعة). القاعدة الجديدة: **مرة
  // واحدة بس**، وبعدها الملف يتساب ولو نصه ناقص وبيتسجل في قايمة ظاهرة.
  async function unmarkCorpusOnce(uids = []) {
    const list = (uids || []).filter(Boolean).map(String);
    if (!list.length) return { unmarked: 0, kept: 0, total: 0 };
    let seen = [];
    try { seen = JSON.parse((await getSetting('thin_partial')) || '[]') || []; } catch { seen = []; }
    const known = new Set(seen);
    const first = [];
    let kept = 0;
    for (const uid of list) {
      if (known.has(uid)) kept += 1;
      else { first.push(uid); known.add(uid); }
    }
    let unmarked = 0;
    for (const uid of first) {
      const res = await run('UPDATE items SET corpus_at = 0, updated_at = ? WHERE uid = ? AND COALESCE(corpus_at, 0) > 0', now(), uid);
      unmarked += Number(res?.meta?.changes ?? 0);
    }
    if (first.length) {
      try { await setSetting('thin_partial', JSON.stringify([...known])); } catch { /* مش قاتل */ }
    }
    return { unmarked, kept, total: known.size };
  }

  // كام ملف مسجل «نص ناقص» (بيظهر في stats عشان ما يبقاش عطل مخفي).
  async function partialCount() {
    try { return (JSON.parse((await getSetting('thin_partial')) || '[]') || []).length; } catch { return 0; }
  }

  async function setFileId(uid, fileId) {
    if (!uid || !fileId) return false;
    await run('UPDATE items SET file_id = ?, updated_at = ? WHERE uid = ?', String(fileId), now(), String(uid));
    return true;
  }

  async function requeueCorpus(uids = [], { coverage = false } = {}) {
    const status = coverage ? 'coverage' : 'queued';
    let n = 0;
    for (const uid of uids) {
      await run(
        `UPDATE items SET text_status = ?, extract_error = NULL, retry_after = 0,
           attempts = 0, extract_tries = 0, updated_at = ?
         WHERE uid = ?`,
        status,
        now(),
        String(uid),
      );
      n += 1;
    }
    return n;
  }

  return {
    getSetting, settingsByKeys, settingsPrefix, itemsByUids, setSetting, delSetting, claimOwner, getOwners, addOwner, delOwner,
    addItem, getItem, itemByUniqueId, requeueExtract, doneSince, applySliceDone, archiveLeftovers, markOcr, markOcrSweep, ocrPending, saveClassification, deleteByUid, retryByUid, requeueEmptyText, reviveEmptyFailed, retryFailedText, finalTextFailed, 
    claimNext, finishItem, reviveForRebuild, reviveTickFailed, rebuildSearchIndex, backfillChunks,
    searchCandidates, recent, listRecent, listByCategory, listReview,
    takeJobs, takeListingJobs, takeListedJobs, archivePending, markListedNonArchives, unreadForIndex, nudgeForIndex, ingestText, deferItem, setFileId, requeueTruncated, requeueArchiveFormatErrors, requeueCapped, requeueThinText, corpusMarked, unmarkCorpus, unmarkCorpusOnce, partialCount, textCharsByUid,
    searchChunks, searchEntities, countMatches, markCorpus, needCorpus, requeueCorpus, requeueStranded, smallCorpusItems, unqueueSmallForCorpus, itemsForDiagnostics, topByText,
    stats, extBreakdown, charStats, statusCrossTab, failedItems, realQueue, queueAge, log, topBySize, lineTotal, reconcileLines, queueExtraction, backfillLines, queueAllDone, requeueArchiveProbe, requeuePartsByExt, totalChars, requeueFloodSkipped, requeueNamesOnlyText, markArchivesListed, listUnsupportedSkipped, listPartSet, markPartsJoined, markJoinedPartsAll, countByFileId, scrubErrorTokens,
  };
}

function randomHex(bytes = 4) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
