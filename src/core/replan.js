// ═══════════════════════════════════════════════════════════════════════
//  إعادة التخطيط: ملفات اتخطّت زمان لأن نوعها ما كانش مدعوم.
//
//  لما بنضيف أنواع جديدة للاستخراج (زي الأرشيفات)، الملفات القديمة بتفضل
//  "متخطية" للأبد لأن مفيش حاجة بتعيد السؤال. الدالة دي بتعيد السؤال:
//  بتاخد صفوف متخطية وترجّع اللي بقى ينفع يتستخرج دلوقتي.
//
//  شرط مهم: بنعيد التخطيط بس للملفات اللي اتخطّت بسبب النوع. اللي اتخطّى
//  لأن مفيش نص جواه ما بيرجعش، وإلا كان هيفضل يعيد المحاولة على الفاضي.
// ═══════════════════════════════════════════════════════════════════════

import { planExtraction } from './extract.js';

export const UNSUPPORTED_REASON_PREFIX = 'نوع مش مدعوم';

/** هل سبب التخطي هو النوع (مش غياب النص أو خطأ حقيقي)؟ */
export function wasSkippedForType(error) {
  return String(error || '').startsWith(UNSUPPORTED_REASON_PREFIX);
}

/**
 * @param {{uid:string, ext?:string, mime_type?:string, size?:number, extract_error?:string}[]} rows
 * @param {number} [maxBytes]
 * @returns {{uids:string[], bytes:number}} الملفات اللي بقت قابلة للاستخراج
 */
export function replanUnsupported(rows = [], maxBytes = Infinity) {
  const uids = [];
  let bytes = 0;
  for (const r of rows) {
    if (!wasSkippedForType(r.extract_error)) continue;
    if (planExtraction(r, maxBytes).status !== 'queued') continue;
    uids.push(r.uid);
    bytes += Number(r.size || 0);
  }
  return { uids, bytes };
}
