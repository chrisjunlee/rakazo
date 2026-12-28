import { useLingui } from "@lingui/react/macro";
import type { BotSection } from "@rakazo/contracts";
import { ContextMenuContent, ContextMenuItem } from "@rakazo/ui-web";
import { FolderPlus, Pencil, Trash2 } from "lucide-react";

export function SidebarSectionMenu({
  section,
  spaceId,
  setNewSectionTarget,
  setRenameSectionTarget,
  setDeleteSectionTarget,
}: {
  section: BotSection;
  spaceId: string;
  setNewSectionTarget?: (target: {
    kind: "subsection";
    parentSection: BotSection;
    spaceId: string;
  }) => void;
  setRenameSectionTarget: (target: { section: BotSection; spaceId: string }) => void;
  setDeleteSectionTarget: (target: { section: BotSection; spaceId: string }) => void;
}) {
  const { t } = useLingui();
  return (
    <ContextMenuContent aria-label={t`Actions for ${section.name}`} className="w-[220px]">
      {setNewSectionTarget ? (
        <ContextMenuItem
          onClick={() =>
            setNewSectionTarget({
              kind: "subsection",
              parentSection: section,
              spaceId,
            })
          }
        >
          <FolderPlus />
          {t`New subsection`}
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem onClick={() => setRenameSectionTarget({ section, spaceId })}>
        <Pencil />
        {t`Rename section`}
      </ContextMenuItem>
      <ContextMenuItem
        variant="destructive"
        onClick={() => setDeleteSectionTarget({ section, spaceId })}
      >
        <Trash2 />
        {t`Delete section`}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}
