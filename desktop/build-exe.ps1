param(
    [switch]$SkipWebBuild,
    [string]$OutDir = "dist-desktop"
)

$ErrorActionPreference = "Stop"

function New-PieMasteringIcon {
    param([string]$OutputPath)

    Add-Type -AssemblyName System.Drawing

    $sizes = @(16, 32, 48, 256)
    $pngBlobs = New-Object System.Collections.Generic.List[byte[]]

    foreach ($size in $sizes) {
        $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        try {
            $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
            $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $g.Clear([System.Drawing.Color]::Transparent)

            $scale = $size / 64.0
            $g.ScaleTransform([float]$scale, [float]$scale)

            # Rounded background rect (x=2, y=2, w=60, h=60, rx=15)
            $rectPath = New-Object System.Drawing.Drawing2D.GraphicsPath
            $r = 15.0
            $d = $r * 2.0
            $rectPath.AddArc(2.0, 2.0, $d, $d, 180, 90)
            $rectPath.AddArc(62.0 - $d, 2.0, $d, $d, 270, 90)
            $rectPath.AddArc(62.0 - $d, 62.0 - $d, $d, $d, 0, 90)
            $rectPath.AddArc(2.0, 62.0 - $d, $d, $d, 90, 90)
            $rectPath.CloseFigure()

            $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
                (New-Object System.Drawing.PointF(0, 0)),
                (New-Object System.Drawing.PointF(64, 64)),
                [System.Drawing.Color]::FromArgb(255, 0x17, 0x16, 0x24),
                [System.Drawing.Color]::FromArgb(255, 0x0b, 0x0b, 0x10)
            )
            $g.FillPath($bgBrush, $rectPath)

            $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(82, 0xbc, 0xb1, 0xe7), 2.5)
            $g.DrawPath($borderPen, $rectPath)

            # Base ring (cx=32, cy=32, r=21)
            $ringPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(56, 0xbc, 0xb1, 0xe7), 3.0)
            $g.DrawEllipse($ringPen, 11.0, 11.0, 42.0, 42.0)

            # Top-right accent arc
            $arcPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 0xd9, 0xd1, 0xfa), 4.0)
            $arcPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
            $arcPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
            $g.DrawArc($arcPen, 11.0, 11.0, 42.0, 42.0, -90, 90)

            # Equalizer bars matching web/favicon.svg
            $pieBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
                (New-Object System.Drawing.PointF(10, 10)),
                (New-Object System.Drawing.PointF(54, 54)),
                [System.Drawing.Color]::FromArgb(255, 0xe5, 0xdf, 0xff),
                [System.Drawing.Color]::FromArgb(255, 0x8b, 0x7e, 0xc8)
            )
            $barPen = New-Object System.Drawing.Pen($pieBrush, 3.8)
            $barPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
            $barPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round

            $centerPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 0xef, 0xea, 0xff), 4.0)
            $centerPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
            $centerPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round

            $g.DrawLine($barPen, 18.5, 29.0, 18.5, 35.0)
            $g.DrawLine($barPen, 25.25, 23.5, 25.25, 40.5)
            $g.DrawLine($centerPen, 32.0, 17.5, 32.0, 46.5)
            $g.DrawLine($barPen, 38.75, 22.5, 38.75, 41.5)
            $g.DrawLine($barPen, 45.5, 28.5, 45.5, 35.5)

            $ms = New-Object System.IO.MemoryStream
            $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
            $pngBlobs.Add($ms.ToArray())
            $ms.Dispose()

            $centerPen.Dispose()
            $barPen.Dispose()
            $pieBrush.Dispose()
            $arcPen.Dispose()
            $ringPen.Dispose()
            $borderPen.Dispose()
            $bgBrush.Dispose()
            $rectPath.Dispose()
        }
        finally {
            $g.Dispose()
            $bmp.Dispose()
        }
    }

    # Write valid multi-image ICO container (PNG frames)
    $fs = [System.IO.File]::Create($OutputPath)
    $bw = New-Object System.IO.BinaryWriter($fs)
    try {
        $bw.Write([UInt16]0)
        $bw.Write([UInt16]1)
        $bw.Write([UInt16]$sizes.Count)

        $offset = 6 + (16 * $sizes.Count)
        for ($i = 0; $i -lt $sizes.Count; $i++) {
            $dim = if ($sizes[$i] -ge 256) { 0 } else { $sizes[$i] }
            $blob = $pngBlobs[$i]
            $bw.Write([byte]$dim)
            $bw.Write([byte]$dim)
            $bw.Write([byte]0)
            $bw.Write([byte]0)
            $bw.Write([UInt16]1)
            $bw.Write([UInt16]32)
            $bw.Write([UInt32]$blob.Length)
            $bw.Write([UInt32]$offset)
            $offset += $blob.Length
        }

        for ($i = 0; $i -lt $pngBlobs.Count; $i++) {
            $bw.Write($pngBlobs[$i])
        }
    }
    finally {
        $bw.Dispose()
        $fs.Dispose()
    }
}

function Invoke-WebBuild {
    param([string]$RepoRoot)

    # Check if local node_modules/vite is healthy
    $localViteOk = $false
    $localViteJs = Join-Path $RepoRoot "node_modules\vite\bin\vite.js"
    if (Test-Path -LiteralPath $localViteJs) {
        try {
            & node $localViteJs --version *> $null
            if ($LASTEXITCODE -eq 0) { $localViteOk = $true }
        } catch {}
    }

    if ($localViteOk) {
        Write-Host "[1/4] Building static web bundle (npm run build)..." -ForegroundColor Cyan
        & npm run build
        if ($LASTEXITCODE -ne 0) {
            throw "Vite web build failed with exit code $LASTEXITCODE"
        }
        return
    }

    # Build in local NTFS cache dir (avoids virtual-drive EBADF issues on Google Drive, etc.)
    $stageRoot = Join-Path $env:LOCALAPPDATA "PieAudioMastering-Build"
    Write-Host "[1/4] Building static web bundle via local build cache ($stageRoot)..." -ForegroundColor Cyan
    if (-not (Test-Path -LiteralPath $stageRoot)) {
        New-Item -ItemType Directory -Path $stageRoot -Force | Out-Null
    }

    Copy-Item -LiteralPath (Join-Path $RepoRoot "package.json") -Destination (Join-Path $stageRoot "package.json") -Force
    $lockSrc = Join-Path $RepoRoot "package-lock.json"
    if (Test-Path -LiteralPath $lockSrc) {
        Copy-Item -LiteralPath $lockSrc -Destination (Join-Path $stageRoot "package-lock.json") -Force
    }
    Copy-Item -LiteralPath (Join-Path $RepoRoot "vite.config.js") -Destination (Join-Path $stageRoot "vite.config.js") -Force

    # Sync web/ source into staging folder
    $stageWeb = Join-Path $stageRoot "web"
    & robocopy (Join-Path $RepoRoot "web") $stageWeb /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -gt 7) {
        throw "Failed to sync web/ into local build cache (robocopy exit code $LASTEXITCODE)"
    }

    # Install dependencies only when package manifest changes
    $hashSource = if (Test-Path -LiteralPath $lockSrc) { $lockSrc } else { Join-Path $RepoRoot "package.json" }
    $currentHash = (Get-FileHash -LiteralPath $hashSource -Algorithm SHA256).Hash
    $hashStampPath = Join-Path $stageRoot ".deps-hash"
    $savedHash = if (Test-Path -LiteralPath $hashStampPath) { (Get-Content -LiteralPath $hashStampPath -Raw).Trim() } else { "" }

    Push-Location $stageRoot
    try {
        if ($savedHash -ne $currentHash -or -not (Test-Path -LiteralPath (Join-Path $stageRoot "node_modules\vite\bin\vite.js"))) {
            Write-Host "      Installing build dependencies in local cache..." -ForegroundColor DarkCyan
            if (Test-Path -LiteralPath (Join-Path $stageRoot "package-lock.json")) {
                & npm ci --no-audit --no-fund
            } else {
                & npm install --no-audit --no-fund
            }
            if ($LASTEXITCODE -ne 0) {
                throw "npm install failed in local build cache (exit code $LASTEXITCODE)"
            }
            Set-Content -LiteralPath $hashStampPath -Value $currentHash -NoNewline
        }

        & npm run build
        if ($LASTEXITCODE -ne 0) {
            throw "Vite web build failed in local build cache (exit code $LASTEXITCODE)"
        }
    }
    finally {
        Pop-Location
    }

    # Copy built dist/ back to repo
    $repoDist = Join-Path $RepoRoot "dist"
    & robocopy (Join-Path $stageRoot "dist") $repoDist /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -gt 7) {
        throw "Failed to copy built dist/ back to repository (robocopy exit code $LASTEXITCODE)"
    }
}

$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot

try {
    $pkgPath = Join-Path $repoRoot "package.json"
    $pkg = Get-Content -LiteralPath $pkgPath -Raw | ConvertFrom-Json
    $version = [string]$pkg.version
    if (-not $version) { $version = "1.0.0" }

    # Normalize to 4-part numeric version for Windows assembly metadata (e.g. 1.4.2.0)
    $numericParts = ($version -split '-')[0] -split '\.'
    while ($numericParts.Count -lt 4) { $numericParts += '0' }
    $assemblyVersion = ($numericParts[0..3] -join '.')

    if (-not $SkipWebBuild) {
        Invoke-WebBuild -RepoRoot $repoRoot
    }

    $distDir = Join-Path $repoRoot "dist"
    if (-not (Test-Path -LiteralPath (Join-Path $distDir "index.html"))) {
        throw "dist/index.html not found. Run 'npm run build' first."
    }

    $outPath = Join-Path $repoRoot $OutDir
    if (-not (Test-Path -LiteralPath $outPath)) {
        New-Item -ItemType Directory -Path $outPath -Force | Out-Null
    }

    $tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("PieAudioMastering-build-" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

    try {
        Write-Host "[2/4] Generating application icon..." -ForegroundColor Cyan
        $iconPath = Join-Path $tempDir "app.ico"
        New-PieMasteringIcon -OutputPath $iconPath

        Write-Host "[3/4] Packing web assets into embedded archive..." -ForegroundColor Cyan
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zipPath = Join-Path $tempDir "dist.zip"
        [System.IO.Compression.ZipFile]::CreateFromDirectory(
            $distDir,
            $zipPath,
            [System.IO.Compression.CompressionLevel]::Optimal,
            $false
        )

        $asmInfoPath = Join-Path $tempDir "AssemblyInfo.cs"
        $asmInfo = @"
using System.Reflection;

[assembly: AssemblyTitle("PieAudioMastering")]
[assembly: AssemblyDescription("Standalone audio mastering desktop app")]
[assembly: AssemblyProduct("PieAudioMastering")]
[assembly: AssemblyCopyright("ISC License")]
[assembly: AssemblyVersion("$assemblyVersion")]
[assembly: AssemblyFileVersion("$assemblyVersion")]
[assembly: AssemblyInformationalVersion("$version")]
"@
        Set-Content -LiteralPath $asmInfoPath -Value $asmInfo -Encoding UTF8

        Write-Host "[4/4] Compiling standalone PieAudioMastering.exe (v$version)..." -ForegroundColor Cyan
        $csc = @(
            "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
            "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe"
        ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

        if (-not $csc) {
            throw "Could not find .NET Framework csc.exe on this machine."
        }

        $exePath = Join-Path $outPath "PieAudioMastering.exe"
        $launcherCs = Join-Path $PSScriptRoot "Launcher.cs"

        $cscArgs = @(
            "/nologo",
            "/target:winexe",
            "/optimize+",
            "/platform:anycpu",
            "/out:$exePath",
            "/win32icon:$iconPath",
            "/resource:$zipPath,PieAudioMastering.dist.zip",
            "/resource:$iconPath,PieAudioMastering.app.ico",
            "/reference:System.dll",
            "/reference:System.Core.dll",
            "/reference:System.Drawing.dll",
            "/reference:System.Windows.Forms.dll",
            "/reference:System.IO.Compression.dll",
            "/reference:System.IO.Compression.FileSystem.dll",
            $launcherCs,
            $asmInfoPath
        )

        & $csc @cscArgs
        if ($LASTEXITCODE -ne 0) {
            throw "csc.exe compilation failed with exit code $LASTEXITCODE"
        }

        $fileInfo = Get-Item -LiteralPath $exePath
        $sizeKB = [Math]::Round($fileInfo.Length / 1KB, 1)
        Write-Host ""
        Write-Host "Built: $exePath ($sizeKB KB, v$version)" -ForegroundColor Green
    }
    finally {
        if (Test-Path -LiteralPath $tempDir) {
            Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}
finally {
    Pop-Location
}
