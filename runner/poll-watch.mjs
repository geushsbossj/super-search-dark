// ═══════════════════════════════════════════════════════════════════════
//  البوت حيّ بس مش بيسمع — القرار لوحده هنا.
//
//  اللي حصل فعلًا (١٨-١٩ ديسمبر): النبضة كانت جديدة كل دقيقتين، والتشغيل
//  قايم، والحارس بيقول «البوت حي» كل دورة، وفي نفس الوقت ولا رسالة ولا ملف
//  وصلوا من تيليجرام ٤٥ ساعة. الحارس كان بيسجّل «حي بس مش بيسحب» ويخرج،
//  لأن إرسال تشغيل تاني مع تشغيل قايم = ساحبين على نفس التوكن.
//
//  الفرق اللي الملف ده بيحسمه: «ساكت» غير «أطرش».
//  - ساكت: مفيش تحديثات مستنية على تيليجرام — طبيعي، مفيش حاجة تتعمل.
//  - أطرش: فيه تحديثات مستنية (pending > 0) ومفيش ولا واحد وصل —
//    السحب نفسه بايظ، ولازم يتصلّح مش يتفسّر.
//  - ميّت: لوب السحب نفسه مالفش من وقت طويل.
//  - مش معروف: الرقم مش مقروء — بنعمل ولا حاجة بدل التخمين.
// ═══════════════════════════════════════════════════════════════════════

/** قد إيه من غير أي تحديث يعتبر «أطرش» (ثانية). */
export const DEFAULT_SILENT_SEC = 900;
/** لوب السحب بيلف كل ثانية تقريبًا؛ لو مالفش من ٣ دقايق يبقى اللوب نفسه واقف. */
export const DEFAULT_CYCLE_SEC = 180;

/**
 * @param {{nowSec:number,lastCycleSec?:number,lastUpdateSec?:number,pending?:number|null,silentSec?:number,cycleSec?:number}} input
 * @returns {{state:'ok'|'quiet'|'deaf'|'dead'|'unknown',why:string}}
 */
export function pollVerdict({
  nowSec,
  lastCycleSec = 0,
  lastUpdateSec = 0,
  pending = null,
  busy = 0,
  silentSec = DEFAULT_SILENT_SEC,
  cycleSec = DEFAULT_CYCLE_SEC,
} = {}) {
  const now = Number(nowSec) || 0;
  const cycle = Number(lastCycleSec) || 0;
  if (!cycle) return { state: 'unknown', why: 'مفيش دورة سحب مسجلة' };

  const cycleAge = now - cycle;
  if (cycleAge > Number(cycleSec)) {
    return { state: 'dead', why: `لوب السحب مالفش من ${cycleAge} ثانية` };
  }
  if (pending === null || pending === undefined) {
    return { state: 'unknown', why: 'عدد التحديثات المستنية مش مقروء' };
  }
  if (Number(pending) <= 0) return { state: 'quiet', why: 'مفيش تحديثات مستنية على تيليجرام' };

  const last = Number(lastUpdateSec) || 0;
  const silent = last ? now - last : Infinity;
  // السيرفر المحلي وهو بيوصّل ملف كبير بيخلي getUpdates يعدّي وقته، فالنبض
  // بيبان «أطرش» وهو شغال. شغل استخراج شغال = مش أطرش.
  if (Number(busy) > 0) {
    return { state: 'quiet', why: `شغل استخراج شغال (${busy}) والسحب مش مواكب` };
  }
  if (silent >= Number(silentSec)) {
    const human = Number.isFinite(silent) ? `${Math.round(silent / 60)} دقيقة` : 'بداية التشغيل';
    return { state: 'deaf', why: `${pending} تحديث مستني ومفيش تحديث اتسحب من ${human}` };
  }
  return { state: 'ok', why: '' };
}
