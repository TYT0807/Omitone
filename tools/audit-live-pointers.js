#!/usr/bin/env node
/* audit-live-pointers.js —— 核「讲工序的那三页」里的代码行号指针有没有被写死（批次 313，队列 #116）。
 *
 * 为什么要这一条：
 *   队列 #116 让给「活指针面」立尺。三轮取证（批次 307 / 308 / 311）已经反复量到同一件事：
 *   `文件:行号` 这种引用**只要它上面插进一行就漂**，而漂移不报错、不留日志 ——
 *   批次 308 就把 `CHANGELOG.md:35` 顶成了 `:72`，批次 311 现场那批读数里 6 处指向的位置根本不是那句话。
 *   本轮起手先只做只读普查（`.workbuddy/probe313m-live.js`，跑完即删）：三页共 **9 枚**指针，
 *   其中 **1 枚**指向代码文件（`src/page/30-log.js:364`，那是 §5 里「假引用」那一格举的反例）。
 *
 * 判据为什么只剩「写死 = 违纪」这一格（**三族语义尺都是量过才放弃的，不是拍的**）：
 *   ① **引句回读**（反引号里那段字面必须在点名文件里逐字出现）：全仓 1153 处里 **740 处当场假红（64%）** ——
 *      「最近的左侧文件名」这套归因会把命令、路径、散文一起拖进来。放弃立尺（`.workbuddy/probe313k-anchor.out`）。
 *   ② **引句在目标里**（行号那一行必须含句子里的引号短语）：33 处里 **22 处误报（67%）**，
 *      因为绝大多数指针根本没带引句。放弃（`.workbuddy/probe313l-rule.out`）。
 *   ③ **行号越界**（号 > 目标行数）：三页 9 枚**一枚都不越界**，连本轮修掉的那批烂指针也不越界 ——
 *      它们指向的 `docs/manual.html` 有 2277 行，写死的 753 / 769 / 1022 全都「在范围内」。
 *      所以越界只能当附带的一格（它抓「文件被删短」那一族），**抓不住漂移本身**。
 *   ⇒ 能钉住的只有纪律：**讲工序的页上，指向代码文件的行号必须要么现读、要么写成历史**。
 *      这正是批次 309 起 §5 那句「改用引句锚，不再写行号」的机器面。
 *
 * 判据口径（**故意做窄**，同 §5「会误报的守卫和没有守卫一样害人」）：
 *   ① 只扫三页「活指针面」：`AGENTS.md`、`tools/README.md`、`src/page/README.md`。
 *      `CHANGELOG.md` 与 `HANDOVER.md` 不在名单里 —— 那是台账，按史实不回改（§4 末），
 *      把它们拖进来等于把每一轮的历史读数判成违纪。
 *   ② 只认**反引号片段之内**的形状（`src/page/30-log.js:364` 或裸的 `:364`），散文里的「364 行」不算引用；
 *      围栏代码块整段跳过（那是命令实录，不是承诺）。
 *   ③ 只判**代码文件**（`.js` / `.cjs` / `.mjs` / `.ts`）的指针。文档目标（`notes/*.md`、`*.html`）天生出界 ——
 *      量过：把它们一起判就是 ① 那 64% 误报的来源。
 *   ④ 裸 `:NNN` 按「同一行里左侧最近的那枚带扩展名文件」归因；归因不到只计数、不判（宁缺毋滥）。
 *   ⑤ 目标读不到时分三格，谁都不许塌进谁：**未跟踪**（在 `.gitignore` 区，换台机器压根没这页）→ 只告警；
 *      **已跟踪却读不到** → 红（真断链）；**git 读不出** → 红「没能比」（§2 #12：不知道不是没事）。
 *
 * ⚠️ 故意不当掩码的那几个词（每一枚都在三页上大量出现，认了这把尺就空心）：
 *   `实测` / `现场` / `量过` / `读数` —— 批次 311 现场那枚裸指针就写着「实测 :364」，
 *   写没写这些词跟那个号对不对**没有关系**。认的只有：`现读` / `号现读` / `号不写死` / `号早漂` / `grep -n`
 *   （出口句：教人把号问回来），以及 `当时` / `按史实` / `旧那句` / `旧口径` / `已作废` / `作废` / `叫停`
 *   / `改口` / `顶成了` / `历史` / `举例` / `反例` / `早漂`（历史句：明说自己引的是旧数）。
 *
 * 用法：
 *   node tools/audit-live-pointers.js            # 核盘上那三页，有问题退出 1
 *   node tools/audit-live-pointers.js --json     # 同上，机器可读
 *   node tools/audit-live-pointers.js --report   # 把识别到的每一枚指针原样列出来（只读，不改判据）
 *   node tools/audit-live-pointers.js --selftest # 逐格自证（纯内存，一个字节都不落盘），不过退出 2
 */
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var ROOT = path.resolve(__dirname, '..');
var NAME = 'audit-live-pointers.js';

// ① 活指针面 —— 台账那两页故意不在这里（见头注口径 ①）
var PAGES = ['AGENTS.md', 'tools/README.md', 'src/page/README.md'];
// ③ 只有代码文件受「不许写死」这条纪律管
var CODE_EXT = ['js', 'cjs', 'mjs', 'ts'];
// 认得的扩展名（判不判是另一回事，先要认得出这是不是指针）
var ANY_EXT = ['js', 'cjs', 'mjs', 'ts', 'json', 'md', 'html', 'css', 'py', 'ps1', 'expr', 'txt', 'xml', 'csv'];

// 位数不设上限：越界的荒谬号（6 位、7 位）正是要逮的东西，设了上限就等于放它走。
var RE_NAMED = new RegExp('^([\\w./\\\\-]+)\\.(' + ANY_EXT.join('|') + '):(\\d{2,})$');
var RE_BARE = /^:(\d{2,})$/;
// ④ 归因裸号时找的文件名（与 RE_NAMED 同一份扩展名表，不另写第二把尺）
var RE_FILE_TOKEN = new RegExp('[\\w./\\\\-]+\\.(?:' + ANY_EXT.join('|') + ')', 'g');
var RE_SPAN = /`([^`\n]+)`/g;

// 出口句（教人现问）或历史句（明说是旧数）—— 掩码词表**只有这一份**，判据与自测都从这里读
var MASK = /现读|号不写死|号早漂|早漂|grep -n|当时|按史实|旧那句|旧口径|已作废|作废|叫停|改口|顶成了|历史|举例|反例/;

/** 反引号片段里的指针形状；返回 null 表示这一段不是指针。 */
function parseSpan(span) {
  var m = RE_NAMED.exec(span);
  if (m) return { file: m[1] + '.' + m[2], line: Number(m[3]), bare: false };
  var b = RE_BARE.exec(span);
  if (b) return { file: null, line: Number(b[1]), bare: true };
  return null;
}

function extOf(file) {
  var base = String(file).split(/[\\/]/).pop();
  var i = base.lastIndexOf('.');
  return i < 0 ? '' : base.slice(i + 1).toLowerCase();
}
function isCode(file) { return CODE_EXT.indexOf(extOf(file)) >= 0; }

/** 默认的行数读数器：读不到交 null（不交 0 —— 0 会被读成「文件是空的」而不是「没读到」）。 */
function lineCountFromDisk(rel) {
  try {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8').split(/\r?\n/).length;
  } catch (e) {
    return null;
  }
}

/** 默认的是否跟踪读数器：一次 spawn 问完全部候选，返回 { known, tracked:Set }。
 *  git 自己读不出 → known=false（这一族单独占一格，不许当成「都没跟踪」或「全都跟踪」）。 */
function trackedFromGit(targets) {
  if (!targets.length) return { known: true, tracked: new Set() };
  var r = cp.spawnSync('git', ['ls-files', '--'].concat(targets), { cwd: ROOT, encoding: 'utf8', timeout: 15000 });
  if (r.error || r.status !== 0) return { known: false, tracked: new Set() };
  var set = new Set(String(r.stdout || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean));
  return { known: true, tracked: set };
}

/**
 * 纯函数核账入口（自测走这一支，不落盘也不联网）。
 * @param {{pages:Object<string,string>, lineCountOf?:Function, trackedOf?:Function}} opts
 */
function auditFiles(opts) {
  var pages = opts.pages || {};
  var lineCountOf = opts.lineCountOf || function () { return null; };
  var tracked = opts.trackedOf || function () { return { known: true, tracked: new Set() }; };

  var problems = [];
  var warnings = [];
  var ptrs = [];
  var unattributed = 0;
  var missingPages = [];

  PAGES.forEach(function (page) {
    var text = pages[page];
    if (text == null) { missingPages.push(page); return; }
    var lines = String(text).split(/\r?\n/);
    var inFence = false;
    for (var i = 0; i < lines.length; i++) {
      var L = lines[i];
      if (/^\s*```/.test(L)) { inFence = !inFence; continue; }
      if (inFence) continue;                    // ② 围栏内是命令实录，不是承诺
      var m;
      RE_SPAN.lastIndex = 0;
      while ((m = RE_SPAN.exec(L)) !== null) {
        var p = parseSpan(m[1]);
        if (!p) continue;
        var file = p.file;
        var offset = 0;
        if (!file) {                            // ④ 裸号按同行左侧最近的文件名归因
          var before = L.slice(0, m.index);
          var last = null, mm;
          RE_FILE_TOKEN.lastIndex = 0;
          while ((mm = RE_FILE_TOKEN.exec(before)) !== null) last = mm[0];
          file = last;
          offset = 1;
        }
        if (!file) { unattributed++; continue; }
        ptrs.push({
          page: page, line: i + 1, file: file, num: p.line, bare: p.bare,
          code: isCode(file), masked: MASK.test(L), raw: '`' + m[1] + '`'
        });
      }
    }
  });

  // ① 页读不出单独一格 —— 三页里少一页，剩下两页扫得再干净也不叫通过
  if (missingPages.length) {
    problems.push('活指针面读不出：' + missingPages.join(' / ')
      + ' —— 页没读回来时「0 条问题」只是没扫（§2 #12：不知道不许塌进通过）');
  }

  var codePtrs = ptrs.filter(function (p) { return p.code; });
  var needTrack = [];
  ptrs.forEach(function (p) {
    if (lineCountOf(p.file) == null && needTrack.indexOf(p.file) < 0) needTrack.push(p.file);
  });
  var tr = needTrack.length ? tracked(needTrack) : { known: true, tracked: new Set() };

  // ② 主判据：代码文件的行号被写死
  codePtrs.forEach(function (p) {
    if (p.masked) return;
    problems.push(p.page + ':' + p.line + ' 把代码指针 `' + p.file + ':' + p.num + '` 写死了，'
      + '同一行既没有出口句（现读／号不写死／grep -n 现读）也没有历史句（当时／按史实／已作废…）—— '
      + '它上面插进一行就漂，而漂了没有任何东西会红');
  });

  // ③④⑤ 目标的三种读数各占一格
  ptrs.forEach(function (p) {
    var lc = lineCountOf(p.file);
    if (lc != null) {
      if (p.num > lc) {
        problems.push(p.page + ':' + p.line + ' 指向 `' + p.file + ':' + p.num + '`，'
          + '而那一页只有 ' + lc + ' 行 —— 号越界（多半是目标被删短或指针打错）');
      }
      return;
    }
    if (!tr.known) {
      problems.push('`' + p.file + '` 盘上读不到，而 git 也答不出它跟没跟踪 —— 这一格读不出，'
        + '不许当成「在 `.gitignore` 区所以没事」（§2 #12）');
    } else if (tr.tracked.has(p.file)) {
      problems.push('`' + p.file + '` 是跟踪文件却读不到 —— 指针指向一个仓库里该有的东西，那是真断链');
    } else {
      warnings.push('`' + p.file + '` 不在跟踪名单里（`.gitignore` 区），换台机器读不到 —— 只告警不红，'
        + '口径同第 34 项对 `board.md` 那一格');
    }
  });

  // ⑤ 卫生：一枚都没认出来 = 正则或口径被整体改写，那是最坏的绿
  if (!ptrs.length && !missingPages.length) {
    problems.push('三页活指针面里一枚 `文件:行号` 都没认出来（识别 ' + ptrs.length + ' 枚）—— '
      + '要么形状被整体改写、要么正则已经失效，这把尺从此扫不到东西（§2 #21）');
  }

  var stats = [
    '扫 ' + (PAGES.length - missingPages.length) + '/' + PAGES.length + ' 页',
    '识别指针 ' + ptrs.length + ' 枚（代码 ' + codePtrs.length + ' / 文档 ' + (ptrs.length - codePtrs.length) + '）',
    '写死未指出口 ' + codePtrs.filter(function (p) { return !p.masked; }).length + ' 枚',
    '裸号归因不到 ' + unattributed + ' 枚（只计数不判）'
  ];
  return {
    ok: problems.length === 0, problems: problems, warnings: warnings,
    stats: stats, ptrs: ptrs, unattributed: unattributed, codeCount: codePtrs.length
  };
}

function readRealPages() {
  var out = {};
  PAGES.forEach(function (p) {
    try { out[p] = fs.readFileSync(path.join(ROOT, p), 'utf8'); } catch (e) { /* 交 missing → 单独一格 */ }
  });
  return out;
}

/* ------------------------------------------------------------------ 自测 */

/** 干净夹具：一枚带出口句的代码指针、一枚历史句的代码指针、一枚文档指针（越界也不判）、
 *  一枚裸号（归因到代码文件，同行有掩码词）、一枚围栏里的诱饵、一枚归因不到的裸号。 */
function cleanFixture() {
  return {
    'AGENTS.md': [
      '# 工序',
      '',
      '- 号现读 `grep -n _mirrorConsoleLine src/page/30-log.js`，别抄盘上那个数。',
      '- 批次 309 起改用引句锚，不再写行号（`src/page/30-log.js:416` 是**当时**的读数，号如今早漂了）。',
      '- 台账 `notes/field-218-reload-needle.md:163` 那对数是**当时**量的（文档指针不在这把尺的判据里）。',
      '- 同一行里 `tools/check.js:7660` 与裸的 `:7661` 都写明按史实。',
      '',
      '```',
      '围栏里的命令实录：`src/page/30-log.js:99999`',
      '```',
      '',
      '- 光秃秃一枚 `:123`，这一行没有任何文件名，归因不到就不判。',
      ''
    ].join('\n'),
    'tools/README.md': '| `audit-live-pointers.js` | 出口句写在这里：号现读 `tools/check.js` |\n',
    'src/page/README.md': '本段方法 `src/page/30-log.js:12` 号不写死，现读即可。\n'
  };
}

/** 行数表：只给夹具里点名的那几枚目标；缺的交 null（读不到）。 */
function fakeLineCount(extra) {
  var map = {
    'src/page/30-log.js': 422,
    'notes/field-218-reload-needle.md': 301,
    'tools/check.js': 7825,
    'src/page/README.md': 347
  };
  Object.keys(extra || {}).forEach(function (k) { map[k] = extra[k]; });
  return function (f) { return Object.prototype.hasOwnProperty.call(map, f) ? map[f] : null; };
}
function fakeTracked(setArr) {
  var s = new Set(setArr || []);
  return function () { return { known: true, tracked: s }; };
}

function runSelfTest() {
  var cases = [];
  var okAll = true;
  function record(label, cond, detail) {
    cases.push({ label: label, pass: !!cond, detail: detail || '' });
    if (!cond) okAll = false;
  }
  function run(docs, lineCountOf, trackedOf) {
    return auditFiles({
      pages: docs,
      lineCountOf: lineCountOf || fakeLineCount(),
      trackedOf: trackedOf || fakeTracked([])
    });
  }
  function swap(from, to) {
    var out = {};
    Object.keys(cleanFixture()).forEach(function (k) { out[k] = String(cleanFixture()[k]).split(from).join(to); });
    return out;
  }

  var clean = run(cleanFixture());
  record('①干净夹具 0 条问题，且识别到 5 枚指针（代码 4 / 文档 1；围栏那枚与归因不到的裸号都不进）',
    clean.ok && clean.ptrs.length === 5 && clean.codeCount === 4 && !clean.warnings.length
      && clean.ptrs.some(function (p) { return p.bare && p.file === 'tools/check.js' && p.num === 7661; }),
    clean.problems.join(' | ') + ' / n=' + clean.ptrs.length + ' code=' + clean.codeCount
      + ' ' + clean.ptrs.map(function (p) { return p.page + ':' + p.line + '=' + p.file + ':' + p.num; }).join(' '));

  var naked = run(swap('号不写死，现读即可', '实测过，就这样'));
  record('②代码指针同行只剩「实测」→ 要红（「实测／现场／量过」一律不算掩码，否则这把尺空心）',
    !naked.ok && naked.problems.length === 1 && /写死了/.test(naked.problems[0])
      && /src\/page\/README\.md:1/.test(naked.problems[0]),
    naked.problems.join(' | '));

  var back = run(swap('号不写死，现读即可', '号不写死'));
  record('③只留「号不写死」三个字 → 不红，证明出口句那一手独立承重',
    back.ok && back.problems.length === 0, back.problems.join(' | '));

  var hist = run(swap('是**当时**的读数，号如今早漂了', '是今天的读数'));
  record('④历史句摘成「是今天的读数」→ 那一枚当场红（掩码词真在承重，不是装饰）',
    !hist.ok && hist.problems.length === 1 && /写死了/.test(hist.problems[0])
      && /AGENTS\.md:4/.test(hist.problems[0]),
    hist.problems.join(' | '));

  var docOnly = run({
    'AGENTS.md': '- 台账 `notes/field-218-reload-needle.md:999999` 那句按史实留着，号早漂。\n',
    'tools/README.md': 'x\n', 'src/page/README.md': 'y\n'
  });
  record('⑤文档目标的裸行号（还是越界的号）→ 只进「越界」一格，**不判写死**（跨族阴性对照：② 那族误报就栽在把文档指针拖进来）',
    !docOnly.ok && docOnly.problems.length === 1 && /越界/.test(docOnly.problems[0])
      && !/写死了/.test(docOnly.problems[0]) && docOnly.codeCount === 0,
    docOnly.problems.join(' | '));

  var untracked = run({
    'AGENTS.md': '- 现场台账 `notes/dead-226.md:12` 那格按史实留着。\n',
    'tools/README.md': 'x\n', 'src/page/README.md': 'y\n'
  }, fakeLineCount(), fakeTracked([]));
  record('⑥目标读不到 + **未跟踪**（`.gitignore` 区）→ 只告警不红（换台机器不许假红）',
    untracked.ok && untracked.problems.length === 0 && untracked.warnings.length === 1,
    '红=' + untracked.problems.join(' | ') + ' 告警=' + untracked.warnings.join(' | '));

  var broken = run({
    'AGENTS.md': '- 工具 `tools/ghost-tool.js:12` 号现读。\n',
    'tools/README.md': 'x\n', 'src/page/README.md': 'y\n'
  }, fakeLineCount(), fakeTracked(['tools/ghost-tool.js']));
  record('⑦目标读不到 + **已跟踪** → 红「真断链」，不许塌进⑥那格告警',
    !broken.ok && broken.problems.length === 1 && /真断链/.test(broken.problems[0]),
    broken.problems.join(' | ') + ' 告警=' + broken.warnings.join(' | '));

  var gitBlind = run({
    'AGENTS.md': '- 工具 `tools/ghost-tool.js:12` 号现读。\n',
    'tools/README.md': 'x\n', 'src/page/README.md': 'y\n'
  }, fakeLineCount(), function () { return { known: false, tracked: new Set() }; });
  record('⑧目标读不到 + **git 读不出** → 单独红「这一格读不出」，三态不许压成两态',
    !gitBlind.ok && gitBlind.problems.length === 1 && /git 也答不出/.test(gitBlind.problems[0]),
    gitBlind.problems.join(' | '));

  var empty = run({ 'AGENTS.md': '# 这一页把指针全改成了说法，一枚都没有\n', 'tools/README.md': 'x\n', 'src/page/README.md': 'y\n' });
  record('⑨一处指针都扫不到 → 要红「这把尺从此扫不到东西」，不许打印通过（§2 #21 最坏的绿）',
    !empty.ok && empty.problems.length === 1 && /一枚.*都没认出来/.test(empty.problems[0]),
    empty.problems.join(' | '));

  var noPage = run({ 'AGENTS.md': cleanFixture()['AGENTS.md'], 'tools/README.md': 'x\n' });
  record('⑩某一页整个读不到 → 单独红点名是哪一页，不许读成「那一页没指针」',
    !noPage.ok && noPage.problems.length === 1 && /src\/page\/README\.md/.test(noPage.problems[0])
      && /读不出/.test(noPage.problems[0]),
    noPage.problems.join(' | '));

  var stray = run({
    'AGENTS.md': '- 这里只有一句 `:88`，同行没有任何文件名。\n',
    'tools/README.md': '出口句在这一页：号现读 `src/page/30-log.js:12`。\n',
    'src/page/README.md': 'y\n'
  });
  record('⑪归因不到的裸号 → 只进统计、**不判也不报错**（宁缺毋滥），别页照常对账',
    stray.ok && stray.ptrs.length === 1 && /归因不到 1 枚/.test(stray.stats.join(' ')),
    stray.problems.join(' | ') + ' / ' + stray.stats.join(' | '));

  // 围栏那一手是否承重：把同一枚指针写成正文（无围栏标记），它就该红两条
  var noFence = run({
    'AGENTS.md': '- 围栏拆掉之后这就是正文：`src/page/30-log.js:99999`\n',
    'tools/README.md': 'x\n', 'src/page/README.md': 'y\n'
  });
  var fenceKept = clean.ptrs.every(function (p) { return p.num !== 99999; });
  record('⑫围栏代码块里那枚 `:99999` 不进判据；同一句写成正文就红两条（这一手独立承重）',
    fenceKept && !noFence.ok && noFence.problems.length === 2
      && noFence.problems.some(function (x) { return /写死了/.test(x); })
      && noFence.problems.some(function (x) { return /越界/.test(x); }),
    '拆围栏红=' + noFence.problems.join(' | '));

  var n = cases.length;
  cases.forEach(function (c) {
    console.log((c.pass ? '  [ok]   ' : '  [FAIL] ') + c.label + (c.detail ? '  —— ' + c.detail : ''));
  });
  if (!okAll) {
    console.log('自测未通过：' + cases.filter(function (c) { return !c.pass; }).length + '/' + n + ' 格红');
  } else {
    console.log('自测通过（共 ' + n + ' 格）');
  }
  return { ok: okAll, cells: n };
}

/* ------------------------------------------------------------------ CLI */

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) {
    var r = runSelfTest();
    process.exit(r.ok ? 0 : 2);
  }
  var res = auditFiles({
    pages: readRealPages(),
    lineCountOf: lineCountFromDisk,
    trackedOf: trackedFromGit
  });
  if (argv.indexOf('--json') >= 0) {
    console.log(JSON.stringify({ tool: NAME, ok: res.ok, problems: res.problems, warnings: res.warnings, stats: res.stats, ptrs: res.ptrs }));
    process.exit(res.ok ? 0 : 1);
  }
  res.stats.forEach(function (s) { console.log('  · ' + s); });
  if (argv.indexOf('--report') >= 0) {
    res.ptrs.forEach(function (p) {
      console.log('  ' + p.page + ':' + p.line + '  →  ' + (p.bare ? '裸号 ' : '') + p.file + ':' + p.num
        + (p.code ? '  [代码]' : '  [文档·不判]') + (p.masked ? '  已指出口/历史' : '  **写死未指出口**'));
    });
  }
  res.warnings.forEach(function (w) { console.log('  [warn] ' + w); });
  if (!res.ok) {
    res.problems.forEach(function (p) { console.log('  [FAIL] ' + p); });
    console.log('活指针对账未通过：' + res.problems.length + ' 条');
    process.exit(1);
  }
  console.log('活指针对账：三页 ' + res.ptrs.length + ' 枚指针，代码那一族 ' + res.codeCount
    + ' 枚全部指到出口或写成历史（' + res.stats.join('；') + '）');
  process.exit(0);
}

if (require.main === module) main();

module.exports = {
  NAME: NAME, PAGES: PAGES, CODE_EXT: CODE_EXT, MASK: MASK,
  parseSpan: parseSpan, auditFiles: auditFiles, readRealPages: readRealPages,
  lineCountFromDisk: lineCountFromDisk, trackedFromGit: trackedFromGit,
  cleanFixture: cleanFixture, runSelfTest: runSelfTest
};
