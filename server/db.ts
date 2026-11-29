import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export type BotLanguage = 'javascript' | 'python';
export type BotStatus = 'stopped' | 'running' | 'restarting' | 'error';
export type DesiredState = 'stopped' | 'running';
export type RuntimeMode = 'docker' | 'sandbox';
export type LogStream = 'stdout' | 'stderr' | 'system';

export interface UserRecord {
  id: number;
  username: string;
  email: string;
  password_hash: string;
  discord_id: string | null;
  avatar_url: string | null;
  created_at: string;
}

export interface UserPublicDto {
  id: number;
  username: string;
  email: string;
  discordId: string | null;
  avatarUrl: string | null;
  createdAt: string;
}

export interface BotRecord {
  id: number;
  user_id: number;
  name: string;
  language: BotLanguage;
  entrypoint: string;
  encrypted_token: string;
  discord_bot_id: string | null;
  discord_username: string | null;
  discord_avatar_url: string | null;
  custom_avatar_path: string | null;
  status: BotStatus;
  desired_state: DesiredState;
  runtime_mode: RuntimeMode;
  auto_restart: number;
  max_memory_mb: number;
  max_cpu_percent: number;
  pid: number | null;
  container_id: string | null;
  started_at: string | null;
  restart_count: number;
  created_at: string;
  updated_at: string;
}

export interface BotPublicDto {
  id: number;
  userId: number;
  name: string;
  language: BotLanguage;
  entrypoint: string;
  hasToken: boolean;
  discordBotId: string | null;
  discordUsername: string | null;
  avatarUrl: string | null;
  status: BotStatus;
  desiredState: DesiredState;
  runtimeMode: RuntimeMode;
  autoRestart: boolean;
  maxMemoryMb: number;
  maxCpuPercent: number;
  startedAt: string | null;
  restartCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface BotLogDto {
  id: number;
  botId: number;
  stream: LogStream;
  message: string;
  createdAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'dzhost.sqlite');
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 8000;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS bots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    language TEXT NOT NULL CHECK (language IN ('javascript', 'python')),
    entrypoint TEXT NOT NULL DEFAULT 'index.js',
    encrypted_token TEXT NOT NULL,
    discord_bot_id TEXT,
    discord_username TEXT,
    discord_avatar_url TEXT,
    custom_avatar_path TEXT,
    status TEXT NOT NULL DEFAULT 'stopped' CHECK (status IN ('stopped', 'running', 'restarting', 'error')),
    desired_state TEXT NOT NULL DEFAULT 'stopped' CHECK (desired_state IN ('stopped', 'running')),
    runtime_mode TEXT NOT NULL DEFAULT 'sandbox' CHECK (runtime_mode IN ('docker', 'sandbox')),
    auto_restart INTEGER NOT NULL DEFAULT 1,
    max_memory_mb INTEGER NOT NULL DEFAULT 256,
    max_cpu_percent INTEGER NOT NULL DEFAULT 50,
    pid INTEGER,
    container_id TEXT,
    started_at TEXT,
    restart_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_bots_user_id ON bots(user_id);

  CREATE TABLE IF NOT EXISTS bot_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    stream TEXT NOT NULL CHECK (stream IN ('stdout', 'stderr', 'system')),
    message TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_bot_logs_bot_id ON bot_logs(bot_id, id DESC);

  CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS bot_ai_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    summary TEXT NOT NULL,
    files_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_bot_ai_snapshots_bot ON bot_ai_snapshots(bot_id, id DESC);

  CREATE TABLE IF NOT EXISTS bot_ai_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'model')),
    text TEXT NOT NULL,
    attachments_json TEXT,
    applied_files_json TEXT,
    snapshot_id INTEGER,
    runtime_verification_json TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_bot_ai_messages_bot ON bot_ai_messages(bot_id, user_id, id ASC);

  CREATE TABLE IF NOT EXISTS bot_ai_memories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    memory_key TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('slash', 'prefix', 'event', 'feature', 'rule')),
    title TEXT NOT NULL,
    details TEXT NOT NULL,
    file_path TEXT,
    locked INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(bot_id, memory_key)
  );

  CREATE INDEX IF NOT EXISTS idx_bot_ai_memories_bot ON bot_ai_memories(bot_id, user_id, id ASC);

  CREATE TABLE IF NOT EXISTS host_kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS host_uptime_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL CHECK (event_type IN ('boot', 'sleep_detected', 'manual_restart')),
    message TEXT NOT NULL,
    downtime_seconds INTEGER NOT NULL DEFAULT 0,
    resumed_bots INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const userColumns = db.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>;
const userColumnNames = new Set(userColumns.map((col) => col.name));
if (!userColumnNames.has('discord_id')) {
  db.exec(`ALTER TABLE users ADD COLUMN discord_id TEXT;`);
}
if (!userColumnNames.has('avatar_url')) {
  db.exec(`ALTER TABLE users ADD COLUMN avatar_url TEXT;`);
}
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_discord_id ON users(discord_id) WHERE discord_id IS NOT NULL;`);

export function toBotPublicDto(row: BotRecord): BotPublicDto {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    language: row.language,
    entrypoint: row.entrypoint,
    hasToken: Boolean(row.encrypted_token),
    discordBotId: row.discord_bot_id,
    discordUsername: row.discord_username,
    avatarUrl: row.custom_avatar_path || row.discord_avatar_url || null,
    status: row.status,
    desiredState: row.desired_state,
    runtimeMode: row.runtime_mode,
    autoRestart: row.auto_restart === 1,
    maxMemoryMb: row.max_memory_mb,
    maxCpuPercent: row.max_cpu_percent,
    startedAt: row.started_at,
    restartCount: row.restart_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toUserPublicDto(user: UserRecord): UserPublicDto {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    discordId: user.discord_id ?? null,
    avatarUrl: user.avatar_url ?? null,
    createdAt: user.created_at,
  };
}

export function findUserByEmail(email: string): UserRecord | undefined {
  const stmt = db.prepare('SELECT * FROM users WHERE email = ?');
  return stmt.get(email.toLowerCase().trim()) as UserRecord | undefined;
}

export function findUserByDiscordId(discordId: string): UserRecord | undefined {
  const stmt = db.prepare('SELECT * FROM users WHERE discord_id = ?');
  return stmt.get(discordId.trim()) as UserRecord | undefined;
}

export function findUserById(id: number): UserRecord | undefined {
  const stmt = db.prepare('SELECT * FROM users WHERE id = ?');
  return stmt.get(id) as UserRecord | undefined;
}

export function createUser(username: string, email: string, passwordHash: string): UserRecord {
  const stmt = db.prepare(
    'INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?) RETURNING *'
  );
  return stmt.get(username.trim(), email.toLowerCase().trim(), passwordHash) as unknown as UserRecord;
}

export function upsertDiscordUser(input: {
  discordId: string;
  username: string;
  email: string | null;
  emailVerified: boolean;
  avatarUrl: string | null;
}): UserRecord {
  const cleanDiscordId = input.discordId.trim();
  const cleanUsername = input.username.trim() || `DiscordUser_${cleanDiscordId.slice(-4)}`;
  const normalizedEmail = input.email ? input.email.toLowerCase().trim() : null;

  const existingByDiscord = findUserByDiscordId(cleanDiscordId);
  if (existingByDiscord) {
    const nextEmail =
      input.emailVerified && normalizedEmail && !findUserByEmailConflicts(normalizedEmail, existingByDiscord.id)
        ? normalizedEmail
        : existingByDiscord.email;
    return db
      .prepare(
        `UPDATE users
         SET username = ?, email = ?, avatar_url = ?
         WHERE id = ?
         RETURNING *`
      )
      .get(cleanUsername, nextEmail, input.avatarUrl, existingByDiscord.id) as unknown as UserRecord;
  }

  if (input.emailVerified && normalizedEmail) {
    const existingByEmail = findUserByEmail(normalizedEmail);
    if (existingByEmail && (!existingByEmail.discord_id || existingByEmail.discord_id === cleanDiscordId)) {
      return db
        .prepare(
          `UPDATE users
           SET discord_id = ?, avatar_url = COALESCE(?, avatar_url), username = ?
           WHERE id = ?
           RETURNING *`
        )
        .get(cleanDiscordId, input.avatarUrl, cleanUsername, existingByEmail.id) as unknown as UserRecord;
    }
  }

  const fallbackEmail =
    normalizedEmail && !findUserByEmail(normalizedEmail)
      ? normalizedEmail
      : `discord_${cleanDiscordId}@discord.dzhost.local`;

  return db
    .prepare(
      `INSERT INTO users (username, email, password_hash, discord_id, avatar_url)
       VALUES (?, ?, '!discord-oauth-only!', ?, ?)
       RETURNING *`
    )
    .get(cleanUsername, fallbackEmail, cleanDiscordId, input.avatarUrl) as unknown as UserRecord;
}

function findUserByEmailConflicts(email: string, excludeUserId: number): boolean {
  const row = db
    .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
    .get(email.toLowerCase().trim(), excludeUserId) as { id: number } | undefined;
  return Boolean(row);
}

export function createUserSessionRecord(
  userId: number,
  tokenHash: string,
  expiresAtMs: number
): void {
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)').run(
    userId,
    tokenHash,
    expiresAtMs
  );
}

export function findValidSessionUser(tokenHash: string): UserRecord | undefined {
  const stmt = db.prepare(`
    SELECT u.* FROM sessions s
    INNER JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `);
  return stmt.get(tokenHash, Date.now()) as UserRecord | undefined;
}

export function deleteSessionByHash(tokenHash: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function listBotsByUser(userId: number): BotRecord[] {
  const stmt = db.prepare('SELECT * FROM bots WHERE user_id = ? ORDER BY id DESC');
  return stmt.all(userId) as unknown as BotRecord[];
}

export function countBotsByUser(userId: number): number {
  const stmt = db.prepare('SELECT COUNT(*) as total FROM bots WHERE user_id = ?');
  const row = stmt.get(userId) as { total: number } | undefined;
  return row ? Number(row.total) : 0;
}

export function getBotForUser(botId: number, userId: number): BotRecord | undefined {
  const stmt = db.prepare('SELECT * FROM bots WHERE id = ? AND user_id = ?');
  return stmt.get(botId, userId) as BotRecord | undefined;
}

export function getBotById(botId: number): BotRecord | undefined {
  const stmt = db.prepare('SELECT * FROM bots WHERE id = ?');
  return stmt.get(botId) as BotRecord | undefined;
}

export function getBotsToAutoResume(): BotRecord[] {
  const stmt = db.prepare("SELECT * FROM bots WHERE desired_state = 'running'");
  return stmt.all() as unknown as BotRecord[];
}

export function createBotRecord(input: {
  userId: number;
  name: string;
  language: BotLanguage;
  entrypoint: string;
  encryptedToken: string;
  discordBotId?: string | null;
  discordUsername?: string | null;
  discordAvatarUrl?: string | null;
  customAvatarPath?: string | null;
  runtimeMode: RuntimeMode;
  maxMemoryMb: number;
  maxCpuPercent: number;
}): BotRecord {
  const stmt = db.prepare(`
    INSERT INTO bots (
      user_id, name, language, entrypoint, encrypted_token,
      discord_bot_id, discord_username, discord_avatar_url, custom_avatar_path,
      runtime_mode, max_memory_mb, max_cpu_percent
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING *
  `);
  return stmt.get(
    input.userId,
    input.name,
    input.language,
    input.entrypoint,
    input.encryptedToken,
    input.discordBotId ?? null,
    input.discordUsername ?? null,
    input.discordAvatarUrl ?? null,
    input.customAvatarPath ?? null,
    input.runtimeMode,
    input.maxMemoryMb,
    input.maxCpuPercent
  ) as unknown as BotRecord;
}

export function updateBotRuntimeState(
  botId: number,
  fields: {
    status?: BotStatus;
    desiredState?: DesiredState;
    runtimeMode?: RuntimeMode;
    pid?: number | null;
    containerId?: string | null;
    startedAt?: string | null;
    restartCount?: number;
  }
): void {
  const sets: string[] = ["updated_at = datetime('now')"];
  const values: (string | number | null)[] = [];

  if (fields.status !== undefined) {
    sets.push('status = ?');
    values.push(fields.status);
  }
  if (fields.desiredState !== undefined) {
    sets.push('desired_state = ?');
    values.push(fields.desiredState);
  }
  if (fields.runtimeMode !== undefined) {
    sets.push('runtime_mode = ?');
    values.push(fields.runtimeMode);
  }
  if (fields.pid !== undefined) {
    sets.push('pid = ?');
    values.push(fields.pid);
  }
  if (fields.containerId !== undefined) {
    sets.push('container_id = ?');
    values.push(fields.containerId);
  }
  if (fields.startedAt !== undefined) {
    sets.push('started_at = ?');
    values.push(fields.startedAt);
  }
  if (fields.restartCount !== undefined) {
    sets.push('restart_count = ?');
    values.push(fields.restartCount);
  }

  values.push(botId);
  const stmt = db.prepare(`UPDATE bots SET ${sets.join(', ')} WHERE id = ?`);
  stmt.run(...values);
}

export function updateBotConfig(
  botId: number,
  userId: number,
  fields: {
    name?: string;
    entrypoint?: string;
    language?: BotLanguage;
    encryptedToken?: string;
    discordBotId?: string | null;
    discordUsername?: string | null;
    discordAvatarUrl?: string | null;
    customAvatarPath?: string | null;
    autoRestart?: boolean;
    maxMemoryMb?: number;
    maxCpuPercent?: number;
  }
): BotRecord | undefined {
  const sets: string[] = ["updated_at = datetime('now')"];
  const values: (string | number | null)[] = [];

  if (fields.name !== undefined) {
    sets.push('name = ?');
    values.push(fields.name);
  }
  if (fields.entrypoint !== undefined) {
    sets.push('entrypoint = ?');
    values.push(fields.entrypoint);
  }
  if (fields.language !== undefined) {
    sets.push('language = ?');
    values.push(fields.language);
  }
  if (fields.encryptedToken !== undefined) {
    sets.push('encrypted_token = ?');
    values.push(fields.encryptedToken);
  }
  if (fields.discordBotId !== undefined) {
    sets.push('discord_bot_id = ?');
    values.push(fields.discordBotId);
  }
  if (fields.discordUsername !== undefined) {
    sets.push('discord_username = ?');
    values.push(fields.discordUsername);
  }
  if (fields.discordAvatarUrl !== undefined) {
    sets.push('discord_avatar_url = ?');
    values.push(fields.discordAvatarUrl);
  }
  if (fields.customAvatarPath !== undefined) {
    sets.push('custom_avatar_path = ?');
    values.push(fields.customAvatarPath);
  }
  if (fields.autoRestart !== undefined) {
    sets.push('auto_restart = ?');
    values.push(fields.autoRestart ? 1 : 0);
  }
  if (fields.maxMemoryMb !== undefined) {
    sets.push('max_memory_mb = ?');
    values.push(fields.maxMemoryMb);
  }
  if (fields.maxCpuPercent !== undefined) {
    sets.push('max_cpu_percent = ?');
    values.push(fields.maxCpuPercent);
  }

  values.push(botId, userId);
  const stmt = db.prepare(
    `UPDATE bots SET ${sets.join(', ')} WHERE id = ? AND user_id = ? RETURNING *`
  );
  return stmt.get(...values) as BotRecord | undefined;
}

export function deleteBotForUser(botId: number, userId: number): boolean {
  const stmt = db.prepare('DELETE FROM bots WHERE id = ? AND user_id = ?');
  const res = stmt.run(botId, userId);
  return res.changes > 0;
}

export function appendBotLog(botId: number, stream: LogStream, message: string): BotLogDto {
  const stmt = db.prepare(
    'INSERT INTO bot_logs (bot_id, stream, message) VALUES (?, ?, ?) RETURNING *'
  );
  const row = stmt.get(botId, stream, message.slice(0, 4000)) as {
    id: number;
    bot_id: number;
    stream: LogStream;
    message: string;
    created_at: string;
  };

  // Prune old logs beyond 600 entries per bot
  db.prepare(
    `DELETE FROM bot_logs WHERE bot_id = ? AND id NOT IN (
      SELECT id FROM bot_logs WHERE bot_id = ? ORDER BY id DESC LIMIT 600
    )`
  ).run(botId, botId);

  return {
    id: row.id,
    botId: row.bot_id,
    stream: row.stream,
    message: row.message,
    createdAt: row.created_at,
  };
}

export function getBotLogs(botId: number, limit = 200): BotLogDto[] {
  const stmt = db.prepare(
    'SELECT id, bot_id, stream, message, created_at FROM bot_logs WHERE bot_id = ? ORDER BY id DESC LIMIT ?'
  );
  const rows = stmt.all(botId, limit) as {
    id: number;
    bot_id: number;
    stream: LogStream;
    message: string;
    created_at: string;
  }[];
  return rows.reverse().map((r) => ({
    id: r.id,
    botId: r.bot_id,
    stream: r.stream,
    message: r.message,
    createdAt: r.created_at,
  }));
}

export function clearBotLogs(botId: number): void {
  db.prepare('DELETE FROM bot_logs WHERE bot_id = ?').run(botId);
}

export interface BotAiSnapshotEntry {
  path: string;
  existed: boolean;
  previousContent: string | null;
}

export function saveBotAiSnapshot(
  botId: number,
  userId: number,
  summary: string,
  entries: BotAiSnapshotEntry[]
): number {
  const row = db
    .prepare(
      'INSERT INTO bot_ai_snapshots (bot_id, user_id, summary, files_json) VALUES (?, ?, ?, ?) RETURNING id'
    )
    .get(botId, userId, summary.slice(0, 500), JSON.stringify(entries)) as { id: number };

  // Keep only latest 15 snapshots per bot
  db.prepare(
    `DELETE FROM bot_ai_snapshots WHERE bot_id = ? AND id NOT IN (
      SELECT id FROM bot_ai_snapshots WHERE bot_id = ? ORDER BY id DESC LIMIT 15
    )`
  ).run(botId, botId);

  return row.id;
}

export function getBotAiSnapshot(
  snapshotId: number,
  botId: number,
  userId: number
): { id: number; summary: string; entries: BotAiSnapshotEntry[]; createdAt: string } | undefined {
  const row = db
    .prepare(
      'SELECT id, summary, files_json, created_at FROM bot_ai_snapshots WHERE id = ? AND bot_id = ? AND user_id = ?'
    )
    .get(snapshotId, botId, userId) as
    | { id: number; summary: string; files_json: string; created_at: string }
    | undefined;
  if (!row) return undefined;
  return {
    id: row.id,
    summary: row.summary,
    entries: JSON.parse(row.files_json) as BotAiSnapshotEntry[],
    createdAt: row.created_at,
  };
}

export function deleteBotAiSnapshot(snapshotId: number, botId: number, userId: number): void {
  db.prepare('DELETE FROM bot_ai_snapshots WHERE id = ? AND bot_id = ? AND user_id = ?').run(
    snapshotId,
    botId,
    userId
  );
}

export type AiMemoryKind = 'slash' | 'prefix' | 'event' | 'feature' | 'rule';

export interface BotAiMessageDto {
  id: number;
  botId: number;
  role: 'user' | 'model';
  text: string;
  attachments: Array<{
    name: string;
    mimeType: string;
    size: number;
    kind: 'image' | 'file';
  }>;
  appliedFiles: Array<{
    path: string;
    action: 'created' | 'updated';
    description: string;
  }>;
  snapshotId: number | null;
  runtimeVerification: {
    verifiedRunning: boolean;
    status: BotStatus;
    diagnostic: string | null;
    recentLogs: string[];
  } | null;
  createdAt: string;
}

export interface BotAiMemoryDto {
  id: number;
  botId: number;
  memoryKey: string;
  kind: AiMemoryKind;
  title: string;
  details: string;
  filePath: string | null;
  locked: boolean;
  createdAt: string;
  updatedAt: string;
}

function safeJsonParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function listBotAiMessages(botId: number, userId: number): BotAiMessageDto[] {
  const rows = db
    .prepare(
      `SELECT id, bot_id, role, text, attachments_json, applied_files_json, snapshot_id, runtime_verification_json, created_at
       FROM bot_ai_messages
       WHERE bot_id = ? AND user_id = ?
       ORDER BY id ASC`
    )
    .all(botId, userId) as Array<{
    id: number;
    bot_id: number;
    role: 'user' | 'model';
    text: string;
    attachments_json: string | null;
    applied_files_json: string | null;
    snapshot_id: number | null;
    runtime_verification_json: string | null;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    botId: r.bot_id,
    role: r.role,
    text: r.text,
    attachments: safeJsonParse(r.attachments_json, []),
    appliedFiles: safeJsonParse(r.applied_files_json, []),
    snapshotId: r.snapshot_id,
    runtimeVerification: safeJsonParse(r.runtime_verification_json, null),
    createdAt: r.created_at,
  }));
}

export function appendBotAiMessage(input: {
  botId: number;
  userId: number;
  role: 'user' | 'model';
  text: string;
  attachments?: Array<{
    name: string;
    mimeType: string;
    size: number;
    kind: 'image' | 'file';
  }>;
  appliedFiles?: Array<{
    path: string;
    action: 'created' | 'updated';
    description: string;
  }>;
  snapshotId?: number | null;
  runtimeVerification?: {
    verifiedRunning: boolean;
    status: BotStatus;
    diagnostic: string | null;
    recentLogs: string[];
  } | null;
}): BotAiMessageDto {
  const row = db
    .prepare(
      `INSERT INTO bot_ai_messages (
        bot_id, user_id, role, text, attachments_json, applied_files_json, snapshot_id, runtime_verification_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id, bot_id, role, text, attachments_json, applied_files_json, snapshot_id, runtime_verification_json, created_at`
    )
    .get(
      input.botId,
      input.userId,
      input.role,
      input.text,
      input.attachments && input.attachments.length > 0 ? JSON.stringify(input.attachments) : null,
      input.appliedFiles && input.appliedFiles.length > 0 ? JSON.stringify(input.appliedFiles) : null,
      input.snapshotId ?? null,
      input.runtimeVerification ? JSON.stringify(input.runtimeVerification) : null
    ) as {
    id: number;
    bot_id: number;
    role: 'user' | 'model';
    text: string;
    attachments_json: string | null;
    applied_files_json: string | null;
    snapshot_id: number | null;
    runtime_verification_json: string | null;
    created_at: string;
  };

  return {
    id: row.id,
    botId: row.bot_id,
    role: row.role,
    text: row.text,
    attachments: safeJsonParse(row.attachments_json, []),
    appliedFiles: safeJsonParse(row.applied_files_json, []),
    snapshotId: row.snapshot_id,
    runtimeVerification: safeJsonParse(row.runtime_verification_json, null),
    createdAt: row.created_at,
  };
}

export function deleteBotAiMessage(messageId: number, botId: number, userId: number): boolean {
  const res = db
    .prepare('DELETE FROM bot_ai_messages WHERE id = ? AND bot_id = ? AND user_id = ?')
    .run(messageId, botId, userId);
  return res.changes > 0;
}

export function clearBotAiMessages(botId: number, userId: number): void {
  db.prepare('DELETE FROM bot_ai_messages WHERE bot_id = ? AND user_id = ?').run(botId, userId);
}

export function listBotAiMemories(botId: number, userId: number): BotAiMemoryDto[] {
  const rows = db
    .prepare(
      `SELECT id, bot_id, memory_key, kind, title, details, file_path, locked, created_at, updated_at
       FROM bot_ai_memories
       WHERE bot_id = ? AND user_id = ?
       ORDER BY id ASC`
    )
    .all(botId, userId) as Array<{
    id: number;
    bot_id: number;
    memory_key: string;
    kind: AiMemoryKind;
    title: string;
    details: string;
    file_path: string | null;
    locked: number;
    created_at: string;
    updated_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    botId: r.bot_id,
    memoryKey: r.memory_key,
    kind: r.kind,
    title: r.title,
    details: r.details,
    filePath: r.file_path,
    locked: r.locked === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function upsertBotAiMemory(input: {
  botId: number;
  userId: number;
  memoryKey: string;
  kind: AiMemoryKind;
  title: string;
  details: string;
  filePath?: string | null;
  locked?: boolean;
}): BotAiMemoryDto {
  const lockedInt = input.locked === false ? 0 : 1;
  const row = db
    .prepare(
      `INSERT INTO bot_ai_memories (
        bot_id, user_id, memory_key, kind, title, details, file_path, locked
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(bot_id, memory_key) DO UPDATE SET
        kind = excluded.kind,
        title = excluded.title,
        details = CASE WHEN length(excluded.details) > 0 THEN excluded.details ELSE bot_ai_memories.details END,
        file_path = COALESCE(excluded.file_path, bot_ai_memories.file_path),
        updated_at = datetime('now')
      RETURNING id, bot_id, memory_key, kind, title, details, file_path, locked, created_at, updated_at`
    )
    .get(
      input.botId,
      input.userId,
      input.memoryKey.slice(0, 120),
      input.kind,
      input.title.slice(0, 160),
      input.details.slice(0, 600),
      input.filePath ? input.filePath.slice(0, 260) : null,
      lockedInt
    ) as {
    id: number;
    bot_id: number;
    memory_key: string;
    kind: AiMemoryKind;
    title: string;
    details: string;
    file_path: string | null;
    locked: number;
    created_at: string;
    updated_at: string;
  };

  return {
    id: row.id,
    botId: row.bot_id,
    memoryKey: row.memory_key,
    kind: row.kind,
    title: row.title,
    details: row.details,
    filePath: row.file_path,
    locked: row.locked === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function deleteBotAiMemory(memoryId: number, botId: number, userId: number): boolean {
  const res = db
    .prepare('DELETE FROM bot_ai_memories WHERE id = ? AND bot_id = ? AND user_id = ?')
    .run(memoryId, botId, userId);
  return res.changes > 0;
}

export type HostUptimeEventType = 'boot' | 'sleep_detected' | 'manual_restart';

export interface HostUptimeEventDto {
  id: number;
  eventType: HostUptimeEventType;
  message: string;
  downtimeSeconds: number;
  resumedBots: number;
  createdAt: string;
}

export function getHostKv(key: string): string | null {
  const row = db.prepare('SELECT value FROM host_kv WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : null;
}

export function setHostKv(key: string, value: string): void {
  db.prepare(
    `INSERT INTO host_kv (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(key, value);
}

export function recordHostUptimeEvent(input: {
  eventType: HostUptimeEventType;
  message: string;
  downtimeSeconds?: number;
  resumedBots?: number;
}): HostUptimeEventDto {
  const row = db
    .prepare(
      `INSERT INTO host_uptime_events (event_type, message, downtime_seconds, resumed_bots)
       VALUES (?, ?, ?, ?)
       RETURNING id, event_type, message, downtime_seconds, resumed_bots, created_at`
    )
    .get(
      input.eventType,
      input.message.slice(0, 400),
      Math.max(0, Math.floor(input.downtimeSeconds ?? 0)),
      Math.max(0, Math.floor(input.resumedBots ?? 0))
    ) as {
    id: number;
    event_type: HostUptimeEventType;
    message: string;
    downtime_seconds: number;
    resumed_bots: number;
    created_at: string;
  };

  db.prepare(
    `DELETE FROM host_uptime_events
     WHERE id NOT IN (SELECT id FROM host_uptime_events ORDER BY id DESC LIMIT 100)`
  ).run();

  return {
    id: row.id,
    eventType: row.event_type,
    message: row.message,
    downtimeSeconds: row.downtime_seconds,
    resumedBots: row.resumed_bots,
    createdAt: row.created_at,
  };
}

export function listHostUptimeEvents(limit = 20): HostUptimeEventDto[] {
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT id, event_type, message, downtime_seconds, resumed_bots, created_at
       FROM host_uptime_events
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(safeLimit) as Array<{
    id: number;
    event_type: HostUptimeEventType;
    message: string;
    downtime_seconds: number;
    resumed_bots: number;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    eventType: r.event_type,
    message: r.message,
    downtimeSeconds: r.downtime_seconds,
    resumedBots: r.resumed_bots,
    createdAt: r.created_at,
  }));
}

