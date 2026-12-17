// تخزين بصمات القطع: ملفات صغيرة على الريلز، كل ملف بيغطي بلوك من ١٠٠ قطعة.
//
// ليه بلوكات مش ملف واحد؟ لأن كل قطعة جديدة بتضيف ٣٢ كيلوبايت، ولو الملف
// واحد كان كل حفظ بيرفع ٥٢ ميجا. كده بنرفع بلوك واحد بس (٣.٢ ميجا) كل ما
// تتحفظ قطعة جديدة، والتحميل في أول التشغيل ١٧ ملف صغير بدل ٩٦ جيجا.
import { gzipSync, gunzipSync } from 'node:zlib';

// بلوك ٢٠ قطعة: البلوك الواحد بيبقى حوالي ٢٤ ميجا، وكل حفظ بيرفع بلوك واحد.
// لو البلوك ١٠٠ كان كل حفظ بيرفع ١٢٠ ميجا.
export const FP_BLOCK = Number(process.env.CORPUS_FP_BLOCK || 20);
// رقم نسخة البصمة في اسم الملف: تغيير شكل البصمة لازم يبقى اسم جديد، وإلا
// البصمات القديمة هتتحمّل مع الجديدة.
export const FP_VERSION = process.env.CORPUS_FP_VERSION || 'v5';

// اسم الملف فيه رقم نسخة: ريلز ما بيسمحش بكتابة فوق ملف موجود، وبلوك واحد
// بيتحفظ أكتر من مرة (كل ما تتحفظ ٢٠ قطعة). من غير رقم النسخة كان أول رفع
// بيمنع كل اللي بعده، والتقدم كله كان بيضيع.
const assetName = (block, version = 0) => `fp${FP_VERSION}-${String(block).padStart(4, '0')}-${version}.json.gz`;
const nameRe = new RegExp(`^fp${FP_VERSION}-(\\d+)-(\\d+)\\.json\\.gz$`);

export function createFingerprintStore({ download = null, upload = null, list = null, log = () => {} } = {}) {
  /** @type {Map<number, string>} رقم القطعة → بصمة base64 */
  const byPiece = new Map();
  const dirty = new Set();
  let maxBlock = -1;
  // اتحمّل من الريلز في التشغيل ده؟ الحفظ بيتقفل لو لأ (شوف save).
  let loadedFromRelease = false;
  const failedBlocks = new Set();
  let listOk = true;
  const versionOf = new Map(); // block → أعلى رقم نسخة شفناه

  function absorb(buf, label) {
    const obj = JSON.parse(gunzipSync(buf).toString('utf8'));
    for (const [n, b64] of Object.entries(obj || {})) byPiece.set(Number(n), Buffer.from(String(b64), 'base64'));
    const m = nameRe.exec(String(label));
    if (m) {
      const block = Number(m[1]);
      maxBlock = Math.max(maxBlock, block);
      versionOf.set(block, Math.max(versionOf.get(block) ?? -1, Number(m[2])));
    }
    return Object.keys(obj || {}).length;
  }

  // التحميل: بنسأل الريل عن ملفات البصمات كلها. البلوكات مش متسلسلة (بلوك
  // جديد بيبدأ من رقم القطعة اللي اتقفلت)، فالسؤال بالترتيب كان بيقف عند أول
  // رقم ناقص ويرجع صفر.
  async function loadAll({ onProgress = null } = {}) {
    if (!download) return { blocks: 0, pieces: 0 };
    const names = [];
    const ids = new Map();
    if (list) {
      try {
        const assets = await list();
        for (const a of assets || []) {
          if (!nameRe.test(a.name)) continue;
          names.push(a.name);
          ids.set(a.name, a.asset);
        }
      } catch (err) {
        listOk = false;
        log(`⚠️ بصمات: قايمة الملفات فشلت — ${String(err?.message || err).slice(0, 100)}`);
      }
    }
    // ترتيب: بلوك، وبعدين رقم النسخة — عشان أحدث نسخة تغلب.
    names.sort((a, b) => {
      const ma = nameRe.exec(a);
      const mb = nameRe.exec(b);
      return Number(ma[1]) - Number(mb[1]) || Number(ma[2]) - Number(mb[2]);
    });
    let blocks = 0;
    if (names.length) {
      // \u26a0\ufe0f نسخة كاملة لكل بلوك: أحدث نسخة بس، وتنزيل متوازي (كان ورا
      // بعضه فالبصمات كانت بتوصل بعد دقايق من بداية كل تشغيل).
      const newest = new Map();
      for (const name of names) {
        const m = nameRe.exec(name);
        const b = Number(m[1]);
        const v = Number(m[2]);
        const cur = newest.get(b);
        if (!cur || v > cur.v) newest.set(b, { name, v });
      }
      const pick = [...newest.entries()].sort((a, b) => a[0] - b[0]).map(([, x]) => x.name);
      const POOL = Math.max(1, Math.min(16, Number(process.env.CORPUS_INDEX_POOL || 8) || 8));
      let cursor = 0;
      const workers = Array.from({ length: Math.max(1, Math.min(POOL, pick.length)) }, async () => {
        while (cursor < pick.length) {
          const name = pick[cursor];
          cursor += 1;
          try {
            // ٣ محاولات: بلوك بصمة ناقص معناه قطع مش موجودة في الاختيار،
            // والبحث بيسكت عنها في التشغيل كله.
            let buf = null;
            let lastErr = null;
            for (let att = 0; att < 3; att += 1) {
              try { buf = await download(ids.get(name), name); lastErr = null; break; }
              catch (err) { lastErr = err; await new Promise((r) => setTimeout(r, 300 * (att + 1))); }
            }
            if (lastErr) throw lastErr;
            absorb(buf, name);
            blocks += 1;
            try { if (onProgress) onProgress(blocks, pick.length); } catch { /* التقدّم مش قاتل */ }
          } catch (err) {
            const mm = nameRe.exec(name);
            if (mm) failedBlocks.add(Number(mm[1]));
            log(`⚠️ بصمات: ${name} مش مقروء — ${String(err?.message || err).slice(0, 100)}`);
          }
        }
      });
      await Promise.all(workers);
    } else {
      // احتياطي: من غير قايمة، بنجرّب البلوكات بالترتيب وكل نسخ البلوك،
      // وبنسمح بفجوات في أرقام البلوكات.
      let misses = 0;
      for (let b = 0; misses < 5; b += 1) {
        let found = 0;
        for (let v = 0; v < 200; v += 1) {
          try {
            absorb(await download(assetName(b, v), assetName(b, v)), assetName(b, v));
            found += 1;
          } catch {
            break;
          }
        }
        if (found) {
          blocks += 1;
          misses = 0;
        } else {
          misses += 1;
        }
      }
    }
    loadedFromRelease = listOk;
    if (failedBlocks.size) log(`⚠️ بصمات: ${failedBlocks.size} بلوك ما اتحمّلش بعد ٣ محاولات — الاختيار ناقص في التشغيل ده، والتشغيل الجاي بيعيد المحاولة`);
    return { blocks, pieces: byPiece.size, missing: failedBlocks.size };
  }

  const missingBlocks = () => failedBlocks.size;
  const get = (n) => byPiece.get(Number(n)) || null;
  const has = (n) => byPiece.has(Number(n));
  const size = () => byPiece.size;

  function set(n, value) {
    // بنخزّن البصمة Buffer مش نص: النص base64 بيكبّرها تلت وبياخد ضعف الذاكرة.
    const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'base64');
    byPiece.set(Number(n), buf);
    dirty.add(Math.floor(Number(n) / FP_BLOCK));
  }

  /** بيرفع البلوكات اللي اتغيّرت. بيرجّع عددها. */
  async function save() {
    // ⚠️ حاجز مستقل: ممنوع نكتب فهرس جزئي فوق فهرس كامل على الريلز. لو
    // التحميل ما اتحصلش، اللي في الذاكرة هو قطع التشغيل الحالي بس، والحفظ
    // بيستبدل ملفات البلوكات على الريلز — يعني الفهرس الكامل يتمسح.
    if (!loadedFromRelease) {
      log(`⚠️ البصمات: الحفظ اتلغى — الفهرس ما اتحمّلش من الريلز، والكتابة فوقه بتمسحه`);
      return 0;
    }
    if (!upload || !dirty.size) return 0;
    let n = 0;
    for (const block of [...dirty].sort((a, b) => a - b)) {
      if (failedBlocks.has(block)) {
        log(`⚠️ بصمات: بلوك ${block} ما اتحملش — مش هيتحفظ فوق نسخة الريلز`);
        continue;
      }
      const obj = {};
      for (const [piece, buf] of byPiece) if (Math.floor(piece / FP_BLOCK) === block) obj[piece] = buf.toString('base64');
      const gz = gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'));
      const version = (versionOf.get(block) ?? -1) + 1;
      try {
        await upload(assetName(block, version), gz);
        versionOf.set(block, version);
        dirty.delete(block);
        if (block > maxBlock) maxBlock = block;
        n += 1;
      } catch (err) {
        log(`⚠️ بصمات: رفع بلوك ${block} فشل — ${String(err?.message || err).slice(0, 100)}`);
      }
    }
    return n;
  }

  return { loadAll, get, has, set, save, size, missingBlocks, _byPiece: byPiece, _dirty: dirty };
}
