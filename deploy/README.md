# النشر

الخطوات دي محتاجة حاجتين بس من صاحب البوت، وكل واحدة بتوصل كملف (مش رسالة):

1. ريبو GitHub فاضي (عام) — أي اسم.
2. توكن GitHub (fine-grained) على الريبو ده، بصلاحيات:
   `Contents: read and write` و `Workflows: read and write`.

## 1) ادفع الكود

```bash
bash deploy/push.sh owner/repo /path/to/pat.txt
```

## 2) حط الأسرار وشغّل

```bash
node deploy/set-secrets.mjs owner/repo /path/to/pat.txt
```

بيقرا `TELEGRAM_BOT_TOKEN` و `SETUP_CODE` من `data/.env`، بيشفّرهم بمفتاح
الريبو العام (sealed box) زي ما GitHub بيطلب، بيحطهم كأسرار، بيفعّل
`.github/workflows/bot.yml`، وبيبعت أول تشغيل.

## 3) اتأكد

```bash
curl -s https://api.github.com/repos/owner/repo/actions/runs?per_page=1
```

بعد أول تشغيل، ابعت `/start <SETUP_CODE>` للبوت. الرد نفسه هو الدليل إن
النسخة المنشورة شغالة.

## ملاحظات

- التوكن بيفضل في ملف بره الريبو، وما بيتطبعش.
- الداتابيز بتتحفظ على فرع `state` مش على `main`.
- لو الـ workflow اتوقف 60 يوم من غير نشاط، GitHub بيوقفه — أي commit
  على `state` بيرجّعه.
