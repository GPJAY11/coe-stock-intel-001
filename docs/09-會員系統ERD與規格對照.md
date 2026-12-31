# 09 會員系統 ERD 與規格對照（V1.0，DEV/TEST）

## 取捨說明（相容擴充，不破壞既有資料）
既有 `users` / `watchlist` / `analysis` 已有正式 TEST 資料（Neon），故不改名、不搬移：
- `users` 為 members 正規表，新增欄位 display_name、avatar_url、account_status、
  email_verified、terms_accepted_at、updated_at、last_login_at、token_version；
  另建唯讀 view `members`（member_id 對映 id）供規格名稱查詢。
- `watchlist` 不變，view `member_watchlist` 對映規格欄位名。
- 新建實表：member_profiles、member_research、member_reports、member_login_logs、
  password_reset_tokens（只存 token 的 SHA-256 hash＋到期）、token_blacklist（登出失效）。
- `task_queue` 新增 user_id、result、analysis_id。
- 密碼：維持 scrypt（Node 內建，salt 16 bytes、64 bytes 輸出、timingSafeEqual），
  不存明文；規格允許 Argon2id/bcrypt 等安全雜湊，scrypt 為同等級 KDF 且免付費套件。
  未來若要換 Argon2id，需加 hash 版本前綴並在登入時漸進升級（列入上線前清單）。

## ERD
```mermaid
erDiagram
  users ||--o| member_profiles : has
  users ||--o{ watchlist : owns
  users ||--o{ member_research : owns
  users ||--o{ member_reports : owns
  users ||--o{ analysis : owns
  users ||--o{ member_login_logs : logs
  users ||--o{ password_reset_tokens : resets
  users ||--o{ token_blacklist : revokes
  users ||--o{ task_queue : enqueues
  users ||--o{ audit_log : audited
  analysis ||--o{ prediction : has
```

## 規格六表對照
| 規格表 | 實作 | 備註 |
|---|---|---|
| members | users + view members | email UNIQUE、password_hash、暱稱/頭像/狀態/驗證/時間齊全 |
| member_profiles | 實表 | 市場/風格/風險/通知 JSONB，註冊時自動建預設 |
| member_watchlist | watchlist + view | UNIQUE(user_id,code)，含 market 預留美股 |
| member_research | 實表 | 綁 member_id，後端驗證擁有權 |
| member_reports | 實表 | 會員自存報告；系統分析另存 analysis（append-only） |
| member_login_logs | 實表 | success/failed/logout＋device_type |

## 安全設計
- JWT HS256（jti＋token_version）；登出寫 token_blacklist，之後該 token 一律 401；
  重設密碼遞增 token_version，舊 token 全部失效。
- 忘記密碼：產生 32-byte 隨機 token，只存 SHA-256 hash、30 分鐘到期、單次使用；
  回應不洩漏 Email 是否存在。DEV/TEST 免費方案未寄信（不買 Email 服務），
  本機測試可用 env `DEV_RETURN_RESET_TOKEN=true` 取得 token（公開 TEST 不得開啟）。
- Email 驗證：免費方案未寄驗證信，email_verified=false 明確標示；上線前需核准寄信服務。
- 註冊驗證：Email 格式、重複 409、密碼 ≥8 碼含英文＋數字、確認密碼、暱稱必填、條款同意必填。
- 登入限流＋失敗紀錄；管理員（ADMIN_EMAILS）與會員分離；稽核 audit_log。
- 金鑰只在後端 env；前端無 API key；SQL 參數化防 injection；前端輸出 esc() 防 XSS；
  Bearer token 非 cookie，無 CSRF 面（正式上線建議改 httpOnly cookie＋CSRF token，列清單）。
