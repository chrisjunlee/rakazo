#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_RETRIES = 2;
export const MAX_FILES_CHANGED = 8;
export const MAX_LINES_CHANGED = 400;
const DEFAULT_MODEL = "deepseek-v4-pro";
const DEFAULT_BASE_URL = "https://api.deepseek.com";
export const MAX_TURNS = 35;
const MAX_CMD_OUTPUT = 12_000;
const MAX_LOG_CHARS = 32_000;
const ANSI_ESCAPE_RE = /\u001b\[[0-9;]*m/g;

const SENSITIVE_PATTERNS = [
  /^\.github\//,
  /^\.depot\//,
  /^scripts\/checks\//,
  /^packages\/db\/prisma\/migrations\//,
  /^infra\/compose\//,
  /^package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /(^|\/)\.env(\.|$)/,
  /\.(pem|key|p12|pfx)$/i,
  /(^|\/)(credentials|service-account).*\.json$/i,
];

const BLOCKED_CMD_PATTERNS = [
  /\bgit\s+(push|commit|tag|remote|config)\b/,
  /\bgh\s+/,
  /\b(curl|wget|nc|ssh|scp)\b/,
  /\brm\s+-rf\s+\/(\s|$)/,
];

export function normalizeRepoPath(relPath) {
  return relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

export function isSensitivePath(relPath) {
  const norm = normalizeRepoPath(relPath);
  if (SENSITIVE_PATTERNS.some((re) => re.test(norm))) {
    return true;
  }
  // Protect non-test auth/security implementation files; allow dedicated test files.
  if (/(^|\/)(auth|security)\//.test(norm) && !/\.test\.[cm]?[jt]sx?$/.test(norm)) {
    return true;
  }
  return false;
}

export function countConsecutiveAutofixCommits(subjects) {
  let count = 0;
  for (const subject of subjects) {
    if (/\[autofix-attempt:\d+\/\d+\]/.test(subject)) {
      count += 1;
    } else {
      break;
    }
  }
  return count;
}

export function checkBlastRadius({ files, totalLines }) {
  const normalized = files.map(normalizeRepoPath).filter(Boolean);
  if (normalized.length === 0) {
    return { ok: false, reason: "no files changed" };
  }
  const sensitive = normalized.filter((f) => isSensitivePath(f));
  if (sensitive.length > 0) {
    return {
      ok: false,
      reason: `sensitive path(s) modified: ${sensitive.join(", ")}`,
    };
  }
  if (normalized.length > MAX_FILES_CHANGED) {
    return {
      ok: false,
      reason: `blast radius exceeded: ${normalized.length} files changed (limit ${MAX_FILES_CHANGED})`,
    };
  }
  if (totalLines > MAX_LINES_CHANGED) {
    return {
      ok: false,
      reason: `blast radius exceeded: ${totalLines} lines changed (limit ${MAX_LINES_CHANGED})`,
    };
  }
  return { ok: true, files: normalized, totalLines };
}

export function buildAssistantTurnMessage(msg) {
  const out = {
    role: "assistant",
    content: msg.content ?? "",
  };
  if (msg.reasoning_content !== undefined && msg.reasoning_content !== null) {
    out.reasoning_content = msg.reasoning_content;
  }
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
    out.tool_calls = msg.tool_calls;
  }
  return out;
}

export function isIntegrationTestPath(relPath) {
  const norm = normalizeRepoPath(relPath);
  return (
    /\.postgres\.test\.[jt]sx?$/.test(norm) ||
    /^packages\/testkit\/src\/product\/.+\.test\.[jt]sx?$/.test(norm)
  );
}

function stripAnsi(text) {
  return String(text || "").replace(ANSI_ESCAPE_RE, "");
}

function resolveCandidateTestPath(raw, repoRoot) {
  const cleaned = raw.replace(/\\/g, "/").replace(/:\d+(?::\d+)?$/, "");
  const rootPrefix = repoRoot.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
  let rel = cleaned;
  if (cleaned.startsWith(rootPrefix)) {
    rel = cleaned.slice(rootPrefix.length);
  } else {
    const runnerMatch = cleaned.match(/^\/home\/runner\/work\/[^/]+\/[^/]+\/(.+)$/);
    if (runnerMatch) {
      rel = runnerMatch[1];
    }
  }
  const norm = normalizeRepoPath(rel);
  const abs = path.resolve(repoRoot, norm);
  if (abs.startsWith(repoRoot + path.sep) && existsSync(abs)) {
    return norm;
  }
  return null;
}

function extractTestPathsByPredicate(logText, repoRoot, predicate) {
  const plain = stripAnsi(logText);
  const explicitPatterns = [
    /(?:^|\n)\s*FAIL\s+(?:[^\n]*?\s)?([A-Za-z0-9_./-]+\.test\.[cm]?[jt]sx?)(?:\s|>|:|$)/g,
    /::error\s+[^\n]*?\bfile=([^,\s]+\.test\.[cm]?[jt]sx?)/g,
    /❯\s*([A-Za-z0-9_./-]+\.test\.[cm]?[jt]sx?)(?::\d+(?::\d+)?)?/g,
  ];

  const collect = (candidates) => {
    const seen = new Set();
    for (const raw of candidates) {
      const resolved = resolveCandidateTestPath(raw, repoRoot);
      if (!resolved || seen.has(resolved) || !predicate(resolved)) {
        continue;
      }
      seen.add(resolved);
      if (seen.size >= 10) {
        break;
      }
    }
    return [...seen];
  };

  const explicitMatches = [];
  for (const re of explicitPatterns) {
    for (const match of plain.matchAll(re)) {
      if (match[1]) {
        explicitMatches.push(match[1]);
      }
    }
  }
  if (explicitMatches.length > 0) {
    const filtered = collect(explicitMatches);
    if (filtered.length > 0) {
      return filtered;
    }
    // Explicit failure markers existed for the other test category (unit vs integration);
    // do not fall back to scraping passing tests or shard command lists.
    return [];
  }

  return collect(plain.match(/[A-Za-z0-9_./-]+\.test\.[cm]?[jt]sx?/g) ?? []);
}

export function extractVitestPathsFromLog(logText, repoRoot) {
  return extractTestPathsByPredicate(
    logText,
    repoRoot,
    (clean) => !clean.startsWith("scripts/checks/") && !clean.endsWith(".mjs") && !isIntegrationTestPath(clean),
  );
}

export function extractIntegrationPathsFromLog(logText, repoRoot) {
  return extractTestPathsByPredicate(logText, repoRoot, (clean) => isIntegrationTestPath(clean));
}

function resolveInsideRepo(repoRoot, relPath) {
  const abs = path.resolve(repoRoot, relPath);
  if (abs !== repoRoot && !abs.startsWith(repoRoot + path.sep)) {
    throw new Error(`Path escapes repository root: ${relPath}`);
  }
  return { abs, rel: normalizeRepoPath(path.relative(repoRoot, abs)) };
}

function inspectWorkingTree(repoRoot) {
  const porcelain = execFileSync("git", ["status", "--porcelain=v1"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const files = new Set();
  const untracked = [];
  for (const line of porcelain.split("\n")) {
    if (!line.trim()) continue;
    const status = line.slice(0, 2);
    let filePart = line.slice(3).trim();
    if (filePart.includes(" -> ")) {
      filePart = filePart.split(" -> ").pop();
    }
    filePart = filePart.replace(/^"|"$/g, "");
    files.add(normalizeRepoPath(filePart));
    if (status === "??") {
      untracked.push(filePart);
    }
  }

  let totalLines = 0;
  const numstat = execFileSync("git", ["diff", "--numstat"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  for (const line of numstat.split("\n")) {
    if (!line.trim()) continue;
    const [add, del] = line.split("\t");
    if (add !== "-") totalLines += Number(add) || 0;
    if (del !== "-") totalLines += Number(del) || 0;
  }
  const stagedNumstat = execFileSync("git", ["diff", "--cached", "--numstat"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  for (const line of stagedNumstat.split("\n")) {
    if (!line.trim()) continue;
    const [add, del] = line.split("\t");
    if (add !== "-") totalLines += Number(add) || 0;
    if (del !== "-") totalLines += Number(del) || 0;
  }
  for (const u of untracked) {
    const abs = path.resolve(repoRoot, u);
    if (existsSync(abs) && statSync(abs).isFile()) {
      totalLines += readFileSync(abs, "utf8").split("\n").length;
    }
  }

  return { files: [...files], totalLines };
}

function createTools() {
  return [
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read a file inside the repository with 1-based line numbers.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Repo-relative path" },
            start_line: { type: "integer", description: "1-based start line (default 1)" },
            end_line: { type: "integer", description: "1-based end line (default start+200)" },
          },
          required: ["path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "edit_file",
        description: "Replace one exact unique substring in a repository file.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Repo-relative path" },
            old_text: { type: "string", description: "Exact existing text to replace" },
            new_text: { type: "string", description: "Replacement text" },
          },
          required: ["path", "old_text", "new_text"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "write_file",
        description: "Write or overwrite a non-sensitive repository file.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Repo-relative path" },
            content: { type: "string", description: "Complete file content" },
          },
          required: ["path", "content"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "search_files",
        description: "Search repository files using grep/ripgrep.",
        parameters: {
          type: "object",
          properties: {
            pattern: { type: "string", description: "Regex or literal search pattern" },
            subdir: { type: "string", description: "Optional repo-relative subdirectory" },
          },
          required: ["pattern"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "list_files",
        description: "List files and directories inside a repository directory.",
        parameters: {
          type: "object",
          properties: {
            dir: { type: "string", description: "Repo-relative directory (default '.')" },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "run_command",
        description:
          "Run a local verification or inspection command (node, pnpm, vitest, tsc, biome, git diff). Network, git push/commit, and gh commands are blocked.",
        parameters: {
          type: "object",
          properties: {
            command: { type: "string", description: "Shell command to run" },
          },
          required: ["command"],
        },
      },
    },
  ];
}

function executeTool(repoRoot, name, args) {
  switch (name) {
    case "read_file": {
      const { abs } = resolveInsideRepo(repoRoot, args.path);
      if (!existsSync(abs)) return `Error: file not found: ${args.path}`;
      const lines = readFileSync(abs, "utf8").split("\n");
      const start = Math.max(1, Number(args.start_line) || 1);
      const end = Math.min(lines.length, Number(args.end_line) || start + 199);
      const slice = lines
        .slice(start - 1, end)
        .map((line, i) => `${start + i}: ${line}`)
        .join("\n");
      return `Showing lines ${start}-${end} of ${lines.length}:\n${slice}`;
    }
    case "edit_file": {
      const { abs, rel } = resolveInsideRepo(repoRoot, args.path);
      if (isSensitivePath(rel)) {
        return `Error: refusing to edit protected path: ${rel}`;
      }
      if (!existsSync(abs)) return `Error: file not found: ${rel}`;
      const content = readFileSync(abs, "utf8");
      const count = content.split(args.old_text).length - 1;
      if (count === 0) return `Error: old_text not found in ${rel}`;
      if (count > 1) return `Error: old_text matched ${count} times in ${rel}; provide more context`;
      writeFileSync(abs, content.replace(args.old_text, args.new_text), "utf8");
      return `Edited ${rel} successfully.`;
    }
    case "write_file": {
      const { abs, rel } = resolveInsideRepo(repoRoot, args.path);
      if (isSensitivePath(rel)) {
        return `Error: refusing to write protected path: ${rel}`;
      }
      writeFileSync(abs, args.content, "utf8");
      return `Wrote ${rel} (${args.content.split("\n").length} lines).`;
    }
    case "list_files": {
      const { abs } = resolveInsideRepo(repoRoot, args.dir || ".");
      if (!existsSync(abs)) return `Error: directory not found: ${args.dir}`;
      const entries = readdirSync(abs, { withFileTypes: true })
        .filter((e) => e.name !== ".git" && e.name !== "node_modules")
        .slice(0, 200)
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
      return entries.join("\n") || "(empty)";
    }
    case "search_files": {
      const target = args.subdir ? resolveInsideRepo(repoRoot, args.subdir).abs : repoRoot;
      const res = spawnSync("git", ["grep", "-n", "-I", "--", args.pattern, target], {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
      });
      const out = (res.stdout || "").split("\n").slice(0, 120).join("\n").trim();
      return out || "No matches found.";
    }
    case "run_command": {
      const cmd = String(args.command || "").trim();
      if (!cmd) return "Error: empty command";
      if (BLOCKED_CMD_PATTERNS.some((re) => re.test(cmd))) {
        return "Error: blocked command (git push/commit, gh, and network tools are disallowed).";
      }
      const cleanEnv = { ...process.env };
      delete cleanEnv.GH_TOKEN;
      delete cleanEnv.GITHUB_TOKEN;
      delete cleanEnv.DEEPSEEK_API_KEY;
      const res = spawnSync("bash", ["-lc", cmd], {
        cwd: repoRoot,
        env: cleanEnv,
        encoding: "utf8",
        timeout: 240_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      const combined = `${res.stdout || ""}${res.stderr || ""}`;
      const truncated =
        combined.length > MAX_CMD_OUTPUT
          ? `...<truncated ${combined.length - MAX_CMD_OUTPUT} chars>...\n${combined.slice(-MAX_CMD_OUTPUT)}`
          : combined;
      return `exit=${res.status ?? "timeout"}\n${truncated}`;
    }
    default:
      return `Error: unknown tool ${name}`;
  }
}

async function callDeepSeek({ apiKey, baseUrl, model, messages, tools }) {
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages,
      tools,
      tool_choice: "auto",
      temperature: 0,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`DeepSeek API HTTP ${res.status}: ${body.slice(0, 500)}`);
  }
  const data = await res.json();
  const choice = data.choices?.[0];
  if (!choice?.message) {
    throw new Error(`DeepSeek API returned unexpected payload: ${JSON.stringify(data).slice(0, 500)}`);
  }
  return choice.message;
}

async function runAgent({ repoRoot, logPath, runId, headSha, attempt }) {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    throw new Error("DEEPSEEK_API_KEY is not set; refusing silent no-op.");
  }
  const model = process.env.DEEPSEEK_MODEL || DEFAULT_MODEL;
  const baseUrl = process.env.DEEPSEEK_BASE_URL || DEFAULT_BASE_URL;
  const rawLog = readFileSync(logPath, "utf8");
  const logSnippet =
    rawLog.length > MAX_LOG_CHARS
      ? `...<truncated ${rawLog.length - MAX_LOG_CHARS} leading chars>...\n${rawLog.slice(-MAX_LOG_CHARS)}`
      : rawLog;

  const hasLivePostgres = process.env.HAS_LIVE_POSTGRES === "true";
  const postgresRule = hasLivePostgres
    ? "- A live Postgres instance IS running (CI_POSTGRES_URL is set). Verify *.postgres.test.ts or packages/testkit/src/product/*.test.ts failures via `pnpm test:integration --spec=<repo-relative-path>`."
    : "- No live Postgres or Docker service runs in this healer runner; if a failure requires a live database to verify, do not spend turns probing env vars — reply starting with 'ESCALATE: ' and explain why.";

  const tools = createTools();
  const messages = [
    {
      role: "system",
      content: [
        "You are an autonomous CI healer for the Rakazo monorepo.",
        "Goal: diagnose the exact CI failure from the log, apply the smallest clean root-cause fix, verify the failing check/test locally via run_command, and stop.",
        "Hard rules:",
        "- Never modify .github/, .depot/, scripts/checks/, packages/db/prisma/migrations/, infra/compose/, package.json, pnpm-lock.yaml, or non-test auth/security source files.",
        "- Never weaken, delete, or skip tests or repo checks to make CI pass.",
        "- Keep changes minimal (<= 8 files, <= 400 changed lines).",
        "- Batch independent read_file/search_files calls in parallel, keep git-history checks minimal, and apply related edits together in one edit_file call instead of line-by-line edits.",
        "- Never run git commit or git push.",
        postgresRule,
        "- If the failure is unrecoverable, requires secrets/infrastructure/policy changes, or requires modifying protected paths, make NO edits and reply starting with 'ESCALATE: ' followed by the exact reason.",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `CI workflow 'ci' failed on main (run ${runId}, commit ${headSha}, autofix attempt ${attempt}/${MAX_RETRIES}).`,
        "Failed CI log excerpt:",
        "```",
        logSnippet,
        "```",
        "Inspect the relevant source files, fix the root cause, verify the failing check locally with run_command, and then summarize your fix concisely.",
      ].join("\n"),
    },
  ];

  console.log(`deepseek-autofix: starting model=${model} run=${runId} attempt=${attempt}/${MAX_RETRIES}`);

  for (let turn = 1; turn <= MAX_TURNS; turn += 1) {
    if (turn === MAX_TURNS - 4) {
      messages.push({
        role: "user",
        content: `Turn budget notice: ${MAX_TURNS - turn + 1} turns remaining. Stop exploring, finish your minimal edit now, verify the failing check with run_command, and provide your concise summary.`,
      });
    }
    const assistantMsg = await callDeepSeek({ apiKey, baseUrl, model, messages, tools });
    messages.push(buildAssistantTurnMessage(assistantMsg));

    const toolCalls = assistantMsg.tool_calls;
    if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
      const summary = (assistantMsg.content || "").trim();
      console.log(`deepseek-autofix: completed on turn ${turn}:\n${summary}`);
      if (summary.startsWith("ESCALATE:")) {
        process.exitCode = 3;
      }
      return;
    }

    for (const call of toolCalls) {
      const fnName = call.function?.name;
      let parsedArgs = {};
      try {
        parsedArgs = JSON.parse(call.function?.arguments || "{}");
      } catch (err) {
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: `Error: invalid JSON arguments: ${err.message}`,
        });
        continue;
      }
      console.log(`deepseek-autofix: [turn ${turn}] tool=${fnName} args=${JSON.stringify(parsedArgs).slice(0, 180)}`);
      const result = executeTool(repoRoot, fnName, parsedArgs);
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: result,
      });
    }
  }

  console.error(`deepseek-autofix: reached max turns (${MAX_TURNS}) without finishing.`);
  process.exitCode = 4;
}

async function main() {
  const args = process.argv.slice(2);
  const repoRoot = process.cwd();

  if (args.includes("--check-guards")) {
    const tree = inspectWorkingTree(repoRoot);
    const verdict = checkBlastRadius(tree);
    console.log(JSON.stringify(verdict));
    if (!verdict.ok) {
      console.error(`guard failed: ${verdict.reason}`);
      process.exit(2);
    }
    return;
  }

  if (args.includes("--count-retries")) {
    const subjects = execFileSync("git", ["log", "-n", "10", "--format=%s", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    const recentBot = execFileSync(
      "git",
      ["log", "--since=30 minutes ago", "--author=github-actions\\[bot\\]", "--format=%H", "HEAD"],
      { cwd: repoRoot, encoding: "utf8" },
    )
      .split("\n")
      .filter(Boolean);
    const consecutive = countConsecutiveAutofixCommits(subjects);
    console.log(`consecutive=${consecutive}`);
    console.log(`recent_bot=${recentBot.length}`);
    return;
  }

  const extractIdx = args.indexOf("--extract-tests");
  if (extractIdx !== -1) {
    const logPath = args[extractIdx + 1];
    if (!logPath || !existsSync(logPath)) {
      throw new Error("--extract-tests requires an existing log file path");
    }
    const paths = extractVitestPathsFromLog(readFileSync(logPath, "utf8"), repoRoot);
    for (const p of paths) {
      console.log(p);
    }
    return;
  }

  const extractIntegrationIdx = args.indexOf("--extract-integration-tests");
  if (extractIntegrationIdx !== -1) {
    const logPath = args[extractIntegrationIdx + 1];
    if (!logPath || !existsSync(logPath)) {
      throw new Error("--extract-integration-tests requires an existing log file path");
    }
    const paths = extractIntegrationPathsFromLog(readFileSync(logPath, "utf8"), repoRoot);
    for (const p of paths) {
      console.log(p);
    }
    return;
  }

  const logIdx = args.indexOf("--log");
  if (logIdx === -1 || !args[logIdx + 1]) {
    throw new Error(
      "Usage: deepseek-autofix.mjs --log <file> | --check-guards | --count-retries | --extract-tests <file> | --extract-integration-tests <file>",
    );
  }
  const runId = process.env.RUN_ID || "local";
  const headSha = process.env.HEAD_SHA || "HEAD";
  const attempt = Number(process.env.AUTOFIX_ATTEMPT || "1");
  await runAgent({ repoRoot, logPath: args[logIdx + 1], runId, headSha, attempt });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`deepseek-autofix fatal: ${err.message}`);
    process.exit(1);
  });
}
