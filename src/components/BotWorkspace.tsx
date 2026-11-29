import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Square,
  RotateCw,
  Terminal,
  FolderCode,
  UserCog,
  Settings2,
  ExternalLink,
  Copy,
  Check,
  Trash2,
  Plus,
  Save,
  Upload,
  RefreshCw,
  Cpu,
  HardDrive,
  Clock,
  AlertTriangle,
  CheckCircle2,
  FileCode2,
  Folder,
  ArrowRight,
  KeyRound,
  Image as ImageIcon,
  Wand2,
  Download,
} from 'lucide-react';
import { api } from '../api';
import { AiFileAssistant } from './AiFileAssistant';
import type {
  AiGenerateResult,
  BotItem,
  BotLanguage,
  BotLogItem,
  WorkspaceFileEntry,
} from '../types';

interface BotWorkspaceProps {
  bot: BotItem;
  logs: BotLogItem[];
  initialTab?: 'console' | 'files' | 'discord' | 'settings';
  onBack: () => void;
  onBotUpdated: (bot: BotItem) => void;
  onBotDeleted: (botId: number) => void;
  onLogsCleared: (botId: number) => void;
}

const DEFAULT_BOT_AVATAR = '/src/assets/images/bot_default_avatar_1795208057772.jpg';

export function formatUptime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const hh = String(h).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  const ss = String(rem).padStart(2, '0');
  return d > 0 ? `${d}d ${hh}:${mm}:${ss}` : `${hh}:${mm}:${ss}`;
}

export function StatusIndicator({ status }: { status: BotItem['status'] }) {
  if (status === 'running') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400">
        <CheckCircle2 className="w-4 h-4 shrink-0" />
        <span>يعمل</span>
      </span>
    );
  }
  if (status === 'restarting') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-400">
        <RotateCw className="w-4 h-4 shrink-0 animate-spin" />
        <span>يعيد التشغيل</span>
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-400">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span>خطأ</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400">
      <Square className="w-3.5 h-3.5 shrink-0" />
      <span>متوقف</span>
    </span>
  );
}

export function BotWorkspace({
  bot,
  logs,
  initialTab = 'console',
  onBack,
  onBotUpdated,
  onBotDeleted,
  onLogsCleared,
}: BotWorkspaceProps) {
  const [activeTab, setActiveTab] = useState<'console' | 'files' | 'discord' | 'settings'>(initialTab);
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, bot.id]);
  const [actionBusy, setActionBusy] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Live uptime tick between 2s telemetry updates
  const [liveUptime, setLiveUptime] = useState(bot.telemetry.uptimeSeconds);
  useEffect(() => {
    setLiveUptime(bot.telemetry.uptimeSeconds);
  }, [bot.telemetry.uptimeSeconds]);

  useEffect(() => {
    if (bot.status !== 'running') return;
    const id = setInterval(() => {
      setLiveUptime((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(id);
  }, [bot.status]);

  // Console state
  const [logFilter, setLogFilter] = useState<'all' | 'stderr'>('all');
  const [logSearch, setLogSearch] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const consoleEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (autoScroll && activeTab === 'console') {
      consoleEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, autoScroll, activeTab]);

  const filteredLogs = useMemo(() => {
    return logs.filter((entry) => {
      if (logFilter === 'stderr' && entry.stream !== 'stderr') return false;
      if (logSearch.trim() && !entry.message.toLowerCase().includes(logSearch.toLowerCase())) {
        return false;
      }
      return true;
    });
  }, [logs, logFilter, logSearch]);

  // Files & Editor state
  const [files, setFiles] = useState<WorkspaceFileEntry[]>([]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [loadingFile, setLoadingFile] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [showNewFileInput, setShowNewFileInput] = useState(false);
  const [confirmDeleteFile, setConfirmDeleteFile] = useState<string | null>(null);
  const [showAiPanel, setShowAiPanel] = useState(true);
  const [downloadingZip, setDownloadingZip] = useState(false);

  const loadFiles = async (openInitial = false) => {
    try {
      const res = await api.listFiles(bot.id);
      setFiles(res.files);
      if (openInitial && !selectedFile) {
        const entry =
          res.files.find((f) => !f.isDirectory && f.path === bot.entrypoint) ||
          res.files.find((f) => !f.isDirectory);
        if (entry) {
          void openFile(entry.path);
        }
      }
    } catch {
      // handled silently
    }
  };

  useEffect(() => {
    setSelectedFile(null);
    setEditorContent('');
    setSavedContent('');
    void loadFiles(true);
  }, [bot.id]);

  const openFile = async (filePath: string) => {
    setLoadingFile(true);
    setBanner(null);
    try {
      const res = await api.readFile(bot.id, filePath);
      setSelectedFile(res.path);
      setEditorContent(res.content);
      setSavedContent(res.content);
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر فتح الملف.',
      });
    } finally {
      setLoadingFile(false);
    }
  };

  const handleSaveFile = async (andRestart = false) => {
    if (!selectedFile) return;
    setSavingFile(true);
    setBanner(null);
    try {
      const res = await api.saveFile(bot.id, selectedFile, editorContent);
      setFiles(res.files);
      setSavedContent(editorContent);
      if (andRestart) {
        const restarted = await api.restartBot(bot.id);
        onBotUpdated(restarted.bot);
        setBanner({ type: 'ok', text: `تم حفظ ${selectedFile} وإعادة تشغيل البوت بنجاح.` });
      } else {
        setBanner({ type: 'ok', text: `تم حفظ الملف ${selectedFile}.` });
      }
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'فشل حفظ الملف.',
      });
    } finally {
      setSavingFile(false);
    }
  };

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFileName.trim();
    if (!clean) return;
    try {
      const res = await api.saveFile(bot.id, clean, '');
      setFiles(res.files);
      setNewFileName('');
      setShowNewFileInput(false);
      await openFile(clean);
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر إنشاء الملف.',
      });
    }
  };

  const handleDeleteFile = async (filePath: string) => {
    try {
      const res = await api.deleteFile(bot.id, filePath);
      setFiles(res.files);
      setConfirmDeleteFile(null);
      if (selectedFile === filePath) {
        setSelectedFile(null);
        setEditorContent('');
        setSavedContent('');
      }
      setBanner({ type: 'ok', text: `تم حذف ${filePath}.` });
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر حذف الملف.',
      });
    }
  };

  const handleZipUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBanner(null);
    try {
      const res = await api.uploadZip(bot.id, file);
      setFiles(res.files);
      setBanner({
        type: 'ok',
        text: `تم استخراج ${res.extractedCount} ملفات من الأرشيف بنجاح.`,
      });
      if (res.detectedEntrypoint) {
        const refreshed = await api.getBotDetails(bot.id);
        onBotUpdated(refreshed.bot);
      }
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'فشل رفع ملف ZIP.',
      });
    } finally {
      e.target.value = '';
    }
  };

  const handleZipDownload = async () => {
    setDownloadingZip(true);
    setBanner(null);
    try {
      const filename = await api.downloadZip(bot.id, `${bot.name}-dzhost.zip`);
      setBanner({
        type: 'ok',
        text: `تم تنزيل المشروع (${filename}) مع .env.example وجاهز للرفع على أي استضافة خارجية.`,
      });
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر تنزيل ملف ZIP.',
      });
    } finally {
      setDownloadingZip(false);
    }
  };

  // Discord profile & OAuth2 state
  const [discordNameInput, setDiscordNameInput] = useState(bot.discordUsername || bot.name);
  const [discordAvatarFile, setDiscordAvatarFile] = useState<File | null>(null);
  const [discordAvatarPreview, setDiscordAvatarPreview] = useState<string>(
    bot.avatarUrl || DEFAULT_BOT_AVATAR
  );
  const [newTokenInput, setNewTokenInput] = useState('');
  const [permissionsPreset, setPermissionsPreset] = useState('8');
  const [copiedInvite, setCopiedInvite] = useState(false);

  useEffect(() => {
    setDiscordNameInput(bot.discordUsername || bot.name);
    setDiscordAvatarPreview(bot.avatarUrl || DEFAULT_BOT_AVATAR);
  }, [bot.id, bot.discordUsername, bot.name, bot.avatarUrl]);

  const inviteHref = useMemo(() => {
    if (!bot.discordBotId) return null;
    return `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(
      bot.discordBotId
    )}&permissions=${encodeURIComponent(permissionsPreset)}&scope=bot%20applications.commands`;
  }, [bot.discordBotId, permissionsPreset]);

  const handleDiscordProfileUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionBusy(true);
    setBanner(null);
    try {
      const fd = new FormData();
      if (discordNameInput.trim()) fd.append('username', discordNameInput.trim());
      if (discordAvatarFile) fd.append('avatarFile', discordAvatarFile);
      const res = await api.updateDiscordProfile(bot.id, fd);
      onBotUpdated(res.bot);
      setDiscordAvatarFile(null);
      setBanner({ type: 'ok', text: 'تم تحديث اسم وصورة البوت على Discord API بنجاح.' });
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر التحديث عبر Discord API.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleSyncDiscord = async () => {
    setActionBusy(true);
    setBanner(null);
    try {
      const res = await api.syncDiscordProfile(bot.id);
      onBotUpdated(res.bot);
      setBanner({ type: 'ok', text: 'تمت مزامنة بيانات البوت من Discord API.' });
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذرت المزامنة مع Discord API.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleUpdateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTokenInput.trim()) return;
    setActionBusy(true);
    setBanner(null);
    try {
      const res = await api.updateBot(bot.id, { token: newTokenInput.trim() });
      onBotUpdated(res.bot);
      setNewTokenInput('');
      setBanner({ type: 'ok', text: 'تم تشفير التوكن الجديد وحفظه بنجاح.' });
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر تحديث التوكن.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  // Settings state
  const [settingsName, setSettingsName] = useState(bot.name);
  const [settingsLang, setSettingsLang] = useState<BotLanguage>(bot.language);
  const [settingsEntry, setSettingsEntry] = useState(bot.entrypoint);
  const [settingsAutoRestart, setSettingsAutoRestart] = useState(bot.autoRestart);
  const [settingsRam, setSettingsRam] = useState(bot.maxMemoryMb);
  const [settingsCpu, setSettingsCpu] = useState(bot.maxCpuPercent);
  const [confirmDeleteBot, setConfirmDeleteBot] = useState(false);

  useEffect(() => {
    setSettingsName(bot.name);
    setSettingsLang(bot.language);
    setSettingsEntry(bot.entrypoint);
    setSettingsAutoRestart(bot.autoRestart);
    setSettingsRam(bot.maxMemoryMb);
    setSettingsCpu(bot.maxCpuPercent);
    setConfirmDeleteBot(false);
  }, [bot]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionBusy(true);
    setBanner(null);
    try {
      const res = await api.updateBot(bot.id, {
        name: settingsName.trim(),
        language: settingsLang,
        entrypoint: settingsEntry.trim(),
        autoRestart: settingsAutoRestart,
        maxMemoryMb: settingsRam,
        maxCpuPercent: settingsCpu,
      });
      onBotUpdated(res.bot);
      setBanner({ type: 'ok', text: 'تم حفظ إعدادات التشغيل والموارد.' });
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر حفظ الإعدادات.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handlePowerAction = async (action: 'start' | 'stop' | 'restart') => {
    setActionBusy(true);
    setBanner(null);
    try {
      const res =
        action === 'start'
          ? await api.startBot(bot.id)
          : action === 'stop'
            ? await api.stopBot(bot.id)
            : await api.restartBot(bot.id);
      onBotUpdated(res.bot);
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'فشل تنفيذ العملية.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!inviteHref) return;
    try {
      await navigator.clipboard.writeText(inviteHref);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const ramPercent = Math.min(
    100,
    Math.round((bot.telemetry.ramMb / Math.max(1, bot.maxMemoryMb)) * 100)
  );
  const hasUnsavedEditorChanges = selectedFile !== null && editorContent !== savedContent;

  return (
    <div className="space-y-6">
      {/* Top Bot Header Card */}
      <div className="p-5 sm:p-6 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08]">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={onBack}
              aria-label="العودة للوحة التحكم"
              className="p-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-slate-300 hover:text-white transition-colors cursor-pointer shrink-0"
            >
              <ArrowRight className="w-4 h-4" />
            </button>

            <div className="w-14 h-14 rounded-2xl overflow-hidden border border-white/[0.12] bg-[#07070D] shrink-0">
              <img
                src={bot.avatarUrl || DEFAULT_BOT_AVATAR}
                alt={bot.name}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-3 flex-wrap">
                <h2 className="text-xl sm:text-2xl font-bold text-white truncate">{bot.name}</h2>
                <StatusIndicator status={bot.status} />
              </div>
              <div className="flex items-center gap-2 text-xs text-slate-400 mt-1 flex-wrap">
                <span>{bot.language === 'python' ? 'Python 3' : 'Node.js'}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono" dir="ltr">
                  {bot.entrypoint}
                </span>
                <span aria-hidden="true">·</span>
                <span>{bot.runtimeMode === 'docker' ? 'Docker معزول' : 'Sandbox معزول'}</span>
                {bot.discordUsername && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-violet-300" dir="ltr">
                      @{bot.discordUsername}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* 1-Click Power + OAuth2 Invite Controls */}
          <div className="flex items-center gap-2.5 flex-wrap">
            {bot.status === 'running' || bot.status === 'restarting' ? (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handlePowerAction('stop')}
                className="px-4 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-sm font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                <Square className="w-4 h-4" />
                <span>إيقاف</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handlePowerAction('start')}
                className="px-4 py-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-sm font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                <Play className="w-4 h-4" />
                <span>تشغيل</span>
              </button>
            )}

            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handlePowerAction('restart')}
              className="px-4 py-2.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-slate-200 text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              <RotateCw className="w-4 h-4" />
              <span>إعادة تشغيل</span>
            </button>

            {inviteHref ? (
              <a
                href={inviteHref}
                target="_blank"
                rel="noopener noreferrer"
                className="px-4 py-2.5 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 text-white text-sm font-semibold flex items-center gap-2 transition-all whitespace-nowrap"
              >
                <ExternalLink className="w-4 h-4" />
                <span>إضافة لسيرفر Discord</span>
              </a>
            ) : (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleSyncDiscord()}
                className="px-4 py-2.5 rounded-xl bg-violet-600/20 hover:bg-violet-600/30 border border-violet-500/30 text-violet-200 text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-4 h-4" />
                <span>جلب رابط الدعوة من Discord</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {banner && (
        <div
          role="status"
          className={`p-3.5 rounded-xl border text-sm flex items-center justify-between gap-3 ${
            banner.type === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-xs underline opacity-80 hover:opacity-100 cursor-pointer"
          >
            إخفاء
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex items-center gap-1.5 p-1.5 rounded-xl bg-[#11111C]/75 border border-white/[0.08] overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveTab('console')}
          className={`px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === 'console'
              ? 'bg-gradient-to-l from-violet-600 to-blue-600 text-white'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Terminal className="w-4 h-4" />
          <span>الكونسول والمراقبة</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('files')}
          className={`px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === 'files'
              ? 'bg-gradient-to-l from-violet-600 to-blue-600 text-white'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <FolderCode className="w-4 h-4" />
          <span>الملفات والأكواد</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('discord')}
          className={`px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === 'discord'
              ? 'bg-gradient-to-l from-violet-600 to-blue-600 text-white'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <UserCog className="w-4 h-4" />
          <span>هوية Discord و OAuth2</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('settings')}
          className={`px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === 'settings'
              ? 'bg-gradient-to-l from-violet-600 to-blue-600 text-white'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Settings2 className="w-4 h-4" />
          <span>الإعدادات والموارد</span>
        </button>
      </div>

      {/* TAB 1: CONSOLE & TELEMETRY */}
      {activeTab === 'console' && (
        <div className="space-y-5">
          {/* Telemetry Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08]">
              <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
                <span>استهلاك الذاكرة (RAM)</span>
                <HardDrive className="w-4 h-4 text-violet-400" />
              </div>
              <div className="flex items-baseline justify-between mb-2">
                <span className="text-2xl font-bold text-white font-mono tabular-nums" dir="ltr">
                  {bot.telemetry.ramMb.toFixed(1)} MB
                </span>
                <span className="text-xs text-slate-400 font-mono tabular-nums" dir="ltr">
                  / {bot.maxMemoryMb} MB
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                <div
                  className="h-full bg-gradient-to-l from-violet-500 to-blue-500 transition-all duration-300"
                  style={{ width: `${ramPercent}%` }}
                />
              </div>
            </div>

            <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08]">
              <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
                <span>استهلاك المعالج (CPU)</span>
                <Cpu className="w-4 h-4 text-blue-400" />
              </div>
              <div className="flex items-baseline justify-between mb-2">
                <span className="text-2xl font-bold text-white font-mono tabular-nums" dir="ltr">
                  {bot.telemetry.cpuPercent.toFixed(1)}%
                </span>
                <span className="text-xs text-slate-400 font-mono tabular-nums" dir="ltr">
                  الحد {bot.maxCpuPercent}%
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                <div
                  className="h-full bg-gradient-to-l from-blue-500 to-cyan-400 transition-all duration-300"
                  style={{
                    width: `${Math.min(100, Math.round(bot.telemetry.cpuPercent))}%`,
                  }}
                />
              </div>
            </div>

            <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08]">
              <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
                <span>مدة التشغيل (Uptime)</span>
                <Clock className="w-4 h-4 text-emerald-400" />
              </div>
              <div className="flex items-baseline justify-between mb-2">
                <span className="text-2xl font-bold text-white font-mono tabular-nums" dir="ltr">
                  {bot.status === 'running' ? formatUptime(liveUptime) : '00:00:00'}
                </span>
                <span className="text-xs text-slate-400 tabular-nums">
                  إعادة تشغيل تلقائي: {bot.restartCount}
                </span>
              </div>
              <p className="text-xs text-slate-500">
                {bot.autoRestart ? 'يعمل في الخلفية 24/7 مع استعادة تلقائية' : 'الإعادة التلقائية معطلة'}
              </p>
            </div>
          </div>

          {/* Live Console Window */}
          <div className="rounded-2xl bg-[#090910] border border-white/[0.08] overflow-hidden">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 bg-[#11111C]/90 border-b border-white/[0.08]">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-violet-400" />
                <span className="text-sm font-semibold text-white">سجل التشغيل المباشر (Console)</span>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="flex items-center gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => setLogFilter('all')}
                    className={`px-2.5 py-1 rounded-md text-xs cursor-pointer ${
                      logFilter === 'all' ? 'bg-violet-600 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    الكل
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogFilter('stderr')}
                    className={`px-2.5 py-1 rounded-md text-xs cursor-pointer ${
                      logFilter === 'stderr' ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    الأخطاء فقط
                  </button>
                </div>

                <input
                  type="text"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="بحث في السجل..."
                  className="px-3 py-1 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-violet-500 w-36"
                />

                <button
                  type="button"
                  onClick={() => setAutoScroll(!autoScroll)}
                  className={`px-2.5 py-1 rounded-lg border text-xs cursor-pointer ${
                    autoScroll
                      ? 'bg-blue-500/15 border-blue-500/30 text-blue-300'
                      : 'bg-white/[0.04] border-white/[0.08] text-slate-400'
                  }`}
                >
                  تمرير تلقائي
                </button>

                <button
                  type="button"
                  onClick={async () => {
                    await api.clearLogs(bot.id);
                    onLogsCleared(bot.id);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-xs text-slate-300 cursor-pointer"
                >
                  مسح
                </button>
              </div>
            </div>

            <div
              dir="ltr"
              className="h-[380px] overflow-y-auto p-4 font-mono text-xs leading-6 space-y-1 text-left"
            >
              {filteredLogs.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-slate-500 text-center" dir="rtl">
                  <Terminal className="w-8 h-8 mb-2 opacity-40" />
                  <p className="text-sm">لا توجد سجلات حالياً. اضغط تشغيل لبدء البوت وعرض المخرجات هنا.</p>
                </div>
              ) : (
                filteredLogs.map((entry) => {
                  const time = entry.createdAt.includes('T')
                    ? entry.createdAt.slice(11, 19)
                    : entry.createdAt.slice(11, 19);
                  const lineColor =
                    entry.stream === 'stderr'
                      ? 'text-rose-400'
                      : entry.stream === 'system'
                        ? 'text-violet-300'
                        : 'text-slate-200';
                  return (
                    <div key={entry.id} className="flex items-start gap-3 hover:bg-white/[0.02] px-1.5 rounded">
                      <span className="text-slate-600 select-none shrink-0 tabular-nums">{time}</span>
                      <span className={`break-all whitespace-pre-wrap ${lineColor}`}>{entry.message}</span>
                    </div>
                  );
                })
              )}
              <div ref={consoleEndRef} />
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: FILE MANAGER, CODE EDITOR & AI ASSISTANT */}
      {activeTab === 'files' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          {/* File Explorer */}
          <div
            className={`${
              showAiPanel ? 'lg:col-span-3' : 'lg:col-span-4'
            } rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08] p-4 flex flex-col`}
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-white">ملفات المشروع</h3>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowNewFileInput(!showNewFileInput)}
                  className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 hover:text-white cursor-pointer transition-colors"
                  title="ملف جديد"
                  aria-label="ملف جديد"
                >
                  <Plus className="w-4 h-4" />
                </button>
                <label
                  className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 hover:text-white cursor-pointer transition-colors"
                  title="رفع ZIP"
                  aria-label="رفع ملف ZIP"
                >
                  <Upload className="w-4 h-4" />
                  <input
                    type="file"
                    accept=".zip,application/zip"
                    onChange={handleZipUpload}
                    className="hidden"
                  />
                </label>
                <button
                  type="button"
                  disabled={downloadingZip || files.length === 0}
                  onClick={() => void handleZipDownload()}
                  className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 hover:text-white cursor-pointer transition-colors disabled:opacity-40"
                  title="تنزيل المشروع ZIP"
                  aria-label="تنزيل المشروع كملف ZIP"
                >
                  <Download className={`w-4 h-4 ${downloadingZip ? 'animate-pulse text-violet-300' : ''}`} />
                </button>
              </div>
            </div>

            {showNewFileInput && (
              <form onSubmit={handleCreateFile} className="flex items-center gap-1.5 mb-3">
                <input
                  type="text"
                  dir="ltr"
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  placeholder="src/commands.js"
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.1] text-xs font-mono text-white focus:outline-none focus:border-violet-500"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-semibold cursor-pointer"
                >
                  إنشاء
                </button>
              </form>
            )}

            <div className="space-y-1 max-h-[420px] overflow-y-auto">
              {files.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">لا توجد ملفات في مساحة العمل.</p>
              ) : (
                files.map((item) => (
                  <div
                    key={item.path}
                    className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs transition-colors ${
                      selectedFile === item.path
                        ? 'bg-violet-600/20 border border-violet-500/35 text-white'
                        : 'hover:bg-white/[0.04] text-slate-300 border border-transparent'
                    }`}
                  >
                    {item.isDirectory ? (
                      <div className="flex items-center gap-2 min-w-0 text-slate-400">
                        <Folder className="w-3.5 h-3.5 shrink-0 text-blue-400" />
                        <span className="font-mono truncate" dir="ltr">
                          {item.path}
                        </span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void openFile(item.path)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-right cursor-pointer"
                      >
                        <FileCode2 className="w-3.5 h-3.5 shrink-0 text-violet-400" />
                        <span className="font-mono truncate" dir="ltr">
                          {item.path}
                        </span>
                        {item.path === bot.entrypoint && (
                          <span className="text-[10px] text-emerald-400 shrink-0">(رئيسي)</span>
                        )}
                      </button>
                    )}

                    {!item.isDirectory && (
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[11px] text-slate-500 font-mono tabular-nums" dir="ltr">
                          {item.size < 1024 ? `${item.size}B` : `${(item.size / 1024).toFixed(1)}K`}
                        </span>
                        {confirmDeleteFile === item.path ? (
                          <button
                            type="button"
                            onClick={() => void handleDeleteFile(item.path)}
                            className="text-[11px] text-rose-400 font-semibold hover:underline cursor-pointer"
                          >
                            تأكيد
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteFile(item.path)}
                            aria-label={`حذف ${item.path}`}
                            className="text-slate-500 hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="pt-3 mt-3 border-t border-white/[0.08]">
              <button
                type="button"
                disabled={downloadingZip || files.length === 0}
                onClick={() => void handleZipDownload()}
                className="w-full py-2 px-3 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs font-semibold text-slate-200 flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5 text-violet-300 shrink-0" />
                <span>{downloadingZip ? 'جاري تجهيز الأرشيف...' : 'تنزيل المشروع كامل (ZIP)'}</span>
              </button>
            </div>
          </div>

          {/* Code Editor */}
          <div
            className={`${
              showAiPanel ? 'lg:col-span-5' : 'lg:col-span-8'
            } rounded-2xl bg-[#090910] border border-white/[0.08] overflow-hidden flex flex-col`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-[#11111C]/90 border-b border-white/[0.08]">
              <div className="flex items-center gap-2 min-w-0">
                <FileCode2 className="w-4 h-4 text-violet-400 shrink-0" />
                <span className="font-mono text-xs text-white truncate" dir="ltr">
                  {selectedFile || 'اختر ملفاً للتعديل'}
                </span>
                {hasUnsavedEditorChanges && (
                  <span className="text-xs text-amber-400">· غير محفوظ</span>
                )}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                {selectedFile && selectedFile !== bot.entrypoint && (
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await api.updateBot(bot.id, { entrypoint: selectedFile });
                      onBotUpdated(res.bot);
                      setBanner({ type: 'ok', text: `تم تعيين ${selectedFile} كملف تشغيل رئيسي.` });
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs text-slate-300 cursor-pointer whitespace-nowrap"
                  >
                    تعيين كملف رئيسي
                  </button>
                )}
                {selectedFile && (
                  <>
                    <button
                      type="button"
                      disabled={savingFile}
                      onClick={() => void handleSaveFile(false)}
                      className="px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>حفظ</span>
                    </button>
                    <button
                      type="button"
                      disabled={savingFile}
                      onClick={() => void handleSaveFile(true)}
                      className="px-3 py-1.5 rounded-lg bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                      <span>حفظ وإعادة تشغيل</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setShowAiPanel((prev) => !prev)}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${
                    showAiPanel
                      ? 'bg-violet-600/20 border-violet-500/40 text-violet-200'
                      : 'bg-white/[0.05] border-white/[0.1] text-slate-300 hover:text-white'
                  }`}
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  <span>{showAiPanel ? 'إخفاء AI' : 'مساعد AI'}</span>
                </button>
              </div>
            </div>

            {loadingFile ? (
              <div className="h-[480px] flex items-center justify-center text-sm text-slate-400">
                جاري تحميل محتوى الملف...
              </div>
            ) : selectedFile ? (
              <textarea
                dir="ltr"
                value={editorContent}
                onChange={(e) => setEditorContent(e.target.value)}
                spellCheck={false}
                className="w-full h-[480px] p-4 bg-[#07070D] text-slate-200 font-mono text-xs leading-6 focus:outline-none resize-none"
              />
            ) : (
              <div className="h-[480px] flex flex-col items-center justify-center text-slate-500 p-6 text-center">
                <FolderCode className="w-10 h-10 mb-3 opacity-40" />
                <p className="text-sm">اختر ملفاً من القائمة الجانبية لتعديل الكود، أو اطلب من مساعد AI إنشاءه تلقائياً.</p>
              </div>
            )}
          </div>

          {/* Integrated AI Assistant Panel */}
          {showAiPanel && (
            <div className="lg:col-span-4">
              <AiFileAssistant
                botId={bot.id}
                botName={bot.name}
                language={bot.language}
                activeFilePath={selectedFile}
                compact={true}
                restartBusy={actionBusy}
                onBotUpdated={onBotUpdated}
                onRestartBot={() => void handlePowerAction('restart')}
                onOpenFile={(pathToOpen) => void openFile(pathToOpen)}
                onFilesApplied={(result: AiGenerateResult, updatedFiles: WorkspaceFileEntry[]) => {
                  setFiles(updatedFiles);
                  if (result.appliedFiles.length === 0) {
                    if (selectedFile && updatedFiles.some((f) => f.path === selectedFile)) {
                      void openFile(selectedFile);
                    } else if (selectedFile) {
                      setSelectedFile(null);
                    }
                    setBanner({
                      type: 'ok',
                      text: result.summary,
                    });
                    return;
                  }
                  const targetToOpen =
                    selectedFile && result.appliedFiles.some((f) => f.path === selectedFile)
                      ? selectedFile
                      : result.appliedFiles[0]?.path;
                  if (targetToOpen) {
                    void openFile(targetToOpen);
                  }
                  setBanner({
                    type: 'ok',
                    text: `${result.summary} (تم تطبيق ${result.appliedFiles.length} ملفات تلقائياً).`,
                  });
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* TAB 3: DISCORD PROFILE API & OAUTH2 INVITE */}
      {activeTab === 'discord' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Edit Name & Avatar via Discord API */}
          <form
            onSubmit={handleDiscordProfileUpdate}
            className="lg:col-span-6 p-6 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08] space-y-5"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-white">تعديل اسم وصورة البوت عبر Discord API</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  يرسل التحديث مباشرة إلى حساب البوت الرسمي على Discord
                </p>
              </div>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleSyncDiscord()}
                className="px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>مزامنة</span>
              </button>
            </div>

            <div className="flex items-center gap-4">
              <div className="w-16 h-16 rounded-2xl overflow-hidden border border-white/[0.12] bg-[#07070D] shrink-0">
                <img
                  src={discordAvatarPreview}
                  alt={discordNameInput}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <label className="px-4 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-xs font-medium text-slate-200 flex items-center gap-2 cursor-pointer">
                <ImageIcon className="w-4 h-4 text-violet-400" />
                <span>تغيير صورة البوت</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setDiscordAvatarFile(f);
                    const r = new FileReader();
                    r.onload = () => {
                      if (typeof r.result === 'string') setDiscordAvatarPreview(r.result);
                    };
                    r.readAsDataURL(f);
                  }}
                  className="hidden"
                />
              </label>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1.5">
                اسم البوت في Discord
              </label>
              <input
                type="text"
                minLength={2}
                maxLength={32}
                value={discordNameInput}
                onChange={(e) => setDiscordNameInput(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.1] text-white text-sm focus:outline-none focus:border-violet-500"
              />
            </div>

            <button
              type="submit"
              disabled={actionBusy}
              className="w-full py-2.5 px-5 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 disabled:opacity-50 text-white text-sm font-semibold cursor-pointer"
            >
              تطبيق التغييرات على Discord
            </button>
          </form>

          {/* OAuth2 Invite Link + Secure Token Replacement */}
          <div className="lg:col-span-6 space-y-6">
            <div className="p-6 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08] space-y-4">
              <h3 className="text-base font-bold text-white">دعوة البوت إلى سيرفر Discord (OAuth2)</h3>
              <p className="text-xs text-slate-400">
                رابط دعوة رسمي بصلاحيات قابلة للتخصيص لإضافة البوت لأي سيرفر تديره.
              </p>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  مستوى الصلاحيات المطلوبة
                </label>
                <select
                  value={permissionsPreset}
                  onChange={(e) => setPermissionsPreset(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#090910] border border-white/[0.1] text-white text-sm focus:outline-none focus:border-violet-500"
                >
                  <option value="8">صلاحيات كاملة (Administrator)</option>
                  <option value="274877975552">إدارة الرسائل والأعضاء والأوامر</option>
                  <option value="2048">إرسال الرسائل فقط (أساسي)</option>
                </select>
              </div>

              {inviteHref ? (
                <div className="space-y-3">
                  <div
                    dir="ltr"
                    className="p-3 rounded-xl bg-[#07070D] border border-white/[0.08] font-mono text-xs text-slate-300 break-all"
                  >
                    {inviteHref}
                  </div>
                  <div className="flex items-center gap-2.5">
                    <a
                      href={inviteHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 py-2.5 px-4 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 text-white text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap"
                    >
                      <ExternalLink className="w-4 h-4" />
                      <span>إضافة البوت للسيرفر الآن</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleCopyInvite()}
                      className="py-2.5 px-4 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-slate-200 text-sm font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      {copiedInvite ? (
                        <>
                          <Check className="w-4 h-4 text-emerald-400" />
                          <span>تم النسخ</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-4 h-4" />
                          <span>نسخ الرابط</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-white/[0.03] border border-white/[0.07] text-xs text-slate-300 flex items-center justify-between gap-3">
                  <span>لم يتم جلب Client ID من Discord بعد.</span>
                  <button
                    type="button"
                    onClick={() => void handleSyncDiscord()}
                    className="px-3 py-1.5 rounded-lg bg-violet-600 text-white font-semibold cursor-pointer whitespace-nowrap"
                  >
                    مزامنة الآن
                  </button>
                </div>
              )}
            </div>

            {/* Token Replacement (never exposes existing token) */}
            <form
              onSubmit={handleUpdateToken}
              className="p-6 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08] space-y-4"
            >
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-violet-400" />
                <h3 className="text-base font-bold text-white">تحديث توكن البوت</h3>
              </div>
              <p className="text-xs text-slate-400">
                التوكن الحالي مشفر ومحمي بالكامل ولا يمكن استرجاعه للعرض. أدخل توكن جديداً فقط إذا أردت استبداله.
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  dir="ltr"
                  value={newTokenInput}
                  onChange={(e) => setNewTokenInput(e.target.value)}
                  placeholder="أدخل التوكن الجديد هنا..."
                  className="flex-1 px-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.1] text-white font-mono text-sm focus:outline-none focus:border-violet-500"
                />
                <button
                  type="submit"
                  disabled={actionBusy || !newTokenInput.trim()}
                  className="px-4 py-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] disabled:opacity-50 text-white text-sm font-semibold cursor-pointer whitespace-nowrap"
                >
                  حفظ التوكن
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* TAB 4: RUNTIME SETTINGS & DANGER ZONE */}
      {activeTab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleSaveSettings}
            className="lg:col-span-8 p-6 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08] space-y-5"
          >
            <h3 className="text-base font-bold text-white">إعدادات التشغيل وتخصيص الموارد</h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1.5">
                  اسم البوت في لوحة التحكم
                </label>
                <input
                  type="text"
                  required
                  value={settingsName}
                  onChange={(e) => setSettingsName(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.1] text-white text-sm focus:outline-none focus:border-violet-500"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1.5">
                  ملف التشغيل الرئيسي
                </label>
                <input
                  type="text"
                  dir="ltr"
                  required
                  value={settingsEntry}
                  onChange={(e) => setSettingsEntry(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.1] text-white font-mono text-sm focus:outline-none focus:border-violet-500"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-300 mb-1.5">
                  بيئة التشغيل
                </label>
                <select
                  value={settingsLang}
                  onChange={(e) => setSettingsLang(e.target.value as BotLanguage)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#090910] border border-white/[0.1] text-white text-sm focus:outline-none focus:border-violet-500"
                >
                  <option value="javascript">JavaScript (Node.js)</option>
                  <option value="python">Python 3</option>
                </select>
              </div>

              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={settingsAutoRestart}
                    onChange={(e) => setSettingsAutoRestart(e.target.checked)}
                    className="w-4 h-4 rounded accent-violet-600"
                  />
                  <span className="text-sm text-slate-200">إعادة التشغيل التلقائي 24/7 عند التوقف</span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-slate-300">الحد الأقصى للذاكرة (RAM)</span>
                  <span className="font-mono tabular-nums text-violet-300">{settingsRam} MB</span>
                </div>
                <input
                  type="range"
                  min={128}
                  max={1024}
                  step={64}
                  value={settingsRam}
                  onChange={(e) => setSettingsRam(Number(e.target.value))}
                  className="w-full accent-violet-500 cursor-pointer"
                />
              </div>
              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-slate-300">الحد الأقصى للمعالج (CPU)</span>
                  <span className="font-mono tabular-nums text-blue-300">{settingsCpu}%</span>
                </div>
                <input
                  type="range"
                  min={20}
                  max={100}
                  step={10}
                  value={settingsCpu}
                  onChange={(e) => setSettingsCpu(Number(e.target.value))}
                  className="w-full accent-blue-500 cursor-pointer"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={actionBusy}
              className="px-6 py-2.5 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 disabled:opacity-50 text-white text-sm font-semibold cursor-pointer"
            >
              حفظ الإعدادات
            </button>
          </form>

          {/* Delete Bot Card */}
          <div className="lg:col-span-4 p-6 rounded-2xl bg-rose-500/[0.05] border border-rose-500/20 flex flex-col justify-between space-y-4">
            <div>
              <h3 className="text-base font-bold text-rose-300">منطقة الخطر</h3>
              <p className="text-xs text-slate-300 mt-2 leading-relaxed">
                سيؤدي حذف البوت إلى إيقاف عمليته فوراً ومسح جميع ملفاته وسجلاته وتوكنه المشفر بشكل نهائي.
              </p>
            </div>

            {!confirmDeleteBot ? (
              <button
                type="button"
                onClick={() => setConfirmDeleteBot(true)}
                className="w-full py-2.5 px-4 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                <span>حذف البوت نهائياً</span>
              </button>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-rose-300 font-semibold">هل أنت متأكد من الحذف النهائي؟</p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={async () => {
                      setActionBusy(true);
                      try {
                        await api.deleteBot(bot.id);
                        onBotDeleted(bot.id);
                      } finally {
                        setActionBusy(false);
                      }
                    }}
                    className="flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
                  >
                    نعم، احذف البوت
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteBot(false)}
                    className="flex-1 py-2 rounded-xl bg-white/[0.06] text-slate-300 text-xs font-medium cursor-pointer"
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
