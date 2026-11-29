import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  Clock,
  Copy,
  Download,
  Globe,
  Package,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { api } from '../api';
import type {
  AlwaysOnSnapshot,
  AlwaysOnStatusResponse,
  BotItem,
  HostUptimeEventItem,
} from '../types';

interface AlwaysOnCenterProps {
  bots: BotItem[];
  status: AlwaysOnStatusResponse | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => Promise<void>;
  onBack: () => void;
  onStatusUpdated: (alwaysOn: AlwaysOnSnapshot) => void;
  onOpenCreateBot: () => void;
}

type PathTab = 'keepalive' | 'vps' | 'standalone';

function formatRelativeOrDate(iso: string | null): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  try {
    return new Intl.DateTimeFormat('ar-DZ', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date(ts));
  } catch {
    return iso;
  }
}

function formatDurationAr(totalSeconds: number): string {
  if (!totalSeconds || totalSeconds <= 0) return '0 ثانية';
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hrs > 0) return `${hrs} ساعة و${mins} دقيقة`;
  if (mins > 0) return `${mins} دقيقة و${secs} ثانية`;
  return `${secs} ثانية`;
}

function eventLabel(eventType: HostUptimeEventItem['eventType']): {
  title: string;
  accentClass: string;
  dotClass: string;
} {
  if (eventType === 'sleep_detected') {
    return {
      title: 'تم رصد سكون / توقف مؤقت واستئناف البوتات',
      accentClass: 'text-amber-300',
      dotClass: 'bg-amber-400',
    };
  }
  if (eventType === 'manual_restart') {
    return {
      title: 'إعادة تشغيل يدوية لخادم الاستضافة',
      accentClass: 'text-blue-300',
      dotClass: 'bg-blue-400',
    };
  }
  return {
    title: 'تشغيل محرك الاستضافة',
    accentClass: 'text-emerald-300',
    dotClass: 'bg-emerald-400',
  };
}

export const AlwaysOnCenter: React.FC<AlwaysOnCenterProps> = ({
  bots,
  status,
  loading,
  error,
  onRefresh,
  onBack,
  onStatusUpdated,
  onOpenCreateBot,
}) => {
  const [activePath, setActivePath] = useState<PathTab>('standalone');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [pingTesting, setPingTesting] = useState(false);
  const [downloadingArtifact, setDownloadingArtifact] = useState<string | null>(null);
  const [selectedBotId, setSelectedBotId] = useState<number | null>(bots[0]?.id ?? null);
  const [exportingStandalone, setExportingStandalone] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (bots.length === 0) {
      setSelectedBotId(null);
      return;
    }
    if (!selectedBotId || !bots.some((b) => b.id === selectedBotId)) {
      setSelectedBotId(bots[0].id);
    }
  }, [bots, selectedBotId]);

  const alwaysOn = status?.alwaysOn ?? null;

  const sleepEventsCount = useMemo(() => {
    if (!alwaysOn) return 0;
    return alwaysOn.events.filter((ev) => ev.eventType === 'sleep_detected').length;
  }, [alwaysOn]);

  const selectedBot = useMemo(
    () => (selectedBotId ? bots.find((b) => b.id === selectedBotId) ?? null : null),
    [bots, selectedBotId]
  );

  const vpsRunCommand = 'chmod +x install-vps.sh && ./install-vps.sh';

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      setNotice({ type: 'err', text: 'تعذر النسخ التلقائي؛ انسخ النص يدوياً.' });
    }
  };

  const handleSelfPingTest = async () => {
    setPingTesting(true);
    setNotice(null);
    try {
      const res = await api.triggerSelfPing();
      if (alwaysOn) {
        onStatusUpdated({
          ...alwaysOn,
          totalPings: res.totalPings,
          externalPings: res.externalPings,
          lastPingAt: res.timestamp,
          lastPingSource: res.source,
        });
      }
      await onRefresh();
      setNotice({
        type: 'ok',
        text: `تم تسجيل نبضة فحص ناجحة (${res.source}) — إجمالي النبضات الآن: ${res.totalPings}`,
      });
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'فشل اختبار النبضة.',
      });
    } finally {
      setPingTesting(false);
    }
  };

  const handleDownloadArtifact = async (
    artifact: 'install-vps.sh' | 'keep-alive.yml' | 'render.yaml'
  ) => {
    setDownloadingArtifact(artifact);
    setNotice(null);
    try {
      const savedName = await api.downloadVpsKitArtifact(artifact);
      setNotice({ type: 'ok', text: `تم تنزيل الملف ${savedName} بنجاح.` });
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر تنزيل الملف.',
      });
    } finally {
      setDownloadingArtifact(null);
    }
  };

  const handleDownloadStandaloneBot = async () => {
    if (!selectedBot) return;
    setExportingStandalone(true);
    setNotice(null);
    try {
      const filename = await api.downloadZip(
        selectedBot.id,
        `${selectedBot.name}-24-7.zip`,
        true
      );
      setNotice({
        type: 'ok',
        text: `تم تجهيز وتنزيل حزمة التشغيل 24/7 المستقلة (${filename}).`,
      });
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر تصدير الحزمة المستقلة.',
      });
    } finally {
      setExportingStandalone(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="p-2.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-slate-200 transition-colors cursor-pointer shrink-0"
            title="العودة إلى لوحة التحكم"
            aria-label="العودة إلى لوحة التحكم"
          >
            <ArrowRight className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-white">
              مركز التشغيل 24/7 وحل توقف الاستضافة
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 mt-1 leading-relaxed">
              بيئة المعاينة في AI Studio هي بيئة تجريبية مؤقتة تنام وتُعاد تهيئتها تلقائياً بعد إغلاق المتصفح بساعات. لإبقاء بوتاتك شغالة 24/7 بدون انقطاع أو فقدان للملفات، انقل التشغيل عبر أحد المسارين الدائمين بالأسفل.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void onRefresh()}
          className="px-4 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-slate-200 text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-center disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>تحديث الحالة</span>
        </button>
      </div>

      {/* Error / Notice */}
      {error && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs sm:text-sm flex items-center justify-between gap-3"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-white text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
          >
            إعادة المحاولة
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className={`px-4 py-3 rounded-xl border text-xs sm:text-sm flex items-center justify-between gap-3 ${
            notice.type === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="underline opacity-80 hover:opacity-100 cursor-pointer shrink-0 text-xs"
          >
            إخفاء
          </button>
        </div>
      )}

      {/* 4-Column Live Always-On Telemetry Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08]">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
            <span>حالة النبضات الخارجية</span>
            <Globe className="w-4 h-4 text-violet-400" />
          </div>
          <div
            className={`text-base sm:text-lg font-bold ${
              (alwaysOn?.externalPings ?? 0) > 0 ? 'text-emerald-400' : 'text-amber-300'
            }`}
          >
            {(alwaysOn?.externalPings ?? 0) > 0 ? 'نشط ومُراقَب' : 'بانتظار مراقب خارجي'}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
            آخر نبض خارجي: {formatRelativeOrDate(alwaysOn?.lastExternalPingAt ?? null)}
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08]">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
            <span>إجمالي النبضات المسجلة</span>
            <Activity className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-bold text-white font-mono tabular-nums">
            {alwaysOn?.totalPings ?? 0}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 truncate">
            آخر مصدر: {alwaysOn?.lastPingSource || '—'}
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08]">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
            <span>نبضات المراقب الخارجي</span>
            <ShieldCheck className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-2xl font-bold text-white font-mono tabular-nums">
            {alwaysOn?.externalPings ?? 0}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">UptimeRobot / cron-job / GitHub</div>
        </div>

        <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08]">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
            <span>حالات السكون المكتشفة</span>
            <Clock className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-2xl font-bold text-white font-mono tabular-nums">
            {sleepEventsCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
            إجمالي أحداث السجل: {alwaysOn?.events.length ?? 0}
          </div>
        </div>
      </div>

      {/* Honest Preview URL Warning */}
      {status?.isDevPreviewEnv && (
        <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/25 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs sm:text-sm text-amber-100 space-y-1 leading-relaxed">
            <div className="font-bold text-amber-200">
              لماذا يتوقف الموقع والبتاع يختفي بعد ساعات من إغلاق المتصفح؟
            </div>
            <p className="text-amber-100/85">
              روابط المعاينة (<span className="font-mono" dir="ltr">ais-dev-*</span>) تعمل داخل حاوية سحابية مؤقتة تطفئها المنصة وتُصفّر قرصها عند الخمول؛ ولا يمكن لأي كود داخل المعاينة منع المنصة من إطفائها. الحل النهائي هو تنزيل حزمة البوت الجاهزة (المسار 1) أو ملفات السيرفر (المسار 2) وتشغيلها على استضافة خارجية دائمة مجانية.
            </p>
          </div>
        </div>
      )}

      {/* 3-Path Segmented Selector + Workspace */}
      <div className="rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08] overflow-hidden">
        <div className="p-2 border-b border-white/[0.08] grid grid-cols-1 md:grid-cols-3 gap-2 bg-white/[0.02]">
          <button
            type="button"
            onClick={() => setActivePath('standalone')}
            className={`px-4 py-3 rounded-xl text-xs sm:text-sm font-semibold text-right transition-colors cursor-pointer flex items-center justify-between gap-2 ${
              activePath === 'standalone'
                ? 'bg-gradient-to-l from-violet-600/30 to-blue-600/25 border border-violet-500/40 text-white'
                : 'text-slate-400 hover:text-white hover:bg-white/[0.04] border border-transparent'
            }`}
          >
            <span className="truncate">1. تشغيل البوت وحده 24/7 (الأسهل)</span>
            <Package className="w-4 h-4 shrink-0 text-blue-400" />
          </button>

          <button
            type="button"
            onClick={() => setActivePath('vps')}
            className={`px-4 py-3 rounded-xl text-xs sm:text-sm font-semibold text-right transition-colors cursor-pointer flex items-center justify-between gap-2 ${
              activePath === 'vps'
                ? 'bg-gradient-to-l from-violet-600/30 to-blue-600/25 border border-violet-500/40 text-white'
                : 'text-slate-400 hover:text-white hover:bg-white/[0.04] border border-transparent'
            }`}
          >
            <span className="truncate">2. تشغيل المنصة على VPS / سحابة</span>
            <Server className="w-4 h-4 shrink-0 text-emerald-400" />
          </button>

          <button
            type="button"
            onClick={() => setActivePath('keepalive')}
            className={`px-4 py-3 rounded-xl text-xs sm:text-sm font-semibold text-right transition-colors cursor-pointer flex items-center justify-between gap-2 ${
              activePath === 'keepalive'
                ? 'bg-gradient-to-l from-violet-600/30 to-blue-600/25 border border-violet-500/40 text-white'
                : 'text-slate-400 hover:text-white hover:bg-white/[0.04] border border-transparent'
            }`}
          >
            <span className="truncate">3. مراقب Keep-Alive (للمنشور فقط)</span>
            <Globe className="w-4 h-4 shrink-0 text-violet-400" />
          </button>
        </div>

        <div className="p-5 sm:p-6">
          {activePath === 'keepalive' && (
            <div className="space-y-6">
              <div className="space-y-2">
                <h2 className="text-base font-bold text-white">
                  مراقب نبضات Keep-Alive مجاني (كل 5 دقائق)
                </h2>
                <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                  عند استضافة DZ HOST على أي استضافة مجانية تدخل وضع السكون عند الخمول (أو استخدام رابط منشور متاح للعامة)، أضف رابط الفحص أدناه إلى خدمة مجانية مثل{' '}
                  <span className="text-slate-200 font-semibold">cron-job.org</span> أو{' '}
                  <span className="text-slate-200 font-semibold">UptimeRobot</span> ليتم إرسال نبضة كل 5 دقائق وإبقاء البوتات مستيقظة.
                </p>
              </div>

              {/* Health Endpoint Box */}
              <div className="p-4 rounded-xl bg-[#090910] border border-white/[0.08] space-y-3">
                <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                  <span>رابط فحص الحياة (Health Endpoint)</span>
                  <span className="font-mono" dir="ltr">
                    GET {status?.healthEndpointPath || '/api/health'}
                  </span>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <div
                    dir="ltr"
                    className="flex-1 px-3.5 py-2.5 rounded-xl bg-black/50 border border-white/[0.08] font-mono text-xs text-emerald-300 overflow-x-auto whitespace-nowrap"
                  >
                    {status?.recommendedHealthUrl || '/api/health'}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopy('healthUrl', status?.recommendedHealthUrl || '/api/health')
                      }
                      className="px-3.5 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      {copiedKey === 'healthUrl' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedKey === 'healthUrl' ? 'تم النسخ' : 'نسخ الرابط'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={pingTesting}
                      onClick={() => void handleSelfPingTest()}
                      className="px-3.5 py-2.5 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>{pingTesting ? 'جاري الفحص...' : 'اختبار النبضة الآن'}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* 3-Step Guide + GitHub Actions */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.08] space-y-3">
                  <div className="text-sm font-bold text-white">
                    الطريقة أ: via cron-job.org أو UptimeRobot (مجاني 100%)
                  </div>
                  <ol className="space-y-2 text-xs text-slate-300 list-decimal list-inside leading-relaxed">
                    <li>انسخ رابط فحص الحياة أعلاه بعد التأكد أن الرابط عام (وليس رابط المعاينة الخاص).</li>
                    <li>أنشئ حساباً مجانياً في cron-job.org أو UptimeRobot وأضف Monitor من نوع HTTP(s).</li>
                    <li>اضبط التكرار على كل 5 دقائق — سيظهر عداد «نبضات المراقب الخارجي» أعلاه فوراً.</li>
                  </ol>
                </div>

                <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.08] flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="text-sm font-bold text-white">
                      الطريقة ب: GitHub Actions Keep-Alive (بدون مواقع خارجية)
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      نزّل ملف سير العمل الجاهز وضعه في مستودعك على GitHub ضمن المسار{' '}
                      <span className="font-mono text-slate-200" dir="ltr">
                        .github/workflows/keep-alive.yml
                      </span>{' '}
                      ثم أضف السر <span className="font-mono text-slate-200" dir="ltr">DZHOST_HEALTH_URL</span> في إعدادات المستودع.
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={downloadingArtifact === 'keep-alive.yml'}
                    onClick={() => void handleDownloadArtifact('keep-alive.yml')}
                    className="self-start px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-white text-xs font-semibold flex items-center gap-2 cursor-pointer whitespace-nowrap disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5 text-violet-400" />
                    <span>
                      {downloadingArtifact === 'keep-alive.yml'
                        ? 'جاري التنزيل...'
                        : 'تنزيل keep-alive.yml'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {activePath === 'vps' && (
            <div className="space-y-6">
              <div className="space-y-2">
                <h2 className="text-base font-bold text-white">
                  تثبيت DZ HOST على VPS مجاني دائم (Ubuntu / Debian) بضغطة واحدة
                </h2>
                <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                  لأن استضافة المعاينة تُطفأ عند عدم الاستخدام، فإن تشغيل DZ HOST على سيرفر Ubuntu مجاني (مثل Oracle Cloud Always Free أو أي VPS مجاني بذاكرة 1GB+) يضمن بقاء لوحة التحكم وجميع بوتاتك شغالة 24 ساعة حتى بعد إغلاق جهازك تماماً.
                </p>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.08] space-y-1.5">
                  <div className="text-xs font-bold text-violet-300">الخطوة 1 · السيرفر المجاني</div>
                  <div className="text-xs text-slate-300 leading-relaxed">
                    أنشئ جهاز Ubuntu 22.04 أو 24.04 مجاني (Oracle Cloud Always Free أو Google Cloud e2-micro المجاني).
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.08] space-y-1.5">
                  <div className="text-xs font-bold text-violet-300">الخطوة 2 · رفع الملفات والسكربت</div>
                  <div className="text-xs text-slate-300 leading-relaxed">
                    نزّل سكربت <span className="font-mono" dir="ltr">install-vps.sh</span> وضعه داخل مجلد المشروع على السيرفر.
                  </div>
                </div>
                <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.08] space-y-1.5">
                  <div className="text-xs font-bold text-violet-300">الخطوة 3 · التشغيل الدائم PM2</div>
                  <div className="text-xs text-slate-300 leading-relaxed">
                    يقوم السكربت تلقائياً بتثبيت Node 22 وPython وPM2 وتوليد مفاتيح أمان عشوائية وتشغيل المنصة 24/7.
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-[#090910] border border-white/[0.08] space-y-3">
                <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                  <span className="flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5 text-emerald-400" />
                    <span>أمر التثبيت والتشغيل التلقائي على السيرفر</span>
                  </span>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <div
                    dir="ltr"
                    className="flex-1 px-3.5 py-2.5 rounded-xl bg-black/50 border border-white/[0.08] font-mono text-xs text-emerald-300 overflow-x-auto whitespace-nowrap"
                  >
                    {vpsRunCommand}
                  </div>

                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <button
                      type="button"
                      onClick={() => void handleCopy('vpsCmd', vpsRunCommand)}
                      className="px-3.5 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      {copiedKey === 'vpsCmd' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedKey === 'vpsCmd' ? 'تم النسخ' : 'نسخ الأمر'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={downloadingArtifact === 'install-vps.sh'}
                      onClick={() => void handleDownloadArtifact('install-vps.sh')}
                      className="px-4 py-2.5 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer whitespace-nowrap disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>
                        {downloadingArtifact === 'install-vps.sh'
                          ? 'جاري التنزيل...'
                          : 'تنزيل install-vps.sh'}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={downloadingArtifact === 'render.yaml'}
                      onClick={() => void handleDownloadArtifact('render.yaml')}
                      className="px-4 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-white text-xs font-semibold flex items-center gap-2 cursor-pointer whitespace-nowrap disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5 text-emerald-400" />
                      <span>
                        {downloadingArtifact === 'render.yaml'
                          ? 'جاري التنزيل...'
                          : 'تنزيل render.yaml'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activePath === 'standalone' && (
            <div className="space-y-6">
              <div className="space-y-2">
                <h2 className="text-base font-bold text-white">
                  تصدير حزمة تشغيل 24/7 مستقلة لبوت واحد
                </h2>
                <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                  نزّل أرشيف ZIP جاهز لبوت محدد يحتوي على ملفات البوت مرفقاً بها ملف{' '}
                  <span className="font-mono text-slate-200" dir="ltr">ecosystem.config.cjs</span>{' '}
                  للتشغيل المستمر بـ PM2 ودليل{' '}
                  <span className="font-mono text-slate-200" dir="ltr">START_24_7.txt</span>{' '}
                  لتشغيله على أي جهاز أو استضافة بوتات مستقلة بدون الحاجة لتشغيل المنصة الكاملة (مع استبعاد أي أسرار حساسة تلقائياً).
                </p>
              </div>

              {bots.length === 0 ? (
                <div className="p-8 rounded-xl bg-white/[0.02] border border-white/[0.08] text-center space-y-3">
                  <div className="text-sm font-bold text-white">لا توجد بوتات مضافة حالياً</div>
                  <p className="text-xs text-slate-400">
                    أضف بوتاً أولاً لتتمكن من تصدير حزمة التشغيل المستقلة الخاصة به.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenCreateBot}
                    className="px-5 py-2 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 text-white text-xs font-semibold cursor-pointer"
                  >
                    إضافة بوت جديد
                  </button>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-[#090910] border border-white/[0.08] space-y-4">
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
                    <div className="flex-1 space-y-1.5">
                      <label htmlFor="standalone-bot-select" className="block text-xs text-slate-400">
                        اختر البوت المراد تجهيزه للتشغيل 24/7
                      </label>
                      <select
                        id="standalone-bot-select"
                        value={selectedBotId ?? ''}
                        onChange={(e) => setSelectedBotId(Number(e.target.value))}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-[#11111C] border border-white/[0.1] text-sm text-white focus:outline-none focus:border-violet-500"
                      >
                        {bots.map((bot) => (
                          <option key={bot.id} value={bot.id}>
                            {bot.name} ({bot.language === 'python' ? 'Python' : 'Node.js'} · {bot.entrypoint})
                          </option>
                        ))}
                      </select>
                    </div>

                    <button
                      type="button"
                      disabled={!selectedBot || exportingStandalone}
                      onClick={() => void handleDownloadStandaloneBot()}
                      className="px-5 py-2.5 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      <Download className="w-4 h-4" />
                      <span>
                        {exportingStandalone
                          ? 'جاري تجهيز الأرشيف...'
                          : 'تنزيل حزمة البوت المستقلة 24/7 (ZIP)'}
                      </span>
                    </button>
                  </div>

                  {selectedBot && (
                    <div className="text-xs text-slate-400 flex items-center gap-2 flex-wrap">
                      <span>المحتويات المضافة تلقائياً:</span>
                      <span className="font-mono text-slate-200" dir="ltr">
                        Dockerfile
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-200" dir="ltr">
                        ecosystem.config.cjs
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-200" dir="ltr">
                        START_24_7.txt
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-200" dir="ltr">
                        .env.example
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Sleep / Boot / Recovery Timeline */}
      <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08] space-y-4">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.08]">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-violet-400" />
            <h2 className="text-sm sm:text-base font-bold text-white">
              سجل استقرار الخادم وحالات السكون
            </h2>
          </div>
          <span className="text-xs text-slate-400 tabular-nums">
            بدء الجلسة الحالية: {formatRelativeOrDate(alwaysOn?.serverBootedAt ?? null)}
          </span>
        </div>

        {loading && !alwaysOn ? (
          <div className="space-y-2.5">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-14 rounded-xl bg-white/[0.04] animate-pulse" />
            ))}
          </div>
        ) : !alwaysOn || alwaysOn.events.length === 0 ? (
          <div className="py-8 text-center text-xs sm:text-sm text-slate-400">
            لا توجد أحداث سكون أو إعادة تشغيل مسجلة بعد. سيظهر هنا أي توقف مؤقت أو استئناف تلقائي فور حدوثه.
          </div>
        ) : (
          <div className="space-y-2.5">
            {alwaysOn.events.map((ev) => {
              const meta = eventLabel(ev.eventType);
              return (
                <div
                  key={ev.id}
                  className="p-3.5 rounded-xl bg-white/[0.02] border border-white/[0.06] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <span className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${meta.dotClass}`} />
                    <div className="min-w-0 space-y-0.5">
                      <div className={`text-xs font-bold ${meta.accentClass}`}>{meta.title}</div>
                      <div className="text-xs text-slate-300 leading-relaxed">{ev.message}</div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 text-[11px] text-slate-400 shrink-0 tabular-nums sm:text-left">
                    {ev.downtimeSeconds > 0 && (
                      <>
                        <span className="text-amber-300">
                          المدة: {formatDurationAr(ev.downtimeSeconds)}
                        </span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    <span>استئناف {ev.resumedBots} بوت</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatRelativeOrDate(ev.createdAt)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
