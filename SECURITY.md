# Security Policy

disk-clean moves and deletes user files, so every safety bug is treated as high priority.

## Supported versions

Only the latest release on GitHub Releases is supported. The npm channel may lag behind
(see `README.md`); please reproduce on the latest release before reporting.

## Reporting a vulnerability

**Do not open a public issue for a security problem.**

- Preferred: use GitHub's private vulnerability reporting
  (repository **Security** tab → **Report a vulnerability**).
- If that is not available, contact the maintainer through their GitHub account
  (`@ShuiQiongChuYunQiShi`) and ask for a private channel. Do not paste details into a public issue.

## What to include

- The command or MCP tool call, and the version (`disk-clean --version`, `disk-clean build-info`).
- The `summary` section of `~/.disk-clean/report.json` (paths only, no file contents).
- Whether anything was unexpectedly moved or deleted (include `organize-map.json` if relevant).
- A minimal reproduction, if you have one.

## Disclosure

Please give the maintainer time to release a fix before public disclosure. Once a fix is
published, the issue can be discussed publicly.
