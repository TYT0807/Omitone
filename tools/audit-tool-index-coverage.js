#!/usr/bin/env node
/* audit-tool-index-coverage.js —— 核「`tools/check.js` 真点名的审计真源，是否在 `tools/README.md` 的索引表里有行」（批次 363，队列 #162）。
 *
 * 为什么要这一条：
 *   `tools/README.md` 顶上那张表是**唯一给接手的人看的工具名册**，也是另外两把尺的扫描面 ——
 *   `audit-doc-selftest-counts.js` 的 `RE_ROW_TOOL` 只认表里那枚反引号（表里没行 ⇒ 那把尺自报的
 *   逐格数一直没有登记面，批次 358 就是这么撞到的），第 46 项 e 格钉的也是「工具页两处出口在不在」。
 *   可**没有任何一尺问过「check.js 用的那 25 枚 require 是不是都在表里」**。批次 358 现场量回：
 *   25 枚里 **4 枚**没有行（`channel-gate.js`／`concat-page.js`／`audit-manual-log-names.js`／
 *   `audit-diagnose-needles.js`），另有全文只提过一次却不在表里的现场工具。
 *   最坏的方向不是"文档少一行"，是**腐烂往低可见度那一侧走**：一把没人登记的尺被改坏了，
 *   下一轮既不会有人从索引找到它，也不会有尺替他喊一声。
 *
 * 判据口径（故意做窄，同 §5「会误报的守卫和没有守卫一样害人」）：
 *   ① **射程 = 剥完注释的 `tools/check.js` 源码里点名、且 `tools/` 下真存在的那枚文件名**。
 *      先剥注释是为了不把散文里的名字算成接线（`strip-comments.js` 是唯一真源，本文件不写副本，
 *      口径同第 45 项 / AGENTS §5）；射程取「字面量里出现的 `x.js`」而不是只取 `require('./x')`，
 *      因为 `spawnSync` 那一族走的是 `path.join(__dirname, 'x.js')` —— 它同样是"被 check.js 调用"，
 *      少算它就等于把最容易被漏登的那一族留在尺外。
 *   ② **登记 = 索引表行首格那枚反引号包住的同名文件**（`RE_ROW_TOOL` 同形，但只认带扩展名的文件名，
 *      免得 `| \`sky-twin\` |` 那种状态格行被算成工具行）。
 *   ③ 反方向也钉：**表里有行而盘上找不到那枚文件**（悬空登记）单独占一格 —— 一把指向不存在文件的尺
 *      与没登记同害，但它骗过的是"读文档的人"。
 *   ④ 读不出永远单独占一格（§2 #12）：`check.js` 读不回来、README 读不回来、剥完注释**一处都没扫到**、
 *      表里**一行文件名都没有** —— 四样各占各的格子，一律红，**绝不许塌进"通过"或"没有这种东西"**。
 *   ⑤ 空尺禁令（§5 批次 315）：正反两向都做 —— 每格都要求"注入之后必须变红"，正向对照与反向注入两向都过才立尺。
 *
 * 用法：
 *   node tools/audit-tool-index-coverage.js            # 对账，红了逐格点名（附一行 TOOL-IDX 机器读数）
 *   node tools/audit-tool-index-coverage.js --selftest # 逐格对照（纯内存，一个字都不写盘）
 *   node tools/audit-tool-index-coverage.js --flip     # 拿盘上真表逐枚摘行，证判定会翻面（不写盘）
 */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.join(__dirname, '..');
var CHECK_JS = 'tools/check.js';
var README = 'tools/README.md';
var FILENAME_RE = /([A-Za-z0-9._-]+\.(?:js|cjs|mjs))/g;
var ROW_RE = /^\|\s*`([A-Za-z0-9._-]+\.(?:js|cjs|mjs))`/;

// 剥注释只有一把尺（AGENTS §5 / 第 45 项）：本文件不写副本，只薄委托真源。
var stripMod = (function () { try { return require('./strip-comments.js'); } catch (e) { return null; } })();

function readRel(rel) {
  try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (e) { return null; }
}
function listTools() {
  try {
    return new Set(fs.readdirSync(path.join(ROOT, 'tools')).filter(function (f) {
      return /\.(js|cjs|mjs)$/.test(f);
    }));
  } catch (e) { return null; }
}

/* ------------------------------------------------------------------ 射程 */

/** 从**剥完注释**的源码文本里数出被点名的 tools 件；`disk` 决定"哪些名字算 tools 下的件"。 */
function refsOf(codeText, disk) {
  var out = [];
  var seen = {};
  var text = codeText;
  if (stripMod && typeof stripMod.strip === 'function') {
    var stripped = stripMod.strip(text);
    // 等长不变式（真源规矩 ①）：剥歪了就不敢用它 —— 宁可退回原文也不读一份被抹平的源码
    if ((stripped.match(/\n/g) || []).length === (text.match(/\n/g) || []).length) text = stripped;
  }
  var m;
  FILENAME_RE.lastIndex = 0;
  while ((m = FILENAME_RE.exec(text))) {
    if (disk && !disk.has(m[1])) continue;
    if (seen[m[1]]) continue;
    seen[m[1]] = 1;
    out.push(m[1]);
  }
  return out.sort();
}

/** 索引表里登记的文件名（含行号，悬空那一格要能点名到行）。 */
function rowsOf(readmeText) {
  var out = [];
  var seen = {};
  readmeText.split(/\r?\n/).forEach(function (line, i) {
    var m = line.match(ROW_RE);
    if (!m) return;
    if (seen[m[1]]) return;      // 同名重复行不算第二枚登记，也不该被算成"覆盖了两处"
    seen[m[1]] = 1;
    out.push({ name: m[1], ln: i + 1 });
  });
  return out;
}

/* ------------------------------------------------------------------ 对账 */

/**
 * 纯函数：拿三份文本 + 一枚"盘上存在的件"集合，算出六态与两份名单。
 * state ∈ covered / uncovered / dangling / mixed / unreadable / empty-scope
 * （`unreadable` 与 `empty-scope` 各带 `why`，绝不被读成"通过"或"0 条"）
 */
function compare(input) {
  var out = { why: [], refs: [], rows: [], missing: [], dangling: [], dupRows: [] };
  if (input.checkText == null) out.why.push('读不回 `tools/check.js`');
  if (input.readmeText == null) out.why.push('读不回 `tools/README.md`');
  if (!input.disk) out.why.push('数不出 `tools/` 目录');
  if (!stripMod) out.why.push('剥注释真源读不回来（射程会含注释，不敢判）');
  if (out.why.length) { out.state = 'unreadable'; return out; }

  out.refs = input.refs ? input.refs.slice() : refsOf(input.checkText, input.disk);
  var rowList = rowsOf(input.readmeText);
  out.rows = rowList.map(function (r) { return r.name; });
  out.counts = { refs: out.refs.length, rows: rowList.length };
  if (!out.refs.length) { out.state = 'empty-scope'; out.why.push('剥完注释一处 tools 文件名都没扫到 —— 射程空了，不是"全登记了"'); return out; }
  if (!rowList.length) { out.state = 'empty-scope'; out.why.push('索引表里一行带扩展名的文件名都没有 —— 登记面空了，不是"没有工具"'); return out; }

  var rowSet = {};
  rowList.forEach(function (r) { rowSet[r.name] = r; });
  out.missing = out.refs.filter(function (n) { return !rowSet[n]; });
  out.dangling = rowList.filter(function (r) {
    // 悬空 = 表里有行而盘上没有：只核 `tools/` 名下那些（根目录那批 `.cjs` 入口另有落点）
    if (!input.disk || input.disk.has(r.name)) return false;
    return !(input.rootFiles && input.rootFiles.has(r.name));
  });
  if (out.missing.length && out.dangling.length) out.state = 'mixed';
  else if (out.missing.length) out.state = 'uncovered';
  else if (out.dangling.length) out.state = 'dangling';
  else out.state = 'covered';
  return out;
}

function verdictText(v) {
  if (v.state === 'unreadable') return '读不出：' + v.why.join(' ／ ');
  if (v.state === 'empty-scope') return '射程为空：' + v.why.join(' ／ ');
  var head = '射程 ' + v.counts.refs + ' 枚（check.js 剥注释后点名的 tools 件）／ 登记 ' + v.counts.rows + ' 行';
  if (v.state === 'covered') return head + ' —— 全覆盖';
  var bits = [];
  if (v.missing.length) bits.push('没登记 ' + v.missing.length + ' 枚：' + v.missing.join(', '));
  if (v.dangling.length) bits.push('悬空登记 ' + v.dangling.length + ' 枚：' + v.dangling.map(function (r) { return r.name + '(第 ' + r.ln + ' 行)'; }).join(', '));
  return head + ' —— ' + bits.join(' ＋ ');
}

function exitCodeOf(state) {
  if (state === 'covered') return 0;
  if (state === 'unreadable' || state === 'empty-scope') return 2;
  return 1;
}

/* ---------------------------------------------------------------- 真跑 */

function runCheck() {
  var checkText = readRel(CHECK_JS);
  var readmeText = readRel(README);
  var disk = listTools();
  var rootFiles;
  try {
    rootFiles = new Set(fs.readdirSync(ROOT).filter(function (f) { return /\.(js|cjs|mjs)$/.test(f); }));
  } catch (e) { rootFiles = null; }
  var v = compare({ checkText: checkText, readmeText: readmeText, disk: disk, rootFiles: rootFiles });
  console.log(verdictText(v));
  // 机器读数一行（`check.js` 第 48 项薄委托这里，不在它自己那重抄判据）。
  // ⚠️ 读不出的那两态 `scope`/`rows` 印 **-1** 而不是 0 —— 0 会被下游读成"扫过了，没有"（§2 #12）。
  var na = v.counts ? v.counts.refs : -1;
  var nr = v.counts ? v.counts.rows : -1;
  console.log('TOOL-IDX state=' + v.state + ' scope=' + na + ' rows=' + nr +
    ' missing=' + v.missing.length + ' dangling=' + v.dangling.length);
  if (v.state !== 'covered') {
    if (v.missing.length) console.log('  补法：往 `tools/README.md` 那张表加行（首格反引号包住文件名）；⛔ 不许在行里手抄自测格数（队列 #163 那笔债）');
    process.exit(exitCodeOf(v.state));
  }
  process.exit(0);
}

/* ------------------------------------------------------------ 活体翻面证人 */

/**
 * 拿**盘上真表**做一次翻面：逐枚把某一行的登记摘掉重算，每一枚都必须从 covered 翻成非 covered。
 * 这一发买的是"第 48 项不是恒真"的现场证据 —— 夹具全绿但真表上一行摘掉照样绿，那把尺就是空的
 * （§5 批次 315；口径同第 47 项现场把数量词 +1 重注入那一发）。
 * `input.refs` 复用同一份射程，43 次重算不再重复剥一遍 62 万字的 `check.js`。
 */
function flipWitness() {
  var out = { tested: 0, stubborn: [], why: [] };
  var checkText = readRel(CHECK_JS);
  var readmeText = readRel(README);
  var disk = listTools();
  var rootFiles = null;
  try {
    rootFiles = new Set(fs.readdirSync(ROOT).filter(function (f) { return /\.(js|cjs|mjs)$/.test(f); }));
  } catch (e) { rootFiles = null; }
  if (checkText == null || readmeText == null || !disk || !rootFiles || !stripMod) {
    out.why.push('三份输入或剥注释真源读不回来 —— 翻面证人没地基，这一格不许读成"通过"');
    return out;
  }
  var refs = refsOf(checkText, disk);
  if (!refs.length) { out.why.push('射程为空，没有可摘的行'); return out; }
  var lines = readmeText.split(/\r?\n/);
  refs.forEach(function (n) {
    // 同名重复行要**全摘**：只摘第一行时第二行还登记着它，判定当然不动 —— 那测的是"重复登记"，
    // 不是"这把尺空不空"。（现场撞到的那一发就是 `audit-safedoc.js` 在本页有两个行，2026-12-12 量回。）
    var hits = [];
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].match(ROW_RE);
      if (m && m[1] === n) hits.push(i);
    }
    if (!hits.length) return;                 // 本来就没登记：那是"没登记"那一格，不算翻面证人
    out.tested++;
    var keep = lines.filter(function (l, i) { return hits.indexOf(i) < 0; });
    var removed = keep.join('\n');
    var v = compare({ checkText: checkText, readmeText: removed, disk: disk, rootFiles: rootFiles, refs: refs });
    if (v.state === 'covered') out.stubborn.push(n + (hits.length > 1 ? '(本页 ' + hits.length + ' 行全摘)' : ''));
  });
  return out;
}

function cmdFlip() {
  var r = flipWitness();
  console.log('TOOL-IDX-FLIP tested=' + r.tested + ' stubborn=' + r.stubborn.length +
    (r.why.length ? ' why=' + r.why.join(' ／ ') : ''));
  if (!r.tested) {
    console.log('摘行翻面一处都没走成：' + (r.stubborn.length ? '' : '射程或登记表读不出，不是"每行都承重"'));
    process.exit(2);
  }
  if (r.stubborn.length) {
    console.log('这些行摘掉之后判定纹丝不动（尺是空的）：' + r.stubborn.slice(0, 8).join(', ') +
      (r.stubborn.length > 8 ? ' …共 ' + r.stubborn.length + ' 枚' : ''));
    process.exit(1);
  }
  console.log('摘掉任一行都必须让判定翻面 —— ' + r.tested + ' 枚登记逐枚真摘过，没有一枚是装饰');
  process.exit(0);
}

/* ---------------------------------------------------------------- 自测 */

var CELLS = [];
var CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
var EXTRA = '㉑㉒㉓㉔㉕㉖㉗㉘㉙㉚';
function lastGlyph() {
  var n = CELLS.length;
  return n < CIRCLED.length ? CIRCLED[n] : (EXTRA[n - CIRCLED.length] || ('#' + (n + 1)));
}
function cell(fam, why, run) { CELLS.push({ id: lastGlyph(), fam: fam, why: why, run: run }); }

// 夹具：三枚真源件 + 一张表，逐格只挪一样。
var DISK = new Set(['a.js', 'b.js', 'c.js', 'spawn-me.js']);
var ROOTFILES = new Set(['omitone-regression.cjs']);
function tableOf(names) {
  return ['# 工具页', '', '| 脚本 | 命令 | 作用 |', '| --- | --- | --- |'].concat(
    names.map(function (n) { return '| `' + n + '` | `npm run x` | 夹具 |'; })).concat(
    ['', '| `sky-twin` | — | 状态格行，不该被算成工具登记 |',
     '| `omitone-regression.cjs` | `npm run regression` | 根目录入口（盘上在仓库根，不在 tools/） |'].join('\n').split('\n')
  ).join('\n');
}
function srcOf(inline, spawn, comment) {
  var s = "'use strict';\n";
  if (inline) s += "var a = require('./a.js');\nvar b = require('./b.js');\n";
  if (spawn) s += "spawn(process.execPath, [path.join(__dirname, 'spawn-me.js')]);\n";
  if (comment) s += "/* 散文里提过 c.js，还有 never-listed.js —— 注释不该进射程 */\n";
  s += "console.log('done');\n";
  return s;
}

function buildSelftest() {
  CELLS.length = 0;

  cell('正控', '全覆盖必须判 covered／退码 0', function () {
    var v = compare({ checkText: srcOf(true, true, true), readmeText: tableOf(['a.js', 'b.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    return v.state === 'covered' && exitCodeOf(v.state) === 0 ? null : '判成 ' + v.state + '（' + verdictText(v) + '）';
  });

  cell('反证', '删掉一枚登记 ⇒ uncovered 且点名那枚（空尺禁令：绿必须有内容）', function () {
    var v = compare({ checkText: srcOf(true, true, true), readmeText: tableOf(['a.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    return v.state === 'uncovered' && v.missing.length === 1 && v.missing[0] === 'b.js' && exitCodeOf(v.state) === 1
      ? null : '判成 ' + v.state + '，missing=' + JSON.stringify(v.missing);
  });

  cell('射程', "spawn 那一形（`path.join(__dirname,'x.js')`）必须算进来", function () {
    var v = compare({ checkText: srcOf(true, true, false), readmeText: tableOf(['a.js', 'b.js']), disk: DISK, rootFiles: ROOTFILES });
    return v.state === 'uncovered' && v.missing.indexOf('spawn-me.js') >= 0
      ? null : '只登记 require 那一形就漏了 spawn 族：判成 ' + v.state + '，missing=' + JSON.stringify(v.missing);
  });

  cell('卫生', '注释里的名字不许进射程（这就是"先剥注释"那一步的证人）', function () {
    var v = compare({ checkText: srcOf(true, true, true), readmeText: tableOf(['a.js', 'b.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    // c.js 与 never-listed.js 只在注释里出现：既不该进 missing，也不该因为没登记而红
    return v.state === 'covered' && v.refs.indexOf('c.js') < 0 && v.refs.indexOf('never-listed.js') < 0
      ? null : '注释污染了射程：refs=' + JSON.stringify(v.refs) + '，state=' + v.state;
  });

  cell('卫生', '盘上不存在的名字不许进射程（改名之后不该逼文档留一枚墓碑）', function () {
    var v = compare({ checkText: "require('./gone-tool.js');\n", readmeText: tableOf(['a.js']), disk: DISK, rootFiles: ROOTFILES });
    return v.state === 'empty-scope' && v.refs.length === 0
      ? null : '判成 ' + v.state + '，refs=' + JSON.stringify(v.refs) + '（盘上没有的引用要落"射程为空"那一格，不许当漏登记，也不许当通过）';
  });

  cell('分格', 'check.js 读不出 ⇒ unreadable／退码 2，不许读成"通过"', function () {
    var v = compare({ checkText: null, readmeText: tableOf(['a.js']), disk: DISK, rootFiles: ROOTFILES });
    return v.state === 'unreadable' && exitCodeOf(v.state) === 2 ? null : '判成 ' + v.state;
  });

  cell('分格', 'README 读不出 ⇒ unreadable，且与上一格的红话不同', function () {
    var v = compare({ checkText: srcOf(true, true, false), readmeText: null, disk: DISK, rootFiles: ROOTFILES });
    return v.state === 'unreadable' && /README/.test(v.why.join(' ')) ? null : '判成 ' + v.state + '，why=' + JSON.stringify(v.why);
  });

  cell('分格', '目录数不出（`tools/` 读不回来）⇒ unreadable', function () {
    var v = compare({ checkText: srcOf(true, true, false), readmeText: tableOf(['a.js']), disk: null, rootFiles: ROOTFILES });
    return v.state === 'unreadable' ? null : '判成 ' + v.state;
  });

  cell('分格', '表里一行文件名都没有 ⇒ empty-scope，不许读成"没有工具"也不许读成全绿', function () {
    var v = compare({ checkText: srcOf(true, true, false), readmeText: '# 工具页\n\n（表被整段删了）\n', disk: DISK, rootFiles: ROOTFILES });
    return v.state === 'empty-scope' && exitCodeOf(v.state) === 2 && /登记面空/.test(v.why.join(' '))
      ? null : '判成 ' + v.state + '，why=' + JSON.stringify(v.why);
  });

  cell('反方向', '表里有行而盘上没有 ⇒ dangling 并点名那一行', function () {
    var v = compare({ checkText: srcOf(true, false, false), readmeText: tableOf(['a.js', 'b.js', 'ghost-tool.js']), disk: DISK, rootFiles: ROOTFILES });
    var hit = v.dangling.filter(function (r) { return r.name === 'ghost-tool.js'; });
    return v.state === 'dangling' && hit.length === 1 && /第 \d+ 行/.test(verdictText(v))
      ? null : '判成 ' + v.state + '，dangling=' + JSON.stringify(v.dangling);
  });

  cell('反方向', '根目录那批 `.cjs` 入口不许被误判成悬空', function () {
    var v = compare({ checkText: srcOf(true, true, true), readmeText: tableOf(['a.js', 'b.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    return v.dangling.length === 0 && v.state === 'covered'
      ? null : '把 `omitone-regression.cjs` 读成悬空了：dangling=' + JSON.stringify(v.dangling);
  });

  cell('两维', '两样同时坏 ⇒ mixed，且两份名单都得印出来（不许只报第一个）', function () {
    var v = compare({ checkText: srcOf(true, true, false), readmeText: tableOf(['a.js', 'ghost2.js']), disk: DISK, rootFiles: ROOTFILES });
    var t = verdictText(v);
    return v.state === 'mixed' && /没登记 2 枚/.test(t) && /悬空登记 1 枚/.test(t)
      ? null : '判成 ' + v.state + '：' + t;
  });

  cell('自指', '同名重复行只算一枚登记，也不许被数成"覆盖了两处"', function () {
    var t = tableOf(['a.js', 'a.js', 'b.js', 'spawn-me.js']);
    var v = compare({ checkText: srcOf(true, true, false), readmeText: t, disk: DISK, rootFiles: ROOTFILES });
    return v.state === 'covered' ? null : '判成 ' + v.state + '，missing=' + JSON.stringify(v.missing);
  });

  cell('空尺正控', '同一份源码：摘掉一行登记必须让判定翻面（证这条尺不是恒真）', function () {
    // 正向对照 + 反向注入成对跑：只验"该绿的绿"的尺，摘光表也照样绿 —— 那把尺是空的（§5 批次 315）
    var src = srcOf(true, true, true);
    var full = compare({ checkText: src, readmeText: tableOf(['a.js', 'b.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    var thinned = compare({ checkText: src, readmeText: tableOf(['a.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    var emptied = compare({ checkText: src, readmeText: tableOf([]), disk: DISK, rootFiles: ROOTFILES });
    if (full.state !== 'covered') return '正向对照本身就不绿：判成 ' + full.state + '，这条尺没有基准可比';
    if (thinned.state === 'covered') return '摘掉 `b.js` 那一行还是 covered —— 这条尺是空尺';
    if (emptied.state === 'covered') return '工具行全摘光（只剩表头、状态格行、根目录入口行）还是 covered —— 这条尺是空尺';
    return null;
  });

  cell('退码', '四态各归各：covered 0 ／ uncovered·dangling·mixed 1 ／ unreadable·empty-scope 2', function () {
    var want = { covered: 0, uncovered: 1, dangling: 1, mixed: 1, unreadable: 2, 'empty-scope': 2 };
    var bad = Object.keys(want).filter(function (s) { return exitCodeOf(s) !== want[s]; });
    return bad.length ? '退码错位：' + bad.join(', ') : null;
  });
}

function cmdSelftest() {
  if (!stripMod) {
    console.log('自检跑不了：剥注释真源读不回来 —— 射程会含注释，不敢逐格对照（单独占一格）');
    process.exit(2);
  }
  buildSelftest();
  var fails = [];
  CELLS.forEach(function (c) {
    var err = null;
    try { err = c.run(); } catch (e) { err = '抛了：' + (e && e.message ? e.message : String(e)); }
    if (err) fails.push(c.id + ' [' + c.fam + '] ' + c.why + ' —— ' + err);
    console.log('  ' + (err ? '[FAIL] ' : '[ok]   ') + c.id + ' (' + c.fam + ') ' + c.why);
  });
  // 序号台账：编号必须连续、不重号（同 `push-align-selftest` 那一族）
  var glyphs = CIRCLED + EXTRA;
  for (var i = 0; i < CELLS.length; i++) {
    if (CELLS[i].id !== glyphs[i]) {
      fails.push('序号台账：第 ' + (i + 1) + ' 格编号是 ' + CELLS[i].id + '，要 ' + glyphs[i]);
      break;
    }
  }
  if (fails.length) {
    console.log('自测失败：' + fails.length + ' / ' + CELLS.length + ' 格红');
    fails.forEach(function (f) { console.log('  · ' + f); });
    process.exit(1);
  }
  console.log('自测通过（共 ' + CELLS.length + ' 格，尾号 ' + CELLS[CELLS.length - 1].id + '）—— 登记覆盖与反方向两维都当场真跑过');
  process.exit(0);
}

module.exports = {
  compare: compare, refsOf: refsOf, rowsOf: rowsOf, verdictText: verdictText,
  exitCodeOf: exitCodeOf, flipWitness: flipWitness
};

function main() {
  var arg = process.argv[2];
  if (arg === '--selftest') cmdSelftest();
  else if (arg === '--flip') cmdFlip();
  else runCheck();
}

// 被 `check.js` `require` 时不许自己跑掉 —— 那会把整轮自检的进程一起 exit 掉。
if (require.main === module) main();
