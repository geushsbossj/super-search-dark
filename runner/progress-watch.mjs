// ── تقدّم حقيقي في اللوج، من البايتات اللي على الديسك ──
// حارس التعليق جوه البوت بيعتبر أي صمت أطول من 20 دقيقة (كان 6) تعليق،
// وبيخرج ويشغّل تشغيل جديد. تنزيل ملف 4 جيجا من السيرفر المحلي وفكّه كانوا
// بياخدوا أكتر من 6 دقايق من غير أي سطر، فالحارس كان بيقتل تشغيل سليم
// ويعيد من الأول. الحل: بنقرا الحجم الحقيقي على الديسك ونطبع كل ما يزيد
// ميجا. مفيش مؤقت بيقول "شغال" من غير دليل: لو الرقم ما اتحركش بنطبع
// "⏸ واقف"، والحارس مش بيحسب السطر ده تقدّم (زي النبضة) فبيموت زي المفروض.
import { statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export function sizeOfFile(p) {
  try { return p ? statSync(p).size : 0; } catch { return 0; }
}

export function sumDirBytes(dir) {
  if (!dir) return 0;
  let total = 0;
  try {
    for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
      if (typeof e.isFile === 'function' && !e.isFile()) continue;
      try { total += statSync(join(e.parentPath || dir, e.name)).size; } catch { /* مش قاتل */ }
    }
  } catch { /* الدير مش موجود */ }
  return total;
}

/**
 * بيراقب بايتات حقيقية على الديسك ويطبعها.
 * @param {(s:string)=>void} log
 * @param {string} label
 * @param {Array<()=>number>} getters أكتر من مصدر (ملفنا + كاش السيرفر مثلًا)
 */
export function watchBytes(log, label, getters, { every = 20, verb = '⬇️', unit = 'ميجا', minStep = 1048576 } = {}) {
  let last = -1;
  let stuck = 0;
  const tick = () => {
    let cur = 0;
    for (const g of getters) {
      try { cur = Math.max(cur, Number(g()) || 0); } catch { /* مش قاتل */ }
    }
    if (cur > last + minStep) {
      last = cur;
      stuck = 0;
      log(`  ${verb} ${label} — ${(cur / 1e6).toFixed(0)} ${unit}`);
      return;
    }
    stuck += 1;
    if (stuck % 3 === 0) log(`  ⏸ ${label} — واقف عند ${(Math.max(cur, last, 0) / 1e6).toFixed(0)} ${unit}`);
  };
  const t = setInterval(tick, Math.max(1, Number(every) || 20) * 1000);
  if (t.unref) t.unref();
  return () => clearInterval(t);
}
