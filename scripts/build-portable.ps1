param(
    [string]$GithubRepo = ""
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

if ($env:USERPROFILE -and (Test-Path "$env:USERPROFILE\.cargo\bin")) {
    $env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
}

if (-not [string]::IsNullOrWhiteSpace($GithubRepo)) {
    $env:FN_GITHUB_REPO = $GithubRepo.Trim()
}

Write-Host "[1/5] Ensuring pinned CUE4Parse sources..." -ForegroundColor Cyan
node scripts/setup-cue4parse.mjs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[2/5] Publishing self-contained win-x64 Cue4ParseBridge..." -ForegroundColor Cyan
$env:CUE4PARSE_SKIP_NATIVE = "true"
$pubDir = "src-tauri\cue4parse-bridge\publish-win-x64"
if (Test-Path $pubDir) { Remove-Item -Recurse -Force $pubDir }
dotnet publish src-tauri\cue4parse-bridge\Cue4ParseBridge.csproj `
    -c Release -r win-x64 --self-contained true `
    -p:PublishSingleFile=true `
    -p:IncludeNativeLibrariesForSelfExtract=true `
    -p:EnableCompressionInSingleFile=true `
    -p:ErrorOnDuplicatePublishOutputFiles=false `
    -p:DebugType=None -p:DebugSymbols=false `
    -o $pubDir
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[3/5] Packing embedded bridge bundle..." -ForegroundColor Cyan
node scripts/pack-bridge.mjs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[4/5] Building single standalone FortniteCosmeticsExplorer.exe..." -ForegroundColor Cyan
npx tauri build --no-bundle --features embedded-bridge -- --bin fortnite-cosmetics-explorer
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[5/5] Copying portable executable and generating latest.json..." -ForegroundColor Cyan
$outDir = Join-Path $repoRoot "dist-portable"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$destExe = Join-Path $outDir "FortniteCosmeticsExplorer.exe"
Copy-Item -Force "src-tauri\target\release\fortnite-cosmetics-explorer.exe" $destExe

$pkg = Get-Content "package.json" -Raw | ConvertFrom-Json
$hash = (Get-FileHash -Path $destExe -Algorithm SHA256).Hash.ToLowerInvariant()
$size = (Get-Item $destExe).Length
$commit = "local"
$commitMsg = "Local portable build"
try {
    $c = (git rev-parse HEAD 2>$null).Trim()
    if ($c) { $commit = $c }
    $m = (git log -1 --pretty=%s 2>$null).Trim()
    if ($m) { $commitMsg = $m }
} catch {}

$repoSlug = if ($env:FN_GITHUB_REPO) { $env:FN_GITHUB_REPO } else { "" }
$exeUrl = if ($repoSlug) { "https://github.com/$repoSlug/releases/download/latest/FortniteCosmeticsExplorer.exe" } else { "" }
$releaseUrl = if ($repoSlug) { "https://github.com/$repoSlug/releases/tag/latest" } else { "" }

$manifest = [ordered]@{
    version       = $pkg.version
    commitSha     = $commit
    shortSha      = $commit.Substring(0, [Math]::Min(7, $commit.Length))
    commitMessage = $commitMsg
    publishedAt   = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    exeUrl        = $exeUrl
    sha256        = $hash
    sizeBytes     = $size
    releaseUrl    = $releaseUrl
}
$manifestPath = Join-Path $outDir "latest.json"
$manifestJson = $manifest | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($manifestPath, $manifestJson, [System.Text.UTF8Encoding]::new($false))

Write-Host ""
Write-Host "Portable build ready!" -ForegroundColor Green
Write-Host ("  EXE    : {0} ({1:N2} MB)" -f $destExe, ($size / 1MB))
Write-Host ("  SHA256 : {0}" -f $hash)
Write-Host ("  JSON   : {0}" -f $manifestPath)
