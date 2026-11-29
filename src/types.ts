export type BotLanguage = 'javascript' | 'python';
export type BotStatus = 'stopped' | 'running' | 'restarting' | 'error';
export type DesiredState = 'stopped' | 'running';
export type RuntimeMode = 'docker' | 'sandbox';
export type LogStream = 'stdout' | 'stderr' | 'system';

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  discordId?: string | null;
  avatarUrl?: string | null;
  createdAt: string;
}

export interface BotTelemetry {
  botId: number;
  cpuPercent: number;
  ramMb: number;
  uptimeSeconds: number;
  status: BotStatus;
  runtimeMode: RuntimeMode;
  pid: number | null;
}

export interface HostTelemetry {
  cpuPercent: number;
  cpuCores: number;
  loadAvg1m: number;
  ramUsedMb: number;
  ramTotalMb: number;
  ramPercent: number;
  diskUsedGb: number;
  diskTotalGb: number;
  diskPercent: number;
  serverUptimeSeconds: number;
  osUptimeSeconds: number;
  platform: string;
  hostname: string;
  runtimeMode: RuntimeMode;
  activeBotCount: number;
}

export interface BotItem {
  id: number;
  userId: number;
  name: string;
  language: BotLanguage;
  entrypoint: string;
  hasToken: boolean;
  discordBotId: string | null;
  discordUsername: string | null;
  avatarUrl: string | null;
  status: BotStatus;
  desiredState: DesiredState;
  runtimeMode: RuntimeMode;
  autoRestart: boolean;
  maxMemoryMb: number;
  maxCpuPercent: number;
  startedAt: string | null;
  restartCount: number;
  createdAt: string;
  updatedAt: string;
  telemetry: BotTelemetry;
  inviteUrl: string | null;
}

export interface BotLogItem {
  id: number;
  botId: number;
  stream: LogStream;
  message: string;
  createdAt: string;
}

export interface WorkspaceFileEntry {
  path: string;
  name: string;
  size: number;
  updatedAt: string;
  isDirectory: boolean;
}

export interface SystemCapabilities {
  dockerAvailable: boolean;
  defaultRuntimeMode: RuntimeMode;
  maxBotsPerUser: number;
}

export interface AiAppliedFile {
  path: string;
  action: 'created' | 'updated';
  description: string;
}

export interface AiRuntimeVerification {
  verifiedRunning: boolean;
  status: BotStatus;
  diagnostic: string | null;
  recentLogs: string[];
}

export interface AiGenerateResult {
  summary: string;
  appliedFiles: AiAppliedFile[];
  snapshotId?: number | null;
  files: WorkspaceFileEntry[];
  runtimeVerification?: AiRuntimeVerification | null;
  bot?: BotItem | null;
}

export interface AiAttachmentPreview {
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'file';
  previewUrl?: string;
}

export interface AiChatMessage {
  role: 'user' | 'model';
  text: string;
}

export type AiThinkingMode = 'deep' | 'fast';
export type AiMemoryKind = 'slash' | 'prefix' | 'event' | 'feature' | 'rule';

export interface BotAiMemoryItem {
  id: number;
  botId: number;
  memoryKey: string;
  kind: AiMemoryKind;
  title: string;
  details: string;
  filePath: string | null;
  locked: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BotAiSavedMessage {
  id: number;
  botId: number;
  role: 'user' | 'model';
  text: string;
  attachments: AiAttachmentPreview[];
  appliedFiles: AiAppliedFile[];
  snapshotId: number | null;
  runtimeVerification: AiRuntimeVerification | null;
  createdAt: string;
}

export interface AiChatResponse {
  reply: string;
  appliedFiles: AiAppliedFile[];
  snapshotId?: number | null;
  files: WorkspaceFileEntry[] | null;
  runtimeVerification?: AiRuntimeVerification | null;
  bot?: BotItem | null;
  memories?: BotAiMemoryItem[];
  userMessageId?: number | null;
  modelMessageId?: number | null;
}

export type HostUptimeEventType = 'boot' | 'sleep_detected' | 'manual_restart';

export interface HostUptimeEventItem {
  id: number;
  eventType: HostUptimeEventType;
  message: string;
  downtimeSeconds: number;
  resumedBots: number;
  createdAt: string;
}

export interface AlwaysOnSnapshot {
  totalPings: number;
  externalPings: number;
  lastPingAt: string | null;
  lastExternalPingAt: string | null;
  lastPingSource: string | null;
  serverBootedAt: string;
  events: HostUptimeEventItem[];
}

export interface AlwaysOnStatusResponse {
  alwaysOn: AlwaysOnSnapshot;
  healthEndpointPath: string;
  configuredAppUrl: string | null;
  recommendedHealthUrl: string;
  sharedHealthUrlFallback: string | null;
  isDevPreviewEnv: boolean;
}

export interface AiCapacitySnapshot {
  activeWorkers: number;
  maxConcurrent: number;
  queuedJobs: number;
  maxQueue: number;
  keyPoolSize: number;
  healthyKeys: number;
  cacheEntries: number;
  cacheHits: number;
  coalescedHits: number;
  totalProcessed: number;
  totalRejected: number;
  circuitState: 'closed' | 'degraded';
}

export interface AiJobStatusResponse {
  jobId: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  position: number;
  capacity: AiCapacitySnapshot;
  result?: AiChatResponse;
  error?: string;
  errorStatus?: number;
}


