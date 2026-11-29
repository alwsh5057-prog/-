import AdmZip from 'adm-zip';
import fs from 'node:fs';
import path from 'node:path';
import type { BotLanguage } from './db.ts';

export const DATA_ROOT = path.resolve(process.cwd(), 'data');
export const WORKSPACES_ROOT = path.join(DATA_ROOT, 'workspaces');
export const UPLOADS_ROOT = path.join(DATA_ROOT, 'uploads');

for (const dir of [DATA_ROOT, WORKSPACES_ROOT, UPLOADS_ROOT]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export interface WorkspaceFileEntry {
  path: string;
  name: string;
  size: number;
  updatedAt: string;
  isDirectory: boolean;
}

export function getBotWorkspaceDir(userId: number, botId: number): string {
  const userDir = path.resolve(WORKSPACES_ROOT, String(userId));
  if (!userDir.startsWith(WORKSPACES_ROOT + path.sep)) {
    throw new Error('مسار مستخدم غير صالح.');
  }
  const botDir = path.resolve(userDir, String(botId));
  if (!botDir.startsWith(userDir + path.sep)) {
    throw new Error('مسار بوت غير صالح.');
  }
  if (!fs.existsSync(botDir)) {
    fs.mkdirSync(botDir, { recursive: true });
  }
  return botDir;
}

export function removeBotWorkspaceDir(userId: number, botId: number): void {
  const botDir = path.resolve(WORKSPACES_ROOT, String(userId), String(botId));
  if (botDir.startsWith(WORKSPACES_ROOT + path.sep) && fs.existsSync(botDir)) {
    fs.rmSync(botDir, { recursive: true, force: true });
  }
}

export function resolveSafeFilePath(baseDir: string, relativePath: string): string {
  const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('\0') || path.isAbsolute(cleanRel)) {
    throw new Error('مسار الملف غير صالح.');
  }
  const resolved = path.resolve(baseDir, cleanRel);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
    throw new Error('الوصول خارج مجلد البوت غير مسموح به.');
  }
  return resolved;
}

const IGNORED_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv']);

export function listWorkspaceFiles(baseDir: string): WorkspaceFileEntry[] {
  const results: WorkspaceFileEntry[] = [];

  function walk(currentDir: string, relPrefix: string) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(currentDir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const stat = fs.statSync(fullPath);

      if (entry.isDirectory()) {
        results.push({
          path: relPath,
          name: entry.name,
          size: 0,
          updatedAt: stat.mtime.toISOString(),
          isDirectory: true,
        });
        walk(fullPath, relPath);
      } else if (entry.isFile()) {
        results.push({
          path: relPath,
          name: entry.name,
          size: stat.size,
          updatedAt: stat.mtime.toISOString(),
          isDirectory: false,
        });
      }
    }
  }

  if (fs.existsSync(baseDir)) {
    walk(baseDir, '');
  }
  return results;
}

export function readWorkspaceFile(baseDir: string, relativePath: string): string {
  const fullPath = resolveSafeFilePath(baseDir, relativePath);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw new Error('الملف غير موجود.');
  }
  const stat = fs.statSync(fullPath);
  if (stat.size > 2 * 1024 * 1024) {
    throw new Error('حجم الملف كبير جداً للتحرير المباشر (الحد الأقصى 2 ميجابايت).');
  }
  return fs.readFileSync(fullPath, 'utf8');
}

export function writeWorkspaceFile(baseDir: string, relativePath: string, content: string): void {
  const fullPath = resolveSafeFilePath(baseDir, relativePath);
  if (Buffer.byteLength(content, 'utf8') > 2 * 1024 * 1024) {
    throw new Error('حجم الملف يتجاوز الحد المسموح (2 ميجابايت).');
  }
  const parentDir = path.dirname(fullPath);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }
  fs.writeFileSync(fullPath, content, 'utf8');
}

export function deleteWorkspaceEntry(baseDir: string, relativePath: string): void {
  const fullPath = resolveSafeFilePath(baseDir, relativePath);
  if (fullPath === baseDir) {
    throw new Error('لا يمكن حذف المجلد الرئيسي للبوت.');
  }
  if (!fs.existsSync(fullPath)) {
    throw new Error('الملف أو المجلد غير موجود.');
  }
  fs.rmSync(fullPath, { recursive: true, force: true });
}

export function extractZipToWorkspace(baseDir: string, zipBuffer: Buffer): { extractedCount: number; detectedEntrypoint?: string } {
  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries();

  const fileEntries = entries.filter((entry) => {
    if (entry.isDirectory) return false;
    const norm = entry.entryName.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = norm.split('/').filter(Boolean);
    if (parts.length === 0) return false;
    if (parts.some((p) => p === '..' || p === '.' || IGNORED_DIRS.has(p))) return false;
    if (norm.startsWith('__MACOSX/')) return false;
    return true;
  });

  if (fileEntries.length === 0) {
    throw new Error('ملف ZIP فارغ أو لا يحتوي على ملفات صالحة.');
  }
  if (fileEntries.length > 300) {
    throw new Error('عدد الملفات داخل الأرشيف يتجاوز الحد الأقصى المسموح (300 ملف).');
  }

  let totalUncompressed = 0;
  for (const entry of fileEntries) {
    totalUncompressed += entry.header.size;
    if (totalUncompressed > 30 * 1024 * 1024) {
      throw new Error('الحجم الإجمالي للملفات بعد فك الضغط يتجاوز 30 ميجابايت.');
    }
  }

  // Strip common top-level wrapper folder if all entries share the exact same root folder
  const firstSegments = new Set(
    fileEntries.map((e) => e.entryName.replace(/\\/g, '/').replace(/^\/+/, '').split('/')[0])
  );
  const hasSharedRootFolder =
    firstSegments.size === 1 &&
    fileEntries.every((e) => e.entryName.replace(/\\/g, '/').replace(/^\/+/, '').includes('/'));
  const sharedRoot = hasSharedRootFolder ? Array.from(firstSegments)[0] + '/' : '';

  let extractedCount = 0;
  const extractedPaths: string[] = [];

  for (const entry of fileEntries) {
    let relPath = entry.entryName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (sharedRoot && relPath.startsWith(sharedRoot)) {
      relPath = relPath.slice(sharedRoot.length);
    }
    if (!relPath) continue;

    const targetPath = resolveSafeFilePath(baseDir, relPath);
    const parent = path.dirname(targetPath);
    if (!fs.existsSync(parent)) {
      fs.mkdirSync(parent, { recursive: true });
    }
    fs.writeFileSync(targetPath, entry.getData());
    extractedCount++;
    extractedPaths.push(relPath);
  }

  const preferredOrder = ['index.js', 'bot.js', 'main.js', 'app.js', 'src/index.js', 'main.py', 'bot.py', 'app.py'];
  const detectedEntrypoint = preferredOrder.find((candidate) => extractedPaths.includes(candidate));

  return { extractedCount, detectedEntrypoint };
}

const EXPORT_SKIP_FILES = new Set(['.dzhost-deps.hash']);

export function exportWorkspaceToZipBuffer(
  baseDir: string,
  options?: {
    standalone?: {
      botName: string;
      language: BotLanguage;
      entrypoint: string;
    };
  }
): {
  buffer: Buffer;
  fileCount: number;
} {
  if (!fs.existsSync(baseDir)) {
    throw new Error('مجلد البوت غير موجود.');
  }

  const zip = new AdmZip();
  let fileCount = 0;
  let totalBytes = 0;
  let hasEnvExample = false;
  const includedPaths = new Set<string>();

  function walk(currentDir: string, relPrefix: string) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (IGNORED_DIRS.has(entry.name)) continue;

      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const fullPath = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        walk(fullPath, relPath);
        continue;
      }

      if (!entry.isFile()) continue;

      const lower = entry.name.toLowerCase();
      if (EXPORT_SKIP_FILES.has(lower)) continue;
      if ((lower === '.env' || lower.startsWith('.env.')) && lower !== '.env.example') {
        continue;
      }
      if (lower === '.env.example') {
        hasEnvExample = true;
      }

      fileCount++;
      if (fileCount > 500) {
        throw new Error('عدد الملفات يتجاوز الحد الأقصى للتصدير (500 ملف).');
      }

      const stat = fs.statSync(fullPath);
      totalBytes += stat.size;
      if (totalBytes > 50 * 1024 * 1024) {
        throw new Error('حجم المشروع يتجاوز الحد الأقصى للتصدير (50 ميجابايت).');
      }

      const data = fs.readFileSync(fullPath);
      zip.addFile(relPath, data);
      includedPaths.add(relPath.toLowerCase());
    }
  }

  walk(baseDir, '');

  if (fileCount === 0) {
    throw new Error('لا توجد ملفات في مساحة العمل لتنزيلها.');
  }

  if (!hasEnvExample) {
    zip.addFile(
      '.env.example',
      Buffer.from('DISCORD_TOKEN=YOUR_DISCORD_BOT_TOKEN_HERE\n', 'utf8')
    );
  }

  if (options?.standalone) {
    const { botName, language, entrypoint } = options.standalone;
    const safeAppName =
      botName
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'discord-bot';

    if (!includedPaths.has('ecosystem.config.cjs')) {
      const pm2Config =
        language === 'python'
          ? `module.exports = {
  apps: [
    {
      name: ${JSON.stringify(safeAppName)},
      script: ${JSON.stringify(entrypoint)},
      interpreter: "python3",
      autorestart: true,
      max_restarts: 50,
      restart_delay: 5000,
      env_file: ".env"
    }
  ]
};
`
          : `module.exports = {
  apps: [
    {
      name: ${JSON.stringify(safeAppName)},
      script: ${JSON.stringify(entrypoint)},
      autorestart: true,
      max_restarts: 50,
      restart_delay: 5000,
      node_args: "--env-file-if-exists=.env"
    }
  ]
};
`;
      zip.addFile('ecosystem.config.cjs', Buffer.from(pm2Config, 'utf8'));
    }

    if (!includedPaths.has('dockerfile')) {
      const dockerfileContent =
        language === 'python'
          ? `FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt* ./
RUN if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt; fi
COPY . .
CMD ["python3", ${JSON.stringify(entrypoint)}]
`
          : `FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN if [ -f package.json ]; then npm install --omit=dev; fi
COPY . .
CMD ["node", ${JSON.stringify(entrypoint)}]
`;
      zip.addFile('Dockerfile', Buffer.from(dockerfileContent, 'utf8'));
    }

    if (!includedPaths.has('start_24_7.txt')) {
      const guide = `=== تشغيل البوت 24/7 بشكل مستقل ودائم ===
1. انسخ ملف .env.example إلى .env وضع توكن البوت الحقيقي داخل DISCORD_TOKEN=
2. اختر أي طريقة تشغيل دائم مجانية (تعمل حتى بعد إغلاق المتصفح وجهازك):

[أ] عبر Docker أو استضافة سحابية مجانية (مثل Koyeb / Fly.io / VPS Docker):
   docker build -t ${safeAppName} .
   docker run -d --restart=always --env-file .env --name ${safeAppName} ${safeAppName}

[ب] عبر PM2 على أي سيرفر Ubuntu/Linux مجاني (Oracle Cloud Always Free / VPS):
   ${language === 'python' ? 'pip install -r requirements.txt' : 'npm install --omit=dev'}
   npm install -g pm2
   pm2 start ecosystem.config.cjs
   pm2 save
   pm2 startup
`;
      zip.addFile('START_24_7.txt', Buffer.from(guide, 'utf8'));
    }
  }

  return {
    buffer: zip.toBuffer(),
    fileCount,
  };
}

export function saveAvatarUpload(userId: number, botId: number, buffer: Buffer, mimeType: string): string {
  const extMap: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
  };
  const ext = extMap[mimeType.toLowerCase()];
  if (!ext) {
    throw new Error('صيغة الصورة غير مدعومة. استخدم PNG أو JPG أو WEBP أو GIF.');
  }
  const userUploadDir = path.resolve(UPLOADS_ROOT, String(userId));
  if (!userUploadDir.startsWith(UPLOADS_ROOT + path.sep)) {
    throw new Error('مسار الرفع غير صالح.');
  }
  if (!fs.existsSync(userUploadDir)) {
    fs.mkdirSync(userUploadDir, { recursive: true });
  }
  const filename = `bot-${botId}-${Date.now()}${ext}`;
  const fullPath = path.resolve(userUploadDir, filename);
  if (!fullPath.startsWith(userUploadDir + path.sep)) {
    throw new Error('اسم الملف غير صالح.');
  }
  fs.writeFileSync(fullPath, buffer);
  return `/api/avatars/${userId}/${filename}`;
}

export function readAvatarAsDataUri(avatarPath: string): string | null {
  if (!avatarPath.startsWith('/api/avatars/')) return null;
  const parts = avatarPath.replace('/api/avatars/', '').split('/');
  if (parts.length !== 2) return null;
  const [userIdStr, filename] = parts;
  if (!/^\d+$/.test(userIdStr) || !/^[a-zA-Z0-9._-]+$/.test(filename)) return null;

  const fullPath = path.resolve(UPLOADS_ROOT, userIdStr, filename);
  if (!fullPath.startsWith(UPLOADS_ROOT + path.sep) || !fs.existsSync(fullPath)) {
    return null;
  }
  const ext = path.extname(filename).toLowerCase();
  const mimeMap: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
  };
  const mime = mimeMap[ext];
  if (!mime) return null;
  const base64 = fs.readFileSync(fullPath).toString('base64');
  return `data:${mime};base64,${base64}`;
}

export function getStarterFiles(language: BotLanguage, botName: string): Record<string, string> {
  if (language === 'python') {
    return {
      'main.py': `import os
import sys
import time
import json
import urllib.request
import urllib.error

TOKEN = os.environ.get("DISCORD_TOKEN", "").strip()
BOT_NAME = os.environ.get("BOT_NAME", ${JSON.stringify(botName)})

if not TOKEN:
    print("[ERROR] DISCORD_TOKEN is missing!", file=sys.stderr, flush=True)
    sys.exit(1)

try:
    import discord
    from discord.ext import commands

    intents = discord.Intents.default()
    intents.message_content = True
    bot = commands.Bot(command_prefix="!", intents=intents)

    @bot.event
    async def on_ready():
        print(f"[READY] Logged in as {bot.user} (ID: {bot.user.id})", flush=True)

    @bot.command()
    async def ping(ctx):
        await ctx.send(f"Pong! {round(bot.latency * 1000)}ms - Hosted on DZ HOST")

    print(f"[DZ HOST] Starting Python discord.py bot: {BOT_NAME}", flush=True)
    bot.run(TOKEN)

except ImportError:
    print("[INFO] discord.py not installed in sandbox; running lightweight Discord API monitor.", flush=True)
    req = urllib.request.Request(
        "https://discord.com/api/v10/users/@me",
        headers={"Authorization": f"Bot {TOKEN}", "User-Agent": "DZ-HOST/1.0"}
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            me = json.loads(resp.read().decode("utf-8"))
            print(f"[READY] Verified Discord Bot: {me.get('username')} (ID: {me.get('id')})", flush=True)
    except urllib.error.HTTPError as err:
        print(f"[DISCORD API] HTTP {err.code}: Check bot token validity.", file=sys.stderr, flush=True)
    except Exception as exc:
        print(f"[WARN] Network check failed: {exc}", file=sys.stderr, flush=True)

    tick = 0
    while True:
        tick += 1
        print(f"[HEARTBEAT #{tick}] {BOT_NAME} is alive in isolated Python runtime", flush=True)
        time.sleep(15)
`,
      'requirements.txt': `discord.py>=2.4.0\n`,
    };
  }

  return {
    'index.js': `import { Client, GatewayIntentBits, Events } from 'discord.js';

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error('[ERROR] DISCORD_TOKEN environment variable is missing.');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
  ],
});

client.once(Events.ClientReady, (readyClient) => {
  console.log(\`[READY] Logged in as \${readyClient.user.tag} (ID: \${readyClient.user.id})\`);
  console.log(\`[INFO] Serving \${readyClient.guilds.cache.size} Discord servers on DZ HOST\`);
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot) return;
  if (message.content === '!ping') {
    await message.reply(\`Pong! \${client.ws.ping}ms — DZ HOST\`);
  }
});

client.on(Events.Error, (err) => {
  console.error('[DISCORD CLIENT ERROR]', err.message);
});

process.on('SIGTERM', () => {
  console.log('[SHUTDOWN] Gracefully stopping bot...');
  client.destroy();
  process.exit(0);
});

console.log('[DZ HOST] Connecting to Discord Gateway...');
client.login(token).catch((err) => {
  console.error('[LOGIN FAILED]', err.message);
  process.exit(1);
});
`,
    'package.json': JSON.stringify(
      {
        name: botName.toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'dzhost-bot',
        version: '1.0.0',
        type: 'module',
        main: 'index.js',
        scripts: {
          start: 'node index.js',
        },
        dependencies: {
          'discord.js': '^14.16.3',
        },
      },
      null,
      2
    ),
  };
}
