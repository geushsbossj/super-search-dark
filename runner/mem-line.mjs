// سطر الذاكرة في النبضة: الأرقام اللي بتقول إذا كان الموت الصامت سببه الذاكرة.
// الموت الصامت بعد ملف كبير كان بيبان من غير أي سطر؛ من غير رقم ذاكرة في
// اللوج مفيش طريقة نعرف إذا كانت العملية بتاكل لحد ما تموت ولا لأ.
export function memLine(usage = process.memoryUsage(), machine = null) {
  const mb = (n) => Math.round(Number(n || 0) / 1048576);
  const base = `ذاكرة ${mb(usage.rss)} ميجا · هيم ${mb(usage.heapUsed)}/${mb(usage.heapTotal)}`;
  if (!machine) return base;
  // رام الجهاز كله: ده اللي بيقول إذا كانت العملية اتقتلت من نظام التشغيل
  // (نفاد ذاكرة الماكينة) ولا لأ. الذاكرة اللي بره الهيم مش محسوبة في سقف V8.
  return `${base} · رام ${mb(machine.free)}/${mb(machine.total)} فاضي`;
}
