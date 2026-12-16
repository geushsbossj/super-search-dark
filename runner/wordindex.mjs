// فهرس كلمات: كلمة → أرقام القطع اللي فيها. دقيق ١٠٠٪ (مفيش "ممكن")، وبيتبني
// بنفس مرور القطع. التخزين بلوكات زي بصمات القطع: كل بلوك ٢٠ قطعة، والملف
// بيبقى مضغوط.
import { gzipSync, gunzipSync } from 'node:zlib';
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
  /** @type {Map<string, Set<number>>} كلمة → أرقام القطع */
  const byWord = new Map();
  /** @type {Set<number>} القطع اللي ليها فهرس */
  const pieces = new Set();
  const dirty = new Set();
  const versionOf = new Map();
  // ⚠️ سقف الخريطة: V8 بيرمي "Map maximum size exceeded" عند ~16.7 مليون
  // مفتاح، والخريطة كانت بتوصل السقف ده في نص البناء — فالقطعة كلها كانت
  // بتتحسب فاشلة (والبصمة بتاعتها كمان، لأن الاتنين في نفس المحاولة).
  // السقف هنا أقل من سقف V8 بكتير، وبعد ما نوصلها البصمات هي اللي بتحمل
  // الشغل: البصمة بتجاوب "القطعة دي فيها الكلمة؟" من غير خريطة كلمات.
  const MAX_WORDS = Math.max(1000, Number(process.env.WI_MAX_WORDS || 4000000) || 4000000);
  let truncated = false;

  function absorb(buf, label, metaOnly = false) {
    const obj = JSON.parse(gunzipSync(buf).toString('utf8'));
    for (const [word, ids] of Object.entries(obj || {})) {
      // ⚠️ الوضع الخفيف: بنسجّل بس أنهي قطع ليها فهرس، من غير خريطة الكلمات.
      // خريطة ١٦ مليون كلمة كانت بتاكل جيجابايتات من الكومة والتشغيل بيموت
      // بـ out of memory. الكلمات بتحتاجها بس لما الفتح الانتقائي يتشغّل.
      if (!metaOnly) {
        let set = byWord.get(word);
        if (!set) {
          if (byWord.size >= MAX_WORDS) truncated = true;
          else { set = new Set(); byWord.set(word, set); }
        }
        if (set) for (const n of ids) set.add(Number(n));
      }
      // تتبّع القطع مش بيكبر مع الكلمات: بيفضل شغال حتى لو الخريطة وقفت.
      for (const n of ids) pieces.add(Number(n));
    }
    const m = nameRe.exec(String(label));
    if (m) versionOf.set(Number(m[1]), Math.max(versionOf.get(Number(m[1])) ?? -1, Number(m[2])));
  }

  async function loadAll({ metaOnly = false } = {}) {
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
        log(`⚠️ فهرس الكلمات: قايمة الملفات فشلت — ${String(err?.message || err).slice(0, 100)}`);
      }
    }
    names.sort((a, b) => {
      const ma = nameRe.exec(a);
      const mb = nameRe.exec(b);
      return Number(ma[1]) - Number(mb[1]) || Number(ma[2]) - Number(mb[2]);
    });
    // \u26a0\ufe0f كل ملف بلوك نسخة كاملة من البلوك (شوف save تحت)، فأحدث نسخة بس
    // اللي ليها لازمة. قبل كده كان بينزّل ويضم كل النسخ — نفس البلوك عشرات
    // المرات، وكلها نفس الشغل.
    const newest = new Map();
    for (const name of names) {
      const m = nameRe.exec(name);
      const b = Number(m[1]);
      const v = Number(m[2]);
      const cur = newest.get(b);
      if (!cur || v > cur.v) newest.set(b, { name, v });
    }
    const pick = [...newest.entries()].sort((a, b) => a[0] - b[0]).map(([, x]) => x.name);
    // \u26a0\ufe0f التحميل كان واحد ورا التاني: ~٢٤٤ بلوك · طلب واحد من الريلز
    // ~١.٨ ميجا/ث، فالفهرس كان بيوصل بعد ٩-١٢ دقيقة من بداية كل تشغيل، وأي
    // بحث في الفترة دي بيتاخد على خريطة فاضية (ولا قطعة بتتفتح). التنزيل بقى
    // متوازي، والضم أول ما الملف يوصل.
    const POOL = Math.max(1, Math.min(16, Number(process.env.CORPUS_INDEX_POOL || 8) || 8));
    let blocks = 0;
    let cursor = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(POOL, pick.length)) }, async () => {
      while (cursor < pick.length) {
        const name = pick[cursor];
        cursor += 1;
        try {
          absorb(await download(ids.get(name) || name, name), name, metaOnly);
          blocks += 1;
        } catch (err) {
          log(`⚠️ فهرس الكلمات: ${name} مش مقروء — ${String(err?.message || err).slice(0, 100)}`);
        }
      }
    });
    await Promise.all(workers);
    return { blocks, words: byWord.size, pieces: pieces.size };
  }

  const has = (n) => pieces.has(Number(n));
  const piecesFor = (word) => byWord.get(String(word)) || null;

  /** بيضيف قطعة بكلماتها. */
  function addPiece(n, words) {
    const num = Number(n);
    if (pieces.has(num)) return 0;
    let added = 0;
    for (const w of words) {
      let set = byWord.get(w);
      if (!set) {
        // السقف: الكلمة الجديدة مش بتتضاف، بس القطعة بتتسجل كإن ليها فهرس
        // والبصمة بتغطيها. من غير الحاجز ده الدالة بترمي، والقطعة بتتحسب
        // فاشلة هي وبصمتها.
        if (byWord.size >= MAX_WORDS) { truncated = true; continue; }
        set = new Set(); byWord.set(w, set);
      }
      set.add(num);
      added += 1;
    }
    pieces.add(num);
    dirty.add(Math.floor(num / WI_BLOCK));
    return added;
  }

  /** بيرفع البلوكات اللي اتغيّرت — ملف جديد كل مرة (ريلز ما بيسمحش بالكتابة فوق ملف). */
  async function save() {
    if (!upload || !dirty.size) return 0;
    let n = 0;
    for (const block of [...dirty].sort((a, b) => a - b)) {
      const obj = {};
      for (const [word, ids] of byWord) {
        const mine = [...ids].filter((p) => Math.floor(p / WI_BLOCK) === block).sort((a, b) => a - b);
        if (mine.length) obj[word] = mine;
      }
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

  return { loadAll, has, piecesFor, addPiece, save, size: () => pieces.size, words: () => byWord.size, truncated: () => truncated, maxWords: MAX_WORDS, _byWord: byWord };
}
