import os from "node:os";

export interface HostCapacitySnapshot {
  readonly cpuCount: number;
  readonly totalMemoryBytes: number;
  readonly freeMemoryBytes: number;
  readonly containerMemoryBytes: number;
  readonly reservedHostMemoryBytes: number;
  readonly maxConcurrentRuns: number;
  readonly measuredAt: string;
}

export interface MeasureHostCapacityOptions {
  readonly cpuCount?: number;
  readonly totalMemoryBytes?: number;
  readonly freeMemoryBytes?: number;
  readonly containerMemoryBytes?: number;
  readonly reservedHostMemoryBytes?: number;
  readonly explicitMaxConcurrentRuns?: number;
}

const MIB = 1024 * 1024;
export const DEFAULT_CONTAINER_MEMORY_BYTES = 512 * MIB;
export const DEFAULT_RESERVED_HOST_MEMORY_BYTES = 1536 * MIB; // Reserve 1.5 GiB for OS + Postgres + Node

/**
 * Computes bounded host-wide concurrent run capacity from real CPU and memory measurements
 * rather than a hardcoded constant. Always returns at least 1 so single-run work can proceed.
 */
export function measureHostCapacity(
  options: MeasureHostCapacityOptions = {},
): HostCapacitySnapshot {
  const cpuCount = Math.max(1, Math.floor(options.cpuCount ?? os.cpus().length ?? 1));
  const totalMemoryBytes = Math.max(1, Math.floor(options.totalMemoryBytes ?? os.totalmem()));
  const freeMemoryBytes = Math.max(0, Math.floor(options.freeMemoryBytes ?? os.freemem()));
  const containerMemoryBytes = Math.max(
    128 * MIB,
    Math.floor(options.containerMemoryBytes ?? DEFAULT_CONTAINER_MEMORY_BYTES),
  );
  const reservedHostMemoryBytes = Math.max(
    0,
    Math.floor(options.reservedHostMemoryBytes ?? DEFAULT_RESERVED_HOST_MEMORY_BYTES),
  );

  // Leave 1 CPU core for Node + Postgres when multiple cores exist.
  const cpuBudget = Math.max(1, cpuCount > 1 ? cpuCount - 1 : 1);
  // Use available memory above host reservation, bounded by total memory minus reservation.
  const usableMemoryBytes = Math.max(
    0,
    Math.min(totalMemoryBytes - reservedHostMemoryBytes, Math.max(freeMemoryBytes, totalMemoryBytes - reservedHostMemoryBytes)),
  );
  const memoryBudget = Math.max(1, Math.floor(usableMemoryBytes / containerMemoryBytes));

  const computed = Math.max(1, Math.min(cpuBudget, memoryBudget));
  const maxConcurrentRuns =
    options.explicitMaxConcurrentRuns !== undefined &&
    Number.isInteger(options.explicitMaxConcurrentRuns) &&
    options.explicitMaxConcurrentRuns >= 1
      ? Math.min(options.explicitMaxConcurrentRuns, computed)
      : computed;

  return {
    cpuCount,
    totalMemoryBytes,
    freeMemoryBytes,
    containerMemoryBytes,
    reservedHostMemoryBytes,
    maxConcurrentRuns,
    measuredAt: new Date().toISOString(),
  };
}
