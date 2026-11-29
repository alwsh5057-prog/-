import React, { useState } from 'react';
import {
  X,
  Upload,
  Code2,
  FileArchive,
  Eye,
  EyeOff,
  Play,
  Shield,
  Image as ImageIcon,
} from 'lucide-react';
import { api } from '../api';
import type { BotItem, BotLanguage } from '../types';

interface CreateBotModalProps {
  onClose: () => void;
  onCreated: (bot: BotItem) => void;
}

const DEFAULT_BOT_AVATAR = '/src/assets/images/bot_default_avatar_1795208057772.jpg';

const DEFAULT_JS_CODE = `const { Client, GatewayIntentBits } = require('discord.js');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

client.once('ready', () => {
  console.log(\`Logged in as \${client.user.tag}\`);
});

client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  if (message.content === '!ping') {
    await message.reply(\`Pong! \${client.ws.ping}ms\`);
  }
});

client.login(process.env.DISCORD_TOKEN);
`;

const DEFAULT_PY_CODE = `import os
import discord
from discord.ext import commands

intents = discord.Intents.default()
intents.message_content = True

bot = commands.Bot(command_prefix="!", intents=intents)

@bot.event
async def on_ready():
    print(f"Logged in as {bot.user}")

@bot.command()
async def ping(ctx):
    await ctx.send(f"Pong! {round(bot.latency * 1000)}ms")

bot.run(os.environ["DISCORD_TOKEN"])
`;

export function CreateBotModal({ onClose, onCreated }: CreateBotModalProps) {
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [language, setLanguage] = useState<BotLanguage>('javascript');
  const [sourceMode, setSourceMode] = useState<'paste' | 'zip'>('paste');
  const [code, setCode] = useState(DEFAULT_JS_CODE);
  const [codeEdited, setCodeEdited] = useState(false);
  const [entrypoint, setEntrypoint] = useState('index.js');
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string>(DEFAULT_BOT_AVATAR);
  const [maxMemoryMb, setMaxMemoryMb] = useState(256);
  const [maxCpuPercent, setMaxCpuPercent] = useState(50);
  const [autoStart, setAutoStart] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLanguageChange = (nextLang: BotLanguage) => {
    setLanguage(nextLang);
    setEntrypoint(nextLang === 'python' ? 'main.py' : 'index.js');
    if (!codeEdited) {
      setCode(nextLang === 'python' ? DEFAULT_PY_CODE : DEFAULT_JS_CODE);
    }
  };

  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAvatarFile(file);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAvatarPreview(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (sourceMode === 'zip' && !zipFile) {
      setError('يرجى اختيار ملف ZIP يحتوي على ملفات البوت.');
      return;
    }

    setSubmitting(true);
    try {
      const cleanEntry = entrypoint.trim() || (language === 'python' ? 'main.py' : 'index.js');
      const fd = new FormData();
      fd.append('name', name.trim());
      fd.append('token', token.trim());
      fd.append('language', language);
      fd.append('entrypoint', cleanEntry);
      fd.append('maxMemoryMb', String(maxMemoryMb));
      fd.append('maxCpuPercent', String(maxCpuPercent));
      fd.append('autoStart', String(autoStart));

      if (sourceMode === 'zip' && zipFile) {
        fd.append('zipFile', zipFile);
      } else {
        fd.append('code', code);
      }

      if (avatarFile) {
        fd.append('avatarFile', avatarFile);
      }

      const res = await api.createBot(fd);
      onCreated(res.bot);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء البوت.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm overflow-y-auto">
      <div className="w-full max-w-3xl rounded-2xl bg-[#0D0D17]/95 backdrop-blur-xl border border-white/[0.1] shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] shrink-0">
          <div>
            <h2 className="text-xl font-bold text-white">إضافة بوت جديد</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              أدخل التوكن وارفع ملفاتك أو الصق الكود ليعمل البوت فوراً في بيئة معزولة
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-6 overflow-y-auto">
          {error && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm"
            >
              {error}
            </div>
          )}

          {/* Avatar + Basic Identity */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
            <div className="md:col-span-4 flex flex-col items-center p-4 rounded-xl bg-white/[0.03] border border-white/[0.07]">
              <div className="w-20 h-20 rounded-2xl overflow-hidden border border-white/[0.12] bg-[#07070D] mb-3">
                <img
                  src={avatarPreview}
                  alt="صورة البوت"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <label className="px-3.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.1] text-xs font-medium text-slate-200 flex items-center gap-1.5 cursor-pointer transition-colors">
                <ImageIcon className="w-3.5 h-3.5" />
                <span>اختيار صورة البوت</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={handleAvatarChange}
                  className="hidden"
                />
              </label>
              <span className="text-[11px] text-slate-500 mt-2">PNG, JPG, WEBP</span>
            </div>

            <div className="md:col-span-8 space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1.5">
                  اسم البوت
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="مثال: بوت الإدارة والترحيب"
                  className="w-full px-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.1] text-white placeholder:text-slate-500 focus:outline-none focus:border-violet-500 text-sm"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-sm font-medium text-slate-300">Discord Bot Token</label>
                  <span className="text-[11px] text-violet-300 flex items-center gap-1">
                    <Shield className="w-3 h-3" />
                    <span>يُشفّر ولا يظهر بعد الحفظ</span>
                  </span>
                </div>
                <div className="relative">
                  <input
                    type={showToken ? 'text' : 'password'}
                    required
                    minLength={20}
                    dir="ltr"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder="MTI..."
                    className="w-full pr-4 pl-11 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.1] text-white placeholder:text-slate-500 focus:outline-none focus:border-violet-500 text-sm font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken(!showToken)}
                    aria-label={showToken ? 'إخفاء التوكن' : 'إظهار التوكن'}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                  >
                    {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Language & Entrypoint */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1.5">
                لغة البرمجة
              </label>
              <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-white/[0.04] border border-white/[0.07]">
                <button
                  type="button"
                  onClick={() => handleLanguageChange('javascript')}
                  className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    language === 'javascript'
                      ? 'bg-gradient-to-l from-violet-600 to-blue-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  JavaScript (Node.js)
                </button>
                <button
                  type="button"
                  onClick={() => handleLanguageChange('python')}
                  className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    language === 'python'
                      ? 'bg-gradient-to-l from-violet-600 to-blue-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Python 3
                </button>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1.5">
                ملف التشغيل الرئيسي (Entrypoint)
              </label>
              <input
                type="text"
                dir="ltr"
                value={entrypoint}
                onChange={(e) => setEntrypoint(e.target.value)}
                placeholder={language === 'python' ? 'main.py' : 'index.js'}
                className="w-full px-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.1] text-white font-mono text-sm focus:outline-none focus:border-violet-500"
              />
            </div>
          </div>

          {/* Code Upload / Paste */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <label className="text-sm font-medium text-slate-300">الكود المصدري</label>

              <div className="flex items-center gap-1 p-1 rounded-lg bg-white/[0.04] border border-white/[0.07]">
                <button
                  type="button"
                  onClick={() => setSourceMode('paste')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    sourceMode === 'paste'
                      ? 'bg-violet-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Code2 className="w-3.5 h-3.5" />
                  <span>لصق الكود</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSourceMode('zip')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    sourceMode === 'zip'
                      ? 'bg-violet-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <FileArchive className="w-3.5 h-3.5" />
                  <span>رفع ملف ZIP</span>
                </button>
              </div>
            </div>

            {sourceMode === 'paste' ? (
              <textarea
                dir="ltr"
                rows={10}
                value={code}
                onChange={(e) => {
                  setCodeEdited(true);
                  setCode(e.target.value);
                }}
                spellCheck={false}
                className="w-full p-4 rounded-xl bg-[#07070D] border border-white/[0.1] text-slate-200 font-mono text-xs leading-relaxed focus:outline-none focus:border-violet-500 resize-y"
              />
            ) : (
              <label className="flex flex-col items-center justify-center p-8 rounded-xl border border-dashed border-violet-500/40 bg-white/[0.02] hover:bg-white/[0.04] transition-colors cursor-pointer text-center">
                <Upload className="w-8 h-8 text-violet-400 mb-2" />
                <span className="text-sm font-medium text-white">
                  {zipFile ? zipFile.name : 'اضغط لاختيار ملف ZIP لمشروع البوت'}
                </span>
                <span className="text-xs text-slate-400 mt-1">
                  {zipFile
                    ? `الحجم: ${(zipFile.size / 1024).toFixed(1)} KB`
                    : 'الحد الأقصى 15 ميجابايت — سيتم فك الضغط وعزل الملفات تلقائياً'}
                </span>
                <input
                  type="file"
                  accept=".zip,application/zip"
                  onChange={(e) => setZipFile(e.target.files?.[0] ?? null)}
                  className="hidden"
                />
              </label>
            )}
          </div>

          {/* Resource Limits */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl bg-white/[0.03] border border-white/[0.07]">
            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="text-slate-300 font-medium">حد الذاكرة (RAM)</span>
                <span className="font-mono tabular-nums text-violet-300">{maxMemoryMb} MB</span>
              </div>
              <input
                type="range"
                min={128}
                max={1024}
                step={64}
                value={maxMemoryMb}
                onChange={(e) => setMaxMemoryMb(Number(e.target.value))}
                className="w-full accent-violet-500 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="text-slate-300 font-medium">حد المعالج (CPU)</span>
                <span className="font-mono tabular-nums text-blue-300">{maxCpuPercent}%</span>
              </div>
              <input
                type="range"
                min={20}
                max={100}
                step={10}
                value={maxCpuPercent}
                onChange={(e) => setMaxCpuPercent(Number(e.target.value))}
                className="w-full accent-blue-500 cursor-pointer"
              />
            </div>
          </div>

          {/* Auto Start Toggle + Submit */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pt-2 border-t border-white/[0.08]">
            <label className="flex items-center gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoStart}
                onChange={(e) => setAutoStart(e.target.checked)}
                className="w-4 h-4 rounded accent-violet-600"
              />
              <span className="text-sm text-slate-200">
                تشغيل البوت تلقائياً فور الإنشاء (24/7)
              </span>
            </label>

            <div className="flex items-center gap-3 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 text-sm font-medium transition-colors cursor-pointer whitespace-nowrap"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-6 py-2.5 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 disabled:opacity-50 text-white text-sm font-semibold flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap"
              >
                <Play className="w-4 h-4" />
                <span>{submitting ? 'جاري الإنشاء...' : 'إنشاء وتشغيل البوت'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
