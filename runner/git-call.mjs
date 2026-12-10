// نداء git بسقف وقت.
//
// ⚠️ من غير سقف، git push بيتعلّق (شبكة بطيئة أو GitHub بيحدّ الطلبات)
// وبيجمّد البوت كله: مفيش لوج، مفيش حفظ، وحارس التعليق نفسه ما بيقدرش
// يشتغل لأن الحلقة متقفلة في نداء متزامن. ده كان سبب صمت 25 و41 دقيقة
// (آخر سطر قبل الصمت كان حفظ حالة، واللي بعده ما وصلش أبدًا).
import { execFileSync } from 'node:child_process';

export const GIT_TIMEOUT_MS = Number(process.env.GIT_TIMEOUT_MS || 120000);
export const GIT_PUSH_TIMEOUT_MS = Number(process.env.GIT_PUSH_TIMEOUT_MS || 180000);

/** الدفع والسحب ليهم سقف أوسع من الأوامر المحلية. */
export function gitTimeoutFor(args) {
  const sub = String(args?.[0] || '');
  return sub === 'push' || sub === 'fetch' || sub === 'pull' ? GIT_PUSH_TIMEOUT_MS : GIT_TIMEOUT_MS;
}

export function gitCall(args, cwd, exec = execFileSync) {
  return exec('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: gitTimeoutFor(args),
  });
}
