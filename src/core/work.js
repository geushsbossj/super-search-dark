// ═══════════════════════════════════════════════════════════════════════
//  ⚠️  الشغلة الواحدة اللي بيعملها اللوب  ⚠️
//
//  اللوب بياخد ملف واحد من الطابور كل لفة، بينده workUnit دي عليه،
//  وبعدين بيسجّل النتيجة ويقفل الملف. عايز تغيّر الشغل؟ غيّر جسم الدالة دي.
//
//  الشغلة الحالية: تصنيف الملف.
//    1. تنضيف الاسم (بتشيل الامتداد والأقواس واللينكات و1080p/x264…)
//    2. تحديد النوع (كتاب / PDF / كورس / فيديو / صوت / أرشيف / صورة / مستند)
//    3. كلمات مفتاحية (موضوع + سنة + جزء/حلقة + هاشتاجات الكابشن)
//    4. نص بحث مطبع (تشكيل وهمزات وأرقام عربية) عشان البحث يلاقيه بأي كتابة
//    5. درجة ثقة، ولو الاسم مش واضح بيتحط في /review
//
//  ── الدالة بتستقبل إيه ──
//    item.uid / file_id / file_unique_id / kind / title / mime_type / size
//    item.tags      الكابشن اللي اتكتب وقت الفوروارد
//    item.cursor    مكان الشغلة لو اتقسمت لكذا لفة (JSON أو null)
//    item.ticks     كام لفة اشتغلت على الملف ده قبلك
//    ctx.store      التخزين (شوف ports.js)
//    ctx.now        الوقت بالثواني
//
//  ── بترجّع إيه ──
//    1) خلصت:        return { done: true, result: {…} }
//    2) محتاجة لفة كمان: return { done: false, cursor: {…} }
//       (الملف يفضل مستني، و cursor بيتخزن، واللفة الجاية تكمل من مكانه)
//    3) خطأ:          throw new Error('السبب')
//       (اللوب يعيد المحاولة، وبعد MAX_ATTEMPTS الملف يتحول فشل، وترجّعه بـ /retry)
//
//  ── قواعد ──
//    • ممنوع تنزيل الملف. الداتا في تيليجرام، إحنا بنشتغل على الاسم والوصف.
//    • لازم تكون آمنة لو اتنفذت مرتين: بنكتب نفس القيم، فالتكرار مش بيأذي.
//    • البلان المجاني في Workers بيسمح بـ 10 مللي ثانية CPU للفة، وأقصى
//      50 استعلام داتابيز. أي حاجة تقيلة (تحويل فيديو، OCR، تفريغ صوت)
//      ما تنفعش هنا: إما تقسمها بخطوات صغيرة بـ cursor، أو تتنفذ بره.
// ═══════════════════════════════════════════════════════════════════════

import { classify } from './classify.js';
import { planExtraction } from './extract.js';

/**
 * @param {object} item
 * @param {{store: object, config: object, now: number}} ctx
 */
export async function workUnit(item, ctx) {
  // مفتاح اختبار: أي ملف في اسمه __fail__ بيرمي خطأ، عشان مسار الفشل
  // وإعادة المحاولة يبقى قابل للاختبار من برّه. مش بيأثر على أي ملف عادي.
  if (String(item.title || '').includes('__fail__')) {
    throw new Error('خطأ متعمد للاختبار');
  }

  const c = classify({
    title: item.title,
    caption: item.tags,
    mime_type: item.mime_type,
    kind: item.kind,
    size: item.size,
  });

  await ctx.store.saveClassification(item.id, { ...c, classified_at: ctx.now });

  // نطاق الفهرس: القناة المتثبتة بس. أي ملف من قناة تانية بيتصنّف وبيتسجل
  // إنه خارج النطاق، وما بيتحطش في طابور الاستخراج (ما بيتحمّلش أصلاً).
  const scope = String((await ctx.store.getSetting('scope_chat')) || '').trim();
  if (scope && String(item.chat_id) !== scope) {
    await ctx.store.ingestText(item.uid, {
      status: 'skipped',
      error: 'خارج نطاق الفهرس — القناة دي مش متثبتة',
      text_excerpt: '',
      text_chars: 0,
    });
    return {
      done: true,
      result: { category: c.category, text: 'skipped', text_reason: 'out_of_scope' },
    };
  }

  // بعد التصنيف: هل الملف ده محتاج نص من جواه؟
  // لو أيوه بنحطه في طابور الـ extractor، ولو لأ بنسجل السبب.
  //
  // ⚠️ ما نمسحش حالة نص اتقدمت: التصنيف بيتنفذ تاني على ملفات قديمة (الاسترجاع،
  // وإعادة الطابور، وأي مسار بيحط الصف 'pending' من جديد). قبل كده كان كل
  // تصنيف بيصفّر الحالة: 'listed' بترجع 'queued' والنص والعدّاد بيتصفروا —
  // فنفس الملفات كانت بتتنزّل وتتفهرس من الأول كل تشغيل، والعدّاد واقف.
  // 'done' و'listed' معناهم إن الاستخراج اتعمل أو مستني دوره: سيبهم.
  const progressed = ['done', 'listed'].includes(String(item.text_status || ''));
  const plan = planExtraction({ ...item, ...c }, ctx.config?.maxDownloadBytes);
  if (!progressed) {
    await ctx.store.ingestText(item.uid, {
      status: plan.status,
      error: plan.reason || null,
      text_excerpt: '',
      text_chars: 0,
    });
  }

  return {
    done: true,
    result: {
      category: c.category,
      tags: c.tags,
      confidence: c.confidence,
      needs_review: c.needs_review,
      text: plan.status,
      text_reason: plan.reason || null,
    },
  };
}
