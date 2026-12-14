#!/usr/bin/env node
/* audit-live-pointers.js —— 核「讲工序的那三页」里的代码行号指针有没有被写死（批次 313，队列 #116）。
 *
 * 为什么要这一条：
 *   队列 #116 让给「活指针面」立尺。三轮取证（批次 307 / 308 / 311）已经反复量到同一件事：
 *   `文件:行号` 这种引用**只要它上面插进一行就漂**，而漂移不报错、不留日志 ——
 *   批次 308 就把 `CHANGELOG.md:35` 顶成了 `:72`，批次 311 现场那批读数里 6 处指向的位置根本不是那句话。
 *   本轮起手先只做只读普查（一次性探针，**跑完没留盘，下面的数是从当时输出抄进来的**）：三页共 **9 枚**指针，
 *   其中 **1 枚**指向代码文件（`src/page/30-log.js:364`，那是 §5 里「假引用」那一格举的反例）。
 *
 * 判据为什么只剩「写死 = 违纪」这一格（**三族语义尺都是量过才放弃的，不是拍的**）：
 *   ① **引句回读**（反引号里那段字面必须在点名文件里逐字出现）：全仓 1153 处里 **740 处当场假红（64%）** ——
 *      「最近的左侧文件名」这套归因会把命令、路径、散文一起拖进来。放弃立尺（一次性只读探针量的，未留盘）。
 *   ② **引句在目标里**（行号那一行必须含句子里的引号短语）：33 处里 **22 处误报（67%）**，
 *      因为绝大多数指针根本没带引句。放弃（同一批一次性只读探针量的，未留盘）。
 *   ③ **行号越界**（号 > 目标行数）：三页 9 枚**一枚都不越界**，连本轮修掉的那批烂指针也不越界 ——
 *      它们指向的 `docs/manual.html` 有 2277 行，写死的 753 / 769 / 1022 全都「在范围内」。
 *      所以越界只能当附带的一格（它抓「文件被删短」那一族），**抓不住漂移本身**。
 *   ⇒ 能钉住的只有纪律：**讲工序的页上，指向代码文件的行号必须要么现读、要么写成历史**。
 *      这正是批次 309 起 §5 那句「改用引句锚，不再写行号」的机器面。
 *
 * 判据口径（**故意做窄**，同 §5「会误报的守卫和没有守卫一样害人」）：
 *   ① 活指针面分**两档**，判据只有一份（都走 `auditFiles` 那一支），区别只在喂进去的文本：
 *      · **整页档** `PAGES`：`AGENTS.md`、`tools/README.md`、`src/page/README.md` —— 整页判。
 *      · **台账档** `LEDGER_SECTIONS`：`CHANGELOG.md` 与 `HANDOVER.md` **只判「最新那一批的段」**。
 *        台账 append-only（§4 末：只追加不回改），历史段本该按史实读。批次 390 的只读探针
 *        （`.workbuddy/t390-ptrscope-1fd1c8df.js`，gitignore 区，数抄在这里）量过整页扩面的假红面：
 *        `CHANGELOG.md` **164 枚写死／6 枚越界／31 枚目标读不到**、`HANDOVER.md` **60／2／24** ——
 *        那三百多条全是"历轮当时的账"，抓红它等于要人去改史；而只扫最新那一段当天是 **0／0／0**。
 *        ⇒ 扩面的形状只能是「最新那一段」，不是「整页」。`.workbuddy/partners/board.md` 另量到
 *        71／1／21，但它不在 git 跟踪里、段序也不是 newest 在前，**不纳入**（纳入的理由要单独裁）。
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
 *   node tools/audit-live-pointers.js --ledger   # 核台账那两页「最新那一批的段」（历史段一枚都不判）
 *   node tools/audit-live-pointers.js --json     # 同上，机器可读
 *   node tools/audit-live-pointers.js --report   # 把识别到的每一枚指针原样列出来（只读，不改判据；与 `--ledger` 可同给）
 *   node tools/audit-live-pointers.js --selftest # 逐格自证（纯内存，一个字节都不落盘），不过退出 2
 */
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var ROOT = path.resolve(__dirname, '..');
var NAME = 'audit-live-pointers.js';

// ① 活指针面 —— 整页档（台账那两页走下面的台账档，只判最新那一批的段）
var PAGES = ['AGENTS.md', 'tools/README.md', 'src/page/README.md'];
// ① 台账档 —— **按页给段锚**，不许一律取第一个／最后一个 `### `（见 latestBatchSection 的注释）
var LEDGER_SECTIONS = [
  { page: 'CHANGELOG.md', anchor: /^### 批次 / },
  { page: 'HANDOVER.md', anchor: /^### 1\./ }
];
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
 * @param {{pages:Object<string,string>, pageList?:Array<string>, lineCountOf?:Function, trackedOf?:Function}} opts
 *
 * ⚠️ `pageList` 与下面两个都是**量具的接缝**，不是产品开关（队列 #195）：这一把尺的判据只该有一份，
 *   所以要问「台账那几页假如扫了会说什么」时，**必须把台账喂进这一支**，
 *   而不是另抄一份走针逻辑 —— 抄一份就会漂，漂了两边各自都自洽。默认仍是 `PAGES` 整页，行为不变。
 * @param {Object<string,number>} [opts.lineBase] 每一页那一片文本的**首行是盘上第几行**（1 基）。
 *   台账档只喂「最新那一段」那几行，报出来的号必须还是盘上的绝对号，否则人照着找过去是别的事。
 * @param {boolean} [opts.zeroPointerGuard] 「一枚都没认出来 = 最坏的绿」那一格。默认开；
 *   **台账档要关掉** —— 台账那一段合法地可以一枚指针都没有，拿卫生格去红它是每轮都来的假红。
 *   关掉之后那一格改成在 `stats` 里单独说一句（「只说明这段没写指针，不说明判据在跑」），
 *   §5 要的「一处都没扫到就单独说话」由台账档自己的「这一档没跑」那一格承担。
 */
function auditFiles(opts) {
  var pages = opts.pages || {};
  // 页名单：没给／给了个空数组／给了非数组，一律退回 PAGES —— 三种成因分开说，不塌成同一格（§2 #12）
  var pageListRaw = opts.pageList;
  var pageList = Array.isArray(pageListRaw) && pageListRaw.length ? pageListRaw : PAGES;
  var lineBaseRaw = opts.lineBase || {};
  // 只有明确给 `false` 才关；给别的（含读不出）一律当开着 —— 不知道 ≠ 可以不要这道卫生格（§2 #12）
  var zeroGuard = opts.zeroPointerGuard !== false;
  var lineCountOf = opts.lineCountOf || function () { return null; };
  var tracked = opts.trackedOf || function () { return { known: true, tracked: new Set() }; };

  var problems = [];
  var warnings = [];
  var ptrs = [];
  var unattributed = 0;
  var missingPages = [];

  pageList.forEach(function (page) {
    var text = pages[page];
    if (text == null) { missingPages.push(page); return; }
    var lines = String(text).split(/\r?\n/);
    // 台账档只喂一片文本时，报出来的行号要换算回盘上的绝对号（没给或给坏了就退回 1）
    var base = Number(lineBaseRaw[page]);
    if (!isFinite(base) || base < 1) base = 1;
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
          page: page, line: base + i, file: file, num: p.line, bare: p.bare,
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
  //    ⚠️ 台账档关掉这一格（那一段合法地可以没有指针），但关掉不等于闭嘴 —— 见下面 stats 那一行
  if (!ptrs.length && !missingPages.length && zeroGuard) {
    problems.push('活指针面（这一轮 ' + pageList.length + ' 页）里一枚 `文件:行号` 都没认出来（识别 ' + ptrs.length + ' 枚）—— '
      + '要么形状被整体改写、要么正则已经失效，这把尺从此扫不到东西（§2 #21）');
  }

  var stats = [
    '扫 ' + (pageList.length - missingPages.length) + '/' + pageList.length + ' 页',
    '识别指针 ' + ptrs.length + ' 枚（代码 ' + codePtrs.length + ' / 文档 ' + (ptrs.length - codePtrs.length) + '）',
    '写死未指出口 ' + codePtrs.filter(function (p) { return !p.masked; }).length + ' 枚',
    '裸号归因不到 ' + unattributed + ' 枚（只计数不判）'
  ];
  if (!ptrs.length && !missingPages.length && !zeroGuard) {
    stats.push('这一档里一枚指针都没有 —— **只说明这一段没写指针，不说明判据在跑**（台账档合法地可以没有，所以这一格不红）');
  }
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

/** 认「最新那一批的段」：返回 {start,end,title,count}（0 基、含头不含尾）；一段都认不出交 null。
 *
 *  ⚠️ 段锚**按页给**（`LEDGER_SECTIONS`），不许一律取第一个／最后一个 `### `：
 *    `HANDOVER.md` 的第一个 `### ` 是 `### 0.1`、最后一个是 `### 7.10`，两处都不是批次段 ——
 *    批次 390 的只读探针量过，一律取末段那一档会把 16 枚旧段读数当成"最新段的"抓进来。
 *  ⚠️ 「最新」按**盘上段序**认，前提是这一页 newest 在前（CHANGELOG 的 `### 批次 NNN` 与
 *    HANDOVER 的 `### 1.NN` 都是）。前提不成立时这一把尺会认错落点，所以 `auditLedger`
 *    把认出来的段题与行号区间**打印出来**给人对一眼 —— 那一眼是判据的一部分，不是装饰。
 *  ⚠️ 一段都认不出时交 `null`，**不许退回整页**：退回整页就把历史段整批抓红了（头注口径 ①）。
 */
function latestBatchSection(text, anchor) {
  var lines = String(text).split(/\r?\n/);
  var marks = [];
  for (var i = 0; i < lines.length; i++) { if (anchor.test(lines[i])) marks.push(i); }
  if (!marks.length) return null;
  return {
    start: marks[0],
    end: marks.length > 1 ? marks[1] : lines.length,
    title: lines[marks[0]].slice(0, 60),
    count: marks.length
  };
}

/** 台账档对账：只判 `LEDGER_SECTIONS` 那两页「最新那一批的段」，历史段一枚都不判。
 *  判据与整页档是**同一份**（都走 `auditFiles`），差别只在喂进去的文本与那两把接缝。
 *  @param {{readOf?:Function, lineCountOf?:Function, trackedOf?:Function}} opts 全部可注入，自测不落盘。
 */
function auditLedger(opts) {
  var readOf = opts.readOf || function (rel) {
    try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (e) { return null; }
  };
  var pages = {}, pageList = [], lineBase = {}, sections = [], unreadable = [];
  LEDGER_SECTIONS.forEach(function (spec) {
    var text = readOf(spec.page);
    if (text == null) { unreadable.push(spec.page + '（整页读不出来）'); return; }
    var sec = latestBatchSection(text, spec.anchor);
    if (!sec) {
      unreadable.push(spec.page + '（认不出「最新那一批的段」：段锚 ' + spec.anchor + ' 一段都没命中）');
      return;
    }
    pages[spec.page] = String(text).split(/\r?\n/).slice(sec.start, sec.end).join('\n');
    pageList.push(spec.page);
    lineBase[spec.page] = sec.start + 1;
    sections.push({ page: spec.page, title: sec.title, from: sec.start + 1, to: sec.end, matched: sec.count });
  });

  // ⚠️ 两页都认不出时**不许**把空名单交给 `auditFiles` —— 它会把空名单退回 `PAGES`（整页档），
  //    于是「台账档没跑」会伪装成「整页档跑过了」。这一格单独红（§2 #12：不知道 ≠ 没问题）。
  if (!pageList.length) {
    return {
      ok: false, sections: sections, unreadable: unreadable, ptrs: [], warnings: [], codeCount: 0, unattributed: 0,
      problems: ['台账档这一轮**没跑**：' + unreadable.join(' / ')
        + ' —— 段锚认不出时不许退回整页、也不许读成「台账里没有指针」（§2 #21 最坏的绿）'],
      stats: ['台账档 0/' + LEDGER_SECTIONS.length + ' 页认到了段']
    };
  }

  var res = auditFiles({
    pages: pages, pageList: pageList, lineBase: lineBase,
    zeroPointerGuard: false,
    lineCountOf: opts.lineCountOf || lineCountFromDisk,
    trackedOf: opts.trackedOf || trackedFromGit
  });
  // 认不出的那一页单独红，不许塌进「这一段没有指针」
  var problems = unreadable.map(function (u) {
    return '台账档这一页**没跑**：' + u + ' —— 不许读成「这一段没有指针」（§2 #21）';
  }).concat(res.problems);
  return {
    ok: problems.length === 0, problems: problems, warnings: res.warnings,
    stats: ['台账档 ' + sections.length + '/' + LEDGER_SECTIONS.length + ' 页认到了段'].concat(res.stats),
    ptrs: res.ptrs, sections: sections, unreadable: unreadable,
    codeCount: res.codeCount, unattributed: res.unattributed
  };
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

  // ---- 台账档（队列 #195 裁的 B 档：只判「最新那一批的段」，历史段一枚都不判）----
  // 夹具故意把「最新段」与「旧段」各放一枚**没掩码**的代码指针：
  //   最新段那枚靠出口句／历史句豁免，旧段那枚**压根不该被扫到** —— 扫到了就会多红一条，
  //   于是「历史段不判」这一手有证人，不是靠「正好没写死」蒙过去的。
  function ledgerFixture() {
    return {
      'CHANGELOG.md': [
        '## 1.3.3（实验线）',
        '',
        '### 批次 390',
        '',
        '- 本轮把 `tools/check.js:7000` 那一段改了，号现读 `grep -n checkLivePointers tools/check.js`。',
        '- 旧读数按史实留着：`src/page/30-log.js:416` 是当时的。',
        '',
        '### 批次 389',
        '',
        '- 旧段里写死一枚 `tools/check.js:1234`。',
        ''
      ].join('\n'),
      'HANDOVER.md': [
        '## 交接',
        '',
        '### 1.18',
        '',
        '- 本轮改了 `content.js:12`，号不写死，现读即可。',
        '',
        '### 1.17',
        '',
        '- 旧段里写死 `content.js:99`。',
        ''
      ].join('\n')
    };
  }
  function runLedger(docs) {
    return auditLedger({
      readOf: function (rel) {
        return Object.prototype.hasOwnProperty.call(docs, rel) ? docs[rel] : null;
      },
      lineCountOf: fakeLineCount({ 'content.js': 5000 }),
      trackedOf: fakeTracked([])
    });
  }
  function lswap(docs, from, to) {
    var out = {};
    Object.keys(docs).forEach(function (k) { out[k] = String(docs[k]).split(from).join(to); });
    return out;
  }

  var anchC = latestBatchSection(ledgerFixture()['CHANGELOG.md'], LEDGER_SECTIONS[0].anchor);
  var anchH = latestBatchSection(ledgerFixture()['HANDOVER.md'], LEDGER_SECTIONS[1].anchor);
  record('⑬台账段锚按页认：newest 在前时认出来的是**第一个**匹配段，段题／行号区间／全页同形段数都报得出来',
    anchC && anchC.title === '### 批次 390' && anchC.start === 2 && anchC.end === 7 && anchC.count === 2
      && anchH && anchH.title === '### 1.18' && anchH.start === 2 && anchH.end === 6 && anchH.count === 2,
    JSON.stringify(anchC) + ' / ' + JSON.stringify(anchH));

  var ledClean = runLedger(ledgerFixture());
  record('⑭台账档只判最新那一段：干净夹具 0 红、识别 3 枚，**历史段那两枚不在里面**（旧段两枚都没掩码，扫到了必红）',
    ledClean.ok && ledClean.problems.length === 0 && ledClean.ptrs.length === 3
      && !ledClean.ptrs.some(function (p) { return p.num === 1234 || p.num === 99; })
      && ledClean.sections.length === 2,
    '红=' + ledClean.problems.join(' | ') + ' / ' + ledClean.ptrs.map(function (p) {
      return p.page + ':' + p.line + '=' + p.file + ':' + p.num;
    }).join(' '));

  var ledNaked = runLedger(lswap(ledgerFixture(),
    '号现读 `grep -n checkLivePointers tools/check.js`', '号就这么写着'));
  record('⑮最新段里摘掉出口句 → 红 1 条，且报的是盘上绝对号（CHANGELOG:5 那一行，不是切片里的第 3 行）',
    !ledNaked.ok && ledNaked.problems.length === 1 && /写死了/.test(ledNaked.problems[0])
      && /CHANGELOG\.md:5/.test(ledNaked.problems[0]) && !/CHANGELOG\.md:3/.test(ledNaked.problems[0]),
    ledNaked.problems.join(' | '));

  var ledHalf = runLedger({
    'CHANGELOG.md': ledgerFixture()['CHANGELOG.md'],
    'HANDOVER.md': '## 交接\n\n- 这一页的段题被改掉了，一个批次段都没有。\n'
  });
  record('⑯一页的段题被改掉 → 半页认不出单独红，另一页照常判（两档读数不许互相兜着）',
    !ledHalf.ok && ledHalf.problems.length === 1 && /没跑/.test(ledHalf.problems[0])
      && /HANDOVER\.md/.test(ledHalf.problems[0]) && ledHalf.sections.length === 1
      && ledHalf.ptrs.length === 2 && ledHalf.unreadable.length === 1,
    '红=' + ledHalf.problems.join(' | ') + ' / 认到 ' + ledHalf.sections.length + ' 页');

  var ledNone = runLedger({ 'CHANGELOG.md': '# 台账\n\n- 没有任何段题。\n', 'HANDOVER.md': '## 交接\n' });
  record('⑰两页都认不出 → 两页都认不出单独红，且**不许退回整页档**（退回就会去扫 AGENTS.md 那三页）',
    !ledNone.ok && ledNone.problems.length === 1 && /没跑/.test(ledNone.problems[0])
      && !/AGENTS\.md/.test(ledNone.problems.join(' ')) && ledNone.ptrs.length === 0
      && /0\/2/.test(ledNone.stats.join(' ')),
    '红=' + ledNone.problems.join(' | ') + ' / ' + ledNone.stats.join(' | '));

  var ledEmpty = runLedger({
    'CHANGELOG.md': '## 1.3.3\n\n### 批次 390\n\n- 这一段一枚指针都没有。\n',
    'HANDOVER.md': '## 交接\n\n### 1.18\n\n- 也没有。\n'
  });
  record('⑱最新段里一枚指针都没有 → 不红（台账那一段合法地可以没有指针），但统计里单独说一句「不说明判据在跑」',
    ledEmpty.ok && ledEmpty.problems.length === 0 && ledEmpty.ptrs.length === 0
      && ledEmpty.stats.some(function (s) { return /不说明判据在跑/.test(s); }),
    ledEmpty.stats.join(' | '));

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
  if (argv.indexOf('--ledger') >= 0) {
    var lr = auditLedger({});
    lr.stats.forEach(function (s) { console.log('  · ' + s); });
    // ⚠️ 段题与区间**必须印出来**：「最新那一段」是按盘上段序认的，段序一旦反过来就会认错落点，
    //    而格数照样够、闸门照样绿 —— 那一眼是判据的一部分（§2 #12：看不见不等于对）。
    lr.sections.forEach(function (s) {
      console.log('  · ' + s.page + ' 认到「' + s.title + '」行 ' + s.from + '…' + s.to
        + '（全页同形段 ' + s.matched + ' 段，只判这一段）');
    });
    if (argv.indexOf('--report') >= 0) {
      lr.ptrs.forEach(function (p) {
        console.log('    ' + p.page + ':' + p.line + '  →  ' + (p.bare ? '裸号 ' : '') + p.file + ':' + p.num
          + (p.code ? '  [代码]' : '  [文档·不判]') + (p.masked ? '  已指出口/历史' : '  **写死未指出口**'));
      });
    }
    lr.warnings.forEach(function (w) { console.log('  [warn] ' + w); });
    if (!lr.ok) {
      lr.problems.forEach(function (p) { console.log('  [FAIL] ' + p); });
      console.log('台账档活指针对账未通过：' + lr.problems.length + ' 条');
      process.exit(1);
    }
    console.log('台账档活指针对账：' + lr.sections.length + '／' + LEDGER_SECTIONS.length
      + ' 页「最新那一批的段」共 ' + lr.ptrs.length + ' 枚指针，代码那一族 ' + lr.codeCount
      + ' 枚全部指到出口或写成历史（**历史段一枚都不判**，§4 末 append-only）');
    process.exit(0);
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
  NAME: NAME, PAGES: PAGES, CODE_EXT: CODE_EXT, MASK: MASK, LEDGER_SECTIONS: LEDGER_SECTIONS,
  parseSpan: parseSpan, auditFiles: auditFiles, readRealPages: readRealPages,
  latestBatchSection: latestBatchSection, auditLedger: auditLedger,
  lineCountFromDisk: lineCountFromDisk, trackedFromGit: trackedFromGit,
  cleanFixture: cleanFixture, runSelfTest: runSelfTest
};
