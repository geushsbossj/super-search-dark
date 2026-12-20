import { createWordIndexStore } from '/home/sandbox/repo/runner/wordindex.mjs';
let pass=0, fail=0;
const ok=(n,c,x='')=>{ if(c){pass++;console.log('  PASS  '+n);} else {fail++;console.log('  FAIL  '+n+' -> '+x);} };
const up=[];
const s = createWordIndexStore({ upload: async (n)=>{up.push(n); return {asset:n};}, log: (m)=>console.log('LOG', m.slice(0,80)) });
s.addPiece(7, []);                 // قطعة من غير كلمات
const n1 = await s.save();
ok('قطعة من غير كلمات مش بتتحفظ', n1 === 0 && up.length === 0, `${n1} · ${up.length}`);
s.addPiece(8, ['كلمة']);
const n2 = await s.save();
ok('قطعة بكلمة بتتحفظ', n2 === 1 && up.length === 1, `${n2} · ${up.length}`);
ok('اسم الملف دلتا', up[0] && up[0].startsWith('wip-'), up[0]);
console.log(`\n${fail?'FAIL':'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail?1:0);
