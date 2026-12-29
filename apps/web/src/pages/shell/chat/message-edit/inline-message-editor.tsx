import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { useLayoutEffect, useRef, useState } from "react";

export function InlineMessageEditor({
  initialText,
  busy = false,
  onCancel,
  onSave,
}: {
  initialText: string;
  busy?: boolean;
  onCancel: () => void;
  onSave: (nextText: string) => Promise<boolean> | undefined;
}) {
  const { t } = useLingui();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(initialText);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    const end = textarea.value.length;
    textarea.setSelectionRange(end, end);
  }, []);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    if (textarea.scrollHeight > 0) {
      textarea.style.height = `${textarea.scrollHeight}px`;
    }
  }, [draft]);

  const trimmed = draft.trim();
  const canSave = !busy && trimmed.length > 0 && trimmed !== initialText;

  return (
    <form
      data-testid="message-edit-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) void onSave(draft);
      }}
      className="w-full max-w-[min(36rem,100%)] rounded-2xl border border-border bg-background p-3 shadow-xs"
    >
      <textarea
        ref={textareaRef}
        data-testid="message-edit-input"
        aria-label={t`Edit message`}
        dir="auto"
        rows={2}
        disabled={busy}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            if (!busy) onCancel();
            return;
          }
          if (
            event.key === "Enter" &&
            !event.nativeEvent.isComposing &&
            (!event.shiftKey || event.metaKey || event.ctrlKey)
          ) {
            event.preventDefault();
            if (canSave) void onSave(draft);
          }
        }}
        className="max-h-60 min-h-14 w-full resize-none overflow-y-auto bg-transparent text-body-lg text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
      />
      <div className="mt-2 flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" size="sm" disabled={!canSave}>
          <Trans>Save</Trans>
        </Button>
      </div>
    </form>
  );
}
