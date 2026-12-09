param([ValidateSet('install','demo','dev','build','start','seed','test','typecheck')][string]$Command = 'dev')
$ErrorActionPreference = 'Stop'
$bundledNode = Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe'
$selectedNode = if (Test-Path -LiteralPath $bundledNode) { $bundledNode } else { (Get-Command node).Source }
# Avoid quotes inside the expression: Windows PowerShell 5.1 strips embedded double quotes from native arguments.
$version = & $selectedNode -p 'parseInt(process.versions.node)'
if ([int]$version -lt 24) { throw 'Install Node.js 24 or newer before running MindSpine.' }
$env:Path = (Split-Path $selectedNode) + ';' + $env:Path
switch ($Command) {
 'install' {
  # The bundled runtime ships without npm; run the system npm's CLI under Node 24.
  $npmCli = Join-Path (Split-Path (Get-Command npm).Source) 'node_modules/npm/bin/npm-cli.js'
  & $selectedNode $npmCli ci
 }
 'demo' { & $selectedNode --env-file-if-exists=.env.local --import tsx scripts/physio-demo.ts }
 'dev' { & $selectedNode node_modules/next/dist/bin/next dev --hostname 127.0.0.1 }
 'build' { & $selectedNode node_modules/next/dist/bin/next build }
 'start' { & $selectedNode node_modules/next/dist/bin/next start --hostname 127.0.0.1 }
 'seed' { & $selectedNode --env-file-if-exists=.env.local --import tsx scripts/seed.ts }
 'test' { & $selectedNode --import tsx --test 'tests/*.test.ts' }
 'typecheck' { & $selectedNode node_modules/typescript/bin/tsc --noEmit }
}
exit $LASTEXITCODE
