import type { GithubUserId, SessionId } from '../schemas.js';
import type { AuditLogEntryInput } from './session-store-port.js';

export type BrokerOperationState =
  | 'prepared'
  | 'dispatched'
  | 'confirmed'
  | 'uncertain'
  | 'revoked'
  | 'failed';

export interface BrokerOperationRecord {
  readonly opId: string;
  readonly sessionId: SessionId;
  readonly generation: number;
  readonly actorUserId: GithubUserId;
  readonly opType: string;
  readonly state: BrokerOperationState;
  readonly idempotencyKey: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly result?: Readonly<Record<string, unknown>>;
  readonly errorCode?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RecordBrokerOperationInput {
  readonly opId: string;
  readonly sessionId: SessionId;
  readonly generation: number;
  readonly actorUserId: GithubUserId;
  readonly opType: string;
  readonly idempotencyKey: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface StopSerializationResult {
  readonly newGeneration: number;
  readonly revokedOpIds: readonly string[];
  readonly uncertainOpIds: readonly string[];
}

export interface BrokerStorePort {
  recordBrokerOperation(input: RecordBrokerOperationInput): Promise<BrokerOperationRecord>;
  transitionBrokerOperation(
    opId: string,
    fromStates: readonly BrokerOperationState[],
    toState: BrokerOperationState,
    details?: {
      readonly result?: Readonly<Record<string, unknown>>;
      readonly errorCode?: string;
    },
  ): Promise<BrokerOperationRecord>;
  listPendingBrokerOperations(sessionId?: SessionId): Promise<readonly BrokerOperationRecord[]>;
  assertGenerationAndRecordDispatch(
    opId: string,
    sessionId: SessionId,
    expectedGeneration: number,
  ): Promise<BrokerOperationRecord>;
  serializeStopAgainstDispatch(
    sessionId: SessionId,
    actorUserId: GithubUserId,
  ): Promise<StopSerializationResult>;
  appendAuditLog(entry: AuditLogEntryInput): Promise<void>;
}
