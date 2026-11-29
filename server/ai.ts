import AdmZip from 'adm-zip';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { aiCoordinator, aiKeyPool } from './aiQueue.ts';
import {
  deleteBotAiSnapshot,
  getBotAiSnapshot,
  getBotLogs,
  listBotAiMemories,
  listBotAiMessages,
  saveBotAiSnapshot,
  upsertBotAiMemory,
  type AiMemoryKind,
  type BotAiMemoryDto,
  type BotAiSnapshotEntry,
  type BotRecord,
} from './db.ts';
import {
  deleteWorkspaceEntry,
  getBotWorkspaceDir,
  listWorkspaceFiles,
  readWorkspaceFile,
  resolveSafeFilePath,
  writeWorkspaceFile,
  type WorkspaceFileEntry,
} from './files.ts';

const execFileAsync = promisify(execFile);

export interface AiAppliedFile {
  path: string;
  action: 'created' | 'updated';
  description: string;
}

export interface AiGenerateFilesResult {
  summary: string;
  appliedFiles: AiAppliedFile[];
  snapshotId: number | null;
  files: WorkspaceFileEntry[];
}

export interface AiChatInputMessage {
  role: 'user' | 'model';
  text: string;
}

export interface AiChatAttachment {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

export type GeminiContentPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export type AiThinkingMode = 'deep' | 'fast';

export interface AiChatResult {
  reply: string;
  appliedFiles: AiAppliedFile[];
  snapshotId: number | null;
  files: WorkspaceFileEntry[] | null;
  memories?: BotAiMemoryDto[];
}

interface CandidateAiFile {
  path: string;
  content: string;
  description: string;
}

const MAX_ATTACHMENTS_PER_MSG = 6;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const ALLOWED_TEXT_EXTS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.json',
  '.txt',
  '.md',
  '.log',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.csv',
  '.html',
  '.css',
  '.sql',
  '.sh',
  '.xml',
  '.svg',
]);

function detectImageMimeFromMagic(buf: Buffer): string | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 6) {
    const hdr = buf.subarray(0, 6).toString('ascii');
    if (hdr === 'GIF87a' || hdr === 'GIF89a') return 'image/gif';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function buildGeminiPartsFromAttachments(attachments: AiChatAttachment[]): GeminiContentPart[] {
  if (attachments.length === 0) return [];
  if (attachments.length > MAX_ATTACHMENTS_PER_MSG) {
    throw new Error(`الحد الأقصى للمرفقات هو ${MAX_ATTACHMENTS_PER_MSG} ملفات في الرسالة الواحدة.`);
  }

  const parts: GeminiContentPart[] = [];

  for (const att of attachments) {
    const safeName =
      path
        .basename(att.name || 'attachment')
        .replace(/[\r\n\0]/g, '')
        .trim()
        .slice(0, 120) || 'attachment';
    const lowerName = safeName.toLowerCase();
    const ext = path.extname(lowerName);

    if (!att.buffer || att.buffer.length === 0) {
      throw new Error(`الملف "${safeName}" فارغ.`);
    }
    if (att.buffer.length > MAX_ATTACHMENT_BYTES) {
      throw new Error(`حجم الملف "${safeName}" يتجاوز الحد المسموح (8 ميجابايت).`);
    }
    if (lowerName === '.env' || (lowerName.startsWith('.env.') && lowerName !== '.env.example')) {
      throw new Error(`تم رفض الملف "${safeName}" لحماية بيانات البيئة السرية.`);
    }

    const rawMime = (att.mimeType || '').toLowerCase().split(';')[0].trim();
    const normalizedMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    const magicImageMime = detectImageMimeFromMagic(att.buffer);

    if (
      magicImageMime ||
      ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(normalizedMime)
    ) {
      if (!magicImageMime) {
        throw new Error(`الصورة "${safeName}" تالفة أو صيغتها غير صالحة.`);
      }
      parts.push({ text: `[صورة مرفقة من المستخدم: ${safeName}]` });
      parts.push({
        inlineData: {
          mimeType: magicImageMime,
          data: att.buffer.toString('base64'),
        },
      });
      continue;
    }

    if (normalizedMime === 'application/pdf' || ext === '.pdf') {
      if (att.buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
        throw new Error(`ملف PDF "${safeName}" غير صالح.`);
      }
      parts.push({ text: `[ملف PDF مرفق من المستخدم: ${safeName}]` });
      parts.push({
        inlineData: {
          mimeType: 'application/pdf',
          data: att.buffer.toString('base64'),
        },
      });
      continue;
    }

    if (
      ext === '.zip' ||
      normalizedMime === 'application/zip' ||
      normalizedMime === 'application/x-zip-compressed'
    ) {
      if (att.buffer.length < 4 || att.buffer[0] !== 0x50 || att.buffer[1] !== 0x4b) {
        throw new Error(`الأرشيف "${safeName}" ليس ملف ZIP صالحاً.`);
      }
      try {
        const zip = new AdmZip(att.buffer);
        const zipBlocks: string[] = [];
        let totalExtractedChars = 0;

        for (const entry of zip.getEntries()) {
          if (entry.isDirectory) continue;
          const entryNorm = entry.entryName.replace(/\\/g, '/').replace(/^\/+/, '');
          if (!entryNorm || entryNorm.includes('..') || isBlockedAiPath(entryNorm)) continue;
          const entryLower = entryNorm.toLowerCase();
          if (entryLower.startsWith('__macosx/')) continue;
          const entryExt = path.extname(entryLower);
          if (!ALLOWED_TEXT_EXTS.has(entryExt) && !entryLower.endsWith('.env.example')) continue;
          if (entry.header.size > 120 * 1024) continue;

          const data = entry.getData();
          if (data.includes(0)) continue;
          const textContent = data.toString('utf8');
          if (totalExtractedChars + textContent.length > 42_000) break;
          zipBlocks.push(`--- ZIP ENTRY: ${entryNorm} ---\n${textContent}`);
          totalExtractedChars += textContent.length;
          if (zipBlocks.length >= 12) break;
        }

        if (zipBlocks.length === 0) {
          throw new Error(`لم يتم العثور على ملفات كود أو نصوص قابلة للقراءة داخل "${safeName}".`);
        }

        parts.push({
          text: `--- أرشيف ZIP مرفق (${safeName}) ---\n${zipBlocks.join('\n\n')}`,
        });
        continue;
      } catch (err) {
        if (err instanceof Error && err.message.includes(safeName)) throw err;
        throw new Error(`تعذر قراءة محتويات ملف ZIP "${safeName}".`);
      }
    }

    const isAllowedText =
      ALLOWED_TEXT_EXTS.has(ext) ||
      lowerName === '.env.example' ||
      normalizedMime.startsWith('text/') ||
      normalizedMime === 'application/json' ||
      normalizedMime === 'application/javascript' ||
      normalizedMime === 'application/typescript';

    if (isAllowedText) {
      if (att.buffer.length > 512 * 1024) {
        throw new Error(`الملف النصي "${safeName}" كبير جداً (الحد 512 كيلوبايت للملفات البرمجية).`);
      }
      if (att.buffer.includes(0)) {
        throw new Error(`الملف "${safeName}" يحتوي على بيانات ثنائية غير نصية.`);
      }
      const decoded = att.buffer.toString('utf8').slice(0, 45_000);
      parts.push({
        text: `--- ملف مرفق من المستخدم (${safeName}) ---\n${decoded}`,
      });
      continue;
    }

    throw new Error(
      `صيغة الملف "${safeName}" غير مدعومة. الصيغ المدعومة: الصور (PNG, JPG, WEBP, GIF)، ملفات PDF، ملفات ZIP، وملفات الأكواد والنصوص.`
    );
  }

  return parts;
}

function isBlockedAiPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!norm || norm.includes('\0') || norm.startsWith('/') || norm.includes('..')) {
    return true;
  }
  const lower = norm.toLowerCase();
  const base = lower.split('/').pop() || '';
  if (base.startsWith('.env') || base === 'package-lock.json' || base === 'yarn.lock') {
    return true;
  }
  const segments = lower.split('/');
  if (segments.some((s) => s === 'node_modules' || s === '.git' || s === '__pycache__' || s === '.venv')) {
    return true;
  }
  return false;
}

const CODE_MEMORY_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.py']);
const BOILERPLATE_EVENTS = new Set([
  'ready',
  'clientready',
  'interactioncreate',
  'messagecreate',
  'error',
  'warn',
  'sigterm',
  'sigint',
  'sighup',
  'exit',
  'uncaughtexception',
  'unhandledrejection',
  'on_ready',
  'on_message',
  'on_command_error',
]);

export interface ExtractedProtectedSymbol {
  memoryKey: string;
  kind: AiMemoryKind;
  title: string;
  filePath: string;
}

export function extractProtectedSymbolsFromCode(
  relPath: string,
  content: string
): ExtractedProtectedSymbol[] {
  const ext = path.extname(relPath).toLowerCase();
  if (!CODE_MEMORY_EXTENSIONS.has(ext) || !content.trim()) return [];

  const found = new Map<string, ExtractedProtectedSymbol>();
  const add = (kind: AiMemoryKind, rawName: string, prefixDisplay = '') => {
    const clean = rawName.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!clean || clean.length < 2 || clean.length > 48) return;
    if (kind === 'event' && BOILERPLATE_EVENTS.has(clean)) return;
    const key = `${kind}:${clean}`;
    if (!found.has(key)) {
      found.set(key, {
        memoryKey: key,
        kind,
        title: `${prefixDisplay}${clean}`,
        filePath: relPath,
      });
    }
  };

  if (ext === '.py') {
    const pySlashRe =
      /@(?:[\w.]+\.)?(?:tree\.command|app_commands\.command|slash_command)\s*\([^)]*name\s*=\s*['"]([a-zA-Z0-9_-]{2,32})['"]/g;
    for (const m of content.matchAll(pySlashRe)) add('slash', m[1], '/');

    const pySlashAsyncRe =
      /@(?:[\w.]+\.)?(?:tree\.command|app_commands\.command|slash_command)\s*(?:\([^)]*\))?\s*\n\s*(?:@[^\n]+\n\s*)*async\s+def\s+([a-zA-Z0-9_]{2,32})\s*\(/g;
    for (const m of content.matchAll(pySlashAsyncRe)) add('slash', m[1], '/');

    const pyCmdNameRe =
      /@(?:bot|client|commands)\.command\s*\([^)]*name\s*=\s*['"]([a-zA-Z0-9_-]{2,32})['"]/g;
    for (const m of content.matchAll(pyCmdNameRe)) add('prefix', m[1], '!');

    const pyCmdAsyncRe =
      /@(?:bot|client|commands)\.command\s*(?:\([^)]*\))?\s*\n\s*(?:@[^\n]+\n\s*)*async\s+def\s+([a-zA-Z0-9_]{2,32})\s*\(/g;
    for (const m of content.matchAll(pyCmdAsyncRe)) add('prefix', m[1], '!');

    const pyEventRe =
      /@(?:bot\.event|commands\.Cog\.listener\s*\([^)]*\))\s*\n\s*async\s+def\s+(on_[a-zA-Z0-9_]{2,40})\s*\(/g;
    for (const m of content.matchAll(pyEventRe)) add('event', m[1]);
  } else {
    // JS / TS discord.js patterns
    const slashSetNameRe = /\.setName\s*\(\s*['"`]([a-zA-Z0-9_-]{2,32})['"`]\s*\)/g;
    for (const m of content.matchAll(slashSetNameRe)) {
      const before = content.slice(Math.max(0, (m.index ?? 0) - 90), m.index ?? 0);
      if (/add\w*Option\s*\([^)]*$/i.test(before) || /(?:option|opt)\s*$/i.test(before)) {
        continue;
      }
      add('slash', m[1], '/');
    }

    const slashCmdNameEqRe = /commandName\s*===?\s*['"`]([a-zA-Z0-9_-]{2,32})['"`]/g;
    for (const m of content.matchAll(slashCmdNameEqRe)) add('slash', m[1], '/');

    const prefixEqRe =
      /(?:command|cmd|commandName)\s*===?\s*['"`](?:!|\?|\/|\.)?([a-zA-Z0-9_-]{2,32})['"`]/g;
    for (const m of content.matchAll(prefixEqRe)) {
      if (!found.has(`slash:${m[1].toLowerCase()}`)) {
        add('prefix', m[1], '!');
      }
    }

    const contentEqRe =
      /\.content(?:\s*\.\s*(?:trim|toLowerCase)\(\))*\s*===?\s*['"`]([!?./])([a-zA-Z0-9_-]{2,32})['"`]/g;
    for (const m of content.matchAll(contentEqRe)) add('prefix', m[2], m[1]);

    const prefixStartsWithRe = /\.startsWith\s*\(\s*['"`]([!?./])([a-zA-Z0-9_-]{2,32})['"`]\s*\)/g;
    for (const m of content.matchAll(prefixStartsWithRe)) add('prefix', m[2], m[1]);

    if (/(?:^|\/)(?:commands|slash|cogs)\//i.test(relPath)) {
      const objNameRe = /\bname\s*:\s*['"`]([a-zA-Z0-9_-]{2,32})['"`]/g;
      for (const m of content.matchAll(objNameRe)) {
        if (!found.has(`slash:${m[1].toLowerCase()}`) && !found.has(`prefix:${m[1].toLowerCase()}`)) {
          add('slash', m[1], '/');
        }
      }
    }

    const jsEventRe =
      /\b(?:client|bot|this)\.(?:on|once)\s*\(\s*(?:['"`]([a-zA-Z0-9_]{3,40})['"`]|Events\.([A-Za-z0-9_]{3,40}))/g;
    for (const m of content.matchAll(jsEventRe)) {
      add('event', (m[1] || m[2] || '').trim());
    }
  }

  return Array.from(found.values());
}

export function syncWorkspaceMemories(
  botId: number,
  userId: number,
  workspaceDir: string
): BotAiMemoryDto[] {
  const entries = listWorkspaceFiles(workspaceDir);
  for (const entry of entries) {
    if (entry.isDirectory || entry.size > 160 * 1024) continue;
    const ext = path.extname(entry.path).toLowerCase();
    if (!CODE_MEMORY_EXTENSIONS.has(ext)) continue;
    try {
      const content = readWorkspaceFile(workspaceDir, entry.path);
      const symbols = extractProtectedSymbolsFromCode(entry.path, content);
      for (const sym of symbols) {
        upsertBotAiMemory({
          botId,
          userId,
          memoryKey: sym.memoryKey,
          kind: sym.kind,
          title: sym.title,
          details:
            sym.kind === 'slash'
              ? `أمر سلاش محمي في ${sym.filePath}`
              : sym.kind === 'prefix'
              ? `أمر نصي محمي في ${sym.filePath}`
              : `مستمع حدث محمي في ${sym.filePath}`,
          filePath: sym.filePath,
          locked: true,
        });
      }
    } catch {
      // skip unreadable files
    }
  }
  return listBotAiMemories(botId, userId);
}

function collectBotContextFiles(
  workspaceDir: string,
  entries: WorkspaceFileEntry[],
  entrypoint: string,
  activeFilePath?: string
): Array<{ path: string; content: string }> {
  const fileEntries = entries.filter((e) => !e.isDirectory);
  const priorityOrder = [
    'notes.md',
    entrypoint,
    activeFilePath,
    'package.json',
    'requirements.txt',
    'config.js',
    'config.py',
    'config.json',
    'index.js',
    'main.py',
  ].filter((v): v is string => Boolean(v));

  const ordered: WorkspaceFileEntry[] = [];
  const seen = new Set<string>();

  for (const p of priorityOrder) {
    const match = fileEntries.find((f) => f.path === p);
    if (match && !seen.has(match.path)) {
      ordered.push(match);
      seen.add(match.path);
    }
  }
  for (const f of fileEntries) {
    if (!seen.has(f.path) && /^(commands|events|cogs|handlers|utils)\//i.test(f.path)) {
      ordered.push(f);
      seen.add(f.path);
    }
  }
  for (const f of fileEntries) {
    if (!seen.has(f.path)) {
      ordered.push(f);
      seen.add(f.path);
    }
  }

  const collected: Array<{ path: string; content: string }> = [];
  let totalChars = 0;

  for (const file of ordered.slice(0, 28)) {
    if (file.size > 90 * 1024) continue;
    try {
      const content = readWorkspaceFile(workspaceDir, file.path);
      if (totalChars + content.length > 95_000) continue;
      collected.push({ path: file.path, content });
      totalChars += content.length;
    } catch {
      // skip unreadable/binary files
    }
  }

  return collected;
}

const geminiClientCache = new Map<string, GoogleGenAI>();

function getOrCreateGeminiClient(apiKey: string): GoogleGenAI {
  let client = geminiClientCache.get(apiKey);
  if (!client) {
    client = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    geminiClientCache.set(apiKey, client);
  }
  return client;
}

function acquirePooledGeminiClient(excludeIndices?: Set<number>): {
  ai: GoogleGenAI;
  keyIndex: number;
  release: () => void;
} {
  const lease = aiKeyPool.acquireKey(excludeIndices);
  return {
    ai: getOrCreateGeminiClient(lease.apiKey),
    keyIndex: lease.index,
    release: lease.release,
  };
}

function mapGeminiError(err: unknown): Error {
  console.error('[DZ HOST AI Error]', err);
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID') || msg.includes('API key')) {
    return new Error('مفتاح Gemini API غير صالح أو غير مفعّل؛ يرجى التحقق من المفتاح في Settings > Secrets.');
  }
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
    return new Error('تم تجاوز حد الطلبات المؤقت لخدمة الذكاء الاصطناعي، يرجى المحاولة بعد قليل.');
  }
  if (msg.includes('503') || msg.includes('UNAVAILABLE') || msg.includes('aborted') || msg.includes('AbortError') || msg.includes('TIMEOUT')) {
    return new Error('خادم الذكاء الاصطناعي بطيء أو يشهد ضغطاً مؤقتاً الآن، حاول الإرسال مرة أخرى بعد بضع ثوانٍ.');
  }
  if (msg.includes('404') || msg.includes('NOT_FOUND')) {
    return new Error('نموذج الذكاء الاصطناعي المطلوب غير متاح حالياً في هذا الحساب.');
  }
  return new Error(`تعذر التواصل مع خدمة الذكاء الاصطناعي: ${msg}`);
}

function isTransientHighDemandError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('500') ||
    msg.includes('INTERNAL') ||
    msg.includes('overloaded') ||
    msg.includes('fetch failed') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('aborted') ||
    msg.includes('AbortError') ||
    msg.includes('TIMEOUT')
  );
}

function userExplicitlyRequestedRemoval(latestUserPrompt: string): boolean {
  const text = latestUserPrompt.toLowerCase();
  return /(احذف الكل|امسح الكل|ابدأ من الصفر|wipe all|reset from scratch|rewrite from scratch)/i.test(
    text
  );
}

function userExplicitlyRequestedSymbolRemoval(latestUserPrompt: string, title: string): boolean {
  const bare = title.replace(/^[!/?.]+/, '').toLowerCase();
  if (!bare) return false;
  const escaped = bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hasDeleteVerb = /(احذف|امسح|شيل|ازل|أزل|الغي|إلغاء|delete|remove|drop)/i.test(
    latestUserPrompt
  );
  const mentionsSymbol = new RegExp(`(^|[\\s!/?.])${escaped}($|[\\s،,.])`, 'i').test(
    latestUserPrompt
  );
  return hasDeleteVerb && mentionsSymbol;
}

const TRUNCATION_PLACEHOLDER_PATTERNS = [
  /\/\/\s*\.{3,}\s*(rest|existing|remaining|previous|keep|more|code)/i,
  /#\s*\.{3,}\s*(rest|existing|remaining|previous|keep|more|code)/i,
  /\/\*\s*\.{3,}\s*(rest|existing|remaining|previous|keep|more|code)/i,
  /(?:\/\/|#)\s*\.{0,3}\s*(?:باقي الكود|الكود القديم|بقية الكود|الكود السابق|كما هو)/i,
];

async function validateCandidateFiles(
  workspaceDir: string,
  candidates: CandidateAiFile[],
  latestUserPrompt: string,
  protectedMemories: BotAiMemoryDto[] = []
): Promise<string[]> {
  const issues: string[] = [];
  const allowShrink = userExplicitlyRequestedRemoval(latestUserPrompt);

  // Locate package.json (either candidate override or existing workspace) so `node --check` knows ESM vs CJS
  const candidatePkg = candidates.find((c) => c.path === 'package.json');
  let packageJsonContent: string | null = candidatePkg ? candidatePkg.content : null;
  if (packageJsonContent === null) {
    try {
      packageJsonContent = readWorkspaceFile(workspaceDir, 'package.json');
    } catch {
      packageJsonContent = null;
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dzhost-aicheck-'));
  try {
    if (packageJsonContent !== null) {
      try {
        JSON.parse(packageJsonContent);
        fs.writeFileSync(path.join(tmpDir, 'package.json'), packageJsonContent, 'utf8');
      } catch (err) {
        issues.push(`ملف package.json يحتوي على JSON غير صالح: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    for (const file of candidates) {
      const resolved = resolveSafeFilePath(workspaceDir, file.path);
      const existed = fs.existsSync(resolved) && fs.statSync(resolved).isFile();

      // 1. Check truncation placeholders
      for (const pattern of TRUNCATION_PLACEHOLDER_PATTERNS) {
        if (pattern.test(file.content)) {
          issues.push(`الملف ${file.path} يحتوي على عبارة اختصار وهمية بدلاً من كتابة الكود كاملاً.`);
          break;
        }
      }

      // 2. Non-destructive shrink check on existing files (and notes.md bullet preservation)
      if (existed && !allowShrink) {
        try {
          const oldContent = fs.readFileSync(resolved, 'utf8');
          if (file.path.toLowerCase() === 'notes.md') {
            const oldBullets = oldContent.split('\n').filter((l) => l.trim().startsWith('- ')).length;
            const newBullets = file.content.split('\n').filter((l) => l.trim().startsWith('- ')).length;
            if (oldBullets >= 4 && newBullets < Math.floor(oldBullets * 0.6)) {
              issues.push(
                `ملف الذاكرة notes.md فقد نقاطاً سابقة (${oldBullets} -> ${newBullets})؛ يجب الإبقاء على كل القرارات والأوامر القديمة وإضافة الجديد فقط.`
              );
            }
          } else if (!file.path.toLowerCase().endsWith('.md')) {
            const oldLines = oldContent.split('\n').filter((l) => l.trim().length > 0).length;
            const newLines = file.content.split('\n').filter((l) => l.trim().length > 0).length;
            if (oldLines >= 18 && newLines < Math.floor(oldLines * 0.5)) {
              issues.push(
                `تم تقليص الملف ${file.path} بشكل حاد من ${oldLines} سطراً إلى ${newLines} سطراً، مما يدل على احتمال حذف كود قديم مهم دون طلب.`
              );
            }
          }
        } catch {
          // ignore
        }
      }

      // 3. Language-level syntax verification
      const ext = path.extname(file.path).toLowerCase();
      if (ext === '.json') {
        try {
          JSON.parse(file.content);
        } catch (err) {
          issues.push(`خطأ JSON في ${file.path}: ${err instanceof Error ? err.message : String(err)}`);
        }
      } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
        const tempFile = path.join(tmpDir, file.path);
        fs.mkdirSync(path.dirname(tempFile), { recursive: true });
        fs.writeFileSync(tempFile, file.content, 'utf8');
        try {
          await aiCoordinator.runWithSyntaxSemaphore(() =>
            execFileAsync('node', ['--check', tempFile], { timeout: 5000 })
          );
        } catch (err: unknown) {
          const stderr =
            typeof err === 'object' && err !== null && 'stderr' in err
              ? String((err as { stderr?: unknown }).stderr || '')
              : '';
          const msg = stderr.trim() || (err instanceof Error ? err.message : String(err));
          issues.push(`خطأ برمجي (SyntaxError) في ${file.path}:\n${msg.slice(0, 600)}`);
        }
      } else if (ext === '.py') {
        const tempFile = path.join(tmpDir, file.path);
        fs.mkdirSync(path.dirname(tempFile), { recursive: true });
        fs.writeFileSync(tempFile, file.content, 'utf8');
        try {
          await aiCoordinator.runWithSyntaxSemaphore(() =>
            execFileAsync('python3', ['-B', '-m', 'py_compile', tempFile], { timeout: 5000 })
          );
        } catch (err: unknown) {
          const stderr =
            typeof err === 'object' && err !== null && 'stderr' in err
              ? String((err as { stderr?: unknown }).stderr || '')
              : '';
          const msg = stderr.trim() || (err instanceof Error ? err.message : String(err));
          issues.push(`خطأ صياغة Python في ${file.path}:\n${msg.slice(0, 600)}`);
        }
      }
    }

    // 4. Protected Command & Event Anti-Deletion Guard across resulting workspace
    const lockedCodeMemories = protectedMemories.filter(
      (m) => m.locked && (m.kind === 'slash' || m.kind === 'prefix' || m.kind === 'event')
    );
    if (lockedCodeMemories.length > 0 && !allowShrink) {
      const resultingCodeMap = new Map<string, string>();
      for (const entry of listWorkspaceFiles(workspaceDir)) {
        if (entry.isDirectory || entry.size > 160 * 1024) continue;
        const ext = path.extname(entry.path).toLowerCase();
        if (!CODE_MEMORY_EXTENSIONS.has(ext)) continue;
        try {
          resultingCodeMap.set(entry.path, readWorkspaceFile(workspaceDir, entry.path));
        } catch {
          // ignore
        }
      }
      for (const cand of candidates) {
        const ext = path.extname(cand.path).toLowerCase();
        if (CODE_MEMORY_EXTENSIONS.has(ext)) {
          resultingCodeMap.set(cand.path, cand.content);
        }
      }

      const resultingSymbolKeys = new Set<string>();
      const combinedLower = Array.from(resultingCodeMap.values()).join('\n').toLowerCase();

      for (const [relPath, code] of resultingCodeMap.entries()) {
        for (const sym of extractProtectedSymbolsFromCode(relPath, code)) {
          resultingSymbolKeys.add(sym.memoryKey);
        }
      }

      for (const mem of lockedCodeMemories) {
        if (userExplicitlyRequestedSymbolRemoval(latestUserPrompt, mem.title)) {
          continue;
        }
        const colonIdx = mem.memoryKey.indexOf(':');
        const bareName = colonIdx >= 0 ? mem.memoryKey.slice(colonIdx + 1) : mem.memoryKey;
        const presentBySymbol = resultingSymbolKeys.has(mem.memoryKey);
        const presentAcrossRefactoredKind =
          resultingSymbolKeys.has(`slash:${bareName}`) || resultingSymbolKeys.has(`prefix:${bareName}`);
        const presentInText =
          bareName.length >= 2 &&
          (combinedLower.includes(`'${bareName}'`) ||
            combinedLower.includes(`"${bareName}"`) ||
            combinedLower.includes(`\`${bareName}\``) ||
            combinedLower.includes(`!${bareName}`) ||
            combinedLower.includes(`/${bareName}`) ||
            combinedLower.includes(`def ${bareName}(`) ||
            combinedLower.includes(`events.${bareName}`));

        if (!presentBySymbol && !presentAcrossRefactoredKind && !presentInText) {
          issues.push(
            `حماية الذاكرة الدائمة: الأمر أو الحدث المحمي "${mem.title}" (من ${mem.filePath || 'ملفات البوت'}) اختفى في هذا التعديل! ممنوع حذف أي أمر قديم — أعد كتابته ودمجه كاملاً مع الميزات الجديدة.`
          );
        }
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return issues;
}

async function callGeminiStructured(
  systemInstruction: string,
  contents: Array<{ role: string; parts: GeminiContentPart[] }>,
  schemaConfig: Record<string, unknown>,
  thinkingMode: AiThinkingMode = 'deep'
): Promise<{ reply: string; files: CandidateAiFile[] }> {
  const attempts: Array<{ model: string; thinkingLevel?: ThinkingLevel; timeoutMs: number }> =
    thinkingMode === 'fast'
      ? [
          { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, timeoutMs: 18_000 },
          { model: 'gemini-3.1-flash-lite', timeoutMs: 18_000 },
        ]
      : [
          { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.XHIGH, timeoutMs: 32_000 },
          { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.HIGH, timeoutMs: 24_000 },
          { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.MEDIUM, timeoutMs: 20_000 },
          { model: 'gemini-3.1-flash-lite', timeoutMs: 20_000 },
        ];

  let rawText = '';
  let lastError: unknown = null;
  const triedKeyIndices = new Set<number>();

  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lease = acquirePooledGeminiClient(triedKeyIndices);
    triedKeyIndices.add(lease.keyIndex);

    try {
      const response = await Promise.race([
        lease.ai.models.generateContent({
          model: attempt.model,
          contents,
          config: {
            abortSignal: controller.signal,
            systemInstruction,
            ...(attempt.thinkingLevel
              ? {
                  thinkingConfig: {
                    thinkingLevel: attempt.thinkingLevel,
                  },
                }
              : {}),
            responseMimeType: 'application/json',
            responseSchema: schemaConfig,
          },
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error(`TIMEOUT after ${attempt.timeoutMs}ms on ${attempt.model}`));
          }, attempt.timeoutMs);
        }),
      ]);
      aiKeyPool.markSuccess(lease.keyIndex);
      rawText = (response.text ?? '').trim();
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[DZ HOST AI attempt ${i + 1}/${attempts.length} failed (${attempt.model})]:`,
        errMsg
      );
      if (isTransientHighDemandError(err)) {
        aiKeyPool.markTransientFailure(lease.keyIndex);
      }
      if (!isTransientHighDemandError(err) || i === attempts.length - 1) {
        throw mapGeminiError(err);
      }
      const jitter = Math.floor(Math.random() * 350);
      await new Promise((r) => setTimeout(r, Math.min(5000, 350 * 2 ** i + jitter)));
    } finally {
      if (timer) clearTimeout(timer);
      lease.release();
    }
  }

  if (lastError) {
    throw mapGeminiError(lastError);
  }

  let parsed: {
    reply?: string;
    files?: Array<{ path?: string; content?: string; description?: string }>;
  };

  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('أرجع المساعد استجابة غير متوقعة، يرجى إعادة المحاولة.');
  }

  const normalizedFiles: CandidateAiFile[] = [];
  const seenPaths = new Set<string>();

  for (const item of Array.isArray(parsed.files) ? parsed.files : []) {
    const relPath = (item.path || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!relPath || isBlockedAiPath(relPath) || seenPaths.has(relPath)) continue;
    seenPaths.add(relPath);
    normalizedFiles.push({
      path: relPath,
      content: typeof item.content === 'string' ? item.content : '',
      description: (item.description || 'تعديل بواسطة المساعد الذكي').trim(),
    });
  }

  return {
    reply: (parsed.reply || 'تمت معالجة طلبك.').trim(),
    files: normalizedFiles,
  };
}

export async function generateAndApplyBotFiles(params: {
  userId: number;
  bot: BotRecord;
  prompt: string;
  activeFilePath?: string;
}): Promise<AiGenerateFilesResult> {
  const res = await chatWithBotAi({
    userId: params.userId,
    bot: params.bot,
    messages: [{ role: 'user', text: params.prompt }],
    activeFilePath: params.activeFilePath,
    requireFiles: true,
  });

  if (res.appliedFiles.length === 0) {
    throw new Error('لم يولّد الذكاء الاصطناعي أي ملفات لهذا الطلب، حاول توضيح المطلوب بشكل أدق.');
  }

  return {
    summary: res.reply,
    appliedFiles: res.appliedFiles,
    snapshotId: res.snapshotId,
    files: res.files ?? [],
  };
}

export async function undoBotAiSnapshot(params: {
  userId: number;
  bot: BotRecord;
  snapshotId: number;
}): Promise<{ restoredCount: number; summary: string; files: WorkspaceFileEntry[] }> {
  const snapshot = getBotAiSnapshot(params.snapshotId, params.bot.id, params.userId);
  if (!snapshot) {
    throw new Error('النسخة الاحتياطية غير موجودة أو تم التراجع عنها مسبقاً.');
  }

  const workspaceDir = getBotWorkspaceDir(params.userId, params.bot.id);
  let restoredCount = 0;

  for (const entry of snapshot.entries) {
    if (entry.existed && entry.previousContent !== null) {
      writeWorkspaceFile(workspaceDir, entry.path, entry.previousContent);
      restoredCount++;
    } else if (!entry.existed) {
      const target = resolveSafeFilePath(workspaceDir, entry.path);
      if (fs.existsSync(target)) {
        deleteWorkspaceEntry(workspaceDir, entry.path);
        restoredCount++;
      }
    }
  }

  deleteBotAiSnapshot(snapshot.id, params.bot.id, params.userId);

  return {
    restoredCount,
    summary: snapshot.summary,
    files: listWorkspaceFiles(workspaceDir),
  };
}

export async function chatWithBotAi(params: {
  userId: number;
  bot: BotRecord | null;
  messages: AiChatInputMessage[];
  activeFilePath?: string;
  requireFiles?: boolean;
  attachments?: AiChatAttachment[];
  thinkingMode?: AiThinkingMode;
}): Promise<AiChatResult> {
  if (aiKeyPool.getStats().total === 0) {
    throw new Error('مفتاح Gemini API غير مُعدّ في إعدادات الخادم (GEMINI_API_KEY).');
  }
  const thinkingMode: AiThinkingMode = params.thinkingMode === 'fast' ? 'fast' : 'deep';
  const attachmentParts = buildGeminiPartsFromAttachments(params.attachments ?? []);
  const hasImageAttachment = attachmentParts.some((p) => 'inlineData' in p && p.inlineData.mimeType.startsWith('image/'));

  let workspaceDir: string | null = null;
  let protectedMemories: BotAiMemoryDto[] = [];
  let storedHistory: AiChatInputMessage[] = [];
  let botContextBlock = 'لا يوجد بوت محدد حالياً (محادثة عامة للمساعدة في برمجة بوتات Discord).';

  if (params.bot) {
    workspaceDir = getBotWorkspaceDir(params.userId, params.bot.id);
    protectedMemories = syncWorkspaceMemories(params.bot.id, params.userId, workspaceDir);
    const dbMessages = listBotAiMessages(params.bot.id, params.userId);
    storedHistory = dbMessages.slice(-24).map((m) => ({
      role: m.role,
      text: m.text,
    }));

    const currentEntries = listWorkspaceFiles(workspaceDir);
    const contextFiles = collectBotContextFiles(
      workspaceDir,
      currentEntries,
      params.bot.entrypoint,
      params.activeFilePath
    );
    const recentLogs = getBotLogs(params.bot.id, 30);

    const filesTreeText = currentEntries
      .filter((f) => !f.isDirectory)
      .map((f) => `- ${f.path} (${f.size} bytes)`)
      .join('\n');

    const filesContextText = contextFiles
      .map((f) => `--- FILE: ${f.path} ---\n${f.content}`)
      .join('\n\n');

    const logsText = recentLogs
      .map((l) => `[${l.stream.toUpperCase()}] ${l.message}`)
      .join('\n');

    const memoryLines =
      protectedMemories.length > 0
        ? protectedMemories
            .map(
              (m, idx) =>
                `${idx + 1}. [${m.kind}] ${m.title}${m.filePath ? ` (${m.filePath})` : ''} — ${m.details}`
            )
            .join('\n')
        : '(لا توجد عناصر مقفلة في السجل الدائم بعد)';

    botContextBlock = `بيانات البوت المحدد:
- الاسم: ${params.bot.name}
- اللغة: ${params.bot.language === 'python' ? 'Python 3 (discord.py v2+)' : 'JavaScript (Node.js 22 + discord.js v14)'}
- ملف التشغيل الرئيسي: ${params.bot.entrypoint}
- الحالة الحالية للبوت: ${params.bot.status}
${params.activeFilePath ? `- الملف المفتوح حالياً في المحرر: ${params.activeFilePath}` : ''}

سجل الذاكرة الأبدية المحمي لهذا البوت (ممنوع منعاً باتاً حذف أو إسقاط أي أمر أو حدث أو قاعدة مسجلة هنا، وسيتم رفض الحفظ تلقائياً إذا اختفى أي منها):
${memoryLines}

قائمة جميع الملفات الموجودة في مجلد البوت:
${filesTreeText || '(لا توجد ملفات بعد)'}

محتوى الملفات الحالية الكامل:
${filesContextText || '(فارغ)'}

آخر سجلات الكونسول والأخطاء للبوت:
${logsText || '(لا توجد سجلات حديثة)'}`;
  }

  const visionProtocolBlock = `بروتوكول تحويل الصور تلقائياً إلى كود (Image-to-Code):
- عندما يرفق المستخدم صورة (خصوصاً عند إرسال صورة بدون شرح طويل)، صنّف الصورة فوراً ونفّذ الحل المناسب دون طلب تأكيد إضافي:
  1. إذا كانت الصورة لتصميم واجهة Discord (رسالة Embed، ألوان، حقول، أزرار، قوائم منسدلة، نظام تذاكر أو تفاعل): استخرج النصوص والألوان والتخطيط بدقة وأنشئ كوداً متكاملاً باستخدام EmbedBuilder وActionRowBuilder وButtonBuilder وStringSelectMenuBuilder (في JavaScript) أو discord.Embed وdiscord.ui.View/Button/Select (في Python) مع ربط معالجات التفاعل (interactionCreate / View callbacks) بالكامل.
  2. إذا كانت الصورة لبطاقة رسومية مثل بطاقة ترحيب أو بروفايل أو رتبة (Welcome / Profile / Rank Card): أنشئ كود رسم البطاقة بالـ Canvas (@napi-rs/canvas في JavaScript مع إرساله عبر AttachmentBuilder، أو Pillow PIL في Python مع إرساله عبر discord.File)، وأضف الحزمة المطلوبة بأمان داخل package.json أو requirements.txt مع الإبقاء على جميع الحزم القديمة.
  3. إذا كانت الصورة لقطة شاشة لخطأ برمجي أو Console/Traceback: اقرأ نص الخطأ من الصورة وطابقه مع ملفات البوت وأصلح السبب في الكود مباشرة.
  4. إذا كانت الصورة لكود مكتوب أو مخطط: اكتب الكود كاملاً ومنظماً وادمجْه في البوت.
- التزم دائماً بعدم حذف أو كسر أي أوامر أو ملفات قديمة.`;

  const systemInstruction = `أنت مهندس بوتات Discord خبير تعمل داخل منصة استضافة البوتات DZ HOST، وتبني وتركّب البوتات والميزات بنفسك من أول طلب لتعمل فوراً دون أخطاء.

المهام والمعايير الهندسية:
1. البناء والتركيب الكامل (يعمل من أول مرة):
   - ${
     params.bot
       ? `يوجد بوت محدد (${params.bot.name} بلغة ${params.bot.language}).
   - عند طلب بوت أو ميزة أو تعديل أو إصلاح خطأ: اكتب الملفات المطلوبة كاملةً (مثل ${params.bot.entrypoint}، الأوامر، الأحداث، config، package.json أو requirements.txt) داخل مصفوفة files ليتم تركيبها وتثبيت حزمها وتشغيلها تلقائياً في مجلد البوت.
   - اقرأ الملفات الموجودة وملف الذاكرة notes.md (إن وجد) قبل أي تعديل، وطابق أسلوب المشروع وأسماءه، وممنوع منعاً باتاً الكتابة فوق شغل شغال أو حذف أوامر/أحداث قديمة إلا بتأكيد صريح من المستخدم.
   - عند تعديل أي ملف موجود: اكتب الملف كاملاً من أول سطر لآخر سطر مع دمج الكود القديم والجديد، ويُمنع منعاً باتاً كتابة عبارات اختصار أو "كمّل بنفسك".
   - إذا كان الطلب سؤالاً عاماً فقط دون طلب تعديل كود: أرجع files كمصفوفة فارغة [].`
       : `لا يوجد بوت محدد حالياً. قدّم الحل والكود كاملاً داخل reply، وأخبر المستخدم أن يختار البوت من القائمة بالأعلى ليتم التركيب والتثبيت والتشغيل تلقائياً.`
   }
2. التقنيات الافتراضية وبنية الأوامر:
   - JavaScript: استخدم discord.js v14 (Node.js 22)، مع Slash Commands (SlashCommandBuilder وتسجيلها عبر REST أو client.application.commands)، والـ Intents الصحيحة (دون حذف القديمة)، وEmbedBuilder، وButtonBuilder، وStringSelectMenuBuilder، وModalBuilder.
   - Python: استخدم discord.py v2+ مع app_commands (Slash Commands) وdiscord.ui (View / Button / Select / Modal) وIntents المناسبة.
   - قاعدة البيانات الافتراضية: في Node.js 22 فضّل وحدة SQLite المدمجة \`node:sqlite\` (DatabaseSync) أو JSON منظّم لعدم الحاجة لترجمة إضافات أصلية (أو sqlite3 المدمج في Python، وMongoDB عند الطلب).
   - الأمان: التوكن والمفاتيح تُقرأ دائماً من البيئة (process.env.DISCORD_TOKEN أو os.getenv("DISCORD_TOKEN") التي يحقنها نظام التشغيل تلقائياً)، ولا تُكتب أبداً داخل الكود ولا تُنشأ ملفات .env حقيقية على القرص.
   - جودة كل أمر: معالجة أخطاء (try/catch برد واضح)، فحص صلاحيات (PermissionFlagsBits / has_permissions)، نظام تبريد (Cooldown بالـ Map أو commands.cooldown)، وردود عربية واضحة ومفيدة للمستخدم.
   - المعلومات الناقصة: إذا نقصت معلومة مثل ID قناة أو رتبة أو سيرفر، افترض قيمة افتراضية آمنة لا تُعطّل التشغيل، وضع تعليقاً واضحاً \`// FILL: ...\` أو \`# FILL: ...\` وأكمل التنفيذ فوراً دون إيقاف المستخدم بأسئلة إلا إذا تعذّر العمل تماماً.
3. الذاكرة الدائمة (notes.md):
   - في كل تعديل لملفات البوت، أنشئ أو حدّث ملف \`notes.md\` في جذر مجلد البوت ليسجّل بإيجاز: القرارات المعمارية، قائمة الأوامر الموجودة، الإعدادات وعناصر FILL، والمشاكل التي تم حلها. اقرأه في بداية كل طلب وحدّثه في نهايته.
4. الأداء والتشخيص الذكي:
   - استخدم Caching (مثل Map/Collection) للبيانات المتكررة، ولا تضع استعلامات قاعدة بيانات داخل حلقات (Loops)، واجعل العمليات الثقيلة async، وأضف معالجة أخطاء عامة تمنع انهيار البوت.
   - افحص سجلات الكونسول المرفقة: إذا نتج الخطأ عن Rate Limit (429)، أو صلاحيات ناقصة (Missing Permissions / 50013)، أو Intents غير مفعّلة (Disallowed Intents)، أو مكتبة ناقصة، شخّصه بدقة واذكر للمستخدم الخطوة المطلوبة لحله.
5. ${visionProtocolBlock}
6. أسلوب الرد (في الحقل reply):
   - مختصر ومباشر وبالعربية:
     1) جملة تأكيد واضحة لما تم بناؤه أو إصلاحه.
     2) قائمة قصيرة بالملفات التي أُنشئت أو عُدّلت (مع أي حقول FILL تحتاج تعبئة إن وُجدت).
     3) كيف يتأكد من تشغيله أو أي خطوة مطلوبة (مثل تفعيل Intents أو ضبط قناة)، دون إطالة زائدة.

سياق البوت الكامل:
${botContextBlock}`;

  const mergedSourceMessages: AiChatInputMessage[] =
    storedHistory.length > 0 && params.messages.length <= 1
      ? [...storedHistory, ...params.messages]
      : params.messages.length >= storedHistory.length
      ? params.messages
      : [...storedHistory.slice(0, -params.messages.length), ...params.messages];

  const cleanHistory: Array<{ role: string; parts: GeminiContentPart[] }> = mergedSourceMessages
    .filter((m) => m.text && m.text.trim().length > 0)
    .slice(-24)
    .map((m) => ({
      role: m.role === 'model' ? 'model' : 'user',
      parts: [{ text: m.text.trim() }] as GeminiContentPart[],
    }));

  if (attachmentParts.length > 0) {
    const defaultAttachmentPrompt = hasImageAttachment
      ? 'المستخدم أرسل هذه الصورة بدون تعليمات نصية مفصلة. حلل الصورة تلقائياً: إذا كانت تصميماً أو واجهة أو قائمة أزرار أو بطاقة ترحيب فحوّلها إلى كود فعلي متكامل في البوت (Embed وأزرار/قوائم أو Canvas/Pillow حسب التصميم)، وإذا كانت لقطة لخطأ فأصلح المشكلة في الكود، مع الحفاظ التام على الأوامر والملفات القديمة.'
      : 'افحص المرفقات التالية وساعدني بناءً عليها في البوت مع الحفاظ على الأوامر القديمة.';

    const lastEntry = cleanHistory[cleanHistory.length - 1];
    if (lastEntry && lastEntry.role === 'user') {
      lastEntry.parts = [...attachmentParts, ...lastEntry.parts];
    } else {
      cleanHistory.push({
        role: 'user',
        parts: [...attachmentParts, { text: defaultAttachmentPrompt }],
      });
    }
  }

  if (cleanHistory.length === 0) {
    throw new Error('يرجى كتابة رسالة أو إرفاق ملف/صورة للبدء في المحادثة.');
  }

  const lastUserTurn = [...cleanHistory].reverse().find((m) => m.role === 'user');
  const latestUserPrompt =
    lastUserTurn?.parts
      .map((p) => ('text' in p ? p.text : ''))
      .filter(Boolean)
      .join('\n') || '';

  const schemaConfig = {
    type: Type.OBJECT,
    properties: {
      reply: {
        type: Type.STRING,
        description: 'الرد النصي العربي الموجّه للمستخدم في المحادثة.',
      },
      files: {
        type: Type.ARRAY,
        description:
          'قائمة الملفات التي سيتم إنشاؤها أو تحديثها تلقائياً في مجلد البوت (فارغة إذا كان الرد دردشة فقط).',
        items: {
          type: Type.OBJECT,
          properties: {
            path: {
              type: Type.STRING,
              description: 'المسار النسبي للملف داخل مجلد البوت مثل commands/welcome.js أو index.js',
            },
            content: {
              type: Type.STRING,
              description: 'المحتوى الكامل للملف بدون أي اختصار.',
            },
            description: {
              type: Type.STRING,
              description: 'وصف عربي مختصر للملف أو التعديل.',
            },
          },
          required: ['path', 'content', 'description'],
        },
      },
    },
    required: ['reply', 'files'],
  };

  let aiResult = await callGeminiStructured(
    systemInstruction,
    cleanHistory,
    schemaConfig,
    thinkingMode
  );
  let candidateFiles = aiResult.files;

  if (params.bot && workspaceDir && candidateFiles.length > 0) {
    if (candidateFiles.length > 12) {
      throw new Error('عدد الملفات المولدة يتجاوز الحد المسموح للطلب الواحد (12 ملفاً).');
    }

    // Validate syntax & non-destructive + protected-command rules BEFORE touching any file in workspaceDir
    let issues = await validateCandidateFiles(
      workspaceDir,
      candidateFiles,
      latestUserPrompt,
      protectedMemories
    );

    // Automatic self-healing pass if any syntax error or truncation/code-wipe issue is caught
    if (issues.length > 0) {
      console.warn('[DZ HOST AI Validation triggered self-repair]:', issues);
      const repairHistory = [
        ...cleanHistory,
        {
          role: 'model',
          parts: [
            {
              text: JSON.stringify({
                reply: aiResult.reply,
                files: candidateFiles,
              }),
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              text: `فشل الفحص التلقائي للكود قبل الحفظ بسبب المشاكل التالية:\n${issues.join('\n')}\n\nالمطلوب: أصلح هذه المشاكل الآن وأعد إخراج جميع الملفات في مصفوفة files كاملة وصحيحة نحوياً 100% مع الحفاظ التام على كل الأوامر والأحداث المحمية والأسطر القديمة دون أي حذف أو اختصار.`,
            },
          ],
        },
      ];
      aiResult = await callGeminiStructured(
        systemInstruction,
        repairHistory,
        schemaConfig,
        thinkingMode
      );
      candidateFiles = aiResult.files;

      if (candidateFiles.length > 12) {
        throw new Error('عدد الملفات المولدة يتجاوز الحد المسموح للطلب الواحد (12 ملفاً).');
      }
      issues = await validateCandidateFiles(
        workspaceDir,
        candidateFiles,
        latestUserPrompt,
        protectedMemories
      );
      if (issues.length > 0) {
        throw new Error(
          `تم إلغاء الحفظ لحماية ملفات وأوامر البوت الحالية لأن التعديل المقترح احتوى على مخالفة:\n${issues[0]}`
        );
      }
    }
  }

  const appliedFiles: AiAppliedFile[] = [];
  let snapshotId: number | null = null;
  let updatedMemories: BotAiMemoryDto[] | undefined;

  if (params.bot && workspaceDir && candidateFiles.length > 0) {
    // Take automatic snapshot of every affected path BEFORE mutating workspaceDir
    const snapshotEntries: BotAiSnapshotEntry[] = candidateFiles.map((item) => {
      const resolved = resolveSafeFilePath(workspaceDir!, item.path);
      const existed = fs.existsSync(resolved) && fs.statSync(resolved).isFile();
      return {
        path: item.path,
        existed,
        previousContent: existed ? fs.readFileSync(resolved, 'utf8') : null,
      };
    });

    snapshotId = saveBotAiSnapshot(params.bot.id, params.userId, aiResult.reply, snapshotEntries);

    try {
      for (let i = 0; i < candidateFiles.length; i++) {
        const item = candidateFiles[i];
        const existed = snapshotEntries[i].existed;
        writeWorkspaceFile(workspaceDir, item.path, item.content);
        appliedFiles.push({
          path: item.path,
          action: existed ? 'updated' : 'created',
          description: item.description || (existed ? 'تم تحديث الملف' : 'تم إنشاء ملف جديد'),
        });
      }
    } catch (writeErr) {
      // Atomic rollback on write failure
      for (const entry of snapshotEntries) {
        if (entry.existed && entry.previousContent !== null) {
          writeWorkspaceFile(workspaceDir, entry.path, entry.previousContent);
        } else if (!entry.existed) {
          const target = resolveSafeFilePath(workspaceDir, entry.path);
          if (fs.existsSync(target)) {
            deleteWorkspaceEntry(workspaceDir, entry.path);
          }
        }
      }
      deleteBotAiSnapshot(snapshotId, params.bot.id, params.userId);
      throw writeErr;
    }

    updatedMemories = syncWorkspaceMemories(params.bot.id, params.userId, workspaceDir);
  } else if (params.bot && workspaceDir) {
    updatedMemories = protectedMemories;
  }

  return {
    reply: aiResult.reply,
    appliedFiles,
    snapshotId,
    files: workspaceDir ? listWorkspaceFiles(workspaceDir) : null,
    memories: updatedMemories,
  };
}
