# 05 DEV / TEST 部署說明

## 本機（已實測）
```bash
cd backend
node src/server.js          # http://localhost:3000，前端同源提供
# 有 PostgreSQL 時：
DATABASE_URL=postgres://... DATABASE_SSL=true JWT_SECRET=<長隨機> node src/server.js
```
無 `DATABASE_URL` 時為 DEV 記憶體模式（`/health` 明示 `memory-dev`，重啟資料消失），僅供開發測試。

## GitHub（待 Lin 連接/核准）
1. 建立 repo，push 本目錄（`.env` 已 gitignore）。
2. GitHub Pages 指向 `frontend/`（或以 Actions 發布）。
3. `frontend/config.js` 的 `COE_API_BASE` 改為 Render 後端網址。

## Render（待 Lin 核准，未建立）
1. 以 repo 建立 Blueprint（`render.yaml`，free web service）。
2. 設定 env：`DATABASE_URL`（外部 Postgres）、`CORS_ORIGINS`（GitHub Pages 網址）、`ADMIN_EMAILS`。
3. `JWT_SECRET` 由 Render 產生。健康檢查 `/health`。

## PostgreSQL
後端啟動時自動套用 `db/schema.sql`（CREATE TABLE IF NOT EXISTS，不刪資料）。
供應商選擇見費用評估，待 Lin 核准。

## 禁止事項（本階段）
不部署 LIVE、不公開正式服務、不啟用付費、不改正式資料庫、不刪原始資料。

## SOP（2026-12-31 更新）
- 部署：push GitHub main 後 Render TEST 自動部署（既有服務），啟動時冪等套用 db/schema.sql 建新表。
- 部署後驗證：/health（dbMode=postgresql）、訪客查 2330、註冊測試帳號、登入、登出後 401。
- 備份：Neon Free 無排程備份（6 小時 restore history）；上線前需核准備份方案，
  並定期以 pg_dump 匯出 analysis/users/watchlist 至安全位置（不得含明文密碼，本系統亦無明文）。
- 金鑰：DATABASE_URL/JWT_SECRET 只放 Render env，不入 GitHub/前端；DEV_RETURN_RESET_TOKEN 公開環境禁止開啟。
- 回滾：GitHub revert 後 Render 自動重新部署；schema 只加欄位/新表，不刪既有資料，可安全回滾程式。
