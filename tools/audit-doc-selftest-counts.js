#!/usr/bin/env node
/* audit-doc-selftest-counts.js —— 「文档手抄的自测枚数」对账尺（队列 #151 / 批次 352）。
 *
 * 为什么要这一条：
 *   `tools/README.md` 里手抄着两类枚数，**一枚都没有尺盯着**：
 *     ① 表里那 8 行「某把尺 `--selftest` 跑 N 格 / 先跑 N 格自证」；
 *     ② 正文那 3 处「`check.js` 第 N 条另存一份期望数字跑 N 格对照」。
 *   批次 351 用一次性探针对过一次，当场抓到 2 发漂（`:11` 写十三格而真跑 15 格、`:20` 写八格而真跑 9 格），
 *   第 ② 类里还有一发**当时读不回来**的 —— 因为拿中文标签去 grep（`坏串必报` 等），
 *   而 `check.js` 里的夹具不按那些标签命名，它们叫 `var CASES = [ { name: … } ]`。
 *   这一把尺把两类都收进来，并把第 ② 类的读法换成**结构**（项号标记 → 函数 → CASES 区间 → 数元素），
 *   于是「文档说五格、源码里六格」这种漂从此有人盯。
 *
 * ⚠️ 口径必须收敛成一种再比（AGENTS §2 #18）—— 同一件事在盘上有三个来源，它们**不是一回事**：
 *   · 文档说的「跑 N 格对照」＝ **夹具总枚数**（`CASES` 里顶层元素，含那一格「全写对所以不报」的阳性对照）；
 *   · `check.js` 自己 `pass(...)` 那句说的「含 N 格**阴性**对照」＝ **只数要报的那些**
 *     （第 29 项那句写 5，而夹具总枚数是 6 —— 两个数都对，口径不同）；
 *   · 所以这一尺**只拿夹具总枚数去比文档**，绝不拿 `pass` 那句去比 —— 拿错了会把「口径不同」读成「漂了」。
 *     这一条由自测里「两个口径不许互比」那一格钉住（夹具里那两项**故意**让两个数不相等）。
 *
 * 数夹具总枚数用**两把互证**：区间里 `^    {` 开括号行的枚数，与 `name:` **出现**的枚数（按次不按行）。
 *   两把一致才报数；不一致 ⇒ `数不清`，**单独占一格**，不许挑一个大的或小的充数（§2 #12）。
 *   为什么不用括配数 `{`：`{}` 与 `Object.assign({}, x, {…})` 会被多算 —— 批次 351 那一发探针
 *   真踩中过（第 29 项数出 8、第 30 项数出 9，而真值是 6 与 6）。
 *
 * 判据为什么只剩这几格（**故意做窄**，口径同 `tools/check-agents-bloat.js`）：
 *   ① 只量「文档手抄的数」与「工具／源码自报的数」对不对得上，不量"内容好不好"；
 *   ② 第 ① 类**真跑**那把尺的 `--selftest`、从它自己打印的那一行把总格数读回来
 *      （口径同 `audit-rate-ask-claims.js` 那一族：**不在文档里手抄第二份**）；
 *      五种写法都试，且**中文复合数与阿拉伯数字走同一条路**（队列 #301 / 批次 490：只认 `\d+` 那一版把"认不出"
 *      说成了"没扫到"）；**读出一个以上的不同数 ⇒ `读不出`**（不知道哪一句是总格数，不当成对上了）；
 *   ③ 第 ② 类的项号→函数**不靠手抄的映射表**：从 `check.js` 里 `// N. ` 那枚标记现读，
 *      再往下找第一枚顶层 `function `。映射表一抄就会烂，现读烂不了；
 *   ④ 「一处都没扫到就单独说话」（批次 315 的空尺禁令）：表里 0 行、正文 0 处都各占一格报出来，
 *      不许塌进"通过" —— 否则把整张表删掉这一尺会**更绿**。
 *   ⑤ 禁形（队列 #158）：表行里不许出现「（格数）掉到 N 以下」—— 地板只许写在 `check.js` 那一族的
 *      `*_SELF_MIN_CELLS` 常数里，红名那句「下限 N」也从同一枚读。同一枚数字抄三处，抬地板时漏改哪一处
 *      都得到一句自相矛盾的红话。⚠️ 禁形的**正控不能靠"0 命中"**（正则写坏也是 0）—— 由自测 ⑤a 注入一枚
 *      必须红、⑤b 注入非表格行必须不红，两半一起才成立。
 *   ⑥⑦ 同一枚禁形的另外两面（队列 #163）：批次 359 只收了第 30 项那四族，`check.js` 里还剩 12 处
 *      「比较裸写一枚 + 红名那句再手写一枚」的下限没收 —— 这一轮把它们提成 12 枚有名字的常数
 *      （`SIZE_LEDGER_SELF_MIN_CELLS` 那一族），然后立两面闸：
 *      **⑥ 文档侧**：索引表行里不许出现「（下限 N）」（只扫表行，口径同 ⑤ —— `tools/README.md`
 *      正文那三处「（下限 18）」是历轮反向验证的**当时读数**，扫进来会把史实顶红）；
 *      **⑦ 源码侧**：`check.js` **剥完注释**后仍不许出现「（下限 N）」（不剥就会把「只装下限 12 时」
 *      那种史实注释算成违规；剥注释只有一把尺 —— 薄委托真源 `tools/strip-comments.js`，§5）。
 *      ⚠️ ⑦ 的「读不出」单独占一格：真源 require 不回来时**既不放行也不判违规**，绝不退化成按裸源码扫。
 *      两面都各自带注入正控，且 ⑦ 另有一格钉「扫描面空转」：剥完连一枚 `下限 '` 好形都读不到 ⇒
 *      这一族在源码里压根不存在，0 命中不能当通过（§5 空尺禁令）。
 *   ⚠️ ⑦ **只盯 `check.js`**：别的 `tools/*.js` 里同样能裸写一枚地板，这一尺一枚都没看，单独说话。
 *
 * ⚠️ 这一族**量不到**的，写在下面免得被当成核过了（§2 #12）：
 *   `tools/README.md` 里还有三处「它**自带 N 格**阴性对照 / N 格对照（6 格要报、8 格不报）」
 *   是**第三族** —— 它们的真源不在 `--selftest` 的打印里，而在 `check.js` 内部按 `pin` 索引的
 *   期望数字表（句式「另存一份按 `pin` 索引的期望数字逐格复算」）。这一尺**一枚都没比**，单独说话。
 *   落点现读 `grep -n "另存一份按" tools/README.md`（「自带 N 格」那一句与它同行或就在上方几行）；
 *   ⚠️ **这里不抄行号** —— 本轮往那张表插了一行，抄下来的 `:224 / :237 / :266` 当场全部 +1 烂掉，
 *   正是 AGENTS §7.11 说的那一种（指针当会烂的引用，不当事实）。
 *
 * ⚠️ 这一尺**不占 `check.js` 的新项号**（项号一旦 +1，`HANDOVER.md` 里手抄的自检项数就要跟着改，
 *   而没有任何尺对着散文数项号）。它挂在 `npm test` 链尾，与 `check-agents-bloat.js` 同一形状。
 *
 * 用法：
 *   node tools/audit-doc-selftest-counts.js              只量（已挂进 `npm test` 链尾）
 *   node tools/audit-doc-selftest-counts.js --selftest   纯内存自测，不落盘、不 spawn 任何工具
 *   node tools/audit-doc-selftest-counts.js --json       机器读
 *   node tools/audit-doc-selftest-counts.js --no-spawn   只量第 ② 类（第 ① 类整族跳过并单独说话）
 *   退出码：0 放行 / 1 **真漂了**（文档的数与盘上的数对不上，或表行里出现了 ⑤⑥ 那一枚禁形、
 *   或 `check.js` 剥完注释后仍有 ⑦ 那一枚禁形）/ 2 **读不出或空转**（目标读不到、
 *   某族一枚都没扫到、或那把尺自己打印的总格数读不出来）。⚠️ 这两态必须分得开：
 *   「没扫到」与「对不上」处置方式不同 —— 前者去修尺面，后者去改文档。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const NAME = 'audit-doc-selftest-counts';
const DOC = path.join('tools', 'README.md');
const CHECK = path.join('tools', 'check.js');
const TOOLS_DIR = 'tools';
const SPAWN_TIMEOUT_MS = 120000;

// ---- 中文数字（口径同 AGENTS §2 #18：认不出来交 null，**绝不猜**）----
// 单位表只此一份，字符类 `NUM` 由它拼出来 —— ⛔ 手抄第二份字符类（§2 #18 那一族）。
// 历轮那张表把「十一…二十」逐枚列死，于是「二十六」这一形被 `NUM` 贪婪吃进来、再由表判成**读不出**
// （退码 2）：文档一句自然写法就把「数不清」冒充成了「数错了」，作者只能把中文数改成阿拉伯数字迁就尺
// —— 现场取证（`.workbuddy/dsc469-1fd1c8df.log` 那一发「不是认得的数字写法」+ EXIT=2）。
// 边界照旧窄：百以上、「廿」、「几」仍交 null —— 那是要先加对照格才谈得上扩的射程，不是顺手认的写法。
const CN_UNIT = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
// ⚠️ `两` 也要在字符类里 —— 真文档现在一枚都没写过它（用的都是五／六／九／十／十二／十七／十八／十五），
//   但少了它，哪天有人写「跑两格」这一族会**静默扫到 0 枚**，而 0 枚正是最坏的那种绿。
const NUM = '(\\d+|[' + Object.keys(CN_UNIT).join('') + '十]+)';
function numCn(s) {
  if (typeof s !== 'string' || !s) return null;
  var at = s.indexOf('十');
  if (at === -1) return s.length === 1 && CN_UNIT[s] !== undefined ? CN_UNIT[s] : null;
  if (s.indexOf('十', at + 1) !== -1) return null;                 // 两枚「十」数不清，不猜
  var head = s.slice(0, at);
  var tail = s.slice(at + 1);
  var tens;
  if (head === '') tens = 1;                                       // 十五 = 15
  else if (head.length === 1 && CN_UNIT[head] !== undefined && head !== '零' && head !== '两') tens = CN_UNIT[head];
  else return null;
  if (tail === '') return tens * 10;                               // 二十 = 20
  if (tail.length !== 1 || CN_UNIT[tail] === undefined || tail === '零') return null;
  return tens * 10 + CN_UNIT[tail];                                // 二十六 = 26
}
function num(s) {
  if (s == null) return null;
  if (/^\d+$/.test(s)) return Number(s);
  return numCn(s);
}

// ---- ① 表里那一族：手抄「某把尺 --selftest 跑 N 格 / 先跑 N 格自证」 ----
const RE_ROW_TOOL = /^\|\s*`([A-Za-z0-9._-]+)`/;
const RE_ROW_RUN = new RegExp('跑' + NUM + '\\s*格');
const RE_ROW_SELF = new RegExp(NUM + '\\s*格自');
function tableClaims(lines) {
  const out = [];
  lines.forEach((line, i) => {
    if (!/^\|\s*`/.test(line)) return;
    const m = line.match(RE_ROW_TOOL);
    if (!m) return;
    const claim = line.match(RE_ROW_RUN) || line.match(RE_ROW_SELF);
    if (!claim) return;    // 没声称格数的行（"格数由它自己打印的那一行读回来"那一族）本来就不该比
    out.push({ ln: i + 1, tool: m[1], claimedRaw: claim[1], claimed: num(claim[1]) });
  });
  return out;
}

// 那把尺自己打印的总格数：五种写法都见过；读出**一个以上不同数**⇒ 不知道哪句是总格数，交 `ambiguous`
// ⚠️ 这一族原先五枚全是 `\d+`，比**文档侧**窄一档（队列 #301 / 批次 490）：哪把尺把总格数打印成
//   「共二十六格」，这里就一枚都匹配不上 ⇒ `none`，而 `none` 那句话说的是"打印里没扫到"——
//   真相却是"扫到了但认不出"：数不清冒充数错了搬到了**读数侧**（形状同批次 477 修掉的文档侧那一族）。
//   现在两边共用同一枚 `NUM`（由 `CN_UNIT` 拼出来），⛔ 手抄第二份字符类（AGENTS §2 #18）—— 两份迟早分家。
//   边界照旧窄：`NUM` 认不进的（廿／百以上）仍压根匹配不上 ⇒ 还是 `none`；
//   进得了字符类而 `numCn` 交回 null 的那一形（「两十」）单独占一格 `cn-unparseable`，不许塌进 `none`。
const TOTAL_PATTERNS = [
  new RegExp('共' + '\\s*' + NUM + '\\s*格'),
  new RegExp(NUM + '\\s*格全部通过'),
  new RegExp(NUM + '\\s*格全过'),
  new RegExp(NUM + '\\s*格通过'),
  new RegExp('通过' + '\\s*' + NUM + '\\s*格'),
];
function parseSelftestTotal(stdout) {
  const found = new Set();
  let unparsed = null;
  for (const re of TOTAL_PATTERNS) {
    const m = String(stdout).match(re);
    if (!m) continue;
    const v = num(m[1]);
    if (v == null) { if (!unparsed) unparsed = m[1]; continue; }
    found.add(v);
  }
  const arr = Array.from(found);
  if (arr.length === 0) return unparsed ? { state: 'cn-unparseable', raw: unparsed } : { state: 'none' };
  if (arr.length > 1) return { state: 'ambiguous', values: arr };
  return { state: 'ok', n: arr[0] };
}

function defaultRunSelftest(file) {
  const p = path.join(TOOLS_DIR, file);
  if (!fs.existsSync(p)) return { state: 'no-file' };
  try {
    const out = execFileSync(process.execPath, [p, '--selftest'],
      { encoding: 'utf8', timeout: SPAWN_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
    return { state: 'ok', stdout: out };
  } catch (e) {
    return { state: 'run-failed', stdout: String((e && e.stdout) || ''), note: String((e && e.message) || e).slice(0, 90) };
  }
}

// ---- ② 正文那一族：`check.js` 第 N 条／项**另存一份期望数字**跑 N 格对照 ----
// ⚠️ `:337` 那一发把「另存一份期望数字」整段用 `**` 包着（`第 28 条**另存一份期望数字**跑五格对照`），
//   所以两侧都必须容许 `**` —— 只写不带星的那一种会**静默漏掉它**（0 命中是最坏的一种绿）。
const RE_PROSE = new RegExp('`check\\.js` 第 (\\d+) [条项]\\**另存一份期望数字\\**跑' + NUM + '格对照');
function proseClaims(lines) {
  const out = [];
  lines.forEach((line, i) => {
    const m = line.match(RE_PROSE);
    if (!m) return;
    out.push({ ln: i + 1, idx: i, item: Number(m[1]), claimedRaw: m[2], claimed: num(m[2]) });
  });
  return out;
}

// 项号 → 函数：从 `// N. ` 那枚标记现读，再往下找第一枚顶层 `function `（**不靠手抄的映射表**）
function itemFunction(checkLines, itemNo) {
  const marker = checkLines.findIndex(l => l.indexOf('// ' + itemNo + '. ') === 0);
  if (marker < 0) return { state: 'no-marker', item: itemNo };
  for (let i = marker + 1; i < checkLines.length; i++) {
    const m = checkLines[i].match(/^function ([A-Za-z0-9_]+)\(/);
    if (m) return { state: 'ok', markerLine: marker + 1, fnLine: i + 1, fnName: m[1] };
  }
  return { state: 'no-function-after-marker', markerLine: marker + 1, item: itemNo };
}

// 函数体里第一枚 `var CASES = [` 到它那枚 `];`，数顶层元素（两把互证）
function casesCount(checkLines, fnLine) {
  let open = -1;
  for (let i = fnLine - 1; i < Math.min(fnLine + 399, checkLines.length); i++) {
    if (/var CASES = \[/.test(checkLines[i])) { open = i; break; }
  }
  if (open < 0) return { state: 'no-cases', fnLine: fnLine };
  let close = -1;
  for (let i = open + 1; i < Math.min(open + 399, checkLines.length); i++) {
    if (/^\s*\];\s*$/.test(checkLines[i])) { close = i; break; }
  }
  if (close < 0) return { state: 'unbalanced', fnLine: fnLine, openLine: open + 1 };
  const span = checkLines.slice(open + 1, close);
  const opens = span.filter(l => /^ {4}\{/.test(l)).length;
  // ⚠️ 按**出现次数**数、不按行数 —— 一行里嵌一个 `{ name: … }` 时按行数会少算，于是两把"刚好对上"、
  //   `数不清` 那一格永远不亮（那就是一把永远绿的空尺）。
  const named = span.reduce((a, l) => a + (l.match(/(^|[\s{])name:\s/g) || []).length, 0);
  const names = [];
  span.forEach(l => { const m = l.match(/name:\s*'([^']*)'/); if (m) names.push(m[1]); });
  if (opens !== named) return { state: 'count-disagree', fnLine: fnLine, openLine: open + 1, closeLine: close + 1, opens: opens, named: named };
  return { state: 'ok', fnLine: fnLine, openLine: open + 1, closeLine: close + 1, n: opens, names: names };
}

// 函数体到哪一行为止：顶层 `}` 收尾，或撞上下一枚 `// N. ` 标记 / 下一枚顶层 `function `。
// ⚠️ 没有「第二把尺」那枚标记时**必须**收到函数尾 —— 收到文件尾就会把别的项的调用点算进来
//   （夹具里第 28 项那一发真踩中过：数出 2 而真值 0）。
function functionEnd(checkLines, fnIdx) {
  for (let i = fnIdx + 1; i < checkLines.length; i++) {
    if (/^\}/.test(checkLines[i])) return i;
    if (/^function [A-Za-z0-9_]+\(/.test(checkLines[i])) return i;
    if (/^\/\/ \d+\. /.test(checkLines[i])) return i;
  }
  return checkLines.length;
}

// 「＋ 两格掩码形状自证」：数 `checkMaskShape(` 的**调用点**（定义那一行不算），
// 到 `第 N 项的**第二把尺**` 那枚标记为止 —— 后面那几把尺各自的掩码格文档在别处说，混进来就会多算。
function maskCount(checkLines, fnLine, itemNo) {
  const fnIdx = fnLine - 1;
  const stopRe = new RegExp('第 ' + itemNo + ' 项的\\*\\*第[一二三四五]把尺\\*\\*');
  let stop = functionEnd(checkLines, fnIdx);
  let stopped = false;
  for (let i = fnIdx + 1; i < stop; i++) {
    if (stopRe.test(checkLines[i])) { stop = i; stopped = true; break; }
  }
  const hits = [];
  for (let i = fnIdx; i < stop; i++) {
    if (/^\s*function checkMaskShape\(/.test(checkLines[i])) continue;
    if (/checkMaskShape\(/.test(checkLines[i])) hits.push(i + 1);
  }
  return { state: 'ok', n: hits.length, hits: hits, stopLine: stop + 1, stopped: stopped };
}

// 文档里「＋ 两格掩码形状自证」那一声称：从那一处正文声称往下找 4 行
function maskClaim(lines, fromIdx) {
  const re = new RegExp('＋\\s*' + NUM + '\\s*格掩码形状自证');
  for (let j = fromIdx; j < Math.min(fromIdx + 4, lines.length); j++) {
    const m = lines[j].match(re);
    if (m) return { ln: j + 1, claimedRaw: m[1], claimed: num(m[1]) };
  }
  return { state: 'not-found' };
}

// ---- ⑤ 禁形：索引表行里手抄「（格数）掉到 N 以下」----
// 地板（防删格那层）只许有一个落点：`check.js` 里那一族的 `*_SELF_MIN_CELLS` 常数。
// 表里再抄一枚数字，抬地板时漏改这一处就得到一句自相矛盾的红话（队列 #158：同一枚抄了三处）。
// ⚠️ **只扫表行**（`` `xxx.js` `` 开头那一族，口径同 `tableClaims`）：正文里「掉到 X 以下」说的是别的东西
//    （如日志名对账那句「不许掉到下限以下」压根没数字），扫进去会把不相干的一族一起顶红。
// ⚠️ `掉到` 后面那枚空格是真实的：盘上原本写的就是「掉到 13 以下」。**少了 `\\s*` 这把尺会恒绿**——
//    自测 ⑤ 第一枚（阿拉伯数字）当场抓到，正是"禁形的 0 命中不能自证"那一格的用处。
const RE_ROW_FLOOR = new RegExp('掉到\\s*' + NUM + '\\s*以下');
function floorCopies(lines) {
  const out = [];
  lines.forEach((line, i) => {
    const mt = line.match(RE_ROW_TOOL);
    if (!mt) return;
    const m = line.match(RE_ROW_FLOOR);
    if (!m) return;
    out.push({ ln: i + 1, tool: mt[1], raw: m[1], n: num(m[1]) });
  });
  return out;
}

// ---- ⑥⑦ 禁形：手抄一枚「（下限 N）」（队列 #163）----
// 地板那枚数只许有一个落点：`check.js` 里比较上方那枚 `*_SELF_MIN_CELLS` 常数；红名那句从同一枚读。
// ⚠️ 只认 `下限` + 数字 + `）` 那一形（盘上 29 枚好形全是 `（下限 ' + CONST + '）` 这一形）：
//    「不许掉到下限以下」没有数字、「只装下限 12 时」后面跟的是「时」，都不该收 —— 收了会把叙述顶红。
const RE_FLOOR_NUM = new RegExp('下限\\s*' + NUM + '\\s*）');
// 好形 = 从常数读那一形。它同时是 ⑦ 的"扫描面真有东西"证人：一枚都没有时 0 命中不许塌进通过。
const RE_FLOOR_GOOD = /下限\s*'\s*\+/g;
const stripMod = (function () { try { return require('./strip-comments.js'); } catch (e) { return null; } })();
function stripJs(src, opts) {
  if (opts && opts.stripOverride !== undefined) return opts.stripOverride;
  if (!stripMod || typeof stripMod.strip !== 'function') return null;
  return stripMod.strip(src);
}
// 只扫表行（口径同 `tableClaims` / `floorCopies`）：正文里的「（下限 18）」是历轮反向验证的当时读数
function docFloorCopies(lines) {
  const out = [];
  lines.forEach((line, i) => {
    const mt = line.match(RE_ROW_TOOL);
    if (!mt) return;
    const m = line.match(RE_FLOOR_NUM);
    if (!m) return;
    out.push({ ln: i + 1, tool: mt[1], raw: m[1], n: num(m[1]) });
  });
  return out;
}
// 源码侧：喂**剥完注释**的那一份（`strip` 保长度，行号与磁盘那份一致）
function srcFloorShape(stripped) {
  const hits = [];
  stripped.split(/\r?\n/).forEach((line, i) => {
    const m = line.match(RE_FLOOR_NUM);
    if (m) hits.push({ ln: i + 1, raw: m[1], n: num(m[1]) });
  });
  return { hits: hits, good: (stripped.match(RE_FLOOR_GOOD) || []).length };
}

// ---- 量 ----
function measure(opts) {
  opts = opts || {};
  const noSpawn = !!opts.noSpawn;
  const runSelftest = opts.runSelftest || defaultRunSelftest;
  const cells = [];
  const detail = [];
  function cell(id, label, pass, d) { cells.push({ id: id, label: label, pass: !!pass, detail: d || '' }); }

  let docRaw = opts.docOverride, checkRaw = opts.checkOverride;
  const fromDisk = [];
  const unreadTargets = opts.unreadTargets || [];
  if (docRaw == null && unreadTargets.indexOf(DOC) < 0) { fromDisk.push(DOC); try { docRaw = fs.readFileSync(DOC, 'utf8'); } catch (e) { docRaw = null; } }
  if (checkRaw == null && unreadTargets.indexOf(CHECK) < 0) { fromDisk.push(CHECK); try { checkRaw = fs.readFileSync(CHECK, 'utf8'); } catch (e) { checkRaw = null; } }
  const missing = [];
  if (docRaw == null) missing.push(DOC + ' 读不到');
  if (checkRaw == null) missing.push(CHECK + ' 读不到');
  if (missing.length) {
    cell('readable', '⓪ 两份目标都读得到', false, missing.join('；') + ' —— 读不出不是通过');
    return { ok: false, cells: cells, detail: detail, exit: 2, mismatch: 0, unread: 1 };
  }
  cell('readable', '⓪ 两份目标都读得到', true,
    DOC + ' ' + docRaw.split(/\r?\n/).length + ' 行 / ' + CHECK + ' ' + checkRaw.split(/\r?\n/).length + ' 行' +
    (fromDisk.length ? '（两份都现读自盘）' : '（夹具注入，不读盘）'));
  const docLines = docRaw.split(/\r?\n/);
  const checkLines = checkRaw.split(/\r?\n/);

  // ① 表里那一族
  const rows = tableClaims(docLines);
  let aOk = 0, aBad = 0, aUnread = 0;
  if (noSpawn) {
    aUnread = rows.length;
    detail.push('① 整族跳过（`--no-spawn`）：表里 ' + rows.length + ' 行本来要比，这一发**一枚都没比** —— 单独说话，不当成"对上了"');
  } else {
    rows.forEach(r => {
      if (r.claimed == null) {
        aUnread++;
        detail.push('  [?]    表里第 ' + r.ln + ' 行 ' + r.tool + '：手抄的「' + r.claimedRaw + '」不是认得的数字写法 —— 数不清，单独占一格');
        return;
      }
      const run = runSelftest(r.tool);
      if (run.state === 'no-file') {
        aUnread++;
        detail.push('  [?]    表里第 ' + r.ln + ' 行 ' + r.tool + '：手抄 ' + r.claimed + ' 格，但盘上没有这个文件 —— 单独占一格');
        return;
      }
      const total = parseSelftestTotal(run.stdout);
      if (total.state !== 'ok') {
        aUnread++;
        detail.push('  [?]    表里第 ' + r.ln + ' 行 ' + r.tool + '：手抄 ' + r.claimed + ' 格，真跑了但**读不出它自己打印的总格数**' +
          (total.state === 'ambiguous' ? '（打印里读出 ' + total.values.join(' / ') + ' 三个以上不同的数，不知道哪一句是总格数）'
            : total.state === 'cn-unparseable' ? '（认得了「' + total.raw + '格」那一形，可它不是认得的数字写法 —— **数不清，不是数错了**）' : '') +
          (run.state === 'run-failed' ? '（而且跑不起来：' + run.note + '）' : '') +
          ' —— 单独占一格，不当成"对上了"');
        return;
      }
      if (total.n === r.claimed) {
        aOk++;
        detail.push('  [ok]   表里第 ' + r.ln + ' 行 ' + r.tool + '：手抄 ' + r.claimed + ' 格，真跑 ' + total.n + ' 格');
      } else {
        aBad++;
        detail.push('  [DIFF] 表里第 ' + r.ln + ' 行 ' + r.tool + '：手抄「' + r.claimedRaw + '」(' + r.claimed + ') 格，真跑 ' +
          total.n + ' 格 —— 手抄的数漂了（改文档对齐盘上真值，**别改判据**）');
      }
    });
  }
  detail.push('① 表里手抄自测枚数 ' + rows.length + ' 枚：对上 ' + aOk + ' / 漂了 ' + aBad + ' / 读不出 ' + aUnread +
    '（三个数各占一格，不压成"通过"）');
  cell('table', '① 表里手抄的自测枚数与那把尺自报的对得上', aBad === 0 && aUnread === 0 && rows.length > 0,
    '对上 ' + aOk + ' / 漂了 ' + aBad + ' / 读不出 ' + aUnread + ' / 表里 ' + rows.length + ' 枚' +
    (rows.length === 0 ? ' —— **表里一行都没扫到**（① 会空转成绿）' : ''));

  // ② 正文那一族
  const claims = proseClaims(docLines);
  let bOk = 0, bBad = 0, bUnread = 0;
  claims.forEach(c => {
    if (c.claimed == null) {
      bUnread++;
      detail.push('  [?]    正文第 ' + c.ln + ' 行：第 ' + c.item + ' 条手抄的「' + c.claimedRaw + '」不是认得的数字写法 —— 数不清，单独占一格');
      return;
    }
    const f = itemFunction(checkLines, c.item);
    if (f.state !== 'ok') {
      bUnread++;
      detail.push('  [?]    正文第 ' + c.ln + ' 行：第 ' + c.item + ' 条手抄 ' + c.claimed + ' 格，但 ' + CHECK +
        ' 里读不出这一项的函数（' + f.state + (f.markerLine ? '，`// ' + c.item + '. ` 在行 ' + f.markerLine : '') +
        '）—— 单独占一格，不当成"对上了"');
      return;
    }
    const cc = casesCount(checkLines, f.fnLine);
    if (cc.state !== 'ok') {
      bUnread++;
      detail.push('  [?]    正文第 ' + c.ln + ' 行：第 ' + c.item + ' 条手抄 ' + c.claimed + ' 格，源码里夹具**数不清**（' + cc.state +
        (cc.state === 'count-disagree' ? '：开括号行 ' + cc.opens + ' 枚 / `name:` ' + cc.named + ' 枚，两把对不上' : '') +
        '）—— 单独占一格，不许挑一个充数');
      return;
    }
    if (cc.n === c.claimed) {
      bOk++;
      detail.push('  [ok]   正文第 ' + c.ln + ' 行：第 ' + c.item + ' 条 `' + f.fnName + '`（函数行 ' + f.fnLine +
        '、CASES 行 ' + cc.openLine + '–' + cc.closeLine + '）手抄 ' + c.claimed + ' 格，源码里夹具 ' + cc.n + ' 枚');
    } else {
      bBad++;
      detail.push('  [DIFF] 正文第 ' + c.ln + ' 行：第 ' + c.item + ' 条 `' + f.fnName + '` 手抄「' + c.claimedRaw + '」(' +
        c.claimed + ') 格，源码里夹具 ** ' + cc.n + ' ** 枚（CASES 行 ' + cc.openLine + '–' + cc.closeLine +
        '）—— 手抄的数漂了。源码里那些夹具是：' + cc.names.join(' / '));
    }
  });
  detail.push('② 正文手抄的 `check.js` 夹具枚数 ' + claims.length + ' 处：对上 ' + bOk + ' / 漂了 ' + bBad + ' / 读不出 ' + bUnread);
  cell('prose', '② 正文手抄的 `check.js` 夹具枚数与源码对得上', bBad === 0 && bUnread === 0 && claims.length > 0,
    '对上 ' + bOk + ' / 漂了 ' + bBad + ' / 读不出 ' + bUnread + ' / 正文 ' + claims.length + ' 处' +
    (claims.length === 0 ? ' —— **正文一处都没扫到**（② 会空转成绿）' : ''));

  // ③ 掩码那一格（口径不同：数调用点，不数夹具）
  let cOk = 0, cBad = 0, cUnread = 0;
  claims.forEach(c => {
    const mc = maskClaim(docLines, c.idx);
    if (mc.state === 'not-found') {
      detail.push('③ 第 ' + c.item + ' 条那一句里没有「＋ N 格掩码形状自证」—— 这一族文档没写，与"写了但读不出"分开');
      return;
    }
    if (mc.claimed == null) {
      cUnread++;
      detail.push('  [?]    正文第 ' + mc.ln + ' 行：掩码手抄的「' + mc.claimedRaw + '」不是认得的数字写法 —— 数不清，单独占一格');
      return;
    }
    const f = itemFunction(checkLines, c.item);
    if (f.state !== 'ok') {
      cUnread++;
      detail.push('  [?]    正文第 ' + mc.ln + ' 行：第 ' + c.item + ' 条掩码手抄 ' + mc.claimed + ' 格，但读不出这一项的函数 —— 单独占一格');
      return;
    }
    const got = maskCount(checkLines, f.fnLine, c.item);
    if (got.n === mc.claimed) {
      cOk++;
      detail.push('  [ok]   正文第 ' + mc.ln + ' 行：第 ' + c.item + ' 条「＋ ' + mc.claimedRaw + ' 格掩码形状自证」—— ' +
        CHECK + ' 里 `checkMaskShape(` 调用点 ' + got.n + ' 枚（行 ' + got.hits.join('、') + '，数到行 ' + got.stopLine +
        ' 那枚标记为止' + (got.stopped ? '' : '；没找到那枚标记，数到函数尾') + '）');
    } else {
      cBad++;
      detail.push('  [DIFF] 正文第 ' + mc.ln + ' 行：第 ' + c.item + ' 条掩码手抄 ' + mc.claimed + ' 格，源码里调用点 ' +
        got.n + ' 枚（行 ' + got.hits.join('、') + '）—— 漂了');
    }
  });
  detail.push('③ 掩码形状自证 ' + (cOk + cBad + cUnread) + ' 枚：对上 ' + cOk + ' / 漂了 ' + cBad + ' / 读不出 ' + cUnread);
  cell('mask', '③ 「＋ N 格掩码形状自证」与源码里的调用点对得上', cBad === 0 && cUnread === 0,
    '对上 ' + cOk + ' / 漂了 ' + cBad + ' / 读不出 ' + cUnread + '（这一族文档里没写就是 0 枚，与"读不出"分开）');

  // ④ 「一处都没扫到就单独说话」
  const zero = [];
  if (rows.length === 0) zero.push('表里 0 行手抄枚数（① 会空转成绿）');
  if (claims.length === 0) zero.push('正文 0 处 `check.js` 第 N 条声称（② 会空转成绿）');
  if (!noSpawn && rows.length > 0 && aOk + aBad + aUnread !== rows.length) {
    zero.push('① 的三格加起来 ' + (aOk + aBad + aUnread) + ' ≠ 表里 ' + rows.length + ' 枚 —— 有行被吞了');
  }
  cell('scanned', '④ 两族尺面都真扫到了东西、且每一枚都落了格', zero.length === 0,
    zero.length ? zero.join('；') : ('表 ' + rows.length + ' 枚 / 正文 ' + claims.length + ' 处，逐枚都有归属'));

  // ⑤ 禁形：表行手抄地板格数（队列 #158）
  const floors = floorCopies(docLines);
  const fBlind = floors.filter(f => f.n == null).length;
  detail.push('⑤ 表行手抄地板格数（禁形）' + floors.length + ' 枚 —— 地板只写在 `check.js` 那枚常数里，文档不抄' +
    (floors.length ? '：' + floors.map(f => '第 ' + f.ln + ' 行 `' + f.tool + '`「掉到 ' + f.raw + ' 以下」').join(' / ') : '') +
    (fBlind ? '（其中 ' + fBlind + ' 枚的数写法认不出来，但命中就是命中，不因此放行）' : ''));
  cell('floor', '⑤ 索引表行里没有手抄的「格数掉到 N 以下」', floors.length === 0,
    '现扫 ' + docLines.length + ' 行 → 表行命中 ' + floors.length + ' 枚（要 0）' +
    (floors.length ? ' —— 把数字挪回 `check.js` 的常数，红名那句让它自己从常数读' : ' —— 正控在自测 ⑤a：禁形不能靠"0 命中"自证'));

  // ⑥ 禁形（文档侧）：索引表行里手抄一枚「（下限 N）」（队列 #163）
  const docFloors = docFloorCopies(docLines);
  detail.push('⑥ 表行手抄「（下限 N）」' + docFloors.length + ' 枚 —— 地板只许住在 `check.js` 的常数里' +
    (docFloors.length ? '：' + docFloors.map(f => '第 ' + f.ln + ' 行 `' + f.tool + '`「下限 ' + f.raw + '」').join(' / ') : ''));
  cell('docfloor', '⑥ 索引表行里没有手抄的「（下限 N）」', docFloors.length === 0,
    '现扫 ' + docLines.length + ' 行 → 表行命中 ' + docFloors.length + ' 枚（要 0）' +
    (docFloors.length ? ' —— 文档删数指回 `check.js` 那枚常数（口径同 ⑤）' : ' —— 正文那几处「下限 18」是历轮当时读数，只扫表行才不误伤'));

  // ⑦ 禁形（源码侧）：`check.js` 剥完注释后仍手写一枚「（下限 N）」（队列 #163）
  const stripped = stripJs(checkRaw, opts);
  let srcHits = 0, srcUnread = 0, srcGood = -1;
  if (stripped == null) {
    srcUnread = 1;
    cell('srcfloor', '⑦ `check.js` 剥完注释后不再出现手抄的「（下限 N）」', false,
      '剥注释真源 `tools/strip-comments.js` 读不回来（薄委托，不自己写第二把）—— 按裸源码扫会把史实注释算成违规，' +
      '这一格既不放行也不判违规，**读不出单独占一格**');
  } else {
    const sf = srcFloorShape(stripped);
    srcHits = sf.hits.length;
    srcGood = sf.good;
    if (srcHits === 0 && sf.good === 0) {
      cell('srcfloor', '⑦ `check.js` 剥完注释后不再出现手抄的「（下限 N）」', false,
        '命中 0 枚，但剥完注释的源码里连一枚「下限 \' + 常数」好形都读不到（现扫 ' + stripped.split(/\r?\n/).length +
        ' 行）—— 地板那一族整族不在场时这一格会空转成绿，不当通过（§5 空尺禁令）');
    } else {
      cell('srcfloor', '⑦ `check.js` 剥完注释后不再出现手抄的「（下限 N）」', srcHits === 0,
        '剥完注释现扫 ' + stripped.split(/\r?\n/).length + ' 行 → 命中 ' + srcHits + ' 枚（要 0）/ 好形 ' + sf.good +
        ' 枚在场（证人：扫描面不是空的）' +
        (srcHits ? '：' + sf.hits.map(f => '第 ' + f.ln + ' 行「下限 ' + f.raw + '」').join(' / ') +
          ' —— 提成常数，比较与红名同读那一枚' : ' —— 注释里的史实叙述已被真源剥掉'));
    }
  }

  const red = cells.filter(c => !c.pass);
  // ⚠️ 退出码三态必须分得开：**真漂了**（文档的数与盘上的数对不上）与**读不出／空转**是两件事。
  //   写成「有格红就 1、读不出才 2」会让 2 那条分支永远走不到 —— 读不出必然伴随一格红。
  // ⑤⑥⑦ 的命中算「真漂了」（写了不该写的数字），不算「读不出」—— 它们不需要跑任何东西就能定。
  const mismatch = aBad + bBad + cBad + floors.length + docFloors.length + srcHits;
  const unread = (aUnread + bUnread + cUnread) > 0 || rows.length === 0 || claims.length === 0 || red.length > 0;
  return {
    ok: red.length === 0, cells: cells, detail: detail,
    exit: mismatch > 0 ? 1 : (red.length ? 2 : 0),
    mismatch: mismatch, unread: unread ? 1 : 0,
    tally: { a: [aOk, aBad, aUnread], b: [bOk, bBad, bUnread], c: [cOk, cBad, cUnread], rows: rows.length, claims: claims.length, floors: floors.length, docFloors: docFloors.length, srcFloors: srcHits, srcGood: srcGood, srcUnread: srcUnread },
  };
}

// ---- 自测：纯内存，每一格都要能红 ----
function selftest() {
  const cases = [];
  function t(label, pass) { cases.push({ label: label, pass: !!pass }); }
  function cellOf(r, id) { return r.cells.filter(c => c.id === id)[0]; }

  // 数字写法
  t('数字写法：阿拉伯与中文都读得回（含「两」—— 少了它，「跑两格」会静默扫到 0 枚）',
    num('15') === 15 && num('五') === 5 && num('二十') === 20 && num('十七') === 17 && num('两') === 2);
  t('数字写法：认不出来交 null，绝不猜', num('逐') === null && num('') === null && num(undefined) === null);
  // 队列 288 那一形：历轮只到「二十」，写「跑二十六格」就被判成读不出（数不清冒充数错了）
  t('数字写法：复合中文数读得回（二十一／二十六／三十五／八十八／九十／九十九）',
    num('二十一') === 21 && num('二十六') === 26 && num('三十五') === 35 &&
    num('八十八') === 88 && num('九十') === 90 && num('九十九') === 99);
  t('数字写法：「十」打头的复合形与单字同一条路（十／十五／十九）',
    num('十') === 10 && num('十五') === 15 && num('十九') === 19);
  t('数字写法：认不出仍交 null（百以上／廿／几／两枚十／两十／零十）—— 边界不顺手扩',
    num('一百') === null && num('廿五') === null && num('十几') === null &&
    num('十十五') === null && num('两十') === null && num('零十') === null);
  t('数字写法：字符类与单位表同一本账（`NUM` 由 `CN_UNIT` 拼出，认不了的字压根进不来）',
    new RegExp('^' + NUM + '$').test('二十六') && !new RegExp('^' + NUM + '$').test('廿六') &&
    Object.keys(CN_UNIT).every(k => NUM.indexOf(k) >= 0) && NUM.indexOf('廿') < 0);

  // ① 表里那一族（夹具照抄真表里真出现过的三种写法）
  const tbl = [
    '| `alpha.js` | `npm run a`（`--selftest` 跑十五格纯内存对照、`--json` 机器读）；已挂进 `npm test` 链尾 | 甲 |',
    '| `beta.js` | `node tools/beta.js`（`--json` 出机器可读）；被 `check.js` 第 24 项调用 | 先跑 9 格自证再出结论 |',
    '| `gamma.js` | `--selftest` 跑逐格自证，**格数由它自己打印的那一行读回来**、不在文档里手抄 | 丙 |',
    '| `delta.js` | `--selftest` 跑三格逐格对照 | 丁 |',
    '| `zeta.js` | `node tools/zeta.js`（`--selftest` 跑二十六格逐格对照） | 庚 |',
    '正文里提到 `eps.js` 但不是表格行，而且跑 7 格',
  ];
  const rows = tableClaims(tbl);
  t('① 表里声称了格数的收进来（四枚：跑N格 / N格自证 / 跑N格对照 / 复合中文数二十六）',
    rows.length === 4 && rows[0].tool === 'alpha.js' && rows[0].claimed === 15 &&
    rows[1].tool === 'beta.js' && rows[1].claimed === 9 && rows[2].tool === 'delta.js' && rows[2].claimed === 3 &&
    rows[3].tool === 'zeta.js' && rows[3].claimedRaw === '二十六' && rows[3].claimed === 26);
  t('① 「格数由它自己打印的那一行读回来」那一族**不该**被收进来（它是真源，不是手抄）',
    rows.every(r => r.tool !== 'gamma.js'));
  t('① 非表格行不收（哪怕它写了"跑 7 格"）', rows.every(r => r.tool !== 'eps.js'));
  t('① 表里一行都没有时交空表（④ 那一格会因此报出来）', tableClaims(['| 甲 | 乙 |']).length === 0);

  // 总格数那一句的五种写法
  t('① 总格数五种写法都读得回',
    parseSelftestTotal('自测通过（共 15 格）').n === 15 && parseSelftestTotal('15 格全部通过').n === 15 &&
    parseSelftestTotal('15 格全过').n === 15 && parseSelftestTotal('15 格通过').n === 15 &&
    parseSelftestTotal('通过 15 格').n === 15);
  t('① 读不出总格数交 `none`（不许读成 0）', parseSelftestTotal('它什么都没打印').state === 'none' && parseSelftestTotal('').state === 'none');
  t('① 打印里有两个不同的数 ⇒ `ambiguous`（不知道哪句是总格数，单独占一格）',
    parseSelftestTotal('共 2 格\n15 格全部通过').state === 'ambiguous' &&
    parseSelftestTotal('共 2 格\n15 格全部通过').values.join(',') === '2,15');
  // 队列 #301 那一形（批次 490）：文档侧认中文复合数而读数侧只认 `\d+` 时，「共二十六格」被读成"没扫到"
  t('① 总格数五种写法换成中文复合数都读得回（共二十六格／二十六格全部通过／全过／通过／倒装）',
    parseSelftestTotal('自测通过（共二十六格）').n === 26 && parseSelftestTotal('二十六格全部通过').n === 26 &&
    parseSelftestTotal('二十六格全过').n === 26 && parseSelftestTotal('二十六格通过').n === 26 &&
    parseSelftestTotal('通过二十六格').n === 26);
  t('① 中文与阿拉伯写成同一枚数 ⇒ 仍是 `ok`（两把读到同一个数要去重，不许凭空 `ambiguous`）',
    parseSelftestTotal('共 26 格\n二十六格全部通过').state === 'ok' &&
    parseSelftestTotal('共 26 格\n二十六格全部通过').n === 26);
  t('① 进得了字符类却数不清（「共两十格」）⇒ 单独占一格 `cn-unparseable`，不许塌进 `none`（AGENTS #12）',
    parseSelftestTotal('共两十格').state === 'cn-unparseable' && parseSelftestTotal('共两十格').raw === '两十');
  t('① `NUM` 认不进的（廿／百以上）仍交 `none` —— 边界不顺手扩，口径与数词那一族同一枚表',
    parseSelftestTotal('共廿六格').state === 'none' && parseSelftestTotal('共一百格').state === 'none');

  // ② 项号 → 函数 → CASES（夹具行号：1 起）
  const chk = [
    '// 28. 甲那一族',                                        // 1
    'function checkA() {',                                     // 2
    '  var CASES = [',                                         // 3
    "    { name: '一', problems: 1 },",                        // 4
    "    { name: '二', problems: 0 },",                        // 5
    '  ];',                                                    // 6
    "  pass('含 1 格阴性对照');",                               // 7
    '}',                                                       // 8
    '// 30. 乙那一族',                                         // 9
    'function checkB() {',                                     // 10
    "  function checkMaskShape(a, b, c, d, e) { return 0; }",  // 11
    '  var CASES = [',                                         // 12
    "    { name: '一' },",                                     // 13
    "    { name: '二' },",                                     // 14
    "    { name: '三' },",                                     // 15
    '  ];',                                                    // 16
    "  checkMaskShape('甲', 'b', 'c', 'd');",                  // 17
    "  checkMaskShape('乙', 'b', 'c', 'd');",                  // 18
    '  // ---- 第 30 项的**第二把尺**：别的族 ----',            // 19
    "  checkMaskShape('丙', 'b', 'c', 'd');",                  // 20
    '}',                                                       // 21
  ];
  const fa = itemFunction(chk, 28);
  t('② 项号→函数从 `// N. ` 标记现读（不靠手抄的映射表）', fa.state === 'ok' && fa.fnName === 'checkA' && fa.fnLine === 2 && fa.markerLine === 1);
  t('② 项号在 `check.js` 里没有标记 ⇒ `no-marker`，不许读成"没有夹具"', itemFunction(chk, 99).state === 'no-marker');
  const ca = casesCount(chk, fa.fnLine);
  t('② 夹具总枚数两把互证一致（开括号行 2 枚 / `name:` 2 枚）', ca.state === 'ok' && ca.n === 2 && ca.openLine === 3 && ca.closeLine === 6);
  t('② 口径不许混：夹具总枚数 2，而 `pass` 那句写「含 1 格**阴性**对照」—— 两个数**故意不相等**，' +
    '这一尺只拿前者比文档', ca.n === 2 && /含 1 格阴性对照/.test(chk[6]));
  // 两把对不上 ⇒ 数不清（一行里嵌一个 `name:`）
  const badChk = chk.slice();
  badChk[4] = "    { name: '二', extra: { name: '嵌套的' } },";
  const cb = casesCount(badChk, 2);
  t('② 一行里嵌两个 `name:` ⇒ `count-disagree`（按行数的话两把会"刚好对上"，那一格就永远不亮）',
    cb.state === 'count-disagree' && cb.opens === 2 && cb.named === 3);
  // 括配数 `{` 会多算的那一形
  const trapChk = [
    'function checkC() {',
    '  var CASES = [',
    "    { name: '甲', files: (function () { var f = {}; return f; })() },",
    "    { name: '乙', files: Object.assign({}, x, { 'README.md': 'a' }) },",
    '  ];',
    '}',
  ];
  const cc = casesCount(trapChk, 1);
  t('② `{}` 与 `Object.assign({}, …)` 不许被多算（批次 351 那一发探针真踩中过：数出 4 而真值 2）', cc.state === 'ok' && cc.n === 2);
  t('② 区间里读不出 `];` ⇒ `unbalanced`', casesCount(['function d() {', '  var CASES = [', "    { name: 'a' },", ''], 1).state === 'unbalanced');
  t('② 函数里没有 CASES ⇒ `no-cases`', casesCount(['function e() {', '  var x = 1;', '}'], 1).state === 'no-cases');

  // ③ 掩码
  const fb = itemFunction(chk, 30);
  const mb = maskCount(chk, fb.fnLine, 30);
  t('③ 掩码数到「第二把尺」那枚标记为止（定义那一行不算、标记之后那枚不算）',
    mb.n === 2 && mb.hits.join(',') === '17,18' && mb.stopLine === 19 && mb.stopped === true);
  t('③ 没有那枚标记 ⇒ 数到函数尾、`stopped` 为假（口径差别要印出来）',
    maskCount(chk, 2, 28).stopped === false && maskCount(chk, 2, 28).n === 0);

  // ② 正文那一族的声称抽取（照抄真文档 :337 / :350 / :379 的三种形状）
  const docProse = [
    '    `check.js` 第 28 条**另存一份期望数字**跑五格对照（坏串必报 / 函数体片段不报 / …），',
    '    那是 AGENTS §5 第四类假绿最干净的形状。`check.js` 第 29 条另存一份期望数字跑六格对照',
    '    `check.js` 第 30 条另存一份期望数字跑五格对照（数字全写对 / …）＋ 两格掩码形状自证；',
    '    另一行提 `check.js` 第 25 项**另存一份按 `pin` 索引的期望数字**逐格复算 —— 不是这一族',
  ];
  const pc = proseClaims(docProse);
  t('② `**` 包着的那一发也收得进来（只写不带星的那种会静默漏掉它）', pc.length === 3 && pc[0].item === 28 && pc[0].claimed === 5);
  t('② 「第 N 项另存一份按 pin 索引的…」是第三族，不收（量不到就单独说话，不冒充核过）',
    pc.every(c => c.item !== 25));

  // ④ 空转闸 ＋ 全绿／漂／读不出三形
  const fake2 = () => ({ state: 'ok', stdout: '自测通过（共 2 格）' });
  const goodDoc = [
    '# 标题',
    '',
    '| `alpha.js` | `--selftest` 跑两格自证 | 甲 |',
    '',
    '    `check.js` 第 28 条另存一份期望数字跑两格对照（一 / 二）＋ 两格掩码形状自证；',
  ].join('\n');
  const GOOD_FLOOR_LINE = "  bad.push('只报了 ' + n + ' 格（下限 ' + SELF_MIN_CELLS + '）');";
  const goodChk = [
    '// 28. 甲那一族',
    'function checkA() {',
    '  var CASES = [',
    "    { name: '一', problems: 1 },",
    "    { name: '二', problems: 0 },",
    '  ];',
    GOOD_FLOOR_LINE,                                                  // ⑦ 的好形证人：地板从常数读
    '  function checkMaskShape(a, b, c, d, e) { return 0; }',
    "  checkMaskShape('甲', 'b', 'c', 'd');",
    "  checkMaskShape('乙', 'b', 'c', 'd');",
    '}',
  ].join('\n');
  const r0 = measure({ docOverride: '# 标题\n\n| 甲 | 乙 |\n', checkOverride: chk.join('\n'), runSelftest: fake2 });
  t('④ 表里 0 行手抄枚数 ⇒ ① 那一格报出来（不许空转成绿）',
    cellOf(r0, 'table').pass === false && /表里一行都没扫到/.test(cellOf(r0, 'table').detail));
  t('④ 正文 0 处声称 ⇒ ② 那一格报出来', cellOf(r0, 'prose').pass === false);
  t('④ 空转 ⇒ 退出码 2（不是 1：「没扫到」与「真漂了」是两件事）', r0.exit === 2);

  const r1 = measure({ docOverride: goodDoc, checkOverride: goodChk, runSelftest: fake2 });
  t('基线：两族全绿那一形 ⇒ 放行、退出码 0', r1.ok === true && r1.exit === 0);
  t('基线：① 真跑了那枚夹具尺、② ③ 都对（三格计数逐格核过，不是"看着绿"）',
    cellOf(r1, 'table').pass === true && cellOf(r1, 'prose').pass === true && cellOf(r1, 'mask').pass === true);
  t('基线：`--no-spawn` 时 ① 整族单独说话（不当成"对上了"）',
    cellOf(measure({ docOverride: goodDoc, checkOverride: goodChk, noSpawn: true }), 'table').pass === false);

  const r2 = measure({ docOverride: goodDoc.replace('跑两格自证', '跑三格自证').replace('跑两格对照', '跑三格对照'), checkOverride: goodChk, runSelftest: fake2 });
  t('红：文档手抄的数漂了 ⇒ ① ② 都报出来、退出码 1',
    cellOf(r2, 'table').pass === false && cellOf(r2, 'prose').pass === false && r2.exit === 1);
  t('红：漂的那一格点名到源码里的真枚数（不是只说"不对"）',
    /源码里夹具 \*\* 2 \*\* 枚/.test(r2.detail.join('\n')) && /真跑 2 格/.test(r2.detail.join('\n')));

  const r3 = measure({ docOverride: goodDoc, checkOverride: '// 99. 没有这一项\n', runSelftest: fake2 });
  t('红：项号读不出 ⇒ ② 报出来、退出码 2（读不出不是通过）',
    cellOf(r3, 'prose').pass === false && r3.exit === 2);
  const r4 = measure({ checkOverride: goodChk, unreadTargets: [DOC] });
  t('红：目标读不到 ⇒ ⓪ 那一格报出来、退出码 2', cellOf(r4, 'readable').pass === false && r4.exit === 2);
  const r5 = measure({ docOverride: goodDoc, checkOverride: goodChk, runSelftest: () => ({ state: 'no-file' }) });
  t('红：表里点名的工具盘上没有 ⇒ ① 报出来（不当成"对上了"）',
    cellOf(r5, 'table').pass === false && /盘上没有这个文件/.test(r5.detail.join('\n')));

  // ⑤ 禁形：地板格数不许抄进索引表（队列 #158）
  const F_ROW = '| `zeta.js` | `node tools/zeta.js`（`--selftest` 跑逐格自证，**格数由它自己打印的那一行读回来**）；' +
    '且第 30 项当场验那批格子（退出码非 0、或格数掉到 13 以下都报红） | 乙 |';
  t('⑤ 表行里的「掉到 13 以下」收得进来', floorCopies([F_ROW]).length === 1 && floorCopies([F_ROW])[0].tool === 'zeta.js');
  t('⑤ 中文数字那一种也收（「掉到十三以下」同样是手抄）',
    floorCopies([F_ROW.replace('掉到 13 以下', '掉到十三以下')]).length === 1);
  t('⑤ 非表格行不收（正文那句「掉到 20 以下」说的是别的族，扫进来会把不相干的一起顶红）',
    floorCopies(['    并钉它报回的格数不许掉到 20 以下']).length === 0);
  t('⑤ 「掉到下限以下」这种没数字的句式不收（禁的是手抄那枚数，不是这句话）',
    floorCopies(['| `a.js` | 不许掉到下限以下 | 甲 |']).length === 0);
  t('⑤ 数写法认不出来也算命中（禁形不看能不能算出数，§2 #12 只影响红话怎么印）',
    floorCopies(['| `a.js` | 或格数掉到九九以下都报红 | 甲 |']).length === 1 &&
    floorCopies(['| `a.js` | 或格数掉到九九以下都报红 | 甲 |'])[0].n === null);
  // ⚠️ 正控：禁形的「0 命中」永远不能自证 —— 正则写坏也是 0。必须注入一枚看它红。
  const r6 = measure({
    docOverride: goodDoc + '\n\n' + F_ROW + '\n', checkOverride: goodChk, runSelftest: fake2,
  });
  t('⑤ 正控（注入）：表行手抄一枚地板 ⇒ ⑤ 红、退出码 1（不是 2：这是文档缺陷，不是读不出）',
    cellOf(r6, 'floor').pass === false && r6.exit === 1);
  t('⑤ 正控（注入）：红的那一格只红 ⑤ —— ① ② ③ ④ 都还绿，说明数字不是从别处误伤来的',
    cellOf(r6, 'table').pass === true && cellOf(r6, 'prose').pass === true &&
    cellOf(r6, 'mask').pass === true && cellOf(r6, 'scanned').pass === true);
  t('⑤ 红话点名到行号、工具名与那一枚数字（不是只说"不对"）',
    /zeta\.js/.test(r6.detail.join('\n')) && /掉到 13 以下/.test(r6.detail.join('\n')));
  t('⑤ 基线：注入前的 goodDoc 一枚都没有 ⇒ 放行（配合上面 ⑤ 正控才不是空尺）',
    cellOf(r1, 'floor').pass === true && r1.exit === 0);

  // ⑥ 禁形（文档侧）：索引表行手抄一枚「（下限 N）」（队列 #163）
  const G_ROW = '| `eta.js` | `node tools/eta.js`（`--selftest` 跑逐格自证）；红名那句写「只报了 N 格（下限 12）」 | 乙 |';
  t('⑥ 表行里的「（下限 12）」收得进来，中文数字那一种也收（「下限 十二）」同样是手抄）',
    docFloorCopies([G_ROW]).length === 1 && docFloorCopies([G_ROW])[0].n === 12 &&
    docFloorCopies([G_ROW.replace('12', '十二')]).length === 1);
  t('⑥ 非表格行不收（本文件正文那三处「（下限 18）」是历轮反向验证的当时读数，扫进来会把史实顶红）',
    docFloorCopies(['   原先写成一句合并，于是「只绿 N / M 格（下限 18）」那一格']).length === 0);
  t('⑥ 从常数读那一形是好形，不许误伤（`（下限 \' + CONST + \'）` 里压根没有裸数字）',
    docFloorCopies(["| `a.js` | 红名那句「下限 ' + SELF_MIN + '」从常数读 | 甲 |"]).length === 0);
  const r7 = measure({ docOverride: goodDoc + '\n\n' + G_ROW + '\n', checkOverride: goodChk, runSelftest: fake2 });
  t('⑥ 正控（注入）：表行手抄一枚下限 ⇒ ⑥ 红、退出码 1，且只红这一格（① ② ③ ④ ⑤ ⑦ 都还绿）',
    cellOf(r7, 'docfloor').pass === false && r7.exit === 1 && r7.mismatch === 1 &&
    cellOf(r7, 'table').pass === true && cellOf(r7, 'prose').pass === true && cellOf(r7, 'mask').pass === true &&
    cellOf(r7, 'scanned').pass === true && cellOf(r7, 'floor').pass === true && cellOf(r7, 'srcfloor').pass === true);
  t('⑥ 红话点名到行号、工具名与那枚数字（不是只说"不对"）',
    /第 7 行/.test(r7.detail.join('\n')) && /eta\.js/.test(r7.detail.join('\n')) && /下限 12/.test(r7.detail.join('\n')));

  // ⑦ 禁形（源码侧）：`check.js` 剥完注释后仍手写一枚「（下限 N）」
  t('⑦ 剥注释只有一把尺：薄委托真源在场，本件里不写第二把（§5）',
    !!stripMod && typeof stripMod.strip === 'function');
  const baseSrc = srcFloorShape(stripJs(goodChk));
  t('⑦ 基线夹具：命中 0 枚而**好形 1 枚在场**（0 命中 + 0 好形＝空转，下面单独有一格钉）',
    baseSrc.hits.length === 0 && baseSrc.good === 1);
  const chkBare = goodChk.replace('  function checkMaskShape(',
    "  bad.push('只报了 ' + n + ' 格（下限 12）');\n  function checkMaskShape(");
  const r8 = measure({ docOverride: goodDoc, checkOverride: chkBare, runSelftest: fake2 });
  t('⑦ 正控（注入）：源码裸写一枚地板 ⇒ ⑦ 红、退出码 1，其余各格都不被牵连（数字不是从别处误伤来的）',
    cellOf(r8, 'srcfloor').pass === false && r8.exit === 1 &&
    cellOf(r8, 'docfloor').pass === true && cellOf(r8, 'floor').pass === true && cellOf(r8, 'table').pass === true);
  t('⑦ 红话点名到源码里的真行号与那枚数字（注入落在第 8 行）',
    /第 8 行「下限 12」/.test(cellOf(r8, 'srcfloor').detail));
  const chkComment = goodChk.replace('  function checkMaskShape(',
    '  // 只装下限 12）时删掉任何一格都不会红 —— 那是史实叙述\n  function checkMaskShape(');
  t('⑦ 注释里的「（下限 12）」被真源剥掉 ⇒ 不红（不剥就会把史实当违规 —— 这一格证"剥"这一步真承重）',
    cellOf(measure({ docOverride: goodDoc, checkOverride: chkComment, runSelftest: fake2 }), 'srcfloor').pass === true);
  const r9 = measure({ docOverride: goodDoc, checkOverride: chkBare, runSelftest: fake2, stripOverride: null });
  t('⑦ 真源读不回来 ⇒ 单独占一格报「读不出」、退出码 2（绝不退化成按裸源码扫，也不许顺势判违规）',
    cellOf(r9, 'srcfloor').pass === false && r9.exit === 2 &&
    /读不出单独占一格/.test(cellOf(r9, 'srcfloor').detail));
  const chkNoWord = goodChk.replace(GOOD_FLOOR_LINE + '\n', '');
  const r10 = measure({ docOverride: goodDoc, checkOverride: chkNoWord, runSelftest: fake2 });
  t('⑦ 剥完连一枚好形都没有 ⇒ 报「扫描面空转」而不是通过（§5 空尺禁令：0 命中不能自证）',
    cellOf(r10, 'srcfloor').pass === false && r10.exit === 2 && /空转/.test(cellOf(r10, 'srcfloor').detail));
  const r11 = measure({ docOverride: goodDoc + '\n\n' + G_ROW + '\n', checkOverride: chkBare, runSelftest: fake2 });
  t('⑥⑦ 同时在场时两枚都算进 mismatch（退码仍是 1：文档缺陷与源码缺陷都不属于"读不出"）',
    r11.tally.docFloors === 1 && r11.tally.srcFloors === 1 && r11.mismatch === 2 && r11.exit === 1);

  const n = cases.length, bad = cases.filter(c => !c.pass).length;
  cases.forEach(c => console.log((c.pass ? '  [ok]   ' : '  [FAIL] ') + c.label));
  console.log(bad ? '自测未通过：' + bad + '/' + n + ' 格红' : '自测通过（共 ' + n + ' 格）');
  process.exit(bad ? 1 : 0);
}

// ---- 主 ----
function main() {
  const argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) return selftest();
  const asJson = argv.indexOf('--json') >= 0;
  const noSpawn = argv.indexOf('--no-spawn') >= 0;

  const r = measure({ noSpawn: noSpawn });
  if (asJson) {
    console.log(JSON.stringify({ tool: NAME, ok: r.ok, exit: r.exit, tally: r.tally, cells: r.cells, detail: r.detail }, null, 2));
    process.exit(r.exit);
  }
  r.detail.forEach(d => console.log('  ' + d));
  console.log('');
  r.cells.forEach(c => console.log((c.pass ? '  [ok]   ' : '  [FAIL] ') + c.label + (c.detail ? '  —— ' + c.detail : '')));
  if (r.exit === 2) { console.log(NAME + '：读不出／空转（' + r.cells.filter(c => !c.pass).length + ' 格红）—— 读不出不是通过'); process.exit(2); }
  if (!r.ok) { console.log(NAME + ' 未通过：' + r.cells.filter(c => !c.pass).length + ' 格红（其中真漂了 ' + r.mismatch + ' 枚）'); process.exit(1); }
  console.log(NAME + ' 通过（' + r.cells.length + ' 格）');
  process.exit(0);
}

main();