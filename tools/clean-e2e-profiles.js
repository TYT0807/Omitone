#!/usr/bin/env node
/* 定点清理「临时沙盒 / e2e 测试浏览器」留下的临时 profile。
 *
 * 背景：tools/browser-e2e.js 每跑一次就在 %LOCALAPPDATA%\Temp 里造一枚 `omitone-e2e-*`
 * 的 Edge 用户目录，runner 原先只打印一句「可手动删除」，从来没人删 ——
 * 2026-11-19 实测攒到 106 枚 / 10.2 GB（AGENTS §7.8）。这个工具把那句话换成一条能跑的命令，
 * 并已接进 e2e 收尾（tools/browser-e2e.js 的 sweepE2eProfiles）：跑完自己收。
 * 三枚前缀一起认：`omitone-e2e-*`（全量/定向 e2e）、`omitone-sandbox-*`（沙盒自己会收尾，
 * 中途崩了才留下）、`omitone-manual-*`（说明书生成，同上）。
 *
 * 四道闸（AGENTS §7.8，缺一条就不删）：
 *   1. 正在跑的浏览器整枚不许动（Cookies 库实测 EBUSY，硬删是在损坏中的档案上动刀）；
 *      读不到进程列表当 FATAL 退出，不许「当作没在跑」继续。
 *      沙盒把 --user-data-dir 指向孙层的 profile，所以「在我这枚里面」也算在跑。
 *   2. 候选必须是「临时目录的直接子目录」且名字匹配上面那一族前缀 ——
 *      这一条把 .workbuddy/real-edge-profile（学习通登录态 + 正在刷的那一门）死死挡在门外。
 *   3. 删之前先看它有没有登录态：Default/Network/Cookies 里搜得到 chaoxing 就留着并点名。
 *   4. 阴性对照：候选路径字符串本身不许含 Network/Cookies/Login Data/Local Storage/Session Storage ——
 *      命中就整轮不删（这条管的是"判据自己写歪时当场响"）。
 *
 * 两类候选（批次 517 / 队列 #328 起）：
 *   · **目录** = 一次性 Edge 用户目录，上面那四道闸原样管着。
 *   · **文件** = runner 里 `psClipboard()` 落下的 `omitone-e2e-clip-<pid>-<ts>.txt`。正常收尾它自己
 *     `unlinkSync`，进程被强杀／超时那一发就留在临时目录里（内容是从用户剪贴板读回来的那串，不该积着）。
 *     这一族的「在跑」不是「那台浏览器在跑」而是**文件名里那枚 pid 还活着**：活着的一枚都不许动，
 *     问不到死活（EPERM 那一形）单独占一格、⛔ 塌进「可以删」；前缀是我们的但形状不认（假 pid、
 *     或根本不像剪贴板件的名字）**只报不删** —— 这一格防的是"把整族放宽成任何普通文件"。
 *
 * 用法：
 *   node tools/clean-e2e-profiles.js                    # 干跑，只报要删哪些、占多少
 *   node tools/clean-e2e-profiles.js --apply            # 真删
 *   node tools/clean-e2e-profiles.js --apply --quiet    # e2e 收尾用：只印一行结论
 *   node tools/clean-e2e-profiles.js --selftest         # 造假档案逐闸自证（npm run check 会跑）
 */
'use strict';

var fs = require('fs');
var os = require('os');
var path = require('path');
var cp = require('child_process');

var PREFIXES = ['omitone-e2e-', 'omitone-sandbox-', 'omitone-manual-'];
var LOGIN_SHAPE = /(Network|Cookies|Login Data|Local Storage|Session Storage)/i;
var MIN_LOGIN = Buffer.from('chaoxing', 'latin1');
// 剪贴板残片的名字真源在 tools/browser-e2e.js 的 psClipboard()（写的时候就是这一串）。
// ⚠️ 大小写按真源逐字写死，不加 /i：认不出来只会落进「形状不认」那一格被点名，不会误删。
var CLIP_SHAPE = /^omitone-e2e-clip-(\d+)-(\d+)\.txt$/;

// ---- 受保护落点那一族（批次 523 / 队列 #333，裁定「只加出声」）----
//   现场：`.debug-profile` 实测 1.07 GB、`real-edge-profile` 1.18 GB，而 §7.9 那一族工具**从不提它们** ——
//   于是"盘子被吃光"这件事只在人想起来手查时才知道。本尺的裁定写死了边界：只加读数，
//   ⛔ 不删（这两枚一枚带着还能用的登录态、一枚是 debug-live 的台）、⛔ 不进可删／可杀名单。
var PROTECTED_ROOT = path.resolve(__dirname, '..');
var PROTECTED = [
  { label: '.debug-profile（debug-live／探针台）', dir: path.join(PROTECTED_ROOT, '.debug-profile') },
  { label: '.workbuddy/real-edge-profile（现场台，带学习通登录态）', dir: path.join(PROTECTED_ROOT, '.workbuddy', 'real-edge-profile') }
];

/** 本地墙上时钟那一枚 ISO（带偏移）。⛔ 用 toISOString() 冒充本地时刻 —— 那是队列 #334 咬住的那一形。 */
function localIso(ms) {
  var d = new Date(ms), z = function (n) { return (n < 10 ? '0' : '') + n; };
  var off = -d.getTimezoneOffset(), sg = off >= 0 ? '+' : '-', a = Math.abs(off);
  return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + 'T' + z(d.getHours()) + ':' +
    z(d.getMinutes()) + ':' + z(d.getSeconds()) + sg + z(Math.floor(a / 60)) + ':' + z(a % 60);
}

/**
 * 量一枚受保护落点：四格各占各的 —— `absent`（盘上没有）/ `unreadable`（顶层读不出）/ `ok`（三样都量到）。
 * ⛔ 把 absent 或 unreadable 印成「0 MB」：那会被读成"这一枚很小、不用管"，而真相是"没量到"（§2 第 12 条）。
 * `fsx` 只为自证可注入：EPERM 那一形在本机造不出来，硬造就是条看机器脸色的尺（口径同 fakeProbe）。
 */
function walkProtected(dir, fsx) {
  var x = fsx || fs;
  var out = { dir: dir, state: 'unreadable', bytes: -1, files: -1, newestMs: 0, stuck: 0, why: '' };
  var top;
  try {
    if (!x.existsSync(dir)) {
      out.state = 'absent';
      out.why = 'existsSync 说没有';
      return out;
    }
    top = x.readdirSync(dir, { withFileTypes: true });
  } catch (e) { out.why = 'readdir:' + ((e && e.code) || e); return out; }
  var stack = [dir], total = 0, files = 0, newest = 0, stuck = 0, dirs = 0;
  while (stack.length) {
    var cur = stack.pop(), entries;
    try { entries = (cur === dir ? top : x.readdirSync(cur, { withFileTypes: true })); }
    catch (e) { stuck++; continue; }
    dirs++;
    for (var i = 0; i < entries.length; i++) {
      var full = path.join(cur, entries[i].name);
      try {
        if (entries[i].isSymbolicLink()) continue;
        if (entries[i].isDirectory()) { stack.push(full); continue; }
        if (entries[i].isFile()) { var st = x.statSync(full); total += st.size; files++; if (st.mtimeMs > newest) newest = st.mtimeMs; }
        else stuck++;
      } catch (e) { stuck++; }
    }
  }
  out.state = 'ok'; out.bytes = total; out.files = files; out.newestMs = newest; out.stuck = stuck; out.dirs = dirs;
  return out;
}

/** 一行读数，干跑与真删共用同一串（两套印法各写一半 = 某一维只在另一维出现过，口径同 clipReadout）。 */
function protReadout(items) {
  var list = items || PROTECTED.map(function (p) { return { label: p.label, r: walkProtected(p.dir) }; });
  return '受保护落点（只出声，⛔ 不删、⛔ 不进可删名单）：' + list.map(function (it) {
    var r = it.r;
    if (r.state === 'absent') return it.label + ' 盘上没有（这一格不等于量到零字节）';
    if (r.state !== 'ok') return it.label + ' 读不出（' + r.why + '）—— 读不出不是「没有」';
    return it.label + ' ' + mb(r.bytes) + ' MB／' + r.files + ' 枚文件／' + r.dirs + ' 枚目录／最新 ' + localIso(r.newestMs) +
      (r.stuck ? '／内有 ' + r.stuck + ' 处读不动（只报）' : '');
  }).join(' ； ');
}

/**
 * 那枚 pid 还在不在 —— 三格：`alive` / `dead` / `unknown`。
 * ⛔ 把 `unknown` 读成 `dead`（AGENTS §2 第 12 条）：这一族的后果不是"少删一枚"，是**把另一台
 *    正在跑的 e2e 的读数文件删掉**，而那一轮的表现是「剪贴板读不回临时文件」。
 * `probe` 只为自证可注入（真探针依赖本机进程表，`EPERM` 那一形造不出来，硬造就是条会看机器脸色的尺）。
 */
function pidState(pid, probe) {
  if (!(pid > 0)) return 'unknown';
  try {
    if (probe) probe(pid); else process.kill(pid, 0);
    return 'alive';
  } catch (e) {
    return (e && e.code === 'ESRCH') ? 'dead' : 'unknown';
  }
}

/** 删除腿只有这一枚：目录与剪贴板残片走同一条，自证才证得到真跑的那一手。 */
function removeOne(p) {
  fs.rmSync(p, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
}

function parseArgs(argv) {
  return {
    apply: argv.indexOf('--apply') !== -1,
    quiet: argv.indexOf('--quiet') !== -1,
    selftest: argv.indexOf('--selftest') !== -1,
    sizes: argv.indexOf('--sizes') !== -1 || argv.indexOf('--apply') === -1
  };
}

function fatal(msg) {
  console.log('FATAL ' + msg);
  process.exit(1);
}

function logLine(opts, text) {
  if (!opts.quiet) console.log(text);
}

function norm(p) {
  if (!p) return '';
  var out = String(p).replace(/"/g, '').replace(/[\\/]+$/, '');
  try { out = fs.realpathSync.native ? fs.realpathSync.native(out) : fs.realpathSync(out); } catch (e) {}
  return out.toLowerCase().replace(/\//g, '\\');
}

/** 这一族目录名是不是我们自己的测试台建的 */
function isOurs(name) {
  for (var i = 0; i < PREFIXES.length; i++) if (name.indexOf(PREFIXES[i]) === 0) return true;
  return false;
}

/**
 * 一整条路径里**有没有哪一段目录名**属于我们这一族。
 * e2e / 沙盒的 --user-data-dir 是 `omitone-e2e-XXXX\profile`（父目录才是我们的那一枚），
 * 所以只比 basename 会漏 —— 与闸 1 后半「跑着的浏览器在孙层」是同一个形状的另一种问法。
 * ⚠️ 只认「完整的目录段」，不认子串：`D:\tmp\not-omitone-e2e-1` 里那串连字符前缀不是我们的台。
 *    命令行是外部输入，大小写不稳，所以这一段比 isOurs 放宽大小写（真源仍是同一份 PREFIXES）。
 */
function isOursPath(dirPath) {
  if (!dirPath) return false;
  var parts = String(dirPath).replace(/"/g, '').split(/[\\/]+/);
  for (var i = 0; i < parts.length; i++) {
    var seg = parts[i].toLowerCase();
    for (var j = 0; j < PREFIXES.length; j++) if (seg.indexOf(PREFIXES[j]) === 0) return true;
  }
  return false;
}

/**
 * 闸 1 的第二半：正在跑的那枚**在这枚目录里面**也要算「在跑」。
 * 沙盒的 --user-data-dir 是 `omitone-sandbox-XXXX\profile`（孙层），
 * 只比「等于」会漏掉它 —— 于是浏览器还在里面写，我们把整枚父目录删了。
 */
function runningUnder(realDir, running) {
  var want = realDir + '\\';
  for (var i = 0; i < running.length; i++) if (running[i].indexOf(want) === 0) return true;
  return false;
}

// —— 闸 1：哪几台浏览器正在跑 ——
function runningUserDataDirs() {
  var ps1 = path.join(__dirname, 'list-edge-user-data-dirs.ps1');
  if (!fs.existsSync(ps1)) fatal('找不到 ' + ps1 + ' —— 没有它就无法判断哪台在跑，本轮不删');
  var res = cp.spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], {
    encoding: 'utf8', timeout: 60000, windowsHide: true
  });
  if (res.error) fatal('PowerShell 起不来（' + res.error.message + '），读不到进程列表，本轮不删');
  if (res.status === 2) fatal('进程列表读不到（PowerShell 报错），「不知道哪台在跑」不等于「没在跑」，本轮不删');
  if (res.status !== 0) fatal('PowerShell 退出码 ' + res.status + '，本轮不删');
  return String(res.stdout || '').split(/\r?\n/).map(function (s) { return norm(s.trim()); }).filter(Boolean);
}

function dirSizeBytes(dir) {
  var total = 0;
  var stack = [dir];
  while (stack.length) {
    var cur = stack.pop();
    var entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { continue; }
    for (var i = 0; i < entries.length; i++) {
      var full = path.join(cur, entries[i].name);
      try {
        if (entries[i].isSymbolicLink()) continue;
        if (entries[i].isDirectory()) { stack.push(full); continue; }
        if (entries[i].isFile()) total += fs.statSync(full).size;
      } catch (e) {}
    }
  }
  return total;
}

function mb(bytes) { return (bytes / 1024 / 1024).toFixed(1); }

// —— 闸 3：有没有登录态 ——
function holdsLoginState(dir, note) {
  var cookieFile = path.join(dir, 'Default', 'Network', 'Cookies');
  var buf;
  try {
    if (!fs.existsSync(cookieFile)) return false;
    buf = fs.readFileSync(cookieFile);
  } catch (e) {
    // 读不动就当它有登录态（多半是正被占用）：宁可留着，不可删错
    note('  保留（Cookies 读不动，可能正被占用）：' + dir + ' —— ' + e.code);
    return true;
  }
  if (buf.indexOf(MIN_LOGIN) !== -1) {
    note('  保留（Cookies 里搜得到 chaoxing，这一枚有学习通登录态）：' + dir);
    return true;
  }
  return false;
}

/**
 * 把「临时目录里的一堆名字」过闸，分成可删 / 在跑 / 带登录态 / 判据写歪，
 * 外加剪贴板残片那一族（文件形状）的四格：可删 / 进程还在 / 问不到 / 形状不认。
 * 不退出 —— 所以 --selftest 能直接拿它逐闸对照（目录那一支也不写盘）。
 * 闸 4 只收集不裁决：命中多少条都由调用方决定怎么响（真跑要整轮不删）。
 * @param {string} tmpRoot @param {string[]} running @param {function} note @param {function} [probe] 注入的 pid 探针（只给自证用）
 */
function classify(tmpRoot, running, note, probe) {
  var out = {
    deletable: [], clipDel: [], inUse: 0, held: 0, violations: [], candidates: 0, candidateNames: [],
    clipAlive: 0, clipUnknown: 0, clipShape: 0, gone: 0, links: 0, junction: 0, other: 0
  };
  var parentWant = norm(tmpRoot);
  var names;
  try { names = fs.readdirSync(tmpRoot); } catch (e) { e.code = 'unreadable'; return out; }
  var candidates = [];
  for (var i = 0; i < names.length; i++) {
    if (!isOurs(names[i])) continue;
    var full = path.join(tmpRoot, names[i]);
    var st;
    // readdir 与 lstat 之间被别家收走：单独占一格，⛔ 混进「没东西可删」（§2 第 12 条）
    try { st = fs.lstatSync(full); } catch (e) { out.gone++; continue; }
    // 链一律不跟：跟过去等于把射程交到别人手上（那枚真目录可以在任何地方）
    if (st.isSymbolicLink()) { out.links++; note('  跳链，一枚都不动：' + full); continue; }
    // 闸 2：必须是临时目录的「直接子项」，realpath 后仍在临时目录之内（目录与文件同一道闸）
    var real = norm(full);
    if (real.indexOf(parentWant + '\\') !== 0 || real.slice(parentWant.length + 1).indexOf('\\') !== -1) {
      out.junction++;
      note('  跳过（不在临时目录直属层，形状不对）：' + full);
      continue;
    }
    // 闸 4：候选路径本身不许长成登录态的样子
    if (LOGIN_SHAPE.test(full)) { out.violations.push(full); continue; }
    // —— 文件那一支（批次 517 / 队列 #328）：剪贴板残片，原来那句「不是目录就跳」把整族吃掉了 ——
    if (!st.isDirectory()) {
      if (!st.isFile()) { out.other++; note('  跳过（既不是目录也不是普通文件）：' + full); continue; }
      var m = CLIP_SHAPE.exec(names[i]);
      if (!m) {
        out.clipShape++;
        note('  形状不认（前缀是我们这一族，名字对不上 <pid>-<ts>.txt）：只报不删 ' + full);
        continue;
      }
      var ps = pidState(Number(m[1]), probe);
      if (ps === 'alive') { out.clipAlive++; note('  写它的那枚进程还活着，不动：' + full); continue; }
      if (ps === 'unknown') { out.clipUnknown++; note('  问不到那枚 pid 的死活，不动：' + full); continue; }
      out.clipDel.push(full);
      continue;
    }
    // 闸 1：在跑的不碰
    if (running.indexOf(real) !== -1 || runningUnder(real, running)) { out.inUse++; note('  在跑，不动：' + full); continue; }
    candidates.push(full);
    out.candidateNames.push(names[i]);
  }
  out.candidates = candidates.length;
  for (var j = 0; j < candidates.length; j++) {
    if (holdsLoginState(candidates[j], note)) { out.held++; continue; }
    out.deletable.push(candidates[j]);
  }
  return out;
}

function driveAvail(p) {
  try {
    var s = fs.statfsSync ? fs.statfsSync(p) : null;
    if (!s) return null;
    return s.bavail * s.bsize;
  } catch (e) { return null; }
}

function main() {
  var opts = parseArgs(process.argv.slice(2));
  if (opts.selftest) return selfTest();
  var tmpRoot = fs.realpathSync(os.tmpdir());
  var running = runningUserDataDirs();
  logLine(opts, '临时目录：' + tmpRoot);
  logLine(opts, '正在跑的浏览器用户目录 ' + running.length + ' 枚（这些一律不动）');
  // 受保护那两枚落点只出声（批次 523 / 队列 #333）：干跑、真删、quiet 三条路都带同一串读数。
  var prot = protReadout();
  logLine(opts, prot);

  // 逐条「没动」的说明跟着 quiet 走：quiet 的口径是「只印一行结论」，
  // 而那一行结论本身已经带齐每一格的计数（缺哪格都点得出名），说明只是给人看的旁注。
  var res = classify(tmpRoot, running, function (t) { logLine(opts, t); });
  // 闸 4 命中 = 判据写歪（比如哪天有人把候选扩成整个 Default/），整轮不删
  if (res.violations.length) fatal('候选里混进了登录态路径（' + res.violations[0] + '），判据写歪了，本轮一枚都不删');

  var bytes = 0;
  if (opts.sizes) {
    for (var k = 0; k < res.deletable.length; k++) bytes += dirSizeBytes(res.deletable[k]);
    for (var kb = 0; kb < res.clipDel.length; kb++) {
      try { bytes += fs.statSync(res.clipDel[kb]).size; } catch (e) { res.gone++; }
    }
  }

  var before = driveAvail(tmpRoot);
  if (!opts.apply) {
    logLine(opts, '');
    logLine(opts, '干跑（没删任何东西）：可删 ' + res.deletable.length + ' 枚' +
      (opts.sizes ? '，合计 ' + mb(bytes) + ' MB' : '') +
      '；在跑 ' + res.inUse + ' 枚；带登录态被留 ' + res.held + ' 枚' + clipReadout(res, '会删'));
    if (res.deletable.length || res.clipDel.length) logLine(opts, '要真删就加 --apply');
    return;
  }

  var deleted = 0;
  var failed = 0;
  for (var m = 0; m < res.deletable.length; m++) {
    try {
      removeOne(res.deletable[m]);
      deleted++;
    } catch (e) {
      failed++;
      console.log('  删除失败（保留）：' + res.deletable[m] + ' —— ' + e.code);
    }
  }
  var clipDeleted = 0;
  var clipFailed = 0;
  for (var c = 0; c < res.clipDel.length; c++) {
    try {
      removeOne(res.clipDel[c]);
      clipDeleted++;
    } catch (e) {
      clipFailed++;
      console.log('  剪贴板残片删除失败（保留）：' + res.clipDel[c] + ' —— ' + e.code);
    }
  }
  var after = driveAvail(tmpRoot);
  console.log('临时 profile 清理：删 ' + deleted + ' 枚 / 失败 ' + failed + ' 枚 / 在跑没动 ' + res.inUse +
    ' 枚 / 带登录态留 ' + res.held + ' 枚' + clipReadout(res, '删', clipDeleted, clipFailed) +
    ' · 复核前消失 ' + res.gone + ' 枚 / 跳链 ' + res.links + ' 枚 / 跨层 ' + res.junction +
    ' 枚 / 不是目录也不是文件 ' + res.other + ' 枚' +
    (opts.sizes ? ' · 释放约 ' + mb(bytes) + ' MB' : '') +
    (before === null || after === null ? '' : '（盘上可用 ' + mb(before) + ' → ' + mb(after) + ' MB）') +
    ' · ' + prot);
  if (failed || clipFailed) process.exit(1);
}

/**
 * 剪贴板残片那一族的读数，干跑与真删共用同一串（两套印法各写一半 = 某一维只在另一维出现过）。
 * 五格各说一句，⛔ 谁也不许塌进「0 枚」那句里（AGENTS §2 第 12 条）：会删／失败／进程还在／问不到／形状不认。
 */
function clipReadout(res, verb, deleted, failed) {
  return ' · 剪贴板残片 ' + verb + ' ' + (deleted === null || deleted === undefined ? res.clipDel.length : deleted) +
    ' 枚' + (failed === null || failed === undefined ? '' : ' / 失败 ' + failed + ' 枚') +
    ' / 进程还在没动 ' + res.clipAlive + ' 枚 / 问不到没动 ' + res.clipUnknown +
    ' 枚 / 形状不认只报 ' + res.clipShape + ' 枚';
}

/**
 * 四道闸的对照表：造五枚假 profile，逐道要求「这一道拦住的那一枚必须被拦住、
 * 该放行的一枚不许被误拦」—— 否则这四条只是一段散文，没人知道它还灵不灵。
 * ⚠️ 每一枚只破一道闸：少任何一格对照，就说不清是哪道闸在承重（AGENTS §5）。
 */
function selfTest() {
  var scratchRaw = path.join(os.tmpdir(), 'omitone-e2e-selftest-' + process.pid);
  fs.mkdirSync(scratchRaw, { recursive: true });
  // realpath 要在建好之后：对不存在的目录调它会 ENOENT（而建它本来就是这一步的第一件事）
  var scratch = fs.realpathSync(scratchRaw);
  var notes = [];
  var note = function (t) { notes.push(t); };
  var results = [];
  var selfBad = false;

  function mkdirp(rel) { fs.mkdirSync(path.join(scratch, rel), { recursive: true }); }
  function touch(rel, text) {
    var full = path.join(scratch, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }

  try {
    // ① 干净的一枚：既不在跑也没登录态 —— 必须进可删
    mkdirp('omitone-e2e-clean');
    // ② 带登录态：Cookies 里有 chaoxing —— 必须被留（闸 3）
    touch('omitone-e2e-login/Default/Network/Cookies', 'x	chaoxing.com	abc');
    // ③ 名字不是我们这一族 —— 必须压根不进候选（闸 2 的前半）
    mkdirp('someone-elses-profile');
    // ④a 正在跑：--user-data-dir 指向孙层的 profile —— 父目录必须整枚不动（闸 1 后半）
    mkdirp('omitone-sandbox-running/profile');
    // ④b 正在跑：--user-data-dir 就是这一枚本身（e2e runner 的形状）—— 闸 1 前半
    mkdirp('omitone-e2e-running');
    // ⑤ 判据写歪的形状：目录名本身带着 Cookies —— 必须由 violations 接住（闸 4）
    mkdirp('omitone-e2e-Cookies');

    // ⑦~⑪ 剪贴板残片那一族（批次 517 / 队列 #328）：**文件**形状，
    //      原来那句「不是目录就跳」让这五枚连候选都进不了，第 33 号闸自然盯不到它。
    var CLIP_DEAD = 'omitone-e2e-clip-424242-1700000000000.txt';
    var CLIP_LIVE = 'omitone-e2e-clip-' + process.pid + '-1700000000001.txt';
    var CLIP_LOCK = 'omitone-e2e-clip-424243-1700000000003.txt';
    touch(CLIP_DEAD, '残片：写它的那枚进程早没了');
    touch(CLIP_LIVE, '残片：写它的就是自证这一发自己');
    touch(CLIP_LOCK, '残片：探针问不到（EPERM 那一形）');
    // 两枚"前缀对但形状不认"的：一枚 pid 段不是数字，一枚根本不是剪贴板那一族 ——
    // 这一格防的是「把整族放宽成任何普通文件」，所以两枚都必须只报不删。
    touch('omitone-e2e-clip-abc-1700000000002.txt', '形状不认：pid 那段不是数字');
    touch('omitone-e2e-stray.txt', '形状不认：前缀是我们这一族，名字不是剪贴板件');

    // 注入探针把三种答案摆齐再判路由：真探针的 EPERM 那一形在本机造不出来（造出来就是条看机器脸色的尺），
    // 而「写它的进程还活着」那一枚同时由**真探针**端到端量一次（见 ⑧ 的第二发 classify）。
    var fakeProbe = function (p) {
      if (p === process.pid) return;
      var err = new Error(p === 424243 ? 'EPERM' : 'ESRCH');
      err.code = p === 424243 ? 'EPERM' : 'ESRCH';
      throw err;
    };

    var running = [
      norm(path.join(scratch, 'omitone-sandbox-running', 'profile')),
      norm(path.join(scratch, 'omitone-e2e-running'))
    ];
    var res = classify(scratch, running, note);
    var names = res.deletable.map(function (p) { return path.basename(p); });

    function expect(label, ok, detail) {
      results.push({ label: label, ok: ok, detail: detail });
      console.log((ok ? '  [ok]   ' : '  [FAIL] ') + label + (ok ? '' : ' → ' + detail));
    }

    expect('①干净的一枚确实进了可删（不是四道闸把它一起挡了）',
      names.indexOf('omitone-e2e-clean') !== -1, '可删名单=' + JSON.stringify(names));
    expect('②Cookies 里搜得到 chaoxing 的那枚被留下（闸 3 承重）',
      names.indexOf('omitone-e2e-login') === -1 && res.held === 1,
      'held=' + res.held + ' 可删=' + JSON.stringify(names));
    // 候选按**名字**钉，不拍总数：我们这一族五枚进了闸，其中
    //   omitone-e2e-Cookies 被闸 4 摘走、omitone-sandbox-running 与 omitone-e2e-running 被闸 1 摘走，
    //   所以剩下的应当恰好是 clean + login 这两枚（③的判据与④⑤是同一批数据，互相咬合）。
    var expectedCandidates = ['omitone-e2e-clean', 'omitone-e2e-login'];
    var gotCandidates = res.candidateNames.slice().sort();
    expect('③不是我们这一族的一枚候选都没进，且进候选的恰好是 clean + login 这两枚（闸 2 承重）',
      gotCandidates.join() === expectedCandidates.join(),
      '应进候选=' + expectedCandidates.join() + ' 实进=' + gotCandidates.join());
    expect('④a 在跑的浏览器在孙层 profile 里，父目录整枚不动（闸 1 后半承重）',
      names.indexOf('omitone-sandbox-running') === -1,
      '可删=' + JSON.stringify(names) + ' inUse=' + res.inUse);
    expect('④b 在跑的浏览器就是这一枚本身，同样整枚不动（闸 1 前半承重，e2e runner 的形状）',
      names.indexOf('omitone-e2e-running') === -1,
      '可删=' + JSON.stringify(names) + ' inUse=' + res.inUse);
    // 两半各独立承重：只中一半会让 inUse 停在 1，所以总数也要钉住
    expect('④c 闸 1 的两半同时生效，在跑的总数恰好两枚（不是其中一半根本没跑到）',
      res.inUse === 2, 'inUse=' + res.inUse + ' 可删=' + JSON.stringify(names));
    expect('⑤候选路径自己带着 Cookies 字样时进 violations，而不是被当成可删（闸 4 承重）',
      res.violations.length === 1 && res.violations[0].indexOf('omitone-e2e-Cookies') !== -1,
      'violations=' + JSON.stringify(res.violations.map(function (p) { return path.basename(p); })));
    // violations 那一枚不许同时出现在可删里 —— 否则"整轮不删"那句没有内容，只是多印一行
    expect('⑥闸 4 命中时那一枚没被放进可删（violations 非空 → 调用方必须 FATAL，而不是"少删一枚"）',
      res.violations.length > 0 && res.deletable.indexOf(res.violations[0]) === -1,
      'violations=' + res.violations.length);

    // ---- ⑦~⑪ 剪贴板残片那一族（批次 517 / 队列 #328）----
    // res 走**真探针**（自证这一发自己的 pid 一定活着），res2 走注入探针（把 dead/alive/unknown 三格摆齐）。
    var res2 = classify(scratch, running, note, fakeProbe);
    var clipNames = res2.clipDel.map(function (p) { return path.basename(p); });
    var realClipNames = res.clipDel.map(function (p) { return path.basename(p); });
    expect('⑦ 探针说「进程早没了」的那一枚进了可删名单，且只有它一枚（手工入口从此认得文件形状）',
      clipNames.length === 1 && clipNames[0] === CLIP_DEAD, '可删=' + JSON.stringify(clipNames));
    expect('⑧ 「写它的进程还活着」那一枚：注入探针与真探针两发都不许列进可删（这一族的闸 1 替身）',
      clipNames.indexOf(CLIP_LIVE) === -1 && res2.clipAlive === 1 && realClipNames.indexOf(CLIP_LIVE) === -1,
      '注入可删=' + JSON.stringify(clipNames) + ' 注入alive=' + res2.clipAlive + ' 真探针可删=' + JSON.stringify(realClipNames));
    expect('⑨ 探针问不到（EPERM 那一形）单独占一格，⛔ 塌进可删（§2 第 12 条）',
      res2.clipUnknown === 1 && clipNames.indexOf(CLIP_LOCK) === -1,
      'unknown=' + res2.clipUnknown + ' 可删=' + JSON.stringify(clipNames));
    expect('⑩ 形状不认的两枚（pid 段不是数字 / 根本不是剪贴板件）只报不删，也不从目录那一支漏出去',
      res2.clipShape === 2 && clipNames.length === 1 && names.indexOf('omitone-e2e-stray.txt') === -1,
      'shape=' + res2.clipShape + ' 可删=' + JSON.stringify(clipNames) + ' 目录可删=' + JSON.stringify(names));
    // 删除腿必须是 main 用的同一枚 removeOne：只在名单里绿一次、真跑那一手从没执行，就是"看起来在清"
    var rmFail = null;
    try { res2.clipDel.forEach(removeOne); } catch (eRm) { rmFail = eRm.code; }
    var removedNow = res2.clipDel.filter(function (p) { return !fs.existsSync(p); }).length;
    var liveStillThere = fs.existsSync(path.join(scratch, CLIP_LIVE));
    expect('⑪ 真删走 main 同一发 removeOne：该没的盘上真没了、活着那枚还在（删除腿不是纸面）',
      rmFail === null && removedNow === res2.clipDel.length && liveStillThere,
      'rmFail=' + rmFail + ' removed=' + removedNow + '/' + res2.clipDel.length + ' 活的那枚还在=' + liveStillThere);

    // ---- ⑫~⑮ 受保护落点那一族（批次 523 / 队列 #333，裁定「只加出声」）----
    var pOk = 'protected-ok';
    touch(pOk + '/Default/History', 'x');
    touch(pOk + '/Default/Network/Cookies', 'chaoxing');   // 故意摆成登录态的形状：只出声的射程里它也只是读数
    var wOk = walkProtected(path.join(scratch, pOk));
    var wAbsent = walkProtected(path.join(scratch, 'protected-nope'));
    var fakeFs = {
      existsSync: function () { return true; },
      readdirSync: function () { var e = new Error('boom'); e.code = 'EPERM'; throw e; }
    };
    var wLock = walkProtected(path.join(scratch, pOk), fakeFs);
    expect('⑫ 量得到那一形三样都有（体积／枚数／最新时刻），且跑完盘上还在 —— 只出声不改删除腿',
      wOk.state === 'ok' && wOk.bytes > 0 && wOk.files === 2 && wOk.newestMs > 0 && fs.existsSync(path.join(scratch, pOk)),
      JSON.stringify({ state: wOk.state, bytes: wOk.bytes, files: wOk.files, dirs: wOk.dirs }));
    expect('⑬ 落点不在盘上必须落 absent、bytes 保持 -1，⛔ 塌进「0 MB／0 枚」（§2 第 12 条）',
      wAbsent.state === 'absent' && wAbsent.bytes === -1 && wAbsent.files === -1,
      JSON.stringify(wAbsent));
    expect('⑭ 顶层读不动（注入 EPERM 那一形）单独落 unreadable 且带成因，⛔ 读成「没有」',
      wLock.state === 'unreadable' && wLock.bytes === -1 && /EPERM/.test(wLock.why), JSON.stringify(wLock));
    var wLine = protReadout([{ label: 'ok台', r: wOk }, { label: 'no台', r: wAbsent }, { label: 'lock台', r: wLock }]);
    var wSegs = wLine.split(' ； ');
    expect('⑮ 三格共用同一串印法，且只有量到那一格印得出读数 —— absent／unreadable 两格一个 MB 字样都不许带（⛔ 印成 0.0 MB 就是"没量到"冒充"量到很小"）',
      wSegs.length === 3 && /MB/.test(wSegs[0]) && /最新 \d{4}-\d{2}-\d{2}T/.test(wSegs[0]) &&
      /盘上没有/.test(wSegs[1]) && !/MB/.test(wSegs[1]) && /零字节/.test(wSegs[1]) &&
      /读不出/.test(wSegs[2]) && !/MB/.test(wSegs[2]) && /EPERM/.test(wSegs[2]),
      JSON.stringify(wSegs));
    // 机器可读那一行（口径同名单自证的 PS1-SELFTEST）：第 33 号闸读这一行，不抄散文。
    console.log('CLIP-SELFTEST del=' + res2.clipDel.length + ' alive=' + res2.clipAlive +
      ' unknown=' + res2.clipUnknown + ' shape=' + res2.clipShape +
      ' removed=' + removedNow + ' keptalive=' + (liveStillThere ? 1 : 0) + ' realalive=' + res.clipAlive);
    console.log('PROT-SELFTEST state=' + wOk.state + ' bytes=' + wOk.bytes + ' files=' + wOk.files +
      ' newestiso=' + (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(localIso(wOk.newestMs)) ? 1 : 0) +
      ' absentbytes=' + wAbsent.bytes + ' lockwhy=' + (/EPERM/.test(wLock.why) ? 1 : 0) +
      ' stillThere=' + (fs.existsSync(path.join(scratch, pOk)) ? 1 : 0) +
      ' linecells=' + (protReadout([{ label: 'ok台', r: wOk }, { label: 'no台', r: wAbsent }, { label: 'lock台', r: wLock }]).split(' ； ').length));


    var bad = results.filter(function (r) { return !r.ok; });
    console.log('自检：' + (results.length - bad.length) + ' / ' + results.length +
      ' 格通过（假 profile 六枚 + 剪贴板残片五枚 + 受保护落点三枚，逐闸对照，闸 1 的两半各一格）');
    if (bad.length) {
      bad.forEach(function (b) { console.log('  未通过：' + b.label + ' —— ' + b.detail); });
      selfBad = true;
    }
  } finally {
    // ⚠️ 退出码必须在清理**之后**才决定：process.exit 不会跑 finally（AGENTS §5 实测踩过），
    //    写在 try 里就会把 scratch 那五枚假 profile 永久留在临时目录 —— 这工具本来是省盘子的。
    try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }); }
    catch (e) { console.log('  ⚠️ 自检临时目录没删掉，手动可删：' + scratch + '（' + e.code + '）'); }
  }
  if (selfBad) process.exit(1);
}

if (require.main === module) main();
module.exports = { classify: classify, isOurs: isOurs, isOursPath: isOursPath, runningUnder: runningUnder, norm: norm, pidState: pidState, removeOne: removeOne, PREFIXES: PREFIXES, CLIP_SHAPE: CLIP_SHAPE };
