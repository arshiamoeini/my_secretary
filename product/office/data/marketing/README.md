# marketing/ — محتوای اینستاگرام

- `calendar.jsonl`: تقویم محتوا — `{id,date,type,topic,class,status,file}` (status: draft|approved|published؛ انتشار دستی توسط مالک ثبت می‌شود).
- `drafts/YYYY-MM-DD-NN.md`: پیش‌نویس پست — کپشن فارسی (قلاب + جزئیات + دعوت به اقدام + هشتگ) و پیشنهاد تصویر.

ساخت پیش‌نویس: `node ../school-run.mjs content --json "{\"topic\":\"ثبت‌نام ترم زمستان\"}"`
کپشن زنده با مدل Aval: `--live` اضافه کنید. تصویر: skill `image-generation` با بک‌اند Aval
(راه‌انداز `OPENAI_API_KEY`/`OPENAI_API_BASE` را در env می‌گذارد). انتشار خودکار وجود ندارد.
