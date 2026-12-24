import { BOT_AVATAR_UPLOAD_MAX_BYTES } from "@rakazo/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createAvatarUpload } from "./avatar-upload";

afterEach(() => {
  vi.unstubAllGlobals();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

it.each(["first", "second", "cancel"])(
  "only publishes the latest avatar when %s finishes first",
  async (first) => {
    const decodes: (() => void)[] = [];
    vi.stubGlobal(
      "FileReader",
      class {
        onload?: (event: { target: { result: string } }) => void;
        readAsDataURL(file: File) {
          this.onload?.({ target: { result: file.name } });
        }
      },
    );
    vi.stubGlobal(
      "Image",
      class {
        onload?: () => void;
        set src(_src: string) {
          decodes.push(() => this.onload?.());
        }
      },
    );
    vi.stubGlobal("document", {
      createElement: () => ({
        getContext: () => ({ beginPath() {}, arc() {}, clip() {}, drawImage() {} }),
        toDataURL: () => "image",
      }),
    });
    const upload = createAvatarUpload();
    const published: string[] = [];
    for (const name of ["first", "second"]) {
      upload.processImageFile(new File([], name, { type: "image/png" }), () =>
        published.push(name),
      );
      await flush();
    }
    if (first === "cancel") upload.cancel();
    if (first === "second") decodes.reverse();
    for (const decode of decodes) decode();
    expect(published).toEqual(first === "cancel" ? [] : ["second"]);
  },
);

it("routes animated GIF uploads to encodeAnimated and aborts superseded requests", async () => {
  const signals: AbortSignal[] = [];
  const resolvers: ((value: string) => void)[] = [];
  const upload = createAvatarUpload({
    encodeAnimated: (_file, signal) => {
      signals.push(signal);
      return new Promise<string>((resolve) => {
        resolvers.push(resolve);
      });
    },
  });
  const published: string[] = [];
  upload.processImageFile(new File([new Uint8Array([1, 2])], "a.gif", { type: "image/gif" }), {
    onSuccess: (value) => published.push(value),
  });
  await flush();
  upload.processImageFile(new File([new Uint8Array([3, 4])], "b.gif", { type: "image/gif" }), {
    onSuccess: (value) => published.push(value),
  });
  await flush();
  expect(signals[0]?.aborted).toBe(true);
  expect(signals[1]?.aborted).toBe(false);
  resolvers[0]?.("data:image/webp;base64,first");
  resolvers[1]?.("data:image/webp;base64,second");
  await flush();
  expect(published).toEqual(["data:image/webp;base64,second"]);
});

it("rejects oversized animated GIFs before calling encodeAnimated", async () => {
  const encodeAnimated = vi.fn(async () => "data:image/webp;base64,ok");
  const upload = createAvatarUpload({ encodeAnimated });
  const errors: string[] = [];
  const big = new File([new Uint8Array(1)], "big.gif", { type: "image/gif" });
  Object.defineProperty(big, "size", { value: BOT_AVATAR_UPLOAD_MAX_BYTES + 1 });
  upload.processImageFile(big, {
    onSuccess: () => undefined,
    onError: (msg) => errors.push(msg),
  });
  await flush();
  expect(encodeAnimated).not.toHaveBeenCalled();
  expect(errors[0]).toContain("5 MB");
});

it("surfaces encodeAnimated failures through onError and calls onFinally", async () => {
  const upload = createAvatarUpload({
    encodeAnimated: async () => {
      throw new Error("Clip too long");
    },
  });
  const events: string[] = [];
  upload.processImageFile(new File([new Uint8Array([1])], "long.gif", { type: "image/gif" }), {
    onStart: () => events.push("start"),
    onSuccess: () => events.push("success"),
    onError: (msg) => events.push(`error:${msg}`),
    onFinally: () => events.push("finally"),
  });
  await flush();
  expect(events).toEqual(["start", "error:Clip too long", "finally"]);
});
