# Bootstrap установки ODANT-WORK (Windows x64). Вызывается инсталлятором Inno Setup.
# Скачивает и проверяет Node/WinSW/приложение, раскладывает install_root/{bin,data},
# пишет bin/node.json (UTF-8 без BOM), ставит зависимости и автозапуск, делает первый старт.
# Все решения продукта: installer/NOTES.md, installer/windows/NOTES.md.
param(
    [Parameter(Mandatory = $true)][string]$InstallRoot,
    [ValidateSet('default', 'extended')][string]$Mode = 'default',
    [ValidateSet('private', 'system-auto', 'system-path')][string]$NodeSource = 'private',
    [string]$SystemNodePath = '',
    [ValidateSet('service', 'onstart', 'onlogon', 'none')][string]$AutostartType = 'service',
    [string]$NodeChannel = '26',
    [string]$WinSWChannel = '2',
    [string]$Registry = 'https://registry.npmjs.org',
    [string]$DistBase = 'https://nodejs.org/dist',
    [string]$PackageName = 'odant-work'
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# Пины каналов из build.json (если параметры не переданы явно).
$cfgPath = Join-Path $PSScriptRoot 'build.json'
if (Test-Path $cfgPath) {
    $cfg = Get-Content -Raw -Path $cfgPath | ConvertFrom-Json
    if (-not $PSBoundParameters.ContainsKey('NodeChannel') -and $cfg.nodeChannel) { $NodeChannel = $cfg.nodeChannel }
    if (-not $PSBoundParameters.ContainsKey('WinSWChannel') -and $cfg.winSwChannel) { $WinSWChannel = $cfg.winSwChannel }
    if (-not $PSBoundParameters.ContainsKey('Registry') -and $cfg.registry) { $Registry = $cfg.registry }
    if (-not $PSBoundParameters.ContainsKey('DistBase') -and $cfg.distBase) { $DistBase = $cfg.distBase }
    if (-not $PSBoundParameters.ContainsKey('PackageName') -and $cfg.packageName) { $PackageName = $cfg.packageName }
}

function Fail([string]$msg) { Write-Error "[WORK] $msg"; exit 1 }
function Log([string]$msg) { Write-Host "[WORK] $msg" }
function Download-File([string]$url, [string]$dest) {
    Log "скачивание $url"
    Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing
}
function Get-Sha256([string]$path) { (Get-FileHash -Algorithm SHA256 -Path $path).Hash.ToLower() }
# UTF-8 БЕЗ BOM: PowerShell 5.1 Set-Content -Encoding UTF8 пишет BOM, который ломает JSON.parse в Node.
function Write-JsonNoBom([string]$path, $obj) {
    $json = $obj | ConvertTo-Json -Depth 10
    [IO.File]::WriteAllText($path, $json, (New-Object System.Text.UTF8Encoding $false))
}

$bin = Join-Path $InstallRoot 'bin'
$data = Join-Path $InstallRoot 'data'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
New-Item -ItemType Directory -Force -Path $data | Out-Null
$tmp = Join-Path $env:TEMP ("work-setup-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$wrapperVersion = ''

try {
    # --- 1. Node-рантайм ---
    $nodeExe = $null
    $npmCli = $null
    $nodeVersion = ''
    if ($NodeSource -eq 'private') {
        $index = Invoke-RestMethod -Uri "$DistBase/index.json" -UseBasicParsing
        $prefix = "v$NodeChannel."
        $release = $index | Where-Object { $_.version.StartsWith($prefix) -and ($_.files -contains 'win-x64-zip') } |
            Sort-Object { [version]$_.version.TrimStart('v') } -Descending | Select-Object -First 1
        if (-not $release) { Fail "нет релизов Node канала $NodeChannel с win-x64-zip" }
        $ver = $release.version
        $verDir = $ver.TrimStart('v')
        $zipName = "node-$ver-win-x64.zip"
        $zipPath = Join-Path $tmp $zipName
        Download-File "$DistBase/$ver/$zipName" $zipPath
        $sumsPath = Join-Path $tmp 'SHASUMS256.txt'
        Download-File "$DistBase/$ver/SHASUMS256.txt" $sumsPath
        $expected = $null
        foreach ($line in Get-Content $sumsPath) {
            if ($line -match "^([0-9a-fA-F]{64})\s+$([regex]::Escape($zipName))\s*$") { $expected = $Matches[1].ToLower() }
        }
        if (-not $expected) { Fail "в SHASUMS256.txt нет суммы для $zipName" }
        if ((Get-Sha256 $zipPath) -ne $expected) { Fail "контрольная сумма $zipName не совпала" }
        $xdir = Join-Path $tmp 'x'
        Expand-Archive -Path $zipPath -DestinationPath $xdir -Force
        $inner = Join-Path $xdir "node-$ver-win-x64"
        $target = Join-Path $bin "node\$verDir"
        New-Item -ItemType Directory -Force -Path $target | Out-Null
        Get-ChildItem -Path $inner | Move-Item -Destination $target -Force
        $current = Join-Path $bin 'node\current'
        if (Test-Path $current) { (Get-Item $current).Delete() }
        New-Item -ItemType Junction -Path $current -Target $target | Out-Null
        $nodeExe = Join-Path $current 'node.exe'
        $npmCli = Join-Path $current 'node_modules\npm\bin\npm-cli.js'
        $nodeVersion = $verDir
        Write-JsonNoBom (Join-Path $bin 'node.json') ([ordered]@{ mode = 'private'; channel = $NodeChannel; version = $verDir; path = "node/$verDir"; sha256 = $expected; updatedAt = (Get-Date).ToUniversalTime().ToString('o') })
        Log "Node $verDir установлен (приватный рантайм)"
    }
    elseif ($NodeSource -eq 'system-auto') {
        $cmd = Get-Command node -ErrorAction SilentlyContinue
        if (-not $cmd) { Fail 'системный Node не найден в PATH' }
        $nodeExe = $cmd.Source
        $nodeVersion = (& $nodeExe --version).Trim().TrimStart('v')
        $npmCli = Join-Path (Split-Path $nodeExe) 'node_modules\npm\bin\npm-cli.js'
        Write-JsonNoBom (Join-Path $bin 'node.json') ([ordered]@{ mode = 'system'; channel = $NodeChannel; version = $nodeVersion; path = 'node'; sha256 = ''; updatedAt = (Get-Date).ToUniversalTime().ToString('o') })
        Log "используется системный Node $nodeVersion ($nodeExe)"
    }
    else { # system-path
        if (-not (Test-Path $SystemNodePath)) { Fail "не найден node.exe: $SystemNodePath" }
        $nodeExe = (Resolve-Path $SystemNodePath).Path
        $nodeVersion = (& $nodeExe --version).Trim().TrimStart('v')
        $npmCli = Join-Path (Split-Path $nodeExe) 'node_modules\npm\bin\npm-cli.js'
        Write-JsonNoBom (Join-Path $bin 'node.json') ([ordered]@{ mode = 'system'; channel = $NodeChannel; version = $nodeVersion; path = $nodeExe; sha256 = ''; updatedAt = (Get-Date).ToUniversalTime().ToString('o') })
        Log "используется системный Node $nodeVersion ($nodeExe)"
    }
    if (-not $npmCli -or -not (Test-Path $npmCli)) { Fail "не найден npm-cli.js рядом с node: $npmCli" }

    # Приватный node не в глобальном PATH: добавляем его каталог в PATH процесса, чтобы
    # lifecycle-скрипты npm (например ssh2: cmd /c node install.js) находили node.
    $env:PATH = (Split-Path $nodeExe) + ';' + $env:PATH

    # --- 2. WinSW (только для службы), канал зафиксирован (2.x), сумма обязательна ---
    if ($AutostartType -eq 'service') {
        $releases = Invoke-RestMethod -Uri 'https://api.github.com/repos/winsw/winsw/releases?per_page=30' -UseBasicParsing -Headers @{ 'User-Agent' = 'odant-work-setup' }
        $rel = $releases | Where-Object { (-not $_.prerelease) -and $_.tag_name -match "^v$WinSWChannel\." } | Select-Object -First 1
        if (-not $rel) { Fail "нет стабильного релиза WinSW канала $WinSWChannel" }
        $asset = $rel.assets | Where-Object { $_.name -eq 'WinSW-x64.exe' } | Select-Object -First 1
        if (-not $asset) { Fail 'в релизе WinSW нет ассета WinSW-x64.exe' }
        $wrapper = Join-Path $bin 'ODANT-WORK.exe'
        Download-File $asset.browser_download_url $wrapper
        if (-not ($asset.digest -and $asset.digest -match '^sha256:([0-9a-fA-F]{64})$')) { Fail 'для WinSW нет digest sha256 — установка непроверенного бинаря запрещена' }
        if ((Get-Sha256 $wrapper) -ne $Matches[1].ToLower()) { Fail 'контрольная сумма WinSW не совпала' }
        $wrapperVersion = $rel.tag_name.TrimStart('v')
        $mit = @"
WinSW (Windows Service Wrapper) — https://github.com/winsw/winsw
Copyright (c) Kohsuke Kawaguchi and other contributors.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
"@
        [IO.File]::WriteAllText((Join-Path $bin 'LICENSE-WinSW.txt'), $mit, (New-Object System.Text.UTF8Encoding $false))
        Log "WinSW $($rel.tag_name) установлен (сумма проверена)"
    }

    # --- 3. Приложение (текущий релиз из npm registry) ---
    $meta = Invoke-RestMethod -Uri "$Registry/$PackageName" -UseBasicParsing
    $latest = $meta.'dist-tags'.latest
    $dist = $meta.versions.$latest.dist
    $tgzPath = Join-Path $tmp "$PackageName-$latest.tgz"
    Download-File $dist.tarball $tgzPath
    if ($dist.shasum) {
        $actual = (Get-FileHash -Algorithm SHA1 -Path $tgzPath).Hash.ToLower()
        if ($actual -ne $dist.shasum.ToLower()) { Fail "shasum пакета $PackageName не совпал" }
    }
    Log "приложение $PackageName@$latest"
    & tar.exe -xzf $tgzPath -C $data --strip-components=1
    if ($LASTEXITCODE -ne 0) { Fail "распаковка пакета приложения завершилась с кодом $LASTEXITCODE" }

    # --- 4. Зависимости ---
    Push-Location $data
    try {
        & $nodeExe $npmCli i --omit=dev --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { Fail "npm i завершился с кодом $LASTEXITCODE" }
    }
    finally { Pop-Location }

    # --- 5. Автозапуск (все виды имплементированы в scripts/autostart.mjs) ---
    $autostart = Join-Path $data 'scripts\autostart.mjs'
    $asArgs = @('install', "--type=$AutostartType", "--root=$data")
    if ($wrapperVersion) { $asArgs += "--wrapper-version=$wrapperVersion" }
    & $nodeExe $autostart @asArgs
    if ($LASTEXITCODE -ne 0) { Fail "настройка автозапуска завершилась с кодом $LASTEXITCODE" }

    # --- 6. Первый старт ---
    $watchdog = Join-Path $data 'scripts\watchdog.mjs'
    & $nodeExe $watchdog --start "--root=$data"
    Log "установка завершена: http://localhost:8001/"
    exit 0
}
catch {
    Fail $_.Exception.Message
}
finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
