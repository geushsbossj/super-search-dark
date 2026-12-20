// ═══════════════════════════════════════════════════════════════════════
//  ضم أجزاء الأرشيف: بنلزق الأجزاء بالترتيب في بافر واحد وبعدين نفتحه.
//  ده لللأجزاء اللي بتدخل الذاكرة (المجموع تحت الحد). المجموعات الضخمة
//  بتتسجل بسببها صراحة بدل ما نحاول ونقع.
// ═══════════════════════════════════════════════════════════════════════

/** الحد الافتراضي للمجموع اللي بيدخل الذاكرة (512 ميجا) */
export const DEFAULT_JOIN_LIMIT = 512 * 1024 * 1024;

/**
 * @param {{order:number, buffer:Buffer}[]} pieces  الأجزاء (أي ترتيب، بنرتب بالـ order)
 * @returns {Buffer}
 */
export function joinParts(pieces = []) {
  const list = [...pieces].sort((a, b) => Number(a.order) - Number(b.order));
  const total = list.reduce((n, p) => n + p.buffer.length, 0);
  const out = Buffer.allocUnsafe(total);
  let at = 0;
  for (const p of list) {
    p.buffer.copy(out, at);
    at += p.buffer.length;
  }
  return out;
}

/** هل المجموعة صالحة للضم في الذاكرة؟ بيرجّع {ok, reason} */
export function canJoin(bytes, limit = DEFAULT_JOIN_LIMIT) {
  if (!Number.isFinite(Number(bytes)) || Number(bytes) <= 0) return { ok: false, reason: 'حجم غير معروف' };
  if (Number(bytes) > limit) {
    return { ok: false, reason: `المجموعة ${(Number(bytes) / 1e9).toFixed(1)} جيجا — أكبر من حد الضم في الذاكرة` };
  }
  return { ok: true, reason: '' };
}

/**
 * هل محتاجين الملف كله في الذاكرة (Buffer) ولا المسار على الديسك كفاية؟
 *
 * ⚠️ المجموعة اللي اتضمت على الديسك ليها مسار، وساعتها مفيش أي داعي ننزّل
 * الجزء الأول تاني في الذاكرة. ده كان بيقع بخطأ Node:
 *   RangeError [ERR_FS_FILE_TOO_LARGE]: File size is greater than 2 GiB
 * على أي جزء أكبر من 2 جيجا — يعني كل المجموعات الكبيرة كانت بتفشل بعد ما
 * الضم ينجح، والغلط كان بيتحسب على تيليجرام.
 *
 * ⚠️ وسقف تيليجرام نفسه: TDLib بيرفض أي ملف أكبر من 4000 ميجا
 * (4,194,304,000 بايت، FileLoaderUtils.cpp). عشان كده الأجزاء بتتقطع تحت
 * الرقم ده — أكبر جزء عند المالك 4,194,000,000 بايت، أي 304 كيلو تحت السقف.
 * أي جزء أكبر من كده مش هيتنزّل بأي طريقة، لا بوت ولا جلسة مستخدم.
 */
export function needsMemoryBuffer({ joinedPath = null, joinedBuffer = null } = {}) {
  return !joinedPath && !joinedBuffer;
}

/** سقف مجموعة واحدة تتفك على الديسك (64 جيجا) — أكبر من كده بيقول لأ صراحة */
export const DISK_JOIN_MAX = 64 * 1024 * 1024 * 1024;
/** هامش أمان على الديسك (1 جيجا) */
export const DISK_JOIN_HEADROOM = 1024 * 1024 * 1024;

const gbStr = (n) => `${(Number(n) / 1e9).toFixed(1)} جيجا`;

/**
 * هل نضم المجموعة على الديسك؟ بيرجّع {ok, reason, needBytes}
 * needBytes = حجم المجموعة × factor + هامش (الفتح نفسه محتاج مكان للناتج).
 */
export function planDiskJoin(bytes, freeBytes, { max = DISK_JOIN_MAX, headroom = DISK_JOIN_HEADROOM, factor = 1.6 } = {}) {
  const b = Number(bytes);
  if (!Number.isFinite(b) || b <= 0) return { ok: false, reason: 'حجم غير معروف', needBytes: 0 };
  if (b > max) {
    return { ok: false, reason: `المجموعة ${gbStr(b)} — أكبر من سقف الضم على الديسك (${gbStr(max)})`, needBytes: 0 };
  }
  const need = Math.ceil(b * factor) + headroom;
  const free = Number(freeBytes);
  if (Number.isFinite(free) && free < need) {
    return { ok: false, reason: `المجموعة ${gbStr(b)} ومحتاجة ${gbStr(need)} على الديسك، والفاضي ${gbStr(free)}`, needBytes: need };
  }
  return { ok: true, reason: '', needBytes: need };
}
