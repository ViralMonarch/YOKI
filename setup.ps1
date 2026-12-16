# Yoki - one-time setup for Windows
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

function Step($t) { Write-Host "`n== $t ==" -ForegroundColor Magenta }
function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User") }

Write-Host "Yoki setup" -ForegroundColor White
Write-Host "This installs what the app needs into this folder. Nothing else on your PC changes."

# 1. Node.js
Step "1/4  Checking Node.js"
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "Node.js is required but not installed. Opening the download page..." -ForegroundColor Yellow
  Start-Process "https://nodejs.org/en/download"
  Read-Host "Install the LTS version, then press Enter here to continue"
  Refresh-Path
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Still can't find Node.js. Close this window, then run setup.bat again." }
}
Write-Host "Node $(node -v) found."

# 2. App
Step "2/4  Installing the app (a minute or two)"
npm install --no-fund --no-audit
if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
npm run build
if ($LASTEXITCODE -ne 0) { throw "Build failed" }

# 3. Link downloader (YouTube / SoundCloud)
Step "3/4  Downloading the YouTube/SoundCloud downloader (yt-dlp)"
New-Item -ItemType Directory -Force tools | Out-Null
Invoke-WebRequest "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe" -OutFile "tools\yt-dlp.exe" -UseBasicParsing
Write-Host "Done."

# 4. Optional fast GPU vocal removal
Step "4/4  Vocal-removal AI"
if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
  $gpu = (nvidia-smi --query-gpu=name --format=csv,noheader | Select-Object -First 1)
  Write-Host "NVIDIA graphics card found: $gpu"
  $ans = Read-Host "Install FAST GPU vocal removal? About a 3GB download. [Y/n]"
  if ($ans -notmatch '^[nN]') {
    if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
      Write-Host "Installing uv (Python manager)..."
      powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"
      $env:Path = "$env:USERPROFILE\.local\bin;$env:Path"
    }
    uv venv .venv --python 3.11
    uv pip install --python .venv\Scripts\python.exe torch torchaudio --index-url https://download.pytorch.org/whl/cu126
    uv pip install --python .venv\Scripts\python.exe demucs imageio-ffmpeg soundfile transformers accelerate
    $ok = & .venv\Scripts\python.exe -c "import torch; print(torch.cuda.is_available())"
    if ($ok -eq "True") { Write-Host "GPU AI ready." -ForegroundColor Green }
    else { Write-Host "Installed, but the GPU isn't usable (try updating your NVIDIA driver). It will run on the CPU, which is slower." -ForegroundColor Yellow }
  } else { Write-Host "Skipped. Vocals will be removed in your browser instead." }
} else {
  Write-Host "No NVIDIA card found. That's fine: vocals will be removed in your browser instead (slower, but it works)."
}

# Desktop shortcut
$desk = [Environment]::GetFolderPath("Desktop")
$sh = (New-Object -ComObject WScript.Shell).CreateShortcut("$desk\Yoki.lnk")
$sh.TargetPath = Join-Path $PSScriptRoot "Start Yoki.bat"
$sh.WorkingDirectory = $PSScriptRoot
$sh.Save()

Write-Host "`nAll set! Double-click 'Yoki' on your desktop (or 'Start Yoki.bat' here) to sing." -ForegroundColor Green
