import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  buildAssistantTurnMessage,
  checkBlastRadius,
  countConsecutiveAutofixCommits,
  extractIntegrationPathsFromLog,
  extractVitestPathsFromLog,
  isIntegrationTestPath,
  isSensitivePath,
  MAX_TURNS,
} from "./deepseek-autofix.mjs";

test("isSensitivePath blocks workflows, checks, migrations, lockfiles, secrets, and non-test auth", () => {
  assert.equal(isSensitivePath(".github/workflows/ci.yml"), true);
  assert.equal(isSensitivePath(".depot/workflows/test-suites.yml"), true);
  assert.equal(isSensitivePath("scripts/checks/ratchets.test.mjs"), true);
  assert.equal(isSensitivePath("packages/db/prisma/migrations/20270303/migration.sql"), true);
  assert.equal(isSensitivePath("package.json"), true);
  assert.equal(isSensitivePath("pnpm-lock.yaml"), true);
  assert.equal(isSensitivePath(".env.production"), true);
  assert.equal(isSensitivePath("apps/api/src/auth/session.ts"), true);

  assert.equal(isSensitivePath("apps/api/src/auth/protected-rpc.test.ts"), false);
  assert.equal(isSensitivePath("apps/web/src/components/ActivityRing.tsx"), false);
});

test("countConsecutiveAutofixCommits stops at first non-autofix commit", () => {
  assert.equal(countConsecutiveAutofixCommits(["feat(web): something"]), 0);
  assert.equal(
    countConsecutiveAutofixCommits([
      "fix(ci): auto-fix run 100 [autofix-attempt:1/2]",
      "feat(web): something",
    ]),
    1,
  );
  assert.equal(
    countConsecutiveAutofixCommits([
      "fix(ci): auto-fix run 101 [autofix-attempt:2/2]",
      "fix(ci): auto-fix run 100 [autofix-attempt:1/2]",
      "feat(web): something",
      "fix(ci): auto-fix run 50 [autofix-attempt:1/2]",
    ]),
    2,
  );
});

test("checkBlastRadius enforces file count, line count, and sensitive path gates", () => {
  assert.equal(checkBlastRadius({ files: [], totalLines: 0 }).ok, false);
  assert.equal(
    checkBlastRadius({ files: ["apps/web/src/a.tsx"], totalLines: 12 }).ok,
    true,
  );
  assert.equal(
    checkBlastRadius({ files: [".github/workflows/auto-fix.yml"], totalLines: 2 }).ok,
    false,
  );
  assert.equal(
    checkBlastRadius({
      files: ["a", "b", "c", "d", "e", "f", "g", "h", "i"],
      totalLines: 9,
    }).ok,
    false,
  );
  assert.equal(
    checkBlastRadius({ files: ["apps/web/src/a.tsx"], totalLines: 401 }).ok,
    false,
  );
});

test("buildAssistantTurnMessage preserves reasoning_content alongside tool_calls", () => {
  const turn = buildAssistantTurnMessage({
    content: null,
    reasoning_content: "checking type-scale failure",
    tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: "{}" } }],
  });
  assert.equal(turn.role, "assistant");
  assert.equal(turn.content, "");
  assert.equal(turn.reasoning_content, "checking type-scale failure");
  assert.equal(turn.tool_calls.length, 1);
});

test("extractVitestPathsFromLog and extractIntegrationPathsFromLog split unit vs postgres/product suites", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "autofix-test-"));
  try {
    mkdirSync(path.join(dir, "apps/web/src"), { recursive: true });
    mkdirSync(path.join(dir, "apps/api/src/cli/admin"), { recursive: true });
    mkdirSync(path.join(dir, "packages/testkit/src/product"), { recursive: true });
    mkdirSync(path.join(dir, "scripts/checks"), { recursive: true });
    writeFileSync(path.join(dir, "apps/web/src/type-scale.test.ts"), "");
    writeFileSync(path.join(dir, "apps/api/src/cli/admin/model-settings.postgres.test.ts"), "");
    writeFileSync(path.join(dir, "packages/testkit/src/product/journeys.test.ts"), "");
    writeFileSync(path.join(dir, "scripts/checks/ratchets.test.mjs"), "");

    const log = [
      "FAIL apps/web/src/type-scale.test.ts > web type scale",
      "FAIL apps/api/src/cli/admin/model-settings.postgres.test.ts > resets settings",
      "FAIL packages/testkit/src/product/journeys.test.ts > smoke",
      "FAIL apps/web/src/missing.test.ts",
      "FAIL scripts/checks/ratchets.test.mjs",
    ].join("\n");

    assert.equal(isIntegrationTestPath("apps/api/src/cli/admin/model-settings.postgres.test.ts"), true);
    assert.equal(isIntegrationTestPath("packages/testkit/src/product/journeys.test.ts"), true);
    assert.equal(isIntegrationTestPath("apps/web/src/type-scale.test.ts"), false);

    assert.deepEqual(extractVitestPathsFromLog(log, dir), ["apps/web/src/type-scale.test.ts"]);
    assert.deepEqual(extractIntegrationPathsFromLog(log, dir), [
      "apps/api/src/cli/admin/model-settings.postgres.test.ts",
      "packages/testkit/src/product/journeys.test.ts",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extractors prioritize explicit failure markers over passing tests and shard command lists", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "autofix-log-"));
  try {
    mkdirSync(path.join(dir, "apps/api/src/threads"), { recursive: true });
    mkdirSync(path.join(dir, "packages/testkit/src/product"), { recursive: true });
    writeFileSync(path.join(dir, "apps/api/src/threads/thread-pins.postgres.test.ts"), "");
    writeFileSync(path.join(dir, "packages/testkit/src/product/journeys.test.ts"), "");

    const log = [
      "\u001b[32m✓\u001b[39m \u001b[30m\u001b[46m isolated \u001b[49m\u001b[39m apps/api/src/threads/thread-pins.postgres.test.ts (2 tests) 1123ms",
      "\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m \u001b[30m\u001b[46m isolated \u001b[49m\u001b[39m packages/testkit/src/product/journeys.test.ts > required product journeys > 13g",
      " \u001b[36m ❯ packages/testkit/src/product/journeys.test.ts:2613:56\u001b[39m",
      "::error file=/home/runner/work/rakazo/rakazo/packages/testkit/src/product/journeys.test.ts,title=13g,line=2613::AssertionError",
      "Error: pnpm exec vitest run --shard 4/4 apps/api/src/threads/thread-pins.postgres.test.ts packages/testkit/src/product/journeys.test.ts",
    ].join("\n");

    assert.deepEqual(extractIntegrationPathsFromLog(log, dir), [
      "packages/testkit/src/product/journeys.test.ts",
    ]);
    assert.deepEqual(extractVitestPathsFromLog(log, dir), []);
    assert.ok(MAX_TURNS >= 30);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
