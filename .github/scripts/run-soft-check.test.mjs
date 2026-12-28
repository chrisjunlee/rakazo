import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "run-soft-check.sh");

test("hard-fails when ALLOW_SELF_HEAL is not true", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "soft-check-hard-"));
  try {
    const res = spawnSync("bash", [scriptPath, "unit-shard-1", "bash", "-c", "echo boom >&2; exit 7"], {
      env: { ...process.env, ALLOW_SELF_HEAL: "false", CI_FAILURE_DIR: dir },
      encoding: "utf8",
    });
    assert.equal(res.status, 7);
    assert.equal(existsSync(path.join(dir, "unit-shard-1.failed")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("soft-fails and records log + marker when ALLOW_SELF_HEAL=true", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "soft-check-soft-"));
  try {
    const res = spawnSync(
      "bash",
      [scriptPath, "postgres/shard 2", "bash", "-c", "echo 'FAIL apps/api/src/x.postgres.test.ts'; exit 1"],
      {
        env: { ...process.env, ALLOW_SELF_HEAL: "true", CI_FAILURE_DIR: dir },
        encoding: "utf8",
      },
    );
    assert.equal(res.status, 0);
    assert.equal(existsSync(path.join(dir, "postgres-shard-2.failed")), true);
    const log = readFileSync(path.join(dir, "postgres-shard-2.log"), "utf8");
    assert.match(log, /FAILED CHECK: postgres\/shard 2 \(exit 1\)/);
    assert.match(log, /FAIL apps\/api\/src\/x\.postgres\.test\.ts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("exits 0 with no marker when command succeeds under ALLOW_SELF_HEAL=true", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "soft-check-pass-"));
  try {
    const res = spawnSync("bash", [scriptPath, "typecheck", "bash", "-c", "echo ok"], {
      env: { ...process.env, ALLOW_SELF_HEAL: "true", CI_FAILURE_DIR: dir },
      encoding: "utf8",
    });
    assert.equal(res.status, 0);
    assert.equal(existsSync(path.join(dir, "typecheck.failed")), false);
    assert.equal(existsSync(path.join(dir, "typecheck.log")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
