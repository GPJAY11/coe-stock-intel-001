# COE-STOCK-INTEL-001 獨立雲端 Web App（DEV/TEST）

不依賴 Muse Space 分享連結、免 Muse 帳號即可查詢的台股研究平台改造專案。
正式上線：**WAITING FOR APPROVAL**。預算 NT$0，未啟用付費服務。

## 結構
- `frontend/` GitHub Pages 靜態黑金單頁（搜尋分析、走勢圖、長線/波段、會員自選/報告）
- `backend/` Render Node API（零依賴核心，`pg` 為 optional dependency）
- `db/schema.sql` PostgreSQL 中央資料庫（歷史 append-only）
- `render.yaml` Render Blueprint（free）
- `docs/` 盤點、架構、API、權限、部署、費用、檢查清單、測試報告

## 本機執行
```bash
cd backend && node src/server.js   # http://localhost:3000
```
無 `DATABASE_URL` 時使用 DEV 記憶體模式並於 `/health` 明示。

## 安全邊界
不連券商、不自動交易、不保證獲利；官方盤後資料標示來源與日期。
