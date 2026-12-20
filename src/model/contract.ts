export interface ModelContext {
  send(prompt: string, signal: AbortSignal): Promise<string>;
  retire(): Promise<void>;
}

export interface ModelAdapter {
  open(signal: AbortSignal): Promise<ModelContext>;
}

export class ModelUnavailable extends Error {}
