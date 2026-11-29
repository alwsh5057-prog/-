import type {
  AiCapacitySnapshot,
  AiChatMessage,
  AiChatResponse,
  AiGenerateResult,
  AiJobStatusResponse,
  AiMemoryKind,
  AiThinkingMode,
  AlwaysOnStatusResponse,
  AuthUser,
  BotAiMemoryItem,
  BotAiSavedMessage,
  BotItem,
  BotLanguage,
  BotLogItem,
  HostTelemetry,
  SystemCapabilities,
  WorkspaceFileEntry,
} from './types';

let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'DZHost-Client');
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    ...options,
    credentials: 'include',
    headers,
  });

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await response.json()
    : { error: await response.text() };

  if (!response.ok) {
    throw new Error((data as { error?: string }).error || `خطأ في الخادم (${response.status})`);
  }

  return data as T;
}

export const api = {
  register(payload: { username: string; email: string; password: string }) {
    return request<{ token: string; user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  login(payload: { email: string; password: string }) {
    return request<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  me() {
    return request<{ user: AuthUser; token?: string }>('/api/auth/me');
  },

  logout() {
    return request<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    });
  },

  getDiscordStatus(origin: string) {
    return request<{ configured: boolean; callbackPath: string; redirectUri: string }>(
      `/api/auth/discord/status?origin=${encodeURIComponent(origin)}`
    );
  },

  getDiscordAuthUrl(origin: string) {
    return request<{ url: string; redirectUri: string }>(
      `/api/auth/discord/url?origin=${encodeURIComponent(origin)}`
    );
  },

  exchangeDiscordAuth(exchangeCode: string) {
    return request<{ token: string; user: AuthUser }>('/api/auth/discord/exchange', {
      method: 'POST',
      body: JSON.stringify({ exchangeCode }),
    });
  },

  capabilities() {
    return request<SystemCapabilities>('/api/system/capabilities');
  },

  getHostTelemetry() {
    return request<{ hostTelemetry: HostTelemetry }>('/api/system/telemetry');
  },

  restartServer() {
    return request<{
      ok: boolean;
      mode: 'process' | 'engine';
      message: string;
      hostTelemetry?: HostTelemetry;
    }>('/api/system/restart', {
      method: 'POST',
    });
  },

  checkHealth() {
    return request<{ ok: boolean; uptimeSeconds: number }>('/api/health');
  },

  triggerSelfPing() {
    return request<{
      ok: boolean;
      uptimeSeconds: number;
      timestamp: string;
      source: string;
      totalPings: number;
      externalPings: number;
    }>('/api/health?source=self-test', {
      headers: {
        'X-DZHost-SelfTest': '1',
      },
    });
  },

  getAlwaysOnStatus(origin?: string) {
    const query = origin ? `?origin=${encodeURIComponent(origin)}` : '';
    return request<AlwaysOnStatusResponse>(`/api/system/always-on${query}`);
  },

  async downloadVpsKitArtifact(
    artifact: 'install-vps.sh' | 'keep-alive.yml' | 'render.yaml'
  ): Promise<string> {
    const headers = new Headers();
    headers.set('X-Requested-With', 'DZHost-Client');
    if (inMemoryToken) {
      headers.set('Authorization', `Bearer ${inMemoryToken}`);
    }
    const response = await fetch(`/api/system/vps-kit/${encodeURIComponent(artifact)}`, {
      method: 'GET',
      credentials: 'include',
      headers,
    });
    if (!response.ok) {
      const contentType = response.headers.get('content-type') || '';
      const errBody = contentType.includes('application/json')
        ? ((await response.json()) as { error?: string }).error
        : await response.text();
      throw new Error(errBody || `فشل تنزيل الملف (${response.status})`);
    }
    const disposition = response.headers.get('content-disposition') || '';
    const asciiMatch = disposition.match(/filename="([^"]+)"/i);
    const filename = asciiMatch?.[1] || artifact;

    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    return filename;
  },

  listBots() {
    return request<{ bots: BotItem[] }>('/api/bots');
  },

  createBot(formData: FormData) {
    return request<{ bot: BotItem }>('/api/bots', {
      method: 'POST',
      body: formData,
    });
  },

  getBotDetails(botId: number) {
    return request<{ bot: BotItem; files: WorkspaceFileEntry[]; logs: BotLogItem[] }>(
      `/api/bots/${botId}`
    );
  },

  updateBot(
    botId: number,
    payload: {
      name?: string;
      entrypoint?: string;
      language?: BotLanguage;
      token?: string;
      autoRestart?: boolean;
      maxMemoryMb?: number;
      maxCpuPercent?: number;
    }
  ) {
    return request<{ bot: BotItem }>(`/api/bots/${botId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  deleteBot(botId: number) {
    return request<{ ok: boolean }>(`/api/bots/${botId}`, {
      method: 'DELETE',
    });
  },

  startBot(botId: number) {
    return request<{ bot: BotItem }>(`/api/bots/${botId}/start`, {
      method: 'POST',
    });
  },

  stopBot(botId: number) {
    return request<{ bot: BotItem }>(`/api/bots/${botId}/stop`, {
      method: 'POST',
    });
  },

  restartBot(botId: number) {
    return request<{ bot: BotItem }>(`/api/bots/${botId}/restart`, {
      method: 'POST',
    });
  },

  clearLogs(botId: number) {
    return request<{ ok: boolean }>(`/api/bots/${botId}/logs`, {
      method: 'DELETE',
    });
  },

  listFiles(botId: number) {
    return request<{ files: WorkspaceFileEntry[] }>(`/api/bots/${botId}/files`);
  },

  readFile(botId: number, path: string) {
    return request<{ path: string; content: string }>(
      `/api/bots/${botId}/files/content?path=${encodeURIComponent(path)}`
    );
  },

  saveFile(botId: number, path: string, content: string) {
    return request<{ ok: boolean; files: WorkspaceFileEntry[] }>(
      `/api/bots/${botId}/files/content`,
      {
        method: 'PUT',
        body: JSON.stringify({ path, content }),
      }
    );
  },

  deleteFile(botId: number, path: string) {
    return request<{ ok: boolean; files: WorkspaceFileEntry[] }>(
      `/api/bots/${botId}/files?path=${encodeURIComponent(path)}`,
      {
        method: 'DELETE',
      }
    );
  },

  uploadZip(botId: number, zipFile: File) {
    const fd = new FormData();
    fd.append('zipFile', zipFile);
    return request<{
      extractedCount: number;
      detectedEntrypoint?: string;
      files: WorkspaceFileEntry[];
    }>(`/api/bots/${botId}/files/upload-zip`, {
      method: 'POST',
      body: fd,
    });
  },

  async downloadZip(
    botId: number,
    fallbackName = `bot-${botId}.zip`,
    standalone = false
  ): Promise<string> {
    const headers = new Headers();
    headers.set('X-Requested-With', 'DZHost-Client');
    if (inMemoryToken) {
      headers.set('Authorization', `Bearer ${inMemoryToken}`);
    }
    const query = standalone ? '?standalone=1' : '';
    const response = await fetch(`/api/bots/${botId}/files/export-zip${query}`, {
      method: 'GET',
      credentials: 'include',
      headers,
    });
    if (!response.ok) {
      const contentType = response.headers.get('content-type') || '';
      const errBody = contentType.includes('application/json')
        ? ((await response.json()) as { error?: string }).error
        : await response.text();
      throw new Error(errBody || `فشل تنزيل الأرشيف (${response.status})`);
    }
    const disposition = response.headers.get('content-disposition') || '';
    const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const asciiMatch = disposition.match(/filename="([^"]+)"/i);
    const filename = utf8Match?.[1]
      ? decodeURIComponent(utf8Match[1])
      : asciiMatch?.[1] || fallbackName;

    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    return filename;
  },

  uploadAvatar(botId: number, avatarFile: File) {
    const fd = new FormData();
    fd.append('avatarFile', avatarFile);
    return request<{ bot: BotItem }>(`/api/bots/${botId}/avatar`, {
      method: 'POST',
      body: fd,
    });
  },

  syncDiscordProfile(botId: number) {
    return request<{ bot: BotItem }>(`/api/bots/${botId}/discord/sync`, {
      method: 'POST',
    });
  },

  updateDiscordProfile(botId: number, formData: FormData) {
    return request<{ bot: BotItem }>(`/api/bots/${botId}/discord/profile`, {
      method: 'PATCH',
      body: formData,
    });
  },

  generateAiFiles(botId: number, payload: { prompt: string; activeFilePath?: string }) {
    return request<AiGenerateResult>(`/api/bots/${botId}/ai-files`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getAiCapacity() {
    return request<AiCapacitySnapshot>('/api/ai/capacity');
  },

  async aiChat(payload: {
    botId: number | null;
    messages: AiChatMessage[];
    activeFilePath?: string;
    attachments?: File[];
    thinkingMode?: AiThinkingMode;
    onQueueUpdate?: (job: AiJobStatusResponse) => void;
  }): Promise<AiChatResponse> {
    let initial: AiChatResponse | AiJobStatusResponse;

    if (payload.attachments && payload.attachments.length > 0) {
      const fd = new FormData();
      if (payload.botId !== null) {
        fd.append('botId', String(payload.botId));
      }
      if (payload.activeFilePath) {
        fd.append('activeFilePath', payload.activeFilePath);
      }
      if (payload.thinkingMode) {
        fd.append('thinkingMode', payload.thinkingMode);
      }
      fd.append('messages', JSON.stringify(payload.messages));
      for (const file of payload.attachments) {
        fd.append('attachments', file);
      }
      initial = await request<AiChatResponse | AiJobStatusResponse>('/api/ai/chat?async=1', {
        method: 'POST',
        headers: { 'X-AI-Async': '1' },
        body: fd,
      });
    } else {
      initial = await request<AiChatResponse | AiJobStatusResponse>('/api/ai/chat?async=1', {
        method: 'POST',
        headers: { 'X-AI-Async': '1' },
        body: JSON.stringify({
          botId: payload.botId,
          messages: payload.messages,
          activeFilePath: payload.activeFilePath,
          thinkingMode: payload.thinkingMode,
        }),
      });
    }

    if (!('jobId' in initial)) {
      return initial;
    }

    payload.onQueueUpdate?.(initial);
    if (initial.status === 'completed' && initial.result) {
      return initial.result;
    }
    if (initial.status === 'failed') {
      throw new Error(initial.error || 'تعذر تنفيذ طلب الذكاء الاصطناعي.');
    }

    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 700));
      const job = await request<AiJobStatusResponse>(
        `/api/ai/jobs/${encodeURIComponent(initial.jobId)}`
      );
      payload.onQueueUpdate?.(job);
      if (job.status === 'completed' && job.result) {
        return job.result;
      }
      if (job.status === 'failed') {
        throw new Error(job.error || 'تعذر تنفيذ طلب الذكاء الاصطناعي.');
      }
    }

    throw new Error('استغرق الطلب وقتاً أطول من المعتاد بسبب الضغط؛ يرجى المحاولة مجدداً.');
  },

  getBotAiMemory(botId: number) {
    return request<{ messages: BotAiSavedMessage[]; memories: BotAiMemoryItem[] }>(
      `/api/bots/${botId}/ai-memory`
    );
  },

  addBotAiMemory(botId: number, payload: { title: string; details?: string; kind?: AiMemoryKind }) {
    return request<{ memory: BotAiMemoryItem; memories: BotAiMemoryItem[] }>(
      `/api/bots/${botId}/ai-memory`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  deleteBotAiMemory(botId: number, memoryId: number) {
    return request<{ ok: boolean; memories: BotAiMemoryItem[] }>(
      `/api/bots/${botId}/ai-memory/${memoryId}`,
      {
        method: 'DELETE',
      }
    );
  },

  clearBotAiMessages(botId: number) {
    return request<{ ok: boolean }>(`/api/bots/${botId}/ai-messages`, {
      method: 'DELETE',
    });
  },

  undoAiSnapshot(botId: number, snapshotId: number) {
    return request<{ ok: boolean; restoredCount: number; summary: string; files: WorkspaceFileEntry[] }>(
      `/api/bots/${botId}/ai-snapshots/${snapshotId}/undo`,
      {
        method: 'POST',
      }
    );
  },
};
