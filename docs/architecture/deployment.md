# استقرار، محیط‌ها و تأمین‌کنندگان

## محیط‌ها
| محیط | `APP_ENV` | پایگاه | adapterها | ورود توسعه |
|---|---|---|---|---|
| local | local | `compose.yaml` + `compose.local-tools.yaml` (mongo روی 127.0.0.1:27018) یا داخل Compose | dev doubles | فعال با `AUTH_DEV_CODE` |
| ci | ci | mongo سرویس CI با `rs.initiate` | dev doubles | فعال در آزمون‌ها |
| staging | staging | replica set با auth | **تأمین‌کننده واقعی sandbox** (dev ممنوع) | غیرفعال |
| production | production | replica set ۳ عضوی با auth و keyfile، فقط شبکه داخلی | تأمین‌کننده واقعی | غیرفعال |

`loadConfig` در staging/production هر پیکربندی ناقص را با پیام روشن متوقف می‌کند (هرگز سقوط به mock).

## Compose
- `compose.yaml`: mongo (replica set تک‌عضوی با initialization قطعی در healthcheck، named volume، بدون پورت میزبان)، api (127.0.0.1:3000)، worker، web (127.0.0.1:8080). شبکه `internal` بدون دسترسی اینترنت برای mongo/worker.
- `compose.local-tools.yaml`: انتشار mongo روی loopback برای اجرای api/worker/آزمون روی میزبان (opt-in).
- `compose.prod.yaml`: auth + keyfile، read-only rootfs، cap_drop، no-new-privileges، بدون پورت پایگاه/صف، web پشت لبه داخلی.

Imageها چندمرحله‌ای، non-root (`esp` / nginx-unprivileged)، فقط وابستگی تولید (`pnpm deploy --prod`)، healthcheck. lockfile `pnpm-lock.yaml` پین شده و با `--frozen-lockfile` نصب می‌شود.

## میزبانی داخل ایران (BASE-002, 13.1)
| نیاز | انتخاب فعلی | وضعیت |
|---|---|---|
| میزبانی/پردازش/پایگاه | زیرساخت ایرانی تحت کنترل محصول (VM/Kubernetes)؛ Arvan صرفاً نامزد ارزیابی | **تصمیم مالک پس از ارزیابی (INTG-001)** |
| ذخیره فایل | adapter `local` روی volume پشتیبان‌گیری‌شده؛ object storage داخلی در ارزیابی | پیاده‌شده (local) |
| CDN/DNS/لبه/TLS | ارائه‌دهنده داخلی؛ TLS در لبه؛ `TRUST_PROXY=true` و `TRUSTED_PROXIES` = تعداد پراکسی‌های جلوی API | تصمیم مالک |
| پیامک/OTP | `SmsAdapter`: dev / `kavenegar` (کاوه‌نگار، REST) | adapter کاوه‌نگار پیاده‌شده و با fetch شبیه‌سازی‌شده آزموده شده؛ آزمون زنده با حساب مالک انجام نشده |
| پرداخت | `PaymentAdapter` (create/verify/refund با idempotency) + double | تأمین‌کننده/قرارداد انتخاب نشده |
| ایمیل | `EmailAdapter` + double | انتخاب نشده (سرور تحت کنترل محصول گزینه است) |
| نقشه | `MapAdapter`؛ آدرس متنی همیشه نمایش داده می‌شود | انتخاب نشده |
| پخش/ویدئو | `VideoAdapter`: dev / `arvan` (VOD و Live آروان، برای آکادمی)؛ `ARVAN_API_KEY` و `ARVAN_VOD_CHANNEL_ID` | adapter با fetch شبیه‌سازی‌شده آزموده شده؛ آزمون زنده انجام نشده و CSP `frame-src` تا مشخص شدن دامنهٔ player بسته است |
| اسکن فایل | `ScannerAdapter`: dev / clamav خودمیزبان | ClamAV در ESP-07 نصب و آزمون می‌شود |
| کپچا/ضدسوءاستفاده | راهکار داخلی/خودمیزبان | ESP-02/07 |
| آمار/خطا/جست‌وجو | خودمیزبان | ESP-06/07 |
| ناشر بازی | استثنای هر عنوان، پیش‌فرض `none` | فقط با مجوز و امکان واقعی (13.2) |

هر adapter `health()` با `mode: development_double|production`, `capabilities` و `status` برمی‌گرداند و در `GET /health` و `GET /ops/providers` دیده می‌شود (INTG-002, OPS-007).

## پیامک با کاوه‌نگار (Kavenegar)
1. `SMS_ADAPTER=kavenegar` و `KAVENEGAR_API_KEY` (از پنل کاوه‌نگار ← تنظیمات حساب ← API Key). در production نبود کلید، راه‌اندازی را متوقف می‌کند. کلید در مسیر URL ارسال می‌شود و در لاگ/خطا با `***` جایگزین می‌شود.
2. **خط ارسال:** شمارهٔ خط اختصاصی را در `KAVENEGAR_SENDER` بگذارید (خالی = خط پیش‌فرض حساب). خطای 407/412 یعنی خط متعلق به حساب نیست.
3. **قالب OTP:** در پنل ← اعتبارسنجی (Verify) ← قالب جدید، متنی مثل `کد ورود شما: %token` بسازید و پس از تأیید کاوه‌نگار نام آن را در `KAVENEGAR_OTP_TEMPLATE` بگذارید. با قالب، OTP از `verify/lookup.json` (token = کد) و بدون آن از `sms/send.json` ارسال می‌شود. سایر پیامک‌ها همیشه `sms/send.json` با `localid` قطعی (ضد ارسال تکراری).
4. **گزارش تحویل:** یک رشتهٔ تصادفی ≥۲۴ نویسه در `KAVENEGAR_CALLBACK_TOKEN` و در پنل ← تنظیمات ← آدرس URL گزارش تحویل: `{PUBLIC_API_ORIGIN}/api/v1/sms/kavenegar/delivery/{token}`. وضعیت 10 کانال پیامک اعلان را `delivered` و 6/11/13/14/100 را `failed` می‌کند؛ گزارش پیامک‌هایی که ردیابی نمی‌شوند (OTP) در audit log (`sms.delivery_report`) ثبت می‌شود. بدون توکن، مسیر 404 است.
5. **سلامت:** `health()` از `account/info.json` اعتبار باقی‌مانده و تاریخ انقضا را گزارش می‌کند (اعتبار صفر = degraded).
نگاشت خطا: 409/402/5xx/timeout ← `PROVIDER_UNAVAILABLE` (قطع‌کنندهٔ مدار)، 451 ← `RATE_LIMITED`، سایر کدها (403، 411، 418، 424، …) ← ارسال `failed`.

## راه‌اندازی بدون credential واقعی
`docs/DEVELOPMENT.fa.md` → نصب، `docker compose up`, `pnpm db:migrate`, `pnpm db:seed`. هیچ حساب سرویس، پرداخت واقعی یا ارسال پیامک واقعی در این مرحله انجام نمی‌شود. مقادیر محلی در `.env` و بر اساس `.env.example` تعیین می‌شوند.

## CI
`.github/workflows/ci.yml`: install (frozen lockfile) → replica set → typecheck → lint → test → build → docker build سه image. اجرای واقعی CI به مخزن GitHub/Gitea مالک وابسته است و این‌جا فقط محلی اجرا شده است.

## مقیاس (NFR-011)
api و worker stateless و قابل تکثیر؛ mongo replica set؛ فایل روی storage مشترک؛ realtime در چند replica به change stream/pub-sub نیاز دارد (ESP-07). اهداف فصل ۱۴ هنوز اندازه‌گیری نشده‌اند.
