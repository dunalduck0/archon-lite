import type {
  GithubRepoId,
  GithubUserId,
  PrReadinessState,
  SessionId,
} from '../../shared/index.js';
import type { AuditLogEntryInput } from './session-store-port.js';

export type PrWatchMode = 'notify_only' | 'autonomous_repair';

export interface PrWatchRecord {
  readonly watchId: string;
  readonly sessionId: SessionId;
  readonly githubRepoId: GithubRepoId;
  readonly repoFullName: string;
  readonly prNumber: number;
  readonly mode: PrWatchMode;
  readonly actorUserId: GithubUserId;
  readonly nextPollAt: string;
  readonly maxCausalAutonomyBudget: number;
  readonly active: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpsertPrWatchInput {
  readonly sessionId: SessionId;
  readonly githubRepoId: GithubRepoId;
  readonly repoFullName: string;
  readonly prNumber: number;
  readonly mode: PrWatchMode;
  readonly actorUserId: GithubUserId;
  readonly nextPollAt: string;
  readonly maxCausalAutonomyBudget?: number;
  readonly active?: boolean;
}

export interface PrObservationInput {
  readonly watchId: string;
  readonly sessionId: SessionId;
  readonly readinessState: PrReadinessState;
  readonly headSha: string;
  readonly summary: string;
  readonly observedAt: string;
}

export interface PrObservationRecord extends PrObservationInput {
  readonly observationId: string;
}

export type DeliveryStatus = 'pending' | 'delivered' | 'failed' | 'dead_letter';

export interface PendingDeliveryRecord {
  readonly deliveryId: string;
  readonly deliveryKey: string;
  readonly sessionId: SessionId;
  readonly watchId?: string;
  readonly actorUserId: GithubUserId;
  readonly kind: 'pr_notification' | 'autonomous_repair' | 'wake_timer';
  readonly payload: Readonly<Record<string, unknown>>;
  readonly status: DeliveryStatus;
  readonly attempts: number;
  readonly nextRetryAt: string;
  readonly lastError?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface EnqueueDeliveryInput {
  readonly deliveryKey: string;
  readonly sessionId: SessionId;
  readonly watchId?: string;
  readonly actorUserId: GithubUserId;
  readonly kind: 'pr_notification' | 'autonomous_repair' | 'wake_timer';
  readonly payload: Readonly<Record<string, unknown>>;
  readonly nextRetryAt: string;
}

export interface WakeTimerRecord {
  readonly timerId: string;
  readonly sessionId: SessionId;
  readonly actorUserId: GithubUserId;
  readonly runAt: string;
  readonly reason: string;
  readonly firedAt: string | null;
  readonly createdAt: string;
}

export interface HttpCacheEntry {
  readonly cacheKey: string;
  readonly etag: string;
  readonly payloadJson: unknown;
  readonly updatedAt: string;
}

export interface AutonomyBudgetStatus {
  readonly sessionId: SessionId;
  readonly consumed: number;
  readonly limit: number;
  readonly remaining: number;
}

export interface PrClockStorePort {
  upsertPrWatch(input: UpsertPrWatchInput): Promise<PrWatchRecord>;
  listDuePrWatches(nowIso: string, limit: number): Promise<readonly PrWatchRecord[]>;
  recordPrObservation(input: PrObservationInput): Promise<PrObservationRecord>;
  enqueueDelivery(input: EnqueueDeliveryInput): Promise<PendingDeliveryRecord>;
  claimDueDeliveries(nowIso: string, limit: number): Promise<readonly PendingDeliveryRecord[]>;
  markDeliveryResult(
    deliveryId: string,
    result: {
      readonly attempt: number;
      readonly status: DeliveryStatus;
      readonly nextRetryAt?: string;
      readonly lastError?: string;
    },
  ): Promise<void>;
  scheduleWakeTimer(input: {
    readonly sessionId: SessionId;
    readonly actorUserId: GithubUserId;
    readonly runAt: string;
    readonly reason: string;
  }): Promise<WakeTimerRecord>;
  claimDueWakeTimers(nowIso: string, limit: number): Promise<readonly WakeTimerRecord[]>;
  getHttpCacheEntry(cacheKey: string): Promise<HttpCacheEntry | null>;
  putHttpCacheEntry(entry: Omit<HttpCacheEntry, 'updatedAt'>): Promise<void>;
  readAutonomyBudget(sessionId: SessionId): Promise<AutonomyBudgetStatus>;
  appendAuditLog(entry: AuditLogEntryInput): Promise<void>;
}
