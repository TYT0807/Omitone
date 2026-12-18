# 列出当前正在运行的浏览器进程各自的 --user-data-dir（一行一个，去重）。
# ⚠️ 读不到进程列表 = 这一族清理必须整轮停（见 tools/clean-e2e-profiles.js 的第一道闸），
#    因为「不知道哪台在跑」和「没有在跑」是两件事，后者才允许删。
#
# -Full：不去重、逐进程输出 `pid<TAB>dir<TAB>port`（port 读不出就是空串）。
#   给 tools/field-browser.js 诊断「端口没人答」那一格用：同一份名单只在这里切一次，
#   启动器那边不再另写第二个 --user-data-dir 正则（两份口径必然各自漂移）。
#
# -SelfTest：纯字符串逐格对照，**不查进程、不碰盘**，排在任何 Get-CimInstance 之前，
#   所以 `npm run check` 每轮都能安全跑它（会碰进程的自证迟早把现场那台端掉）。
param([switch]$Full, [switch]$SelfTest)
$ErrorActionPreference = 'Stop'

# 从一枚命令行里取 --user-data-dir 的路径 —— 名单的唯一真源，主循环与自证共用这一支。
# ⚠️ 这一族现场量到过**两张脸**，都截在第一个空格上：
#    ① 旧正则 `--user-data-dir="?([^"\s]+)"?` 的字符类排除空格；
#    ② 改成「只认值带引号」之后仍不够 —— Chromium 对**含空格的参数**写的是
#      **整枚开关一起包进引号**：`"--user-data-dir=C:\Users\...\Microsoft\Edge\User Data"`
#      （12-07 从现场进程名单逐字摘回，见 tools/clear-e2e-ports.js 里同一格的对照）。
#      那种形里 `=` 前面就有引号，值开头没有，于是 ② 那一支照样掉进「裸路径认到空白」。
#    所以按**位置**切而不是按正则切：先看开关左边那枚字符是不是引号（整枚包引号），
#    再看值开头是不是引号（只值带引号），最后才是裸路径认到空白/引号。
#    为什么这一格不比「少列一行」轻：§7.9b 把「归属只从命令行判，永远不从端口判」写成生死线，
#    而这份名单就是命令行→身份的唯一真源。截断后带空格目录的 profile 认不回身份，
#    「这台在跑」被读成「一枚没人用的路径在跑」，§7.8 闸 1 于是可能把带登录态的那台当没在跑而删掉。
function Get-UserDirFromCmd([string]$cmd) {
  if ([string]::IsNullOrEmpty($cmd)) { return '' }
  $DQ = [char]34   # 双引号，用码位写：源文件里少一处引号嵌套少一处坑
  $SQ = [char]39   # 单引号
  $needle = '--user-data-dir='
  # ⚠️ 大小写不敏感：Windows 的命令行开关不分大小写，站点/人都可能写成 `--USER-DATA-DIR=`。
  #    认不出 = 这台「没在跑」= §7.8 闸 1 可能把带登录态的那台删掉，所以宁可放宽认取。
  #    tools/clear-e2e-ports.js 那一支原本就是 /i —— 两侧口径必须一致（同一件事只留一种写法）。
  $ix = $cmd.IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase)
  if ($ix -lt 0) { return '' }
  $valAt = $ix + $needle.Length
  # 找从 from 起的第一枚 q —— 只按字符比，不走任何字符串比较（区域设置不参与）
  function Find-Char([string]$s, [char]$q, [int]$from) {
    for ($i = $from; $i -lt $s.Length; $i++) { if ($s[$i] -eq $q) { return $i } }
    return -1
  }
  # ① 整枚开关带引号（现场真形状）：闭合引号之前整段都是值，允许含空格
  $prev = ''
  if ($ix -gt 0) { $prev = $cmd[$ix - 1] }
  if ($prev -eq $DQ -or $prev -eq $SQ) {
    $end = Find-Char $cmd $prev $valAt
    # 引号没闭合 → 认不出就交空串，绝不猜一段出来（同一族规矩见 §2 #18）
    if ($end -lt 0) { return '' }
    return $cmd.Substring($valAt, $end - $valAt)
  }
  # ② 只值带引号
  $head = ''
  if ($valAt -lt $cmd.Length) { $head = $cmd[$valAt] }
  if ($head -eq $DQ -or $head -eq $SQ) {
    $end2 = Find-Char $cmd $head ($valAt + 1)
    if ($end2 -lt 0) { return '' }
    return $cmd.Substring($valAt + 1, $end2 - $valAt - 1)
  }
  # ③ 裸路径 → 认到下一个空白或引号前（引号也算边界：否则下一枚带引号的旗标会被吞进来）
  $stop = $cmd.Length
  for ($i = $valAt; $i -lt $cmd.Length; $i++) {
    $ch = $cmd[$i]
    if ($ch -eq ' ' -or $ch -eq "`t" -or $ch -eq $DQ -or $ch -eq $SQ) { $stop = $i; break }
  }
  return $cmd.Substring($valAt, $stop - $valAt)
}

if ($SelfTest) {
  # 中文逐格名要能被 node 按 UTF-8 读回来，否则 936 代码页下「自检」那句永远匹配不上（假红）。
  try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
  # ② 那一格按**现场逐字摘回的命令行**的形状造（真串在 .workbuddy/probe126raw-1fd1c8df.log 的 RAW 行）：
  #    整枚开关包引号、值里带空格、后面还跟着另一枚带引号旗标。本机账户名与真实目录**不进公开仓库**
  #    （tools/check.js 第 21 项「带用户名的用户目录路径」就是拦这一族），所以目录换成合成值 ——
  #    被验的是**取径**，不是那枚用户名，形状齐了就够。
  $REAL = '"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --type=crashpad-handler "--user-data-dir=C:\Edge Runtime\User Data" /prefetch:4 --monitor-self-annotation=ptype=crashpad-handler --user-stream-region=444,65568 "--database=C:\Edge Runtime\User Data\Crashpad" --annotation=IsOfficialBuild=1 --annotation=channel= --annotation=chromium-version=158.0.8127.108 "--annotation=exe=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --annotation=plat=Win64 --annotation=prod=Edge --annotation=ver=158.0.4370.61 --initial-client-data=0x294,0x298,0x29c,0x290,0x2a4,0x7ffbb3624670,0x7ffbb3624680,0x7ffbb3624690'
  $cases = @(
    @('不带引号的裸路径', 'msedge.exe --user-data-dir=D:\Omite\.workbuddy\real-edge-profile --no-first-run', 'D:\Omite\.workbuddy\real-edge-profile'),
    @('现场形状：整枚开关带引号且路径含空格（旧两支都在这里截断）', $REAL, 'C:\Edge Runtime\User Data'),
    @('整枚引号形后面紧跟下一枚带引号的旗标（闭合处必须停）', 'msedge.exe "--user-data-dir=D:\Temp With Space\omitone-e2e-A1\profile" "--database=D:\Temp With Space\Crashpad" /prefetch:4', 'D:\Temp With Space\omitone-e2e-A1\profile'),
    @('只值带引号且路径带空格', 'msedge.exe --user-data-dir="C:\Edge Runtime\User Data"', 'C:\Edge Runtime\User Data'),
    @('只值带空格路径后面还跟着别的旗标', 'msedge.exe --user-data-dir="D:\Edge Profile\Store\User Data" --remote-debugging-port=9334', 'D:\Edge Profile\Store\User Data'),

    @('现场那台启动器写法：值带引号且不含空格', 'msedge.exe --user-data-dir="D:\Omite\.workbuddy\real-edge-profile" --remote-debugging-port=9334', 'D:\Omite\.workbuddy\real-edge-profile'),
    @('单引号包住带空格路径', "msedge.exe --user-data-dir='D:\a b\omitone-e2e-1' --x=1", 'D:\a b\omitone-e2e-1'),
    @('整枚引号形闭合在行尾', 'msedge.exe --no-first-run "--user-data-dir=D:\Temp\My Profile"', 'D:\Temp\My Profile'),
    @('值为空串（不当列进名单，与 JS 侧 filter(Boolean) 对齐）', 'msedge.exe --user-data-dir="" --x=1', ''),
    @('整枚引号形但值为空串', 'msedge.exe "--user-data-dir=" /prefetch:4', ''),
    @('引号没闭合 → 认不出交空串，不许猜一段', 'msedge.exe "--user-data-dir=D:\a b\c --x=1', ''),
    @('压根没有这枚旗标', 'msedge.exe --no-first-run --disable-sync', ''),
    @('命令行整个为空', '', ''),
    @('带空格却没引号（Windows 传不出这种，只认到空格前 —— 边界格，不是承诺）', 'msedge.exe --user-data-dir=C:\a b\c', 'C:\a'),
    @('同一行两枚取前面那枚（与 tools/clear-e2e-ports.js 同口径）', 'msedge.exe --user-data-dir="D:\first one" --user-data-dir="D:\second"', 'D:\first one'),
    @('开关写成大写也认（Windows 命令行不分大小写，漏认＝把在跑的那台读成没在跑）', 'msedge.exe "--USER-DATA-DIR=D:\a b\c" /prefetch:4', 'D:\a b\c')
  )
  if ($cases.Count -lt 16) {
    Write-Output 'PS1-SELFTEST pass=0 total=0 err=case-table-shrunk'
    Write-Output "对照表只剩 $($cases.Count) 格 —— 删掉的那格不会自己喊，整轮按失败处理"
    exit 1
  }
  $pass = 0
  $names = @()
  foreach ($c in $cases) {
    $got = Get-UserDirFromCmd $c[1]
    if ($got -ceq $c[2]) {
      $pass += 1
    } else {
      $names += "  [FAIL] $($c[0]) —— 取回「$got」，应为「$($c[2])」"
    }
  }
  Write-Output "PS1-SELFTEST pass=$pass total=$($cases.Count)"
  foreach ($n in $names) { Write-Output $n }
  Write-Output "自检：$pass / $($cases.Count) 格通过（档案名单取径，纯字符串不碰进程）"
  if ($pass -ne $cases.Count) { exit 1 }
  exit 0
}

try {
  $procs = Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" -ErrorAction Stop
} catch {
  exit 2
}
$dirs = @()
foreach ($p in $procs) {
  $cmd = $p.CommandLine
  if (-not $cmd) { continue }
  $dir = Get-UserDirFromCmd $cmd
  if ($dir) { $dirs += $dir }
  if ($Full) {
    $port = ''
    if ($cmd -match '--remote-debugging-port=(\d+)') { $port = $matches[1] }
    [string]$p.ProcessId + [char]9 + $dir + [char]9 + $port
  }
}
if (-not $Full) {
  $dirs | Sort-Object -Unique
}
