#!/usr/bin/env node
/* recheck-ledger-pointers.js —— 钉「台账最新段里落下的 `文件:行号`，落笔之后还指得住吗」。
 *
 * 为什么要这一条（2026-12-16，批次 410 / 队列 #213，作者裁「A 只管落笔之后」）：
 *   现行那把指针尺 `tools/audit-live-pointers.js` 只判「最新段里写死的号在**该段自己的范围内**对不对」，
 *   被指的历史行不在它的射程里。于是历轮台账里钉在**别的文件**上的号，被后续插段顶偏之后没人复量 ——
 *   批次 408／409 连着两轮都踩在同一处：409 往台账插了 +14／+11 行，把 408 钉的 4 枚号（共 **7 处**引用）
 *   全部顶偏，而 `--exits`、`check.js`、`npm test` **三道全绿、一声不出**（手工自救 `.workbuddy/t409-driftfix-1fd1c8df.py`）。
 *   本轮量到的存量（只读探针 `.workbuddy/t410-probe3-1fd1c8df.txt`）：历轮段 514 枚指针里强漂 **59** 枚
 *   （48 枚能算出新号 + 11 枚越界），越界那 11 枚**全部指 `AGENTS.md`**（现读 179 行，历轮写的是 826／836／911／912）；
 *   其中只有 **5** 枚带「当时」形状 ⇒ 54 枚是无掩码的死号。一次性清算那 54 枚属改史，另排**条目 218**；
 *   这把尺只管**新写的这一族** —— 口径同批次 390「扩面等于逼历史段改史的那条路不走」。
 *
 * 判据口径（五格各占一名，§2 #12）：
 *   ① `out-of-range`：号越界（含 0 与负）⇒ **红**，同时打印目标文件现读行数。
 *   ② `target-absent`：目标文件按原名与裸名都读不到 ⇒ **红**（写死一份不存在的档当证据）。
 *   ③ `drift`：同行抽得出合格证人、证人不在那一行、但整份文件里有 ⇒ **红**，给候选新号（唯一候选直接点名）。
 *   ④ `witness-absent`：合格证人整份文件都找不到 ⇒ **红**（那句「逐字取自」在盘上没出处）。
 *   ⑤ `hit`／`no-witness`／`no-assertion`／`self-ref`／`self-cross`／`history-mask`／`range-shape`／`bare-number`／`no-object`：登记不红 ——
 *      后几格是**尺的射程边界**，不是放行：句子读不出「在对今天的盘负责」（顺带提一句、报错现场、改前改后）
 *      或带「当时／当场／被顶偏」形状的不判（历轮段那句「node 报 SyntaxError at 某文件 166 行」说的是坏掉那一刻的行）；
 *      证人形状不合格就不硬造判据，号指向指针自己那一行（`CHANGELOG.md:36` 写在 36 行）判据必自中、只登记，
 *      区间写法（`file:1234-1236`）形状只登记、但两号都要落得出去（第二号越界或倒挂落 ①，批次 417／队列 #220），
 *      裸号串（`281／388／788`，不带档名）压根认不出指哪本（本轮自己踩到的那一发）。
 *   ⑥ `self-cross` 是**两面不同名册**的一格（批次 416／队列 #219）：号指回本档另一行时，证人只能从作者此刻写的
 *      台账散文里抽，而台账每轮在页首插一节 ⇒ 这一族落笔当天或许还对得上、下一轮整体顶偏一次。所以它**只在最新段判红**
 *      （挡的是"正在写的这一句"，代价为零：本轮量到 live 面 0 枚、历轮面 15 枚），历轮面只登记不判 ——
 *      那块面天生在动，判它就是逼每一轮回头改史（作者 2026-12-16 已裁「A 只管落笔之后」）。
 *
 * 证人合格形状（写死在这里，可复现）：指针**之后** 90 字内第一枚 `「…」`／反引号串；没有就取**之前** 60 字内最后一枚。
 *   须同处一行、去空白 ≥6 字、不含 `文件:行号` 形状、不含路径分隔符、不以标点开头；
 *   反引号那一支还要额外满足「含中文」或「含 ≥10 字代码形 token」——纯命令句不当证人（`grep -n ...` 那种）。
 *   **两维取的候选不一样**（批次 417／队列 #220）：`hit` 吃**本行全部**够格候选 —— 同一行常常既引了别处的文案、又写了
 *   目标行该长什么样，只认最近那枚就会拿台账自己的散文当原文、把真话判成没出处；`drift`／`witness-absent` 仍只吃
 *   **最近那枚** —— 让远端候选去全文乱撞会凭空造出 drift 与红（历轮 1335 行那一发实测：最近处抽不出证人时，
 *   放宽到候选就把该登记的 `no-witness` 变成了会红的 `witness-absent`）。
 *
 * 不核什么：
 *   - 历轮段那 514 枚（射程外，见上）；三页指令页里**指向代码或别的档**的号仍由 `tools/audit-live-pointers.js` 判 ——
 *     批次 411 只把指令页**指向台账那两页**的硬号接进来（台账每轮在头部生长，那才是会漂的一族），两把尺射程不重叠。
 *   - 出口句的字面（命令跑不跑得住、目标档跟没跟踪）—— 同一把尺的射程，不在这里重抄。
 *   - 裸号串指哪本 —— 机器认不出，只能靠「钉号带档名」这条工序（本轮裁「登记进台账，不动门面」）。
 *   - 散文形「跑出 0」的句子本身 —— 批次 411 量过：闸外 not-a-command ∩ 贴 0 有 2984 枚，但其中 2750 枚（92%）
 *     只是**挨着一枚孤立的 0**、句子压根没声称量过；真写成量数断言的只有 234 枚／75 行，且**台账最新段那一维 0 枚**。
 *     所以既不解析散文形状（解析面撑不起判据），也不在最新段立空尺（§5 判据自指＝永远绿的空尺）。
 *
 * 用法：
 *   node tools/recheck-ledger-pointers.js              # 核台账两面最新段＋门面三页指向台账的号，有红退出 1，面读不出退出 2
 *   node tools/recheck-ledger-pointers.js --json       # 同上，机器可读
 *   node tools/recheck-ledger-pointers.js --selftest   # 纯内存逐格对照，不过退出 3
 *   node tools/recheck-ledger-pointers.js --faces      # 只打印各面读到的段区间与行数（只读，用于取证人）
 *   node tools/recheck-ledger-pointers.js --history    # 历轮段假红面普查（只读诊断，恒退出 0；台账里的「会红 N 条」从这里取）
 */
'use strict';

var fs = require('fs');
var path = require('path');

// 掩码只许有一份（口径同 `audit-switch-budget.js` 那族五把尺）：整页档那一面要靠它把围栏示例摘干净
var maskInvisible = require('./audit-switch-budget.js').maskInvisible;

var ROOT = path.resolve(__dirname, '..');

// 两面台账：最新在上，所以「最新段」＝第一个节头到第二个节头之前
var LEDGER_FACES = [
  { file: 'CHANGELOG.md', head: /^### 批次 /, label: 'CHANGELOG 批次节' },
  { file: 'HANDOVER.md', head: /^### 1\.\d+ /, label: 'HANDOVER §1.NN 节' }
];
/** 第三族（2026-12-16，批次 411 / 队列 #214 接进来）：**三页指令页里指向台账那两页的硬号**。
 *  现场读数：那三页一共只有 6 枚 `文件:行号`，其中 4 枚钉在台账上；`audit-live-pointers.js` 对**文档**族
 *  只判越界（它自测 ⑤ 把「文档指针不判写死」钉成了当年的量测结论，不许翻），而台账每轮在头部生长
 *  ⇒ 这些号必然漂，漂了没人复量。本轮当场量到 `tools/README.md:1901` 那枚 `CHANGELOG.md:267`
 *  已指在一枚**空行**上（证人现读在 `CHANGELOG.md:46,297`）—— 它在范围内，所以旧那把尺一个字都不说。
 *  口径：只吃**目标是台账两页**的号；指代码／指别的档仍归第 43 项，两把尺射程不重叠（§2 #26 由现场读数选格子）。 */
var LIVE_RULER = require('./audit-live-pointers.js');
var FACES = LEDGER_FACES.concat(LIVE_RULER.PAGES.map(function (pg) {
  return { file: pg, whole: true, onlyTargets: LEDGER_FACES.map(function (f) { return f.file; }), label: pg + '（门面→台账）' };
}));

// 指针形状：`档名.后缀:行号`，后缀名册与 audit-live-pointers 的扫描面同族（只认文本档）
var PTR = /([A-Za-z0-9_./-]+\.(?:md|js|html|json|css|txt|mjs|cjs|svg)):(\d{1,5})(?:-(\d{1,5}))?/g;
// 证人形状：CJK 角引号或反引号（两支各自闭合，别让「 混进捕获里）
var WIT = /「([^」]{4,80})」|`([^`]{4,80})`/g;
// 「当时」形状：句子自己把指针限定在过去的现场（不判今天的盘）
var THEN_WORDS = ['当时', '那时', '当场', '落笔', '当初', '当日', '那天', '已改成', '被顶偏', '旧那句', '当年', '历史上'];
// 断言形状：这句在主张「今天的盘上那一行就是这么写的」。认不出断言的（顺带提一句、报错现场、
// 描述别的对象）⇒ 落 `no-assertion` 登记不红 —— 尺不许把「提到过一枚号」读成「它对今天的盘负责」。
var ASSERT_WORDS = ['那一行', '那行', '行里', '写的是', '写着', '逐字', '原文', '正是', '就是', '现读', '读回', '证人', '内容', '落在', '同行'];
// 裸名解析的已知根（台账常写 `check.js:3103` 这种简形）
var ROOTS = ['tools/', 'src/page/', 'src/', 'docs/', 'notes/', 'popup/', 'libs/', '.workbuddy/', '.workbuddy/partners/', ''];

// 红名单：两面共同那 4 格 + 只咬最新段的一格（`self-cross` 的不对称见文件头 ⑥，批次 416／队列 #219）。
// `self-ref`＝号指的就是指针自己这一行（证人必落本行，判它毫无意义）；`bare-number`＝同行没有档名、
// 只有「281／388／788」这种号串——机器认不出它指哪本，故不进指针计数，单独登记（射程边界要诚实）。
var BUCKETS = ['hit', 'out-of-range', 'target-absent', 'drift', 'witness-absent',
  'no-witness', 'no-assertion', 'self-ref', 'self-cross', 'history-mask', 'range-shape', 'bare-number', 'no-object',
  'dead-landing', 'faces-unreadable'];
var SHARED_RED = ['out-of-range', 'target-absent', 'drift', 'witness-absent'];
// `dead-landing` 只挂 live 面（历轮台账那块面天生在动，判它就是逼每轮回头改史，口径同 ⑥ 的 self-cross）
var LIVE_RED = SHARED_RED.concat(['self-cross', 'dead-landing']);
function isLiveRed(b) { return LIVE_RED.indexOf(b) >= 0; }
function isHistoryRed(b) { return SHARED_RED.indexOf(b) >= 0; }

/** 读文件并按它自己的行尾切开（台账是 CRLF，工具是 LF，两种都要对得上磁盘行号） */
function readLines(rel) {
  var t = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  var cr = (t.match(/\r/g) || []).length, lf = (t.match(/\n/g) || []).length;
  return cr === lf ? t.split('\r\n') : t.split('\n');
}

/** 目标档解析：原名优先，退到裸名在已知根里找（唯一命中才算，多命中读不出） */
function resolveTarget(rel, read) {
  if (read(rel) !== null) return { rel: rel, lines: read(rel) };
  var base = rel.split('/').pop();
  var found = [];
  for (var i = 0; i < ROOTS.length; i++) {
    var p = ROOTS[i] + base;
    if (p !== rel && read(p) !== null && found.indexOf(p) < 0) found.push(p);
  }
  if (found.length === 1) return { rel: found[0], lines: read(found[0]) };
  return { rel: rel, lines: null, candidates: found.length };
}

function norm(s) {
  return String(s == null ? '' : s).replace(/\*\*/g, '').replace(/\\/g, '').trim()
    .replace(/^[。；，,：:、！!？?\s「」【】（）()]+/, '').replace(/[。；，,：:、！!？?\s「」【】（）()]+$/, '');
}

function cjkCount(s) { return (String(s).match(/[一-鿿　-〿＀-￯]/g) || []).length; }

/** 这一枚串够不够格当「目标行写了什么」的证人 */
function witnessOk(s, tick, loose) {
  var n = norm(s);
  if (n.replace(/\s/g, '').length < 6) return false;
  if (/[A-Za-z0-9_.-]+\.(?:md|js|html|json|css|txt|mjs|cjs|svg):\d/.test(n)) return false;  // 本身是另一枚指针
  // 命令形不当证人（批次 422／队列 #225）：头注一直写着「纯命令句不当证人」，但下面只看「含中文」——
  //   带中文 needle 的 `grep -n "串" 档.md` 恰好含中文就钻了进来。补把手那一手会被自己的把手判成没出处（红 2 条）。
  if (/^(?:[A-Za-z0-9_./-]+\/)?(?:e?g?|pg)rep(?:\s|$)/.test(n) ||
      /^(?:node|npm|npx|python|py|sed|awk|cat|git|curl|bash|powershell)(?:\s|$)/.test(n)) return false;
  if (n.indexOf('/') >= 0) return false;                                                   // 路径
  if (!/[一-鿿]/.test(n) && !/\d/.test(n) && n.length < 10) return false;
  if (tick && cjkCount(n) === 0) {
    // 反引号那一支：纯命令／纯标识符不当证人，要嘛带中文，要嘛是 ≥10 字的代码形
    var code = (n.match(/[A-Za-z_$][A-Za-z0-9_$.(){}\[\]<>=]{9,}/g) || []).length;
    if (!code && loose) code = cssPropCount(n);
    if (!code) return false;
  }
  return true;
}

/** 「CSS 属性形」那一格（批次 419／队列 #222）：连字符把标识符切成两段都短于 10 字的碎片，
 *  从前一律不够格当证人 —— 台账钉「全仓真源只有某一行」时反而报无出处（`overflow-wrap` 正是这一形）。
 *  ⛔ 只喂 hit 那一维（`pickWitnesses`）：漂与没出处仍走严的那一套。放宽一旦进红那一维，
 *  历轮台账里 `no-witness`／`witness-absent` 这些自家桶名就会被当成引文去撞目标行、当场造假红
 *  （批次 417 量到过三枚；体例现读 `tools/README.md` 那句「放宽只许落在判真话那一维」）。 */
function cssPropCount(s) {
  return (s.match(/[a-z][a-z0-9]*(?:-[a-z0-9]+)+/g) || [])
    .filter(function (t) { return t.length >= 10; }).length;
}

/** 指针所在那一行里，按「之后优先、其次之前」取第一枚合格证人 */
function pickWitness(line, endIdx, startIdx) {
  var after = line.slice(endIdx, endIdx + 90);
  var before = line.slice(Math.max(0, startIdx - 60), startIdx);
  var m, re;
  re = new RegExp(WIT.source, 'g');
  while ((m = re.exec(after))) {
    var isTick = m[0].charCodeAt(0) === 96;
    var cap = isTick ? m[2] : m[1];
    if (witnessOk(cap, isTick)) return { text: norm(cap), side: 'after', tick: isTick };
  }
  var last = null;
  re = new RegExp(WIT.source, 'g');
  while ((m = re.exec(before))) {
    var isTick2 = m[0].charCodeAt(0) === 96;
    var cap2 = isTick2 ? m[2] : m[1];
    if (witnessOk(cap2, isTick2)) last = { text: norm(cap2), side: 'before', tick: isTick2 };
  }
  return last;
}

/** 指针那一行里**全部**够格的证人候选（按出现顺序去重）。
 *  只取「离指针最近的那一枚」会把台账自己的散文当成目标行的原文（队列 #220）：同一行常常既引了别处的句子、
 *  又写了目标行该长什么样，判红之前得把这一行的候选都问过一遍。 */
function pickWitnesses(line) {
  var out = [], re = new RegExp(WIT.source, 'g'), m;
  while ((m = re.exec(line))) {
    var isTick = m[0].charCodeAt(0) === 96;
    var cap = isTick ? m[2] : m[1];
    if (!witnessOk(cap, isTick, true)) continue;
    var t = norm(cap);
    if (t && out.indexOf(t) < 0) out.push(t);
  }
  return out;
}

/** 掩码那一格的说明：哪一枚掩码词、落在这一枚指针之前还是之后、这一行够格的指针共几枚（批次 418／队列 #221）。
 *  量到的形状：历轮 140 枚掩码落在 25 行「一行多枚号」上 —— 行粒度掩码把它们一次全包，说明不印出来，
 *  「往掩码行追加一枚新号」这件事在盘上就读不出来（#221 的症状正是当天一声不出）。 */
function maskWhy(line, ptrAt, linePtrs) {
  var word = null, at = -1;
  for (var i = 0; i < THEN_WORDS.length; i++) {
    var p = line.indexOf(THEN_WORDS[i]);
    if (p >= 0 && (at < 0 || p < at)) { word = THEN_WORDS[i]; at = p; }
  }
  return '同行带掩码词「' + word + '」（落在这一枚指针' + (at < ptrAt ? '之前' : '之后') + '），句子不主张今天的盘；' +
    '这一行够格的指针共 ' + linePtrs + ' 枚' +
    (linePtrs > 1 ? ' —— 一行多枚号被同一枚掩码词全包（体例：往掩码行追加时新那句另起一行，别蹭同一行的豁免）' : '');
}

/** 号落下去那一行今天是什么：空行与节标题行都算「结构上指不到正文证人」（批次 422／队列 #225） */
function deadKind(line) {
  var s = String(line == null ? '' : line);
  if (!s.trim()) return '空行';
  if (/^\s*#{1,6}\s/.test(s)) return '节标题行';
  return '';
}
/** 同行有没有一枚出口句把手（`grep … "串" 档名`）：只认**形状**，命令跑不跑得动由第 43 项盯 —— 两把尺射程不重叠 */
function hasExitHandle(line) {
  var spans = String(line).match(/`([^`]{6,220})`/g) || [];
  for (var i = 0; i < spans.length; i++) {
    var r = LIVE_RULER.parseGrep(spans[i].slice(1, -1));
    if (r && r.cell === null && r.needle && (r.targets || []).length) return true;
  }
  return false;
}

/** 这一面真正要扫的行：整页那种面先把围栏与注释抹平（几何只许有一份，探针与判定共用） */
function faceLines(face, lines) {
  if (!lines || !face.whole) return lines;
  return maskInvisible(lines.join('\n'), false).split(/\r?\n/);
}

/** 单面复量：返回逐枚判定与分桶计数 */
function auditFace(face, lines, secStart, secEnd, read) {
  var rows = [], counts = {};
  BUCKETS.forEach(function (b) { counts[b] = 0; });
  // 整页那种面（门面三页）：围栏代码块与 HTML 注释里的号是**示例**不是承诺。掩码只许有一份 —— 薄委托第 30 项那份真源，
  // 它 `blankOut` 只吃非换行字符，所以行号与列位都保得住（报出来的绝对号仍对得上原文）。
  lines = faceLines(face, lines);
  var only = face.onlyTargets || null;
  // 门面那两页的 basename 都叫 `README.md`，红因里只印短名会指不到门 —— 整页那一族保留相对路径
  var ctx = face.whole ? face.file : face.file.split('/').pop();
  for (var ln = secStart + 1; ln <= secEnd && ln <= lines.length; ln++) {
    var line = lines[ln - 1];
    // 裸号串那一维：同行没有档名却有「NNN／NNN」形状的号串 ⇒ 登记（机器认不出指哪本）
    //   门面那一面不数这一维：整页满是「13 处／16 处」那种散文数字，并进来会把台账那一维的读数淹掉（§2 #22 两口径不并桶）
    var bare = only ? 0 : (line.match(/(?:^|[／,、\s（(])\d{2,5}(?:[／,、]\d{2,5}){1,}/g) || []).length;
    // 这一行够格的指针共几枚 —— 在正则循环**之前**数完，免得掩码那一格的说明里再进一次 PTR 把外层 lastIndex 打乱
    var linePtrs = 0;
    PTR.lastIndex = 0;
    var pm;
    while ((pm = PTR.exec(line))) if (!only || only.indexOf(pm[1]) >= 0) linePtrs++;
    PTR.lastIndex = 0;
    var m, ptrInLine = 0;
    while ((m = PTR.exec(line))) {
      var rel = m[1], num = parseInt(m[2], 10), isRange = !!m[3];
      if (only && only.indexOf(rel) < 0) continue;    // 目标不在这把尺的射程里：一枚都不登记，留给第 43 项
      ptrInLine++;
      var rt = resolveTarget(rel, read);
      var wit = pickWitness(line, m.index + m[0].length, m.index);
      var cands = pickWitnesses(line);
      var then = THEN_WORDS.some(function (w) { return line.indexOf(w) >= 0; });
      var asserts = ASSERT_WORDS.some(function (w) { return line.indexOf(w) >= 0; });
      var rec = { face: ctx, line: ln, target: rel, num: num, bucket: '', why: '', resolved: rt.rel };
      // 批次 422／队列 #225：号落在空行或节标题行 ⇒ 掩码与断言形状都不豁免（掩码只说「句子不主张今天的盘」，
      //   门还是那扇门）；同行有一枚出口句把手就放行，把那枚把手本身交第 43 项。
      var dk = (rt.lines && num >= 1 && num <= rt.lines.length) ? deadKind(rt.lines[num - 1]) : '';
      var handled = !!dk && hasExitHandle(line);
      if (dk && !handled) {
        rec.bucket = 'dead-landing';
        rec.why = '号今天落在目标第 ' + num + ' 行的' + dk + '，同行又没有出口句把手 ⇒ 这一枚门是死的'
          + (then ? '（同行虽有掩码词「' + THEN_WORDS.filter(function (w) { return line.indexOf(w) >= 0; })[0] +
            '」，掩码只豁免判红、豁免不了门已塌）' : '');
      } else if (then) {
        rec.bucket = 'history-mask';
        rec.why = maskWhy(line, m.index, linePtrs);
      } else if (!asserts) {
        rec.bucket = 'no-assertion';
        rec.why = '同行读不出「这句在对今天的盘负责」的形状，只登记不判';
      } else if (rt.lines === null) {
        rec.bucket = 'target-absent';
        rec.why = '原名与裸名在已知根里都读不到（裸名候选 ' + (rt.candidates || 0) + ' 枚）';
      } else if (!(num >= 1 && num <= rt.lines.length)) {
        rec.bucket = 'out-of-range';
        rec.why = '目标现读 ' + rt.lines.length + ' 行，号 ' + num + ' 指不出去';
      } else if (isRange && !(Number(m[3]) >= num && Number(m[3]) <= rt.lines.length)) {
        rec.bucket = 'out-of-range';
        rec.why = '区间第二号 ' + m[3] + ' 指不出去（目标现读 ' + rt.lines.length + ' 行，首号 ' + num +
          '）—— 这一族从前只吃首号，第二号从不核验（队列 #220）';
      } else if (rt.rel === face.file && num === ln) {
        rec.bucket = 'self-ref';
        rec.why = '号指的就是指针自己这一行，证人必落本行——这一判无意义，只登记不判';
      } else if (rt.rel === face.file) {
        rec.bucket = 'self-cross';
        rec.why = '号指回本档另一行（该档现读 ' + rt.lines.length + ' 行的第 ' + num + ' 行）；台账在页首生长，' +
          '插一节这一族就整体顶偏 ⇒ 只许写出口句（真跑 `grep -n`），两面红名册不同（文件头 ⑥）';
      } else if (!cands.length) {
        rec.bucket = 'no-witness';
        rec.why = '同行抽不出合格证人（只登记目标行现读，不硬造判据）';
      } else {
        var cur = (rt.lines[num - 1] || '').replace(/\*\*/g, '');
        var hitAt = -1;
        for (var ci = 0; ci < cands.length; ci++) if (cur.indexOf(cands[ci]) >= 0) { hitAt = ci; break; }
        if (hitAt >= 0) {
          rec.bucket = 'hit';
          rec.why = '证人落在目标行（本行 ' + cands.length + ' 枚候选里第 ' + (hitAt + 1) + ' 枚' +
            (wit && cands[hitAt] === wit.text ? '，正是离指针最近那枚' : '，最近那枚没落上') + '）';
        } else if (!wit) {
          // 离指针最近那枚抽不出（行里只有够远或够短的引用）⇒ 仍是"没证人"那一格，不许改判成没出处（批次 417 探针量到 1335 行那一发）
          rec.bucket = 'no-witness';
          rec.why = '本行 ' + cands.length + ' 枚候选没一枚落在被指那一行，最近处也抽不出够格的证人';
        } else {
          var where = [];
          for (var i = 0; i < rt.lines.length; i++) {
            // 指针自己那一行不算证据：同本台账互指时，抽到的常是作者此刻写的字（批次 410 探针 v2 踩过）
            if (rt.rel === face.file && (i + 1) === ln) continue;
            if (rt.lines[i].replace(/\*\*/g, '').indexOf(wit.text) >= 0) where.push(i + 1);
          }
          if (where.length) {
            rec.bucket = 'drift';
            rec.why = '证人现读在 ' + rt.rel + ':' + where.slice(0, 5).join(',') +
              '（' + where.length + ' 枚候选' + (where.length === 1 ? '，唯一' : '') + '，取最近那枚 ' +
              JSON.stringify(wit.text.slice(0, 20)) + '）';
          } else if (rt.rel === face.file && cands.some(function (c) { return line.replace(/\*\*/g, '').indexOf(c) >= 0; })) {
            // 走到这里只可能是"别的档"却恰好同名（同档那一族在上面就落 self-cross 了）—— 留这一手防有人调换分支次序
            rec.bucket = 'no-witness';
            rec.why = '证人只落在指针自己那一行（同本互指），判成没出处是假红';
          } else {
            rec.bucket = 'witness-absent';
            rec.why = '本行 ' + cands.length + ' 枚候选在 ' + rt.rel + ' 全文都找不到（最近那枚 ' +
              JSON.stringify(wit.text.slice(0, 24)) + '）';
          }
        }
      }
      if (dk && rec.bucket !== 'dead-landing') rec.why += '；号今天落在目标第 ' + num + ' 行的' + dk +
        '，靠同行那枚出口句把手指路（把手本身交第 43 项盯）';
      if (isRange && rec.bucket !== 'hit') rec.why += '｜区间写法 ' + num + '-' + m[3] + '，两号都核过';
      if (isRange) counts['range-shape']++;
      counts[rec.bucket]++;
      rows.push(rec);
    }
    if (bare && !ptrInLine) counts['bare-number'] += bare;
    PTR.lastIndex = 0;
  }
  return { face: ctx, label: face.label, whole: !!face.whole, rows: rows, counts: counts, sec: [secStart + 1, secEnd] };
}

function sectionRange(lines, head) {
  var st = [];
  for (var i = 0; i < lines.length; i++) if (head.test(lines[i])) st.push(i);
  if (!st.length) return null;
  return [st[0], st.length > 1 ? st[1] - 1 : lines.length - 1];
}

/** 真跑：读两面、定位最新段、逐枚复量 */
function auditReal() {
  var readCache = {};
  function read(rel) {
    if (Object.prototype.hasOwnProperty.call(readCache, rel)) return readCache[rel];
    var v = null;
    try { v = readLines(rel); } catch (e) { v = null; }
    readCache[rel] = v;
    return v;
  }
  var faces = [], unreadable = [];
  for (var i = 0; i < FACES.length; i++) {
    var f = FACES[i], lines = read(f.file);
    if (lines === null) { unreadable.push(f.file); continue; }
    // 整页那种面没有「最新段」可找：段界就是整页，节头读不读得到都不算失效
    if (f.whole) { faces.push(auditFace(f, lines, 0, lines.length, read)); continue; }
    var rng = sectionRange(lines, f.head);
    if (!rng) { unreadable.push(f.file + '（找不到节头）'); continue; }
    faces.push(auditFace(f, lines, rng[0], rng[1], read));
  }
  var counts = {};
  BUCKETS.forEach(function (b) { counts[b] = 0; });
  faces.forEach(function (fc) {
    BUCKETS.forEach(function (b) { counts[b] += fc.counts[b]; });
  });
  var reds = [];
  faces.forEach(function (fc) {
    fc.rows.forEach(function (r) {
      if (isLiveRed(r.bucket)) reds.push(r);
    });
  });
  if (unreadable.length) counts['faces-unreadable'] = unreadable.length;
  if (!counts['hit'] && !reds.length && !counts['no-witness'] && !counts['history-mask'] && !counts['self-cross'] &&
      !counts['out-of-range'] && !counts['target-absent'] && !counts['drift'] && !counts['witness-absent'] &&
      !counts['dead-landing'] && !counts['no-assertion']) {
    counts['no-object'] = 1;
  }
  return { faces: faces, counts: counts, reds: reds, unreadable: unreadable };
}

function selftest() {
  var cells = [];
  function record(label, cond, detail) { cells.push({ label: label, ok: !!cond, detail: String(detail) }); }

  // 夹具：一段假台账，行号从 1 起（1 节头、2 空行、3..N 正文）
  function mk(extra) {
    return ['### 批次 999 · 夹具', ''].concat(extra);
  }
  function run(lines, rel, tgt) {
    var read = function (p) {
      if (p === rel) return lines;
      if (tgt && p === tgt.rel) return tgt.lines;
      return null;
    };
    return auditFace({ file: rel, label: '夹具', head: /^### / }, lines, 0, lines.length, read);
  }
  var tgtLines = ['head', '第一行', '这一行写着「效率模式在效率设置里」', '尾行'];

  // ① 正控：证人落在目标行 ⇒ hit 且 0 红
  var clean = run(mk(['- 号现读 `' + 'x.js' + ':3`，那一行写的是「效率模式在效率设置里」，证人齐。']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('干净夹具 0 红且落 hit', clean.reds === undefined && clean.rows.length === 1 &&
    clean.counts.hit === 1, 'hit=' + clean.counts.hit + ' rows=' + clean.rows.length);

  // ② 越界要红并点名现读行数
  var oor = run(mk(['- 指 `' + 'x.js' + ':99` 那一行写的是「效率模式在效率设置里」']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('号越界要红并打印现读行数', oor.counts['out-of-range'] === 1 &&
    /现读 4 行/.test(oor.rows[0].why), oor.counts['out-of-range'] + ' / ' + oor.rows[0].why);

  // ③ 证人漂到别行要红，唯一候选直接给新号（批次 409 实际踩的那一族）
  var dr = run(mk(['- 指 `' + 'x.js' + ':2` 那一行写的是「效率模式在效率设置里」']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('证人不在那一行、整份有 ⇒ 红并给唯一新号 3', dr.counts.drift === 1 &&
    /1 枚候选，唯一/.test(dr.rows[0].why) && /:3（/.test(dr.rows[0].why),
    dr.counts.drift + ' / ' + dr.rows[0].why);

  // ④ 证人整份找不到要红
  var wa = run(mk(['- 指 `' + 'x.js' + ':2` 那一行写的是「这句话盘上压根没有哦」']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('证人全文找不到要红（那句「逐字取自」没出处）', wa.counts['witness-absent'] === 1,
    wa.counts['witness-absent'] + ' / ' + wa.rows[0].why);

  // ④′ 号指的就是指针自己这一行 ⇒ 证人必落本行，那一判是无意义的自指，只登记（批次 410 真仓第一发假红）
  var self = run(mk(['a', 'b', 'c', 'd', 'e', 'f',
    '- `x.md:9` 那一行写的是「这句话只有本行才写哦」，别处没有。']), 'x.md', null);
  record('号指向指针自己那一行要落 self-ref（自指无判据）',
    self.counts['self-ref'] === 1 && self.counts.hit === 0 &&
    self.counts['witness-absent'] === 0 && self.rows[0].num === 9,
    'self-ref=' + self.counts['self-ref'] + ' hit=' + self.counts.hit +
    '｜' + (self.rows[0] ? self.rows[0].why : '无行'));

  // ④″ 号指回本档另一行 ⇒ 落 self-cross，不再走证人那一路（批次 416／队列 #219：这块面每插一节就整体顶偏，
  //      让证人判定去处理它，报出来的"新号"其实是作者此刻写的台账散文，假红且没指导意义）
  var self2 = run(mk(['a', 'b', 'c', 'd', 'e',
    '- `x.md:3` 那一行写的是「这句话只有本行才写哦」，别处没有。']), 'x.md', null);
  record('同档互指他行要落 self-cross（指回本档另一行，证人那一路不再吃它）',
    self2.counts['self-cross'] === 1 && self2.counts['no-witness'] === 0 &&
    self2.counts['witness-absent'] === 0 && self2.counts.drift === 0 && self2.rows[0].num === 3,
    'self-cross=' + self2.counts['self-cross'] + ' no-witness=' + self2.counts['no-witness'] +
    ' drift=' + self2.counts.drift + ' 实落=' + (self2.rows[0] ? self2.rows[0].bucket + '｜' + self2.rows[0].why : '无行'));

  // ④‴ 即便被指那一行今天真写着那句证人，也落 self-cross 而不给 hit —— hit 会让"下一轮插一节就顶偏"这一族白拿绿灯
  var self3 = run(mk(['第一句「互指的证人就在这行哦」', 'b',
    '- `x.md:3` 那一行写的是「互指的证人就在这行哦」。']), 'x.md', null);
  record('同档互指即使证人真落在被指那一行也只落 self-cross（不给 hit）',
    self3.counts['self-cross'] === 1 && self3.counts.hit === 0 && self3.rows[0].num === 3,
    'self-cross=' + self3.counts['self-cross'] + ' hit=' + self3.counts.hit +
    ' 实落=' + (self3.rows[0] ? self3.rows[0].bucket : '无行'));

  // ④⁗ 两面红名册分账：self-cross 只进最新面那一本；判据是把两本名册真套在同一批行上跑，不是数名字
  var scRed = self2.rows.filter(function (r) { return isLiveRed(r.bucket); }).length;
  var scHist = self2.rows.filter(function (r) { return isHistoryRed(r.bucket); }).length;
  var scReg = self2.rows.filter(function (r) { return r.bucket === 'self-cross'; }).length;
  record('红名册两面分账：同一枚 self-cross 在最新面算红、在历轮面不算（面天生会漂）',
    scRed === 1 && scHist === 0 && scReg === 1 && isLiveRed('self-cross') && !isHistoryRed('self-cross') &&
    SHARED_RED.every(function (b) { return isLiveRed(b) && isHistoryRed(b); }) &&
    LIVE_RED.length === SHARED_RED.length + 2 &&
    LIVE_RED.indexOf('self-cross') >= 0 && LIVE_RED.indexOf('dead-landing') >= 0 && !isHistoryRed('dead-landing'),
    'live=' + scRed + ' history=' + scHist + ' 登记=' + scReg + '｜名册 ' + SHARED_RED.join('/') +
    ' ＋只挂最新面 ' + LIVE_RED.filter(function (b) { return SHARED_RED.indexOf(b) < 0; }).join('/'));

  // ⑤ 抽不出合格证人 ⇒ 只登记，不红（尺不许硬造判据）
  var nw = run(mk(['- 指 `' + 'x.js' + ':2` 那一行的内容今天已改。']), 'x.md', { rel: 'x.js', lines: tgtLines });
  record('同行没证人要落 no-witness 且 0 红', nw.counts['no-witness'] === 1 && nw.rows[0].bucket === 'no-witness',
    nw.counts['no-witness'] + ' / ' + nw.rows[0].why);

  // ⑥ 「当时」形状放行（不改史那一族的掩码）
  var hm = run(mk(['- 当时钉的是 `' + 'x.js' + ':2`，那一行写的是「这句话盘上压根没有哦」，已被顶偏。']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('同行带「当时／被顶偏」要落 history-mask 且 0 红', hm.counts['history-mask'] === 1,
    hm.counts['history-mask'] + ' / ' + hm.rows[0].why);

  // ⑥″ 掩码那一格要**自带说明**（批次 418／队列 #221）：哪一枚掩码词、落在这一枚指针之前还是之后、
  //      这一行够格的指针共几枚。量到的形状是「历轮 140 枚掩码落在 25 行一行多枚号上」——
  //      行粒度掩码把它们一次全包，说明不印出来，「往掩码行追加一枚新号」在盘上就读不出来。
  var mx = run(mk(['- `x.js:2` 在前，当时那枚 `x.js:3` 在后 —— 一并豁免。']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  var mx1 = run(mk(['- 当时钉的是 `x.js:2`，那一行写的是「这句话盘上压根没有哦」。']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('掩码那一格自带掩码词、前后位置与同行同被豁免的枚数',
    mx.counts['history-mask'] === 2 && mx1.counts['history-mask'] === 1 &&
    /掩码词「当时」/.test(mx.rows[0].why) && /落在这一枚指针之后/.test(mx.rows[0].why) &&
    /落在这一枚指针之前/.test(mx.rows[1].why) && /共 2 枚/.test(mx.rows[0].why) &&
    /一行多枚号被同一枚掩码词全包/.test(mx.rows[1].why) &&
    /共 1 枚/.test(mx1.rows[0].why) && !/一行多枚号/.test(mx1.rows[0].why),
    '掩码=' + mx.counts['history-mask'] + '／' + mx1.counts['history-mask'] +
    '｜第一枚 ' + mx.rows[0].why + '｜第二枚 ' + mx.rows[1].why + '｜单枚 ' + mx1.rows[0].why);

  // ⑥′ 非断言句（顺带提到一枚号）⇒ no-assertion 登记不红 —— 批次 410 上岗当天真仓抓到的第一发就是这一形：
  //      历轮段那句在说「当时 node 报 SyntaxError at 某文件 166 行」，报的行号是坏掉那一刻的现场，不是今天的盘。
  var na = run(mk(['- 位置在几百字之外：报错报在 `' + 'x.js' + ':9`，改完就好了。']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('非断言句只登记 no-assertion（越界也不硬咬）', na.counts['no-assertion'] === 1 &&
    na.rows[0].bucket === 'no-assertion', na.counts['no-assertion'] + ' / ' + na.rows[0].why);

  // ⑦ 证人形状筛：指针形状／带路径／纯数字／太短，一律不当证人
  var shapes = ['「见 x.js:3 那句」', '「tools/README.md 里那句」', '「717」', '「好」', '「效率模式在效率设置里」'];
  var ok = shapes.map(function (s) { return witnessOk(s, false); });
  record('证人形状筛：四种不合格、第五种合格', ok.join(',') === 'false,false,false,false,true', ok.join(','));

  // ⑧ 反引号那一支：纯命令不当证人，带中文或长代码形的才当
  var ticks = ['grep -n "abc" tools/x.js', '「' + 'uiHaystack 逐份剥再拼' + '」', 'commentMask(src, kind)'].map(function (s) {
    return witnessOk(s, true);
  });
  record('反引号证人：纯命令拒、带中文或代码形收', ticks.join(',') === 'false,true,true', ticks.join(','));

  // ⑧′ 「CSS 属性形」那一格的正控（批次 419／队列 #222）：台账钉「全仓真源只有某一行」时，引文正是
  //    `overflow-wrap` 这种被连字符切成碎片的标识符 —— 从前两维都不收 ⇒ 整枚号报无出处（历轮会红 3 条里的一枚）。
  //    同一格里钉住**两维不同**：严口径（喂漂与没出处）仍拒、松口径（只喂 hit）才收 —— 放宽一旦进红那一维就会造假红。
  var cssTgt = ['head', '第一行', '.row label{ min-width:0; overflow-wrap:anywhere; }', '尾行'];
  var cssHit = run(mk(['- `overflow-wrap` 全仓真源只有 `' + 'x.css' + ':3`（那一行写着 `overflow-wrap:anywhere`）。']),
    'x.md', { rel: 'x.css', lines: cssTgt });
  record('CSS 属性形那一格：正控落 hit、严口径仍拒（放宽只进判真话那一维）',
    cssHit.counts.hit === 1 && cssHit.counts['witness-absent'] === 0 && cssHit.counts['no-witness'] === 0 &&
    witnessOk('overflow-wrap', true) === false && witnessOk('overflow-wrap', true, true) === true,
    'hit=' + cssHit.counts.hit + ' 无出处=' + cssHit.counts['witness-absent'] +
    ' 没证人=' + cssHit.counts['no-witness'] + '｜严=' + witnessOk('overflow-wrap', true) +
    ' 松=' + witnessOk('overflow-wrap', true, true) + '｜' + (cssHit.rows[0] ? cssHit.rows[0].why : '无行'));

  // ⑧″ 阴性对照：放宽不许长成「带连字符就收」。量到的六枚 —— 正控 `overflow-wrap`（严拒松收）之外，
  //    短于 10 字的碎片（`min-width`、`name-only`）、命令行那一族（`--history`、`git log -1 --date=iso-local`；
  //    只给字符集补 `-` 的那一版会收后一条命令）、纯档名（`check.js`）两维都不许收。
  //    缺这一格则「证人」这一维可以靠把字符集放宽到永真来绿（§5 空尺那一族）。
  var negBoth = ['overflow-wrap', 'name-only', '--history', 'check.js', 'git log -1 --date=iso-local', 'min-width'];
  var negRes = negBoth.map(function (s) { return witnessOk(s, true) + '/' + witnessOk(s, true, true); });
  record('阴性对照：连字符那一格只收整枚 ≥10 字的属性形，命令行碎片与短号仍不合格',
    negRes.length === 6 && negRes[0] === 'false/true' &&
    negRes.slice(1).every(function (x) { return x === 'false/false'; }),
    negRes.join('｜'));

  // ⑨ 裸号串不当指针（本轮自己踩到的射程缺陷：281／388／788 认不出指哪本）
  var bareLines = run(mk(['- 已按盘上现读全部同行改回（281／388／788／2929，两份行数一个没动）。']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('裸号串不能被当成指针吃进来', bareLines.rows.length === 0 && bareLines.counts['bare-number'] === 1,
    'rows=' + bareLines.rows.length + ' bare-number=' + bareLines.counts['bare-number']);

  // ⑩ 目标读不到要红（写死一份不存在的档当证据）
  var gone = run(mk(['- 指 `' + 'nope.js' + ':2` 那一行写的是「效率模式在效率设置里」']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('目标档读不到要落 target-absent 并红', gone.counts['target-absent'] === 1,
    gone.counts['target-absent'] + ' / ' + gone.rows[0].why);

  // ⑪ 区间写法（`file:1234-1236`）：两号都核，形状仍只登记
  var rg = run(mk(['- 那一路（`' + 'x.js' + ':3-4`）里那一行写的是「效率模式在效率设置里」']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('区间写法两号都核且登记 range-shape', rg.counts['range-shape'] === 1 && rg.rows[0].num === 3 &&
    rg.counts.hit === 1 && rg.counts['out-of-range'] === 0 && !/只吃首号/.test(rg.rows[0].why),
    'range=' + rg.counts['range-shape'] + ' num=' + rg.rows[0].num + ' hit=' + rg.counts.hit + ' 越界=' + rg.counts['out-of-range']);

  // ⑪′ 区间第二号越界／倒挂要红（从前只吃首号，第二号从不核验 —— 队列 #220）
  var rg2 = run(mk(['- 那一路（`' + 'x.js' + ':3-99`）里那一行写的是「效率模式在效率设置里」']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  var rg3 = run(mk(['- 那一路（`' + 'x.js' + ':4-2`）里那一行写的是「效率模式在效率设置里」']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('区间第二号越界或倒挂要红并点名第二号', rg2.counts['out-of-range'] === 1 &&
    /第二号 99/.test(rg2.rows[0].why) && rg3.counts['out-of-range'] === 1 && /第二号 2/.test(rg3.rows[0].why),
    '越界=' + rg2.counts['out-of-range'] + '/' + rg3.counts['out-of-range'] + '｜' + rg2.rows[0].why.slice(0, 30));

  // ⑪″ 同一行躺着"引别处文案"与"目标行原文"两枚号时，较远那枚落在被指行也算 hit（假红的正解）
  var far = run(mk(['- 指 `' + 'x.js' + ':3` 那句「盘上压根没有哦」不算，原文其实是「效率模式在效率设置里」。']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('同行较远那枚候选落在被指那一行也算 hit（散文不再顶掉原文）',
    far.counts.hit === 1 && far.counts['witness-absent'] === 0 && /第 2 枚/.test(far.rows[0].why) &&
    /最近那枚没落上/.test(far.rows[0].why),
    far.counts.hit + ' / ' + far.rows[0].why);

  // ⑪‴ 候选枚举只放宽 hit 那一维：最近处抽不出证人时，别拿远处的引用去全文乱撞造 drift
  var fill = new Array(96).join('填');
  var noNear = run(mk(['- 指 `' + 'x.js' + ':2` 后面' + fill + '「效率模式在效率设置里」，那行原文其实另有其字。']), 'x.md',
    { rel: 'x.js', lines: tgtLines });
  record('最近处抽不出证人时只登记 no-witness，候选不许去全文造 drift',
    noNear.counts['no-witness'] === 1 && noNear.counts.drift === 0 && noNear.counts['witness-absent'] === 0,
    'no-witness=' + noNear.counts['no-witness'] + ' drift=' + noNear.counts.drift +
    ' 无出处=' + noNear.counts['witness-absent'] + '｜实际落格 ' + (noNear.rows[0] ? noNear.rows[0].bucket : '无行'));

  // ⑫ 节头找不到 ⇒ faces-unreadable 单独一格，不许读成通过
  var noHead = sectionRange(['# 标题', '正文'], /^### 批次 /);
  record('找不到节头要读不出（不是通过）', noHead === null, String(noHead));

  // ⑬ 名册在场：判定态每一格都在 BUCKETS 里，且两面红名册分别恰 4 格与 5 格（少一格就是判据与桶名分叉）
  var redSet = ['out-of-range', 'target-absent', 'drift', 'witness-absent'];
  record('判定态名册 ' + BUCKETS.length + ' 格在场且两面红名册分别恰 ' + redSet.length + '／' + LIVE_RED.length + ' 格',
    BUCKETS.length === 15 && redSet.every(function (r) { return BUCKETS.indexOf(r) >= 0; }) &&
    BUCKETS.filter(function (b) { return redSet.indexOf(b) >= 0; }).length === 4 &&
    SHARED_RED.length === 4 && LIVE_RED.length === 6 && LIVE_RED[4] === 'self-cross' &&
    BUCKETS.indexOf('self-cross') >= 0 && BUCKETS.indexOf('dead-landing') >= 0 &&
    LIVE_RED.indexOf('dead-landing') >= 0 && SHARED_RED.indexOf('dead-landing') < 0,
    BUCKETS.join('/'));

  // ⑭ 门面那一族（批次 411 接进来的第三族）四格承重 —— 射程、漂号、围栏示例、当时掩码各占一名。
  //      夹具门面只吃指向台账的号：同一行里代码号与台账号并存，只登记后者（指代码的仍归第 43 项，两把尺不许并成一把）。
  function runDoor(lines, tgt) {
    var face = { file: 'tools/README.md', whole: true, onlyTargets: ['CHANGELOG.md'], label: '夹具门面' };
    var read = function (p) { return p === face.file ? lines : (tgt && p === tgt.rel ? tgt.lines : null); };
    return auditFace(face, lines, 0, lines.length, read);
  }
  var door = runDoor(['- 代码号 `' + 'x.js' + ':3` 与台账号 `CHANGELOG.md:3` 同一行 —— 那一行写的是「效率模式在效率设置里」。'],
    { rel: 'CHANGELOG.md', lines: ['头', '第二行', '这一行写着「效率模式在效率设置里」'] });
  record('门面那一面只吃指向台账的号（同行那枚代码号一枚都不登记）', door.rows.length === 1 &&
    door.rows[0].target === 'CHANGELOG.md' && door.counts.hit === 1 && door.counts['bare-number'] === 0,
    'rows=' + door.rows.length + ' target=' + (door.rows[0] && door.rows[0].target) +
    ' hit=' + door.counts.hit + ' bare=' + door.counts['bare-number']);

  var doorDrift = runDoor(['- 台账那句 `CHANGELOG.md:1` 里写的是「效率模式在效率设置里」。'],
    { rel: 'CHANGELOG.md', lines: ['头', '这一行写着「效率模式在效率设置里」', '尾'] });
  record('门面里指向台账的漂号要红并把新号写进红因（本轮接这一族就为这一格）',
    doorDrift.counts.drift === 1 && /CHANGELOG\.md:2/.test(doorDrift.rows[0].why),
    doorDrift.counts.drift + ' / ' + doorDrift.rows[0].why);

  var doorFence = runDoor(['```js', '- 例子：`CHANGELOG.md:9` 那一行写的是「压根不在盘上的那句」。', '```'],
    { rel: 'CHANGELOG.md', lines: ['头', '第二行'] });
  record('门面那一面的围栏示例一枚都不判（漏这一手整页文档全是假红）', doorFence.rows.length === 0,
    'rows=' + doorFence.rows.length);

  var doorThen = runDoor(['- 当时记的是 `CHANGELOG.md:9`，那一行写的是「压根不在盘上的那句」。'],
    { rel: 'CHANGELOG.md', lines: ['头', '第二行'] });
  record('门面里带「当时」形状的那枚落 history-mask，不被漂号判掉', doorThen.counts['history-mask'] === 1 &&
    doorThen.counts.drift === 0 && doorThen.counts['witness-absent'] === 0,
    'mask=' + doorThen.counts['history-mask'] + ' drift=' + doorThen.counts.drift);

  var cmdWit = runDoor(['- 台账那句 `CHANGELOG.md:1` 才是真漂的读数，走掩码，见下；证人现读 `grep -n "效率模式在效率设置里" CHANGELOG.md` 找。'],
    { rel: 'CHANGELOG.md', lines: ['这一行写着「效率模式在效率设置里」', '尾'] });
  record('同行那枚出口句把手不当证人：补把手这一手不许自己造出「没出处」那枚假红',
    cmdWit.counts['witness-absent'] === 0 && cmdWit.rows.length === 1 &&
    cmdWit.rows[0].bucket === 'no-witness' && cmdWit.counts.drift === 0 && cmdWit.counts.hit === 0,
    'bucket=' + cmdWit.rows[0].bucket + ' wa=' + cmdWit.counts['witness-absent']);

  var codeWit = runDoor(['- 台账那句 `CHANGELOG.md:2` 那一行写的是 `overflow-wrap: break-word` 的形状。'],
    { rel: 'CHANGELOG.md', lines: ['头', '正文里带 overflow-wrap: break-word 这一串'] });
  record('但普通反引号代码仍当证人（豁免不许扩成瞎：非命令形照旧收）',
    codeWit.rows.length === 1 && codeWit.counts.hit === 1 && codeWit.rows[0].bucket === 'hit',
    'bucket=' + codeWit.rows[0].bucket + ' hit=' + codeWit.counts.hit);

  // ⑭″ `dead-landing` 四格（批次 422／队列 #225）：尺不是靠夹具才红的 —— 它上岗当天就在真盘上咬下 3 枚
  //      （`.workbuddy/t422-ruler-run3-1fd1c8df.txt`），夹具只管把这四格各自钉住，防以后谁把分支挪了。
  var deadBlank = runDoor(['- 台账那一句钉在 `CHANGELOG.md:2`，那一行写的是「效率模式在效率设置里」。'],
    { rel: 'CHANGELOG.md', lines: ['头', '', '尾'] });
  record('号落在目标的空行且同行没把手 ⇒ dead-landing 并判红（旧那形它在范围内就一声不出）',
    deadBlank.rows.length === 1 && deadBlank.rows[0].bucket === 'dead-landing' &&
    deadBlank.counts['dead-landing'] === 1 && isLiveRed('dead-landing'),
    'bucket=' + deadBlank.rows[0].bucket + ' counts=' + deadBlank.counts['dead-landing']);

  var deadHead = runDoor(['- 历轮那一枚 `CHANGELOG.md:2` 记的是当时的事。'],
    { rel: 'CHANGELOG.md', lines: ['头', '### 批次 777 · 完全不相干的一节', '尾'] });
  record('号落在别的节标题行也算门已塌（指错节比指空行更坏：读者会以为那节就是证人）',
    deadHead.rows.length === 1 && deadHead.rows[0].bucket === 'dead-landing' &&
    /节标题行/.test(deadHead.rows[0].why),
    'bucket=' + deadHead.rows[0].bucket + ' why=' + deadHead.rows[0].why.slice(0, 26));

  var deadHandled = runDoor(['- 当时记的是 `CHANGELOG.md:2`，证人现读 `grep -n "效率模式在效率设置里" CHANGELOG.md` 那一枚。'],
    { rel: 'CHANGELOG.md', lines: ['头', '', '尾'] });
  record('同样落空但同行带一枚出口句把手 ⇒ 不判 red，落回原格并把「靠把手指路」写进红因（把手交第 43 项）',
    deadHandled.counts['dead-landing'] === 0 && deadHandled.rows.length === 1 &&
    /靠同行那枚出口句把手指路/.test(deadHandled.rows[0].why),
    'bucket=' + deadHandled.rows[0].bucket + ' dead=' + deadHandled.counts['dead-landing']);

  var deadEdge = runDoor(['- 台账那一句钉在 `CHANGELOG.md:2`，那一行写的是「效率模式在效率设置里」。'],
    { rel: 'CHANGELOG.md', lines: ['头', '这一行写着「效率模式在效率设置里」', '尾'] });
  record('号落在正常正文行时这一格不许抢道（证人落上仍是 hit，漂了仍是 drift）',
    deadEdge.counts['dead-landing'] === 0 && deadEdge.counts.hit === 1,
    'hit=' + deadEdge.counts.hit + ' dead=' + deadEdge.counts['dead-landing']);

  // ⑭′ 真仓各面今天读得出段区间，且**当场 0 红**。这一格不许钉死某一轮台账里的具体号 —— 那等于把台账内容抄进
  //      尺里，下一轮插一段它就红（§2 #23「同一基准只留一处」）。改钉**空转必须出声**：扫到指针时 no-object 得为 0，
  var real = auditReal();
  var objs = real.faces.reduce(function (n, f) { return n + f.rows.length; }, 0);
  record('真仓各面读得出、当场 0 红且空转要出声', real.faces.length === FACES.length &&
    real.faces.filter(function (f) { return f.whole; }).length === FACES.length - LEDGER_FACES.length &&
    real.faces.every(function (f) { return f.sec[0] > 0 && f.sec[1] >= f.sec[0]; }) &&
    real.reds.length === 0 && (objs > 0 ? real.counts['no-object'] === 0 : real.counts['no-object'] === 1) &&
    real.faces.every(function (f) { return f.rows.every(function (r) { return BUCKETS.indexOf(r.bucket) >= 0; }); }),
    real.faces.map(function (f) { return f.face + ':' + f.sec.join('..') + '(' + f.rows.length + '枚)'; }).join(' / ') +
    ' 红=' + real.reds.length + ' 指针=' + objs + ' 空转=' + real.counts['no-object']);

  var bad = cells.filter(function (c) { return !c.ok; });
  cells.forEach(function (c) { console.log('  [' + (c.ok ? 'ok' : 'RED') + '] ' + c.label + '  —— ' + c.detail); });
  console.log(bad.length ? 'recheck-ledger-pointers 自测红 ' + bad.length + ' 格（共 ' + cells.length + '）'
    : 'recheck-ledger-pointers 自测通过（共 ' + cells.length + ' 格）');
  return bad.length === 0;
}

/** 假红面普查（只读诊断，不参与退出码）：同一套判据压到**历轮段**上会红几条 ——
 *  这一维本轮必须先量，否则尺上岗当天就恒红（口径同批次 390／409「假红面没量过之前不许动尺」）。 */
function auditHistory() {
  var readCache = {};
  function read(rel) {
    if (Object.prototype.hasOwnProperty.call(readCache, rel)) return readCache[rel];
    var v = null;
    try { v = readLines(rel); } catch (e) { v = null; }
    readCache[rel] = v;
    return v;
  }
  var counts = {}, rows = [], cross = [], anchors = [];
  BUCKETS.forEach(function (b) { counts[b] = 0; });
  for (var i = 0; i < FACES.length; i++) {
    var f = FACES[i], lines = read(f.file);
    if (!lines || f.whole) continue;                    // 门面那种整页档没有「历轮段」这一说
    var st = [];
    for (var j = 0; j < lines.length; j++) if (f.head.test(lines[j])) st.push(j);
    if (!st.length) continue;
    anchors.push({
      file: f.file, sections: Math.max(0, st.length - 1),
      // 射程边界要跟着读数一起印出去：台账每轮在页首插一节，"历轮"这块面就往前挪一节，
      // 所以任何「历轮会红 N 条」都只对**这一趟读到的边界**成立（队列 #219）
      excluded: String(lines[st[0]] || '').slice(0, 46),
      oldest: String(lines[st[st.length - 1]] || '').slice(0, 46)
    });
    for (var k = 0; k < st.length; k++) {
      if (k === 0) continue;                                     // 0 是最新段
      var s = st[k], e = (k + 1 < st.length ? st[k + 1] - 1 : lines.length - 1);
      var one = auditFace(f, lines, s, e, read);
      BUCKETS.forEach(function (b) { counts[b] += one.counts[b]; });
      rows = rows.concat(one.rows.filter(function (r) { return isHistoryRed(r.bucket); }));
      // 历轮面「只登记不判」不等于不印：那一族每插一节就整体顶偏，判它是逼每一轮回头改史，
      // 但台账要引用它就必须有个现读的出口（队列 #219），所以照行列出去
      cross = cross.concat(one.rows.filter(function (r) { return r.bucket === 'self-cross'; }));
    }
    counts._sections = (counts._sections || 0) + Math.max(0, st.length - 1);
  }
  return { counts: counts, reds: rows, cross: cross, anchors: anchors };
}

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) {
    process.exitCode = selftest() ? 0 : 3;
    return;
  }
  var real = auditReal();
  if (argv.indexOf('--history') >= 0) {
    var hh = auditHistory(), c0 = hh.counts;
    console.log('历轮段假红面普查（只读诊断，**不参与退出码**）：段 ' + (c0._sections || 0) +
      ' 节｜指针 ' + (c0.hit + c0['out-of-range'] + c0['target-absent'] + c0.drift + c0['witness-absent'] +
        c0['no-witness'] + c0['no-assertion'] + c0['history-mask'] + c0['self-cross']) + ' 枚｜按现行判据会红 ' + hh.reds.length + ' 条');
    console.log('  分桶：' + BUCKETS.filter(function (b) { return b !== '_sections'; })
      .map(function (b) { return b + ' ' + c0[b]; }).join('／'));
    console.log('  裸号串 ' + c0['bare-number'] + ' 处、区间写法 ' + c0['range-shape'] + ' 枚、自指跨行 ' +
      c0['self-cross'] + ' 枚（这一格在历轮面只登记：那块面每插一节就整体顶偏一次）');
    hh.cross.slice(0, 6).forEach(function (r) {
      console.log('  [registered] ' + r.face + ':' + r.line + ' 指 `' + r.target + ':' + r.num + '` → self-cross：' +
        '历轮面不判红，行号只在本趟边界内成立');
    });
    hh.anchors.forEach(function (a) {
      console.log('  射程锚 ' + a.file + '：' + a.sections + ' 节，不含最新那一节「' + a.excluded +
        '」，最老到「' + a.oldest + '」—— 上面那个数只在这趟读到的边界内成立，落笔之后插一节就变一次');
    });
    var lim = (argv.filter(function (x) { return /^\d+$/.test(x); })[0]);
    hh.reds.slice(0, lim ? Number(lim) : 12).forEach(function (r) {
      console.log('  [would-red] ' + r.face + ':' + r.line + ' 指 `' + r.target + ':' + r.num + '` → ' + r.bucket + '：' + r.why);
    });
    process.exitCode = 0;
    return;
  }
  if (argv.indexOf('--faces') >= 0) {
    real.faces.forEach(function (f) {
      console.log(f.label + '：' + f.face + ' 磁盘行 ' + f.sec[0] + '..' + f.sec[1] +
        '｜指针 ' + f.rows.length + ' 枚｜红 ' + f.rows.filter(function (r) {
          return isLiveRed(r.bucket);
        }).length + ' 条');
    });
    console.log('各面读不出 ' + real.unreadable.length + ' 份' + (real.unreadable.length ? '：' + real.unreadable.join('、') : ''));
    process.exitCode = real.unreadable.length ? 2 : 0;
    return;
  }
  if (argv.indexOf('--json') >= 0) {
    console.log(JSON.stringify({ counts: real.counts, reds: real.reds, unreadable: real.unreadable,
      faces: real.faces.map(function (f) { return { face: f.face, sec: f.sec, rows: f.rows }; }) }));
    process.exitCode = real.unreadable.length ? 2 : (real.reds.length ? 1 : 0);
    return;
  }
  if (real.unreadable.length) {
    console.log('recheck-ledger-pointers 读不出：各面里 ' + real.unreadable.join('、') +
      ' 定位不到最新段 —— 这是**尺失效**，不是「没有漂号」（§2 #12）');
    process.exitCode = 2;
    return;
  }
  real.reds.forEach(function (r) {
    console.log('  [RED] ' + r.face + ':' + r.line + ' 指 `' + r.target + ':' + r.num + '` → ' + r.bucket + '：' + r.why);
  });
  var c = real.counts;
  var total = c.hit + c['out-of-range'] + c['target-absent'] + c.drift + c['witness-absent'] +
    c['no-witness'] + c['no-assertion'] + c['history-mask'] + c['self-cross'] + c['dead-landing'];
  if (!total && !c['no-object']) c['no-object'] = 1;
  console.log((real.reds.length ? 'recheck-ledger-pointers 红 ' + real.reds.length + ' 条' : 'recheck-ledger-pointers ok') +
    ' —— 台账最新段与门面→台账两面指针共 ' + total + ' 枚（证人命中 ' + c.hit + '／读不出证人 ' + c['no-witness'] +
    '／非断言 ' + c['no-assertion'] + '／当时掩码 ' + c['history-mask'] + '／门已塌 ' + c['dead-landing'] + '），会红 ' + real.reds.length + ' 条' +
    '；红因分格：越界 ' + c['out-of-range'] + '／档不在 ' + c['target-absent'] + '／漂 ' + c.drift +
    '／无出处 ' + c['witness-absent'] + '；自指跨行 ' + c['self-cross'] + ' 枚（**最新段判红，历轮面只登记** —— 台账在页首生长，写指回自己的号就是把账挂在移动的面上）；' +
    '裸号串 ' + c['bare-number'] + ' 处、自指 ' + c['self-ref'] + ' 枚、区间写法 ' + c['range-shape'] +
    ' 枚（这几格是**射程边界**，不判红）' + (c['no-object'] ? '；**今天各面都没钉号 ⇒ 这一把尺空转，不是通过**' : ''));
  process.exitCode = real.reds.length ? 1 : 0;
}

if (require.main === module) main();

module.exports = { FACES: FACES, BUCKETS: BUCKETS, THEN_WORDS: THEN_WORDS, ASSERT_WORDS: ASSERT_WORDS, ROOTS: ROOTS,
  PTR: PTR, WIT: WIT,
  SHARED_RED: SHARED_RED, LIVE_RED: LIVE_RED, isLiveRed: isLiveRed, isHistoryRed: isHistoryRed,
  readLines: readLines, resolveTarget: resolveTarget, norm: norm, cjkCount: cjkCount,
  witnessOk: witnessOk, pickWitness: pickWitness, pickWitnesses: pickWitnesses,
  faceLines: faceLines, auditFace: auditFace, sectionRange: sectionRange,
  auditReal: auditReal, auditHistory: auditHistory, selftest: selftest, main: main };
