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
 *   ③b **一枚件一行**（队列 #166）：同一枚文件名在这张表里占两个行 = 登记面有歧义，判 `ambiguous` 退 1。
 *      现场那一发是 `audit-safedoc.js` 在本表占了两行，而且**两行互相矛盾** —— 一行写「被 `check.js`
 *      第 24 项调用」、另一行写「**按需跑**」（那行是它接进自检之前留下的，接线那轮没回来收）。危害不止
 *      是读表的人挑错一句：`rowsOf` 按名字去重，两行只算一枚登记，于是**登记枚数与表里真实行数不一致**
 *      这件事在尺面上完全隐形。批次 363 现场 `--flip` 报 `stubborn=1：audit-safedoc.js` 之后只补了
 *      "同名行**全摘**"（让翻面证人不再被第二行兜住），**重复登记本身一直没尺管** —— 那一发撞见的形状
 *      直到本轮才有格子报它。歧义与漏登／悬空是**三根独立的柱子**：同时坏时三份
 *      名单都要印出来，不许报第一个就吞第二个（红因完整性，批次 366 那一族）。
 *   ③c **行归属**（队列 #167）：`tools/` 下真存在的那枚件，行却落在**主索引表以外**的另一张表里 = 判 `misfiled` 退 1。
 *      "主索引表"只认盘面结构：**这一页第一张「表头 + 分隔行」的表**（不认行号、也不认表头字样）。
 *      现场那一发是 14 枚 `tools/` 件被历轮 append 到「根目录还有一批独立测试入口」那张表底下 —— 那行引言明写
 *      「不依赖 tools/」，登记表里却全是 tools/ 的件。它与 ③b 一样**骗过登记面**：`rowsOf` 只按行首反引号扫全页，
 *      所以名字照样"有登记"，而"接手的人从顶上那张名册找不到它"这件事是真的。
 *      根目录独有的入口反过来混进主索引表也算落错表；两处同名时 tools/ 的身份优先。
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
var SEP_RE = /^\|(\s*:?-{3,}:?\s*\|)+\s*$/;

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
    if (seen[m[1]]) return;      // 同名重复行只算**一枚**登记（枚数不重复数），但歧义那一维由 dupRowsOf 单独报
    seen[m[1]] = 1;
    out.push({ name: m[1], ln: i + 1 });
  });
  return out;
}

/** 同名占了几行的登记表（一枚件一行的禁形）：只返回出现两次以上的名字与其全部行号。 */
function dupRowsOf(readmeText) {
  var by = {};
  var order = [];
  readmeText.split(/\r?\n/).forEach(function (line, i) {
    var m = line.match(ROW_RE);
    if (!m) return;
    if (!by[m[1]]) { by[m[1]] = []; order.push(m[1]); }
    by[m[1]].push(i + 1);
  });
  return order.filter(function (n) { return by[n].length > 1; }).map(function (n) {
    return { name: n, lns: by[n] };
  });
}

/**
 * 把一页 markdown 切成「表」：表头行 + 紧跟的分隔行 + 其后连续的 `|` 行。
 * **第一张表就是主索引表**（本页顶上那张 `| 脚本 | 命令 | 作用 |`）—— 判据只认盘面结构，不认行号、也不认表头字样。
 * 认不出任何一张表时返回空数组（调用方把它读成"读不出"，不是"没有表"）。
 */
function tablesOf(readmeText) {
  var L = readmeText.split(/\r?\n/);
  var out = [];
  for (var i = 0; i < L.length; i++) {
    if (!SEP_RE.test(L[i])) continue;
    if (!/^\|/.test(L[i - 1] || '')) continue;      // 分隔行上面没有表头 —— 那不是一个合法的表
    var j = i + 1, rows = [];
    for (; j < L.length && /^\|/.test(L[j]); j++) {
      var m = L[j].match(ROW_RE);
      if (m) rows.push({ name: m[1], ln: j + 1 });
    }
    out.push({ headLn: i, head: L[i - 1], rows: rows, primary: out.length === 0 });
    i = j - 1;
  }
  return out;
}

/**
 * 行归属（第四根柱子，队列 #167）：`tools/` 下真存在的那枚件，行却登记在主索引表**之外**的另一张表里。
 * 现场那一发是 14 枚 `tools/` 件被历轮 append 到「根目录还有一批独立测试入口」那张表底下 —— 那行引言明写
 * 「不依赖 tools/」，登记表却全是 tools/ 的件；`rowsOf` 只按行首反引号扫全页，所以**登记面照样绿**，
 * 而「这枚尺在页面上找不到」这件事对读索引的人是真的。
 * 根目录独有入口混进主索引表同样判落错表；两处同名时以 tools/ 为准，不猜文件身份。
 */
function misfiledOf(readmeText, disk, rootFiles) {
  if (!disk || !rootFiles) return null;
  var ts = tablesOf(readmeText);
  if (!ts.length) return null;
  var by = {}, order = [];
  ts.forEach(function (t) {
    t.rows.forEach(function (r) {
      var isTool = disk.has(r.name);
      var isRoot = !isTool && rootFiles.has(r.name);
      if (t.primary ? !isRoot : !isTool) return;
      var target = t.primary ? 'root' : 'tools';
      if (!by[r.name]) { by[r.name] = { name: r.name, lns: [], headLn: t.headLn, head: t.head, target: target }; order.push(r.name); }
      by[r.name].lns.push(r.ln);
    });
  });
  return order.map(function (n) { return by[n]; });
}

/* ------------------------------------------------------------------ 对账 */

/**
 * 纯函数：拿三份文本 + 一枚"盘上存在的件"集合，算出八态与四份名单。
 * state ∈ covered / uncovered / dangling / mixed / ambiguous / misfiled / unreadable / empty-scope
 * （`unreadable` 与 `empty-scope` 各带 `why`，绝不被读成"通过"或"0 条"）
 */
function compare(input) {
  var out = { why: [], refs: [], rows: [], missing: [], dangling: [], dupRows: null, misfiled: null };
  if (input.checkText == null) out.why.push('读不回 `tools/check.js`');
  if (input.readmeText == null) out.why.push('读不回 `tools/README.md`');
  if (!input.disk) out.why.push('数不出 `tools/` 目录');
  if (!input.rootFiles) out.why.push('数不出仓库根目录 —— 根目录入口身份读不出，不许当成没有');
  if (!stripMod) out.why.push('剥注释真源读不回来（射程会含注释，不敢判）');
  if (out.why.length) { out.state = 'unreadable'; return out; }

  out.refs = input.refs ? input.refs.slice() : refsOf(input.checkText, input.disk);
  var rowList = rowsOf(input.readmeText);
  out.rows = rowList.map(function (r) { return r.name; });
  out.counts = { refs: out.refs.length, rows: rowList.length };
  out.dupRows = dupRowsOf(input.readmeText);
  out.misfiled = misfiledOf(input.readmeText, input.disk, input.rootFiles);
  if (!out.refs.length) { out.state = 'empty-scope'; out.why.push('剥完注释一处 tools 文件名都没扫到 —— 射程空了，不是"全登记了"'); return out; }
  if (!rowList.length) { out.state = 'empty-scope'; out.why.push('索引表里一行带扩展名的文件名都没有 —— 登记面空了，不是"没有工具"'); return out; }
  // 表结构认不出（全页没有一张「表头 + 分隔行」的表）：行归属这一维**读不出**，单独占一格 ——
  // 它既不许塌进"没有落错表"，也不许因为下面那格名单是空的就说全覆盖（§2 #12）。
  if (out.misfiled === null) {
    out.state = 'unreadable';
    out.why.push('这一页认不出一张「表头 + 分隔行」的表 —— 主索引表定位不了，行归属读不出');
    return out;
  }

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
  else if (out.dupRows.length) out.state = 'ambiguous';
  else if (out.misfiled && out.misfiled.length) out.state = 'misfiled';
  else out.state = 'covered';
  return out;
}

/** 同名两行那份名单的唯一写法（判定红、判定被顶掉两支都要印同一串，下游 `check.js` 只按这一串抓名字）。 */
function dupRoster(v) {
  return '同名两行 ' + v.dupRows.length + ' 枚：' + v.dupRows.map(function (d) {
    return d.name + '(第 ' + d.lns.join('、') + ' 行)';
  }).join(', ');
}

/** 落错表那份名单的唯一写法（同上：红与"被顶掉"两支共用一串）。 */
function misRoster(v) {
  return '落错表 ' + v.misfiled.length + ' 枚：' + v.misfiled.map(function (d) {
    return d.name + '(第 ' + d.lns.join('、') + ' 行 → 落在第 ' + d.headLn + ' 行那张表；应在' +
      (d.target === 'root' ? '根目录独立入口表' : 'tools/ 主索引表') + ')';
  }).join(', ');
}

function verdictText(v) {
  if (v.state === 'unreadable') return '读不出：' + v.why.join(' ／ ');
  if (v.state === 'empty-scope') return '射程为空：' + v.why.join(' ／ ');
  var head = '射程 ' + v.counts.refs + ' 枚（check.js 剥注释后点名的 tools 件）／ 登记 ' + v.counts.rows + ' 行';
  if (v.state === 'covered') {
    // 梯子被挪断（`state` 永远轮不到 ambiguous）才会走到这一支：判定说干净、名单说不干净。
    // 这时也不许印成一句光秃秃的「全覆盖」—— 下游只信这一行，行闭上嘴，同名两行就在盘上彻底隐形（队列 #166 的 k6）。
    var ghosts = blindRosters(v);
    if (ghosts.length) return head + ' —— 判定说全覆盖，' + ghosts.join(' ＋ ') + ' —— 判据与名单不同向，这一行不是干净';
    return head + ' —— 全覆盖';
  }
  var bits = [];
  if (v.missing.length) bits.push('没登记 ' + v.missing.length + ' 枚：' + v.missing.join(', '));
  if (v.dangling.length) bits.push('悬空登记 ' + v.dangling.length + ' 枚：' + v.dangling.map(function (r) { return r.name + '(第 ' + r.ln + ' 行)'; }).join(', '));
  // 四份名单各说各话：歧义不顶掉漏登，落错表也不顶掉歧义（红因完整性 —— 报第一个就吞第二个，下游只看到半张病历）
  var extra = blindRosters(v);
  if (extra.length) bits = bits.concat(extra);
  return head + ' —— ' + bits.join(' ＋ ');
}

/**
 * 两份"名单型"红因（同名两行 / 落错表）的唯一写法，covered 那一支与红态那一支共用它 ——
 * 否则同一件事在两种判定下有两种印法，下游只抓得住一半。
 */
function blindRosters(v) {
  var bits = [];
  if (v.dupRows && v.dupRows.length) bits.push(dupRoster(v));
  if (v.misfiled && v.misfiled.length) bits.push(misRoster(v));
  return bits;
}

function exitCodeOf(state) {
  if (state === 'covered') return 0;
  if (state === 'unreadable' || state === 'empty-scope') return 2;
  return 1;
}

/**
 * 机器读数那一行的**唯一产地**（纯函数，自测钉得住）。
 * 当初直接在 `runCheck` 里拼字符串，「判定 ambiguous 却印 `ambig=0`」这一形在尺面上完全隐形 ——
 * 下游只信那一行，行说了什么，整轮就是什么。
 */
function machineLine(v) {
  var na = v.counts ? v.counts.refs : -1;
  var nr = v.counts ? v.counts.rows : -1;
  var nd = v.dupRows ? v.dupRows.length : -1;
  var nm = v.misfiled ? v.misfiled.length : -1;
  return 'TOOL-IDX state=' + v.state + ' scope=' + na + ' rows=' + nr +
    ' missing=' + v.missing.length + ' dangling=' + v.dangling.length + ' ambig=' + nd + ' mis=' + nm;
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
  // ⚠️ 读不出的那两态 `scope`/`rows`/`ambig`/`mis` 印 **-1** 而不是 0 —— 0 会被下游读成"扫过了，没有"（§2 #12）。
  console.log(machineLine(v));
  if (v.state !== 'covered') {
    if (v.missing.length) console.log('  补法：往 `tools/README.md` 那张表加行（首格反引号包住文件名）；⛔ 不许在行里手抄自测格数（队列 #163 那笔债）');
    if (v.dupRows && v.dupRows.length) console.log('  补法：同名两行**收成一行**（一枚件一行）—— ⛔ 不许把这一格删掉让歧义过关，那是把"按哪一行做事"留给下一个读表的人');
    if (v.misfiled && v.misfiled.length) console.log('  补法：按名单把行搬回所属表 —— tools/ 件进页面顶上主索引表，根目录独有入口进独立入口表；不许删行过关，也不许把落错表合法化');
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
var EXTRA = '㉑㉒㉓㉔㉕㉖㉗㉘㉙㉚㉛㉜㉝㉞㉟㊱㊲㊳㊴㊵';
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
/** 两表夹具：上面那张是主索引表（= 这一页第一张「表头 + 分隔行」的表），下面那张模拟「独立测试入口」表。 */
function twoTableOf(mainNames, extraNames) {
  return tableOf(mainNames) + '\n\n| 入口 | 命令 | 是什么 |\n| --- | --- | --- |\n' +
    extraNames.map(function (n) { return '| `' + n + '` | `npm run y` | 夹具二表 |'; }).join('\n') + '\n';
}
function rootTableOf(mainNames, extraNames) {
  return twoTableOf(mainNames, extraNames).replace(/\n\| `omitone-regression.cjs` \| `npm run regression` \|[^\n]+/, '');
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

  cell('自指', '同名重复行只算**一枚**登记（两行与一行的登记枚数必须相等），但整格判 ambiguous —— 不许数成"覆盖了两处"', function () {
    var src = srcOf(true, true, false);
    var dup = compare({ checkText: src, readmeText: tableOf(['a.js', 'a.js', 'b.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    var one = compare({ checkText: src, readmeText: tableOf(['a.js', 'b.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    return dup.missing.length === 0 && dup.counts.rows === one.counts.rows &&
      dup.state === 'ambiguous' && one.state === 'covered'
      ? null : 'dup=' + dup.state + '/登记 ' + dup.counts.rows + ' 行，one=' + one.state + '/登记 ' + one.counts.rows +
        ' 行，missing=' + JSON.stringify(dup.missing) + '（枚数被重复行顶高 = 数成了"覆盖两处"；判 not-ambiguous = 这一格没尺管）';
  });

  cell('禁形', '同名两行 ⇒ ambiguous／退码 1，红话点名它占的每一行（现场：`audit-safedoc.js` 在本表占过两行）', function () {
    var v = compare({ checkText: srcOf(true, true, false), readmeText: tableOf(['a.js', 'a.js', 'b.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    var txt = verdictText(v);
    var hit = (v.dupRows || []).filter(function (d) { return d.name === 'a.js'; });
    return v.state === 'ambiguous' && exitCodeOf(v.state) === 1 && hit.length === 1 && hit[0].lns.length === 2 &&
      /同名两行 1 枚/.test(txt) && /第 [\d、]+ 行/.test(txt)
      ? null : '判成 ' + v.state + '，dupRows=' + JSON.stringify(v.dupRows) + '：' + txt;
  });

  cell('禁形', '两向都翻：收成一行必须从 ambiguous 翻回 covered，多复制一行必须翻成 ambiguous（既不是恒红也不是恒绿）', function () {
    // 空尺禁令（§5 批次 315）：只验"注入会红"的禁形，摘掉重复后若还红，那是把尺拧成了恒红
    var src = srcOf(true, true, false);
    var dup = compare({ checkText: src, readmeText: tableOf(['a.js', 'a.js', 'b.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    var one = compare({ checkText: src, readmeText: tableOf(['a.js', 'b.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    if (dup.state !== 'ambiguous') return '注入重复行之后判定没翻红（判成 ' + dup.state + '）—— 这一格是空的';
    if (one.state !== 'covered') return '把重复行收成一行还是 ' + one.state + ' —— 这一格恒红，修好也过不了';
    return null;
  });

  cell('禁形', '歧义与漏登同坏时两份名单都要印出来（红因完整性：报第一个不许吞第二个）', function () {
    var v = compare({ checkText: srcOf(true, true, false), readmeText: tableOf(['a.js', 'a.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    var txt = verdictText(v);
    return v.state === 'uncovered' && v.missing.length === 1 && v.missing[0] === 'b.js' &&
      v.dupRows.length === 1 && /没登记 1 枚/.test(txt) && /同名两行 1 枚/.test(txt)
      ? null : '判成 ' + v.state + '，dupRows=' + JSON.stringify(v.dupRows) + '：' + txt;
  });

  cell('禁形', '机器读数那一行与判定同向：ambiguous ⇒ `ambig=1`，读不出 ⇒ `ambig=-1`（打印层说谎时下游只看得到"全覆盖"）', function () {
    var dup = compare({ checkText: srcOf(true, true, false), readmeText: tableOf(['a.js', 'a.js', 'b.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    var line = machineLine(dup);
    var m = line.match(/state=(\S+) scope=(-?\d+) rows=(-?\d+) missing=(\d+) dangling=(\d+) ambig=(-?\d+) mis=(-?\d+)/);
    if (!m) return '那一行连下游认得的字段形状都不是：' + line;
    if (m[1] !== 'ambiguous' || m[6] !== '1' || m[7] !== '0') return '判定与 `ambig`/`mis` 不同向：' + line;
    var blind = machineLine(compare({ checkText: null, readmeText: tableOf(['a.js']), disk: DISK, rootFiles: ROOTFILES }));
    if (!/state=unreadable/.test(blind) || !/ambig=-1 mis=-1$/.test(blind)) {
      return '读不出那一格印成了 ' + blind + ' —— `ambig=0` 会被下游读成"扫过了，没有同名两行"（§2 #12）';
    }
    return null;
  });

  cell('禁形', '判定被顶成 `covered` 时，那句结论也不许印成光秃秃的「全覆盖」—— 同名两行的名单必须同屏（红因完整性）', function () {
    // k6 现场：挪掉梯子那一支后，`state` 停在 covered、`ambig=1` 照样印，而结论那句先 `return` 了，
    // 下游 `check.js` 只能拿到数量拿不到名字（打印出「（名单没印出来）」）—— 那一格当时是空的。
    var dup = compare({ checkText: srcOf(true, true, false), readmeText: tableOf(['a.js', 'a.js', 'b.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES });
    dup.state = 'covered';
    var txt = verdictText(dup);
    if (/全覆盖$/.test(txt)) return '判定被顶掉后结论仍印成干净的「全覆盖」：' + txt;
    if (!/同名两行 1 枚/.test(txt) || !/第 [\d、]+ 行/.test(txt)) return '名单没同屏：' + txt;
    var clean = verdictText(compare({ checkText: srcOf(true, true, false), readmeText: tableOf(['a.js', 'b.js', 'spawn-me.js']), disk: DISK, rootFiles: ROOTFILES }));
    return /全覆盖$/.test(clean) ? null : '没有重复行时那句被改脏了（这格不许做成恒红）：' + clean;
  });

  cell('表归属', 'tools/ 的件落在主索引表以外那张表 ⇒ misfiled／退码 1，红话要点名它落在第几张表（现场：14 枚被 append 到「独立测试入口」那张表底下）', function () {
    var v = compare({ checkText: srcOf(true, true, false), readmeText: twoTableOf(['a.js', 'spawn-me.js'], ['b.js']), disk: DISK, rootFiles: ROOTFILES });
    var txt = verdictText(v);
    var hit = (v.misfiled || []).filter(function (d) { return d.name === 'b.js'; });
    return v.state === 'misfiled' && exitCodeOf(v.state) === 1 && hit.length === 1 && hit[0].lns.length === 1 &&
      hit[0].headLn > 0 && /落错表 1 枚/.test(txt) && /落在第 \d+ 行那张表/.test(txt)
      ? null : '判成 ' + v.state + '，misfiled=' + JSON.stringify(v.misfiled) + '：' + txt;
  });

  cell('表归属', '两向都翻：挪进第二张表必须翻红，搬回主索引表必须翻回 covered（既不是恒红也不是恒绿）', function () {
    // 空尺禁令（§5 批次 315）：这一族若只验注入，把判据拧成"表里出现 tools 文件名就红"也能全绿
    var src = srcOf(true, true, false);
    var moved = compare({ checkText: src, readmeText: twoTableOf(['a.js', 'spawn-me.js'], ['b.js']), disk: DISK, rootFiles: ROOTFILES });
    var home = compare({ checkText: src, readmeText: twoTableOf(['a.js', 'b.js', 'spawn-me.js'], []), disk: DISK, rootFiles: ROOTFILES });
    if (moved.state !== 'misfiled') return '把 `b.js` 挪进第二张表之后判定没翻红（判成 ' + moved.state + '）—— 这一格是空的';
    if (home.state !== 'covered') return '搬回主索引表之后还是 ' + home.state + '（' + verdictText(home) + '）—— 这一格恒红，收口也过不了';
    return null;
  });

  cell('表归属', '反方向不许误伤：根目录那批 `.cjs` 入口落在第二张表不算落错表（根目录身份来自真实清单）', function () {
    var roots = new Set(['omitone-regression.cjs', 'e2e.cjs', 'itest.cjs', 'bench.cjs']);
    var v = compare({ checkText: srcOf(true, true, true), readmeText: twoTableOf(['a.js', 'b.js', 'spawn-me.js'],
      ['e2e.cjs', 'itest.cjs', 'bench.cjs']), disk: DISK, rootFiles: roots });
    return v.state === 'covered' && (v.misfiled || []).length === 0 && v.dangling.length === 0
      ? null : '根目录入口被读成落错表／悬空了：判成 ' + v.state + '，misfiled=' + JSON.stringify(v.misfiled) +
      '，dangling=' + JSON.stringify(v.dangling);
  });

  cell('表归属', '主索引表＝这一页第一张带分隔行的表；全页一张都认不出时不许塌进"没有落错表"，判 unreadable／退码 2', function () {
    // 有登记行（`rowsOf` 只扫行首反引号）却没有分隔行 ⇒ 表结构认不出，这是"读不出"，不是"通过"（§2 #12）
    var raw = '# 工具页\n\n| 脚本 | 命令 | 作用 |\n| `a.js` | x | 夹具 |\n| `b.js` | x | 夹具 |\n| `spawn-me.js` | x | 夹具 |\n';
    var v = compare({ checkText: srcOf(true, true, false), readmeText: raw, disk: DISK, rootFiles: ROOTFILES });
    var blind = compare({ checkText: srcOf(true, true, false), readmeText: null, disk: DISK, rootFiles: ROOTFILES });
    if (!tablesOf(tableOf(['a.js'])).length) return '分隔行那一形连夹具主表都认不出 —— `SEP_RE` 坏了，这一格是空的';
    if (tablesOf(raw).length) return '注入的那一页压根没有分隔行，`tablesOf` 却认出 ' + tablesOf(raw).length + ' 张表 —— 判据没认盘面结构';
    return v.state === 'unreadable' && exitCodeOf(v.state) === 2 && /主索引表定位不了/.test(v.why.join(' ')) &&
      v.why.join(' ') !== blind.why.join(' ')
      ? null : '判成 ' + v.state + '，why=' + JSON.stringify(v.why) + '（与"README 读不回"那一格同话 = 红因分不开）';
  });

  cell('表归属', '落错表与漏登同坏时两份名单都要印出来，且 `mis=` 与判定同向（红因完整性 + 打印层不说谎）', function () {
    var v = compare({ checkText: srcOf(true, true, false), readmeText: twoTableOf(['a.js'], ['b.js']), disk: DISK, rootFiles: ROOTFILES });
    var txt = verdictText(v);
    var line = machineLine(v);
    var m = line.match(/state=(\S+) scope=(-?\d+) rows=(-?\d+) missing=(\d+) dangling=(\d+) ambig=(-?\d+) mis=(-?\d+)/);
    if (!m) return '那一行连下游认得的字段形状都不是：' + line;
    // `spawn-me.js` 两表都没有 = 漏登；`b.js` 在第二张表 = 落错表。梯子让 uncovered 赢，但红话与读数都得把两样都带上
    return v.state === 'uncovered' && /没登记 1 枚：spawn-me\.js/.test(txt) && /落错表 1 枚/.test(txt) &&
      m[1] === 'uncovered' && m[7] === '1' && m[6] === '0'
      ? null : '判成 ' + v.state + '：' + txt + ' ／ ' + line;
  });

  cell('禁形', '判定被顶成 `covered` 时，落错表那份名单也必须同屏（与同名两行同一口径，队列 #167）', function () {
    var mis = compare({ checkText: srcOf(true, true, false), readmeText: twoTableOf(['a.js', 'spawn-me.js'], ['b.js']), disk: DISK, rootFiles: ROOTFILES });
    mis.state = 'covered';
    var txt = verdictText(mis);
    if (/全覆盖$/.test(txt)) return '判定被顶掉后结论仍印成干净的「全覆盖」：' + txt;
    if (!/落错表 1 枚/.test(txt)) return '落错表名单没同屏：' + txt;
    var line = machineLine(mis);
    return /mis=1$/.test(line) ? null : '判定被顶掉时 `mis` 也跟着说谎：' + line;
  });


  cell('反向表归属', '根目录独有入口挪进主索引表翻红，搬回独立入口表翻绿，名字与应在的表必须同屏', function () {
    var root = 'omitone-regression.cjs', src = srcOf(true, true, false);
    var moved = compare({ checkText: src, readmeText: rootTableOf(['a.js', 'b.js', 'spawn-me.js', root], []), disk: DISK, rootFiles: ROOTFILES });
    var home = compare({ checkText: src, readmeText: rootTableOf(['a.js', 'b.js', 'spawn-me.js'], [root]), disk: DISK, rootFiles: ROOTFILES });
    var hit = (moved.misfiled || []).filter(function (d) { return d.name === root; });
    return moved.state === 'misfiled' && exitCodeOf(moved.state) === 1 && hit.length === 1 && hit[0].target === 'root' &&
      /应在根目录独立入口表/.test(verdictText(moved)) && home.state === 'covered' && home.misfiled.length === 0 &&
      moved.counts.rows === home.counts.rows ? null : '反向搬行没双向翻面：' + verdictText(moved) + ' ／ ' + verdictText(home);
  });

  cell('反向表归属', '根目录清单读不出与清单确实为空分开：前者 unreadable 且 mis=-1，后者按真实缺失判悬空', function () {
    var input = { checkText: srcOf(true, true, false), readmeText: rootTableOf(['a.js', 'b.js', 'spawn-me.js'], ['omitone-regression.cjs']), disk: DISK };
    var blind = compare(Object.assign({}, input, { rootFiles: null }));
    var empty = compare(Object.assign({}, input, { rootFiles: new Set() }));
    return blind.state === 'unreadable' && exitCodeOf(blind.state) === 2 && /根目录/.test(blind.why.join(' ')) &&
      /mis=-1$/.test(machineLine(blind)) && empty.state === 'dangling' && empty.dangling.length === 1 &&
      misfiledOf(input.readmeText, DISK, null) === null ? null : '清单读不出被压成没有：' + machineLine(blind) + ' ／ ' + machineLine(empty);
  });

  cell('反向表归属', '两个方向同坏时两枚名单同屏，各自指出正确的表，mis=2 不许压成一向', function () {
    var v = compare({ checkText: srcOf(true, true, false), readmeText: rootTableOf(['a.js', 'spawn-me.js', 'omitone-regression.cjs'], ['b.js']), disk: DISK, rootFiles: ROOTFILES });
    var txt = verdictText(v);
    return v.state === 'misfiled' && v.misfiled.length === 2 && /应在根目录独立入口表/.test(txt) && /应在tools\/ 主索引表/.test(txt) &&
      /mis=2$/.test(machineLine(v)) ? null : '有一向名单失声：' + txt + ' ／ ' + machineLine(v);
  });

  cell('反向表归属', '反向落错表与漏登、同名两行同坏：判 uncovered 也必须把三份名单都打印', function () {
    var v = compare({ checkText: srcOf(true, true, false), readmeText: rootTableOf(['a.js', 'a.js', 'spawn-me.js', 'omitone-regression.cjs'], []), disk: DISK, rootFiles: ROOTFILES });
    var txt = verdictText(v);
    return v.state === 'uncovered' && /没登记 1 枚：b\.js/.test(txt) && /同名两行 1 枚/.test(txt) && /落错表 1 枚：omitone-regression\.cjs/.test(txt) &&
      /ambig=1 mis=1$/.test(machineLine(v)) ? null : '某份名单被第一句顶掉：' + txt + ' ／ ' + machineLine(v);
  });

  cell('反向表归属', '判定被顶成 covered 时，反向落错表仍有名字与目标表，mis=1 不能冒充全覆盖', function () {
    var v = compare({ checkText: srcOf(true, true, false), readmeText: rootTableOf(['a.js', 'b.js', 'spawn-me.js', 'omitone-regression.cjs'], []), disk: DISK, rootFiles: ROOTFILES });
    v.state = 'covered';
    var txt = verdictText(v);
    return /判定说全覆盖/.test(txt) && /omitone-regression\.cjs/.test(txt) && /应在根目录独立入口表/.test(txt) &&
      /mis=1$/.test(machineLine(v)) ? null : '判定顶掉名单：' + txt + ' ／ ' + machineLine(v);
  });

  cell('反向表归属', '同名同时在 tools 与根目录时 tools 身份优先：主表不误伤，挪入独立入口表仍须翻红', function () {
    var disk = new Set(Array.from(DISK).concat(['omitone-regression.cjs']));
    var home = compare({ checkText: srcOf(true, true, false), readmeText: rootTableOf(['a.js', 'b.js', 'spawn-me.js', 'omitone-regression.cjs'], []), disk: disk, rootFiles: ROOTFILES });
    var moved = compare({ checkText: srcOf(true, true, false), readmeText: rootTableOf(['a.js', 'b.js', 'spawn-me.js'], ['omitone-regression.cjs']), disk: disk, rootFiles: ROOTFILES });
    return home.state === 'covered' && moved.state === 'misfiled' && moved.misfiled.length === 1 && moved.misfiled[0].target === 'tools'
      ? null : '同名身份没有收敛：' + verdictText(home) + ' ／ ' + verdictText(moved);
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

  cell('退码', '各归各：covered 0 ／ uncovered·dangling·mixed·ambiguous·misfiled 1 ／ unreadable·empty-scope 2', function () {
    var want = { covered: 0, uncovered: 1, dangling: 1, mixed: 1, ambiguous: 1, misfiled: 1, unreadable: 2, 'empty-scope': 2 };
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
  console.log('自测通过（共 ' + CELLS.length + ' 格，尾号 ' + CELLS[CELLS.length - 1].id + '）—— 登记覆盖、反方向悬空、同名两行歧义、行归属落错表四维都当场真跑过');
  process.exit(0);
}

module.exports = {
  compare: compare, refsOf: refsOf, rowsOf: rowsOf, dupRowsOf: dupRowsOf, tablesOf: tablesOf,
  misfiledOf: misfiledOf, misRoster: misRoster, verdictText: verdictText,
  exitCodeOf: exitCodeOf, machineLine: machineLine, dupRoster: dupRoster, flipWitness: flipWitness
};

function main() {
  var arg = process.argv[2];
  if (arg === '--selftest') cmdSelftest();
  else if (arg === '--flip') cmdFlip();
  else runCheck();
}

// 被 `check.js` `require` 时不许自己跑掉 —— 那会把整轮自检的进程一起 exit 掉。
if (require.main === module) main();
