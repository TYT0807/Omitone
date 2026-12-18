#!/usr/bin/env node
/* audit-agents-cell-claims.js —— 核「AGENTS.md 里写死的那句『N 格』有没有证人」（批次 357，队列 #156）。
 *
 * 为什么要这一条：
 *   AGENTS.md 用「判定分七格」「站点标语五格」「八格」「五格各占一格」这类句子当判据本身 ——
 *   它们是**给下一轮接手的人读的契约**，不是一句修辞。可这一族从前只有半把尺：
 *   第 38 项盯着 §1.05 那一枚（拿 `check-concurrency.js` 的 VERDICTS 长度成对），
 *   第 37 项只比对 field-bridge「打印的格数 vs 模块 CELLS 长度」（码对码，不碰守则那句话），
 *   剩下四枚（§2 #15 / §2 #17 / §7.7 / §7.9b）**盘上没有任何一尺读过**。
 *   一次性只读探针（`.workbuddy/t153-probe-statecells-1fd1c8df.js`，批次 356 跑过、批次 357 复量）量到的：
 *   把这四句里的数量词各 +1（五→六、八→九），`node tools/check.js` 照样**全绿**；
 *   同一发注入落在 §1.05 那一句上，第 38 项当场点名。也就是说这四句「写死在守则里的状态格数」
 *   与真源之间是**单向的**：真源加一格、少一格、改名，守则不会知道自己过时了。
 *   最坏的方向不是数字漂，是**假绿**：某轮把 `no-script` 并进 `unreadable`，
 *   守则还写着「八格，读不出永远不许读成 stale」，人照着八格去数现场日志，
 *   数到第七格就会以为"扩展坏了"—— 这正是 §2 #12 反复禁止的「压成两态」。
 *
 * 判据口径（故意做窄，同 §5「会误报的守卫和没有守卫一样害人」）：
 *   ① 射程 = AGENTS.md 里形如 `[二三四五六七八九十]格` / `[0-9][0-9]?格` 的**数量断言**。
 *      「各占一格」「单独占一格」那一族散文里的「一格」不进射程：它断言的是"分开记账"这件事，
 *      不是某个状态集的大小，把它算进来只会逼人在尺里塞掩码表。
 *   ② 每一枚射程内的断言必须在名册里有归处，三选一：
 *      `witness` —— 本尺自己从真源把状态名数回来与它成对；
 *      `owned` —— 别的项已经成对盯着（登记**指针**并核验指针还活着，不在这里再抄一份基准，§2 #23）；
 *      `no-pair` —— 现场证明这一族天生没有可对的那把数（写清为什么），并核验"没有成对"这件事还成立。
 *      三样都不是 → `unlisted` 红。这条是**总闸**：往后往守则里加一句「N 格」而没有证人，当场拦。
 *   ③ 读不出永远单独占一格（§2 #12）：真源文件读不回来、锚函数切不出来、
 *      切出来一处状态名都没扫到、数量词那一行改了写法 —— 各占各的格子，
 *      一律红，且**绝不许塌进"通过"或"没有这种东西"**。
 *   ④ 空尺禁令（§5 批次 315）：名册自己为空、或某格只断言"needle 在不在"，都不许参与红绿；
 *      下面 `--selftest` 每一格都要求"注入之后必须变红"，正向对照与反向注入两向都过才立尺。
 *
 * 用法：
 *   node tools/audit-agents-cell-claims.js            # 对账，红了逐格点名
 *   node tools/audit-agents-cell-claims.js --selftest # 逐格对照（纯内存，一个字都不写盘）
 */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.join(__dirname, '..');
var AGENTS_FILE = 'AGENTS.md';
var CHECK_JS = 'tools/check.js';

// 剥注释只有一把尺（AGENTS §5 / 第 45 项）：本文件不写副本，只薄委托真源。
var stripMod = (function () { try { return require('./strip-comments.js'); } catch (e) { return null; } })();

function readRel(rel) {
  try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (e) { return null; }
}

/* ---------------------------------------------------------------- 数量词 */

var CN = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
var CN_BACK = { 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 7: '七', 8: '八', 9: '九', 10: '十' };

function cn2num(t) {
  if (/^\d+$/.test(t)) return Number(t);
  if (CN[t]) return CN[t];
  var m = /^([二三四五六七八九])?十([一二三四五六七八九])?$/.exec(t);
  if (m) return (m[1] ? CN[m[1]] : 1) * 10 + (m[2] ? CN[m[2]] : 0);
  return null;
}
function num2cn(n) { return CN_BACK[n] || (n > 0 && n <= 99 ? String(n) : null); }

/* ------------------------------------------------------------ 文本切块 */

/** 剥完注释。真源不可用就交 null —— 绝不允许退回裸源码（注释里的 verdict 名单会把尺读成自洽）。 */
function deComment(src) {
  if (src === null || src === undefined) return null;
  if (!stripMod || typeof stripMod.strip !== 'function') return null;
  return stripMod.strip(src);
}

/** 从 anchorRe 命中处往后做括号配对，交回整段（含两端花括号）。切不出来交 null。 */
function sliceBody(text, anchorRe) {
  if (!text) return null;
  var at = text.search(anchorRe);
  if (at < 0) return null;
  var open = text.indexOf('{', at);
  if (open < 0) return null;
  var depth = 0, q = null;
  for (var i = open; i < text.length; i++) {
    var c = text[i];
    if (q) {
      if (c === '\\') { i++; continue; }
      if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return text.slice(open, i + 1); }
  }
  return null;
}

/** 数组切片：从 anchorRe 命中后的第一枚 `[` 配到它自己闭合（夹具表整段，不是第一枚元素）。 */
function sliceArray(text, anchorRe) {
  if (!text) return null;
  var at = text.search(anchorRe);
  if (at < 0) return null;
  var open = text.indexOf('[', at);
  if (open < 0) return null;
  var depth = 0, q = null;
  for (var i = open; i < text.length; i++) {
    var c = text[i];
    if (q) {
      if (c === '\\') { i++; continue; }
      if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '[') depth++;
    else if (c === ']') { depth--; if (depth === 0) return text.slice(open, i + 1); }
  }
  return null;
}

function distinct(list) {
  var out = [];
  for (var i = 0; i < list.length; i++) if (out.indexOf(list[i]) < 0) out.push(list[i]);
  return out;
}

function grabAll(text, re) {
  var out = [], m;
  var rx = new RegExp(re.source, 'g');
  while ((m = rx.exec(text)) !== null) out.push(m[1]);
  return out;
}

/* ------------------------------------------------------------ 四枚证人 */

// §2 #15：`_displacedStudyPagePlan()` 里那串三元的分支值就是"判据几格"。
// ⚠️ 只取 `?`／`:` 后面那一枚字面量：条件里的 `cache.reason === 'rescue-cap'` 是**输入**，不是出口格。
function planCells(code) {
  var body = sliceBody(code, /_displacedStudyPagePlan:\s*function/);
  if (!body) return { err: 'truth-missing', what: '`_displacedStudyPagePlan: function` 切不出来' };
  var m = /var act = ([\s\S]*?);/.exec(body);
  if (!m) return { err: 'truth-missing', what: '那段 `var act = …;` 三元链读不出' };
  var cells = distinct(grabAll(m[1], /\?\s*'([a-z][a-z0-9_-]*)'/).concat(grabAll(m[1], /:\s*'([a-z][a-z0-9_-]*)'/)));
  return { cells: cells };
}
function planMutate(src, mode) {
  if (mode === 'more') return src.replace("? 'go-back'", "? 'go-back' : 'go-forward'");
  if (mode === 'less') return src.replace("cache.reason === 'rescue-cap' ? 'gave-up'", "cache.reason === 'rescue-cap'");
  if (mode === 'rename') return src.replace("? 'go-back'", "? 'go-backward'");
  return src;
}

// §2 #17：`_readSiteSeekCondition()` 写进 `state` 的那些名字。比较（`hit.state === 'x'`）不算出口。
function seekStates(code) {
  var body = sliceBody(code, /_readSiteSeekCondition:\s*function/);
  if (!body) return { err: 'truth-missing', what: '`_readSiteSeekCondition: function` 切不出来' };
  // 出口形状有三种：`{ state: 'x' }`、`res.state = 'x'`、`res.state = cond ? 'x' : 'y'`。
  // ⚠️ 第三种必须收：`forbidden` / `silent` 那一发正是它（只认前两形会把五格数成三格）。
  // 比较（`hit.state === 'x'`）不算出口，所以只认对象键 `state:` 与赋值 `.state =` 左侧这两族。
  var cells = distinct(grabAll(body, /\bstate:\s*'([a-z-]+)'/).concat(grabAll(body, /\.state\s*=\s*'([a-z-]+)'/))
    .concat(grabAll(body, /\.state\s*=\s*[^;]*?\?\s*'([a-z-]+)'/)).concat(grabAll(body, /\.state\s*=\s*[^;]*?:\s*'([a-z-]+)'/)));
  return { cells: cells };
}
function seekMutate(src, mode) {
  if (mode === 'more') return src.replace('var doc = null, node = video;', "var doc = null, node = video;\n      if (!video) { res.state = 'novideo'; return res; }");
  if (mode === 'less') return src.replace("? 'forbidden' : 'silent'", "? 'forbidden' : ''");
  if (mode === 'rename') return src.replace("? 'forbidden' : 'silent'", "? 'forbidden' : 'quiet'");
  return src;
}

// §7.7：`classify()` 交回的 `cell:` 值 —— 含 `cell: cond ? 'a' : 'b'` 那一发动态形状。
function swCells(code) {
  var body = sliceBody(code, /function classify\(facts\)/);
  if (!body) return { err: 'truth-missing', what: '`function classify(facts)` 切不出来' };
  var cells = grabAll(body, /\bcell:\s*'([a-z-]+)'/)
    .concat(grabAll(body, /\?\s*'([a-z-]+)'\s*:/))
    .concat(grabAll(body, /:\s*'([a-z-]+)'/));
  return { cells: distinct(cells) };
}
function swMutate(src, mode) {
  if (mode === 'more') return src.replace('  if (facts.ioError) {', "  if (facts.newCase) { return { cell: 'brand-new', exit: 2, note: '新造的一格' }; }\n  if (facts.ioError) {");
  if (mode === 'less') return src.replace("return { cell: 'match', exit: 0,", "return { cell: '', exit: 0,");
  if (mode === 'rename') return src.replace("return { cell: 'stale', exit: 1,", "return { cell: 'different', exit: 1,");
  return src;
}

// §7.9b：归属那一族。真源把 ours 拆成 `ours-node` / `ours-browser` 两枚**同一个格**的两个来源
// （工具头部注释也这么合着写），所以先按族折叠再数。
// 第五格 `unreadable` 不在 classifyOwner 里 —— 它是**整轮**读不出（netstat／进程表起不来），
// 现场证人是那句「端口归属读不出」；那句话不见了就当读不出，绝不许悄悄数成四格。
function ownerCells(code, whole) {
  var body = sliceBody(code, /function classifyOwner\(/);
  if (!body) return { err: 'truth-missing', what: '`function classifyOwner(` 切不出来' };
  if (!/端口归属读不出/.test(String(whole))) {
    return { err: 'truth-missing', what: '整轮「端口归属读不出」那一格的现场证人不见了（归属只能数到四格）' };
  }
  var cells = distinct(grabAll(body, /return\s*'([a-z-]+)'/).map(function (c) {
    return /^ours-/.test(c) ? 'ours' : c;
  })).concat(['unreadable']);
  return { cells: cells };
}
function ownerMutate(src, mode) {
  if (mode === 'more') return src.replace("if (!cmd) return 'unknown';", "if (!cmd) return 'unknown';\n  if (info && info.hidden) return 'hidden-ours';");
  if (mode === 'less') return src.replace("=== Number(selfPid)) return 'self';", "=== Number(selfPid)) return '';");
  if (mode === 'rename') return src.replace("return 'not-ours';", "return 'not-us';");
  return src;
}

/* ------------------------------------------------------------ 名册 */

// ⚠️ `anchor` 一律挑**不含数量词**的那一截：锚句里带着「五格」，注入 +1 就会把锚自己抹掉，
//     那一发读到的就成了 needle-missing 而不是 count-drift —— 两格方向相反，混了等于没测。
var SITES = [
  {
    id: 'sec2-15', sec: '§2 #15', kind: 'witness', anchor: '式不成立；判据',
    numRe: /判据([一二三四五六七八九十\d]+)格分开/, file: 'src/page/64-tasks-loop.js',
    extract: planCells, mutate: planMutate, wantsNames: false
  },
  {
    id: 'sec2-17', sec: '§2 #17', kind: 'witness', anchor: '站点标语',
    numRe: /站点标语([一二三四五六七八九十\d]+)格/, file: 'src/page/40-media.js',
    namesRe: /站点标语[一二三四五六七八九十\d]+格\s*`([^`]+)`/, sep: '/',
    extract: seekStates, mutate: seekMutate, wantsNames: true
  },
  {
    id: 'sec77', sec: '§7.7', kind: 'witness', anchor: '读不出永远不许读成',
    numRe: /：([一二三四五六七八九十\d]+)格，/, file: 'tools/sw-loaded-rev.js',
    extract: swCells, mutate: swMutate, wantsNames: false
  },
  {
    id: 'sec79b', sec: '§7.9b', kind: 'witness', anchor: '格各占一格；现场那台',
    numRe: /([一二三四五六七八九十\d]+)格各占一格/, file: 'tools/clear-e2e-ports.js',
    extract: ownerCells, mutate: ownerMutate, wantsNames: false
  },
  {
    id: 'sec105', sec: '§1.05', kind: 'owned', anchor: '判定分',
    numRe: /判定分\*{1,2}([一二三四五六七八九十\d]+)格/,
    owner: '第 38 项',
    proof: [{ file: CHECK_JS, needle: '判定分\\*{1,2}(' }, { file: 'tools/check-concurrency.js', needle: 'var VERDICTS = [' }]
  },
  {
    id: 'sec33', sec: '§3.3', kind: 'no-pair', anchor: '格分开说',
    numRe: /读不出\*{1,2}\s*([一二三四五六七八九十\d]+)格/,
    owner: '第 37 项（只成对「打印格数 vs 模块 CELLS 长度」）',
    reason: '那一句数的是**五种现场说法**（等／F5／重装／来错页／读不出），不是 verdict 名；' +
      'field-bridge 的 `CELLS` 是夹具表、`want` 去重另有枚数，两头都不与该句成对',
    pairProbe: function (read) {
      var code = deComment((read || readRel)('tools/field-bridge.js'));
      if (code === null) return { err: 'truth-unreadable' };
      var body = sliceArray(code, /var CELLS = \[/);
      if (!body) return { err: 'truth-missing' };
      return { n: distinct(grabAll(body, /want:\s*'([a-z-]+)'/)).length };
    }
  }
];

/* ------------------------------------------------------------ 核心对账 */

function lineHits(text, needle) {
  var lines = String(text).split(/\r?\n/);
  var hits = [];
  for (var i = 0; i < lines.length; i++) if (lines[i].indexOf(needle) >= 0) hits.push(i);
  return hits;
}

/** 一枚射程内的断言：从那一行把数量词读回来。读不出就交自己的格子。 */
function readClaim(agentsText, site) {
  var hits = lineHits(agentsText, site.anchor);
  if (hits.length !== 1) {
    return { cell: hits.length ? 'needle-ambiguous' : 'needle-missing', detail: site.anchor + '（现读 ' + hits.length + ' 处）' };
  }
  var line = String(agentsText).split(/\r?\n/)[hits[0]];
  var m = site.numRe.exec(line);
  if (!m) return { cell: 'numeral-unreadable', detail: '那一行找得到，数量词的写法却不是名册认的那一形：' + line.slice(0, 60) };
  var n = cn2num(m[1]);
  if (n === null) return { cell: 'numeral-unreadable', detail: '数量词「' + m[1] + '」读不出数' };
  var out = { cell: null, line: hits[0] + 1, num: n, raw: m[1] };
  if (site.namesRe) {
    var nm = site.namesRe.exec(line);
    out.names = nm ? nm[1].split(site.sep || '/').map(function (s) { return s.trim(); }).filter(Boolean) : null;
  }
  return out;
}

/** 全部射程断言（总闸用：名册外的「N 格」断言一律红）。 */
function scanClaims(agentsText) {
  var lines = String(agentsText).split(/\r?\n/);
  var out = [];
  var rx = /([二三四五六七八九十]{1,2}格|[0-9]{1,2}格)/g;
  for (var i = 0; i < lines.length; i++) {
    var m;
    rx.lastIndex = 0;
    while ((m = rx.exec(lines[i])) !== null) {
      var n = cn2num(m[1].replace(/格$/, ''));
      if (n === null) continue;
      out.push({ line: i + 1, word: m[1], num: n, text: lines[i] });
    }
  }
  return out;
}

function audit(args) {
  args = args || {};
  var readFn = args.read || readRel;
  var sites = args.sites || SITES;
  var rows = [];

  var agents = args.agents !== undefined ? args.agents : readFn(AGENTS_FILE);
  if (!agents) {
    return { rows: [{ id: 'agents', sec: 'AGENTS.md', cell: 'truth-unreadable', msg: 'AGENTS.md 读不回来 —— 尺读不到守则时不许当成通过' }], red: 1 };
  }
  // 空尺禁令：名册自己为空就当场红（§5 批次 315）。
  if (!sites.length) {
    return { rows: [{ id: 'roster', sec: '名册', cell: 'empty-roster', msg: '名册里一枚都没有 —— 空尺永远绿，这一族禁止' }], red: 1 };
  }

  for (var i = 0; i < sites.length; i++) {
    var site = sites[i];
    var claim = readClaim(agents, site);
    if (claim.cell) {
      rows.push({ id: site.id, sec: site.sec, cell: claim.cell, msg: '守则那一句读不出（' + claim.detail + '）' });
      continue;
    }
    if (site.kind === 'witness') {
      var rawTruth = readFn(site.file);
      if (rawTruth === null || rawTruth === undefined) {
        rows.push({ id: site.id, sec: site.sec, cell: 'truth-unreadable',
          msg: site.file + ' 读不回来（守则行 ' + claim.line + ' 说 ' + claim.num + ' 格，没有证人）' });
        continue;
      }
      var code = deComment(rawTruth);
      if (code === null) {
        rows.push({ id: site.id, sec: site.sec, cell: 'truth-unreadable',
          msg: '剥注释真源 tools/strip-comments.js 不可用 —— 本尺不写副本，也不许拿带注释的源码凑数' });
        continue;
      }
      var got = site.extract(code, rawTruth);
      if (!got) {
        rows.push({ id: site.id, sec: site.sec, cell: 'truth-unreadable', msg: site.file + '：提取器没交结论' });
        continue;
      }
      if (got.err) {
        rows.push({ id: site.id, sec: site.sec, cell: got.err, msg: site.file + '：' + got.what });
        continue;
      }
      if (!got.cells.length) {
        rows.push({ id: site.id, sec: site.sec, cell: 'truth-empty',
          msg: site.file + ' 一处状态名都没扫到 —— 空尺不许读成"通过"，也不许读成"这一族没有"' });
        continue;
      }
      if (got.cells.length !== claim.num) {
        rows.push({ id: site.id, sec: site.sec, cell: 'count-drift',
          msg: '守则写 ' + claim.num + ' 格（行 ' + claim.line + '），真源 ' + site.file + ' 现数到 ' + got.cells.length +
            ' 格 [' + got.cells.join(', ') + '] —— 谁改了格子，另一头得同轮改句子' });
        continue;
      }
      if (site.wantsNames) {
        if (!claim.names || !claim.names.length) {
          rows.push({ id: site.id, sec: site.sec, cell: 'names-unreadable', msg: '数量词读到了，那一串状态名却读不出（反引号段改了形状）' });
          continue;
        }
        var miss = claim.names.filter(function (x) { return got.cells.indexOf(x) < 0; });
        var extra = got.cells.filter(function (x) { return claim.names.indexOf(x) < 0; });
        if (miss.length || extra.length) {
          rows.push({ id: site.id, sec: site.sec, cell: 'name-drift',
            msg: '数目对得上但名单漂了：守则多 [' + miss.join(', ') + ']、真源多 [' + extra.join(', ') + ']' });
          continue;
        }
      }
      rows.push({ id: site.id, sec: site.sec, cell: 'agree',
        msg: '守则 ' + claim.num + ' 格 == 真源 ' + got.cells.length + ' 格 [' + got.cells.join(', ') + ']' });
      continue;
    }
    if (site.kind === 'owned') {
      // 只核验"归处"这个指针还活着，不在这里再抄一份基准（§2 #23 同一份指纹只能一个基准）。
      var gone = [];
      for (var k = 0; k < site.proof.length; k++) {
        var ps = readFn(site.proof[k].file);
        if (ps === null || ps === undefined) { gone.push(site.proof[k].file + '（读不出）'); continue; }
        if (String(ps).indexOf(site.proof[k].needle) < 0) gone.push(site.proof[k].file + ' 里已无「' + site.proof[k].needle + '」');
      }
      if (gone.length) {
        rows.push({ id: site.id, sec: site.sec, cell: 'pointer-stale',
          msg: '这一格本该由 ' + site.owner + ' 成对盯着，指针却断了：' + gone.join(' / ') +
            ' —— 要么把证人接回来，要么挪进本尺名册（不许只改守则那句数）' });
      } else {
        rows.push({ id: site.id, sec: site.sec, cell: 'agree', msg: '归 ' + site.owner + ' 成对（指针活着，本尺不重复立基准）' });
      }
      continue;
    }
    if (site.kind === 'no-pair') {
      var pr = site.pairProbe ? site.pairProbe(readFn) : { err: 'truth-missing' };
      if (pr.err) {
        rows.push({ id: site.id, sec: site.sec, cell: pr.err, msg: '豁免前提读不出，不许拿旧理由继续免' });
      } else if (pr.n === claim.num) {
        rows.push({ id: site.id, sec: site.sec, cell: 'pointer-stale',
          msg: '这一族现在**成对了**（真源 verdict 名去重正好 ' + pr.n + ' 枚）—— 该从 no-pair 挪进 witness，别再拿旧理由豁免' });
      } else {
        rows.push({ id: site.id, sec: site.sec, cell: 'agree',
          msg: '天生无成对的数（真源 verdict 名 ' + pr.n + ' 枚 ≠ 那句 ' + claim.num + ' 格）；' + site.reason });
      }
      continue;
    }
    rows.push({ id: site.id, sec: site.sec, cell: 'unknown-kind', msg: '名册里这一条的 kind 没人认：' + site.kind });
  }

  // 总闸：射程内、名册外的数量断言。
  var covered = {};
  for (var s = 0; s < sites.length; s++) {
    var hits = lineHits(agents, sites[s].anchor);
    if (hits.length === 1) covered[hits[0]] = true;
  }
  var claims = scanClaims(agents);
  for (var c = 0; c < claims.length; c++) {
    if (covered[claims[c].line - 1]) continue;
    rows.push({ id: 'unlisted@' + claims[c].line, sec: 'AGENTS 行 ' + claims[c].line, cell: 'unlisted',
      msg: '没人认领的数量断言「' + claims[c].word + '」：' +
        claims[c].text.replace(/^\s*\d+\.\s\*/, '').replace(/^\s*\d+\.\s*/, '').trim().slice(0, 40) +
        '… —— 给它接一把真源证人，或在名册里写清为什么没有成对的数' });
  }

  var red = rows.filter(function (r) { return r.cell !== 'agree'; }).length;
  return { rows: rows, red: red };
}

/* ------------------------------------------------------------ 逐格对照 */

var CELLS = [];
var GLYPHS = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑㉒㉓㉔㉕㉖㉗㉘㉙㉚';
function lastGlyph() { return GLYPHS[CELLS.length]; }
function cell(fam, why, run) { CELLS.push({ id: lastGlyph(), fam: fam, why: why, run: run }); }
var LAST_CELL_ID = '㉗';

function bumpNeedle(agents, site, delta) {
  var hits = lineHits(agents, site.anchor);
  if (hits.length !== 1) return null;
  var lines = String(agents).split(/\r?\n/);
  var m = site.numRe.exec(lines[hits[0]]);
  if (!m) return null;
  var word = num2cn(cn2num(m[1]) + delta);
  if (!word) return null;
  var out = lines[hits[0]].replace(m[1], word);
  if (out === lines[hits[0]]) return null;
  lines[hits[0]] = out;
  return lines.join('\n');
}

function objectOf(k, v) { var o = {}; o[k] = v; return o; }
function makeReader(base, overrides) {
  return function (rel) {
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, rel)) return overrides[rel];
    return base[rel];
  };
}
function ok() { return { pass: true }; }
function no(msg) { return { pass: false, msg: msg }; }
function rowOf(r, id) { return r.rows.filter(function (x) { return x.id === id; })[0]; }
function expectCell(r, id, want) {
  var row = rowOf(r, id);
  if (!row) return no('那一格根本没被审计（没出行）');
  return row.cell === want ? ok() : no('读到 ' + row.cell + '，要 ' + want);
}
function firstBad(r) {
  var b = r.rows.filter(function (x) { return x.cell !== 'agree'; })[0];
  return b ? b.id + '→' + b.cell + '（' + b.msg + '）' : '';
}

function buildSelftest() {
  var agents = readRel(AGENTS_FILE);
  if (!agents) return null;
  var witnesses = SITES.filter(function (s) { return s.kind === 'witness'; });
  var base = {};
  base[AGENTS_FILE] = agents;
  base[CHECK_JS] = readRel(CHECK_JS) || '';
  base['tools/check-concurrency.js'] = readRel('tools/check-concurrency.js') || '';
  base['tools/field-bridge.js'] = readRel('tools/field-bridge.js') || '';
  for (var i = 0; i < witnesses.length; i++) base[witnesses[i].file] = readRel(witnesses[i].file) || '';

  cell('a', '盘上现状全绿（正向对照 —— 没有它，下面每一发"注入必红"都可能建在已经红了的地基上）', function () {
    var r = audit({ agents: agents, read: makeReader(base, null) });
    return r.red === 0 ? ok() : no('现读就红 ' + r.red + ' 格：' + firstBad(r));
  });

  witnesses.forEach(function (site) {
    cell('w', site.sec + ' 数量词 +1 必须红（count-drift）', function () {
      var bumped = bumpNeedle(agents, site, 1);
      if (!bumped) return no('注入不出来（那一行的形状不是名册认的那一形）');
      return expectCell(audit({ agents: bumped, read: makeReader(base, null) }), site.id, 'count-drift');
    });
    cell('w', site.sec + ' 真源少一格必须红（格子被并掉时守则要跟着改）', function () {
      var mutated = site.mutate(base[site.file], 'less');
      if (mutated === base[site.file]) return no('注入没改动真源（锚点漂了）');
      return expectCell(audit({ agents: agents, read: makeReader(base, objectOf(site.file, mutated)) }), site.id, 'count-drift');
    });
    cell('w', site.sec + ' 真源多一格必须红（新格子没人登记）', function () {
      var mutated = site.mutate(base[site.file], 'more');
      if (mutated === base[site.file]) return no('注入没改动真源（锚点漂了）');
      return expectCell(audit({ agents: agents, read: makeReader(base, objectOf(site.file, mutated)) }), site.id, 'count-drift');
    });
    cell('w', site.sec + ' 守则那一句被抹掉必须红（needle-missing，不许塌进"通过"）', function () {
      return expectCell(audit({ agents: agents.split(site.anchor).join('——改写了——'), read: makeReader(base, null) }), site.id, 'needle-missing');
    });
  });

  var s17 = SITES.filter(function (s) { return s.id === 'sec2-17'; })[0];
  cell('n', '数目对但名单漂了 → name-drift（同数不同名不能算过）', function () {
    var mutated = s17.mutate(base[s17.file], 'rename');
    if (mutated === base[s17.file]) return no('注入没改动真源（锚点漂了）');
    return expectCell(audit({ agents: agents, read: makeReader(base, objectOf(s17.file, mutated)) }), s17.id, 'name-drift');
  });

  cell('o', '§1.05 的证人指针活着时本尺不重复立基准（agree）', function () {
    return expectCell(audit({ agents: agents, read: makeReader(base, null) }), 'sec105', 'agree');
  });
  cell('o', '§1.05 的证人被删走 → pointer-stale（换个地方失守也要红）', function () {
    var ov = objectOf(CHECK_JS, String(base[CHECK_JS]).split('判定分\\*{1,2}(').join('（那一枚正则改了名）'));
    return expectCell(audit({ agents: agents, read: makeReader(base, ov) }), 'sec105', 'pointer-stale');
  });

  cell('x', '§3.3 豁免会过期：真源 verdict 名一旦正好等于那句数，就要求挪进 witness', function () {
    var site = SITES.filter(function (s) { return s.id === 'sec33'; })[0];
    var raw = base['tools/field-bridge.js'];
    var code = deComment(raw);
    if (code === null) return no('field-bridge 读不出，注入无从下手');
    var body = sliceArray(code, /var CELLS = \[/);
    if (!body) return no('`var CELLS = [` 切不出来');
    var wants = distinct(grabAll(body, /want:\s*'([a-z-]+)'/));
    if (wants.length <= 5) return no('夹具本来就 ≤5 枚，这一发前提变了（该重看豁免）');
    var map = {};
    wants.forEach(function (w, idx) { map[w] = wants[idx % 5]; });
    // 单遍替换，绝不逐名 split/join（那会让上一名的产物被下一名再吃掉）
    var cut = raw.replace(/want:\s*'([a-z-]+)'/g, function (all, w) { return map[w] ? "want: '" + map[w] + "'" : all; });
    if (cut === raw) return no('注入没改动真源');
    var r = audit({ agents: agents, read: makeReader(base, objectOf('tools/field-bridge.js', cut)) });
    var row = rowOf(r, 'sec33');
    if (!row) return no('sec33 没出行');
    return row.cell === 'pointer-stale' ? ok() : no('读到 ' + row.cell + '，要 pointer-stale');
  });

  cell('u', '真源文件读不回来 → truth-unreadable（单独一格，§2 #12）', function () {
    var s = witnesses[0];
    return expectCell(audit({ agents: agents, read: makeReader(base, objectOf(s.file, null)) }), s.id, 'truth-unreadable');
  });
  cell('u', '锚函数被改名 → truth-missing（不是"0 格"、不是"没有这种东西"）', function () {
    var s = witnesses[0];
    var mutated = String(base[s.file]).replace('_displacedStudyPagePlan: function', '_displacedPlanRenamed: function');
    if (mutated === base[s.file]) return no('锚点没改上');
    return expectCell(audit({ agents: agents, read: makeReader(base, objectOf(s.file, mutated)) }), s.id, 'truth-missing');
  });
  cell('u', '切出来一处状态名都没扫到 → truth-empty（空尺禁令）', function () {
    var s = witnesses[2];
    var mutated = String(base[s.file]).replace(/function classify\(facts\)[\s\S]*?\n\}/, 'function classify(facts) { return {}; }');
    if (mutated === base[s.file]) return no('注入没改动真源（锚点漂了）');
    return expectCell(audit({ agents: agents, read: makeReader(base, objectOf(s.file, mutated)) }), s.id, 'truth-empty');
  });
  cell('u', '状态名只活在注释里时不许数成格（证明剥注释真源真接上了）', function () {
    var s = witnesses[1];   // §2 #17 那一句写的是五格
    var fake = "_readSiteSeekCondition: function (v) {\n" +
      "      // 返回 { state: 'forbidden' | 'silent' | 'ambiguous' | 'absent' | 'unreadable' }\n" +
      "      return { state: '' };\n    }";
    var r = audit({ agents: agents, read: makeReader(base, objectOf(s.file, fake)) });
    var row = rowOf(r, s.id);
    if (!row) return no('没出行');
    return row.cell === 'truth-empty' ? ok()
      : no('读到 ' + row.cell + '，要 truth-empty —— 注释里那五个名字一旦被数成格就是假绿');
  });
  cell('z', '名册外的新断言必须被总闸拦下（unlisted）', function () {
    var injected = String(agents).replace('## 2. 改代码时的硬性约束',
      '## 2. 改代码时的硬性约束\n\n顺手新加的一句：这一族的判定分**六格**。\n');
    if (injected === agents) return no('注入没改动守则（那一枚节标题改了）');
    var r = audit({ agents: injected, read: makeReader(base, null) });
    var un = r.rows.filter(function (x) { return x.cell === 'unlisted'; });
    return un.length ? ok() : no('新写的「六格」没人拦 —— 总闸没接上');
  });
  cell('z', '名册自己为空 → empty-roster（空尺永远绿，这一族禁止）', function () {
    var r = audit({ agents: agents, read: makeReader(base, null), sites: [] });
    return r.red > 0 && r.rows[0] && r.rows[0].cell === 'empty-roster' ? ok() : no('读到 ' + JSON.stringify(r.rows.map(function (x) { return x.cell; })));
  });

  return { cells: CELLS };
}

/* ------------------------------------------------------------ 入口 */

function selftest() {
  if (!stripMod) {
    console.log('自检：剥注释真源 tools/strip-comments.js 读不到，判据用不了 —— 读不出单独一格，不许打印通过');
    process.exit(2);
  }
  var built = buildSelftest();
  if (!built) { console.log('自检：AGENTS.md 读不出来，无法逐格对照'); process.exit(2); }
  var bad = [];
  var seen = {};
  for (var i = 0; i < built.cells.length; i++) {
    var c = built.cells[i];
    if (seen[c.id]) bad.push(c.id + ' 序号重复');
    seen[c.id] = 1;
    var res = null;
    try { res = c.run(); } catch (e) { res = no('抛了：' + String((e && e.message) || e)); }
    if (!res || !res.pass) bad.push(c.id + ' ' + c.why + ' → ' + ((res && res.msg) || '没交结论'));
    console.log('  ' + (res && res.pass ? '[ok]   ' : '[FAIL] ') + c.id + ' ' + c.why + (res && res.pass ? '' : '：' + ((res && res.msg) || '')));
  }
  var tail = built.cells.length ? built.cells[built.cells.length - 1].id : '(没有)';
  if (tail !== LAST_CELL_ID) bad.push('尾号是 ' + tail + '，应为 ' + LAST_CELL_ID + ' —— 有格被跳过或删掉了');
  if (bad.length) {
    console.log('自检没过（' + (built.cells.length - bad.length) + ' / ' + built.cells.length + '）：\n  ' + bad.join('\n  '));
    process.exit(1);
  }
  console.log('自测通过（共 ' + built.cells.length + ' 格，尾号 ' + LAST_CELL_ID + '）—— 正向对照与反向注入两向都过才立尺');
  process.exit(0);
}

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) return selftest();
  if (!stripMod) {
    console.log('[FAIL] 剥注释真源 tools/strip-comments.js 读不到 —— 本尺不写副本，直接报读不出');
    process.exit(2);
  }
  var r = audit();
  for (var i = 0; i < r.rows.length; i++) {
    var row = r.rows[i];
    console.log('  ' + (row.cell === 'agree' ? '[ok]   ' : '[FAIL] ') + row.sec + '  ' + row.cell + '  ' + row.msg);
  }
  console.log('CELLS-CLAIMS sites=' + SITES.length + ' rows=' + r.rows.length + ' red=' + r.red);
  if (r.red) {
    console.log('\n红 ' + r.red + ' 格：守则里那句「N 格」与真源对不上，或证人/名册断了。');
    console.log('出路只有两条：① 改了格子就同轮把另一头改齐；② 往名册加证人，或写清为什么没有成对的数。');
    console.log('⛔ 不许为了绿把 AGENTS.md 改成含糊说法（§1 不许删判据、不许重编号）。');
    process.exit(1);
  }
  console.log('AGENTS 状态格数断言与真源逐格对上（' + SITES.length + ' 枚在册）。');
  process.exit(0);
}

module.exports = {
  SITES: SITES,
  audit: audit,
  scanClaims: scanClaims,
  cn2num: cn2num,
  num2cn: num2cn,
  LAST_CELL_ID: LAST_CELL_ID
};

if (require.main === module) main();
