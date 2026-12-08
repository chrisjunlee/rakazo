import { Button } from "@rakazo/ui-web";
import { Notice } from "../Notice";
import type { OpsecWarning } from "./vpn-opsec";
import { dismissibleOpsecWarningIds, isOpsecWarningIgnorable } from "./vpn-opsec";

/** Displays a live VPN privacy warning with a Dismiss action for dismissible warnings. */
export function OpsecWarningNotice({
  warning,
  onDismiss,
}: {
  warning: OpsecWarning;
  onDismiss?: (warningId: string) => void;
}) {
  const canDismiss = Boolean(onDismiss && isOpsecWarningIgnorable(warning));
  return (
    <Notice tone={warning.tone}>
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0">{warning.message}</span>
        {canDismiss ? (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            data-testid="opsec-dismiss-button"
            onClick={() => onDismiss?.(warning.id)}
          >
            Dismiss
          </Button>
        ) : null}
      </span>
    </Notice>
  );
}

/** Renders a list of VPN privacy warnings with per-warning Dismiss and optional Dismiss all controls. */
export function OpsecWarningList({
  warnings,
  onDismiss,
  onDismissAll,
  minForDismissAll = 2,
  showCountLabel = false,
  testId,
  dismissAllTestId = "opsec-dismiss-all-button",
  className = "space-y-2",
}: {
  warnings: readonly OpsecWarning[];
  onDismiss?: (warningId: string) => void;
  onDismissAll?: (warningIds: readonly string[]) => void;
  minForDismissAll?: number;
  showCountLabel?: boolean;
  testId?: string;
  dismissAllTestId?: string;
  className?: string;
}) {
  if (warnings.length === 0) return null;
  const dismissibleIds = dismissibleOpsecWarningIds(warnings);
  const canDismissAll =
    dismissibleIds.length >= minForDismissAll && Boolean(onDismissAll || onDismiss);

  const handleDismissAll = () => {
    if (onDismissAll) {
      onDismissAll(dismissibleIds);
      return;
    }
    for (const id of dismissibleIds) {
      onDismiss?.(id);
    }
  };

  return (
    <div className={className} data-testid={testId}>
      {canDismissAll ? (
        <div className="flex items-center justify-between gap-2">
          {showCountLabel ? (
            <span className="text-label font-medium text-muted-foreground">
              {dismissibleIds.length === 1
                ? "1 privacy warning"
                : `${dismissibleIds.length} privacy warnings`}
            </span>
          ) : (
            <span className="text-label font-medium text-muted-foreground">
              {`${dismissibleIds.length} warnings`}
            </span>
          )}
          <Button
            type="button"
            variant="secondary"
            size="xs"
            data-testid={dismissAllTestId}
            onClick={handleDismissAll}
          >
            Dismiss all
          </Button>
        </div>
      ) : null}
      {warnings.map((warning) => (
        <OpsecWarningNotice key={warning.id} warning={warning} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
