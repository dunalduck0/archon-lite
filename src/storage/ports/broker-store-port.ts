import type { GenerationLease, GithubUserId, ReviewInputManifest, SessionId } from '../../shared/index.js';
import type { AuditLogEntryInput, SessionEventRecord } from './session-store-port.js';

/** The broker supplies fresh GitHub observations, never inferred session state. */
export type BrokerToolCall =
  | { readonly tool: 'comment'; readonly toolCallId: string; readonly issueNumber: number }
  | {
      readonly tool: 'publish';
      readonly toolCallId: string;
      readonly manifest: ReviewInputManifest;
      readonly observedBaseSha: string;
      readonly observedFeatureSha: string | null;
    };

export interface BrokerStorePort {
  /** Commit a single tool call before sending. An absent result is never permission to replay. */
  assertGenerationAndRecordDispatch(lease: GenerationLease, input: BrokerToolCall): Promise<SessionEventRecord>;
  serializeStopAgainstDispatch(
    sessionId: SessionId,
    actorUserId: GithubUserId,
  ): Promise<{ readonly newGeneration: number }>;
  appendAuditLog(entry: AuditLogEntryInput): Promise<void>;
}
