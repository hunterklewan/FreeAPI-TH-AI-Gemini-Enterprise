# Gemini Enterprise Cookie Sync (Local)

ส่วนขยายเบราว์เซอร์สำหรับดึงคุกกี้ Google ที่จำเป็นจากเบราว์เซอร์ที่ล็อกอิน Gemini Enterprise (TH-AI Passport) แล้วส่งเข้าเซิร์ฟเวอร์ Local `http://127.0.0.1:8095/auth/import` ให้อัตโนมัติ — ไม่ต้องคัดลอก Cookie เอง

## วิธีติดตั้ง

### Chrome / Lemur / Chromium (แนะนำ)
1. เปิดเบราว์เซอร์ที่จะใช้ล็อกอิน Gemini Enterprise
2. ไปที่ `chrome://extensions` → เปิด **Developer mode**
3. กด **Load unpacked** แล้วเลือกโฟลเดอร์:
   `/storage/emulated/0/XshotPortweb/gemini-enterprise-sync-extension`
   (หรือแตกไฟล์ `Gemini-Enterprise-Sync.zip` ก่อน)
4. ปักหมุด extension **Gemini Enterprise Cookie Sync** ไว้บนแถบเครื่องมือ

### Firefox (ถ้าใช้ Firefox)
- ต้องติดตั้งเป็น Temporary Add-on ผ่าน `about:debugging` → This Firefox → Load Temporary Add-on → เลือก `manifest.json`
- หรือแพ็กเป็น add-on ผ่าน AMO/developer edition ตามข้อจำกัดของ Firefox Android

> สำคัญ: คุกกี้จะถูกอ่านจาก **เบราว์เซอร์ที่ติดตั้ง extension นี้เท่านั้น** ต้องล็อกอิน Gemini Enterprise / TH-AI Passport ในเบราว์เซอร์เดียวกัน

## วิธีใช้
1. ตรวจว่าเซิร์ฟเวอร์ Local ทำงานอยู่:
   ```sh
   curl --noproxy '*' http://127.0.0.1:8095/health
   ```
   ถ้ายังไม่ทำงาน: `sh /storage/emulated/0/XshotPortweb/gemini-enterprise-api/start.sh`
2. ล็อกอิน Gemini Enterprise / TH-AI Passport ในเบราว์เซอร์นั้น
3. แตะไอคอน **Gemini Enterprise Cookie Sync** — เปิดปุ๊บจะดึงคุกกี้และซิงก์อัตโนมัติ
   - สำเร็จ: ขึ้น **ซิงก์สำเร็จ ✓** และตรวจกับ Google ผ่าน
   - ไม่สำเร็จ: แสดงว่าขาดคุกกี้ตัวไหน หรือยังไม่ได้ล็อกอิน
4. กลับไปใช้โมเดลใน OpenCode เช่น `gemini-enterprise/gemini-3.8-flash`

## หลายบัญชี (5 บัญชีขึ้นไป)
1. ล็อกอิน Gemini Enterprise / TH-AI Passport บัญชีแรก แล้วเปิดแท็บของบัญชีนั้นให้เป็น **แท็บปัจจุบัน** (ส่วนขยายรุ่น 1.1.1 เลือกแท็บ active ก่อน และไม่ใช้ค่า `csesidx` จากแท็บเก่าที่ค้างอยู่)
2. แตะไอคอนส่วนขยาย — เปิดปุ๊บจะดึงคุกกี้และซิงก์อัตโนมัติทันที
   - บัญชีใหม่จะขึ้น `เพิ่มบัญชีใหม่` และได้ชื่อเริ่มต้น `account-N` (ถ้าตั้งชื่อซ้ำ ระบบจะเติม `(2)`, `(3)` ให้ไม่ซ้ำ)
   - ถ้าต้องการตั้งชื่อเอง ให้กรอกช่อง “ชื่อบัญชี” (เช่น อีเมล/ชื่อเล่น) แล้วกด **ซิงก์คุกกี้ตอนนี้** อีกครั้ง จะขึ้น `อัปเดตบัญชีเดิม`
3. สลับไปล็อกอินบัญชีถัดไปในเบราว์เซอร์ แล้วแตะไอคอนส่วนขยายอีกครั้ง ระบบจะซิงก์บัญชีใหม่ให้เอง ทำครบทุกบัญชี
4. บัญชีที่ซิงก์ล่าสุดจะกลายเป็น **บัญชี active ทันที** — แชทที่เปิดค้างอยู่จะสลับไปใช้บัญชีใหม่พร้อมส่งประวัติเต็มให้อัตโนมัติ ไม่ต้องรีสตาร์ทเซิร์ฟเวอร์
5. เมื่อบัญชีไหนเจอ 429 (โควตาหมด) หรือ 401 เซิร์ฟเวอร์จะ mark บัญชีนั้น แล้วหมุนไปบัญชีที่ใช้ได้ถัดไปในพูลให้เอง; ถ้าซิงก์บัญชีเดิมซ้ำ ระบบจะอัปเดตคุกกี้และล้างสถานะ exhausted ให้
6. ตรวจสถานะพูล (ไม่แสดงค่าคุกกี้):
   ```sh
   KEY=$(cat /data/user/0/com.oc.inf/files/home/.gemini_enterprise_api_key)
   curl --noproxy '*' -s http://127.0.0.1:8095/auth/status -H "Authorization: Bearer $KEY"
   ```
เซิร์ฟเวอร์จะหมุนบัญชีอัตโนมัติเมื่อเจอ 429 (โควตารายวัน) หรือ 401 และเก็บไฟล์พูลที่ `.gemini_enterprise_accounts.json` (โหมด 600) โดยซิงก์บัญชีที่ใช้อยู่กลับไปที่ `.gemini_enterprise_auth.json`

## การทำงาน
- อ่านคุกกี้จากโดเมน Google / Vertex AI Search / TH-AI Passport ที่เกี่ยวข้อง
- ส่งเฉพาะชื่อคุกกี้ที่ระบบต้องการ (รวมคุกกี้ของ `vertexaisearch.cloud.google`)
- ส่งไปยังเซิร์ฟเวอร์ Local ด้วย API key ใน `config.js` (เก็บเฉพาะในเครื่อง)
- เซิร์ฟเวอร์ตรวจกับ Google Discovery Engine ก่อนบันทึกเข้าพูลบัญชี (`.gemini_enterprise_accounts.json` โหมด 600) และซิงก์บัญชีที่ใช้งานไปที่ `~/.gemini_enterprise_auth.json` (โหมด 600) ให้ทันที
- ตรวจหาแท็บ active ของ Vertex / TH-AI Passport ก่อนเสมอ และเลือก `csesidx`/`tenant_id` จากแท็บเดียวเท่านั้น ไม่ปนกันหลายแท็บ
- รองรับไม่เกิน 12 บัญชี (ตั้ง `GE_MAX_ACCOUNTS` ได้) — หมุนบัญชีอัตโนมัติเมื่อเจอโควตาหรือ session หมดอายุ

## แก้ไขค่า
แก้ `config.js` หากพอร์ตหรือ API key ของเซิร์ฟเวอร์เปลี่ยน:
```js
globalThis.GESYNC_CONFIG = {
  serverUrl: "http://127.0.0.1:8095",
  apiKey: "...",
  verify: true,
};
```
จากนั้นกด Reload ที่หน้า extensions
