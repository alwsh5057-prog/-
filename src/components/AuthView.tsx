import React, { useEffect, useState } from 'react';
import {
  Lock,
  Mail,
  User,
  ArrowLeft,
  ShieldCheck,
  Cpu,
  Terminal,
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { api, setAuthToken } from '../api';
import type { AuthUser } from '../types';

interface AuthViewProps {
  onAuthenticated: (user: AuthUser, token: string) => void;
}

const BRAND_EMBLEM = '/src/assets/images/dzhost_brand_emblem_1795208057371.jpg';

function DiscordLogoIcon({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [discordLoading, setDiscordLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discordStatus, setDiscordStatus] = useState<{
    configured: boolean;
    redirectUri: string;
  } | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  useEffect(() => {
    let active = true;
    void api
      .getDiscordStatus(window.location.origin)
      .then((res) => {
        if (active) {
          setDiscordStatus({ configured: res.configured, redirectUri: res.redirectUri });
        }
      })
      .catch(() => {
        // ignore silently
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const origin = event.origin;
      if (
        origin !== window.location.origin &&
        !origin.endsWith('.run.app') &&
        !origin.startsWith('http://localhost') &&
        !origin.startsWith('http://127.0.0.1')
      ) {
        return;
      }

      const data = event.data as
        | { type?: string; exchangeCode?: string; error?: string }
        | undefined;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'OAUTH_AUTH_ERROR') {
        setDiscordLoading(false);
        setError(
          data.error === 'cancelled'
            ? 'تم إلغاء تسجيل الدخول عبر Discord.'
            : 'تعذر إكمال تسجيل الدخول عبر Discord. تأكد من صحة الإعدادات وحاول مجدداً.'
        );
        return;
      }

      if (data.type === 'OAUTH_AUTH_SUCCESS') {
        setDiscordLoading(true);
        setError(null);
        const finishLogin = async () => {
          try {
            if (data.exchangeCode) {
              const res = await api.exchangeDiscordAuth(data.exchangeCode);
              setAuthToken(res.token);
              onAuthenticated(res.user, res.token);
              return;
            }
            const me = await api.me();
            const restoredToken = me.token ?? 'cookie-session';
            if (me.token) setAuthToken(me.token);
            onAuthenticated(me.user, restoredToken);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'تعذر إكمال جلسة Discord.');
          } finally {
            setDiscordLoading(false);
          }
        };
        void finishLogin();
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onAuthenticated]);

  const handleDiscordLogin = async () => {
    setError(null);
    if (discordStatus && !discordStatus.configured) {
      setError(
        'يرجى إضافة DISCORD_CLIENT_ID و DISCORD_CLIENT_SECRET في إعدادات الأسرار (Secrets) أولاً، وإضافة رابط العودة في Discord Developer Portal.'
      );
      return;
    }

    const popup = window.open('about:blank', 'discord_oauth_popup', 'width=560,height=720');
    if (!popup) {
      setError('يرجى السماح بالنوافذ المنبثقة (Popups) لهذا الموقع لتسجيل الدخول عبر Discord.');
      return;
    }

    setDiscordLoading(true);
    try {
      const { url } = await api.getDiscordAuthUrl(window.location.origin);
      popup.location.replace(url);

      const pollClosed = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(pollClosed);
          setDiscordLoading(false);
        }
      }, 600);
    } catch (err) {
      if (!popup.closed) popup.close();
      setError(err instanceof Error ? err.message : 'تعذر بدء تسجيل الدخول عبر Discord.');
      setDiscordLoading(false);
    }
  };

  const handleCopyRedirectUri = async () => {
    if (!discordStatus?.redirectUri) return;
    try {
      await navigator.clipboard.writeText(discordStatus.redirectUri);
      setCopiedUri(true);
      setTimeout(() => setCopiedUri(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res =
        mode === 'register'
          ? await api.register({ username, email, password })
          : await api.login({ email, password });
      setAuthToken(res.token);
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ غير متوقع');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#07070D] text-slate-100 flex flex-col justify-center relative overflow-hidden px-4 py-10">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top_right,rgba(124,58,237,0.16),transparent_48%),radial-gradient(ellipse_at_bottom_left,rgba(59,130,246,0.14),transparent_50%)]"
      />

      <div className="relative z-10 w-full max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Brand & Value Column */}
        <div className="lg:col-span-6 flex flex-col justify-between p-8 rounded-2xl bg-white/[0.03] backdrop-blur-xl border border-white/[0.08]">
          <div>
            <div className="flex items-center gap-3.5 mb-8">
              <div className="w-12 h-12 rounded-xl overflow-hidden border border-violet-500/30 bg-[#0D0D17] shrink-0">
                <img
                  src={BRAND_EMBLEM}
                  alt="DZ HOST"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-white">DZ HOST</h1>
                <p className="text-xs text-slate-400">منصة استضافة بوتات Discord</p>
              </div>
            </div>

            <h2 className="text-3xl sm:text-4xl font-bold text-white leading-tight mb-4 [text-wrap:balance]">
              شغّل بوتاتك على مدار الساعة بأمان وعزل كامل
            </h2>
            <p className="text-slate-300 text-base leading-relaxed mb-8">
              سجّل دخولك بحساب Discord مباشرة أو بالبريد، ارفع ملفات البوت أو ابنِ الأوامر بالذكاء الاصطناعي، وشغّل بوتات Python وJavaScript فوراً.
            </p>
          </div>

          <div className="space-y-4 border-t border-white/[0.08] pt-6">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-violet-500/10 text-violet-400 shrink-0">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">تشفير التوكنات وعزل البيئات</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  تُحفظ التوكنات بتشفير AES-256-GCM ولا تُعرض مطلقاً بعد الحفظ، مع عزل ملفات كل مستخدم.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-blue-500/10 text-blue-400 shrink-0">
                <Terminal className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">كونسول مباشر ومحرر أكواد متكامل</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  تتبّع سجلات التشغيل والأخطاء لحظياً وعدّل ملفات البوت وأعد تشغيله بضغطة واحدة.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-indigo-500/10 text-indigo-400 shrink-0">
                <Cpu className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">استقرار ومراقبة RAM وCPU</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  إعادة تشغيل تلقائية عند الأعطال مع قياس دقيق لاستهلاك الذاكرة والمعالج ومدة التشغيل.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Auth Column */}
        <div className="lg:col-span-6 flex flex-col justify-center p-8 rounded-2xl bg-[#0D0D17]/85 backdrop-blur-xl border border-white/[0.09]">
          <div className="mb-6">
            <h2 className="text-2xl font-bold text-white">تسجيل الدخول إلى DZ HOST</h2>
            <p className="text-sm text-slate-400 mt-1">
              ادخل مباشرة بحساب Discord الخاص بك لإدارة بوتاتك ومساحات عملك.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-5 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm leading-relaxed"
            >
              {error}
            </div>
          )}

          {/* Primary Discord OAuth2 Button */}
          <button
            type="button"
            disabled={discordLoading}
            onClick={() => void handleDiscordLogin()}
            className="w-full py-3.5 px-6 rounded-xl bg-[#5865F2] hover:bg-[#4752C4] disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-3 transition-colors cursor-pointer whitespace-nowrap"
          >
            <DiscordLogoIcon className="w-5 h-5 shrink-0" />
            <span>
              {discordLoading ? 'جاري التحقق عبر Discord...' : 'تسجيل الدخول بحساب Discord'}
            </span>
          </button>

          {discordStatus && !discordStatus.configured && (
            <div className="mt-4 p-4 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200 space-y-2.5">
              <div className="font-semibold text-amber-100">
                تفعيل تسجيل الدخول عبر Discord يتطلب خطوة واحدة:
              </div>
              <p className="text-amber-200/90 leading-relaxed">
                أضف <span className="font-mono" dir="ltr">DISCORD_CLIENT_ID</span> و{' '}
                <span className="font-mono" dir="ltr">DISCORD_CLIENT_SECRET</span> في إعدادات الأسرار (Secrets)، وسجّل رابط العودة التالي في{' '}
                <span className="font-mono" dir="ltr">Discord Developer Portal → OAuth2 → Redirects</span>:
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  dir="ltr"
                  value={discordStatus.redirectUri}
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#07070D]/80 border border-white/[0.1] font-mono text-[11px] text-slate-200 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleCopyRedirectUri()}
                  className="px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-white text-[11px] font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  {copiedUri ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedUri ? 'تم النسخ' : 'نسخ'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Divider + Toggleable Email Fallback */}
          <div className="my-6 flex items-center gap-3">
            <div className="h-px flex-1 bg-white/[0.08]" />
            <button
              type="button"
              onClick={() => setShowEmailForm((prev) => !prev)}
              className="text-xs text-slate-400 hover:text-slate-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
            >
              <span>أو الدخول بالبريد الإلكتروني</span>
              {showEmailForm ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            <div className="h-px flex-1 bg-white/[0.08]" />
          </div>

          {showEmailForm && (
            <div className="space-y-4">
              <div className="flex items-center gap-1 p-1 rounded-xl bg-white/[0.04] border border-white/[0.06]">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                  }}
                  className={`flex-1 py-2 px-4 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    mode === 'login'
                      ? 'bg-gradient-to-l from-violet-600 to-blue-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  تسجيل الدخول
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    setError(null);
                  }}
                  className={`flex-1 py-2 px-4 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    mode === 'register'
                      ? 'bg-gradient-to-l from-violet-600 to-blue-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  إنشاء حساب جديد
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-3.5">
                {mode === 'register' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      اسم المستخدم
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        required
                        minLength={2}
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="مثال: أحمد المطور"
                        className="w-full pr-10 pl-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.1] text-white placeholder:text-slate-500 focus:outline-none focus:border-violet-500 transition-colors text-sm"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    البريد الإلكتروني
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="email"
                      required
                      dir="ltr"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@example.com"
                      className="w-full pr-10 pl-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.1] text-white placeholder:text-slate-500 focus:outline-none focus:border-violet-500 transition-colors text-sm text-right"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    كلمة المرور
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="password"
                      required
                      minLength={6}
                      dir="ltr"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full pr-10 pl-4 py-2.5 rounded-xl bg-white/[0.04] border border-white/[0.1] text-white placeholder:text-slate-500 focus:outline-none focus:border-violet-500 transition-colors text-sm text-right"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-5 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 disabled:opacity-50 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer"
                >
                  <span>
                    {loading
                      ? 'جاري المعالجة...'
                      : mode === 'login'
                        ? 'دخول بالبريد الإلكتروني'
                        : 'إنشاء الحساب والبدء'}
                  </span>
                  <ArrowLeft className="w-4 h-4" />
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
