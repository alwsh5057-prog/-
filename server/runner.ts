import { ChildProcess, execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { decryptToken } from './crypto.ts';
import {
  appendBotLog,
  getBotById,
  getBotLogs,
  getBotsToAutoResume,
  getHostKv,
  listHostUptimeEvents,
  recordHostUptimeEvent,
  setHostKv,
  updateBotRuntimeState,
  type BotLogDto,
  type BotRecord,
  type BotStatus,
  type HostUptimeEventDto,
  type LogStream,
  type RuntimeMode,
} from './db.ts';
import { getBotWorkspaceDir, resolveSafeFilePath } from './files.ts';

const execFileAsync = promisify(execFile);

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

export interface AlwaysOnSnapshot {
  totalPings: number;
  externalPings: number;
  lastPingAt: string | null;
  lastExternalPingAt: string | null;
  lastPingSource: string | null;
  serverBootedAt: string;
  events: HostUptimeEventDto[];
}

export type BotEvent =
  | { type: 'log'; userId: number; botId: number; log: BotLogDto }
  | { type: 'telemetry'; userId: number; telemetry: BotTelemetry }
  | { type: 'host_telemetry'; hostTelemetry: HostTelemetry }
  | { type: 'always_on_update'; alwaysOn: AlwaysOnSnapshot }
  | { type: 'status'; userId: number; botId: number; status: BotStatus; startedAt: string | null; restartCount: number };

interface ActiveProcess {
  botId: number;
  userId: number;
  mode: RuntimeMode;
  child: ChildProcess | null;
  containerName: string | null;
  pid: number | null;
  startedAtMs: number;
  stopRequested: boolean;
  consecutiveCrashes: number;
  restartTimer: NodeJS.Timeout | null;
  lastTelemetry: BotTelemetry;
  stdoutBuffer: string;
  stderrBuffer: string;
}

type EventListener = (event: BotEvent) => void;

class BotSupervisor {
  private active = new Map<number, ActiveProcess>();
  private listeners = new Set<EventListener>();
  private dockerAvailable = false;
  private monitorInterval: NodeJS.Timeout | null = null;
  private dbHeartbeatInterval: NodeJS.Timeout | null = null;
  private initialized = false;
  private engineStartedAtMs = Date.now();
  private serverBootedAtIso = new Date().toISOString();
  private prevCpuSample: { active: number; total: number } | null = null;
  private lastHostTelemetry: HostTelemetry | null = null;
  private isRestartingEngine = false;

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    this.engineStartedAtMs = Date.now();
    this.serverBootedAtIso = new Date().toISOString();
    this.prevCpuSample = this.readCpuTotals();

    this.dockerAvailable = await this.checkDockerAvailable();
    this.lastHostTelemetry = this.collectHostTelemetry();

    const bots = getBotsToAutoResume();
    const prevHeartbeatRaw = getHostKv('last_heartbeat_ms');
    const prevHeartbeatMs = prevHeartbeatRaw ? Number(prevHeartbeatRaw) : 0;
    const nowMs = Date.now();

    if (!this.isRestartingEngine) {
      if (prevHeartbeatMs > 0 && nowMs - prevHeartbeatMs > 120_000) {
        const downtimeSeconds = Math.round((nowMs - prevHeartbeatMs) / 1000);
        const mins = Math.floor(downtimeSeconds / 60);
        const hrs = Math.floor(mins / 60);
        const durLabel = hrs > 0 ? `${hrs} ساعة و${mins % 60} دقيقة` : `${mins} دقيقة`;
        recordHostUptimeEvent({
          eventType: 'sleep_detected',
          message: `نامت حاوية الخادم أو توقفت لمدة ${durLabel} ثم استيقظت وتم استئناف ${bots.length} بوت تلقائياً.`,
          downtimeSeconds,
          resumedBots: bots.length,
        });
      } else {
        recordHostUptimeEvent({
          eventType: 'boot',
          message: `تم تشغيل محرك الاستضافة واستئناف ${bots.length} بوت نشط.`,
          downtimeSeconds: 0,
          resumedBots: bots.length,
        });
      }
    }
    this.isRestartingEngine = false;
    setHostKv('last_heartbeat_ms', String(nowMs));

    this.monitorInterval = setInterval(() => {
      void this.sampleAllTelemetry();
    }, 2000);

    this.dbHeartbeatInterval = setInterval(() => {
      try {
        setHostKv('last_heartbeat_ms', String(Date.now()));
      } catch {
        // ignore transient DB write issues
      }
    }, 30_000);

    // Resume bots marked as running in DB (24/7 persistence across server restarts)
    for (const bot of bots) {
      this.logSystem(bot.id, bot.user_id, '[DZ HOST] استئناف تشغيل البوت تلقائياً (وضع 24/7)...');
      void this.startBot(bot.id, true);
    }
  }

  recordHealthPing(isExternal: boolean, sourceLabel: string): AlwaysOnSnapshot {
    const nowIso = new Date().toISOString();
    const totalPings = Number(getHostKv('health_total_pings') || '0') + 1;
    setHostKv('health_total_pings', String(totalPings));
    setHostKv('health_last_ping_at', nowIso);
    setHostKv('health_last_source', sourceLabel.slice(0, 40));

    if (isExternal) {
      const externalPings = Number(getHostKv('health_external_pings') || '0') + 1;
      setHostKv('health_external_pings', String(externalPings));
      setHostKv('health_last_external_ping_at', nowIso);
    }

    const snapshot = this.getAlwaysOnSnapshot();
    this.emit({ type: 'always_on_update', alwaysOn: snapshot });
    return snapshot;
  }

  getAlwaysOnSnapshot(): AlwaysOnSnapshot {
    return {
      totalPings: Number(getHostKv('health_total_pings') || '0'),
      externalPings: Number(getHostKv('health_external_pings') || '0'),
      lastPingAt: getHostKv('health_last_ping_at'),
      lastExternalPingAt: getHostKv('health_last_external_ping_at'),
      lastPingSource: getHostKv('health_last_source'),
      serverBootedAt: this.serverBootedAtIso,
      events: listHostUptimeEvents(15),
    };
  }

  private readCpuTotals(): { active: number; total: number } {
    const cpus = os.cpus();
    let active = 0;
    let total = 0;
    for (const cpu of cpus) {
      const t = cpu.times;
      const busy = t.user + t.nice + t.sys + t.irq;
      active += busy;
      total += busy + t.idle;
    }
    return { active, total };
  }

  private readMemoryStats(): { usedMb: number; totalMb: number } {
    // Prefer container cgroup limits when running inside a capped container/VPS slice
    try {
      if (fs.existsSync('/sys/fs/cgroup/memory.current') && fs.existsSync('/sys/fs/cgroup/memory.max')) {
        const cur = Number(fs.readFileSync('/sys/fs/cgroup/memory.current', 'utf8').trim());
        const maxRaw = fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
        const max = maxRaw === 'max' ? os.totalmem() : Number(maxRaw);
        if (Number.isFinite(cur) && Number.isFinite(max) && max > 0 && max <= os.totalmem() * 1.1) {
          return {
            usedMb: Math.round(cur / (1024 * 1024)),
            totalMb: Math.round(max / (1024 * 1024)),
          };
        }
      }
    } catch {
      // fallback below
    }

    const totalBytes = os.totalmem();
    let usedBytes = totalBytes - os.freemem();
    try {
      if (fs.existsSync('/proc/meminfo')) {
        const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
        const totalMatch = meminfo.match(/^MemTotal:\s+(\d+)\s+kB/m);
        const availMatch = meminfo.match(/^MemAvailable:\s+(\d+)\s+kB/m);
        if (totalMatch && availMatch) {
          const totalKb = Number(totalMatch[1]);
          const availKb = Number(availMatch[1]);
          usedBytes = Math.max(0, (totalKb - availKb) * 1024);
          return {
            usedMb: Math.round(usedBytes / (1024 * 1024)),
            totalMb: Math.round((totalKb * 1024) / (1024 * 1024)),
          };
        }
      }
    } catch {
      // fallback to os.freemem()
    }

    return {
      usedMb: Math.max(0, Math.round(usedBytes / (1024 * 1024))),
      totalMb: Math.max(1, Math.round(totalBytes / (1024 * 1024))),
    };
  }

  private readDiskStats(): { usedGb: number; totalGb: number; percent: number } {
    try {
      const stat = fs.statfsSync(process.cwd());
      const totalBytes = Number(stat.blocks) * Number(stat.bsize);
      const availBytes = Number(stat.bavail) * Number(stat.bsize);
      const usedBytes = Math.max(0, totalBytes - availBytes);
      const gb = 1024 * 1024 * 1024;
      const totalGb = Number((totalBytes / gb).toFixed(1));
      const usedGb = Number((usedBytes / gb).toFixed(1));
      const percent = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0;
      return { usedGb, totalGb, percent };
    } catch {
      return { usedGb: 0, totalGb: 0, percent: 0 };
    }
  }

  collectHostTelemetry(): HostTelemetry {
    const cpus = os.cpus();
    const cpuCores = Math.max(1, cpus.length);
    const loadAvg1m = Number((os.loadavg()[0] || 0).toFixed(2));

    const currentCpu = this.readCpuTotals();
    let cpuPercent = Math.min(100, (loadAvg1m / cpuCores) * 100);
    if (this.prevCpuSample) {
      const deltaTotal = currentCpu.total - this.prevCpuSample.total;
      const deltaActive = currentCpu.active - this.prevCpuSample.active;
      if (deltaTotal > 0) {
        cpuPercent = Math.min(100, Math.max(0, (deltaActive / deltaTotal) * 100));
      }
    }
    this.prevCpuSample = currentCpu;

    const mem = this.readMemoryStats();
    const ramPercent = mem.totalMb > 0 ? Number(((mem.usedMb / mem.totalMb) * 100).toFixed(1)) : 0;
    const disk = this.readDiskStats();

    let activeBotCount = 0;
    for (const proc of this.active.values()) {
      if (proc.lastTelemetry.status === 'running') activeBotCount++;
    }

    const telemetry: HostTelemetry = {
      cpuPercent: Number(cpuPercent.toFixed(1)),
      cpuCores,
      loadAvg1m,
      ramUsedMb: mem.usedMb,
      ramTotalMb: mem.totalMb,
      ramPercent,
      diskUsedGb: disk.usedGb,
      diskTotalGb: disk.totalGb,
      diskPercent: disk.percent,
      serverUptimeSeconds: Math.max(0, Math.floor((Date.now() - this.engineStartedAtMs) / 1000)),
      osUptimeSeconds: Math.max(0, Math.floor(os.uptime())),
      platform: `${os.type()} ${os.arch()}`,
      hostname: os.hostname(),
      runtimeMode: this.getDefaultRuntimeMode(),
      activeBotCount,
    };
    this.lastHostTelemetry = telemetry;
    return telemetry;
  }

  getHostTelemetry(): HostTelemetry {
    return this.lastHostTelemetry ?? this.collectHostTelemetry();
  }

  private async checkDockerAvailable(): Promise<boolean> {
    if (process.env.BOT_RUNTIME_MODE === 'sandbox') {
      return false;
    }
    try {
      await execFileAsync('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 2500 });
      return true;
    } catch {
      return false;
    }
  }

  isDockerAvailable(): boolean {
    return this.dockerAvailable;
  }

  getDefaultRuntimeMode(): RuntimeMode {
    if (process.env.BOT_RUNTIME_MODE === 'docker' && this.dockerAvailable) return 'docker';
    if (process.env.BOT_RUNTIME_MODE === 'sandbox') return 'sandbox';
    return this.dockerAvailable ? 'docker' : 'sandbox';
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: BotEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // ignore listener errors
      }
    }
  }

  private logMessage(botId: number, userId: number, stream: LogStream, line: string): void {
    const clean = line.replace(/\r$/, '');
    if (!clean.trim()) return;
    const saved = appendBotLog(botId, stream, clean);
    this.emit({ type: 'log', userId, botId, log: saved });
  }

  private logSystem(botId: number, userId: number, message: string): void {
    this.logMessage(botId, userId, 'system', message);
  }

  getTelemetry(botId: number, fallbackBot?: BotRecord): BotTelemetry {
    const proc = this.active.get(botId);
    if (proc) {
      const uptimeSeconds =
        proc.lastTelemetry.status === 'running'
          ? Math.max(0, Math.floor((Date.now() - proc.startedAtMs) / 1000))
          : 0;
      return { ...proc.lastTelemetry, uptimeSeconds };
    }
    return {
      botId,
      cpuPercent: 0,
      ramMb: 0,
      uptimeSeconds: 0,
      status: fallbackBot?.status ?? 'stopped',
      runtimeMode: fallbackBot?.runtime_mode ?? this.getDefaultRuntimeMode(),
      pid: null,
    };
  }

  async startBot(botId: number, isAutoResume = false): Promise<void> {
    const bot = getBotById(botId);
    if (!bot) throw new Error('البوت غير موجود.');

    const existing = this.active.get(botId);
    if (existing && (existing.child || existing.containerName)) {
      if (existing.restartTimer) {
        clearTimeout(existing.restartTimer);
        existing.restartTimer = null;
      }
      if (existing.lastTelemetry.status === 'running') {
        return;
      }
    }

    const workspaceDir = getBotWorkspaceDir(bot.user_id, bot.id);
    const entryFullPath = resolveSafeFilePath(workspaceDir, bot.entrypoint);
    if (!fs.existsSync(entryFullPath) || !fs.statSync(entryFullPath).isFile()) {
      updateBotRuntimeState(bot.id, { status: 'error', desiredState: 'stopped', pid: null });
      this.logMessage(
        bot.id,
        bot.user_id,
        'stderr',
        `[ERROR] ملف التشغيل الرئيسي غير موجود: ${bot.entrypoint}`
      );
      this.emit({
        type: 'status',
        userId: bot.user_id,
        botId: bot.id,
        status: 'error',
        startedAt: null,
        restartCount: bot.restart_count,
      });
      throw new Error(`ملف التشغيل الرئيسي غير موجود: ${bot.entrypoint}`);
    }

    let decryptedToken = '';
    try {
      decryptedToken = decryptToken(bot.encrypted_token);
    } catch {
      updateBotRuntimeState(bot.id, { status: 'error', desiredState: 'stopped', pid: null });
      this.logMessage(bot.id, bot.user_id, 'stderr', '[ERROR] تعذر فك تشفير توكن البوت. يرجى إعادة حفظ التوكن.');
      throw new Error('تعذر فك تشفير توكن البوت.');
    }

    const useDocker = this.dockerAvailable && bot.runtime_mode === 'docker';
    const runtimeMode: RuntimeMode = useDocker ? 'docker' : 'sandbox';
    const startedAtIso = new Date().toISOString();
    const startedAtMs = Date.now();

    const procState: ActiveProcess = {
      botId: bot.id,
      userId: bot.user_id,
      mode: runtimeMode,
      child: null,
      containerName: null,
      pid: null,
      startedAtMs,
      stopRequested: false,
      consecutiveCrashes: existing?.consecutiveCrashes ?? 0,
      restartTimer: null,
      stdoutBuffer: '',
      stderrBuffer: '',
      lastTelemetry: {
        botId: bot.id,
        cpuPercent: 0,
        ramMb: 0,
        uptimeSeconds: 0,
        status: 'running',
        runtimeMode,
        pid: null,
      },
    };
    this.active.set(bot.id, procState);

    if (!isAutoResume) {
      this.logSystem(
        bot.id,
        bot.user_id,
        `[DZ HOST] جاري تشغيل البوت (${bot.language === 'python' ? 'Python' : 'Node.js'}) في بيئة معزولة (${runtimeMode === 'docker' ? 'Docker Container' : 'Process Sandbox'})...`
      );
    }

    if (useDocker) {
      await this.launchDockerContainer(bot, procState, workspaceDir, decryptedToken, startedAtIso);
    } else {
      await this.launchSandboxedProcess(bot, procState, workspaceDir, decryptedToken, startedAtIso);
    }
  }

  private async installWorkspaceDependencies(bot: BotRecord, workspaceDir: string): Promise<boolean> {
    if (bot.language === 'javascript') {
      const pkgPath = path.join(workspaceDir, 'package.json');
      if (!fs.existsSync(pkgPath)) return false;

      let deps: Record<string, string> = {};
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { dependencies?: Record<string, string> };
        if (parsed && typeof parsed.dependencies === 'object' && parsed.dependencies) {
          deps = parsed.dependencies;
        }
      } catch {
        return false;
      }

      const depEntries = Object.entries(deps);
      if (depEntries.length === 0) return false;

      const missingInHostOrLocal = depEntries.filter(([pkg]) => {
        const hostPkgDir = path.join(process.cwd(), 'node_modules', ...pkg.split('/'));
        const localPkgDir = path.join(workspaceDir, 'node_modules', ...pkg.split('/'));
        return !fs.existsSync(localPkgDir) && !fs.existsSync(hostPkgDir);
      });

      const depsHash = crypto.createHash('sha256').update(JSON.stringify(deps)).digest('hex');
      const markerPath = path.join(workspaceDir, 'node_modules', '.dzhost-deps.hash');
      const existingHash = fs.existsSync(markerPath) ? fs.readFileSync(markerPath, 'utf8').trim() : '';

      if (missingInHostOrLocal.length === 0 && (existingHash === depsHash || !fs.existsSync(path.join(workspaceDir, 'node_modules')))) {
        return false;
      }

      this.logSystem(
        bot.id,
        bot.user_id,
        `[DZ HOST] جاري تثبيت حزم Node.js المطلوبة (${depEntries.map(([k]) => k).join(', ')})...`
      );
      try {
        await execFileAsync(
          'npm',
          ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
          {
            cwd: workspaceDir,
            timeout: 45_000,
            env: {
              PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
              HOME: workspaceDir,
              TMPDIR: os.tmpdir(),
            },
          }
        );
        const nmDir = path.join(workspaceDir, 'node_modules');
        if (fs.existsSync(nmDir)) {
          fs.writeFileSync(markerPath, depsHash, 'utf8');
        }
        this.logSystem(bot.id, bot.user_id, '[DZ HOST] تم تثبيت الحزم بنجاح.');
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logMessage(bot.id, bot.user_id, 'stderr', `[NPM INSTALL WARNING] ${msg.slice(0, 300)}`);
        return false;
      }
    }

    if (bot.language === 'python') {
      const reqPath = path.join(workspaceDir, 'requirements.txt');
      if (!fs.existsSync(reqPath)) return false;
      const reqContent = fs.readFileSync(reqPath, 'utf8').trim();
      if (!reqContent) return false;

      const reqHash = crypto.createHash('sha256').update(reqContent).digest('hex');
      const pyCacheDir = path.join(workspaceDir, '.venv');
      const markerPath = path.join(pyCacheDir, '.dzhost-deps.hash');
      if (fs.existsSync(markerPath) && fs.readFileSync(markerPath, 'utf8').trim() === reqHash) {
        return false;
      }

      try {
        await execFileAsync('python3', ['-m', 'pip', '--version'], { timeout: 3000 });
      } catch {
        return false;
      }

      this.logSystem(bot.id, bot.user_id, '[DZ HOST] جاري تثبيت مكتبات Python من requirements.txt...');
      try {
        fs.mkdirSync(pyCacheDir, { recursive: true });
        await execFileAsync(
          'python3',
          ['-m', 'pip', 'install', '--no-cache-dir', '-q', '--target', pyCacheDir, '-r', 'requirements.txt'],
          { cwd: workspaceDir, timeout: 45_000 }
        );
        fs.writeFileSync(markerPath, reqHash, 'utf8');
        this.logSystem(bot.id, bot.user_id, '[DZ HOST] تم تثبيت مكتبات Python بنجاح.');
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logMessage(bot.id, bot.user_id, 'stderr', `[PIP INSTALL WARNING] ${msg.slice(0, 300)}`);
        return false;
      }
    }

    return false;
  }

  private async launchSandboxedProcess(
    bot: BotRecord,
    procState: ActiveProcess,
    workspaceDir: string,
    discordToken: string,
    startedAtIso: string
  ): Promise<void> {
    await this.installWorkspaceDependencies(bot, workspaceDir);

    const command = bot.language === 'python' ? 'python3' : 'node';
    const args =
      bot.language === 'python'
        ? ['-u', bot.entrypoint]
        : [`--max-old-space-size=${bot.max_memory_mb}`, bot.entrypoint];

    const pythonSite = path.join(workspaceDir, '.venv');
    const localNodeModules = path.join(workspaceDir, 'node_modules');
    const hostNodeModules = path.resolve(process.cwd(), 'node_modules');
    const nodePath = [localNodeModules, hostNodeModules].join(path.delimiter);

    const safeEnv: Record<string, string> = {
      PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
      LANG: 'C.UTF-8',
      HOME: workspaceDir,
      TMPDIR: os.tmpdir(),
      NODE_PATH: nodePath,
      ...(fs.existsSync(pythonSite) ? { PYTHONPATH: pythonSite } : {}),
      PYTHONUNBUFFERED: '1',
      BOT_ID: String(bot.id),
      BOT_NAME: bot.name,
      DISCORD_TOKEN: discordToken,
    };

    const child = spawn(command, args, {
      cwd: workspaceDir,
      env: safeEnv,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    procState.child = child;
    procState.pid = child.pid ?? null;
    procState.lastTelemetry.pid = child.pid ?? null;

    updateBotRuntimeState(bot.id, {
      status: 'running',
      desiredState: 'running',
      runtimeMode: 'sandbox',
      pid: child.pid ?? null,
      containerId: null,
      startedAt: startedAtIso,
    });

    this.emit({
      type: 'status',
      userId: bot.user_id,
      botId: bot.id,
      status: 'running',
      startedAt: startedAtIso,
      restartCount: bot.restart_count,
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      this.consumeStreamChunk(procState, 'stdout', chunk.toString('utf8'));
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      this.consumeStreamChunk(procState, 'stderr', chunk.toString('utf8'));
    });

    child.on('error', (err) => {
      this.logMessage(bot.id, bot.user_id, 'stderr', `[SPAWN ERROR] ${err.message}`);
    });

    child.on('close', (code, signal) => {
      this.flushStreamBuffers(procState);
      this.handleProcessExit(bot.id, procState, code, signal);
    });
  }

  private async launchDockerContainer(
    bot: BotRecord,
    procState: ActiveProcess,
    workspaceDir: string,
    discordToken: string,
    startedAtIso: string
  ): Promise<void> {
    const containerName = `dzhost-bot-${bot.user_id}-${bot.id}`;
    procState.containerName = containerName;

    try {
      await execFileAsync('docker', ['rm', '-f', containerName], { timeout: 4000 });
    } catch {
      // ignore if not present
    }

    const image = bot.language === 'python' ? 'python:3.11-slim' : 'node:22-alpine';
    const cpuQuota = Math.max(0.1, Number((bot.max_cpu_percent / 100).toFixed(2)));
    const innerCmd =
      bot.language === 'python'
        ? `if [ -f requirements.txt ]; then pip install --no-cache-dir -q -r requirements.txt; fi && python -u "${bot.entrypoint}"`
        : `if [ -f package.json ] && [ ! -d node_modules ]; then npm install --omit=dev --silent; fi && node --max-old-space-size=${bot.max_memory_mb} "${bot.entrypoint}"`;

    const dockerArgs = [
      'run',
      '--rm',
      '--name',
      containerName,
      '--memory',
      `${bot.max_memory_mb}m`,
      '--cpus',
      String(cpuQuota),
      '--pids-limit',
      '64',
      '--security-opt',
      'no-new-privileges:true',
      '-v',
      `${workspaceDir}:/bot:rw`,
      '-w',
      '/bot',
      '-e',
      `DISCORD_TOKEN=${discordToken}`,
      '-e',
      `BOT_NAME=${bot.name}`,
      '-e',
      `BOT_ID=${bot.id}`,
      image,
      'sh',
      '-c',
      innerCmd,
    ];

    const child = spawn('docker', dockerArgs, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    procState.child = child;
    procState.pid = child.pid ?? null;

    updateBotRuntimeState(bot.id, {
      status: 'running',
      desiredState: 'running',
      runtimeMode: 'docker',
      pid: child.pid ?? null,
      containerId: containerName,
      startedAt: startedAtIso,
    });

    this.emit({
      type: 'status',
      userId: bot.user_id,
      botId: bot.id,
      status: 'running',
      startedAt: startedAtIso,
      restartCount: bot.restart_count,
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      this.consumeStreamChunk(procState, 'stdout', chunk.toString('utf8'));
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      this.consumeStreamChunk(procState, 'stderr', chunk.toString('utf8'));
    });

    child.on('close', (code, signal) => {
      this.flushStreamBuffers(procState);
      this.handleProcessExit(bot.id, procState, code, signal);
    });
  }

  private consumeStreamChunk(proc: ActiveProcess, stream: 'stdout' | 'stderr', text: string): void {
    const key = stream === 'stdout' ? 'stdoutBuffer' : 'stderrBuffer';
    proc[key] += text;
    const lines = proc[key].split('\n');
    proc[key] = lines.pop() ?? '';
    for (const line of lines) {
      this.logMessage(proc.botId, proc.userId, stream, line);
    }
  }

  private flushStreamBuffers(proc: ActiveProcess): void {
    if (proc.stdoutBuffer.trim()) {
      this.logMessage(proc.botId, proc.userId, 'stdout', proc.stdoutBuffer);
      proc.stdoutBuffer = '';
    }
    if (proc.stderrBuffer.trim()) {
      this.logMessage(proc.botId, proc.userId, 'stderr', proc.stderrBuffer);
      proc.stderrBuffer = '';
    }
  }

  private handleProcessExit(
    botId: number,
    proc: ActiveProcess,
    code: number | null,
    signal: NodeJS.Signals | null
  ): void {
    const latestBot = getBotById(botId);
    proc.child = null;
    proc.pid = null;

    if (proc.stopRequested || !latestBot || latestBot.desired_state !== 'running') {
      this.active.delete(botId);
      updateBotRuntimeState(botId, {
        status: 'stopped',
        desiredState: 'stopped',
        pid: null,
        containerId: null,
        startedAt: null,
      });
      this.logSystem(botId, proc.userId, `[DZ HOST] تم إيقاف البوت (رمز الخروج: ${code ?? signal ?? 0}).`);
      this.emit({
        type: 'status',
        userId: proc.userId,
        botId,
        status: 'stopped',
        startedAt: null,
        restartCount: latestBot?.restart_count ?? 0,
      });
      this.emit({
        type: 'telemetry',
        userId: proc.userId,
        telemetry: {
          botId,
          cpuPercent: 0,
          ramMb: 0,
          uptimeSeconds: 0,
          status: 'stopped',
          runtimeMode: proc.mode,
          pid: null,
        },
      });
      return;
    }

    const ranForMs = Date.now() - proc.startedAtMs;
    if (ranForMs > 60_000) {
      proc.consecutiveCrashes = 0;
    }
    proc.consecutiveCrashes += 1;

    const latestErrText = getBotLogs(botId, 6)
      .filter((l) => l.stream === 'stderr')
      .map((l) => l.message.toLowerCase())
      .join('\n');
    const isFatalConfigError =
      latestErrText.includes('tokeninvalid') ||
      latestErrText.includes('disallowed intents') ||
      latestErrText.includes('improper token');

    const maxAttempts = isFatalConfigError ? 2 : 12;
    if (latestBot.auto_restart !== 1 || (proc.consecutiveCrashes > maxAttempts && ranForMs < 20_000)) {
      this.active.delete(botId);
      updateBotRuntimeState(botId, {
        status: 'error',
        desiredState: 'stopped',
        pid: null,
        containerId: null,
        startedAt: null,
      });
      this.logMessage(
        botId,
        proc.userId,
        'stderr',
        `[DZ HOST] توقف البوت بسبب تكرار الأخطاء (${code ?? signal ?? 'crash'}). راجع السجلات أعلاه ثم أعد التشغيل.`
      );
      this.emit({
        type: 'status',
        userId: proc.userId,
        botId,
        status: 'error',
        startedAt: null,
        restartCount: latestBot.restart_count,
      });
      return;
    }

    const nextRestartCount = latestBot.restart_count + 1;
    const delayMs = Math.min(60_000, 3000 * Math.pow(2, Math.min(proc.consecutiveCrashes - 1, 5)));
    updateBotRuntimeState(botId, {
      status: 'restarting',
      pid: null,
      restartCount: nextRestartCount,
    });
    this.logSystem(
      botId,
      proc.userId,
      `[DZ HOST] توقف البوت بشكل غير متوقع (رمز ${code ?? signal ?? 'unknown'}). إعادة التشغيل التلقائي خلال ${Math.round(delayMs / 1000)} ثانية...`
    );
    this.emit({
      type: 'status',
      userId: proc.userId,
      botId,
      status: 'restarting',
      startedAt: null,
      restartCount: nextRestartCount,
    });

    proc.restartTimer = setTimeout(() => {
      proc.restartTimer = null;
      void this.startBot(botId, true).catch((err) => {
        this.logMessage(botId, proc.userId, 'stderr', `[AUTO-RESTART ERROR] ${err.message}`);
      });
    }, delayMs);
  }

  async stopBot(botId: number): Promise<void> {
    const bot = getBotById(botId);
    if (!bot) throw new Error('البوت غير موجود.');

    updateBotRuntimeState(botId, { desiredState: 'stopped' });
    const proc = this.active.get(botId);

    if (!proc) {
      updateBotRuntimeState(botId, {
        status: 'stopped',
        desiredState: 'stopped',
        pid: null,
        containerId: null,
        startedAt: null,
      });
      this.emit({
        type: 'status',
        userId: bot.user_id,
        botId,
        status: 'stopped',
        startedAt: null,
        restartCount: bot.restart_count,
      });
      return;
    }

    proc.stopRequested = true;
    if (proc.restartTimer) {
      clearTimeout(proc.restartTimer);
      proc.restartTimer = null;
    }

    if (proc.containerName) {
      try {
        await execFileAsync('docker', ['stop', '-t', '3', proc.containerName], { timeout: 6000 });
      } catch {
        // ignore if already exited
      }
    }

    if (proc.child && !proc.child.killed) {
      proc.child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          if (proc.child && !proc.child.killed) {
            proc.child.kill('SIGKILL');
          }
          resolve();
        }, 2500);
        proc.child?.once('close', () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    } else {
      this.active.delete(botId);
      updateBotRuntimeState(botId, {
        status: 'stopped',
        desiredState: 'stopped',
        pid: null,
        containerId: null,
        startedAt: null,
      });
      this.emit({
        type: 'status',
        userId: bot.user_id,
        botId,
        status: 'stopped',
        startedAt: null,
        restartCount: bot.restart_count,
      });
    }
  }

  async restartBot(botId: number): Promise<void> {
    const bot = getBotById(botId);
    if (!bot) throw new Error('البوت غير موجود.');
    this.logSystem(bot.id, bot.user_id, '[DZ HOST] جاري إعادة تشغيل البوت...');
    await this.stopBot(botId);
    await this.startBot(botId, true);
  }

  async deployAndVerifyBot(botId: number): Promise<{
    verifiedRunning: boolean;
    status: BotStatus;
    diagnostic: string | null;
    recentLogs: string[];
  }> {
    const bot = getBotById(botId);
    if (!bot) throw new Error('البوت غير موجود.');

    const beforeLogs = getBotLogs(botId, 1);
    const afterLogId = beforeLogs.length > 0 ? beforeLogs[beforeLogs.length - 1].id : 0;

    try {
      await this.restartBot(botId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        verifiedRunning: false,
        status: 'error',
        diagnostic: msg,
        recentLogs: [],
      };
    }

    await new Promise((resolve) => setTimeout(resolve, 1600));

    const latest = getBotById(botId);
    const proc = this.active.get(botId);
    const freshLogs = getBotLogs(botId, 15).filter((l) => l.id > afterLogId);
    const recentLogs = freshLogs.map((l) => `[${l.stream}] ${l.message}`).slice(-6);
    const joined = recentLogs.join('\n').toLowerCase();

    let diagnostic: string | null = null;
    if (joined.includes('disallowed intents') || joined.includes('used disallowed intents')) {
      diagnostic = 'صلاحية Intents غير مفعّلة في Discord Developer Portal (فعّل Presence / Server Members / Message Content Intent).';
    } else if (
      joined.includes('invalid token') ||
      joined.includes('tokeninvalid') ||
      joined.includes('an invalid token was provided') ||
      joined.includes('improper token')
    ) {
      diagnostic = 'توكن البوت غير صالح أو منتهي؛ حدّث Discord Bot Token من إعدادات البوت.';
    } else if (joined.includes('missing permissions') || joined.includes('50013')) {
      diagnostic = 'صلاحيات البوت في السيرفر غير كافية لتنفيذ العملية المطلوبة.';
    } else if (joined.includes('rate limit') || joined.includes('429')) {
      diagnostic = 'تم رصد تقييد مؤقت (Rate Limit) من Discord API.';
    } else if (joined.includes('cannot find module') || joined.includes('modulenotfounderror')) {
      diagnostic = 'توجد مكتبة مفقودة؛ تحقق من package.json أو requirements.txt.';
    } else if (latest?.status !== 'running') {
      const stderrLine = freshLogs.find((l) => l.stream === 'stderr')?.message;
      diagnostic = stderrLine
        ? `توقف البوت أثناء الإقلاع: ${stderrLine.slice(0, 180)}`
        : 'توقف البوت بعد بدء التشغيل مباشرة؛ راجع وحدة التحكم للتفاصيل.';
    }

    const verifiedRunning = Boolean(
      latest?.status === 'running' && proc?.child && !diagnostic
    );

    return {
      verifiedRunning,
      status: latest?.status ?? 'stopped',
      diagnostic,
      recentLogs,
    };
  }

  private async sampleAllTelemetry(): Promise<void> {
    for (const [botId, proc] of this.active.entries()) {
      if (proc.lastTelemetry.status !== 'running') continue;

      let cpuPercent = 0;
      let ramMb = 0;
      const uptimeSeconds = Math.max(0, Math.floor((Date.now() - proc.startedAtMs) / 1000));

      try {
        if (proc.mode === 'docker' && proc.containerName) {
          const { stdout } = await execFileAsync(
            'docker',
            ['stats', '--no-stream', '--format', '{{.CPUPerc}}|{{.MemUsage}}', proc.containerName],
            { timeout: 1500 }
          );
          const [cpuStr, memStr] = stdout.trim().split('|');
          cpuPercent = parseFloat((cpuStr || '0').replace('%', '')) || 0;
          const memMatch = (memStr || '').match(/([\d.]+)\s*(MiB|GiB|KiB|MB|GB)/i);
          if (memMatch) {
            const val = parseFloat(memMatch[1]);
            const unit = memMatch[2].toLowerCase();
            ramMb = unit.startsWith('g') ? val * 1024 : unit.startsWith('k') ? val / 1024 : val;
          }
        } else if (proc.pid) {
          const { stdout } = await execFileAsync(
            'ps',
            ['-p', String(proc.pid), '-o', '%cpu=,rss='],
            { timeout: 1500 }
          );
          const parts = stdout.trim().split(/\s+/);
          if (parts.length >= 2) {
            cpuPercent = parseFloat(parts[0]) || 0;
            const rssKb = parseFloat(parts[1]) || 0;
            ramMb = Number((rssKb / 1024).toFixed(1));
          }
        }
      } catch {
        // Process may be exiting
      }

      const bot = getBotById(botId);
      if (bot && ramMb > bot.max_memory_mb * 1.15 && proc.mode === 'sandbox') {
        this.logMessage(
          botId,
          proc.userId,
          'stderr',
          `[RESOURCE LIMIT] تجاوز البوت حد الذاكرة (${ramMb.toFixed(1)} MB / ${bot.max_memory_mb} MB). جاري إعادة التشغيل...`
        );
        void this.restartBot(botId);
        continue;
      }

      proc.lastTelemetry = {
        botId,
        cpuPercent: Number(cpuPercent.toFixed(1)),
        ramMb: Number(ramMb.toFixed(1)),
        uptimeSeconds,
        status: 'running',
        runtimeMode: proc.mode,
        pid: proc.pid,
      };

      this.emit({
        type: 'telemetry',
        userId: proc.userId,
        telemetry: proc.lastTelemetry,
      });
    }

    const hostTelemetry = this.collectHostTelemetry();
    this.emit({
      type: 'host_telemetry',
      hostTelemetry,
    });
  }

  async shutdownAll(): Promise<void> {
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }
    if (this.dbHeartbeatInterval) {
      clearInterval(this.dbHeartbeatInterval);
      this.dbHeartbeatInterval = null;
    }
    for (const [, proc] of this.active.entries()) {
      if (proc.restartTimer) clearTimeout(proc.restartTimer);
      proc.stopRequested = true;
      if (proc.mode === 'docker' && proc.containerName) {
        try {
          await execFileAsync('docker', ['stop', '-t', '3', proc.containerName], { timeout: 5000 });
        } catch {
          // ignore
        }
      } else if (proc.child && !proc.child.killed) {
        proc.child.kill('SIGTERM');
      }
    }
    this.active.clear();
  }

  async restartHostEngine(): Promise<void> {
    const runningCount = getBotsToAutoResume().length;
    recordHostUptimeEvent({
      eventType: 'manual_restart',
      message: `تمت إعادة تشغيل محرك الاستضافة يدوياً واستئناف ${runningCount} بوت.`,
      downtimeSeconds: 0,
      resumedBots: runningCount,
    });
    this.isRestartingEngine = true;
    await this.shutdownAll();
    this.initialized = false;
    await new Promise((resolve) => setTimeout(resolve, 400));
    await this.init();
  }
}

export const botSupervisor = new BotSupervisor();
