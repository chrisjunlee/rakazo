import { BOT_AVATAR_ENCODE_PATH, BOT_AVATAR_UPLOAD_MAX_BYTES } from "@rakazo/contracts";
import { recheckSessionOnUnauthorized } from "../../../lib/query/rpc";

export interface AvatarUploadCallbacks {
  onSuccess: (value: string) => void;
  onStart?: () => void;
  onError?: (message: string) => void;
  onFinally?: () => void;
}

export interface AvatarUploadOptions {
  encodeAnimated?: (file: File, signal: AbortSignal) => Promise<string>;
}

async function isAnimatedUploadCandidate(file: File): Promise<boolean> {
  if (file.type === "image/gif") return true;
  if (file.type !== "image/webp" || typeof file.slice !== "function") return false;
  try {
    const header = new Uint8Array(await file.slice(0, 64).arrayBuffer());
    const text = new TextDecoder("ascii", { fatal: false }).decode(header);
    return text.includes("ANIM");
  } catch {
    return false;
  }
}

async function defaultEncodeAnimated(file: File, signal: AbortSignal): Promise<string> {
  const response = await fetch(BOT_AVATAR_ENCODE_PATH, {
    method: "POST",
    headers: { "content-type": file.type || "application/octet-stream" },
    body: file,
    signal,
  });
  if (!response.ok) {
    recheckSessionOnUnauthorized(response.status);
    let message = `Could not optimize image (${response.status}).`;
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === "string" && body.error.trim()) message = body.error;
    } catch {
      // Keep fallback message
    }
    throw new Error(message);
  }
  const body = (await response.json()) as { dataUrl?: unknown };
  if (typeof body.dataUrl !== "string" || !body.dataUrl.startsWith("data:image/")) {
    throw new Error("Could not optimize image.");
  }
  return body.dataUrl;
}

export function createAvatarUpload(options: AvatarUploadOptions = {}) {
  const encodeAnimated = options.encodeAnimated ?? defaultEncodeAnimated;
  let activeId = 0;
  let current: FileReader | undefined;
  let controller: AbortController | undefined;

  function cancel() {
    activeId += 1;
    current = undefined;
    controller?.abort();
    controller = undefined;
  }

  function processImageFile(file: File, target: ((value: string) => void) | AvatarUploadCallbacks) {
    if (!file.type.startsWith("image/")) return;
    const callbacks: AvatarUploadCallbacks =
      typeof target === "function" ? { onSuccess: target } : target;

    cancel();
    const requestId = activeId;

    void isAnimatedUploadCandidate(file).then(async (animated) => {
      if (requestId !== activeId) return;

      if (animated) {
        if (file.size > BOT_AVATAR_UPLOAD_MAX_BYTES) {
          callbacks.onError?.("Avatar file is too large (max 5 MB).");
          return;
        }
        const abort = new AbortController();
        controller = abort;
        callbacks.onStart?.();
        try {
          const dataUrl = await encodeAnimated(file, abort.signal);
          if (requestId !== activeId) return;
          controller = undefined;
          callbacks.onSuccess(dataUrl);
        } catch (error) {
          if (requestId !== activeId || abort.signal.aborted) return;
          controller = undefined;
          callbacks.onError?.(
            error instanceof Error && error.message ? error.message : "Could not optimize image.",
          );
        } finally {
          if (requestId === activeId) callbacks.onFinally?.();
        }
        return;
      }

      const reader = new FileReader();
      current = reader;
      reader.onload = (event) => {
        if (requestId !== activeId || current !== reader) return;
        const src = event.target?.result as string;
        if (!src) return;
        const img = new Image();
        img.onload = () => {
          if (requestId !== activeId || current !== reader) return;
          current = undefined;
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d");
          const targetSize = 256;
          canvas.width = targetSize;
          canvas.height = targetSize;
          if (!ctx) return;

          ctx.beginPath();
          ctx.arc(targetSize / 2, targetSize / 2, targetSize / 2, 0, Math.PI * 2);
          ctx.clip();

          const minDim = Math.min(img.width, img.height);
          const sx = (img.width - minDim) / 2;
          const sy = (img.height - minDim) / 2;
          ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, targetSize, targetSize);

          callbacks.onSuccess(canvas.toDataURL("image/webp", 0.9));
        };
        img.src = src;
      };
      reader.readAsDataURL(file);
    });
  }

  return {
    processImageFile,
    cancel,
  };
}
