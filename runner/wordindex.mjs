// فهرس كلمات: كلمة → أرقام القطع اللي فيها. دقيق ١٠٠٪ (مفيش "ممكن")، وبيتبني
// بنفس مرور القطع. التخزين بلوكات زي بصمات القطع: كل بلوك ٢٠ قطعة، والملف
// بيبقى مضغوط.
import { gzipSync, gunzipSync } from 'node:zlib';
import { freemem } from 'node:os';
import { getHeapStatistics } from 'node:v8';
import { indexable } from '../src/core/fingerprint.mjs';

export const WI_BLOCK = Number(process.env.CORPUS_WI_BLOCK || 20);
export const WI_VERSION = process.env.CORPUS_WI_VERSION || 'w1';

const assetName = (block, version = 0) => `wi${WI_VERSION}-${String(block).padStart(4, '0')}-${version}.json.gz`;
const nameRe = new RegExp(`^wi${WI_VERSION}-(\\d+)-(\\d+)\\.json\\.gz$`);

/** كلمات نص واحد، من غير تكرار. */
export function wordsOf(text) {
  const out = new Set();
  for (const tok of String(text || '').split(/[^\p{L}\p{N}_]+/u)) {
    if (tok && indexable(tok)) out.add(tok);
  }
  return out;
}

// الفهرسة للكلمات اللي بتتكرر جوه القطعة بس. الكلمة اللي بتظهر مرة واحدة في
// القطعة هي أغلب التوكنات (٧٠٪+) وبتكبّر الفهرس لـ٢.٢ جيجا. النادرة اللي
// بتظهر مرة واحدة بيلقطها البصم.
export const WI_MIN_COUNT = Number(process.env.CORPUS_WI_MIN_COUNT || 2);

export function createWordIndexStore({ download = null, upload = null, list = null, log = () => {} } = {}) {
  // \u26a0\ufe0f بنية التخزين: خريطة لكل بلوك، مش خريطة واحدة للدنيا كلها.
  //   قبل: Map<\u0643\u0644\u0645\u0629, Set<\u0631\u0642\u0645 \u0627\u0644\u0642\u0637\u0639\u0629>> — ٤ مليون كلمة، كل واحدة بـSet لوحده
  //   (~٢٥٠ بايت على الأقل) = \u062c\u064a\u062c\u0627\u0628\u0627\u064a\u062a من الكومة. التشغيل مات بـ OOM بعد ٩ ثواني من
  //   وصول الخريطة للسقف (٤ مليون).
  //   بعد: Map<\u0628\u0644\u0648\u0643, Map<\u0643\u0644\u0645\u0629, number[]>> — البلوك ٢٠ قطعة بس، والقيمة مصفوفة
  //   أرقام صغيرة. نفس الشكل هو اللي بيتحفظ على الديسك، فالحفظ بقى O(البلوك)
  //   بدل O(كل الكلمات × كل البلوكات) زي الأول.
  const blocks = new Map();
  /** @type {Set<number>} القطع اللي ليها فهرس */
  const pieces = new Set();
  const dirty = new Set();
  const versionOf = new Map();
  let wordCount = 0;
  // اتحمّل من الريلز في التشغيل ده؟ الحفظ بيتقفل لو لأ (شوف save).
  let loadedFromRelease = false;
  // بلوكات فشل تحميلها: الحفظ عليها ممنوع، لأن نسخة الريلز فيها قطع مش في
  // الذاكرة، والكتابة فوقها بتشيلهم.
  const failedBlocks = new Set();
  let listOk = true;
  // ⚠️ السقف: أقل من سقف V8 بكتير، ومحسوب من الذاكرة المتاحة فعلاً مش رقم
  // ثابت. كل مدخل كلمة ~١٨٠ بايت (مقاس في test/wordindex-mem)، وبناخد ٣٥٪
  // من اللي فاضي في الكومة — فالتشغيل ما يموتش وهو بيبني الفهرس.
  const HARD_CAP = Math.max(1000, Number(process.env.WI_MAX_WORDS || 4000000) || 4000000);
  const BYTES_PER_WORD = Math.max(60, Number(process.env.WI_BYTES_PER_WORD || 180) || 180);
  let truncated = false;
  function maxWords() {
    if (process.env.WI_MAX_WORDS) return HARD_CAP;
    let room = 0;
    try {
      const hs = getHeapStatistics();
      room = Math.max(0, Number(hs.heap_size_limit) - Number(hs.used_heap_size));
    } catch { room = 0; }
    if (!room) { try { room = freemem(); } catch { room = 0; } }
    const fromMem = Math.floor((room * 0.35) / BYTES_PER_WORD);
    return Math.max(200_000, Math.min(HARD_CAP, fromMem));
  }

  function absorb(buf, label, metaOnly = false) {
    const obj = JSON.parse(gunzipSync(buf).toString('utf8'));
    const m = nameRe.exec(String(label));
    const block = m ? Number(m[1]) : -1;
    let map = null;
    if (!metaOnly && block >= 0) {
      map = blocks.get(block);
      if (!map) { map = new Map(); blocks.set(block, map); }
    }
    for (const [word, ids] of Object.entries(obj || {})) {
      // ⚠️ الوضع الخفيف: بنسجّل بس أنهي قطع ليها فهرس، من غير خريطة الكلمات.
      // الكلمات بتحتاجها بس لما الفتح الانتقائي يتشغّل.
      if (map) {
        const list = map.get(word);
        if (!list) {
          if (wordCount >= maxWords()) truncated = true;
          else { map.set(word, ids.map(Number)); wordCount += 1; }
        } else {
          for (const n of ids) { const num = Number(n); if (!list.includes(num)) list.push(num); }
        }
      }
      // تتبّع القطع مش بيكبر مع الكلمات: بيفضل شغال حتى لو الخريطة وقفت.
      for (const n of ids) pieces.add(Number(n));
    }
    if (m) versionOf.set(Number(m[1]), Math.max(versionOf.get(Number(m[1])) ?? -1, Number(m[2])));
  }

  async function loadAll({ metaOnly = false, onProgress = null } = {}) {
    if (!download) return { blocks: 0, words: 0, pieces: 0 };
    const names = [];
    const ids = new Map();
    if (list) {
      try {
        for (const a of (await list()) || []) {
          if (!nameRe.test(a.name)) continue;
          names.push(a.name);
          ids.set(a.name, a.asset);
        }
      } catch (err) {
        // من غير القايمة إحنا مش عارفين إيه الموجود على الريلز، فالحفظ بيتقفل.
        listOk = false;
        log(`⚠️ فهرس الكلمات: قايمة الملفات فشلت — ${String(err?.message || err).slice(0, 100)}`);
      }
    }
    // ⚠️ كل ملف بلوك نسخة كاملة من البلوك (شوف save تحت)، فأحدث نسخة بس
    // اللي ليها لازمة.
    const newest = new Map();
    for (const name of names) {
      const m = nameRe.exec(name);
      const b = Number(m[1]);
      const v = Number(m[2]);
      const cur = newest.get(b);
      if (!cur || v > cur.v) newest.set(b, { name, v });
    }
    const pick = [...newest.entries()].sort((a, b) => a[0] - b[0]).map(([, x]) => x.name);
    // ⚠️ التحميل متوازي: كان ورا بعضه، والفهرس كان بيوصل بعد ٩-١٢ دقيقة من
    // بداية كل تشغيل، وأي بحث في الفترة دي بيتاخد على خريطة فاضية.
    const POOL = Math.max(1, Math.min(16, Number(process.env.CORPUS_INDEX_POOL || 8) || 8));
    let got = 0;
    let cursor = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(POOL, pick.length)) }, async () => {
      while (cursor < pick.length) {
        const name = pick[cursor];
        cursor += 1;
        try {
          // ٣ محاولات للبلوك: فشل تحميل بلوك معناه إن كلماته مش في الفهرس
          // في التشغيل ده كله، والبحث بيسكت عن نص موجود. المحاولة الواحدة
          // كانت بتخلي خطأ شبكة عابر يكلّف تشغيل كامل.
          let buf = null;
          let lastErr = null;
          for (let att = 0; att < 3; att += 1) {
            try { buf = await download(ids.get(name) || name, name); lastErr = null; break; }
            catch (err) { lastErr = err; await new Promise((r) => setTimeout(r, 300 * (att + 1))); }
          }
          if (lastErr) throw lastErr;
          absorb(buf, name, metaOnly);
          got += 1;
          // تقدّم التحميل: أول استعلام بعد تشغيل جديد بيستنى التحميل ده،
          // فالبوت لازم يقول للمستخدم هو فين بدل ما يسكت.
          try { if (onProgress) onProgress(got, pick.length); } catch { /* التقدّم مش قاتل */ }
        } catch (err) {
          const mm = nameRe.exec(name);
          if (mm) failedBlocks.add(Number(mm[1]));
          log(`⚠️ فهرس الكلمات: ${name} مش مقروء — ${String(err?.message || err).slice(0, 100)}`);
        }
      }
    });
    await Promise.all(workers);
    loadedFromRelease = listOk;
    if (failedBlocks.size) {
      log(`⚠️ فهرس الكلمات: ${failedBlocks.size} بلوك ما اتحمّلش بعد ٣ محاولات — البحث ناقص في التشغيل ده، والحفظ عليهم مقفول، والتشغيل الجاي بيعيد المحاولة`);
    }
    return {
    missingBlocks, blocks: got, words: wordCount, pieces: pieces.size, missing: failedBlocks.size };
  }

  const missingBlocks = () => failedBlocks.size;
  const has = (n) => pieces.has(Number(n));
  // الكلمة ممكن تكون في أكتر من بلوك: بنجمع أرقام قطعها من كل البلوكات.
  // البحث ده Map lookup لكل بلوك (~٢٥٠ بلوك) — أسرع بكتير من تكلفة الذاكرة
  // اللي كنا بندفعها في الخريطة الواحدة.
  function piecesFor(word) {
    const w = String(word);
    const out = new Set();
    for (const map of blocks.values()) {
      const ids = map.get(w);
      if (ids) for (const n of ids) out.add(n);
    }
    return out.size ? out : null;
  }

  /** بيضيف قطعة بكلماتها. */
  function addPiece(n, words) {
    const num = Number(n);
    if (pieces.has(num)) return 0;
    const block = Math.floor(num / WI_BLOCK);
    let map = blocks.get(block);
    if (!map) { map = new Map(); blocks.set(block, map); }
    let added = 0;
    for (const w of words) {
      const list = map.get(w);
      if (list) {
        if (!list.includes(num)) { list.push(num); added += 1; }
        continue;
      }
      // السقف: الكلمة الجديدة مش بتتضاف، بس القطعة بتتسجل كإن ليها فهرس
      // والبصمة بتغطيها. من غير الحاجز ده الدالة بترمي، والقطعة بتتحسب فاشلة.
      if (wordCount >= maxWords()) { truncated = true; continue; }
      map.set(w, [num]);
      wordCount += 1;
      added += 1;
    }
    pieces.add(num);
    dirty.add(block);
    return added;
  }

  /** بيرفع البلوكات اللي اتغيّرت — ملف جديد كل مرة (ريلز ما بيسمحش بالكتابة فوق ملف). */
  async function save() {
    // ⚠️ حاجز مستقل: ممنوع نكتب فهرس جزئي فوق فهرس كامل على الريلز. لو
    // التحميل ما اتحصلش، اللي في الذاكرة هو قطع التشغيل الحالي بس، والحفظ
    // بيستبدل ملفات البلوكات على الريلز — يعني الفهرس الكامل يتمسح.
    if (!loadedFromRelease) {
      log(`⚠️ فهرس الكلمات: الحفظ اتلغى — الفهرس ما اتحمّلش من الريلز، والكتابة فوقه بتمسحه`);
      return 0;
    }
    if (!upload || !dirty.size) return 0;
    let n = 0;
    for (const block of [...dirty].sort((a, b) => a - b)) {
      if (failedBlocks.has(block)) {
        log(`⚠️ فهرس الكلمات: بلوك ${block} ما اتحمّلش — مش هيتحفظ فوق نسخة الريلز`);
        continue;
      }
      const map = blocks.get(block);
      if (!map) { dirty.delete(block); continue; }
      const obj = {};
      for (const [word, ids] of map) obj[word] = ids.slice().sort((a, b) => a - b);
      const gz = gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'));
      const version = (versionOf.get(block) ?? -1) + 1;
      try {
        await upload(assetName(block, version), gz);
        versionOf.set(block, version);
        dirty.delete(block);
        n += 1;
      } catch (err) {
        log(`⚠️ فهرس الكلمات: رفع بلوك ${block} فشل — ${String(err?.message || err).slice(0, 100)}`);
      }
    }
    return n;
  }

  return {
    loadAll, has, piecesFor, addPiece, save, missingBlocks,
    size: () => pieces.size,
    words: () => wordCount,
    truncated: () => truncated,
    // رقم مش دالة: اللوج بيطبعه، ولازم يبان كرقم.
    get maxWords() { return maxWords(); },
    // للاختبارات بس: عرض مسطّح للقراية. مش بيتستعمل في مسار الشغل.
    get _byWord() {
      const flat = new Map();
      for (const map of blocks.values()) {
        for (const [w, ids] of map) {
          const cur = flat.get(w);
          if (cur) { for (const n of ids) cur.add(n); } else flat.set(w, new Set(ids));
        }
      }
      return flat;
    },
  };
}
