# data/ — پرونده‌های آموزشگاه

دادهٔ نمونهٔ فعلی (roster/classes/terms) برای آزمودن گردش‌کارهاست؛ مالک آن را با دادهٔ واقعی جایگزین می‌کند.
نوشتن در این پوشه فقط از طریق `school-run.mjs` (یا `school_task`) — قالب‌ها و audit خودکار رعایت می‌شوند.

| مسیر | چیست | قالب |
|---|---|---|
| `contacts/contacts.json` | **مخاطبان مجاز به تماس** (منبع حقیقت allowlist) | `{contacts:[{id,name,relationship,phone,bale_id,student_ids,approved_for_calls,approved_by,approved_on,note}]}` — شماره‌های واقعی؛ فایل در گیت نیست (`contacts.example.json` قالب را نشان می‌دهد) |
| `roster/students.csv` | دانش‌آموزان + ولی + مجوز تماس | `student_id,name,guardian_name,guardian_phone,dob,classes,allow_contact,notes` |
| `schedule/classes.json` | کلاس‌ها: روز/ساعت، معلم، ظرفیت، دانش‌آموزان، ترم | `{classes:[{code,name,teacher,day,start,end,capacity,students,term}]}` |
| `terms/terms.json` | ترم‌ها: تعداد جلسه (مثلاً ۱۳)، شهریه، وضعیت | `{terms:[{code,name,class,sessions,tuition,start_date,status}]}` |
| `attendance/<CLASS>/<YYYY-MM-DD>.csv` | حضورغیاب هر جلسه (یک فایل = یک جلسه) | `student_id,date,session_no,status,reason,excused,reported_by` |
| `payments/payments.csv` | صورتحساب‌ها و پرداخت‌ها | `date,student_id,term,amount,type,method,status,note` — type: term_fee\|payment\|refund، status: due\|paid\|partial |
| `outreach/queue.jsonl` | صف اطلاع‌رسانی به اولیا | یک JSON در خط: `{id,type,student_id,guardian_phone,channel,status,message,reason,date,…}` — status: draft→queued→sent/failed |
| `marketing/calendar.jsonl` + `marketing/drafts/` | تقویم و پیش‌نویس محتوای اینستاگرام | `{id,date,type,topic,class,status,file}` |

- `allow_contact=TRUE` یعنی تماس با ولی مجاز است؛ دروازه‌های پل (allowlist/سقف/بودجه) جداگانه برقرارند.
- `session_no` خودکار شمرده می‌شود؛ شمارش جلسات ترم از فایل‌های تاریخ ≥ `start_date` ترم است.
- کاما در متن آزاد ممنوع است (به «،» تبدیل می‌شود)؛ فایل‌ها UTF-8 بدون BOM.
