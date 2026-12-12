[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$parent = [IO.Path]::GetTempPath().TrimEnd('\','/')
$scratch = Join-Path $parent ('hearalong-export-test-' + [guid]::NewGuid().ToString('N'))
$repo = Join-Path $scratch 'repo'
function FixtureFile([string]$Name, [string]$Value) {
  $file = Join-Path $repo $Name
  New-Item -ItemType Directory -Path (Split-Path -Parent $file) -Force | Out-Null
  Set-Content -LiteralPath $file -Value $Value -Encoding utf8
}
function GitFixture {
  git -C $repo @args | Out-Null
  if ($LASTEXITCODE) { throw 'Could not prepare the synthetic Git revision.' }
}
try {
  New-Item -ItemType Directory -Path (Join-Path $repo 'scripts/release') | Out-Null
  $script = Join-Path $repo 'scripts/release/export-audit.ps1'
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'export-audit.ps1') -Destination $script
  GitFixture init -b main
  FixtureFile 'apps/server/src/setup/security-audit.ts' 'export const audit = true;'
  FixtureFile 'apps/server/src/index.ts' 'export const source = "committed";'
  FixtureFile 'pnpm-lock.yaml' 'lockfileVersion: 9'
  FixtureFile 'CHANGELOG.md' '# Fixture changelog'
  # The fixture must satisfy the exporter's source-completeness checks de novo.
  foreach ($name in @(
    'package.json', 'pnpm-workspace.yaml', '.oxlintrc.json',
    'apps/server/src/setup/plugin-policy-file.ts', 'apps/server/src/setup/plugin-policy-schema.test.ts',
    'packages/shared/src/plugin-policy.schema.json', 'ops/preparation/plugin_runtime.py',
    'ops/preparation/policy-requirements.in', 'ops/preparation/policy-wheels-linux-amd64-cp315.lock',
    'ops/preparation/test_plugin_policy_schema.py', 'test/fixtures/plugin-policy-cases.json'
  )) { FixtureFile $name 'synthetic required source file' }
  FixtureFile 'custom/runtime/setup-state.json' '{"state":"synthetic"}'
  FixtureFile 'nested/review/.env.example' 'EXAMPLE=synthetic'
  FixtureFile 'nested/review/fixture.mjs' 'export const testData = true;'
  $privateNames = @('hearalong.env','fixture-private.json','upgrade-private.json','claim.tmp','claim-upgrade.tmp','hearalong-config.tar','hearalong-config.tar.gz','hearalong-config-20261202-123456.tar')
  foreach ($name in $privateNames) { FixtureFile "nested/committed/$name" 'nonsecret tracked marker' }
  GitFixture add --all
  GitFixture -c 'user.name=Audit fixture' -c 'user.email=audit@example.invalid' -c commit.gpgsign=false commit -m fixture
  FixtureFile 'apps/server/src/index.ts' 'export const source = "working";'
  FixtureFile 'apps/server/src/reviewed.ts' 'export const reviewed = true;'
  FixtureFile 'custom/runtime/instance.json' '{"local":"synthetic"}'
  FixtureFile 'custom/runtime/setup-code' 'DEMO-CODE'

  $strict = Join-Path $scratch 'revision'
  & $script -Revision HEAD -Destination $strict
  if (Test-Path (Join-Path $strict 'custom')) { throw 'Runtime files entered the revision export.' }
  if (Test-Path (Join-Path $strict 'nested/committed')) { throw 'Private basenames entered the revision export.' }
  foreach ($name in @('.env.example','fixture.mjs')) {
    if (!(Test-Path (Join-Path $strict "nested/review/$name"))) { throw 'A safe file was omitted.' }
  }
  if (Test-Path (Join-Path $strict 'apps/server/src/reviewed.ts')) { throw 'An unlisted file entered the revision export.' }
  if ((Get-Content (Join-Path $strict 'apps/server/src/index.ts') -Raw) -notmatch 'committed') { throw 'An unlisted edit entered the revision export.' }

  $manifest = Join-Path $scratch 'reviewed.txt'
  Set-Content -LiteralPath $manifest -Value 'apps/server/src/index.ts','apps/server/src/reviewed.ts'
  $reviewed = Join-Path $scratch 'reviewed'
  & $script -ReviewedFiles $manifest -Destination $reviewed
  if (Test-Path (Join-Path $reviewed 'custom')) { throw 'Runtime files entered the reviewed export.' }
  if (Test-Path (Join-Path $reviewed 'nested/committed')) { throw 'Private basenames entered the reviewed export.' }
  if (!(Test-Path (Join-Path $reviewed 'apps/server/src/reviewed.ts'))) { throw 'Explicitly reviewed source was omitted.' }
  if ((Get-Content (Join-Path $reviewed 'apps/server/src/index.ts') -Raw) -notmatch 'working') { throw 'Explicitly reviewed edit was omitted.' }

  Add-Content -LiteralPath $manifest -Value 'custom/runtime/setup-code'
  $refused = Join-Path $scratch 'refused'
  try { & $script -ReviewedFiles $manifest -Destination $refused; throw 'Unexpected acceptance.' }
  catch { if ($_.Exception.Message -notmatch 'File not eligible') { throw } }
  if (Test-Path -LiteralPath $refused) { throw 'A rejected export left a destination.' }
  foreach ($name in $privateNames) {
    FixtureFile "nested/untracked/$name" 'nonsecret untracked marker'
    Set-Content -LiteralPath $manifest -Value "nested/untracked/$name"
    try { & $script -ReviewedFiles $manifest -Destination $refused; throw 'Unexpected acceptance.' }
    catch { if ($_.Exception.Message -notmatch 'File not eligible') { throw } }
    if (Test-Path -LiteralPath $refused) { throw 'A rejected export left a destination.' }
  }
  # A broken source snapshot must fail closed before it reaches packaging.
  GitFixture rm -- 'apps/server/src/setup/security-audit.ts'
  GitFixture -c 'user.name=Audit fixture' -c 'user.email=audit@example.invalid' -c commit.gpgsign=false commit -m 'Create incomplete fixture'
  try { & $script -Revision HEAD -Destination $refused; throw 'Unexpected acceptance.' }
  catch { if ($_.Exception.Message -ne 'Required source file missing: apps/server/src/setup/security-audit.ts') { throw } }
  if (Test-Path -LiteralPath $refused) { throw 'An incomplete export left a destination.' }
  'Audit exports default to committed files and require explicit review for new files or local edits.'
} finally {
  if ((Split-Path -Parent $scratch) -eq $parent -and (Split-Path -Leaf $scratch) -match '^hearalong-export-test-[a-f0-9]{32}$' -and (Test-Path -LiteralPath $scratch)) {
    Remove-Item -LiteralPath $scratch -Recurse -Force
  }
}
