import type { Bot } from "@rakazo/contracts";
import { useEffect, useMemo, useState } from "react";
import type { MultiviewSpaceConfig } from "./multiview-state";
import {
  MULTIVIEW_MIN_TILES,
  multiviewHighlightedBotIds,
  readMultiviewConfig,
  resolveMultiviewTileIds,
  writeMultiviewConfig,
} from "./multiview-state";

/**
 * The Space's Multiview layout, held by the shell so the sidebar can highlight the bots the
 * workspace shows as well as the workspace itself.
 */
export function useMultiviewTiles({
  spaceId,
  bots,
  activeBotId,
  open,
}: {
  spaceId: string;
  bots: Bot[];
  activeBotId: string | undefined;
  open: boolean;
}) {
  const [config, setConfig] = useState<MultiviewSpaceConfig>(() => readMultiviewConfig(spaceId));

  useEffect(() => {
    setConfig(readMultiviewConfig(spaceId));
  }, [spaceId]);

  const tileIds = useMemo(
    () => resolveMultiviewTileIds(config.tileBotIds, bots, activeBotId),
    [config.tileBotIds, bots, activeBotId],
  );

  // Tiles filled in automatically are kept, so reopening from another chat shows the same ones.
  useEffect(() => {
    // A roster from the Space just left must not be saved as this one's.
    const ownRoster = tileIds.every((id) =>
      bots.some((bot) => bot.id === id && bot.spaceId === spaceId),
    );
    if (!open || tileIds.length < MULTIVIEW_MIN_TILES || !ownRoster) return;
    const saved = readMultiviewConfig(spaceId);
    if (saved.tileBotIds.length) return;
    const next = { ...saved, tileBotIds: tileIds };
    writeMultiviewConfig(spaceId, next);
    setConfig(next);
  }, [open, spaceId, tileIds, bots]);

  function updateConfig(updater: (prev: MultiviewSpaceConfig) => MultiviewSpaceConfig) {
    setConfig((prev) => {
      const next = updater(prev);
      writeMultiviewConfig(spaceId, next);
      return next;
    });
  }

  const highlightedBotIds = useMemo(
    () => multiviewHighlightedBotIds(open, tileIds, activeBotId),
    [open, tileIds, activeBotId],
  );
  // The routed chat while Multiview covers it without showing it in a tile.
  const coveredBotId =
    open && activeBotId && !tileIds.includes(activeBotId) ? activeBotId : undefined;

  return { config, tileIds, updateConfig, highlightedBotIds, coveredBotId };
}

export type MultiviewTiles = ReturnType<typeof useMultiviewTiles>;
