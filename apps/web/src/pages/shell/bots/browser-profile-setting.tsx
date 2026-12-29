import { Trans, useLingui } from "@lingui/react/macro";
import { Button, toast } from "@rakazo/ui-web";
import { useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { useSave } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { SwitchRow } from "./bot-settings-sections";

export function BrowserProfileSetting({
  id,
  botId,
  mode,
  disabled,
  canEdit,
  onChange,
}: {
  id: string;
  botId: string;
  mode: "shared" | "isolated";
  disabled: boolean;
  canEdit: boolean;
  onChange: (next: "shared" | "isolated") => void;
}) {
  const { t } = useLingui();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const clear = useSave({
    save: (_: undefined, rpc) => rpc.computer.clearSharedBrowserSessions({ botId }),
    onSaved: () => {
      setConfirmOpen(false);
      toast.success(t`Shared browser sessions cleared`);
    },
    onFailed: (error) => toast.error(errorText(error, t`Could not clear shared browser sessions`)),
  });

  return (
    <>
      <SwitchRow
        id={`${id}-isolated-browser`}
        label={<Trans>Separate browser profile</Trans>}
        checked={mode === "isolated"}
        disabled={disabled}
        onChange={(checked) => onChange(checked ? "isolated" : "shared")}
      />
      {canEdit ? (
        <div className="flex min-h-12 items-center justify-between gap-3 text-body">
          <span>
            <Trans>Shared browser sessions</Trans>
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={clear.pending}
            onClick={() => setConfirmOpen(true)}
          >
            <Trans>Clear sessions</Trans>
          </Button>
          <ConfirmDialog
            open={confirmOpen}
            onCancel={() => setConfirmOpen(false)}
            title={<Trans>Clear shared browser sessions?</Trans>}
            description={
              <Trans>
                This signs out and clears cookies and site data for every bot sharing the Team
                Computer browser.
              </Trans>
            }
            variant="destructive"
            busy={clear.pending}
            confirmLabel={<Trans>Clear sessions</Trans>}
            onConfirm={() => clear.run(undefined)}
          />
        </div>
      ) : null}
    </>
  );
}
