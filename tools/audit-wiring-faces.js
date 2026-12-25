// 接线面普查（第 45 项的一格，批次 503 / 队列 #314）：tools/ 里那些「拿别的文件的源码当针脚」的落点，
// 扫的那一面剥没剥注释、针脚语义是「接线在场」还是「字样在场」—— 每轮自己算，⛔ 手敲名单。
//
// 出身：`.workbuddy/evid476-1fd1c8df.js`（批次 476 取证、489 补派生面那一趟）。它把接线族裸面从 3 枚量到 0 枚，
// 但自己住在未跟踪目录里、没挂进任何链 —— 下一轮没人重跑，就又是「名单靠手敲 ＋ 人肉找面」。
// 转正时改了三处，每一处都是原版的漏口：
//   ① 注释行判定**薄委托 `strip-comments.js`**（原版自己写了一句 `^\s*(\/\/|\*|\/\*)`，那是第二把尺，
//      且只认整行注释：行尾注释、块注释的续行、`/* 注释里有 require( */` 全都会算成落点）；
//   ② 同名变量按**使用点上方最近那一枚定义**归属（原版取先定义那枚；39 组同名里有一组两枚口径不同，
//      取先定义就是把「裸」或「剥」押在定义顺序上）；
//   ③ 整族扫不到单独落 `family-absent`，⛔ 读成「0 枚裸面 = 通过」（§2 #12）。
// 只报不判的两维（打印，⛔ 不参与红绿）：两规则分歧枚数、字样族计数 —— 它们是给下一轮看的数，不是本尺的判据。
'use strict';

var fs = require('fs');
var path = require('path');
var stripMod = require('./strip-comments.js');

var DEF_RE = /^\s*(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(.+)$/;
var READ_RE = /readFileSync\s*\(|(^|[^.\w])read\(\s*['"]/;
var STRIP_RE = /stripComments\s*\(|commentStrip\.strip\s*\(|stripMod|\.strip\(|wiringFace\s*\(/;
var DERIVE_RE = /(?:wiringFace|stripComments|\.strip)\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/;
var NEEDLE_RE = new RegExp(
  '(?:\\/(?:[^/\\\\\\n]|\\\\.)+\\/[gimsuy]*)\\.test\\(\\s*([A-Za-z_$][\\w$]*)\\s*\\)' +
  '|\\.test\\(\\s*([A-Za-z_$][\\w$]*)\\s*[,)]' +
  '|([A-Za-z_$][\\w$]*)\\s*\\.\\s*(?:indexOf|includes|search|match|split|lastIndexOf)\\(', 'g');

/** 使用点这一行到底在问"接线"还是"字样" —— 认面本身的出身优先，⛔ 再靠行里有没有 require 去猜 */
function isWiring(line, info) {
  if (info && info.fromWiringFace) return true;
  return /require\(|module\.exports|=\s*mod\.|auditExitFaces|auditEvidence|swapAsset\(|windowMin: argStr/.test(line);
}

function firstDefRule(cands) { return cands[0]; }
function nearestRule(cands, useLine) {
  var pick = null;
  for (var i = 0; i < cands.length; i++) if (cands[i].line < useLine) pick = cands[i];
  return pick || cands[0];
}

/**
 * 对一份源码文本做普查。
 * @param {string} name 文件名（只用于打印）
 * @param {string} src  原文
 * @param {boolean} legacy  true = 复刻旧口径（整行注释过滤 ＋ 同名取先定义），只用来给自证切出红
 */
function scanFile(name, src, legacy) {
  var rawLines = String(src == null ? '' : src).split(/\r?\n/);
  var lines = rawLines;
  if (!legacy) {
    lines = stripMod.strip(src).split(/\r?\n/);
    if (lines.length !== rawLines.length) {
      return { state: 'stripper-divergent', name: name, faces: [], rows: [], dupGroups: 0, conflictGroups: 0 };
    }
  }
  var defs = [];      // { line, name, stripped, fromWiringFace, tgt }
  var byName = Object.create(null);

  function addDef(lineNo, vName, rhs) {
    var info = null;
    if (READ_RE.test(rhs)) {
      info = {
        line: lineNo, name: vName,
        stripped: STRIP_RE.test(rhs),
        fromWiringFace: /wiringFace\s*\(/.test(rhs),
        tgt: (/['"]([^'"]+\.(?:js|json|md|html|css|txt))['"]/g.exec(rhs) || [])[1] || 'SRC常量'
      };
    } else {
      var d = DERIVE_RE.exec(rhs);
      if (d) {
        var parent = null;
        for (var k = defs.length - 1; k >= 0; k--) if (defs[k].name === d[1]) parent = defs[k];
        if (parent) {
          info = {
            line: lineNo, name: vName, stripped: true,
            fromWiringFace: /wiringFace\s*\(/.test(rhs), derived: true, tgt: parent.tgt
          };
        }
      }
    }
    if (!info) return;
    if (legacy && byName[vName] && byName[vName].length) return;   // 旧口径：同名只认先定义那一枚
    defs.push(info);
    (byName[vName] || (byName[vName] = [])).push(info);
  }

  for (var i = 0; i < lines.length; i++) {
    var l = lines[i];
    if (legacy && /^\s*(\/\/|\*|\/\*)/.test(l)) continue;          // 旧口径只挡整行注释
    var m = DEF_RE.exec(l);
    if (m) addDef(i + 1, m[1], m[2]);
  }

  var rows = [];
  for (var j = 0; j < lines.length; j++) {
    var line = lines[j];
    if (!line.trim()) continue;
    var re = new RegExp(NEEDLE_RE.source, 'g');
    var mm;
    var seen = Object.create(null);
    while ((mm = re.exec(line))) {
      var v = mm[1] || mm[2] || mm[3];
      if (!v || seen[v] || !byName[v]) continue;
      seen[v] = 1;
      var cands = byName[v];
      var use = nearestRule(cands, j + 1);
      var first = firstDefRule(cands);
      rows.push({
        file: name, line: j + 1, v: v,
        stripped: use.stripped, legacyStripped: first.stripped,
        fromWiringFace: !!use.fromWiringFace, derived: !!use.derived, tgt: use.tgt,
        cls: isWiring(line, use) ? 'wiring' : 'presence',
        dup: cands.length > 1,
        text: rawLines[j].trim().slice(0, 120)
      });
    }
  }

  var dupGroups = 0, conflictGroups = 0;
  Object.keys(byName).forEach(function (k) {
    if (byName[k].length > 1) {
      dupGroups++;
      var differ = {};
      byName[k].forEach(function (d) { differ[d.stripped ? 1 : 0] = 1; });
      if (Object.keys(differ).length > 1) conflictGroups++;
    }
  });
  return { state: 'ok', name: name, faces: defs, rows: rows, dupGroups: dupGroups, conflictGroups: conflictGroups };
}

/** 目录普查：只吃 *.js */
function censusDir(dir) {
  var names = fs.readdirSync(dir).filter(function (f) { return /\.js$/.test(f); }).sort();
  var res = names.map(function (f) {
    return scanFile(f, fs.readFileSync(path.join(dir, f), 'utf8'), false);
  });
  return summarize(res);
}

function summarize(perFile) {
  var rows = [];
  var faces = 0, divergent = 0, dupGroups = 0, conflictGroups = 0;
  perFile.forEach(function (r) {
    if (r.state !== 'ok') divergent++;
    faces += r.faces.length;
    dupGroups += r.dupGroups;
    conflictGroups += r.conflictGroups;
    rows = rows.concat(r.rows);
  });
  var wiringBare = rows.filter(function (x) { return x.cls === 'wiring' && !x.stripped; });
  var wiringStripped = rows.filter(function (x) { return x.cls === 'wiring' && x.stripped; });
  var presenceBare = rows.filter(function (x) { return x.cls === 'presence' && !x.stripped; });
  var presenceStripped = rows.filter(function (x) { return x.cls === 'presence' && x.stripped; });
  var disagree = rows.filter(function (x) { return x.stripped !== x.legacyStripped; });
  return {
    state: faces ? 'ok' : 'family-absent',
    faces: faces, rows: rows.length, rowList: rows, files: perFile.length,
    wiringBare: wiringBare, wiringStrippedN: wiringStripped.length,
    presenceBareN: presenceBare.length, presenceStrippedN: presenceStripped.length,
    dupGroups: dupGroups, conflictGroups: conflictGroups,
    disagree: disagree, stripperDivergent: divergent
  };
}

/**
 * 判定只吃三件事：面扫到了没（⛔ `family-absent` 当绿）、接线族有没有裸面、剥注释口径等不等长。
 * 字样族与新旧两规则的分歧**只打印** —— 它们是给下一轮看的数，⛔ 参与红绿。
 */
function verdict(res) {
  return res.state === 'ok' && res.wiringBare.length === 0 && res.stripperDivergent === 0 ? 0 : 1;
}

var FIX = {
  good: [
    "var src = fs.readFileSync('tools/x.js','utf8');",
    "var w = wiringFace(src);",
    "if (w.indexOf('module.exports') >= 0) ok.push('接线在场');"
  ].join('\n'),
  bare: [
    "var p = fs.readFileSync('tools/x.js','utf8');",
    "if (p.indexOf('module.exports') >= 0) ok.push('接线在场');"
  ].join('\n'),
  derived: [
    "var raw = fs.readFileSync('tools/x.js','utf8');",
    "var eff = wiringFace(raw);",
    "var at = eff.indexOf('module.exports');"
  ].join('\n'),
  sameName: [
    "var t = fs.readFileSync('tools/b.js','utf8');",
    "var s = wiringFace(t);",
    "var mid = s.indexOf('module.exports');",
    "var s = fs.readFileSync('tools/a.js','utf8');",
    "if (s.indexOf('module.exports') >= 0) bad.push('没接线');"
  ].join('\n'),
  commented: [
    "var raw = fs.readFileSync('tools/x.js','utf8');",
    "var ok = 0; // 老话：if (raw.indexOf('module.exports') >= 0) 这一整段都是注释",
    "var w = wiringFace(raw);",
    "if (w.indexOf('module.exports') >= 0) bad.push('没导出');"
  ].join('\n'),
  lenient: [
    "var s = fs.readFileSync('tools/b.js','utf8');",
    "var s = wiringFace(s);",
    "if (s.indexOf('module.exports') >= 0) ok.push('接线在场');"
  ].join('\n'),
  presence: [
    "var p = fs.readFileSync('tools/x.js','utf8');",
    "if (p.indexOf('第 45 项') >= 0) reg.push('登记在场');"
  ].join('\n')
};

function one(src, legacy) { return summarize([scanFile('fixture.js', src, !!legacy)]); }

function selftest() {
  var bad = [];
  var ran = 0;
  function cell(tag, cond, why) { ran++; if (!cond) bad.push(tag + ' —— ' + why); }

  var g = one(FIX.good);
  cell('1 剥过的那一面判成"已剥"', g.wiringBare.length === 0 && g.wiringStrippedN === 1, 'wiringFace 取出来的面仍被判裸（裸 ' + g.wiringBare.length + '／已剥 ' + g.wiringStrippedN + '）');
  cell('2 那一手判成接线语义', g.rowList.length === 1 && g.rowList[0].cls === 'wiring', '两族没分开（现 ' + JSON.stringify(g.rowList.map(function (x) { return x.cls; })) + '）');

  var b = one(FIX.bare);
  cell('3 真裸面会红', b.wiringBare.length === 1, '拿未剥的 readFileSync 面问接线却没被抓出来（现 ' + b.wiringBare.length + ' 枚）');

  var d = one(FIX.derived);
  cell('4 派生面第二趟认得回', d.rowList.length === 1 && d.rowList[0].derived && d.wiringBare.length === 0, '派生面整族从普查里消失 = 尺瞎了，不是清零（现 ' + d.rowList.length + ' 枚）');

  var sn = one(FIX.sameName);
  cell('5 同名取使用点上方最近那一枚定义', sn.rowList.length === 2 && sn.rowList[1] && sn.rowList[1].stripped === false, '本格要判"裸"：上方最近那枚是 readFileSync（现 ' + JSON.stringify(sn.rowList.map(function (x) { return x.stripped; })) + '）');
  cell('6 旧口径在同一份夹具上判反', sn.rowList.length === 2 && sn.rowList[1].legacyStripped === true && sn.disagree.length >= 1, '旧口径也判裸 ⇒ 第 5 格是空尺（⛔ 只有新规则能过、旧规则也过）');

  var cm = one(FIX.commented);
  var cml = one(FIX.commented, true);
  cell('7 行尾注释里的针脚不算落点', cm.rowList.length === 1 && cm.wiringBare.length === 0, '把注释里那句当成了在场（现 ' + cm.rowList.length + ' 枚）');
  cell('8 委托真源比整行过滤多挡下的那一族有证人', cml.rowList.length === 2 && cml.wiringBare.length === 1, '旧口径没多抓到幻影（旧 ' + cml.rowList.length + ' 枚／裸 ' + cml.wiringBare.length + '）⇒ 第 7 格没有对照');

  var pr = one(FIX.presence);
  cell('9 字样族不落进接线计数', pr.rowList.length === 1 && pr.rowList[0].cls === 'presence' && pr.wiringBare.length === 0 && pr.presenceBareN === 1, '两族串了（现 ' + JSON.stringify(pr.rowList.map(function (x) { return x.cls; })) + '）');

  var empty = one('var a = 1;\nconsole.log(a);');
  cell('10 整族扫不到单独说话', empty.state === 'family-absent' && empty.faces === 0, '一枚面都没有时不许塌进"0 枚裸面 = 通过"（现 state=' + empty.state + '）');

  var two = summarize([scanFile('a.js', FIX.bare, false), scanFile('b.js', FIX.good, false)]);
  cell('11 逐份相加等于总账', two.rows === 2 && two.wiringBare.length === 1 && two.wiringStrippedN === 1 && two.files === 2, '合并口径自己都不闭合（行 ' + two.rows + '／裸 ' + two.wiringBare.length + '／剥 ' + two.wiringStrippedN + '）');

  var srcRaw = fs.readFileSync(__filename, 'utf8');
  var srcEff = stripMod.strip(srcRaw);          // 问的是"本件有没有真接上真源"，⛔ 拿注释里提一句当接线在场
  // ⚠️ 形态串用拼接写：整串出现在本文件里会让这一格自指命中（第 45 项 a 格同一族）
  var ownMarks = ['fun' + 'ction walk(', 'in' + 'Comment', 'lineComment' + 's:', 'strip' + 'Css('];
  var hitMark = ownMarks.filter(function (m) { return srcEff.indexOf(m) >= 0; });
  cell('12 本件不许长出自己的剥注释实现', hitMark.length === 0 && srcEff.indexOf("require('./strip" + "-comments.js')") >= 0, '第 45 项治的就是这一形：第三把尺（命中形态 ' + (hitMark.join('／') || '无') + '）');

  var eq = stripMod.lengthsOk(FIX.commented, 'js');
  cell('13 等长不变式在夹具上成立', eq, '不等长就没有"行号仍对得上"这一步，落点出处会指错行');

  var ln = one(FIX.lenient);
  cell('14 只报不判的那一维不参与红绿', ln.disagree.length === 1 && ln.wiringBare.length === 0 && verdict(ln) === 0,
    '新规则**撤掉**的那一类误报会把判定拖红 = 本尺在替下一轮做它没做的裁定（现分歧 ' + ln.disagree.length + ' 枚／裸面 ' + ln.wiringBare.length + ' 枚／判定 ' + verdict(ln) + '）');
  cell('15 整族扫不到真的会把判定拖红', verdict(empty) === 1, '「单独说话」只剩一句打印而不动退出码，下一轮没人回来重跑普查（现判定 ' + verdict(empty) + '）');
  cell('16 真裸面真的会把判定拖红', b.wiringBare.length === 1 && verdict(b) === 1, '计数对而判定不红 = 第 3 格那枚裸面进不了退出码（现判定 ' + verdict(b) + '）');

  var decl = (stripMod.strip(fs.readFileSync(__filename, 'utf8')).match(/^\s*cell\(/gm) || []).length;
  if (decl !== ran) {
    bad.push('格子数两本账对不上：源码里 ' + decl + ' 处 `cell(` 调用点，实跑 ' + ran + ' 声 —— 有格被条件或 return 跳过时，「全部通过」只剩 ' + ran + ' 格的证据');
  }
  console.log('接线面普查自证：' + ran + ' 格实跑／' + decl + ' 处调用点，夹具 ' + Object.keys(FIX).length + ' 份，' +
    (bad.length ? bad.length + ' 格不过' : '全部通过'));
  if (bad.length) { bad.forEach(function (x) { console.log('  [x] ' + x); }); return 1; }
  console.log('逐格只问一件事（新口径判对 ＋ 旧口径判反成对才算承重）');
  return 0;
}

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) { process.exitCode = selftest(); return; }
  var dir = path.join(__dirname);
  var res = censusDir(dir);
  var newerBareN = res.disagree.filter(function (x) { return !x.stripped && x.legacyStripped; }).length;
  if (argv.indexOf('--json') >= 0) {
    console.log(JSON.stringify({
      state: res.state, files: res.files, faces: res.faces, rows: res.rows,
      wiringBare: res.wiringBare.length, wiringStripped: res.wiringStrippedN,
      wiringBareAt: res.wiringBare.slice(0, 8).map(function (x) { return x.file + ':' + x.line + ' ' + x.v + ' ← ' + x.tgt; }),
      presenceBare: res.presenceBareN, presenceStripped: res.presenceStrippedN,
      dupGroups: res.dupGroups, conflictGroups: res.conflictGroups,
      disagree: res.disagree.length, newerBare: newerBareN,
      newerLenient: res.disagree.length - newerBareN, stripperDivergent: res.stripperDivergent
    }));
    process.exitCode = verdict(res);
    return;
  }

  console.log('接线面普查（真源 ' + path.relative(path.join(__dirname, '..'), __filename) + '｜扫 ' + res.files + ' 份 tools/*.js）');
  console.log('  状态       ' + res.state + (res.state === 'family-absent' ? ' —— 一枚面都没扫到，⛔ 这不等于"没有裸面"' : ''));
  console.log('  面定义     ' + res.faces + ' 枚｜针脚落点 ' + res.rows + ' 枚');
  console.log('  接线族     裸面 ' + res.wiringBare.length + ' 枚／已剥 ' + res.wiringStrippedN + ' 枚');
  res.wiringBare.slice(0, 8).forEach(function (x) { console.log('    裸 ' + x.file + ':' + x.line + '  ' + x.v + ' ← ' + x.tgt + (x.dup ? ' ‡同名' : '') + '  | ' + x.text.slice(0, 80)); });
  console.log('  字样族     裸面 ' + res.presenceBareN + ' 枚／已剥 ' + res.presenceStrippedN + ' 枚（只数不判）');
  var newerBare = res.disagree.filter(function (x) { return !x.stripped && x.legacyStripped; }).length;
  var newerLenient = res.disagree.length - newerBare;
  console.log('  只报不判   同名定义组 ' + res.dupGroups + ' 组（其中两枚口径不同 ' + res.conflictGroups + ' 组）；新旧两规则判得不一致的落点 ' + res.disagree.length + ' 枚 = 新规则**补上**的裸面 ' + newerBare + ' 枚／新规则**撤掉**的误报 ' + newerLenient + ' 枚；剥注释口径不等长的文件 ' + res.stripperDivergent + ' 份');
  if (res.disagree.length) {
    console.log('  分歧前 5 枚：');
    res.disagree.slice(0, 5).forEach(function (x) { console.log('    ' + x.file + ':' + x.line + '  ' + x.v + '  新判' + (x.stripped ? '剥' : '裸') + '／旧判' + (x.legacyStripped ? '剥' : '裸')); });
  }
  process.exitCode = verdict(res);
}

module.exports = {
  scanFile: scanFile, censusDir: censusDir, summarize: summarize, selftest: selftest,
  verdict: verdict, FIX: FIX
};
if (require.main === module) main();
