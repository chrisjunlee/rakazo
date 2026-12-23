import { describe, expect, it } from "vitest";
import {
  formatComputerCpu,
  formatComputerMemory,
  formatComputerStats,
} from "./computer-stats";

describe("computer-stats formatting", () => {
  it("formats gigabytes with one decimal place", () => {
    expect(formatComputerMemory(1_825_361_100)).toBe("1.7 GB");
    expect(formatComputerMemory(1024 * 1024 * 1024)).toBe("1.0 GB");
  });

  it("formats megabytes and zero bytes cleanly", () => {
    expect(formatComputerMemory(512 * 1024 * 1024)).toBe("512 MB");
    expect(formatComputerMemory(0)).toBe("0 MB");
    expect(formatComputerMemory(-5)).toBe("0 MB");
  });

  it("rounds CPU percentage cleanly", () => {
    expect(formatComputerCpu(9.2)).toBe("9%");
    expect(formatComputerCpu(9.6)).toBe("10%");
    expect(formatComputerCpu(0)).toBe("0%");
    expect(formatComputerCpu(-1)).toBe("0%");
  });

  it("returns null for missing stats and formatted strings otherwise", () => {
    expect(formatComputerStats(null)).toBeNull();
    expect(formatComputerStats(undefined)).toBeNull();
    expect(
      formatComputerStats({
        memoryBytes: 1_825_361_100,
        memoryLimitBytes: 3_221_225_472,
        cpuPercent: 9.2,
      }),
    ).toEqual({ memory: "1.7 GB", cpu: "9%" });
  });
});
