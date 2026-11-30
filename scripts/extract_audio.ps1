#requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$SourceVideo = Join-Path $ProjectRoot "2afa6e76303c64286ecec466305e46f0.mp4"
$OutputDir   = Join-Path $ProjectRoot "assets\audio"

if (-not (Test-Path -LiteralPath $SourceVideo)) {
    Write-Error "Source video not found: $SourceVideo"
    exit 1
}

if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    Write-Error "ffmpeg was not found in PATH."
    exit 1
}

New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null

# 8 audio clips extracted from the 19.25s reference video (44.1kHz stereo WAV)
$Clips = @(
    @{ Name = "walk_steps.wav"; Start = 3.18;  End = 5.05;  FadeIn = 0.020; FadeOut = 0.020 }
    @{ Name = "laugh_1.wav";    Start = 5.12;  End = 7.62;  FadeIn = 0.015; FadeOut = 0.020 }
    @{ Name = "ask.wav";        Start = 8.38;  End = 9.42;  FadeIn = 0.015; FadeOut = 0.020 }
    @{ Name = "gulp.wav";       Start = 10.75; End = 11.08; FadeIn = 0.008; FadeOut = 0.012 }
    @{ Name = "chew.wav";       Start = 11.60; End = 12.98; FadeIn = 0.015; FadeOut = 0.020 }
    @{ Name = "burp.wav";       Start = 13.12; End = 14.15; FadeIn = 0.015; FadeOut = 0.020 }
    @{ Name = "laugh_2.wav";    Start = 14.75; End = 16.48; FadeIn = 0.015; FadeOut = 0.025 }
    @{ Name = "run_away.wav";   Start = 16.78; End = 18.12; FadeIn = 0.015; FadeOut = 0.120 }
)

$Inv = [System.Globalization.CultureInfo]::InvariantCulture

Write-Host "Extracting 8 denoised & normalized WAV clips from $SourceVideo ..."

foreach ($Clip in $Clips) {
    $OutPath  = Join-Path $OutputDir $Clip.Name
    $Duration = [Math]::Round($Clip.End - $Clip.Start, 4)
    $FadeOutStart = [Math]::Max(0.0, [Math]::Round($Duration - $Clip.FadeOut, 4))

    $StartStr   = $Clip.Start.ToString("0.###", $Inv)
    $EndStr     = $Clip.End.ToString("0.###", $Inv)
    $FadeInStr  = $Clip.FadeIn.ToString("0.###", $Inv)
    $FadeOutStr = $Clip.FadeOut.ToString("0.###", $Inv)
    $FadeStStr  = $FadeOutStart.ToString("0.###", $Inv)

    # Filter chain:
    # 1) highpass + subtle afftdn across full track before trim so noise floor estimation has zero cold-start click
    # 2) sample-accurate atrim + asetpts
    # 3) dynaudnorm for consistent level even on very short clips (e.g. 0.33s gulp) without loudnorm 3s-window quirks
    # 4) gentle peak limiter + click-free fade-in / fade-out
    $Filter = @(
        "highpass=f=85"
        "afftdn=nf=-25:nr=8"
        "atrim=start=${StartStr}:end=${EndStr}"
        "asetpts=PTS-STARTPTS"
        "dynaudnorm=f=120:g=9:p=0.89:m=6:s=4"
        "alimiter=limit=0.95:attack=3:release=30"
        "afade=t=in:st=0:d=${FadeInStr}"
        "afade=t=out:st=${FadeStStr}:d=${FadeOutStr}"
    ) -join ","

    $ArgsList = @(
        "-y"
        "-hide_banner"
        "-loglevel", "error"
        "-i", $SourceVideo
        "-vn"
        "-af", $Filter
        "-ar", "44100"
        "-ac", "2"
        "-c:a", "pcm_s16le"
        $OutPath
    )

    & ffmpeg @ArgsList
    if ($LASTEXITCODE -ne 0) {
        Write-Error "ffmpeg failed while generating $($Clip.Name) (exit code $LASTEXITCODE)"
        exit $LASTEXITCODE
    }

    $FileInfo = Get-Item -LiteralPath $OutPath
    Write-Host ("  [OK] {0,-16} {1,6:N2}s  ({2,9:N0} bytes)" -f $Clip.Name, $Duration, $FileInfo.Length)
}

Write-Host "All 8 audio clips extracted successfully to $OutputDir"
