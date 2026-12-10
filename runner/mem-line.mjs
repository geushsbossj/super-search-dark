// سطر الذاكرة في النبضة: الأرقام اللي بتقول إذا كان الموت الصامت سببه الذاكرة.
// الموت الصامت بعد ملف كبير كان بيبان من غير أي سطر؛ من غير رقم ذاكرة في
// اللوج مفيش طريقة نعرف إذا كانت العملية بتاكل لحد ما تموت ولا لأ.
export function memLine(usage = process.memoryUsage()) {
  const mb = (n) => Math.round(Number(n || 0) / 1048576);
  return `ذاكرة ${mb(usage.rss)} ميجا · هيم ${mb(usage.heapUsed)}/${mb(usage.heapTotal)}`;
}
