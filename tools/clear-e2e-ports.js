#!/usr/bin/env node
/* 开局把「上一轮 e2e 遗留的孤儿」占着的端口收回来（队列 #68，批次 273）。
 *
 * 现场实测（不是推的）：Bash 侧到点杀掉 `npm run e2e` 时，它派生的
 * `node tools/browser-e2e.js` **会变成孤儿继续跑**，于是接下来两轮开局即死 ——
 *   · `.workbuddy/e2e64-full5.log`（13 行 / EXIT=1）：「端口 9222 在等待 12 秒后仍被占用」；
 *   · `.workbuddy/e2e64-full6.log`（29 行 / EXIT=1）：`listen EADDRINUSE 127.0.0.1:8899`，
 *     netstat 指到 pid 25676，命令行正是 `node tools/browser-e2e.js`。
 * 旧 runner 只在开局 HTTP 探 CDP 那一枚端口（waitForPortFree），mock 端口 8899
 * **从来没有被探过** —— 所以那一发 EADDRINUSE 是直接砸在 server.listen 上的裸异常。
 *
 * 判据（AGENTS §7.8 那张表在这里一字不改地成立）：**不许按端口乱杀**。
 * 同一台机器上躺着两枚绝对不能碰的浏览器：现场那台（`.workbuddy/real-edge-profile`，
 * 带学习通登录态、正在刷一门课）与用户自己的 Edge。按「谁在听 9222」就杀 = 迟早杀错。
 * 所以身份只认**命令行**：node 认 `browser-e2e.js`，浏览器认 `--user-data-dir` 里
 * 有没有我们那一族目录段（前缀真源仍是 tools/clean-e2e-profiles.js 的 PREFIXES，一份）。
 *
 * 五格各占各的，谁都不许塌进谁（§2 #12）：
 *   ours（收掉） / not-ours（交回人，点名是谁） / unknown（命令行读不出 → 不杀） /
 *   self（自己那一枚，绝不自杀） / unreadable（netstat 或进程表读不出 → 整轮不杀）
 *
 * 用法：
 *   node tools/clear-e2e-ports.js                  # 干跑：只报"要收哪几枚"，一个进程都不动
 *   node tools/clear-e2e-ports.js --apply          # 真收（runner 开局用的就是这一发）
 *   node tools/clear-e2e-ports.js --apply --ports=9555,8755   # 并行跑时各占私有端口
 *   node tools/clear-e2e-ports.js --selftest       # 纯内存逐格对照，一个进程都不碰
 */
'use strict';

var path = require('path');
var fs = require('fs');
var cp = require('child_process');
var profiles = require('./clean-e2e-profiles.js');
// 现场那台的目录只有一个真源（tools/field-browser.js 的 PROFILE / PORT）—— 这里抄第二份路径，
// 漂移的方向是把带学习通登录态的那台读成"可以动"（AGENTS §7.8 表最贵的那一格）。
var fieldBrowser = require('./field-browser.js');

// ⚠️ 与 tools/browser-e2e.js:62-63 那两枚默认端口成对（第 33 项 e 格逐枚比字面值）。
//    runner 调用时会把自己解析出来的端口传进来，这份默认只给独立命令用。
var DEFAULT_CDP_PORT = 9222;
var DEFAULT_MOCK_PORT = 8899;

var NODE_NEEDLE = /browser-e2e\.js/;          // 现场那枚孤儿的真名（不是猜的：netstat → 命令行逐字对上）
var BROWSER_NAMES = { 'msedge.exe': 1, 'chrome.exe': 1 };
var NODE_NAMES = { 'node.exe': 1, 'node': 1 };
var LISTEN_POLL_MS = 8000;
var LISTEN_POLL_STEP = 400;
// ⚠️ 读数那一族每一发都要带 maxBuffer —— Node 的 spawnSync 默认只留 1 MiB（1,048,576 字节），
//    超了不是"截断"而是直接 ENOBUFS：stdout 交回空串、r.error 有值，整发读数作废。
//    本机的量（现场那台 CDP 9334 起来之前 / 之后各一次，12-09 12:57 是后者）：
//      netstat -ano            17,057 行 / 1,308,586 字节  →  46,506 行 / 3,580,676 字节
//      list-port-candidates.ps1     1 行 /     25,694 字节（整份 JSON 一行）
//    同一个口径能长 2.7 倍，所以按"表本身有多大"给余量、不留窄档。
//    这一族的现场症状不是崩，是**静默失明**：工具打印「端口归属读不出（netstat 起不来
//    （spawnSync netstat ENOBUFS））」并拒绝动手（安全），于是批次 273 那条端口自收在这台机器上
//    从来没交出过一次真实名单，而一条测试都不红 —— 见 CHANGELOG 批次 334。
var READ_BUF = 64 * 1024 * 1024;

function numEnv(v, fallback) {
  var n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function defaultPorts() {
  return [numEnv(process.env.OMITONE_CDP_PORT, DEFAULT_CDP_PORT),
    numEnv(process.env.OMITONE_E2E_PORT, DEFAULT_MOCK_PORT)];
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { /* 拿不到就走忙等 */ }
}

// —— 读数 1：谁在听这些端口（netstat，不要管理员权限，也不会因编码报错） ——
/**
 * 只认「TCP + LISTENING + 尾列 pid」这一族行；ESTABLISHED / TIME_WAIT 一律不算占用
 * （客户端连出去的那一发同样带着 :8899 字样，按子串数会把"有人在用"读成"有人在看"）。
 * IPv6 的 `[::1]:8899` 也要认 —— 地址取最后一个冒号之前的整段，不能 split(':')[0]。
 */
function parseListeners(text, ports) {
  var want = {};
  var out = {};
  for (var i = 0; i < ports.length; i++) { want[String(ports[i])] = 1; out[ports[i]] = []; }
  var lines = String(text || '').split(/\r?\n/);
  for (var j = 0; j < lines.length; j++) {
    var m = lines[j].match(/^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
    if (!m) continue;
    if (!want[m[2]]) continue;
    var port = Number(m[2]);
    var pid = Number(m[3]);
    if (out[port].indexOf(pid) === -1) out[port].push(pid);
  }
  return out;
}

function readListeners(ports) {
  var r = cp.spawnSync('netstat', ['-ano'], { encoding: 'utf8', timeout: 20000, windowsHide: true, maxBuffer: READ_BUF });
  if (r.error) return { ok: false, reason: 'netstat 起不来（' + r.error.message + '）', map: null };
  if (r.status !== 0) return { ok: false, reason: 'netstat 退出码 ' + r.status, map: null };
  return { ok: true, reason: '', map: parseListeners(r.stdout, ports) };
}

// —— 读数 2：这些 pid 各是谁（命令行才是身份，端口不是） ——
function readCandidates() {
  var ps1 = path.join(__dirname, 'list-port-candidates.ps1');
  var r = cp.spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], {
    encoding: 'utf8', timeout: 60000, windowsHide: true, maxBuffer: READ_BUF
  });
  if (r.error) return { ok: false, reason: 'PowerShell 起不来（' + r.error.message + '）', rows: [] };
  if (r.status === 2) return { ok: false, reason: '进程列表读不到（PowerShell 报错），「不知道谁在听」不等于「没人在听」', rows: [] };
  if (r.status !== 0) return { ok: false, reason: 'PowerShell 退出码 ' + r.status, rows: [] };
  var rows;
  try { rows = JSON.parse(String(r.stdout || '[]')); }
  catch (e) { return { ok: false, reason: '进程清单不是合法 JSON：' + e.message, rows: [] }; }
  if (!Array.isArray(rows)) return { ok: false, reason: '进程清单不是数组', rows: [] };
  return { ok: true, reason: '', rows: rows };
}

/**
 * --user-data-dir 后面那串路径。
 * ⚠️ 与 tools/list-edge-user-data-dirs.ps1 里 Get-UserDirFromCmd **逐字同口径**（两侧各写一份必然漂移，
 *    而这两份合起来就是「归属只从命令行判」那条生死线的唯一真源）。按**位置**切，不按正则切：
 *    ① 开关**左边**那枚字符是引号 → Chromium 对含空格的参数写的是**整枚开关一起包引号**
 *      （`"--user-data-dir=C:\Edge Runtime\User Data"`，形状 12-07 从现场进程名单逐字摘回、目录换成合成值），闭合引号前整段都是值；
 *    ② 值开头是引号 → 只值带引号；
 *    ③ 都不是 → 裸路径认到下一个空白或引号。
 *    旧口径只有 ②③，于是 ① 在第一个空格处截断：带空格的 profile 目录认不回身份 ——
 *    这一族错法在清理侧是**危险方向**（§7.8 闸 1 把「这台在跑」读成「没在跑」→ 删带登录态的那台），
 *    在自收侧是安全方向但留死端口（认不出 ours → 拒杀）。引号没闭合一律交空串，不猜（§2 #18 同族）。
 */
function userDataDirFromCmd(cmd) {
  var s = String(cmd || '');
  var needle = '--user-data-dir=';
  // Windows 命令行不分大小写，漏认＝把在跑的那台读成没在跑 —— 与 ps1 一样走不分大小写
  var ix = s.toLowerCase().indexOf(needle);
  if (ix < 0) return '';
  var valAt = ix + needle.length;
  var prev = ix > 0 ? s.charAt(ix - 1) : '';
  if (prev === '"' || prev === "'") {
    var end = s.indexOf(prev, valAt);
    return end < 0 ? '' : s.slice(valAt, end);
  }
  var head = valAt < s.length ? s.charAt(valAt) : '';
  if (head === '"' || head === "'") {
    var end2 = s.indexOf(head, valAt + 1);
    return end2 < 0 ? '' : s.slice(valAt + 1, end2);
  }
  var rest = s.slice(valAt);
  var stop = rest.search(/["'\s]/);
  return stop < 0 ? rest : rest.slice(0, stop);
}

/**
 * 这一枚进程是不是「我们自己的测试台」。
 * ⚠️ 只往「确认是我们的」这一格收，认不出的一律不算 ours（§2 #12）：
 *    命令行空着（别的用户的进程、或被权限挡掉）是 unknown，不是 not-ours，更不是 ours。
 */
function classifyOwner(info, selfPid) {
  var name = String((info && info.name) || '').toLowerCase();
  var cmd = String((info && info.cmd) || '').trim();
  if (selfPid && Number(info && info.pid) === Number(selfPid)) return 'self';
  if (!cmd) return 'unknown';
  if (NODE_NAMES[name] && NODE_NEEDLE.test(cmd)) return 'ours-node';
  if (BROWSER_NAMES[name] && profiles.isOursPath(userDataDirFromCmd(cmd))) return 'ours-browser';
  if (NODE_NAMES[name] || BROWSER_NAMES[name]) return 'not-ours';
  return 'unknown';
}

/** 我们的浏览器被别的名字写着（chrome.exe 起 e2e）也一样认，靠的是目录段而不是进程名 */
function byPid(rows) {
  var map = {};
  for (var i = 0; i < rows.length; i++) map[Number(rows[i].pid)] = rows[i];
  return map;
}

/**
 * 纯函数：把「谁在听」+「谁是谁」折成一份收口计划。
 * 拆出来是为了 --selftest 能在**不碰任何进程**的前提下把五格逐格钉住。
 *
 * 联带父进程那一手是必要的：msedge 常常是某枚孤儿 `node browser-e2e.js` 的孩子 ——
 * 只杀浏览器，那位还会在下一步重新占上端口（现场就是这么复现第二次的）。
 */
function planReap(listeners, rows, selfPid) {
  var plan = { toKill: [], refused: [], owners: [], blocked: '', readings: {} };
  if (!listeners || !listeners.ok) {
    plan.blocked = '端口归属读不出：' + ((listeners && listeners.reason) || '没有读数');
    return plan;
  }
  var index = byPid(rows || []);
  var ports = Object.keys(listeners.map).map(Number);
  for (var p = 0; p < ports.length; p++) {
    var port = ports[p];
    var pids = listeners.map[port] || [];
    plan.readings[port] = { pids: pids.slice(), kinds: [] };
    for (var i = 0; i < pids.length; i++) {
      var info = index[pids[i]];
      var kind = classifyOwner(info, selfPid);
      var cmd = String((info && info.cmd) || '');
      var owner = {
        port: port, pid: pids[i], name: String((info && info.name) || '(读不出)'),
        kind: kind, dir: userDataDirFromCmd(cmd), created: String((info && info.created) || ''),
        cmdHead: cmd.replace(/\s+/g, ' ').slice(0, 140)
      };
      plan.owners.push(owner);
      plan.readings[port].kinds.push(kind);
      if (kind === 'ours-node' || kind === 'ours-browser') plan.toKill.push(owner);
      else plan.refused.push(owner);
    }
  }
  // 祖先联带（最多 4 跳，带 visited，防止循环的父链把计划撑爆）
  var picked = {};
  for (var k = 0; k < plan.toKill.length; k++) picked[plan.toKill[k].pid] = 1;
  var queue = plan.toKill.slice();
  var hops = 0;
  while (queue.length && hops < 4) {
    var next = [];
    for (var q = 0; q < queue.length; q++) {
      var info = index[queue[q].pid];
      var parent = info ? Number(info.ppid) : 0;
      if (!parent || picked[parent] || parent === Number(selfPid)) continue;
      var pinfo = index[parent];
      if (!pinfo) continue;
      var pk = classifyOwner(pinfo, selfPid);
      if (pk !== 'ours-node' && pk !== 'ours-browser') continue;   // 只联带我们那一族
      picked[parent] = 1;
      var added = {
        port: queue[q].port, pid: parent, name: String(pinfo.name || ''), kind: pk,
        dir: userDataDirFromCmd(String(pinfo.cmd || '')), created: String(pinfo.created || ''),
        via: queue[q].pid, cmdHead: String(pinfo.cmd || '').replace(/\s+/g, ' ').slice(0, 140)
      };
      plan.toKill.push(added);
      next.push(added);
    }
    queue = next;
    hops++;
  }
  return plan;
}

// —— 动手：结束整棵进程树（与 runner 收尾用的 killTree 同一把尺） ——
function killTree(pid) {
  var r = cp.spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
    encoding: 'utf8', timeout: 20000, windowsHide: true
  });
  if (r.error) return { ok: false, detail: r.error.message };
  return { ok: r.status === 0, detail: 'exit=' + r.status + ' ' + String(r.stdout || r.stderr || '').replace(/\s+/g, ' ').slice(0, 90) };
}

function waitPortsFree(ports, timeoutMs) {
  var started = Date.now();
  for (;;) {
    var rd = readListeners(ports);
    if (!rd.ok) return { ok: false, map: null, reason: rd.reason };
    var busy = [];
    for (var i = 0; i < ports.length; i++) if ((rd.map[ports[i]] || []).length) busy.push(ports[i]);
    if (!busy.length) return { ok: true, map: rd.map, reason: '' };
    if (Date.now() - started > timeoutMs) return { ok: false, map: rd.map, reason: '还占着 ' + busy.join(' / ') };
    sleepSync(LISTEN_POLL_STEP);
  }
}

function sweepProfiles(log) {
  var r = cp.spawnSync(process.execPath, [path.join(__dirname, 'clean-e2e-profiles.js'), '--apply', '--quiet'], {
    encoding: 'utf8', timeout: 90000, windowsHide: true
  });
  if (r.error) { log('  临时 profile 没顺手清（' + r.error.message + '）—— 手工可跑 npm run clean:profiles'); return; }
  var out = String(r.stdout || '').trim().split(/\r?\n/).pop();
  log('  ' + (out || '临时 profile 清理没交出读数（退出码 ' + r.status + '），手工可跑 npm run clean:profiles'));
}

/**
 * runner 的开局入口：不抛 —— 收不掉只变成一句话，让 runner 自己决定要不要继续。
 * @param {{ports:number[], apply?:boolean, log?:function, selfPid?:number, sweep?:boolean}} opts
 */
function clearE2ePorts(opts) {
  var ports = (opts && opts.ports && opts.ports.length) ? opts.ports.map(Number) : defaultPorts();
  var apply = !!(opts && opts.apply);
  var log = (opts && opts.log) || function () {};
  var selfPid = (opts && opts.selfPid) || process.pid;

  var listeners = readListeners(ports);
  var candidates = listeners.ok ? readCandidates() : { ok: false, reason: '端口归属都没读到，没问进程表', rows: [] };
  var plan = planReap(listeners, candidates.rows, selfPid);
  if (listeners.ok && !candidates.ok && !plan.blocked) {
    plan.blocked = '进程表读不出，谁在听都认不出来：' + candidates.reason + ' —— 本轮一枚都不杀';
    plan.toKill = [];
    for (var z = 0; z < plan.owners.length; z++) plan.owners[z].kind = 'unknown';
  }

  var report = { ports: ports, apply: apply, plan: plan, killed: [], failed: [], freeAfter: null, blocked: plan.blocked };

  // —— 开局读数：每枚端口单独一行，三态 free / 被占（点名）/ 读不出 ——
  for (var i = 0; i < ports.length; i++) {
    var port = ports[i];
    if (!listeners.ok) { log('  端口 ' + port + ' = 读不出（' + listeners.reason + '）'); continue; }
    var rd = plan.readings[port];
    if (!rd || !rd.pids.length) { log('  端口 ' + port + ' = free'); continue; }
    var who = [];
    for (var w = 0; w < rd.pids.length; w++) {
      var o = null;
      for (var q = 0; q < plan.owners.length; q++) if (plan.owners[q].pid === rd.pids[w]) o = plan.owners[q];
      who.push(rd.pids[w] + ':' + (o ? o.kind : '未列'));
    }
    log('  端口 ' + port + ' = 被占（' + who.join(', ') + '）');
  }
  if (plan.blocked) log('  ⚠️ ' + plan.blocked + ' —— 收不掉，交回人');

  if (!plan.toKill.length) {
    var busy = 0;
    for (var b = 0; b < ports.length; b++) if ((plan.readings[ports[b]] || { pids: [] }).pids.length) busy++;
    if (!plan.blocked && busy) log('  占着端口的不是我们这一族（上面已点名）—— 不许按端口乱杀，交回人');
    report.freeAfter = listeners.ok ? waitPortsFree(ports, 0) : { ok: null, reason: '开局就没读到端口归属' };
    return report;
  }

  for (var k = 0; k < plan.toKill.length; k++) {
    var t = plan.toKill[k];
    if (!apply) {
      log('  干跑（一枚都没动）：本应收掉 pid ' + t.pid + '（' + t.kind +
        (t.created ? '，起于 ' + t.created : '') + '）' + t.cmdHead);
      continue;
    }
    var res = killTree(t.pid);
    log((res.ok ? '  已收掉 pid ' : '  收不掉 pid ') + t.pid + '（' + t.kind + '）' + (res.ok ? '' : ' —— ' + res.detail));
    if (res.ok) report.killed.push(t.pid); else report.failed.push({ pid: t.pid, detail: res.detail });
  }
  if (!apply) {
    report.freeAfter = { ok: null, reason: '干跑没杀任何东西，所以没有"收完之后"的 free 读数' };
    log('  干跑到此为止：上面两行就是当前读数，要真收请加 --apply');
    return report;
  }

  // —— 自证：杀完必须把**每一枚**端口的读数复打一次，只印"清完了"等于没说 ——
  report.freeAfter = waitPortsFree(ports, LISTEN_POLL_MS);
  printReadings(log, ports, report.freeAfter);
  if (report.killed.length && opts.sweep !== false) sweepProfiles(log);
  if (report.freeAfter && report.freeAfter.ok === false) {
    log('  ⚠️ 端口仍被占（' + report.freeAfter.reason + '）—— 不是我们这一族，或那一枚杀不动。交回人：先看上面点名的 pid；' +
      '两趟 runner 真要并行就各占一枚私有端口（OMITONE_CDP_PORT / OMITONE_E2E_PORT），那是批次 105 定下的更便宜的纪律。');
  }
  return report;
}

/** 复打读数：三态都要说得出，ok 为假时逐枚点名还占着的 pid */
function printReadings(log, ports, free) {
  for (var i = 0; i < ports.length; i++) {
    var port = ports[i];
    if (!free || free.ok === null || free.ok === undefined) { log('  端口 ' + port + ' = 读不出（复核这一发没成）'); continue; }
    if (free.ok) { log('  端口 ' + port + ' = free'); continue; }
    var pids = (free.map && free.map[port]) || [];
    log('  端口 ' + port + ' = ' + (pids.length ? '仍被占（pid ' + pids.join(',') + '）' : 'free'));
  }
}

// —— 命名 profile 的只读点名（批次 334 / 队列 #68 剩下的那半件）——
// 12-09 判断栏裁的是「**只加只读识别 + dry 名单**」：`.workbuddy/` 里那三台命名 profile
// 同样会留下占端口的孤儿，而 §7.8 那张表写死「现场那台跑着的时候整个不许动」——
// 所以这一支**一个进程都不碰**：没有 killTree、没有 taskkill、没有 waitPortsFree、没有 sweepProfiles。
// 处置仍然走那张表（人或 --apply 那一族只对临时 profile 动手）。

/** netstat 全文 → { pid: [端口...] }，不设端口白名单（点名要的是"这台占了几枚口"）。 */
function parseAllListeners(text) {
  var out = {};
  var lines = String(text || '').split(/\r?\n/);
  for (var j = 0; j < lines.length; j++) {
    var m = lines[j].match(/^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
    if (!m) continue;
    var port = Number(m[2]);
    var pid = Number(m[3]);
    if (!Number.isFinite(port) || !Number.isFinite(pid)) continue;
    var bucket = out[pid] || (out[pid] = []);
    if (bucket.indexOf(port) < 0) bucket.push(port);
  }
  var keys = Object.keys(out);
  for (var q = 0; q < keys.length; q++) out[keys[q]].sort(function (a, b) { return a - b; });
  return out;
}

/**
 * 目录当键比：折成绝对路径之后，归一只用 tools/field-browser.js 的 normDir 那一把尺。
 * 不在这儿写第二份「分隔符 / 大小写 / 尾斜杠」的口径 —— 两份必然漂移，
 * 而漂移的方向是把带学习通登录态的那台读成"别家的"，那一格代价是人工重登（AGENTS §7.8）。
 */
function normDirKey(p) {
  return fieldBrowser.normDir(path.resolve(String(p || '').trim()));
}

/**
 * 命名 profile 这一族的归属，七格各占一格（§2 #12，谁都不许塌进谁）：
 *   self        自己这一枚（绝不自列）
 *   no-cmd      命令行读不出 —— 不等于没在跑，更不等于可以动
 *   no-dir      命令行读得出却没写 --user-data-dir（用户双击开的 Edge 常是这个形状）
 *   field-live  目录逐字等于现场那台 → **永远不许动**（带学习通登录态）
 *   named-idle  目录躺在我们仓库的 .workbuddy 下、但不是现场那一台 → 这一族才是"点名对象"
 *   temp-e2e    目录属于临时 profile 那一族 → 归 --apply 那一路管，这里只登记不动手
 *   not-ours    别人的浏览器（用户自己的 Edge / 别的仓库），一律不列进名单
 */
function classifyNamed(info, selfPid, ref) {
  var name = String((info && info.name) || '').toLowerCase();
  var cmd = String((info && info.cmd) || '').trim();
  if (selfPid && Number(info && info.pid) === Number(selfPid)) return 'self';
  if (!cmd) return 'no-cmd';
  if (!BROWSER_NAMES[name]) return 'not-browser';
  var dir = userDataDirFromCmd(cmd);
  if (!dir) return 'no-dir';
  var key = normDirKey(dir);
  var field = normDirKey(ref && ref.fieldDir);
  if (field && key === field) return 'field-live';
  if (profiles.isOursPath(dir)) return 'temp-e2e';
  var root = normDirKey(ref && ref.namedRoot);
  // 必须带尾分隔符再比：只比 root 前缀会把 .workbuddyX\probe-profile 认成我们仓库里的东西
  if (root && key.indexOf(root + '\\') === 0) return 'named-idle';
  return 'not-ours';
}

/** 纯函数：把「谁在听哪些口」+「进程表」+「盘上的目录名单」折成一份只读点名。不碰任何进程。 */
function planNamed(listenByPid, rows, selfPid, ref, disk) {
  var out = { cells: {}, groups: [], diskRows: [], diskBlocked: '', killed: 0 };
  var LISTED = { 'field-live': 1, 'named-idle': 1, 'temp-e2e': 1 };
  function bump(cell) { out.cells[cell] = (out.cells[cell] || 0) + 1; }
  var byDir = {};
  for (var i = 0; i < (rows || []).length; i++) {
    var info = rows[i] || {};
    var cell = classifyNamed(info, selfPid, ref);
    bump(cell);
    if (!LISTED[cell]) continue;
    var key = normDirKey(userDataDirFromCmd(info.cmd));
    var g = byDir[key];
    if (!g) { g = byDir[key] = { dir: key, cell: cell, pids: [], ports: [] }; out.groups.push(g); }
    var pid = Number(info.pid);
    if (g.pids.indexOf(pid) < 0) g.pids.push(pid);
    var ports = (listenByPid && listenByPid[pid]) || [];
    for (var k = 0; k < ports.length; k++) if (g.ports.indexOf(ports[k]) < 0) g.ports.push(ports[k]);
  }
  out.groups.sort(function (a, b) {
    var rank = { 'named-idle': 0, 'field-live': 1, 'temp-e2e': 2 };
    var d = (rank[a.cell] === undefined ? 9 : rank[a.cell]) - (rank[b.cell] === undefined ? 9 : rank[b.cell]);
    return d !== 0 ? d : a.dir.localeCompare(b.dir);
  });
  for (var t = 0; t < out.groups.length; t++) out.groups[t].ports.sort(function (a, b) { return a - b; });
  if (!disk || disk.ok === false) {
    out.diskBlocked = (disk && disk.reason) || '盘上的目录名单没被问 —— 不等于没有目录';
  } else {
    var names = disk.names || [];
    for (var d2 = 0; d2 < names.length; d2++) {
      var full = normDirKey(path.join(ref.namedRoot, names[d2]));
      var hit = byDir[full];
      out.diskRows.push({
        name: names[d2],
        live: !!hit,
        cell: hit ? hit.cell : 'disk-idle',
        ports: hit ? hit.ports.slice() : [],
        pids: hit ? hit.pids.length : 0
      });
    }
  }
  return out;
}

/** 盘上那几台命名 profile（按 -profile 后缀认）；读不出单独说话，不许交空名单当"没有"。 */
function readNamedDirs(namedRoot) {
  var names;
  try { names = fs.readdirSync(namedRoot); }
  catch (e) { return { ok: false, reason: '命名 profile 的目录名单读不出（' + e.message + '）', names: [] }; }
  var out = [];
  for (var i = 0; i < names.length; i++) {
    if (!/-profile$/i.test(names[i])) continue;
    var isDir = false;
    try { isDir = fs.statSync(path.join(namedRoot, names[i])).isDirectory(); } catch (e2) { isDir = false; }
    if (isDir) out.push(names[i]);
  }
  out.sort();
  return { ok: true, reason: '', names: out };
}

/**
 * 只读点名：现场那台在不在跑、还有哪台命名 profile 占着端口、盘上哪几台只剩体积。
 * ⚠️ opts.fieldDir / opts.namedRoot 的真源是 tools/field-browser.js（profileDir / 它的父目录）——
 *    这一族不在这儿抄第二份路径，抄了就会漂移，而漂移的方向是把带登录态的那台读成"可以动"。
 * ⚠️ 现场那台的目录读不出时**整份名单不跑**并单独说一句话（§2 #12），不许塌进「没有遗留」。
 */
function namedCensus(opts) {
  var log = (opts && opts.log) || function () {};
  var ref = { fieldDir: String((opts && opts.fieldDir) || ''), namedRoot: String((opts && opts.namedRoot) || '') };
  var out = { blocked: '', cells: {}, groups: [], diskRows: [], diskBlocked: '', killed: 0, applyIgnored: !!(opts && opts.apply) };
  if (out.applyIgnored) log('  ⚠️ --named 是只读的那一路：--apply 在这里被忽略，一枚进程都不动');
  if (!ref.fieldDir || !ref.namedRoot) {
    out.blocked = '现场那台的目录读不出（tools/field-browser.js 没交出 profileDir）—— 名单不跑，别读成「没有遗留」';
    log('  ' + out.blocked);
    return out;
  }
  var ns = cp.spawnSync('netstat', ['-ano'], { encoding: 'utf8', timeout: 20000, windowsHide: true, maxBuffer: READ_BUF });
  if (ns.error) { out.blocked = 'netstat 起不来（' + ns.error.message + '）—— 「不知道谁在听」不等于「没人在听」'; log('  ' + out.blocked); return out; }
  if (ns.status !== 0) { out.blocked = 'netstat 退出码 ' + ns.status + ' —— 名单不跑，别读成「没有遗留」'; log('  ' + out.blocked); return out; }
  var cand = readCandidates();
  if (!cand.ok) { out.blocked = '进程表读不出：' + cand.reason; log('  ' + out.blocked); return out; }
  var plan = planNamed(parseAllListeners(ns.stdout), cand.rows, (opts && opts.selfPid) || process.pid, ref, readNamedDirs(ref.namedRoot));
  out.cells = plan.cells; out.groups = plan.groups; out.diskRows = plan.diskRows; out.diskBlocked = plan.diskBlocked;
  for (var i = 0; i < out.groups.length; i++) {
    var g = out.groups[i];
    var tag = g.cell === 'field-live' ? '⛔ 现场那台（永远不许动）' : g.cell === 'named-idle' ? '命名 profile 在跑' : '临时 profile（归 --apply 那一路）';
    log('  ' + tag + '：' + g.dir + '  pid ' + g.pids.join(',') + '  端口 ' + (g.ports.length ? g.ports.join(',') : '（没占监听端口）'));
  }
  for (var j = 0; j < out.diskRows.length; j++) {
    var r = out.diskRows[j];
    if (r.live) continue;
    log('  盘上有目录但没进程：' + r.name + ' —— 端口这一族没它的事，占的是磁盘（收体积走 AGENTS §7.8）');
  }
  if (out.diskBlocked) log('  ' + out.diskBlocked);
  var c = out.cells;
  log('  数不到名单里的：命令行读不出 ' + (c['no-cmd'] || 0) + ' 枚 / 没写 --user-data-dir ' + (c['no-dir'] || 0)
    + ' 枚 / 别人的浏览器 ' + (c['not-ours'] || 0) + ' 枚 / 非浏览器 ' + (c['not-browser'] || 0) + ' 枚');
  // ⚠️ 两种数一起交：`groups` 按**目录**归堆（一台浏览器 = 一枚），其余按**进程**计数
  //    （现场那台 12 枚 msedge 进程只算 1 组）—— 只交后一种会被读成「12 台现场那台」。
  log('NAMED-PORTS groups=' + out.groups.length + ' fieldLive=' + (c['field-live'] || 0) + ' namedIdle=' + (c['named-idle'] || 0)
    + ' tempE2e=' + (c['temp-e2e'] || 0) + ' noCmd=' + (c['no-cmd'] || 0) + ' noDir=' + (c['no-dir'] || 0)
    + ' notOurs=' + (c['not-ours'] || 0) + ' notBrowser=' + (c['not-browser'] || 0) + ' self=' + (c.self || 0)
    + ' diskIdle=' + out.diskRows.filter(function (x) { return !x.live; }).length
    + ' diskBlocked=' + (out.diskBlocked ? 1 : 0) + ' blocked=' + (out.blocked ? 1 : 0) + ' killed=' + out.killed);
  return out;
}

/**
 * 逐格对照：每一格只破一个判据，缺任何一格就说不清是哪道在承重（AGENTS §5）。
 * ⚠️ 纯内存，一个进程都不碰：killTree / readListeners 一律不调；readCandidates / netstat 也不调 ——
 *    ㉟ 只问 namedCensus 的**第一道闸**（现场那台读不出），它在任何 spawn 之前就 return；
 *    "闸问在动手之前"这一手由 tools/check.js 第 33 项按源码顺序静态钉（同 §42 项「问在联网之前」的写法）。
 */
function selfTest() {
  var results = [];
  var bad = 0;

  function expect(label, ok, detail) {
    results.push(label);
    if (!ok) bad++;
    console.log((ok ? '  [ok]   ' : '  [FAIL] ') + label + (ok ? '' : ' → ' + detail));
  }

  var TMP = 'C:/Windows/Temp';
  var rows = [
    { pid: 100, ppid: 1, name: 'node.exe', created: '2026-12-02 10:41:02', cmd: '"node"  "D:\\Omite\\tools\\browser-e2e.js"' },
    { pid: 101, ppid: 100, name: 'msedge.exe', created: '2026-12-02 10:41:05', cmd: 'msedge.exe --user-data-dir=' + TMP + '\\omitone-e2e-aa11\\profile --remote-debugging-port=9222' },
    { pid: 102, ppid: 1, name: 'msedge.exe', created: '2026-12-02 09:00:00', cmd: 'msedge.exe --user-data-dir="D:\\Omite\\.workbuddy\\real-edge-profile" --remote-debugging-port=9334' },
    { pid: 103, ppid: 1, name: 'msedge.exe', created: '2026-12-02 08:00:00', cmd: 'msedge.exe --user-data-dir="C:\\ProgramData\\Microsoft\\Edge\\User Data"' },
    { pid: 104, ppid: 1, name: 'node.exe', created: '2026-12-02 08:30:00', cmd: 'node  D:\\Omite\\tools\\debug-live.js' },
    { pid: 105, ppid: 1, name: 'node.exe', created: '', cmd: '' },
    { pid: 106, ppid: 1, name: 'msedge.exe', cmd: 'msedge.exe --user-data-dir=' + TMP + '\\omitone-sandbox-bb22\\profile' },
    { pid: 107, ppid: 1, name: 'msedge.exe', cmd: 'msedge.exe --user-data-dir=' + TMP + '\\not-omitone-e2e-cc33\\profile' },
    { pid: 108, ppid: 1, name: 'msedge.exe', cmd: 'msedge.exe --user-data-dir=' + TMP + '\\omitone-e2e-dd44\\profile --remote-debugging-port=9222' },
    // ⑱–⑳ 用的现场形状：**整枚开关带引号** + 路径含空格。旧口径取回 `C:\Edge`，
    //      isOursPath 认不出目录段 → 我们的台被读成 not-ours → 端口收不掉；同一把尺在清理侧更贵（§7.8 闸 1）。
    //      目录是合成值：被验的是取径，不是本机账户名（公开面卫生闸拦的就是带用户名的用户目录）。
    { pid: 109, ppid: 1, name: 'msedge.exe', cmd: '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --type=crashpad-handler "--user-data-dir=C:\\Edge Runtime\\User Data" /prefetch:4 "--database=C:\\Edge Runtime\\User Data\\Crashpad" --annotation=ver=158.0.4370.61' },
    { pid: 110, ppid: 1, name: 'msedge.exe', cmd: '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --type=renderer "--user-data-dir=D:\\Temp With Space\\omitone-e2e-ee55\\profile" --remote-debugging-port=9222' },
    { pid: 111, ppid: 1, name: 'msedge.exe', cmd: 'msedge.exe "--user-data-dir=D:\\a b\\c --x=1' }
  ];
  var listeners = { ok: true, reason: '', map: { 9222: [101], 8899: [100] } };

  function kindsOf(plan) {
    return plan.owners.map(function (o) { return o.pid + ':' + o.kind; }).join(',');
  }
  function killPids(plan) { return plan.toKill.map(function (o) { return o.pid; }).sort(function (a, b) { return a - b; }); }

  var plan = planReap(listeners, rows, 999);
  expect('①孤儿 runner（node + browser-e2e.js）占着 mock 端口 → 进 toKill',
    killPids(plan).indexOf(100) !== -1, 'toKill=' + killPids(plan).join(',') + ' 归属=' + kindsOf(plan));
  expect('②我们的残留浏览器（--user-data-dir 带 omitone-e2e- 段）占着 CDP 端口 → 进 toKill',
    killPids(plan).indexOf(101) !== -1, 'toKill=' + killPids(plan).join(',') + ' 归属=' + kindsOf(plan));
  // ③ 故意让「现场那台」真占住这两枚端口（配错 OMITONE_CDP_PORT 那一族），否则这条断言结构上跑不到 ——
  //    只断"它不在 toKill 里"等于拿"它压根没被登记"当证据（§5「红 0 条的第一嫌疑人是根本没跑到」）。
  expect('③现场那台（real-edge-profile，带学习通登录态）真占着端口时也不许杀 —— 判 not-ours 并点名进 refused',
    (function () {
      var hostile = planReap({ ok: true, reason: '', map: { 9222: [102], 8899: [103] } }, rows, 999);
      return hostile.toKill.length === 0 && hostile.refused.length === 2 &&
        killPids({ toKill: hostile.refused }).join() === '102,103' &&
        hostile.refused.every(function (o) { return o.kind === 'not-ours'; });
    })(),
    (function () {
      var hostile = planReap({ ok: true, reason: '', map: { 9222: [102], 8899: [103] } }, rows, 999);
      return 'toKill=' + killPids(hostile).join(',') + ' refused=' + kindsOf({ owners: hostile.refused });
    })());
  expect('④用户自己的 Edge（Microsoft\\Edge\\User Data）判成 not-ours，且单独点名（不静默）',
    classifyOwner(rows[3], 999) === 'not-ours', 'classify=' + classifyOwner(rows[3], 999));
  expect('⑤命令行读不出（空串）单独占 unknown 那一格：真占着端口时既不进 toKill 也不塌进 not-ours',
    (function () {
      var blind = planReap({ ok: true, reason: '', map: { 9222: [105], 8899: [] } }, rows, 999);
      return classifyOwner(rows[5], 999) === 'unknown' && blind.toKill.length === 0 &&
        blind.refused.length === 1 && blind.refused[0].kind === 'unknown';
    })(),
    (function () {
      var blind = planReap({ ok: true, reason: '', map: { 9222: [105], 8899: [] } }, rows, 999);
      return 'classify=' + classifyOwner(rows[5], 999) + ' toKill=' + killPids(blind).join(',') +
        ' refused=' + kindsOf({ owners: blind.refused });
    })());
  expect('⑥别的 node 脚本（debug-live.js）判 not-ours —— 它同样能占调试端口，杀它就是杀现场取证',
    classifyOwner(rows[4], 999) === 'not-ours', 'classify=' + classifyOwner(rows[4], 999));
  expect('⑦孙层 profile（omitone-sandbox-XXXX\\profile）靠**目录段**认出来是我们这一族（isOursPath 承重）',
    classifyOwner(rows[6], 999) === 'ours-browser', 'dir=' + userDataDirFromCmd(rows[6].cmd) +
      ' classify=' + classifyOwner(rows[6], 999));
  expect('⑧`not-omitone-e2e-cc33` 这种"子串像但不是目录段"的必须判 ours=否（收紧的负控，防误杀）',
    classifyOwner(rows[7], 999) === 'not-ours', 'dir=' + userDataDirFromCmd(rows[7].cmd) +
      ' classify=' + classifyOwner(rows[7], 999));
  expect('⑨祖先联带：msedge 占着端口时，把派生它的孤儿 node 一起收掉（只杀浏览器它还会重占）',
    (function () {
      var only = { ok: true, reason: '', map: { 9222: [101], 8899: [] } };
      var p = planReap(only, rows, 999);
      return killPids(p).indexOf(100) !== -1 && killPids(p).indexOf(101) !== -1;
    })(),
    (function () {
      var only = { ok: true, reason: '', map: { 9222: [101], 8899: [] } };
      return 'toKill=' + killPids(planReap(only, rows, 999)).join(',');
    })());
  expect('⑩自己那一枚绝不自杀（runner 传自己的 pid 进来时不能把自己 taskkill 掉）',
    (function () {
      var p = planReap({ ok: true, reason: '', map: { 8899: [100], 9222: [] } }, rows, 100);
      return killPids(p).length === 0 && p.owners.some(function (o) { return o.kind === 'self'; });
    })(), 'own pid must never enter toKill');
  expect('⑪两枚端口都无人监听 → toKill 空，且两枚读数都在（不许只报一枚）',
    (function () {
      var p = planReap({ ok: true, reason: '', map: { 9222: [], 8899: [] } }, rows, 999);
      return p.toKill.length === 0 && Object.keys(p.readings).length === 2 && !p.blocked;
    })(), JSON.stringify(Object.keys(plan.readings)));
  expect('⑫netstat 读不出 → 整轮一枚都不杀，且 blocked 单独说话（读不出 ≠ 空闲）',
    (function () {
      var p = planReap({ ok: false, reason: 'netstat 退出码 1', map: null }, rows, 999);
      return p.toKill.length === 0 && Object.keys(p.readings).length === 0 && !!p.blocked;
    })(), 'blocked=' + JSON.stringify(plan.blocked));
  expect('⑬端口有读数但进程表读不出 → 全部降级 unknown，一枚都不杀（§7.8 第一道闸）',
    (function () {
      var listenersOnly = { ok: true, reason: '', map: { 9222: [101], 8899: [100] } };
      var base = planReap(listenersOnly, [], 999);
      return base.toKill.length === 0 && base.owners.length === 2 &&
        base.owners.every(function (o) { return o.kind === 'unknown'; });
    })(), '空进程表时的计划=' + JSON.stringify(planReap({ ok: true, reason: '', map: { 9222: [101], 8899: [100] } }, [], 999).owners.map(function (o) { return o.kind; })));
  expect('⑭两枚端口同时被占时各占一格：两枚都要出现在 readings 里，不许压成"端口被占"一句话',
    Object.keys(plan.readings).length === 2 && plan.readings[9222].pids.join() === '101' &&
      plan.readings[8899].pids.join() === '100',
    'readings=' + JSON.stringify(plan.readings));
  expect('⑮netstat 解析只认 LISTENING：ESTABLISHED / TIME_WAIT 上那发 :8899 不算占用',
    (function () {
      var text = '  TCP    127.0.0.1:8899   0.0.0.0:0    ESTABLISHED   4242\r\n' +
        '  TCP    127.0.0.1:8899   127.0.0.1:52000  TIME_WAIT  0\r\n' +
        '  TCP    127.0.0.1:8899   0.0.0.0:0      LISTENING      25676\r\n' +
        '  UDP  0.0.0.0:8899  *:*  31337\r\n';
      var m = parseListeners(text, [8899, 9222]);
      return m[8899].join() === '25676' && m[9222].length === 0;
    })(), JSON.stringify(parseListeners('  TCP    127.0.0.1:8899   0.0.0.0:0    ESTABLISHED   4242\r\n', [8899])));
  expect('⑯IPv6 的 [::1]:8899 也认（地址取最后一个冒号之前，不能 split(":")[0]）',
    (function () {
      var m = parseListeners('  TCP    [::1]:8899           [::]:0                 LISTENING       777\r\n', [8899]);
      return m[8899].join() === '777';
    })(), 'v6 行解析不出来就是把 IPv6-only 的占用者当没看见');
  expect('⑰带引号与不带引号的 --user-data-dir 两种写法都取回路径（现场命令行两种都有）',
    userDataDirFromCmd('msedge.exe --user-data-dir="D:\\a b\\omitone-e2e-1" --x=1') === 'D:\\a b\\omitone-e2e-1' &&
      userDataDirFromCmd('msedge.exe --user-data-dir=' + TMP + '\\omitone-e2e-2 --no-first-run') === TMP + '\\omitone-e2e-2',
    '带引号=' + userDataDirFromCmd('msedge.exe --user-data-dir="D:\\a b\\omitone-e2e-1" --x=1') +
      ' 不带=' + userDataDirFromCmd('msedge.exe --user-data-dir=' + TMP + '\\omitone-e2e-2 --no-first-run'));
  // ⑱ 现场逐字形状（整枚开关带引号）—— 这一格是本轮的成因格：旧两支尺都在这里截断，
  //    而 ⑰ 那种「只值带引号」的夹具全绿，等于测的是"代码和自己一致"（§5「夹具要长得像现场」）。
  expect('⑱现场逐字：整枚开关带引号且路径含空格 → 取回完整目录（旧口径截在 User 那一段）',
    userDataDirFromCmd(rows[9].cmd) === 'C:\\Edge Runtime\\User Data',
    '取回=' + JSON.stringify(userDataDirFromCmd(rows[9].cmd)));
  // ⑲ 不只证字符串取回，要证**归属那一格真的翻对** —— 生死线是 ours/not-ours，不是路径漂亮。
  expect('⑲带空格的我们的台（整枚引号形）→ classifyOwner 判 ours-browser（旧口径截在空格前会误判 not-ours）',
    classifyOwner(rows[10], 999) === 'ours-browser',
    'dir=' + JSON.stringify(userDataDirFromCmd(rows[10].cmd)) + ' classify=' + classifyOwner(rows[10], 999));
  // 归属那一维照设计说话：`unknown` 只留给「命令行压根读不出」（空串），
  //   已知浏览器名 + 路径认不出 = `not-ours`（拒杀）—— 这一格要钉的是**绝不成 ours**，
  //   而不是替它新立第六格（五格归属是 planReap 与 AGENTS §7.9b 的口径，加格要有加格的理由）。
  expect('⑳引号没闭合 → 交空串不猜路径，且绝不被认成 ours（已知浏览器名落 not-ours＝拒杀，安全方向）',
    userDataDirFromCmd(rows[11].cmd) === '' && classifyOwner(rows[11], 999) === 'not-ours' &&
      classifyOwner(rows[11], 999) !== 'ours-browser',
    'dir=' + JSON.stringify(userDataDirFromCmd(rows[11].cmd)) + ' classify=' + classifyOwner(rows[11], 999));
  expect('㉑开关写成大写也认（与 ps1 同口径；漏认＝把在跑的那台读成没在跑）',
    userDataDirFromCmd('msedge.exe "--USER-DATA-DIR=D:\\a b\\omitone-e2e-9"') === 'D:\\a b\\omitone-e2e-9',
    '取回=' + JSON.stringify(userDataDirFromCmd('msedge.exe "--USER-DATA-DIR=D:\\a b\\omitone-e2e-9"')));

  // —— ㉒ 起：命名 profile 的只读点名（批次 334 / 队列 #68 剩下的那半件）——
  // 判断栏裁的是「只加只读识别 + dry 名单」，所以这一族每一格钉的都是**认得对不对**，
  // 而最贵的一格是 ㉒／㉔：现场那台一旦被读成"别家"或"命名遗留"，下一轮就有人照名单动它。
  var FIELD = 'D:\\Omite\\.workbuddy\\real-edge-profile';
  var NROOT = 'D:\\Omite\\.workbuddy';
  var REF = { fieldDir: FIELD, namedRoot: NROOT };
  function namedRow(pid, dir, quoted) {
    return { pid: pid, name: 'msedge.exe', cmd: 'msedge.exe ' + (quoted ? '"--user-data-dir=' + dir + '"' : '--user-data-dir=' + dir) + ' --remote-debugging-port=9334' };
  }
  expect('㉒现场那台的逐字形状（整枚开关带引号）→ field-live，且绝不被列进命名遗留那一格',
    classifyNamed(namedRow(700, FIELD, true), 999, REF) === 'field-live' &&
      classifyNamed(namedRow(700, FIELD, true), 999, REF) !== 'named-idle',
    'classify=' + classifyNamed(namedRow(700, FIELD, true), 999, REF));
  // ㉓ 大小写 + 两种分隔符都要对上 —— 命令行是外部输入，只比逐字面会漏，而漏的那一格是把现场当别家。
  expect('㉓盘上同一路径写成 d:/omite/.workbuddy/REAL-EDGE-PROFILE → 仍认得是现场那台（大小写与斜杠不分）',
    classifyNamed(namedRow(701, 'd:/omite/.workbuddy/REAL-EDGE-PROFILE', false), 999, REF) === 'field-live',
    'classify=' + classifyNamed(namedRow(701, 'd:/omite/.workbuddy/REAL-EDGE-PROFILE', false), 999, REF));
  // ㉔ 兄弟前缀碰撞：root 后面不是分隔符的那些目录**不是**我们的仓库内 profile。
  //     只比 root 前缀（少了尾斜杠那一手）会把 .workbuddyX 认进来 —— 反向验证摘掉尾斜杠时这一格必须红。
  expect('㉔同名兄弟前缀 .workbuddyX\\probe-profile → not-ours（只比 root 前缀就会把它认成仓库内的台）',
    classifyNamed(namedRow(702, 'D:\\Omite\\.workbuddyX\\probe-profile', false), 999, REF) === 'not-ours',
    'classify=' + classifyNamed(namedRow(702, 'D:\\Omite\\.workbuddyX\\probe-profile', false), 999, REF));
  expect('㉕真兄弟 real-edge-profile-old → named-idle（既不当现场那台、也不当别家；这一族才是点名对象）',
    classifyNamed(namedRow(703, 'D:\\Omite\\.workbuddy\\real-edge-profile-old', false), 999, REF) === 'named-idle',
    'classify=' + classifyNamed(namedRow(703, 'D:\\Omite\\.workbuddy\\real-edge-profile-old', false), 999, REF));
  // 夹具刻意不用 C:\Users\… 那种形状 —— 公开面卫生闸把「带用户名的用户目录路径」当私人信息拦（第 21 项）。
  expect('㉖临时 profile 那一族 → temp-e2e（归 --apply 那一路，不混进命名遗留名单）',
    classifyNamed(namedRow(704, 'D:\\tmp\\omitone-e2e-77\\Default', false), 999, REF) === 'temp-e2e',
    'classify=' + classifyNamed(namedRow(704, 'D:\\tmp\\omitone-e2e-77\\Default', false), 999, REF));
  // ㉗／㉘ 「读不出」各占一格（§2 #12）：no-dir 与 no-cmd 谁都不许塌进 not-ours ——
  //     塌进去的话，那枚占着端口的孤儿就从名单上消失了，而报出来的句子听着像"没有遗留"。
  expect('㉗已知浏览器名却没写 --user-data-dir → no-dir 单独一格（不许读成 not-ours 从而不出现在名单）',
    classifyNamed({ pid: 705, name: 'msedge.exe', cmd: 'msedge.exe --no-first-run about:blank' }, 999, REF) === 'no-dir',
    'classify=' + classifyNamed({ pid: 705, name: 'msedge.exe', cmd: 'msedge.exe --no-first-run' }, 999, REF));
  expect('㉘命令行读不出（空串）→ no-cmd 单独一格，且不等于没在跑',
    classifyNamed({ pid: 706, name: 'msedge.exe', cmd: '' }, 999, REF) === 'no-cmd' &&
      classifyNamed({ pid: 706, name: 'msedge.exe' }, 999, REF) === 'no-cmd',
    'cmd=空 →' + classifyNamed({ pid: 706, name: 'msedge.exe', cmd: '' }, 999, REF));
  expect('㉙node.exe 不归命名点名（那是 --apply 那一族 classifyOwner 的活）→ not-browser',
    classifyNamed({ pid: 707, name: 'node.exe', cmd: 'node.exe tools/browser-e2e.js' }, 999, REF) === 'not-browser',
    'classify=' + classifyNamed({ pid: 707, name: 'node.exe', cmd: 'node.exe tools/browser-e2e.js' }, 999, REF));
  expect('㉚自己这一枚排最前：现场形状的 pid 恰是本进程 → self（名单里绝不自列）',
    classifyNamed(namedRow(708, FIELD, true), 708, REF) === 'self',
    'classify=' + classifyNamed(namedRow(708, FIELD, true), 708, REF));
  expect('㉛parseAllListeners 不设端口白名单：按 pid 归堆、只认 LISTENING、多端口排序去重',
    (function () {
      var m = parseAllListeners(
        '  TCP    0.0.0.0:9334   0.0.0.0:0   LISTENING   700\r\n' +
        '  TCP    127.0.0.1:9334 0.0.0.0:0   ESTABLISHED 4242\r\n' +
        '  TCP    127.0.0.1:8899 0.0.0.0:0   LISTENING   700\r\n' +
        '  TCP    [::1]:8899     [::]:0      LISTENING   700\r\n' +
        '  UDP  0.0.0.0:5353  *:*  31337\r\n');
      return m[700].join() === '8899,9334' && m[4242] === undefined && Object.keys(m).length === 1;
    })(), '归堆=' + JSON.stringify(parseAllListeners('  TCP    0.0.0.0:9334   0.0.0.0:0   LISTENING   700\r\n  TCP    0.0.0.0:9334   0.0.0.0:0   ESTABLISHED 1\r\n')));
  expect('㉜planNamed：同一目录多枚进程 → 端口取并集、pids 不重复、现场那台单独成组',
    (function () {
      var rows2 = [namedRow(710, FIELD, true), namedRow(711, FIELD, false), namedRow(712, NROOT + '\\probe-profile', true), namedRow(712, NROOT + '\\probe-profile', true)];
      var listen = { 710: [9334], 711: [9335, 9334], 712: [] };
      var plan = planNamed(listen, rows2, 999, REF, { ok: true, names: [] });
      var f = plan.groups.filter(function (g) { return g.cell === 'field-live'; })[0];
      var p = plan.groups.filter(function (g) { return g.cell === 'named-idle'; })[0];
      return !!f && f.pids.length === 2 && f.ports.join() === '9334,9335' && !!p && p.pids.length === 1;
    })(), '组=' + JSON.stringify(planNamed({ 710: [9334], 711: [9335] }, [namedRow(710, FIELD, true), namedRow(711, FIELD, false)], 999, REF, { ok: true, names: [] }).groups.map(function (g) { return g.cell + ':' + g.pids.join('/') + ':' + g.ports.join(','); })));
  expect('㉝planNamed 盘上对账：有进程的标 live、没进程的进 diskRows（两类分开数，不合成一句"有 N 台"）',
    (function () {
      var rows2 = [namedRow(720, NROOT + '\\probe-profile', true)];
      var plan = planNamed({ 720: [9400] }, rows2, 999, REF, { ok: true, names: ['miniwin-profile', 'probe-profile', 'real-edge-profile'] });
      var live = plan.diskRows.filter(function (r) { return r.live; });
      var idle = plan.diskRows.filter(function (r) { return !r.live; });
      return live.length === 1 && live[0].name === 'probe-profile' && idle.length === 2 &&
        idle.map(function (r) { return r.name; }).join() === 'miniwin-profile,real-edge-profile';
    })(), '对账=' + JSON.stringify(planNamed({ 720: [9400] }, [namedRow(720, NROOT + '\\probe-profile', true)], 999, REF, { ok: true, names: ['probe-profile'] }).diskRows.map(function (r) { return r.name + '=' + (r.live ? 'live' : 'idle'); })));
  expect('㉞盘上目录名单读不出 → diskBlocked 单独说话，端口那一族的读数照旧交（不许整份作废成"没有"）',
    (function () {
      var plan = planNamed({ 730: [9401] }, [namedRow(730, NROOT + '\\probe-profile', true)], 999, REF, { ok: false, reason: '读不出' });
      return plan.diskBlocked === '读不出' && plan.groups.length === 1 && plan.diskRows.length === 0;
    })(), 'blocked=' + JSON.stringify(planNamed({ 730: [9401] }, [namedRow(730, NROOT + '\\probe-profile', true)], 999, REF, { ok: false, reason: '读不出' }).diskBlocked));
  // ㉟ namedCensus 的第一道闸：现场那台的目录读不出 → 名单**不跑**并说"别读成没有遗留"。
  //     这一格是只读的，所以真调用它（在 spawn 之前就 return）；而"问在动手之前"这一手由
  //     tools/check.js 第 33 项按源码顺序钉（同 §42 项「问在联网之前」那一族的写法）。
  expect('㉟现场那台读不出 → blocked 单独一格、groups 交空、且承诺一枚进程都没动（killed=0）',
    (function () {
      var r1 = namedCensus({ fieldDir: '', namedRoot: NROOT, log: function () {} });
      var r2 = namedCensus({ fieldDir: FIELD, namedRoot: '', apply: true, log: function () {} });
      return !!r1.blocked && r1.groups.length === 0 && r1.killed === 0 && r1.applyIgnored === false &&
        !!r2.blocked && r2.applyIgnored === true && /读不出/.test(r1.blocked) && /别读成/.test(r1.blocked);
    })(), 'r1=' + JSON.stringify((function () { var x = namedCensus({ fieldDir: '', namedRoot: NROOT, log: function () {} }); return { b: x.blocked, k: x.killed }; })()));

  // ㊱ 「表大到装不下」这一格：合成一张比 Node 默认读数预算（1 MiB = 1,048,576 字节）还宽的 netstat 表，
  //     并把**我们的** LISTENING 行放在尾巴上。现场症状不是崩，是**静默失明** —— 超预算时 Node 交回的是
  //     空 stdout 加一个 error（不是截断的半张表），工具于是打印「端口归属读不出」并拒绝动手（安全方向），
  //     可批次 273 那条端口自收在这台机器上因此**一次真实名单都没交出过**，而一条测试都不红（见 CHANGELOG 批次 334）。
  //     同格带"剪到预算"的对照：把同一张表按预算剪掉尾巴，我们的行就不在里面了 ——
  //     两个读数分得开，才证明这一格真的在量"表有多大"，而不是在证明解析器认识自己的夹具（§5 同族）。
  var selfTestBuf = {};
  expect('㊱netstat 表宽过默认读数预算：完整表认得到尾巴上那两枚口，剪到预算内认不到 —— 大表这一格真承重',
    (function () {
      var DEFAULT_BUF = 1048576;
      var pad = [];
      for (var k = 0; k < 26000; k++) {
        pad.push('  TCP    10.' + (k % 250) + '.' + ((k * 7) % 250) + '.' + ((k * 13) % 250) + ':' +
          (20000 + (k % 25000)) + '    0.0.0.0:0    LISTENING    ' + (4000 + (k % 900)));
      }
      var full = pad.join('\r\n') + '\r\n  TCP    127.0.0.1:9222    0.0.0.0:0    LISTENING    7777\r\n  TCP    [::1]:8899    [::]:0    LISTENING    7778\r\n';
      var cut = full.slice(0, DEFAULT_BUF);
      var big = parseListeners(full, [9222, 8899]);
      var small = parseListeners(cut, [9222, 8899]);
      selfTestBuf = { full: Buffer.byteLength(full, 'utf8'), cut: Buffer.byteLength(cut, 'utf8'), big: big, small: small };
      return Buffer.byteLength(full, 'utf8') > DEFAULT_BUF &&
        Buffer.byteLength(cut, 'utf8') <= DEFAULT_BUF &&
        big[9222].join() === '7777' && big[8899].join() === '7778' &&
        small[9222].length === 0 && small[8899].length === 0;
    })(), '全表=' + selfTestBuf.full + ' 预算=' + 1048576 + ' 剪后=' + selfTestBuf.cut +
      ' 完整表=' + JSON.stringify(selfTestBuf.big) + ' 剪后=' + JSON.stringify(selfTestBuf.small));
  // ㊲ 常数那一档不许是拍的：读数预算要比**本机实测**那发表宽得多（12-09 12:57 现场那台起来之后
  //     netstat -ano = 46,506 行 / 3,580,676 字节；起来之前 17,057 行 / 1,308,586 字节 —— 同一口径能长 2.7 倍，
  //     所以按"表会长多大"给余量，不留窄档）。这里只钉两件事：它是正整数、且比默认那一档宽出一个量级。
  expect('㊲读数预算是正整数且比默认 1 MiB 宽出一个量级（本机实测 3,580,676 字节的表要装得下）',
    Number.isInteger(READ_BUF) && READ_BUF > 0 && READ_BUF >= 32 * 1048576,
    'READ_BUF=' + String(READ_BUF) + '（默认 1048576，本机实测表 3580676 字节）');

  console.log('自检：' + (results.length - bad) + ' / ' + results.length + ' 格通过（端口自收 + 命名 profile 只读点名，归属各占一格，纯内存不碰进程）');
  if (bad) process.exit(1);
}

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') !== -1) return selfTest();
  var apply = argv.indexOf('--apply') !== -1;
  // --named：命名 profile 的只读点名（批次 334 / 队列 #68 剩下的那半件，判断栏裁「只读识别 + dry 名单」）。
  // 路径真源取自 tools/field-browser.js，不在这里抄第二份；--apply 在这一路被忽略并且说出来。
  if (argv.indexOf('--named') !== -1) {
    var fieldDir = String(fieldBrowser.profileDir || '');
    console.log('命名 profile 端口点名（只读，一枚进程都不动）：现场那台 = ' + (fieldDir || '（读不出）'));
    var named = namedCensus({ fieldDir: fieldDir, namedRoot: fieldDir ? path.dirname(fieldDir) : '', apply: apply, log: function (t) { console.log(t); } });
    // 名单本身跑成 / 没跑成都是一句话，退出码只认「读不出」那一族 —— 有遗留不是失败，是点名成功。
    if (named.blocked) process.exitCode = 1;
    return;
  }
  var portsArg = argv.filter(function (a) { return a.indexOf('--ports=') === 0; })[0];
  var ports = portsArg
    ? portsArg.slice('--ports='.length).split(/[,;]/).map(Number).filter(function (n) { return Number.isFinite(n) && n > 0; })
    : defaultPorts();
  if (!ports.length) ports = defaultPorts();
  console.log(apply ? '开局端口自收（--apply：真收）：端口 ' + ports.join(' / ') : '干跑（没动任何进程）：端口 ' + ports.join(' / '));
  var report = clearE2ePorts({ ports: ports, apply: apply, log: function (t) { console.log(t); } });
  if (report.blocked) process.exitCode = 1;
  else if (apply && report.freeAfter && report.freeAfter.ok === false) process.exitCode = 1;
}

if (require.main === module) main();
module.exports = {
  clearE2ePorts: clearE2ePorts,
  planReap: planReap,
  classifyOwner: classifyOwner,
  parseListeners: parseListeners,
  userDataDirFromCmd: userDataDirFromCmd,
  namedCensus: namedCensus,
  planNamed: planNamed,
  classifyNamed: classifyNamed,
  parseAllListeners: parseAllListeners,
  normDirKey: normDirKey,
  readNamedDirs: readNamedDirs,
  DEFAULT_CDP_PORT: DEFAULT_CDP_PORT,
  DEFAULT_MOCK_PORT: DEFAULT_MOCK_PORT
};
