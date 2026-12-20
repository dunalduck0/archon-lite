export interface ModelContext {
  send(prompt: string, signal: AbortSignal): Promise<string>;
  retire(): Promise<void>;
}

export interface ModelAdapter {
  open(signal: AbortSignal): Promise<ModelContext>;
}

export interface ModelOpening {
  ready: Promise<ModelContext>;
  /**
   * Local proof for this process lifetime only. Rejects permanently if unproven.
   * Deadline uses performance.now(); it can shorten but never extend the five-second budget.
   */
  retire(deadline?: number): Promise<void>;
}

export interface RetirableModelAdapter extends ModelAdapter {
  beginOpen(signal: AbortSignal): ModelOpening;
}

export class ModelUnavailable extends Error {}

export class ModelCleanupFailed extends ModelUnavailable {
  override name = 'ModelCleanupFailed';
}
