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
