import os from 'node:os';
import { ServiceError } from '../store/common.js';

const memoryPerRun = 256 * 1024 * 1024;
const unavailable = () => new ServiceError(503, 'Host execution capacity could not be measured.');

export function measuredCapacity() {
  const cpu = os.availableParallelism?.();
  const memory = os.freemem();
  if (!Number.isSafeInteger(cpu) || cpu < 1 || !Number.isSafeInteger(memory) || memory < 1) throw unavailable();
  return Math.max(1, Math.min(cpu, Math.floor(memory / memoryPerRun)));
}

export class Capacity {
  constructor(measure = measuredCapacity) { this.measure = measure; this.running = new Set(); }
  limit() {
    const limit = this.measure();
    if (!Number.isSafeInteger(limit) || limit < 1) throw unavailable();
    return limit;
  }
  acquire(key) {
    if (this.running.has(key)) return true;
    if (this.running.size >= this.limit()) return false;
    this.running.add(key); return true;
  }
  release(key) { this.running.delete(key); }
}
