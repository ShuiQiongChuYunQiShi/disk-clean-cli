# disk-clean

> **English** | [**简体中文**](README.zh-CN.md)

**Windows disk cleanup & analysis CLI** — scan, classify, suggest, safely organize (with automatic shortcut fixing) and clean your disks. Only pure-JS runtime dependencies (image decoding), works offline.

> ⚠️ Safety first: every destructive command is **dry-run by default**. Nothing is moved or deleted unless you pass `--yes`. Moves are logged and rollback-able.

![disk-clean GUI home](docs/images/home.png)

> The screenshot is the real GUI rendered from a demo report (not your disk); regenerate it with `node scripts/capture-demo.js`.

> 🌐 **Language notice (boundary, P2-12).** The CLI's own messages, help and errors are bilingual: Chinese by default, English with `--lang en`. This is a **CLI-shell boundary, not full localization**: category names, messages produced inside `lib/*` (engine/clean/organize/dedup/oddities notes), the `整理区` folder name, Markdown/HTML report templates and relative-time strings from `lib/report.js` remain Chinese, and suggestion titles come from `lib/rules.js`. `test/cli-i18n.js` guards the CLI shell's dictionary and this documented boundary so new messages cannot bypass it.

---

## What's new in v0.12.0

**Execution boundaries, receipts, GUI first-mile and read-only grading.** Internal iterations v0.12.0–v0.34.0 after v0.11.0:

- **Age-aware cleaning:** `--older-than <dur>` (24h / 7d / 2w / 1y; mtime and birthtime must both be old, atime is ignored) for `junk-temp` (subtree age expansion), `stale-large` and `old-files`; `ageBuckets` 5-bucket age distribution in reports and the GUI.
- **Cleanup plan + continuation:** `buildPlan` produces an immutable plan with a fixed `cutoffMs`; candidates are sorted and paged at 500 per batch with a path cursor (`nextCursor`); CLI `clean --continue`, MCP `disk_clean cursor`, GUI “Continue cleaning”. MCP confirm recomputes the plan with the token-bound `cutoffMs` and checks the session ledger before consuming the one-shot token.
- **Program usage evidence (read-only):** Prefetch / UserAssist fallback / uninstall registry entries → `unused-programs` suggestion with four evidence values (“no data ≠ unused”); its risk is reported as `unknown` (advisory only, not low-risk).
- **Rule pack + read-only manual list:** Playwright / pip / PyTorch cache roots (position-anchored) join the cleanable junk rules; Ollama / HuggingFace / LM Studio model caches, WSL/Docker `.vhdx` disks and ProgramData update packages are reported in a read-only `manual-cleanup` list and never enter any clean type.
- **Quick junk scan:** `scan <root> --quick` / `disk_scan quick:true` enumerates existing junk roots by rule anchors and walks only those (`quick:true`, `quickScope`); cleanup still goes through the same whitelist/guard/token gates.
- **MFT correctness, boundaries and speed:** USA fixup (root cause of the 351 GB vs 485 GB mismatch), ATTRIBUTE_LIST DATA extents, cache format v2, canonical `C:` drive key, `zeroReads` warnings, explicit rejection of 512-byte clusters, attribute-bound guards, cached ancestor paths + reverse directory aggregation (40k records 43.2 → 26.3 ms).
- **Other performance:** walk no longer calls realpath per directory; `staleFiles` is filtered at collection; program evidence has a 24h on-disk cache (`--refresh` forces refresh).
- **Governance:** CI compatibility matrix Node 18.15.0/20/22, structured docs gates, recursive test discovery, coverage thresholds for release scripts and raw coverage summary archived in `docs/`.

- **HTTP write-channel preview binding:** `/api/clean`, `/api/organize apply/rollback` and `/api/dedup rollback` require the one-time `planId` issued by a dry-run preview (10-minute TTL, server-side plan); direct/forged/reused/expired requests are rejected with 400, and the GUI previews before confirming.
- **Receipt semantics:** no fake success without per-item lines; `recycledConfirmedBytes` counts only moved items with a `recoveryKey` (`recycledUnverifiedBytes` listed separately); `currentUserSid` retries after failure; restore matching only accepts successful items.
- **State-file lock hardening:** transient Windows `EPERM/EACCES/EBUSY` on `open('wx')`/unlink/temp-file writes are retried with a bounded backoff; persistent errors end as `LOCK_TIMEOUT`; atomic-write failures keep their error code.
- **GUI quick scan & no-report clean center:** home quick-scan toggle (`/api/scan` passes `quick:true`, single root only); with no report the clean center is shown (recycle-bin empty still available).
- **Honest copy & read-only grading:** `unused-programs` risk is `unknown` (advisory only); the schedule page states it scans/reports only and registers/removes a Windows scheduled task; `disk_scan` description says it does not modify user files (writes report/cache); `disk_similar_images`/`disk_oddities` read-only hints asserted.
- **UNC roots & architecture:** `\\server\share` prefix preserved in scan-root paths; `escapedWhitelist` recorded in audit; `lib/ps.js` unified PowerShell runner; `clean.resultReceipt`; `guard.normKey`.
- **Tests & evidence (v0.12.0 release snapshot):** 59/59 checks, 85.47% lines / 87.01% functions; 33 injection verifications; 1M synthetic benchmark recorded (`docs/BENCHMARKS.md` §2.5).
- **17 MCP tools** (unchanged set): `disk_scan` / `disk_report` / `disk_explain_usage` / `disk_safety_check` / `disk_drives` / `disk_clean` / `disk_organize` / `disk_dedup` / `disk_health` / `disk_quota` / `disk_mftscan` / `disk_similar_images` / `disk_oddities` / `disk_audit` / `disk_recycle` / `disk_config` / `disk_job`.

> Download **v0.12.0** (tag `v0.12.0`, released 2027-01-02) from the [Releases](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases) page; the npm channel is still **0.7.1**. See [docs/RELEASE_NOTES-v0.12.0.md](docs/RELEASE_NOTES-v0.12.0.md).

## Unreleased (working tree)

Internal iterations after the v0.12.0 tag (v0.35.0–v0.37.0 and ongoing remediation) are tracked in [CHANGELOG.md](CHANGELOG.md) `[Unreleased]`:

- **v0.35.0:** `disk_explain_usage` reclaim buckets (`clean` / `irreversible` / `organize` / `review`) and the fixed MCP dialog benchmark (`scripts/mcp-dialog-bench.js`).
- **v0.36.0:** dual-host check (`node scripts/dev.js host-check`), known-flaky registry, release-guide freshness check and the one-time candidate rebuild rule.
- **v0.37.0:** split the recycle-bin execute segment and organize move out of the large functions; CHANGELOG-gate assessment (kept as-is).
- **Current working tree:** 61/61 checks (58 suites + 3 T1), 86.79% lines / 88.23% functions; 42 injection verifications.

## What's new in v0.11.0

**Actionable reports, oddities in the loop, cross-volume preview and an instance-per-run engine.**
The V9–V14 iteration after v0.10.0:

- **Actionable summary from a single source:** `executiveSummary(rep)` / `actionForType()` gives each category a title, risk, freeable bytes and recommended action; the CLI, Markdown, HTML and GUI overview all render it without re-deriving it.
- **Estimated vs actual freed:** `clean.execute` reports the bytes actually moved (`freedBytes`), and the audit log and GUI show the measured value instead of the estimate.
- **Oddities closed loop:** `scan --oddities` (MCP `oddities:true`, GUI checkbox, `schedule add --oddities`) runs a bounded read-only check and stores the summary in the report JSON; the GUI oddities tab reads it from the latest report first.
- **Cross-volume move preview (read-only):** `dedup.crossVolumePlan(groups)` picks the drive with the most copies as the merge target and totals mergeable groups/bytes plus copies to move; shown by the CLI, GUI and serve response.
- **Quality and real environment:** function coverage is reported alongside lines; `docs/REAL-ENVIRONMENT-CHECKLIST.md` records real Windows checks (MFT incremental vs `--refresh`, recycle-bin round trip, hardlink rollback, SMART, per-user quota).
- **Engine instance per run:** module-level mutable state moved into `createEngine(argv)` closures; `runSerialized`/`runChain` removed so in-process runs really run in parallel. `main`/`analyzeLooseDirs` are no longer exported; the `engine-edge` concurrency test now runs three trees and checks they never cross.
- **17 MCP tools** (same set as v0.10.0): `disk_scan` / `disk_report` / `disk_explain_usage` / `disk_safety_check` / `disk_drives` / `disk_clean` / `disk_organize` / `disk_dedup` / `disk_health` / `disk_quota` / `disk_mftscan` / `disk_similar_images` / `disk_oddities` / `disk_audit` / `disk_recycle` / `disk_config` / `disk_job`.

> Download **v0.11.0** (tag `v0.11.0`, released 2026-12-26) from the [Releases](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases) page; the npm channel is still **0.7.1**. See [docs/RELEASE_NOTES-v0.11.0.md](docs/RELEASE_NOTES-v0.11.0.md).

## What's new in v0.10.0

**Post-v0.9.0 review and hardening.** A full review turned into seven focused versions: a P0 fix in the MCP hardlink path, honest mutating-task isolation, a tighter release chain, stronger test gates, aligned docs, a reworked GUI report flow and unified CLI/MCP/GUI contracts.

- **P0 fixed:** `disk_dedup cmd=hardlink confirm:true` used to throw after the links were created; it now returns the real result, with a success-path test.
- **Isolation:** serve shutdown and GUI close wait for in-flight clean/organize/hardlink tasks instead of killing them.
- **Release chain:** publishing an already released version is refused, the installer's embedded engine hash is checked, and `RELEASE-STATUS.json` is written back after a release.
- **GUI:** archived reports are read-only, the clean confirmation lists the actual paths, progress no longer fakes a percentage, and dedup separates same-volume from cross-volume savings.
- **Contracts:** partial CLI results exit non-zero, emptying the recycle bin no longer needs a scan report, `disk_scan` is cancellable, and `oddities` is bounded and can run in the background.
- **17 MCP tools**: `disk_scan` / `disk_report` / `disk_explain_usage` / `disk_safety_check` / `disk_drives` / `disk_clean` / `disk_organize` / `disk_dedup` / `disk_health` / `disk_quota` / `disk_mftscan` / `disk_similar_images` / `disk_oddities` / `disk_audit` / `disk_recycle` / `disk_config` / `disk_job`.

> Download **v0.10.0** (tag `v0.10.0`, released 2026-12-23) from the [Releases](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases) page; the npm channel is still **0.7.1**. See [docs/RELEASE_NOTES-v0.10.0.md](docs/RELEASE_NOTES-v0.10.0.md).

## What's new in v0.9.0

**MCP became a two-phase, auditable agent protocol, and similar-image detection landed.**

- **Two-phase confirmation tokens.** A destructive MCP tool's dry-run now returns a one-shot `confirmToken`; executing requires `confirm:true` **plus** that token, bound to the tool, the action, the normalized type/paths, the current report fingerprint and the session (10-minute expiry, consumed once). **Breaking change for MCP clients that sent `confirm:true` alone.**
- **Progressive reads.** `disk_report` array sections accept `offset` and return `total` / `nextOffset`.
- **Similar images.** `disk-clean similar [roots...]`, the `disk_similar_images` MCP tool, and a **Similar Images** GUI tab (`POST /api/similar`), all read-only (dHash + a segment index; JPEG/PNG).
- **MFT overview is on by default.** A single NTFS drive-root scan first tries an MFT overview prepass (needs admin; falls back automatically). Disable with `--no-mft`, `scan.mftPrepass=false`, MCP `mft:false`, or the GUI checkbox. The overview is coarse and is never used for cleanup decisions.
- **15 MCP tools in v0.9.0**: `disk_scan` / `disk_report` / `disk_explain_usage` / `disk_safety_check` / `disk_drives` / `disk_clean` / `disk_organize` / `disk_dedup` / `disk_health` / `disk_quota` / `disk_mftscan` / `disk_similar_images` / `disk_audit` / `disk_recycle` / `disk_config`.
- **Runtime dependencies are no longer zero.** `jpeg-js` and `pngjs` (pure-JS image decoding) are the only ones; CI asserts a whitelist.
- `npm run bench` compares walk vs MFT on the same root, the `exports` map exposes a stable API, and the GitHub Actions are pinned to commit SHAs with zizmor and Dependabot.

> The npm channel is still at **0.7.1**: use the [Releases](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases) page to download **v0.9.0** (tag `v0.9.0`, released 2026-12-21) until the npm package is updated.

## What's new in v0.7.2

**Useful on a real disk.** Classification used to answer "Other - 76.6%" on a real 588 GB
drive full of game assets and model weights: the largest category was "unclassified".
It is now **11.8%**, and the report lists the biggest extensions that still have no rule,
so the gap points at itself instead of hiding inside a total.

- **Classification rebuilt from real occupancy**: game assets (`.pak` alone: 296.88 GB),
  AI model weights, build artifacts, mobile packages - plus directory context for names
  like `.bin` that carry no meaning on their own.
- **The GUI no longer asks for admin on every launch.** It never needed it for
  scan/clean/organize/dedup; the three features that do need it now say so explicitly.
- **Errors point somewhere**: `clean` with no type lists the options, `junk` suggests
  `junk-temp`, `scna` suggests `scan`. When nothing is close, it stays quiet.
- **`disk-clean doctor`** for first runs; **`report --html`** for a shareable single-file
  report; **`scan C:\ D:\`** now confirms the range before traversing minutes of disk.

See [docs/RELEASE_NOTES-v0.7.2.md](docs/RELEASE_NOTES-v0.7.2.md).
## What's new in v0.7.1

**Trustworthy data.** A patch release — no new capabilities, two batches of fixes.

- **Tests no longer touch your real data.** Twelve of the fifteen suites (as they stood then) read and wrote your actual `~/.disk-clean/`: scan reports were overwritten with temp-tree results, the audit log was polluted, and test files were sent to your recycle bin. Fully isolated now, with three guards — a static precheck, a **runtime probe** (every suite must record an isolated temporary HOME, checked by `test/_probe.js`), and a content-hash snapshot of the real directory taken before and after.
- **Reports have a provenance and a history.** Generation time and scan range now appear in the CLI, in MCP responses and in the GUI, with a ">24 h — rescan recommended" warning. Every scan is also archived (gzip) to `~/.disk-clean/reports/`, keeping the newest N via `retention.reports` — a config key that existed for several versions with nothing reading it. List them with `disk-clean report --history`.
- **`disk-clean build-info`** prints the version, commit and whether the tree was clean when this binary was built. The release `checksums.txt` carries the same commit, so a downloaded exe can be checked against the source revision instead of trusted by filename.
- **Suggestion lines fixed.** They printed `[junk-temp] junk-temp` because the CLI read `label` on an object whose field is `title`. The sample output documented in this README had been correct all along; the code was wrong.
- **Two dead config keys removed**: they were never read by the engine, yet the MCP tool description promised them as working features. (Which keys, and why: see CHANGELOG — this file documents what the tool *can* do, so it does not list capabilities that were deleted.)

See [docs/RELEASE_NOTES-v0.7.1.md](docs/RELEASE_NOTES-v0.7.1.md) for details.

## What's new in v0.6.0

**Security hardening — upgrade recommended for all v0.5.x users.** An independent review of v0.5.0 found one P0 and several safety defects; all were reproduced before being fixed.

- **Hardlink merges no longer accept sampled matches (P0, irreversible data loss).** Files over 32MB are compared by head-64KB + tail-64KB only and flagged `approx:true` — but CLI, MCP and GUI all merged those groups anyway. Reproduced: two 33MB files with identical head/tail and different middles became a hardlink, and the second file's content was gone, with the `.dsk-dup-bak` backup already deleted. `hardlinkGroup()` now refuses approx groups outright; exact groups still merge normally, and MCP points the model at `disk_clean duplicates` (recycle bin, recoverable) instead.
- **The safety gate is now genuinely single-source.** README claimed the protected-path list lived only in `lib/guard.js`; four more copies were alive (each with 7 segments instead of 16, missing `windows.old`, `boot`, `efi`, `recovery` and 5 more), and the copy in `organize.js` also lacked the trailing match — so `C:\Users\me\windows` was refused by clean and allowed by organize.
- **Hardlink merging consults the gate**, and a scan root that is itself protected (`C:\Windows\System32\drivers`) is now refused instead of walked.
- **Organize destinations can no longer traverse**: `C:\整理区\..\boot\x` used to pass a prefix regex and resolve to `C:\boot\x`.
- **Partial cleans no longer report success.** If 3 of 5 items are locked or denied, the tool now returns `partial:true` and the MCP layer raises `isError`, so a model cannot announce "cleanup complete".
- **`dedup-map.json` has one schema** (MCP wrote `entries`, CLI/GUI wrote `merged` — so files merged by the AI could not be rolled back elsewhere); recycle-bin matching uses `canonKey` on both paths (GUI could not list its own short-name cleanups); rollback maps are written atomically; malformed URL escapes return 400 instead of throwing.
- **Release integrity**: a stale `checksums.txt` from CI's own build used to ship alongside the local exe — v0.5.0 shipped `sha256=72ce9f21…` for an exe hashing `3cbdc188…`. The publish script now recomputes, uploads and *downloads back to verify*.

New `test/safety-gates.js` guards every item above — including an end-to-end proof with real >32MB files. The authoritative suite list is `test/all.js` (never restate a suite count here: `test/docs-consistency.js` fails the build when a number in this file disagrees with the code).

## What's new in v0.5.0

- **AI integration moved to MCP**: a built-in [MCP](https://modelcontextprotocol.io) server (`disk-clean mcp`, stdio, no runtime dependencies at the time) exposes the disk tools to any MCP client — DeepSeek Harness, Claude Desktop, Cursor. The previous DSH-only plugin form (~3400 lines of DSH-specific code that could never render its panel in the shipped build) is gone.
- **MCP tools at the time**: `disk_scan` / `disk_report` / `disk_drives` / `disk_clean` / `disk_organize` / `disk_dedup` / `disk_health` / `disk_quota` / `disk_mftscan` / `disk_audit` / `disk_recycle` / `disk_config`, each carrying MCP annotations (`readOnlyHint` / `destructiveHint`). Destructive tools are **dry-run by default** and require an explicit `confirm:true`.
- **One safety gate, one source**: new `lib/guard.js` (protected paths / OneDrive / scan-root membership) replaces the copies in `clean.js`, `organize.js` and `serve.js`. Protected segments grew to 16 (adds `Windows.old`, `$Windows.~BT`, `Recovery`, `PerfLogs`, `MSOCache`, `Config.Msi`, `Boot`, `EFI`).
- **One version source**: new `lib/version.js`. The version used to live in 6 places; now one is writable and the rest derive from it, `bump-version.js` self-verifies, and `test/version-consistency.js` guards against drift.
- **Real defects fixed**: a 0-item clean no longer reports success; emptying the recycle bin reports the true item count and flags it irreversible; hardlink rollback is now an atomic sequence (no whole-file reads, no delete-then-write); static file serving uses `path.relative` for containment; query-string tokens are rejected by default; temp detection is exact-segment (`temporary-report` is no longer mistaken for a temp dir).

## What's new in v0.4.1

- **OneDrive cloud-safe**: `\OneDrive\` files are counted but excluded from dedup hash and destructive suggestions; report/UI shows "OneDrive cloud files excluded (avoids silent download/delete)".
- **Bulk low-risk clean**: Clean Center → "One-click clean (low-risk)" previews `junk-temp` + `empty-dirs` together, single confirm; medium/high-risk types still require per-card confirm.
- **Health trend**: `/api/health-check` returns `trend` sparklines (last 20) with 60s history throttle + 30s cache; UI shows Temp/Wear/Error trends.
- **Recycle restore (audit-matched)**: `GET /api/recycle/list` / `POST /api/recycle/restore` + Clean Center "Recycle restore" (scope A).
- **Engine-core single source**: `lib/engine-core.js` is the sole editable core; `lib/engine.js` is a thin wrapper, plugin shims hybrid-require it.

## Screenshots

> The GUI ships as a native WebView2 window. The three views below are the ones worth seeing first; sample screenshots live in `docs/images/` (home.png / clean.png / config.png), so run `disk-clean doctor` to get a working setup and see them live.

| View | What it answers |
|---|---|
| **Scan result** | Where the space went: category share, top directories, top files, junk points, and the action suggestions with a risk level on each. |
| **Organize plan** | Which loose directories would move to `<drive>:\整理区\<category>\`, how much each would free, and the exact command to run (dry-run by default, rollback-able). |
| **Disk health** | SMART/SSD status: temperature, wear, power-on hours, and unreadable-sector counters, with a per-disk grade. |

## Why disk-clean?

| Feature | disk-clean | WizTree | CCleaner | 360/火绒 |
|---|---|---|---|---|
| Fast scan via raw NTFS MFT (admin) | ✅ **faster** (measured ~8× on one machine; not a per-machine guarantee) | ✅ | ❌ | ✅ |
| Move dirs to `整理区` with **rollback** | ✅ | ❌ | ❌ | ❌ |
| **Rewrite desktop/start-menu shortcuts** after moving program dirs | ✅ (unique) | ❌ | ❌ | ❌ |
| Duplicate detection (user zones, hash-based) | ✅ | ❌ | ✅ | ✅ |
| **Full-disk dedup + hardlink merge** | ✅ | ❌ | ❌ | ❌ |
| **Per-user quota analysis** | ✅ | — | ❌ | ❌ |
| **SMART / SSD health check** | ✅ | — | ❌ | ❌ |
| Audit log (JSONL) of every action | ✅ | ❌ | ❌ | ❌ |
| Readable **Markdown report** (Chinese template; quick-scan scope section bilingual) | ✅ | ❌ | ❌ | ❌ |
| Recycle-bin safety (not permanent delete) | ✅ | ❌ | ✅ | ✅ |
| OneDrive cloud-safe (stats kept, no hash/delete) | ✅ | ❌ | ❌ | ❌ |
| Bulk low-risk one-click clean | ✅ | ❌ | ❌ | ❌ |
| Developer/AI cache awareness (pip / PyTorch / Playwright; Ollama / HuggingFace / LM Studio / WSL vhdx read-only list) | ✅ | ❌ | ❌ | ❌ |
| Open source, no telemetry, no ads | ✅ | ✅ | ❌ | ❌ |
| **AI integration (MCP, any client)** | ✅ | ❌ | ❌ | ❌ |

> WizTree's per-user quota / SMART support is unverified (no primary-source evidence in this repository), so those cells are marked `—` rather than `✅`.

---

## Install

### Option A — single EXE (recommended)

Download `disk-clean-win-x64.exe` from [Releases](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases) — no Node.js required.

```powershell
.\disk-clean-win-x64.exe scan D:\
```

### Option B — via Node.js (>= 18.15)

```powershell
npm install -g disk-clean    # or: git clone + npm link
disk-clean scan D:\
```

> The npm channel is at **0.7.1** (last published 2026-09-12) and predates the GUI split, the
> two-phase MCP tokens and similar-image detection. The latest GitHub Release is **v0.12.0**
> (released 2027-01-02) with the Windows exe and installer (`npm install -g disk-clean@latest`
> still gives the older published build).

### Option C — MCP server (AI-driven, works with any client)

`disk-clean mcp` starts a standard **MCP (Model Context Protocol)** server that exposes 17 disk tools over stdio (including `disk_similar_images` for perceptual image matching and `disk_job` for background read-only tasks). No SDK, no build step.

> **npm caveat:** the npm package is still **0.7.1**, which predates the two-phase token and similar-image tool.
> For the current tool set use the v0.12.0 Release exe (`disk-clean-win-x64.exe mcp`)
> or this repository (`node bin/disk-clean-mcp.js`); the `npx` snippet below only gives the legacy npm build.

```jsonc
// Legacy npm channel (0.7.1); for current capabilities point command/args at the Release exe or repo checkout
{
  "mcpServers": {
    "disk-clean": { "command": "node", "args": ["bin/disk-clean-mcp.js"] }
  }
}
```

Then just ask:
> "D: is nearly full — scan it, tell me what's safe to remove, then clean up temp files and empty folders."

The typical call chain is `disk_drives` (capacity) → `disk_scan` (build a report) → `disk_clean` (dry-run preview, then `confirm:true` + the one-shot `confirmToken` from that preview). **Destructive tools only preview unless explicitly confirmed**, and the token binds the execution to exactly what was previewed (it expires after 10 minutes and is consumed once); system paths, OneDrive folders and anything outside the scanned roots are refused outright. For local development use `node bin/disk-clean-mcp.js` directly.

<details>
<summary><b>Wiring it into DeepSeek Harness (DSH)</b></summary>

DSH reads MCP servers through its `@deepseek-ai/dsh-mcp-client` plugin. Add one row to your agent preset's `agent.cordis.yml` (**no custom JS**; tools surface as `mcp__disk-clean__disk_scan` and friends):

```yaml
- name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: disk-clean
    transport: stdio
    command: node
    args: ['D:\\deepseekHerness\\disk-clean-cli\\bin\\disk-clean-mcp.js']
```

With the npm package installed globally you can use `command: npx` and `args: ['-y', 'disk-clean', 'mcp']` instead.

> Before v0.5.0 this repo shipped a DSH-only agent preset (`plugin/`). It is gone: ~3400 lines of DSH-specific code, a duplicated engine, a panel that could not render in the shipped build, and zero test coverage. The row above provides the same capability with no maintenance surface.
</details>

### Option D — Native GUI (WebView2 window)

Download `disk-clean-setup-<ver>.exe` from [Releases](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/releases) — a native desktop window (WinForms + WebView2) with a zh/en dashboard whose UI strings are bilingual (guarded by `test/gui-i18n.js`): one-click scan, suggestions, cleanup, plus advanced tabs (organize / health / dedup / similar images / odd files / quota / MFT / schedule / config / audit). The installer detects and bootstraps .NET 8 Desktop Runtime and WebView2 when missing. See [docs/GUI-PLAN.md](docs/GUI-PLAN.md) and [README.zh-CN.md](README.zh-CN.md).

---

## Quick start

```powershell
# 1. Scan a drive (report: JSON + Markdown)
disk-clean scan C:\ D:\

# 2. Read the report (terminal summary + Markdown render)
disk-clean report

# 3. Generate an organize plan (loose dirs → <drive>:\整理区\<category>\)
disk-clean organize plan

# ...also include program/game dirs (⚠ moves will rewrite shortcuts)
disk-clean organize plan --include-program

# 4. Preview, then actually move (dry-run by default; --yes to run)
disk-clean organize apply
disk-clean organize apply --yes

# 5. Undo the last batch (moves + shortcuts restored)
disk-clean organize rollback --yes

# 6. Clean junk (temp / empty dirs / duplicates / recycle bin)
disk-clean clean empty-dirs              # preview
disk-clean clean empty-dirs --yes        # execute (moves to recycle bin)

# 7. Fix broken shortcuts manually
disk-clean fix-shortcuts pairs.json

# 8. View the audit log
disk-clean audit

# 9. Fast MFT scan (needs admin; raw NTFS MFT read, measured ~8× faster than traversal on one machine)
disk-clean mftscan D:

# 10. Full-disk duplicate detection (excludes system/program dirs)
disk-clean dedup D:\

# 11. Merge duplicates into hardlinks to free space (rollback-able)
disk-clean dedup D:\ --hardlink --yes
disk-clean dedup rollback

# 12. Per-user quota analysis (needs admin)
disk-clean quota C:

# 13. SMART / SSD health check
disk-clean health

# 14. Create a system restore point before destructive ops
disk-clean organize apply --yes --restore-point

# 15. English report
disk-clean scan D:\ --lang en

# 16. Start the MCP server (for AI clients; stdio, long-running)
disk-clean mcp
```

---

## Commands

| Command | Description |
|---|---|
| `scan [roots...]` | Full scan with smart suggestions (loose dirs, duplicates, stale/old large files, junk, empty dirs, unused programs (read-only)). Emits `report.json` + `report.md`. `--quick` (MCP `quick:true`) is a quick junk-only scan: it enumerates the existing junk roots by rule anchors (per-profile Temp / dev caches / browser profile caches / Windows Temp·Prefetch·Update cache) and walks only those, marking the report `quick:true` with `quickScope`; cleanup still goes through the same whitelist/guard/token gates. On a single NTFS drive root it first tries an MFT overview prepass (needs admin; any failure falls back to pure traversal; overview is coarse and never used for cleanup decisions). Disable with `--no-mft`, `scan.mftPrepass=false`, MCP `mft:false`, or the GUI checkbox. |
| `report [file]` | Render a saved report (terminal + Markdown). `--history` lists the archived reports (every scan is archived and the most recent N are kept, configurable via `retention.reports`; archives are gzip and are read back transparently). |
| `organize plan` | Generate organize plan: loose dirs → `<drive>:\整理区\<category>\`. `--include-program` adds program/game dirs with a shortcut-fix warning. |
| `organize apply [file]` | Execute a plan. **Dry-run unless `--yes`.** Program dirs require `fixShortcuts`; shortcuts are rewritten and restored on rollback. |
| `organize rollback` | Undo the last batch (moves + shortcuts). **Dry-run unless `--yes`.** |
| `clean <type> [paths...]` | `junk-temp` \| `empty-dirs` \| `duplicates` \| `stale-large` \| `old-files` \| `recycle-bin`. Add `--older-than <dur>` (e.g. `24h` / `7d` / `1y`; `junk-temp` / `stale-large` / `old-files` only) to clean only items older than that age (mtime and birthtime must both be older; atime is ignored). At most 500 paths per batch; when more candidates remain, `--continue` runs further batches (with `--yes`), while MCP/GUI use the returned `nextCursor`. **Dry-run unless `--yes`.** Items go to the recycle bin (recoverable); only recycle-bin emptying is permanent. |
| `recycle list` / `recycle restore <key...>` | List recycle-bin items this tool cleaned (matched via the audit log) and restore them to their original path. Restore previews unless `--yes`; same-name conflicts are renamed, never overwritten. |
| `fix-shortcuts <pairs.json>` | Rewrite `.lnk` files pointing at moved paths (Desktop / Start Menu / Taskbar). **Preview unless `--yes`.** |
| `audit` | Show the JSONL audit log. |
| `config` | Rules config: exclude prefixes, thresholds, retention, and `scan.mftPrepass` (default true). |
| `schedule` | Scheduled scans via Windows Task Scheduler (`add` registers a task; scans and reports only, never cleans; `remove` previews unless `--yes`). |
| `mftscan <drive>` | **Experimental:** raw NTFS MFT scan (needs admin) — measured ~8× faster than directory traversal on one machine; parses fragmented $MFT runlists, rebuilds full paths (including `topFiles`), sizes via alloc/real rule. Defaults to `D:` with an explicit notice if omitted. Repeat runs use an incremental USN-journal cache (`%USERPROFILE%\.disk-clean\cache\mft-<D>.cache`); `--refresh` ignores it and re-reads the whole $MFT. The cache only accelerates MFT-derived views — the full walk and every clean/organize/dedup decision always run live. Any uncertainty (no admin, non-NTFS, USN unavailable, journal wrap/reset, failed validation) silently falls back to a full read. |
| `dedup [roots...]` | Full-disk duplicate detection (excludes system/program dirs; head/tail + full-hash strategy). `--hardlink --yes` merges duplicates into hardlinks; `dedup rollback` restores. |
| `similar [roots...]` | Read-only perceptual-hash similar image detection (JPEG/PNG; `--threshold 0-7`, `--min-bytes`, `--max-files`, `--max-file-bytes` default 64MB, `--max-pixels` default 40MP, `--json`). Oversized images go to `skipped.tooLarge`/`tooManyPixels`; known unsupported formats (webp/gif/bmp/tif/heic) are counted in `skipped.unsupportedFormat`. Similar is not identical; nothing is deleted. Also in the GUI Similar Images tab. |
| `oddities [roots...]` | Read-only odd-file detection: empty files, unreadable files (open/read errors with code) and broken symlinks/junctions. `--max-items`, `--max-files`, `--min-age-days`, `--json`. Skips protected/cloud dirs, never deletes. Also `disk_oddities` MCP tool and GUI Odd Files tab. |
| `quota [drive]` | Per-user quota analysis via MFT (needs admin; defaults to `C:` with an explicit notice): users ranked + per-user Downloads/Documents/Desktop/... breakdown. Shares the incremental MFT cache; `--refresh` forces a full re-read. |
| `drives` | List local drives with real volume capacity (total / used / free / usage). Same source as the `disk_drives` MCP tool and the GUI drive cards. |
| `health` | SMART / SSD health: temperature, wear %, power-on hours, read/write errors with a health grade. |
| `mcp` | Start the **MCP server** (stdio, 17 tools) for DeepSeek Harness / Claude Desktop / Cursor and any other MCP client. stdout carries protocol messages only; diagnostics go to stderr. |
| `doctor` | Environment self-check and first-run guidance: Node version, writable state dir, admin rights, whether the latest report is stale, recycle-bin access - each with the command to run next. Run this first. |
| `build-info` | Print this build's identity as JSON (`version` / `commit` / `dirty` / `builtAt`). Use it to prove a downloaded exe is the published build: the published `checksums.txt` carries the same commit. |
| `--restore-point` | Add to `clean` / `organize apply` to create a system restore point first (fails gracefully if protection is off). |
| `--lang en\|zh` | UI language for CLI messages/help and report structural labels (default zh; `en` switches the CLI shell to English). |
| `--no-mft` | Add to `scan` to skip the default MFT overview prepass (single drive root). Equivalent config: `scan.mftPrepass=false`. |

---

## Safety model

- **Dry-run by default** — every destructive command prints what it *would* do; pass `--yes` to actually run.
- **Recycle bin** — junk/empty/duplicate items are moved to the recycle bin, not permanently deleted.
- **Rollback** — directory moves append to `organize-map.json`; `organize rollback` restores the last batch (including shortcuts).
- **Protected paths** — 16 protected segments are always refused: `\windows\`, `\windows.old\`, `\program files\`, `\program files (x86)\`, `\programdata\`, `\winsxs\`, `\system volume information\`, `\$recycle.bin\`, `\$windows.~bt\`, `\$windows.~ws\`, `\recovery\`, `\perflogs\`, `\msocache\`, `\config.msi\`, `\boot\`, `\efi\`. The list exists in exactly one place (`lib/guard.js`), and `test/docs-consistency.js` fails if this enumeration and that list stop matching.
- **OneDrive cloud sync** — paths containing a `\OneDrive\` segment are refused for destructive operations too (deleting syncs to the cloud; hashing triggers silent placeholder downloads).
- **Audit log** — every action is appended to `~/.disk-clean/audit.jsonl` (time / type / paths / result / real item counts).
- **Exit codes** — 0 ok · 1 error (bad arguments or runtime failure) · 2 partial/unknown result (some items failed or could not be verified; see output) · 3 scan cancelled.

State files live in `~/.disk-clean/`:
```
audit.jsonl            # audit log
report.json / .md      # latest report
reports/               # report history (one gzip archive per scan, newest N kept)
organize-map.json      # rollback mapping
organize-plan.json     # last plan
```

---

## Example output

```
▶ 正在扫描: D:\
✔ 扫描完成  (43.1s)
  总大小   : 630.2 GB   文件: 1381931   目录: 196460
  报告     : C:\Users\Administrator\.disk-clean\report.json
  Markdown : C:\Users\Administrator\.disk-clean\report.md

── 智能建议 ──
  [organize-folders] 目录整理建议 — 13 项 (164.0 GB)
  [stale-large] 清理长期未使用的大文件 — 14 项 (15.4 GB)
  [duplicates] 重复文件 — 46 组 (可释放约 110 MB)
  [recycle-bin] 清空回收站 — 67 MB
  [empty-dirs] 删除空文件夹 — 4490 项

▶ MFT 直读扫描: D:
✔ 扫描完成  (5.5s)   ← raw MFT read (measured ~8× faster on one machine)
  D:  总大小: 532 GB  文件: 1362274  目录: 196450

▶ 全盘重复检测: D:\
✔ 扫描完成  (35.1s)  重复组: 1503  可释放: 17.3 GB

▶ 配额分析: C:
  administrator   1.1 TB  (74.9%)
      ├ Desktop  77.8 GB
      ├ AppData  875 GB
```

See [docs/demo-report.md](docs/demo-report.md) for a full Markdown report sample.

---

## Support & feedback

- **Bugs / feature requests / usage questions**: open an issue via the [issue chooser](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/issues/new/choose) (bug, feature and question templates). Include the version (`disk-clean --version`), the command or MCP call, and only redacted report excerpts — never upload full reports, audit logs or personal paths.
- **Security or data-loss reports**: do **not** open a public issue; use the private channel in [SECURITY.md](SECURITY.md).
- **Response expectations**: best-effort maintenance, no SLA. Periodic checks and feedback triage are listed in [docs/MAINTENANCE.md](docs/MAINTENANCE.md).
- **Disk classification gaps**: run `node scripts/analyze-report.js <report.json>` on a redacted report to see the "Other" share and rule suggestions.

---

## Development

```powershell
npm run check     # syntax check all modules
npm test          # full suite (58 suites, incl. MCP protocol + rules integrity + safety gates + docs consistency + browser E2E)
npm run mcp       # start an MCP server locally
node scripts/analyze-report.js report.json   # read-only: "Other" share, uncategorized top, rule suggestions
powershell -File scripts\build-sea.ps1   # build exe + sha256 (adds the build fingerprint)
```

- Engine: `lib/engine-core.js` (the only editable core) → `lib/engine.js` (thin wrapper) — Node native `fs` plus two pure-JS image decoders (`jpeg-js` / `pngjs`), PowerShell used only for COM shortcut fixing.
- Safety gate: `lib/guard.js` (single source). Version: `lib/version.js` (single source).
- MCP: `lib/mcp/server.js` (protocol core, no SDK dependency) + `lib/mcp/tools.js` (17 tools, all thin wrappers over `lib/*`; long read-only tasks can also run in the background via `disk_job`, with native progress/cancellation).
- The CLI and the MCP server are both thin shells — there is no second copy of the business logic.

## Reusable process

See [docs/RELEASE-PLAYBOOK.md](docs/RELEASE-PLAYBOOK.md) — the step-by-step SOP for building the CLI/GUI, publishing to GitHub and npm, and shipping Release assets (reuse for new projects). GUI specifics live in the `gui-development` skill; release specifics in `release-sop`.

## Roadmap

See [ROADMAP.md](ROADMAP.md) — Phase 0–18 are complete as a history of capability development (the optional health-summary item remains unscheduled). Next steps are in [docs/DIRECTION-REVIEW-2026-12-12.md](docs/DIRECTION-REVIEW-2026-12-12.md) and the latest retrospective [docs/COMPREHENSIVE-REVIEW-2026-12-27.md](docs/COMPREHENSIVE-REVIEW-2026-12-27.md).

## License

[MIT](LICENSE)
