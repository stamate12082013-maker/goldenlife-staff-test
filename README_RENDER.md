# Deploy pe Render (link permanent)

## 1) Pune proiectul pe GitHub
- Creează un repo nou pe GitHub.
- Urcă tot folderul proiectului (fără `node_modules`).

## 2) Creează Web Service în Render
- Render → **New** → **Web Service**
- Selectezi repo-ul
- Build Command: `npm install`
- Start Command: `node server.js`

## 3) Environment Variables (Render → Settings → Environment)
Setează:
- `BASE_URL` = URL-ul Render (ex: `https://goldenlife-staff-test.onrender.com`)
- `SESSION_SECRET` = orice string (sau îl generează Render)
- Webhook-uri:
  - `WEBHOOK_IANIS_REQUEST`
  - `WEBHOOK_IANIS_FINISHED`
  - `WEBHOOK_IANIS_RESULT`
  - `WEBHOOK_BRICHEAGG_REQUEST`
  - `WEBHOOK_BRICHEAGG_FINISHED`
  - `WEBHOOK_BRICHEAGG_RESULT`
- (opțional) parole admin:
  - `ADMIN_IANIS_PASS`
  - `ADMIN_BRICHEAGG_PASS`

## 4) Link-uri
- Apply: `${BASE_URL}/`
- Admin: `${BASE_URL}/admin.html`

## 5) Persistență rezultate
Recomandat: DB (MySQL). Dacă vrei fără DB:
- Creezi un **Persistent Disk** în Render și setezi `DATA_DIR=/var/data`
- Astfel `applications.json` rămâne salvat pe disk.

