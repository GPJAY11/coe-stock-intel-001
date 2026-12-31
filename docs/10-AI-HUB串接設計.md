# 10 COE-AI-HUB-001 串接設計（設計文件，尚未串接）

原則：不覆蓋既有 AI HUB / Google Sheets 資料；獨立雲端版（Neon PostgreSQL）為股票系統
中央資料庫，AI HUB 以唯讀彙總＋任務派發方式串接，正式串接前需 Lin 核准。

## 串接面（建議）
1. 資料彙總（唯讀）：AI HUB 定期讀取本系統 admin 統計 API（/api/admin/stats，需 admin token）
   與 analysis/task_queue 彙總，不直接寫入本系統資料表。
2. 任務派發：AI HUB 以 POST /api/queue/analyze 派發分析任務，GET /api/queue/:id 查進度；
   任務結果存 task_queue.result 與 analysis（append-only，歷史不覆寫）。
3. 權限：AI HUB 使用專屬 admin 帳號 token（環境變數保管，不寫入前端/GitHub）；
   會員私人資料（watchlist/research/reports）不對 AI HUB 開放彙總以外存取。
4. 成本：rule-based AI、免費官方資料，串接不產生費用；外部 AI API 需另行核准。
5. Google Sheets / Apps Script：保留既有 AI HUB 功能，不作密碼資料庫；
   既有 Apps Script token 強制驗證與網址輪換仍為未解安全缺口（見主專案紀錄）。

## 未完成
- AI HUB 端彙總排程與儀表板未建（待核准）。
- GitHub Pages 前端未啟用（workflow 推送 403，整合權限缺 workflows）；
  前端目前由 Render 同服務提供，功能不受影響。
