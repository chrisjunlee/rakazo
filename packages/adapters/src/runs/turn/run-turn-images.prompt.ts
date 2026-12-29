import type { MessageBlock } from "@rakazo/contracts";
import { isModelImageBlock } from "@rakazo/contracts";

export const TURN_ATTACHMENT_UNAVAILABLE =
  "An attachment in this message could not be loaded. Tell the user the attachment was unavailable and do not guess its contents.";

export const STEERING_ATTACHMENT_UNAVAILABLE = TURN_ATTACHMENT_UNAVAILABLE;

export function missingTurnImagesInstruction(
  blocks: MessageBlock[] | undefined,
  images: { length: number } | undefined,
): string {
  const expected = blocks?.filter(isModelImageBlock).length ?? 0;
  const loaded = images?.length ?? 0;
  return expected > 0 && loaded < expected ? TURN_ATTACHMENT_UNAVAILABLE : "";
}

export function unavailableImageMarker(name: string): string {
  return `[image: ${name} (unavailable)]`;
}

export function stagedTurnImagesInstruction(input: {
  stagedImageCount: number;
  inlineLimit: number;
  canDelegate: boolean;
  recommendedBatchSize: number;
  maxParallelSubagents: number;
  computerAvailable: boolean;
}): string {
  const header = `${input.stagedImageCount} images from this turn were staged in artifact storage rather than inlined into your prompt (inline limit: ${input.inlineLimit}). They are NOT missing: do not tell the user attachments were unavailable and do not guess their contents.`;
  if (input.canDelegate) {
    const batchRange = input.recommendedBatchSize > 1 ? `1–${input.recommendedBatchSize}` : "1";
    return `${header} Process them by fanning out parallel run_subagent calls using attachment_indices or attachment_ids from the "Turn attachments" list above, grouping images into batches of ${batchRange} images per subagent (keep at most ${input.maxParallelSubagents} subagents running at once; if more batches are needed, launch the first ${input.maxParallelSubagents} batches now and dispatch remaining batches after results return). Do not wake the computer to inspect staged images directly when vision subagents can inspect them. After dispatching the parallel run_subagent calls, end this turn with a brief 1-line acknowledgment; results will coalesce automatically.`;
  }
  if (input.computerAvailable) {
    return `${header} Inspect the staged images from their listed workspace paths under attachments/ using computer tools before answering questions about their contents.`;
  }
  return `${header} Ask the user to split the images into smaller batches of at most ${input.inlineLimit} images per message.`;
}
