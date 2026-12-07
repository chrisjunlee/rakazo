import type { ComputerStats, ComputerStatus } from "@rakazo/contracts";
import { Tooltip, TooltipContent, TooltipTrigger } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useSpaceQueries } from "../../../lib/query/query";

const GIB = 1024 ** 3;
const METER_SEGMENTS = 10;

/** Green while there is room, amber when it is getting full, red when it is about to run out. */
export function usageTone(share: number): string {
  if (share >= 0.85) return "text-destructive";
  return share >= 0.6 ? "text-warning" : "text-success";
}

function segmentFill(share: number): string {
  if (share >= 0.85) return "bg-destructive";
  return share >= 0.6 ? "bg-warning" : "bg-success";
}

function SegmentedBar({ share }: { share: number }) {
  const clamped = Math.max(0, Math.min(1, share));
  const filled = clamped > 0 ? Math.max(1, Math.round(clamped * METER_SEGMENTS)) : 0;
  const tone = segmentFill(clamped);
  return (
    <span className="inline-flex items-center gap-0.5" aria-hidden="true">
      {Array.from({ length: METER_SEGMENTS }, (_, idx) => (
        <span
          key={idx}
          className={`h-2.5 w-1 rounded-[1px] ${idx < filled ? tone : "bg-background/25"}`}
        />
      ))}
    </span>
  );
}

export function usageReadings({ memoryBytes, memoryLimitBytes, cpuPercent }: ComputerStats) {
  return [
    {
      label: "RAM",
      value: `${Math.round((memoryBytes / GIB) * 10) / 10} GB`,
      tone: usageTone(memoryBytes / memoryLimitBytes),
    },
    { label: "CPU", value: `${cpuPercent}%`, tone: usageTone(cpuPercent / 100) },
  ];
}

/**
 * Compact inline RAM and CPU chips shown next to the bot name, with a segmented meter breakdown on
 * hover. Read when the panel opens, the window is focused, and the computer starts.
 */
export function BotUsageLine({
  botId,
  computer,
}: {
  botId: string;
  computer: ComputerStatus | null;
}) {
  const running = computer?.botId === botId && computer.state === "running";
  const queries = useSpaceQueries();
  const { data } = useQuery({
    ...queries.computer.stats.queryOptions({ input: { botId } }),
    enabled: running,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    retry: false,
  });
  if (!running || !data) return null;

  const limitGb = Math.round((data.memoryLimitBytes / GIB) * 10) / 10;
  const usedGb = Math.round((data.memoryBytes / GIB) * 10) / 10;
  const ramShare = data.memoryBytes / data.memoryLimitBytes;
  const cpuShare = data.cpuPercent / 100;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-testid="bot-usage"
            title={`This bot's computer. Memory ${usedGb} / ${limitGb} GB, CPU ${data.cpuPercent}%.`}
            className="inline-flex flex-wrap items-center gap-1.5 text-label tabular-nums outline-none"
          />
        }
      >
        {usageReadings(data).map((reading) => (
          <span
            key={reading.label}
            className="inline-flex items-center gap-1 rounded-md bg-muted/70 px-1.5 py-0.5 ring-1 ring-border/50"
          >
            <span className="text-muted-foreground">{reading.label}</span>
            <span className={`font-medium ${reading.tone}`}>{reading.value}</span>
          </span>
        ))}
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex-col items-stretch gap-1.5 px-3 py-2">
        <div className="flex items-center justify-between gap-3 tabular-nums">
          <span className="opacity-75">RAM</span>
          <SegmentedBar share={ramShare} />
          <span className="font-medium">
            {usedGb} / {limitGb} GB
          </span>
        </div>
        <div className="flex items-center justify-between gap-3 tabular-nums">
          <span className="opacity-75">CPU</span>
          <SegmentedBar share={cpuShare} />
          <span className="font-medium">{data.cpuPercent}%</span>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}
