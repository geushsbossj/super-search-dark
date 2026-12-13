// دفع الحالة على فرع state: سبب واحد للفشل كان مستخبي في اللوج.
//
// اللوج كان بيطبع أول سطر من stderr، وأول سطر في git push دايمًا
// `To https://github.com/...` — يعني السبب الحقيقي (رفض، قفل، شبكة) كان
// بيتقص دايمًا، والرسالة اللي وصلت كانت "دفع الحالة فشل (1): To https://…"
// اللي مش بتقول حاجة. وكمان الدفع كان بيتنادى من مكانين (نبضة الحياة والحفظ)
// في نفس الوقت على نفس المستودع، وده بيعمل تعارض على القفل المحلي.
//
// الملف ده بيعالج الاتنين: نص سبب مقروء، وطابور دفع واحد في المرة.

// أسطر stderr اللي بتقول السبب فعلًا، من غير العنوان والإشعارات.
export function pushErrorText(buf, maxLen = 300) {
  const lines = String(buf || '')
    .split('\n')
    .map((l) => l.replace(/^remote:\s*/i, '').trim())
    .filter((l) => l
      && !/^To\s+(https?|git@)/i.test(l)
      && !/^Everything up-to-date/i.test(l)
      && !/^Enumerating objects|^Counting objects|^Compressing objects|^Writing objects|^Total \d+/i.test(l));
  const text = lines.slice(0, 3).join(' | ').slice(0, maxLen);
  return text || 'من غير سبب مكتوب';
}

// طابور: دفع واحد بس في المرة. النداء التاني بيرجع نفس الوعد بدل ما يفتح
// دفع تاني على نفس المستودع (وده اللي كان بيكسر القفل ويطلع فشل).
export function makePushQueue(pushOnce) {
  let inFlight = null;
  let queued = 0;
  return {
    run(branch) {
      if (inFlight) { queued += 1; return inFlight; }
      inFlight = Promise.resolve()
        .then(() => pushOnce(branch))
        .finally(() => { inFlight = null; });
      return inFlight;
    },
    busy: () => Boolean(inFlight),
    skipped: () => queued,
  };
}
