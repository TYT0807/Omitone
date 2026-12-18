#!/usr/bin/env node
/* audit-ring-restated.js —— 核「运行日志环有多少条」这个数字，凡是**用现在时**说它的地方，是不是还等于真源。
 *
 * 为什么要这一条（2026-12-16，批次 402 / 队列 #205）：
 *   `runtime-log-store.js` 里那枚 `var RING_MAX` 在 2026-12-08（`108c01c`）由 200 提到 1200，
 *   那一发同步了它身边的 6 份文档，**没同步到别处**：批次 395 普查量回 19 枚复述点，其中 12 枚
 *   是一般现在时的错数（`README.md`／`docs/DEVELOPER.md`／`tools/browser-e2e.js`／`tools/integration-test.js`）。
 *   本轮动笔前现扫，`docs/DEVELOPER.md:166` 那句「最近 200 条」**还在** —— 也就是说
 *   "改真源那一发只改了自己身边"这一族**在同一个文件上又复发了**。
 *   而这一族一条测试都不会红：判据、日志、沙盒全绿，只有照文档理解现场的人被引到错方向
 *   （以为证据窗只有十几分钟）。
 *
 * 判据口径（**故意只做三件事**，放宽就误报）：
 *   ① 真源只认 `runtime-log-store.js` 里那一行 `var RING_MAX = <正整数>;`，**每次跑都从盘上读回来**
 *      —— 抄一个 1200 进门禁，就是把尺钉死在今天这个数字上，下次扩容它立刻变成假红的来源。
 *      读不到／认出多处／不是正整数一律走 `truth-unreadable`（§2 #12：不知道 ≠ 没问题）。
 *   ② 只判**容量断言**，不判环内观测条数：「环内 4 条」「200 条里 196 条」是现场读数，
 *      「环只有 200 条」「200 条的日志环」才是对今天做承诺。形状表见 `SHAPES`。
 *   ③ 数不等于真源时，先看**史实掩码**：同一行或同一段（连续非空行）里出现
 *      「当时／按史实／旧口径／批次 N／现场实测／2026-11-13／真源／现读」等，算引述、不算承诺。
 *      掩码必须能落在**上一行**：`src/page/40-media.js` 那几枚复述点整段压在
 *      「现场实测（2026-11-13，…）」底下，逐行判会把批次 395 立好的史实句读成假红。
 *
 * 三面分工（不是豁免，是口径）：
 *   - **台账面**（`CHANGELOG.md` / `HANDOVER.md` / `docs/AGENTS-why.md`）：append-only 的史实记录，
 *     回改就是把史实抹掉（AGENTS §4 末、§7 同族）——**只登记计数、不判红**。
 *   - **构建产物**（`page.js`）：由 `src/page/` 片段拼接而来，复述点在片段里判；判产物会逼着
 *     跑 `npm run concat` 才能消红，而那是发版动作、不是文档动作。
 *   - 其余跟踪文件 = **活面**，判。
 *
 * 不核什么：
 *   - 「上限 32 枚」（`tabStudyMemory`）、「上限 40 条」（弹窗打印）这类**不带环族名词**的数字 ——
 *     那是别的常数，各由自己的尺管（`audit-switch-budget.js` 第 30 项、`audit-course-probe-claims.js` 第 31 项）。
 *     跨族误报会把人训练成忽略这把尺（批次 97 撞过的形状，判据同 `audit-switch-budget.js` 自证 ⑫）。
 *   - 环**怎么裁**（字节预算、单条超大也不掏空）属行为，不在数字对账这一格。
 *
 * 用法：
 *   node tools/audit-ring-restated.js            # 核真仓，违纪退出 1，读不出退出 2
 *   node tools/audit-ring-restated.js --json     # 同上，机器可读
 *   node tools/audit-ring-restated.js --selftest # 十三格纯内存对照，不过退出 3
 */
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var ROOT = path.resolve(__dirname, '..');
var TRUTH_FILE = 'runtime-log-store.js';
var TRUTH_RE = /var\s+RING_MAX\s*=\s*(\d+)\s*;/g;

// 台账面／构建产物（口径见头注"三面分工"）
var HIST_FACES = ['CHANGELOG.md', 'HANDOVER.md', 'docs/AGENTS-why.md'];
var BUILD_PRODUCTS = ['page.js'];
var SCAN_EXT = /\.(js|cjs|mjs|md|html|css|json|expr|txt)$/i;

// 环族名词：数字必须与它**邻近同现**才算"在说这一件事"（裸「日志」不算 —— 那是任何一本日志）
var RING_RX = /环形缓冲|环形日志|日志缓冲|日志环|运行日志|runtimeLogs|证据窗|证据环|缓冲区|缓冲|环/g;
// 数字右侧紧贴这些词 ⇒ 那句在拿容量说话（例句里 N 就是那个数：「N 条环形日志」「N 条的环」）
var AFTER_RX = /^\s*(?:的|整份|同一份)?\s*(环形缓冲|环形日志|日志环|证据窗|证据环|缓冲区|缓冲|环)/;
// 容量 cues：只有／共／上限／最近… 紧贴数字左侧。
// ⚠️ **裸「只」不在这里**：`判据要同时钉「环里只 1 条」` 说的是"环里只剩一条"（现场读数），
//    而 `runtimeLogs 只有 N 格` 说的是容量。差一个字，方向相反 —— 收裸「只」会把测试判据读成假红。
//    「环只 N 条」那一型由 C 型接住（环 + ≤2 字 + 数字），不必放宽这一侧。
var CUE_RX = /(?:只有|一共|共|上限|容量|预算|保留|最近|最后)\s*[^\d]{0,3}$/;
var NUM_MEAS_RX = /(\d+)\s*(条|格|枚)/g;
var SHAPE_IDS = ['A-cue+环名', 'B-数后紧贴环名', 'C-环名紧贴数前'];

// 史实掩码：出现即算"引述"，不算"对今天做承诺"
var MASK = /当时|按史实|旧口径|旧那句|旧那枚|旧写法|旧注释|旧版|旧那一份|已作废|作废|历史|那一轮|那一环|那一份|早已|现场实测|实测|现读|真源|出口句|今天|批次\s*\d|20\d\d-\d\d-\d\d|grep\s+-n/;

var BLOCK_BACK = 12;   // 掩码向前最多看 12 行（同一段注释），向后 2 行
var BLOCK_FWD = 2;

function readText(rel, base) {
  return fs.readFileSync(path.join(base || ROOT, rel), 'utf8');
}

/** ① 真源从盘上读回。读不出不返回 0，交 null 让调用方走单独那一格。 */
function truthFromSource(text) {
  if (!text) return null;
  TRUTH_RE.lastIndex = 0;
  var seen = [];
  var m;
  while ((m = TRUTH_RE.exec(text))) {
    var n = Number(m[1]);
    if (!(n > 0)) continue;
    if (seen.indexOf(n) < 0) seen.push(n);
  }
  if (seen.length !== 1) return null;   // 0 枚＝没读到；2 枚以上＝同一份文件里两个数，不知哪个承重
  return seen[0];
}

/** 把文件切成"段"（连续非空行），供掩码跨行回看 */
function blocksOf(lines) {
  var out = [];
  var start = -1;
  for (var i = 0; i < lines.length; i++) {
    var blank = /^\s*$/.test(lines[i]);
    if (!blank && start < 0) start = i;
    if ((blank || i === lines.length - 1) && start >= 0) {
      out.push([start, blank ? i - 1 : i]);
      start = -1;
    }
  }
  return out;
}

function blockOf(blocks, ln) {
  for (var i = 0; i < blocks.length; i++) if (ln >= blocks[i][0] && ln <= blocks[i][1]) return blocks[i];
  return null;
}

/** 行内所有环族名词的起点位置（用 exec 走，`test` 配 `g` 会跳 lastIndex） */
function ringHits(line) {
  var re = new RegExp(RING_RX.source, 'g');
  var out = [];
  var m;
  while ((m = re.exec(line))) {
    out.push({ at: m.index, word: m[0] });
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out;
}

/**
 * ②③ 对一份文件抽容量复述点。
 * 三型判据（任一成立才算容量断言，见头注②）：
 *   A 数字左侧紧贴容量 cue（只／共／上限／最近…），且这一行有环族名词；
 *   B 量词右侧紧贴环族名词（「N 条环形日志」「N 条的环」）；
 *   C 环族名词右侧 ≤2 字就是数字（「环 N 条」「缓冲只有 N 格」）——
 *     中间夹「内／里」以外的一律不算，而 **夹「内」必须同时有 A 型 cue** 才认：
 *     「环内 4 条」是现场读数、不是容量承诺，把它判成承诺就是一把误报尺。
 * @returns {{claims:Array, masked:number, bad:Array}}
 */
function scanText(file, text, truth) {
  var lines = String(text).split(/\r?\n/);
  var blocks = blocksOf(lines);
  var seenKey = {};
  var claims = [];
  var bad = [];
  var masked = 0;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var nouns = ringHits(line);
    if (!nouns.length) continue;
    NUM_MEAS_RX.lastIndex = 0;
    var m;
    while ((m = NUM_MEAS_RX.exec(line))) {
      var num = Number(m[1]);
      var after = line.slice(m.index + m[0].length, m.index + m[0].length + 10);
      var before = line.slice(Math.max(0, m.index - 14), m.index);
      var shape = null;
      if (CUE_RX.test(before)) shape = SHAPE_IDS[0];
      else if (AFTER_RX.test(after)) shape = SHAPE_IDS[1];
      else {
        for (var k = 0; k < nouns.length; k++) {
          var gap = line.slice(nouns[k].at + nouns[k].word.length, m.index);
          if (m.index < nouns[k].at) continue;
          if (gap.length > 2) continue;
          if (/^\s*(内|里)\s*$/.test(gap) && !CUE_RX.test(before)) continue;
          shape = SHAPE_IDS[2];
          break;
        }
      }
      if (!shape) continue;
      var key = file + ':' + (i + 1) + ':' + num;
      if (seenKey[key]) continue;
      seenKey[key] = true;
      var b = blockOf(blocks, i);
      var lo = b ? Math.max(b[0], i - BLOCK_BACK) : Math.max(0, i - BLOCK_BACK);
      var hi = b ? Math.min(b[1], i + BLOCK_FWD) : Math.min(lines.length - 1, i + BLOCK_FWD);
      var window = lines.slice(lo, hi + 1).join('\n');
      var isMasked = MASK.test(line) || MASK.test(window);
      claims.push({ file: file, line: i + 1, shape: shape, num: num, masked: isMasked, text: line.trim().slice(0, 120) });
      if (isMasked) masked++;
      else if (num !== truth) bad.push({ file: file, line: i + 1, num: num, shape: shape, text: line.trim().slice(0, 120) });
    }
  }
  return { claims: claims, masked: masked, bad: bad };
}

function faceOf(file) {
  if (HIST_FACES.indexOf(file) >= 0) return 'hist';
  if (BUILD_PRODUCTS.indexOf(file) >= 0) return 'build';
  return 'live';
}

/**
 * 全场对账。
 * @param {{files:Object, truth:number|null, scopeReadable:boolean}} opts  files＝{ 相对路径: 内容 }
 */
function auditFiles(opts) {
  var problems = [];
  var warnings = [];
  var files = opts.files || {};
  var truth = opts.truth;
  var names = Object.keys(files);
  var state = 'ok';

  if (!opts.scopeReadable) {
    return { ok: false, state: 'scope-unreadable', problems: ['扫描面读不出（跟踪清单拿不到）—— 没有名单就没有证人，不许把"不知道"读成"没问题"'], warnings: [], truth: truth, claims: [], masked: 0, bad: [], hist: 0, build: 0, files: 0, faces: 0 };
  }
  if (truth === null || truth === undefined) {
    return { ok: false, state: 'truth-unreadable', problems: ['真源那一行 `var RING_MAX = <正整数>;` 从 ' + TRUTH_FILE + ' 读不回来（0 枚或多枚/非正整数）—— 尺没有基准，单独占一格，不许塌进"没有复述点"'], warnings: [], truth: null, claims: [], masked: 0, bad: [], hist: 0, build: 0, files: names.length, faces: 0 };
  }
  if (!names.length) {
    return { ok: false, state: 'scope-empty', problems: ['扫描面一枚文件都没拿到 —— 尺扫的是空气，"全绿"没有内容（§5 空尺）'], warnings: [], truth: truth, claims: [], masked: 0, bad: [], hist: 0, build: 0, files: 0, faces: 0 };
  }

  var claims = [], bad = [], masked = 0, histClaims = 0, buildClaims = 0;
  var liveFilesWithClaim = {};
  names.forEach(function (f) {
    var r = scanText(f, files[f], truth);
    var face = faceOf(f);
    if (face === 'hist') histClaims += r.claims.length;
    else if (face === 'build') buildClaims += r.claims.length;
    claims = claims.concat(r.claims);
    masked += r.masked;
    if (face === 'live') {
      bad = bad.concat(r.bad);
      r.claims.forEach(function (c) { liveFilesWithClaim[c.file] = true; });
    }
  });

  if (bad.length) {
    state = 'violation';
    bad.forEach(function (b) {
      problems.push(b.file + ':' + b.line + ' 用现在时把环容量写成 ' + b.num + ' 条，真源是 ' + truth +
        '（' + b.shape + '）：「' + b.text + '」');
    });
    problems.push('改法只有两种：把那个数换成真源、或干脆把数删掉改成出口句（`容量真源现读 grep -n "var RING_MAX" ' + TRUTH_FILE + '`）；' +
      '确实是"当时的数"就补史实掩码（当时／按史实／批次 N／现场实测／日期）。**不许改真源、不许放宽掩码表。**');
  }
  // 卫生格：一把永远扫不到的尺比没有尺更糟。活面一枚复述点都没有 ⇒ 句式被整体改写或正则失效。
  if (!Object.keys(liveFilesWithClaim).length) {
    state = bad.length ? state : 'no-claim';
    problems.push('活面一处容量复述都没扫到（真源 ' + truth + ' 读得回来、扫了 ' + names.length + ' 份）—— ' +
      '要么那些句子被整体改写成了别的说法（那 `SHAPES` 得跟上），要么这三型句式被改坏了。' +
      '这一格红不是"没问题"，是"这把尺现在没有证人"（§5 批次 315）');
  } else if (Object.keys(liveFilesWithClaim).length < 2 && !bad.length) {
    warnings.push('活面只有 ' + Object.keys(liveFilesWithClaim).length + ' 份文件带容量复述（' +
      Object.keys(liveFilesWithClaim).join(' / ') + '）—— 射程薄成这样通常意味着句式在往"出口句"迁移，盯一下别迁成一把空尺');
  }

  return {
    ok: problems.length === 0, state: state, problems: problems, warnings: warnings, truth: truth,
    claims: claims, masked: masked, bad: bad, hist: histClaims, build: buildClaims,
    files: names.length, faces: Object.keys(liveFilesWithClaim).length
  };
}

/** 读真仓：跟踪清单 + 真源。任何一环拿不到都在返回值里点名，不抛。 */
function readRealScope() {
  var out = { scopeReadable: false, files: {}, truth: null, truthReadable: false, note: '' };
  var listed = '';
  try {
    listed = cp.execSync('git ls-files', { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    out.note = 'git ls-files 失败：' + String((e && e.message) || e).slice(0, 80);
    return out;
  }
  var names = String(listed).split(/\r?\n/).filter(Boolean).filter(function (f) { return SCAN_EXT.test(f); });
  if (!names.length) {
    out.note = '跟踪清单里没有可扫的文本文件（那枚扩展名口径该现读，别当"没有东西要扫"）';
    return out;
  }
  out.scopeReadable = true;
  names.forEach(function (f) {
    try { out.files[f] = readText(f); } catch (e) { out.files[f] = ''; out.note = (out.note ? out.note + '；' : '') + f + ' 读不出'; }
  });
  var truthText = '';
  try { truthText = readText(TRUTH_FILE); } catch (e) { truthText = ''; }
  out.truth = truthFromSource(truthText);
  out.truthReadable = out.truth !== null;
  return out;
}

function report(res, asJson) {
  if (asJson) {
    console.log(JSON.stringify({
      state: res.state, truth: res.truth, files: res.files, faces: res.faces, claims: res.claims.length,
      masked: res.masked, hist: res.hist, build: res.build, bad: res.bad.length,
      problems: res.problems, warnings: res.warnings
    }));
  }
  console.log('RING-RESTATE state=' + res.state + ' truth=' + (res.truth === null ? 'unreadable' : res.truth) +
    ' scope=' + res.files + ' liveFaces=' + res.faces + ' claims=' + res.claims.length +
    ' masked=' + res.masked + ' histFace=' + res.hist + ' buildFace=' + res.build + ' bad=' + res.bad.length);
  if (res.bad.length) {
    console.log('活面现在时错数 ' + res.bad.length + ' 枚：');
    res.bad.slice(0, 20).forEach(function (b) {
      console.log('  ' + b.file + ':' + b.line + ' 写 ' + b.num + ' 条（真源 ' + res.truth + '）「' + b.text + '」');
    });
    if (res.bad.length > 20) console.log('  …另有 ' + (res.bad.length - 20) + ' 枚（--json 里全在）');
  }
  res.warnings.forEach(function (w) { console.log('  [warn] ' + w); });
}

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) {
    var ok = selftest();
    process.exit(ok ? 0 : 3);
  }
  var sc = readRealScope();
  var res = auditFiles({ files: sc.files, truth: sc.truth, scopeReadable: sc.scopeReadable });
  report(res, argv.indexOf('--json') >= 0);
  if (res.state === 'ok') {
    console.log('容量复述对账通过：活面 ' + res.faces + ' 份带复述点，等值或带掩码共 ' + res.claims.length + ' 枚（台账面另计 ' + res.hist + ' 枚、构建产物另计 ' + res.build + ' 枚）');
    return;
  }
  console.log(res.problems.join('\n'));
  if (!res.ok || res.state !== 'violation') process.exitCode = (res.state === 'truth-unreadable' || res.state === 'scope-unreadable' || res.state === 'scope-empty') ? 2 : 1;
  else process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// 逐格对照（纯内存，不碰盘）
// ---------------------------------------------------------------------------
var LIMIT = 1200;

function cleanFixture() {
  return {
    'README.md': '扩展里那份日志是**环形缓冲**（容量真源现读 `grep -n "var RING_MAX" runtime-log-store.js`，今天 = 1200 条），所以刷屏等于缩短证据窗：批次 37 那一轮容量还是 **200 条**。\n' +
      '\n' +
      '**完整日志**在 popup →「查看日志」（`chrome.storage.local.runtimeLogs`，最近 1200 条）；\n',
    // ⚠️ 这句刻意避开掩码词表里的「历史」二字 —— 带上它这一格就测不出"现在时错数要红"了。
    'docs/DEVELOPER.md': '查那本日志环要打开弹窗 →「查看日志」（最近 1200 条）；\n',
    'src/page/40-media.js': '    // 现场实测（2026-11-13，用户挂着刷课，CDP 9334）：\n' +
      '    // 这一对每秒两条，整份 200 条环形日志的 **81%**（证据窗只剩约 100 秒）\n' +
      '    var x = 1;\n',
    'CHANGELOG.md': '⚠️ **环形缓冲只有 200 条**：这一轮跑得飞快。\n'
  };
}

function mutate(files, from, to) {
  var out = {};
  Object.keys(files).forEach(function (k) { out[k] = files[k].split(from).join(to); });
  return out;
}

// 反例格（台账面／构建产物／观测条数／别的常数）必须带**一枚在场证人**：
// 没有证人就撞进卫生格（活面一处复述都没扫到），那一格的 ok=false 测的就不是本意了。
// 证人是一句"等于真源的活面复述"，所以它既是上膛的证据，也是 `claims` 里唯一该出现的那枚。
function withWitness(extra) {
  var out = {
    'src/page/40-media.js': '    // 运行日志是环形缓冲，最近 1200 条；再往后写就挤掉真事。\n',
    'README.md': '扩展里那本日志环只留最近 1200 条，刷屏等于缩短证据窗。\n'
  };
  Object.keys(extra).forEach(function (k) { out[k] = extra[k]; });
  return out;
}
var WITNESS_CLAIMS = 2;   // 证人本身贡献的复述点数（每份文件一枚）
var WITNESS_FACES = 2;    // 带复述点的活面文件数（低于 2 会出射程过薄的告警）

function selftest() {
  var cases = [];
  var okAll = true;
  function record(label, cond, detail) {
    cases.push({ label: label, pass: !!cond, detail: detail || '' });
    if (!cond) okAll = false;
  }
  function run(mut, truth) {
    var f = mut || cleanFixture();
    return auditFiles({ files: f, truth: truth === undefined ? LIMIT : truth, scopeReadable: true });
  }

  var clean = run();
  record('干净夹具 0 红', clean.ok && clean.bad.length === 0, clean.problems.join(' | ') + ' / bad=' + clean.bad.length);
  record('真源从盘上读回 1200', truthFromSource('  var RING_MAX = 1200;\n  var kept = logs.length > RING_MAX ? 1 : 2;\n') === 1200,
    '读到 ' + truthFromSource('  var RING_MAX = 1200;\n'));

  var twoTruth = auditFiles({ files: cleanFixture(), truth: null, scopeReadable: true });
  record('真源读不出要单独一格（不许塌成"没有复述点"）', !twoTruth.ok && twoTruth.state === 'truth-unreadable', twoTruth.state + ' / ' + twoTruth.problems.join(' | '));
  record('真源两枚互不相同也算读不出', truthFromSource('var RING_MAX = 1200;\nvar RING_MAX = 900;\n') === null, '读出 ' + truthFromSource('var RING_MAX = 1200;\nvar RING_MAX = 900;\n'));

  var stale = run(mutate(cleanFixture(), '最近 1200 条', '最近 200 条'));
  record('活面用现在时写 200 条要红', !stale.ok && stale.state === 'violation' &&
    stale.bad.some(function (b) { return /docs\/DEVELOPER\.md/.test(b.file); }),
    stale.state + ' / bad=' + stale.bad.length);

  var maskedLine = run(mutate(cleanFixture(), '批次 37 那一轮容量还是 **200 条**', '当时容量还是 **200 条**'));
  record('同行带史实掩码（当时）要豁免', maskedLine.ok && maskedLine.masked > 0, 'masked=' + maskedLine.masked + ' / ' + maskedLine.problems.join(' | '));

  var maskAbove = auditFiles({
    files: { 'src/page/62-tasks-run.js': '      // 现场实测（2026-11-14，`.workbuddy/field-ring59.txt`）：\n' +
      '      // 这句话 896 秒里打了 **62 条 = 200 条环的 31%**\n' },
    truth: LIMIT, scopeReadable: true
  });
  record('掩码落在同一段的上一行也算（逐行判会把史实句读成假红）', maskAbove.ok && maskAbove.masked === 1,
    'ok=' + maskAbove.ok + ' masked=' + maskAbove.masked + ' bad=' + maskAbove.bad.length);

  var hist = auditFiles({
    files: withWitness({ 'CHANGELOG.md': '⚠️ **环形缓冲只有 200 条**：这一轮跑得飞快（没有任何掩码）。\n' }),   // 夹具：真源现读 `grep -n "var RING_MAX" runtime-log-store.js`，这里要的就是那枚错数
    truth: LIMIT, scopeReadable: true
  });
  record('台账面只登记不判（append-only 不许回改）',
    hist.ok && hist.hist === 1 && hist.bad.length === 0 && hist.faces === WITNESS_FACES &&
    hist.claims.length === WITNESS_CLAIMS + 1,
    'ok=' + hist.ok + ' hist=' + hist.hist + ' faces=' + hist.faces + ' bad=' + hist.bad.length + ' / ' + hist.problems.join(' | '));

  var build = auditFiles({
    files: withWitness({ 'page.js': '  // 环形缓冲只有 200 格\n' }),   // 夹具同上：这一格证的是「产物还写旧数、片段没改」，不是容量承诺（真源见上一行）
    truth: LIMIT, scopeReadable: true
  });
  record('构建产物只计数、判的是片段',
    build.ok && build.build === 1 && build.bad.length === 0 &&
    build.claims.length === WITNESS_CLAIMS + 1,
    'ok=' + build.ok + ' build=' + build.build + ' bad=' + build.bad.length + ' / ' + build.problems.join(' | '));

  var observed = auditFiles({
    files: withWitness({ 'docs/field-notes.md': '现场只读巡更：环内 4 条 `warn search job`，200 条里 196 条是同一句（那是现场读数，不是容量）。\n' }),
    truth: LIMIT, scopeReadable: true
  });
  record('环内观测条数不许当成容量断言（误报会把人训练成忽略这把尺）',
    observed.ok && observed.claims.length === WITNESS_CLAIMS && observed.bad.length === 0,
    'claims=' + observed.claims.length + ' bad=' + observed.bad.length + ' / ' + observed.problems.join(' | '));

  var neighbor = auditFiles({
    files: withWitness({ 'src/page/60-tasks-detect.js': '    // 按 `tabId` 存（`tabStudyMemory`，30 分钟窗口，上限 32 枚、超限按最旧丢）。\n' +
      '    // 单次连续刷课最多换 30 门，一轮最多问 40 门。\n' }),
    truth: LIMIT, scopeReadable: true
  });
  record('别的常数（枚数上限／换课门数）不许被抓成环容量',
    neighbor.ok && neighbor.claims.length === WITNESS_CLAIMS && neighbor.bad.length === 0,
    'claims=' + neighbor.claims.length + ' / ' + neighbor.problems.join(' | '));

  var noClaim = auditFiles({
    files: { 'README.md': '这里只说"日志留得更久了"，一个数都不写。\n', 'src/page/40-media.js': 'var a = 1;\n' },
    truth: LIMIT, scopeReadable: true
  });
  record('一处都没扫到要红（防正则失效）', !noClaim.ok && noClaim.state === 'no-claim', noClaim.state + ' / ' + noClaim.problems.join(' | '));

  var noScope = auditFiles({ files: {}, truth: LIMIT, scopeReadable: true });
  record('扫描面为空要红（扫空气不算通过）', !noScope.ok && noScope.state === 'scope-empty', noScope.state);
  var unreadableScope = auditFiles({ files: {}, truth: LIMIT, scopeReadable: false });
  record('扫描面读不出要红且不等于"没东西扫"', !unreadableScope.ok && unreadableScope.state === 'scope-unreadable', unreadableScope.state);

  cases.forEach(function (c) { console.log((c.pass ? '  [ok]  ' : '  [FAIL] ') + c.label + (c.detail && !c.pass ? ' —— ' + c.detail : '')); });
  console.log(okAll ? '自测通过（共 ' + cases.length + ' 格）' : '自测失败（' + cases.filter(function (c) { return !c.pass; }).length + ' 格红）');
  return okAll;
}

if (require.main === module) main();

module.exports = {
  NAME: '运行日志环容量复述对账',
  TRUTH_FILE: TRUTH_FILE,
  HIST_FACES: HIST_FACES,
  BUILD_PRODUCTS: BUILD_PRODUCTS,
  SHAPES: SHAPE_IDS,
  RING_SRC: RING_RX.source,
  MASK: MASK,
  truthFromSource: truthFromSource,
  scanText: scanText,
  faceOf: faceOf,
  auditFiles: auditFiles,
  readRealScope: readRealScope,
  cleanFixture: cleanFixture,
  mutate: mutate,
  selftest: selftest
};
