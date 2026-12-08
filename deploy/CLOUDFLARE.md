# الحارس الخارجي على Cloudflare (مجاني)

## ليه؟

cron بتاع GitHub مش مضمون. شفناه بنفسنا: الحارس اللي كان متظبط كل 7 دقايق
ما اشتغلش ولا مرة، والبوت قعد واقف. الحارس ده على Cloudflare بيصحى كل
دقيقة، ومش بيعتمد على GitHub في التوقيت خالص.

## اللي هتعمله مرة واحدة بس

1. **حساب Cloudflare مجاني** — <https://dash.cloudflare.com/sign-up>
   مفيش كارت، ومفيش أي حاجة بتتدفع. الخطة المجانية بتسمح بـ cron كل دقيقة.

2. **توكن GitHub** — <https://github.com/settings/personal-access-tokens/new>
   - Repository access: **Only select repositories** → `geushsbossj/super-search-dark`
   - Permissions → Repository permissions → **Actions: Read and write**
   - Expiration: سنة (هيطلب منك تجدده، وده طبيعي)
   - بعد ما تعمله، انسخه على طول — مش هيتعرض تاني.

3. **انشر الحارس** (من جهازك، مرة واحدة):

   ```bash
   cd cloudflare
   npx wrangler login          # بيفتح المتصفح ويوافق على حسابك
   npx wrangler secret put GH_TOKEN        # الصق التوكن هنا (مش في الشات)
   npx wrangler deploy
   ```

   لو عايز الحارس يقدر يقولك إنه مش قادر يشغّل البوت:

   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put OWNER_ID
   ```

4. **اتأكد إنه شغال** — افتح رابط الـ Worker اللي ظهر بعد `deploy`.
   هتشوف JSON فيه `heartbeat_age` و `action: "alive"`.
   لو عايز تجرب التشغيل الفعلي من المتصفح: زوّد `?run=1` في آخر الرابط.

## إزاي بيعرف إن البوت ميت؟

البوت بيكتب ملف صغير على فرع `state` اسمه `heartbeat.txt` فيه رقم واحد:
وقت آخر نبضة. مفيش أي بيانات من ملفاتك فيه. الحارس بيقارن الرقم بالوقت
الحالي: لو عدّى 5 دقايق وفيه مفيش تشغيل شغال، بيبعت تشغيل واحد ويتأكد
إنه اتخلق فعلًا (بيقرا رقم التشغيل من GitHub).

## ملاحظات

- الأسرار بتتخزن في Cloudflare، مش في الريبو ولا في أي شات.
- التوكن بتاع GitHub بيقدر يشغّل الـ workflow بس، ومش بيقدر يقرا ملفاتك.
- لو الحارس نفسه وقف، البوت بيكمّل نفسه بنفسه في الحالة العادية (كل تشغيل
  بيشغّل اللي بعده)، والحارس ده للحالة الوحيدة اللي كانت بتخليه يقف.
