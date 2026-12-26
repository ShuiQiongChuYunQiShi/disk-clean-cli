# Contributing

Thanks for your interest in disk-clean! All contributions are welcome.

## Development setup

```powershell
git clone <your-fork>
cd disk-clean
npm ci                 # from the lockfile (dev deps: esbuild, postject; runtime deps: jpeg-js, pngjs)
npm run check          # syntax check every product module
node test/all.js       # full suite (the authoritative list is test/_suites.js)
```

## Project layout

```
bin/disk-clean.js      CLI entry (also --internal-scan self-spawn mode for SEA)
bin/disk-clean-mcp.js  MCP stdio entry
lib/engine-core.js     scan/analysis core (lib/engine.js is a thin wrapper)
lib/mcp/               MCP server, tools and two-phase tokens
lib/serve.js           HTTP layer for the GUI
lib/guard.js           the single safety gate (protected paths / OneDrive / roots)
lib/clean.js           junk cleanup (recycle-bin safe)
lib/dedup.js           duplicate scan, hardlink merge and rollback
lib/organize.js        organize plan/apply/rollback + shortcut fixing
lib/audit.js           audit log + state files (~/.disk-clean/)
scripts/               build, release and dev tooling
gui/                   WebView2 desktop app (gui/web is the zero-dependency frontend)
installer/             Inno Setup installer and WinGet manifests
docs/                  SOP, reviews, release notes and plans
test/                  the suites registered in test/all.js
```

## Rules

- **Runtime dependencies are a whitelist.** The only allowed ones are the pure-JS image decoders
  `jpeg-js` and `pngjs`. CI asserts this (`build.yml`), and adding one requires updating
  `README.md`, `README.zh-CN.md` and `docs/CAPABILITY-MATRIX.md` in the same change.
- **Safety first.** Destructive CLI paths are dry-run by default and need `--yes`; MCP
  destructive tools need `confirm:true` **plus** the `confirmToken` issued by the dry-run.
  Every destructive path writes to the audit log, is rollback-able, and refuses protected
  system paths (the rules live only in `lib/guard.js`).
- Keep user-facing messages Chinese; the report has an `--lang en|zh` switch for its structural labels.
- Run `npm run check` and `node test/all.js` before committing. Release-related changes also
  need `node scripts/dev.js verify` and a clean `npm run coverage:check`.

## Feedback and issues

Issues are the main feedback channel; no response-time SLA is promised, but every report is read.

- **Bug**: open a [bug report](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/issues/new/choose) and include the version, command run, redacted report summary/category sections, and expected vs actual.
- **Feature**: open a [feature request](https://github.com/ShuiQiongChuYunQiShi/disk-clean-cli/issues/new/choose) describing the scenario, why it matters, and rough acceptance criteria.
- **Question / usage**: use the question template with the version and a redacted command/output excerpt.
- **Security / data loss**: do NOT open a public issue. See [SECURITY.md](SECURITY.md) for the private channel.
- **Privacy**: never upload a full report, audit log, or personal paths with usernames. Paths only, redacted.
- **Maintainers**: periodic checks and feedback triage live in [docs/MAINTENANCE.md](docs/MAINTENANCE.md).

## Building the release exe

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-sea.ps1
# → dist\disk-clean-win-x64.exe + .sha256 + checksums.txt
```

Release/publish steps (approval gate, fingerprint assertion, Release assets) are documented in
`docs/RELEASE-PLAYBOOK.md` and the per-version `docs/release-guide-v<ver>.md`.
