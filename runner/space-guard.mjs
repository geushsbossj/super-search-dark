// حجز مساحة قبل التنزيل.
//
// ⚠️ كل شغلانة كانت بتشوف نفس الرقم (الفاضي) وتقرر لوحدها إن فيه مكان.
// 20 ملف بينزلوا في نفس الوقت = كلهم عدّوا الفحص، والديسك بيخلص: الرانر
// كان فيه 115.9 جيجا فاضي الساعة 2:47، وبقى 2.5 جيجا الساعة 3:20، والتشغيل
// مات في نص سطر من غير أي خطأ. الحل: حجز واحد مشترك — اللي بياخد مساحة
// بيسجّلها، والباقي بيستنى لحد ما تتيسّر.
// 25 جيجا أرضية مش 12: وصلنا 1.1 جيجا فاضي والملفات الكبيرة محتاجة 9-12 جيجا
// هامش، فالأرضية المنخفضة كانت بتسمح بالتنزيل وخلاص الديسك.
export const SPACE_FLOOR_BYTES = Number(process.env.SPACE_FLOOR_BYTES || 25 * 1024 * 1024 * 1024);

/**
 * @param {{freeBytes:()=>number, floorBytes?:number, maxWaitMs?:number, sleep?:(ms:number)=>Promise<void>, now?:()=>number}} p
 */
export function createSpaceGuard({ freeBytes, floorBytes = SPACE_FLOOR_BYTES, maxWaitMs = 300000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  let reserved = 0;
  return {
    /** بيحجز لو فيه مكان (بعد خصم المحجوز). بيرجّع false لو استنّى ومفيش. */
    async reserve(needBytes) {
      const need = Math.max(0, Number(needBytes) || 0);
      const start = now();
      for (;;) {
        const free = Number(freeBytes());
        if (!Number.isFinite(free)) { reserved += need; return true; } // مش عارفين: ما نمنعش شغل
        if (free - reserved - need >= floorBytes) { reserved += need; return true; }
        if (now() - start >= maxWaitMs) return false;
        await sleep(2000);
      }
    },
    release(needBytes) {
      reserved = Math.max(0, reserved - Math.max(0, Number(needBytes) || 0));
    },
    get reserved() { return reserved; },
  };
}
