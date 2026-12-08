import { toMessages, toFileText, buildBlocks } from '../src/core/render.mjs';
let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };
const full = {
  items: [
    { uid: 'a1', title: 'khalilfiqh-logs-20261207.txt', snippet: 'https://new.khalilfiqh.com/auth/sign-in:minato81536111@hotmail.com:81536111', char_start: 23, text_status: 'done' },
    { uid: 'a1', title: 'khalilfiqh-logs-20261207.txt', snippet: 'second place minato81536111@hotmail.com', char_start: 512, text_status: 'done' },
    { uid: 'b2', title: 'excelmasters-io-7-658.txt', snippet: 'excelmasters.io ahmed@example.com 01012345678', char_start: 512, text_status: 'done' },
    { uid: 'c3', title: 'big corpus.rar', snippet: null, char_start: 0, text_status: 'queued' },
  ],
  groups: [],
};
const { blocks, footer, files, pending } = buildBlocks(full, 4);
check('العنوان سطر واحد', blocks[0] === 'لقيت 4 مطابقة في 3 ملف', blocks[0]);
check('اسم الملف لوحده', blocks[1].split('\n')[0] === 'khalilfiqh-logs-20261207.txt', blocks[1]);
check('كل المواضع تحت الاسم مرة واحدة', blocks[1].split('\n').length === 3, blocks[1]);
check('السياق والموضع في سطر', blocks[1].includes('عند الحرف 23') && blocks[1].includes('عند الحرف 512'), blocks[1]);
check('مفيش كود ولا حجم', !/a1|b2|c3|بايت/.test(blocks.join('\n')), '');
check('ملف مش متفكك: تاج قصير', blocks[3] === 'big corpus.rar · لسه بيتفكّ', blocks[3]);
check('الملاحظة في الآخر', footer === '(ملف واحد لسه بيتفكّ — دوّر تاني بعد شوية)', footer);
check('عدد الملفات', files === 3, String(files));
check('عدد المعلق', pending === 1, String(pending));
const one = toMessages(full, 4);
check('رسالة واحدة', one.length === 1, String(one.length));
check('الملاحظة آخر الرسالة', one[0].trim().endsWith('دوّر تاني بعد شوية)'), one[0].slice(-40));
const many = { items: Array.from({ length: 60 }, (_, i) => ({ uid: `u${i}`, title: `file-${i}.txt`, snippet: `سياق رقم ${i} فيه كلمة مفتاحية`, char_start: i * 10, text_status: 'done' })), groups: [] };
const msgs = toMessages(many, 60);
check('كل الرسايل تحت الحد', msgs.every((m) => m.length <= 3900), msgs.map((m) => m.length).join(','));
check('مفيش ضياع', msgs.join('\n').includes('سياق رقم 59'), '');
check('العنوان مرة واحدة', msgs.filter((m) => m.includes('لقيت 60 مطابقة')).length === 1, '');
check('مفيش سطر باقي في الملف', !msgs.join('\n').includes('الباقي في الملف'), '');
const txt = toFileText(full, 4);
check('الملف بنفس الشكل', txt.startsWith('لقيت 4 مطابقة في 3 ملف\n\nkhalilfiqh'), txt.slice(0, 50));
check('الملف فيه كل المواضع', txt.includes('عند الحرف 512'), '');
check('الملف فيه الملاحظة', txt.trim().endsWith('دوّر تاني بعد شوية)'), '');
console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
if (fail) { console.log('اللي فشل:'); bad.forEach((n) => console.log('  - ' + n)); process.exit(1); }
