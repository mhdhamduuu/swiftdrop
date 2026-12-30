# Builds SwiftDrop.ipa on GitHub Actions and downloads it to dist\.
#
# Usage:
#   1. Install Git and GitHub CLI.
#   2. Run: gh auth login
#   3. Run: powershell -ExecutionPolicy Bypass -File tools\build-ipa.ps1
#
# The repository is created PUBLIC so the IPA download link works for everyone.

param(
    [string]$Repo = "swiftdrop",
    [string]$Workflow = "build-ipa.yml",
    [string]$Branch = "main",
    [switch]$SkipPush
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Require-Command([string]$Name) {
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "'$Name' is not installed or not on PATH."
    }
}

Require-Command "git"
Require-Command "gh"

Write-Host "Checking GitHub authentication..." -ForegroundColor Cyan
gh auth status
if ($LASTEXITCODE -ne 0) {
    throw "Not signed in to GitHub. Run 'gh auth login' first."
}

$login = (gh api user --jq .login).Trim()
if (-not $login) {
    throw "Could not read your GitHub username. Run 'gh auth login' again."
}

if (-not (git config user.name)) {
    git config user.name "SwiftDrop"
}
if (-not (git config user.email)) {
    git config user.email "$login@users.noreply.github.com"
}

if (-not $SkipPush) {
    if (-not (Test-Path ".git")) {
        Write-Host "Initialising the local repository..." -ForegroundColor Cyan
        git init | Out-Null
    }

    git add -A
    $pending = git status --porcelain
    if ($pending) {
        git commit -m "SwiftDrop: iOS IPA wrapper, touch hardening, build pipeline" | Out-Null
    }

    git branch -M $Branch

    $remoteUrl = $null
    try {
        $remoteUrl = (git remote get-url origin 2>$null)
    } catch {
        $remoteUrl = $null
    }

    if (-not $remoteUrl) {
        Write-Host "Checking whether $login/$Repo exists..." -ForegroundColor Cyan
        $previousEap = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        gh repo view "$login/$Repo" --json name 2>$null | Out-Null
        $repoExists = ($LASTEXITCODE -eq 0)
        $ErrorActionPreference = $previousEap

        if ($repoExists) {
            git remote add origin "https://github.com/$login/$Repo.git"
            git push -u origin $Branch
        } else {
            Write-Host "Creating public repository $login/$Repo..." -ForegroundColor Cyan
            gh repo create $Repo --public --source=. --remote=origin --push
        }
    } else {
        Write-Host "Pushing to $remoteUrl..." -ForegroundColor Cyan
        git push -u origin $Branch
    }

    if ($LASTEXITCODE -ne 0) {
        throw "Git push failed. Check the remote and your permissions."
    }
}

Write-Host "Starting the IPA build..." -ForegroundColor Cyan
$previousId = (gh run list --workflow=$Workflow --branch $Branch --limit 1 --json databaseId --jq ".[0].databaseId" 2>$null)
if ($previousId) { $previousId = $previousId.Trim() }
gh workflow run $Workflow --ref $Branch
if ($LASTEXITCODE -ne 0) {
    throw "Could not start the workflow."
}

$runId = $null
for ($attempt = 0; $attempt -lt 30 -and -not $runId; $attempt++) {
    Start-Sleep -Seconds 3
    $candidate = (gh run list --workflow=$Workflow --branch $Branch --limit 1 --json databaseId --jq ".[0].databaseId" 2>$null)
    if ($candidate) { $candidate = $candidate.Trim() }
    if ($candidate -and $candidate -ne $previousId) {
        $runId = $candidate
    }
}

if (-not $runId) {
    throw "Could not find the workflow run. Open the Actions tab on GitHub."
}

Write-Host "Watching run $runId (this usually takes 3-8 minutes)..." -ForegroundColor Cyan
gh run watch $runId --exit-status
if ($LASTEXITCODE -ne 0) {
    Write-Host "Build failed. Recent failed logs:" -ForegroundColor Red
    gh run view $runId --log-failed 2>$null | Select-Object -Last 60
    throw "The build failed. Inspect it with: gh run view $runId --web"
}

Write-Host "Downloading the IPA..." -ForegroundColor Cyan
if (Test-Path "dist") {
    Remove-Item "dist\*" -Recurse -Force -ErrorAction SilentlyContinue
}
New-Item -ItemType Directory -Force -Path "dist" | Out-Null
gh run download $runId -n SwiftDrop-ipa -D "dist"

$ipa = Get-ChildItem "dist" -Recurse -Filter "SwiftDrop.ipa" | Select-Object -First 1
if (-not $ipa) {
    throw "The artifact did not contain SwiftDrop.ipa."
}

$distDir = Resolve-Path "dist"
$target = Join-Path $distDir "SwiftDrop.ipa"
if ($ipa.FullName -ne $target) {
    Copy-Item $ipa.FullName $target -Force
}
$sha = Get-ChildItem "dist" -Recurse -Filter "SwiftDrop.ipa.sha256" | Select-Object -First 1
$shaTarget = Join-Path $distDir "SwiftDrop.ipa.sha256"
if ($sha -and $sha.FullName -ne $shaTarget) {
    Copy-Item $sha.FullName $shaTarget -Force
}

# Remove the nested artifact folder so dist\ holds just the two files.
Get-ChildItem "dist" -Directory | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

$hash = (Get-FileHash $target -Algorithm SHA256).Hash.ToLower()
$sizeKb = [math]::Round((Get-Item $target).Length / 1KB, 1)
"$hash  SwiftDrop.ipa" | Set-Content -Path $shaTarget -Encoding ascii -NoNewline

Write-Host ""
Write-Host "IPA ready: $target ($sizeKb KB)" -ForegroundColor Green
Write-Host "SHA-256:   $hash" -ForegroundColor Green
Write-Host "Run ID:    $runId" -ForegroundColor Green
