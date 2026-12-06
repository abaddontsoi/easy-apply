import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { SourceMap } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const INCLUDED_DIRS = ["src/lib/", "src/app/api/", "src/extension/", "scripts/"];
const INCLUDED_FILES = new Set([
  "src/middleware.ts",
  "src/app/page.tsx",
  "src/app/jobs/page.tsx",
  "src/app/stats/page.tsx",
  "src/app/settings/page.tsx",
]);
const EXCLUDED_FILES = new Set([
  "scripts/coverage.mjs",
  "src/extension/sidepanel-app.tsx",
  "src/extension/desk-app.tsx",
  "src/extension/extension-gate.tsx",
]);

const SYNTHETIC_FN = /^(__defProp|__export|__copyProps|__toESM|__toCommonJS|__getOwnPropDesc|__getOwnPropNames|__hasOwnProp)$/;

function shouldMeasure(relPath) {
  if (relPath.endsWith(".d.ts") || /\.test\.[cm]?[jt]sx?$/.test(relPath)) return false;
  if (EXCLUDED_FILES.has(relPath)) return false;
  if (INCLUDED_FILES.has(relPath)) return true;
  return INCLUDED_DIRS.some((prefix) => relPath.startsWith(prefix));
}

async function collectTargetFiles(dir, acc = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist-extension") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectTargetFiles(full, acc);
    } else if (/\.(ts|tsx|mjs)$/.test(entry.name)) {
      const rel = path.relative(root, full).replaceAll("\\", "/");
      if (shouldMeasure(rel)) acc.push(full);
    }
  }
  return acc;
}

function runCommand(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: "inherit",
      env,
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

function buildLineStarts(lineLengths, fallbackText) {
  if (Array.isArray(lineLengths) && lineLengths.length > 0) {
    const starts = [0];
    let offset = 0;
    for (const len of lineLengths) {
      offset += len + 1;
      starts.push(offset);
    }
    return starts;
  }
  const lines = fallbackText.split("\n");
  const starts = [0];
  let offset = 0;
  for (const line of lines) {
    offset += line.length + 1;
    starts.push(offset);
  }
  return starts;
}

function offsetToLineCol(starts, offset) {
  let low = 0;
  let high = starts.length - 2;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (starts[mid] <= offset) {
      if (mid === starts.length - 2 || starts[mid + 1] > offset) {
        return { line: mid, col: offset - starts[mid] };
      }
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return { line: 0, col: 0 };
}

function countAtOffset(ranges, offset) {
  let bestSpan = Infinity;
  let bestCount = 0;
  for (const range of ranges) {
    if (offset >= range.startOffset && offset < range.endOffset) {
      const span = range.endOffset - range.startOffset;
      if (span <= bestSpan) {
        bestSpan = span;
        bestCount = range.count;
      }
    }
  }
  return bestCount;
}

function isNonExecutableSourceLine(lineText) {
  const trimmed = lineText.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) return true;
  if (/^(import\s+type\b|export\s+type\b|type\s+[A-Za-z0-9_]+|interface\s+[A-Za-z0-9_]+)/.test(trimmed)) return true;
  if (/^[}\]);,]+$/.test(trimmed)) return true;
  return false;
}

function formatRanges(lines) {
  if (lines.length === 0) return "";
  const sorted = [...lines].sort((a, b) => a - b);
  const parts = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      parts.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  parts.push(start === prev ? `${start}` : `${start}-${prev}`);
  return parts.join(", ");
}

async function main() {
  const args = process.argv.slice(2);
  const targetArg = args.find((arg) => arg.startsWith("--target="));
  const target = targetArg ? Number(targetArg.slice("--target=".length)) : 100;
  const skipInfisicalPort = args.includes("--sandbox");

  const covDir = await mkdtemp(path.join("/tmp", "easy-apply-cov-"));
  try {
    const testFiles = [
      ...(await findTestFiles(path.join(root, "src"))),
      ...(await findTestFiles(path.join(root, "tests"))),
    ];
    const baseEnv = { ...process.env, NODE_V8_COVERAGE: covDir, TMPDIR: "/tmp" };
    const tsxStatus = await runCommand(
      process.execPath,
      ["--import", "tsx", "--test-isolation=none", "--test", ...testFiles],
      baseEnv,
    );
    if (tsxStatus !== 0) process.exit(tsxStatus);

    if (!skipInfisicalPort) {
      const mjsStatus = await runCommand(
        process.execPath,
        ["--test", path.join(root, "scripts/load-infisical.test.mjs")],
        baseEnv,
      );
      if (mjsStatus !== 0) process.exit(mjsStatus);
    }

    const scriptsByPath = new Map();
    const sourceMapsByPath = new Map();
    for (const file of await readdir(covDir)) {
      if (!file.endsWith(".json")) continue;
      const payload = JSON.parse(await readFile(path.join(covDir, file), "utf8"));
      if (payload["source-map-cache"]) {
        for (const [url, sm] of Object.entries(payload["source-map-cache"])) {
          if (!url.startsWith("file://")) continue;
          const fsPath = safeFilePath(url);
          if (fsPath && !sourceMapsByPath.has(fsPath)) sourceMapsByPath.set(fsPath, sm);
        }
      }
      for (const entry of payload.result ?? []) {
        if (!entry.url?.startsWith("file://")) continue;
        const fsPath = safeFilePath(entry.url);
        if (!fsPath) continue;
        const list = scriptsByPath.get(fsPath) ?? [];
        list.push(entry);
        scriptsByPath.set(fsPath, list);
      }
    }

    const targets = (await collectTargetFiles(root)).sort();
    const rows = [];
    let totalLines = 0;
    let coveredLines = 0;
    let totalFuncs = 0;
    let coveredFuncs = 0;
    let totalBranches = 0;
    let coveredBranches = 0;

    for (const fullPath of targets) {
      const rel = path.relative(root, fullPath).replaceAll("\\", "/");
      const sourceText = await readFile(fullPath, "utf8");
      const sourceLines = sourceText.split(/\r?\n/);
      const runs = scriptsByPath.get(fullPath) ?? [];

      if (runs.length === 0) {
        const execCount = sourceLines.filter((l) => !isNonExecutableSourceLine(l)).length || 1;
        totalLines += execCount;
        totalFuncs += 1;
        totalBranches += 1;
        rows.push({
          rel,
          linePct: 0,
          branchPct: 0,
          funcPct: 0,
          uncovered: `1-${sourceLines.length}`,
        });
        continue;
      }

      const smEntry = sourceMapsByPath.get(fullPath);
      const sm = smEntry?.data ? new SourceMap(smEntry.data) : null;
      const starts = buildLineStarts(smEntry?.lineLengths, sourceText);

      const lineHits = new Map();
      if (sm && smEntry?.data?.mappings) {
        for (let genLine = 2; genLine < starts.length - 1; genLine += 1) {
          const lineStart = starts[genLine];
          const lineEnd = starts[genLine + 1] - 1;
          for (let col = 0; col <= Math.min(lineEnd - lineStart, 4000); col += 1) {
            const mapped = sm.findEntry(genLine, col);
            if (mapped && typeof mapped.originalLine === "number" && mapped.originalColumn !== undefined) {
              if (col > 0) {
                const prev = sm.findEntry(genLine, col - 1);
                if (prev && prev.generatedColumn === mapped.generatedColumn && prev.originalLine === mapped.originalLine) {
                  continue;
                }
              }
              const origLine = mapped.originalLine + 1;
              if (origLine < 1 || origLine > sourceLines.length) continue;
              if (isNonExecutableSourceLine(sourceLines[origLine - 1] ?? "")) continue;
              const genOffset = lineStart + col;
              let maxHit = 0;
              for (const run of runs) {
                const allRanges = run.functions.flatMap((fn) => fn.ranges);
                const hit = countAtOffset(allRanges, genOffset);
                if (hit > maxHit) maxHit = hit;
              }
              const prevHit = lineHits.get(origLine);
              lineHits.set(origLine, prevHit === undefined ? maxHit : Math.max(prevHit, maxHit));
            }
          }
        }
      } else {
        for (let idx = 0; idx < sourceLines.length; idx += 1) {
          if (isNonExecutableSourceLine(sourceLines[idx] ?? "")) continue;
          const origLine = idx + 1;
          const genOffset = starts[idx] ?? 0;
          let maxHit = 0;
          for (const run of runs) {
            const allRanges = run.functions.flatMap((fn) => fn.ranges);
            const hit = countAtOffset(allRanges, genOffset);
            if (hit > maxHit) maxHit = hit;
          }
          lineHits.set(origLine, maxHit);
        }
      }

      // Functions & Branches merged by key across runs
      const fnMap = new Map();
      const branchMap = new Map();
      for (const run of runs) {
        for (let fIdx = 0; fIdx < run.functions.length; fIdx += 1) {
          const fn = run.functions[fIdx];
          const rootRange = fn.ranges[0];
          if (!rootRange) continue;
          if (fIdx === 0) continue; // module wrapper
          if (SYNTHETIC_FN.test(fn.functionName)) continue;
          const { line: gLine, col: gCol } = offsetToLineCol(starts, rootRange.startOffset);
          if (sm && gLine <= 1) continue;
          if (sm) {
            const mapped = sm.findEntry(gLine, gCol);
            if (!mapped || typeof mapped.originalLine !== "number") continue;
          }
          const fnKey = `${fn.functionName}@${rootRange.startOffset}:${rootRange.endOffset}`;
          fnMap.set(fnKey, Math.max(fnMap.get(fnKey) ?? 0, rootRange.count));

          for (let rIdx = 1; rIdx < fn.ranges.length; rIdx += 1) {
            const br = fn.ranges[rIdx];
            const brPos = offsetToLineCol(starts, br.startOffset);
            let origLine = brPos.line + 1;
            if (sm) {
              const mapped = sm.findEntry(brPos.line, brPos.col);
              if (!mapped || typeof mapped.originalLine !== "number") continue;
              origLine = mapped.originalLine + 1;
            }
            const brKey = `${br.startOffset}:${br.endOffset}:${origLine}`;
            branchMap.set(brKey, {
              count: Math.max(branchMap.get(brKey)?.count ?? 0, br.count),
              line: origLine,
            });
          }
        }
      }

      const fileLines = lineHits.size;
      const fileCoveredLines = [...lineHits.values()].filter((c) => c > 0).length;
      const uncoveredLineNums = [
        ...[...lineHits.entries()].filter(([, c]) => c === 0).map(([line]) => line),
        ...[...branchMap.values()].filter((b) => b.count === 0).map((b) => b.line),
      ];
      const uniqueUncovered = [...new Set(uncoveredLineNums)].sort((a, b) => a - b);

      const fileFuncs = fnMap.size;
      const fileCoveredFuncs = [...fnMap.values()].filter((c) => c > 0).length;
      const fileBranches = branchMap.size;
      const fileCoveredBranches = [...branchMap.values()].filter((b) => b.count > 0).length;

      totalLines += fileLines;
      coveredLines += fileCoveredLines;
      totalFuncs += fileFuncs;
      coveredFuncs += fileCoveredFuncs;
      totalBranches += fileBranches;
      coveredBranches += fileCoveredBranches;

      rows.push({
        rel,
        linePct: fileLines === 0 ? 100 : (fileCoveredLines / fileLines) * 100,
        branchPct: fileBranches === 0 ? 100 : (fileCoveredBranches / fileBranches) * 100,
        funcPct: fileFuncs === 0 ? 100 : (fileCoveredFuncs / fileFuncs) * 100,
        uncovered: formatRanges(uniqueUncovered),
      });
    }

    const overallLines = totalLines === 0 ? 100 : (coveredLines / totalLines) * 100;
    const overallBranches = totalBranches === 0 ? 100 : (coveredBranches / totalBranches) * 100;
    const overallFuncs = totalFuncs === 0 ? 100 : (coveredFuncs / totalFuncs) * 100;

    console.log("\nCoverage Report (target: " + target.toFixed(2) + "%)");
    console.log("-".repeat(100));
    console.log(
      `${"File".padEnd(42)} | ${"Lines %".padStart(8)} | ${"Branch %".padStart(8)} | ${"Funcs %".padStart(8)} | Uncovered Lines`,
    );
    console.log("-".repeat(100));
    for (const row of rows) {
      console.log(
        `${row.rel.padEnd(42)} | ${row.linePct.toFixed(2).padStart(8)} | ${row.branchPct.toFixed(2).padStart(8)} | ${row.funcPct.toFixed(2).padStart(8)} | ${row.uncovered}`,
      );
    }
    console.log("-".repeat(100));
    console.log(
      `${"All files".padEnd(42)} | ${overallLines.toFixed(2).padStart(8)} | ${overallBranches.toFixed(2).padStart(8)} | ${overallFuncs.toFixed(2).padStart(8)} |`,
    );
    console.log("-".repeat(100));

    if (overallLines < target || overallBranches < target || overallFuncs < target) {
      console.error(
        `Coverage below ${target}% target (lines: ${overallLines.toFixed(2)}%, branches: ${overallBranches.toFixed(2)}%, funcs: ${overallFuncs.toFixed(2)}%).`,
      );
      process.exit(1);
    }
  } finally {
    await rm(covDir, { recursive: true, force: true });
  }
}

function safeFilePath(url) {
  try {
    return fileURLToPath(url);
  } catch {
    return null;
  }
}

async function findTestFiles(dir, out = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await findTestFiles(full, out);
    } else if (/\.test\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
