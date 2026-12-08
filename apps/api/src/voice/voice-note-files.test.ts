import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readCompanionIds, readCompanionText } from "./voice-note-files.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("voice-note companion files", () => {
  it("reads staged companion text and artifact ids, returning empty defaults when missing", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "voice-note-files-"));
    tempDirs.push(dir);

    expect(await readCompanionIds(dir)).toEqual([]);
    expect(await readCompanionText(dir)).toBeUndefined();

    await writeFile(path.join(dir, "companions.json"), JSON.stringify(["art-1", "art-2"]));
    await writeFile(path.join(dir, "companion-text.txt"), "  Pasted error log\n\nExplain this  ");

    expect(await readCompanionIds(dir)).toEqual(["art-1", "art-2"]);
    expect(await readCompanionText(dir)).toBe("Pasted error log\n\nExplain this");
  });
});
