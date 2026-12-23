import type { ComputerStats } from "@rakazo/contracts";

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

export function formatComputerMemory(memoryBytes: number): string {
  const safe = Number.isFinite(memoryBytes) && memoryBytes > 0 ? memoryBytes : 0;
  if (safe >= GIB) {
    return `${(safe / GIB).toFixed(1)} GB`;
  }
  return `${Math.round(safe / MIB)} MB`;
}

export function formatComputerCpu(cpuPercent: number): string {
  const safe = Number.isFinite(cpuPercent) && cpuPercent > 0 ? cpuPercent : 0;
  return `${Math.round(safe)}%`;
}

export function formatComputerStats(
  stats: ComputerStats | null | undefined,
): { memory: string; cpu: string } | null {
  if (!stats) return null;
  return {
    memory: formatComputerMemory(stats.memoryBytes),
    cpu: formatComputerCpu(stats.cpuPercent),
  };
}
