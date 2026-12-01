param(
    [Parameter(Position = 0)]
    [string]$Bump = "",
    [switch]$DryRun,
    [switch]$NoPush
)

$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
Push-Location $ProjectRoot

try {
    if ([string]::IsNullOrWhiteSpace($Bump)) {
        Write-Error "Usage: scripts/release.ps1 <patch|minor|major|x.y.z[-prerelease]> [-DryRun] [-NoPush]"
        exit 1
    }

    $BumpTrimmed = $Bump.Trim().TrimStart('v', 'V')
    $IsKeyword = $BumpTrimmed -in @("patch", "minor", "major")
    $SemverPattern = '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$'
    if (-not $IsKeyword -and ($BumpTrimmed -notmatch $SemverPattern)) {
        Write-Error "Invalid version or bump keyword: '$Bump'. Expected patch, minor, major, or SemVer like 1.0.1 / 1.1.0-beta.1."
        exit 1
    }

    $branch = (git symbolic-ref --short HEAD 2>$null)
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($branch)) {
        Write-Error "HEAD is detached. Switch to a branch (e.g. main) before creating a release."
        exit 1
    }

    $dirty = git status --porcelain
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Failed to check git status."
        exit 1
    }
    if (-not [string]::IsNullOrWhiteSpace(($dirty | Out-String))) {
        Write-Error "Working tree is not clean. Commit or stash changes before running release.ps1."
        exit 1
    }

    $nshPath = Join-Path $ProjectRoot "build\installer.nsh"
    if (-not (Test-Path -LiteralPath $nshPath)) {
        Write-Error "Missing build/installer.nsh."
        exit 1
    }
    $nshBytes = [System.IO.File]::ReadAllBytes($nshPath)
    if ($nshBytes.Length -lt 3 -or $nshBytes[0] -ne 0xEF -or $nshBytes[1] -ne 0xBB -or $nshBytes[2] -ne 0xBF) {
        Write-Error "build/installer.nsh must start with UTF-8 BOM (EF BB BF) to prevent NSIS Chinese encoding corruption."
        exit 1
    }

    Write-Host "[release] Running unit tests (npm test)..."
    npm test
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Unit tests failed. Aborting release."
        exit $LASTEXITCODE
    }

    $pkgPath = Join-Path $ProjectRoot "package.json"
    $pkg = Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $currentVersion = [string]$pkg.version
    if ($currentVersion -notmatch $SemverPattern) {
        Write-Error "Current package.json version '$currentVersion' is not valid SemVer."
        exit 1
    }

    if ($IsKeyword) {
        $core = $currentVersion.Split('-')[0].Split('.')
        $major = [int]$core[0]
        $minor = [int]$core[1]
        $patch = [int]$core[2]
        switch ($BumpTrimmed) {
            "major" { $major += 1; $minor = 0; $patch = 0 }
            "minor" { $minor += 1; $patch = 0 }
            "patch" { $patch += 1 }
        }
        $targetVersion = "$major.$minor.$patch"
    } else {
        $targetVersion = $BumpTrimmed
    }

    if ($targetVersion -eq $currentVersion) {
        Write-Error "Target version ($targetVersion) equals current version ($currentVersion)."
        exit 1
    }

    $tagName = "v$targetVersion"
    $existingLocalTag = git tag -l $tagName
    if (-not [string]::IsNullOrWhiteSpace(($existingLocalTag | Out-String))) {
        Write-Error "Local tag '$tagName' already exists."
        exit 1
    }

    if (-not $NoPush -and -not $DryRun) {
        $remoteTag = git ls-remote --tags origin "refs/tags/$tagName"
        if ($LASTEXITCODE -ne 0) {
            Write-Error "Failed to query remote tags on origin."
            exit 1
        }
        if (-not [string]::IsNullOrWhiteSpace(($remoteTag | Out-String))) {
            Write-Error "Remote tag '$tagName' already exists on origin."
            exit 1
        }
    }

    $changelogPath = Join-Path $ProjectRoot "CHANGELOG.md"
    $releaseDate = Get-Date -Format "yyyy-MM-dd"
    $willUpdateChangelog = $false
    $newChangelogContent = ""

    if (Test-Path -LiteralPath $changelogPath) {
        $rawChangelog = [System.IO.File]::ReadAllText($changelogPath, [System.Text.UTF8Encoding]::new($false))
        $escapedVersion = [regex]::Escape($targetVersion)
        if ($rawChangelog -notmatch "(?m)^##\s+\[$escapedVersion\](?:\s|$)") {
            $willUpdateChangelog = $true
            $unreleasedRegex = [regex]::new('(?ms)^##\s+\[Unreleased\]\s*\r?\n(.*?)(?=^##\s+\[|\z)')
            $match = $unreleasedRegex.Match($rawChangelog)
            if ($match.Success) {
                $unreleasedBody = $match.Groups[1].Value.Trim()
                if ([string]::IsNullOrWhiteSpace($unreleasedBody)) {
                    $unreleasedBody = "### 本版变更`n- 发布 $tagName 版本更新。"
                }
                $replacement = "## [Unreleased]`n`n## [$targetVersion] - $releaseDate`n`n$unreleasedBody`n`n"
                $newChangelogContent = $rawChangelog.Substring(0, $match.Index) + $replacement + $rawChangelog.Substring($match.Index + $match.Length)
            } else {
                $newChangelogContent = "## [Unreleased]`n`n## [$targetVersion] - $releaseDate`n`n### 本版变更`n- 发布 $tagName 版本更新。`n`n$rawChangelog"
            }
        }
    }

    if ($DryRun) {
        Write-Host "[release:dry-run] Branch         : $branch"
        Write-Host "[release:dry-run] Current version: $currentVersion"
        Write-Host "[release:dry-run] Target version : $targetVersion (tag: $tagName)"
        Write-Host "[release:dry-run] Update CHANGELOG: $willUpdateChangelog"
        Write-Host "[release:dry-run] Commit message : release: $tagName"
        Write-Host "[release:dry-run] Push to origin : $(-not $NoPush)"
        exit 0
    }

    if ($willUpdateChangelog) {
        $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
        [System.IO.File]::WriteAllText($changelogPath, $newChangelogContent, $utf8NoBom)
        Write-Host "[release] Updated CHANGELOG.md with [$targetVersion] - $releaseDate"
    }

    Write-Host "[release] Updating package.json and package-lock.json to $targetVersion..."
    npm version $targetVersion --no-git-tag-version | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Error "npm version failed."
        exit $LASTEXITCODE
    }

    $filesToStage = @("package.json", "package-lock.json")
    if (Test-Path -LiteralPath $changelogPath) {
        $filesToStage += "CHANGELOG.md"
    }
    git add @filesToStage
    if ($LASTEXITCODE -ne 0) {
        Write-Error "git add failed."
        exit $LASTEXITCODE
    }

    git commit -m "release: $tagName"
    if ($LASTEXITCODE -ne 0) {
        Write-Error "git commit failed."
        exit $LASTEXITCODE
    }

    git tag -a $tagName -m "Release $tagName"
    if ($LASTEXITCODE -ne 0) {
        Write-Error "git tag failed."
        exit $LASTEXITCODE
    }

    Write-Host "[release] Created commit and annotated tag $tagName."

    if (-not $NoPush) {
        Write-Host "[release] Pushing $branch and $tagName to origin..."
        git push origin HEAD
        if ($LASTEXITCODE -ne 0) {
            Write-Error "git push origin HEAD failed."
            exit $LASTEXITCODE
        }
        git push origin $tagName
        if ($LASTEXITCODE -ne 0) {
            Write-Error "git push origin $tagName failed."
            exit $LASTEXITCODE
        }
        Write-Host "[release] Pushed successfully!"
        Write-Host "[release] GitHub Actions: https://github.com/GIHa12/FeedNaiwa/actions"
        Write-Host "[release] GitHub Release: https://github.com/GIHa12/FeedNaiwa/releases/tag/$tagName"
    } else {
        Write-Host "[release] -NoPush specified. Run the following when ready:"
        Write-Host "  git push origin HEAD && git push origin $tagName"
    }
}
finally {
    Pop-Location
}
