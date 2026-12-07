# 列出当前正在运行的浏览器进程各自的 --user-data-dir（一行一个，去重）。
# ⚠️ 读不到进程列表 = 这一族清理必须整轮停（见 tools/clean-e2e-profiles.js 的第一道闸），
#    因为「不知道哪台在跑」和「没有在跑」是两件事，后者才允许删。
#
# -Full：不去重、逐进程输出 `pid<TAB>dir<TAB>port`（port 读不出就是空串）。
#   给 tools/field-browser.js 诊断「端口没人答」那一格用：同一份名单只在这里切一次，
#   启动器那边不再另写第二个 --user-data-dir 正则（两份口径必然各自漂移）。
param([switch]$Full)
$ErrorActionPreference = 'Stop'
try {
  $procs = Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" -ErrorAction Stop
} catch {
  exit 2
}
$dirs = @()
foreach ($p in $procs) {
  $cmd = $p.CommandLine
  if (-not $cmd) { continue }
  $dir = ''
  if ($cmd -match '--user-data-dir="?([^"\s]+)"?') {
    $dir = $matches[1]
    $dirs += $dir
  }
  if ($Full) {
    $port = ''
    if ($cmd -match '--remote-debugging-port=(\d+)') { $port = $matches[1] }
    [string]$p.ProcessId + [char]9 + $dir + [char]9 + $port
  }
}
if (-not $Full) {
  $dirs | Sort-Object -Unique
}
