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

## Build provenance

CI builds `disk-clean-win-x64.exe` and attaches a GitHub build-provenance attestation
(`actions/attest-build-provenance`) on version tag pushes and manual dispatches. A CI-built
artifact can be verified with:

```powershell
gh attestation verify disk-clean-win-x64.exe --repo ShuiQiongChuYunQiShi/disk-clean-cli
```

**Scope limit:** GitHub Release assets are currently produced by the local, human-approved
`scripts/publish-release.ps1` flow; their bytes differ from the CI build (`builtAt` and build
environment differ). The attestation therefore covers the **CI artifact only**, not the
downloaded Release asset, until the release pipeline is aligned with the attested CI build.
Release assets remain verifiable through `build-info` plus `checksums.txt` as before.

## Disclosure

Please give the maintainer time to release a fix before public disclosure. Once a fix is
published, the issue can be discussed publicly.
