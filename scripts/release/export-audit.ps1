[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Destination,
  [string]$Revision = 'HEAD',
  [string]$ReviewedFiles
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$target = [IO.Path]::GetFullPath($Destination)
$parent = Split-Path -Parent $target
if ((Test-Path -LiteralPath $target) -or !(Test-Path -LiteralPath $parent -PathType Container)) {
  throw 'The destination must be a new directory in an existing parent directory.'
}
$commit = git -C $root rev-parse --verify --end-of-options "$Revision^{commit}"
if ($LASTEXITCODE -or $commit -notmatch '^[a-f0-9]{40,64}$') { throw 'Specify a valid Git commit or revision.' }

# Private runtime payloads and context never qualify, even when explicitly named.
$exclude = '(?i)(^|/)(\.git|\.codex|node_modules|\.test-runtime|secrets|evidence|test-results|coverage)(/|$)|(^|/)(AGENTS\.md|CLAUDE\.md|GEMINI\.md|SECURITY-AUDIT\.md|setup-state\.json|setup-code|hearalong\.env|fixture-private\.json|upgrade-private\.json|claim(-upgrade)?\.tmp|hearalong-config(-\d{8}-\d{6})?\.tar(\.gz)?|\.fixture-state-[^/]+)$|(^|/)\.env($|\.(?!example$))|\.(key|pem|sqlite[\w-]*|fixture-pending)$'
function Test-PortablePath([string]$File) {
  $File -cmatch '^[a-zA-Z0-9._@ +()/-]+$' -and $File -notmatch '(^|/)(\.{0,2})(/|$)|(^|/)[^/]*[ .](/|$)'
}

$entries = @(git -C $root -c core.quotePath=false ls-tree -r --full-tree $commit)
if ($LASTEXITCODE) { throw 'Could not list the requested source revision.' }
$files = [System.Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($entry in $entries) {
  if ($entry -notmatch '^100(?:644|755) blob [a-f0-9]+\t(.+)$') { throw 'Only ordinary source files may be exported.' }
  $file = $Matches[1]
  if (!(Test-PortablePath $file)) { throw "Non-portable export file: $file" }
  if ($file -notmatch $exclude) { $files.Add($file, 'commit') }
}

if ($ReviewedFiles) {
  foreach ($file in Get-Content -LiteralPath $ReviewedFiles) {
    if (!$file -or $file.StartsWith('#')) { continue }
    if (!(Test-PortablePath $file) -or $file -match $exclude) { throw "File not eligible for export: $file" }
    $source = $root
    foreach ($segment in $file.Split('/')) {
      $source = Join-Path $source $segment
      $entry = Get-Item -LiteralPath $source -Force
      if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked working copy path: $file" }
    }
    if ($entry.PSIsContainer) { throw "List individual reviewed files, not directories: $file" }
    $files[$file] = $source
  }
}
$requiredFiles = @(
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.oxlintrc.json', 'CHANGELOG.md',
  'apps/server/src/index.ts', 'apps/server/src/setup/security-audit.ts',
  'apps/server/src/setup/plugin-policy-file.ts', 'apps/server/src/setup/plugin-policy-schema.test.ts',
  'packages/shared/src/plugin-policy.schema.json', 'ops/preparation/plugin_runtime.py',
  'ops/preparation/policy-requirements.in', 'ops/preparation/policy-wheels-linux-amd64-cp315.lock',
  'ops/preparation/test_plugin_policy_schema.py', 'test/fixtures/plugin-policy-cases.json'
)
foreach ($required in $requiredFiles) {
  if (!$files.ContainsKey($required)) { throw "Required source file missing: $required" }
}

$scratch = Join-Path $parent ('.hearalong-audit-' + [guid]::NewGuid().ToString('N'))
$archive = Join-Path $scratch 'source.tar'
$stage = Join-Path $scratch 'stage'
try {
  New-Item -ItemType Directory -Path $stage | Out-Null
  git -C $root archive --format=tar --output=$archive $commit
  if ($LASTEXITCODE) { throw 'Could not snapshot the source revision.' }
  $snapshot = Join-Path $scratch 'revision'
  New-Item -ItemType Directory -Path $snapshot | Out-Null
  tar -xf $archive -C $snapshot
  if ($LASTEXITCODE) { throw 'Could not unpack the source revision.' }
  foreach ($file in ($files.Keys | Sort-Object)) {
    $source = if ($files[$file] -eq 'commit') { Join-Path $snapshot $file } else { $files[$file] }
    $copy = Join-Path $stage $file
    New-Item -ItemType Directory -Path (Split-Path -Parent $copy) -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $copy
    if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $copy).Hash) {
      throw "Copy verification failed: $file"
    }
  }
  $scanner = 'ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f'
  docker run --rm --network none --mount "type=bind,source=$stage,target=/audit,readonly" $scanner dir /audit --redact --no-banner --exit-code 1
  if ($LASTEXITCODE) { throw 'Secret scan failed. No audit export was released.' }
  [IO.Directory]::Move($stage, $target)
} finally {
  if ((Split-Path -Parent $scratch) -eq $parent -and (Split-Path -Leaf $scratch) -match '^\.hearalong-audit-[a-f0-9]{32}$' -and (Test-Path -LiteralPath $scratch)) {
    Remove-Item -LiteralPath $scratch -Recurse -Force
  }
}
Write-Output "Exported $($files.Count) verified files from $commit to $target."
