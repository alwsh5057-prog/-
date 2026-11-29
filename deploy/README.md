# دليل نشر منصة DZ HOST على سيرفر استضافة حقيقي

هذا المشروع جاهز للنشر الفوري على أي سيرفر Linux VPS أو خدمة سحابية تدعم Docker.

## 1. المتطلبات على السيرفر
- Docker و Docker Compose v2
- منفذ مفتوح (افتراضياً `3000`) خلف Nginx / Caddy / Cloudflare مع شهادة SSL

## 2. إعداد متغيرات البيئة
انسخ ملف `.env.example` إلى `.env` وقم بتعبئة المفاتيح السرية:
```bash
cp .env.example .env
```
تأكد من توليد مفاتيح عشوائية قوية لـ `TOKEN_ENCRYPTION_KEY` و `SESSION_SECRET` و `POSTGRES_PASSWORD`:
```bash
openssl rand -hex 32
```

## 3. التشغيل عبر Docker Compose (مع PostgreSQL وعزل Docker للبوتات)
```bash
docker compose up -d --build
```

سيقوم ذلك بتشغيل:
1. حاوية قاعدة بيانات **PostgreSQL 16** وتطبيق المخطط تلقائياً من `deploy/postgres-schema.sql`.
2. حاوية **DZ HOST** مع ربط `/var/run/docker.sock` لتشغيل كل بوت في حاوية Docker معزولة بحدود RAM وCPU الخاصة به.
