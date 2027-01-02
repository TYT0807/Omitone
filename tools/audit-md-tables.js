/**
 * Markdown 表格列数审计 —— `npm run check` 第 25 项的机检实现（批次 53）。
 *
 * 为什么要有这条：**GitHub 渲染表格时，代码片段里的竖线不转义就会把一行切成多余的格**
 * —— 整行向右溢、多出来的那几格变成新列，读起来是断的。2026-11-14 抓到 4 行：
 * `README.md` §6 的 #52（`preferredDoc || 题目那份文档` 写在反引号里），`HANDOVER.md` §9
 * 三行（`"历史|||人民"`、`"loading-text"|"blank-frame…"`、`` `insertcard|` ``）。
 * 其中 `HANDOVER.md` 那一行还是**两条被并成一条**（少了换行，后半条的「项」格整个不见了）——
 * 竖线计数顺带能抓到这种"看着像多了一格"的损坏。
 *
 * 这类损坏**不会让任何测试变红**，只在网页上看得见，而那一页是用户与接手的人第一眼读的东西。
 *
 *   node tools/audit-md-tables.js            # 先自证（逐格对照），再扫全部跟踪中的 .md + 交接面（板与 brief）
 *   node tools/audit-md-tables.js --json     # 机器可读，给 check.js 的失败信息用
 *
 * ⚠️ **只数「没被反斜杠转义的竖线」，并且跳过 ``` 围栏代码块。**
 * 反引号里 `\|` 才算字面竖线，GitHub 也一样处理；不转义就是列分隔符。
 * 围栏里的东西是给人看的代码，不是表格 —— 本项目 README 里有大量 ASCII 流程图与
 * `|` 开头的示例，不跳过就会一片假红。**会误报的守卫和没有守卫一样害人**（批次 48 的教训），
 * 所以本文件自带逐格对照（格数由 `cellCensus()` 读回来，不在注释里手抄），
 * `check.js` 那一项按 pin 逐格复算：把 pin 改小不能把闸蒙过去。
 *
 * ⚠️ **围栏"跳过"的前提是它真的关上了 —— 没关的那一块要把文末到它之间的所有行一起报掉**（批次 296 / 队列 #105）：
 * `tools/README.md` 原第 1251 行躺着一发**孤零零的 ```**（上一轮改写第 42 项那段时留下的），
 * 于是它后面 **54 行**（42 行有内容，含 `## fix-bom.js` 那个标题与两份工具表）在 GitHub 上渲染成一坨代码 ——
 * 标题、表格、列表全不再是 markup。这一族**不会让任何测试变红**，与批次 53 立闸时那一族同形。
 * 更关键的是它**躲得过已有的那一闸**：「缺行首竖线把表截断」要求表在孤行**后面真的接着写**，
 * 而孤围栏后面根本没有表，`resumed` 恒 0 —— 所以"表断掉"这一族对"文末还有多少行不是 markup"是结构性哑的。
 * 落点：**复用跳表格用的同一台围栏状态机**（`scanText` 里那个 `fence`），走到文末仍开着就单独报一条，
 * 不另写第二把尺 —— 「什么算开、什么算闭」的口径两侧必须逐字相同，否则两份文档各漂各的。
 *
 * ⚠️ **比较格数用 `rowCells()`（按 GFM 切法），不用竖线根数**（2026-11-18 补）：
 * 规整行的根数是「格数 + 1」，而**把句子写在收尾竖线外面**的那一行根数还是「格数」——
 * 两种写法在旧口径里**相等**，于是 `HANDOVER.md` 里 15 行（13 行是历次把
 * `<!-- 历史计数 -->` 贴到竖线外面）溢出成第 4 列而这条闸**一条都不报**，
 * 症状与批次 53 立这条闸时抓到的那一族**一模一样**，只是旧尺看不见。
 * 同轮还补了「**缺行首竖线把表截断**」那一族（批次 34 的 §9 掉了 37 行）：
 * 判据要"夹着的那一行本身正好是表头格数 **且** 表在它后面真的接着写"两条同时成立，
 * 单一条会把散文里的竖线成片报红。
 *
 * ⚠️ **「bullet 粘在上一行行中间」那一族（批次 524 / 队列 #335）**：`CHANGELOG.md` 批次 522 那一节里
 * 「`- **发布腿（六件套⑥，收口后同轮补记）**`」整枚粘在上一枚 bullet 的句末后面（登记时磁盘第 43 行偏移 112，
 * 全篇唯一一枚，从批次 522 那一发提交起就带在 HEAD 里）。**渲染那一维是拿 GitHub 自己的接口证的**
 * （`POST /markdown`，只发合成形状、没发台账正文）：同样两句拆开写回 **2 枚 `<li>`**，粘着写只有 **1 枚**、
 * 那个 `。- ` 留成字面 —— 也就是后半条在用户读到的那一页上**不存在**。这一族与表格那一族同形：
 * 不进任何测试、只在网页上看得见。它还**躲得过台账那一族的行首锚点**（出口句 `grep -n "I4D_MARK_RE = " tools/check.js`
 * 现读到的那一枚以 `^` 起头，粘在行中间的写法对它恒不可见）。
 * 落点仍然**不新开自检项**：复用 `scanText` 里那台围栏状态机，另加两条防误报的闸（行内代码先打码、表格行不参与），
 * 每道闸各有一格对照钉着。
 *
 * ⚠️ **口径比 GFM 窄，是有意的**：GFM 也认「不以竖线开头的表头行」（只要下一行是分隔行），
 * 这种写法本审计**不报**。放宽到那一步就会把 README 里的 ASCII 图与正文里的竖线成片报红，
 * 而假红的代价不是多一行输出，是人开始忽略这条守卫。**宁窄勿宽**：
 * 本审计覆盖的是本项目公开文档实际在用的那一种表格写法。
 */
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var ROOT = path.resolve(__dirname, '..');

/**
 * 这一行**真的**有几个格子 —— 按 cmark-gfm 的切法，不是按竖线根数。
 *
 * ⚠️ 为什么不能只数竖线：规整行是「格数 + 1 根」（首尾各一根），
 * 而**把句子写在收尾竖线外面**的那一行是「格数根 + 外面那段文字」，
 * 根数与规整行**相等**，于是旧口径对它恒绿 —— 2026-11-18 实测 `HANDOVER.md` 里 15 行这个形状，
 * GitHub 把它们渲染成第 4 列，而 `npm run check` 第 25 项一条不报。
 * 规矩：**行首竖线**丢掉前面那个空格子，**行尾竖线**丢掉后面那个空格子，剩下几段就是几格。
 */
function rowCells(row) {
  var parts = [];
  var cur = '';
  for (var i = 0; i < row.length; i++) {
    if (row.charAt(i) !== '|') { cur += row.charAt(i); continue; }
    var bs = 0;
    for (var j = i - 1; j >= 0 && row.charAt(j) === '\\'; j--) bs++;
    if (bs % 2 === 1) { cur += row.charAt(i); continue; }
    parts.push(cur);
    cur = '';
  }
  parts.push(cur);
  if (parts.length <= 1) return parts.length;
  if (/^\s*\|/.test(row)) parts.shift();
  if (/\|\s*$/.test(row)) parts.pop();
  return parts.length;
}

/** 收尾竖线**之外**还有文字吗？有就返回那段（去掉首尾空白），没有返回空串。 */
function trailingOutsideLastPipe(row) {
  var i = -1;
  for (var k = row.length - 1; k >= 0; k--) {
    if (row.charAt(k) !== '|') continue;
    var bs = 0;
    for (var j = k - 1; j >= 0 && row.charAt(j) === '\\'; j--) bs++;
    if (bs % 2 === 1) continue;
    i = k;
    break;
  }
  if (i < 0) return '';
  return row.slice(i + 1).trim();
}

/** 第二行必须长成像 `| --- | --- |` 的分隔行，否则这一组不当表格看（防假红）。 */
function isSeparator(line) {
  return /^\s*\|[\s:|-]+\|\s*$/.test(String(line)) && line.indexOf('-') >= 0;
}

/**
 * 一枚 bullet「粘在上一句的句末后面」的所有落点，返回 `[{at}]`；`at` 是**剥掉行内代码之后**那一串里 `-` 的偏移。
 *
 * 判据刻意做窄，三条同时成立才算：① 前面紧挨着的是**句末标点**（`。：；！？`，允许一枚右引号／右括号与空格、制表）；
 * ② 跟着的是 `-`（可多枚）再一个空格；③ 空格后面还有非空、非 `-` 的东西（`- ` 后面什么都没有就是行尾的破折号尾巴）。
 * ⚠️ **行内代码先打码**：本仓库写「现场原话」的规矩是反引号包住，而粘连形自己就常被引用在台账与工具页里
 * （本轮 CHANGELOG 与本文件都在引用它）—— 不打码的话，一条描述这个 bug 的文档会把自己的守卫点红。
 * ⛔ 因此 `at` 是剥码后的口径，只用来指位置，不当原文偏移用。
 */
function glueHits(line) {
  var masked = String(line).replace(/`[^`]*`/g, ' \u00b7 ');
  var hits = [];
  var re = /([。：；！？][”’』）」]?)([ \t]*)(-+ )([^ \t-])/g;
  var m;
  while ((m = re.exec(masked))) hits.push({ at: m.index + m[1].length + m[2].length });
  return hits;
}

/**
 * 扫一份 markdown 文本，返回「列数和表头不一致」「表被一行截断」「表被空行切成无表头碎片」
 * 「bullet 粘在上一句句末后面」「围栏到文末没闭合」的行说明（带**这份文本里的**行号）。
 * @param {string} text
 */
function scanText(text) {
  var lines = String(text).split(/\r?\n/);
  var out = [];
  var fence = null;
  var fenceLine = 0;
  var i = 0;
  while (i < lines.length) {
    var fm = /^\s*(`{3,}|~{3,})/.exec(lines[i]);
    if (fm) {
      var mark = fm[1].charAt(0);
      if (!fence) { fence = mark; fenceLine = i + 1; }
      else if (fence === mark) fence = null;
      i++;
      continue;
    }
    if (fence) { i++; continue; }
    if (!/^\s*\|/.test(lines[i])) {
      // 粘连 bullet 那一族（批次 524 / 队列 #335）：走到这里说明这一行**不是**表格行、也不在围栏里（上面两道已过滤），
      // 那它就是正文 —— 正文里任何「句末标点 + `- `」都是把一枚列表项塞进了前一句的段落里。
      glueHits(lines[i]).forEach(function (g) {
        out.push({
          line: i + 1,
          cells: 0,
          headCells: 0,
          headLine: 0,
          kind: 'glued',
          tail: '句末后第 ' + g.at + ' 字（剥行内代码后的口径）',
          text: String(lines[i]).trim().slice(Math.max(0, g.at - 22), g.at + 46)
        });
      });
      i++;
      continue;
    }

    var start = i;
    var rows = [];
    while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(lines[i]); i++; }
    if (rows.length < 2 || !isSeparator(rows[1])) continue;
    var head = rowCells(rows[0]);
    rows.forEach(function (r, k) {
      var n = rowCells(r);
      if (n === head) return;
      var tail = trailingOutsideLastPipe(r);
      out.push({
        line: start + k + 1,
        cells: n,
        headCells: head,
        headLine: start + 1,
        kind: tail ? 'tail' : 'cells',
        tail: tail.slice(0, 40),
        text: r.trim().slice(0, 70)
      });
    });

    // 「表被截断」那一族：表在下面**又继续**了，中间夹着一行没写行首竖线的表格行。
    // GFM 一见不以竖线开头的行就收表 —— 后面那些行在网页上**不是表**，
    // 2026-11-14 实测 HANDOVER.md §9 因此掉了 37 行（批次 34 那节）。
    // 判据做窄：夹着的那一行本身要**正好是表头的格数**（少了行首竖线的表格行就是这个形状），
    // 而且表要在它后面**真的接着**至少一行同格数的行 —— 两条都成立才报，防误报。
    // ⚠️ 两条闸**各有一格对照钉着**：缺格数那一闸由「表后一句散文提到竖线」钉（格数不等就不报），
    // 缺"后面真的接着写"那一闸由「孤行格数对得上但表没接着写」钉 ——
    // 少任何一格，摘掉对应那道闸都测不出来（批次 110 写反向验证时就是这么发现后一格的）。
    var gap = i;
    var resumed = 0;
    if (gap < lines.length && String(lines[gap]).trim() !== '' && !/^\s*\|/.test(lines[gap]) &&
        rowCells(lines[gap]) === head && lines[gap].indexOf('|') >= 0) {
      var k2 = gap + 1;
      while (k2 < lines.length && /^\s*\|/.test(lines[k2]) && rowCells(lines[k2]) === head) {
        resumed++;
        k2++;
      }
    }
    if (resumed >= 1) {
      out.push({
        line: gap + 1,
        cells: rowCells(lines[gap]),
        headCells: head,
        headLine: start + 1,
        kind: 'broken',
        tail: '后面 ' + resumed + ' 行也不再是表',
        text: String(lines[gap]).trim().slice(0, 70)
      });
    }

    // 「表被空行切成无表头碎片」那一族（批次 525 / 队列 #336）：GFM 一见空行就收表，后面那些
    // **照抄上面表头格数**的竖线行没有自己的表头，在页面上渲染成一段裸文本 —— 与 `broken` 同一类伤害，
    // 区别只在断它的东西：那一族是「缺行首竖线」，这一族是「多一枚空行」，而旧口径的表块条件
    // （要连续两枚以上、且第二行得分隔行）对这种碎片**恒不可见**，`.workbuddy/partners/board.md`
    // 的「条目归属」表因此被盘上两枚空行切成 194／6／2 三段而后两段一直在裸着渲染。
    // 判据做窄，三条同时成立才算：① 空行 **1~2 枚**（再多就是另起一节，不是被切）；
    // ② 那一行本身不是分隔行、**下一行也不是分隔行**（否则那是另一张带表头的合法新表）；
    // ③ 它的格数与上面那张表的表头**逐字相等** —— 认不出来就交不报，⛔ 拿形状猜。
    // ⚠️ 同一张表后面还有第二枚碎片（板现场就是三段）由这个 `for(;;)` 链式接着判、**每枚各报一行**：
    //    只报第一枚的话，"修掉第一枚空行"会让剩下那枚重新隐身。
    for (var j = i; ;) {
      var s = j, blanks = 0;
      while (s < lines.length && String(lines[s]).trim() === '') { s++; blanks++; }
      if (blanks < 1 || blanks > 2) break;
      if (s >= lines.length || !/^\s*\|/.test(lines[s]) || isSeparator(lines[s]) || rowCells(lines[s]) !== head) break;
      if (isSeparator(lines[s + 1])) break;
      var k3 = s;
      while (k3 < lines.length && /^\s*\|/.test(lines[k3])) k3++;
      out.push({
        line: s + 1,
        cells: rowCells(lines[s]),
        headCells: head,
        headLine: start + 1,
        kind: 'split',
        fragRows: k3 - s,
        blanks: blanks,
        tail: '空 ' + blanks + ' 行后还有 ' + (k3 - s) + ' 行接着写表',
        text: String(lines[s]).trim().slice(0, 70)
      });
      j = k3;
    }
  }
  if (fence) {
    // 「被吞掉的行数」按**有内容的行**数，不按 `lines.length - 行号` ——
    // 末尾那个换行会让 split 多出一个空元素，直接相减会凭空 +1（批次 296 第一版对 `tools/README.md`
    // 那一发读回 55，而孤围栏到文末实际跨 54 行、其中 42 行有内容）。
    var swallowed = 0;
    for (var z = fenceLine; z < lines.length; z++) {
      if (String(lines[z]).trim() !== '') swallowed++;
    }
    out.push({
      line: fenceLine,
      cells: 0,
      headCells: 0,
      headLine: fenceLine,
      kind: 'fence',
      tail: '到文末还有 ' + swallowed + ' 行被吞进这一块代码',
      text: String(lines[fenceLine - 1]).trim().slice(0, 70)
    });
  }
  return out;
}

/**
 * 逐格对照：要报与不报各几格由下面的 `cellCensus()` 现场读回，**不在注释与文档里手抄**
 * （手抄的格数正是批次 142 那一族）。任一格不符就整项作废。
 * `want` 是**期望的问题条数**，不是实际值 —— 改动扫描逻辑时这里会先响。
 *
 * 后六格是 2026-11-18 补的两族盲区（批次 105 台账 §9 那条待办）：
 * ① **句子写在收尾竖线外面** —— 旧口径数竖线根数，而那种行的根数**与规整行相等**，
 *    于是 `HANDOVER.md` 里 15 行溢出成第 4 列而第 25 项恒绿；
 * ② **缺行首竖线把表截断** —— 表在那一行之后整体不再是表（GFM 一见非竖线行就收表）。
 * 另有三格阴性对照**各钉一道"防误报"的闸**，一格都不许多占：
 * 「没写行尾竖线但格数正好」钉**行尾竖线可以合法省略**（摘掉 `parts.pop()` 就红它），
 * 「表后一句散文提到竖线」钉**孤行那一闸要求格数与表头相等**（散文只有 2 格），
 * 「孤行格数对得上但表没接着写」钉**另一闸要求表在后面真的接着写**（形状与真断表一模一样，
 * 只差后面没有下一行表格行）。⚠️ 最后一格是本轮写反向验证时想「摘掉那一闸该由哪一格红」
 * 才发现**没有任何一格红** —— 前两格看着像覆盖了它，实际两条闸都过不了的是格数那一闸。
 *
 * 末两格（批次 296 / 队列 #105）钉**围栏配对**那一族，也是各钉一半：
 * 「围栏开了到文末没关」要报 —— 摘掉文末那条 `if (fence)` 就红它；
 * 「围栏成对且末行就是闭合」不报 —— 摘掉 `else if (fence === mark) fence = null`（闭合那一支）就红它。
 * ⚠️ 后一格刻意把闭合符放在**最后一行**且**不带行尾换行**：`split` 出来的末元素是空串以外的那一行，
 * 一旦闭合判定写成"只看倒数第二行"之类，这一格就是证人。
 */
var SELF_TEST = [
  { name: '干净三列表 → 不报', want: 0,
    text: '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n' },
  { name: '格里有未转义竖线 → 要报', want: 1,
    text: '| a | b | c |\n| --- | --- | --- |\n| 1 | `x || y` | 3 |\n' },
  { name: '同一处写成转义 → 不报', want: 0,
    text: '| a | b | c |\n| --- | --- | --- |\n| 1 | `x \\|\\| y` | 3 |\n' },
  { name: '围栏代码块里的表样行 → 不报', want: 0,
    text: '```md\n| a | b |\n| --- | --- |\n| 1 | 2 | 3 |\n```\n' },
  { name: '正文以竖线开头但没有分隔行 → 不报', want: 0,
    text: '| 这不是表格\n| 这一行也不是\n' },
  { name: '两列表被写成三列 → 要报', want: 1,
    text: '| a | b |\n| --- | --- |\n| 1 | 2 | 3 |\n' },
  { name: '行尾竖线外续了句子 → 要报', want: 1,
    text: '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 | 追加的一句\n' },
  { name: '行尾只贴一对 HTML 注释也算外溢 → 要报', want: 1,
    text: '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 | <!-- x --><!-- y -->\n' },
  { name: '没写行尾竖线但格数正好 → 不报', want: 0,
    text: '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3\n' },
  { name: '缺行首竖线把表截断 → 要报', want: 1,
    text: '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n2 | 3 | 4 |\n| 5 | 6 | 7 |\n' },
  { name: '表后一句散文提到竖线 → 不报', want: 0,
    text: '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n这一行讲竖线 | 只是散文\n' },
  { name: '孤行格数对得上但表没接着写 → 不报', want: 0,
    text: '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n2 | 3 | 4 |\n这一句是正文，表到这儿就结束了\n' },
  // 围栏配对那一族（批次 296 / 队列 #105）：复用上面**跳表格用的同一台**围栏状态机，
  // 所以「什么算开、什么算闭」的口径与表格那一族逐字相同 —— 不另写第二把尺。
  { name: '围栏开了到文末没关 → 要报', want: 1,
    text: '| a | b |\n| --- | --- |\n| 1 | 2 |\n```bash\nnode tools/x.js\n' },
  { name: '围栏成对且末行就是闭合 → 不报', want: 0,
    text: '```bash\nnode tools/x.js\n```' },
  // 粘连 bullet 那一族（批次 524 / 队列 #335）：**四格阴性各钉一道闸，少一格那道闸就没人管** ——
  // 摘掉「行内代码先打码」红「那一形只出现在行内代码里」；摘掉「表格行不参与」红「那一形在表格行里」；
  // 摘掉围栏跳过红「那一形在围栏代码块里」（复用上面**同一台**状态机）；把判据放宽成「任何 `- ` 都得在行首」
  // 红「同一枚 bullet 写在行首」；把「逐处报」写成「每行只报一条」红「同一行粘连两处」。
  { name: 'bullet 粘在上一行句末后面 → 要报', want: 1,
    text: '- **甲**：一句。\n这行是正文，收尾一句。- **乙**：另一句。\n' },
  { name: '同一枚 bullet 写在行首 → 不报', want: 0,
    text: '- **甲**：一句。\n- **乙**：另一句。\n' },
  { name: '那一形只出现在行内代码里 → 不报', want: 0,
    text: '台账里写成 `。- **乙**` 那种形就是坏了。\n' },
  { name: '那一形在围栏代码块里 → 不报', want: 0,
    text: '```\n说明一句。- **乙**：反例演示\n```\n' },
  { name: '那一形在表格行里 → 不报', want: 0,
    text: '| a | b |\n| --- | --- |\n| 甲。- **乙** | 2 |\n' },
  { name: '同一行粘连两处 → 要报两条', want: 2,
    text: '一句。- **甲**：正文；二句：- **乙**：正文。\n' },
  // 「表被空行切成无表头碎片」那一族（批次 525 / 队列 #336）：**三格阴性各钉一道闸，少一格那道闸就没人管** ——
  // 摘掉「下一行是分隔行就算另一张合法新表」红「空行后另起一张带表头的表」；摘掉「格数须与表头相等」
  // 红「碎片格数与表头不等」；把碎片判据接在围栏状态机外面红「碎片那一形在围栏代码块里」；
  // 阳性那一格还另钉一条「必须真的接着写竖线行」（空行后面什么都没有就是表的正常结尾）。
  { name: '表被空行切成无表头碎片 → 要报', want: 1,
    text: '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n| 3 | 4 |\n' },
  { name: '空行后另起一张带表头的表 → 不报', want: 0,
    text: '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n| c | d |\n| --- | --- |\n| 3 | 4 |\n' },
  { name: '碎片格数与表头不等 → 不报', want: 0,
    text: '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n| 3 | 4 | 5 |\n' },
  { name: '碎片那一形在围栏代码块里 → 不报', want: 0,
    text: '```md\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n| 3 | 4 |\n```\n' }
];

/** 跑逐格对照，返回不合格的那些（空数组 = 自证通过）。 */
function selfCheck() {
  return SELF_TEST.filter(function (t) {
    return scanText(t.text).length !== t.want;
  }).map(function (t) {
    return t.name + '（实际 ' + scanText(t.text).length + ' 条，期望 ' + t.want + ' 条）';
  });
}

/**
 * 对照格的**现场清点**：共几格、几格要报、几格不报。
 * 文档里那句「自带 N 格对照（M 格要报、K 格不报）」由 `check.js` 第 25 项对着这一份比 ——
 * 格数只由本函数交出，谁加格子都不用再手抄数字（口径同第 27 项「枚数由审计现场数出来」）。
 */
function cellCensus() {
  var red = SELF_TEST.filter(function (t) { return t.want > 0; }).length;
  return { total: SELF_TEST.length, red: red, green: SELF_TEST.length - red };
}

/** 仓库里要扫的那批 .md（排除 `legacy/` 与 `node_modules/`）。git 不可用时回退到目录走查。 */
function markdownFiles() {
  var r = cp.spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'buffer' });
  if (r.status === 0) {
    return r.stdout.toString('utf8').split('\0').filter(Boolean).filter(function (f) {
      return /\.md$/i.test(f) && f.indexOf('legacy/') !== 0 && f.indexOf('node_modules/') !== 0;
    });
  }
  var out = [];
  (function walk(dir) {
    fs.readdirSync(dir).forEach(function (name) {
      // legacy/ 是这里的**额外**排除（死代码目录，md 不参与表格审计）；
      // scratch 与生成物走共享清单（第 40 项看住它）。
      if (name === 'legacy' || require('./scratch-dirs.js').isScratch(name)) return;
      var full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (/\.md$/i.test(name)) out.push(path.relative(ROOT, full).replace(/\\/g, '/'));
    });
  })(ROOT);
  return out;
}

/**
 * 交接面（批次 525 / 队列 #336）：`.workbuddy/partners/` 下的板 + `brief-*.md`。
 * 这一面**不在 git 跟踪清单里**（`.workbuddy/` 被 gitignore），所以 `markdownFiles()` 恒扫不到它 ——
 * 而它是三个会话唯一认的交接物，板上那两处结构伤害正是躲在"公开面才有尺"这个射程差里。
 * ⚠️ 只按目录读盘、⛔ 不许回退去 `git ls-files`：读不到目录要单独交 `exists=false`，
 * 把"这一面压根没量过"与"量过且干净"分成两格（§2 #12）。
 * @param {string} [rootOverride] 只给反向验证用的夹具根目录（真源默认仍是仓库根，⛔ 拿它绕开真实射程）
 */
function handoverFiles(rootOverride) {
  var dir = path.join(rootOverride || ROOT, '.workbuddy', 'partners');
  var st = { dir: '.workbuddy/partners', exists: false, files: [], total: 0, read: 0, unreadable: [] };
  var names;
  try {
    names = fs.readdirSync(dir);
    st.exists = true;
  } catch (e) {
    return st;
  }
  st.files = names.filter(function (n) { return n === 'board.md' || /^brief-.*\.md$/.test(n); }).sort();
  st.total = st.files.length;
  st.files.forEach(function (f) {
    try {
      var text = fs.readFileSync(path.join(dir, f), 'utf8');
      st.read++;
      st.content = st.content || {};
      st.content[f] = text;
    } catch (e2) {
      st.unreadable.push(f);
    }
  });
  return st;
}

/**
 * 交接面那一维**只有一处口径**（`check.js` 第 25 项与命令行都调这一枚，⛔ 各写一份副本）：
 * 四格分开 —— 目录不在盘上 / 在盘上却一份都没认出 / 有份读不到 / 逐份读过。
 * 前三格都不许被读成"干净"（夹具现场第一版把第二格印成「0 份逐份读过」—— 那正是"没量过"装作"量过且干净"）。
 */
function handoverLine(hv) {
  if (!hv) return '交接面：没读到 handover 读数（⛔ 当成没有这一维）';
  if (!hv.exists) return '交接面：' + hv.dir + ' 不在盘上（这一维**没量过**，⛔ 读不到 ≠ 干净）';
  if (!hv.total) return '交接面：' + hv.dir + ' 在盘上，却一份都没认出（板 + brief-*.md 全为 0）—— 0 份 ≠ 干净';
  if (hv.unreadable.length) {
    return '交接面：共 ' + hv.total + ' 份，读不到 ' + hv.unreadable.length + ' 份 [' +
      hv.unreadable.join('、') + ']';
  }
  return '交接面：' + hv.read + ' 份逐份读过';
}

/** 全量扫描。返回 {files, problems:[{file,line,cells,headCells,headLine,text}], selfFails, handover}
 *  @param {object} [opts] 只给反向验证用：`{root}` 把交接面那一维指到夹具目录（公开面仍走仓库根） */
function scanAll(opts) {
  var selfFails = selfCheck();
  var files = markdownFiles();
  var problems = [];
  var scanned = 0;
  files.forEach(function (f) {
    var text;
    try { text = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (e) { return; }
    scanned++;
    scanText(text).forEach(function (p) {
      p.file = f;
      problems.push(p);
    });
  });
  var handover = handoverFiles(opts && opts.root);
  handover.files.forEach(function (f) {
    var text = handover.content && handover.content[f];
    if (typeof text !== 'string') return;
    scanText(text).forEach(function (p) {
      p.file = handover.dir + '/' + f;
      problems.push(p);
    });
  });
  return { files: scanned, total: files.length, problems: problems, selfFails: selfFails, handover: handover };
}

function summarize(r) {
  return r.problems.map(function (p) {
    if (p.kind === 'fence') {
      return p.file + ':' + p.line + ' —— 这一行开的围栏（' + p.text + '）**到文末都没有闭合**（' +
        p.tail + '）：GitHub 把后面整篇渲染成一坨代码，标题、表格、列表全都不再是 markup。';
    }
    if (p.kind === 'glued') {
      return p.file + ':' + p.line + ' —— 这一行把一枚 bullet **粘在上一句的句末后面**（' + p.tail +
        '）：GitHub 只渲染出前一条列表项，那个 `-` 是字面字符，后半条在页面上**不存在**（在句末断开、让它回到行首）：' + p.text;
    }

    if (p.kind === 'broken') {
      return p.file + ':' + p.line + ' —— 这一行**缺行首竖线**，表在这里断开（' + p.tail +
        '），表头在第 ' + p.headLine + ' 行：' + p.text;
    }
    if (p.kind === 'split') {
      return p.file + ':' + p.line + ' —— 上面那张表在这里被 **空 ' + p.blanks + ' 行** 切断，从这里起的 ' +
        p.fragRows + ' 行没有自己的表头（表头在第 ' + p.headLine +
        ' 行）：GitHub 把它们渲染成一段裸文本而不是表格行（删掉那枚空行让它们接回原表，或补一份表头＋分隔行）：' + p.text;
    }
    if (p.kind === 'tail') {
      return p.file + ':' + p.line + ' —— ' + p.cells + ' 格，表头（' + p.headLine + ' 行）是 ' +
        p.headCells + ' 格：**收尾竖线外面还有文字**（`' + p.tail + '`），GitHub 把它渲染成多出来的一列：' + p.text;
    }
    return p.file + ':' + p.line + ' —— ' + p.cells + ' 格，表头（' + p.headLine + ' 行）是 ' +
      p.headCells + ' 格：' + p.text;
  });
}

module.exports = {
  ROOT: ROOT,
  SELF_TEST: SELF_TEST,
  rowCells: rowCells,
  trailingOutsideLastPipe: trailingOutsideLastPipe,
  scanText: scanText,
  selfCheck: selfCheck,
  cellCensus: cellCensus,
  markdownFiles: markdownFiles,
  handoverFiles: handoverFiles,
  handoverLine: handoverLine,
  scanAll: scanAll,
  summarize: summarize
};

if (require.main === module) {
  var asJson = process.argv.indexOf('--json') >= 0;
  var res = scanAll();
  var cen = cellCensus();
  console.log('文档表格审计 —— 扫了 ' + res.files + ' 份 git 跟踪 .md（清单共 ' + res.total + ' 份）+ ' +
    handoverLine(res.handover));
  if (res.selfFails.length) {
    console.log('');
    console.log('❌ ' + cen.total + ' 格对照没过，上面与下面的计数都不可信：');
    res.selfFails.forEach(function (x) { console.log('   ' + x); });
    process.exit(2);
  }
  console.log('  ✅ ' + cen.total + ' 格对照全过（' + cen.red + ' 格要报、' + cen.green + ' 格不报：' +
    '未转义竖线、行尾外溢、断表、表被空行切成无表头碎片、围栏没闭合、bullet 粘在上一句句末后面要报；转义、围栏代码块内的表样行、无分隔行的正文、' +
    '合法省略行尾竖线、散文里的竖线、格数对得上但表没接着写、围栏成对、空行后另起一张带表头的表、碎片格数与表头不等都不报；' +
    '粘连形写在行内代码／围栏／表格行里、' +
    '以及 bullet 本来就在行首，也都不报）');
  if (asJson) {
    console.log(JSON.stringify({ files: res.files, problems: summarize(res) }, null, 2));
  } else if (res.problems.length) {
    console.log('');
    console.log('⚠️ ' + res.problems.length + ' 处的表格列数、表块连续性、围栏配对或 bullet 行首不对（GitHub 会把整行渲染成溢出的多列、' +
      '把被切断的碎片渲染成裸文本、或把孤围栏后面到文末整篇渲染成代码）：');
    summarize(res).forEach(function (x) { console.log('   ' + x); });
    console.log('');
    var kinds = {};
    res.problems.forEach(function (p) { kinds[p.kind] = 1; });
    if (kinds.cells || kinds.tail) {
      console.log('   改法：把那一格里的竖线写成 `\\|`；若是两条被并成了一条，补回换行。');
    }
    if (kinds.broken) { console.log('   改法：给那一行补回**行首竖线**（缺了它 GFM 当场收表，后面整段不再是表）。'); }
    if (kinds.split) { console.log('   改法：删掉表中间那枚空行让碎片接回原表，或给碎片自己补一份表头＋分隔行（没有表头的竖线行在页面上不是表）。'); }
    if (kinds.fence) { console.log('   改法：删掉那一行多余的围栏符，或在正文末尾补上闭合的那一发 ```。'); }
    if (kinds.glued) { console.log('   改法：在句末那个标点后面断开，让 `- **…` 独占一行、回到行首（粘着的写法在页面上不成列表项）。'); }
    process.exit(1);
  } else {
    console.log('  ✅ 全部表格每行的列数都与表头一致、没有一张表被空行切成无表头碎片、每一块围栏都在文末之前关上了，且没有一枚 bullet 粘在上一句的句末后面');
  }
  process.exit(0);
}
