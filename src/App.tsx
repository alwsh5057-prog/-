import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Plus,
  LogOut,
  Play,
  Square,
  RotateCw,
  Search,
  Server,
  Cpu,
  HardDrive,
  Activity,
  ExternalLink,
  Menu,
  X,
  Bot as BotIcon,
  ShieldCheck,
  Wand2,
  Database,
  RefreshCw,
  Clock,
} from 'lucide-react';
import { api, setAuthToken } from './api';
import { AuthView } from './components/AuthView';
import { CreateBotModal } from './components/CreateBotModal';
import { BotWorkspace, StatusIndicator, formatUptime } from './components/BotWorkspace';
import { AiStudioPage } from './components/AiStudioPage';
import { AlwaysOnCenter } from './components/AlwaysOnCenter';
import type {
  AlwaysOnSnapshot,
  AlwaysOnStatusResponse,
  AuthUser,
  BotItem,
  BotLogItem,
  HostTelemetry,
  SystemCapabilities,
} from './types';

const BRAND_EMBLEM = '/src/assets/images/dzhost_brand_emblem_1795208057371.jpg';
const DEFAULT_BOT_AVATAR = '/src/assets/images/bot_default_avatar_1795208057772.jpg';

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [bots, setBots] = useState<BotItem[]>([]);
  const [logsByBot, setLogsByBot] = useState<Record<number, BotLogItem[]>>({});
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [hostTelemetry, setHostTelemetry] = useState<HostTelemetry | null>(null);
  const [alwaysOnStatus, setAlwaysOnStatus] = useState<AlwaysOnStatusResponse | null>(null);
  const [loadingAlwaysOn, setLoadingAlwaysOn] = useState(false);
  const [alwaysOnError, setAlwaysOnError] = useState<string | null>(null);
  const [confirmServerRestart, setConfirmServerRestart] = useState(false);
  const [restartingServer, setRestartingServer] = useState(false);
  const [serverNotice, setServerNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [selectedBotId, setSelectedBotId] = useState<number | null>(null);
  const [mainView, setMainView] = useState<'dashboard' | 'ai' | 'always-on'>('dashboard');
  const [botInitialTab, setBotInitialTab] = useState<'console' | 'files'>('console');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loadingBots, setLoadingBots] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'running' | 'stopped'>('all');
  const [busyBotIds, setBusyBotIds] = useState<Record<number, boolean>>({});
  const [dismissPreviewWarning, setDismissPreviewWarning] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);

  const refreshAlwaysOnStatus = useCallback(async () => {
    setLoadingAlwaysOn(true);
    setAlwaysOnError(null);
    try {
      const res = await api.getAlwaysOnStatus(window.location.origin);
      setAlwaysOnStatus(res);
    } catch (err) {
      setAlwaysOnError(
        err instanceof Error ? err.message : 'تعذر تحميل حالة التشغيل 24/7.'
      );
    } finally {
      setLoadingAlwaysOn(false);
    }
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    setLoadingBots(true);
    try {
      const [botsRes, capRes, hostRes, alwaysRes] = await Promise.all([
        api.listBots(),
        api.capabilities(),
        api.getHostTelemetry(),
        api.getAlwaysOnStatus(window.location.origin).catch(() => null),
      ]);
      setBots(botsRes.bots);
      setCapabilities(capRes);
      setHostTelemetry(hostRes.hostTelemetry);
      if (alwaysRes) {
        setAlwaysOnStatus(alwaysRes);
      }
    } catch {
      // handled gracefully
    } finally {
      setLoadingBots(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void api
      .me()
      .then((res) => {
        if (!active) return;
        const restoredToken = res.token ?? 'cookie-session';
        if (res.token) {
          setAuthToken(res.token);
        }
        setSessionToken(restoredToken);
        setUser(res.user);
      })
      .catch(() => {
        if (!active) return;
        setAuthToken(null);
        setSessionToken(null);
        setUser(null);
      })
      .finally(() => {
        if (active) setCheckingAuth(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!user || !sessionToken) return;
    void loadWorkspaceData();
  }, [user, sessionToken, loadWorkspaceData]);

  // Load initial logs & files when opening a bot workspace
  useEffect(() => {
    if (!selectedBotId || !sessionToken) return;
    let active = true;
    void api
      .getBotDetails(selectedBotId)
      .then((res) => {
        if (!active) return;
        setBots((prev) => prev.map((b) => (b.id === res.bot.id ? res.bot : b)));
        setLogsByBot((prev) => ({ ...prev, [selectedBotId]: res.logs }));
      })
      .catch(() => {
        // ignore if deleted
      });
    return () => {
      active = false;
    };
  }, [selectedBotId, sessionToken]);

  // Real-time WebSocket stream for console logs, telemetry, and status
  useEffect(() => {
    if (!sessionToken) return;

    let closedByUser = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'auth', token: sessionToken }));
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as
            | { type: 'log'; botId: number; log: BotLogItem }
            | { type: 'telemetry'; telemetry: BotItem['telemetry'] }
            | { type: 'host_telemetry'; hostTelemetry: HostTelemetry }
            | { type: 'always_on_update'; alwaysOn: AlwaysOnSnapshot }
            | {
                type: 'status';
                botId: number;
                status: BotItem['status'];
                startedAt: string | null;
                restartCount: number;
              };

          if (msg.type === 'log') {
            setLogsByBot((prev) => {
              const existing = prev[msg.botId] || [];
              if (existing.some((item) => item.id === msg.log.id)) return prev;
              const next = [...existing, msg.log].slice(-300);
              return { ...prev, [msg.botId]: next };
            });
          } else if (msg.type === 'telemetry') {
            setBots((prev) =>
              prev.map((b) =>
                b.id === msg.telemetry.botId
                  ? { ...b, telemetry: msg.telemetry, status: msg.telemetry.status }
                  : b
              )
            );
          } else if (msg.type === 'host_telemetry') {
            setHostTelemetry(msg.hostTelemetry);
          } else if (msg.type === 'always_on_update') {
            setAlwaysOnStatus((prev) =>
              prev
                ? { ...prev, alwaysOn: msg.alwaysOn }
                : {
                    alwaysOn: msg.alwaysOn,
                    healthEndpointPath: '/api/health',
                    configuredAppUrl: null,
                    recommendedHealthUrl: `${window.location.origin}/api/health`,
                    sharedHealthUrlFallback: null,
                    isDevPreviewEnv: window.location.host.includes('ais-dev-'),
                  }
            );
          } else if (msg.type === 'status') {
            setBots((prev) =>
              prev.map((b) =>
                b.id === msg.botId
                  ? {
                      ...b,
                      status: msg.status,
                      startedAt: msg.startedAt,
                      restartCount: msg.restartCount,
                      telemetry: {
                        ...b.telemetry,
                        status: msg.status,
                        uptimeSeconds: msg.status === 'running' ? b.telemetry.uptimeSeconds : 0,
                        cpuPercent: msg.status === 'running' ? b.telemetry.cpuPercent : 0,
                        ramMb: msg.status === 'running' ? b.telemetry.ramMb : 0,
                      },
                    }
                  : b
              )
            );
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (!closedByUser) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();

    return () => {
      closedByUser = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [sessionToken]);

  const handleAuthenticated = (authedUser: AuthUser, token: string) => {
    setAuthToken(token);
    setSessionToken(token);
    setUser(authedUser);
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore network error during logout
    }
    wsRef.current?.close();
    setAuthToken(null);
    setSessionToken(null);
    setUser(null);
    setBots([]);
    setLogsByBot({});
    setSelectedBotId(null);
  };

  const handleQuickPower = async (botId: number, action: 'start' | 'stop' | 'restart') => {
    setBusyBotIds((prev) => ({ ...prev, [botId]: true }));
    try {
      const res =
        action === 'start'
          ? await api.startBot(botId)
          : action === 'stop'
            ? await api.stopBot(botId)
            : await api.restartBot(botId);
      setBots((prev) => prev.map((b) => (b.id === res.bot.id ? res.bot : b)));
    } finally {
      setBusyBotIds((prev) => ({ ...prev, [botId]: false }));
    }
  };

  const handleRestartServer = async () => {
    setConfirmServerRestart(false);
    setRestartingServer(true);
    setServerNotice({
      type: 'ok',
      text: 'جاري إعادة تشغيل خادم الاستضافة واستعادة البوتات النشطة تلقائياً...',
    });
    try {
      const res = await api.restartServer();
      if (res.mode === 'engine') {
        if (res.hostTelemetry) {
          setHostTelemetry(res.hostTelemetry);
        }
        await loadWorkspaceData();
        setServerNotice({ type: 'ok', text: res.message });
        setRestartingServer(false);
        return;
      }

      // Supervised full process restart: poll /api/health until the container/daemon is back online
      for (let attempt = 0; attempt < 30; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        try {
          const health = await api.checkHealth();
          if (health.ok) {
            await loadWorkspaceData();
            setServerNotice({
              type: 'ok',
              text: 'تمت إعادة تشغيل خادم الاستضافة بنجاح واستعادة البوتات النشطة.',
            });
            setRestartingServer(false);
            return;
          }
        } catch {
          // server still restarting
        }
      }
      setServerNotice({
        type: 'err',
        text: 'استغرق إعادة التشغيل وقتاً أطول من المعتاد؛ أعد تحديث الصفحة خلال لحظات.',
      });
    } catch (err) {
      setServerNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر إعادة تشغيل خادم الاستضافة.',
      });
    } finally {
      setRestartingServer(false);
    }
  };

  const filteredBots = useMemo(() => {
    return bots.filter((bot) => {
      if (statusFilter === 'running' && bot.status !== 'running' && bot.status !== 'restarting') {
        return false;
      }
      if (statusFilter === 'stopped' && bot.status !== 'stopped' && bot.status !== 'error') {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          bot.name.toLowerCase().includes(q) ||
          (bot.discordUsername || '').toLowerCase().includes(q) ||
          bot.language.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [bots, statusFilter, searchQuery]);

  const summary = useMemo(() => {
    const runningCount = bots.filter((b) => b.status === 'running').length;
    const totalRam = bots.reduce((acc, b) => acc + (b.telemetry?.ramMb || 0), 0);
    const totalCpu = bots.reduce((acc, b) => acc + (b.telemetry?.cpuPercent || 0), 0);
    return {
      total: bots.length,
      running: runningCount,
      totalRam,
      avgCpu: runningCount > 0 ? totalCpu / runningCount : 0,
    };
  }, [bots]);

  const activeBot = useMemo(
    () => (selectedBotId ? bots.find((b) => b.id === selectedBotId) ?? null : null),
    [bots, selectedBotId]
  );

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-[#06060B] text-slate-100 flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-4 text-center">
          <div className="w-14 h-14 rounded-2xl overflow-hidden border border-violet-500/40 bg-[#0D0D17] shadow-lg shadow-violet-950/40">
            <img
              src={BRAND_EMBLEM}
              alt="DZ HOST"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
          <div className="text-sm font-semibold text-white">DZ HOST</div>
          <div className="text-xs text-slate-400">جاري استعادة جلسة الدخول...</div>
        </div>
      </div>
    );
  }

  if (!user || !sessionToken) {
    return <AuthView onAuthenticated={handleAuthenticated} />;
  }

  const sidebarContent = (
    <div className="h-full flex flex-col justify-between p-4">
      <div className="space-y-6">
        {/* Brand */}
        <div className="flex items-center gap-3 px-2 pt-1">
          <div className="w-10 h-10 rounded-xl overflow-hidden border border-violet-500/35 bg-[#0D0D17] shrink-0">
            <img
              src={BRAND_EMBLEM}
              alt="DZ HOST"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
          <div className="min-w-0">
            <div className="text-lg font-bold text-white tracking-tight whitespace-nowrap">
              DZ HOST
            </div>
            <div className="text-[11px] text-slate-400 whitespace-nowrap">
              استضافة بوتات Discord
            </div>
          </div>
        </div>

        {/* Main Navigation */}
        <nav className="space-y-1">
          <button
            type="button"
            onClick={() => {
              setSelectedBotId(null);
              setMainView('dashboard');
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
              selectedBotId === null && mainView === 'dashboard'
                ? 'bg-gradient-to-l from-violet-600/25 to-blue-600/20 text-white border border-violet-500/30'
                : 'text-slate-400 hover:text-white hover:bg-white/[0.04]'
            }`}
          >
            <LayoutDashboard className="w-4 h-4 shrink-0" />
            <span>لوحة التحكم</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectedBotId(null);
              setMainView('ai');
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
              selectedBotId === null && mainView === 'ai'
                ? 'bg-gradient-to-l from-violet-600/25 to-blue-600/20 text-white border border-violet-500/30'
                : 'text-slate-400 hover:text-white hover:bg-white/[0.04]'
            }`}
          >
            <Wand2 className="w-4 h-4 shrink-0 text-violet-400" />
            <span>مساعد الذكاء الاصطناعي</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectedBotId(null);
              setMainView('always-on');
              setMobileMenuOpen(false);
            }}
            className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
              selectedBotId === null && mainView === 'always-on'
                ? 'bg-gradient-to-l from-violet-600/25 to-blue-600/20 text-white border border-violet-500/30'
                : 'text-slate-400 hover:text-white hover:bg-white/[0.04]'
            }`}
          >
            <Clock className="w-4 h-4 shrink-0 text-emerald-400" />
            <span>تشغيل 24/7 وحل التوقف</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowCreateModal(true);
              setMobileMenuOpen(false);
            }}
            className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-slate-400 hover:text-white hover:bg-white/[0.04] transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4 shrink-0 text-blue-400" />
            <span>إضافة بوت جديد</span>
          </button>
        </nav>

        {/* Quick Bot Switcher */}
        <div>
          <div className="px-3 mb-2 text-xs font-medium text-slate-500">البوتات الخاصة بك</div>
          <div className="space-y-1 max-h-[320px] overflow-y-auto">
            {bots.length === 0 ? (
              <div className="px-3 py-2 text-xs text-slate-500">لا توجد بوتات مضافة</div>
            ) : (
              bots.map((bot) => (
                <button
                  key={bot.id}
                  type="button"
                  onClick={() => {
                    setBotInitialTab('console');
                    setSelectedBotId(bot.id);
                    setMainView('dashboard');
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs transition-colors cursor-pointer ${
                    selectedBotId === bot.id
                      ? 'bg-white/[0.08] text-white border border-white/[0.1]'
                      : 'text-slate-300 hover:bg-white/[0.04] border border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <img
                      src={bot.avatarUrl || DEFAULT_BOT_AVATAR}
                      alt={bot.name}
                      referrerPolicy="no-referrer"
                      className="w-6 h-6 rounded-lg object-cover shrink-0 border border-white/[0.1]"
                    />
                    <span className="truncate font-medium">{bot.name}</span>
                  </div>
                  <span
                    className={`text-[11px] shrink-0 ${
                      bot.status === 'running'
                        ? 'text-emerald-400'
                        : bot.status === 'error'
                          ? 'text-rose-400'
                          : 'text-slate-500'
                    }`}
                  >
                    {bot.status === 'running' ? 'يعمل' : bot.status === 'error' ? 'خطأ' : 'متوقف'}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      </div>

      {/* User Footer */}
      <div className="pt-4 border-t border-white/[0.08] space-y-3">
        <div className="px-2 flex items-center gap-2.5 text-xs text-slate-400">
          <ShieldCheck className="w-4 h-4 text-violet-400 shrink-0" />
          <span className="truncate">
            البيئة:{' '}
            {capabilities?.dockerAvailable ? 'Docker معزول' : 'Process Sandbox معزول'}
          </span>
        </div>

        <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.07] flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            {user.avatarUrl ? (
              <img
                src={user.avatarUrl}
                alt={user.username}
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded-lg object-cover border border-white/[0.12] shrink-0"
              />
            ) : null}
            <div className="min-w-0">
              <div className="text-sm font-semibold text-white truncate">{user.username}</div>
              <div className="text-[11px] text-slate-400 truncate" dir="ltr">
                {user.email.endsWith('@discord.dzhost.local') && user.discordId
                  ? `Discord · ${user.discordId}`
                  : user.email}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            title="تسجيل الخروج"
            aria-label="تسجيل الخروج"
            className="p-2 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#07070D] text-slate-100 flex relative">
      {/* Subtle atmospheric glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top_right,rgba(124,58,237,0.12),transparent_45%),radial-gradient(ellipse_at_bottom_left,rgba(59,130,246,0.1),transparent_45%)]"
      />

      {/* Desktop Sidebar (RTL right side) */}
      <aside className="hidden lg:block w-[264px] shrink-0 border-l border-white/[0.08] bg-[#0B0B14]/85 backdrop-blur-xl sticky top-0 h-screen z-20">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-[272px] h-full bg-[#0B0B14] border-l border-white/[0.1] relative z-10">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="إغلاق القائمة"
              className="absolute left-3 top-4 p-2 rounded-lg text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
            {sidebarContent}
          </div>
          <div
            className="flex-1 bg-black/70 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 min-w-0 flex flex-col relative z-10">
        {/* Top Bar (Clean single row) */}
        <header className="sticky top-0 z-30 h-16 px-4 sm:px-8 border-b border-white/[0.08] bg-[#07070D]/80 backdrop-blur-xl flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="فتح القائمة"
              className="lg:hidden p-2 rounded-xl bg-white/[0.05] border border-white/[0.08] text-slate-200 cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm sm:text-base font-bold text-white truncate">
              {activeBot
                ? `إدارة البوت · ${activeBot.name}`
                : mainView === 'ai'
                  ? 'مساعد الذكاء الاصطناعي وبناء الملفات'
                  : mainView === 'always-on'
                    ? 'مركز التشغيل 24/7 وحل التوقف'
                    : 'لوحة تحكم البوتات'}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setSelectedBotId(null);
                setMainView('ai');
              }}
              className="px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-violet-500/30 text-violet-200 text-xs sm:text-sm font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Wand2 className="w-4 h-4 text-violet-400" />
              <span>تحدث مع AI</span>
            </button>
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="px-4 py-2 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 text-white text-xs sm:text-sm font-semibold flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              <span>إضافة بوت</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-[1240px] w-full mx-auto">
          {activeBot ? (
            <BotWorkspace
              bot={activeBot}
              logs={logsByBot[activeBot.id] || []}
              initialTab={botInitialTab}
              onBack={() => setSelectedBotId(null)}
              onBotUpdated={(updated) => {
                setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
              }}
              onBotDeleted={(deletedId) => {
                setBots((prev) => prev.filter((b) => b.id !== deletedId));
                setSelectedBotId(null);
              }}
              onLogsCleared={(botId) => {
                setLogsByBot((prev) => ({ ...prev, [botId]: [] }));
              }}
            />
          ) : mainView === 'ai' ? (
            <AiStudioPage
              bots={bots}
              onBack={() => setMainView('dashboard')}
              onOpenCreateBot={() => setShowCreateModal(true)}
              onOpenBotEditor={(botId) => {
                setBotInitialTab('files');
                setSelectedBotId(botId);
                setMainView('dashboard');
              }}
              onBotUpdated={(updated) => {
                setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
              }}
            />
          ) : mainView === 'always-on' ? (
            <AlwaysOnCenter
              bots={bots}
              status={alwaysOnStatus}
              loading={loadingAlwaysOn}
              error={alwaysOnError}
              onRefresh={refreshAlwaysOnStatus}
              onBack={() => setMainView('dashboard')}
              onStatusUpdated={(alwaysOn) =>
                setAlwaysOnStatus((prev) =>
                  prev
                    ? { ...prev, alwaysOn }
                    : {
                        alwaysOn,
                        healthEndpointPath: '/api/health',
                        configuredAppUrl: null,
                        recommendedHealthUrl: `${window.location.origin}/api/health`,
                        sharedHealthUrlFallback: null,
                        isDevPreviewEnv: window.location.host.includes('ais-dev-'),
                      }
                )
              }
              onOpenCreateBot={() => setShowCreateModal(true)}
            />
          ) : (
            <div className="space-y-6">
              {alwaysOnStatus?.isDevPreviewEnv && !dismissPreviewWarning && (
                <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-xs sm:text-sm text-amber-100 leading-relaxed">
                    <span className="font-bold text-amber-200">تنبيه الاستضافة المؤقتة: </span>
                    بيئة معاينة AI Studio تُطفأ وتُصفّر بعد ساعات من إغلاق المتصفح. لتشغيل بوتاتك 24/7 دون توقف أو ضياع الملفات، نزّل حزمة البوت المستقلة أو ملفات التشغيل الدائم.
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedBotId(null);
                        setMainView('always-on');
                      }}
                      className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/30 text-amber-100 text-xs font-semibold cursor-pointer whitespace-nowrap"
                    >
                      حل التوقف 24/7
                    </button>
                    <button
                      type="button"
                      onClick={() => setDismissPreviewWarning(true)}
                      className="px-2.5 py-2 rounded-xl text-amber-200/80 hover:text-amber-100 text-xs cursor-pointer whitespace-nowrap"
                    >
                      إخفاء
                    </button>
                  </div>
                </div>
              )}

              {/* 4-Column KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08]">
                  <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
                    <span>إجمالي البوتات</span>
                    <Server className="w-4 h-4 text-violet-400" />
                  </div>
                  <div className="text-2xl font-bold text-white tabular-nums">{summary.total}</div>
                </div>

                <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08]">
                  <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
                    <span>تعمل الآن (24/7)</span>
                    <Activity className="w-4 h-4 text-emerald-400" />
                  </div>
                  <div className="text-2xl font-bold text-emerald-400 tabular-nums">
                    {summary.running}
                  </div>
                </div>

                <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08]">
                  <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
                    <span>إجمالي الذاكرة</span>
                    <HardDrive className="w-4 h-4 text-blue-400" />
                  </div>
                  <div className="text-2xl font-bold text-white font-mono tabular-nums" dir="ltr">
                    {summary.totalRam.toFixed(1)} MB
                  </div>
                </div>

                <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08]">
                  <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
                    <span>متوسط المعالج</span>
                    <Cpu className="w-4 h-4 text-indigo-400" />
                  </div>
                  <div className="text-2xl font-bold text-white font-mono tabular-nums" dir="ltr">
                    {summary.avgCpu.toFixed(1)}%
                  </div>
                </div>
              </div>

              {/* VPS Host Resource Monitoring & Full Server Restart Panel */}
              <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08] space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3.5 border-b border-white/[0.08]">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Server className="w-4 h-4 text-violet-400 shrink-0" />
                      <h2 className="text-sm sm:text-base font-bold text-white">
                        مراقبة موارد الـ VPS وخادم الاستضافة
                      </h2>
                    </div>
                    {hostTelemetry && (
                      <div className="flex items-center gap-2 text-xs text-slate-400 mt-1 flex-wrap">
                        <span className="font-mono" dir="ltr">
                          {hostTelemetry.platform}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{hostTelemetry.cpuCores} أنوية CPU</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {hostTelemetry.runtimeMode === 'docker' ? 'Docker معزول' : 'Process Sandbox'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums" dir="ltr">
                          Uptime {formatUptime(hostTelemetry.serverUptimeSeconds)}
                        </span>
                        {alwaysOnStatus && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              نبض خارجي: {alwaysOnStatus.alwaysOn.externalPings}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              توقفات مرصودة:{' '}
                              {
                                alwaysOnStatus.alwaysOn.events.filter(
                                  (ev) => ev.eventType === 'sleep_detected'
                                ).length
                              }
                            </span>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedBotId(null);
                        setMainView('always-on');
                      }}
                      className="px-4 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>تشغيل 24/7 وحل التوقف</span>
                    </button>

                    {confirmServerRestart ? (
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs text-amber-300">
                          سيتم إعادة تشغيل جميع البوتات النشطة تلقائياً:
                        </span>
                        <button
                          type="button"
                          disabled={restartingServer}
                          onClick={() => void handleRestartServer()}
                          className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer whitespace-nowrap disabled:opacity-50"
                        >
                          تأكيد إعادة التشغيل
                        </button>
                        <button
                          type="button"
                          disabled={restartingServer}
                          onClick={() => setConfirmServerRestart(false)}
                          className="px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 text-xs font-medium cursor-pointer whitespace-nowrap"
                        >
                          إلغاء
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={restartingServer}
                        onClick={() => setConfirmServerRestart(true)}
                        className="px-4 py-2 rounded-xl bg-white/[0.05] hover:bg-rose-500/15 border border-white/[0.1] hover:border-rose-500/35 text-slate-200 hover:text-rose-200 text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${restartingServer ? 'animate-spin' : ''}`} />
                        <span>
                          {restartingServer ? 'جاري إعادة تشغيل الخادم...' : 'إعادة تشغيل خادم الاستضافة'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                {serverNotice && (
                  <div
                    role="status"
                    className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
                      serverNotice.type === 'ok'
                        ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                        : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                    }`}
                  >
                    <span>{serverNotice.text}</span>
                    {!restartingServer && (
                      <button
                        type="button"
                        onClick={() => setServerNotice(null)}
                        className="underline opacity-80 hover:opacity-100 cursor-pointer shrink-0"
                      >
                        إخفاء
                      </button>
                    )}
                  </div>
                )}

                {hostTelemetry ? (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    {/* Host CPU */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-400 flex items-center gap-1.5">
                          <Cpu className="w-3.5 h-3.5 text-violet-400" />
                          <span>استهلاك المعالج الكلي</span>
                        </span>
                        <span className="font-mono tabular-nums font-bold text-white" dir="ltr">
                          {hostTelemetry.cpuPercent.toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-white/[0.06] overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${
                            hostTelemetry.cpuPercent >= 85
                              ? 'bg-rose-500'
                              : hostTelemetry.cpuPercent >= 65
                                ? 'bg-amber-500'
                                : 'bg-gradient-to-l from-violet-500 to-blue-500'
                          }`}
                          style={{ width: `${Math.min(100, hostTelemetry.cpuPercent)}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums" dir="ltr">
                        <span>Load: {hostTelemetry.loadAvg1m.toFixed(2)}</span>
                        <span>{hostTelemetry.cpuCores} vCPU</span>
                      </div>
                    </div>

                    {/* Host RAM */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-400 flex items-center gap-1.5">
                          <HardDrive className="w-3.5 h-3.5 text-blue-400" />
                          <span>استهلاك الذاكرة الكلي (RAM)</span>
                        </span>
                        <span className="font-mono tabular-nums font-bold text-white" dir="ltr">
                          {hostTelemetry.ramPercent.toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-white/[0.06] overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${
                            hostTelemetry.ramPercent >= 85
                              ? 'bg-rose-500'
                              : hostTelemetry.ramPercent >= 65
                                ? 'bg-amber-500'
                                : 'bg-gradient-to-l from-blue-500 to-cyan-400'
                          }`}
                          style={{ width: `${Math.min(100, hostTelemetry.ramPercent)}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums" dir="ltr">
                        <span>
                          {hostTelemetry.ramUsedMb >= 1024
                            ? `${(hostTelemetry.ramUsedMb / 1024).toFixed(2)} GB`
                            : `${hostTelemetry.ramUsedMb} MB`}{' '}
                          /{' '}
                          {hostTelemetry.ramTotalMb >= 1024
                            ? `${(hostTelemetry.ramTotalMb / 1024).toFixed(2)} GB`
                            : `${hostTelemetry.ramTotalMb} MB`}
                        </span>
                        <span>Bots: {summary.totalRam.toFixed(1)} MB</span>
                      </div>
                    </div>

                    {/* Host Disk */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-400 flex items-center gap-1.5">
                          <Database className="w-3.5 h-3.5 text-emerald-400" />
                          <span>مساحة التخزين (Disk)</span>
                        </span>
                        <span className="font-mono tabular-nums font-bold text-white" dir="ltr">
                          {hostTelemetry.diskPercent.toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-white/[0.06] overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${
                            hostTelemetry.diskPercent >= 88
                              ? 'bg-rose-500'
                              : hostTelemetry.diskPercent >= 70
                                ? 'bg-amber-500'
                                : 'bg-gradient-to-l from-emerald-500 to-teal-400'
                          }`}
                          style={{ width: `${Math.min(100, hostTelemetry.diskPercent)}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums" dir="ltr">
                        <span>
                          {hostTelemetry.diskUsedGb.toFixed(1)} GB / {hostTelemetry.diskTotalGb.toFixed(1)} GB
                        </span>
                        <span>OS: {formatUptime(hostTelemetry.osUptimeSeconds)}</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    {[1, 2, 3].map((n) => (
                      <div key={n} className="h-12 rounded-xl bg-white/[0.04] animate-pulse" />
                    ))}
                  </div>
                )}
              </div>

              {/* Search & Filter Toolbar */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                <div className="relative flex-1 max-w-md">
                  <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="ابحث باسم البوت أو اللغة..."
                    className="w-full pr-10 pl-4 py-2.5 rounded-xl bg-[#11111C]/75 border border-white/[0.08] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-violet-500"
                  />
                </div>

                <div className="flex items-center gap-1 p-1 rounded-xl bg-[#11111C]/75 border border-white/[0.08] self-start">
                  <button
                    type="button"
                    onClick={() => setStatusFilter('all')}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors whitespace-nowrap ${
                      statusFilter === 'all'
                        ? 'bg-gradient-to-l from-violet-600 to-blue-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    الكل ({bots.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter('running')}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors whitespace-nowrap ${
                      statusFilter === 'running'
                        ? 'bg-gradient-to-l from-violet-600 to-blue-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    يعمل ({summary.running})
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter('stopped')}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors whitespace-nowrap ${
                      statusFilter === 'stopped'
                        ? 'bg-gradient-to-l from-violet-600 to-blue-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    متوقف ({bots.length - summary.running})
                  </button>
                </div>
              </div>

              {/* Bots Grid or Empty State */}
              {loadingBots && bots.length === 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {[1, 2].map((n) => (
                    <div
                      key={n}
                      className="h-44 rounded-2xl bg-[#11111C]/50 border border-white/[0.06] animate-pulse"
                    />
                  ))}
                </div>
              ) : filteredBots.length === 0 ? (
                <div className="p-12 rounded-2xl bg-[#11111C]/65 backdrop-blur-xl border border-white/[0.08] text-center flex flex-col items-center">
                  <div className="w-16 h-16 rounded-2xl bg-violet-500/10 border border-violet-500/25 flex items-center justify-center mb-4">
                    <BotIcon className="w-8 h-8 text-violet-400" />
                  </div>
                  <h3 className="text-lg font-bold text-white mb-1">
                    {bots.length === 0 ? 'لا توجد بوتات مستضافة بعد' : 'لا توجد نتائج مطابقة'}
                  </h3>
                  <p className="text-sm text-slate-400 max-w-md mb-6">
                    {bots.length === 0
                      ? 'أضف بوتك الأول عبر رفع ملفات ZIP أو لصق الكود مباشرة مع توكن Discord لتشغيله فوراً على مدار الساعة.'
                      : 'جرّب تعديل كلمات البحث أو تغيير فلتر الحالة.'}
                  </p>
                  {bots.length === 0 && (
                    <button
                      type="button"
                      onClick={() => setShowCreateModal(true)}
                      className="px-6 py-2.5 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 text-white text-sm font-semibold flex items-center gap-2 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>إضافة أول بوت الآن</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {filteredBots.map((bot) => {
                    const isBusy = Boolean(busyBotIds[bot.id]);
                    const isActive = bot.status === 'running' || bot.status === 'restarting';
                    return (
                      <div
                        key={bot.id}
                        className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08] hover:border-violet-500/35 transition-colors flex flex-col justify-between gap-5"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3.5 min-w-0">
                            <img
                              src={bot.avatarUrl || DEFAULT_BOT_AVATAR}
                              alt={bot.name}
                              referrerPolicy="no-referrer"
                              className="w-12 h-12 rounded-xl object-cover border border-white/[0.12] bg-[#07070D] shrink-0"
                            />
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => setSelectedBotId(bot.id)}
                                className="text-base font-bold text-white hover:text-violet-300 transition-colors truncate block text-right cursor-pointer"
                              >
                                {bot.name}
                              </button>
                              <div className="flex items-center gap-2 text-xs text-slate-400 mt-0.5 flex-wrap">
                                <span>{bot.language === 'python' ? 'Python' : 'Node.js'}</span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono" dir="ltr">
                                  {bot.entrypoint}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="tabular-nums">{bot.maxMemoryMb} MB</span>
                              </div>
                            </div>
                          </div>

                          <StatusIndicator status={bot.status} />
                        </div>

                        {/* Live Telemetry Row */}
                        <div className="grid grid-cols-3 gap-3 py-3 border-y border-white/[0.06] text-xs">
                          <div>
                            <div className="text-slate-500 mb-0.5">الذاكرة</div>
                            <div className="font-mono tabular-nums text-slate-200 font-semibold" dir="ltr">
                              {bot.telemetry.ramMb.toFixed(1)} MB
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-500 mb-0.5">المعالج</div>
                            <div className="font-mono tabular-nums text-slate-200 font-semibold" dir="ltr">
                              {bot.telemetry.cpuPercent.toFixed(1)}%
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-500 mb-0.5">مدة التشغيل</div>
                            <div className="font-mono tabular-nums text-slate-200 font-semibold" dir="ltr">
                              {bot.status === 'running'
                                ? formatUptime(bot.telemetry.uptimeSeconds)
                                : '00:00:00'}
                            </div>
                          </div>
                        </div>

                        {/* Quick Controls */}
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2">
                            {isActive ? (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleQuickPower(bot.id, 'stop')}
                                className="px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
                              >
                                <Square className="w-3.5 h-3.5" />
                                <span>إيقاف</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleQuickPower(bot.id, 'start')}
                                className="px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
                              >
                                <Play className="w-3.5 h-3.5" />
                                <span>تشغيل</span>
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleQuickPower(bot.id, 'restart')}
                              aria-label="إعادة تشغيل"
                              title="إعادة تشغيل"
                              className="p-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-slate-300 cursor-pointer disabled:opacity-50"
                            >
                              <RotateCw className="w-3.5 h-3.5" />
                            </button>

                            {bot.inviteUrl && (
                              <a
                                href={bot.inviteUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                title="إضافة البوت إلى سيرفر Discord"
                                className="px-3 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-slate-200 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                              >
                                <ExternalLink className="w-3.5 h-3.5 text-blue-400" />
                                <span>دعوة</span>
                              </a>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => setSelectedBotId(bot.id)}
                            className="px-4 py-2 rounded-xl bg-gradient-to-l from-violet-600/80 to-blue-600/80 hover:from-violet-600 hover:to-blue-600 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                          >
                            فتح الكونسول والملفات
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {showCreateModal && (
        <CreateBotModal
          onClose={() => setShowCreateModal(false)}
          onCreated={(newBot) => {
            setBots((prev) => [newBot, ...prev]);
            setShowCreateModal(false);
            setSelectedBotId(newBot.id);
          }}
        />
      )}
    </div>
  );
}
