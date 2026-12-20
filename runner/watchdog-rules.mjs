// قواعد الحارس: إمتى نقول "البوت أطرش" ونقوّمه.
//
// الحالة اللي ضيّعت ٤٥ ساعة (١٨-١٩ ديسمبر): النبضة جديدة، والتشغيل قايم،
// ومفيش رسالة داخلة، والحارس بيقول "حي" ويخرج.
//
// وملف poll.json بيوقف يتكتب لما لوب السحب نفسه يموت أو التشغيل يعلّق،
// فسكوته دليل تاني — بس بشرط إن التشغيل نفسه عدّى وقت الإقلاع (تحميل
// الفهرس بياخد ١٠-١٥ دقيقة، ومش عايزين نقفل تشغيل سليم وهو بيحمّل).

export const POLL_STALE_SEC = 900;   // poll.json ما اتكتبش ١٥ دقيقة
export const RUN_GRACE_SEC = 1200;   // التشغيل عمره أقل من ٢٠ دقيقة = لسه بيقلع
export const SILENT_SEC = 1200;      // مفيش تحديث داخل ٢٠ دقيقة

/**
 * @param {{pollPresent?:boolean,pollAgeSec?:number,pollState?:string,pollSilentSec?:number,pending?:number|null,runAgeSec?:number}} p
 * @returns {{deaf:boolean,why:string}}
 */
export function deafVerdict({
  pollPresent = false,
  pollAgeSec = Infinity,
  pollState = '',
  pollSilentSec = 0,
  pending = null,
  runAgeSec = Infinity,
} = {}) {
  // لسه بيقلع: مفيش حكم.
  if (Number(runAgeSec) < RUN_GRACE_SEC) {
    return { deaf: false, why: `التشغيل عمره ${Math.round(Number(runAgeSec) / 60)} دقيقة — لسه في الإقلاع` };
  }
  if (pending === null || pending === undefined) {
    return { deaf: false, why: 'عدد التحديثات المستنية مش مقروء' };
  }
  if (Number(pending) <= 0) {
    return { deaf: false, why: 'مفيش تحديثات مستنية' };
  }
  // (١) البوت نفسه قال إنه أطرش.
  if (pollPresent && pollState === 'deaf' && Number(pollSilentSec) > SILENT_SEC) {
    return { deaf: true, why: `البوت سجّل إنه مش بيسحب من ${Math.round(Number(pollSilentSec) / 60)} دقيقة` };
  }
  // (٢) poll.json وقف يتكتب خالص وفيه تحديثات مستنية: اللوب مات أو التشغيل علّق.
  if (!pollPresent) {
    return { deaf: true, why: 'مفيش poll.json خالص والتشغيل عدّى الإقلاع وفيه تحديثات مستنية' };
  }
  if (Number(pollAgeSec) > POLL_STALE_SEC) {
    return { deaf: true, why: `poll.json ما اتكتبش من ${Math.round(Number(pollAgeSec) / 60)} دقيقة وفيه ${pending} مستني` };
  }
  return { deaf: false, why: 'السحب بيشتغل (poll.json جديد)' };
}

/**
 * التشغيلات المكدّسة اللي لازم تتقفل: أي تشغيل بوت **شغال** أقدم من ٢٠ دقيقة
 * ومش الأحدث. الأحدث عمره ما بيتقفل — ممكن يكون هو اللي شغال فعلاً.
 *
 * ⚠️ التشغيل المستنّي (queued) مش بيتقفل أبدًا. القاعدة الأولانية كانت بتقفل
 * أي حاجة قديمة، وفي ٢٠ ديسمبر قفلت تشغيل مستنّي كان شايل الإصلاح: البوت
 * بيقعد ساعات، وأي dispatch بيستنى في الطابور بيعدّي عليه ٢٠ دقيقة قبل ما
 * يبدأ، فكان بيتقفل وهو لسه ما عملش حاجة. المستنّي مش ماسك الـconcurrency،
 * فقفله مش بيحل حاجة — بس بيضيّع الشغل.
 * @param {{id:number|string,created_at:string,status?:string}[]} runs
 */
export function stackedCancels(runs = [], nowMs = Date.now(), { minAgeMin = 20 } = {}) {
  const bots = (runs || []).filter(Boolean);
  if (bots.length < 2) return [];
  const newest = bots.reduce((a, b) => (Date.parse(a.created_at) > Date.parse(b.created_at) ? a : b));
  const out = [];
  for (const r of bots) {
    if (String(r.id) === String(newest.id)) continue;
    // من غير status بنفترض شغال (سلوك النسخة القديمة)، و'queued' مش بيتقفل.
    if (String(r.status || 'in_progress') !== 'in_progress') continue;
    const ageMin = Math.round((nowMs - Date.parse(r.created_at)) / 60000);
    if (!Number.isFinite(ageMin) || ageMin <= minAgeMin) continue;
    out.push({ id: r.id, ageMin });
  }
  return out;
}

/**
 * تشغيل عدّى الميزانية اللي أخدها: هو الحالة الوحيدة اللي الحارس بيقفل فيها
 * تشغيل سليم على الورق. الشروط: التشغيل ده هو اللي البوت سجّله، ولسه شغال،
 * وفيه ميزانية مسجّلة، والوقت اللي عدّى من بداية اللوب أكتر من الميزانية
 * + المرجح. من غير ميزانية مسجّلة = مفيش قتل بالعمر خالص.
 * @param {{nowMs?:number, startedMs?:number, budgetSec?:number, status?:string, marginSec?:number}} input
 * @returns {{kill:boolean, why:string, ageSec?:number, budgetSec?:number}}
 */
export function overrunVerdict({
  nowMs = Date.now(),
  startedMs = 0,
  budgetSec = 0,
  status = '',
  marginSec = 600,
} = {}) {
  if (String(status) !== 'in_progress') return { kill: false, why: 'التشغيل مش شغال' };
  if (!(Number(budgetSec) > 0)) return { kill: false, why: 'مفيش ميزانية مسجّلة' };
  if (!(Number(startedMs) > 0)) return { kill: false, why: 'مفيش وقت بداية مسجّل' };
  const ageSec = Math.round((Number(nowMs) - Number(startedMs)) / 1000);
  const limit = Number(budgetSec) + Number(marginSec);
  if (ageSec <= limit) {
    return { kill: false, why: `جوه الميزانية (${Math.round(ageSec / 60)} من ${Math.round(limit / 60)} دقيقة)`, ageSec, budgetSec: Number(budgetSec) };
  }
  return {
    kill: true,
    why: `عدّى ميزانيته: عمره ${Math.round(ageSec / 60)} دقيقة والميزانية ${Math.round(Number(budgetSec) / 60)} + ${Math.round(Number(marginSec) / 60)} دقيقة`,
    ageSec,
    budgetSec: Number(budgetSec),
  };
}
