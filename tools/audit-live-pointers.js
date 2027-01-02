#!/usr/bin/env node
/* audit-live-pointers.js —— 核「讲工序的那三页」里的代码行号指针有没有被写死（批次 313，队列 #116），
 *   以及那些指针写出来的**出口句**（`grep -n …`）今天还认不认得回东西（批次 405，队列 #208），
 *   以及台账最新段点名的 `.workbuddy/` 取证件今天还在不在盘上（批次 436，队列 #249）。
 *
 * 为什么要这一条：
 *   队列 #116 让给「活指针面」立尺。三轮取证（批次 307 / 308 / 311）已经反复量到同一件事：
 *   `文件:行号` 这种引用**只要它上面插进一行就漂**，而漂移不报错、不留日志 ——
 *   批次 308 就把 `CHANGELOG.md:35` 顶成了 `:72`，批次 311 现场那批读数里 6 处指向的位置根本不是那句话。
 *   本轮起手先只做只读普查（一次性探针，**跑完没留盘，下面的数是从当时输出抄进来的**）：三页共 **9 枚**指针，
 *   其中 **1 枚**指向代码文件（`src/page/30-log.js:364`，那是 §5 里「假引用」那一格举的反例）。
 *
 * 判据为什么只剩「写死 = 违纪」这一格（**三族语义尺都是量过才放弃的，不是拍的**）：
 *   ① **引句回读**（反引号里那段字面必须在点名文件里逐字出现）：全仓 1153 处里 **740 处当场假红（64%）** ——
 *      「最近的左侧文件名」这套归因会把命令、路径、散文一起拖进来。放弃立尺（一次性只读探针量的，未留盘）。
 *   ② **引句在目标里**（行号那一行必须含句子里的引号短语）：33 处里 **22 处误报（67%）**，
 *      因为绝大多数指针根本没带引句。放弃（同一批一次性只读探针量的，未留盘）。
 *   ③ **行号越界**（号 > 目标行数）：三页 9 枚**一枚都不越界**，连本轮修掉的那批烂指针也不越界 ——
 *      它们指向的 `docs/manual.html` 有 2277 行，写死的 753 / 769 / 1022 全都「在范围内」。
 *      所以越界只能当附带的一格（它抓「文件被删短」那一族），**抓不住漂移本身**。
 *   ⇒ 能钉住的只有纪律：**讲工序的页上，指向代码文件的行号必须要么现读、要么写成历史**。
 *      这正是批次 309 起 §5 那句「改用引句锚，不再写行号」的机器面。
 *
 * 判据口径（**故意做窄**，同 §5「会误报的守卫和没有守卫一样害人」）：
 *   ① 活指针面分**两档**，判据只有一份（都走 `auditFiles` 那一支），区别只在喂进去的文本：
 *      · **整页档** `PAGES`：`AGENTS.md`、`tools/README.md`、`src/page/README.md` —— 整页判。
 *      · **台账档** `LEDGER_SECTIONS`：`CHANGELOG.md` 与 `HANDOVER.md` **只判「最新那一批的段」**。
 *        台账 append-only（§4 末：只追加不回改），历史段本该按史实读。批次 390 的只读探针
 *        （`.workbuddy/t390-ptrscope-1fd1c8df.js`，gitignore 区，数抄在这里）量过整页扩面的假红面：
 *        `CHANGELOG.md` **164 枚写死／6 枚越界／31 枚目标读不到**、`HANDOVER.md` **60／2／24** ——
 *        那三百多条全是"历轮当时的账"，抓红它等于要人去改史；而只扫最新那一段当天是 **0／0／0**。
 *        ⇒ 扩面的形状只能是「最新那一段」，不是「整页」。`.workbuddy/partners/board.md` 另量到
 *        71／1／21，但它不在 git 跟踪里、段序也不是 newest 在前，**不纳入**（纳入的理由要单独裁）。
 *   ② 只认**反引号片段之内**的形状（`src/page/30-log.js:364` 或裸的 `:364`），散文里的「364 行」不算引用；
 *      围栏代码块整段跳过（那是命令实录，不是承诺）。
 *   ③ 只判**代码文件**（`.js` / `.cjs` / `.mjs` / `.ts`）的指针。文档目标（`notes/*.md`、`*.html`）天生出界 ——
 *      量过：把它们一起判就是 ① 那 64% 误报的来源。
 *   ④ 裸 `:NNN` 按「同一行里左侧最近的那枚带扩展名文件」归因；归因不到只计数、不判（宁缺毋滥）。
 *   ⑤ 目标读不到时分三格，谁都不许塌进谁：**未跟踪**（在 `.gitignore` 区，换台机器压根没这页）→ 只告警；
 *      **已跟踪却读不到** → 红（真断链）；**git 读不出** → 红「没能比」（§2 #12：不知道不是没事）。
 *
 * ⚠️ 故意不当掩码的那几个词（每一枚都在三页上大量出现，认了这把尺就空心）：
 *   `实测` / `现场` / `量过` / `读数` —— 批次 311 现场那枚裸指针就写着「实测 :364」，
 *   写没写这些词跟那个号对不对**没有关系**。认的只有：`现读` / `号现读` / `号不写死` / `号早漂` / `grep -n`
 *   （出口句：教人把号问回来），以及 `当时` / `按史实` / `旧那句` / `旧口径` / `已作废` / `作废` / `叫停`
 *   / `改口` / `顶成了` / `历史` / `举例` / `反例` / `早漂`（历史句：明说自己引的是旧数）。
 *
 * 出口句那一维（批次 405，队列 #208 —— 同一次跑，另一族判据）：
 *   上面 ①～⑤ 管的是「行号写死有没有指路」；这一维管的是**指路那一句本身还指不指得到东西**。
 *   `grep -n "串" 目标` 是台账里最常见的出口句，可它只要写错一个字符就永远返回空，
 *   而返回空不报错 —— 于是「照句子跑一遍」必须有尺。⚠️ 关键坑（本轮差分实测，`.workbuddy/t405-diff-1fd1c8df.txt`）：
 *   **grep 的正则不是 JS 的正则**。BRE 里裸的 `( ) | + ? { }` 是字面量，只有加了反斜杠才特殊；
 *   JS 恰好相反。直接把 `if (rbad.length)` 交给 `new RegExp` 会读成「没有这句话」——
 *   上一发探针据此报的「25 枚假死句」全数是**翻译层的错**，不是台账的错（`grep` 现场量到 4 行）。
 *   所以 `grepToJs()` 是一张 BRE/ERE/`-F` 三向方言表，`--selftest` ㉞ ㉟ 两格拿真 grep 复量方向。
 *   另一枚实测：这台 GNU grep 3.0 **忽略行尾 `\r`**（夹具 `ax\r\n` + `x$` 命中 1 行），
 *   所以 JS 带 `m` 的 `$` 是同一口径 —— 原来打算立的 `dollar-crlf` 那格是幻影，已换成 `dollar-trailing`。
 *   面与指针族**共用同一个 `collectSpans`**（同套围栏、同一套绝对号），判据则各判各的格子。
 *
 * 取证件名那一维（批次 436，队列 #249 —— 同一张段锚上的第三族判据）：
 *   台账最新段里点名的 `.workbuddy/<件名>` 是「这一轮的读数在这儿」那句承诺，而那一面是 gitignore 的一次性取证区 ——
 *   件会随收尾被删（§4 那条「没留下临时文件、探测脚本」），承诺也就随之悬空。批次 435 新建的清理档口反向护的是
 *   **在场件不被删**，管不到**写台账当场敲错的名**。只读排查轮量过假红面（`.workbuddy/t436-probe2-1fd1c8df.log`）：
 *   整档 **81** 枚悬空**全在历史段**、**0** 枚能归因到那次清理、**0** 枚呈错名形（件名里的批次号没有一枚超过该页已记录的最大批次）
 *   ⇒ 整档口径一立就红 81 格而格格合规，那是一把只能靠改史变绿的闸（§5「会误报的守卫和没有守卫一样害人」）。
 *   所以射程与 `auditLedger` **共用同一份段锚**（§2 #18：同一件事先收敛成一种写法），只判最新那一段；
 *   六格各占一格：在场／目录／泛指／约定／读不出／不在盘 —— ⛔ 实测「读不出 127／目录 120／泛指 28」，压成一格就全数假红。
 *   只有「不在盘」那一格会红。`.workbuddy/` 整面读不出时枚数全落 unverifiable 并出声：那是换台机器的常态，不判红，
 *   但「没有证人」也不许读成「都在场」（§2 #12）。
 *
 * 证件**身份**那一轴（批次 483，队列 #294 —— 同一张段锚上的第四族判据）：
 *   上面那一维只问「还在不在」，问不出「还是不是那一发」。批次 471 的三把 e2e 刀登记成
 *   `trap472A/B/C-1fd1c8df.log`（**占了下一个批次号**），批次 472 按自己的号写同名 → 那三发读数整份被盖；
 *   `CHANGELOG` 里 471 那一行字面没变，指的却已经不是它自己的东西。两个漏洞本轴各自补一格：
 *   ① **裸名那一形**（反引号里整串 `xxx-<会话号>.<后缀>`，省掉 `.workbuddy/`）此前一枚都不进账 ——
 *      那三发正是以裸名写在 471 段里；② **名字对不上本段批次号** 与 **mtime 落在本段日期当天却被别批段点过名**
 *      各占一格，前者红（占了后面的号 = 给下一轮埋覆盖），后者红（本轮在别批证件上落盘），其余各格只出声。
 *   ⚠️ 口径校准（⛔ 拿整档判红）：本轴比的是**段自己的号**。批次 436 那次探针比的是「页内最大批次号」，
 *      所以量到 0 枚错名形；换成本轴口径整档跑一遍（`.workbuddy/probe483-identity-1fd1c8df.log`）：
 *      `CHANGELOG.md` 375 段／1365 枚件名 —— 超前号 **77** 枚（6 枚已是历史句）、跨段占用另有 **10** 枚、段号读不出 100 段；
 *      `HANDOVER.md` 112 段／74 枚 —— 超前号 0、跨段占用 0、段号读不出 102 段。
 *      ⇒ 整档口径一立就红 81 格，而那 81 枚全是历轮当时的混写（`bridge313.log`、`field299-*`、把日期当号…），
 *      抓红它等于逼人改史（§5）—— 判红面只落**最新那一段**，与批次 436 那「81 枚悬空」同一裁。
 *   ⚠️ mtime 只当**出声**用：`after-day` 有两类合规成因（跨零点重跑、收尾回填晚于段落日期），拿它判红就是逼人改史。
 *
 * 用法：
 *   node tools/audit-live-pointers.js            # 核盘上那三页，有问题退出 1
 *   node tools/audit-live-pointers.js --ledger   # 核台账那两页「最新那一批的段」（历史段一枚都不判）
 *   node tools/audit-live-pointers.js --evidence # 只跑取证件那一维（台账最新段点名的件还在不在盘上）
 *   node tools/audit-live-pointers.js --json     # 同上，机器可读
 *   node tools/audit-live-pointers.js --report   # 把识别到的每一枚指针原样列出来（只读，不改判据；与 `--ledger` 可同给）
 *   node tools/audit-live-pointers.js --exits    # 只跑出口句那一维（整页档 + 台账最新段），有问题退出 1
 *   node tools/audit-live-pointers.js --selftest # 逐格自证（纯内存，一个字节都不落盘），不过退出 2
 */
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var ROOT = path.resolve(__dirname, '..');
var NAME = 'audit-live-pointers.js';

// ① 活指针面 —— 整页档（台账那两页走下面的台账档，只判最新那一批的段）
//    ⚠️ 这三页只是**地板**：批次 424 起，整页档实际扫的是 `docFace()` 算出来的「地板 ∪ 全部 tracked 的
//    文档页」—— 门面里那句「两面会红 0 条」以前只覆盖这三页，尺面外的文档（`docs/AGENTS-why.md` 一份就
//    有 3910 枚反引号把手）一句都不判，那是**覆盖面**而不是结论（队列 #227）。
var PAGES = ['AGENTS.md', 'tools/README.md', 'src/page/README.md'];
// 名册那一把比闸面多读两本台账：回写脚本恰恰最爱往台账插节，锚就撞在那两页（批次 424 实测）。
var LEDGER_PAGES = ['CHANGELOG.md', 'HANDOVER.md'];
// 并进来的文档页只看扩展名，与 ANY_EXT 是两回事（那一族管「这是不是指针」，这一族管「这页进不进扫描面」）
var DOC_PAGE_EXT = /\.(md|html)$/i;
// ① 台账档 —— **按页给段锚**，不许一律取第一个／最后一个 `### `（见 latestBatchSection 的注释）
var LEDGER_SECTIONS = [
  { page: 'CHANGELOG.md', anchor: /^### 批次 / },
  { page: 'HANDOVER.md', anchor: /^### 1\./ }
];
// 名册那一把的**行内时刻**回退锚：`HANDOVER.md` 顶上那一段历轮摘要不是 `### 1.NN` 小节，
// 但每一行自己写着「批次 NNN（YYYY-MM-DD」—— 段锚一枚都没落在它前面时才吃它（批次 425 实测
// 名册 9 枚里有 1 枚就卡在这，段锚读不到时刻，而时刻明明写在行上）。
var ROSTER_ALT = /^> \*\*批次 \d+/;
// ③ 只有代码文件受「不许写死」这条纪律管
var CODE_EXT = ['js', 'cjs', 'mjs', 'ts'];
// 认得的扩展名（判不判是另一回事，先要认得出这是不是指针）
var ANY_EXT = ['js', 'cjs', 'mjs', 'ts', 'json', 'md', 'html', 'css', 'py', 'ps1', 'expr', 'txt', 'xml', 'csv'];

// 位数不设上限：越界的荒谬号（6 位、7 位）正是要逮的东西，设了上限就等于放它走。
var RE_NAMED = new RegExp('^([\\w./\\\\-]+)\\.(' + ANY_EXT.join('|') + '):(\\d{2,})$');
var RE_BARE = /^:(\d{2,})$/;
// ④ 归因裸号时找的文件名（与 RE_NAMED 同一份扩展名表，不另写第二把尺）
var RE_FILE_TOKEN = new RegExp('[\\w./\\\\-]+\\.(?:' + ANY_EXT.join('|') + ')', 'g');
var RE_SPAN = /`([^`\n]+)`/g;

// 出口句（教人现问）或历史句（明说是旧数）—— 掩码词表**只有这一份**，判据与自测都从这里读
var MASK = /现读|号不写死|号早漂|早漂|grep -n|当时|按史实|旧那句|旧口径|已作废|作废|叫停|改口|顶成了|历史|举例|反例/;

/** 反引号片段里的指针形状；返回 null 表示这一段不是指针。 */
function parseSpan(span) {
  var m = RE_NAMED.exec(span);
  if (m) return { file: m[1] + '.' + m[2], line: Number(m[3]), bare: false };
  var b = RE_BARE.exec(span);
  if (b) return { file: null, line: Number(b[1]), bare: true };
  return null;
}

function extOf(file) {
  var base = String(file).split(/[\\/]/).pop();
  var i = base.lastIndexOf('.');
  return i < 0 ? '' : base.slice(i + 1).toLowerCase();
}
function isCode(file) { return CODE_EXT.indexOf(extOf(file)) >= 0; }

/** 默认的行数读数器：读不到交 null（不交 0 —— 0 会被读成「文件是空的」而不是「没读到」）。 */
function lineCountFromDisk(rel) {
  try {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8').split(/\r?\n/).length;
  } catch (e) {
    return null;
  }
}

/** 默认的是否跟踪读数器：一次 spawn 问完全部候选，返回 { known, tracked:Set }。
 *  git 自己读不出 → known=false（这一族单独占一格，不许当成「都没跟踪」或「全都跟踪」）。 */
function trackedFromGit(targets) {
  if (!targets.length) return { known: true, tracked: new Set() };
  var r = cp.spawnSync('git', ['ls-files', '--'].concat(targets), { cwd: ROOT, encoding: 'utf8', timeout: 15000 });
  if (r.error || r.status !== 0) return { known: false, tracked: new Set() };
  var set = new Set(String(r.stdout || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean));
  return { known: true, tracked: set };
}

/* ------------------------------------------------------------------ 走针（只有一份） */

/** 反引号片段走针：**围栏规则与「盘上绝对号」换算只有这一份**，指针族与出口句族共用（队列 #195 的接缝口径）。
 *  返回 {spans:[{page,line,L,span,idx}], missing:[页]}；`missing` 的三种成因仍由调用方分格说。 */
function collectSpans(docs, pageList, lineBase) {
  var out = [], missing = [];
  pageList.forEach(function (page) {
    var text = docs[page];
    if (text == null) { missing.push(page); return; }
    var lines = String(text).split(/\r?\n/);
    var base = Number(lineBase && lineBase[page]);
    if (!isFinite(base) || base < 1) base = 1;
    var inFence = false;
    for (var i = 0; i < lines.length; i++) {
      var L = lines[i];
      if (/^\s*```/.test(L)) { inFence = !inFence; continue; }
      if (inFence) continue;                    // ② 围栏内是命令实录，不是承诺
      RE_SPAN.lastIndex = 0;
      var m;
      while ((m = RE_SPAN.exec(L)) !== null) {
        out.push({ page: page, line: base + i, L: L, span: m[1], idx: m.index });
      }
    }
  });
  return { spans: out, missing: missing };
}

/* ------------------------------------------------------------------ 出口句（grep 命令）那一维 */

// 台账／门面里那些 `grep -n "串" 目标` 反引号片段，是第 43 项**唯一承认的豁免凭据**：
// 一行指针只要同行写了这种出口句就不判「写死」。可从来没有任何尺量过**这句话跑不跑得动**——
// 串被改名、目标被搬走、竖线在 markdown 里被吃掉，出口句都会安静地变成 0 命中，
// 而人照着它跑一次拿不到东西，就等于这一格没有出口（批次 405，队列 #208）。
var RE_GREP_CMD = /(?:^|[\s(])(?:[A-Za-z0-9_./-]*\/)?(?:e?g?|pg)rep\b/;
// 历史句（明说自己抄的是旧命令）—— 比 MASK 少掉 `现读／号不写死／grep -n` 那几枚，
// 否则「这句本身就是出口句」会被自己的形状豁免掉，那一格永远绿。
var EXIT_HISTORY = /当时|按史实|旧那句|旧口径|已作废|作废|叫停|改口|顶成了|历史|举例|反例|早漂/;
// 负命中证人：「`grep -c 串 目标` **0 处**」这一族出口句的真值条件是**跑出 0**，不是「读到东西」。
// 面若照旧要求 ≥1 命中，就把「我量到过 0」判成「你把人带去错的门」—— 批次 408（队列 #211）实测
// 闸外 17 条会红里 16 条是这个形状（`CHANGELOG.md:356`「四枚体对 configs.restudy 逐字命中 **0** 次（grep …）」）。
// ⚠️ 只认**独立成词**的 0：`405`／`1.0`／`10 处` 里那枚都不算 —— 否则「命中 10 处」会读成零证人，
//   这一格就成了第二张挡箭牌（同 §K4「空分支吞一切」）。窗口收在 14 字：够包住 `` ` **0 处** `` 与
//   「在盘上是 **0 处**」，又不至于把隔壁小句的零抓来顶这一枚的账（自测 ㊸ 钉这一手）。
var EXIT_ZERO_GAP = 14;
function zeroWitnessGap(line, at, len) {
  function solo(s, k) {
    if (k < 0 || s.charAt(k) !== '0') return false;
    var a = s.charAt(k - 1), b = s.charAt(k + 1);
    // ⚠️ 被**一整对括号**包住的 0 是下标或参数（`sws[0]`、`f(0)`），不是「这一句跑出 0」的断言。
    //   批次 425（队列 #228）实测：台账里一枚把手左邻 8 字就是 `sws[0]`，旧读法把下标顶成零断言，
    //   既凭空造出 zero-lie，也能把**真死句**从 absent 兜进 zero-witness 咽掉。自测 51 钉这一手（两向都有证人）。
    if ((a === '[' && b === ']') || (a === '(' && b === ')')) return false;
    return !/[0-9.]/.test(a) && !/[0-9.]/.test(b);
  }
  for (var d = 0; d <= EXIT_ZERO_GAP; d++) {
    if (solo(line, at + len + d) || solo(line, at - 1 - d)) return d;
  }
  return -1;
}
// 占位洞：作者写的是「把这里换成真名」，不是承诺某一句存在于某个文件里。
// ⚠️ 只认**指名的洞**（尖括号／省略号／「X 名」这类元名词），不认「串里有中文」——
//   `grep -n "默认关着" docs/manual.html` 是真能跑的中文出口句（差分实测 5 行），一刀切就把这一族全豁免了。
//   自测 ㉕ 专门钉这一点：加了元名词，真缺失的标识符照样红。
// ⚠️ 最后那一手 `(?:^|\s)N{1,3}(?:\s|$)` 只管**独立成词的 N／NN／NNN**（「`### 批次 N`」这类元名），
//    故意不写宽：`批次 405`、`316d341`、`N=0` 都不算洞 —— 一旦让它可以贴到标识符上，
//    这张表就变成 K4 那把刀（空分支吞一切）的温和版本：谁都红不了。
var RE_PLACEHOLDER = /<[^`\n]{1,30}>|…|\.\.\.|真名|字段名|关键字|占位|函数名|方法名|变量名|文件名|某个|(?:^|\s)N{1,3}(?:\s|$)/;

/** shell 的粗切法：引号内不切，同时记住这一枚**带没带引号**（裸串与空串 `""` 是两种不同的东西）。 */
function shellTokens(s) {
  var out = [], cur = '', q = null, quoted = false;
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if (q) { if (c === q) q = null; else cur += c; continue; }
    if (c === '"' || c === "'") { q = c; quoted = true; continue; }
    if (/\s/.test(c)) { if (cur || quoted) { out.push({ t: cur, quoted: quoted }); cur = ''; quoted = false; } continue; }
    cur += c;
  }
  if (cur || quoted) out.push({ t: cur, quoted: quoted });
  return out;
}

/** 只看第一条命令：`grep -n x f | wc -l` 承重的就是 grep 那一手。
 *  ⚠️ 分隔符**必须在裸片段里**才算数：`grep -n "aa|cc" f` 的 `|` 在引号内是正则的或然，
 *     拿字符串先 split 会把这条合法出口句拆成「没有目标」（批次 405 自测 ㉙ 抓到的一枚）。 */
function firstCommand(toks) {
  var acc = [];
  for (var i = 0; i < toks.length; i++) {
    var tk = toks[i];
    if (!tk.quoted && (/[|;&]/.test(tk.t) || tk.t.indexOf('$(') >= 0 || tk.t.indexOf('>') === 0)) break;
    acc.push(tk);
  }
  return acc;
}

/** 从一段反引号里拆出 grep 调用。拆不出唯一形状的**一律交格名**，绝不猜（§2 #18「拿不到就交空串」）。 */
function parseGrep(span) {
  if (!RE_GREP_CMD.test(span)) return { cell: 'not-a-command' };
  var toks = firstCommand(shellTokens(String(span))), gi = -1;
  for (var i = 0; i < toks.length; i++) { if (/^(?:[A-Za-z0-9_./-]*\/)?(?:e?g?|pg)rep$/.test(toks[i].t)) { gi = i; break; } }
  if (gi < 0) return { cell: 'not-a-command' };
  var flags = '', longOpts = [], needle = null, needleQuoted = false, targets = [], filters = [];
  var expect = null;   // 'file' → 下一枚是 -f 的码型文件；'pattern' → 下一枚是 -e 的串
  for (var j = gi + 1; j < toks.length; j++) {
    var tk = toks[j];
    if (expect) {
      if (expect === 'file') { longOpts.push('-f'); expect = null; continue; }
      if (needle == null) { needle = tk.t; needleQuoted = true; } else return { cell: 'multi-pattern' };
      expect = null; continue;
    }
    if (!tk.quoted && /^--/.test(tk.t)) { longOpts.push(tk.t); continue; }
    if (!tk.quoted && /^-[A-Za-z]/.test(tk.t)) {
      flags += tk.t.slice(1);
      if (flags.indexOf('f') >= 0) expect = 'file';
      else if (flags.indexOf('e') >= 0) expect = 'pattern';
      continue;
    }
    if (needle == null) { needle = tk.t; needleQuoted = tk.quoted; continue; }
    targets.push(tk.t);
    // 目标位上首字符是「:」⇒ git pathspec 魔块（`:!X` 排除、`:(exclude)X`、`:/X`），不是文件路径。
    // 判据不靠猜：Windows 文件名里「:」非法（盘符形如 `C:\` 带反斜杠），所以这一枚落不进任何真实目标。
    // ⚠️ 只认**目标位**：散文与正则里的冒号不算（`README.md` 与 `docs/DEVELOPER.md` 各有一枚
    // `(?:^\|\.)(?:ppt|…)$` 形状的 `:^`，那不在目标位，⛔ 不是同族）。
    if (String(tk.t).charAt(0) === ':') filters.push(tk.t);
  }
  if (longOpts.indexOf('-f') >= 0) return { cell: 'pattern-file' };
  if (needle == null) return { cell: 'no-needle' };
  if (needle === '') return { cell: 'empty-needle' };
  if (!targets.length) return { cell: 'no-target', needle: needle };
  // ⚠️ `targets` 里**照旧留着**魔块：`tools/recheck-ledger-pointers.js` 的 `hasExitHandle()` 拿
  // 「格名为空且有目标」当判据，把魔块从目标名单里摘掉，就会让「一行只靠一枚排除写法当把手」那种台账行
  // 从「有把手」翻成「没把手」。⚠️ **今天量不出翻面**（批次 427 的 K4 刀 A/B：recheck 的输出逐字相同 ——
  // 它只在 `档:号` 落在空行／节标题行时才问这一手，而 `docs/AGENTS-why.md` 压根不在它的射程里），
  // 但那一形是台账里写得出来的东西 ⇒ **只改目标判定，不改形状判定**。
  return { cell: null, flags: flags, needle: needle, needleQuoted: needleQuoted, targets: targets, filters: filters };
}

/**
 * `filters` 收的是**整族** pathspec 魔块（首字符冒号），可「不是文件路径」不等于「没有可判的目标」：
 * `:!X`／`:(exclude)X` 才是排除（那一条命令确实没剩下可判的目标），而 `:(glob)`／`:/`／`:^`／`:./`／
 * `:(icase)`／`:(literal)` 这六形**恰恰指向真文件**（批次 428／队列 #231 实测：八形全落同一格）。
 * 判据只认盘上的形，⛔ 不按「首字符是冒号」一刀切；两种拼法之外不认。
 */
function pathspecExclude(tok) {
  var s = String(tok);
  return s.indexOf(':!') === 0 || s.indexOf(':(exclude') === 0;
}

var RE_JS_MET = /[.*+?^${}()|[\]\\]/g;
/**
 * 把手在两通路是否同义（批次 423／队列 #226）。⚠️ 静态判据，不是「跑两遍比读数」——
 * 分家发生在 **Windows 原生父进程（Node/Python 直接 spawn）交给 MSYS2 程序时，MSYS 自己那层把命令行再解析一遍**，
 * 与文档、与 grep 都无关，所以能从模式形状当场判死。实测（`.workbuddy/t423-matrix2-1fd1c8df.py`、
 * `.workbuddy/t423-fixforms2-1fd1c8df.py`，证人一律是同层的 `printf.exe`，⛔ 不能拿原生 python 当证人——
 * 它证明不了 MSYS 那一层）：
 *   · `{` `}` —— 整枚参数不含空格时被当 brace group 吃掉（`a{b}` → `ab`），带逗号还**拆成两枚参数**
 *     （`x{1,3}` → `x1`、`x3`）；字符组装不住它（`bubble[{]position` → `bubble[`）。
 *   · `'` —— 不含空格时整枚剥掉（`X'yZ` → `XyZ`）；装进字符组 `[']` 之后**两条通路都 exit 2**。
 *   · 反斜杠紧跟 `* ? [ { } ( )` —— 反斜杠被吃掉，语义当场翻转（`\[f.action\]` 由「字面括号」变「字符组」：1 枚 → 0 枚）。
 *   实测原样到达：`\.` `\+` `\|` `\$` `\^` `\]`、纯字面串、字符组 `[[]` `[]]` `[(]` `[.]`。
 * @returns {Array|null} 撞上的成因数组；没撞返回 null（读不出的串由调用方挡在前面）
 */
var PATH_UNSAFE_ESC = /\\([*?[{}()])/g;
function pathDivergent(needle) {
  var s = String(needle == null ? '' : needle), why = [], m;
  if (s.indexOf('{') >= 0 || s.indexOf('}') >= 0) why.push('花括号');
  if (s.indexOf("'") >= 0) why.push('单引号');
  PATH_UNSAFE_ESC.lastIndex = 0;
  var eaten = [];
  while ((m = PATH_UNSAFE_ESC.exec(s))) { if (eaten.indexOf(m[1]) < 0) eaten.push(m[1]); }
  if (eaten.length) why.push('反斜杠紧跟' + eaten.join(''));
  return why.length ? why : null;
}
function escLit(s) { return String(s).replace(RE_JS_MET, '\\$&'); }
// BRE 里这些**反斜杠形式**才是特殊语义，裸写的是字面量（GNU grep 手册 BRE 那一节）
var BRE_ESC = { '(': '(', ')': ')', '{': '{', '}': '}', '+': '+', '?': '?', '|': '|' };
// ⚠️ 锚的两个坑，都是差分回路量出来的（`.workbuddy/t405-crlf-1fd1c8df.js`）：
//   ① 行尾锚**必须带 `m`**。这台机器的 GNU grep 3.0 在 CRLF 件上把 `\r` 算进行终止符 —— 受控夹具
//     「`ax\r\nby\r\n` 上 `grep -c "x$"` → 1」，JS 带 `m` 的 `$` 同形。早先我按「grep 把 `\r` 当正文」
//     立了 `dollar-crlf` 那一格，是**凭印象立的判据**：去掉 `m` 之后 `"^  if (selfErr) {$"` 读成 0 枚，
//     真 grep 却 9 行 —— 假红方向。⇒ `dollar-crlf` 那一格已删，只留「行尾锚因正文对不上而不命中」的 `dollar-trailing`。
//   ② BRE 的 `^`/`$` 只在**码型两端**才是锚，写在中间是字面字符（`a^b` 找的是那三个字符）；
//     JS 的 `^` 在中间仍是断言，直接照抄会把能跑的出口句读成死句。

/** grep 码型 → JS 正则源码。**这是本维度承重的翻译层**：
 *  ⚠️ 不能直接把台账里那串丢给 `new RegExp`。grep 的 BRE 把 `(` `)` `|` `+` `?` `{` `}` 当**字面量**，
 *  JS 把 `(` 当**分组**——`new RegExp('if (rbad.length)')` 要求的是文本 `if rbadXlength`，
 *  于是「` 号现读 `grep -n "if (rbad.length)\|…" tools/check.js`」这种**真能跑**的出口句被读成 0 命中
 *  （批次 405 取证实测：真 grep 命中 4 行，naive 正则 0 枚 —— 一次性探针 `.workbuddy/t405-oneline3-1fd1c8df.js`）。
 *  反过来在 ERE／`-P` 下 `(` 才特殊、`\(` 才是字面括号，方向正好相反，所以两套表不能共用。
 *  @returns {{ok:true,src:string,flags:string,dialect:string}|{ok:false,why:string}} */
function grepToJs(pattern, flags) {
  flags = String(flags || '');
  // -w／-x 先拦：整词边界与整行匹配 JS 没有等价写法。**不许让 -F 抢在前面** ——
  // `grep -Fw "a"` 只当定长串翻就变成「满屏的 a 都算命中」，那是假绿（批次 405 自测 ㉚ 抓到的一枚）。
  if (flags.indexOf('w') >= 0 || flags.indexOf('x') >= 0) return { ok: false, why: '-w/-x 的整词边界 JS 没有等价写法' };
  if (flags.indexOf('F') >= 0) return { ok: true, src: escLit(pattern), flags: 'gm' + (flags.indexOf('i') >= 0 ? 'i' : ''), dialect: 'fixed' };
  var ere = flags.indexOf('E') >= 0 || flags.indexOf('P') >= 0;   // 小写 -e 是「码型跟随参数」，不是 ERE
  var out = '';
  for (var i = 0; i < pattern.length; i++) {
    var c = pattern.charAt(i);
    if (c === '\\') {
      var d = pattern.charAt(i + 1);
      if (d === undefined) return { ok: false, why: '结尾一枚孤斜杠' };
      if ('<B`'.indexOf(d) >= 0) return { ok: false, why: '\\' + d + ' 词边界 JS 不认' };
      if ('wWsSdDnrtfv0'.indexOf(d) >= 0) { out += '\\' + d; i++; continue; }
      if (!ere && BRE_ESC[d] !== undefined) { out += BRE_ESC[d]; i++; continue; }
      if (ere && '.*+?^$()[]{}|\\'.indexOf(d) >= 0) { out += escLit(d); i++; continue; }
      if (d === '.') { out += '\\.'; i++; continue; }
      if ('*[]'.indexOf(d) >= 0) { out += '\\' + d; i++; continue; }
      out += escLit(d); i++; continue;
    }
    if (c === '[') {                            // 字符类整段照抄（POSIX 的 [[:alpha:]] 单独交格）
      var k = i + 1;
      if (pattern.charAt(k) === '^') k++;
      if (pattern.charAt(k) === ']') k++;
      while (k < pattern.length && pattern.charAt(k) !== ']') { if (pattern.charAt(k) === '\\') k++; k++; }
      if (k >= pattern.length) return { ok: false, why: '字符类没闭合' };
      var cls = pattern.slice(i, k + 1);
      if (cls.indexOf('[:') >= 0) return { ok: false, why: 'POSIX 字符类 [:…:] JS 不认' };
      // BRE 允许 `]` 打头当字面成员（`[]]` 读作「一个右方括号」），JS 却把 `[]` 当空集 ⇒ 整条永不命中。
      //   批次 423／队列 #226 的新口径正是教人拿 `[]]` 表右括号，翻译层不修就会把合口味的把手判成 absent。
      var head = cls.charAt(1) === '^' ? 2 : 1;
      if (cls.charAt(head) === ']') cls = cls.slice(0, head) + '\\]' + cls.slice(head + 1);
      out += cls; i = k; continue;
    }
    if ('|(){}+?'.indexOf(c) >= 0) { out += ere ? c : '\\' + c; continue; }
    if (c === '^') {                            // 只在码型两端算锚（BRE 口径；ERE 里分支头也算）
      var pv = i ? pattern.charAt(i - 1) : '';
      out += (i === 0 || (ere && (pv === '|' || pv === '('))) ? '^' : '\\^';
      continue;
    }
    if (c === '$') {
      var nx = pattern.charAt(i + 1);
      out += (i === pattern.length - 1 || (ere && (nx === '|' || nx === ')'))) ? '$' : '\\$';
      continue;
    }
    if (c === '.' || c === '*') { out += c; continue; }
    out += escLit(c);
  }
  return { ok: true, src: out, flags: 'gm' + (flags.indexOf('i') >= 0 ? 'i' : ''), dialect: ere ? 'ere' : 'bre' };
}

/**
 * 拿一条码型去数命中次数。返回 {n, err}：**抛异常与 0 命中是两个格子**，不许塌进同一格（§2 #12）。
 *
 * ⚠️ 数之前先把**行尾**那个 CR 摘掉，为的是对上这台机器的 grep，而不是想当然。实测三格（GNU grep 3.0 / Node 24）：
 *   `printf 'aa\\r\\n' | grep -c 'aa$'` = **1**、`grep -c 'aa\\r$'` = **0** —— 说明 grep 是把行尾 CR 丢了再去匹配的；
 *   裸 JS 里 `\\r` 本身就是行终止符，所以 `串$` 两边**本来就一致**（`'cc\\r\\n'.match(/cc$/gm)` = 1），
 *   真正会分岔的是 `串\\r` 这种写法：裸 JS 数出 1 枚而 grep 数出 0 枚 —— 摘掉行尾 CR 才对得上（㊶ 那格两向都有证人）。
 *   **边界要说清**：行**中**的孤立 CR 本函数照原样留着，而 JS 仍把它当换行、grep 当数据 —— 那一支不在口径内，
 *   真撞上 `x\\ry` 这种串时判据偏严（可能把「有」读成「没有」），不会偏松地放过死句。
 */
function rxCount(text, src, flags) {
  var s = String(text == null ? '' : text).replace(/\r(?=\n)/g, '').replace(/\r$/, '');
  try { return { n: (s.match(new RegExp(src, flags)) || []).length }; }
  catch (e) { return { n: 0, err: e.message }; }
}
/**
 * 纯函数核账入口（自测走这一支，不落盘也不联网）。
 * @param {{pages:Object<string,string>, pageList?:Array<string>, lineCountOf?:Function, trackedOf?:Function}} opts
 *
 * ⚠️ `pageList` 与下面两个都是**量具的接缝**，不是产品开关（队列 #195）：这一把尺的判据只该有一份，
 *   所以要问「台账那几页假如扫了会说什么」时，**必须把台账喂进这一支**，
 *   而不是另抄一份走针逻辑 —— 抄一份就会漂，漂了两边各自都自洽。默认仍是 `PAGES` 整页，行为不变。
 * @param {Object<string,number>} [opts.lineBase] 每一页那一片文本的**首行是盘上第几行**（1 基）。
 *   台账档只喂「最新那一段」那几行，报出来的号必须还是盘上的绝对号，否则人照着找过去是别的事。
 * @param {boolean} [opts.zeroPointerGuard] 「一枚都没认出来 = 最坏的绿」那一格。默认开；
 *   **台账档要关掉** —— 台账那一段合法地可以一枚指针都没有，拿卫生格去红它是每轮都来的假红。
 *   关掉之后那一格改成在 `stats` 里单独说一句（「只说明这段没写指针，不说明判据在跑」），
 *   §5 要的「一处都没扫到就单独说话」由台账档自己的「这一档没跑」那一格承担。
 */
function auditFiles(opts) {
  var pages = opts.pages || {};
  // 页名单：没给／给了个空数组／给了非数组，一律退回 PAGES —— 三种成因分开说，不塌成同一格（§2 #12）
  var pageListRaw = opts.pageList;
  var pageList = Array.isArray(pageListRaw) && pageListRaw.length ? pageListRaw : PAGES;
  var lineBaseRaw = opts.lineBase || {};
  // 只有明确给 `false` 才关；给别的（含读不出）一律当开着 —— 不知道 ≠ 可以不要这道卫生格（§2 #12）
  var zeroGuard = opts.zeroPointerGuard !== false;
  var lineCountOf = opts.lineCountOf || function () { return null; };
  var tracked = opts.trackedOf || function () { return { known: true, tracked: new Set() }; };

  var problems = [];
  var warnings = [];
  var ptrs = [];
  var unattributed = 0;

  // ①② 走针（围栏、盘上绝对号）共用 `collectSpans`，指针族与出口句族不再各抄一份
  var walk = collectSpans(pages, pageList, lineBaseRaw);
  var missingPages = walk.missing;
  walk.spans.forEach(function (rec) {
    var p = parseSpan(rec.span);
    if (!p) return;
    var file = p.file;
    if (!file) {                              // ④ 裸号按同行左侧最近的文件名归因
      var before = rec.L.slice(0, rec.idx);
      var last = null, mm;
      RE_FILE_TOKEN.lastIndex = 0;
      while ((mm = RE_FILE_TOKEN.exec(before)) !== null) last = mm[0];
      file = last;
    }
    if (!file) { unattributed++; return; }
    ptrs.push({
      page: rec.page, line: rec.line, file: file, num: p.line, bare: p.bare,
      code: isCode(file), masked: MASK.test(rec.L), raw: '`' + rec.span + '`'
    });
  });

  // ① 页读不出单独一格 —— 三页里少一页，剩下两页扫得再干净也不叫通过
  if (missingPages.length) {
    problems.push('活指针面读不出：' + missingPages.join(' / ')
      + ' —— 页没读回来时「0 条问题」只是没扫（§2 #12：不知道不许塌进通过）');
  }

  var codePtrs = ptrs.filter(function (p) { return p.code; });
  var needTrack = [];
  ptrs.forEach(function (p) {
    if (lineCountOf(p.file) == null && needTrack.indexOf(p.file) < 0) needTrack.push(p.file);
  });
  var tr = needTrack.length ? tracked(needTrack) : { known: true, tracked: new Set() };

  // ② 主判据：代码文件的行号被写死
  codePtrs.forEach(function (p) {
    if (p.masked) return;
    problems.push(p.page + ':' + p.line + ' 把代码指针 `' + p.file + ':' + p.num + '` 写死了，'
      + '同一行既没有出口句（现读／号不写死／grep -n 现读）也没有历史句（当时／按史实／已作废…）—— '
      + '它上面插进一行就漂，而漂了没有任何东西会红');
  });

  // ③④⑤ 目标的三种读数各占一格
  ptrs.forEach(function (p) {
    var lc = lineCountOf(p.file);
    if (lc != null) {
      if (p.num > lc) {
        problems.push(p.page + ':' + p.line + ' 指向 `' + p.file + ':' + p.num + '`，'
          + '而那一页只有 ' + lc + ' 行 —— 号越界（多半是目标被删短或指针打错）');
      }
      return;
    }
    if (!tr.known) {
      problems.push('`' + p.file + '` 盘上读不到，而 git 也答不出它跟没跟踪 —— 这一格读不出，'
        + '不许当成「在 `.gitignore` 区所以没事」（§2 #12）');
    } else if (tr.tracked.has(p.file)) {
      problems.push('`' + p.file + '` 是跟踪文件却读不到 —— 指针指向一个仓库里该有的东西，那是真断链');
    } else {
      warnings.push('`' + p.file + '` 不在跟踪名单里（`.gitignore` 区），换台机器读不到 —— 只告警不红，'
        + '口径同第 34 项对 `board.md` 那一格');
    }
  });

  // ⑤ 卫生：一枚都没认出来 = 正则或口径被整体改写，那是最坏的绿
  //    ⚠️ 台账档关掉这一格（那一段合法地可以没有指针），但关掉不等于闭嘴 —— 见下面 stats 那一行
  if (!ptrs.length && !missingPages.length && zeroGuard) {
    problems.push('活指针面（这一轮 ' + pageList.length + ' 页）里一枚 `文件:行号` 都没认出来（识别 ' + ptrs.length + ' 枚）—— '
      + '要么形状被整体改写、要么正则已经失效，这把尺从此扫不到东西（§2 #21）');
  }

  var stats = [
    '扫 ' + (pageList.length - missingPages.length) + '/' + pageList.length + ' 页',
    '识别指针 ' + ptrs.length + ' 枚（代码 ' + codePtrs.length + ' / 文档 ' + (ptrs.length - codePtrs.length) + '）',
    '写死未指出口 ' + codePtrs.filter(function (p) { return !p.masked; }).length + ' 枚',
    '裸号归因不到 ' + unattributed + ' 枚（只计数不判）'
  ];
  if (!ptrs.length && !missingPages.length && !zeroGuard) {
    stats.push('这一档里一枚指针都没有 —— **只说明这一段没写指针，不说明判据在跑**（台账档合法地可以没有，所以这一格不红）');
  }
  return {
    ok: problems.length === 0, problems: problems, warnings: warnings,
    stats: stats, ptrs: ptrs, unattributed: unattributed, codeCount: codePtrs.length
  };
}

/* ------------------------------------------------------------------ 出口句对账 */

/**
 * 出口句对账：把面里每一段「`grep … "串" 目标`」真的跑一遍口径，看它**认不认得回东西**。
 *
 * 与指针族共用 `collectSpans`（同一套围栏与绝对号规则），但判据是另一族，格子互不合并：
 *   承重（会红）：`wrong-file`（点名的文件里没有，别的跟踪文件里有 → 那条路指向错的门）／
 *                `absent`（全仓读不回 → 出口句本身是死的）／
 *                `target-absent`（点名的路径压根不在跟踪池里）／
 *                `anchor-shift`（`^` 打头，去掉锚同一句就在目标里 → 写法人跑不出东西）／
 *                `dollar-trailing`（`$` 收尾，去锚就在 —— 那一行尾部还有别的东西，锚把出口句钉死）／
 *                `zero-lie`（**只在开了 `assertZeroLive` 的闸内两面**：句子明说跑出 0，点名的目标今天却有 N 枚）／
 *                `pool-unknown`（git 读不出跟踪名单 → 这一格读不出，不许读成「都正常」）／
 *                `path-divergent`（把手的模式两通路不同义：花括号／单引号／反斜杠紧跟 `* ? [ { } ( )`
 *                —— 分家在「原生父进程 → MSYS2 那层命令行再解析」，判据见 `pathDivergent()`）。
 *   出声但不判：`placeholder`（`<真名>`／「关键字」/「…」是**留给人换的洞**）、
 *              `history-mask`（同行明说「当时／已作废」，按史实留着）、
 *              `zero-witness`（紧贴 span 的独立 0 ⇒ 这句的真值条件是「跑出 0」，面不再要求 ≥1 命中；
 *                目标读不到仍走 `target-absent`，不被这一格吞掉。批次 408／队列 #211）／
 *              `unsupported`／`bad-regex`（`-w`、`[[:alpha:]]`、JS 没有等价物的码型）、
 *              `pathspec-filter`（目标**清一色**是 git pathspec **排除**写法 `:!X`／`:(exclude)X`：这条命令没有可判的目标，
 *                于是既不按跟踪名单告警、也不判红，但枚数与落点留在这一格里 —— 批次 427／队列 #230。
 *                ⛔ 不是把这一族整个豁免：真未跟踪目标照旧告警，正控在自测第 54 格）、
 *              `pathspec-magic`（目标里混着**非排除**的 pathspec 魔块 `:(glob)`／`:/`／`:^`／`:./`／`:(icase)`／`:(literal)`：
 *                这些**指向真文件**而本尺不会展开它们 ⇒ 目标**清一色**是这一族时落这一格并出声，
 *                ⛔ 不许说成「没有可判的目标」；只要还有真目标，那枚照常判（hit／dead 照旧），只多一句告警 ——
 *                批次 428／队列 #231。判据只认盘上的形，见 `pathspecExclude()`）、
 *              `no-needle`／`no-target`／`multi-pattern`／`pattern-file`／`not-a-command`（拆不出唯一形状）。
 *  ⚠️ 命中数按**匹配次数**数（`grep` 打印的是行数，一条里两处命中这里算两枚）；本维度只判「有没有」，不判「几行」。
 *
 * @param {{pages:Object,pageList?:Array,lineBase?:Object,srcOf?:Function,poolOf?:Function,trackedOf?:Function,zeroExitGuard?:boolean,assertZeroLive?:boolean}} opts
 */
function auditExits(opts) {
  var pages = opts.pages || {};
  var pageListRaw = opts.pageList;
  var pageList = Array.isArray(pageListRaw) && pageListRaw.length ? pageListRaw : PAGES;
  var srcOf = opts.srcOf || function () { return null; };
  var poolOf = opts.poolOf || function () { return { known: false, files: [] }; };
  var tracked = opts.trackedOf || function () { return { known: true, tracked: new Set() }; };
  var zeroGuard = opts.zeroExitGuard !== false;
  // 闸内两面（整页档 + 台账最新段）开这一手：那里的负命中证人**今天就得是 0**，不是就算假话。
  // 历史面（全台账普查）关掉 —— 史实句「当时量到 0」后来被人修好了会变红，而台账不许回改（append-only）。
  var assertZeroLive = opts.assertZeroLive === true;

  var problems = [], warnings = [], rows = [], cells = {}, exits = [];
  var gripScanned = 0;                 // 形状拆得出、能进判据的 grep 把手枚数（两通路那一维的分母）
  function bump(k, row) { cells[k] = (cells[k] || 0) + 1; if (row) { exits.push(row); rows.push(k + ' ' + row.at); } }

  var walk = collectSpans(pages, pageList, opts.lineBase || {});
  var missingPages = walk.missing;
  if (missingPages.length) {
    problems.push('出口句面读不出：' + missingPages.join(' / ') + ' —— 页没读回来时「0 条死句」只是没扫（§2 #12）');
  }

  var pool = poolOf();
  var cache = {};
  function textOf(f) {
    if (!(f in cache)) cache[f] = srcOf(f);
    return cache[f];
  }
  function readFail(file) {                       // 目标读不到的三格，口径同指针族 ⑤
    var tr = tracked([file]);
    if (!tr.known) return { k: 'pool-unknown', msg: '目标 `' + file + '` 读不到，git 也答不出跟没跟踪 —— 这一格读不出' };
    if (tr.tracked.has(file)) return { k: 'target-absent', msg: '目标 `' + file + '` 在跟踪名单里却读不到（真断链）' };
    return { k: 'target-untracked', msg: '目标 `' + file + '` 不在跟踪名单里（`.gitignore` 区），换台机器读不到' };
  }
  function expand(tok) {                          // 目标可以是文件、目录、glob
    if (!pool.known) return null;
    if (tok.indexOf('*') < 0 && tok.slice(-1) !== '/') {
      return pool.files.indexOf(tok) >= 0 ? [tok] : [];
    }
    if (tok.indexOf('*') < 0) {
      var base = tok.slice(-1) === '/' ? tok : tok + '/';
      return pool.files.filter(function (f) { return f.indexOf(base) === 0; });
    }
    var rx = new RegExp('^' + tok.split('*').map(function (x) { return x.replace(/[.+^${}()|[\]\\]/g, '\\$&'); }).join('.*') + '$');
    return pool.files.filter(function (f) { return rx.test(f); });
  }

  walk.spans.forEach(function (rec) {
    var at = rec.page + ':' + rec.line;
    var spos = rec.L.indexOf(rec.span);                 // 取不到位置就当没有零证人，不拿 -1 去算窗口
    function zeroGap() { return spos >= 0 ? zeroWitnessGap(rec.L, spos, rec.span.length) : -1; }
    var g = parseGrep(rec.span);
    if (g.cell) { bump(g.cell, { at: at, span: rec.span, cell: g.cell }); return; }
    if (EXIT_HISTORY.test(rec.L)) { bump('history-mask', { at: at, span: rec.span, cell: 'history-mask' }); return; }
    // 洞可以开在**串**上，也可以开在**目标**上：`grep -n "<真名>" <文件>` 是模板，不是承诺 ——
    // 只查串的话，模板那一枚会掉进 `target-untracked` 告警，把「这一句压根没填」说成「换台机器读不到」。
    if (RE_PLACEHOLDER.test(g.needle) || g.targets.some(function (t) { return RE_PLACEHOLDER.test(t); })) {
      bump('placeholder', { at: at, span: rec.span, cell: 'placeholder', needle: g.needle, target: g.targets.join(' ') });
      return;
    }
    var t = grepToJs(g.needle, g.flags);
    if (!t.ok) { bump('unsupported', { at: at, span: rec.span, cell: 'unsupported', why: t.why }); return; }
    // 两通路同义那一维：放在翻译层之后、目标展开之前 —— 它只看模式形状，目标读不读得到都不该影响它
    gripScanned++;
    var pd = pathDivergent(g.needle);
    if (pd) {
      bump('path-divergent', { at: at, span: rec.span, cell: 'path-divergent', needle: g.needle, why: pd.join('／') });
      problems.push('出口句 ' + at + ' 的把手**两条通路不同义**（' + pd.join('／') + ' 会被 MSYS 那层命令行再解析改掉）：'
        + JSON.stringify(String(g.needle).slice(0, 40)) + ' —— 人抄终端与脚本 spawn 的读数不是同一本账');
    }

    var files = [], dead = [], poolBlind = false, magicOther = [];
    g.targets.forEach(function (tok) {
      if ((g.filters || []).indexOf(tok) >= 0) {
        // pathspec 魔块不是朴素路径，别拿跟踪名单判它；但**非排除**那一族是有目标的，不许咽掉（批次 428）
        if (!pathspecExclude(tok)) magicOther.push(tok);
        return;
      }
      var got = expand(tok);
      if (got === null) { poolBlind = true; return; }
      if (got.length) files = files.concat(got); else dead.push(tok);
    });
    if (poolBlind) {
      bump('pool-unknown', { at: at, span: rec.span, cell: 'pool-unknown', why: 'git 读不出跟踪名单，目录/glob 目标无从展开' });
      problems.push('出口句 ' + at + ' 的目标要按跟踪名单展开，而 git 答不出名单 —— 这一格读不出，不许读成「都正常」（§2 #12 三态）');
      return;
    }
    if (magicOther.length) {
      warnings.push('出口句 ' + at + ' 的目标里有本尺**不会展开**的 pathspec 魔块（非排除）：`' + magicOther.join(' ')
        + '` —— 这一枚没判，⛔ 不许读成「这条命令没有可判的目标」，更不许读成「都正常」（批次 428／队列 #231）');
    }
    // 目标**清一色**是排除写法：这条命令没有可判的目标，但信息不许静默丢掉（批次 427／队列 #230）。
    // ⛔ 不是把这一族整个豁免 —— 真未跟踪目标照旧告警，正控就在自测第 54 格里。
    // ⚠️ 混着**非排除**魔块时另走 `pathspec-magic`：那一格说的是「目标存在、本尺摊不开」，
    //    跟「压根没有可判目标」是两件事，压成一格就是替假话说话（批次 428／队列 #231）。
    if (!files.length && !dead.length && (g.filters || []).length) {
      var pfCell = magicOther.length ? 'pathspec-magic' : 'pathspec-filter';
      bump(pfCell, { at: at, span: rec.span, cell: pfCell, needle: g.needle, filters: g.filters.join(' ') });
      return;
    }
    if (!files.length && dead.length) {
      var why = readFail(dead[0]);
      var bad = { at: at, span: rec.span, cell: why.k, needle: g.needle, target: dead.join(' ') };
      if (why.k === 'target-untracked') {
        warnings.push('出口句 ' + at + ' ' + why.msg + ' —— 只告警不红，口径同第 34 项对 `board.md` 那一格');
        bump(why.k, bad); return;
      }
      problems.push('出口句 ' + at + ' ' + why.msg + '：`' + rec.span + '` 照着跑只会得到「没有这个文件」');
      bump(why.k, bad); return;
    }

    var total = 0, unread = [], readable = 0;
    files.forEach(function (f) {
      var s = textOf(f);
      if (s == null) { unread.push(f); return; }
      readable++;
      var r = rxCount(s, t.src, t.flags);
      if (r.err) { bump('bad-regex', { at: at, span: rec.span, cell: 'bad-regex', why: r.err }); return; }
      total += r.n;
    });
    // 点名的目标里有读不到的：那一格单独说（真断链会红、未跟踪只告警），**但剩下的照样判** ——
    // grep 自己就是这个行为：缺的那一个报 error，其余照搜。不许因为一枚读不到就整体交 absent。
    if (unread.length) {
      var seen = {};
      unread.forEach(function (f) {
        var w = readFail(f);
        if (seen[w.k]) return;
        seen[w.k] = 1;
        bump(w.k, { at: at, span: rec.span, cell: w.k, needle: g.needle, target: f });
        if (w.k === 'target-untracked') warnings.push('出口句 ' + at + ' ' + w.msg + ' —— 只告警不红，口径同第 34 项对 `board.md` 那一格');
        else problems.push('出口句 ' + at + ' ' + w.msg + '：`' + rec.span + '` 照着跑只会得到「没有这个文件」');
      });
      if (!readable) return;                     // 一个都读不到 → 上面那格已说尽，不再判命中
    }
    if (total > 0) {
      // 先问一句「这一枚是不是负命中证人」再判 hit：句子明说跑出 0，而盘上今天有 N 枚 ——
      // 判成 hit 等于替它说话（那句假话恰好被「至少命中 1」这条口径盖住，方向最坏）。
      var zg = zeroGap();
      if (zg >= 0) {
        var zrow = { at: at, span: rec.span, cell: 'zero-lie', n: total, gap: zg, needle: g.needle, target: g.targets.join(' ') };
        if (assertZeroLive) {
          problems.push('出口句 ' + at + ' 明说「跑出 0」，而点名的 `' + g.targets.join(' ') + '` 今天有 ' + total
            + ' 枚 —— 这一句在这一面上已经说不通（历史面走告警，口径同 `history-mask`）');
          bump('zero-lie', zrow); return;
        }
        warnings.push('出口句 ' + at + ' 说 0 而目标今天 ' + total + ' 枚 —— 史实句不回改，只出声（闸内那一面会红）');
        bump('zero-witness', { at: at, span: rec.span, cell: 'zero-witness', n: total, gap: zg, needle: g.needle });
        return;
      }
      bump('hit', { at: at, span: rec.span, cell: 'hit', n: total, dialect: t.dialect, target: files.join(' ') }); return;
    }

    // 0 命中 —— 先分清「这句本来就说 0」（负命中证人，尺的活是确认目标读得到，不是要求命中）
    // 与「这句把人带去一扇没有那玩意的门」（真死句）。判据缺前者时会把「我量到过 0」说成假阳性。
    if (zeroGap() >= 0) {
      bump('zero-witness', { at: at, span: rec.span, cell: 'zero-witness', n: 0, needle: g.needle, target: g.targets.join(' ') });
      return;
    }

    // 0 命中 —— 成因方向不同先拆开（上一发探针把「锚错」与「没这句」并成「死句」是错的）
    function relax(modNeedle) {                 // 去锚重跑：只在**同一份翻译层**上做，不另起口径
      var tt = grepToJs(modNeedle, g.flags);
      if (!tt.ok) return -1;
      var acc = 0;
      files.forEach(function (f) {
        var s = textOf(f);
        if (s == null) return;
        var r = rxCount(s, tt.src, tt.flags);
        if (!r.err) acc += r.n;
      });
      return acc;
    }
    if (g.needle.charAt(g.needle.length - 1) === '$') {
      var rd = relax(g.needle.slice(0, -1));
      if (rd > 0) {
        problems.push('出口句 ' + at + ' 的串以 `$` 收尾，而真身那一行尾部还有别的东西'
          + '（去掉行尾锚命中 ' + rd + ' 枚）—— 这句 `grep -n` 照着跑是 0 行，是**写法错**不是「没这句话」');
        bump('dollar-trailing', { at: at, span: rec.span, cell: 'dollar-trailing', n: rd });
        return;
      }
    }
    if (g.needle.charAt(0) === '^') {
      var rc = relax(g.needle.slice(1));
      if (rc > 0) {
        problems.push('出口句 ' + at + ' 的串以 `^` 打头，而真身在缩进后面（去锚命中 ' + rc + ' 枚）—— '
          + '这句 `grep -n` 照着跑是 0 行，是**写法错**不是「没这句话」');
        bump('anchor-shift', { at: at, span: rec.span, cell: 'anchor-shift', n: rc });
        return;
      }
    }
    var where = [];
    if (pool.known) {
      pool.files.forEach(function (f) {
        if (files.indexOf(f) >= 0 || f === rec.page) return;   // **本页自己不算「别的门」** —— 否则死句被自己的引文救活
        var s = textOf(f);
        if (s == null) return;
        var r = rxCount(s, t.src, t.flags);
        if (r.n > 0) where.push(f + '(' + r.n + ')');
      });
    }
    if (where.length) {
      problems.push('出口句 ' + at + ' 点名的 `' + g.targets.join(' ') + '` 里没有这枚串，它实在 ' + where.slice(0, 3).join(' ')
        + ' —— 这条出口句把人带去错的门');
      bump('wrong-file', { at: at, span: rec.span, cell: 'wrong-file', needle: g.needle, where: where.slice(0, 3) });
      return;
    }
    problems.push('出口句 ' + at + ' 全仓读不回（串 `' + g.needle.slice(0, 40) + '`，目标 ' + g.targets.join(' ')
      + '，方言 ' + t.dialect + '）—— 同行既没有历史句掩码也不是占位洞，这枚指针等于没有出口');
    bump('absent', { at: at, span: rec.span, cell: 'absent', needle: g.needle });
  });

  var judged = Object.keys(cells).reduce(function (a, k) { return a + cells[k]; }, 0);
  // 「认出来」要把 `not-a-command` 剔掉：整页 README 里几千枚反引号片段本来就不是命令，
  // 留着它们当证人，这一格就永远不会红（§2 #21 最坏的绿 —— 尺空心却报绿）。
  var recognized = judged - (cells['not-a-command'] || 0);
  if (!recognized && !missingPages.length && zeroGuard) {
    problems.push('出口句面（这一轮 ' + pageList.length + ' 页）里一枚 `grep -n …` 都没认出来 —— '
      + '要么形状被整体改写、要么解析已经失效，这把尺从此扫不到东西（§2 #21）');
  }
  // 两桶从**行**里数，不能拿 `cells` 那两张计数器当分桶：闸外那批「说 0 而目标今天有命中」落的是
  // `zero-witness`（带 n>0），只有闸内才改叫 `zero-lie` —— 按计数器分桶会把假话数成零证人（批次 408 自捉）。
  var zw = exits.filter(function (x) { return x.cell === 'zero-witness'; });
  var zl = exits.filter(function (x) { return x.cell === 'zero-lie'; });
  var zStill = zw.filter(function (x) { return !x.n; }).length;
  var zLie = zw.filter(function (x) { return x.n; }).length + zl.length;
  var stats = [
    '扫 ' + (pageList.length - missingPages.length) + '/' + pageList.length + ' 页',
    '识别出口句 ' + judged + ' 枚：' + (Object.keys(cells).sort().map(function (k) { return k + '=' + cells[k]; }).join(' ／ ') || '一枚都没认出来'),
    '会红格 wrong-file=' + (cells['wrong-file'] || 0) + '／absent=' + (cells['absent'] || 0)
      + '／target-absent=' + (cells['target-absent'] || 0) + '／anchor-shift=' + (cells['anchor-shift'] || 0)
      + '／dollar-trailing=' + (cells['dollar-trailing'] || 0) + '／zero-lie=' + (cells['zero-lie'] || 0)
      + '／pool-unknown=' + (cells['pool-unknown'] || 0)
      + '／path-divergent=' + (cells['path-divergent'] || 0),
    // 零证人那一格单独说一句：它把「这句本来就说 0」从「这句把人带去错的门」里摘出去，
    // 没有这句就分不清「豁免了多少」与「压根没扫到」（§2 #21 最坏的绿）
    '负命中证人 ' + (zw.length + zl.length) + ' 枚（说 0 且目标今天仍为 0 的 ' + zStill
      + ' 枚／说 0 而目标今天有命中的 ' + zLie + ' 枚 —— 后者在闸内判成 zero-lie 会红，史外面只出声）',
    // 两通路同义那一维（批次 423／队列 #226）：分母与分子都要印出来，光有「不同义 0 枚」分不清
    // 是「扫过了都同义」还是「压根没扫到」（§5 判据自指＝永远绿的空尺）
    '把手两通路面：进判据 ' + gripScanned + ' 枚／不同义 ' + (cells['path-divergent'] || 0)
      + ' 枚（成因只有三种：花括号／单引号／反斜杠紧跟 `* ? [ { } ( )`）'
  ];
  if (!gripScanned) {
    stats.push('把手两通路面这一档**一枚都没扫到** —— 单独说一句：只说明这一段没有可判的 grep 把手，'
      + '不说明判据在跑，更不许读成「两通路都同义」（§5）');
  }
  if (!recognized && !missingPages.length && !zeroGuard) {
    stats.push('这一档里一枚出口句都没有 —— **只说明这一段没写出口句，不说明判据在跑**（台账档合法地可以没有）');
  }
  return {
    ok: problems.length === 0, problems: problems, warnings: warnings, stats: stats,
    cells: cells, exits: exits, rows: rows
  };
}

/** 盘上真身：出口句的目标名单只取 git 跟踪件（`.gitignore` 区不在里，口径同头注 ① 对 `board.md` 的说法）。 */
function trackedPool() {
  var r = cp.spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', timeout: 15000 });
  if (r.error || r.status !== 0) return { known: false, files: [] };
  return { known: true, files: String(r.stdout || '').split('\0').filter(Boolean) };
}
function srcFromDisk(rel) {
  try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (e) { return null; }
}

/** 整页档实际扫哪些页 —— 地板三页 ∪ 全部 tracked 的文档页（扣掉走台账档的那两页）。
 *
 *  ⚠️ **名单从盘上算，不写死**：写死一份清单，下一轮新加的文档就悄悄在尺面外（这一族正是队列 #227 逮到的
 *  「门面那句 0 条只覆盖三页」）。名单读不出来时**退回地板**并单独报一格，⛔ 不许读成「仓库里没有文档」。
 *  ⚠️ 台账那两页**必须扣掉**：它们整页判会把历轮段里的旧把手全钉红（批次 424 实测整页判会红 14 枚
 *  path-divergent，全在历轮那一族），而扩面等于逼历史段改史 —— 那条路批次 390 走过一次，不再走。
 *  `poolRaw` 只给自测注入用；真跑一律现读 `trackedPool()`。 */
function docFace(poolRaw) {
  var pool = poolRaw || trackedPool();
  var ledgers = {};
  LEDGER_SECTIONS.forEach(function (s) { ledgers[s.page] = 1; });
  if (!pool || !pool.known) {
    return { list: PAGES.slice(), widened: false, state: 'pool-unknown', why: 'tracked 名单读不出' };
  }
  var extra = (pool.files || []).filter(function (p) {
    return DOC_PAGE_EXT.test(p) && !ledgers[p] && PAGES.indexOf(p) < 0;
  }).sort();
  if (!extra.length) {
    return { list: PAGES.slice(), widened: false, state: 'no-extra-doc', why: 'tracked 里没有台账之外的文档页' };
  }
  return { list: PAGES.concat(extra), widened: true, state: 'widened', why: '', extra: extra.length };
}

/** 出口句那一维在**盘上真面**上的读数：整页档 + 台账最新段，两档各跑一次（面与指针族完全同形）。
 *  台账档关掉「一枚都没认出来」那格卫生尺 —— 那一段合法地可以没有出口句（口径同指针族 ⑱）。
 *  两档都开 `assertZeroLive`：这一维只在这两面是**现行**的，「`grep …` **0 处**」在这里说 0 就得今天是 0
 *  （批次 408／队列 #211）；全台账历史面走 `auditExits` 直调，那一面关掉它、只出声成告警。 */
function auditExitFaces() {
  var face = docFace();
  var whole = auditExits({
    pages: readRealPages(face.list), pageList: face.list, srcOf: srcFromDisk,
    poolOf: trackedPool, trackedOf: trackedFromGit, zeroExitGuard: true, assertZeroLive: true
  });
  // 覆盖面必须自己出声：不印这一行，「会红 0 条」就会被读成「全仓文档都判过」（队列 #227 那一族）
  whole.stats.push('整页档那一面的宽度：地板 ' + PAGES.length + ' 页 ＋ 并进来的文档页 '
    + (face.extra || 0) + ' 页 ⇒ 共 ' + face.list.length + ' 页（' + face.state
    + (face.why ? '：' + face.why : '') + '）；台账那两页仍只判最新那一批的段');
  whole.face = face;
  var lr = auditLedger({});
  var pages = {}, lineBase = {}, list = [];
  lr.sections.forEach(function (s) {
    var all = srcFromDisk(s.page);
    if (all == null) return;                                  // 交 missing → 出口句那一族自己红一句
    pages[s.page] = String(all).split(/\r?\n/).slice(s.from - 1, s.to).join('\n');
    lineBase[s.page] = s.from; list.push(s.page);
  });
  if (!list.length) {
    // 段锚一页都没认到 → 这一档**没跑**。不许把它读成「台账里没有死句」，
    // 也不许让 pageList 空数组退回默认三面（那是把台账档偷偷换成整页档，口径就没了）。
    var notRun = {
      ok: false, problems: ['出口句台账档这一轮**没跑**：' + LEDGER_SECTIONS.map(function (s) { return s.page; }).join(' / ')
        + ' 一段都没认到 —— 不许读成「台账里没有死句」（§2 #21 最坏的绿）'],
      warnings: [], stats: ['台账档 0/' + LEDGER_SECTIONS.length + ' 页认到了段'], cells: {}, exits: [], rows: []
    };
    return {
      whole: whole, led: notRun, sections: lr.sections,
      problems: whole.problems.concat(notRun.problems),
      warnings: whole.warnings, ok: false
    };
  }
  var led = auditExits({
    pages: pages, pageList: list, lineBase: lineBase, srcOf: srcFromDisk,
    poolOf: trackedPool, trackedOf: trackedFromGit, zeroExitGuard: false, assertZeroLive: true
  });
  return {
    whole: whole, led: led, sections: lr.sections,
    problems: whole.problems.concat(led.problems),
    warnings: whole.warnings.concat(led.warnings),
    ok: whole.ok && led.ok
  };
}

function readRealPages(list) {
  var out = {};
  (Array.isArray(list) && list.length ? list : PAGES).forEach(function (p) {
    try { out[p] = fs.readFileSync(path.join(ROOT, p), 'utf8'); } catch (e) { /* 交 missing → 单独一格 */ }
  });
  return out;
}

/** 认「最新那一批的段」：返回 {start,end,title,count}（0 基、含头不含尾）；一段都认不出交 null。
 *
 *  ⚠️ 段锚**按页给**（`LEDGER_SECTIONS`），不许一律取第一个／最后一个 `### `：
 *    `HANDOVER.md` 的第一个 `### ` 是 `### 0.1`、最后一个是 `### 7.10`，两处都不是批次段 ——
 *    批次 390 的只读探针量过，一律取末段那一档会把 16 枚旧段读数当成"最新段的"抓进来。
 *  ⚠️ 「最新」按**盘上段序**认，前提是这一页 newest 在前（CHANGELOG 的 `### 批次 NNN` 与
 *    HANDOVER 的 `### 1.NN` 都是）。前提不成立时这一把尺会认错落点，所以 `auditLedger`
 *    把认出来的段题与行号区间**打印出来**给人对一眼 —— 那一眼是判据的一部分，不是装饰。
 *  ⚠️ 一段都认不出时交 `null`，**不许退回整页**：退回整页就把历史段整批抓红了（头注口径 ①）。
 */
function latestBatchSection(text, anchor) {
  var lines = String(text).split(/\r?\n/);
  var marks = [];
  for (var i = 0; i < lines.length; i++) { if (anchor.test(lines[i])) marks.push(i); }
  if (!marks.length) return null;
  return {
    start: marks[0],
    end: marks.length > 1 ? marks[1] : lines.length,
    title: lines[marks[0]].slice(0, 60),
    count: marks.length
  };
}

/** 台账档对账：只判 `LEDGER_SECTIONS` 那两页「最新那一批的段」，历史段一枚都不判。
 *  判据与整页档是**同一份**（都走 `auditFiles`），差别只在喂进去的文本与那两把接缝。
 *  @param {{readOf?:Function, lineCountOf?:Function, trackedOf?:Function}} opts 全部可注入，自测不落盘。
 */
function auditLedger(opts) {
  var readOf = opts.readOf || function (rel) {
    try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (e) { return null; }
  };
  var pages = {}, pageList = [], lineBase = {}, sections = [], unreadable = [];
  LEDGER_SECTIONS.forEach(function (spec) {
    var text = readOf(spec.page);
    if (text == null) { unreadable.push(spec.page + '（整页读不出来）'); return; }
    var sec = latestBatchSection(text, spec.anchor);
    if (!sec) {
      unreadable.push(spec.page + '（认不出「最新那一批的段」：段锚 ' + spec.anchor + ' 一段都没命中）');
      return;
    }
    pages[spec.page] = String(text).split(/\r?\n/).slice(sec.start, sec.end).join('\n');
    pageList.push(spec.page);
    lineBase[spec.page] = sec.start + 1;
    sections.push({ page: spec.page, title: sec.title, from: sec.start + 1, to: sec.end, matched: sec.count });
  });

  // ⚠️ 两页都认不出时**不许**把空名单交给 `auditFiles` —— 它会把空名单退回 `PAGES`（整页档），
  //    于是「台账档没跑」会伪装成「整页档跑过了」。这一格单独红（§2 #12：不知道 ≠ 没问题）。
  if (!pageList.length) {
    return {
      ok: false, sections: sections, unreadable: unreadable, ptrs: [], warnings: [], codeCount: 0, unattributed: 0,
      problems: ['台账档这一轮**没跑**：' + unreadable.join(' / ')
        + ' —— 段锚认不出时不许退回整页、也不许读成「台账里没有指针」（§2 #21 最坏的绿）'],
      stats: ['台账档 0/' + LEDGER_SECTIONS.length + ' 页认到了段']
    };
  }

  var res = auditFiles({
    pages: pages, pageList: pageList, lineBase: lineBase,
    zeroPointerGuard: false,
    lineCountOf: opts.lineCountOf || lineCountFromDisk,
    trackedOf: opts.trackedOf || trackedFromGit
  });
  // 认不出的那一页单独红，不许塌进「这一段没有指针」
  var problems = unreadable.map(function (u) {
    return '台账档这一页**没跑**：' + u + ' —— 不许读成「这一段没有指针」（§2 #21）';
  }).concat(res.problems);
  return {
    ok: problems.length === 0, problems: problems, warnings: res.warnings,
    stats: ['台账档 ' + sections.length + '/' + LEDGER_SECTIONS.length + ' 页认到了段'].concat(res.stats),
    ptrs: res.ptrs, sections: sections, unreadable: unreadable,
    codeCount: res.codeCount, unattributed: res.unattributed
  };
}

/* ------------------------------------------------------------------ 取证件名那一维 */

/** `.workbuddy/` 后面那一串就是件名。切断字符与反引号把手同一口径（`RE_SPAN` 也不吃这些字符）。 */
var EV_PREFIX = '.workbuddy/';
var EV_CUT = /[\s`"'()\[\]{}<>|,;:]/;
var EV_TAIL = /[.,;:!?_\-]$/;
// 并发条子那一枚：交卷后本就该不在场，点名它是纪律而不是承诺（批次 435 的清理档口同口径豁免）
var EV_CONVENTION = { 'main-active.stamp': 1 };

/** `.workbuddy/` 那一形：把手后面一直吃到切断字符。取数只许有这一份（§2 #18）—— 判定与「别段也点过名」那一遍共用它。 */
function evFlatNames(ln) {
  var out = [], at = 0;
  while (true) {
    var k = String(ln).indexOf(EV_PREFIX, at);
    if (k < 0) return out;
    at = k + 1;                        // 步进一格：重叠的 `.workbuddy/` 也要数到
    var j = k + EV_PREFIX.length, name = '';
    while (j < ln.length) {
      var ch = ln.charAt(j);
      if (EV_CUT.test(ch) || ch.codePointAt(0) >= 0x2e80) break;
      name += ch; j++;
    }
    out.push({ name: name, form: 'prefixed' });
  }
}

/** 裸名那一形：**反引号里整串**就是一枚带会话号的平文件名（`.workbuddy/` 省略不写）。
 *  只认整串，是为了不吃到 `tools/foo-1a2b3c4d.js` 这类仓内路径（那带斜杠，走别的一族）；
 *  会话号按 `[0-9a-f]{8}` 收，⛔ `\w{8}` —— 批次 483 探针实测拿 `\w{8}` 会把工具名读成证件名
 *  （`strip-comments.js` 那枚 `-comments` 正好 8 位）：最新 14 段窗口凭空多 1 枚「不在盘」，30 段窗口多 3 枚。 */
var EV_BARE_SPAN = /`([^`\n]+)`/g;
var EV_BARE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.\-]*-[0-9a-f]{8}\.(?:log|json|py|js|txt|md)$/;

function evBareNames(ln) {
  var out = [], m;
  EV_BARE_SPAN.lastIndex = 0;
  while ((m = EV_BARE_SPAN.exec(String(ln)))) {
    var s = m[1].trim();
    if (s.indexOf('/') >= 0 || s.indexOf('\\') >= 0) continue;
    if (EV_BARE_NAME.test(s) && out.indexOf(s) < 0) out.push(s);
  }
  return out;
}

/** 件名里那枚批次号 = 剥掉会话号与 8 位日期之后，**最左边**那枚 3～4 位数字段。
 *  实测形状：`e2e466c` 取 466（首枚孤零的 `2` 不足 3 位）、`t415-fix5687` 取 415、
 *  `status-9b9cc386.md` 与 `readme-facade-draft-20261204.md` 都取不到（会话号／日期不是批次号）。 */
function evBatchToken(name) {
  var stem = String(name).replace(/-[0-9a-f]{8}\./g, '.').replace(/\d{8}/g, ' ');
  var runs = stem.match(/\d{3,4}/g) || [];
  return runs.length ? parseInt(runs[0], 10) : null;
}

/** 段标题 → 身份那一轴的基准：本段批次号、本段日期那一天的区间（本地时区）。读不出的都交 `null`，⛔ 猜。
 *  ⚠️ 吃的是**整行标题**，不是 `latestBatchSection` 那枚截到 60 字的 `title` —— `HANDOVER.md` 的
 *     「（批次 483，队列 #294）」正好落在 60 字之后，拿截断串会整段读不出号（批次 483 现场量到）。
 *  ⚠️ `HANDOVER.md` 的段标题不带日期 ⇒ 退回复用 `CHANGELOG.md` 同号那一批的日期（`dateIndex`），
 *     取不到就落 `undated` 只出声，⛔ 拿今天顶上去。 */
function evCtx(heading, dateIndex) {
  var out = { batch: null, dayStart: null, dayEnd: null, why: [] };
  var m = String(heading).match(/批次\s*(\d{2,4})/);
  if (m) out.batch = parseInt(m[1], 10);
  else out.why.push('没有「批次 N」那一枚');
  var d = String(heading).match(/(\d{4})-(\d{2})-(\d{2})/)
    || (out.batch != null && dateIndex && dateIndex[out.batch] ? String(dateIndex[out.batch]).match(/(\d{4})-(\d{2})-(\d{2})/) : null);
  if (d) {
    var t = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), 0, 0, 0, 0);
    out.dayStart = t.getTime();
    out.dayEnd = out.dayStart + 86400000 - 1;
  } else out.why.push('没有日期（同号那批在 `CHANGELOG.md` 也查不到）');
  return out;
}

/** `CHANGELOG.md` → `{批次号: 'YYYY-MM-DD'}`：给不带日期的台账页（`HANDOVER.md`）借基准用。 */
function evDateIndex(text) {
  var out = {};
  String(text == null ? '' : text).split(/\r?\n/).forEach(function (l) {
    var m = l.match(/^### 批次 (\d{2,4}) · (\d{4}-\d{2}-\d{2})/);
    if (m && out[m[1]] == null) out[m[1]] = m[2];
  });
  return out;
}

/** 最新段**之外**那些段点过的件名（只用于「本轮在别批证件上落了盘」那一格，不参与任何别的判定）。 */
function evOtherNames(lines, start, end) {
  var out = {};
  for (var i = 0; i < lines.length; i++) {
    if (i >= start && i < end) continue;
    var j, flat = evFlatNames(lines[i]);
    for (j = 0; j < flat.length; j++) {
      var n = flat[j].name;
      if (n && n.indexOf('/') < 0) out[n] = (out[n] || 0) + 1;
    }
    var bare = evBareNames(lines[i]);
    for (j = 0; j < bare.length; j++) out[bare[j]] = (out[bare[j]] || 0) + 1;
  }
  return out;
}

/** 扫盘上 `.workbuddy/` 那一面 —— 文件与目录分开记账，读不到单独一态。
 *  ⚠️ 这一面**不是 git 跟踪面**（gitignore 的本地取证区），换台机器没有它是常态，
 *     所以读不出时只出声、不判红；但点名的枚数照样得数出来，不许塌进「都在场」（§2 #12）。 */
function evidenceFace() {
  var out = { state: 'ok', files: {}, dirs: {}, mtimes: {}, why: '' };
  var ents;
  try {
    ents = fs.readdirSync(path.join(ROOT, '.workbuddy'), { withFileTypes: true });
  } catch (e) {
    out.state = 'face-unreadable';
    out.why = String((e && e.code) || (e && e.message) || e);
    return out;
  }
  for (var i = 0; i < ents.length; i++) {
    if (ents[i].isFile()) out.files[ents[i].name] = 1;
    else if (ents[i].isDirectory()) out.dirs[ents[i].name] = 1;
  }
  // 身份那一轴（批次 483／队列 #294）要的是 mtime，不是名字：件被后来那一发改过，mtime 会说话，名字不会。
  // ⛔ 量不到时不许默认成「没改过」—— 落 `mtime-unreadable` 单独一格（§2 #12），它只出声、永不参与红。
  Object.keys(out.files).forEach(function (n) {
    try { out.mtimes[n] = fs.statSync(path.join(ROOT, '.workbuddy', n)).mtimeMs; } catch (e) { out.mtimes[n] = null; }
  });
  if (!Object.keys(out.files).length && !Object.keys(out.dirs).length) out.state = 'face-empty';
  return out;
}

/** 一批行 → 六格各占一格：在场／目录／泛指／约定／读不出／不在盘。
 *  ⛔ 六格不许压成两态：假红面实测「读不出」127 枚、「目录」120 枚、「泛指」28 枚，压成一格就全数当场变红。
 *  批次 483（队列 #294）在此之上加**身份两轴**（名字里的批次号 / 盘上 mtime 对该段日期），
 *  并把件名承诺扩到**裸名那一形**（反引号里整串就是 `xxx-<8位十六进制会话号>.<后缀>`）——
 *  批次 471 那三把刀登记成 `trap472A/B/C` 时，台账里**一个 `.workbuddy/` 前缀都没写**，旧那格压根没看见它。 */
function scanEvidence(lines, face, ctx) {
  ctx = ctx || {};
  var r = { tokens: 0, present: 0, dir: 0, glob: 0, convention: 0, unreadable: 0, unverifiable: 0, bare: 0,
    nameSelf: 0, nameOlder: 0, nameFuture: 0, nameNoTok: 0, nameNoBatch: 0,
    timeSame: 0, timeBefore: 0, timeAfter: 0, timeUndated: 0, timeUnreadable: 0, masked: 0,
    misnamed: [], occupied: [], gone: [] };

  /** 身份那一轴：只在「这确实是一枚件名承诺」之后才谈，且只在**盘上有这一枚**时谈时刻。
   *  不在盘那一格由 `gone` 负责（它自带改法），这里再红一次 = 同一故障两处各报。 */
  function identity(name, at, ln, present) {
    if (ctx.batch == null) { r.nameNoBatch++; return; }   // 段标题里那枚批次号读不出 ⇒ 单列，⛔ 不许当「本批的」
    var tok = evBatchToken(name), masked = EXIT_HISTORY.test(ln);
    if (masked) r.masked++;
    if (tok == null) r.nameNoTok++;
    else if (tok === ctx.batch) r.nameSelf++;
    else if (tok > ctx.batch) {
      r.nameFuture++;
      if (!masked) r.misnamed.push({ line: at, name: name, tok: tok });
    } else r.nameOlder++;
    if (!present) return;
    var mt = face && face.mtimes ? face.mtimes[name] : undefined;
    if (mt == null) { r.timeUnreadable++; return; }       // 量不到 mtime ⇒ 只出声，不许默认成「没动过」
    if (ctx.dayStart == null) { r.timeUndated++; return; }
    if (mt < ctx.dayStart) r.timeBefore++;
    else if (mt > ctx.dayEnd) r.timeAfter++;
    else {
      r.timeSame++;
      if (tok != null && tok < ctx.batch && ctx.citedElsewhere && ctx.citedElsewhere[name] && !masked) {
        r.occupied.push({ line: at, name: name, tok: tok });
      }
    }
  }

  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i], seen = {};
    var names = evFlatNames(ln), k;
    for (k = 0; k < names.length; k++) {
      var name = names[k].name, form = names[k].form;
      if (form === 'bare') r.bare++;
      r.tokens++;
      seen[name] = 1;
      if (!name || EV_TAIL.test(name)) { r.unreadable++; continue; }   // 被中文标点／句号／连字符切断 ⇒ 名读不出
      if (/[*?]/.test(name)) { r.glob++; continue; }                    // `t381-*` 这类泛指不是件名承诺
      if (!face) { r.unverifiable++; continue; }                        // 面读不出 ⇒ 单独一格，不许算在场也不算悬空
      var slash = name.indexOf('/');
      if (slash >= 0) {
        if (face.dirs[name.slice(0, slash)]) r.dir++; else r.unreadable++;   // 下一层路径要跟着这一层一起还原 ⇒ 读不出
        continue;
      }
      if (face.files[name]) { r.present++; identity(name, i + 1, ln, true); continue; }
      if (face.dirs[name] || EV_CONVENTION[name]) {
        if (face.dirs[name]) r.dir++; else r.convention++;
        continue;
      }
      r.gone.push({ line: i + 1, name: name, form: form });
      identity(name, i + 1, ln, false);
    }
    // 裸名形里**已被前缀形数过**的那些不重复记账（同一行两形并写是常见的「先给路径再简称」）
    var extra = evBareNames(ln);
    for (k = 0; k < extra.length; k++) {
      if (seen[extra[k]]) continue;
      r.tokens++; r.bare++; seen[extra[k]] = 1;
      if (!face) { r.unverifiable++; continue; }
      if (face.files[extra[k]]) { r.present++; identity(extra[k], i + 1, ln, true); continue; }
      if (EV_CONVENTION[extra[k]]) { r.convention++; continue; }
      r.gone.push({ line: i + 1, name: extra[k], form: 'bare' });
      identity(extra[k], i + 1, ln, false);
    }
  }
  return r;
}

/** 台账档那一维：只判「最新那一批的段」点名的取证件（段锚与 `auditLedger` 同一份，不另起第二把尺）。
 *  @param {{readOf?:Function, face?:{state:string,files:Object,dirs:Object,mtimes:Object}|null,
 *           statOf?:Function}} opts 全部可注入，自测不落盘。 */
function auditEvidence(opts) {
  opts = opts || {};
  var readOf = opts.readOf || function (rel) {
    try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (e) { return null; }
  };
  var face = opts.face === undefined ? evidenceFace() : opts.face;
  var faceOk = !!face && face.state === 'ok';
  // `HANDOVER.md` 的段标题不带日期，借 `CHANGELOG.md` 同号那批的日期当基准（取不到 ⇒ `undated` 只出声）
  var dateIndex = evDateIndex(readOf('CHANGELOG.md'));
  var sections = [], problems = [], warnings = [], gone = [], pages = 0, misnamed = [], occupied = [];
  var sum = { tokens: 0, present: 0, dir: 0, glob: 0, convention: 0, unreadable: 0, unverifiable: 0, bare: 0,
    nameSelf: 0, nameOlder: 0, nameFuture: 0, nameNoTok: 0, nameNoBatch: 0,
    timeSame: 0, timeBefore: 0, timeAfter: 0, timeUndated: 0, timeUnreadable: 0, masked: 0 };
  LEDGER_SECTIONS.forEach(function (spec) {
    var text = readOf(spec.page);
    if (text == null) {
      problems.push('取证件档这一页**没跑**：' + spec.page + ' 整页读不出来 —— 不许读成「这一段没有悬空件」（§2 #21 最坏的绿）');
      return;
    }
    var sec = latestBatchSection(text, spec.anchor);
    if (!sec) {
      problems.push('取证件档这一页**没跑**：段锚 ' + spec.anchor + ' 在 ' + spec.page + ' 一段都没命中 —— 认不出最新段时不许退回整页、也不许读成干净');
      return;
    }
    pages++;
    var all = String(text).split(/\r?\n/);
    var ctx = evCtx(all[sec.start], dateIndex);
    ctx.citedElsewhere = evOtherNames(all, sec.start, sec.end);
    var r = scanEvidence(all.slice(sec.start, sec.end), faceOk ? face : null, ctx);
    sections.push({ page: spec.page, title: sec.title, from: sec.start + 1, to: sec.end, tokens: r.tokens,
      batch: ctx.batch });
    Object.keys(sum).forEach(function (kk) { sum[kk] += r[kk]; });
    r.gone.forEach(function (g) { gone.push({ page: spec.page, line: sec.start + g.line, name: g.name, form: g.form }); });
    r.misnamed.forEach(function (g) { misnamed.push({ page: spec.page, line: sec.start + g.line, name: g.name, tok: g.tok, batch: ctx.batch }); });
    r.occupied.forEach(function (g) { occupied.push({ page: spec.page, line: sec.start + g.line, name: g.name, tok: g.tok, batch: ctx.batch }); });
    if (ctx.batch == null && r.tokens) {
      warnings.push(spec.page + ' 最新那一段的标题' + ctx.why.join('／')
        + ' —— 身份那一轴（名字对号 / mtime 对日）整段落 `no-section-batch`／`undated`，只出声不判红，⛔ 读成「名字都对得上」');
    }
  });
  gone.forEach(function (g) {
    problems.push('取证件 ' + g.page + ':' + g.line + ' 点名 `' + (g.form === 'bare' ? '' : '.workbuddy/') + g.name + '` —— 盘上没有这一枚。'
      + '改法只有两种：把这枚留在盘上（`npm run clean:workbuddy:dry` 的引用面认得它），或把那句话改成不点名（「当时那份 log」）');
  });
  misnamed.forEach(function (g) {
    problems.push('取证件 ' + g.page + ':' + g.line + ' 点名 `' + g.name + '` —— 名里那枚批次号 **' + g.tok + '** 排在**本段自己那一批（'
      + g.batch + '）之后**。本轮的刀占了后面批次的号，后面那一批按它自己的号写同名就会把这发读数**整份盖掉**'
      + '（批次 471 就这么撞过，472 那一段自己记了账：现读 `grep -n "证件事故" CHANGELOG.md`）。改法二选一：'
      + '拿本批次号重跑那一发（件名改成带 ' + g.batch + ' 的那一枚），或把那句写成历史句（带「当时／按史实」——同一份 `EXIT_HISTORY`，⛔ 另起第二份掩码）');
  });
  occupied.forEach(function (g) {
    problems.push('取证件 ' + g.page + ':' + g.line + ' 点名 `' + g.name + '` —— 名里是**别批**（' + g.tok + '）的号、'
      + '别批那一段也点过同名，而盘上 mtime 就在本段日期当天 ⇒ **本轮在同一枚别批证件上落了盘**，'
      + g.tok + ' 那一段那句「读数在这儿」读回来的已经不是它自己的东西。改法：本轮另起一枚带本批次号的件名（`…-'
      + g.batch + '-…`）重跑那一发，或把本段那句改成不点名');
  });
  if (!pages) {
    problems.push('取证件档这一轮**没跑**：' + LEDGER_SECTIONS.length + ' 页段锚一枚都没认出来 —— 两页都读不出时不许打印通过');
  }
  if (!faceOk) {
    warnings.push('`.workbuddy/` 那一面读不出／是空的（state=' + (face ? face.state : 'null')
      + (face && face.why ? '：' + face.why : '') + '），最新段点名的 ' + sum.tokens
      + ' 枚全落 unverifiable —— 只出声不判红（这一面是 gitignore 的本地取证区，换台机器没有它是常态），但「没有证人」不许读成「都在场」');
  }
  if (sum.timeAfter) {
    warnings.push('有 ' + sum.timeAfter + ' 枚件名的 mtime **晚于**本段日期 —— 可能是跨零点重跑，也可能确实被后一轮改过；'
      + '这一格只出声（拿它判红要逼人改史），要坐实就现读 `ls -l --time-style=+%F\\ %H:%M .workbuddy/<件名>`');
  }
  var stats = ['取证件档 ' + pages + '/' + LEDGER_SECTIONS.length + ' 页判了最新段',
    '枚数 ' + sum.tokens + '：在场 ' + sum.present + '／目录 ' + sum.dir + '／泛指 ' + sum.glob
      + '／约定 ' + sum.convention + '／读不出 ' + sum.unreadable + '／无证人 ' + sum.unverifiable + '／不在盘 ' + gone.length,
    '身份·名字：本批 ' + sum.nameSelf + '／别批 ' + sum.nameOlder + '／超前 ' + sum.nameFuture + '／无名 ' + sum.nameNoTok
      + '／段号读不出 ' + sum.nameNoBatch + '／历史句掩码 ' + sum.masked + '／裸名形 ' + sum.bare,
    '身份·时刻：当天 ' + sum.timeSame + '／早于本段日 ' + sum.timeBefore + '／晚于本段日 ' + sum.timeAfter
      + '／段日期读不出 ' + sum.timeUndated + '／mtime 量不到 ' + sum.timeUnreadable
      + '／跨批占用 ' + occupied.length + '／占了后面的号 ' + misnamed.length];
  if (faceOk && sum.present + gone.length === 0) {
    stats.push('这一段一枚可判件名都没扫到 —— **没扫到不等于都在场**（§5 空心绿那一格）');
  }
  return {
    ok: problems.length === 0, problems: problems, warnings: warnings, stats: stats,
    sections: sections, sum: sum, gone: gone, misnamed: misnamed, occupied: occupied,
    faceState: face ? face.state : 'null', faceOk: faceOk
  };
}

/* ------------------------------------------------------------------ 加粗读数那一维 */

/** 台账写「证人 `x.txt`，读数 **N**」时，那枚 N 常常**压根不在 x 里**。
 *
 *  批次 526（队列 #337）立这一把的来由：登记腿自己当场中了两枚 ——
 *  ① `CHANGELOG.md` 批次 525 段「这把尺自己的尺面」写 problems **0**，而它点名的那份证人
 *     全文 **853 字节／3 行**、一个字符 `0` 都没有；② 交接板 #337 行写表行数 **241**，
 *     真数 **202**，那枚 241 是 `execSync` 经 cmd.exe 把 `grep -c '^| #'` 的模式当管道切开后
 *     **成功返回**的读数。两枚都躺在「套件全绿」的那一轮里（`npm test` 各 EXIT=0）。
 *  三族在册尺都不比这件事：第 43 项比**出口句跑不跑得到**、取证件那一维比**件名在不在盘上**、
 *  第 25 项比**表格结构**（`grep -ln "证人" tools/*.js` 现读 26 份，逐份看完 —— 全域命中清单见
 *  `--boldnum` 那一发打印的整档名册）。
 *  ⚠️ 射程边界（写出来才不算又一把空尺）：本尺只证「这枚数在证人字面里找不找得到」，
 *     **不证「数取自证人的哪一行」**。登记腿那枚 **11**（真值 17）在证人里确实找得到（它是
 *     CHANGELOG 那一面的分账数），本尺认它「对上」—— 「锚点吃到了第一个命中而不是汇总」那一形
 *     今天仍没有尺盯着，已在 #337 行里单独留名。
 *  ⛔ 判据不许压成两态（§2 #12）：`对上-硬`／`对上-薄`／`嵌在长数字里`／`0 命中-有口径`／
 *     `0 命中-裸说`／`证人不在盘`／`句段抽不出数` 各占一格。落尺那一发整档名册可比对 346 枚，
 *     「对上」298 枚里 **187 枚是一位数**（`**0**`／`**2**` 在任意证人里几乎必然出现）——
 *     把它们与硬对上并成一格，这把尺就是自己造出来的那枚假绿；两枚数都现读 `node tools/audit-live-pointers.js --boldnum`。
 */
var BN_BOLD = /\*\*([^*]{1,24}?)\*\*/g;
var BN_CITE = /证人|取证|出处/;
// 取数口径：句子里写明「这枚数是数／量／读／印回来的」，或写明单位（字节／行数／枚／次…），
// 或写明「现读」（§7.11 的出口句那一族 —— 作者当场把口径交出去，只是没落件名）。
// 这类 0 命中**只报不判** —— 数是从证人里算出来的（证人印的是 `2535679`，台账写的是 `2 535 679`；
// 证人印的是逐行，台账写的是「共 1504 行」），口径换了数就变，判红等于逼作者改史。
// ⚠️ `现读` 必须在册：`上限 **12000** 字，尺现读 \`grep -n …\`` 那一形说的是**常量**，
//    证人（一份 .txt 取证件）里天然没有它，缺这一项就会把合规写法判成裸说。
var BN_KOU = /数[出来]?|行数|列数|字数|字节|命中|枚|项|次|计数|统计|测得|量到|量过|量回|读[回来到]|印了|扫到|逐份|逐枚|逐行|现读|对账|窗口|长度|退出码|EXIT/;
var BN_EXT = /\.(?:txt|log|md|js|json|py|cjs|out|csv|html|pdf)$/i;

function bnNorm(s) { return String(s).replace(/\s+/g, ''); }
function bnDigits(s) { return String(s).replace(/\D/g, '').length; }
function bnIsNum(s) { return /^\d[\d\s,.]{0,12}$/.test(s) && /\d/.test(s); }
/** 独立成词那一形：`**182**` 不许靠证人里的 `201820` 算对上（自测 ⑧ 钉这一手）。 */
function bnRx(num) {
  return new RegExp('(^|\\D)' + String(num).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|\\D)');
}

/** 一批行 → 七格各占一格。件名那一族**复用 `evFlatNames`／`evBareNames`**（§2 #18：取数只许有一份），
 *  只有「读正文」这一手是本维新加的。
 *  @param {string[]} lines @param {(rel:string)=>string|null} bodyOf 注入式读正文（自测不落盘） */
function scanBoldNums(lines, bodyOf) {
  var r = { lines: lines.length, cited: 0, names: 0, live: 0, absent: 0, checked: 0,
    hard: 0, thin: 0, embedded: 0, missKou: 0, missBare: 0, missMask: 0, noSeg: 0, noWitness: 0, hits: [] };
  for (var i = 0; i < lines.length; i++) {
    var ln = String(lines[i]);
    if (!BN_CITE.test(ln)) continue;
    r.cited++;
    var names = [], k;
    var pre = evFlatNames(ln);
    for (k = 0; k < pre.length; k++) if (pre[k].name && !EV_TAIL.test(pre[k].name)) names.push(pre[k].name);
    var bare = evBareNames(ln);
    for (k = 0; k < bare.length; k++) if (names.indexOf(bare[k]) < 0) names.push(bare[k]);
    names = names.filter(function (n) { return BN_EXT.test(n); });
    var live = [];
    names.forEach(function (n) {
      r.names++;
      var body = bodyOf(n);
      if (typeof body !== 'string' || !body) { r.absent++; return; }
      r.live++;
      live.push({ p: n, body: bnNorm(body) });
    });
    var segs = ln.split(/[；。]/), got = 0;
    for (k = 0; k < segs.length; k++) {
      var s = segs[k];
      if (!BN_CITE.test(s)) continue;
      var nums = [];
      BN_BOLD.lastIndex = 0;
      var m;
      while ((m = BN_BOLD.exec(s))) if (bnIsNum(m[1])) nums.push(m[1]);
      if (!nums.length) continue;
      got++;
      if (!live.length) { r.noWitness++; continue; }
      for (var j = 0; j < nums.length; j++) {
        var nn = bnNorm(nums[j]), d = bnDigits(nn);
        r.checked++;
        var loose = live.some(function (w) { return w.body.indexOf(nn) >= 0; });
        var stand = live.some(function (w) { return bnRx(nn).test(w.body); });
        var kou = BN_KOU.test(s), masked = EXIT_HISTORY.test(s);
        var cell;
        // ⚠️ 位数只削弱**对上**那一侧的证据力（`**0**` 在任何证人里几乎必然出现），
        //    它不改变**盘上没有**这个事实 —— 本维立案那枚 `problems **0**` 正是一位数，
        //    拿位数把它降级成「算不上没对上」，等于把尺的靶子自己擦掉。
        if (!loose) cell = kou ? 'miss-kou' : (masked ? 'miss-masked' : 'miss-bare');
        else if (!stand) cell = 'embedded';
        else if (d <= 1) cell = 'thin';
        else cell = 'hard';
        // ⚠️ 每一格都要有人记账，⛔ 让 masked 那一格掉进「谁都不数」——
        //    第一发就犯过：板 #337 行那枚 `**17**`（写在历史句里）分类成 miss-masked 后整枚蒸发，
        //    读数从 7 枚缩成 6 枚而尺面一句没说（§2 #12 的机器版）。
        if (cell === 'hard') r.hard++;
        else if (cell === 'thin') r.thin++;
        else if (cell === 'embedded') r.embedded++;
        else if (cell === 'miss-kou') r.missKou++;
        else if (cell === 'miss-bare') r.missBare++;
        else if (cell === 'miss-masked') r.missMask++;
        if (cell !== 'hard' && cell !== 'thin') {
          r.hits.push({ line: i + 1, cell: cell, num: nums[j], digits: d, kou: kou, masked: masked,
            seg: bnCtx(s), witnesses: live.map(function (w) { return w.p; }) });
        }
      }
    }
    if (!got) r.noSeg++;
  }
  return r;
}

/** 打印用的句段摘录：掐头去尾只留 96 字，⛔ 把整行抄进红名（台账一行两千字，红名读不动就等于没报）。 */
function bnCtx(s) { return String(s).replace(/\s+/g, ' ').trim().slice(0, 96); }

/** 交接板「本轮新写的那一行」= 号最大的那一枚 `^| #NNN |`。⛔ 另起一把方向尺 —— 表结构归第 25 项／i3。
 *  @returns {{line:string,id:number,n:number}|null} 读不出交 null，由调用方单列一格（不许塌进「板干净」） */
function bnBoardRow(text) {
  var best = null;
  String(text == null ? '' : text).split(/\r?\n/).forEach(function (s, i) {
    var m = /^\|\s*#(\d{2,4})\s*\|/.exec(s);
    if (!m) return;
    var id = parseInt(m[1], 10);
    if (!best || id > best.id) best = { line: s, id: id, n: i + 1 };
  });
  return best;
}

/** 真跑那一面：两页台账的**最新段**（与 `auditEvidence` 同一把段锚）+ 交接板**最新那一行**。
 *  ⚠️ 判红只吃这一小片（同第 56 项「只判本轮新写行」）—— 整档那 17 枚 0 命中全在历史面，
 *     拿它判红等于逼每一轮回头改史（批次 390 走过一次，不再走）；整档只出名册（`--boldnum`）。
 *  @param {{readOf?:Function, bodyOf?:Function, boardOf?:Function}} opts 全可注入，自测不落盘。 */
function boldNumberFace(opts) {
  opts = opts || {};
  var readOf = opts.readOf || function (rel) {
    try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (e) { return null; }
  };
  var bodyOf = opts.bodyOf || function (name) {
    try { return fs.readFileSync(path.join(ROOT, EV_PREFIX + name), 'utf8'); } catch (e) { return null; }
  };
  var boardOf = opts.boardOf || function () { return readOf('.workbuddy/partners/board.md'); };
  var scopes = [], problems = [], warnings = [], stats = [];
  var sum = { cited: 0, names: 0, live: 0, absent: 0, checked: 0, hard: 0, thin: 0, embedded: 0,
    missKou: 0, missBare: 0, missMask: 0, noSeg: 0, noWitness: 0 };
  LEDGER_SECTIONS.forEach(function (spec) {
    var text = readOf(spec.page);
    if (text == null) {
      problems.push('加粗读数档这一页**没跑**：' + spec.page + ' 整页读不出来 —— 不许读成「这一段没有裸说的数」（§2 #21 最坏的绿）');
      return;
    }
    var sec = latestBatchSection(text, spec.anchor);
    if (!sec) {
      problems.push('加粗读数档这一页**没跑**：段锚 ' + spec.anchor + ' 在 ' + spec.page + ' 一段都没命中 —— 认不出最新段时不许退回整页、也不许读成干净');
      return;
    }
    var lines = String(text).split(/\r?\n/).slice(sec.start, sec.end);
    var r = scanBoldNums(lines, bodyOf);
    Object.keys(sum).forEach(function (kk) { sum[kk] += r[kk]; });
    scopes.push({ page: spec.page, kind: 'ledger', title: sec.title, from: sec.start + 1, to: sec.end, r: r });
    r.hits.forEach(function (h) {
      if (h.cell !== 'miss-bare') return;
      problems.push('加粗读数 ' + spec.page + ':' + (sec.start + h.line) + ' 写 **' + h.num + '** —— 同一句点名的证人（'
        + h.witnesses.map(function (w) { return EV_PREFIX + w; }).join('／')
        + '）全文里独立成词扫不到这枚数，而句子里既没写**取数口径**（数／行数／字节／命中／读回…）也不是历史句（当时／按史实）。\n      '
        + '句段：…' + h.seg + '…\n      改法三选一：①把证人里那枚真数抄上（现读那一发，⛔ 手敲）；②写明它是**算出来的**（「证人全文 **3 行**、数出来 **17** 枚」）；'
        + '③写成历史句（带「当时／按史实」，同一份 `EXIT_HISTORY`，⛔ 另起第二份掩码）。⛔ 把证人名删掉灭红 —— 那是把出处换成没有出处');
    });
  });
  var boardText = boardOf();
  if (boardText == null) {
    warnings.push('交接板读不出来（state=absent）—— 板那一行整段没量，只出声不判红（这一面是 gitignore 的本地交接区），但「没量」不许读成「干净」');
    scopes.push({ page: '.workbuddy/partners/board.md', kind: 'board', unreadable: true });
  } else {
    var row = bnBoardRow(boardText);
    if (!row) {
      warnings.push('交接板认不出一枚 `^| #NNN |` 行 —— 板那一档**没跑**，单独占一格，⛔ 读成「板没有裸数的行」');
      scopes.push({ page: '.workbuddy/partners/board.md', kind: 'board', unreadable: true });
    } else {
      var rb = scanBoldNums([row.line], bodyOf);
      Object.keys(sum).forEach(function (kk) { sum[kk] += rb[kk]; });
      scopes.push({ page: '.workbuddy/partners/board.md', kind: 'board', from: row.n, to: row.n, id: row.id, r: rb });
      rb.hits.forEach(function (h) {
        if (h.cell !== 'miss-bare') return;
        problems.push('加粗读数 板#' + row.id + ':' + row.n + ' 写 **' + h.num + '** —— 同一句点名的证人（'
          + h.witnesses.map(function (w) { return EV_PREFIX + w; }).join('／')
          + '）全文里独立成词扫不到这枚数，句子里既没写取数口径也不是历史句 —— 这一格正是**登记腿最爱踩的那一处**（本轮 #337 的 **241** 就长这样：`execSync` 走 cmd.exe 把模式当管道切开，命令成功、数却是错的）。\n      '
          + '改法同台账那一发；⛔ 拿 `execSync` 的读数当盘证，取数一律走纯 Node 现数或 bash 现读');
      });
    }
  }
  if (!scopes.length) {
    problems.push('加粗读数档这一轮**一枚靶子都没判到**（' + LEDGER_SECTIONS.length + ' 页台账段 + 板一行全没跑成）—— 两把接缝都漂时不许打印通过');
  }
  if (sum.checked) {
    if (sum.thin > sum.hard) {
      warnings.push('可比对 ' + sum.checked + ' 枚里「对上」靠一位数撞上的有 ' + sum.thin + ' 枚、硬对上只有 ' + sum.hard
        + ' 枚 —— 这一档的「对上」当不得真（`**0**` 在任何证人里几乎必然出现），⛔ 拿它读成「读数都有盘证」');
    }
    if (sum.absent) {
      warnings.push('有 ' + sum.absent + ' 枚证人不在盘上（件被后续轮清掉了）—— 那些行的数**无从比对**，只出声（历史面常态）');
    }
  }
  stats.push('加粗读数档 ' + scopes.length + ' 档判了本轮面（台账 ' + LEDGER_SECTIONS.length + ' 页最新段 + 板最新一行）');
  stats.push('可比对 ' + sum.checked + ' 枚 → 硬对上 ' + sum.hard + '／薄对上(1 位数) ' + sum.thin + '／嵌在长数字里 ' + sum.embedded
    + '／0 命中有口径 ' + sum.missKou + '／0 命中历史句 ' + sum.missMask + '／0 命中裸说（会红） ' + sum.missBare);
  stats.push('证人：件名 ' + sum.names + ' 枚／在盘 ' + sum.live + '／不在盘 ' + sum.absent
    + '／带证人的行里抽不出一枚数 ' + sum.noSeg + ' 行／句段有数而证人全不在盘 ' + sum.noWitness + ' 枚');
  if (!sum.checked) {
    warnings.push('加粗读数这一轮**一枚可比对的数都没扫到**（提到证人 ' + sum.cited + ' 行／句段里抽不出加粗数 '
      + sum.noSeg + ' 行／句段有数而证人全不在盘 ' + sum.noWitness + ' 枚）—— 判据在跑但靶子为空，'
      + '⛔ 不许把这轮的绿读成「台账里的数都有盘证」（§5 判据自指＝永远绿的空尺）');
  }
  return {
    ok: problems.length === 0, problems: problems, warnings: warnings, stats: stats,
    scopes: scopes, sum: sum, cells: { hard: sum.hard, thin: sum.thin, embedded: sum.embedded,
      missKou: sum.missKou, missBare: sum.missBare }
  };
}

/** 整档那一名册：把三档台账**全文**（不是最新段）跑一遍，只出数，⛔ 永不进退出码。
 *  这一发存在的理由：判据只吃本轮面，历史面那 19 枚就一直没人印过；「没有尺盯着」这句话
 *  要能被证伪，得先有一张全量的清单躺在盘上（§1.0 登记队列任务的规矩）。
 *  ⚠️ 三态各占一格：名册有枚／一枚都没有／整页读不回 —— 后两态措辞不同，⛔ 读不回塌进「名册 0 枚」。 */
function boldNumRoster(opts) {
  opts = opts || {};
  var readOf = opts.readOf || function (rel) {
    try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (e) { return null; }
  };
  var bodyOf = opts.bodyOf || function (name) {
    try { return fs.readFileSync(path.join(ROOT, EV_PREFIX + name), 'utf8'); } catch (e) { return null; }
  };
  var pages = ['CHANGELOG.md', 'HANDOVER.md', '.workbuddy/partners/board.md'];
  var rows = [], unreadable = [], perFile = {};
  pages.forEach(function (p) {
    var text = readOf(p);
    if (text == null) { unreadable.push(p); return; }
    var r = scanBoldNums(String(text).split(/\r?\n/), bodyOf);
    perFile[p] = r;
    r.hits.forEach(function (h) { rows.push({ page: p, line: h.line, cell: h.cell, num: h.num, digits: h.digits, seg: h.seg }); });
  });
  var lines = [];
  if (unreadable.length) {
    lines.push('读不回：' + unreadable.join('／') + ' —— 单独占一格，⛔ 不许读成「那一页没有裸说的数」（§2 #12）');
  }
  if (!rows.length) {
    lines.push('名册 0 枚 —— 只说明这一档今天没量到「证人对不上的加粗数」，'
      + '⛔ 不说明名册在跑，更不许读成「台账里的数都有盘证」（§5 判据自指＝永远绿的空尺）');
  } else {
    var t = { 'miss-bare': 0, 'miss-kou': 0, 'miss-masked': 0, embedded: 0 };
    rows.forEach(function (x) { if (t[x.cell] != null) t[x.cell]++; });
    lines.push('名册 ' + rows.length + ' 枚（本轮会红 ' + t['miss-bare'] + ' 枚／有口径只报 ' + t['miss-kou']
      + ' 枚／历史句掩码 ' + t['miss-masked'] + ' 枚／嵌在长数字里 ' + t.embedded
      + ' 枚）—— 除「会红」那一格外，其余' + (rows.length - t['miss-bare']) + ' 枚**都不进退出码**，逐轮回改只会逼人改史');
  }
  return { rows: rows, unreadable: unreadable, perFile: perFile, lines: lines };
}



/* ------------------------------------------------------------------ 自测 */

/** 干净夹具：一枚带出口句的代码指针、一枚历史句的代码指针、一枚文档指针（越界也不判）、
 *  一枚裸号（归因到代码文件，同行有掩码词）、一枚围栏里的诱饵、一枚归因不到的裸号。 */
function cleanFixture() {
  return {
    'AGENTS.md': [
      '# 工序',
      '',
      '- 号现读 `grep -n _mirrorConsoleLine src/page/30-log.js`，别抄盘上那个数。',
      '- 批次 309 起改用引句锚，不再写行号（`src/page/30-log.js:416` 是**当时**的读数，号如今早漂了）。',
      '- 台账 `notes/field-218-reload-needle.md:163` 那对数是**当时**量的（文档指针不在这把尺的判据里）。',
      '- 同一行里 `tools/check.js:7660` 与裸的 `:7661` 都写明按史实。',
      '',
      '```',
      '围栏里的命令实录：`src/page/30-log.js:99999`',
      '```',
      '',
      '- 光秃秃一枚 `:123`，这一行没有任何文件名，归因不到就不判。',
      ''
    ].join('\n'),
    'tools/README.md': '| `audit-live-pointers.js` | 出口句写在这里：号现读 `tools/check.js` |\n',
    'src/page/README.md': '本段方法 `src/page/30-log.js:12` 号不写死，现读即可。\n'
  };
}

/** 行数表：只给夹具里点名的那几枚目标；缺的交 null（读不到）。 */
function fakeLineCount(extra) {
  var map = {
    'src/page/30-log.js': 422,
    'notes/field-218-reload-needle.md': 301,
    'tools/check.js': 7825,
    'src/page/README.md': 347
  };
  Object.keys(extra || {}).forEach(function (k) { map[k] = extra[k]; });
  return function (f) { return Object.prototype.hasOwnProperty.call(map, f) ? map[f] : null; };
}
function fakeTracked(setArr) {
  var s = new Set(setArr || []);
  return function () { return { known: true, tracked: s }; };
}

function runSelfTest() {
  var cases = [];
  var okAll = true;
  function record(label, cond, detail) {
    cases.push({ label: label, pass: !!cond, detail: detail || '' });
    if (!cond) okAll = false;
  }
  function run(docs, lineCountOf, trackedOf) {
    return auditFiles({
      pages: docs,
      lineCountOf: lineCountOf || fakeLineCount(),
      trackedOf: trackedOf || fakeTracked([])
    });
  }
  function swap(from, to) {
    var out = {};
    Object.keys(cleanFixture()).forEach(function (k) { out[k] = String(cleanFixture()[k]).split(from).join(to); });
    return out;
  }

  var clean = run(cleanFixture());
  record('①干净夹具 0 条问题，且识别到 5 枚指针（代码 4 / 文档 1；围栏那枚与归因不到的裸号都不进）',
    clean.ok && clean.ptrs.length === 5 && clean.codeCount === 4 && !clean.warnings.length
      && clean.ptrs.some(function (p) { return p.bare && p.file === 'tools/check.js' && p.num === 7661; }),
    clean.problems.join(' | ') + ' / n=' + clean.ptrs.length + ' code=' + clean.codeCount
      + ' ' + clean.ptrs.map(function (p) { return p.page + ':' + p.line + '=' + p.file + ':' + p.num; }).join(' '));

  var naked = run(swap('号不写死，现读即可', '实测过，就这样'));
  record('②代码指针同行只剩「实测」→ 要红（「实测／现场／量过」一律不算掩码，否则这把尺空心）',
    !naked.ok && naked.problems.length === 1 && /写死了/.test(naked.problems[0])
      && /src\/page\/README\.md:1/.test(naked.problems[0]),
    naked.problems.join(' | '));

  var back = run(swap('号不写死，现读即可', '号不写死'));
  record('③只留「号不写死」三个字 → 不红，证明出口句那一手独立承重',
    back.ok && back.problems.length === 0, back.problems.join(' | '));

  var hist = run(swap('是**当时**的读数，号如今早漂了', '是今天的读数'));
  record('④历史句摘成「是今天的读数」→ 那一枚当场红（掩码词真在承重，不是装饰）',
    !hist.ok && hist.problems.length === 1 && /写死了/.test(hist.problems[0])
      && /AGENTS\.md:4/.test(hist.problems[0]),
    hist.problems.join(' | '));

  var docOnly = run({
    'AGENTS.md': '- 台账 `notes/field-218-reload-needle.md:999999` 那句按史实留着，号早漂。\n',
    'tools/README.md': 'x\n', 'src/page/README.md': 'y\n'
  });
  record('⑤文档目标的裸行号（还是越界的号）→ 只进「越界」一格，**不判写死**（跨族阴性对照：② 那族误报就栽在把文档指针拖进来）',
    !docOnly.ok && docOnly.problems.length === 1 && /越界/.test(docOnly.problems[0])
      && !/写死了/.test(docOnly.problems[0]) && docOnly.codeCount === 0,
    docOnly.problems.join(' | '));

  var untracked = run({
    'AGENTS.md': '- 现场台账 `notes/dead-226.md:12` 那格按史实留着。\n',
    'tools/README.md': 'x\n', 'src/page/README.md': 'y\n'
  }, fakeLineCount(), fakeTracked([]));
  record('⑥目标读不到 + **未跟踪**（`.gitignore` 区）→ 只告警不红（换台机器不许假红）',
    untracked.ok && untracked.problems.length === 0 && untracked.warnings.length === 1,
    '红=' + untracked.problems.join(' | ') + ' 告警=' + untracked.warnings.join(' | '));

  var broken = run({
    'AGENTS.md': '- 工具 `tools/ghost-tool.js:12` 号现读。\n',
    'tools/README.md': 'x\n', 'src/page/README.md': 'y\n'
  }, fakeLineCount(), fakeTracked(['tools/ghost-tool.js']));
  record('⑦目标读不到 + **已跟踪** → 红「真断链」，不许塌进⑥那格告警',
    !broken.ok && broken.problems.length === 1 && /真断链/.test(broken.problems[0]),
    broken.problems.join(' | ') + ' 告警=' + broken.warnings.join(' | '));

  var gitBlind = run({
    'AGENTS.md': '- 工具 `tools/ghost-tool.js:12` 号现读。\n',
    'tools/README.md': 'x\n', 'src/page/README.md': 'y\n'
  }, fakeLineCount(), function () { return { known: false, tracked: new Set() }; });
  record('⑧目标读不到 + **git 读不出** → 单独红「这一格读不出」，三态不许压成两态',
    !gitBlind.ok && gitBlind.problems.length === 1 && /git 也答不出/.test(gitBlind.problems[0]),
    gitBlind.problems.join(' | '));

  var empty = run({ 'AGENTS.md': '# 这一页把指针全改成了说法，一枚都没有\n', 'tools/README.md': 'x\n', 'src/page/README.md': 'y\n' });
  record('⑨一处指针都扫不到 → 要红「这把尺从此扫不到东西」，不许打印通过（§2 #21 最坏的绿）',
    !empty.ok && empty.problems.length === 1 && /一枚.*都没认出来/.test(empty.problems[0]),
    empty.problems.join(' | '));

  var noPage = run({ 'AGENTS.md': cleanFixture()['AGENTS.md'], 'tools/README.md': 'x\n' });
  record('⑩某一页整个读不到 → 单独红点名是哪一页，不许读成「那一页没指针」',
    !noPage.ok && noPage.problems.length === 1 && /src\/page\/README\.md/.test(noPage.problems[0])
      && /读不出/.test(noPage.problems[0]),
    noPage.problems.join(' | '));

  var stray = run({
    'AGENTS.md': '- 这里只有一句 `:88`，同行没有任何文件名。\n',
    'tools/README.md': '出口句在这一页：号现读 `src/page/30-log.js:12`。\n',
    'src/page/README.md': 'y\n'
  });
  record('⑪归因不到的裸号 → 只进统计、**不判也不报错**（宁缺毋滥），别页照常对账',
    stray.ok && stray.ptrs.length === 1 && /归因不到 1 枚/.test(stray.stats.join(' ')),
    stray.problems.join(' | ') + ' / ' + stray.stats.join(' | '));

  // 围栏那一手是否承重：把同一枚指针写成正文（无围栏标记），它就该红两条
  var noFence = run({
    'AGENTS.md': '- 围栏拆掉之后这就是正文：`src/page/30-log.js:99999`\n',
    'tools/README.md': 'x\n', 'src/page/README.md': 'y\n'
  });
  var fenceKept = clean.ptrs.every(function (p) { return p.num !== 99999; });
  record('⑫围栏代码块里那枚 `:99999` 不进判据；同一句写成正文就红两条（这一手独立承重）',
    fenceKept && !noFence.ok && noFence.problems.length === 2
      && noFence.problems.some(function (x) { return /写死了/.test(x); })
      && noFence.problems.some(function (x) { return /越界/.test(x); }),
    '拆围栏红=' + noFence.problems.join(' | '));

  // ---- 台账档（队列 #195 裁的 B 档：只判「最新那一批的段」，历史段一枚都不判）----
  // 夹具故意把「最新段」与「旧段」各放一枚**没掩码**的代码指针：
  //   最新段那枚靠出口句／历史句豁免，旧段那枚**压根不该被扫到** —— 扫到了就会多红一条，
  //   于是「历史段不判」这一手有证人，不是靠「正好没写死」蒙过去的。
  function ledgerFixture() {
    return {
      'CHANGELOG.md': [
        '## 1.3.3（实验线）',
        '',
        '### 批次 390',
        '',
        '- 本轮把 `tools/check.js:7000` 那一段改了，号现读 `grep -n checkLivePointers tools/check.js`。',
        '- 旧读数按史实留着：`src/page/30-log.js:416` 是当时的。',
        '',
        '### 批次 389',
        '',
        '- 旧段里写死一枚 `tools/check.js:1234`。',
        ''
      ].join('\n'),
      'HANDOVER.md': [
        '## 交接',
        '',
        '### 1.18',
        '',
        '- 本轮改了 `content.js:12`，号不写死，现读即可。',
        '',
        '### 1.17',
        '',
        '- 旧段里写死 `content.js:99`。',
        ''
      ].join('\n')
    };
  }
  function runLedger(docs) {
    return auditLedger({
      readOf: function (rel) {
        return Object.prototype.hasOwnProperty.call(docs, rel) ? docs[rel] : null;
      },
      lineCountOf: fakeLineCount({ 'content.js': 5000 }),
      trackedOf: fakeTracked([])
    });
  }
  function lswap(docs, from, to) {
    var out = {};
    Object.keys(docs).forEach(function (k) { out[k] = String(docs[k]).split(from).join(to); });
    return out;
  }

  var anchC = latestBatchSection(ledgerFixture()['CHANGELOG.md'], LEDGER_SECTIONS[0].anchor);
  var anchH = latestBatchSection(ledgerFixture()['HANDOVER.md'], LEDGER_SECTIONS[1].anchor);
  record('⑬台账段锚按页认：newest 在前时认出来的是**第一个**匹配段，段题／行号区间／全页同形段数都报得出来',
    anchC && anchC.title === '### 批次 390' && anchC.start === 2 && anchC.end === 7 && anchC.count === 2
      && anchH && anchH.title === '### 1.18' && anchH.start === 2 && anchH.end === 6 && anchH.count === 2,
    JSON.stringify(anchC) + ' / ' + JSON.stringify(anchH));

  var ledClean = runLedger(ledgerFixture());
  record('⑭台账档只判最新那一段：干净夹具 0 红、识别 3 枚，**历史段那两枚不在里面**（旧段两枚都没掩码，扫到了必红）',
    ledClean.ok && ledClean.problems.length === 0 && ledClean.ptrs.length === 3
      && !ledClean.ptrs.some(function (p) { return p.num === 1234 || p.num === 99; })
      && ledClean.sections.length === 2,
    '红=' + ledClean.problems.join(' | ') + ' / ' + ledClean.ptrs.map(function (p) {
      return p.page + ':' + p.line + '=' + p.file + ':' + p.num;
    }).join(' '));

  var ledNaked = runLedger(lswap(ledgerFixture(),
    '号现读 `grep -n checkLivePointers tools/check.js`', '号就这么写着'));
  record('⑮最新段里摘掉出口句 → 红 1 条，且报的是盘上绝对号（CHANGELOG:5 那一行，不是切片里的第 3 行）',
    !ledNaked.ok && ledNaked.problems.length === 1 && /写死了/.test(ledNaked.problems[0])
      && /CHANGELOG\.md:5/.test(ledNaked.problems[0]) && !/CHANGELOG\.md:3/.test(ledNaked.problems[0]),
    ledNaked.problems.join(' | '));

  var ledHalf = runLedger({
    'CHANGELOG.md': ledgerFixture()['CHANGELOG.md'],
    'HANDOVER.md': '## 交接\n\n- 这一页的段题被改掉了，一个批次段都没有。\n'
  });
  record('⑯一页的段题被改掉 → 半页认不出单独红，另一页照常判（两档读数不许互相兜着）',
    !ledHalf.ok && ledHalf.problems.length === 1 && /没跑/.test(ledHalf.problems[0])
      && /HANDOVER\.md/.test(ledHalf.problems[0]) && ledHalf.sections.length === 1
      && ledHalf.ptrs.length === 2 && ledHalf.unreadable.length === 1,
    '红=' + ledHalf.problems.join(' | ') + ' / 认到 ' + ledHalf.sections.length + ' 页');

  var ledNone = runLedger({ 'CHANGELOG.md': '# 台账\n\n- 没有任何段题。\n', 'HANDOVER.md': '## 交接\n' });
  record('⑰两页都认不出 → 两页都认不出单独红，且**不许退回整页档**（退回就会去扫 AGENTS.md 那三页）',
    !ledNone.ok && ledNone.problems.length === 1 && /没跑/.test(ledNone.problems[0])
      && !/AGENTS\.md/.test(ledNone.problems.join(' ')) && ledNone.ptrs.length === 0
      && /0\/2/.test(ledNone.stats.join(' ')),
    '红=' + ledNone.problems.join(' | ') + ' / ' + ledNone.stats.join(' | '));

  var ledEmpty = runLedger({
    'CHANGELOG.md': '## 1.3.3\n\n### 批次 390\n\n- 这一段一枚指针都没有。\n',
    'HANDOVER.md': '## 交接\n\n### 1.18\n\n- 也没有。\n'
  });
  record('⑱最新段里一枚指针都没有 → 不红（台账那一段合法地可以没有指针），但统计里单独说一句「不说明判据在跑」',
    ledEmpty.ok && ledEmpty.problems.length === 0 && ledEmpty.ptrs.length === 0
      && ledEmpty.stats.some(function (s) { return /不说明判据在跑/.test(s); }),
    ledEmpty.stats.join(' | '));

  // ---- 出口句那一维（批次 405，队列 #208）----
  // 夹具故意把「BRE 的字面括号」放进第一格：这一枚同时是翻译层的回归证人 ——
  // 若有人把 BRE 表退回「直接 new RegExp」，① 会从 hit 掉成 absent，本格立刻红。
  function exitDocs() {
    return {
      'AGENTS.md': [
        '# 工序',
        '',
        '- 号现读 `grep -n "if (x)" tools/check.js`（BRE 的括号是字面量）。',
        '- 或然两支 `grep -n "aa\\|bb" tools/check.js`。',
        '- 顶格锚 `grep -n "^var TOP = " tools/check.js`。',
        '- ERE 一支 `grep -nE "aa|cc" tools/check.js`。',
        '- 定长串 `grep -Fn "a.b" tools/check.js` 点号不当通配。',
        '- 忽略大小写 `grep -ni "AA" tools/check.js`。',
        '- 真身在别的门里 `grep -n "only_in_other" tools/check.js`。',
        '- 全仓没有 `grep -n "nothing_here_zz" tools/check.js`。',
        '- 锚打头却真身在缩进后 `grep -n "^if (y)" tools/check.js`。',
        '- 行尾锚对不上正文 `grep -n "if (x) .end$" tools/check.js`。',
        '- 目标在名单里却读不到 `grep -n "whatever" tools/vanished.js`。',
        '- 换台机器不在名单 `grep -n "whatever" notes/tmp.md`。',
        '- 这是洞：`grep -n "<真名>" tools/check.js`、`grep -n this._字段名 tools/check.js`。',
        '- 旧那句 `grep -n "nothing_here_zz" tools/check.js` 是按史实留的。',
        '- 拆不出形状：`grep -n`、`grep -n "x"`、`grep -ne "a" -e "b" tools/check.js`、`grep -Fw "a" tools/check.js`、`grep -n "a[[:alpha:]]b" tools/check.js`。',
        '',
        '```',
        '围栏里的命令实录不判：`grep -n "nothing_here_zz" tools/check.js`',
        '```',
        '',
        '- 批次号那一枚是元名不是死句：`grep -n "^### 批次 N" tools/check.js`。',
        '- 洞开在目标上也算洞：`grep -n "nothing_here_qq" <文件>`。',
        '- 行尾锚落在 CRLF 行上是**算数的**（grep 丢行尾 \\r）：`grep -n "aa\\|cc$" tools/check.js`。',
        '- 这一句的真值条件就是跑出零：`grep -n "nothing_here_zz" tools/check.js` **0 处**，尺不该再要求命中。',
        '- 说 0 而盘上有：`grep -n "TOP" tools/check.js` 逐字命中 **0** 次。',
        '- 「命中 10 处」不是零证人：`grep -n "nothing_here_zz" tools/check.js` 全仓只 10 处。',
        '- 405 里那枚是号不是零证人：`grep -n "only_in_other" tools/check.js` 仍该红。',
        '- 说 0 也不许吞掉断链：`grep -n "whatever" tools/vanished.js` **0 处**。',
        // ㊻／㊼ 两通路同义那一族（批次 423／队列 #226）：三形各自撞一种成因，第四行是阴性对照 ——
        // 夹具的目标件里备了 `zz{b}`／`tag: '`／`want[rel]` 三段真文，所以前三枚照常落 hit，
        // 只有 path-divergent 那一格额外点名（⛔ 这一格不吞别的判据，两套账各记各的）。
        '- 花括号那一形两通路不同义：`grep -n "zz{b}" tools/check.js`。',
        '- 单引号那一形同理：`grep -n "tag: \'" tools/check.js`。',
        '- 反斜杠紧跟方括号那一形也被吃：`grep -n "want\\[rel\\]" tools/check.js`。',
        '- 字符组那一形两通路同义（阴性对照）：`grep -n "want[[]rel[]]" tools/check.js`。',
        // 51（批次 425／队列 #228）：下标那一形。`sws[0]` 摆在真死句左邻 8 字 —— 旧读法把它顶成零证人（红被咽）。
        '- 下标那一形不算零断言：先看 `sws[0]`，再点 `grep -n "nothing_here_bk" tools/check.js`。'
      ].join('\n'),
      'tools/README.md': '| 工具 | 号现读 `grep -n TOP tools/check.js` |\n',
      'src/page/README.md': '本段方法 `grep -n aa tools/check.js` 现读。\n'
    };
  }
  var exitSrcMap = {
    'tools/check.js': [
      'var TOP = 1;',
      '  if (y) {',
      'if (x) {',
      '  aa and bb and cc',
      'a.b plus axb',
      'if (x) {end? no',
      "grip zz{b} tag: 'z' want[rel] 两通路"
    ].join('\r\n'),                                     // CRLF：这台 grep 丢行尾 CR 再锚（第 25 行那枚证人就是冲这一手摆的）
    'tools/other.js': 'only_in_other\n',
    'notes/tmp.md': 'whatever\n'
  };
  // 跟踪池里有 `tools/vanished.js`（名单在、盘上没有）却不含 `notes/tmp.md`（没跟踪）—— 两格分开的证人
  var exitPool = {
    known: true,
    files: ['tools/check.js', 'tools/other.js', 'tools/vanished.js', 'AGENTS.md', 'tools/README.md', 'src/page/README.md']
  };
  // 夹具那一套「目标源码／跟踪池／跟踪名单」只有这一份 —— 自测里凡要再调一次 `auditExits` 的格都走它，
  // ⛔ 不许另抄一份 rig（抄了就有两份判据，谁改了其中一份没人知道）。
  function exitRig(pool, trackedSet) {
    return {
      srcOf: function (f) { return Object.prototype.hasOwnProperty.call(exitSrcMap, f) ? exitSrcMap[f] : null; },
      poolOf: function () { return pool || exitPool; },
      trackedOf: fakeTracked(trackedSet || ['tools/check.js', 'tools/other.js', 'tools/vanished.js'])
    };
  }
  function runExits(docs, pool, trackedSet, zero, zeroLive) {
    var rig = exitRig(pool, trackedSet);
    return auditExits({
      pages: docs || exitDocs(),
      pageList: Object.keys(docs || exitDocs()),
      srcOf: rig.srcOf, poolOf: rig.poolOf, trackedOf: rig.trackedOf,
      zeroExitGuard: zero,
      assertZeroLive: zeroLive === true
    });
  }
  var ex = runExits();
  // 同一份夹具在**闸内口径**（说 0 就得今天是 0）下再跑一遍，两档各占一格（批次 408／队列 #211）
  var exLive = runExits(null, null, null, undefined, true);
  // 把「**0 处**」那句改成「有 12 处」——零证人格若真在承重，这一枚立刻掉回 absent
  var exNoZero = (function () {
    var d = exitDocs();
    d['AGENTS.md'] = d['AGENTS.md'].replace('**0 处**，尺不该再要求命中', '有 12 处，尺不该再要求命中');
    return runExits(d);
  })();
  function cellOf(at, res) {
    var hit = (res || ex).exits.filter(function (e) { return e.at === at; });
    return hit.length ? hit[hit.length - 1].cell : 'none';
  }
  function patched(fn) { var d = exitDocs(); fn(d); return runExits(d); }
  function cellsAt(r, at) { return r.exits.filter(function (e) { return e.at === at; }).map(function (e) { return e.cell; }).join(','); }
  record('㉙出口句逐格落位：字面括号／或然／顶格锚／ERE／-F／-i 全算 hit，点错门与全仓没有各占自己那格（翻译层一旦退回 naive 正则，第一格就掉成 absent）',
    ['AGENTS.md:3', 'AGENTS.md:4', 'AGENTS.md:5', 'AGENTS.md:6', 'AGENTS.md:7', 'AGENTS.md:8'].every(function (a) { return cellOf(a) === 'hit'; })
      && cellOf('AGENTS.md:9') === 'wrong-file' && cellOf('AGENTS.md:10') === 'absent'
      && cellOf('AGENTS.md:11') === 'anchor-shift' && cellOf('AGENTS.md:12') === 'dollar-trailing'
      && cellOf('AGENTS.md:13') === 'target-absent' && cellOf('AGENTS.md:14') === 'target-untracked',
    ['AGENTS.md:3', 'AGENTS.md:4', 'AGENTS.md:5', 'AGENTS.md:6', 'AGENTS.md:7', 'AGENTS.md:8', 'AGENTS.md:9',
      'AGENTS.md:10', 'AGENTS.md:11', 'AGENTS.md:12', 'AGENTS.md:13', 'AGENTS.md:14'].map(function (a) { return a + '=' + cellOf(a); }).join(' '));

  record('㉚会红的只有那七格（wrong-file／absent／anchor-shift／dollar-trailing／target-absent／zero-lie／path-divergent），未跟踪目标只告警，洞与历史句与零证人与拆不出形状的全都不红',
    !ex.ok && ex.problems.length === 12
      && ex.problems.every(function (p) { return /^出口句 AGENTS\.md:(9|10|11|12|13|28|29|30|31|32|33|35) /.test(p); })
      && ex.warnings.length === 2 && /notes\/tmp\.md/.test(ex.warnings[0]) && /AGENTS\.md:27/.test(ex.warnings[1])
      && cellOf('AGENTS.md:15') === 'placeholder' && cellOf('AGENTS.md:16') === 'history-mask'
      && cellOf('AGENTS.md:17') === 'unsupported'
      && exLive.problems.length === ex.problems.length + 1        // 闸内多红那一枚就是 zero-lie
      && ['no-needle', 'no-target', 'multi-pattern'].every(function (k) { return ex.cells[k] === 1; })
      && ex.cells.unsupported === 2,
    '红 ' + ex.problems.length + '：' + ex.problems.map(function (p) { return /^出口句 AGENTS\.md:\d+/.exec(p)[0]; }).join(' ')
      + ' / 告警=' + ex.warnings.length + ' / 闸内红=' + exLive.problems.length
      + ' / 格子=' + Object.keys(ex.cells).sort().map(function (k) { return k + ':' + ex.cells[k]; }).join(' '));

  record('㉛围栏代码块里的命令实录不进判据（与指针族共用同一套走针）—— 同一枚死句在栏外会红，落进栏里就一个字都不判',
    (function () {
      var inFence = cellOf('AGENTS.md:20');
      var outside = cellOf('AGENTS.md:10');
      var n = ex.exits.filter(function (e) { return e.at === 'AGENTS.md:20'; }).length;
      var zz = ex.exits.filter(function (e) { return /nothing_here_zz/.test(String(e.needle)); })
        .map(function (e) { return e.at; });
      return inFence === 'none' && n === 0 && outside === 'absent'
        && zz.length === 3 && zz.indexOf('AGENTS.md:20') < 0;
    })(),
    '栏内 20=' + cellOf('AGENTS.md:20') + '（枚数 ' + ex.exits.filter(function (e) { return e.at === 'AGENTS.md:20'; }).length + '）／栏外 10=' + cellOf('AGENTS.md:10')
      + ' ／同一枚 needle 的行外落点=' + ex.exits.filter(function (e) { return /nothing_here_zz/.test(String(e.needle)); })
        .map(function (e) { return e.at; }).join(','));

  record('㉜占位豁免是承重的一手而不是万能挡箭牌：把两个洞改成**真缺失的标识符**，同一枚立刻掉进 absent 并多红两条；反过来中文实句（`默认关着`）与**带真号**的 `批次 405` 都不许被元名词表豁免，只有独立成词的 `批次 N` 算洞；洞也可以开在**目标**上（`grep -n "串" <文件>`），那一格不算断链也不告警',
    (function () {
      var r = patched(function (d) {
        d['AGENTS.md'] = d['AGENTS.md'].split('"<真名>"').join('"ghost_ident_zz"').split('this._字段名').join('ghost_field_zz');
      });
      var p24 = ex.exits.filter(function (e) { return e.at === 'AGENTS.md:24'; });
      return cellOf('AGENTS.md:15') === 'placeholder'
        && cellsAt(r, 'AGENTS.md:15') === 'absent,absent'
        && r.problems.length === ex.problems.length + 2
        && !RE_PLACEHOLDER.test('默认关着') && !RE_PLACEHOLDER.test('this._cacheKey')
        && RE_PLACEHOLDER.test('this._字段名')
        && cellOf('AGENTS.md:23') === 'placeholder' && cellOf('AGENTS.md:24') === 'placeholder'
        && p24.length === 1 && p24[0].cell === 'placeholder' && /文件/.test(String(p24[0].target))
        && !RE_PLACEHOLDER.test('### 批次 405') && !RE_PLACEHOLDER.test('316d341') && !RE_PLACEHOLDER.test('NN=1')
        && RE_PLACEHOLDER.test('### 批次 N') && RE_PLACEHOLDER.test('第 N 项');
    })(),
    (function () {
      var r = patched(function (d) {
        d['AGENTS.md'] = d['AGENTS.md'].split('"<真名>"').join('"ghost_ident_zz"').split('this._字段名').join('ghost_field_zz');
      });
      return '基线 15=' + cellOf('AGENTS.md:15') + '（红 ' + ex.problems.length + '）／改后 15=' + cellsAt(r, 'AGENTS.md:15') + '（红 ' + r.problems.length + '）／24=' + cellOf('AGENTS.md:24');
    })());

  record('㉝历史句掩码也承重：把「旧那句／按史实留的」摘掉，同一枚死句立刻从 history-mask 掉进 absent 并多红一条',
    (function () {
      var r = patched(function (d) { d['AGENTS.md'] = d['AGENTS.md'].split('- 旧那句 ').join('- ').split(' 是按史实留的').join(''); });
      return cellOf('AGENTS.md:16') === 'history-mask' && cellsAt(r, 'AGENTS.md:16') === 'absent'
        && r.problems.length === ex.problems.length + 1;
    })(),
    (function () {
      var r = patched(function (d) { d['AGENTS.md'] = d['AGENTS.md'].split('- 旧那句 ').join('- ').split(' 是按史实留的').join(''); });
      return '基线 16=' + cellOf('AGENTS.md:16') + '（红 ' + ex.problems.length + '）／摘掩码后 16=' + cellsAt(r, 'AGENTS.md:16') + '（红 ' + r.problems.length + '）';
    })());

  record('㉞`-E` 与 BRE 对同一串 `a|b` 读法相反 —— 两向都有证人：夹具里 `aa|cc` 只作为「或然」存在，去掉 `-E` 后 `|` 变字面量，那一枚从 hit 掉进 absent 并多红一条',
    (function () {
      var r = patched(function (d) {
        d['AGENTS.md'] = d['AGENTS.md'].replace('- ERE 一支 `grep -nE "aa|cc" tools/check.js`。', '- ERE 一支 `grep -n "aa|cc" tools/check.js`。');
      });
      return cellOf('AGENTS.md:6') === 'hit' && grepToJs('aa|cc', 'E').dialect === 'ere'
        && grepToJs('aa|cc', 'n').dialect === 'bre'
        && rxCount(exitSrcMap['tools/check.js'], grepToJs('aa|cc', 'E').src, 'gm').n === 2
        && rxCount(exitSrcMap['tools/check.js'], grepToJs('aa|cc', 'n').src, 'gm').n === 0
        && cellsAt(r, 'AGENTS.md:6') === 'absent' && r.problems.length === ex.problems.length + 1;
    })(),
    (function () {
      var r = patched(function (d) {
        d['AGENTS.md'] = d['AGENTS.md'].replace('- ERE 一支 `grep -nE "aa|cc" tools/check.js`。', '- ERE 一支 `grep -n "aa|cc" tools/check.js`。');
      });
      return '带 -E=' + cellOf('AGENTS.md:6') + ' / 去掉 -E=' + cellsAt(r, 'AGENTS.md:6') + '（红 ' + ex.problems.length + '→' + r.problems.length + '）';
    })());

  record('㉟`-F` 的 `.` 是字面点：夹具那一枚 `a.b` 只命中 `a.b`（同一行另有 `axb` 当诱饵）；naive 正则读成通配会多出一枚 —— 口径同 §7.12「两枚分开量」',
    cellOf('AGENTS.md:7') === 'hit' && (function () {
      var t = grepToJs('a.b', 'Fn'), naive = grepToJs('a.b', 'n');
      return rxCount(exitSrcMap['tools/check.js'], t.src, t.flags).n === 1
        && rxCount(exitSrcMap['tools/check.js'], naive.src, naive.flags).n === 2
        && t.dialect === 'fixed';
    })(),
    'fixed=' + JSON.stringify(grepToJs('a.b', 'Fn').src) + ' 命中 ' + rxCount(exitSrcMap['tools/check.js'], grepToJs('a.b', 'Fn').src, 'gm').n
      + ' / naive=' + JSON.stringify(grepToJs('a.b', 'n').src) + ' 命中 ' + rxCount(exitSrcMap['tools/check.js'], grepToJs('a.b', 'n').src, 'gm').n);

  function blindExits() {
    return auditExits({
      pages: exitDocs(), pageList: ['AGENTS.md', 'tools/README.md', 'src/page/README.md'],
      srcOf: function (f) { return Object.prototype.hasOwnProperty.call(exitSrcMap, f) ? exitSrcMap[f] : null; },
      poolOf: function () { return { known: false, files: [] }; },
      trackedOf: function () { return { known: false, tracked: new Set() }; }, zeroExitGuard: true
    });
  }
  record('㊱git 读不出跟踪名单 → 单独一格 pool-unknown 且**会红**，不许塌进 absent（「都读不到」）也不许塌进 hit（「都正常」）（§2 #12 三态）',
    (function () {
      var r = blindExits();
      return (r.cells['pool-unknown'] || 0) >= 10 && r.problems.length >= (r.cells['pool-unknown'] || 0)
        && !r.cells.absent && !r.cells['wrong-file'] && !r.cells.hit && r.ok === false;
    })(),
    (function () {
      var r = blindExits();
      return '格子=' + Object.keys(r.cells).sort().join(' ') + ' 红=' + r.problems.length;
    })());

  record('㊲一枚出口句都没认出来 → 红「这把尺从此扫不到东西」；台账档关掉卫生格后不红，但统计里单独说一句「不说明判据在跑」',
    (function () {
      var bare = function () { return { 'AGENTS.md': '# 这一页把命令全改成了说法\n- 见 `tools/check.js`\n', 'tools/README.md': 'x\n', 'src/page/README.md': 'y\n' }; };
      var on = runExits(bare(), exitPool, ['tools/check.js'], true);
      var off = runExits(bare(), exitPool, ['tools/check.js'], false);
      return !on.ok && on.problems.length === 1 && /扫不到东西/.test(on.problems[0])
        && off.ok && off.problems.length === 0 && off.stats.some(function (s) { return /不说明判据在跑/.test(s); });
    })(),
    (function () {
      var bare = { 'AGENTS.md': '# 这一页把命令全改成了说法\n- 见 `tools/check.js`\n', 'tools/README.md': 'x\n', 'src/page/README.md': 'y\n' };
      return '开：' + runExits(bare, exitPool, ['tools/check.js'], true).problems.join(' | ')
        + ' / 关：' + runExits(bare, exitPool, ['tools/check.js'], false).ok;
    })());

  record('㊳台账档只喂「最新那一段」时，报出来的号必须还是**盘上绝对号**（段首 120 → 第 2 行报 121，不是 2）',
    (function () {
      var r = auditExits({
        pages: { 'CHANGELOG.md': exitDocs()['AGENTS.md'].split(/\r?\n/).slice(0, 6).join('\n') },
        pageList: ['CHANGELOG.md'], lineBase: { 'CHANGELOG.md': 120 },
        srcOf: function (f) { return Object.prototype.hasOwnProperty.call(exitSrcMap, f) ? exitSrcMap[f] : null; },
        poolOf: function () { return exitPool; }, trackedOf: fakeTracked(['tools/check.js', 'tools/other.js', 'tools/vanished.js']), zeroExitGuard: false
      });
      return r.exits.length === 4 && r.exits.every(function (e) { return /^CHANGELOG\.md:12[2-5]$/.test(e.at); })
        && cellsAt(r, 'CHANGELOG.md:122') === 'hit' && cellsAt(r, 'CHANGELOG.md:125') === 'hit';
    })(),
    (function () {
      var r = auditExits({
        pages: { 'CHANGELOG.md': exitDocs()['AGENTS.md'].split(/\r?\n/).slice(0, 6).join('\n') },
        pageList: ['CHANGELOG.md'], lineBase: { 'CHANGELOG.md': 120 },
        srcOf: function (f) { return Object.prototype.hasOwnProperty.call(exitSrcMap, f) ? exitSrcMap[f] : null; },
        poolOf: function () { return exitPool; }, trackedOf: fakeTracked(['tools/check.js', 'tools/other.js', 'tools/vanished.js']), zeroExitGuard: false
      });
      return r.exits.map(function (e) { return e.at + '=' + e.cell; }).join(' ');
    })());

  record('㊴页整个读不回来时单独红一句「没扫不等于没有死句」，且那一轮不许同时报「一枚都没认出来」（§2 #12）',
    (function () {
      var d = exitDocs();
      delete d['src/page/README.md'];
      var r = auditExits({
        pages: d, pageList: ['AGENTS.md', 'tools/README.md', 'src/page/README.md'],
        srcOf: function (f) { return Object.prototype.hasOwnProperty.call(exitSrcMap, f) ? exitSrcMap[f] : null; },
        poolOf: function () { return exitPool; }, trackedOf: fakeTracked(['tools/check.js', 'tools/other.js', 'tools/vanished.js']), zeroExitGuard: true
      });
      return r.problems.length === ex.problems.length + 1
        && r.problems.some(function (p) { return /^出口句面读不出：src\/page\/README\.md/.test(p); })
        && !r.problems.some(function (p) { return /扫不到东西/.test(p); });
    })(),
    (function () {
      var d = exitDocs();
      delete d['src/page/README.md'];
      var r = auditExits({
        pages: d, pageList: ['AGENTS.md', 'tools/README.md', 'src/page/README.md'],
        srcOf: function (f) { return Object.prototype.hasOwnProperty.call(exitSrcMap, f) ? exitSrcMap[f] : null; },
        poolOf: function () { return exitPool; }, trackedOf: fakeTracked(['tools/check.js']), zeroExitGuard: true
      });
      return r.stats[0] + ' / 红 ' + r.problems.length + ' 条，首条=' + r.problems[0].slice(0, 40);
    })());

  record('㊵盘上真面（整页档三页 + 台账最新段）跑通：走针真能扫到书面的出口句，命中率与格子都在合理区间 —— 这一格只证「尺在扫」，存量红不红由第 43 项的硬闸那一族判',
    (function () {
      var whole = auditExits({
        pages: readRealPages(), srcOf: srcFromDisk, poolOf: trackedPool, trackedOf: trackedFromGit, zeroExitGuard: true
      });
      var lr = auditLedger({});
      var pages = {}, lineBase = {}, list = [];
      lr.sections.forEach(function (s) {
        var all = srcFromDisk(s.page);
        if (all == null) return;
        pages[s.page] = all.split(/\r?\n/).slice(s.from - 1, s.to).join('\n');
        lineBase[s.page] = s.from; list.push(s.page);
      });
      var led = auditExits({
        pages: pages, pageList: list, lineBase: lineBase, srcOf: srcFromDisk,
        poolOf: trackedPool, trackedOf: trackedFromGit, zeroExitGuard: false
      });
      return whole.stats[0] === '扫 3/3 页' && whole.exits.length > 2000 && (whole.cells['not-a-command'] || 0) > whole.exits.length * 0.9
        && (whole.cells.hit || 0) >= 5 && led.exits.length > 0 && (led.cells.hit || 0) >= 1
        && whole.exits.every(function (e) { return !!e.cell; });
    })(),
    (function () {
      var whole = auditExits({ pages: readRealPages(), srcOf: srcFromDisk, poolOf: trackedPool, trackedOf: trackedFromGit, zeroExitGuard: true });
      var lr = auditLedger({});
      var pages = {}, lineBase = {}, list = [];
      lr.sections.forEach(function (s) { var all = srcFromDisk(s.page); if (all != null) { pages[s.page] = all.split(/\r?\n/).slice(s.from - 1, s.to).join('\n'); lineBase[s.page] = s.from; list.push(s.page); } });
      var led = auditExits({ pages: pages, pageList: list, lineBase: lineBase, srcOf: srcFromDisk, poolOf: trackedPool, trackedOf: trackedFromGit, zeroExitGuard: false });
      return '整页档 ' + whole.stats[1] + '（当前会红 ' + whole.problems.length + '）／台账档 ' + led.stats[1] + '（当前会红 ' + led.problems.length + '）';
    })());

  // ㊶ CRLF 那一维的反向验证刀（K6c）留下的硬伤：`串$` 在 CRLF 文件里，真 grep 命中而 JS 的 m-`$` 不命中。
  //     不摘行尾 CR 就把好句诬成死句；摘过头（连行中的 CR 也吃）就把 `x\ry` 这种写法读歪 —— 两向都要有证人。
  record('㊶CRLF 那一格两边同口径（`串$` 在 CRLF 行上 grep 与 JS 都算命中 —— K6c 报红是我自己把串打错了，不是空尺）；真会分岔的是 `串\\r` 这种写法：本机 grep 丢行尾 CR 读成 0，裸 JS 凭 `\\r` 是行终止符会多算一枚，摘掉才对上。行中孤 CR 是**已知边界**（grep 当数据、JS 当换行），不在口径内',
    cellOf('AGENTS.md:25') === 'hit' && cellOf('AGENTS.md:12') === 'dollar-trailing'
      && rxCount('cc\r\n', 'cc$', 'gm').n === 1
      && rxCount('aa\r\n', 'a\\r$', 'gm').n === 0
      && String('aa\r\n').match(/a\r$/gm) !== null
      && String('a\rb\n').match(/^b/gm) !== null,
    'AGENTS.md:25=' + cellOf('AGENTS.md:25') + '／AGENTS.md:12=' + cellOf('AGENTS.md:12') +
      ' ／`cc$` 对 CRLF：本机 grep=1、闸=' + rxCount('cc\r\n', 'cc$', 'gm').n +
      ' ／`a\\r$`：本机 grep=0、裸 JS=1、闸=' + rxCount('aa\r\n', 'a\\r$', 'gm').n + '（摘行尾 CR 才对齐）');

  // ---- ㊷～㊹（批次 408，队列 #211）：负命中证人那一格 ----
  record('㊷零证人那一格在承重而不是挡箭牌：说 0 且目标今天真是 0 ⇒ 不红、单独占一格；把同一句的「**0 处**」改成「有 12 处」，它立刻掉回 absent。同样说 0 的**断链**那一枚仍走 target-absent —— 新格不许把硬伤一起吞掉',
    cellOf('AGENTS.md:26') === 'zero-witness' && ex.cells['zero-witness'] === 2
      && !ex.problems.some(function (p) { return /^出口句 AGENTS\.md:26 /.test(p); })
      && cellsAt(exNoZero, 'AGENTS.md:26') === 'absent'
      && exNoZero.problems.length === ex.problems.length + 1
      && cellOf('AGENTS.md:30') === 'target-absent'
      && ex.problems.some(function (p) { return /AGENTS\.md:30 /.test(p) && /没有这个文件/.test(p); }),
    '基线 26=' + cellOf('AGENTS.md:26') + '／30=' + cellOf('AGENTS.md:30') + '／zero-witness=' + (ex.cells['zero-witness'] || 0)
      + ' ／改成「有 12 处」后 26=' + cellsAt(exNoZero, 'AGENTS.md:26') + '（红 ' + ex.problems.length + '→' + exNoZero.problems.length + '）');

  record('㊸只有**独立成词的 0** 才算零证人：`10 处`、`405` 里那枚都不豁免 —— 那两句今天照样红（absent／wrong-file）。写宽一格就把「命中 10 处」读成「这句本来就说没有」，等于 K4 那把空分支刀的温和版',
    cellOf('AGENTS.md:28') === 'absent' && cellOf('AGENTS.md:29') === 'wrong-file'
      && zeroWitnessGap('q **0 处**', 0, 1) === 3 && zeroWitnessGap('说 0：q', 4, 1) === 1
      && zeroWitnessGap('q 10 处', 0, 1) === -1 && zeroWitnessGap('q 405 枚', 0, 1) === -1
      && zeroWitnessGap('q 1.0 版', 0, 1) === -1 && zeroWitnessGap('q　0 处', 0, 1) === 1
      && zeroWitnessGap('q **0 处**', 0, 1) < EXIT_ZERO_GAP,
    '28=' + cellOf('AGENTS.md:28') + '／29=' + cellOf('AGENTS.md:29')
      + ' ／窗口内独立零=' + zeroWitnessGap('q **0 处**', 0, 1) + '、前向=' + zeroWitnessGap('说 0：q', 4, 1)
      + ' ／粘连零=' + zeroWitnessGap('q 10 处', 0, 1) + '、' + zeroWitnessGap('q 405 枚', 0, 1) + '、' + zeroWitnessGap('q 1.0 版', 0, 1));

  record('㊹同一枚「说 0 而盘上有」在两面各自算账：闸内（`auditExitFaces` 传 `assertZeroLive`）红 zero-lie 并把枚数写进红因，历史面只出声成告警、仍落 zero-witness —— 史实句不回改（append-only），现行那一段必须对得上盘',
    cellOf('AGENTS.md:27', exLive) === 'zero-lie' && exLive.cells['zero-lie'] === 1
      && exLive.problems.some(function (p) { return /^出口句 AGENTS\.md:27 /.test(p) && /今天有 1 枚/.test(p); })
      && cellOf('AGENTS.md:27') === 'zero-witness' && !ex.cells['zero-lie']
      && ex.warnings.some(function (w) { return /^出口句 AGENTS\.md:27 说 0 而目标今天 1 枚/.test(w); })
      && (String(auditExitFaces).match(/assertZeroLive: true/g) || []).length === 2,   // 两面都得带着开关，不许只挂一面
    '闸内 27=' + cellOf('AGENTS.md:27', exLive) + '（红 ' + exLive.problems.length + ' 条）／历史面 27=' + cellOf('AGENTS.md:27')
      + '（红 ' + ex.problems.length + '、告警 ' + ex.warnings.length + '）');

  // ㊺（批次 408 自捉）：分桶曾拿 `cells` 计数器当账，把闸外那枚「说 0 而目标今天有命中」数成「今天仍为 0」
  record('㊺「负命中证人」那句分桶要从行里数：闸外一枚「说 0 而目标今天 1 枚」必须落进「有命中」那一桶，不许被 `zero-witness` 计数器吞成「今天仍为 0」—— 台账靠这句判断新格挡了多少，桶错了账就假干净',
    /负命中证人 2 枚（说 0 且目标今天仍为 0 的 1 枚／说 0 而目标今天有命中的 1 枚/.test(ex.stats.join('\n'))
      && /zero-lie=1/.test(exLive.stats.join('\n'))
      && /负命中证人 2 枚（说 0 且目标今天仍为 0 的 1 枚／说 0 而目标今天有命中的 1 枚/.test(exLive.stats.join('\n'))
      && ex.exits.filter(function (x) { return x.cell === 'zero-witness' && x.n; }).length === 1,
    '历史面 ' + (ex.stats[3] || '(没这句)') + ' ／闸内 ' + (exLive.stats[3] || '(没这句)'));

  // ㊻／㊼（批次 423／队列 #226）：把手在两通路是否同义那一族。判据是**静态形状**（分家在原生父进程
  // → MSYS2 那层命令行再解析，与目标读不读得到无关），⛔ 不是 presence 尺：㊼ 拿「换成字符组后归 0、
  // 分母却照旧」证明摘掉判据这格就永远绿，而分母为 0 时统计另有单独一句（见 `!gripScanned`）。
  record('㊻把手两通路那一格逐格落位：花括号／单引号／反斜杠紧跟方括号三形各点名一次且红因各写自己那种成因，字符组那一形（阴性对照）不落这一格，三形也不吞掉原有判据（照常落 hit）',
    ['AGENTS.md:31', 'AGENTS.md:32', 'AGENTS.md:33'].every(function (a) {
      return ex.exits.some(function (e) { return e.at === a && e.cell === 'path-divergent'; });
    })
      && ex.cells['path-divergent'] === 3
      && ['AGENTS.md:31', 'AGENTS.md:32', 'AGENTS.md:33', 'AGENTS.md:34'].every(function (a) { return cellOf(a) === 'hit'; })
      && !ex.exits.some(function (e) { return e.at === 'AGENTS.md:34' && e.cell === 'path-divergent'; })
      && (function () {
        var w = {};
        ex.exits.forEach(function (e) { if (e.cell === 'path-divergent') w[e.at] = String(e.why || ''); });
        return /花括号/.test(w['AGENTS.md:31']) && /单引号/.test(w['AGENTS.md:32'])
          && /反斜杠紧跟/.test(w['AGENTS.md:33']);
      })()
      && /把手两通路面：进判据 \d+ 枚／不同义 3 枚/.test(ex.stats.join('\n')),
    ex.exits.filter(function (e) { return e.cell === 'path-divergent'; })
      .map(function (e) { return e.at + '=' + (e.why || ''); }).join(' ') + ' ／分母句=' + (ex.stats[4] || '(没这句)'));
  var exGripSafe = patched(function (d) {
    d['AGENTS.md'] = d['AGENTS.md'].replace('"zz{b}"', '"zz.b"')
      .replace('"tag: \'"', '"tag: ."').replace('"want\\[rel\\]"', '"want[[]rel[]]"');
  });
  record('㊼那一格在承重而不是挡箭牌：把三形换成字符组／宽点之后 path-divergent 归 0、四枚 hit 一枚不少，且「进判据」那句的分母与换形前同一枚 —— 分母没跟着掉才说明判据还在扫（写成 presence 尺就会一边归零一边悄悄少扫）',
    !exGripSafe.cells['path-divergent']
      && ['AGENTS.md:31', 'AGENTS.md:32', 'AGENTS.md:33', 'AGENTS.md:34'].every(function (a) { return cellOf(a, exGripSafe) === 'hit'; })
      && (function () {
        function den(res) { var m = /进判据 (\d+) 枚／不同义 (\d+) 枚/.exec(res.stats.join('\n')); return m ? [Number(m[1]), Number(m[2])] : null; }
        var a = den(ex), b = den(exGripSafe);
        return !!(a && b) && a[0] === b[0] && a[1] === 3 && b[1] === 0;
      })(),
    '换形前 ' + (ex.stats[4] || '(没这句)') + ' ／换形后 ' + (exGripSafe.stats[4] || '(没这句)'));
  // 分母为 0 那一格：整档没有可判把手时，必须另印一句「没扫到不等于都同义」（§5）
  var exNoGrip = patched(function (d) {
    Object.keys(d).forEach(function (k) { d[k] = d[k].replace(/grep[ ]/g, 'grepz '); });
  });
  record('㊽整档扫不出一枚可判把手时单独说一句「没扫到不等于都同义」，且「进判据 0 枚」那句必须同页在场（不许拿一个空分母冒充成绩）（§5 判据自指＝永远绿的空尺）',
    (function () {
      var s = exNoGrip.stats.join('\n');
      return /一枚都没扫到/.test(s) && /进判据 0 枚／不同义 0 枚/.test(s);
    })(),
    exNoGrip.stats.filter(function (s) { return /两通路|一枚都没扫到/.test(s); }).join(' | ') || '(两句都没有)');

  // ㊾／㊿：整页档那一面的**宽度**（批次 424／队列 #227）。判据是「名单怎么算」，不是「扫到了几枚」——
  // 并面之前，门面那句「两面会红 0 条」只覆盖地板三页，尺面外的文档一句不判还被读成全仓干净。
  var faceMix = docFace({ known: true, files: PAGES.concat([
    'CHANGELOG.md', 'HANDOVER.md', 'docs/AGENTS-why.md', 'README.md', 'src/page/30-log.js', 'docs/manual.html'
  ]) });
  var faceOff = docFace({ known: false, files: [] });
  var faceBare = docFace({ known: true, files: ['AGENTS.md', 'CHANGELOG.md', 'package.json'] });
  record('㊾面宽那一格逐态落位：注入的名单里混着地板／台账／文档／代码四族 ⇒ 只并 md·html 且扣掉台账那两页、地板一枚不重；名单读不出退回地板并单独报 pool-unknown，⛔ 不许塌成「仓库里没有文档」；名单里确实没有台账之外的文档页也单独报 no-extra-doc（§2 #12 各占一格）',
    (function () {
      var want = ['docs/AGENTS-why.md', 'docs/manual.html', 'README.md'];
        return want.every(function (p) { return faceMix.list.indexOf(p) >= 0; })
          && ['CHANGELOG.md', 'HANDOVER.md', 'src/page/30-log.js'].every(function (p) { return faceMix.list.indexOf(p) < 0; })
          && faceMix.list.filter(function (p) { return PAGES.indexOf(p) >= 0; }).length === PAGES.length
          && faceMix.widened === true && faceMix.extra === 3 && faceMix.state === 'widened';
      })()
      && faceOff.list.length === PAGES.length && faceOff.widened === false && faceOff.state === 'pool-unknown'
      && faceBare.list.length === PAGES.length && faceBare.state === 'no-extra-doc',
    '混合名单 ' + faceMix.list.join(' ') + ' ／读不出 ' + faceOff.state + '（' + faceOff.list.length + ' 页）'
      + ' ／没文档 ' + faceBare.state + '（' + faceBare.list.length + ' 页）');
  var faceReal = docFace();
  var faceRealRead = readRealPages(faceReal.list);
  record('㊿真盘上那一面确实并到了东西（证人：并进来的页数 ≥1、每一页都从盘上读回来了，缺页 0；空页只报不判）—— 挂个空名单不算并面；这一格在盘面没文档时会红，不会假装绿',
    faceReal.widened === true && faceReal.extra >= 1
      && faceReal.list.length === Object.keys(faceRealRead).length
      && faceReal.list.every(function (p) { return typeof faceRealRead[p] === 'string'; }),
    '地板 ' + PAGES.length + ' 页／并进来 ' + (faceReal.extra || 0) + ' 页／读到 ' + Object.keys(faceRealRead).length
      + ' 页／空页 ' + faceReal.list.filter(function (p) { return !faceRealRead[p]; }).length + ' 页（只报不判）');

  // 51（批次 425／队列 #228）：圈号到 ㊿（50）已用尽，往后一律用阿拉伯数字（tools/README.md 那一行记这一手）。
  // 夹具第 35 行把 `sws[0]` 摆在真死句左邻 8 字：旧读法读成「这句跑出 0」⇒ 掉进 zero-witness（该红的没红），
  // 现行读法它必须落 absent。另一向同时钉住：裸着写的独立 0 仍是断言 —— 只钉一向就是拿放宽换数好看（§5）。
  record('51被一整对括号包住的 0 是下标／参数，不算「这句跑出 0」：夹具那一枚 `sws[0]` 挨着真死句，旧读法把它顶成零证人（红被咽），现行必须落 absent；**单侧沾括号**（`[0`／`0]`）与裸写的独立 0 照旧算断言 —— 三向都有证人，⛔ 不是只让数变小的放宽',
    (function () {
      var d = exitDocs();
      var ln = (d['AGENTS.md'] || '').split('\n')[34];
      if (!ln) return false;                                    // 夹具行整个读不出 —— 这一格红，不许空绿
      if (ln.indexOf('nothing_here_bk') < 0) return false;      // 落点漂到别的行也算红
      return cellOf('AGENTS.md:35') === 'absent'
        && ex.problems.some(function (p) { return /^出口句 AGENTS\.md:35 /.test(p); })
        && (ex.cells['zero-witness'] || 0) === 2                // 下标不再进那一桶
        && zeroWitnessGap('q 后取 sws[0]', 0, 1) === -1
        && zeroWitnessGap('sws[0] 再 q', 9, 1) === -1
        && zeroWitnessGap('f(0) 再 q', 6, 1) === -1
        && zeroWitnessGap('q 得 [0] 了', 0, 1) === -1
        && zeroWitnessGap('q 得 [0 了', 0, 1) === 4
        && zeroWitnessGap('q 得 0] 了', 0, 1) === 3
        && zeroWitnessGap('q 得 0 了', 0, 1) === 3
        && zeroWitnessGap('q **0 处**', 0, 1) === 3;
    })(),
    '35=' + cellOf('AGENTS.md:35') + '／zero-witness=' + (ex.cells['zero-witness'] || 0)
      + ' ／下标形=' + zeroWitnessGap('q 后取 sws[0]', 0, 1) + '、' + zeroWitnessGap('sws[0] 再 q', 9, 1)
      + '、' + zeroWitnessGap('f(0) 再 q', 6, 1) + '、' + zeroWitnessGap('q 得 [0] 了', 0, 1)
      + ' ／单侧沾括号=' + zeroWitnessGap('q 得 [0 了', 0, 1) + '、' + zeroWitnessGap('q 得 0] 了', 0, 1)
      + ' ／裸零=' + zeroWitnessGap('q 得 0 了', 0, 1) + '（仍算断言）');

  // 52（批次 425／队列 #228）：只读名册那一把。三态各占一格，且「不判红」这一手要有证人 ——
  // 同一份页面在闸面（带 `assertZeroLive`）必须翻成 zero-lie，名册这一面只出数。只钉一向就是拿放宽换数好看。
  record('52只读名册那一格逐态落位：枚数与今天命中一起印、每枚带所属批次段题当时刻，而**同一枚在闸面会被判成 zero-lie**（证明确实只出数不判红）；段锚一枚都落在它前面时退吃**行内时刻**（`> **批次 NNN（日期**`）；整页读不回单独占一格且那句「不许读成名册 0 枚」在场；名册为空时那句「不说明名册在跑」在场 —— 四态各占一格，⛔ 它不进退出码',
    (function () {
      var rig = exitRig();
      var full = '### 批次 425 · 2026-12-17 · 只读名册\n\n' + exitDocs()['AGENTS.md'];
      var z1 = zeroLieRoster({ pages: { 'CHANGELOG.md': full }, pageList: ['CHANGELOG.md'], srcOf: rig.srcOf, poolOf: rig.poolOf, trackedOf: rig.trackedOf });
      var inGauge = auditExits({
        pages: { 'CHANGELOG.md': full }, pageList: ['CHANGELOG.md'], srcOf: rig.srcOf,
        poolOf: rig.poolOf, trackedOf: rig.trackedOf, zeroExitGuard: true, assertZeroLive: true
      });
      var row = z1.rows[0];
      var flip = inGauge.exits.filter(function (e) { return e.cell === 'zero-lie' && e.at === (row ? row.at : ''); }).length;
      var z2 = zeroLieRoster({ pageList: ['CHANGELOG.md'], srcOf: function () { return null; }, poolOf: rig.poolOf, trackedOf: rig.trackedOf });
      var z3 = zeroLieRoster({
        pages: { 'CHANGELOG.md': full.replace(/- 说 0 而盘上有[^\n]*/, '') },
        pageList: ['CHANGELOG.md'], srcOf: rig.srcOf, poolOf: rig.poolOf, trackedOf: rig.trackedOf
      });
      var z4 = zeroLieRoster({
        pages: { 'CHANGELOG.md': '> **批次 424（2026-12-17，队列 #227 收口 · 只读名册的行内时刻）**：摘要\n\n' + exitDocs()['AGENTS.md'] },
        pageList: ['CHANGELOG.md'], srcOf: rig.srcOf, poolOf: rig.poolOf, trackedOf: rig.trackedOf
      });
      var r4 = z4.rows[0];
      return !!row && row.n === 1 && row.sectioned && row.section.indexOf('批次 425') === 0 && flip === 1
        && !!r4 && r4.sectioned && r4.section.indexOf('批次 424（2026-12-17') === 0
        && /不 进退出码|不进退出码/.test(z1.lines.join(''))
        && z2.unreadable.length === 1 && z2.rows.length === 0 && /不许读成「名册 0 枚」/.test(z2.lines.join(''))
        && z3.rows.length === 0 && !z3.unreadable.length && /不说明名册在跑/.test(z3.lines.join(''));
    })(),
    (function () {
      var rig = exitRig();
      var full = '### 批次 425 · 2026-12-17 · 只读名册\n\n' + exitDocs()['AGENTS.md'];
      var z1 = zeroLieRoster({ pages: { 'CHANGELOG.md': full }, pageList: ['CHANGELOG.md'], srcOf: rig.srcOf, poolOf: rig.poolOf, trackedOf: rig.trackedOf });
      var z2 = zeroLieRoster({ pageList: ['CHANGELOG.md'], srcOf: function () { return null; }, poolOf: rig.poolOf, trackedOf: rig.trackedOf });
      var z3 = zeroLieRoster({ pages: { 'CHANGELOG.md': full.replace(/- 说 0 而盘上有[^\n]*/, '') }, pageList: ['CHANGELOG.md'], srcOf: rig.srcOf, poolOf: rig.poolOf, trackedOf: rig.trackedOf });
      var r = z1.rows[0];
      var z4 = zeroLieRoster({
        pages: { 'CHANGELOG.md': '> **批次 424（2026-12-17，队列 #227 收口 · 只读名册的行内时刻）**：摘要\n\n' + exitDocs()['AGENTS.md'] },
        pageList: ['CHANGELOG.md'], srcOf: rig.srcOf, poolOf: rig.poolOf, trackedOf: rig.trackedOf
      });
      var r4 = z4.rows[0];
      return '有枚态=' + z1.rows.length + ' 枚（' + (r ? r.at + ' 今天=' + r.n + ' 时刻=「' + r.section.slice(0, 22) + '」' : '读不出') + '）'
        + ' ／读不回态=' + z2.rows.length + ' 枚＋' + z2.unreadable.length + ' 格'
        + ' ／空态=' + z3.rows.length + ' 枚 → ' + String(z3.lines[0] || '').slice(0, 34);
    })());

  // 53（批次 426／队列 #229）：回写锚撞车那一把。五态各占一格，且「只出数」要有**反向证人**：
  // 同一页多两组重名标题，闸面的会红格数必须一字不变 —— 否则这把就成了没登记的第四十九项闸。
  record('53回写锚撞车名册那一格逐态落位：同名节标题与表格行尾样板串各出一组（批次 424 撞前一形、批次 425 撞后一形）；整页读不回单独占一格且那句「不许读成「名册 0 组」」在场；一处都没扫到时那句「不说明名册在跑」在场；⛔ 它不进退出码 —— 证人是在同一份夹具后面追加两组重名标题，闸面 `auditExits` 的会红格数必须与追加前逐字相等',
    (function () {
      var rig = exitRig();
      var TAIL = '**独立报红**：加载真源失败不早退，真页读不出单独说，接线与登记检查照跑；见 HANDOVER 的批次 369。 |';
      var dup = '### 回写锚撞车夹具\n\n先一版\n\n### 回写锚撞车夹具\n\n再来一版\n'
        + '| `a.js` | 甲那把尺的描述文字占掉几枚字好让整行过八十枚 | ' + TAIL + '\n'
        + '| `b.js` | 乙那把尺的描述文字也占掉几枚字好让整行过 | ' + TAIL + '\n';
      var c1 = anchorClashRoster({ pages: { 'tools/README.md': dup }, pageList: ['tools/README.md'], srcOf: rig.srcOf, poolOf: rig.poolOf, trackedOf: rig.trackedOf });
      var h1 = c1.rows.filter(function (r) { return r.kind === 'heading'; });
      var t1 = c1.rows.filter(function (r) { return r.kind === 'rowtail'; });
      var clean = '### 甲节\n\n正文\n\n### 乙节\n\n正文\n';
      var c2 = anchorClashRoster({ pages: { 'tools/README.md': clean }, pageList: ['tools/README.md'], srcOf: rig.srcOf, poolOf: rig.poolOf, trackedOf: rig.trackedOf });
      var c3 = anchorClashRoster({ pageList: ['tools/README.md'], srcOf: function () { return null; }, poolOf: rig.poolOf, trackedOf: rig.trackedOf });
      // 反向证人：重名只多出尾巴塞 —— 闸面会红格数不许变（追加在尾部，不动既有行号）
      var base = exitDocs()['AGENTS.md'];
      var eA = runExits({ 'AGENTS.md': base }, null, null, true, true);
      var eB = runExits({ 'AGENTS.md': base + '\n### 回写锚撞车夹具\n\n先一版\n\n### 回写锚撞车夹具\n\n再来一版\n' }, null, null, true, true);
      return h1.length === 1 && h1[0].n === 2 && h1[0].title.indexOf('回写锚撞车夹具') === 0
        && t1.length === 1 && t1[0].n === 2
        && c1.rows.length === 2 && !c1.unreadable.length
        && c2.rows.length === 0 && !c2.unreadable.length && /不说明名册在跑/.test(c2.lines.join(''))
        && c3.unreadable.length === 1 && c3.rows.length === 0 && /不许读成「名册 0 组」/.test(c3.lines.join(''))
        && /不进退出码/.test(c1.lines.join(''))
        && eA.problems.length === eB.problems.length;
    })(),
    (function () {
      var rig = exitRig();
      var TAIL = '**独立报红**：加载真源失败不早退，真页读不出单独说，接线与登记检查照跑；见 HANDOVER 的批次 369。 |';
      var dup = '### 回写锚撞车夹具\n\n先一版\n\n### 回写锚撞车夹具\n\n再来一版\n'
        + '| `a.js` | 甲那把尺的描述文字占掉几枚字好让整行过八十枚 | ' + TAIL + '\n'
        + '| `b.js` | 乙那把尺的描述文字也占掉几枚字好让整行过 | ' + TAIL + '\n';
      var c1 = anchorClashRoster({ pages: { 'tools/README.md': dup }, pageList: ['tools/README.md'], srcOf: rig.srcOf, poolOf: rig.poolOf, trackedOf: rig.trackedOf });
      var c3 = anchorClashRoster({ pageList: ['tools/README.md'], srcOf: function () { return null; }, poolOf: rig.poolOf, trackedOf: rig.trackedOf });
      var base = exitDocs()['AGENTS.md'];
      var eA = runExits({ 'AGENTS.md': base }, null, null, true, true);
      var eB = runExits({ 'AGENTS.md': base + '\n### 回写锚撞车夹具\n\n先一版\n\n### 回写锚撞车夹具\n\n再来一版\n' }, null, null, true, true);
      return '节标题=' + c1.rows.filter(function (r) { return r.kind === 'heading'; }).length
        + '／行尾样板=' + c1.rows.filter(function (r) { return r.kind === 'rowtail'; }).length
        + '／读不回格=' + c3.unreadable.length
        + '／闸面会红（追加前）=' + eA.problems.length + '（追加后）=' + eB.problems.length;
    })());

  // 54（批次 427／队列 #230）：目标**清一色**是 git pathspec 排除写法的出口句 —— 那条命令没有可判的目标，
  // 于是既不按跟踪名单告警（那会报出一句关于**跟踪件**的假话：`CHANGELOG.md` 明明在名单里）、也不判红，
  // 只落进 `pathspec-filter` 出声。⛔ 这一格不许把整族豁免掉：正控就在同一格里 —— 真未跟踪目标照旧告警、
  // 真目标加排除写法照旧判 hit、会红与告警的全文与「不加这几行」逐字相等。
  // ⚠️ 追加在夹具尾部（⛔ 不动既有行号），所以 ㉙／㉚ 钉的那些枚数一枚都不会变。
  var pfRig = (function () {
    var d = exitDocs();
    var tail = d['AGENTS.md'].split('\n').length;
    d['AGENTS.md'] += '\n'
      + '- 排除写进命令那一支（短形）：`git grep -l REV97 -- \':!CHANGELOG.md\'`。'
      + '\n- 长形那一支：`git grep -l REV178 -- \':(exclude)CHANGELOG.md\'`。'
      + '\n- 真目标加排除写法照常判：`grep -n "if (x)" tools/check.js \':!CHANGELOG.md\'`。'
      + '\n- 冒号在**串**里不是排除写法：`grep -n "tag:" tools/check.js`。'
      + '\n- 散文里的冒号caret也不是：`(?:^|\\.)(?:ppt|mp4)$` 这一枚压根不是命令。';
    return {
      at: {
        short: 'AGENTS.md:' + (tail + 1), long: 'AGENTS.md:' + (tail + 2),
        mixed: 'AGENTS.md:' + (tail + 3), needle: 'AGENTS.md:' + (tail + 4), prose: 'AGENTS.md:' + (tail + 5)
      },
      r: runExits(d),
      r0: patched(function () {})
    };
  })();
  record('54pathspec 排除写法那一格逐态落位：短形 `:!X` 与长形 `:(exclude)X` 各出一枚进 `pathspec-filter`（不告警、不会红）；正控三条 —— 真未跟踪目标照旧告警、真目标加排除写法照旧判 hit、串里与散文里的冒号都不进这一格；⛔ 会红与告警的全文必须与「不加这几行」逐字相等（批次 427／队列 #230）',
    cellOf(pfRig.at.short, pfRig.r) === 'pathspec-filter'
      && cellOf(pfRig.at.long, pfRig.r) === 'pathspec-filter'
      && pfRig.r.cells['pathspec-filter'] === 2
      && cellOf(pfRig.at.mixed, pfRig.r) === 'hit'
      && cellOf(pfRig.at.needle, pfRig.r) === 'hit'
      && cellOf(pfRig.at.prose, pfRig.r) !== 'pathspec-filter'
      && pfRig.r.warnings.some(function (w) { return /notes\/tmp\.md/.test(w); })
      && !pfRig.r.warnings.some(function (w) { return /REV97|REV178|CHANGELOG\.md/.test(w); })
      && !pfRig.r.problems.some(function (p) { return /REV97|REV178|CHANGELOG\.md/.test(p); })
      && pfRig.r.problems.join('\n') === pfRig.r0.problems.join('\n')
      && pfRig.r.warnings.join('\n') === pfRig.r0.warnings.join('\n'),
    '短形=' + cellOf(pfRig.at.short, pfRig.r) + '／长形=' + cellOf(pfRig.at.long, pfRig.r)
      + '／格数=' + (pfRig.r.cells['pathspec-filter'] || 0)
      + '／混编=' + cellOf(pfRig.at.mixed, pfRig.r) + '／串里冒号=' + cellOf(pfRig.at.needle, pfRig.r)
      + '／散文冒号=' + cellOf(pfRig.at.prose, pfRig.r)
      + '／告警=' + pfRig.r.warnings.length + '（基线 ' + pfRig.r0.warnings.length + '）'
      + '／会红=' + pfRig.r.problems.length + '（基线 ' + pfRig.r0.problems.length + '）');

  // 55（批次 428／队列 #231）：`filters` 收的是**整族** pathspec 魔块，可「不是文件路径」≠「没有可判的目标」——
  // `:(glob)`／`:/`／`:./`／`:(icase)`／`:(literal)` 这六形**指向真文件**，落进 `pathspec-filter`
  // 就是替一句假话说话（那条命令明明有目标）。于是分两格：清一色排除才 `pathspec-filter`，
  // 含非排除魔块走 `pathspec-magic`，且**不管哪种都出声**（告警点名那一枚，⛔ 不许读成「都正常」）。
  // ⚠️ 追加在夹具尾部（⛔ 不动既有行号），所以 ㉙／㉚ 钉的那些枚数一枚都不会变。
  var pgRig = (function () {
    var d = exitDocs();
    var tail = d['AGENTS.md'].split('\n').length;
    d['AGENTS.md'] += '\n'
      + '- 非排除魔块独占（glob）：`git grep -l "if (x)" -- \':(glob)tools/*.js\'`。'
      + '\n- 非排除魔块独占（根相对斜杠）：`git grep -l "if (x)" -- \':/tools\'`。'
      + '\n- 排除混非排除：`git grep -l "if (x)" -- \':!CHANGELOG.md\' \':/tools\'`。'
      + '\n- 真目标混非排除魔块，真目标照常判：`grep -n "if (x)" tools/check.js \':(glob)tools/*.js\'`。'
      + '\n- 清一色排除仍走旧那一格：`git grep -l "if (x)" -- \':!CHANGELOG.md\'`。';
    return {
      at: {
        glob: 'AGENTS.md:' + (tail + 1), root: 'AGENTS.md:' + (tail + 2),
        mixed: 'AGENTS.md:' + (tail + 3), real: 'AGENTS.md:' + (tail + 4), excl: 'AGENTS.md:' + (tail + 5)
      },
      r: runExits(d)
    };
  })();
  record('55pathspec 魔块分两格：非排除六形（glob／根相对／点斜杠／icase／literal）落 `pathspec-magic` 并**出声**，清一色排除仍落 `pathspec-filter`；正控四条 —— 真目标混魔块照旧判 hit、告警恰好 4 枚点名那一枚、会红一枚都不多（仍 12）、⛔ 这一格不许把「目标存在」说成「没有可判目标」（批次 428／队列 #231）',
    cellOf(pgRig.at.glob, pgRig.r) === 'pathspec-magic'
      && cellOf(pgRig.at.root, pgRig.r) === 'pathspec-magic'
      && cellOf(pgRig.at.mixed, pgRig.r) === 'pathspec-magic'
      && cellOf(pgRig.at.real, pgRig.r) === 'hit'
      && cellOf(pgRig.at.excl, pgRig.r) === 'pathspec-filter'
      && pgRig.r.cells['pathspec-magic'] === 3
      && pgRig.r.cells['pathspec-filter'] === 1
      && pgRig.r.warnings.filter(function (w) { return /pathspec 魔块/.test(w); }).length === 4
      && pgRig.r.problems.length === 12
      && !pgRig.r.problems.some(function (p) { return /:\(glob\)|CHANGELOG\.md/.test(p); })
      && !pgRig.r.warnings.some(function (w) { return /CHANGELOG\.md/.test(w); }),
    'glob=' + cellOf(pgRig.at.glob, pgRig.r) + '／根相对=' + cellOf(pgRig.at.root, pgRig.r)
      + '／排除混非排除=' + cellOf(pgRig.at.mixed, pgRig.r) + '／真目标混=' + cellOf(pgRig.at.real, pgRig.r)
      + '／清一色排除=' + cellOf(pgRig.at.excl, pgRig.r)
      + '／格数 magic=' + (pgRig.r.cells['pathspec-magic'] || 0) + ' filter=' + (pgRig.r.cells['pathspec-filter'] || 0)
      + '／魔块告警=' + pgRig.r.warnings.filter(function (w) { return /pathspec 魔块/.test(w); }).length
      + '／会红=' + pgRig.r.problems.length);

  // ---- 56～59（批次 436／队列 #249）：取证件名那一维 —— 六格分账、段锚在承重、face 读不出只出声 ----
  function evFace(files, dirs) {
    var f = { state: 'ok', files: {}, dirs: {}, why: '' };
    (files || []).forEach(function (x) { f.files[x] = 1; });
    (dirs || []).forEach(function (x) { f.dirs[x] = 1; });
    return f;
  }
  var EV_FACE_KEEP = ['keep-1fd1c8df.log', 'hand-1fd1c8df.txt', 'x.js'];
  var EV_FACE_DIRS = ['real-edge-profile', 'partners'];
  // 最新段里六格各摆一枚；历史段（第二段）再摆一枚**同样悬空**的名作反控
  var EV_PAGE = [
    '### 批次 436 · 今天',
    '',
    '- 在场 `.workbuddy/keep-1fd1c8df.log`',
    '- 悬空 `.workbuddy/gone-1fd1c8df.log`',
    '- 目录 `.workbuddy/real-edge-profile`',
    '- 下一层 `.workbuddy/partners/board.md`',
    '- 泛指 `.workbuddy/t381-*`',
    '- 约定 `.workbuddy/main-active.stamp`',
    '- 断尾 `.workbuddy/t381-',
    '',
    '### 批次 436 · 昨天',
    '',
    '- 历史段也点一枚 `.workbuddy/gone-old-1fd1c8df.log`',
    ''
  ].join('\n');
  var EV_PAGE_H2 = ['### 1.65 · 今天', '', '- 在场 `.workbuddy/hand-1fd1c8df.txt`', ''].join('\n');
  // 同一页，但把悬空那枚整行搬进历史段（段锚没变）—— 只挪位置，不改判据
  var EV_PAGE_MOVED = EV_PAGE
    .replace('- 悬空 `.workbuddy/gone-1fd1c8df.log`\n', '')
    .replace('- 历史段也点一枚', '- 历史段也点一枚 `.workbuddy/gone-1fd1c8df.log`\n- 历史段另一点一枚');
  function evRead(docs) {
    return function (p) { return Object.prototype.hasOwnProperty.call(docs, p) ? docs[p] : null; };
  }
  var EV_DOCS = { 'CHANGELOG.md': EV_PAGE, 'HANDOVER.md': EV_PAGE_H2 };
  var evA = auditEvidence({ readOf: evRead(EV_DOCS), face: evFace(EV_FACE_KEEP, EV_FACE_DIRS) });
  var evB = auditEvidence({ readOf: evRead(EV_DOCS), face: evFace(EV_FACE_KEEP.concat(['gone-1fd1c8df.log']), EV_FACE_DIRS) });
  var evC = auditEvidence({ readOf: evRead({ 'CHANGELOG.md': EV_PAGE_MOVED, 'HANDOVER.md': EV_PAGE_H2 }), face: evFace(EV_FACE_KEEP, EV_FACE_DIRS) });
  var evD = auditEvidence({ readOf: function () { return '这一页没有段锚'; }, face: evFace(EV_FACE_KEEP, EV_FACE_DIRS) });
  var evE = auditEvidence({ readOf: evRead(EV_DOCS), face: { state: 'face-unreadable', files: {}, dirs: {}, why: 'ENOENT' } });
  record('56取证件那一格六格各自落位：在场／悬空／目录／下一层／泛指／约定／断尾各归自己那格，只有真不在盘那枚会红，且带的是段内绝对号',
    evA.sections.length === 2 && evA.sum.present === 2 && evA.sum.dir === 2 && evA.sum.glob === 1
      && evA.sum.convention === 1 && evA.sum.unreadable === 1 && evA.gone.length === 1
      && evA.gone[0].name === 'gone-1fd1c8df.log' && evA.gone[0].page === 'CHANGELOG.md' && evA.gone[0].line === 4
      && !evA.ok && evA.problems.length === 1,
    '在场=' + evA.sum.present + '／目录=' + evA.sum.dir + '／泛指=' + evA.sum.glob + '／约定=' + evA.sum.convention
      + '／读不出=' + evA.sum.unreadable + '／不在盘=' + evA.gone.length
      + '（' + evA.gone.map(function (g) { return g.page + ':' + g.line; }).join(',') + '）／会红=' + evA.problems.length);
  record('57那一格在承重而不是挡箭牌：只把盘上多出来的那枚认回来，六格枚数一枚不少（在场 3／目录 2／泛指 1／约定 1／读不出 1）、悬空掉到 0 而整档转绿 —— 判红的是「不在盘」这一格，不是「扫到了东西」',
    evB.ok && evB.gone.length === 0 && evB.sum.present === 3 && evB.sum.dir === 2 && evB.sum.glob === 1
      && evB.sum.convention === 1 && evB.sum.unreadable === 1 && evB.problems.length === 0,
    '在场=' + evB.sum.present + '／目录=' + evB.sum.dir + '／泛指=' + evB.sum.glob + '／约定=' + evB.sum.convention
      + '／读不出=' + evB.sum.unreadable + '／不在盘=' + evB.gone.length + '／会红=' + evB.problems.length);
  record('58段锚真在射程上：同一枚悬空名从最新段挪进历史段后 gone 归零（台账 append-only，历史段一枚都不判）；反控 —— 两页段锚都认不出时必红「这一轮没跑」，且枚数不许被读成「没有悬空件」',
    evC.ok && evC.gone.length === 0 && evC.sum.unreadable === 1
      && !evD.ok && evD.gone.length === 0 && evD.sections.length === 0 && evD.problems.length === 3
      && evD.problems.join(' ').indexOf('没跑') >= 0,
    '挪进历史段 gone=' + evC.gone.length + '（会红 ' + evC.problems.length + '）／无段锚 会红=' + evD.problems.length
      + ' 判了页=' + evD.sections.length + ' 不在盘=' + evD.gone.length);
  record('59face 读不出只出声不判红：`.workbuddy/` 是 gitignore 的本地取证区，换台机器没有它是常态 —— 这一态把枚数全落 unverifiable 并点名，⛔ 不许塌进「在场」也不许塌进「没有悬空」；正控是同一份页换回可读的面立刻出 1 枚悬空',
    evE.ok && !evE.faceOk && evE.warnings.filter(function (w) { return /unverifiable/.test(w); }).length === 1
      && evE.sum.unverifiable + evE.sum.glob + evE.sum.unreadable === evE.sum.tokens
      && evE.sum.present === 0 && evE.gone.length === 0 && evA.gone.length === 1,
    'state=' + evE.faceState + ' 枚数=' + evE.sum.tokens + ' 无证人=' + evE.sum.unverifiable
      + ' 在场=' + evE.sum.present + ' 告警=' + evE.warnings.length + '／可读面正控不在盘=' + evA.gone.length);

  // ---- 60～67（批次 483／队列 #294）：证件**身份**那一轴 —— 裸名形进账、名字对号、mtime 对日、掩码复用 ----
  function evFaceT(files, dirs, mt) { var f = evFace(files, dirs); f.mtimes = mt || {}; return f; }
  var ID_DAY = new Date(2026, 11, 23, 12, 0, 0).getTime();          // 本段日期（2026-12-23）当天中午
  var ID_BEFORE = new Date(2026, 11, 20, 9, 0, 0).getTime();        // 早于本段日
  var ID_AFTER = new Date(2026, 11, 25, 9, 0, 0).getTime();         // 晚于本段日
  var ID_FILES = ['hand-1fd1c8df.txt', 'knife483-1fd1c8df.log', 'trap484A-1fd1c8df.log', 'knife475-1fd1c8df.log',
    'old475-1fd1c8df.log', 'plain-1fd1c8df.log', 'trap485-1fd1c8df.log', 'nomt-1fd1c8df.log',
    'late483-1fd1c8df.log'];
  var ID_MT = {};
  ID_MT['knife483-1fd1c8df.log'] = ID_DAY; ID_MT['trap484A-1fd1c8df.log'] = ID_DAY;
  ID_MT['knife475-1fd1c8df.log'] = ID_BEFORE; ID_MT['old475-1fd1c8df.log'] = ID_DAY;
  ID_MT['plain-1fd1c8df.log'] = ID_DAY; ID_MT['trap485-1fd1c8df.log'] = ID_DAY;
  ID_MT['late483-1fd1c8df.log'] = ID_AFTER;                          // nomt 故意不给 ⇒ 量不到那一格
  var ID_PAGE = [
    '### 批次 483 · 2026-12-23 · 身份段',
    '',
    '- 本批裸名 `knife483-1fd1c8df.log`',
    '- 同一枚再写全 `.workbuddy/knife483-1fd1c8df.log`',
    '- 占了后面的号 `trap484A-1fd1c8df.log`',
    '- 只是引用旧件 `knife475-1fd1c8df.log`',
    '- 当天动过别批件 `old475-1fd1c8df.log`',
    '- 名里没有号 `plain-1fd1c8df.log`',
    '- 掩码那一枚 `trap485-1fd1c8df.log`（当时按下一批号写的）',
    '- mtime 量不到 `nomt-1fd1c8df.log`',
    '- 晚于本段日 `late483-1fd1c8df.log`',
    '- 裸名却不在盘 `vanished-1fd1c8df.log`',
    '',
    '### 批次 475 · 2026-12-20 · 旧段',
    '',
    '- 旧段也点过 `old475-1fd1c8df.log` 与 `knife475-1fd1c8df.log`',
    ''
  ].join('\n');
  var ID_DOCS = { 'CHANGELOG.md': ID_PAGE, 'HANDOVER.md': EV_PAGE_H2 };
  var idR = auditEvidence({ readOf: evRead(ID_DOCS), face: evFaceT(ID_FILES, EV_FACE_DIRS, ID_MT) });
  // 反控 A：把「当时」两字摘掉，同一枚立刻参与红（掩码不是挡箭牌）
  var idUnmasked = auditEvidence({ readOf: evRead({
    'CHANGELOG.md': ID_PAGE.replace('（当时按下一批号写的）', '（按下一批号写的）'), 'HANDOVER.md': EV_PAGE_H2
  }), face: evFaceT(ID_FILES, EV_FACE_DIRS, ID_MT) });
  // 反控 B：删掉旧段那一行 —— 「别段也点过同名」这枚输入没了一条就归零（证它在承重）
  var idNoCross = auditEvidence({ readOf: evRead({
    'CHANGELOG.md': ID_PAGE.replace('- 旧段也点过 `old475-1fd1c8df.log` 与 `knife475-1fd1c8df.log`', '- 旧段换了个名 `other475-1fd1c8df.log`'),
    'HANDOVER.md': EV_PAGE_H2
  }), face: evFaceT(ID_FILES, EV_FACE_DIRS, ID_MT) });
  // 反控 C：段标题不带批次号也不带日期（`HANDOVER.md` 那一路）⇒ 身份轴整段读不出，只出声
  var idNoAnchorBatch = auditEvidence({ readOf: evRead({
    'CHANGELOG.md': '### 批次 （号丢了） · 今天\n\n- 点名 `trap484A-1fd1c8df.log`\n', 'HANDOVER.md': '### 1.99 无批次段\n\n- 点名 `old475-1fd1c8df.log`\n'
  }), face: evFaceT(ID_FILES, EV_FACE_DIRS, ID_MT) });
  record('60裸名那一形进账（反引号里整串就是件名）且不与前缀形重复计：' + ' 一枚名两形并写只算一次、'
      + '不在盘的裸名也落 gone 并带上 form=bare —— 批次 471 那三发正是以裸名写在段里、旧那一格一枚都没看见',
    idR.sum.tokens === 11 && idR.sum.bare === 9 && idR.sum.present === 10 && idR.gone.length === 1
      && idR.gone[0].name === 'vanished-1fd1c8df.log' && idR.gone[0].form === 'bare' && idR.gone[0].line === 12,
    '枚数=' + idR.sum.tokens + ' 裸名=' + idR.sum.bare + ' 在场=' + idR.sum.present
      + ' 不在盘=' + idR.gone.map(function (g) { return g.name + '/' + g.form + '@' + g.line; }).join(','));
  record('61名字四格各自落位（本批／别批／超前／无名），只有「超前」里**未被历史句掩码**的那枚参与红；段号读不出单列一格 —— ⛔ 压成「对得上／对不上」两态',
    idR.sum.nameSelf === 3 && idR.sum.nameOlder === 2 && idR.sum.nameFuture === 2 && idR.sum.nameNoTok === 3
      && idR.sum.nameNoBatch === 1 && idR.misnamed.length === 1 && idR.misnamed[0].name === 'trap484A-1fd1c8df.log',
    '本批=' + idR.sum.nameSelf + '／别批=' + idR.sum.nameOlder + '／超前=' + idR.sum.nameFuture
      + '／无名=' + idR.sum.nameNoTok + '／段号读不出=' + idR.sum.nameNoBatch + '／会红=' + idR.misnamed.length);
  record('62时刻轴五格分开（当天／早于／晚于／段日期读不出／mtime 量不到），且「晚于本段日」只出声不判红 —— 跨零点重跑与收尾回填都是合规成因，拿它判红就是逼人改史',
    idR.sum.timeSame === 6 && idR.sum.timeBefore === 1 && idR.sum.timeAfter === 1 && idR.sum.timeUnreadable === 1
      && idR.sum.timeUndated === 0 && idR.warnings.filter(function (w) { return /晚于/.test(w); }).length === 1,
    '当天=' + idR.sum.timeSame + '／早于=' + idR.sum.timeBefore + '／晚于=' + idR.sum.timeAfter
      + '／无日期=' + idR.sum.timeUndated + '／量不到=' + idR.sum.timeUnreadable + '／告警=' + idR.warnings.length);
  record('63「本轮在别批证件上落了盘」那一格由 mtime 承重，不是由名字承重：同一枚别批号，mtime 早于本段日 = 只是引用（不红），mtime 在本段当天且别段也点过名 = 红；反控 —— 把旧段那行换掉，跨段集合断了立刻归零',
    idR.occupied.length === 1 && idR.occupied[0].name === 'old475-1fd1c8df.log' && idR.sum.timeBefore === 1
      && idR.problems.join(' ').indexOf('old475') >= 0 && idR.problems.join(' ').indexOf('knife475') < 0
      && idNoCross.occupied.length === 0,
    '跨批占用=' + idR.occupied.map(function (o) { return o.name; }).join(',') + '（会红共 ' + idR.problems.length
      + ' 条）／拆掉跨段引用后=' + idNoCross.occupied.length);
  record('64历史句掩码复用**同一份** `EXIT_HISTORY`（⛔ 本件不起第二份）：带「当时」那枚不落红但仍计入 masked 与名字轴；反控 —— 只摘掉「当时」两字，同一枚立刻红',
    idR.sum.masked === 1 && idR.misnamed.length === 1 && idUnmasked.sum.masked === 0 && idUnmasked.misnamed.length === 2
      && idUnmasked.problems.length === idR.problems.length + 1,
    '掩码=' + idR.sum.masked + ' 红=' + idR.misnamed.length + '／摘掩码后 掩码=' + idUnmasked.sum.masked
      + ' 红=' + idUnmasked.misnamed.length);
  record('65段批次号／日期读不出时整段落 `no-section-batch` 与 `undated`：只出声并点名为什么读不出，⛔ 不许读成「名字都对得上」、也不许拿今天顶成本段日期',
    idNoAnchorBatch.sum.nameNoBatch === 2 && idNoAnchorBatch.sum.nameFuture === 0 && idNoAnchorBatch.misnamed.length === 0
      && idNoAnchorBatch.warnings.length >= 1 && /批次/.test(idNoAnchorBatch.warnings.join(' ')),
    '段号读不出=' + idNoAnchorBatch.sum.nameNoBatch + ' 超前=' + idNoAnchorBatch.sum.nameFuture
      + ' 告警=' + idNoAnchorBatch.warnings.length + '（' + idNoAnchorBatch.warnings.join(' | ').slice(0, 70) + '）');
  record('66取数层那一格（判定层吃的就是它）：`e2e466c` 取 466 而不是那枚孤零的 2、`t415-fix5687` 取最左的 415、'
      + '会话号 `status-9b9cc386.md` 与 8 位日期 `readme-facade-draft-20261204.md` 都取不到号、无号件名交 null',
    evBatchToken('e2e466c-1fd1c8df.log') === 466 && evBatchToken('t415-fix5687-1fd1c8df.py') === 415
      && evBatchToken('status-9b9cc386.md') === null && evBatchToken('readme-facade-draft-20261204.md') === null
      && evBatchToken('plain-1fd1c8df.log') === null && evBatchToken('bridge313.log') === 313,
    ['e2e466c', 't415-fix5687', 'status-9b9cc386.md', 'readme-facade-draft-20261204.md', 'plain-1fd1c8df.log', 'bridge313.log']
      .map(function (n) { return n + '→' + evBatchToken(n); }).join(' / '));
  record('67每一枚红都自带处置出口（⛔ 只报警不指路）：占了后面的号要点名「重跑并改本批号／写成历史句」两条路，'
      + '跨批占用要点名「另起一枚带本批次号的件名」，且都带段内绝对号；正控 —— 三条红各出现一次、互不重复',
    idR.problems.length === 3 && idR.problems.every(function (p) { return /改法|另起|留在盘上/.test(p); })
      && idR.problems.filter(function (p) { return /占了后面|排在\*\*本段/.test(p); }).length === 1
      && idR.problems.filter(function (p) { return /落了盘/.test(p); }).length === 1
      && idR.problems.filter(function (p) { return /盘上没有/.test(p); }).length === 1,
    '红=' + idR.problems.length + ' 条：' + idR.problems.map(function (p) { return p.slice(0, 22); }).join(' ｜ '));

  // ---- 68～74（批次 526／队列 #337）：证人**句段里的加粗读数**在场对账 ----
  // ⚠️ 正文里每个数都自带非数字边界 —— `bnNorm` 会把换行删掉，两行数字贴在一起就会毁掉「独立成词」那一维
  //    （第一发就踩过：`2535679` 紧跟在 `201820` 后面时前面是数字，硬对上会被读成嵌字）。
  var BN_A = 'bnA-1fd1c8df.txt', BN_GONE = 'bnGone-1fd1c8df.txt', BN_W = EV_PREFIX + 'bnA-1fd1c8df.txt';
  var BN_BODY = 'problems 无\nrows 若干\n量得 2535679 字节\n共 0 条\n嵌字 201820 一枚\n';
  var BN_BODY_NOD = 'problems 无\nrows 十二\n量得 2535679 字节\n嵌字 251825 一枚\n';      // 抹掉那枚独立的 0
  var BN_BODY_STD = BN_BODY + '另有 182 单独一行\n';                                      // 182 有了独立那一形
  var BN_PAGE = [
    '### 批次 526 · 今天',
    '',
    '- 量到 **' + '2535679' + '** 字节（证人 `' + BN_W + '`）',
    '- 尺面 problems **' + '0' + '** 条（证人 `' + BN_W + '`）',
    '- 证人 `' + BN_W + '` 里那枚 **182** 只在长数字里出现过',
    '- 数出来 **77** 枚（证人 `' + BN_W + '`）',
    '- 当时证人 `' + BN_W + '` 记的是 **88**',
    '- 证人 `' + BN_W + '` 说的是 **99**，没写它怎么来的',
    '- 证人 `' + EV_PREFIX + BN_GONE + '` 说的 **123456** 早不清了',
    '- 这一行只提名证人 `' + BN_W + '`，一个加粗数都没写',
    '',
    '### 批次 525 · 昨天',
    '',
    '- 历史段里也有一条：证人 `' + BN_W + '` 说的是 **444444**，没写它怎么来的',
    ''
  ].join('\n');
  var BN_PAGE_H2 = ['### 1.155 · 今天', '', '- 这一节没有可比对的读数', ''].join('\n');
  // 历史段那一枚搬进最新段（只挪位置、不改判据）—— 用来证「段锚真在射程上」
  var BN_PAGE_MOVED = BN_PAGE
    .replace('- 历史段里也有一条：证人 `' + BN_W + '` 说的是 **444444**，没写它怎么来的\n', '')
    .replace('- 这一行只提名证人', '- 最新段也来一条：证人 `' + BN_W + '` 说的是 **444444**，没写它怎么来的\n- 这一行只提名证人');
  var BN_BOARD = '| #337 | owner=1fd1c8df | 证人 `' + BN_W + '` 量到 **2535679** 字节 |';
  var BN_BOARD_NOROW = '# 交接板\n\n- 这一版没有编号行\n';
  var BN_KOU_PAGE = [
    '### 批次 526 · 今天', '',
    '- 证人 `' + BN_W + '` 说的是 **5150**，现读那一份就在盘上',
    '- 证人 `' + BN_W + '` 说的是 **5250**，没写它怎么来的',
    ''
  ].join('\n');
  var BN_MASK_PAGE = [
    '### 批次 526 · 今天', '',
    '- 当时证人 `' + BN_W + '` 说的是 **6160**',
    '- 按史实证人 `' + BN_W + '` 说的是 **6260**',
    '- 证人 `' + BN_W + '` 说的是 **6360**，没写它怎么来的',
    ''
  ].join('\n');
  var BN_EMPTY_PAGE = ['### 批次 526 · 今天', '', '- 证人 `' + BN_W + '` 在盘上，本段一个加粗数都没写', ''].join('\n');
  function bnStrip(s, w) { return s.split(w).join(''); }
  function bnFace(o) {
    o = o || {};
    var docs = {};
    docs['CHANGELOG.md'] = o.page == null ? BN_PAGE : o.page;
    docs['HANDOVER.md'] = o.pageH2 == null ? BN_PAGE_H2 : o.pageH2;
    var body = o.body == null ? BN_BODY : o.body;
    return boldNumberFace({
      readOf: function (p) { return Object.prototype.hasOwnProperty.call(docs, p) ? docs[p] : null; },
      bodyOf: function (n) { return n === BN_GONE ? null : body; },
      boardOf: function () { return o.board == null ? BN_BOARD : o.board; }
    });
  }
  var bnA = bnFace();
  record('68七格各自落位（⛔ 压成两态）：硬对上／薄对上(1 位数)／嵌在长数字里／0 命中有口径／0 命中历史句／0 命中裸说／句段有数而证人全不在盘，各占一格、只有裸说那格会红，红名带段内绝对号与件名',
    bnA.sum.checked === 7 && bnA.sum.hard === 2 && bnA.sum.thin === 1 && bnA.sum.embedded === 1
      && bnA.sum.missKou === 1 && bnA.sum.missMask === 1 && bnA.sum.missBare === 1 && bnA.sum.noWitness === 1
      && bnA.sum.noSeg === 1 && bnA.sum.cited === 9 && bnA.sum.names === 9 && bnA.sum.live === 8 && bnA.sum.absent === 1
      && bnA.problems.length === 1 && /CHANGELOG\.md:8/.test(bnA.problems[0]) && /\*\*99\*\*/.test(bnA.problems[0])
      && bnA.problems[0].indexOf(BN_W) >= 0 && /改法三选一/.test(bnA.problems[0]),
    '可比对=' + bnA.sum.checked + ' 硬=' + bnA.sum.hard + ' 薄=' + bnA.sum.thin + ' 嵌=' + bnA.sum.embedded
      + ' 口径=' + bnA.sum.missKou + ' 掩码=' + bnA.sum.missMask + ' 裸说=' + bnA.sum.missBare
      + ' 无证人=' + bnA.sum.noWitness + ' 抽不出数=' + bnA.sum.noSeg + ' 会红=' + bnA.problems.length);
  record('69位数只削弱**对上**那一侧：把证人里那枚独立的 `0` 抹掉（改成汉字），`**0**` 立刻从薄对上掉进裸说并加一条红 —— 这一格在承重，⛔ 拿「它就一位数」当豁免（本维立案那枚 `problems **0**` 正是一位数）',
    (function () { var b = bnFace({ body: BN_BODY_NOD });
      return b.sum.thin === 0 && b.sum.missBare === 2 && b.problems.length === 2
        && b.problems.join(' ').indexOf('**0**') >= 0 && b.sum.checked === bnA.sum.checked; })(),
    '换正文后 薄=' + bnFace({ body: BN_BODY_NOD }).sum.thin + ' 裸说=' + bnFace({ body: BN_BODY_NOD }).sum.missBare
      + ' 会红=' + bnFace({ body: BN_BODY_NOD }).problems.length + '（原面 薄=' + bnA.sum.thin + ' 裸说=' + bnA.sum.missBare + '）');
  record('70「独立成词」在承重：证人只有 `201820` 时 `**182**` 落嵌字（不算对上），正文里补一枚独立的 `182` 后同一句立刻变硬对上 —— 反控证明那把边界表达式没有形同虚设',
    (function () { var c = bnFace({ body: BN_BODY_STD });
      return bnA.sum.embedded === 1 && c.sum.embedded === 0 && c.sum.hard === bnA.sum.hard + 1 && c.problems.length === 1; })(),
    '仅长数字 嵌=' + bnA.sum.embedded + ' 硬=' + bnA.sum.hard + '／补独立一枚后 嵌=' + bnFace({ body: BN_BODY_STD }).sum.embedded
      + ' 硬=' + bnFace({ body: BN_BODY_STD }).sum.hard);
  record('71取数口径那一维把「只报」与「会红」切开，且 `现读` 真在表上：同一枚裸数，句子写「现读」落口径只报、什么都不写落裸说会红 —— 摘掉 `现读` 那一项，合规写法立刻变红',
    BN_KOU.test('现读') && !BN_KOU.test('说的是') && (function () { var k = bnFace({ page: BN_KOU_PAGE });
      return k.sum.missKou === 1 && k.sum.missBare === 1 && k.problems.length === 1
        && k.problems[0].indexOf('**5250**') >= 0; })(),
    '口径面 有口径=' + bnFace({ page: BN_KOU_PAGE }).sum.missKou + ' 裸说=' + bnFace({ page: BN_KOU_PAGE }).sum.missBare
      + ' 会红=' + bnFace({ page: BN_KOU_PAGE }).problems.length + '／BN_KOU 含现读=' + BN_KOU.test('现读'));
  record('72历史句掩码复用**同一份** `EXIT_HISTORY`（⛔ 本维不起第二份）：「当时」与「按史实」都落掩码只报；反控 —— 只摘掉这两个掩码词，同一枚数立刻变两枚裸说',
    (function () { var m = bnFace({ page: BN_MASK_PAGE }), u = bnFace({ page: bnStrip(bnStrip(BN_MASK_PAGE, '当时'), '按史实') });
      return m.sum.missMask === 2 && m.sum.missBare === 1 && m.problems.length === 1
        && u.sum.missMask === 0 && u.sum.missBare === 3 && u.problems.length === 3; })(),
    '带掩码 掩码=' + bnFace({ page: BN_MASK_PAGE }).sum.missMask + ' 裸说=' + bnFace({ page: BN_MASK_PAGE }).sum.missBare
      + ' 会红=' + bnFace({ page: BN_MASK_PAGE }).problems.length + '／摘掩码后 掩码='
      + bnFace({ page: bnStrip(bnStrip(BN_MASK_PAGE, '当时'), '按史实') }).sum.missMask
      + ' 裸说=' + bnFace({ page: bnStrip(bnStrip(BN_MASK_PAGE, '当时'), '按史实') }).sum.missBare);
  record('73段锚真在射程上：同一枚裸数留在历史段不判红（台账 append-only，历史面一枚都不回改）、把它挪进最新段立刻多出那条红；板认不出 `^| #NNN |` 行时单独占一格出声，⛔ 读成「板干净」',
    (function () { var h = bnFace({ page: BN_PAGE.replace('- 证人 `' + BN_W + '` 说的是 **99**，没写它怎么来的', '- 这一枚已挪走') });
      var mv = bnFace({ page: BN_PAGE_MOVED });
      var nb = bnFace({ board: BN_BOARD_NOROW });
      return h.problems.length === 0 && h.sum.checked === 6
        && mv.problems.length === 2 && mv.problems.some(function (p) { return p.indexOf('**444444**') >= 0; })
        && nb.warnings.join(' ').indexOf('认不出') >= 0 && nb.problems.length === 1
        && nb.scopes.some(function (s) { return s.unreadable === true; }); })(),
    '裸数在历史段 会红=' + bnFace({ page: BN_PAGE.replace('- 证人 `' + BN_W + '` 说的是 **99**，没写它怎么来的', '- 这一枚已挪走') }).problems.length
      + '／挪进最新段 会红=' + bnFace({ page: BN_PAGE_MOVED }).problems.length
      + '／板无编号行 告警=' + bnFace({ board: BN_BOARD_NOROW }).warnings.length);
  record('74靶子为空那一格会出声：最新段与板都读回来了、却一枚可比对的数都没扫到时必带「判据在跑但靶子为空」那句告警，⛔ 把这轮的绿读成「台账里的数都有盘证」（§5 空尺那一格）',
    (function () { var e = bnFace({ page: BN_EMPTY_PAGE, pageH2: BN_PAGE_H2, board: '# 交接板\n\n| #337 | owner=none | 没有数字 |\n' });
      return e.sum.checked === 0 && e.ok === true
        && e.warnings.filter(function (w) { return /靶子为空/.test(w); }).length === 1; })(),
    (function () { var e = bnFace({ page: BN_EMPTY_PAGE, board: '# 交接板\n\n| #337 | owner=none | 没有数字 |\n' });
      return '可比对=' + e.sum.checked + ' 告警=' + e.warnings.length + ' 会红=' + e.problems.length; })());

  var n = cases.length;
  cases.forEach(function (c) {
    console.log((c.pass ? '  [ok]   ' : '  [FAIL] ') + c.label + (c.detail ? '  —— ' + c.detail : ''));
  });
  if (!okAll) {
    console.log('自测未通过：' + cases.filter(function (c) { return !c.pass; }).length + '/' + n + ' 格红');
  } else {
    console.log('自测通过（共 ' + n + ' 格）');
  }
  return { ok: okAll, cells: n };
}

/* ------------------------------------------------------------------ CLI */

/** 整页档的出口句读数（与 `auditFiles` 同一张面，两族各判各的格子）。 */
function exitsOnPages() {
  var face = docFace();
  return auditExits({
    pages: readRealPages(face.list), pageList: face.list, srcOf: srcFromDisk,
    poolOf: trackedPool, trackedOf: trackedFromGit, zeroExitGuard: true
  });
}
/** 历轮台账那一档「说 0 而目标今天有命中」的**只读名册** —— 只出数，⛔ 不判红。
 *
 *  批次 425（队列 #228）立这一把的来由：批次 424 把两本台账整页并进扫描面实测红 24 条，其中 10 枚是
 *  zero-lie；逐枚量完（证件 `.workbuddy/t425-zerolie2-1fd1c8df.txt`）剩 9 枚，且 9 枚说的都是**当天那一次
 *  读数**（锚在「进表之前／补记前／改前／本轮现读」那一族，或只靠 `### 批次 N` 那个带日期的段题）。
 *  出路既不是给历轮段落开「历史句」第三档（现行两面一枚靶子都没有，就是一把 §5 的空尺），也不是把台账
 *  并回闸面（那会逼历史段改史 —— 批次 390 走过一次，不再走）；而是**带时刻的只读口径**：每枚印出所属
 *  批次段题，段题就是「这句说的是哪一天」，判不判交给人，枚数永远不进退出码。
 *  ⚠️ 三态各占一格（§2 #12）：名册有枚／一枚都没有／整页读不回。后两态措辞不同 ——
 *     ⛔ 读不回不许塌进「名册 0 枚」，那正是 §5 那种永远绿的空尺。
 *  @param {{pages?:Object, pageList?:string[], srcOf?:Function, poolOf?:Function, trackedOf?:Function}} opts
 *     全部可注入（自测不落盘）；真跑一律现读盘。
 *  @returns {{rows:Array, unreadable:string[], lines:string[], stats:string[]}} `lines` 就是要印的那几句话
 */
function zeroLieRoster(opts) {
  var o = opts || {};
  var list = o.pageList && o.pageList.length ? o.pageList : LEDGER_SECTIONS.map(function (s) { return s.page; });
  var anchorOf = {};
  LEDGER_SECTIONS.forEach(function (s) { anchorOf[s.page] = s.anchor; });
  var readOf = o.srcOf || srcFromDisk;
  var pages = {};
  var unreadable = [];
  list.forEach(function (p) {
    var t = o.pages ? o.pages[p] : readOf(p);
    if (typeof t !== 'string' || !t) unreadable.push(p + '（' + (o.pages ? '名单里有这一页，内容空／没喂进来' : '整页读不出来') + '）');
    else pages[p] = t;
  });
  // ⛔ 这里**不带** `assertZeroLive`：闸面才要求「说 0 就得今天是 0」，这一档只把「今天有命中」量出来给人看。
  var res = auditExits({
    pages: pages, pageList: list, srcOf: readOf, poolOf: o.poolOf || trackedPool,
    trackedOf: o.trackedOf || trackedFromGit, zeroExitGuard: true
  });
  var marksCache = {};
  function sectionFor(page, lineNo) {
    if (!marksCache[page]) {
      var ls = String(pages[page] || '').split(/\r?\n/);
      var re = anchorOf[page] || /^### /;
      var marks = [];
      var alt = [];
      for (var i = 0; i < ls.length; i++) {
        var t = String(ls[i]).replace(/^#+\s*/, '').replace(/^> \*\*/, '').slice(0, 60);
        if (re.test(ls[i])) marks.push({ at: i + 1, title: t });
        else if (ROSTER_ALT.test(ls[i])) alt.push({ at: i + 1, title: t });
      }
      marksCache[page] = { marks: marks, alt: alt };
    }
    function pick(ms) {
      var got = null;
      for (var k = 0; k < ms.length; k++) { if (ms[k].at <= lineNo) got = ms[k]; else break; }
      return got;
    }
    // 主锚拿得到就用主锚；一枚都在它前面（`HANDOVER.md` 顶部那段历轮摘要）才退到**行内时刻**
    return pick(marksCache[page].marks) || pick(marksCache[page].alt);
  }
  var rows = res.exits.filter(function (e) { return e.cell === 'zero-witness' && e.n > 0; }).map(function (e) {
    var parts = String(e.at).split(':');
    var sec = sectionFor(parts[0], Number(parts[1]));
    return {
      at: e.at, page: parts[0], line: Number(parts[1]), n: e.n, needle: e.needle,
      section: sec ? sec.title : '（这一页一个段锚都没命中 —— 时刻读不出，那一格单独占）',
      sectioned: !!sec
    };
  });
  var lines = [];
  if (unreadable.length) {
    lines.push('读不回：' + unreadable.join(' / ')
      + ' —— 单独占一格，⛔ 不许读成「名册 0 枚」（§2 #12：不知道 ≠ 没有）');
  } else if (!rows.length) {
    lines.push('名册 0 枚 —— 只说明这一档今天没有「说 0 而目标有命中」的句子，'
      + '⛔ 不说明名册在跑，更不许读成「台账都干净」（§5 判据自指＝永远绿的空尺）');
  } else {
    var noTime = rows.filter(function (r) { return !r.sectioned; }).length;
    lines.push('名册 ' + rows.length + ' 枚（时刻读不出的 ' + noTime + ' 枚）—— 逐枚要人工判「当天那一次读数」还是'
      + '「今天仍该 0」；这一档⛔ 不进退出码（§4 末 append-only，史实句不回改）');
  }
  return { rows: rows, unreadable: unreadable, lines: lines, stats: res.stats };
}

/**
 * 队列 #229（批次 426）· 回写锚撞车名册 —— **只出数，⛔ 永不判红**。量两形：
 *   ① 同名节标题：插新节时锚定那一行标题，重名 ⇒ `append-anchor=2`、一次性脚本当场拒写（批次 424 撞的就是这一形）；
 *   ② 表格行尾样板串：同一句话被抄进多行 ⇒ 拿行尾当锚也撞（批次 425 撞的是这一形，`tools/README.md` 里
 *      「**独立报红**：加载真源失败不早退…」那一句在 3 行尾巴上都在）。
 * 为什么不进取活格子当红闸：`docs/AGENTS-why.md` 的同名节是 AGENTS §0「同 §N 标题下逐字落档」**设计出来的**，
 * `CHANGELOG.md` 那几组躺在历轮段落里 —— 把它们改成唯一只能靠改史或给活指针换锚，而 §4 末是 append-only。
 * @param {{pages?:Object, pageList?:string[], srcOf?:Function, poolOf?:Function, trackedOf?:Function}} opts
 * @returns {{rows:Array, unreadable:string[], lines:string[]}}
 */
function anchorClashRoster(opts) {
  var o = opts || {};
  var pool = (o.poolOf || trackedPool)();
  var face = docFace(pool);
  var seen = {};
  var list = (o.pageList && o.pageList.length ? o.pageList : face.list.concat(LEDGER_PAGES)).filter(function (p) {
    if (seen[p]) return false;
    seen[p] = 1;
    return true;
  });
  var readOf = o.srcOf || srcFromDisk;
  var pages = {};
  var unreadable = [];
  list.forEach(function (p) {
    var t = o.pages ? o.pages[p] : readOf(p);
    if (typeof t !== 'string' || !t) unreadable.push(p + '（' + (o.pages ? '名单里有这一页，内容空／没喂进来' : '整页读不出来') + '）');
    else pages[p] = t;
  });
  var rows = [];
  Object.keys(pages).forEach(function (p) {
    var ls = String(pages[p]).split(/\r?\n/);
    var byHead = {};
    var byTail = {};
    for (var i = 0; i < ls.length; i++) {
      var s = String(ls[i]).trim();
      var m = /^(#{1,4})\s+(.+)$/.exec(s);
      if (m) {
        var t = m[2].trim();
        if (t) (byHead[t] || (byHead[t] = [])).push(i + 1);
        continue;
      }
      // 表格行只认**尾巴**：整行相同是合法样板（同一句纪律抄进几行），而回写脚本恰恰拿行尾当锚
      if (s.length >= 80 && /^\|.*\|$/.test(s)) {
        var k = s.slice(-60);
        (byTail[k] || (byTail[k] = [])).push(i + 1);
      }
    }
    Object.keys(byHead).forEach(function (t) {
      if (byHead[t].length > 1) rows.push({ page: p, kind: 'heading', title: t.slice(0, 56), n: byHead[t].length, at: byHead[t] });
    });
    Object.keys(byTail).forEach(function (t) {
      if (byTail[t].length > 1) rows.push({ page: p, kind: 'rowtail', title: t.slice(-46), n: byTail[t].length, at: byTail[t] });
    });
  });
  var lines = [];
  if (unreadable.length) {
    lines.push('读不回：' + unreadable.join(' / ')
      + ' —— 单独占一格，⛔ 不许读成「名册 0 组」（§2 #12：不知道 ≠ 没有）');
  } else if (!rows.length) {
    lines.push('名册 0 组 —— 只说明这一档今天没量到撞车的回写锚，'
      + '⛔ 不说明名册在跑，更不许读成「门面都干净」（§5 判据自指＝永远绿的空尺）');
  } else {
    var h = rows.filter(function (r) { return r.kind === 'heading'; }).length;
    var tt = rows.filter(function (r) { return r.kind === 'rowtail'; }).length;
    var spots = rows.reduce(function (a, r) { return a + r.n; }, 0);
    lines.push('名册 ' + rows.length + ' 组（同名节标题 ' + h + ' 组／行尾样板 ' + tt + ' 组，共 ' + spots + ' 枚落点）'
      + ' —— 回写前照着它换锚；⛔ 不改标题、不进退出码（§4 末 append-only：要唯一就得改史或打烂活指针）');
  }
  return { rows: rows, unreadable: unreadable, lines: lines, scanned: Object.keys(pages).length };
}

function reportExits(res, tag) {
  res.stats.forEach(function (s) { console.log('  · ' + s); });
  if (process.argv.indexOf('--report') >= 0) {
    res.exits.forEach(function (e) {
      if (e.cell === 'not-a-command') return;                 // 那两千多枚反引号片段不必逐条列
      console.log('    ' + e.at + '  ' + e.cell
        + (e.n ? '  命中=' + e.n : '') + (e.needle ? '  串=' + JSON.stringify(String(e.needle).slice(0, 34)) : '')
        + (e.where ? '  实在=' + e.where.join(' ') : '') + (e.why ? '  因=' + e.why : ''));
    });
  }
  res.warnings.forEach(function (w) { console.log('  [warn] ' + w); });
  if (!res.ok) {
    res.problems.forEach(function (p) { console.log('  [FAIL] ' + p); });
    console.log(tag + '出口句对账未通过：' + res.problems.length + ' 条');
    return false;
  }
  console.log(tag + '出口句对账：' + (res.cells.hit || 0) + ' 枚真能认回东西，会红格 0 条（' + res.stats[1] + '）');
  return true;
}

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) {
    var r = runSelfTest();
    process.exit(r.ok ? 0 : 2);
  }
  if (argv.indexOf('--evidence') >= 0) {
    var er = auditEvidence({});
    er.sections.forEach(function (s) {
      console.log('  · ' + s.page + ' 认到「' + s.title + '」行 ' + s.from + '…' + s.to + '（只判这一段，点名 ' + s.tokens + ' 枚）');
    });
    er.stats.forEach(function (s) { console.log('  · ' + s); });
    er.warnings.forEach(function (w) { console.log('  [warn] ' + w); });
    if (!er.ok) {
      er.problems.forEach(function (p) { console.log('  [FAIL] ' + p); });
      console.log('取证件在场对账未通过：' + er.problems.length + ' 条');
      process.exit(1);
    }
    console.log('取证件在场对账通过：最新那一批的段点名的件全在盘上（历史段一枚都不判）');
    process.exit(0);
  }
  if (argv.indexOf('--exits') >= 0) {
    var both = auditExitFaces();
    console.log('== 出口句对账（整页档）==');
    var a = reportExits(both.whole, '整页档');
    console.log('== 出口句对账（台账最新段）==');
    var b = reportExits(both.led, '台账档');
    both.sections.forEach(function (s) {
      console.log('  · ' + s.page + ' 认到「' + s.title + '」行 ' + s.from + '…' + s.to + '（只判这一段）');
    });
    process.exit(a && b ? 0 : 1);
  }
  if (argv.indexOf('--zerolie') >= 0) {
    // ⚠️ 这一发**只出数**：枚数多少都不进退出码。要判红的是第 43 项那两面（`--exits`），不是这里。
    var zr = zeroLieRoster({});
    console.log('== 历轮台账整页 ·「说 0 而目标今天有命中」只读名册（⛔ 不判红）==');
    if (zr.unreadable.length) {
      zr.lines.forEach(function (l) { console.log('  · ' + l); });
      process.exit(1);                                   // 页面读不回是**量不到**，不是「没有」
    }
    zr.rows.forEach(function (r) {
      console.log('  · ' + r.at + '  今天命中 ' + r.n + ' 枚  时刻=「' + r.section + '」'
        + '  串=' + JSON.stringify(String(r.needle || '').slice(0, 46)));
    });
    zr.lines.forEach(function (l) { console.log('  · ' + l); });
    process.exit(0);
  }
  if (argv.indexOf('--dupanchor') >= 0) {
    var dr = anchorClashRoster({});
    console.log('== 回写锚撞车 · 只读名册（⛔ 不判红）：同名节标题 ＋ 表格行尾样板串 ==');
    console.log('  · 扫 ' + dr.scanned + ' 页（整页面 ∪ 两本台账）');
    if (dr.unreadable.length) {
      dr.lines.forEach(function (l) { console.log('  · ' + l); });
      process.exit(1);                                  // 量不到 ≠ 没有（§2 #12）
    }
    var byPage = {};
    dr.rows.forEach(function (r) { (byPage[r.page] || (byPage[r.page] = [])).push(r); });
    Object.keys(byPage).sort().forEach(function (p) {
      var rs = byPage[p];
      console.log('  · ' + p + '：' + rs.length + ' 组／' + rs.reduce(function (a, r) { return a + r.n; }, 0) + ' 枚落点');
      rs.sort(function (a, b) { return b.n - a.n || (a.kind < b.kind ? -1 : 1); }).forEach(function (r) {
        console.log('      - [' + (r.kind === 'heading' ? '节标题' : '行尾样板') + '] 命中 ' + r.n
          + ' 枚  行=' + r.at.slice(0, 8).join(',') + (r.at.length > 8 ? '…' : '') + '  「' + r.title + '」');
      });
    });
    dr.lines.forEach(function (l) { console.log('  · ' + l); });
    process.exit(0);                                    // ⛔ 组数永不进退出码
  }

  if (argv.indexOf('--boldnum') >= 0) {
    // 两件事各印各的：**本轮面**判红（退出码只看它），**整档名册**只出数（⛔ 不进退出码）。
    var bf = boldNumberFace({});
    console.log('== 加粗读数在场对账（本轮面：台账最新段 + 交接板最新一行）==');
    bf.stats.forEach(function (s) { console.log('  · ' + s); });
    bf.scopes.forEach(function (s) {
      console.log('  · ' + s.page + (s.unreadable ? ' 读不出（单独一格，⛔ 当干净）'
        : ' 认到行 ' + s.from + '…' + s.to + '（提到证人 ' + s.r.cited + ' 行／可比对 ' + s.r.checked + ' 枚）'));
    });
    bf.warnings.forEach(function (w) { console.log('  [warn] ' + w); });
    var zs = boldNumRoster({});
    console.log('== 整档加粗读数 · 只读名册（⛔ 不判红）==');
    Object.keys(zs.perFile).forEach(function (p) {
      var q = zs.perFile[p];
      console.log('  · ' + p + '：全文提到证人 ' + q.cited + ' 行／可比对 ' + q.checked + ' 枚 → 硬 ' + q.hard
        + '／薄 ' + q.thin + '／嵌 ' + q.embedded + '／0 命中（口径 ' + q.missKou + '／掩码 ' + q.missMask
        + '／裸说 ' + q.missBare + '）／证人不在盘 ' + q.absent + ' 枚件名');
    });
    zs.rows.slice(0, 60).forEach(function (x, i) {
      console.log('  ' + (i + 1) + '. [' + x.cell + '] ' + x.page + ':' + x.line + ' **' + x.num + '** —— …' + x.seg + '…');
    });
    if (zs.rows.length > 60) console.log('  …另有 ' + (zs.rows.length - 60) + ' 枚（截到 60 枚，⛔ 拿这份当全量清单）');
    zs.lines.forEach(function (l) { console.log('  · ' + l); });
    if (bf.problems.length) {
      bf.problems.forEach(function (p) { console.log('  [FAIL] ' + p); });
      console.log('加粗读数对账未通过：' + bf.problems.length + ' 条');
      process.exit(1);
    }
    console.log('加粗读数对账：本轮面 ' + bf.sum.checked + ' 枚可比对，裸说那格 0 条（名册 ' + zs.rows.length + ' 枚只出数）');
    process.exit(0);
  }
  if (argv.indexOf('--ledger') >= 0) {
    var lr = auditLedger({});
    lr.stats.forEach(function (s) { console.log('  · ' + s); });
    // ⚠️ 段题与区间**必须印出来**：「最新那一段」是按盘上段序认的，段序一旦反过来就会认错落点，
    //    而格数照样够、闸门照样绿 —— 那一眼是判据的一部分（§2 #12：看不见不等于对）。
    lr.sections.forEach(function (s) {
      console.log('  · ' + s.page + ' 认到「' + s.title + '」行 ' + s.from + '…' + s.to
        + '（全页同形段 ' + s.matched + ' 段，只判这一段）');
    });
    if (argv.indexOf('--report') >= 0) {
      lr.ptrs.forEach(function (p) {
        console.log('    ' + p.page + ':' + p.line + '  →  ' + (p.bare ? '裸号 ' : '') + p.file + ':' + p.num
          + (p.code ? '  [代码]' : '  [文档·不判]') + (p.masked ? '  已指出口/历史' : '  **写死未指出口**'));
      });
    }
    lr.warnings.forEach(function (w) { console.log('  [warn] ' + w); });
    if (!lr.ok) {
      lr.problems.forEach(function (p) { console.log('  [FAIL] ' + p); });
      console.log('台账档活指针对账未通过：' + lr.problems.length + ' 条');
      process.exit(1);
    }
    console.log('台账档活指针对账：' + lr.sections.length + '／' + LEDGER_SECTIONS.length
      + ' 页「最新那一批的段」共 ' + lr.ptrs.length + ' 枚指针，代码那一族 ' + lr.codeCount
      + ' 枚全部指到出口或写成历史（**历史段一枚都不判**，§4 末 append-only）');
    process.exit(0);
  }
  var face = docFace();
  var res = auditFiles({
    pages: readRealPages(face.list), pageList: face.list,
    lineCountOf: lineCountFromDisk,
    trackedOf: trackedFromGit
  });
  res.stats.push('整页档那一面的宽度：地板 ' + PAGES.length + ' 页 ＋ 并进来的文档页 '
    + (face.extra || 0) + ' 页 ⇒ 共 ' + face.list.length + ' 页（' + face.state
    + (face.why ? '：' + face.why : '') + '）');
  res.face = face;
  if (argv.indexOf('--json') >= 0) {
    console.log(JSON.stringify({ tool: NAME, ok: res.ok, problems: res.problems, warnings: res.warnings, stats: res.stats, ptrs: res.ptrs }));
    process.exit(res.ok ? 0 : 1);
  }
  res.stats.forEach(function (s) { console.log('  · ' + s); });
  if (argv.indexOf('--report') >= 0) {
    res.ptrs.forEach(function (p) {
      console.log('  ' + p.page + ':' + p.line + '  →  ' + (p.bare ? '裸号 ' : '') + p.file + ':' + p.num
        + (p.code ? '  [代码]' : '  [文档·不判]') + (p.masked ? '  已指出口/历史' : '  **写死未指出口**'));
    });
  }
  res.warnings.forEach(function (w) { console.log('  [warn] ' + w); });
  if (!res.ok) {
    res.problems.forEach(function (p) { console.log('  [FAIL] ' + p); });
    console.log('活指针对账未通过：' + res.problems.length + ' 条');
    process.exit(1);
  }
  console.log('活指针对账：' + face.list.length + ' 页 ' + res.ptrs.length + ' 枚指针，代码那一族 ' + res.codeCount
    + ' 枚全部指到出口或写成历史（' + res.stats.join('；') + '）');
  process.exit(0);
}

if (require.main === module) main();

module.exports = {
  NAME: NAME, PAGES: PAGES, CODE_EXT: CODE_EXT, MASK: MASK, LEDGER_SECTIONS: LEDGER_SECTIONS,
  docFace: docFace, DOC_PAGE_EXT: DOC_PAGE_EXT,
  parseSpan: parseSpan, auditFiles: auditFiles, readRealPages: readRealPages,
  collectSpans: collectSpans, parseGrep: parseGrep, pathspecExclude: pathspecExclude,
  grepToJs: grepToJs, rxCount: rxCount,
  auditExits: auditExits, auditExitFaces: auditExitFaces, exitsOnPages: exitsOnPages,
  zeroLieRoster: zeroLieRoster,
  anchorClashRoster: anchorClashRoster,
  trackedPool: trackedPool, srcFromDisk: srcFromDisk,
  latestBatchSection: latestBatchSection, auditLedger: auditLedger,
  evidenceFace: evidenceFace, scanEvidence: scanEvidence, auditEvidence: auditEvidence,
  scanBoldNums: scanBoldNums, boldNumberFace: boldNumberFace, boldNumRoster: boldNumRoster,
  bnBoardRow: bnBoardRow, bnRx: bnRx, BN_KOU: BN_KOU,
  evFlatNames: evFlatNames, evBareNames: evBareNames, evBatchToken: evBatchToken,
  evCtx: evCtx, evOtherNames: evOtherNames, evDateIndex: evDateIndex,
  lineCountFromDisk: lineCountFromDisk, trackedFromGit: trackedFromGit,
  cleanFixture: cleanFixture, runSelfTest: runSelfTest
};
