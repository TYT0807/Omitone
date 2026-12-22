/**
 * `tools/build.js` 那张嘴的对账尺（check.js 第 54 项真源；队列 #217 / 批次 414）。
 *
 * 现场来历：批次 413 的构建日志（盘上证件 `.workbuddy/t413-build-1fd1c8df.txt`）印着两枚假数 ——
 *   文件数     135（解压目录共 136 个）        ← 目录实测 135；136 是"剔掉 table.json 之前"的累加
 *   已排除: …… 以及全部 .md 与工程配置文件      ← 包里躺着 4 枚 .md 共 8828 字节
 * 改前 `grep -c "\.md" tools/build.js` 恒为 **1**，那一枚就是这句打印本身：承诺比过滤器宽。
 *
 * 为什么现成的尺一条都不红：体积账本（`audit-readme-size.js`）量的是 README 抄的数字、不吃 build.js 的
 * stdout；计数账那批管文档、不管脚本自己的日志；集成与 e2e 压根不跑 build.js。这一族的形状是
 * **「脚本用散文承诺一件它没做的事」**，与 AGENTS §3「行为改了而文档没改」同族，只是文档换成了日志。
 *
 * 三面（每面各自承重，缺一面就有一形漏网）：
 *   面单 A —— build.js 源码里那两句自述必须**从数据拼出来**：扩展名承诺引用 `EXCLUDE_EXT`、
 *             解压目录那枚数引用 `stagedCount`（来自走回来的产物），且全文件不许再出现
 *             「以及全部 .x」这种手写承诺。⛔ 这一面只管"承诺有没有接在名单上"，
 *             包里的实物由面 C 独立复量 —— 两面合起来才封住"改回手写"与"名单与实物不一致"这两形。
 *   面行 B —— 把 `isExcluded` 当函数真跑一组夹具（含大写、目录名带点、无扩展名、嵌套路径）。
 *             ⚠️ 只 require 不 spawn：`build.js` 的 `main()` 会重写 dist，尺读一眼就把用户产物换了。
 *   面物 C —— 对着上一次**真构建**的 zip 中央目录与解压目录复量：被承诺剔除的件两处都 0 枚、
 *             两处文件数相等。证人从盘上自己读回，不吃 build.js 交回的对象（批次 411 那一课）。
 *
 * 读不出各占一格（AGENTS §2 #12）：源码读不回／剥注释失败／没有那句自述／名单导不出来／
 * 缺 zip／缺解压目录／条目为 0，一律单独说话，不许塌进通过。
 *
 * 用法：
 *   node tools/audit-build-claims.js              # 真跑三面
 *   node tools/audit-build-claims.js --selftest   # 逐格对照（退出码 3 = 尺自己红）
 *   node tools/audit-build-claims.js --json
 * 退出码：0 通过 / 1 有违纪 / 2 读不出 / 3 自测红
 */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.resolve(__dirname, '..');

// 剥注释只有一把尺（AGENTS §5）：薄委托真源，不在这里抄第二份正则版。
function mask(src) {
  var sc = require('./strip-comments.js');
  if (!sc || typeof sc.strip !== 'function') return null;
  try {
    var out = sc.strip(src);
    return typeof out === 'string' && out.length ? out : null;
  } catch (e) {
    return null;
  }
}

/** 从 `openIdx`（必须正好指着 `console.log(`）起按括号配对取回整条语句的区间。 */
function stmtRangeAt(masked, openIdx) {
  var depth = 0;
  for (var i = openIdx; i < masked.length; i++) {
    var ch = masked[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return { start: openIdx, end: i };
    }
  }
  return null;
}

/**
 * 自述那一**段**：`已排除` 所在语句 + 紧随其后的连续 `console.log(...)` 语句。
 * ⚠️ 只取一句会漏 —— 真件的承诺分两行说（第一行报没列白名单的目录，第二行才拼 `EXCLUDE_EXT`）。
 */
function printBlock(masked, needle) {
  var at = masked.indexOf(needle);
  if (at < 0) return null;
  var open = masked.lastIndexOf('console.log(', at);
  if (open < 0) return null;
  var first = stmtRangeAt(masked, open);
  if (!first) return null;
  var out = { text: masked.slice(first.start, first.end + 1), stmts: 1 };
  var cur = first.end + 1;
  for (;;) {
    // 语句之间只可能有空白与那枚分号；换成别的（空行／注释／别的语句）就算这一段说完了
    var gap = /^\s*;?\s*console\.log\(/.exec(masked.slice(cur, cur + 400));
    if (!gap) break;
    var r = stmtRangeAt(masked, cur + gap[0].length - 'console.log('.length);
    if (!r) break;
    out.text += '\n' + masked.slice(r.start, r.end + 1);
    out.stmts++;
    cur = r.end + 1;
  }
  return out;
}

/** 从 `startIdx` 所在的那条 `console.log(` 语句起，按括号配对把整条语句取回来。 */
function statementAt(masked, needle) {
  var blk = printBlock(masked, needle);
  if (!blk) return null;
  return blk.text.split('\n')[0];
}

// ---------------------------------------------------------------------------
// 面单 A：自述那句必须接在名单上
// ---------------------------------------------------------------------------

var HANDWRIT = /(以及|全部|所有)\s*\**\s*\.[A-Za-z][A-Za-z0-9]{0,6}/;

function scanPrint(masked) {
  var out = { verdict: '', notes: [], blockStmts: 0, countStmt: 0 };
  if (typeof masked !== 'string' || !masked.length) {
    out.verdict = 'unreadable';
    return out;
  }
  var blk = printBlock(masked, '已排除');
  if (!blk) {
    out.verdict = 'no-print';
    return out;
  }
  out.blockStmts = blk.stmts;
  var stmt = blk.text;
  // 手写承诺：整份源码扫，不限那一句 —— 换一种说法照样是承诺
  var prose = [];
  masked.split('\n').forEach(function (line, idx) {
    var m = HANDWRIT.exec(line);
    if (m) prose.push('第 ' + (idx + 1) + ' 行「' + m[0].trim() + '」');
  });
  var lits = stmt.match(/'[^']*'/g) || [];
  var inLit = lits.filter(function (s) { return HANDWRIT.test(s); });
  if (prose.length || inLit.length) {
    out.verdict = 'handwritten-promise';
    out.notes.push(prose.length ? '源码里手写承诺 ' + prose.length + ' 处：' + prose.join(' / ') : '',
      inLit.length ? '那句的字面量里写死了扩展名 ' + inLit.length + ' 处' : '');
    return out;
  }
  if (stmt.indexOf('EXCLUDE_EXT') < 0) {
    out.verdict = 'promise-not-from-list';
    return out;
  }
  // 第二枚真件：解压目录那枚数必须来自走回来的产物，不许是拷贝过程中的累加
  var cnt = statementAt(masked, "console.log('  文件数");
  if (!cnt) {
    out.verdict = 'no-count-print';
    return out;
  }
  out.countStmt = 1;
  if (cnt.indexOf('stagedCount') < 0) {
    out.verdict = 'count-not-from-disk';
    return out;
  }
  out.verdict = 'ok';
  return out;
}

// ---------------------------------------------------------------------------
// 面行 B：把剔除判据当函数真跑
// ---------------------------------------------------------------------------

var FIXTURES = [
  ['libs/README.md', true], ['popup/README.md', true], ['resources/README.md', true],
  ['x.md', true], ['notes/field-141/quote.md', true], ['libs/README.MD', true],
  ['resources/table.json', true], ['libs/table.json', false],
  ['LICENSE', false], ['page.js', false], ['popup/pet-1.PNG', false],
  ['a.md/x.js', false], ['icons/icon', false]
];

function scanBehavior(isExcluded) {
  var out = { verdict: '', wrong: [], ran: 0 };
  if (typeof isExcluded !== 'function') {
    out.verdict = 'no-predicate';
    return out;
  }
  FIXTURES.forEach(function (fx) {
    var got = null;
    try {
      got = !!isExcluded(fx[0]);
    } catch (e) {
      out.wrong.push(fx[0] + '：抛 ' + String((e && e.message) || e));
      return;
    }
    out.ran++;
    if (got !== fx[1]) out.wrong.push(fx[0] + '：期望 ' + (fx[1] ? '剔' : '留') + '，实得 ' + (got ? '剔' : '留'));
  });
  out.verdict = out.wrong.length ? 'behavior-mismatch' : 'ok';
  return out;
}

// ---------------------------------------------------------------------------
// 面物 C：对着真产物复量
// ---------------------------------------------------------------------------

function leafExt(name) {
  var slash = name.lastIndexOf('/');
  var dot = name.lastIndexOf('.');
  return dot > slash ? name.slice(dot).toLowerCase() : '';
}

/**
 * @param zipEntries {array|null} zip 中央目录里的条目（含 dir 标记）
 * @param stageFiles {string[]|null} 解压目录里走回来的相对路径
 * @param spec {exclude:[], excludeExt:[]}
 */
function scanArtifact(zipEntries, stageFiles, spec) {
  var out = { verdict: '', notes: [], zipFiles: -1, stageFiles: -1, extHits: -1, nameHits: -1 };
  if (!zipEntries) out.verdict = 'no-zip';
  else if (!stageFiles) out.verdict = out.verdict !== 'no-zip' ? 'no-stage-dir' : 'no-artifact';
  if (out.verdict) return out;
  var zip = zipEntries.filter(function (e) { return !e.dir; });
  var stage = stageFiles.filter(function (n) { return n.indexOf('/') !== 0 && n.length; });
  out.zipFiles = zip.length;
  out.stageFiles = stage.length;
  if (!zip.length && !stage.length) {
    out.verdict = 'empty-artifact';
    return out;
  }
  var exts = (spec && spec.excludeExt) || [];
  var names = (spec && spec.exclude) || [];
  if (!exts.length && !names.length) {
    out.verdict = 'no-spec';
    return out;
  }
  var inZipExt = zip.filter(function (e) { return exts.indexOf(leafExt(e.name)) !== -1; });
  var inStageExt = stage.filter(function (n) { return exts.indexOf(leafExt(n)) !== -1; });
  var inZipName = zip.filter(function (e) { return names.indexOf(e.name) !== -1; });
  var inStageName = stage.filter(function (n) { return names.indexOf(n) !== -1; });
  out.extHits = inZipExt.length + inStageExt.length;
  out.nameHits = inZipName.length + inStageName.length;
  out.zipExtNames = inZipExt.map(function (e) { return e.name; });
  out.stageExtNames = inStageExt;
  if (out.extHits || out.nameHits) {
    out.verdict = 'promise-not-kept';
    out.notes.push('承诺剔除却随包：zip ' + (inZipExt.length + inZipName.length) + ' 枚、解压目录 ' +
      (inStageExt.length + inStageName.length) + ' 枚');
    return out;
  }
  if (out.zipFiles !== out.stageFiles) {
    out.verdict = 'two-faces-differ';
    out.notes.push('zip ' + out.zipFiles + ' 枚 vs 解压目录 ' + out.stageFiles + ' 枚 —— 用户装 zip 与' +
      '直接加载解压目录会拿到两个不同的包');
    return out;
  }
  out.verdict = 'ok';
  return out;
}

// ---------------------------------------------------------------------------
// 现场输入与总判
// ---------------------------------------------------------------------------

function realInput() {
  var out = { why: '' };
  var buildPath = path.join(ROOT, 'tools', 'build.js');
  try {
    out.buildSrc = fs.readFileSync(buildPath, 'utf8');
  } catch (e) {
    out.buildSrc = '';
    out.why = '读不到 tools/build.js（' + e.code + '）';
    return out;
  }
  out.masked = mask(out.buildSrc);
  try {
    var b = require(buildPath);
    out.spec = { exclude: b.EXCLUDE || null, excludeExt: b.EXCLUDE_EXT || null };
    out.isExcluded = b.isExcluded;
  } catch (e2) {
    out.spec = null;
    out.isExcluded = null;
    out.requireWhy = 'require tools/build.js 失败：' + String((e2 && e2.message) || e2);
  }
  // zip 与解压目录：从 manifest 的版本推落点，zip 读回薄委托体积账本那把尺（不抄第三份 zip 解析器）
  var version = '';
  try {
    version = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')
      .replace(/^﻿/, '')).version || '';
  } catch (e3) {
    version = '';
  }
  out.version = version;
  out.zipName = 'omitone-' + version + '.zip';
  var zipPath = path.join(ROOT, 'dist', out.zipName);
  out.zipEntries = null;
  if (version && fs.existsSync(zipPath)) {
    try {
      var zp = require('./audit-readme-size.js').readZipEntries(zipPath);
      out.zipEntries = zp && zp.entries ? zp.entries : null;
      out.zipWhy = zp && zp.err ? zp.err : '';
    } catch (e4) {
      out.zipEntries = null;
      out.zipWhy = String((e4 && e4.message) || e4);
    }
  } else {
    out.zipWhy = version ? '没有 ' + out.zipName + ' —— 先 npm run build' : 'manifest.version 读不出';
  }
  var stageDir = path.join(ROOT, 'dist', 'omitone-' + version);
  out.stageFiles = null;
  if (version && fs.existsSync(stageDir)) {
    out.stageFiles = [];
    (function walk(dir) {
      fs.readdirSync(dir, { withFileTypes: true }).forEach(function (en) {
        var full = path.join(dir, en.name);
        if (en.isDirectory()) walk(full);
        else out.stageFiles.push(path.relative(stageDir, full).replace(/\\/g, '/'));
      });
    })(stageDir);
  } else {
    out.stageWhy = '没有 ' + path.relative(ROOT, stageDir).replace(/\\/g, '/') + ' 目录';
  }
  return out;
}

function evaluate(inp) {
  var print = scanPrint(inp.masked);
  var behavior = scanBehavior(inp.isExcluded);
  var art = scanArtifact(inp.zipEntries, inp.stageFiles, inp.spec || { exclude: [], excludeExt: [] });
  var reds = [];
  if (print.verdict !== 'ok') reds.push('面单 ' + print.verdict + (print.notes.length ? '：' + print.notes.filter(Boolean).join(' ') : ''));
  if (behavior.verdict !== 'ok') reds.push('面行 ' + behavior.verdict + (behavior.wrong.length ? '：' + behavior.wrong.join(' / ') : ''));
  if (art.verdict !== 'ok') reds.push('面物 ' + art.verdict + (art.notes.length ? '：' + art.notes.join(' ') : ''));
  var unreadable = [];
  if (inp.why) unreadable.push(inp.why);
  if (inp.masked == null) unreadable.push('剥注释真源交不回文本（面单没跑）');
  if (inp.requireWhy) unreadable.push(inp.requireWhy);
  if (inp.zipEntries == null) unreadable.push('zip 读不回：' + (inp.zipWhy || '未说明'));
  if (inp.stageFiles == null) unreadable.push('解压目录读不回：' + (inp.stageWhy || '未说明'));
  return {
    print: print, behavior: behavior, artifact: art, reds: reds, unreadable: unreadable,
    stats: {
      zipFiles: art.zipFiles, stageFiles: art.stageFiles, fixtures: behavior.ran,
      extHits: art.extHits, nameHits: art.nameHits,
      specExt: inp.spec && inp.spec.excludeExt ? inp.spec.excludeExt.join(',') : '(读不出)',
      specNames: inp.spec && inp.spec.exclude ? inp.spec.exclude.length : -1
    }
  };
}

// ---------------------------------------------------------------------------
// 逐格对照
// ---------------------------------------------------------------------------

function selftest() {
  var cells = [];
  function record(label, cond, detail) { cells.push({ label: label, ok: !!cond, detail: String(detail) }); }

  var CLEAN = [
    "  var EXCLUDE_EXT = ['.md'];",
    "  console.log('已排除: tools/ legacy/ 与工程配置文件（白名单 INCLUDE 未列它们）');",
    "  console.log('        按扩展名 ' + EXCLUDE_EXT.join('/') + ' 剔下 ' + byExt.length + ' 枚');",
    "  console.log('  文件数     ' + entries.length + '（解压目录实测 ' + stagedCount + ' 个）');"
  ].join('\n');
  var MD_ZIP = [{ name: 'page.js', size: 10 }, { name: 'libs/', dir: true }, { name: 'popup/pet.png', size: 5 }];
  var MD_STAGE = ['page.js', 'popup/pet.png'];
  var SPEC = { exclude: ['resources/table.json'], excludeExt: ['.md'] };

  // ① 正控：三面全绿，且射程数得出东西（0 命中不许当通过）
  var g = evaluate({
    masked: CLEAN, isExcluded: function (n) { return /\.md$/i.test(n) || n === 'resources/table.json'; },
    zipEntries: MD_ZIP, stageFiles: MD_STAGE, spec: SPEC
  });
  record('干净夹具三面全绿且射程数得出', g.reds.length === 0 && g.stats.zipFiles === 2 &&
    g.stats.stageFiles === 2 && g.print.blockStmts === 3 && g.print.countStmt === 1,
    '自述段 ' + g.print.blockStmts + ' 条 / 文件数句 ' + g.print.countStmt + ' 条 / zip ' +
    g.stats.zipFiles + ' 枚 / 目录 ' + g.stats.stageFiles + ' 枚 / 夹具 ' + g.stats.fixtures + ' 例');

  // ② 改前那一形：手写「以及全部 .md」且没接名单
  var OLD = [
    "  console.log('已排除: tools/ legacy/ 以及全部 .md 与工程配置文件');",
    "  console.log('  文件数     ' + entries.length + '（解压目录共 ' + copied + ' 个）');"
  ].join('\n');
  var p2 = scanPrint(OLD);
  record('改前那一形（手写「以及全部 .md」）面单必红', p2.verdict === 'handwritten-promise', p2.verdict);

  // ③ 名单里剔了 .md，但那句压根不引用名单 —— 承诺与名单分家
  var p3 = scanPrint("  console.log('已排除: 一些东西 ' + byExt.length + ' 枚');");
  record('那句不引用 EXCLUDE_EXT → promise-not-from-list', p3.verdict === 'promise-not-from-list', p3.verdict);

  // ④ 自述那句整行被摘掉 → 不许读成通过
  var p4 = scanPrint("  console.log('  版本       ' + version);");
  record('没有「已排除」那句 → no-print（不当通过）', p4.verdict === 'no-print', p4.verdict);

  // ⑤ 剥注释交不回文本 → 单独一格
  record('源码非字符串 → unreadable', scanPrint(null).verdict === 'unreadable' &&
    scanPrint('').verdict === 'unreadable', scanPrint(null).verdict);

  // ⑥ 文件数那句改回拷贝过程中的累加 → 本轮第二枚真件必须当场红
  var p6 = scanPrint([
    "  console.log('已排除: 见名单 ' + EXCLUDE_EXT.join('/'));",
    "  console.log('  文件数     ' + entries.length + '（解压目录共 ' + copied + ' 个）');"
  ].join('\n'));
  record('解压目录枚数改回累加 → count-not-from-disk', p6.verdict === 'count-not-from-disk', p6.verdict);

  // ⑥b 「文件数」那句整行被改写（换了主语）→ 也要单独说话，不许只核剩下那一面
  var p6b = scanPrint([
    "  console.log('已排除: 见名单 ' + EXCLUDE_EXT.join('/'));",
    "  console.log('  进包件数   ' + entries.length);"
  ].join('\n'));
  record('没有「文件数」那句 → no-count-print（不当通过）', p6b.verdict === 'no-count-print', p6b.verdict);

  // ⑦ 行为面逐例（含大写、目录名带点、无扩展名、精确名单）
  var b7 = scanBehavior(function (n) {
    var slash = n.lastIndexOf('/'), dot = n.lastIndexOf('.');
    return n === 'resources/table.json' || (dot > slash && n.slice(dot).toLowerCase() === '.md');
  });
  record('行为面 13 例全对（大写／带点的目录名／无扩展名）', b7.verdict === 'ok' && b7.ran === 13,
    '跑 ' + b7.ran + ' 例 / 错 ' + b7.wrong.length + ' 例');

  // ⑧ 判据被摘成"什么都不剔" → 行为面当场红，且点名是哪几例
  var b8 = scanBehavior(function () { return false; });
  record('判据退化成全保留 → behavior-mismatch 并点名', b8.verdict === 'behavior-mismatch' &&
    b8.wrong.length === 7, b8.wrong.length + ' 例被点名');

  // ⑨ 名单为空数组：不许把"没承诺"读成"全都剔"
  var b9 = scanBehavior(function (n) { return SPEC.exclude.indexOf(n) !== -1; });
  var b9ext = scanBehavior(function () { return false; });
  record('扩展名名单为空时只按精确名单判（空名单≠全剔）',
    b9.verdict === 'behavior-mismatch' && b9ext.wrong.length === 7,
    '只按精确名单错 ' + b9.wrong.length + ' 例 / 什么都不剔错 ' + b9ext.wrong.length + ' 例');

  // ⑩ 没有判据可问（build.js 没导出 isExcluded）→ 单独一格，不许塌进"没有不一致"
  record('导不出 isExcluded → no-predicate', scanBehavior(undefined).verdict === 'no-predicate' &&
    scanBehavior(null).verdict === 'no-predicate', scanBehavior(undefined).verdict);

  // ⑪ 实物违约：zip 里躺着一枚 .md（改前实测那一发）
  var a11 = scanArtifact([].concat(MD_ZIP, [{ name: 'libs/README.md', size: 3765 }]), MD_STAGE, SPEC);
  record('zip 里躺着 .md → promise-not-kept', a11.verdict === 'promise-not-kept' && a11.extHits === 1,
    a11.verdict + ' / 命中 ' + a11.extHits + ' 枚');

  // ⑫ 只有一边违约：zip 干净、解压目录还躺着 —— 两脸不一致那一族
  var a12 = scanArtifact(MD_ZIP, MD_STAGE.concat(['popup/README.md']), SPEC);
  record('只有解压目录躺着 .md → 照样红', a12.verdict === 'promise-not-kept' && a12.extHits === 1,
    a12.verdict + ' / 目录侧命中');

  // ⑬ 精确名单那枚还在包里
  var a13 = scanArtifact([].concat(MD_ZIP, [{ name: 'resources/table.json', size: 9 }]), MD_STAGE, SPEC);
  record('EXCLUDE 点名的件仍在包里 → 红', a13.verdict === 'promise-not-kept' && a13.nameHits === 1, a13.verdict);

  // ⑭ 两处文件数不等（zip 135 vs 目录 136 那一形）
  var a14 = scanArtifact(MD_ZIP, MD_STAGE.concat(['extra.js']), SPEC);
  record('zip 枚数 ≠ 解压目录枚数 → two-faces-differ', a14.verdict === 'two-faces-differ', a14.verdict);

  // ⑮ 产物读不出的三种成因分开说
  var a15a = scanArtifact(null, MD_STAGE, SPEC);
  var a15b = scanArtifact(MD_ZIP, null, SPEC);
  var a15c = scanArtifact([], [], SPEC);
  record('缺 zip／缺目录／两处为空 各占一格', a15a.verdict === 'no-zip' &&
    a15b.verdict === 'no-stage-dir' && a15c.verdict === 'empty-artifact',
    a15a.verdict + ' / ' + a15b.verdict + ' / ' + a15c.verdict);

  // ⑯ 名单本身读不出时不许把"没名单"读成"没违约"
  var a16 = scanArtifact(MD_ZIP, MD_STAGE, { exclude: [], excludeExt: [] });
  record('名单为空数组 → no-spec（不当通过）', a16.verdict === 'no-spec', a16.verdict);

  // ⑰ 一面改名单，两面同步跟着变（§2 #23 一根基准）
  var a17 = scanArtifact([{ name: 'a.txt', size: 1 }], ['a.txt'], { exclude: [], excludeExt: ['.txt'] });
  var a17b = scanArtifact([{ name: 'a.md', size: 1 }], ['a.md'], { exclude: [], excludeExt: ['.txt'] });
  record('扩展名承诺换族：新族违约要红、旧族不再报', a17.verdict === 'promise-not-kept' &&
    a17b.verdict === 'ok', a17.verdict + ' / ' + a17b.verdict);

  // ⑱ 剥注释真源接不上时面单自己不许留绿（自指防线）
  var g18 = evaluate({ masked: null, isExcluded: function (n) { return /\.md$/i.test(n); },
    zipEntries: MD_ZIP, stageFiles: MD_STAGE, spec: SPEC });
  record('面单没跑成时总判不许绿', g18.reds.length > 0 && g18.unreadable.length > 0,
    g18.reds.length + ' 条红 / ' + g18.unreadable.length + ' 条读不出');

  // ⑲～㉔ 换包即比体积账本（队列 #279，批次 468）—— 判据住在 audit-readme-size.js，这里撞的是**翻态那一层**：
  //       三态必须各自独立，尤其「没量到」不许塌进 ok（AGENTS §2 第 12 条）。
  var bmod = null;
  try { bmod = require(path.join(ROOT, 'tools', 'build.js')); } catch (eBm) { bmod = null; }
  var SLC = bmod && bmod.sizeLedgerCheck;
  record('换包即比：build.js 把翻态那一层导得出来（导不出整族都读不出）', typeof SLC === 'function',
    typeof SLC);
  var A_OK = { verdict: 'ok', zipName: 'omitone-1.3.4.zip', entries: 135 };
  var AUDIT_OK = { auditPages: function () { return { problems: [], readouts: ['README.md（工作树）(10 行 / 13 处承诺)'] }; } };
  var l20 = typeof SLC === 'function' ? SLC({ audit: AUDIT_OK, actual: A_OK, readmeText: 'x' }) : { state: 'no-fn' };
  record('换包即比：账本对上时只报 ok，且带回量的是哪一枚包', l20.state === 'ok' &&
    l20.zipName === 'omitone-1.3.4.zip' && l20.readouts.length === 1, l20.state + ' / ' + l20.zipName);
  var l21 = typeof SLC === 'function' ? SLC({
    audit: { auditPages: function () { return { problems: ['第 743 行体积写 252 KB，实际 251 KB', '第 745 行占比写 6.3%，应是 6.2%'], readouts: [] }; } },
    actual: A_OK, readmeText: 'x'
  }) : { state: 'no-fn' };
  record('换包即比：数字漂了要红并逐条点名（不是笼统一句"不一致"）', l21.state === 'drift' && l21.lines.length === 2,
    l21.state + ' / ' + l21.lines.length + ' 条');
  var l22 = typeof SLC === 'function' ? SLC({ audit: AUDIT_OK, actual: { verdict: 'missing-zip' }, readmeText: 'x' }) : { state: 'no-fn' };
  var l22b = typeof SLC === 'function' ? SLC({ audit: AUDIT_OK, actual: null, readmeText: 'x' }) : { state: 'no-fn' };
  record('换包即比：没有 zip／量回来不是对象 各占一格（不当通过）', l22.state === 'no-zip' &&
    l22b.state === 'unreadable-actual', l22.state + ' / ' + l22b.state);
  var l23 = typeof SLC === 'function' ? SLC({ audit: null, actual: A_OK, readmeText: 'x' }) : { state: 'no-fn' };
  var l23b = typeof SLC === 'function' ? SLC({ audit: { auditPages: function () { return { readouts: [] }; } },
    actual: A_OK, readmeText: 'x' }) : { state: 'no-fn' };
  record('换包即比：尺导不出／没交回 problems 数组 各占一格（不当通过）', l23.state === 'no-audit' &&
    l23b.state === 'unreadable-verdict', l23.state + ' / ' + l23b.state);
  var l24 = typeof SLC === 'function' ? SLC({ audit: AUDIT_OK, actual: A_OK, readmeText: '' }) : { state: 'no-fn' };
  var l24b = typeof SLC === 'function' ? SLC({
    audit: { auditPages: function () { throw new Error('剥注释真源读不到'); } }, actual: A_OK, readmeText: 'x'
  }) : { state: 'no-fn' };
  record('换包即比：README 读不回文本／那把尺当场抛异常 各占一格', l24.state === 'no-readme' &&
    l24b.state === 'audit-threw', l24.state + ' / ' + l24b.state);

  var bad = cells.filter(function (c) { return !c.ok; });
  cells.forEach(function (c) {
    console.log((c.ok ? '  [ok]   ' : '  [FAIL] ') + c.label + ' → ' + c.detail);
  });
  console.log(bad.length
    ? '[FAIL] audit-build-claims 自测红 ' + bad.length + ' / ' + cells.length + ' 格：' + bad.map(function (c) { return c.label; }).join(' / ')
    : '[ok] audit-build-claims 自测通过（共 ' + cells.length + ' 格）');
  return !bad.length;
}

function main() {
  if (process.argv.indexOf('--selftest') !== -1) {
    process.exitCode = selftest() ? 0 : 3;
    return;
  }
  var inp = realInput();
  var r = evaluate(inp);
  if (process.argv.indexOf('--json') !== -1) {
    console.log(JSON.stringify({ stats: r.stats, reds: r.reds, unreadable: r.unreadable }, null, 2));
    process.exitCode = r.reds.length ? 1 : (r.unreadable.length ? 2 : 0);
    return;
  }
  console.log('build.js 自述对账（第 54 项真源）');
  console.log('  面单 ' + r.print.verdict + ' — 自述段 ' + r.print.blockStmts + ' 条语句、文件数句 ' +
    r.print.countStmt + ' 条' + (r.print.notes.length ? ' — ' + r.print.notes.filter(Boolean).join(' ') : ''));
  console.log('  面行 ' + r.behavior.verdict + ' — 跑 ' + r.behavior.ran + ' 例夹具，错 ' + r.behavior.wrong.length + ' 例');
  console.log('  面物 ' + r.artifact.verdict + ' — zip ' + r.stats.zipFiles + ' 枚 / 解压目录 ' + r.stats.stageFiles +
    ' 枚 / 承诺扩展名 ' + r.stats.specExt + ' / 点名 ' + r.stats.specNames + ' 枚 / 违约命中 ' +
    r.stats.extHits + '+' + r.stats.nameHits + ' 枚');
  r.unreadable.forEach(function (u) { console.log('  读不出：' + u); });
  if (r.reds.length) {
    r.reds.forEach(function (x) { console.log('  [FAIL] ' + x); });
    console.log('build.js 自述对账不成立（' + r.reds.length + ' 处）');
    process.exitCode = 1;
    return;
  }
  if (r.unreadable.length) {
    console.log('build.js 自述对账读不出（' + r.unreadable.length + ' 处）—— 读不出不当通过（§2 #12）');
    process.exitCode = 2;
    return;
  }
  console.log('[ok] build.js 自述对账通过 — 承诺接在名单上、行为 13 例全对、zip 与解压目录各 ' +
    r.stats.zipFiles + ' 枚且两处一致（证人：两面枚数都是从盘上走回来的）');
  process.exitCode = 0;
}

module.exports = {
  scanPrint: scanPrint, scanBehavior: scanBehavior, scanArtifact: scanArtifact,
  leafExt: leafExt, statementAt: statementAt, printBlock: printBlock, realInput: realInput, evaluate: evaluate,
  FIXTURES: FIXTURES
};

if (require.main === module) main();
