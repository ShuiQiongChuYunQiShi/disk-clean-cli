# publish-release.ps1 - One-command GitHub Release publish
# Usage: powershell -File scripts\publish-release.ps1 <ver> -ApprovalFile <wharf-approval.json> [-PublishNpm]
#   e.g. powershell -File scripts\publish-release.ps1 0.12.0 -ApprovalFile <wharf-approval.json>
# Requires: $env:GH_TOKEN (fine-grained PAT with **Contents: Read and write**),
#           gh at C:\Program Files\GitHub CLI\gh.exe or in PATH
#
# HUMAN APPROVAL IS REQUIRED (S4): WHARF-ONLY. This script exits 1 unless it is
# given -ApprovalFile <wharf-approval.json>, created by the wharf approval flow:
#   wharf release disk-clean --version <ver>  -> board -> pending -> "approve and run"
# The wharf job then invokes this script with -ApprovalFile. Local `approval.js confirm`
# / `--session` is retired; approval.js check only validates wharf approval documents
# (version + commit + confirmed + TTL; artifacts hashed when present). There is
# deliberately no --yes / --force / --skip-approval: an approval gate with a bypass is
# not a gate. See scripts\approval.js and docs\WHARF-APPROVAL.md for what this can and
# cannot defend against (it is a procedural gate, not a sandbox).
#
# METHOD: validate every step explicitly and exit 1 on the first failure.
# The previous version created nothing (release create returned 403, asset upload
# said "release not found") yet printed "Publish verified: v0.5.0" and exited 0
# (issue G51). A false success is worse than a failure: it makes everyone believe
# the release shipped. So key steps are re-checked against the API instead of
# trusting a single command's exit code.
#
# IRON RULE: this file is ALL ASCII. PowerShell 5.1 reads a BOM-less UTF-8 file
# as ANSI/GBK, which corrupts non-ASCII text into parser errors (issue G46).
param([string]$ver, [switch]$PublishNpm, [string]$ApprovalFile, [switch]$EnvCheck, [switch]$Rerelease)
$ErrorActionPreference = 'Continue'   # native stderr noise must not become a terminating error

# Fail writes to stderr directly instead of using Write-Error. PowerShell 5.1 turns
# Write-Error into a "CategoryInfo / FullyQualifiedErrorId" block that buries the actual
# reason under script source lines. The refusal message IS the user interface of this
# script - when a release is blocked, that sentence is the only thing the human needs to
# read, so it has to come out intact. Defined here so the early argument checks can use it.
function Fail($msg) { [Console]::Error.WriteLine($msg); exit 1 }

if (-not $ver) { Fail "Usage: publish-release.ps1 <ver>  e.g. 0.5.0" }
# wharf stores versions with a leading v (v0.8.0); the release tooling uses x.y.z.
if ($ver) { $ver = $ver -replace '^[vV]', '' }
if ($ver -notmatch '^\d+\.\d+\.\d+$') { Fail "Version must be x.y.z" }

$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$gh = "C:\Program Files\GitHub CLI\gh.exe"
if (-not (Test-Path $gh)) { $gh = "gh" }

$tag = "v$ver"

# Release identity and the artifact list come from the manifest (S3), not from
# literals repeated across scripts and docs. The old literals drifted: the repo
# name, asset names and the checksums format each lived in several places.
$manifestPath = Join-Path $root "disk-clean.config.json"
if (-not (Test-Path $manifestPath)) { Fail "missing disk-clean.config.json" }
$manifest = Get-Content $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$repo = $manifest.repo
# NOTE: $apiHeaders is built later, right after the credential block. Building it here
# would capture an empty GH_TOKEN whenever the value comes from the credentials file.

# The manifest declares names and paths with a ${version} placeholder, and BOTH must be
# expanded. v0.7.1 shipped a defect where only the path was: the asset-name lookup then
# compared "disk-clean-setup-${version}.exe" against the real name, failed to find the
# installer, and - worse - wrote that literal placeholder into the published
# checksums.txt and SHA256SUMS.txt. The only symptom was a confusing
# "remote setup size != local", which is why this is now gated by a static assertion
# in test/approval-gate.js.
function Expand-Version([string]$s) { return ($s -replace '\$\{version\}', $ver) }
function ManifestPath($asset) { return (Expand-Version $asset.path) }
function ManifestName($asset) { return (Expand-Version $asset.name) }
$engineAsset = $manifest.release.assets | Where-Object { $_.role -eq 'engine' } | Select-Object -First 1
$setupAsset = $manifest.release.assets | Where-Object { $_.role -eq 'installer' } | Select-Object -First 1
if (-not $engineAsset) { Fail "disk-clean.config.json declares no asset with role=engine" }
if (-not $setupAsset) { Fail "disk-clean.config.json declares no asset with role=installer" }

# Wrapper for native commands: returns @{ code; out } and never throws on stderr noise.
# Uses Start-Process with explicit redirection instead of `& $file @args | Out-String`:
# in a wharf job the pipeline form failed with "Cannot run a document in the middle of
# a pipeline: ...node.exe" even though the file is a real executable. Start-Process
# launches the file as an application and gives a real exit code.
function RunNative($file, $argList) {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'SilentlyContinue'
  $outFile = [IO.Path]::GetTempFileName()
  $errFile = [IO.Path]::GetTempFileName()
  try {
    $quoted = @($argList) | ForEach-Object {
      $s = [string]$_
      if ($s -match '\s') { '"' + ($s -replace '"', '\"') + '"' } else { $s }
    }
    $p = Start-Process -FilePath $file -ArgumentList $quoted -NoNewWindow -Wait -PassThru `
      -RedirectStandardOutput $outFile -RedirectStandardError $errFile
    $out = ''
    if (Test-Path $outFile) { $out += (Get-Content $outFile -Raw -Encoding UTF8) }
    if (Test-Path $errFile) { $out += (Get-Content $errFile -Raw -Encoding UTF8) }
    return @{ code = $p.ExitCode; out = [string]$out }
  } catch {
    return @{ code = -1; out = [string]$_.Exception.Message }
  } finally {
    Remove-Item $outFile, $errFile -ErrorAction SilentlyContinue
    $ErrorActionPreference = $prev
  }
}

function GetRelease($tagName) {
  try {
    return Invoke-RestMethod "https://api.github.com/repos/$repo/releases/tags/$tagName" -Headers $apiHeaders -TimeoutSec 30 -ErrorAction Stop
  } catch {
    return $null
  }
}

# ---------- 0) Release approval gate (S4) ----------
# Nothing else in this script may run first: no tag, no release, no upload.
# This is the only step whose failure means "a human has not agreed to this".
# Resolve node explicitly: a wharf job runs PowerShell with a narrower PATH than an
# interactive shell, so a bare 'node' can be CommandNotFoundException (observed on
# the first board-driven release). This only locates the interpreter; it does not
# weaken the gate.
$nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $nodeExe) {
  $candidates = @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
  )
  if ($env:NVM_SYMLINK) { $candidates += (Join-Path $env:NVM_SYMLINK 'node.exe') }
  if ($env:NVM_HOME) { $candidates += (Join-Path $env:NVM_HOME 'node.exe') }
  # nvm-for-windows default install location, last resort
  $candidates += 'D:\nvm4w\nodejs\node.exe'
  foreach ($c in $candidates) {
    if ($c -and (Test-Path $c)) { $nodeExe = $c; break }
  }
}
if (-not $nodeExe) { Fail "node not found in PATH or common install locations. Install Node.js or add it to PATH." }
# Same environment issue for git: a wharf job's PATH may omit Git for Windows.
# Fix the PATH itself, not only our own call sites: gh and npm are child processes
# that look up git/node themselves (gh release create failed with
# "unable to find git executable in PATH" even after our own git calls were fixed).
$gitExe = (Get-Command git -ErrorAction SilentlyContinue).Source
if (-not $gitExe) {
  $gitCandidates = @(
    (Join-Path $env:ProgramFiles 'Git\cmd\git.exe'),
    (Join-Path $env:ProgramFiles 'Git\bin\git.exe'),
    (Join-Path $env:ProgramFiles 'Git\mingw64\bin\git.exe')
  )
  foreach ($c in $gitCandidates) {
    if ($c -and (Test-Path $c)) { $gitExe = $c; break }
  }
}
if (-not $gitExe) { Fail "git not found in PATH or common install locations. Install Git or add it to PATH." }
$env:PATH = (Split-Path $nodeExe -Parent) + ';' + (Split-Path $gitExe -Parent) + ';' + $env:PATH

# -EnvCheck: answer "can this script run in THIS environment?" and exit.
# The first board-driven release failed five times on a narrower PATH than an
# interactive shell's (node, then git, then gh looking up git itself). Asking the
# question in the real job environment is cheap; discovering it through failed
# releases is not. No approval is read and nothing is written here.
if ($EnvCheck) {
  $ghExe = $gh
  if (-not (Test-Path $ghExe)) { $ghExe = (Get-Command gh -ErrorAction SilentlyContinue).Source }
  Write-Output "node: $nodeExe"
  Write-Output "git:  $gitExe"
  Write-Output "gh:   $ghExe"
  # Show what child processes will actually inherit: a resolved path without the
  # PATH injection still breaks gh/npm, which look the tools up themselves.
  Write-Output ("PATH[0]: " + $env:PATH.Split(';')[0])
  Write-Output ("PATH[1]: " + $env:PATH.Split(';')[1])
  if (-not $ghExe) {
    Fail ("EnvCheck failed: gh not found (looked at '$gh' and PATH)." +
          "`n  Install the GitHub CLI or add it to PATH.")
  }
  Write-Output "EnvCheck OK: node, git and gh resolve; child processes inherit the fixed PATH"
  exit 0
}
Write-Output "==> 0/7 release approval gate..."
# Release approval is WHARF-ONLY (2027-01-02): this script requires -ApprovalFile (the
# wharf approval document). Local approval.js confirm / --session is retired; approval.js
# check only validates a wharf approval file (--wharf-approval).
if (-not $ApprovalFile) {
  Fail ("Release blocked: release approval is wharf-only; local approval.js confirm is retired.`n" +
        "  1) wharf release disk-clean --version v$ver   (creates a pending approval AR-...)`n" +
        "  2) wharf board -> Approvals -> pending -> 'approve and run' (the wharf job invokes this script with -ApprovalFile)`n" +
        "  Or manually: wharf release disk-clean --version v$ver --approval-file <wharf-approval.json>")
}
$gateArgs = @('scripts\approval.js', 'check', '--version', $ver, '--wharf-approval', $ApprovalFile)
$gate = RunNative $nodeExe $gateArgs
if ($gate.out) { Write-Output $gate.out.Trim() }
if ($gate.code -ne 0) {
  Fail ("Release blocked: invalid wharf approval (-ApprovalFile $ApprovalFile).`n" +
        "  Approve on the wharf board so the job passes the approval file; local approval.js confirm is retired.`n" +
        "  There is no --yes / --force for this gate, by design.")
}

# ---------- 0b) Release prerequisites: curated notes + a run guide ----------
# These two files used to be "documented conventions" that nothing enforced, which is
# why releases could ship with no written record of what changed or how to verify it.
# A convention with no script behind it is not a rule (see docs/SOP-UPGRADE-PLAN.md 1.8).
foreach ($doc in @("docs\RELEASE_NOTES-v$ver.md", "docs\release-guide-v$ver.md")) {
  if (-not (Test-Path (Join-Path $root $doc))) {
    Fail ("missing $doc`n" +
          "  A release needs curated notes and a per-release guide before it ships.`n" +
          "  Generate the guide skeleton: node scripts/dev.js release-guide --version $ver")
  }
}
Write-Output "release prerequisites present (notes + guide)"

# ---------- 0c) Release docs gate (fail-closed) ----------
# RELEASE-STATUS.json must be valid and a pending release guide must be fresh
# (strict git check: shallow clone / unparseable guide / git failures block).
Write-Output "==> 0c/7 release docs gate (status JSON + guide freshness)..."
$docGateArgs = @('scripts\release-docs.js', '--check-guide', $ver)
if ($Rerelease) { $docGateArgs += '--rerelease' } else { $docGateArgs += '--for-publish' }
$docsGate = RunNative $nodeExe $docGateArgs
if ($docsGate.out) { Write-Output $docsGate.out.Trim() }
if ($docsGate.code -ne 0) {
  Fail ("Release blocked: release docs gate failed for v$ver`n" +
        "  Fix docs/RELEASE-STATUS.json and regenerate the guide: node scripts/dev.js release-guide --version $ver --force")
}

# 0d) The document-consistency gates that keep "current version" claims honest also run
# here: a release must not ship while README/skills/CHANGELOG disagree with the code.
Write-Output "==> 0d/7 docs consistency preflight..."
$dcGate = RunNative $nodeExe @('test\docs-consistency.js')
if ($dcGate.out) { Write-Output $dcGate.out.Trim() }
if ($dcGate.code -ne 0) {
  Fail ("Release blocked: docs-consistency failed.`n" +
        "  Fix the reported document drift before publishing.")
}

# Credentials: process env first, then ~/.disk-clean/credentials.json.
# This block deliberately sits AFTER the approval gate: "should this be released"
# comes before "is the toolchain able to release it". Reversed, a missing token
# reports as a credential problem and nobody learns the real blocker.
# The file fallback is not a convenience, it is required. Windows user-scope
# environment variables are snapshotted when a process starts, so setting one does
# not reach an already-running session or anything it spawns. Verified: right after
# [Environment]::SetEnvironmentVariable(...,'User'), a child of the running session
# still sees an empty $env:GH_TOKEN - which is how "I already set it" turns into a
# repeating false alarm.
function Resolve-Credential([string]$name) {
  $v = [Environment]::GetEnvironmentVariable($name, 'Process')
  if ($v) { return $v }
  $cf = Join-Path $HOME '.disk-clean\credentials.json'
  if (Test-Path $cf) {
    try {
      $j = Get-Content $cf -Raw -Encoding UTF8 | ConvertFrom-Json
      $p = $j.$name
      if ($p) { return [string]$p }
    } catch { return $null }
  }
  return $null
}

if (-not $env:GH_TOKEN) { $env:GH_TOKEN = Resolve-Credential 'GH_TOKEN' }
if (-not $env:GH_TOKEN) {
  Fail ("GH_TOKEN is not available.`n" +
        "  node scripts/dev.js credentials import   (import User-scope env vars into ~/.disk-clean/credentials.json)`n" +
        "  or set GH_TOKEN in this shell.")
}
# ~/.npmrc references ${NPM_TOKEN}, so the value must be in this process's environment
# for the npm publish step to authenticate. Injected here rather than exported globally:
# npm reads the file, and this keeps the secret out of a machine-wide variable.
if (-not $env:NPM_TOKEN) { $env:NPM_TOKEN = Resolve-Credential 'NPM_TOKEN' }

# Built only now, so it always carries a real token regardless of which source it came from
$apiHeaders = @{ Authorization = "Bearer $env:GH_TOKEN"; "User-Agent" = "dsh"; Accept = "application/vnd.github+json" }

# ---------- 1) Preflight: repo reachable with this token ----------
Write-Output "==> 1/7 preflight..."
try {
  $null = Invoke-RestMethod "https://api.github.com/repos/$repo" -Headers $apiHeaders -TimeoutSec 30 -ErrorAction Stop
} catch {
  Fail "Cannot read repo $repo with this token: $($_.Exception.Message)"
}
Write-Output "token can read $repo"

# ---------- 2) Ensure the tag exists and is pushed ----------
Write-Output "==> 2/7 tag $tag ..."
$rTag = RunNative $gitExe @('tag', '-l', $tag)
$hasTag = ([string]$rTag.out).Trim()
if (-not $hasTag) {
  Write-Output "creating local tag $tag"
  $r = RunNative $gitExe @('tag', $tag)
  if ($r.code -ne 0) { Fail "git tag failed: $($r.out)" }
}
$rRemote = RunNative $gitExe @('ls-remote', '--tags', 'origin', $tag)
$remoteTag = ([string]$rRemote.out).Trim()
if (-not $remoteTag) {
  Write-Output "pushing tag $tag"
  $r = RunNative $gitExe @('push', 'origin', $tag)
  if ($r.code -ne 0) { Fail "git push tag failed: $($r.out)" }
}
Write-Output "tag $tag is on the remote"

# Reusing a tag for different code would let this script upload HEAD's build under an
# already-released tag (the upload below uses --clobber). A normal release requires the
# tag to point at HEAD; -Rerelease is the only exception and it must be built from the tag.
$tagCommit = ([string](RunNative $gitExe @('rev-list', '-n', '1', $tag)).out).Trim()
$headCommit = ([string](RunNative $gitExe @('rev-parse', 'HEAD')).out).Trim()
if (-not $tagCommit -or -not $headCommit) { Fail "cannot resolve tag/HEAD commit (tag=$tagCommit head=$headCommit)" }
if (-not $Rerelease -and $tagCommit -ne $headCommit) {
  Fail ("Release blocked: tag $tag points at $tagCommit but HEAD is $headCommit.`n" +
        "  Do not reuse a released tag for new code: bump the version, commit, and tag the new version.`n" +
        "  (-Rerelease is only for re-uploading assets of the SAME build, checked out at the tag.)")
}
Write-Output "tag commit = $tagCommit (HEAD = $headCommit, rerelease=$Rerelease)"

# ---------- 3) Create the Release (non-draft); skip when it already exists ----------
Write-Output "==> 3/7 release..."
$release = GetRelease $tag
$notesFile = Join-Path $env:TEMP "release-notes-$ver.md"
$haveNotes = $false
if (Test-Path "docs/RELEASE_NOTES-v$ver.md") {
  Copy-Item "docs/RELEASE_NOTES-v$ver.md" $notesFile -Force
  $haveNotes = $true
  Write-Output "using docs/RELEASE_NOTES-v$ver.md as the release body"
} elseif (Test-Path $notesFile) {
  $haveNotes = $true
}

if ($release) {
  # An already-published release must not be silently replaced. CI may create a release
  # on tag push (not yet published), so the decision uses docs/RELEASE-STATUS.json (the
  # single machine-readable source), not mere existence of the release object.
  $statusPath = Join-Path $root 'docs\RELEASE-STATUS.json'
  if (Test-Path $statusPath) {
    $rsNow = Get-Content $statusPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $ghNow = $rsNow.channels.github
    if ($ghNow -and $ghNow.status -eq 'released' -and [string]$ghNow.version -eq $ver -and -not $Rerelease) {
      Fail ("Release blocked: v$ver is already published (RELEASE-STATUS.json: tag $($ghNow.tag), commit $($ghNow.commit)).`n" +
            "  Refusing to overwrite published assets with --clobber.`n" +
            "  Bump the version for new code, or pass -Rerelease with a fresh approval to replace v$ver assets.")
    }
    if ($ghNow -and $ghNow.status -eq 'released' -and [string]$ghNow.version -eq $ver -and $Rerelease -and [string]$ghNow.commit -ne $tagCommit) {
      Fail "Rerelease requires RELEASE-STATUS commit ($($ghNow.commit)) to equal tag commit ($tagCommit)"
    }
  }
  Write-Output "release $tag already exists (id=$($release.id) draft=$($release.draft))"
  # CI creates a release on tag pushes with GitHub's auto-generated notes.
  # If we have a curated body, overwrite it so the published text is ours.
  if ($haveNotes) {
    $r = RunNative $gh @('release', 'edit', $tag, '--repo', $repo, '--notes-file', $notesFile)
    if ($r.code -ne 0) { Fail "gh release edit (body) failed: $($r.out)" }
    Write-Output "release body synced from the curated notes file"
  }
} else {
  if (-not $haveNotes) {
    @"
## v$ver

See docs/OPTIMIZATION-PLAN.md for details.
"@ | Out-File $notesFile -Encoding UTF8
  }
  Write-Output "creating release $tag"
    $r = RunNative $gh @('release', 'create', $tag, '--repo', $repo, '--title', $tag, '--latest', '--notes-file', $notesFile)
  if ($r.code -ne 0) {
    if ($r.out -match '403|not accessible') {
      Fail ("Creating the Release was denied (403): the token lacks repository write access.`n" +
            "  Fix it at GitHub -> Settings -> Developer settings -> Fine-grained tokens, edit this token:`n" +
            "    Repository access: include $repo`n" +
            "    Repository permissions -> Contents: Read and write`n" +
            "  Raw output: $($r.out)")
    }
    Fail "gh release create failed: $($r.out)"
  }
  Write-Output $r.out
}

# Re-read from the API: the Release must really exist and not be a draft.
$release = GetRelease $tag
if (-not $release) { Fail "release $tag still cannot be found after creation" }
if ($release.draft) { Fail "release $tag is still a draft" }
Write-Output "release ready: id=$($release.id) draft=$($release.draft) prerelease=$($release.prerelease)"

# ---------- 4) Artifact fingerprint + checksums ----------
Write-Output "==> 4/7 artifact fingerprint + checksums..."
$engineExe = ManifestPath $engineAsset
$setupExe = ManifestPath $setupAsset
if (-not (Test-Path $engineExe)) { Fail "missing $engineExe (run $($engineAsset.producer) first)" }
if (-not (Test-Path $setupExe)) { Fail "missing $setupExe (run $($setupAsset.producer) first)" }

# S9: the exe must prove it was built from the current commit on a clean tree.
# A stale binary (built before the last edit) is otherwise indistinguishable from
# a correct one: same version, self-consistent checksums, download-verify passes.
$fpArgs = @('scripts\fingerprint.js', 'check', '--exe', $engineExe, '--json')
$fpRes = RunNative $nodeExe $fpArgs
$fpJson = $null
try { $fpJson = $fpRes.out | ConvertFrom-Json } catch { $fpJson = $null }
if ($fpRes.code -ne 0 -or -not $fpJson -or -not $fpJson.ok) {
  $detail = if ($fpJson -and $fpJson.checks) {
    ($fpJson.checks | Where-Object { -not $_.ok } | ForEach-Object { "`n    - " + $_.name + ": " + $_.detail }) -join ''
  } else { "`n    " + $fpRes.out.Trim() }
  Fail ("Artifact does not match the source tree (S9).$detail`n" +
        "  Fix: commit the source, then rebuild (scripts\build-sea.ps1) and re-approve.")
}
Write-Output ("fingerprint OK: v$($fpJson.info.version) commit=$($fpJson.info.commit) dirty=$($fpJson.info.dirty)")

$engineSha = (Get-FileHash $engineExe -Algorithm SHA256).Hash.ToLower()
$setupSha = (Get-FileHash $setupExe -Algorithm SHA256).Hash.ToLower()
# The installer embeds an engine copy. build-installer.ps1 records that engine's hash
# next to the installer; a missing or mismatched record must block the release
# (P1-7 fail-closed): without it there is no proof the two assets came from one engine.
$instEngineFp = "$setupExe.engine.sha256"
if (-not (Test-Path $instEngineFp)) {
  Fail ("$instEngineFp missing: cannot prove the installer embeds this engine (P1-7 fail-closed).`n" +
        "  Rebuild the installer (scripts\build-installer.ps1) so it records the embedded engine hash.")
}
$instSha = (Get-Content $instEngineFp -Raw).Trim().ToLower()
if ($instSha -ne $engineSha) {
  Fail ("installer embeds engine $instSha but dist engine is $engineSha`n" +
        "  Rebuild the installer (scripts\build-installer.ps1) so both assets come from the same engine.")
}
Write-Output "installer engine hash matches the published engine"
$buildCommit = $fpJson.info.commit
# A rerelease must upload the build of the tag's own commit, never a newer HEAD build.
if ($Rerelease -and $buildCommit -ne $tagCommit) {
  Fail ("Rerelease blocked: build commit $buildCommit != tag commit $tagCommit.`n" +
        "  Check out the tag and rebuild before re-uploading its assets.")
}
$engineName = ManifestName $engineAsset
$setupName = ManifestName $setupAsset
$sumsAsset = $manifest.release.assets | Where-Object { $_.name -eq 'SHA256SUMS.txt' } | Select-Object -First 1
$ckAsset = $manifest.release.assets | Where-Object { $_.name -eq 'checksums.txt' } | Select-Object -First 1
if (-not $sumsAsset -or -not $ckAsset) { Fail "disk-clean.config.json must declare SHA256SUMS.txt and checksums.txt" }
$sumsFile = ManifestPath $sumsAsset
$ckFile = ManifestPath $ckAsset

# Every checksum file is regenerated here from the artifacts that are about to be
# uploaded, so none of them can describe a build that is no longer there (issue G53:
# v0.5.0 shipped sha256=72ce9f21... for an exe hashing 3cbdc188...). CI also publishes
# its own checksums.txt on tag push, built from CI's own SEA run -- this rewrite
# replaces it. Each line carries the build commit as well, so a checksum file on its
# own still says which source revision the artifact came from.
$enc = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($sumsFile, "$engineSha  $engineName`n$setupSha  $setupName`n", $enc)
[System.IO.File]::WriteAllText("$engineExe.sha256", "$engineSha  $engineName`n", $enc)
[System.IO.File]::WriteAllText("$setupExe.sha256", "$setupSha  $setupName`n", $enc)
[System.IO.File]::WriteAllText($ckFile,
  "$engineName  sha256=$engineSha  size=$((Get-Item $engineExe).Length)  version=$ver  commit=$buildCommit`n" +
  "$setupName  sha256=$setupSha  size=$((Get-Item $setupExe).Length)  version=$ver  commit=$buildCommit`n", $enc)
Write-Output "engine sha256 = $engineSha"
Write-Output "setup  sha256 = $setupSha"
Write-Output "build  commit = $buildCommit"

# ---------- 5) Upload assets ----------
Write-Output "==> 5/7 upload..."

# Re-check the approval immediately before the irreversible step. The artifact hashes
# are recomputed here, so an artifact swapped during this run is caught as well.
# Reuse $gateArgs so a wharf-sourced approval is checked the same way as at step 0.
$gate2 = RunNative $nodeExe $gateArgs
if ($gate2.code -ne 0) {
  if ($gate2.out) { Write-Output $gate2.out.Trim() }
  Fail "Release blocked: approval no longer valid at upload time (artifacts changed after approval?)"
}

$assets = @()
foreach ($a in $manifest.release.assets) {
  $p = ManifestPath $a
  if (Test-Path $p) { $assets += $p }
}
$r = RunNative $gh (@('release', 'upload', $tag, '--repo', $repo) + $assets + @('--clobber'))
if ($r.code -ne 0) { Fail "gh release upload failed: $($r.out)" }
Write-Output "uploaded $($assets.Count) assets"

# Verify against the API: every asset present, sizes matching the local files.
$release = GetRelease $tag
if (-not $release) { Fail "release $tag disappeared during upload" }
$remoteNames = @($release.assets | ForEach-Object { $_.name })
foreach ($a in $assets) {
  $name = Split-Path $a -Leaf
  if ($remoteNames -notcontains $name) {
    Fail "asset missing on the remote release: $name (remote has: $($remoteNames -join ', '))"
  }
}
$remoteEngine = $release.assets | Where-Object { $_.name -eq $engineName }
$remoteSetup = $release.assets | Where-Object { $_.name -eq $setupName }
if ($remoteEngine.size -ne (Get-Item $engineExe).Length) {
  Fail "remote engine size $($remoteEngine.size) != local $((Get-Item $engineExe).Length)"
}
if ($remoteSetup.size -ne (Get-Item $setupExe).Length) {
  Fail "remote setup size $($remoteSetup.size) != local $((Get-Item $setupExe).Length)"
}
# checksums.txt must actually describe the artifacts that are on the release. A size check
# is not enough here: the file is small and a stale copy has the right size but the wrong hash.
$remoteChecksums = $release.assets | Where-Object { $_.name -eq 'checksums.txt' }
if (-not $remoteChecksums) { Fail "checksums.txt is missing on the remote release" }
$ckText = (Invoke-WebRequest $remoteChecksums.browser_download_url -Headers @{ 'User-Agent' = 'dsh' } -TimeoutSec 60 -UseBasicParsing).Content
# PowerShell 5.1 hands back a Byte[] from -UseBasicParsing whenever the response has no
# text-ish content type (this script runs under `powershell -File`, i.e. 5.1). Comparing
# a Byte[] with -match always fails, which would make this check report a bogus mismatch
# on a perfectly good release (verified against the real v0.5.0 asset). Decode explicitly.
if ($ckText -is [byte[]]) { $ckText = [System.Text.Encoding]::UTF8.GetString($ckText) }
$ckText = [string]$ckText
if ($ckText -notmatch [regex]::Escape($engineSha)) {
  Fail ("remote checksums.txt does not mention the published engine hash`n" +
        "  expected: $engineSha`n" +
        "  remote  : $($ckText.Trim())`n" +
        "  Fix: re-run this script (step 3 rewrites dist\checksums.txt and step 4 re-uploads it).")
}
Write-Output "checksums.txt matches the published engine hash"
Write-Output "assets verified ($($remoteNames.Count) items, sizes match)"

# ---------- 6) Download back and verify hashes ----------
Write-Output "==> 6/7 download-back verification..."
$pairs = @(
  @{ n = $setupName; sha = $setupSha },
  @{ n = $engineName; sha = $engineSha }
)
foreach ($pair in $pairs) {
  $asset = $release.assets | Where-Object { $_.name -eq $pair.n }
  if (-not $asset) { Fail "remote is missing $($pair.n)" }
  $dl = Join-Path $env:TEMP ("dl-verify-" + $pair.n)
  try {
    Invoke-WebRequest $asset.browser_download_url -OutFile $dl -Headers @{ 'User-Agent' = 'dsh' } -TimeoutSec 900 -ErrorAction Stop
  } catch {
    Fail "download of $($pair.n) failed: $($_.Exception.Message)"
  }
  $dlSha = (Get-FileHash $dl -Algorithm SHA256).Hash.ToLower()
  Remove-Item $dl -Force -ErrorAction SilentlyContinue
  if ($dlSha -ne $pair.sha) { Fail "$($pair.n) hash mismatch: local $($pair.sha) vs downloaded $dlSha" }
  Write-Output "$($pair.n) hash OK"
}

# ---------- 7) Optional npm publish ----------
if ($PublishNpm) {
  Write-Output "==> 7/7 npm publish..."
  $pkgVer = (Get-Content (Join-Path $root "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json).version
  if ($pkgVer -ne $ver) { Fail "package.json version $pkgVer != $ver, aborting npm publish" }
  $r = RunNative 'npm' @('publish', '--access', 'public')
  Write-Output $r.out
  if ($r.code -ne 0) {
    if ($r.out -match 'OTP|one-time password|ENEEDAUTH|EOTP') {
      Write-Warning "npm publish needs an OTP/2FA code - please run 'npm publish' manually."
      Write-Output "GitHub Release finished; npm still needs a manual publish."
      exit 0
    }
    Fail "npm publish failed (the GitHub Release itself succeeded)"
  }
  Write-Output "npm publish OK"
} else {
  Write-Output "==> 7/7 npm skipped (no -PublishNpm)"
}

Write-Output ""
# ---------- 8) Update the machine-readable release status ----------
# RELEASE-STATUS.json is read by doctor, sync-winget, winget-manifest, release-docs and
# docs-consistency. Nothing wrote it before, so a successful release left it stale.
Write-Output "==> release status write-back..."
$upd = RunNative $nodeExe @('scripts\update-release-status.js',
  # Use the full 40-hex tag commit: $buildCommit is the short hash written into checksums.txt.
  '--version', $ver, '--commit', $tagCommit, '--released-at', (Get-Date -Format 'yyyy-MM-dd'),
  '--engine-name', $engineName, '--engine-sha', $engineSha,
  '--installer-name', $setupName, '--installer-sha', $setupSha)
if ($upd.out) { Write-Output $upd.out.Trim() }
if ($upd.code -ne 0) { Fail "RELEASE-STATUS.json write-back failed (the GitHub Release itself succeeded - update it manually)" }
Write-Output "RELEASE-STATUS.json updated; commit it together with the release guide backfill."

Write-Output "Publish verified: $tag"
Write-Output "  https://github.com/$repo/releases/tag/$tag"
