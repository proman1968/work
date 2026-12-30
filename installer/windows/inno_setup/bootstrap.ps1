# Bootstrap установки ODANT-WORK (Windows x64). Вызывается инсталлятором Inno Setup.
# Скачивает и проверяет Node/WinSW/приложение, раскладывает install_root/{bin,data},
# пишет bin/node.json (UTF-8 без BOM), ставит зависимости и автозапуск, делает первый старт.
# Прогресс для инсталлятора: {TmpDir}\progress.ini (key=value, ASCII), лог — {TmpDir}\bootstrap.log.
# Все решения продукта: installer/NOTES.md, installer/windows/NOTES.md.
param(
    [Parameter(Mandatory = $true)][string]$InstallRoot,
    [string]$TmpDir = '',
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
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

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

function Fail([string]$msg) { throw "[WORK] $msg" }
# Инсталлятор читает progress.ini/activity.log параллельно; при sharing-конфликте
# (IOException) повторяем до 20×50 мс, иначе лог/прогресс роняли установку.
function Invoke-IOWithRetry([scriptblock]$Action) {
    for ($i = 0; $i -lt 20; $i++) {
        try { & $Action; return }
        catch [System.IO.IOException] { Start-Sleep -Milliseconds 50 }
    }
    & $Action
}
function Append-Activity([string]$line) {
    if ($script:ActivityPath) {
        Invoke-IOWithRetry { [IO.File]::AppendAllText($script:ActivityPath, $line + "`n", (New-Object System.Text.UTF8Encoding $false)) }
    }
}
function Log([string]$msg) { Write-Host "[WORK] $msg"; Append-Activity "[WORK] $msg" }
function Get-Sha256([string]$path) { (Get-FileHash -Algorithm SHA256 -Path $path).Hash.ToLower() }
function Write-JsonNoBom([string]$path, $obj) {
    $json = $obj | ConvertTo-Json -Depth 10
    [IO.File]::WriteAllText($path, $json, (New-Object System.Text.UTF8Encoding $false))
}

# --- Прогресс для инсталлятора ---
$script:Steps = @('node')
if ($AutostartType -eq 'service') { $script:Steps += 'winsw' }
$script:Steps += @('app', 'npm', 'autostart', 'start')
$script:ProgressPath = if ($TmpDir) { Join-Path $TmpDir 'progress.ini' } else { Join-Path $env:TEMP 'work-progress.ini' }
$script:ActivityPath = if ($TmpDir) { Join-Path $TmpDir 'activity.log' } else { Join-Path $env:TEMP 'work-activity.log' }

function Write-ProgressIni([int]$step, [string]$key, [int]$percent, [string]$status, [long]$recv, [long]$tot, [int]$code, [string]$phase = 'run') {
    $content = "step=$step`nkey=$key`ntotal=$($script:Steps.Count)`npercent=$percent`nstatus=$status`ndl_received=$recv`ndl_total=$tot`nexitCode=$code`nphase=$phase`n"
    $tmpFile = "$($script:ProgressPath).tmp"
    Invoke-IOWithRetry {
        [IO.File]::WriteAllText($tmpFile, $content, (New-Object System.Text.UTF8Encoding $false))
        Move-Item -Force -Path $tmpFile -Destination $script:ProgressPath
    }
}
function Set-StepProgress([string]$key, [double]$fraction, [long]$recv = 0, [long]$tot = 0, [string]$phase = 'run') {
    $idx = [array]::IndexOf($script:Steps, $key) + 1
    $percent = [math]::Round((($idx - 1) + $fraction) / $script:Steps.Count * 100)
    Write-ProgressIni $idx $key $percent 'running' $recv $tot 0 $phase
}
# Фаза шага (connect/download/meta/verify/extract/npm): Inno показывает её подписью,
# чтобы пользователь отличал скачивание от локальной обработки и не ждал «зависшую сеть».
function Set-Phase([string]$key, [string]$phase, [double]$fraction) {
    Set-StepProgress $key $fraction 0 0 $phase
}
# Скачивание с байтовым прогрессом (ContentLength), троттлинг записи прогресса ~300 мс.
function Download-WithProgress([string]$url, [string]$dest, [string]$key) {
    Log "скачивание $url"
    Set-Phase $key 'connect' 0
    $req = [System.Net.HttpWebRequest]::Create($url)
    $req.UserAgent = 'odant-work-setup'
    $req.Timeout = 180000
    $req.ReadWriteTimeout = 180000
    $resp = $req.GetResponse()
    Set-Phase $key 'download' 0
    $tot = $resp.ContentLength
    $rs = $resp.GetResponseStream()
    $fs = [System.IO.File]::Create($dest)
    $buf = New-Object byte[] 65536
    $recv = 0
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        while (($read = $rs.Read($buf, 0, $buf.Length)) -gt 0) {
            $fs.Write($buf, 0, $read)
            $recv += $read
            if ($sw.ElapsedMilliseconds -ge 300) {
                $f = 0.0
                if ($tot -gt 0) { $f = $recv / $tot }
                Set-StepProgress $key ($f * 0.7) $recv $tot 'download'
                $sw.Restart()
            }
        }
    }
    finally { $fs.Close(); $rs.Close(); $resp.Close() }
    Set-StepProgress $key 0.7 $tot $tot 'download'
}

# Сетевые операции с ретраями (транзиентные 5xx/таймауты шлюза), backoff 2/4/6 с.
function Invoke-WithRetry([scriptblock]$Action, [string]$what, [int]$tries = 4) {
    $attempt = 0
    while ($true) {
        $attempt++
        try { return & $Action }
        catch {
            if ($attempt -ge $tries) { throw }
            $delay = 2 * $attempt
            Append-Activity "[WORK] ${what}: попытка $attempt не удалась ($($_.Exception.Message)) — повтор через ${delay} с"
            Start-Sleep -Seconds $delay
        }
    }
}

$bin = Join-Path $InstallRoot 'bin'
$data = Join-Path $InstallRoot 'data'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
New-Item -ItemType Directory -Force -Path $data | Out-Null
$tmp = Join-Path $env:TEMP ("work-setup-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$wrapperVersion = ''

# Освободить файлы предыдущей установки: остановить сервер/службу перед переустановкой,
# иначе node.exe/node_modules заблокированы и Move-Item/Remove-Item падают.
$prevNode = Join-Path $bin 'node\current\node.exe'
$prevWatchdog = Join-Path $data 'scripts\watchdog.mjs'
if ((Test-Path $prevNode) -and (Test-Path $prevWatchdog)) {
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $prevNode $prevWatchdog --stop "--root=$data" 2>&1 | ForEach-Object { Append-Activity "stop: $_"; Write-Host "stop: $_" }
        if ($LASTEXITCODE -ne 0) {
            Append-Activity '[WORK] stop не освободил порт — повторная попытка через 2 с'
            Start-Sleep -Seconds 2
            & $prevNode $prevWatchdog --stop "--root=$data" 2>&1 | ForEach-Object { Append-Activity "stop: $_"; Write-Host "stop: $_" }
        }
        # Иначе дальше побегут ошибки блокировки файлов (node.exe, node_modules, work.db).
        if ($LASTEXITCODE -ne 0) { Fail 'не удалось остановить предыдущий экземпляр WORK (порт занят); остановите сервер вручную и повторите установку' }
    }
    finally { $ErrorActionPreference = $prevEAP }
}
Set-StepProgress 'node' 0

try {
    # --- 1. Node-рантайм ---
    $nodeExe = $null
    $npmCli = $null
    $nodeVersion = ''
    if ($NodeSource -eq 'private') {
        Set-Phase 'node' 'meta' 0
        $index = Invoke-WithRetry { Invoke-RestMethod -Uri "$DistBase/index.json" -UseBasicParsing } 'index.json Node'
        $prefix = "v$NodeChannel."
        $release = $index | Where-Object { $_.version.StartsWith($prefix) -and ($_.files -contains 'win-x64-zip') } |
            Sort-Object { [version]$_.version.TrimStart('v') } -Descending | Select-Object -First 1
        if (-not $release) { Fail "нет релизов Node канала $NodeChannel с win-x64-zip" }
        $ver = $release.version
        $verDir = $ver.TrimStart('v')
        $zipName = "node-$ver-win-x64.zip"
        $zipPath = Join-Path $tmp $zipName
        Invoke-WithRetry { Download-WithProgress "$DistBase/$ver/$zipName" $zipPath 'node' } 'Node ZIP'
        Set-Phase 'node' 'verify' 0.75
        Log "проверка SHA-256 $zipName"
        $sumsPath = Join-Path $tmp 'SHASUMS256.txt'
        Invoke-WithRetry { Invoke-WebRequest -Uri "$DistBase/$ver/SHASUMS256.txt" -OutFile $sumsPath -UseBasicParsing } 'SHASUMS256' | Out-Null
        $expected = $null
        foreach ($line in Get-Content $sumsPath) {
            if ($line -match "^([0-9a-fA-F]{64})\s+$([regex]::Escape($zipName))\s*$") { $expected = $Matches[1].ToLower() }
        }
        if (-not $expected) { Fail "в SHASUMS256.txt нет суммы для $zipName" }
        if ((Get-Sha256 $zipPath) -ne $expected) { Fail "контрольная сумма $zipName не совпала" }
        Set-Phase 'node' 'extract' 0.8
        Log "распаковка $zipName"
        $xdir = Join-Path $tmp 'x'
        if (Test-Path $xdir) { Remove-Item -Recurse -Force $xdir }
        # Expand-Archive (PS 5.1) тратит на Node-zip десятки секунд/минуты без прогресса; .NET ZipFile — секунды.
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $xdir)
        $inner = Join-Path $xdir "node-$ver-win-x64"
        $target = Join-Path $bin "node\$verDir"
        if (Test-Path $target) { Remove-Item -Recurse -Force $target }
        New-Item -ItemType Directory -Force -Path $target | Out-Null
        Get-ChildItem -Path $inner | Move-Item -Destination $target -Force
        $current = Join-Path $bin 'node\current'
        if (Test-Path $current) {
            $ci = Get-Item $current -Force
            if ($ci.Attributes -band [IO.FileAttributes]::ReparsePoint) { [IO.Directory]::Delete($current) }
            else { Remove-Item -Recurse -Force $current }
        }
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
    Set-StepProgress 'node' 1

    # --- 2. WinSW (только для службы), канал зафиксирован (2.x), сумма обязательна ---
    if ($AutostartType -eq 'service') {
        Set-Phase 'winsw' 'meta' 0
        $releases = Invoke-WithRetry { Invoke-RestMethod -Uri 'https://api.github.com/repos/winsw/winsw/releases?per_page=30' -UseBasicParsing -Headers @{ 'User-Agent' = 'odant-work-setup' } } 'WinSW releases'
        $rel = $releases | Where-Object { (-not $_.prerelease) -and $_.tag_name -match "^v$WinSWChannel\." } | Select-Object -First 1
        if (-not $rel) { Fail "нет стабильного релиза WinSW канала $WinSWChannel" }
        $asset = $rel.assets | Where-Object { $_.name -eq 'WinSW-x64.exe' } | Select-Object -First 1
        if (-not $asset) { Fail 'в релизе WinSW нет ассета WinSW-x64.exe' }
        $wrapper = Join-Path $bin 'ODANT-WORK.exe'
        Invoke-WithRetry { Download-WithProgress $asset.browser_download_url $wrapper 'winsw' } 'WinSW'
        Set-Phase 'winsw' 'verify' 0.8
        Log 'проверка SHA-256 WinSW'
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
        Set-StepProgress 'winsw' 1
    }

    # --- 3. Приложение (текущий релиз из npm registry) ---
    Set-Phase 'app' 'meta' 0
    $meta = Invoke-WithRetry { Invoke-RestMethod -Uri "$Registry/$PackageName" -UseBasicParsing } 'npm registry'
    $latest = $meta.'dist-tags'.latest
    $dist = $meta.versions.$latest.dist
    $tgzPath = Join-Path $tmp "$PackageName-$latest.tgz"
    Invoke-WithRetry { Download-WithProgress $dist.tarball $tgzPath 'app' } 'приложение'
    Set-Phase 'app' 'verify' 0.75
    if ($dist.shasum) {
        $actual = (Get-FileHash -Algorithm SHA1 -Path $tgzPath).Hash.ToLower()
        if ($actual -ne $dist.shasum.ToLower()) { Fail "shasum пакета $PackageName не совпал" }
    }
    Set-Phase 'app' 'extract' 0.85
    Log "распаковка $PackageName@$latest"
    & tar.exe -xzf $tgzPath -C $data --strip-components=1
    if ($LASTEXITCODE -ne 0) { Fail "распаковка пакета приложения завершилась с кодом $LASTEXITCODE" }
    Set-StepProgress 'app' 1

    # --- 4. Зависимости ---
    Set-Phase 'npm' 'npm' 0
    Log 'установка зависимостей: npm i --omit=dev'
    # Приватный node не в глобальном PATH: добавляем его каталог в PATH процесса, чтобы
    # lifecycle-скрипты npm (например ssh2: cmd /c node install.js) находили node.
    $env:PATH = (Split-Path $nodeExe) + ';' + $env:PATH
    Push-Location $data
    try {
        # 2>&1 + ErrorActionPreference=Stop бросал бы terminating error на первом stderr-предупреждении
        # npm (npm warn …). Локально Continue: stderr течёт в лог как строки, итог — по $LASTEXITCODE.
        $prevEAP = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            & $nodeExe $npmCli i --omit=dev --no-audit --no-fund 2>&1 | ForEach-Object { Append-Activity "$_"; Write-Host "$_" }
        }
        finally { $ErrorActionPreference = $prevEAP }
        if ($LASTEXITCODE -ne 0) { Fail "npm i завершился с кодом $LASTEXITCODE" }
    }
    finally { Pop-Location }
    Set-StepProgress 'npm' 1

    # --- 5. Автозапуск (все виды имплементированы в scripts/autostart.mjs) ---
    # Повтор с тем же видом и существующей регистрацией — переустановку autostart пропускаем
    # (служба/задача уже настроена; сервер перезапустится шагом «первый старт»).
    # Конфиг ищем в <data>\<meta>$…\#system (rootSystemDir) и запасно в <data>\#system.
    $cfgCandidates = @()
    $metaDir = Get-ChildItem -Path $data -Directory -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name.StartsWith('$') -and $_.Name -ne '$folder' -and $_.Name -ne '$file' } |
        Select-Object -First 1
    if ($metaDir) { $cfgCandidates += Join-Path $metaDir.FullName '#system\autostart.json' }
    $cfgCandidates += Join-Path $data '#system\autostart.json'
    $prevType = ''
    foreach ($c in $cfgCandidates) {
        if (Test-Path $c) {
            try { $prevType = (Get-Content -Raw -Path $c | ConvertFrom-Json).type } catch {}
            if ($prevType) { break }
        }
    }
    $regExists = $true
    if ($AutostartType -eq 'service') {
        & sc.exe query ODANT-WORK 2>&1 | Out-Null
        $regExists = ($LASTEXITCODE -eq 0)
    }
    elseif ($AutostartType -ne 'none') {
        & schtasks.exe /Query /TN ODANT-WORK 2>&1 | Out-Null
        $regExists = ($LASTEXITCODE -eq 0)
    }
    $skipAutostart = ($prevType -eq $AutostartType) -and $regExists
    if ($AutostartType -eq 'service') {
        # XML службы ссылается на рантайм: при смене источника Node переустанавливаем.
        $nodeModeNow = if ($NodeSource -eq 'private') { 'private' } else { 'system' }
        $prevNodeMode = ''
        $njPath = Join-Path $bin 'node.json'
        if (Test-Path $njPath) { try { $prevNodeMode = (Get-Content -Raw -Path $njPath | ConvertFrom-Json).mode } catch {} }
        $skipAutostart = $skipAutostart -and ($prevNodeMode -eq $nodeModeNow)
    }
    if ($skipAutostart) {
        Log "автозапуск без изменений ($AutostartType) — переустановка пропускается"
        Set-StepProgress 'autostart' 1
    }
    else {
        # Снять прежнюю регистрацию ДО install: опубликованный npm-пакет может не уметь repeat
        # (WinSW 2.x без команды refresh) — ставим начисто, независимо от версии пакета.
        # Ориентир — факт регистрации в SCM/Планировщике, а не конфиг.
        $prevWrapper = Join-Path $bin 'ODANT-WORK.exe'
        $prevEAP = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            & sc.exe query ODANT-WORK 2>&1 | Out-Null
            if ($LASTEXITCODE -eq 0) {
                & $prevWrapper stop 2>&1 | ForEach-Object { Append-Activity "pre-uninstall: $_"; Write-Host "pre-uninstall: $_" }
                & $prevWrapper uninstall 2>&1 | ForEach-Object { Append-Activity "pre-uninstall: $_"; Write-Host "pre-uninstall: $_" }
                & sc.exe query ODANT-WORK 2>&1 | Out-Null
                if ($LASTEXITCODE -eq 0) {
                    & sc.exe delete ODANT-WORK 2>&1 | ForEach-Object { Append-Activity "pre-uninstall: $_"; Write-Host "pre-uninstall: $_" }
                }
            }
            & schtasks.exe /Query /TN ODANT-WORK 2>&1 | Out-Null
            if ($LASTEXITCODE -eq 0) {
                & schtasks.exe /Delete /TN ODANT-WORK /F 2>&1 | ForEach-Object { Append-Activity "pre-uninstall: $_"; Write-Host "pre-uninstall: $_" }
            }
        }
        finally { $ErrorActionPreference = $prevEAP }
        Set-StepProgress 'autostart' 0
        $autostart = Join-Path $data 'scripts\autostart.mjs'
        $asArgs = @('install', "--type=$AutostartType", "--root=$data")
        if ($wrapperVersion) { $asArgs += "--wrapper-version=$wrapperVersion" }
        # Вывод autostart.mjs — в живой лог (иначе при повторе не видно, какой субшаг WinSW упал).
        $prevEAP = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try { & $nodeExe $autostart @asArgs 2>&1 | ForEach-Object { Append-Activity "$_"; Write-Host "$_" } }
        finally { $ErrorActionPreference = $prevEAP }
        if ($LASTEXITCODE -ne 0) { Fail "настройка автозапуска завершилась с кодом $LASTEXITCODE (подробности в логе выше)" }
        Set-StepProgress 'autostart' 1
    }

    # --- 6. Первый старт ---
    Set-StepProgress 'start' 0
    $watchdog = Join-Path $data 'scripts\watchdog.mjs'
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $nodeExe $watchdog --start "--root=$data" 2>&1 | ForEach-Object { Append-Activity "$_"; Write-Host "$_" } }
    finally { $ErrorActionPreference = $prevEAP }
    if ($LASTEXITCODE -ne 0) { Fail "первый старт сервера не подтверждён (код $LASTEXITCODE); лог: work-server.log в #system метапапки data" }
    Set-StepProgress 'start' 1
    Write-ProgressIni $script:Steps.Count 'start' 100 'done' 0 0 0
    Log "установка завершена: http://localhost:8001/"
    exit 0
}
catch {
    Write-ProgressIni 0 'error' 0 'error' 0 0 1
    Append-Activity "[WORK] ОШИБКА: $($_.Exception.Message)"
    Write-Error $_.Exception.Message
    exit 1
}
finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
