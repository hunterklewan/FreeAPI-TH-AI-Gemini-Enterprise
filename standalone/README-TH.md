# Gemini Enterprise API (TH-AI Passport) — Option A

OpenAI-compatible local API (`/v1/models`, `/v1/chat/completions`) สำหรับ **Google Gemini Enterprise (TH-AI Passport)** โดยดึงโมดูล Discovery Engine / auth / streaming / tools จาก repo `newbiexM/FreeAPI-TH-AI-Gemini-Enterprise` (MIT) มารันบน Node โดยไม่ต้องมี Bun/Magpie

## สถานะที่ติดตั้งไว้
- โฟลเดอร์นี้: `/storage/emulated/0/XshotPortweb/gemini-enterprise-api/`
- โมเดลที่ให้บริการ: `gemini-4-carbon`, `gemini-4-neon`, `gemini-4-hydrogen`, `gemini-4-argon`, `gemini-3.8-flash`, `gemini-3.5-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-pro-preview`
- เพิ่ม provider `gemini-enterprise` ใน `/storage/emulated/0/XshotPortweb/opencode.json` แล้ว ชี้ไปที่ `http://127.0.0.1:8095/v1`
- API key อยู่ที่ `/data/user/0/com.oc.inf/files/home/.gemini_enterprise_api_key` (โหมด 600)

## เริ่ม / หยุดเซิร์ฟเวอร์
```sh
cd /storage/emulated/0/XshotPortweb/gemini-enterprise-api
sh start.sh
sh stop.sh
```
ตรวจสถานะ:
```sh
curl --noproxy '*' -s http://127.0.0.1:8095/health
```

## วิธีง่ายสุด: ส่วนขยายซิงก์คุกกี้ให้อัตโนมัติ
มีส่วนขยาย `Gemini Enterprise Cookie Sync` ที่ `/storage/emulated/0/XshotPortweb/gemini-enterprise-sync-extension/` (และไฟล์ ZIP `/storage/emulated/0/Download/Telegram/TermuxScript/Gemini-Enterprise-Sync.zip`) ใช้ดึงคุกกี้จากเบราว์เซอร์แล้วส่งเข้า `http://127.0.0.1:8095/auth/import` ให้เอง ไม่ต้อง copy คุกกี้:

1. ในเบราว์เซอร์ที่จะใช้ ให้ login Gemini Enterprise / TH-AI Passport ให้เรียบร้อย
2. เปิด `chrome://extensions` (Chrome/Lemur/Kiwi) → เปิด Developer mode → **Load unpacked** เลือกโฟลเดอร์ `gemini-enterprise-sync-extension`
   - Firefox Android: ใช้ `about:debugging` → This Firefox → Load Temporary Add-on → เลือก `manifest.json` (หรือติดตั้งจาก ZIP ที่รองรับ)
3. เปิดเซิร์ฟเวอร์ด้วย `sh start.sh` (ถ้ายังไม่รัน)
4. แตะไอคอนส่วนขยาย → มันจะดึงคุกกี้และตรวจกับ Google ให้ทันที เห็น `ซิงก์สำเร็จ ✓`
5. ตรวจ `curl --noproxy '*' -s http://127.0.0.1:8095/health` จะเห็น `"authConfigured":true` แล้วเลือกโมเดล `gemini-enterprise/gemini-3.8-flash` ใน OpenCode ได้เลย

ถ้าใช้ Chrome/Lemur ความต้องการ host permission ครอบคลุม `google.com`, `vertexaisearch.cloud.google`, `aipass.go.th`, `aipass.net` และ `127.0.0.1:8095` อยู่แล้ว ในส่วนขยายมี API key สำหรับเรียกเซิร์ฟเวอร์ในเครื่องเท่านั้น (ห้ามแชร์โฟลเดอร์ส่วนขยายนี้ให้คนอื่น)

## ใส่คุกกี้ด้วยมือ (ทางเลือกสำรอง)
ต้องใช้คุกกี้จากเบราว์เซอร์ที่ login TH-AI Passport / Gemini Enterprise อยู่ แล้วเลือกวิธีใดวิธีหนึ่ง:

```sh
cd /storage/emulated/0/XshotPortweb/gemini-enterprise-api

# 1) วาง Cookie header โดยตรง
node login.mjs --cookie '__Secure-C_SES=...; __Host-C_OSES=...; SAPISID=...; ...'

# 2) วางคำสั่ง cURL ที่มี -H 'Cookie: ...' หรือ -b ...
node login.mjs --curl 'curl "https://vertexaisearch.cloud.google/..." -H "cookie: ..."'

# 3) วาง JSON { "cookies": {...}, "csesidx": "...", "tenant_id": "..." }

# 4) ดึงคุกกี้จาก Chrome ที่เปิด remote debugging (เช่น port 9222)
node login.mjs --cdp 9222
```
`login.mjs` จะตรวจคุกกี้กับ Google ก่อนบันทึกลง `/data/user/0/com.oc.inf/files/home/.gemini_enterprise_auth.json` (โหมด 600) และเซิร์ฟเวอร์จะโหลดไฟล์นี้ใหม่เองใน request ถัดไป (ไม่ต้อง restart) ถ้าต้องการบันทึกโดยไม่ตรวจออนไลน์ให้เติม `--no-verify`

ส่วนขยายยังใช้ endpoint `POST /auth/import` (ต้องมี API key) และ `GET /auth/status` เพื่อดูสถานะแบบไม่แสดงค่าคุกกี้

หากอยากให้เซิร์ฟเวอร์ลอง sync คุกกี้จาก CDP เองเมื่อคุกกี้หมดอายุ ให้แก้ `.env` เป็น `GE_CDP_SYNC=1`

## ทดสอบ API
```sh
KEY=$(cat /data/user/0/com.oc.inf/files/home/.gemini_enterprise_api_key)
curl --noproxy '*' -s http://127.0.0.1:8095/v1/models \
  -H "Authorization: Bearer $KEY"

curl --noproxy '*' -s http://127.0.0.1:8095/v1/chat/completions \
  -H "Authorization: Bearer $KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"gemini-3.8-flash","stream":false,"messages":[{"role":"user","content":"สวัสดี"}]}'
```

## ใช้ใน OpenCode
ใน `opencode.json` มี provider `gemini-enterprise` แล้ว เลือกโมเดลในรูปแบบ `gemini-enterprise/<model>` เช่น `gemini-enterprise/gemini-3.8-flash` หรือ `gemini-enterprise/gemini-4-argon` (ต้องรัน `sh start.sh` และใส่คุกกี้แล้ว)

## หมายเหตุ
- เซิร์ฟเวอร์ฟังเฉพาะ `127.0.0.1` และบังคับ API key ทุก request ของ `/v1/*`
- คุกกี้เป็นความลับ ห้ามแชร์/คอมมิตไฟล์ `.gemini_enterprise_auth.json`
- endpoint เป็น internal ของ Google/TH-AI Passport อาจเปลี่ยนได้ และขึ้นกับโควตา/สิทธิ์บัญชีผู้ใช้
- โค้ดต้นทางจาก repo อยู่ใต้ `src/` และ `LICENSE` (MIT)
