// ── اللي ضاع من الفهرس: أنهي قطع، وأنهي كتب كانت جواها ──
//
// المشكلة: المانيڤست بيقول القطعة رقم كذا اسمها كذا وحجمها كذا، لكن مفيش
// مكان فيه «القطعة دي فيها أنهي كتب». فلو القطعة ما اترفعتش، نصها ضاع ومكانه
// مجهول — والكتب اللي جواها بتفضل «مفهرسة» في العدّاد ومش موجودة في البحث.
//
// الحل هنا: فهرس الكلمات (كلمة → أرقام القطع) بيتحسب وقت بناء القطعة، فبيبقى
// شاهد على المحتوى حتى لو القطعة نفسها ضاعت. لكل ملف بناخد كلماته، وبنسأل
// فهرس الكلمات عن القطع اللي فيها كل كلمة. الكتب اللي كلماتها كلها بتشاور على
// قطع ناقصة هي الكتب اللي ضاعت.
//
// ⚠️ ده استنتاج مش دليل قاطع: الكلمة الشائعة بتشاور على قطع كتير، فبنستخدم
// الكلمات النادرة بس، وبنطلب إجماع (أغلبية واضحة) قبل ما نعتبر الملف ضايع.
import { indexable } from '../src/core/fingerprint.mjs';

export const SEG_NAME = (n) => `seg-${String(n).padStart(4, '0')}.enc`;
const WI_NAME_RE = /^wi[a-z0-9]+-(\d+)-(\d+)\.json\.gz$/i;

/** كلمات نص واحد من غير تكرار (زي فهرس الكلمات بالظبط). */
export function wordsOf(text = '') {
  const out = new Set();
  for (const tok of String(text || '').split(/[^\p{L}\p{N}_]+/u)) {
    if (tok && indexable(tok)) out.add(tok);
  }
  return out;
}

/**
 * بيحدد القطع الناقصة والكتب اللي كانت فيها.
 * @param {object} a
 * @param {Array<{n:number,asset?:string,items?:number,bytes?:number}>} a.manifest
 * @param {Set<string>|Array<string>} a.assetNames  أسماء الأصول الموجودة فعلًا على الريلز
 * @param {{piecesFor:Function}} a.wiStore
 * @param {Array<{uid:string,text_excerpt?:string,text_chars?:number,lines?:number}>} a.items
 * @param {number} [a.maxWordShare]  الكلمة تعتبر «نادرة» لو بتشاور على ≤ النسبة دي من القطع
 * @param {number} [a.minVoteShare]  أقل نسبة أصوات عشان الملف يتعلّم ضايع
 */
export function planMissingPieces({
  manifest = [],
  assetNames = [],
  wiStore = null,
  items = [],
  maxWordShare = 0.05,
  minVoteShare = 0.5,
} = {}) {
  const have = new Set([...(assetNames || [])].map((x) => String(typeof x === 'string' ? x : x?.name || '')));
  const missing = [];
  for (const m of manifest || []) {
    // في المانيڤست `asset` بيبقى رقم الأصل (id) مش اسمه، والاسم اللي اترفع
    // بيه دايمًا seg-<n>.enc. المقارنة بالـ id مع الأسماء بتعتبر كل القطع
    // ناقصة (حصل فعلًا في أول تشخيص: 3584 قطعة «ناقصة»).
    const name = SEG_NAME(Number(m?.n));
    if (have.has(name) || have.has(String(m?.asset || ''))) continue;
    missing.push({ n: Number(m.n), name, items: Number(m.items) || 0, bytes: Number(m.bytes) || 0 });
  }
  const missingSet = new Set(missing.map((m) => m.n));
  if (!missingSet.size || !wiStore) return { missing, wiMissing: [], affected: [], undecided: 0, words: 0 };

  // «نادرة» نسبة من عدد القطع، مش رقم ثابت: ٤ قطع في اختبار، و٣٠٠٠ في
  // الإنتاج. الكلمة اللي بتشاور على ٥٪ من الفهرس أو أقل بتقول مكان الكتاب.
  const totalPieces = Math.max(1, (manifest || []).length);
  const maxPiecesPerWord = Math.max(2, Math.ceil(totalPieces * Math.max(0.001, Number(maxWordShare) || 0.05)));

  const affected = [];
  let undecided = 0;
  let words = 0;
  for (const it of items || []) {
    const toks = wordsOf(it?.text_excerpt || '');
    if (!toks.size) continue;
    const votes = new Map(); // رقم القطعة → عدد الكلمات اللي بتشاور عليها
    let used = 0;
    for (const t of toks) {
      let list = null;
      try { list = wiStore.piecesFor(t); } catch { list = null; }
      if (!list || !list.size || list.size > maxPiecesPerWord) continue;
      used += 1;
      for (const n of list) votes.set(Number(n), (votes.get(Number(n)) || 0) + 1);
    }
    words += used;
    if (!used) { undecided += 1; continue; }
    // أقوى قطعة: أعلى أصوات، ولو تعادل بناخد اللي فيها أكبر نسبة
    let bestN = null;
    let bestV = 0;
    for (const [n, v] of votes) if (v > bestV) { bestV = v; bestN = n; }
    const share = bestV / used;
    if (bestN === null || share < minVoteShare) { undecided += 1; continue; }
    if (!missingSet.has(bestN)) continue; // نصه في قطعة موجودة — سليم
    affected.push({
      uid: String(it.uid),
      piece: bestN,
      share: Number(share.toFixed(2)),
      votes: bestV,
      words: used,
      lines: Number(it.lines) || 0,
      chars: Number(it.text_chars) || 0,
    });
  }
  affected.sort((a, b) => a.piece - b.piece || b.share - a.share);
  return { missing, wiMissing: [], affected, undecided, words };
}

/** فهارس الكلمات اللي ناقصة (بلوك كامل مالوش ملف على الريلز). */
export function missingWordIndexFiles({ expected = [], assetNames = [] } = {}) {
  const have = new Set([...(assetNames || [])].map((x) => String(typeof x === 'string' ? x : x?.name || '')));
  return (expected || []).filter((name) => WI_NAME_RE.test(String(name)) && !have.has(String(name)));
}
