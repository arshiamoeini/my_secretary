# attendance/ — حضورغیاب جلسه‌به‌جلسه

برای هر کلاس یک زیرپوشه (`MAT-7/`، `FIZ-10/`…) و برای هر جلسه یک فایل `YYYY-MM-DD.csv`:

```
student_id,date,session_no,status,reason,excused,reported_by
1001,2026-12-05,13,present,,,front-office
1002,2026-12-05,13,absent,بیماری,TRUE,guardian phone
```

status: present|absent|tardy — excused: TRUE|FALSE (برای present خالی).
فقط با `school-run.mjs attendance` بنویسید؛ session_no و بررسی پایان ترم خودکار است.
