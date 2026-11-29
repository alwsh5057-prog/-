import React, { useEffect, useState } from 'react';
import { Bot as BotIcon, FolderCode, Plus, ArrowRight } from 'lucide-react';
import { api } from '../api';
import { AiFileAssistant } from './AiFileAssistant';
import type { AiGenerateResult, BotItem, WorkspaceFileEntry } from '../types';

interface AiStudioPageProps {
  bots: BotItem[];
  onBack: () => void;
  onOpenCreateBot: () => void;
  onOpenBotEditor: (botId: number) => void;
  onBotUpdated: (bot: BotItem) => void;
}

export function AiStudioPage({
  bots,
  onBack,
  onOpenCreateBot,
  onOpenBotEditor,
  onBotUpdated,
}: AiStudioPageProps) {
  const [selectedBotId, setSelectedBotId] = useState<number | null>(bots[0]?.id ?? null);
  const [restartBusy, setRestartBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (selectedBotId === null && bots.length > 0) {
      setSelectedBotId(bots[0].id);
    } else if (selectedBotId !== null && !bots.some((b) => b.id === selectedBotId)) {
      setSelectedBotId(bots[0]?.id ?? null);
    }
  }, [bots, selectedBotId]);

  const activeBot = bots.find((b) => b.id === selectedBotId) ?? null;

  const handleRestart = async () => {
    if (!activeBot) return;
    setRestartBusy(true);
    setNotice(null);
    try {
      const res = await api.restartBot(activeBot.id);
      onBotUpdated(res.bot);
      setNotice(`تمت إعادة تشغيل البوت "${activeBot.name}" لتفعيل الملفات الجديدة.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'تعذر إعادة تشغيل البوت.');
    } finally {
      setRestartBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Selector Bar */}
      <div className="p-5 rounded-2xl bg-[#11111C]/75 backdrop-blur-xl border border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            aria-label="العودة"
            className="p-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-slate-300 hover:text-white cursor-pointer shrink-0"
          >
            <ArrowRight className="w-4 h-4" />
          </button>
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-white">محادثة الذكاء الاصطناعي وبناء الملفات</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              كلّم المساعد الذكي واطلب أي أمر أو ميزة، وسيقوم بإنشاء وتعديل ملفات البوت المحدد تلقائياً
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {bots.length > 0 ? (
            <>
              <div className="flex items-center gap-2">
                <BotIcon className="w-4 h-4 text-violet-400 shrink-0" />
                <select
                  value={selectedBotId ?? ''}
                  onChange={(e) => setSelectedBotId(e.target.value ? Number(e.target.value) : null)}
                  className="px-3.5 py-2 rounded-xl bg-[#090910] border border-white/[0.12] text-sm text-white focus:outline-none focus:border-violet-500"
                >
                  {bots.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.language === 'python' ? 'Python' : 'Node.js'})
                    </option>
                  ))}
                </select>
              </div>
              {activeBot && (
                <button
                  type="button"
                  onClick={() => onOpenBotEditor(activeBot.id)}
                  className="px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-xs font-semibold text-slate-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <FolderCode className="w-4 h-4 text-blue-400" />
                  <span>فتح ملفات البوت</span>
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={onOpenCreateBot}
              className="px-4 py-2 rounded-xl bg-gradient-to-l from-violet-600 to-blue-600 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>إنشاء بوت أولاً لحفظ الملفات فيه</span>
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs">
          {notice}
        </div>
      )}

      {/* Full Conversational AI Panel */}
      <AiFileAssistant
        botId={activeBot?.id ?? null}
        botName={activeBot?.name}
        language={activeBot?.language ?? 'javascript'}
        activeFilePath={activeBot?.entrypoint ?? null}
        compact={false}
        restartBusy={restartBusy}
        onBotUpdated={onBotUpdated}
        onRestartBot={() => void handleRestart()}
        onOpenFile={() => {
          if (activeBot) onOpenBotEditor(activeBot.id);
        }}
        onFilesApplied={(result: AiGenerateResult, _files: WorkspaceFileEntry[]) => {
          if (result.appliedFiles.length === 0) {
            setNotice(result.summary || `تم التراجع عن آخر تعديل في "${activeBot?.name}".`);
            return;
          }
          setNotice(
            `تم حفظ ${result.appliedFiles.length} ملفات تلقائياً في "${activeBot?.name}": ${result.appliedFiles
              .map((f) => f.path)
              .join('، ')}`
          );
        }}
      />
    </div>
  );
}
