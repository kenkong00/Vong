param([switch]$NoOpen, [switch]$Quiet)

$ErrorActionPreference = 'SilentlyContinue'
$ProjRoot = Split-Path -Parent $PSScriptRoot
$Server   = Join-Path $PSScriptRoot 'server.py'
$DataDir  = Join-Path $PSScriptRoot 'data'
$CfgFile  = Join-Path $DataDir 'config.json'
$ServerLog= Join-Path $DataDir 'server.log'
$BootLog  = Join-Path $DataDir 'boot.log'
$BootErr  = Join-Path $DataDir 'boot.err.log'

function Say($t, $c) { Write-Host $t -ForegroundColor $c }

# ---------- 端口 ----------
$port = 8901
if (Test-Path $CfgFile) {
  try {
    $c = (Get-Content $CfgFile -Raw -Encoding UTF8) | ConvertFrom-Json
    if ($c.port) { $port = [int]$c.port }
  } catch { }
}

function Test-Port([int]$p) {
  try {
    $cl = New-Object Net.Sockets.TcpClient
    $ar = $cl.BeginConnect('127.0.0.1', $p, $null, $null)
    if (-not $ar.AsyncWaitHandle.WaitOne(700)) { $cl.Close(); return $false }
    $cl.EndConnect($ar); $cl.Close(); return $true
  } catch { return $false }
}

# 不只看“能连上、有网页”，必须确认是“我们自己的站点”在跑
#   /api/config 要返回本项目字段，首页要含本项目独有的 id="grid"
function Test-Healthy([int]$p) {
  try {
    $cfg = ((Invoke-WebRequest -Uri ("http://127.0.0.1:" + $p + "/api/config") -UseBasicParsing -TimeoutSec 3).Content) | ConvertFrom-Json
    if (-not $cfg.ok) { return $false }
    if ([int]$cfg.port -ne $p) { return $false }
    $r = Invoke-WebRequest -Uri ("http://127.0.0.1:" + $p + "/") -UseBasicParsing -TimeoutSec 3
    if ($r.StatusCode -ne 200) { return $false }
    return ($r.Content -match 'id="grid"')
  } catch { return $false }
}

function Get-OwnerPid([int]$p) {
  try {
    $x = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction Stop | Select-Object -First 1
    return [int]$x.OwningProcess
  } catch { }
  try {
    $line = (netstat -ano -p tcp | Select-String (":" + $p) | Select-String 'LISTENING' | Select-Object -First 1).Line
    if ($line) { return [int](($line -split ' ')[-1]) }
  } catch { }
  return 0
}

# 是不是我们这个项目自己的 server.py 进程
function Test-Ours($procId) {
  if (-not $procId -or $procId -le 0) { return $false }
  $cmd = (Get-CimInstance Win32_Process -Filter ("ProcessId=" + $procId)).CommandLine
  if (-not $cmd) { return $false }
  return ($cmd -match 'server\.py' -and $cmd -match 'vong')
}

function Get-WifiName {
  $name = ''
  try {
    $o = (netsh wlan show interfaces) -join "`n"
    $m = [regex]::Match($o, '(?m)^\s*SSID\s*:\s*(.+)$')
    if ($m.Success) { $name = $m.Groups[1].Value.Trim() }
  } catch { }
  return $name
}

function Show-Addr {
  try {
    $cfg = (Invoke-WebRequest -Uri ("http://127.0.0.1:" + $port + "/api/config") -UseBasicParsing -TimeoutSec 3).Content | ConvertFrom-Json
    Say ("  本机打开 : " + $cfg.local) 'Cyan'
    foreach ($ip in $cfg.lan) { Say ("  手机/平板 : " + $ip) 'Cyan' }
    if (-not $cfg.lan -or $cfg.lan.Count -eq 0) {
      Say "  没找到局域网地址：这台电脑可能没连 Wi-Fi/网线，平板连不上。" 'Red'
    }
    $wifi = Get-WifiName
    if ($wifi) { Say ("  电脑连的 Wi-Fi : " + $wifi + "（平板要连同一个）") 'DarkGray' }
    Say ("  视频目录 : " + $cfg.root) 'DarkGray'
  } catch {
    Say ("  本机打开 : http://127.0.0.1:" + $port) 'Cyan'
  }
}

Say "" 'White'
Say "==========================================" 'DarkGray'

# ---------- 1. 端口已经有东西 ----------
if (Test-Port $port) {
  if (Test-Healthy $port) {
    Say ("视频站已经在运行（端口 " + $port + "），直接打开浏览器。") 'Green'
    Show-Addr
    Say "  平板/手机连不上？用电脑这一页右上角的二维码扫一下，地址就是上面这个。" 'DarkGray'
    if (-not $NoOpen) { Start-Process ("http://127.0.0.1:" + $port + "/") }
    Say "==========================================" 'DarkGray'
    if (-not $Quiet) { Start-Sleep -Milliseconds 1500 }
    exit 0
  }
  # 接口在但首页打不开 = 以前残留的坏实例，清掉重启
  $owner = Get-OwnerPid $port
  if (Test-Ours $owner) {
    Say ("发现一个打不开的旧实例（PID " + $owner + "），正在清理…") 'Yellow'
    Stop-Process -Id $owner -Force
    for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 250; if (-not (Test-Port $port)) { break } }
  } else {
    Say ("端口 " + $port + " 被别的程序占着（PID " + $owner + "），不能用。") 'Red'
    Say "先关掉那个程序，再双击启动。" 'Red'
    Say "==========================================" 'DarkGray'
    if (-not $Quiet) { Start-Sleep -Seconds 2 }
    exit 1
  }
}

# ---------- 2. 清掉多余的僵尸进程（同一个项目的 server.py）----------
$me = $PID
$dups = @(Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
  Where-Object { $_.CommandLine -match 'server\.py' -and $_.CommandLine -match 'vong' })
foreach ($d in $dups) {
  if ($d.ProcessId -ne $me) {
    Say ("清理多余进程 PID " + $d.ProcessId) 'DarkGray'
    Stop-Process -Id $d.ProcessId -Force
  }
}
if ($dups.Count -gt 0) { Start-Sleep -Milliseconds 600 }

# ---------- 3. 找 python ----------
# 优先用“真正装在系统里的 Python”，不用各种被别的程序临时塞进 PATH 的 python
# （那种 python 可能读不到本机磁盘，会变成“接口活着但首页 404”的僵尸）
$pyExe = $null
$pyArgs = @()
$sysPython = @(
  "$env:LOCALAPPDATA\Programs\Python\Python314\python.exe",
  "$env:LOCALAPPDATA\Programs\Python\Python313\python.exe",
  "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe",
  "$env:LOCALAPPDATA\Programs\Python\Python311\python.exe",
  "$env:LOCALAPPDATA\Programs\Python\Python310\python.exe",
  "C:\Python314\python.exe", "C:\Python313\python.exe", "C:\Python312\python.exe", "C:\Python311\python.exe",
  "$env:ProgramFiles\Python314\python.exe",
  "$env:ProgramFiles\Python313\python.exe",
  "$env:ProgramFiles\Python312\python.exe",
  "${env:ProgramFiles(x86)}\Python313\python.exe"
)
foreach ($p in $sysPython) { if (Test-Path $p) { $pyExe = $p; break } }
if (-not $pyExe) {
  $cmdPy = (Get-Command python.exe -ErrorAction SilentlyContinue).Source
  if (-not $cmdPy) { $cmdPy = (Get-Command python -ErrorAction SilentlyContinue).Source }
  if ($cmdPy -and $cmdPy -notmatch 'sandbox_runtime|Temp\\|\\Temp|WindowsApps') { $pyExe = $cmdPy }
}
if (-not $pyExe) {
  # 最后试 py 启动器
  $pyL = (Get-Command py.exe -ErrorAction SilentlyContinue).Source
  if (-not $pyL) { $pyL = (Get-Command py -ErrorAction SilentlyContinue).Source }
  if ($pyL -and $pyL -notmatch 'sandbox_runtime') { $pyExe = $pyL; $pyArgs = @('-3') }
}
if (-not $pyExe) {
  Say "没有找到 Python 3，装一个再启动：https://www.python.org/downloads/" 'Red'
  Say "安装时记得勾选 Add python.exe to PATH。" 'Red'
  Say "==========================================" 'DarkGray'
  if (-not $Quiet) { Start-Sleep -Seconds 2 }
  exit 1
}

# ---------- 4. 先查脚本本身有没有写坏（语法错误立刻报出来）----------
& $pyExe ($pyArgs + @('-B', '-m', 'py_compile', $Server)) 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) {
  Say "server.py 本身有语法错误，先修好它再启动：" 'Red'
  Say "（想知道错在哪：在这个目录下运行 python -m py_compile .vong\server.py）" 'DarkGray'
  Say "==========================================" 'DarkGray'
  if (-not $Quiet) { Start-Sleep -Seconds 2 }
  exit 1
}

# ---------- 5. 启动（后台隐藏，关掉黑窗口也不影响）----------
Say "正在启动…" 'Yellow'
Say ("  使用 " + $pyExe) 'DarkGray'
# 输出交给 server.py 自己的 --log-file，本窗口不接管子进程的管道句柄，
# 这样启动完窗口立刻就能退出，服务也不会跟着窗口一起没
$argParts = $pyArgs + @('"' + $Server + '"', '--no-browser', '--log-file', ('"' + $BootLog + '"'))
$cmdLine  = '"' + $pyExe + '" ' + ($argParts -join ' ')

$started = $false
try {
  # 交给系统去拉起来：完全脱离这个窗口，关掉窗口 / 关掉脚本都不会带走服务
  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create `
        -Arguments @{ CommandLine = $cmdLine; CurrentDirectory = $ProjRoot }
  if ($r.ReturnValue -eq 0) { $started = $true }
} catch { }
if (-not $started) {
  Start-Process -FilePath $pyExe -ArgumentList $argParts -WorkingDirectory $ProjRoot -WindowStyle Hidden
}

$ok = $false
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 300
  if (Test-Port $port) { if (Test-Healthy $port) { $ok = $true; break } }
}

if ($ok) {
  Say "启动成功" 'Green'
  Show-Addr
  Say "  平板/手机连不上？用电脑这一页右上角的二维码扫一下，地址就是上面这个。" 'DarkGray'
  if (-not $NoOpen) { Start-Process ("http://127.0.0.1:" + $port + "/") }
  Say "（这个黑窗口可以直接关掉，服务在后台运行）" 'DarkGray'
  Say "==========================================" 'DarkGray'
  if (-not $Quiet) { Start-Sleep -Milliseconds 1500 }
  exit 0
}

Say "启动失败，下面是服务端日志的最后几行：" 'Red'
Say "------------------------------------------" 'DarkGray'
if (Test-Path $BootLog) { Get-Content $BootLog -Tail 20 -Encoding UTF8 | ForEach-Object { Say $_ 'Gray' } }
if (Test-Path $ServerLog) { Get-Content $ServerLog -Tail 10 | ForEach-Object { Say $_ 'Gray' } }
Say "------------------------------------------" 'DarkGray'
Say "==========================================" 'DarkGray'
exit 1
