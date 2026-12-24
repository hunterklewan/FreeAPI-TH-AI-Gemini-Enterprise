# Gemini Enterprise API (TH-AI Passport) — Option A

OpenAI-compatible local API (`/v1/models`, `/v1/chat/completions`) สำหรับ **Google Gemini Enterprise (TH-AI Passport)** โดยดึงโมดูล Discovery Engine / auth / streaming / tools จาก repo `newbiexM/FreeAPI-TH-AI-Gemini-Enterprise` (MIT) มารันบน Node โดยไม่ต้องมี Bun/Magpie

## สถานะที่ติดตั้งไว้
- โฟลเดอร์นี้: `/storage/emulated/0/XshotPortweb/gemini-enterprise-api/`
- โมเดลที่ให้บริการ: `gemini-4-carbon`, `gemini-4-neon`, `gemini-4-hydrogen`, `gemini-4-argon`, `gemini-3.8-flash`, `gemini-3.5-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-pro-preview`
- เพิ่ม provider `gemini-enterprise` และ alias `aipass` ใน `opencode.json` แล้ว ชี้ไปที่ `http://127.0.0.1:8095/v1`
- API key อยู่ที่ `/data/user/0/com.oc.inf/files/home/.gemini_enterprise_api_key` (โหมด 600)
- เวอร์ชัน 1.0.6: รองรับ **พูลหลายบัญชี (ไม่เกิน 12 บัญชี, ค่าเริ่มต้นเก็บ 5-12 บัญชีได้)** หมุนอัตโนมัติเมื่อเจอ 429/401 และใช้บัญชีที่ซิงก์ล่าสุดเป็น active ทันที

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

### เพิ่มหลายบัญชีเข้าพูล (เช่น 5 บัญชี)
1. ล็อกอิน Gemini Enterprise / TH-AI Passport ของบัญชีนั้น และเปิดแท็บของบัญชีนั้นให้เป็น **แท็บปัจจุบัน** (แท็บเก่าของบัญชีอื่นค้างได้ แต่ส่วนขยายรุ่น 1.1.1 จะเลือกแท็บ active ก่อนและไม่เอาค่า `csesidx` ของแท็บเก่ามาปน)
2. แตะไอคอนส่วนขยาย — ระบบจะดึงคุกกี้และซิงก์อัตโนมัติทันที ไม่ต้องกดซิงก์ก่อน
   - บัญชีใหม่จะขึ้น `เพิ่มบัญชีใหม่` และได้ชื่อเริ่มต้น `account-N` (ชื่อซ้ำจะถูกเติม `(2)`, `(3)`)
   - ถ้าจะตั้งชื่อเอง: กรอกช่อง “ชื่อบัญชี” แล้วกด **ซิงก์คุกกี้ตอนนี้** อีกครั้ง (จะขึ้น `อัปเดตบัญชีเดิม`)
3. สลับไปล็อกอินบัญชีถัดไปในเบราว์เซอร์ แล้วแตะไอคอนส่วนขยายอีกครั้ง ทำครบทุกบัญชี
4. บัญชีที่ซิงก์ล่าสุดเป็น **active ทันที**; แชทเดิมจะย้ายไปใช้บัญชีใหม่พร้อมส่งประวัติเต็ม (bootstrap) โดยไม่ต้องรีสตาร์ทเซิร์ฟเวอร์
5. ดูสถานะพูลโดยไม่แสดงค่าคุกกี้: `curl --noproxy '*' -s http://127.0.0.1:8095/auth/status -H "Authorization: Bearer $KEY"` จะเห็น `accounts_count`, `account_id`, รายชื่อ label และสถานะ exhausted

เซิร์ฟเวอร์เก็บบัญชีใน `.gemini_enterprise_accounts.json` (โหมด 600 ข้างไฟล์ auth) และซิงก์บัญชีที่ใช้งานล่าสุดกลับไปที่ `.gemini_enterprise_auth.json` เพื่อความเข้ากันได้:
- เจอ 429 (โควตารายวัน) → mark บัญชีนั้น exhausted จนถึงเที่ยงคืนเวลา America/Los_Angeles (หรือตาม Retry-After) แล้วลองบัญชีที่ใช้ได้ถัดไปโดยอัตโนมัติ
- เจอ 401 → mark บัญชีนั้นใช้ไม่ได้ชั่วคราว 10 นาที แล้วหมุนบัญชี
- บัญชี active ถูกใช้ก่อน; ถ้าสลับบัญชีหรือเปลี่ยนบัญชีกลางบทสนทนา เซิร์ฟเวอร์จะส่งประวัติเต็ม (bootstrap) ไปยังบัญชีใหม่ ไม่ส่งแค่ข้อความล่าสุด
- ซิงก์บัญชีเดิมซ้ำจะอัปเดตคุกกี้/ชื่อ และล้างสถานะ exhausted ให้ทันที
- ตั้งเพดานได้ที่ `GE_MAX_ACCOUNTS` (ค่าเริ่มต้น 12) และกำหนดไฟล์เองได้ที่ `GE_ACCOUNTS_FILE`

ใน repo ฟอร์กมีซอร์สส่วนขยายแบบไม่มี API key อยู่ที่ `standalone/extension/` (ใช้ `config.example.js` เป็นตัวอย่าง) ส่วนเครื่องนี้ใช้ `config.js` จริงในโฟลเดอร์ส่วนขยายด้านบน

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
ใน `opencode.json` มี provider `gemini-enterprise` และ alias `aipass` แล้ว เลือกโมเดลในรูปแบบ `gemini-enterprise/<model>` เช่น `gemini-enterprise/gemini-3.8-flash` หรือ `gemini-enterprise/gemini-4-argon` (ต้องรัน `sh start.sh` และใส่คุกกี้แล้ว) — `aipass/<model>` ชี้เซิร์ฟเวอร์ Local ตัวเดียวกัน

## หมายเหตุ
- เซิร์ฟเวอร์ฟังเฉพาะ `127.0.0.1` และบังคับ API key ทุก request ของ `/v1/*`
- คุกกี้เป็นความลับ ห้ามแชร์/คอมมิตไฟล์ `.gemini_enterprise_auth.json` และ `.gemini_enterprise_accounts.json` (รหัสผ่าน/คุกกี้ทุกบัญชีอยู่ในนั้น)
- endpoint เป็น internal ของ Google/TH-AI Passport อาจเปลี่ยนได้ และขึ้นกับโควตา/สิทธิ์บัญชีผู้ใช้
- โค้ดต้นทางจาก repo อยู่ใต้ `src/` และ `LICENSE` (MIT)
