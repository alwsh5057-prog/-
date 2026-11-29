import React, { useEffect, useRef, useState } from 'react';
import {
  Wand2,
  Send,
  FilePlus2,
  FileEdit,
  RotateCw,
  AlertTriangle,
  Loader2,
  Bot as BotIcon,
  User,
  Undo2,
  Paperclip,
  FileText,
  X,
  ImagePlus,
  CheckCircle2,
  Lock,
  Trash2,
  Plus,
  Brain,
  MessageSquare,
} from 'lucide-react';
import { api } from '../api';
import type {
  AiAppliedFile,
  AiAttachmentPreview,
  AiCapacitySnapshot,
  AiChatMessage,
  AiGenerateResult,
  AiJobStatusResponse,
  AiMemoryKind,
  AiRuntimeVerification,
  AiThinkingMode,
  BotAiMemoryItem,
  BotItem,
  BotLanguage,
  WorkspaceFileEntry,
} from '../types';

interface AiFileAssistantProps {
  botId: number | null;
  botName?: string;
  language?: BotLanguage;
  activeFilePath: string | null;
  onFilesApplied: (result: AiGenerateResult, updatedFiles: WorkspaceFileEntry[]) => void;
  onBotUpdated?: (bot: BotItem) => void;
  onOpenFile?: (filePath: string) => void;
  onRestartBot?: () => void;
  restartBusy?: boolean;
  compact?: boolean;
}

interface ChatBubble {
  id: number;
  role: 'user' | 'model';
  text: string;
  attachments?: AiAttachmentPreview[];
  appliedFiles?: AiAppliedFile[];
  snapshotId?: number | null;
  runtimeVerification?: AiRuntimeVerification | null;
  undone?: boolean;
  createdAt?: string;
}

interface PendingAttachment {
  id: string;
  file: File;
  preview: AiAttachmentPreview;
}

const MAX_AI_FILES = 6;
const MAX_AI_FILE_BYTES = 8 * 1024 * 1024;
const ACCEPTED_AI_EXTENSIONS =
  'image/png,image/jpeg,image/webp,image/gif,.pdf,.zip,.js,.mjs,.cjs,.ts,.tsx,.jsx,.py,.json,.txt,.md,.log,.yml,.yaml,.toml,.ini,.cfg,.csv,.html,.css,.sql,.sh,.xml,.svg';

function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isImageAttachment(file: File): boolean {
  const mime = file.type.toLowerCase();
  if (['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'].includes(mime)) {
    return true;
  }
  return /\.(png|jpe?g|webp|gif)$/i.test(file.name);
}

function memoryKindLabel(kind: AiMemoryKind): string {
  switch (kind) {
    case 'slash':
      return 'أمر سلاش';
    case 'prefix':
      return 'أمر نصي';
    case 'event':
      return 'حدث تفاعلي';
    case 'feature':
      return 'ميزة';
    case 'rule':
      return 'قاعدة دائمة';
    default:
      return 'عنصر محمي';
  }
}

const QUICK_PROMPTS_JS = [
  'أضف أمر سلاش /userinfo يعرض معلومات العضو داخل Embed مع كولداون',
  'أضف نظام ترحيب تلقائي للأعضاء الجدد في قناة الترحيب',
  'أنشئ ملف commands/clear.js لحذف الرسائل للمشرفين واربطه بالبوت',
];

const QUICK_PROMPTS_PY = [
  'أضف أمر سلاش /userinfo لعرض بيانات العضو وتاريخ انضمامه',
  'أضف حدث ترحيب تلقائي للأعضاء الجدد عند دخولهم السيرفر',
  'أنشئ ملف cogs/moderation.py بأوامر kick و clear واربطه بالملف الرئيسي',
];

const IMAGE_QUICK_ACTIONS = [
  {
    label: 'تحويل التصميم إلى كود',
    prompt:
      'حوّل التصميم أو الواجهة الظاهرة في الصورة إلى كود Discord متكامل (Embed وأزرار وقوائم تفاعلية مطابقة) مع الحفاظ على الأوامر القديمة.',
  },
  {
    label: 'بناء بطاقة ترحيب / صورة',
    prompt:
      'صمّم بطاقة/صورة مطابقة للشكل في الصورة باستخدام Canvas أو Pillow واربطها بأمر أو حدث ترحيب مناسب في البوت دون حذف الأوامر القديمة.',
  },
  {
    label: 'إصلاح الخطأ في الصورة',
    prompt:
      'اقرأ الخطأ الظاهر في الصورة وأصلح سببه في ملفات البوت مع الحفاظ على الأوامر القديمة.',
  },
  {
    label: 'شرح الصورة فقط',
    prompt: 'اشرح لي ما يوجد في هذه الصورة بالتفصيل دون تعديل أو حفظ أي ملف.',
  },
];

export function AiFileAssistant({
  botId,
  botName,
  language = 'javascript',
  activeFilePath,
  onFilesApplied,
  onBotUpdated,
  onOpenFile,
  onRestartBot,
  restartBusy = false,
  compact = true,
}: AiFileAssistantProps) {
  const [activePanelTab, setActivePanelTab] = useState<'chat' | 'memory'>('chat');
  const [thinkingMode, setThinkingMode] = useState<AiThinkingMode>('deep');

  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [queueStatus, setQueueStatus] = useState<AiJobStatusResponse | null>(null);
  const [aiCapacity, setAiCapacity] = useState<AiCapacitySnapshot | null>(null);
  const [loadingMemory, setLoadingMemory] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatBubble[]>([]);
  const [memories, setMemories] = useState<BotAiMemoryItem[]>([]);
  const [undoBusyId, setUndoBusyId] = useState<number | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [dragActive, setDragActive] = useState(false);

  const [newRuleTitle, setNewRuleTitle] = useState('');
  const [newRuleDetails, setNewRuleDetails] = useState('');
  const [addingRule, setAddingRule] = useState(false);
  const [confirmDeleteMemoryId, setConfirmDeleteMemoryId] = useState<number | null>(null);
  const [deletingMemoryId, setDeletingMemoryId] = useState<number | null>(null);
  const [confirmClearChat, setConfirmClearChat] = useState(false);
  const [clearingChat, setClearingChat] = useState(false);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const objectUrlsRef = useRef<Set<string>>(new Set());

  const revokeAllObjectUrls = () => {
    objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    objectUrlsRef.current.clear();
  };

  useEffect(() => {
    let active = true;
    void api
      .getAiCapacity()
      .then((cap) => {
        if (active) setAiCapacity(cap);
      })
      .catch(() => {
        // ignore telemetry errors
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  // Load lifetime saved chat messages and protected command registry when bot changes
  useEffect(() => {
    revokeAllObjectUrls();
    setPendingAttachments([]);
    setConfirmDeleteMemoryId(null);
    setConfirmClearChat(false);
    setError(null);

    if (!botId) {
      setMessages([]);
      setMemories([]);
      setActivePanelTab('chat');
      return;
    }

    let cancelled = false;
    setLoadingMemory(true);
    void api
      .getBotAiMemory(botId)
      .then((res) => {
        if (cancelled) return;
        setMemories(res.memories);
        setMessages(
          res.messages.map((m) => ({
            id: m.id,
            role: m.role,
            text: m.text,
            attachments: m.attachments,
            appliedFiles: m.appliedFiles,
            snapshotId: m.snapshotId,
            runtimeVerification: m.runtimeVerification,
            createdAt: m.createdAt,
          }))
        );
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'تعذر تحميل ذاكرة البوت الدائمة.');
      })
      .finally(() => {
        if (!cancelled) setLoadingMemory(false);
      });

    return () => {
      cancelled = true;
    };
  }, [botId]);

  useEffect(() => {
    if (activePanelTab === 'chat') {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, sending, activePanelTab]);

  const addPendingFiles = (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    setError(null);
    setPendingAttachments((prev) => {
      const next = [...prev];
      for (const file of incoming) {
        if (next.length >= MAX_AI_FILES) {
          setError(`الحد الأقصى هو ${MAX_AI_FILES} مرفقات في الرسالة الواحدة.`);
          break;
        }
        if (file.size === 0) {
          setError(`الملف "${file.name}" فارغ.`);
          continue;
        }
        if (file.size > MAX_AI_FILE_BYTES) {
          setError(`حجم "${file.name}" يتجاوز 8 ميجابايت.`);
          continue;
        }
        const isImg = isImageAttachment(file);
        let previewUrl: string | undefined;
        if (isImg) {
          previewUrl = URL.createObjectURL(file);
          objectUrlsRef.current.add(previewUrl);
        }
        next.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          preview: {
            name: file.name || (isImg ? 'pasted-image.png' : 'file'),
            mimeType: file.type || 'application/octet-stream',
            size: file.size,
            kind: isImg ? 'image' : 'file',
            previewUrl,
          },
        });
      }
      return next;
    });
  };

  const removePendingAttachment = (id: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.preview.previewUrl) {
        URL.revokeObjectURL(target.preview.previewUrl);
        objectUrlsRef.current.delete(target.preview.previewUrl);
      }
      return prev.filter((item) => item.id !== id);
    });
  };

  const quickPrompts = language === 'python' ? QUICK_PROMPTS_PY : QUICK_PROMPTS_JS;

  const handleUndo = async (bubbleId: number, snapshotId: number) => {
    if (!botId || undoBusyId !== null) return;
    setUndoBusyId(bubbleId);
    setError(null);
    try {
      const res = await api.undoAiSnapshot(botId, snapshotId);
      setMessages((prev) =>
        prev.map((m) => (m.id === bubbleId ? { ...m, undone: true } : m))
      );
      onFilesApplied(
        {
          summary: `تم التراجع واستعادة النسخة السابقة (${res.restoredCount} ملفات)`,
          appliedFiles: [],
          files: res.files,
        },
        res.files
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر التراجع عن التعديل.');
    } finally {
      setUndoBusyId(null);
    }
  };

  const handleClearChat = async () => {
    if (!botId || clearingChat) return;
    setClearingChat(true);
    setError(null);
    try {
      await api.clearBotAiMessages(botId);
      revokeAllObjectUrls();
      setPendingAttachments([]);
      setMessages([]);
      setConfirmClearChat(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر مسح سجل المحادثة.');
    } finally {
      setClearingChat(false);
    }
  };

  const handleAddMemoryRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!botId || addingRule) return;
    const title = newRuleTitle.trim();
    const details = newRuleDetails.trim();
    if (title.length < 2) {
      setError('يرجى كتابة عنوان واضح للقاعدة أو الميزة (حرفان على الأقل).');
      return;
    }

    setAddingRule(true);
    setError(null);
    try {
      const res = await api.addBotAiMemory(botId, {
        title,
        details: details || 'قاعدة دائمة مثبتة بواسطة مالك البوت',
        kind: 'rule',
      });
      setMemories(res.memories);
      setNewRuleTitle('');
      setNewRuleDetails('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ القاعدة في الذاكرة الدائمة.');
    } finally {
      setAddingRule(false);
    }
  };

  const handleDeleteMemory = async (memoryId: number) => {
    if (!botId || deletingMemoryId !== null) return;
    setDeletingMemoryId(memoryId);
    setError(null);
    try {
      const res = await api.deleteBotAiMemory(botId, memoryId);
      setMemories(res.memories);
      setConfirmDeleteMemoryId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف العنصر من الذاكرة.');
    } finally {
      setDeletingMemoryId(null);
    }
  };

  const hasPendingImage = pendingAttachments.some((item) => item.preview.kind === 'image');

  const sendMessage = async (overrideText?: string, includePendingFiles = false) => {
    const rawText = (overrideText ?? input).trim();
    const filesToSend = !overrideText || includePendingFiles ? pendingAttachments : [];
    if ((!rawText && filesToSend.length === 0) || sending) return;

    const sendingImage = filesToSend.some((item) => item.preview.kind === 'image');
    const clean =
      rawText ||
      (sendingImage
        ? 'حوّل الصورة المرفقة تلقائياً إلى كود متكامل أو أصلح الخطأ الظاهر فيها'
        : 'افحص المرفقات التالية وساعدني بناءً عليها.');

    const optimisticUserId = Date.now();
    const userMsg: ChatBubble = {
      id: optimisticUserId,
      role: 'user',
      text: clean,
      attachments: filesToSend.length > 0 ? filesToSend.map((item) => item.preview) : undefined,
    };

    const nextHistory = [...messages, userMsg];
    setActivePanelTab('chat');
    setMessages(nextHistory);
    if (!overrideText || includePendingFiles) {
      setInput('');
      setPendingAttachments([]);
    }
    setError(null);
    setQueueStatus(null);
    setSending(true);

    try {
      const apiMessages: AiChatMessage[] = nextHistory.map((m) => ({
        role: m.role,
        text: m.text,
      }));

      const res = await api.aiChat({
        botId,
        messages: apiMessages,
        activeFilePath: activeFilePath ?? undefined,
        attachments: filesToSend.map((item) => item.file),
        thinkingMode,
        onQueueUpdate: (job) => {
          setQueueStatus(job);
          setAiCapacity(job.capacity);
        },
      });

      const modelMsg: ChatBubble = {
        id: res.modelMessageId ?? Date.now() + 1,
        role: 'model',
        text: res.reply,
        appliedFiles: res.appliedFiles,
        snapshotId: res.snapshotId ?? null,
        runtimeVerification: res.runtimeVerification ?? null,
      };

      setMessages((prev) => [
        ...prev.map((m) =>
          m.id === optimisticUserId && res.userMessageId ? { ...m, id: res.userMessageId } : m
        ),
        modelMsg,
      ]);

      if (Array.isArray(res.memories)) {
        setMemories(res.memories);
      }

      if (res.bot) {
        onBotUpdated?.(res.bot);
      }

      if (res.appliedFiles.length > 0 && res.files) {
        onFilesApplied(
          {
            summary: res.reply,
            appliedFiles: res.appliedFiles,
            snapshotId: res.snapshotId ?? null,
            files: res.files,
            runtimeVerification: res.runtimeVerification ?? null,
            bot: res.bot ?? null,
          },
          res.files
        );
      }
      void api.getAiCapacity().then(setAiCapacity).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر التواصل مع المساعد الذكي.');
    } finally {
      setSending(false);
      setQueueStatus(null);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendMessage();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendMessage();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) pastedFiles.push(file);
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      addPendingFiles(pastedFiles);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!dragActive) setDragActive(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      addPendingFiles(e.dataTransfer.files);
    }
  };

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`relative rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border flex flex-col overflow-hidden h-full transition-colors ${
        dragActive ? 'border-violet-400/80 ring-2 ring-violet-500/30' : 'border-white/[0.08]'
      }`}
    >
      {dragActive && (
        <div className="absolute inset-0 z-20 bg-[#0A0A14]/85 backdrop-blur-sm flex flex-col items-center justify-center gap-2 pointer-events-none">
          <div className="w-12 h-12 rounded-2xl bg-violet-500/20 border border-violet-400/40 flex items-center justify-center text-violet-300">
            <ImagePlus className="w-6 h-6" />
          </div>
          <p className="text-sm font-bold text-white">أفلت الصور أو الملفات هنا لإرفاقها</p>
          <p className="text-xs text-slate-400">يدعم الصور، PDF، ZIP، وملفات الأكواد حتى 8 ميجابايت</p>
        </div>
      )}

      {/* Panel Header */}
      <div className="px-4 py-3 border-b border-white/[0.08] bg-[#141422]/90 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-1.5 rounded-lg bg-gradient-to-l from-violet-600/30 to-blue-600/30 border border-violet-500/30 text-violet-200 shrink-0">
            <Wand2 className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-white truncate">
              {botName ? `محادثة AI · ${botName}` : 'مساعد DZ HOST الذكي'}
            </h3>
            <p className="text-[11px] text-slate-400 truncate">
              {botId
                ? 'ذاكرة دائمة مدى الحياة · يقفل الأوامر القديمة ويمنع حذفها إلا بأمرك'
                : 'اختر بوتاً لتفعيل الذاكرة الأبدية وقفل حماية الأوامر'}
              {aiCapacity && (
                <span className="font-mono tabular-nums text-slate-500">
                  {' '}
                  · المعالجة المتوازية {aiCapacity.activeWorkers}/{aiCapacity.maxConcurrent}
                  {aiCapacity.queuedJobs > 0 ? ` · طابور ${aiCapacity.queuedJobs}` : ''}
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          {botId && (
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[#090910] border border-white/[0.08]">
              <button
                type="button"
                onClick={() => setActivePanelTab('chat')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activePanelTab === 'chat'
                    ? 'bg-white/[0.12] text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>المحادثة</span>
              </button>
              <button
                type="button"
                onClick={() => setActivePanelTab('memory')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activePanelTab === 'memory'
                    ? 'bg-white/[0.12] text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Lock className="w-3.5 h-3.5 text-emerald-400" />
                <span>الذاكرة المحمية</span>
                <span className="font-mono tabular-nums text-slate-300" aria-hidden="true">
                  · {memories.length}
                </span>
              </button>
            </div>
          )}

          {activePanelTab === 'chat' && messages.length > 0 && (
            botId ? (
              confirmClearChat ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={clearingChat}
                    onClick={() => void handleClearChat()}
                    className="text-[11px] px-2.5 py-1 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-200 hover:bg-rose-500/30 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    {clearingChat ? 'جاري المسح...' : 'تأكيد مسح الدردشة'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearChat(false)}
                    className="text-[11px] px-2 py-1 rounded-lg text-slate-400 hover:text-white cursor-pointer whitespace-nowrap shrink-0"
                  >
                    إلغاء
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearChat(true)}
                  className="text-[11px] text-slate-400 hover:text-white px-2.5 py-1 rounded-lg hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
                >
                  مسح الدردشة
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={() => {
                  revokeAllObjectUrls();
                  setPendingAttachments([]);
                  setMessages([]);
                  setError(null);
                }}
                className="text-[11px] text-slate-400 hover:text-white px-2.5 py-1 rounded-lg hover:bg-white/[0.06] cursor-pointer whitespace-nowrap shrink-0"
              >
                محادثة جديدة
              </button>
            )
          )}
        </div>
      </div>

      {/* Main Content Area: Chat OR Lifetime Memory Inspector */}
      {activePanelTab === 'memory' && botId ? (
        <div
          className={`flex-1 p-4 overflow-y-auto space-y-4 ${
            compact ? 'min-h-[290px] max-h-[390px]' : 'min-h-[380px] max-h-[540px]'
          }`}
        >
          <div className="pb-3 border-b border-white/[0.08] space-y-1">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-emerald-400" />
                <span>سجل الأوامر والقواعد المحمية مدى الحياة</span>
              </h4>
              <span className="text-[11px] font-mono tabular-nums text-slate-400">
                {memories.length} عنصر محفوظ
              </span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              كل أمر أو حدث يبنيه المساعد يُقفل هنا تلقائياً ولن يُحذف في أي تعديل مستقبلي إلا عندما تحذفه أنت يدوياً.
            </p>
          </div>

          <form onSubmit={handleAddMemoryRule} className="pb-3 border-b border-white/[0.08] space-y-2">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={newRuleTitle}
                onChange={(e) => setNewRuleTitle(e.target.value)}
                placeholder="أضف قاعدة دائمة ليتذكرها البوت دائماً (مثال: الردود بالعربية فقط)..."
                className="flex-1 px-3 py-2 rounded-xl bg-[#07070D] border border-white/[0.1] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-violet-500"
              />
              <button
                type="submit"
                disabled={addingRule || newRuleTitle.trim().length < 2}
                className="px-3.5 py-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.1] text-xs font-medium text-white flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-400" />
                <span>{addingRule ? 'جاري الحفظ...' : 'حفظ بالذاكرة'}</span>
              </button>
            </div>
            {newRuleTitle.trim().length > 0 && (
              <input
                type="text"
                value={newRuleDetails}
                onChange={(e) => setNewRuleDetails(e.target.value)}
                placeholder="تفاصيل إضافية اختيارية للقاعدة..."
                className="w-full px-3 py-1.5 rounded-lg bg-[#07070D] border border-white/[0.08] text-[11px] text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-violet-500"
              />
            )}
          </form>

          {loadingMemory ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-violet-400" />
              <span>جاري مزامنة الذاكرة المحمية...</span>
            </div>
          ) : memories.length === 0 ? (
            <div className="py-8 text-center space-y-2">
              <p className="text-xs font-semibold text-slate-300">
                لا توجد أوامر أو قواعد مسجلة بعد لهذا البوت.
              </p>
              <p className="text-[11px] text-slate-500 max-w-sm mx-auto leading-relaxed">
                بمجرد أن تطلب من المساعد إنشاء أي أمر أو حدث، سيتم تثبيته وحمايته هنا تلقائياً مدى الحياة.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-white/[0.07]">
              {memories.map((item, idx) => (
                <div
                  key={item.id}
                  className="py-2.5 flex items-start justify-between gap-3 hover:bg-white/[0.02] transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="font-mono tabular-nums text-slate-500">
                        {String(idx + 1).padStart(2, '0')}.
                      </span>
                      <span
                        dir={item.kind === 'rule' || item.kind === 'feature' ? 'rtl' : 'ltr'}
                        className={`font-semibold text-white ${
                          item.kind === 'rule' || item.kind === 'feature' ? '' : 'font-mono'
                        }`}
                      >
                        {item.title}
                      </span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="text-[11px] text-emerald-400 font-medium">
                        {memoryKindLabel(item.kind)}
                      </span>
                      {item.filePath && (
                        <>
                          <span className="text-slate-600" aria-hidden="true">·</span>
                          <span className="font-mono text-[11px] text-slate-400" dir="ltr">
                            {item.filePath}
                          </span>
                        </>
                      )}
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-500">
                        {item.createdAt.slice(0, 10)}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">{item.details}</p>
                  </div>

                  <div className="shrink-0">
                    {confirmDeleteMemoryId === item.id ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={deletingMemoryId === item.id}
                          onClick={() => void handleDeleteMemory(item.id)}
                          className="px-2 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-[11px] text-rose-200 cursor-pointer whitespace-nowrap disabled:opacity-50"
                        >
                          {deletingMemoryId === item.id ? 'حذف...' : 'تأكيد'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteMemoryId(null)}
                          className="px-2 py-1 rounded-lg text-[11px] text-slate-400 hover:text-white cursor-pointer"
                        >
                          إلغاء
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteMemoryId(item.id)}
                        aria-label={`حذف ${item.title} من الذاكرة`}
                        title="حذف يدوي من الذاكرة المحمية"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div
          className={`flex-1 p-4 overflow-y-auto space-y-3.5 ${
            compact ? 'min-h-[290px] max-h-[360px]' : 'min-h-[380px] max-h-[520px]'
          }`}
        >
          {loadingMemory ? (
            <div className="h-full flex items-center justify-center gap-2 text-xs text-slate-400 py-12">
              <Loader2 className="w-4 h-4 animate-spin text-violet-400" />
              <span>جاري استرجاع المحادثة والذاكرة الدائمة...</span>
            </div>
          ) : messages.length === 0 ? (
            <div className="h-full flex flex-col justify-between py-2 space-y-4">
              <div className="text-center space-y-2 pt-3">
                <div className="w-11 h-11 rounded-2xl bg-violet-500/15 border border-violet-500/25 flex items-center justify-center mx-auto text-violet-300">
                  <BotIcon className="w-5 h-5" />
                </div>
                <p className="text-xs sm:text-sm text-slate-200 font-semibold">
                  ذاكرة أبدية لبوتك: كل أمر تبنيه يُحفظ ويُقفل ضد النسيان أو الحذف التلقائي
                </p>
                <p className="text-[11px] text-slate-400 max-w-sm mx-auto leading-relaxed">
                  اطلب ميزات جديدة على مدار الأيام أو ألصق صورة بـ Ctrl+V، ولن يختفي أي أمر قديم إلا إذا حذفته بنفسك.
                </p>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] text-slate-400 block">جرّب أحد هذه الطلبات:</span>
                <div className="flex flex-wrap gap-1.5">
                  {quickPrompts.map((idea) => (
                    <button
                      key={idea}
                      type="button"
                      disabled={sending}
                      onClick={() => void sendMessage(idea)}
                      className="text-right text-[11px] px-2.5 py-1.5 rounded-lg bg-white/[0.04] hover:bg-violet-500/15 border border-white/[0.08] hover:border-violet-500/35 text-slate-300 hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {idea}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            messages.map((msg, index) => (
              <div key={msg.id} className="flex items-start gap-2.5">
                <div
                  className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                    msg.role === 'user'
                      ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                      : 'bg-violet-500/20 text-violet-300 border border-violet-500/30'
                  }`}
                >
                  {msg.role === 'user' ? (
                    <User className="w-3.5 h-3.5" />
                  ) : (
                    <BotIcon className="w-3.5 h-3.5" />
                  )}
                </div>

                <div
                  className={`flex-1 min-w-0 rounded-xl p-3 text-xs leading-relaxed space-y-2.5 ${
                    msg.role === 'user'
                      ? 'bg-blue-500/10 border border-blue-500/20 text-slate-100'
                      : 'bg-[#090912] border border-white/[0.08] text-slate-200'
                  }`}
                >
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {msg.attachments.map((att, attIdx) =>
                        att.kind === 'image' && att.previewUrl ? (
                          <div
                            key={`${att.name}-${attIdx}`}
                            className="rounded-lg overflow-hidden border border-white/[0.12] bg-[#07070D] max-w-[180px]"
                          >
                            <img
                              src={att.previewUrl}
                              alt={att.name}
                              className="max-h-32 w-auto object-contain block"
                            />
                            <div
                              className="px-2 py-1 text-[10px] text-slate-300 truncate border-t border-white/[0.08]"
                              dir="ltr"
                            >
                              {att.name}
                            </div>
                          </div>
                        ) : (
                          <div
                            key={`${att.name}-${attIdx}`}
                            className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white/[0.06] border border-white/[0.1]"
                          >
                            <FileText className="w-3.5 h-3.5 text-blue-300 shrink-0" />
                            <span
                              className="font-mono text-[11px] text-slate-200 truncate max-w-[160px]"
                              dir="ltr"
                            >
                              {att.name}
                            </span>
                            <span className="text-[10px] text-slate-400 shrink-0 tabular-nums">
                              {formatAttachmentSize(att.size)}
                            </span>
                          </div>
                        )
                      )}
                    </div>
                  )}

                  <div className="whitespace-pre-wrap break-words">{msg.text}</div>

                  {msg.appliedFiles && msg.appliedFiles.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                      <div className="text-[11px] font-semibold text-emerald-400">
                        تم حفظ الملفات تلقائياً في البوت:
                      </div>
                      {msg.appliedFiles.map((file) => (
                        <button
                          key={file.path}
                          type="button"
                          onClick={() => onOpenFile?.(file.path)}
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-white/[0.03] hover:bg-violet-500/15 border border-white/[0.06] hover:border-violet-500/30 text-right transition-colors cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {file.action === 'created' ? (
                              <FilePlus2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            ) : (
                              <FileEdit className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <div className="font-mono text-[11px] text-white truncate" dir="ltr">
                                {file.path}
                              </div>
                              <div className="text-[11px] text-slate-400 truncate">
                                {file.description}
                              </div>
                            </div>
                          </div>
                          <span
                            className={`text-[10px] font-semibold shrink-0 ${
                              file.action === 'created' ? 'text-emerald-400' : 'text-blue-400'
                            }`}
                          >
                            {file.action === 'created' ? 'ملف جديد' : 'تم تعديله'}
                          </span>
                        </button>
                      ))}

                      {msg.runtimeVerification && (
                        <div
                          className={`mt-2 p-2.5 rounded-lg border text-[11px] space-y-1.5 ${
                            msg.runtimeVerification.verifiedRunning
                              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                              : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 font-semibold">
                            {msg.runtimeVerification.verifiedRunning ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                <span>تم تثبيت الحزم وتشغيل البوت بنجاح (يعمل الآن)</span>
                              </>
                            ) : (
                              <>
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                                <span>تم حفظ الملفات، تعذر تثبيت/استقرار التشغيل</span>
                              </>
                            )}
                          </div>
                          {msg.runtimeVerification.diagnostic && (
                            <div className="text-slate-200 leading-relaxed">
                              {msg.runtimeVerification.diagnostic}
                            </div>
                          )}
                          {!msg.runtimeVerification.verifiedRunning &&
                            msg.runtimeVerification.recentLogs.length > 0 && (
                              <div
                                dir="ltr"
                                className="p-2 rounded bg-[#07070D]/80 border border-white/[0.06] font-mono text-[10px] text-slate-300 max-h-24 overflow-y-auto whitespace-pre-wrap"
                              >
                                {msg.runtimeVerification.recentLogs.slice(-3).join('\n')}
                              </div>
                            )}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2 pt-1.5">
                        {onRestartBot && index === messages.length - 1 && (
                          <button
                            type="button"
                            disabled={restartBusy}
                            onClick={onRestartBot}
                            className="flex-1 min-w-[160px] py-2 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-xs font-medium text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <RotateCw className="w-3.5 h-3.5 text-violet-400" />
                            <span>إعادة تشغيل البوت لتفعيل التغييرات</span>
                          </button>
                        )}

                        {msg.snapshotId && botId && (
                          msg.undone ? (
                            <span className="text-[11px] text-amber-300 px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/25">
                              تمت استعادة النسخة السابقة
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={undoBusyId === msg.id}
                              onClick={() => void handleUndo(msg.id, msg.snapshotId!)}
                              className="py-2 px-3 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-xs font-medium text-amber-200 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                            >
                              <Undo2 className="w-3.5 h-3.5" />
                              <span>{undoBusyId === msg.id ? 'جاري الاستعادة...' : 'تراجع عن التعديل'}</span>
                            </button>
                          )
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ))
          )}

          {sending && (
            <div className="flex items-center gap-2 text-xs text-violet-300 px-2">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span className="tabular-nums">
                {queueStatus?.status === 'queued'
                  ? `في طابور الانتظار العادل (الترتيب #${Math.max(1, queueStatus.position)}) — المعالجة المتوازية ${queueStatus.capacity.activeWorkers}/${queueStatus.capacity.maxConcurrent}...`
                  : thinkingMode === 'deep'
                    ? 'جاري التفكير العميق وفحص الأوامر المحمية...'
                    : 'جاري التنفيذ السريع...'}
              </span>
            </div>
          )}
          <div ref={scrollEndRef} />
        </div>
      )}

      {/* Error + Input Composer */}
      <form onSubmit={handleSubmit} className="p-3 border-t border-white/[0.08] bg-[#0B0B14]/90 space-y-2 shrink-0">
        {error && (
          <div
            role="alert"
            className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1.5 text-slate-400 min-w-0 truncate">
            <Brain className="w-3.5 h-3.5 text-violet-400 shrink-0" />
            <span className="truncate">
              {thinkingMode === 'deep' ? 'تفكير أقصى عميق (أعلى دقة)' : 'وضع سريع'}
            </span>
          </div>

          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#07070D] border border-white/[0.08] shrink-0">
            <button
              type="button"
              onClick={() => setThinkingMode('deep')}
              className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                thinkingMode === 'deep'
                  ? 'bg-violet-600/30 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              تفكير أقصى
            </button>
            <button
              type="button"
              onClick={() => setThinkingMode('fast')}
              className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                thinkingMode === 'fast'
                  ? 'bg-white/[0.12] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              سريع
            </button>
          </div>
        </div>

        {pendingAttachments.length > 0 && (
          <div className="space-y-2 pb-1">
            <div className="flex flex-wrap gap-2">
              {pendingAttachments.map((item) => (
                <div
                  key={item.id}
                  className="relative group flex items-center gap-2 rounded-lg bg-[#141422] border border-white/[0.12] px-2 py-1.5 max-w-[210px]"
                >
                  {item.preview.kind === 'image' && item.preview.previewUrl ? (
                    <img
                      src={item.preview.previewUrl}
                      alt={item.preview.name}
                      className="w-8 h-8 rounded object-cover border border-white/[0.1] shrink-0"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded bg-blue-500/15 border border-blue-500/25 flex items-center justify-center text-blue-300 shrink-0">
                      <FileText className="w-4 h-4" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-[11px] text-slate-200 truncate" dir="ltr">
                      {item.preview.name}
                    </div>
                    <div className="text-[10px] text-slate-400 tabular-nums">
                      {formatAttachmentSize(item.preview.size)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => removePendingAttachment(item.id)}
                    aria-label={`إزالة ${item.preview.name}`}
                    className="p-1 rounded-md text-slate-400 hover:text-rose-300 hover:bg-rose-500/15 transition-colors cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            {hasPendingImage && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-400 shrink-0">
                  إجراء سريع أو اضغط إرسال للتحويل التلقائي:
                </span>
                {IMAGE_QUICK_ACTIONS.map((action) => (
                  <button
                    key={action.label}
                    type="button"
                    disabled={sending}
                    onClick={() => void sendMessage(action.prompt, true)}
                    className="text-[11px] font-medium px-2.5 py-1 rounded-lg bg-violet-500/10 hover:bg-violet-500/20 border border-violet-500/25 hover:border-violet-400/50 text-violet-200 hover:text-white transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ACCEPTED_AI_EXTENSIONS}
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              addPendingFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />

        <div className="flex items-end gap-2">
          <button
            type="button"
            disabled={sending || pendingAttachments.length >= MAX_AI_FILES}
            onClick={() => fileInputRef.current?.click()}
            title="إرفاق صور أو ملفات (PNG, JPG, PDF, ZIP, JS, PY...)"
            aria-label="إرفاق ملفات أو صور"
            className="h-[52px] px-3 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-slate-300 hover:text-white disabled:opacity-50 flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <Paperclip className="w-4 h-4" />
          </button>

          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            disabled={sending}
            placeholder={
              hasPendingImage
                ? 'اضغط إرسال لتحويل الصورة لكود تلقائياً، أو اكتب توضيحاً إضافياً...'
                : 'اكتب طلبك أو ألصق صورة أو أرفق ملفات للبوت... (Enter للإرسال)'
            }
            className="flex-1 p-2.5 rounded-xl bg-[#07070D] border border-white/[0.1] text-xs leading-relaxed text-white placeholder:text-slate-500 focus:outline-none focus:border-violet-500 resize-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={sending || (input.trim().length < 1 && pendingAttachments.length === 0)}
            aria-label="إرسال"
            className="h-[52px] px-4 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer shrink-0"
          >
            <Send className="w-4 h-4" />
            <span>إرسال</span>
          </button>
        </div>
      </form>
    </div>
  );
}
