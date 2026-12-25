$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$repo = "Coobyk/tool"
$version = if ($env:TOOL_VERSION) { $env:TOOL_VERSION } else { "latest" }
if ($env:TOOL_BIN_DIR) {
    $binDir = $env:TOOL_BIN_DIR
} elseif ($env:LOCALAPPDATA) {
    $binDir = Join-Path $env:LOCALAPPDATA "tool\bin"
} else {
    $binDir = Join-Path $HOME ".local\bin"
}

$base = if ($version -eq "latest") {
    "https://github.com/$repo/releases/latest/download"
} else {
    "https://github.com/$repo/releases/download/$version"
}

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("tool-install-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmp | Out-Null

try {
    Write-Host "Downloading tool-windows-x86_64.zip..."
    $zip = Join-Path $tmp "tool-windows-x86_64.zip"
    Invoke-WebRequest -Uri "$base/tool-windows-x86_64.zip" -OutFile $zip -UseBasicParsing

    $checksum = Join-Path $tmp "tool-windows-x86_64.zip.sha256"
    try {
        Invoke-WebRequest -Uri "$base/tool-windows-x86_64.zip.sha256" -OutFile $checksum -UseBasicParsing
    } catch {
    }
    if (Test-Path $checksum) {
        $expected = ((Get-Content $checksum -Raw).Trim() -split '\s+')[0].ToLower()
        $actual = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
        if ($expected -ne $actual) {
            throw "checksum verification failed"
        }
        Write-Host "Checksum OK"
    }

    $extract = Join-Path $tmp "extract"
    Expand-Archive -Path $zip -DestinationPath $extract -Force
    $exe = Get-ChildItem -Path $extract -Recurse -Filter "tool.exe" | Select-Object -First 1
    if (-not $exe) {
        throw "tool.exe not found in archive"
    }

    New-Item -ItemType Directory -Force -Path $binDir | Out-Null
    $dest = Join-Path $binDir "tool.exe"
    Copy-Item $exe.FullName $dest -Force
    Write-Host "Installed tool to $dest"

    $current = [Environment]::GetEnvironmentVariable("Path", "User")
    if (($current -split ';') -notcontains $binDir) {
        Write-Host "Add $binDir to your PATH:"
        Write-Host "  [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User') + ';$binDir', 'User')"
        Write-Host "Then open a new terminal."
    }

    Write-Host "Run 'tool --help' to get started."
} finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
