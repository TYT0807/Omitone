# Candidate-process list for tools/clear-e2e-ports.js (PID + image name + command line).
# ⚠️ Exit code 2 = the process list could not be read. "Unknown" is NOT "nothing is running":
#    the caller must refuse to kill anything in that case (AGENTS §7.8, same gate as
#    tools/list-edge-user-data-dirs.ps1).
# Output is JSON (not table text) because command lines carry quotes, pipes and CJK paths,
# which any line-oriented format would mangle. Kept ASCII-only in its own source: the
# batch-105 lesson was that a kill-script with CJK comments can silently match nothing.
$ErrorActionPreference = 'Stop'
try {
  $procs = Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='msedge.exe' OR Name='chrome.exe'" -ErrorAction Stop
} catch {
  exit 2
}
$rows = @()
foreach ($p in $procs) {
  $rows += [pscustomobject]@{ pid = [int]$p.ProcessId; ppid = [int]$p.ParentProcessId; name = [string]$p.Name; created = [string]$p.CreationDate; cmd = [string]$p.CommandLine }
}
ConvertTo-Json -Depth 3 -Compress -InputObject @($rows)
