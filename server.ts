import dotenv from 'dotenv';
dotenv.config();

import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { WebSocket, WebSocketServer } from 'ws';
import {
  encryptToken,
  decryptToken,
  generateOpaqueSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
  verifySessionToken,
  type SessionPayload,
} from './server/crypto.ts';
import {
  appendBotAiMessage,
  clearBotAiMessages,
  clearBotLogs,
  countBotsByUser,
  createBotRecord,
  createUser,
  createUserSessionRecord,
  deleteBotAiMemory,
  deleteBotAiMessage,
  deleteBotForUser,
  deleteSessionByHash,
  findUserByEmail,
  findUserById,
  findValidSessionUser,
  getBotForUser,
  getBotLogs,
  listBotAiMemories,
  listBotAiMessages,
  listBotsByUser,
  toBotPublicDto,
  toUserPublicDto,
  updateBotConfig,
  upsertBotAiMemory,
  upsertDiscordUser,
  type AiMemoryKind,
  type BotLanguage,
  type UserRecord,
} from './server/db.ts';
import {
  buildDiscordInviteUrl,
  exchangeDiscordOAuthCode,
  fetchDiscordBotProfile,
  fetchDiscordOAuthUser,
  updateDiscordBotProfile,
} from './server/discord.ts';
import {
  deleteWorkspaceEntry,
  exportWorkspaceToZipBuffer,
  extractZipToWorkspace,
  getBotWorkspaceDir,
  getStarterFiles,
  listWorkspaceFiles,
  readAvatarAsDataUri,
  readWorkspaceFile,
  removeBotWorkspaceDir,
  saveAvatarUpload,
  UPLOADS_ROOT,
  writeWorkspaceFile,
} from './server/files.ts';
import { botSupervisor } from './server/runner.ts';
import {
  generateAndApplyBotFiles,
  chatWithBotAi,
  syncWorkspaceMemories,
  undoBotAiSnapshot,
  type AiChatAttachment,
  type AiThinkingMode,
} from './server/ai.ts';
import {
  aiCoordinator,
  AiQueueError,
  buildStatelessAiCacheKey,
} from './server/aiQueue.ts';
import { appendBotLog } from './server/db.ts';

interface AuthRequest extends Request {
  auth?: SessionPayload;
  authToken?: string;
}

const PORT = Number(process.env.PORT || 3000);
const MAX_BOTS_PER_USER = Number(process.env.MAX_BOTS_PER_USER || 10);
const SESSION_COOKIE_NAME = 'dzhost_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_TTL_SEC = 30 * 24 * 60 * 60;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15MB max per upload
  },
});

const aiUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 8 * 1024 * 1024, // 8MB max per AI attachment
    files: 6,
  },
});

function handleAiUpload(req: Request, res: Response, next: NextFunction): void {
  if (req.is('multipart/form-data')) {
    aiUpload.array('attachments', 6)(req, res, (err) => {
      if (err) {
        const msg =
          err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
            ? 'حجم أحد الملفات المرفقة يتجاوز الحد المسموح (8 ميجابايت).'
            : err instanceof multer.MulterError && err.code === 'LIMIT_FILE_COUNT'
            ? 'الحد الأقصى للمرفقات هو 6 ملفات في الرسالة الواحدة.'
            : 'تعذر قراءة الملفات المرفقة.';
        res.status(400).json({ error: msg });
        return;
      }
      next();
    });
    return;
  }
  next();
}

const app = express();
app.use(express.json({ limit: '4mb' }));

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function setSessionCookie(res: Response, token: string): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_TTL_SEC}; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}

function clearSessionCookie(res: Response): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}

function issuePersistentSession(res: Response, user: UserRecord): string {
  const token = generateOpaqueSessionToken();
  const tokenHash = hashSessionToken(token);
  createUserSessionRecord(user.id, tokenHash, Date.now() + SESSION_TTL_MS);
  setSessionCookie(res, token);
  return token;
}

function resolveAuthSession(token: string): SessionPayload | null {
  if (!token || token.length < 16) return null;
  const user = findValidSessionUser(hashSessionToken(token));
  if (user) {
    return {
      userId: user.id,
      email: user.email,
      username: user.username,
      exp: Date.now() + SESSION_TTL_MS,
    };
  }
  return verifySessionToken(token);
}

function isTrustedCookieMutation(req: Request): boolean {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
    return true;
  }
  if (req.headers['x-requested-with'] === 'DZHost-Client') {
    return true;
  }
  const origin = req.headers.origin;
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  if (origin && expectedHost) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === expectedHost) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  let token: string | null = null;
  let viaCookie = false;

  if (header && header.startsWith('Bearer ')) {
    token = header.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      token = cookies[SESSION_COOKIE_NAME];
      viaCookie = true;
    }
  }

  if (!token) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول للمتابعة.' });
    return;
  }

  if (viaCookie && !isTrustedCookieMutation(req)) {
    res.status(403).json({ error: 'طلب غير موثوق المصدر.' });
    return;
  }

  const payload = resolveAuthSession(token);
  if (!payload) {
    if (viaCookie) {
      clearSessionCookie(res);
    }
    res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً.' });
    return;
  }
  req.auth = payload;
  req.authToken = token;
  next();
}

function parseIdParam(raw: string | string[] | undefined): number | null {
  const str = Array.isArray(raw) ? raw[0] : raw;
  if (!str || !/^\d+$/.test(str)) return null;
  const num = Number(str);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

// ---------- HEALTH CHECK ----------

app.get('/api/health', (req: Request, res: Response) => {
  const ua = String(req.headers['user-agent'] || '').toLowerCase();
  const isSelfTest =
    req.query.source === 'self-test' || req.headers['x-dzhost-selftest'] === '1';

  let isExternal = false;
  let sourceLabel = 'متصفح';

  if (isSelfTest) {
    isExternal = false;
    sourceLabel = 'فحص يدوي';
  } else if (
    req.headers['x-dzhost-monitor'] === 'external' ||
    /uptimerobot|cron-job|github-keepalive|betterstack|hetrix|freshping|kuma|cronitor/i.test(
      ua
    )
  ) {
    isExternal = true;
    sourceLabel = 'مراقب خارجي';
  } else if (/curl|wget|node-fetch|undici/i.test(ua)) {
    isExternal = false;
    sourceLabel = 'فحص محلي';
  }

  const alwaysOn = botSupervisor.recordHealthPing(isExternal, sourceLabel);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    source: sourceLabel,
    totalPings: alwaysOn.totalPings,
    externalPings: alwaysOn.externalPings,
  });
});

// ---------- AUTH ROUTES ----------

app.post('/api/auth/register', (req: Request, res: Response) => {
  try {
    const { username, email, password } = req.body as {
      username?: string;
      email?: string;
      password?: string;
    };

    if (!username || username.trim().length < 2) {
      res.status(400).json({ error: 'يجب أن يكون اسم المستخدم مكوناً من حرفين على الأقل.' });
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح.' });
      return;
    }
    if (!password || password.length < 6) {
      res.status(400).json({ error: 'يجب أن تتكون كلمة المرور من 6 أحرف على الأقل.' });
      return;
    }

    const existing = findUserByEmail(email);
    if (existing) {
      res.status(409).json({ error: 'هذا البريد الإلكتروني مسجل مسبقاً.' });
      return;
    }

    const passwordHash = hashPassword(password);
    const user = createUser(username, email, passwordHash);
    const token = issuePersistentSession(res, user);

    res.status(201).json({
      token,
      user: toUserPublicDto(user),
    });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'تعذر إنشاء الحساب حالياً.' });
  }
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  try {
    const { email, password } = req.body as { email?: string; password?: string };
    if (!email || !password) {
      res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور.' });
      return;
    }

    const user = findUserByEmail(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.' });
      return;
    }

    const token = issuePersistentSession(res, user);
    res.json({
      token,
      user: toUserPublicDto(user),
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'تعذر تسجيل الدخول حالياً.' });
  }
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  const header = req.headers.authorization;
  const bearer = header && header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null;
  const cookieToken = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME] || null;
  const token = bearer || cookieToken;
  if (cookieToken && !bearer && !isTrustedCookieMutation(req)) {
    res.status(403).json({ error: 'طلب غير موثوق المصدر.' });
    return;
  }
  if (token) {
    deleteSessionByHash(hashSessionToken(token));
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthRequest, res: Response) => {
  const user = findUserById(req.auth!.userId);
  if (!user) {
    clearSessionCookie(res);
    res.status(401).json({ error: 'الحساب غير موجود.' });
    return;
  }
  res.json({
    token: req.authToken,
    user: toUserPublicDto(user),
  });
});

// ---------- DISCORD OAUTH2 LOGIN ----------

const DISCORD_OAUTH_CALLBACK_PATH = '/auth/discord/callback';
const oauthPendingStates = new Map<string, { redirectUri: string; expiresAt: number }>();
const oauthExchangeCodes = new Map<
  string,
  { token: string; user: ReturnType<typeof toUserPublicDto>; expiresAt: number }
>();

function cleanupExpiredOAuthStores(): void {
  const now = Date.now();
  for (const [k, v] of oauthPendingStates.entries()) {
    if (v.expiresAt <= now) oauthPendingStates.delete(k);
  }
  for (const [k, v] of oauthExchangeCodes.entries()) {
    if (v.expiresAt <= now) oauthExchangeCodes.delete(k);
  }
}

function getDiscordOAuthCredentials(): {
  clientId: string;
  clientSecret: string;
  configured: boolean;
} {
  const clientId = (process.env.DISCORD_CLIENT_ID || '').trim();
  const clientSecret = (process.env.DISCORD_CLIENT_SECRET || '').trim();
  return {
    clientId,
    clientSecret,
    configured: Boolean(clientId && clientSecret),
  };
}

function isAllowedClientOrigin(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.run.app')) {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    const envAppUrl = (process.env.APP_URL || '').trim();
    if (envAppUrl && envAppUrl !== 'MY_APP_URL') {
      const envParsed = new URL(envAppUrl);
      if (parsed.origin === envParsed.origin) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function resolveDiscordRedirectUri(clientOriginQuery?: string): string {
  const envAppUrl = (process.env.APP_URL || '').trim();
  if (envAppUrl && envAppUrl !== 'MY_APP_URL') {
    return `${envAppUrl.replace(/\/+$/, '')}${DISCORD_OAUTH_CALLBACK_PATH}`;
  }
  if (clientOriginQuery && isAllowedClientOrigin(clientOriginQuery)) {
    return `${clientOriginQuery.replace(/\/+$/, '')}${DISCORD_OAUTH_CALLBACK_PATH}`;
  }
  return `http://localhost:${PORT}${DISCORD_OAUTH_CALLBACK_PATH}`;
}

function renderOAuthPopupHtml(payload: {
  ok: boolean;
  exchangeCode?: string;
  errorCode?: string;
  titleText: string;
  bodyText: string;
}): string {
  const messageObj = payload.ok
    ? { type: 'OAUTH_AUTH_SUCCESS', exchangeCode: payload.exchangeCode || '' }
    : { type: 'OAUTH_AUTH_ERROR', error: payload.errorCode || 'oauth_failed' };
  const safeJson = JSON.stringify(messageObj).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <title>DZ HOST — Discord OAuth2</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #07070D;
      color: #F1F5F9;
      font-family: system-ui, -apple-system, sans-serif;
      padding: 24px;
      text-align: center;
    }
    .card {
      max-width: 420px;
      padding: 28px;
      border-radius: 16px;
      background: #11111C;
      border: 1px solid rgba(255,255,255,0.1);
    }
    h1 { font-size: 18px; margin: 0 0 10px; }
    p { font-size: 14px; color: #94A3B8; margin: 0; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${payload.titleText}</h1>
    <p>${payload.bodyText}</p>
  </div>
  <script>
    (function () {
      var payload = ${safeJson};
      if (window.opener) {
        try {
          window.opener.postMessage(payload, '*');
        } catch (e) {}
        setTimeout(function () { window.close(); }, 250);
      } else {
        window.location.href = '/';
      }
    })();
  </script>
</body>
</html>`;
}

app.get('/api/auth/discord/status', (req: Request, res: Response) => {
  const { configured } = getDiscordOAuthCredentials();
  const originParam = typeof req.query.origin === 'string' ? req.query.origin : undefined;
  const redirectUri = resolveDiscordRedirectUri(originParam);
  res.json({
    configured,
    callbackPath: DISCORD_OAUTH_CALLBACK_PATH,
    redirectUri,
  });
});

app.get('/api/auth/discord/url', (req: Request, res: Response) => {
  cleanupExpiredOAuthStores();
  const { clientId, configured } = getDiscordOAuthCredentials();
  const originParam = typeof req.query.origin === 'string' ? req.query.origin : undefined;
  const redirectUri = resolveDiscordRedirectUri(originParam);

  if (!configured) {
    res.status(503).json({
      error:
        'تسجيل الدخول عبر Discord غير مُعد بعد: أضف DISCORD_CLIENT_ID و DISCORD_CLIENT_SECRET في إعدادات الأسرار (Secrets) مع تسجيل رابط العودة.',
      redirectUri,
    });
    return;
  }

  const state = crypto.randomBytes(24).toString('hex');
  oauthPendingStates.set(state, {
    redirectUri,
    expiresAt: Date.now() + 10 * 60 * 1000,
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'identify email',
    state,
    prompt: 'consent',
  });

  res.json({
    url: `https://discord.com/oauth2/authorize?${params.toString()}`,
    redirectUri,
  });
});

app.get([DISCORD_OAUTH_CALLBACK_PATH, `${DISCORD_OAUTH_CALLBACK_PATH}/`], async (req: Request, res: Response) => {
  cleanupExpiredOAuthStores();
  const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';

  if (oauthError) {
    res.status(400).send(
      renderOAuthPopupHtml({
        ok: false,
        errorCode: oauthError === 'access_denied' ? 'cancelled' : 'provider_error',
        titleText: 'تم إلغاء تسجيل الدخول عبر Discord',
        bodyText: 'يمكنك إغلاق هذه النافذة والمحاولة مرة أخرى من لوحة التحكم.',
      })
    );
    return;
  }

  const pending = state ? oauthPendingStates.get(state) : undefined;
  if (state) oauthPendingStates.delete(state);

  if (!pending || pending.expiresAt <= Date.now() || !code) {
    res.status(400).send(
      renderOAuthPopupHtml({
        ok: false,
        errorCode: 'invalid_state',
        titleText: 'انتهت صلاحية جلسة التحقق',
        bodyText: 'يرجى إغلاق هذه النافذة والضغط على تسجيل الدخول عبر Discord مجدداً.',
      })
    );
    return;
  }

  const { clientId, clientSecret, configured } = getDiscordOAuthCredentials();
  if (!configured) {
    res.status(503).send(
      renderOAuthPopupHtml({
        ok: false,
        errorCode: 'not_configured',
        titleText: 'بيانات Discord OAuth2 غير مكتملة',
        bodyText: 'تأكد من ضبط DISCORD_CLIENT_ID و DISCORD_CLIENT_SECRET في إعدادات التطبيق.',
      })
    );
    return;
  }

  try {
    const { accessToken } = await exchangeDiscordOAuthCode({
      clientId,
      clientSecret,
      code,
      redirectUri: pending.redirectUri,
    });
    const discordProfile = await fetchDiscordOAuthUser(accessToken);
    const user = upsertDiscordUser({
      discordId: discordProfile.id,
      username: discordProfile.globalName || discordProfile.username,
      email: discordProfile.email,
      emailVerified: discordProfile.verified,
      avatarUrl: discordProfile.avatarUrl,
    });
    const token = issuePersistentSession(res, user);
    const userDto = toUserPublicDto(user);

    const exchangeCode = crypto.randomBytes(24).toString('hex');
    oauthExchangeCodes.set(exchangeCode, {
      token,
      user: userDto,
      expiresAt: Date.now() + 60 * 1000,
    });

    res.send(
      renderOAuthPopupHtml({
        ok: true,
        exchangeCode,
        titleText: 'تم تسجيل الدخول بحساب Discord بنجاح',
        bodyText: 'جاري نقلك إلى لوحة تحكم DZ HOST تلقائياً...',
      })
    );
  } catch (err) {
    console.error('Discord OAuth callback error:', err);
    res.status(500).send(
      renderOAuthPopupHtml({
        ok: false,
        errorCode: 'exchange_failed',
        titleText: 'تعذر إكمال تسجيل الدخول عبر Discord',
        bodyText: 'تحقق من تطابق Redirect URI في Discord Developer Portal ثم حاول مجدداً.',
      })
    );
  }
});

app.post('/api/auth/discord/exchange', (req: Request, res: Response) => {
  cleanupExpiredOAuthStores();
  const { exchangeCode } = req.body as { exchangeCode?: string };
  if (!exchangeCode || typeof exchangeCode !== 'string') {
    res.status(400).json({ error: 'رمز التبادل غير صالح.' });
    return;
  }
  const entry = oauthExchangeCodes.get(exchangeCode);
  oauthExchangeCodes.delete(exchangeCode);

  if (!entry || entry.expiresAt <= Date.now()) {
    res.status(401).json({ error: 'انتهت صلاحية رمز المصادقة، يرجى المحاولة مرة أخرى.' });
    return;
  }

  setSessionCookie(res, entry.token);
  res.json({
    token: entry.token,
    user: entry.user,
  });
});

// ---------- SYSTEM CAPABILITIES ----------

app.get('/api/system/capabilities', requireAuth, (_req: AuthRequest, res: Response) => {
  res.json({
    dockerAvailable: botSupervisor.isDockerAvailable(),
    defaultRuntimeMode: botSupervisor.getDefaultRuntimeMode(),
    maxBotsPerUser: MAX_BOTS_PER_USER,
  });
});

app.get('/api/system/telemetry', requireAuth, (_req: AuthRequest, res: Response) => {
  res.json({
    hostTelemetry: botSupervisor.getHostTelemetry(),
  });
});

function buildVpsInstallScript(): string {
  return `#!/usr/bin/env bash
set -euo pipefail

# ==========================================================
# DZ HOST - Free 24/7 Ubuntu/Debian VPS Auto-Installer
# ==========================================================

echo "=========================================="
echo "  DZ HOST - 24/7 VPS Setup Installer"
echo "=========================================="

if [ "\${EUID:-$(id -u)}" -ne 0 ]; then
  SUDO="sudo"
else
  SUDO=""
fi

APP_DIR="\${DZHOST_DIR:-/opt/dzhost}"
PORT_NUM="\${PORT:-3000}"

echo "[1/6] Updating system packages..."
$SUDO apt-get update -y
$SUDO apt-get install -y curl git openssl build-essential python3 python3-venv python3-pip ca-certificates

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/v\\([0-9]*\\).*/\\1/')" -lt 20 ]; then
  echo "[2/6] Installing Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO -E bash -
  $SUDO apt-get install -y nodejs
else
  echo "[2/6] Node.js $(node -v) already installed."
fi

if ! command -v pm2 >/dev/null 2>&1; then
  echo "[3/6] Installing PM2 process manager..."
  $SUDO npm install -g pm2
else
  echo "[3/6] PM2 already installed."
fi

echo "[4/6] Preparing application directory at $APP_DIR..."
$SUDO mkdir -p "$APP_DIR"
$SUDO chown -R "$(whoami)":"$(whoami)" "$APP_DIR"

if [ -f "./package.json" ] && [ "$(pwd)" != "$APP_DIR" ]; then
  echo "Copying DZ HOST project files into $APP_DIR..."
  cp -a . "$APP_DIR/"
fi

cd "$APP_DIR"
if [ ! -f "package.json" ]; then
  echo "ERROR: package.json not found in $APP_DIR."
  echo "Upload or clone your DZ HOST project into $APP_DIR first, then re-run this script."
  exit 1
fi

echo "[5/6] Installing dependencies and building DZ HOST..."
npm install
npm run build

if [ ! -f ".env" ]; then
  SESSION_SECRET_VAL="$(openssl rand -hex 32)"
  TOKEN_KEY_VAL="$(openssl rand -hex 32)"
  cat > .env <<EOF
NODE_ENV=production
PORT=$PORT_NUM
MAX_BOTS_PER_USER=10
SESSION_SECRET=$SESSION_SECRET_VAL
TOKEN_ENCRYPTION_KEY=$TOKEN_KEY_VAL
# Optional:
# APP_URL=https://your-domain-or-vps-ip
# DISCORD_CLIENT_ID=
# DISCORD_CLIENT_SECRET=
# GEMINI_API_KEY=
EOF
  chmod 600 .env
  echo "Generated fresh .env with secure random secrets."
fi

echo "[6/6] Starting DZ HOST with PM2 (24/7 auto-restart)..."
pm2 delete dzhost >/dev/null 2>&1 || true
NODE_ENV=production pm2 start npx --name dzhost -- tsx server.ts
pm2 save

echo ""
echo "=========================================="
echo "  DZ HOST is now running 24/7 via PM2!"
echo "  URL: http://$(hostname -I | awk '{print $1}'):$PORT_NUM"
echo "  Run 'pm2 startup' and execute its printed command"
echo "  so DZ HOST auto-starts after a VPS reboot."
echo "=========================================="
`;
}

function buildKeepAliveWorkflowYaml(): string {
  return `name: DZ HOST 24/7 Keep-Alive

on:
  schedule:
    # Runs every 5 minutes to prevent idle container sleep
    - cron: '*/5 * * * *'
  workflow_dispatch:

jobs:
  ping-health:
    runs-on: ubuntu-latest
    steps:
      - name: Ping DZ HOST Health Endpoint
        env:
          HEALTH_URL: \${{ secrets.DZHOST_HEALTH_URL }}
        run: |
          if [ -z "$HEALTH_URL" ]; then
            echo "Set repository secret DZHOST_HEALTH_URL to your deployed /api/health URL."
            exit 1
          fi
          HTTP_CODE=$(curl -sS -o /tmp/health.json -w "%{http_code}" -A "GitHub-KeepAlive/1.0" "$HEALTH_URL")
          echo "HTTP Status: $HTTP_CODE"
          cat /tmp/health.json || true
          test "$HTTP_CODE" -eq 200
`;
}

app.get('/api/system/always-on', requireAuth, (req: AuthRequest, res: Response) => {
  const configuredAppUrl = process.env.APP_URL
    ? process.env.APP_URL.trim().replace(/\/+$/, '')
    : null;
  const sharedEnvUrl = process.env.SHARED_APP_URL
    ? process.env.SHARED_APP_URL.trim().replace(/\/+$/, '')
    : null;

  const queryOrigin = typeof req.query.origin === 'string' ? req.query.origin.trim() : '';
  let requestOrigin: string | null = null;
  if (/^https?:\/\/[^/\s]+$/i.test(queryOrigin)) {
    requestOrigin = queryOrigin.replace(/\/+$/, '');
  } else {
    const fwdHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const fwdProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    if (fwdHost) {
      requestOrigin = `${fwdProto}://${fwdHost}`.replace(/\/+$/, '');
    }
  }

  const baseForCheck = requestOrigin || configuredAppUrl || '';
  const isDevPreviewEnv = /:\/\/ais-dev-/i.test(baseForCheck);

  let sharedHealthUrlFallback: string | null = null;
  if (sharedEnvUrl) {
    sharedHealthUrlFallback = `${sharedEnvUrl}/api/health`;
  } else if (baseForCheck && /:\/\/ais-dev-/i.test(baseForCheck)) {
    sharedHealthUrlFallback = `${baseForCheck.replace('://ais-dev-', '://ais-pre-')}/api/health`;
  }

  const recommendedHealthUrl =
    sharedHealthUrlFallback ||
    (configuredAppUrl
      ? `${configuredAppUrl}/api/health`
      : requestOrigin
        ? `${requestOrigin}/api/health`
        : '/api/health');

  res.json({
    alwaysOn: botSupervisor.getAlwaysOnSnapshot(),
    healthEndpointPath: '/api/health',
    configuredAppUrl,
    recommendedHealthUrl,
    sharedHealthUrlFallback,
    isDevPreviewEnv,
  });
});

function buildRenderBlueprintYaml(): string {
  return `services:
  - type: web
    name: dz-host
    runtime: docker
    plan: free
    healthCheckPath: /api/health
    envVars:
      - key: NODE_ENV
        value: production
      - key: PORT
        value: "3000"
      - key: SESSION_SECRET
        generateValue: true
      - key: TOKEN_ENCRYPTION_KEY
        generateValue: true
      - key: GEMINI_API_KEY
        sync: false
      - key: DISCORD_CLIENT_ID
        sync: false
      - key: DISCORD_CLIENT_SECRET
        sync: false
`;
}

app.get('/api/system/vps-kit/:artifact', requireAuth, (req: AuthRequest, res: Response) => {
  const artifact = String(req.params.artifact || '');
  if (artifact === 'install-vps.sh') {
    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="install-vps.sh"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buildVpsInstallScript());
    return;
  }
  if (artifact === 'keep-alive.yml') {
    res.setHeader('Content-Type', 'text/yaml; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="keep-alive.yml"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buildKeepAliveWorkflowYaml());
    return;
  }
  if (artifact === 'render.yaml') {
    res.setHeader('Content-Type', 'text/yaml; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="render.yaml"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buildRenderBlueprintYaml());
    return;
  }
  res.status(404).json({ error: 'الملف المطلوب غير موجود.' });
});

let hostRestartInProgress = false;
let triggerProcessShutdownForRestart: (() => Promise<void>) | null = null;

app.post('/api/system/restart', requireAuth, async (_req: AuthRequest, res: Response) => {
  if (hostRestartInProgress) {
    res.status(409).json({ error: 'توجد عملية إعادة تشغيل جارية بالفعل.' });
    return;
  }
  hostRestartInProgress = true;
  try {
    const isExternallySupervised =
      process.pid === 1 || Boolean(process.env.PM2_HOME) || Boolean(process.env.INVOCATION_ID);

    if (isExternallySupervised && triggerProcessShutdownForRestart) {
      res.status(202).json({
        ok: true,
        mode: 'process',
        message: 'جاري إعادة تشغيل خادم الاستضافة بالكامل، سيتم إعادة الاتصال تلقائياً...',
      });
      setTimeout(() => {
        if (triggerProcessShutdownForRestart) {
          void triggerProcessShutdownForRestart();
        }
      }, 150);
      return;
    }

    await botSupervisor.restartHostEngine();
    res.json({
      ok: true,
      mode: 'engine',
      hostTelemetry: botSupervisor.getHostTelemetry(),
      message: 'تمت إعادة تشغيل خادم ومحرك الاستضافة واستعادة البوتات النشطة بنجاح.',
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'تعذر إعادة تشغيل خادم الاستضافة.',
    });
  } finally {
    hostRestartInProgress = false;
  }
});

// ---------- AVATAR SERVING ----------

app.get('/api/avatars/:userId/:filename', (req: Request, res: Response) => {
  const userId = String(req.params.userId || '');
  const filename = String(req.params.filename || '');
  if (!/^\d+$/.test(userId) || !/^[a-zA-Z0-9._-]+$/.test(filename)) {
    res.status(400).end();
    return;
  }
  const fullPath = path.resolve(UPLOADS_ROOT, userId, filename);
  if (!fullPath.startsWith(UPLOADS_ROOT + path.sep) || !fs.existsSync(fullPath)) {
    res.status(404).end();
    return;
  }
  res.sendFile(fullPath);
});

// ---------- BOTS CRUD & LIFECYCLE ----------

app.get('/api/bots', requireAuth, (req: AuthRequest, res: Response) => {
  const rows = listBotsByUser(req.auth!.userId);
  const bots = rows.map((row) => ({
    ...toBotPublicDto(row),
    telemetry: botSupervisor.getTelemetry(row.id, row),
    inviteUrl: row.discord_bot_id ? buildDiscordInviteUrl(row.discord_bot_id) : null,
  }));
  res.json({ bots });
});

app.post(
  '/api/bots',
  requireAuth,
  upload.fields([
    { name: 'zipFile', maxCount: 1 },
    { name: 'avatarFile', maxCount: 1 },
  ]),
  async (req: AuthRequest, res: Response) => {
    try {
      const userId = req.auth!.userId;
      if (countBotsByUser(userId) >= MAX_BOTS_PER_USER) {
        res.status(400).json({ error: `الحد الأقصى للبوتات لكل حساب هو ${MAX_BOTS_PER_USER} بوتات.` });
        return;
      }

      const body = req.body as Record<string, string | undefined>;
      const name = (body.name || '').trim();
      const token = (body.token || '').trim();
      const language: BotLanguage = body.language === 'python' ? 'python' : 'javascript';
      const defaultEntry = language === 'python' ? 'main.py' : 'index.js';
      let entrypoint = (body.entrypoint || defaultEntry).trim();
      const code = body.code;
      const rawFilesJson = body.filesJson;
      const autoStart = body.autoStart === 'true';
      const maxMemoryMb = Math.min(2048, Math.max(128, Number(body.maxMemoryMb || 256)));
      const maxCpuPercent = Math.min(100, Math.max(15, Number(body.maxCpuPercent || 50)));

      if (!name || name.length < 2) {
        res.status(400).json({ error: 'يرجى كتابة اسم للبوت (حرفان على الأقل).' });
        return;
      }
      if (!token || token.length < 20) {
        res.status(400).json({ error: 'يرجى إدخال Discord Bot Token صالح.' });
        return;
      }

      let parsedMultiFiles: Record<string, string> | null = null;
      if (rawFilesJson && rawFilesJson.trim().length > 0) {
        let candidate: unknown;
        try {
          candidate = JSON.parse(rawFilesJson);
        } catch {
          res.status(400).json({ error: 'تنسيق ملفات المشروع (filesJson) غير صالح.' });
          return;
        }
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
          res.status(400).json({ error: 'تنسيق ملفات المشروع غير صالح.' });
          return;
        }
        const entries = Object.entries(candidate as Record<string, unknown>);
        if (entries.length === 0 || entries.length > 25) {
          res.status(400).json({ error: 'عدد ملفات القالب يجب أن يكون بين 1 و 25 ملفاً.' });
          return;
        }
        parsedMultiFiles = {};
        for (const [rawPath, fileContent] of entries) {
          if (typeof fileContent !== 'string') {
            res.status(400).json({ error: `محتوى غير نصي للملف: ${rawPath}` });
            return;
          }
          if (Buffer.byteLength(fileContent, 'utf8') > 512 * 1024) {
            res.status(400).json({ error: `حجم الملف ${rawPath} يتجاوز الحد المسموح (512 كيلوبايت).` });
            return;
          }
          const norm = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
          const lower = norm.toLowerCase();
          const base = lower.split('/').pop() || '';
          const segments = lower.split('/');
          if (
            !norm ||
            norm.includes('\0') ||
            norm.includes('..') ||
            base.startsWith('.env') ||
            segments.some((s) => s === 'node_modules' || s === '.git' || s === '__pycache__' || s === '.venv')
          ) {
            res.status(400).json({ error: `مسار ملف غير مسموح به: ${rawPath}` });
            return;
          }
          parsedMultiFiles[norm] = fileContent;
        }
      }

      // Attempt live Discord API profile fetch so OAuth2 invite & Discord ID work immediately if token is real
      let discordBotId: string | null = null;
      let discordUsername: string | null = null;
      let discordAvatarUrl: string | null = null;
      try {
        const profile = await fetchDiscordBotProfile(token);
        discordBotId = profile.id;
        discordUsername = profile.username;
        discordAvatarUrl = profile.avatarUrl;
      } catch {
        // Allow creation even if offline or token will be validated on run
      }

      const encryptedToken = encryptToken(token);
      const botRecord = createBotRecord({
        userId,
        name,
        language,
        entrypoint,
        encryptedToken,
        discordBotId,
        discordUsername,
        discordAvatarUrl,
        runtimeMode: botSupervisor.getDefaultRuntimeMode(),
        maxMemoryMb,
        maxCpuPercent,
      });

      const workspaceDir = getBotWorkspaceDir(userId, botRecord.id);
      const files = req.files as Record<string, Express.Multer.File[]> | undefined;
      const zipUpload = files?.zipFile?.[0];
      const avatarUpload = files?.avatarFile?.[0];

      if (zipUpload) {
        try {
          const { detectedEntrypoint } = extractZipToWorkspace(workspaceDir, zipUpload.buffer);
          if (detectedEntrypoint && !body.entrypoint) {
            entrypoint = detectedEntrypoint;
            updateBotConfig(botRecord.id, userId, { entrypoint });
          }
        } catch (zipErr) {
          deleteBotForUser(botRecord.id, userId);
          removeBotWorkspaceDir(userId, botRecord.id);
          res.status(400).json({
            error: zipErr instanceof Error ? zipErr.message : 'فشل فك ضغط ملف ZIP.',
          });
          return;
        }
      } else if (parsedMultiFiles) {
        const starter = getStarterFiles(language, name);
        const manifestFile = language === 'python' ? 'requirements.txt' : 'package.json';
        if (!parsedMultiFiles[manifestFile] && starter[manifestFile]) {
          writeWorkspaceFile(workspaceDir, manifestFile, starter[manifestFile]);
        }
        for (const [relPath, fileContent] of Object.entries(parsedMultiFiles)) {
          writeWorkspaceFile(workspaceDir, relPath, fileContent);
        }
      } else if (code && code.trim().length > 0) {
        const starter = getStarterFiles(language, name);
        for (const [fileName, content] of Object.entries(starter)) {
          writeWorkspaceFile(workspaceDir, fileName, content);
        }
        writeWorkspaceFile(workspaceDir, entrypoint, code);
      } else {
        const starter = getStarterFiles(language, name);
        for (const [fileName, content] of Object.entries(starter)) {
          writeWorkspaceFile(workspaceDir, fileName, content);
        }
      }

      if (avatarUpload) {
        const avatarPath = saveAvatarUpload(userId, botRecord.id, avatarUpload.buffer, avatarUpload.mimetype);
        updateBotConfig(botRecord.id, userId, { customAvatarPath: avatarPath });
      }

      if (autoStart) {
        try {
          await botSupervisor.startBot(botRecord.id);
        } catch {
          // Status & error already logged to bot console
        }
      }

      const fresh = getBotForUser(botRecord.id, userId)!;
      res.status(201).json({
        bot: {
          ...toBotPublicDto(fresh),
          telemetry: botSupervisor.getTelemetry(fresh.id, fresh),
          inviteUrl: fresh.discord_bot_id ? buildDiscordInviteUrl(fresh.discord_bot_id) : null,
        },
      });
    } catch (err) {
      console.error('Create bot error:', err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'حدث خطأ أثناء إنشاء البوت.' });
    }
  }
);

app.get('/api/bots/:id', requireAuth, (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const workspaceDir = getBotWorkspaceDir(req.auth!.userId, bot.id);
  res.json({
    bot: {
      ...toBotPublicDto(bot),
      telemetry: botSupervisor.getTelemetry(bot.id, bot),
      inviteUrl: bot.discord_bot_id ? buildDiscordInviteUrl(bot.discord_bot_id) : null,
    },
    files: listWorkspaceFiles(workspaceDir),
    logs: getBotLogs(bot.id, 250),
  });
});

app.patch('/api/bots/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const existing = getBotForUser(botId, req.auth!.userId);
  if (!existing) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }

  const body = req.body as {
    name?: string;
    entrypoint?: string;
    language?: BotLanguage;
    token?: string;
    autoRestart?: boolean;
    maxMemoryMb?: number;
    maxCpuPercent?: number;
  };

  let encryptedToken: string | undefined;
  let discordBotId: string | null | undefined;
  let discordUsername: string | null | undefined;
  let discordAvatarUrl: string | null | undefined;

  if (body.token && body.token.trim().length > 0) {
    const cleanToken = body.token.trim();
    encryptedToken = encryptToken(cleanToken);
    try {
      const profile = await fetchDiscordBotProfile(cleanToken);
      discordBotId = profile.id;
      discordUsername = profile.username;
      discordAvatarUrl = profile.avatarUrl;
    } catch {
      // Keep existing or allow save
    }
  }

  const updated = updateBotConfig(botId, req.auth!.userId, {
    name: body.name?.trim() || undefined,
    entrypoint: body.entrypoint?.trim() || undefined,
    language: body.language === 'python' ? 'python' : body.language === 'javascript' ? 'javascript' : undefined,
    encryptedToken,
    discordBotId,
    discordUsername,
    discordAvatarUrl,
    autoRestart: typeof body.autoRestart === 'boolean' ? body.autoRestart : undefined,
    maxMemoryMb:
      typeof body.maxMemoryMb === 'number'
        ? Math.min(2048, Math.max(128, Math.round(body.maxMemoryMb)))
        : undefined,
    maxCpuPercent:
      typeof body.maxCpuPercent === 'number'
        ? Math.min(100, Math.max(15, Math.round(body.maxCpuPercent)))
        : undefined,
  });

  if (!updated) {
    res.status(404).json({ error: 'تعذر تحديث إعدادات البوت.' });
    return;
  }

  res.json({
    bot: {
      ...toBotPublicDto(updated),
      telemetry: botSupervisor.getTelemetry(updated.id, updated),
      inviteUrl: updated.discord_bot_id ? buildDiscordInviteUrl(updated.discord_bot_id) : null,
    },
  });
});

app.delete('/api/bots/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }

  await botSupervisor.stopBot(bot.id);
  deleteBotForUser(bot.id, req.auth!.userId);
  removeBotWorkspaceDir(req.auth!.userId, bot.id);
  res.json({ ok: true });
});

// ---------- BOT ACTIONS (START / STOP / RESTART) ----------

app.post('/api/bots/:id/start', requireAuth, async (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  try {
    await botSupervisor.startBot(bot.id);
    const fresh = getBotForUser(bot.id, req.auth!.userId)!;
    res.json({
      bot: {
        ...toBotPublicDto(fresh),
        telemetry: botSupervisor.getTelemetry(fresh.id, fresh),
      },
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تشغيل البوت.' });
  }
});

app.post('/api/bots/:id/stop', requireAuth, async (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  await botSupervisor.stopBot(bot.id);
  const fresh = getBotForUser(bot.id, req.auth!.userId)!;
  res.json({
    bot: {
      ...toBotPublicDto(fresh),
      telemetry: botSupervisor.getTelemetry(fresh.id, fresh),
    },
  });
});

app.post('/api/bots/:id/restart', requireAuth, async (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  try {
    await botSupervisor.restartBot(bot.id);
    const fresh = getBotForUser(bot.id, req.auth!.userId)!;
    res.json({
      bot: {
        ...toBotPublicDto(fresh),
        telemetry: botSupervisor.getTelemetry(fresh.id, fresh),
      },
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إعادة تشغيل البوت.' });
  }
});

// ---------- LOGS ----------

app.get('/api/bots/:id/logs', requireAuth, (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  res.json({ logs: getBotLogs(bot.id, 300) });
});

app.delete('/api/bots/:id/logs', requireAuth, (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  clearBotLogs(bot.id);
  res.json({ ok: true });
});

// ---------- FILES & CODE EDITOR ----------

app.get('/api/bots/:id/files', requireAuth, (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  const workspaceDir = getBotWorkspaceDir(req.auth!.userId, bot.id);
  res.json({ files: listWorkspaceFiles(workspaceDir) });
});

app.get('/api/bots/:id/files/content', requireAuth, (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  const filePath = String(req.query.path || '');
  if (!botId || !filePath) {
    res.status(400).json({ error: 'بيانات الملف غير مكتملة.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  try {
    const workspaceDir = getBotWorkspaceDir(req.auth!.userId, bot.id);
    const content = readWorkspaceFile(workspaceDir, filePath);
    res.json({ path: filePath, content });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر قراءة الملف.' });
  }
});

app.put('/api/bots/:id/files/content', requireAuth, (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  const { path: filePath, content } = req.body as { path?: string; content?: string };
  if (!botId || !filePath || typeof content !== 'string') {
    res.status(400).json({ error: 'بيانات حفظ الملف غير صالحة.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  try {
    const workspaceDir = getBotWorkspaceDir(req.auth!.userId, bot.id);
    writeWorkspaceFile(workspaceDir, filePath, content);
    res.json({ ok: true, files: listWorkspaceFiles(workspaceDir) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حفظ الملف.' });
  }
});

app.delete('/api/bots/:id/files', requireAuth, (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  const filePath = String(req.query.path || '');
  if (!botId || !filePath) {
    res.status(400).json({ error: 'مسار الملف مطلوب.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  try {
    const workspaceDir = getBotWorkspaceDir(req.auth!.userId, bot.id);
    deleteWorkspaceEntry(workspaceDir, filePath);
    res.json({ ok: true, files: listWorkspaceFiles(workspaceDir) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حذف الملف.' });
  }
});

app.post(
  '/api/bots/:id/files/upload-zip',
  requireAuth,
  upload.single('zipFile'),
  (req: AuthRequest, res: Response) => {
    const botId = parseIdParam(req.params.id);
    if (!botId || !req.file) {
      res.status(400).json({ error: 'يرجى اختيار ملف ZIP صالح.' });
      return;
    }
    const bot = getBotForUser(botId, req.auth!.userId);
    if (!bot) {
      res.status(404).json({ error: 'البوت غير موجود.' });
      return;
    }
    try {
      const workspaceDir = getBotWorkspaceDir(req.auth!.userId, bot.id);
      const { extractedCount, detectedEntrypoint } = extractZipToWorkspace(workspaceDir, req.file.buffer);
      if (detectedEntrypoint) {
        updateBotConfig(bot.id, req.auth!.userId, { entrypoint: detectedEntrypoint });
      }
      res.json({
        extractedCount,
        detectedEntrypoint,
        files: listWorkspaceFiles(workspaceDir),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'فشل استخراج ملف ZIP.' });
    }
  }
);

app.get('/api/bots/:id/files/export-zip', requireAuth, (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  try {
    const workspaceDir = getBotWorkspaceDir(req.auth!.userId, bot.id);
    const standalone = req.query.standalone === '1';
    const { buffer } = exportWorkspaceToZipBuffer(
      workspaceDir,
      standalone
        ? {
            standalone: {
              botName: bot.name,
              language: bot.language,
              entrypoint: bot.entrypoint,
            },
          }
        : undefined
    );
    const asciiSlug =
      bot.name
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, '-')
        .replace(/^-+|-+$/g, '') || `bot-${bot.id}`;
    const suffix = standalone ? '-24-7-dzhost.zip' : '-dzhost.zip';
    const safeFilename = `${asciiSlug}${suffix}`;
    const utf8Filename = encodeURIComponent(`${bot.name.replace(/["\\\r\n/]+/g, '-') || `bot-${bot.id}`}${suffix}`);

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${safeFilename}"; filename*=UTF-8''${utf8Filename}`
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تصدير ملف ZIP.' });
  }
});

// ---------- AI FILE GENERATOR ----------

app.post('/api/bots/:id/ai-files', requireAuth, async (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }

  const { prompt, activeFilePath } = req.body as {
    prompt?: string;
    activeFilePath?: string;
  };

  if (!prompt || typeof prompt !== 'string' || prompt.trim().length < 3) {
    res.status(400).json({ error: 'يرجى وصف الميزة أو الملف المطلوب بثلاثة أحرف على الأقل.' });
    return;
  }
  if (prompt.length > 4000) {
    res.status(400).json({ error: 'النص طويل جداً، يرجى اختصار الطلب إلى أقل من 4000 حرف.' });
    return;
  }

  try {
    const payload = await aiCoordinator.execute({
      userId: req.auth!.userId,
      task: async () => {
        const result = await generateAndApplyBotFiles({
          userId: req.auth!.userId,
          bot,
          prompt,
          activeFilePath: typeof activeFilePath === 'string' ? activeFilePath : undefined,
        });
        let runtimeVerification = null;
        let updatedBotDto = null;
        if (result.appliedFiles.length > 0) {
          appendBotLog(
            bot.id,
            'system',
            `[DZ HOST AI] ${result.summary} (${result.appliedFiles.map((f) => f.path).join(', ')})`
          );
          runtimeVerification = await botSupervisor.deployAndVerifyBot(bot.id);
          const refreshed = getBotForUser(bot.id, req.auth!.userId);
          if (refreshed) {
            updatedBotDto = {
              ...toBotPublicDto(refreshed),
              telemetry: botSupervisor.getTelemetry(refreshed.id, refreshed),
            };
          }
        }
        return {
          ...result,
          runtimeVerification,
          bot: updatedBotDto,
        };
      },
    });
    res.json(payload);
  } catch (err) {
    if (err instanceof AiQueueError) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
      res.status(err.statusCode).json({
        error: err.message,
        retryAfterSeconds: err.retryAfterSeconds,
      });
      return;
    }
    res.status(400).json({
      error: err instanceof Error ? err.message : 'تعذر توليد ملفات البوت عبر الذكاء الاصطناعي.',
    });
  }
});

app.get('/api/ai/capacity', requireAuth, (_req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(aiCoordinator.getCapacitySnapshot());
});

app.get('/api/ai/jobs/:jobId', requireAuth, (req: AuthRequest, res: Response) => {
  const jobId = String(req.params.jobId || '').trim();
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(jobId)) {
    res.status(400).json({ error: 'معرف المهمة غير صالح.' });
    return;
  }
  const job = aiCoordinator.getJobForUser(jobId, req.auth!.userId);
  if (!job) {
    res.status(404).json({ error: 'المهمة غير موجودة أو انتهت صلاحيتها.' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json(job);
});

app.post('/api/ai/chat', requireAuth, handleAiUpload, async (req: AuthRequest, res: Response) => {
  const rawBody = (req.body || {}) as {
    botId?: number | string | null;
    messages?: unknown;
    activeFilePath?: string;
    thinkingMode?: string;
  };

  let rawMessages: Array<{ role?: string; text?: string }> = [];
  if (Array.isArray(rawBody.messages)) {
    rawMessages = rawBody.messages as Array<{ role?: string; text?: string }>;
  } else if (typeof rawBody.messages === 'string' && rawBody.messages.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawBody.messages);
      if (Array.isArray(parsed)) {
        rawMessages = parsed as Array<{ role?: string; text?: string }>;
      }
    } catch {
      res.status(400).json({ error: 'تنسيق الرسائل المرفقة غير صالح.' });
      return;
    }
  }

  const uploadedFiles = Array.isArray(req.files) ? (req.files as Express.Multer.File[]) : [];
  const attachments: AiChatAttachment[] = uploadedFiles.map((file) => ({
    name: file.originalname,
    mimeType: file.mimetype,
    buffer: file.buffer,
  }));

  if (rawMessages.length === 0 && attachments.length === 0) {
    res.status(400).json({ error: 'يرجى إرسال رسالة أو إرفاق ملف/صورة واحدة على الأقل.' });
    return;
  }

  let bot: ReturnType<typeof getBotForUser> | null = null;
  const rawBotId = rawBody.botId;
  if (rawBotId !== undefined && rawBotId !== null && String(rawBotId).trim() !== '' && String(rawBotId) !== 'null') {
    const parsedId = typeof rawBotId === 'number' ? rawBotId : parseIdParam(String(rawBotId));
    if (!parsedId) {
      res.status(400).json({ error: 'معرف البوت غير صالح.' });
      return;
    }
    bot = getBotForUser(parsedId, req.auth!.userId) ?? null;
    if (!bot) {
      res.status(404).json({ error: 'البوت المحدد غير موجود.' });
      return;
    }
  }

  const sanitizedMessages = rawMessages
    .filter((m) => typeof m?.text === 'string' && m.text.trim().length > 0)
    .slice(-24)
    .map((m) => ({
      role: (m.role === 'model' ? 'model' : 'user') as 'user' | 'model',
      text: m.text!.trim().slice(0, 4000),
    }));

  if (sanitizedMessages.length === 0 && attachments.length === 0) {
    res.status(400).json({ error: 'محتوى الرسالة فارغ.' });
    return;
  }

  const thinkingMode: AiThinkingMode = rawBody.thinkingMode === 'fast' ? 'fast' : 'deep';
  const authUserId = req.auth!.userId;
  const activeFilePath =
    typeof rawBody.activeFilePath === 'string' && rawBody.activeFilePath.trim()
      ? rawBody.activeFilePath.trim()
      : undefined;

  const statelessCacheKey =
    !bot && attachments.length === 0 && sanitizedMessages.length === 1
      ? buildStatelessAiCacheKey({
          thinkingMode,
          prompt: sanitizedMessages[0].text,
        })
      : null;

  const runAiChatTask = async () => {
    const result = await chatWithBotAi({
      userId: authUserId,
      bot,
      messages: sanitizedMessages,
      activeFilePath,
      attachments,
      thinkingMode,
    });
    let runtimeVerification = null;
    let updatedBotDto = null;
    let userMessageId: number | null = null;
    let modelMessageId: number | null = null;

    if (bot) {
      if (result.appliedFiles.length > 0) {
        appendBotLog(
          bot.id,
          'system',
          `[DZ HOST AI] ${result.reply} (${result.appliedFiles.map((f) => f.path).join(', ')})`
        );
        runtimeVerification = await botSupervisor.deployAndVerifyBot(bot.id);
        const refreshed = getBotForUser(bot.id, authUserId);
        if (refreshed) {
          updatedBotDto = {
            ...toBotPublicDto(refreshed),
            telemetry: botSupervisor.getTelemetry(refreshed.id, refreshed),
          };
        }
      }

      const lastUserText =
        [...sanitizedMessages].reverse().find((m) => m.role === 'user')?.text ||
        'أرسل ملفات/صور لتحليلها وتنفيذها في البوت.';
      const storedAttachments = uploadedFiles.map((file) => ({
        name: file.originalname,
        mimeType: file.mimetype || 'application/octet-stream',
        size: file.size,
        kind: (file.mimetype.toLowerCase().startsWith('image/') ||
        /\.(png|jpe?g|webp|gif)$/i.test(file.originalname)
          ? 'image'
          : 'file') as 'image' | 'file',
      }));

      const savedUserMsg = appendBotAiMessage({
        botId: bot.id,
        userId: authUserId,
        role: 'user',
        text: lastUserText,
        attachments: storedAttachments,
      });
      const savedModelMsg = appendBotAiMessage({
        botId: bot.id,
        userId: authUserId,
        role: 'model',
        text: result.reply,
        appliedFiles: result.appliedFiles,
        snapshotId: result.snapshotId,
        runtimeVerification,
      });
      userMessageId = savedUserMsg.id;
      modelMessageId = savedModelMsg.id;
    }

    return {
      ...result,
      runtimeVerification,
      bot: updatedBotDto,
      userMessageId,
      modelMessageId,
    };
  };

  const useAsyncQueue = req.query.async === '1' || req.headers['x-ai-async'] === '1';

  try {
    if (useAsyncQueue) {
      const job = aiCoordinator.submitBackgroundJob({
        userId: authUserId,
        cacheKey: statelessCacheKey,
        task: runAiChatTask,
      });
      if (job.status === 'completed' && job.result) {
        res.json(job.result);
        return;
      }
      res.status(202).json(job);
      return;
    }

    const payload = await aiCoordinator.execute({
      userId: authUserId,
      cacheKey: statelessCacheKey,
      task: runAiChatTask,
    });
    res.json(payload);
  } catch (err) {
    if (err instanceof AiQueueError) {
      res.setHeader('Retry-After', String(err.retryAfterSeconds));
      res.status(err.statusCode).json({
        error: err.message,
        retryAfterSeconds: err.retryAfterSeconds,
      });
      return;
    }
    res.status(400).json({
      error: err instanceof Error ? err.message : 'تعذر التواصل مع المساعد الذكي.',
    });
  }
});

// ---------- LIFETIME BOT AI MEMORY & CHAT HISTORY ----------

app.get('/api/bots/:id/ai-memory', requireAuth, (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }

  const workspaceDir = getBotWorkspaceDir(req.auth!.userId, bot.id);
  const memories = syncWorkspaceMemories(bot.id, req.auth!.userId, workspaceDir);
  const messages = listBotAiMessages(bot.id, req.auth!.userId);
  res.json({ messages, memories });
});

app.post('/api/bots/:id/ai-memory', requireAuth, (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }

  const body = (req.body || {}) as {
    title?: string;
    details?: string;
    kind?: string;
  };
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const details = typeof body.details === 'string' ? body.details.trim() : '';
  if (title.length < 2) {
    res.status(400).json({ error: 'يرجى كتابة عنوان واضح للقاعدة أو الميزة (حرفان على الأقل).' });
    return;
  }

  const allowedKinds: AiMemoryKind[] = ['rule', 'feature', 'slash', 'prefix', 'event'];
  const kind: AiMemoryKind = allowedKinds.includes(body.kind as AiMemoryKind)
    ? (body.kind as AiMemoryKind)
    : 'rule';

  const slug = `${kind}:${title
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff_-]+/g, '-')
    .slice(0, 48)}:${Date.now().toString(36)}`;

  const memory = upsertBotAiMemory({
    botId: bot.id,
    userId: req.auth!.userId,
    memoryKey: slug,
    kind,
    title,
    details: details || 'قاعدة دائمة مثبتة بواسطة مالك البوت',
    filePath: null,
    locked: true,
  });

  res.status(201).json({
    memory,
    memories: listBotAiMemories(bot.id, req.auth!.userId),
  });
});

app.delete(
  '/api/bots/:id/ai-memory/:memoryId',
  requireAuth,
  (req: AuthRequest, res: Response) => {
    const botId = parseIdParam(req.params.id);
    const memoryId = parseIdParam(req.params.memoryId);
    if (!botId || !memoryId) {
      res.status(400).json({ error: 'معرف العنصر غير صالح.' });
      return;
    }
    const bot = getBotForUser(botId, req.auth!.userId);
    if (!bot) {
      res.status(404).json({ error: 'البوت غير موجود.' });
      return;
    }
    const deleted = deleteBotAiMemory(memoryId, bot.id, req.auth!.userId);
    if (!deleted) {
      res.status(404).json({ error: 'العنصر غير موجود في الذاكرة.' });
      return;
    }
    res.json({
      ok: true,
      memories: listBotAiMemories(bot.id, req.auth!.userId),
    });
  }
);

app.delete(
  '/api/bots/:id/ai-messages/:messageId',
  requireAuth,
  (req: AuthRequest, res: Response) => {
    const botId = parseIdParam(req.params.id);
    const messageId = parseIdParam(req.params.messageId);
    if (!botId || !messageId) {
      res.status(400).json({ error: 'معرف الرسالة غير صالح.' });
      return;
    }
    const bot = getBotForUser(botId, req.auth!.userId);
    if (!bot) {
      res.status(404).json({ error: 'البوت غير موجود.' });
      return;
    }
    deleteBotAiMessage(messageId, bot.id, req.auth!.userId);
    res.json({ ok: true });
  }
);

app.delete('/api/bots/:id/ai-messages', requireAuth, (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  clearBotAiMessages(bot.id, req.auth!.userId);
  res.json({ ok: true });
});

app.post(
  '/api/bots/:id/ai-snapshots/:snapshotId/undo',
  requireAuth,
  async (req: AuthRequest, res: Response) => {
    const botId = parseIdParam(req.params.id);
    const snapshotId = parseIdParam(req.params.snapshotId);
    if (!botId || !snapshotId) {
      res.status(400).json({ error: 'بيانات التراجع غير صالحة.' });
      return;
    }
    const bot = getBotForUser(botId, req.auth!.userId);
    if (!bot) {
      res.status(404).json({ error: 'البوت غير موجود.' });
      return;
    }

    try {
      const result = await undoBotAiSnapshot({
        userId: req.auth!.userId,
        bot,
        snapshotId,
      });
      appendBotLog(
        bot.id,
        'system',
        `[DZ HOST AI] تم التراجع عن التعديل واستعادة ${result.restoredCount} ملفات للنسخة السابقة.`
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'تعذر استعادة النسخة السابقة.',
      });
    }
  }
);

// ---------- DISCORD API PROFILE & AVATAR ----------

app.post(
  '/api/bots/:id/avatar',
  requireAuth,
  upload.single('avatarFile'),
  (req: AuthRequest, res: Response) => {
    const botId = parseIdParam(req.params.id);
    if (!botId || !req.file) {
      res.status(400).json({ error: 'يرجى اختيار صورة صالحة.' });
      return;
    }
    const bot = getBotForUser(botId, req.auth!.userId);
    if (!bot) {
      res.status(404).json({ error: 'البوت غير موجود.' });
      return;
    }
    try {
      const avatarPath = saveAvatarUpload(
        req.auth!.userId,
        bot.id,
        req.file.buffer,
        req.file.mimetype
      );
      const updated = updateBotConfig(bot.id, req.auth!.userId, { customAvatarPath: avatarPath })!;
      res.json({ bot: toBotPublicDto(updated) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر رفع الصورة.' });
    }
  }
);

app.post('/api/bots/:id/discord/sync', requireAuth, async (req: AuthRequest, res: Response) => {
  const botId = parseIdParam(req.params.id);
  if (!botId) {
    res.status(400).json({ error: 'معرف البوت غير صالح.' });
    return;
  }
  const bot = getBotForUser(botId, req.auth!.userId);
  if (!bot) {
    res.status(404).json({ error: 'البوت غير موجود.' });
    return;
  }
  try {
    const token = decryptToken(bot.encrypted_token);
    const profile = await fetchDiscordBotProfile(token);
    const updated = updateBotConfig(bot.id, req.auth!.userId, {
      discordBotId: profile.id,
      discordUsername: profile.username,
      discordAvatarUrl: profile.avatarUrl,
    })!;
    res.json({
      bot: {
        ...toBotPublicDto(updated),
        telemetry: botSupervisor.getTelemetry(updated.id, updated),
        inviteUrl: buildDiscordInviteUrl(profile.id),
      },
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'تعذر المزامنة مع Discord API.',
    });
  }
});

app.patch(
  '/api/bots/:id/discord/profile',
  requireAuth,
  upload.single('avatarFile'),
  async (req: AuthRequest, res: Response) => {
    const botId = parseIdParam(req.params.id);
    if (!botId) {
      res.status(400).json({ error: 'معرف البوت غير صالح.' });
      return;
    }
    const bot = getBotForUser(botId, req.auth!.userId);
    if (!bot) {
      res.status(404).json({ error: 'البوت غير موجود.' });
      return;
    }

    try {
      const token = decryptToken(bot.encrypted_token);
      const body = req.body as { username?: string; useSavedAvatar?: string };
      let avatarDataUri: string | undefined;
      let savedCustomAvatarPath: string | undefined;

      if (req.file) {
        const mime = req.file.mimetype.toLowerCase();
        if (!['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'].includes(mime)) {
          res.status(400).json({ error: 'صيغة الصورة غير مدعومة.' });
          return;
        }
        avatarDataUri = `data:${mime};base64,${req.file.buffer.toString('base64')}`;
        savedCustomAvatarPath = saveAvatarUpload(req.auth!.userId, bot.id, req.file.buffer, mime);
      } else if (body.useSavedAvatar === 'true' && bot.custom_avatar_path) {
        const uri = readAvatarAsDataUri(bot.custom_avatar_path);
        if (uri) avatarDataUri = uri;
      }

      const profile = await updateDiscordBotProfile(token, {
        username: body.username?.trim() || undefined,
        avatarDataUri,
      });

      const updated = updateBotConfig(bot.id, req.auth!.userId, {
        name: body.username?.trim() || bot.name,
        discordBotId: profile.id,
        discordUsername: profile.username,
        discordAvatarUrl: profile.avatarUrl,
        customAvatarPath: savedCustomAvatarPath ?? bot.custom_avatar_path,
      })!;

      res.json({
        bot: {
          ...toBotPublicDto(updated),
          telemetry: botSupervisor.getTelemetry(updated.id, updated),
          inviteUrl: buildDiscordInviteUrl(profile.id),
        },
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'تعذر تحديث ملف البوت على Discord.',
      });
    }
  }
);

// ---------- HTTP + WEBSOCKET SERVER + VITE ----------

async function bootstrap() {
  const server = http.createServer(app);

  // Real-time WebSocket stream for authenticated users
  const wss = new WebSocketServer({ server, path: '/ws' });
  const socketUsers = new Map<WebSocket, number>();

  wss.on('connection', (ws, req) => {
    let authedUserId: number | null = null;

    const cookieToken = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
    if (cookieToken) {
      const payload = resolveAuthSession(cookieToken);
      if (payload) {
        authedUserId = payload.userId;
        socketUsers.set(ws, payload.userId);
        ws.send(JSON.stringify({ type: 'auth_ok', userId: payload.userId }));
      }
    }

    const authTimeout = setTimeout(() => {
      if (authedUserId === null && ws.readyState === WebSocket.OPEN) {
        ws.close(4001, 'Authentication required');
      }
    }, 8000);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as { type?: string; token?: string };
        if (msg.type === 'auth' && typeof msg.token === 'string') {
          const payload = resolveAuthSession(msg.token);
          if (!payload) {
            ws.close(4003, 'Invalid token');
            return;
          }
          authedUserId = payload.userId;
          clearTimeout(authTimeout);
          socketUsers.set(ws, payload.userId);
          ws.send(JSON.stringify({ type: 'auth_ok', userId: payload.userId }));
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      socketUsers.delete(ws);
    });
  });

  botSupervisor.subscribe((event) => {
    const serialized = JSON.stringify(event);
    for (const [ws, userId] of socketUsers.entries()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (
        event.type === 'host_telemetry' ||
        event.type === 'always_on_update' ||
        userId === event.userId
      ) {
        ws.send(serialized);
      }
    }
  });

  await botSupervisor.init();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`DZ HOST Control Plane listening on http://0.0.0.0:${PORT}`);
  });

  const gracefulExit = async () => {
    await botSupervisor.shutdownAll();
    wss.close();
    server.close(() => process.exit(0));
  };

  triggerProcessShutdownForRestart = gracefulExit;

  process.on('SIGINT', () => void gracefulExit());
  process.on('SIGTERM', () => void gracefulExit());
}

void bootstrap();
