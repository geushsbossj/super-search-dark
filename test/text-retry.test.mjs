// إعادة محاولة النص الفاشل: EMPTY_PART أو zip تالف ما يفضلش شغل جاري وهمي.
// محاولتين بفاصل، وبعدها «فشل نهائي» بعلامة final: في extract_error.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
let pass=0, fail=0;
const ok=(n,c,x='')=>{ if(c){pass++;console.log('  PASS ',n);} else {fail++;console.log('  FAIL ',n,'->',x);} };
const DB='/tmp/reven-retry-text.db'; rmSync(DB,{force:true});
const store=createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const raw=store._db.raw; const now=Math.floor(Date.now()/1000);
const add=async(t,err,size=100)=>{ await store.addItem({file_id:t,file_unique_id:t,kind:'document',title:t,clean_title:t,mime_type:'application/zip',ext:'zip',size,chat_id:-1,message_id:1,added_by:1,added_at:now});
  raw.prepare("UPDATE items SET status='done', text_status='failed', extract_error=? WHERE title=?").run(err,t);
  return raw.prepare('SELECT id FROM items WHERE title=?').get(t).id; };
const a=await add('a-empty','الجزء 1 نزل 0.0 من 4194 ميجا EMPTY_PART', 4194*1024*1024);
const b=await add('b-zip','فشل الفتح: Compressed: 0 / ERROR', 1700*1024*1024);
const c=await add('c-ok','');
raw.prepare("UPDATE items SET text_status='done', extract_error=NULL WHERE id=?").run(c);
const r1=await store.retryFailedText({limit:100,maxTries:2,gapSeconds:600});
ok('رجع الاتنين', r1.requeued===2, JSON.stringify(r1));
const st=id=>raw.prepare('SELECT text_status, extract_error, retry_after FROM items WHERE id=?').get(id);
ok('بقى queued', st(a).text_status==='queued', st(a).text_status);
ok('الفاصل متظبط', st(a).retry_after > now+500, String(st(a).retry_after-now));
// فشل تاني مرتين
for (let i=0;i<2;i++){ raw.prepare("UPDATE items SET text_status='failed', extract_error='EMPTY_PART' WHERE id IN (?,?)").run(a,b); await store.retryFailedText({limit:100,maxTries:2,gapSeconds:0}); }
raw.prepare("UPDATE items SET text_status='failed', extract_error='EMPTY_PART' WHERE id IN (?,?)").run(a,b);
const r2=await store.retryFailedText({limit:100,maxTries:2,gapSeconds:0});
ok('بعد المحاولات بقى نهائي', r2.final===2, JSON.stringify(r2));
const list=await store.finalTextFailed();
ok('القايمة فيها الاتنين', list.length===2, String(list.length));
ok('القايمة مرتبة بالحجم', Number(list[0].size) >= Number(list[1].size), JSON.stringify(list.map(x=>x.size)));
ok('الاسم موجود', String(list[0].title).length>0, '');
const r3=await store.retryFailedText({limit:100,maxTries:2,gapSeconds:0});
ok('النهائي ما بيرجعش تاني', r3.requeued===0, JSON.stringify(r3));
rmSync(DB,{force:true});
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if(fail) process.exit(1);
