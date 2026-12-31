-- COE-STOCK-INTEL-001 PostgreSQL schema (DEV/TEST)
-- History/prediction rows are append-only: never UPDATE analysis/prediction in place.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member','admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS stock_master (
  code TEXT NOT NULL, market TEXT NOT NULL DEFAULT 'TW', exchange TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'TWD', name TEXT NOT NULL, industry TEXT,
  source TEXT, data_date DATE, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (market, exchange, code)
);
CREATE TABLE IF NOT EXISTS market_prices (
  code TEXT NOT NULL, market TEXT NOT NULL DEFAULT 'TW', exchange TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'TWD', trade_date DATE NOT NULL,
  open NUMERIC, high NUMERIC, low NUMERIC, close NUMERIC, volume BIGINT, turnover NUMERIC,
  source TEXT, fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (market, exchange, code, trade_date)
);
CREATE TABLE IF NOT EXISTS fundamentals (
  code TEXT NOT NULL, market TEXT NOT NULL DEFAULT 'TW', exchange TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'TWD', data_date DATE NOT NULL,
  pe NUMERIC, dividend_yield NUMERIC, pb NUMERIC, eps NUMERIC, revenue NUMERIC,
  source TEXT, fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (market, exchange, code, data_date)
);
CREATE TABLE IF NOT EXISTS technical (
  code TEXT NOT NULL, market TEXT NOT NULL DEFAULT 'TW', exchange TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'TWD', trade_date DATE NOT NULL,
  ma20 NUMERIC, ma60 NUMERIC, ma120 NUMERIC, rsi14 NUMERIC, volatility NUMERIC,
  source TEXT, computed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (market, exchange, code, trade_date)
);
CREATE TABLE IF NOT EXISTS chip (
  code TEXT NOT NULL, market TEXT NOT NULL DEFAULT 'TW', exchange TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'TWD', trade_date DATE NOT NULL,
  foreign_net BIGINT, trust_net BIGINT, dealer_net BIGINT, margin_balance BIGINT,
  source TEXT, fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (market, exchange, code, trade_date)
);
CREATE TABLE IF NOT EXISTS news (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT, market TEXT NOT NULL DEFAULT 'TW', exchange TEXT, currency TEXT NOT NULL DEFAULT 'TWD',
  title TEXT NOT NULL, summary TEXT, url TEXT, source TEXT, published_at TIMESTAMPTZ,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS watchlist (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL, name TEXT, market TEXT NOT NULL DEFAULT 'TW',
  exchange TEXT NOT NULL DEFAULT 'TWSE/TPEx', currency TEXT NOT NULL DEFAULT 'TWD',
  note_private TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, code)
);
CREATE TABLE IF NOT EXISTS analysis (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  code TEXT NOT NULL, name TEXT, market TEXT NOT NULL DEFAULT 'TW', exchange TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'TWD', trade_date DATE, close NUMERIC,
  long_score NUMERIC, swing_score NUMERIC, completeness INT,
  source TEXT, model_name TEXT, model_version TEXT, report_json JSONB NOT NULL,
  risk_notice TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_analysis_user_time ON analysis(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_analysis_code_time ON analysis(code, created_at DESC);
CREATE TABLE IF NOT EXISTS prediction (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id UUID REFERENCES analysis(id), code TEXT NOT NULL,
  market TEXT NOT NULL DEFAULT 'TW', exchange TEXT, currency TEXT NOT NULL DEFAULT 'TWD',
  horizon_months INT NOT NULL, conservative NUMERIC, neutral NUMERIC, optimistic NUMERIC,
  basis TEXT, model_name TEXT, model_version TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS daily_report (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_date DATE NOT NULL, market TEXT NOT NULL DEFAULT 'TW', currency TEXT NOT NULL DEFAULT 'TWD',
  content_json JSONB NOT NULL, source TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (report_date, market)
);
CREATE TABLE IF NOT EXISTS task_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_type TEXT NOT NULL, code TEXT, status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','running','success','failed')),
  attempts INT NOT NULL DEFAULT 0, error TEXT, payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS model_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL, model TEXT, version TEXT, purpose TEXT,
  input_tokens INT, output_tokens INT, cost_usd NUMERIC NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS query_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  query_text TEXT, code TEXT, ok BOOLEAN NOT NULL, duration_ms INT, error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL, detail JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ===== Member system V1.0 (compatible extension; users remains canonical members table) =====
ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS member_profiles (
  member_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  preferred_market TEXT NOT NULL DEFAULT 'TW',
  investment_style TEXT NOT NULL DEFAULT 'long-term',
  risk_preference TEXT NOT NULL DEFAULT 'balanced',
  notification_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS member_research (
  research_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stock_code TEXT NOT NULL, stock_name TEXT, market TEXT NOT NULL DEFAULT 'TW',
  research_type TEXT NOT NULL DEFAULT 'note', research_content TEXT NOT NULL,
  analysis_date DATE, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_member_research_member ON member_research(member_id, created_at DESC);
CREATE TABLE IF NOT EXISTS member_reports (
  report_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_title TEXT NOT NULL, report_content JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_member_reports_member ON member_reports(member_id, created_at DESC);
CREATE TABLE IF NOT EXISTS member_login_logs (
  log_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID REFERENCES users(id) ON DELETE SET NULL,
  email TEXT, login_time TIMESTAMPTZ NOT NULL DEFAULT now(),
  login_status TEXT NOT NULL CHECK (login_status IN ('success','failed','logout')),
  device_type TEXT
);
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS token_blacklist (
  jti TEXT PRIMARY KEY, member_id UUID REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE task_queue ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE task_queue ADD COLUMN IF NOT EXISTS result JSONB;
ALTER TABLE task_queue ADD COLUMN IF NOT EXISTS analysis_id UUID;
-- Spec-name views (read mapping; writes go through users/watchlist to preserve existing data)
CREATE OR REPLACE VIEW members AS
  SELECT id AS member_id, email, password_hash, display_name, avatar_url, account_status,
         email_verified, role, created_at, updated_at, last_login_at FROM users;
CREATE OR REPLACE VIEW member_watchlist AS
  SELECT id AS watchlist_id, user_id AS member_id, code AS stock_code, name AS stock_name,
         market, created_at FROM watchlist;
