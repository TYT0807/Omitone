/**
 * 剥注释的唯一真源（批次 332 / 队列 #134）。
 *
 * 立尺之前量过的现状（`.workbuddy/ruler332b-1fd1c8df.log`、`ruler332c-1fd1c8df.log`、
 * `pagejs332-1fd1c8df.log`；跟踪的 `.js`/`.cjs` 共 **96** 份）：
 * 同一件事在跟踪文件里有 **9 份**承重实现 —— `tools/check.js` 一份正则版（喂给 22 个调用点），
 * `tools/audit-dark-theme.js` 一份走字符版，`tools/integration-test.js` 里六份正则副本
 * 加一份走字符版。九份**互不相同**，差异都量到了行：
 * - 那六份副本每枚行注释多剥出一个空格（`+2` 差一）⇒ 在 **92 份**文件上**违反 AGENTS §5 的等长不变式**；
 * - 七份正则版全都**不认字符串与正则字面量**。`check.js` 那一把只有个 `[^:]` 守卫
 *   （为了放过网址里的 `//`），正则字面量里的 `\/` 紧挨一个 `/` 就能穿过它。
 *   现场四行**真代码**被抹平，而那份文本正是「幽灵调用对账」「死方法对账」读的那一份 `page.js`：
 *   `7379` / `12181` / `13068` 三行丢掉 `return true;` 与赋值，`20802` 那整句
 *   （一个数组字面量，元素里有 `'///'`）**一个字都不剩**。
 *   老尺与新真源剥后逐行不等的是 **34 份 / 合计 2897 行**（`tools/check.js` 自己就占 1448 行）。
 * 反面教材：这一段原先照抄了一对块注释定界符，把本文件自己的注释提前关掉了 ——
 * **注释里别把被剥的那个字面量原样抄进来**（AGENTS §5 同族）。
 * 还有第十份在 `omitone-popup-log-test.cjs`（只做在场断言、不承诺等长），**已登记在豁免名单里**：
 * 闸门只认「有名字的那一手」（`stripComments` / `codeOf`），第 45 项的 `EXEMPT` 按「文件 + 名字 + 理由」逐条留名。
 *
 * 这一族的代价不是崩溃，是**静默脱检**：剥歪了的文本上再跑「幽灵调用对账」「死方法对账」
 * 「上界读回来」这些判据，读到的都是被注释污染的源码。
 *
 * 两条规矩（AGENTS §5）：
 * ① **逐行剥成等长、位置不动** —— 否则后面的偏移换算整体错位；
 * ② **块注释配对必须先过字符串／模板串／正则字面量** —— 否则 `//` 与 `/*` 在字面量里也能开注释。
 *
 * 用法：
 *   const sc = require('./strip-comments.js');
 *   sc.strip(jsSource)      // JS：行注释 + 块注释 + 字符串／模板串／正则字面量
 *   sc.stripCss(text)       // CSS / HTML：只认块注释与引号串（CSS 没有 `//` 行注释，
 *                           //   正则字面量那一族在 CSS 里会把 calc(100%/3) 认成正则而**少剥**，
 *                           //   而 `//` 那一支会把协议相对网址 url(//cdn/x.css) 整段吃掉 ——
 *                           //   两口径不可互换是量出来的：96 份里有 **92 份**剥得不等，合计 17097 行）
 *   sc.lengthsOk(src, mode) // 等长不变式
 *   node tools/strip-comments.js            // 跑自证，退出码 0/1
 *   node tools/strip-comments.js --json     // 同一份自证机读（闸门按它读格数）
 */
'use strict';

// 这些词之后出现的斜杠是「正则开头」，不是除号
var KEYWORDS_BEFORE_REGEX = {
  return: 1, typeof: 1, instanceof: 1, in: 1, of: 1, new: 1, delete: 1, void: 1,
  case: 1, do: 1, else: 1, if: 1, while: 1, for: 1, switch: 1, catch: 1, yield: 1, await: 1
};
// 上一个有效字符落在这里 ⇒ 斜杠开正则
var CH_BEFORE_REGEX = '(,=:[!&|?{};+-*%~^<>\n\r';

function prevWord(out) {
  var i = out.length - 1;
  while (i >= 0 && /\s/.test(out.charAt(i))) i--; // 先跳过斜杠前的空白
  var j = i;
  while (j >= 0 && /[A-Za-z0-9_$]/.test(out.charAt(j))) j--;
  return out.slice(j + 1, i + 1);
}
function regexHere(out) {
  var i = out.length - 1;
  while (i >= 0 && /\s/.test(out.charAt(i))) i--;
  if (i < 0) return true;
  var c = out.charAt(i);
  if (/[A-Za-z0-9_$)\]}]/.test(c)) {
    // 标识符／数字／闭括号之后通常是除号，除非那个词是关键字（return /re/）
    if (!/[A-Za-z_$]/.test(c)) return false;
    return Object.prototype.hasOwnProperty.call(KEYWORDS_BEFORE_REGEX, prevWord(out));
  }
  return CH_BEFORE_REGEX.indexOf(c) >= 0 || c === '>';
}

// 一台走字符的机器，两档口径各开各的闸：
//   lineC=false ⇒ `//` 只是两个普通字符（CSS/HTML）；regex=false ⇒ 斜杠永远不开正则。
// 分支顺序承重：行注释 → 块注释 → 引号串 → 正则字面量 → 照抄。把正则挪到引号串之前，
// `x = "a" / 2 / "b"` 里那个除号会被读成正则开头。
function walk(source, opts) {
  var lineC = !opts || opts.lineComments !== false;
  var reLit = !opts || opts.regexLiteral !== false;
  var s = String(source == null ? '' : source), out = '', i = 0;
  while (i < s.length) {
    var c = s.charAt(i), d = s.charAt(i + 1);
    if (lineC && c === '/' && d === '/') {
      while (i < s.length && s.charAt(i) !== '\n') { out += ' '; i++; }
    } else if (c === '/' && d === '*') {
      while (i < s.length && !(s.charAt(i) === '*' && s.charAt(i + 1) === '/')) {
        out += s.charAt(i) === '\n' ? '\n' : ' '; i++;
      }
      if (i < s.length) { out += '  '; i += 2; } // 未闭合则一路抹到文末，不凭空加字符
    } else if (c === '"' || c === "'" || c === '`') {
      var q = c;
      out += c; i++;
      while (i < s.length && s.charAt(i) !== q) {
        if (s.charAt(i) === '\\') { out += s.charAt(i); i++; if (i < s.length) { out += s.charAt(i); i++; } continue; }
        if (q !== '`' && s.charAt(i) === '\n') break; // 普通字符串不跨行：那一发多半是没配上的引号
        out += s.charAt(i); i++;
      }
      if (i < s.length && s.charAt(i) === q) { out += s.charAt(i); i++; }
    } else if (reLit && c === '/' && regexHere(out)) {
      out += c; i++;
      var inCls = false;
      while (i < s.length) {
        var r = s.charAt(i);
        if (r === '\\') { out += r; i++; if (i < s.length) { out += s.charAt(i); i++; } continue; }
        if (r === '\n') break;
        if (r === '[') inCls = true;
        else if (r === ']') inCls = false;
        else if (r === '/' && !inCls) { out += r; i++; break; }
        out += r; i++;
      }
      while (i < s.length && /[a-z]/i.test(s.charAt(i))) { out += s.charAt(i); i++; }
    } else {
      out += c; i++;
    }
  }
  return out;
}

function strip(source) { return walk(source, null); }
function stripCss(source) { return walk(source, { lineComments: false, regexLiteral: false }); }
function byMode(src, mode) { return mode === 'css' ? stripCss(src) : strip(src); }

// 等长不变式（AGENTS §5：剥完行数不变、每行长度不变、位置不动）
function lengthsOk(src, mode) {
  var a = String(src == null ? '' : src).split('\n'), b = byMode(src, mode).split('\n');
  if (a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) if (a[i].length !== b[i].length) return false;
  return true;
}

// 每格只问一件事：这一发**该不该**被剥，以及剥完还等不等长。
// want 0 = 一个字都不许动（字面量里的 `//`、除号、未加引号的路径）；1 = 必须动。
var CASES = [
  ['js', 'var re = /^[A-Za-z][A-Za-z0-9 ()._,:\'-/]{5,}/.test(s);', 0],
  ['js', "return /^chrome-extension:\\/\\//.test(u);", 0],
  ['js', 'var a = "https://x/**/y";', 0],
  ['js', "var b = '/* 这不是注释 */';", 0],
  ['js', 'var t = `模板里的 // 不算注释 ${x}`;', 0],
  ['js', 'var r = 4 / 2 / 1;', 0],
  ['js', 'if (a) { /* 真注释 // 套娃 */ }', 1],
  ['js', 'x = 1; // 行尾注释', 1],
  ['js', "未闭合 /* 一直到文末", 1],
  ['js', "var q = '没配上的引号 /* 不算', 2;", 0],
  ['css', '.a{width:calc(100%/3)}', 0],
  ['css', '@import url(//cdn.example.com/x.css);', 0],
  ['css', '<script src="//cdn/x.js"></script>', 0],
  ['css', 'a{content:"/* 这是字符串 */"}', 0],
  ['css', '.b{color:red} /* 真注释 */ .c{color:blue}', 1],
  ['css', ".d{background:url(\"data:image/svg+xml;/*x*/\")}", 0],
  ['css', "未闭合 /* 抹到文末", 1],
  ['css', ".e{/* 块\r\n里换行要留着 */}" + '\r\n.e2{color:red}', 1]
];

function selftest() {
  var bad = 0, cells = 0;
  CASES.forEach(function (c, idx) {
    cells++;
    var mode = c[0], src = c[1], wantStripped = c[2];
    var out = byMode(src, mode);
    var eqLen = lengthsOk(src, mode);
    var gotStripped = out !== src;
    if (!eqLen || gotStripped !== !!wantStripped) {
      bad++;
      console.log('  [x] 第 ' + (idx + 1) + ' 格（' + mode + '） 等长=' + eqLen + ' 剥了=' + gotStripped + ' 期望剥=' + !!wantStripped);
      console.log('      in : ' + JSON.stringify(src));
      console.log('      out: ' + JSON.stringify(out));
    }
  });
  // ⚠️ 「一格都没跑」单独说话（AGENTS §5）：CASES 被清空时上面那个循环静默空转，
  //    坏 0 格照样打印，那是一条恒绿的空尺。
  if (cells === 0) {
    console.log('SELFTEST 共 0 格，坏 1 格 —— 一格都没跑，这条自证等于不存在');
    return false;
  }
  console.log('SELFTEST 共 ' + cells + ' 格，坏 ' + bad + ' 格');
  return bad === 0;
}

if (require.main === module) {
  if (process.argv.indexOf('--json') >= 0) {
    var rows = CASES.map(function (c, idx) {
      var out = byMode(c[1], c[0]);
      return { n: idx + 1, mode: c[0], eqLen: lengthsOk(c[1], c[0]), stripped: out !== c[1], want: !!c[2] };
    });
    console.log(JSON.stringify({ cells: rows.length, bad: rows.filter(function (r) { return !r.eqLen || r.stripped !== r.want; }).length, rows: rows }));
    process.exit(0);
  }
  process.exit(selftest() ? 0 : 1);
}

module.exports = {
  strip: strip,
  stripCss: stripCss,
  byMode: byMode,
  lengthsOk: lengthsOk,
  CASES: CASES,
  selftest: selftest
};
