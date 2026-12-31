# 03 API 文件

Base URL：本機 `http://localhost:3000`；Render 部署後為服務網址。前端 `frontend/config.js` 設定 `COE_API_BASE`。

| 方法 | 路徑 | 權限 | 說明 |
|---|---|---|---|
| GET | `/health` | 公開 | 服務、DB 模式、AI provider、安全旗標 |
| GET | `/api/search?q=` | 公開 | 代號/名稱搜尋（上市+上櫃） |
| GET | `/api/analyze?q=2330` | 公開（登入則存個人報告） | 即時抓官方盤後資料分析並存 DB |
| POST | `/api/auth/register` | 公開 | `{email,password}` → JWT；ADMIN_EMAILS 內為 admin |
| POST | `/api/auth/login` | 公開 | 登入 → JWT |
| GET | `/api/auth/me` | member+ | 目前使用者 |
| GET/POST/DELETE | `/api/watchlist` | member+ | 自選股 CRUD（DELETE `?code=`） |
| GET | `/api/reports` | member+ | 自己的歷史分析（不覆寫） |
| GET | `/api/admin/stats` | admin | 用量統計 |

## analyze 回傳重點
`report`: code/name/market/exchange/currency、tradeDate、close、changePct、history（近180日）、
indicators（MA20/60/120、RSI14、波動、回撤、支撐/壓力、量比）、returns（1/3/6/12月）、
fundamentals（PE/殖利率/PB/資料日/來源）、scores.long/swing（總分+逐項依據）、
scenarios（3/6月保守/中性/樂觀+假設，無機率）、stopLossReference、completeness、
source、dataNotice、riskNotice、ai（model/version/summary/note）、generatedAt。
另含 `analysisId`、`savedTo`（postgresql 或 memory-dev）。

## 錯誤
400 輸入錯誤、401 未登入/密碼錯誤、403 非管理者、404 查無股票、409 Email 已註冊、
422 官方歷史資料不足、429 rate limit、500 來源異常（中文訊息）。

## Rate limit（預設/分鐘/IP）
analyze 30、auth 20、search 60；env 可調。

## 會員系統 V1.0 新增 API（2026-12-31）
| 方法 | 路徑 | 權限 | 說明 |
|---|---|---|---|
| POST | `/api/auth/register` | 公開 | `{email,password,confirmPassword,displayName,termsAccepted}`；密碼≥8含英文+數字 |
| POST | `/api/auth/logout` | member+ | token 寫入黑名單失效 |
| POST | `/api/auth/forgot` | 公開 | 產生重設 token（hash 存 DB、30 分鐘）；免費方案未寄信，DEV 本機 env 才回傳 token |
| POST | `/api/auth/reset` | 公開 | `{token,newPassword}`；舊 token 全部失效 |
| GET/PUT | `/api/member/profile` | member+ | 個人中心：暱稱/頭像/市場/風格/風險/通知 |
| GET/POST/DELETE | `/api/member/research` | member+ | 個人研究紀錄（DELETE `?id=`，僅本人） |
| GET/POST | `/api/member/reports` | member+ | 會員自存報告 |
| POST | `/api/queue/analyze` | 公開/會員 | 加入 AI 分析佇列，回 202 + taskId |
| GET | `/api/queue/:id` | 任務擁有者/admin（訪客任務公開查） | 佇列進度與結果摘要 |
| GET | `/api/admin/members` | admin | 會員清單（不含密碼雜湊） |

analyze report 新增：`chip`（三大法人買賣超，TWSE T86 / TPEx 3insti，股）、
`mopsRevenue`（MOPS 月營收 t187ap05，千元、月增/年增）、
`majorNews`（MOPS 重大訊息 t187ap04，近期主旨）；缺失時 status=missing/empty 明確標示，不編造。
