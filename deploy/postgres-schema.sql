-- DZ HOST PostgreSQL Production Schema
-- Compatible with PostgreSQL 15+

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(64) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bots (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  language VARCHAR(20) NOT NULL CHECK (language IN ('javascript', 'python')),
  entrypoint VARCHAR(255) NOT NULL DEFAULT 'index.js',
  encrypted_token TEXT NOT NULL,
  discord_bot_id VARCHAR(64),
  discord_username VARCHAR(128),
  discord_avatar_url TEXT,
  custom_avatar_path TEXT,
  status VARCHAR(24) NOT NULL DEFAULT 'stopped' CHECK (status IN ('stopped', 'running', 'restarting', 'error')),
  desired_state VARCHAR(24) NOT NULL DEFAULT 'stopped' CHECK (desired_state IN ('stopped', 'running')),
  runtime_mode VARCHAR(24) NOT NULL DEFAULT 'docker' CHECK (runtime_mode IN ('docker', 'sandbox')),
  auto_restart BOOLEAN NOT NULL DEFAULT TRUE,
  max_memory_mb INTEGER NOT NULL DEFAULT 256 CHECK (max_memory_mb BETWEEN 64 AND 4096),
  max_cpu_percent INTEGER NOT NULL DEFAULT 50 CHECK (max_cpu_percent BETWEEN 10 AND 200),
  pid INTEGER,
  container_id VARCHAR(128),
  started_at TIMESTAMPTZ,
  restart_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bots_user_id ON bots(user_id);
CREATE INDEX IF NOT EXISTS idx_bots_desired_state ON bots(desired_state);

CREATE TABLE IF NOT EXISTS bot_logs (
  id BIGSERIAL PRIMARY KEY,
  bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  stream VARCHAR(16) NOT NULL CHECK (stream IN ('stdout', 'stderr', 'system')),
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bot_logs_bot_id_created ON bot_logs(bot_id, id DESC);
