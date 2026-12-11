// تخزين بصمات القطع: ملفات صغيرة على الريلز، كل ملف بيغطي بلوك من ١٠٠ قطعة.
//
// ليه بلوكات مش ملف واحد؟ لأن كل قطعة جديدة بتضيف ٣٢ كيلوبايت، ولو الملف
// واحد كان كل حفظ بيرفع ٥٢ ميجا. كده بنرفع بلوك واحد بس (٣.٢ ميجا) كل ما
// تتحفظ قطعة جديدة، والتحميل في أول التشغيل ١٧ ملف صغير بدل ٩٦ جيجا.
import { gzipSync, gunzipSync } from 'node:zlib';

export const FP_BLOCK = Number(process.env.CORPUS_FP_BLOCK || 100);

const assetName = (block) => `fp-${String(block).padStart(4, '0')}.json.gz`;

export function createFingerprintStore({ download = null, upload = null, log = () => {} } = {}) {
  /** @type {Map<number, string>} رقم القطعة → بصمة base64 */
  const byPiece = new Map();
  const dirty = new Set();
  let maxBlock = -1;

  async function loadAll() {
    if (!download) return { blocks: 0, pieces: 0 };
    let blocks = 0;
    for (let b = 0; ; b += 1) {
      let buf;
      try {
        buf = await download(assetName(b), assetName(b));
      } catch (err) {
        if (b === 0 && err && !err.notFound) log(`⚠️ بصمات: أول بلوك فشل تحميله — ${String(err?.message || err).slice(0, 100)}`);
        break;
      }
      try {
        const obj = JSON.parse(gunzipSync(buf).toString('utf8'));
        for (const [n, b64] of Object.entries(obj || {})) byPiece.set(Number(n), String(b64));
        blocks += 1;
        maxBlock = b;
      } catch (err) {
        log(`⚠️ بصمات: بلوك ${b} مش مقروء — ${String(err?.message || err).slice(0, 100)}`);
        break;
      }
    }
    return { blocks, pieces: byPiece.size };
  }

  const get = (n) => byPiece.get(Number(n)) || null;
  const has = (n) => byPiece.has(Number(n));
  const size = () => byPiece.size;

  function set(n, b64) {
    byPiece.set(Number(n), String(b64));
    dirty.add(Math.floor(Number(n) / FP_BLOCK));
  }

  /** بيرفع البلوكات اللي اتغيّرت. بيرجّع عددها. */
  async function save() {
    if (!upload || !dirty.size) return 0;
    let n = 0;
    for (const block of [...dirty].sort((a, b) => a - b)) {
      const obj = {};
      for (const [piece, b64] of byPiece) if (Math.floor(piece / FP_BLOCK) === block) obj[piece] = b64;
      const gz = gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'));
      try {
        await upload(assetName(block), gz);
        dirty.delete(block);
        if (block > maxBlock) maxBlock = block;
        n += 1;
      } catch (err) {
        log(`⚠️ بصمات: رفع بلوك ${block} فشل — ${String(err?.message || err).slice(0, 100)}`);
      }
    }
    return n;
  }

  return { loadAll, get, has, set, save, size, _byPiece: byPiece, _dirty: dirty };
}
