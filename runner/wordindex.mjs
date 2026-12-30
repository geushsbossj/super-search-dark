// فهرس كلمات: كلمة → أرقام القطع اللي فيها.
//
// ⚠️ ليه اتعاد كتابته (١٩ ديسمبر): النسخة القديمة كانت Map<كلمة, number[]>
// لكل بلوك. كل مدخل كلمة كان بياخد ~١٨٠ بايت، فالسقف وقف عند ٤ مليون مدخل
// وغطّى ٣٣٢ ملف من ٧٧٢ — يعني ٤٤٠ ملف متخزّنين ومحتواهم موجود، ومفيش أي
// استعلام يقدر يوصلهم. والزيادة فوق السقف كانت بتنفجر (التشغيل مات OOM بعد
// ٩ ثواني من وصول الخريطة للسقف).
//
// الشكل الجديد: مصفوفة أرقام واحدة مرتّبة، كل مدخل ٨ بايت بالظبط:
//     hash32(الكلمة) × 2^20 + رقم المجموعة
// والمجموعة = الملف لو معروف، أو حزمة من ١٠ قطع متتالية لو مش معروف (شوف
// groupOf تحت). التجميع على مستوى الملف بيقلّل المدخلات ~١٠ مرات وبيخلّي
// التغطية كاملة: الفهرس الخام ~١ بليون مدخل، وعلى مستوى الملف ~١٠٠ مليون.
// البحث binary search على الهاش (٢٥ مقارنة لـ٣٠ مليون مدخل)، ومفيش سقف عملي:
// تغطية ٧٧٢ ملف كلها (≈٣٠ مليون مدخل) = ٢٤٠ ميجا، مش ٥.٤ جيجا.
//
// التخزين على الريلز زي ما هو للبلوكات القديمة (wi-XXXX-N.json.gz: كلمة →
// قطع)، وبيتضاف عليه ملفات دلتا لكل بلوك (wip-XXXXX-<stamp>.json.gz:
// قطعة → كلماتها). الدلتا معناها إن الحفظ بيكتب بس اللي اتضاف في التشغيل ده،
// ومحتاجش يعيد كتابة البلوك كامل — وده اللي كان بيخلي الحفظ يلف على كل
// الكلمات (مليار لفة) وينفجر.
import { gzipSync, gunzipSync } from 'node:zlib';
import { indexable } from '../src/core/fingerprint.mjs';

export const WI_BLOCK = Number(process.env.CORPUS_WI_BLOCK || 20);
export const WI_VERSION = process.env.CORPUS_WI_VERSION || 'w1';
export const WI_MIN_COUNT = Number(process.env.CORPUS_WI_MIN_COUNT || 2);

const blockName = (block, version = 0) => `wi${WI_VERSION}-${String(block).padStart(4, '0')}-${version}.json.gz`;
const blockRe = new RegExp(`^wi${WI_VERSION}-(\\d+)-(\\d+)\\.json\\.gz$`);
const deltaRe = /^wip-(\d+)-(\d+)\.json\.gz$/;
const deltaName = (block, stamp) => `wip-${String(block).padStart(5, '0')}-${stamp}.json.gz`;

// أقصى رقم مجموعة ممكن يتخزن. ٢^٢٠ = مليون مجموعة (الفهرس عنده ٧٧٢ ملف).
const SPAN = 1 << 20;
// حزمة القطع اللي بتتحسب "ملف" لما مفيش خريطة قطعة→ملف (بلوكات قديمة).
// ⚠️ القياس (٢٠ ديسمبر، ٢٤ بلوك حقيقي، كلمة «الفصل»): تجميع القطع في حزم
// (١٠ قطع) رفع المرشحين الكاذبين لـ٨٤٪ — الفهرس رجّع ١٣٥ قطعة الحقيقة فيهم
// ٢١، وبعدها الاختيار بالأصغر نزّل ٤٨٣ ميجا ومسح قطع ملهاش علاقة.
// الذاكرة مش المشكلة (٣٤٧ مليون مدخل بتتحمل)؛ الدقة هي المشكلة.
// فالتجميع الافتراضي ١ = كل قطعة وحدها، والدقة 1.0 مقاسة.
export const WI_BUCKET = Number(process.env.WI_BUCKET || 1);
const BYTES_PER_ENTRY = 8;
// سقف الذاكرة الصلب للفهرس.
// ⚠️ الرقم ده مقاس من الريلز نفسها (١٩ ديسمبر): ٥٢١ ألف مدخل لكل ميجا مضغوط،
// والفهرس ٦٣٩ ميجا مضغوط = ~٣٣٣ مليون مدخل. على ٨ بايت = ٢.٦٦ جيجا.
// وده مش على كومة V8: Float64Array بتتحجز خارج الكومة (ArrayBuffer خارجي)،
// فـ--max-old-space-size مش بيحدها. الرانر عنده ١٦ جيجا، و٢.٦ جيجا منها
// للفهرس أأمن بكتير من ٤ مليون مدخل كانوا ٤٪ من التغطية.
// ⚠️ السقف اتوسّع من ٣.٥ لـ٤.٧ جيجا بعد ما اتقاس إن ٤٣٧.٥ مليون مدخل
// بيغطّوا ٧١٣٣ قطعة من ٩٦٠٨ — يعني ربع الكوربس مش قابل للبحث أصلاً، مهما
// كان اختيار القطع ذكي. الزيادة بنسبة المدخلات لكل قطعة (٤٣٧.٥ × ٩٦٠٨/٧١٣٣
// ≈ ٥٨٩ مليون مدخل × ٨ بايت ≈ ٤.٧ جيجا). الرانر ١٦ جيجا والذروة ٩.٥،
// فالمساحة موجودة — والزيادة تحت حارس ذاكرة صلب مش تحت رجاء.
export const WI_BUDGET_BYTES = Number(process.env.WI_MAX_BYTES || 4_700_000_000);

/** كلمات نص واحد، من غير تكرار. */
export function wordsOf(text) {
  const out = new Set();
  for (const tok of String(text || '').split(/[^\p{L}\p{N}_]+/u)) {
    if (tok && indexable(tok)) out.add(tok);
  }
  return out;
}

// هاش ٣٢ بت ثابت بين التشغيلات (نفس أسلوب fingerprint.mjs، بس هنا مش
// محتاجين ٣ بذور: التصادم بيدي قطعة زيادة تتنزّل وتتفحص، مش نتيجة غلط).
function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return h >>> 0;
}

// الفهرسة للكلمات اللي بتتكرر جوه القطعة بس. الكلمة اللي بتظهر مرة واحدة في
// القطعة هي أغلب التوكنات وبتضاعف الحجم؛ النادرة اللي بتظهر مرة واحدة
// بيلقطها البصم. (الرقم ده بيتحكم فيه من الكوربس نفسه.)
export function createWordIndexStore({ download = null, upload = null, list = null, log = () => {} } = {}) {
  const pieces = new Set();
  // مجموعة (ملف أو حزمة) → القطع بتاعتها. ٧٧٢ ملف × ١٠ قطع = أرقام بس.
  const groups = new Map();          // groupKey → Set<piece>
  const groupIndex = new Map();      // groupKey → رقم صغير
  const pieceUids = new Map();       // piece → [uid]
  let filePairs = 0;                 // أزواج (كلمة × ملف) اللي اتضافت
  // ⚠️ الحجز المسبق لما السقف متحدد صراحة (WI_MAX_BYTES): النمو التدريجي
  // بيعمل نسخة من المصفوفة كل ما تكبر، ولحظة النسخة الذاكرة بتتضاعف.
  // القياس (٢٦ ديسمبر): سقف ٧ جيجا وصل ذروة ١٤.٤ جيجا وقتل التشغيل عند الحد
  // الصلب — ومعظمها نسخة النمو مش الفهرس نفسه.
  const prealloc = Number(process.env.WI_MAX_BYTES || 0) > 0;
  let vals = new Float64Array(prealloc ? Math.floor(WI_BUDGET_BYTES / BYTES_PER_ENTRY) + 1 : 4096);
  let n = 0;
  let sortedUpTo = 0;
  let truncated = false;
  // القطع اللي اتضافت في التشغيل ده — دي بس اللي بتتحفظ (ملفات دلتا).
  const dirty = new Map();
  const blockAssets = new Map(); // block → { name, asset }
  // ⚠️ تجربة تغطية (مقفولة افتراضيًا): الفهرس بيخزّن (كلمة × قطعة)، والكتاب
  // هنا ~١١ قطعة، فنفس الكلمة في نفس الكتاب بتتخزن ١١ مرة. لو خريطة
  // «قطعة ← ملف» من الحالة اتقدمت هنا، المدخلات بتتقلّص لـ(كلمة × كتاب)
  // والتغطية تبقى كاملة من غير ما نلمس السقف. الافتراضي زي ما هو.
  const groupByFile = String(process.env.WI_GROUP_BY_FILE || '') === '1';
  let pieceFilesExternal = null;
  function setPieceFiles(m) {
    if (!groupByFile) return false;
    pieceFilesExternal = m instanceof Map && m.size ? m : null;
    return !!pieceFilesExternal;
  }
  const failedBlocks = new Set();
  let listOk = true;
  let loadedFromRelease = false;

  const budget = () => {
    const wordsCap = Number(process.env.WI_MAX_WORDS || 0);
    return wordsCap > 0 ? wordsCap * BYTES_PER_ENTRY : WI_BUDGET_BYTES;
  };

  function push(value) {
    if ((n + 1) * BYTES_PER_ENTRY > budget()) { truncated = true; return false; }
    if (n === vals.length) {
      // المصفوفة محجوزة للسقف خلاص: مفيش نسخة تانية، بنقف هنا.
      const capEntries = Math.max(4096, Math.floor(budget() / BYTES_PER_ENTRY) + 1);
      if (vals.length >= capEntries) { truncated = true; return false; }
      // النمو: مضاعفة صغيرة في الأول، وبعد مليون مدخل زيادة ٢٥٪ (أو ٣٢ مليون
      // مدخل) — المضاعفة عند ٣٣٣ مليون معناها حجز ٢.١ جيجا زيادة في لحظة
      // واحدة فوق ١.٠٧ جيجا قديمة، وده اللي ممكن يوقع التشغيل.
      const grow = vals.length < 1_000_000
        ? vals.length * 2
        : vals.length + Math.max(32_000_000, Math.floor(vals.length * 0.25));
      const want = Math.min(Math.max(vals.length + 1, grow), capEntries);
      const next = new Float64Array(want);
      next.set(vals.subarray(0, n));
      vals = next;
    }
    vals[n] = value;
    n += 1;
    return true;
  }

  // مفتاح المجموعة: الملف لو عارفينه، وإلا حزمة من ١٠ قطع متتالية. القطع
  // بتتكتب بالترتيب جوه الملف، فالحزمة ≈ ملف حتى لو الخريطة مش موجودة.
  function groupOf(piece) {
    if (pieceFilesExternal) {
      const f = pieceFilesExternal.get(Number(piece));
      if (f) return `u:${f}`;
    }
    const uids = pieceUids.get(piece);
    if (uids && uids.length) return `u:${uids[0]}`;
    return `b:${Math.floor(piece / WI_BUCKET)}`;
  }

  function groupSlot(key) {
    let g = groupIndex.get(key);
    if (g === undefined) {
      g = groupIndex.size;
      if (g >= SPAN) return -1;
      groupIndex.set(key, g);
      groups.set(g, new Set());
    }
    return g;
  }

  function addToGroup(key, piece) {
    const g = groupSlot(key);
    if (g < 0) return -1;
    groups.get(g).add(piece);
    return g;
  }

  function absorbBlock(obj) {
    for (const [word, ids] of Object.entries(obj || {})) {
      const base = hash32(String(word)) * SPAN;
      // ⚠️ المكرر بيتشال وقت الإضافة، مش بعد الترتيب. السقف بيتحسب على كل
      // push، فلو المكرر دخل المصفوفة الأول السقف بيتقفل قبل ما نوصل لنفس
      // عدد المدخلات الحقيقية — والقياس (٢٦ ديسمبر) قال إن ده اللي بيحصل:
      // ٥٨٧.٥ مليون مدخل خام اتقلّموا لـ٣١٣ مليون متمايز، والتغطية ما اتحركتش.
      const seenG = pieceFilesExternal ? new Set() : null;
      for (const id of ids || []) {
        const num = Number(id);
        if (!Number.isFinite(num) || num < 0) continue;
        pieces.add(num);
        const g = addToGroup(groupOf(num), num);
        if (g < 0) continue;
        if (seenG) {
          if (seenG.has(g)) continue;
          seenG.add(g);
        }
        push(base + g);
      }
    }
  }

  function absorbDelta(obj) {
    for (const [piece, payload] of Object.entries(obj || {})) {
      const num = Number(piece);
      if (!Number.isFinite(num) || num < 0) continue;
      // الصيغة القديمة: مصفوفة كلمات. الجديدة: { words, uids } عشان خريطة
      // الملف تفضل معروفة بعد إعادة التحميل (من غيرها الدقة بتبقى حزمة).
      const words = Array.isArray(payload) ? payload : (payload && payload.words) || [];
      const uids = Array.isArray(payload) ? null : (payload && payload.uids) || null;
      if (uids && uids.length) pieceUids.set(num, uids.map(String));
      pieces.add(num);
      const g = addToGroup(groupOf(num), num);
      if (g < 0) continue;
      for (const word of words || []) push(hash32(String(word)) * SPAN + g);
    }
  }

  async function loadAll({ metaOnly = false, onProgress = null } = {}) {
    if (!download) return { blocks: 0, words: 0, pieces: 0 };
    const blockNames = [];
    const deltaNames = [];
    const ids = new Map();
    if (list) {
      try {
        for (const a of (await list()) || []) {
          const name = String(a.name || '');
          if (blockRe.test(name)) blockNames.push(name);
          else if (deltaRe.test(name)) deltaNames.push(name);
          else continue;
          ids.set(name, a.asset);
        }
      } catch (err) {
        listOk = false;
        log(`⚠️ فهرس الكلمات: قايمة الملفات فشلت — ${String(err?.message || err).slice(0, 100)}`);
      }
    }
    // البلوكات: كل ملف بلوك نسخة كاملة، فأحدث نسخة بس. الدلتا: كلها بتتحمّل
    // (كل ملف بيغطي قطع جديدة، ومفيش نسخة بتلغي التانية).
    const newest = new Map();
    for (const name of blockNames) {
      const m = blockRe.exec(name);
      const b = Number(m[1]);
      const v = Number(m[2]);
      const cur = newest.get(b);
      if (!cur || v > cur.v) newest.set(b, { name, v });
    }
    for (const [b, x] of newest) blockAssets.set(b, { name: x.name, asset: ids.get(x.name) });
    const pick = [...blockAssets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, x]) => ({ name: x.name, asset: x.asset, kind: 'block' }))
      .concat(deltaNames.map((name) => ({ name, asset: ids.get(name), kind: 'delta' })));

    const POOL = Math.max(1, Math.min(16, Number(process.env.CORPUS_INDEX_POOL || 8) || 8));
    let got = 0;
    let cursor = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(POOL, pick.length)) }, async () => {
      while (cursor < pick.length) {
        const it = pick[cursor];
        cursor += 1;
        try {
          let buf = null;
          let lastErr = null;
          for (let att = 0; att < 3; att += 1) {
            try { buf = await download(it.asset || it.name, it.name); lastErr = null; break; }
            catch (err) { lastErr = err; await new Promise((r) => setTimeout(r, 300 * (att + 1))); }
          }
          if (lastErr) throw lastErr;
          const obj = JSON.parse(gunzipSync(buf).toString('utf8'));
          if (it.kind === 'block') {
            if (!metaOnly) absorbBlock(obj);
            else for (const id of Object.values(obj || {}).flat()) pieces.add(Number(id));
          } else {
            absorbDelta(obj);
          }
          got += 1;
          try { if (onProgress) onProgress(got, pick.length); } catch { /* التقدّم مش قاتل */ }
        } catch (err) {
          const m = blockRe.exec(it.name);
          if (m) failedBlocks.add(Number(m[1]));
          log(`⚠️ فهرس الكلمات: ${it.name} مش مقروء — ${String(err?.message || err).slice(0, 100)}`);
        }
      }
    });
    await Promise.all(workers);
    loadedFromRelease = listOk;
    ensureSorted();
    if (failedBlocks.size) {
      log(`⚠️ فهرس الكلمات: ${failedBlocks.size} بلوك ما اتحمّلش بعد ٣ محاولات — البحث ناقص في التشغيل ده، والحفظ عليهم مقفول، والتشغيل الجاي بيعيد المحاولة`);
    }
    return { blocks: got, words: n, pieces: pieces.size, missing: failedBlocks.size };
  }

  // الذيل غير المرتّب بيتفحص خطيًا في كل استعلام، فما ينفعش يكبر بلا حد.
  // مليون مدخل = ~٥ مللي للاستعلام، وترتيب كامل كل مليون إضافة.
  const TAIL_SORT_AT = Number(process.env.WI_TAIL_SORT_AT || 1_000_000);

  /** ترتيب المصفوفة، وتقليم السعة الزيادة بعد الترتيب. */
  function ensureSorted() {
    if (sortedUpTo === n) return;
    if (n < 4096 || n - sortedUpTo > TAIL_SORT_AT) {
      vals.subarray(0, n).sort();
      // ⚠️ المكرر بيتشال هنا: (كلمة × مجموعة) بتتضاف أكتر من مرة لما الكلمة
      // تظهر في أكتر من قطعة من نفس الكتاب. التجميع بالمِلَف ما بيوفّرش حاجة
      // غير لما المكرر ده يتشال — والترتيب بيخلي المكرر جنب بعضه.
      let w = 0;
      for (let i = 0; i < n; i += 1) {
        if (w === 0 || vals[i] !== vals[w - 1]) { vals[w] = vals[i]; w += 1; }
      }
      n = w;
      sortedUpTo = n;
      // مضاعفة السعة بتسيب لحد ضعف الذاكرة فاضية؛ بعد الترتيب بنقصّرها.
      if (vals.length > n * 1.1) {
        const exact = new Float64Array(Math.max(4096, n));
        exact.set(vals.subarray(0, n));
        vals = exact;
      }
    }
  }

  const missingBlocks = () => failedBlocks.size;
  const has = (num) => pieces.has(Number(num));

  function lowerBound(target) {
    let lo = 0;
    let hi = sortedUpTo;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (vals[mid] < target) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  // الكلمة → أرقام قطعها. binary search على الهاش، وبعدها لقطة خطية على
  // المدخلات اللي لسه ما اترتبتش (اللي اتضافت من الفهرس الجديد في التشغيل ده).
  function groupsFor(word) {
    const base = hash32(String(word)) * SPAN;
    const out = new Set();
    ensureSorted();
    let i = lowerBound(base);
    while (i < sortedUpTo && vals[i] < base + SPAN) { out.add(vals[i] - base); i += 1; }
    for (let j = sortedUpTo; j < n; j += 1) {
      const v = vals[j];
      if (v >= base && v < base + SPAN) out.add(v - base);
    }
    return out;
  }

  /**
   * وحدات الكلمة: كل وحدة = مجموعة قطع (ملف لو الخريطة معروفة، أو حزمة).
   * الاختيار بالوحدة بيمنع تفكيك مجموعة فيها الكلمة لقطع متفرقة.
   */
  function unitsFor(word) {
    const gs = groupsFor(word);
    const out = [];
    for (const g of gs) {
      const set = groups.get(g);
      if (set && set.size) out.push({ g, pieces: [...set] });
    }
    return out;
  }

  function piecesFor(word) {
    const gs = groupsFor(word);
    if (!gs.size) return null;
    const out = new Set();
    for (const g of gs) {
      const set = groups.get(g);
      if (set) for (const piece of set) out.add(piece);
    }
    return out.size ? out : null;
  }

  /** بيضيف قطعة بكلماتها. uids = الملفات اللي جوه القطعة (لو معروفة). */
  function addPiece(num, words, uids = null) {
    const p = Number(num);
    if (!Number.isFinite(p) || p < 0) return 0;
    if (uids && uids.length) pieceUids.set(p, uids.map(String));
    if (pieces.has(p)) return 0;
    pieces.add(p);
    const g = addToGroup(groupOf(p), p);
    let added = 0;
    const saved = [];
    for (const w of words || []) {
      const word = String(w || '');
      if (!word) continue;
      if (g >= 0 && push(hash32(word) * SPAN + g)) added += 1;
      saved.push(word);
    }
    if (uids && uids.length) filePairs += saved.length * uids.length;
    dirty.set(p, saved);
    return added;
  }

  /** بيرفع القطع اللي اتضافت في التشغيل ده — ملف دلتا لكل بلوك. */
  async function save() {
    // ⚠️ الفرق عن النسخة القديمة: ملفات الدلتا **بتضيف** ولا تستبدل، فالحفظ
    // آمن حتى لو القايمة ما اتقريتش. الحاجز القديم (ممنوع تحفظ لو ما حمّلتش)
    // كان بيحمي البلوكات الكاملة من الاستبدال، وده مش بيحصل هنا.
    if (!loadedFromRelease) log('ℹ️ فهرس الكلمات: الحفظ بملفات دلتا (الفهرس ما اتحمّلش كامل في التشغيل ده)');
    if (!upload || !dirty.size) return 0;
    const byBlock = new Map();
    let emptyPieces = 0;
    for (const [piece, words] of dirty) {
      const b = Math.floor(piece / WI_BLOCK);
      if (failedBlocks.has(b)) continue;
      // ⚠️ قطعة من غير كلمات مش بتتحفظ. بلوك فاضي (٢٢ بايت) كان بيتكتب كل
      // مرة من ١٧ ديسمبر، والفهرس وقف ياخد كلمات من غير أي سطر لوج يقول كده
      // — يومين ونص ضاعوا في صمت. مفيش بلوك فاضي بيتكتب تاني، والعدد بيتبلع.
      if (!words || !words.length) { emptyPieces += 1; continue; }
      if (!byBlock.has(b)) byBlock.set(b, {});
      byBlock.get(b)[piece] = { words, uids: pieceUids.get(piece) || [] };
    }
    if (emptyPieces) log(`⚠️ فهرس الكلمات: ${emptyPieces} قطعة من غير كلمات — مش هتتحفظ (بلوك فاضي مش بيتكتب)`);
    let count = 0;
    const stamp = Date.now();
    const done = new Set();
    for (const [block, obj] of [...byBlock.entries()].sort((a, b) => a[0] - b[0])) {
      const gz = gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'));
      // حزام تاني على المحتوى نفسه: بلوك من غير أي كلمة مش بيترفع، مهما
      // كان حجمه. (الحجم مش مقياس: دلتا بكلمة واحدة صغيرة وهي صح.)
      if (!Object.keys(obj).length) { log(`⚠️ فهرس الكلمات: بلوك ${block} فاضي — مش هيترفع`); continue; }
      const name = deltaName(block, `${stamp}${String(count).padStart(2, '0')}`);
      try {
        await upload(name, gz);
        count += 1;
        done.add(block);
      } catch (err) {
        log(`⚠️ فهرس الكلمات: رفع ${name} فشل — ${String(err?.message || err).slice(0, 100)}`);
      }
    }
    // اللي اتحفظ بس هو اللي بيتشال من المتغيّر: اللي فشل بيعيد المحاولة
    // في الحفظ اللي بعده بدل ما يضيع.
    for (const piece of [...dirty.keys()]) {
      if (done.has(Math.floor(piece / WI_BLOCK))) dirty.delete(piece);
    }
    return count;
  }

  // للمطابقة من غير تنزيل: قطع المجموعة، والملفات اللي جوه قطعة.
  const piecesOfGroup = (g) => [...(groups.get(Number(g)) || [])];
  const uidsFor = (num) => (pieceUids.get(Number(num)) || []).slice();

  return {
    loadAll, has, piecesFor, groupsFor, unitsFor, piecesOfGroup, uidsFor, addPiece, save, missingBlocks, setPieceFiles,
    // للاختبارات والقياس: عدد المجموعات (ملفات/حزم) اللي الفهرس بيعرفها.
    groups: () => groups.size,
    // عدّاد أزواج (كلمة × ملف) للبناء: الرقم اللي بيحدد حجم الشكل على مستوى
    // الملف، من غير مسح منفصل.
    filePairs: () => filePairs,
    size: () => pieces.size,
    words: () => n,
    truncated: () => truncated,
    // للتوافق مع اللوج القديم: السقف بقى بالبايت، وبنعرضه بعدد مدخلات.
    get maxWords() { return Math.floor(budget() / BYTES_PER_ENTRY); },
    // للاختبارات: عدد المدخلات، والذاكرة المحجوزة للمصفوفة.
    _entries: () => n,
    _bytes: () => vals.length * BYTES_PER_ENTRY,
  };
}
