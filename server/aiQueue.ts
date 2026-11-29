import crypto from 'node:crypto';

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

export class AiQueueError extends Error {
  public readonly statusCode: number;
  public readonly retryAfterSeconds: number;

  constructor(statusCode: number, message: string, retryAfterSeconds = 5) {
    super(message);
    this.name = 'AiQueueError';
    this.statusCode = statusCode;
    this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  }
}

interface KeyHealth {
  key: string;
  activeRequests: number;
  totalRequests: number;
  consecutiveFailures: number;
  cooldownUntilMs: number;
}

class AiKeyPool {
  private lastEnvSignature = '';
  private entries: KeyHealth[] = [];
  private rrCursor = 0;

  private syncFromEnv(): void {
    const rawMulti = process.env.GEMINI_API_KEYS || '';
    const rawSingle = process.env.GEMINI_API_KEY || '';
    const sig = `${rawMulti}::${rawSingle}`;
    if (sig === this.lastEnvSignature) return;
    this.lastEnvSignature = sig;

    const candidates = [
      ...rawMulti.split(/[\s,;]+/g),
      rawSingle.trim(),
    ]
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== 'MY_GEMINI_API_KEY');

    const uniqueKeys: string[] = [];
    const seen = new Set<string>();
    for (const key of candidates) {
      if (!seen.has(key)) {
        seen.add(key);
        uniqueKeys.push(key);
      }
    }

    const oldMap = new Map(this.entries.map((e) => [e.key, e]));
    this.entries = uniqueKeys.map((key) => {
      const existing = oldMap.get(key);
      if (existing) return existing;
      return {
        key,
        activeRequests: 0,
        totalRequests: 0,
        consecutiveFailures: 0,
        cooldownUntilMs: 0,
      };
    });
  }

  public getStats(): { total: number; healthy: number } {
    this.syncFromEnv();
    const now = Date.now();
    const healthy = this.entries.filter((e) => e.cooldownUntilMs <= now).length;
    return { total: this.entries.length, healthy };
  }

  public acquireKey(excludeIndices?: Set<number>): {
    index: number;
    apiKey: string;
    release: () => void;
  } {
    this.syncFromEnv();
    if (this.entries.length === 0) {
      throw new Error('مفتاح Gemini API غير مُعدّ في إعدادات الخادم (GEMINI_API_KEY).');
    }

    const now = Date.now();
    const count = this.entries.length;
    let bestIndex = -1;
    let bestScore = Number.POSITIVE_INFINITY;

    for (let offset = 0; offset < count; offset++) {
      const idx = (this.rrCursor + offset) % count;
      if (excludeIndices?.has(idx) && count > (excludeIndices?.size ?? 0)) {
        continue;
      }
      const entry = this.entries[idx];
      const inCooldown = entry.cooldownUntilMs > now;
      const cooldownPenalty = inCooldown ? (entry.cooldownUntilMs - now) * 1000 : 0;
      const score = cooldownPenalty + entry.activeRequests * 100 + offset;
      if (score < bestScore) {
        bestScore = score;
        bestIndex = idx;
      }
    }

    if (bestIndex < 0) {
      bestIndex = this.rrCursor % count;
    }

    this.rrCursor = (bestIndex + 1) % count;
    const chosen = this.entries[bestIndex];
    chosen.activeRequests += 1;
    chosen.totalRequests += 1;

    let released = false;
    return {
      index: bestIndex,
      apiKey: chosen.key,
      release: () => {
        if (released) return;
        released = true;
        chosen.activeRequests = Math.max(0, chosen.activeRequests - 1);
      },
    };
  }

  public markSuccess(index: number): void {
    const entry = this.entries[index];
    if (!entry) return;
    entry.consecutiveFailures = 0;
    entry.cooldownUntilMs = 0;
  }

  public markTransientFailure(index: number, retryAfterMs?: number): void {
    const entry = this.entries[index];
    if (!entry) return;
    entry.consecutiveFailures += 1;
    const backoff = Math.min(60_000, 4_000 * 2 ** Math.min(4, entry.consecutiveFailures - 1));
    const duration = retryAfterMs && retryAfterMs > 0 ? Math.min(90_000, retryAfterMs) : backoff;
    entry.cooldownUntilMs = Date.now() + duration;
  }
}

export const aiKeyPool = new AiKeyPool();

interface QueuedWaiter {
  id: string;
  userId: number;
  enqueuedAtMs: number;
  resolve: () => void;
  reject: (err: Error) => void;
}

export type AiJobStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface AiBackgroundJobRecord<T = unknown> {
  id: string;
  userId: number;
  status: AiJobStatus;
  createdAtMs: number;
  startedAtMs: number | null;
  completedAtMs: number | null;
  result?: T;
  error?: string;
  errorStatus?: number;
}

export interface AiJobPublicView<T = unknown> {
  jobId: string;
  status: AiJobStatus;
  position: number;
  capacity: AiCapacitySnapshot;
  result?: T;
  error?: string;
  errorStatus?: number;
}

class AiTrafficCoordinator {
  private readonly maxConcurrent = Math.max(1, Number(process.env.AI_MAX_CONCURRENT || 24));
  private readonly maxQueue = Math.max(20, Number(process.env.AI_MAX_QUEUE || 5000));
  private readonly userMaxConcurrent = Math.max(
    1,
    Number(process.env.AI_USER_MAX_CONCURRENT || 4)
  );
  private readonly userRatePerMin = Math.max(
    5,
    Number(process.env.AI_USER_RATE_PER_MIN || 40)
  );
  private readonly cacheTtlMs = 120_000;
  private readonly cacheMaxEntries = 500;
  private readonly jobRetentionMs = 10 * 60_000;
  private readonly maxStoredJobs = 10_000;

  private globalActive = 0;
  private totalQueued = 0;
  private userActive = new Map<number, number>();
  private userQueues = new Map<number, QueuedWaiter[]>();
  private userRing: number[] = [];
  private ringCursor = 0;

  private userRateWindows = new Map<number, number[]>();
  private cache = new Map<string, { value: unknown; expiresAtMs: number }>();
  private inFlight = new Map<string, Promise<unknown>>();
  private jobs = new Map<string, AiBackgroundJobRecord>();

  private cacheHits = 0;
  private coalescedHits = 0;
  private totalProcessed = 0;
  private totalRejected = 0;
  private recentOutcomes: boolean[] = [];

  // Syntax-check child process semaphore (protects OS from fork-bombs under heavy load)
  private syntaxActive = 0;
  private readonly syntaxMaxConcurrent = 8;
  private syntaxWaiters: Array<() => void> = [];

  constructor() {
    const pruneTimer = setInterval(() => this.pruneExpiredState(), 60_000);
    pruneTimer.unref();
  }

  public async runWithSyntaxSemaphore<T>(fn: () => Promise<T>): Promise<T> {
    if (this.syntaxActive >= this.syntaxMaxConcurrent) {
      await new Promise<void>((resolve) => this.syntaxWaiters.push(resolve));
    }
    this.syntaxActive += 1;
    try {
      return await fn();
    } finally {
      this.syntaxActive = Math.max(0, this.syntaxActive - 1);
      const next = this.syntaxWaiters.shift();
      if (next) next();
    }
  }

  public getCapacitySnapshot(): AiCapacitySnapshot {
    const keyStats = aiKeyPool.getStats();
    const recentFailures = this.recentOutcomes.filter((ok) => !ok).length;
    const circuitState =
      this.recentOutcomes.length >= 6 && recentFailures / this.recentOutcomes.length >= 0.5
        ? 'degraded'
        : 'closed';

    return {
      activeWorkers: this.globalActive,
      maxConcurrent: this.maxConcurrent,
      queuedJobs: this.totalQueued,
      maxQueue: this.maxQueue,
      keyPoolSize: keyStats.total,
      healthyKeys: keyStats.healthy,
      cacheEntries: this.cache.size,
      cacheHits: this.cacheHits,
      coalescedHits: this.coalescedHits,
      totalProcessed: this.totalProcessed,
      totalRejected: this.totalRejected,
      circuitState,
    };
  }

  private recordOutcome(ok: boolean): void {
    this.recentOutcomes.push(ok);
    if (this.recentOutcomes.length > 20) {
      this.recentOutcomes.shift();
    }
  }

  private assertAndRecordUserRate(userId: number): void {
    const now = Date.now();
    const windowStart = now - 60_000;
    const prev = this.userRateWindows.get(userId) || [];
    const recent = prev.filter((ts) => ts > windowStart);

    if (recent.length >= this.userRatePerMin) {
      this.userRateWindows.set(userId, recent);
      this.totalRejected += 1;
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + 60_000 - now) / 1000));
      throw new AiQueueError(
        429,
        `تم إرسال طلبات كثيرة من حسابك في دقيقة واحدة؛ حاول مجدداً خلال ${retryAfterSec} ثانية.`,
        retryAfterSec
      );
    }

    recent.push(now);
    this.userRateWindows.set(userId, recent);
  }

  private getCachedResult<T>(cacheKey: string): T | undefined {
    const entry = this.cache.get(cacheKey);
    if (!entry) return undefined;
    if (entry.expiresAtMs <= Date.now()) {
      this.cache.delete(cacheKey);
      return undefined;
    }
    // Refresh LRU order
    this.cache.delete(cacheKey);
    this.cache.set(cacheKey, entry);
    this.cacheHits += 1;
    this.totalProcessed += 1;
    return entry.value as T;
  }

  private setCachedResult(cacheKey: string, value: unknown): void {
    if (this.cache.size >= this.cacheMaxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(cacheKey, {
      value,
      expiresAtMs: Date.now() + this.cacheTtlMs,
    });
  }

  private canStartForUser(userId: number): boolean {
    if (this.globalActive >= this.maxConcurrent) return false;
    const currentForUser = this.userActive.get(userId) || 0;
    return currentForUser < this.userMaxConcurrent;
  }

  private acquireSlot(userId: number, jobId?: string): Promise<() => void> {
    if (this.canStartForUser(userId) && this.totalQueued === 0) {
      this.globalActive += 1;
      this.userActive.set(userId, (this.userActive.get(userId) || 0) + 1);
      return Promise.resolve(() => this.releaseSlot(userId));
    }

    if (this.totalQueued >= this.maxQueue) {
      this.totalRejected += 1;
      return Promise.reject(
        new AiQueueError(
          503,
          'الخادم يشهد ذروة ضغط عالية جداً حالياً؛ يرجى إعادة المحاولة بعد ثوانٍ قليلة.',
          5
        )
      );
    }

    return new Promise<() => void>((resolve, reject) => {
      const waiter: QueuedWaiter = {
        id: jobId || crypto.randomUUID(),
        userId,
        enqueuedAtMs: Date.now(),
        resolve: () => resolve(() => this.releaseSlot(userId)),
        reject,
      };

      let bucket = this.userQueues.get(userId);
      if (!bucket) {
        bucket = [];
        this.userQueues.set(userId, bucket);
        this.userRing.push(userId);
      }
      bucket.push(waiter);
      this.totalQueued += 1;
      this.dispatchNext();
    });
  }

  private releaseSlot(userId: number): void {
    this.globalActive = Math.max(0, this.globalActive - 1);
    const prevUser = this.userActive.get(userId) || 0;
    if (prevUser <= 1) {
      this.userActive.delete(userId);
    } else {
      this.userActive.set(userId, prevUser - 1);
    }
    this.dispatchNext();
  }

  private dispatchNext(): void {
    while (this.globalActive < this.maxConcurrent && this.totalQueued > 0 && this.userRing.length > 0) {
      let dispatchedInPass = false;
      const len = this.userRing.length;

      for (let i = 0; i < len; i++) {
        if (this.userRing.length === 0) break;
        const idx = this.ringCursor % this.userRing.length;
        const uid = this.userRing[idx];
        const bucket = this.userQueues.get(uid);

        if (!bucket || bucket.length === 0) {
          this.userQueues.delete(uid);
          this.userRing.splice(idx, 1);
          if (idx < this.ringCursor && this.ringCursor > 0) {
            this.ringCursor--;
          }
          continue;
        }

        const currentUserActive = this.userActive.get(uid) || 0;
        if (currentUserActive < this.userMaxConcurrent) {
          const waiter = bucket.shift()!;
          this.totalQueued = Math.max(0, this.totalQueued - 1);

          if (bucket.length === 0) {
            this.userQueues.delete(uid);
            this.userRing.splice(idx, 1);
          } else {
            this.ringCursor = (idx + 1) % this.userRing.length;
          }

          this.globalActive += 1;
          this.userActive.set(uid, currentUserActive + 1);
          waiter.resolve();
          dispatchedInPass = true;
          break;
        } else {
          this.ringCursor = (idx + 1) % this.userRing.length;
        }
      }

      if (!dispatchedInPass) {
        break;
      }
    }
  }

  public getQueuePosition(jobId: string): number {
    let rank = 1;
    // Estimate fair round-robin order position
    const allBuckets = Array.from(this.userQueues.values());
    const maxLen = allBuckets.reduce((acc, b) => Math.max(acc, b.length), 0);
    for (let depth = 0; depth < maxLen; depth++) {
      for (const bucket of allBuckets) {
        const item = bucket[depth];
        if (!item) continue;
        if (item.id === jobId) return rank;
        rank++;
      }
    }
    return 0;
  }

  public async execute<T>(params: {
    userId: number;
    cacheKey?: string | null;
    skipRateLimit?: boolean;
    jobId?: string;
    onStarted?: () => void;
    task: () => Promise<T>;
  }): Promise<T> {
    if (!params.skipRateLimit) {
      this.assertAndRecordUserRate(params.userId);
    }

    if (params.cacheKey) {
      const cached = this.getCachedResult<T>(params.cacheKey);
      if (cached !== undefined) {
        return cached;
      }

      const existingPromise = this.inFlight.get(params.cacheKey);
      if (existingPromise) {
        this.coalescedHits += 1;
        this.totalProcessed += 1;
        return (await existingPromise) as T;
      }
    }

    const runPromise = (async () => {
      const release = await this.acquireSlot(params.userId, params.jobId);
      params.onStarted?.();
      try {
        const res = await params.task();
        this.totalProcessed += 1;
        this.recordOutcome(true);
        if (params.cacheKey) {
          this.setCachedResult(params.cacheKey, res);
        }
        return res;
      } catch (err) {
        this.recordOutcome(false);
        throw err;
      } finally {
        release();
      }
    })();

    if (params.cacheKey) {
      this.inFlight.set(params.cacheKey, runPromise);
      void runPromise.finally(() => {
        if (this.inFlight.get(params.cacheKey!) === runPromise) {
          this.inFlight.delete(params.cacheKey!);
        }
      });
    }

    return runPromise;
  }

  public submitBackgroundJob<T>(params: {
    userId: number;
    cacheKey?: string | null;
    task: () => Promise<T>;
  }): AiJobPublicView<T> {
    // Rate-limit & capacity check happens synchronously before admitting background job
    this.assertAndRecordUserRate(params.userId);

    if (this.totalQueued >= this.maxQueue) {
      this.totalRejected += 1;
      throw new AiQueueError(
        503,
        'قائمة الانتظار ممتلئة حالياً بسبب الضغط العالي؛ يرجى المحاولة بعد ثوانٍ.',
        5
      );
    }

    // Immediate cache hit -> return completed job record without queuing
    if (params.cacheKey) {
      const cached = this.getCachedResult<T>(params.cacheKey);
      if (cached !== undefined) {
        const id = crypto.randomUUID();
        const now = Date.now();
        const record: AiBackgroundJobRecord<T> = {
          id,
          userId: params.userId,
          status: 'completed',
          createdAtMs: now,
          startedAtMs: now,
          completedAtMs: now,
          result: cached,
        };
        this.storeJobRecord(record);
        return {
          jobId: id,
          status: 'completed',
          position: 0,
          capacity: this.getCapacitySnapshot(),
          result: cached,
        };
      }
    }

    const jobId = crypto.randomUUID();
    const record: AiBackgroundJobRecord<T> = {
      id: jobId,
      userId: params.userId,
      status: 'queued',
      createdAtMs: Date.now(),
      startedAtMs: null,
      completedAtMs: null,
    };
    this.storeJobRecord(record);

    void this.execute<T>({
      userId: params.userId,
      cacheKey: params.cacheKey,
      skipRateLimit: true,
      jobId,
      onStarted: () => {
        record.status = 'running';
        record.startedAtMs = Date.now();
      },
      task: params.task,
    })
      .then((res) => {
        record.status = 'completed';
        record.completedAtMs = Date.now();
        record.result = res;
      })
      .catch((err) => {
        record.status = 'failed';
        record.completedAtMs = Date.now();
        record.error = err instanceof Error ? err.message : 'تعذر تنفيذ طلب الذكاء الاصطناعي.';
        record.errorStatus = err instanceof AiQueueError ? err.statusCode : 400;
      });

    return {
      jobId,
      status: record.status,
      position: record.status === 'queued' ? this.getQueuePosition(jobId) : 0,
      capacity: this.getCapacitySnapshot(),
    };
  }

  public getJobForUser(jobId: string, userId: number): AiJobPublicView | null {
    const job = this.jobs.get(jobId);
    if (!job || job.userId !== userId) return null;
    return {
      jobId: job.id,
      status: job.status,
      position: job.status === 'queued' ? this.getQueuePosition(job.id) : 0,
      capacity: this.getCapacitySnapshot(),
      ...(job.status === 'completed' ? { result: job.result } : {}),
      ...(job.status === 'failed'
        ? { error: job.error, errorStatus: job.errorStatus ?? 400 }
        : {}),
    };
  }

  private storeJobRecord(record: AiBackgroundJobRecord): void {
    if (this.jobs.size >= this.maxStoredJobs) {
      const oldestKey = this.jobs.keys().next().value;
      if (oldestKey !== undefined) {
        this.jobs.delete(oldestKey);
      }
    }
    this.jobs.set(record.id, record);
  }

  private pruneExpiredState(): void {
    const now = Date.now();
    for (const [k, entry] of this.cache.entries()) {
      if (entry.expiresAtMs <= now) {
        this.cache.delete(k);
      }
    }
    for (const [uid, timestamps] of this.userRateWindows.entries()) {
      const fresh = timestamps.filter((ts) => ts > now - 60_000);
      if (fresh.length === 0) {
        this.userRateWindows.delete(uid);
      } else {
        this.userRateWindows.set(uid, fresh);
      }
    }
    for (const [jid, job] of this.jobs.entries()) {
      if (job.completedAtMs !== null && now - job.completedAtMs > this.jobRetentionMs) {
        this.jobs.delete(jid);
      }
    }
  }
}

export const aiCoordinator = new AiTrafficCoordinator();

export function buildStatelessAiCacheKey(params: {
  thinkingMode: string;
  prompt: string;
}): string {
  const normalized = params.prompt.trim().toLowerCase().replace(/\s+/g, ' ');
  return crypto
    .createHash('sha256')
    .update(`${params.thinkingMode}:${normalized}`)
    .digest('hex');
}
