/**
 * 「剥注释只有一把尺」对账（批次 332 / 队列 #134，挂在 `npm run check` 第 45 项）。
 *
 * 要拦的事（AGENTS §5「静态 grep 方法体时，注释也照样进证据」的机器版）：
 * 盘上曾躺着 **9 份互不相同**的剥注释实现（取证 `.workbuddy/ruler332b-1fd1c8df.log`）。
 * 它们不会崩，只会让「幽灵调用对账」「死方法对账」「上界读回来」这些静态判据
 * 读到被注释污染（或被抹平）的源码 —— 红的是别的格子，或者干脆不红。
 *
 *   node tools/audit-comment-stripper.js            // 核对，红了退出非 0
 *   node tools/audit-comment-stripper.js --selftest // 逐格对照（纯内存，一个字节都不读盘）
 *   node tools/audit-comment-stripper.js --json     // 同一份结论机读
 *
 * 判据两类，缺一不可：
 * ① **形状**：每个消费点必须是薄委托（body 里出现 `commentStrip.strip` / `commentStrip.stripCss`），
 *    且**登记的口径**与**调用的那一手**一致 —— JS 面走 `strip`，CSS/HTML 面走 `stripCss`
 *    （两口径不可互换是量出来的：96 份里 92 份剥得不等，合计 17097 行）；
 * ② **行为**：拿真实语料真跑一遍等长不变式（`lengthsOk`），不是只看注释里怎么声明。
 *
 * 两处**登记在册**的例外（`EXEMPT`，理由必须非空）：按行筛的 `codeOf` 与只做在场断言的 `strip` ——
 * 它们不承诺等长，因为调用方不做偏移换算。豁免按「文件 + 名字」认，不按行号认
 * （AGENTS §5「台账里写死的文件:行号是一枚会烂的引用」）。
 */
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var ROOT = path.join(__dirname, '..');
var SOURCE_FILE = 'tools/strip-comments.js';
var SELF_FILE = 'tools/audit-comment-stripper.js';

// 消费点登记表：mode = 这一处读的文本是哪一口；fallback = 允许自带兜底实现（必须出声）
var CONSUMERS = [
  { file: 'tools/check.js', name: 'stripComments', mode: 'js', fallback: true },
  { file: 'tools/audit-dark-theme.js', name: 'stripComments', mode: 'js', fallback: false },
  { file: 'tools/audit-dark-theme.js', name: 'stripCssComments', mode: 'css', fallback: false },
  { file: 'tools/integration-test.js', name: 'stripComments', mode: 'js', fallback: false }
];

// 登记在册的例外（理由为空 = 这一格红）
var EXEMPT = [
  {
    file: 'tools/integration-test.js',
    name: 'codeOf',
    why: '按行筛（丢整行 + 截行尾 //），只服务「本体内不许出现某名字」那一族在场判断；调用方不做偏移换算，故不承诺等长'
  },
  {
    file: 'omitone-popup-log-test.cjs',
    name: 'strip',
    why: '块注释换成一个空格，只用于日志名在场断言；该套件没有一把尺读偏移'
  }
];

// CSS/HTML 那一面的等长语料（真源自己选的样，改了要同步这里）
var CSS_CORPUS = ['popup/popup.html', 'popup/pet.css'];

// 候选定义的名字：以 strip / codeOf / commentStrip 开头（变名要同步这张表）
var STRIP_NAME = /^(strip[A-Za-z0-9_]*|codeOf[A-Za-z0-9_]*|commentStrip[A-Za-z0-9_]*)$/;
// 「这一手真在剥注释」的形状痕迹：既提到块注释这个 token，又在造空格／走下标
var SIGN_TOKEN = ['/*', '\\/*', '[\\s\\S]', "'*'", '"*"'];
var SIGN_PAD = ["' '", '" "', 'new Array(', 'charCodeAt', 'repeat('];
// 委托的凭据：调的是真源导出的那枚模块对象
var DELEG_MARK = 'commentStrip.';
// 取源的凭据：必须按 require 拿到真源那一份字节（散文里提到文件名不算）
var REQUIRE_SRC = /require\(\s*['"][^'"]*strip-comments\.js['"]\s*\)/;

function signHits(body) {
  var a = false, b = false;
  for (var i = 0; i < SIGN_TOKEN.length; i++) if (body.indexOf(SIGN_TOKEN[i]) >= 0) { a = true; break; }
  for (var j = 0; j < SIGN_PAD.length; j++) if (body.indexOf(SIGN_PAD[j]) >= 0) { b = true; break; }
  return a && b;
}

/** 从定义那一行起按花括号深度取到本体结束（含首行）；没开括号就只取本行。 */
function bodyAt(lines, startIdx) {
  var depth = 0, opened = false, out = [];
  for (var i = startIdx; i < lines.length; i++) {
    out.push(lines[i]);
    for (var j = 0; j < lines[i].length; j++) {
      var c = lines[i].charAt(j);
      if (c === '{') { depth++; opened = true; } else if (c === '}') depth--;
    }
    if (opened && depth <= 0) break;
    if (!opened) {
      if (i > startIdx) break;
      if (lines[i].indexOf('{') < 0 && lines[i].indexOf('=>') >= 0) break;
    }
  }
  return out.join('\n');
}

var DEF_RES = [
  /^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/,
  /^\s*(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\b/,
  /^\s*(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/
];

/** 扫出一份文本里所有候选剥注释定义：名字 + 磁盘行号 + 本体。 */
function findDefs(rel, text) {
  var lines = String(text).split(/\r?\n/);
  var defs = [];
  for (var i = 0; i < lines.length; i++) {
    var name = null;
    for (var k = 0; k < DEF_RES.length; k++) {
      var m = lines[i].match(DEF_RES[k]);
      if (m) { name = m[1]; break; }
    }
    if (!name || !STRIP_NAME.test(name)) continue;
    defs.push({ file: rel, name: name, line: i + 1, body: bodyAt(lines, i) });
  }
  return defs;
}

function inList(list, def) {
  for (var i = 0; i < list.length; i++) if (list[i].file === def.file && list[i].name === def.name) return list[i];
  return null;
}

function at(def) { return def.file + ':' + def.line + ' ' + def.name; }

/** 别名那一手：body 里转手指向的其它剥注释名字，是否都登记过。 */
function danglingTargets(rel, def, files) {
  var bad = [];
  var re = /\b([A-Za-z_$][\w$]*[Ss]trip[A-Za-z0-9_$]*|codeOf[A-Za-z0-9_]*)\s*\(/g;
  var m;
  while ((m = re.exec(def.body))) {
    var callee = m[1];
    if (callee === def.name) continue;
    var fake = { file: rel, name: callee, line: def.line, body: '' };
    if (inList(CONSUMERS, fake) || inList(EXEMPT, fake)) continue;
    // 只有当这一把手在同一份文件里真的定义了，才算"转手给未登记的那一手"
    if (new RegExp('function\\s+' + callee + '\\b|(?:var|let|const)\\s+' + callee + '\\s*=').test(files[rel] || '')) bad.push(callee);
  }
  return bad;
}

/**
 * 纯函数判定层：files = { 相对路径: 文本 }，extra = { gitError, unreadable, source, lengthRan, lengthBreaks }。
 * 逐格对照靠它（不读盘、不跑 git），真实核对也靠它。
 */
function audit(files, extra) {
  var reds = [];
  var notes = [];
  files = files || {};
  extra = extra || {};
  var stats = { defs: 0, delegators: 0, aliases: 0, impls: 0, exempted: 0, files: 0 };
  var exemptLive = {};

  // ---- 0. 扫描面本身读得出吗（读不出单独说，不许塌进"没有问题"）----
  if (extra.gitError) {
    reds.push('扫描面读不出：git ls-files 答不上来（' + String(extra.gitError).slice(0, 60) +
      '）—— 这一族不许读成"没有副本"');
    return { reds: reds, notes: notes, stats: stats };
  }
  var unreadable = extra.unreadable || [];
  if (unreadable.length) {
    reds.push('有 ' + unreadable.length + ' 份文件在扫描面上却读不回来（' + unreadable.slice(0, 3).join(', ') +
      (unreadable.length > 3 ? ' …' : '') + '）—— 少扫几页不等于扫过了');
  }

  // ---- 1. 真源自己在场、导出齐全 ----
  if (files[SOURCE_FILE] == null) {
    reds.push('真源 ' + SOURCE_FILE + ' 不在扫描面上 —— 全仓的剥注释口径无处落地，读不出当失败');
  }
  if (extra.source && extra.source.exports) {
    var ex = extra.source.exports;
    if (typeof ex.strip !== 'function' || typeof ex.stripCss !== 'function' || typeof ex.lengthsOk !== 'function') {
      reds.push('真源没同时导出 strip / stripCss / lengthsOk —— 少一手就有一面消费点拿到的是别的尺');
    }
  } else if (files[SOURCE_FILE] != null) {
    reds.push('真源 require 不回来（extra.source 没交）—— 三_hand 消费点拿的是哪一份字节读不出，不许当对上了');
  }

  // ---- 2. 消费表里每一页都要真的按 require 取到真源 ----
  var byFile = {};
  CONSUMERS.forEach(function (c) { byFile[c.file] = true; });
  Object.keys(byFile).forEach(function (rel) {
    if (files[rel] == null) return; // 缺定义那一格在下面点名，这里不重复
    if (!REQUIRE_SRC.test(files[rel])) {
      reds.push(rel + ' 没有一句 require 拿到 strip-comments.js —— 委托看着像接了真源，其实接的是另一份字节');
    }
  });

  // ---- 2b. 两张名单不许同时认领同一个 file#name（豁免会静默盖掉消费检查）----
  CONSUMERS.forEach(function (c) {
    if (inList(EXEMPT, c)) {
      reds.push(c.file + '#' + c.name + ' 既登记为消费点又登记为豁免 —— 两个身份时尺不知道听谁的，先删掉一个');
    }
  });

  // ---- 3. 逐个候选定义定性 ----
  var names = Object.keys(files);
  for (var n = 0; n < names.length; n++) {
    var rel = names[n];
    if (rel === SELF_FILE) continue; // 本尺自己的扫描函数不算（按文件名整份排除，⑰⑱ 证明这一手承重）
    var defs = findDefs(rel, files[rel]);
    stats.files++;
    for (var d = 0; d < defs.length; d++) {
      var def = defs[d];
      stats.defs++;
      if (rel === SOURCE_FILE) continue; // 真源自己是唯一允许带实现的一份
      var sign = signHits(def.body);
      var delegating = def.body.indexOf(DELEG_MARK) >= 0;
      var exm = inList(EXEMPT, def);
      var csm = inList(CONSUMERS, def);

      // 豁免只在「这一手确实带着实现」或「它已经改走真源（名单过期）」时说话；
      // 两者都不是的只是别名，走别名那一支 —— 否则同名的别名会被误判成"过期通行证"
      if (exm && !delegating && !sign) {
        stats.aliases++;
        var badEx = danglingTargets(rel, def, files);
        if (badEx.length) {
          reds.push(at(def) + ' 这层别名转手给了 ' + badEx.join('/') + '，而那一手既不在消费表也不在豁免名单 —— 别名可以，转到未登记的那一把手不行');
        }
        continue;
      }

      if (exm) {
        if (!String(exm.why || '').trim()) {
          reds.push(at(def) + ' 登记在豁免名单里却没写理由 —— 「先允许再补理由」就是把闸拆了');
        }
        if (delegating) {
          reds.push(at(def) + ' 登记为豁免，本体却已改走真源 —— 名单过期要删条目，留着等于给下一份真副本发通行证');
          continue;
        }
        stats.exempted++;
        exemptLive[def.file + '#' + def.name] = true;
        continue;
      }

      if (delegating) {
        stats.delegators++;
        if (!csm) {
          reds.push(at(def) + ' 是薄委托却没登记进消费表 —— 新消费点要么登记口径（js/css），要么不进门');
          continue;
        }
        var wantCall = csm.mode === 'css' ? 'commentStrip.stripCss(' : 'commentStrip.strip(';
        if (def.body.indexOf(wantCall) < 0) {
          reds.push(at(def) + ' 登记为 ' + csm.mode + ' 口径，本体却没调 ' + wantCall +
            ' —— 表与盘不一致，两口径不可互换（CSS 面漏剥会污染颜色对账，js 面误剥会吃进 url(//cdn)）');
        }
        if (sign) {
          if (!csm.fallback) {
            reds.push(at(def) + ' 自带第二把尺（兜底实现）却没登记 fallback —— 第二把尺必须登记，不许藏在委托体里');
            continue;
          }
          var flag = (def.body.match(/([A-Za-z_$][\w$]*[Ff]allback[A-Za-z0-9_$]*)\s*=\s*true/) || [])[1];
          if (!flag) {
            reds.push(at(def) + ' 有兜底却没有旗标 —— 走了旧口径没人知道，等于静默换尺');
          } else {
            var hits = (files[rel].match(new RegExp('\\b' + flag + '\\b', 'g')) || []).length;
            if (hits < 3) {
              reds.push(at(def) + ' 的旗标 ' + flag + ' 全文只出现 ' + hits +
                ' 次（声明 + 置位之外没有一处被读）—— 没人读的旗标是一条恒绿的空尺');
            } else {
              notes.push(rel + ' 的 ' + flag + ' 被读 ' + (hits - 2) + ' 处（兜底出声）');
            }
          }
        }
        continue;
      }

      if (sign) {
        stats.impls++;
        reds.push(at(def) + ' 是一份**没登记的剥注释实现** —— 要么改走真源，要么进 EXEMPT 并写清为什么不承诺等长（消费表里的薄委托不算这一族）');
        continue;
      }

      stats.aliases++;
      var bad = danglingTargets(rel, def, files);
      if (bad.length) {
        reds.push(at(def) + ' 这层别名转手给了 ' + bad.join('/') + '，而那一手既不在消费表也不在豁免名单 —— 别名可以，转到未登记的那一把手不行');
      }
    }
  }

  // ---- 4. 表与盘双向相等（登记了却没找到委托 = 那条没人守）----
  var seen = {};
  names.forEach(function (rel) {
    if (rel === SELF_FILE) return;
    findDefs(rel, files[rel]).forEach(function (def) {
      if (def.body.indexOf(DELEG_MARK) >= 0) seen[def.file + '#' + def.name] = true;
    });
  });
  for (var i2 = 0; i2 < CONSUMERS.length; i2++) {
    var key = CONSUMERS[i2].file + '#' + CONSUMERS[i2].name;
    if (!seen[key]) {
      reds.push('消费表里的 ' + key + ' 在盘上找不到薄委托（改名／搬走／换实现都要同步这张表）—— 表与盘各说一半时谁都不知道该信谁');
    }
  }
  for (var i3 = 0; i3 < EXEMPT.length; i3++) {
    var ekey = EXEMPT[i3].file + '#' + EXEMPT[i3].name;
    if (!exemptLive[ekey]) {
      reds.push('豁免名单里的 ' + ekey + ' 没有挡住任何一份真实现（条目过期／形状被改写）—— 过期的通行证会让下一份真副本顶着旧理由过关');
    }
  }

  // ---- 5. 卫生格：一处都没扫到 = 定义形状被整体改写，这把尺扫不到东西 ----
  if (stats.defs === 0) {
    reds.push('整个扫描面里一个候选定义都没扫到（文件 ' + stats.files + ' 份）—— 定义形状被改写时这把尺会静默变成 0 命中，那是最坏的一种绿');
  }

  // ---- 6. 行为不变量：真实语料上真跑一遍等长 ----
  var breaks = extra.lengthBreaks || [];
  if (breaks.length) {
    reds.push('等长不变式在真实语料上破了 ' + breaks.length + ' 份（' + breaks.slice(0, 4).join(', ') +
      (breaks.length > 4 ? ' …' : '') + '）—— 剥完长度变了，后面所有偏移换算整体错位');
  }
  if (extra.lengthRan === false) {
    reds.push('等长那一格没真跑（extra.lengthRan=false）—— 只看注释里怎么声明等于没有尺');
  }

  return { reds: reds, notes: notes, stats: stats };
}

/* ================= 真实核对（读盘） ================= */

function listTracked() {
  var r = cp.spawnSync('git', ['ls-files', '-z', '*.js', '*.cjs'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  if (r.error || r.status !== 0) return { error: String((r.error && r.error.code) || r.status || 'unknown') };
  return { list: String(r.stdout || '').split('\0').filter(Boolean) };
}

function collect() {
  var g = listTracked();
  if (g.error) return { gitError: g.error, files: {}, unreadable: [] };
  var files = {};
  var unreadable = [];
  g.list.forEach(function (rel) {
    try {
      files[rel] = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    } catch (e) {
      unreadable.push(rel);
    }
  });
  return { files: files, unreadable: unreadable };
}

function runReal() {
  var got = collect();
  var sc = null;
  try { sc = require('./strip-comments.js'); } catch (e) { sc = null; }
  // 真源刚写好还没进 git 名单时，判据问的是「读不读得到」而不是「提交没提交」——
  // 但副本普查仍只覆盖已跟踪文件，这一条边界要一起说出来（下面以 note 落话）。
  if (!got.gitError && got.files[SOURCE_FILE] == null) {
    try {
      got.files[SOURCE_FILE] = fs.readFileSync(path.join(ROOT, SOURCE_FILE), 'utf8');
      got.sourceUntracked = true;
    } catch (e) {
      got.sourceUntracked = false;
    }
  }

  var breaks = [];
  var ran = false;
  if (sc && !got.gitError) {
    ran = true;
    Object.keys(got.files).forEach(function (rel) {
      try {
        if (!sc.lengthsOk(got.files[rel], 'js')) breaks.push(rel);
      } catch (e) { breaks.push(rel + '(抛)'); }
    });
    CSS_CORPUS.forEach(function (rel) {
      var text = null;
      try { text = fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (e) { text = null; }
      if (text == null) { breaks.push(rel + '(读不到)'); return; }
      try {
        if (!sc.lengthsOk(text, 'css')) breaks.push(rel);
      } catch (e) { breaks.push(rel + '(抛)'); }
    });
  }

  var res = audit(got.files, {
    gitError: got.gitError,
    unreadable: got.unreadable,
    source: sc ? { exports: sc } : null,
    lengthBreaks: breaks,
    lengthRan: ran
  });

  // 身份同一：各消费方解析到的必须是同一份字节
  if (got.sourceUntracked) {
    res.notes.push('真源 ' + SOURCE_FILE + ' 还没进 git 名单 —— 本轮按盘上那份判，副本普查只覆盖已跟踪文件');
  }
  var one = null;
  try { one = require.resolve(path.join(ROOT, SOURCE_FILE)); } catch (e) { one = null; }
  if (!one) {
    res.reds.push('真源路径解析不出来（require.resolve 失败）—— 「谁在跑」这一格读不出，不许当都对上了');
  }

  res.stats.corpus = Object.keys(got.files).length;
  res.stats.sourceRealpath = one;
  return res;
}

/* ================= 逐格对照（纯内存） ================= */

var F_SRC = String.raw`// 真源本体
function walk(s) { var c = s.charCodeAt(0); return s.replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); }); }
module.exports = { strip: 1, stripCss: 1, lengthsOk: 1 };
`;

var F_CHECK = String.raw`var commentStrip = (function () { try { return require('./strip-comments.js'); } catch (e) { return null; } })();
var commentStripFallback = false;
function stripComments(source) {
  if (commentStrip) return commentStrip.strip(source);
  commentStripFallback = true;
  return String(source).replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); });
}
if (commentStripFallback) console.log('走了旧口径');
`;

var F_DARK = String.raw`var commentStrip = (function () { try { return require('./strip-comments.js'); } catch (e) { return null; } })();
function stripComments(s) { var str = String(s); if (!commentStrip) throw new Error('取不到'); return commentStrip.strip(str); }
function stripCssComments(s) { var str = String(s); if (!commentStrip) throw new Error('取不到'); return commentStrip.stripCss(str); }
`;

var F_ITEST = String.raw`var commentStrip = (function () { try { return require('./strip-comments.js'); } catch (e) { return null; } })();
function stripComments(src) { var s = String(src); if (!commentStrip) throw new Error('取不到'); return commentStrip.strip(s); }
  var codeOf = function (body) { return stripComments(body); };
  var codeOf = function (src) {
    return String(src).split('\n').filter(function (line) { var t = line.trim(); return t.indexOf('*') !== 0 && t.indexOf('/*') !== 0; })
      .map(function (line) { for (var i = 0; i < line.length; i++) { if (line.charCodeAt(i) === 47 && line.charCodeAt(i + 1) === 47) return line.slice(0, i); } return line; })
      .join('\n');
  };
`;

var F_POPUP = String.raw`  const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
  const viewCode = strip(src);
`;

function baseFiles() {
  var map = {};
  map[SOURCE_FILE] = F_SRC;
  map['tools/check.js'] = F_CHECK;
  map['tools/audit-dark-theme.js'] = F_DARK;
  map['tools/integration-test.js'] = F_ITEST;
  map['omitone-popup-log-test.cjs'] = F_POPUP;
  return map;
}

var SC_OK = { exports: { strip: function (s) { return s; }, stripCss: function (s) { return s; }, lengthsOk: function () { return true; } } };
var CLEAN = { source: SC_OK, lengthRan: true, lengthBreaks: [] };

function ok(msg) { console.log('  [ok] ' + msg); return true; }
function no(msg) { console.log('  [x] ' + msg); return false; }

function selftest() {
  var cells = [];

  function expectRed(id, desc, map, extra, needle) {
    var res = audit(map, extra || CLEAN);
    var hit = res.reds.some(function (x) { return x.indexOf(needle) >= 0; });
    if (hit) ok(id + ' ' + desc);
    else no(id + ' ' + desc + ' —— 期望含「' + needle + '」，实读 ' + JSON.stringify(res.reds.slice(0, 3)));
    cells.push(hit);
    return hit;
  }

  function expectClean(id, desc, map, extra) {
    var res = audit(map, extra || CLEAN);
    if (res.reds.length === 0) ok(id + ' ' + desc);
    else no(id + ' ' + desc + ' —— 期望 0 红，实读 ' + JSON.stringify(res.reds.slice(0, 3)));
    cells.push(res.reds.length === 0);
    return res.reds.length === 0;
  }

  expectClean('①', '干净夹具（真源 + 四枚登记委托 + 两枚豁免 + 两枚别名）一条都不红', baseFiles());

  var m2 = baseFiles();
  m2['tools/audit-switch-budget.js'] = String.raw`function stripAll(src) {
  return String(src).replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); });
}
`;
  expectRed('②', '别处冒出一份没登记的剥注释实现 → 红并点名 文件:行号', m2, null,
    'tools/audit-switch-budget.js:1 stripAll 是一份**没登记的剥注释实现**');

  var m3 = baseFiles();
  m3['tools/integration-test.js'] = m3['tools/integration-test.js'].replace("require('./strip-comments.js')", "require('./other-ruler.js')");
  expectRed('③', '取源那手改成别的模块 → 红（require 的 basename 必须真是 strip-comments.js）', m3, null,
    'tools/integration-test.js 没有一句 require 拿到 strip-comments.js');

  var keepExempt = EXEMPT.slice();
  EXEMPT.length = 0;
  EXEMPT.push({ file: 'tools/integration-test.js', name: 'codeOf', why: '' });
  EXEMPT.push({ file: 'omitone-popup-log-test.cjs', name: 'strip', why: '在场断言，不读偏移' });
  expectRed('④', '豁免条目理由写成空串 → 红（先允许再补理由等于把闸拆了）', baseFiles(), null, '却没写理由');
  EXEMPT.length = 0;
  keepExempt.forEach(function (x) { EXEMPT.push(x); });

  var keepConsumers = CONSUMERS.slice();
  CONSUMERS.push({ file: 'tools/integration-test.js', name: 'codeOf', mode: 'js', fallback: false });
  expectRed('④b', '同一个 file#name 既进消费表又进豁免名单 → 红（豁免会静默盖掉消费检查）', baseFiles(), null,
    '既登记为消费点又登记为豁免');
  CONSUMERS.length = keepConsumers.length;

  var m5 = baseFiles();
  m5['omitone-popup-log-test.cjs'] = String.raw`  const strip = t => commentStrip.strip(t);
`;
  expectRed('⑤', '豁免对象已改走真源（条目过期）→ 红，不许留着当通行证', m5, null, '本体却已改走真源');

  var m5b = baseFiles();
  delete m5b['omitone-popup-log-test.cjs'];
  expectRed('⑤b', '豁免条目在盘上没挡住任何真实现 → 单独红（过期通行证比没名单更贵）', m5b, null,
    '没有挡住任何一份真实现');

  var m6 = baseFiles();
  m6['tools/audit-dark-theme.js'] = m6['tools/audit-dark-theme.js'].replace('commentStrip.stripCss(str)', 'commentStrip.strip(str)');
  expectRed('⑥', 'CSS/HTML 面调了 js 那一手 → 红（两口径不可互换是量出来的）', m6, null, '登记为 css 口径，本体却没调');

  var m6b = baseFiles();
  m6b['tools/audit-dark-theme.js'] = m6b['tools/audit-dark-theme.js'].replace('commentStrip.strip(str); }\nfunction stripCssComments', 'commentStrip.stripCss(str); }\nfunction stripCssComments');
  expectRed('⑦', '反方向：js 面调了 CSS 那一手 → 红（mode 与调用一致这一格两侧各钉一次）', m6b, null, '登记为 js 口径，本体却没调');

  var m8 = baseFiles();
  m8['tools/audit-dark-theme.js'] = m8['tools/audit-dark-theme.js'].replace('function stripCssComments(s)', 'function stripCssText(s)');
  expectRed('⑧', '登记过的消费点在盘上找不到（改名／搬走）→ 红', m8, null, '在盘上找不到薄委托');

  var m9 = {};
  m9[SOURCE_FILE] = F_SRC;
  m9['tools/whatever.js'] = 'function doThing(a) { return a; }\n';
  expectRed('⑨', '整面一个候选都没扫到 → 卫生格单独红，不许读成"通过"', m9, null, '一个候选定义都没扫到');

  expectRed('⑩', '扫描面上有文件读不回来 → 单独红（少扫几页不等于扫过了）', baseFiles(),
    { source: SC_OK, lengthRan: true, lengthBreaks: [], unreadable: ['tools/x.js', 'tools/y.js'] }, '读不回来');

  expectRed('⑪', 'git ls-files 答不出 → 红「不许读成没有副本」', baseFiles(),
    { source: SC_OK, lengthRan: false, gitError: 'ENOENT' }, '扫描面读不出');

  expectRed('⑫', '真实语料上等长破了 → 红并数出份数', baseFiles(),
    { source: SC_OK, lengthRan: true, lengthBreaks: ['page.js', 'content.js'] }, '等长不变式在真实语料上破了 2 份');

  expectRed('⑬', '等长那一格没真跑（只读注释）→ 红', baseFiles(),
    { source: SC_OK, lengthRan: false, lengthBreaks: [] }, '等长那一格没真跑');

  var m14 = baseFiles();
  m14['tools/check.js'] = String.raw`var commentStrip = (function () { try { require('./strip-comments.js'); } catch (e) { return null; } })();
var commentStripFallback = false;
function stripComments(source) {
  if (commentStrip) return commentStrip.strip(source);
  commentStripFallback = true;
  return String(source).replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); });
}
`;
  expectRed('⑭', '兜底旗标全文没人读 → 红（没人读的旗标是一条恒绿的空尺）', m14, null, '没有一处被读');

  var m15 = baseFiles();
  m15['tools/audit-dark-theme.js'] = String.raw`var commentStrip = (function () { try { return require('./strip-comments.js'); } catch (e) { return null; } })();
function stripComments(s) {
  if (commentStrip) return commentStrip.strip(s);
  return String(s).replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); });
}
function stripCssComments(s) { var str = String(s); return commentStrip ? commentStrip.stripCss(str) : str; }
`;
  expectRed('⑮', '消费点自带第二把尺却没登记 fallback → 红', m15, null, '却没登记 fallback');

  var m16 = baseFiles();
  m16['tools/integration-test.js'] = String.raw`var commentStrip = (function () { try { return require('./strip-comments.js'); } catch (e) { return null; } })();
function stripComments(src) { return commentStrip.strip(src); }
  function codeOfAlias(body) { return loneStrip(body); }
  function loneStrip(body) { return String(body).replace(/\/\*[\s\S]*?\*\//g, ' '); }
`;
  expectRed('⑯', '别名转手指向一份没登记实现 → 红（别名可以，转到未登记的那一把手不行）', m16, null,
    '转手给了 loneStrip');

  expectRed('⑰', '真源没同时导出 strip / stripCss / lengthsOk → 红', baseFiles(),
    { source: { exports: { strip: function () {} } }, lengthRan: true, lengthBreaks: [] }, '没同时导出');

  var m18 = baseFiles();
  m18[SELF_FILE] = String.raw`function stripNothing(s) { return String(s).replace(/\/\*[\s\S]*?\*\//g, ' '); }
function codeOfSelf(t) { return t.charCodeAt(0); }
`;
  expectClean('⑱', '本尺自己的扫描函数不被当成副本（按文件名整份排除）', m18);

  var savedSelf = SELF_FILE;
  SELF_FILE = 'tools/definitely-not-this-one.js';
  var r19 = audit(m18, CLEAN);
  var pass19 = r19.reds.some(function (x) { return x.indexOf('没登记的剥注释实现') >= 0; });
  if (pass19) ok('⑲ 摘掉"排除本尺自己"那一手 → 立刻点名（证明 ⑱ 的放行承重）');
  else no('⑲ 摘掉排除后仍然 0 红 —— ⑱ 的放行不是那一手给的，实读 ' + JSON.stringify(r19.reds.slice(0, 3)));
  cells.push(pass19);
  SELF_FILE = savedSelf;

  var bad = cells.filter(function (x) { return !x; }).length;
  console.log('自检：' + (cells.length - bad) + ' / ' + cells.length + ' 格通过');
  return bad === 0;
}

if (require.main === module) {
  if (process.argv.indexOf('--selftest') >= 0) process.exit(selftest() ? 0 : 1);
  var res = runReal();
  if (process.argv.indexOf('--json') >= 0) {
    console.log(JSON.stringify({
      consumers: CONSUMERS.length, exempt: EXEMPT.length,
      stats: res.stats, reds: res.reds, notes: res.notes
    }));
    process.exit(res.reds.length ? 1 : 0);
  }
  res.notes.forEach(function (x) { console.log('  [note] ' + x); });
  if (res.reds.length) {
    res.reds.forEach(function (x) { console.log('  [x] ' + x); });
    console.log('[x] 剥注释只有一把尺 对账未通过：' + res.reds.length + ' 条');
    process.exit(1);
  }
  console.log('[ok] 剥注释只有一把尺：消费 ' + res.stats.delegators + ' 处 / 别名 ' + res.stats.aliases +
    ' 处 / 豁免 ' + res.stats.exempted + ' 处 / 候选定义 ' + res.stats.defs + ' 处 / 语料 ' + res.stats.corpus + ' 份');
  process.exit(0);
}

module.exports = {
  audit: audit,
  findDefs: findDefs,
  signHits: signHits,
  CONSUMERS: CONSUMERS,
  EXEMPT: EXEMPT,
  SOURCE_FILE: SOURCE_FILE,
  SELF_FILE: SELF_FILE,
  CSS_CORPUS: CSS_CORPUS,
  selftest: selftest,
  // 真盘一层：check.js 第 45 项要在自己进程里问一次「盘上现在到底几处副本」，
  // 不经过这一层它就只能跑到夹具，那是一把量不到现场的尺。
  auditCommentStripper: runReal
};
