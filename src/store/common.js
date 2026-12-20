export const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
export class ServiceError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
