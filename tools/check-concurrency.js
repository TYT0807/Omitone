#!/usr/bin/env node
/**
 * 起手先问这一件：「现在有没有另一个会话正在写同一批文件」—— 判据来自**盘上证据**，不是自报。
 *
 *   node tools/check-concurrency.js                     只读探针：这一轮能不能改文件
 *   node tools/check-concurrency.js --session=abc       我自己的会话号（stamp 里那个 session 与我相同就不算证据）
 *   node tools/check-concurrency.js --stamp-mine        声明那条没有 session 字段的 stamp 就是我写的
 *   node tools/check-concurrency.js --window=600        换窗口（秒），默认 720（=12 分钟）
 *   node tools/check-concurrency.js --window-min=40     同一件事按**分**说；两个都给时按更宽的那一发，并说出谁赢了
 *   node tools/check-concurrency.js --mine=CHANGELOG.md,tools/check.js
 *                                                       把「窗口内新且脏」里**本会话刚改的那几份**声明出来（批次 301 / 队列 #108）：
 *                                                       只有条子新鲜、归因到本会话、且**每一**份脏文件都在名单里才放行；
 *                                                       漏一份照旧按别人在写。名单里那些 mtime **早于认领**的，走
 *                                                       `self-claimed / mine-declared-preclaim` 那一格（批次 306 / 队列 #111），
 *                                                       句子里点名是哪几份、基准取的是哪一枚时刻
 *   条子里那句 `window=<分>` 只把窗口**放宽**（不收窄、封顶 180 分钟），读不出与超上限各单独占一格
 *   node tools/check-concurrency.js --json              机器读的那份
 *   node tools/check-concurrency.js --selftest          逐格对照，不碰盘
 *   node tools/check-concurrency.js --done --session=abc 收尾交回：**只删自己那一发**认领条子
 *   node tools/check-concurrency.js --task=#121 --session=abc
 *                                                       顺带问**第二道**（批次 319 / 队列 #121）：这一件活登记在谁名下。
 *                                                       读数取自 `.workbuddy/partners/board.md` 那一行写的 `owner=<会话号>`；
 *                                                       只有「板上写着别家的号」与「同一号有两个不同 owner」拦线（exit 1），
 *                                                       没登记 / 旧写法没 owner / 一行点了几枚号 / 板读不出 / 已交回
 *                                                       **各占一格说话并放行**，谁都不许塌进「没人领，所以可以领」。
 *   node tools/check-concurrency.js --recheck --session=abc
 *                                                       同一套参数**再问一发**并对账（批次 406 / 队列 #209）：
 *                                                       两发逐字段一致才承认这一发放行；给出不同判定＝按没放行（1），
 *                                                       只跑到一发＝读不出（2）—— 拿不到"第二次同样的读数"就当证据不足。
 *   node tools/check-concurrency.js --no-remote         起手第三腿（批次 470 / 队列 #281）默认**现读远端那一发**：
 *                                                       匿名 `git ls-remote --heads` 问一次当前分支在远端的 sha，
 *                                                       与本机 `HEAD` 比出九格（`equal`／`behind`／`ahead`／`diverged`／
 *                                                       `unknown-direction`／`branch-absent`／`detached`／`unreadable`／`skipped`）。
 *                                                       它**只打印、永不拦线**：治的是批次 465 那一族 —— 提交走 REST 出口
 *                                                       被重签成新 sha，下一轮拿本机头当"远端那一发"就读旧了。
 *                                                       离线或通道已知不通才带这一枚；带了也只会少打印那一行。
 *
 * ## 为什么仓库里要有这一件（2026-11-22 现场，`notes/ledger-165-draft.md`）
 *
 * 接手卡的第 2 步把「`.workbuddy/main-active.stamp` 在 12 分钟内」当成**唯一**闸门。
 * 2026-11-22 00:35~00:43 实测过它的两种错法，方向相反、代价一样高：
 *
 * 1. **报错人**：那一枚新鲜 stamp 的内容是 `2026-11-22T00:35:40+08:00`，那是**我自己**写的；
 *    真正在写的窗口（`src/page/62-tasks-run.js` mtime 00:40:14，比 stamp 还晚 4.5 分钟）**从没登记过**。
 *    于是 stamp 那一格指着我，动手的是别人。
 * 2. **永远判不出安静**：反过来只看「12 分钟内有没有文件被动过」也会锁死人 ——
 *    01:20:43 那一次 `page.js` / `62-tasks-run.js` / `60-tasks-detect.js` 三份同戳，
 *    而 `git status` 里 `60-tasks-detect.js` **是干净的**（它最后一次提交还停在 20:45 的 `a82505d`）。
 *    那是**注入 → 逐字节还原**留下的时间戳：有人刚跑完一轮反向验证并收干净了尾，**不是此刻在写**。
 *    只看 mtime 会把已经收尾的轮次读成活跃写入者，接手会话就永久停在只读轮 ——
 *    会误报的守卫和没有守卫一样害人（AGENTS §5）。
 *
 * ## 所以判据是两条一起问，缺一不算「有人在写」
 *
 *   腿 1  自报层（`main-active.stamp`）：新鲜**且归因得到是别人**才阻塞。
 *         条子里 `mode=read`（协议补丁 #224）→ 语义是"这一轮只读"，放行由腿 2 给，落 `other-reading` 单独说话；
 *         `mode=write` 或没有这一枚照旧阻塞（向后兼容），认不出的值按最保守的 write 处置。
 *         stamp 陈旧**永远不能**用来证明没人写 —— 它只记录"谁最后自觉登记过一次"。
 *         条子里可加一枚 `claimedAt=<同一形状>`，说的是**首次认领**那一刻（批次 306 / 队列 #111）：
 *         行首那一枚按协议是**最近一次 touch**（「干活过程中每完成一步就再 touch 一次」），
 *         所以它天生量不到「什么时候开始干的」—— 于是「先改台账、收尾才认领」这一族正常工序
 *         会被读成"认领前就脏着"，`self-claimed` 结构上不可达（批次 304 现场两半）。
 *         ⚠️ `claimedAt=` 只改**标签**（把"本轮刚改"与"认领前就已脏"分开说），**不改放行、不参与新鲜度** ——
 *         拿它把一条早就没人碰的条子读成新鲜，等于把自报条变成永久门卡。
 *         写了却读不出 / 在未来 / 比行首那次 touch 还新，三格各自退回行首那一枚当基准并单独说话。
 *         ⚠️ **但行首那一枚是自报的**（批次 406 / 队列 #209）：立这一维之前，全文一次都没问过条子的
 *         盘上 `mtime`（`grep -n "STAMP" | grep statSync` 命中 0 发），"距今几分钟"100% 由**手敲的文本**算出来。
 *         现场量到的正是这一族：同一发命令，文本说 14 分钟、按 OS 时钟独立算 mtime 是 **651** 分钟。
 *         现在腿 1 有**第二枚独立读数**：`stampCorr()` 拿文本与 mtime 对撞，物理不变量只有一条 ——
 *         内容里那枚时刻不可能晚于文件被写的那一刻。`text-newer`（文本比盘新出容差 2 分钟以上）与
 *         `stat-unreadable`（mtime 量不到）**撤回放行**，落 `writing / stamp-uncorroborated`（exit 1）；
 *         `agree` / `disk-newer`（盘更新，偏旧是保守方向）照旧放行，`absent` / `no-text` /
 *         `single-reading` 各占一格说话（AGENTS §2 #12）。
 *   腿 2  盘上层：**mtime 落在窗口内** 与 **`git status` 里带改动** 两条同时成立才算活跃写入者。
 *         只有 mtime 新（树干净）= 刚有人还原过 → `restored-not-writing`，明说"可以动"。
 *         只有脏（mtime 陈旧）= 未提交的半成品 → `orphan-dirty`，不锁死整轮，但那几份不许 `git add`。
 *   两条都读不出（`git status` 跑不出来 / `stat` 拿不到）→ `unreadable` 单独占一格，
 *         **不许塌进「安静」**（AGENTS §2 #12），出口码 2 与阻塞的 1 分家。
 *
 * 构建产物 `page.js` 的 mtime 只说「跑过一次 concat」，**不单独当写者证据** ——
 * 要问的是它的输入：`src/page/*.js` 与 `manifest.content_scripts[0].js` 那 15 份。
 *
 * ⚠️ 除 `--done` 那一发之外**一个字都不写**：只 `stat` 与跑 `git status` / `git log` 两条只读命令，
 * 带超时。`--done` 是全场唯一的动盘出口，而它删的只可能是**本会话自己写的那一发条子**
 * （归因不到、是别人的、读不出的，一律不删并单独说话）；往后进 stamp 用 Write 落，不在这把尺里。
 *
 * ## 第二道问的是「归谁」，不是「谁在写」（批次 319 / 队列 #121）
 *
 * 腿 1 / 腿 2 管的是**文件** —— 此刻有没有人在改同一批字节。板队尾那一件活归谁，是**正交的另一维**：
 * 现场（批次 315）两家在没有 brief 的情况下同做同一条队列条目，而 §1.05 腿 2 读的是 `git status`，
 * `.workbuddy/` 整个躺在 gitignore 区 —— 那一腿**对任务板结构性失明**（AGENTS §7.11 同一族）。
 * 所以归属不能停在散文里：写成板那一行的 `owner=<会话号>`，由 `--task=#NN` 读回来，
 * 挂在**大家都在跑的这一条起手命令**上，而不是另开一条"记得先看板"的自觉。
 * 两维各说各的：文件维度 blocked 才是「本轮收窄」，只有条目维度拦人时首行说的是
 * 「文件可以动，条目归别家」—— 压成两态就会把"换一条领"读成"停工"。
 */
'use strict';

var fs = require('fs');
var path = require('path');
var spawnSync = require('child_process').spawnSync;
// 剥注释只有一把尺（AGENTS §5 / 第 45 项）：接线那一族要问的是**有效行**，
// 所以这里薄委托真源，⛔ 不抄第二把（批次 469 实测：不剥注释时把那一行整段注释掉照旧绿）。
var stripComments = require('./strip-comments.js');

var ROOT = path.join(__dirname, '..');
var STAMP = path.join(ROOT, '.workbuddy', 'main-active.stamp');
var DEFAULT_WINDOW_MS = 12 * 60 * 1000;
// 条子里那句 `window=<分>` 的天花板（批次 297 / 队列 #100）。封顶管的是**手滑那一头**：
// `window=999999` 这种写法会把 repo 永久锁死，而一把恒红的闸与没有闸一样害人（AGENTS §5）。
var WINDOW_CAP_MS = 180 * 60 * 1000;
var GIT_TIMEOUT_MS = 15000;

// ---- 起手第三腿：远端那一发（批次 470 / 队列 #281）----
// 现场那一案（批次 465）：提交走仓里那条 REST 出口，远端被**重签**成新的一发，本机头原地不动；
// 通道恢复前谁拿 `git rev-parse HEAD` 当「远端那一发」就会读旧。这一腿只为一句承诺存在：
// **远端那一发必须由起手这一发命令现读，不许从本机头推**。
// 三条边界，缺一条这一腿就比没有更贵：
// ① 只读、只打印 —— ⛔ 参与退出码（网络抖一下就把全场锁死，与恒红的闸一样害人，AGENTS §5）；
// ② ⛔ 替人 `fetch` / `reset` —— 那两条动盘，而这一件打印的是「一个字节都没写」（AGENTS §7.1）；
// ③ 匿名读 —— 凭据不进 argv 也不进打印（AGENTS §7.3 那条「输出可能带令牌」在这一腿是同一条规矩）。
var REMOTE_TIMEOUT_MS = 6000;
// net 族那几枚处置句的**唯一真源**（批次 492 / 队列 #303）：`REMOTE_WHYS` 里那几枚从这一枚派生，
// ⛔ 在下面把名字再抄一遍 —— 抄第二份的坏法不是"两份迟早分家"那么温和：往处置句加第五枚（比如 `dns`）
// 而名单没跟上，批次 479 那枚普查照旧只问老几枚，那句新处置**永远没有夹具**也永远不会红。
var NET_WHY_PHRASES = {
  timeout: '超时（这一腿封顶 ' + Math.round(REMOTE_TIMEOUT_MS / 1000) + ' 秒）',
  spawn: 'git 本身起不来',
  auth: '要凭据或被拒（匿名读被挡）',
  net: '网络那一层不通'
};
var REMOTE_STATES = ['equal', 'behind', 'ahead', 'diverged', 'unknown-direction',
  'branch-absent', 'detached', 'unreadable', 'skipped'];
var REMOTE_WHYS = ['no-url', 'no-branch', 'local-head'].concat(Object.keys(NET_WHY_PHRASES));
// 冻结那一发的前缀（与 `GIT_STATUS_ARGV` 同一族）：URL 与分支是读数，只能接在后面，不在调用点手敲命令名。
// ⚠️ **不再把分支名当模式传过去**（批次 495 / 队列 #306）：带模式时回包只有那一支，门面对账就得再花一发网络钱；
//    不带模式一发拿全部分支，多认一枚 `refs/heads/main` 不加钱 —— 代价是取 sha 必须按**完整 ref 名**精确认（见 `remoteHeadSha`）。
var LS_REMOTE_PREFIX = Object.freeze(['-c', 'credential.helper=', 'ls-remote', '--heads']);

// ---- 起手第三腿的第二问：门面对账（批次 495 / 队列 #306）----
// 离线那把尺（`tools/audit-facade-ref.js`）比的永远是**本机记的那枚 ref**，所以它看不见「真远端前进了而本机没
// fetch」—— 那一形的 `same` 只证到上次 fetch 那一刻。这一格不新立判定：五态直接交回那把尺的 `judge(…,
// source:'live-remote')`（⛔ 抄第二本口径），这里只补它离线时根本不知道形状的三格成因（没问／远端没这一支／尺不在）。
// 三条边界与第三腿同规：只读、只打印、⛔ 参与退出码，且⛔ 让工程自检默认走网络（离线可得是那把尺的前提）。
var LIVE_MAIN_REF = 'refs/heads/main';
var FACADE_STATES = ['same', 'behind', 'ahead', 'diverged', 'unknown-direction',
  'no-live-main', 'unreadable', 'skipped'];
// 那五态的句子住隔壁那把尺；只有这三格是本件自己写的（离线时那把尺根本不知道远端长成什么样）——
// 名单**由这条减法决定**，⛔ 手抄第二本（抄了就有两份会各自腐烂的"哪些态交回判定"）。
var FACADE_LOCAL_STATES = ['no-live-main', 'unreadable', 'skipped'];
// 判定真源住隔壁那把尺；require 不回来时**单独占一格**（§2 #14「不知道」不许实现成「这一拍什么都不说」）
var facadeRuler = null;
try { facadeRuler = require('./audit-facade-ref.js'); } catch (eRuler) { facadeRuler = null; }

// ---- 条子的**盘证**那一维（批次 406 / 队列 #209）----
// 立这一维之前，全文一次都没有问过 `main-active.stamp` 的 mtime（`grep -n "STAMP" | grep statSync` 命中 0 发）：
// 新鲜度 100% 来自条子文本里那枚**手敲的** ISO。现场量到的正是这一族 —— 同一发门印「条子距今 14 分钟」，
// 而按 OS 时钟独立算那枚 mtime 是 **651** 分钟（`node tools/check-concurrency.js` 起手，2026-12-16 隔夜续工）。
// 物理不变量只有一条：**内容里那枚时刻不可能晚于文件被写的那一刻**（正常写入 mtime ≥ 文本 ISO）。
// 反过来的那一大族（文本比盘新）没有盘上证据，就是拿一张自己填的票开自己的门 ⇒ 撤回放行。
// 容差只管写盘与取钟之间的顺序差和时钟抖动；现场那对读数差 637 分钟，量级差十万八千里，取小了不会漏。
var STAMP_CORR_TOL_MS = 2 * 60 * 1000;
var STAMP_CORRS = ['agree', 'text-newer', 'disk-newer', 'no-text', 'single-reading', 'stat-unreadable', 'absent'];
// `kind:'corr'` 那几格对钟用的那一枚固定现场钟 —— 与 `nowMs` 同族：年龄由**两枚读数之差**算，锚死一枚才不会随墙钟漂。
var CORR_NOW = Date.parse('2026-12-16T10:00:00Z');

// 0 = 可以动；1 = 有人在写 / 有未提交的别人改动（本轮收窄处置）；2 = 读不出（**不许读成"没事"**）
var EXIT = { open: 0, blocked: 1, unreadable: 2 };

// ---- 条目归属那一维（批次 319 / 队列 #121）----
// 任务板在 gitignore 区：§1.05 腿 2 读的是 `git status`，对这一份文件**一个字都量不到**，
// 所以归属必须有自己的一格读数，不能指望文件那一维替它说话。
var BOARD = path.join(ROOT, '.workbuddy', 'partners', 'board.md');
// 「已交回」的几种写法：交回的人写的值，语义是"谁都能领"，**不是**"归他"。
var TASK_RELEASED = { 'none': 1, 'no-one': 1, '无': 1, '交回': 1, '没人': 1 };
// 数字边界是这一维最要紧的一手：`#12` 命中 `#121` 会让一枚没登记的号读成"有主"（AGENTS §5「数字前缀骗锚」在这一维的形状）。
// ⚠️ 但**承重的是 ownerCensus 里 `distinct[wanted]` 那一枚精确键比对，不是正则里的前瞻** ——
//    `(?!\d)` 跟在贪心 `\d+` 后面、且后面再没有别的式子，结构性不可能失败；批次 319 拿 422 行语料
//    （17 个手写形状 + 板上全部带 `#` 的行）逐行比过两种写法的命中，**差异 0 行**（`.workbuddy/probe121-re-1fd1c8df.js`）。
//    一枚永远不会失败的守卫比没有守卫更贵（它会让下一轮把"摘掉它"当反面证人），所以不留，改在自证里钉真那一手。
var ITEM_NUM_RE = /#(\d+)/g;
var OWNER_TOKEN_RE = /(?:^|[^\w])owner=([^\s、，,;；：:（）()【】<>|`"'~]*)/g;
var OWNER_ANY_RE = /(?:^|[^\w])owner=/;
var TASK_STATES = ['not-asked', 'bad-task', 'no-board', 'not-registered', 'no-owner', 'ambiguous',
  'self-unknown', 'mine', 'other', 'conflict', 'released'];

function argStr(name, dflt) {
  var pre = '--' + name + '=';
  for (var i = 2; i < process.argv.length; i++) {
    if (process.argv[i].indexOf(pre) === 0) return process.argv[i].slice(pre.length);
  }
  return dflt;
}
function hasFlag(name) {
  return process.argv.indexOf('--' + name) !== -1;
}

/** 窗口换算成"分钟"那个整数（报告与台账里的句子都用它，别在多处各写一遍除法） */
function winMin(ms) {
  return Math.round((Number(ms) > 0 ? Number(ms) : DEFAULT_WINDOW_MS) / 60000);
}

/**
 * 命令行那两个口子 → 一个窗口 + 说得出谁赢了（批次 297 / 队列 #100）。
 *
 * 立这一格的起因不是"少一个语法糖"：`AGENTS.md` §1.05 与 `tools/README.md` 那张工具表**都写着
 * `--window-min=`**，而老那发解析只按前缀 `--window=` 匹配 —— 于是 `--window-min=40` 一个字都不生效，
 * 认领条子的人以为自己把窗口放到了 40 分钟，问门的人 12 分钟就放行。两个人同一批文件上动手，
 * 落到的正是 AGENTS §3.4 那族「工具都报成功、只有最后一个生效」。**承诺了却没实现比没承诺更危险**，
 * 因为它读起来像已经防住了（口径同批次 111 那条：闸门写在文档里、没有任何东西执行它）。
 *
 * 两个都给时取**更宽**那一发：这一族唯一安全的失败方向是"多等一会儿"，不是"早放行"。
 * 给了却读不出正数（`--window-min=abc` / `--window=`）单独占一格并说话，不许静默按默认走（§2 #12）。
 *
 * @param secText --window= 的原始串（秒），minText --window-min= 的原始串（分）；没给传 null
 * @returns {{windowMs:number, src:string, note:string}} `windowMs=0` 表示"照默认走"
 */
function cliWindow(secText, minText) {
  var rows = [['--window=<秒>', secText, 1000], ['--window-min=<分>', minText, 60000]];
  var got = [];
  var junk = [];
  rows.forEach(function (r) {
    if (r[1] === null || r[1] === undefined) return;
    var n = Number(String(r[1]).trim());
    if (isFinite(n) && n > 0) got.push({ name: r[0], ms: n * r[2] });
    else junk.push(r[0].split('=')[0] + '=' + String(r[1]).trim().slice(0, 16));
  });
  if (!got.length) {
    return {
      windowMs: 0,
      src: junk.length ? 'invalid' : 'default',
      note: junk.length ? '给的 ' + junk.join(' / ') + ' 读不出正数，照默认 ' + winMin(DEFAULT_WINDOW_MS) + ' 分钟走' : ''
    };
  }
  got.sort(function (a, b) { return b.ms - a.ms; });
  var win = got[0];
  return {
    windowMs: win.ms,
    src: got.length > 1 ? 'both-max' : (win.name.indexOf('min') >= 0 ? 'window-min' : 'window-sec'),
    note: got.length > 1
      ? '两个口子都给了（' + got.map(function (g2) { return g2.name + ' → ' + winMin(g2.ms) + ' 分钟'; }).join('、') + '），按更宽的 ' + win.name
      : ''
  };
}

// ---------------------------------------------------------------------------
// 判定层：纯函数，读数进、格子出。真跑与 --selftest 的合成读数走的是同一把尺。
// ---------------------------------------------------------------------------

/**
 * g = {
 *   windowMs,
 *   stampState:  'fresh' | 'stale' | 'absent' | 'unparsed' | 'unreadable',
 *   stampAgeMs,  stampSession, stampMine (bool：调用方声明那条无 session 的 stamp 是自己写的),
 *   gitErr,                  // 字符串 = `git status` 没跑出来
 *   statErr,                 // 字符串 = 有要问的文件连"在不在"都答不上来
 *   dirty: [{ path, isBuild, isDoc, ageMs|null }],   // git status 里的跟踪改动（未跟踪不算）
 *   mine: ['CHANGELOG.md', …] | '逗号串',  // 调用方声明「本会话这一轮刚改的那几份」（批次 301 / 队列 #108）
 *                                          // 只在腿 1 归因到本会话时才生效，且**一份都不许漏**
 *   freshCleanBuild,         // mtime 新但 git 干净的构建输入枚数（还原形状）
 *   commitAgeMs|null,        // 最近一次提交距今（只作参考，永不单独阻塞）
 *   concatAgeMs|null         // page.js 的 mtime 距今（只作参考，见文件头那条口径）
 * }
 */
function classify(g) {
  if (!g) return out('unreadable', 'no-input', EXIT.unreadable, '没有读数进来（调用方连 `probe()` 都没跑到）—— 这一格是读不出，不许读成"安静"。', true,
    '先问通不通：`node tools/check-concurrency.js --session=<本会话号>` 手跑一次；require 进来的调用方检查它喂 classify 的读数不是空的。');

  var windowMs = Number(g.windowMs) > 0 ? Number(g.windowMs) : DEFAULT_WINDOW_MS;
  var stamp = String(g.stampState || 'absent');
  var dirty = Array.isArray(g.dirty) ? g.dirty : [];
  var freshDirty = dirty.filter(function (d) { return typeof d.ageMs === 'number' && d.ageMs <= windowMs; });

  // ---- 腿 1：自报层。只有"新鲜 + 归因得到是别人"才阻塞 ----
  // 顺序要紧：这一发在 git 能不能读之前判（§selftest 第 16 格）—— 别人自报在写的时候，
  // 不管我们量不量得动盘都要先把这一轮收窄，两条证据不存在"谁读不到就当没有"。
  // mode= 一枚（协议补丁 #224，对端会话 1fd1c8df 2026-11-22 提）：条子的语义是"我要写"，
  // 只读轮拿它当"告知"会把 12 分钟窗口对全场重开。`mode=read` 不阻塞、只登记"有人在只读"；
  // `mode=write` 或**没有这一枚**照旧阻塞（向后兼容旧格式）；认不出的值按最保守的 write 处置 ——
  // 不许把"读不出"塌进放行那一格（AGENTS §2 #12）。
  var stampForeign = stamp === 'fresh' && g.stampMine !== true &&
    (!g.stampSession || !g.selfSession || g.stampSession !== g.selfSession);
  var stampReadAnnounce = false;
  if (stampForeign) {
    var sMode = String(g.stampMode || 'write');
    if (sMode === 'read') {
      stampReadAnnounce = true;   // 放行由腿 2 给；活跃写入者照样被 dirty-fresh 逮住
    } else {
      var noSess = !g.stampSession;
      return out('writing', noSess ? 'stamp-fresh-nosession' : 'stamp-fresh', EXIT.blocked,
        '腿 1 命中：`main-active.stamp` 距今 ' + mins(g.stampAgeMs) + '，' +
        (noSess ? '**里面没写 `session=`，归因不到是谁登记的**' : '登记的是 `session=' + g.stampSession + '`，不是本会话（' + (g.selfSession || '(未带 --session)') + '）') +
        ' —— 保守按"有人在写"处置。' +
        (sMode !== 'write' ? ' 另：条子里 `mode=' + sMode + '` 这一枚认不出来（只认 `read` / `write` / 无字段），按最保守的 `write` 算。' : ''),
        true,
        noSess
          ? '如果那一行就是本会话自己写的，带 `--stamp-mine` 再问一次；否则按只读轮走。往后进 stamp 要写成 `<ISO 带时区>  session=<会话号>  mode=write`，归因就不用猜。'
          : '等它过期（窗口 ' + Math.round(windowMs / 60000) + ' 分钟），或确认那一轮已经收尾。');
    }
  }

  // ---- 腿 1 归因到**本会话**那一格（批次 301 / 队列 #108 的入口条件）----
  // 只认两种：调用方声明 `--stamp-mine`，或条子里 `session=` 与本会话逐字相同。
  // 不能拿 `!stampForeign` 顶替 —— 条子陈旧／缺席时 foreign 也是 false，而那一族
  // 证明不了「这一轮真认领过」，把别人的脏文件报成自己的就没了门槛（AGENTS §1.05）。
  var stampSelf = stamp === 'fresh' && (g.stampMine === true ||
    (!!g.stampSession && !!g.selfSession && String(g.stampSession) === String(g.selfSession)));

  // ---- 自报条子的**盘证**那一格（批次 406 / 队列 #209）----
  // `self-claimed` 那一格的全部依据就是"本会话确实认领过"，而认领那一刻只写在**手敲的文本**里。
  // 现场量到的形状：文本说距今 14 分钟、盘上 mtime 说 651 分钟，门照样按前者把 `--mine` 名单整体豁免。
  // 所以：归因到本会话 + 文本比文件被写的那一刻还新（或 mtime 根本量不到）⇒ 那一枚通行证没有盘证，**当没放行**。
  // ⚠️ 只在 `stampSelf` 那一支拦：别家的新鲜条子本来就已经在上面那格被阻塞，两族不叠话。
  var corr = String(g.stampCorr || '');
  if (stampSelf && (corr === 'text-newer' || corr === 'stat-unreadable')) {
    return out('writing', 'stamp-uncorroborated', EXIT.blocked,
      '条子归本会话（`session=' + (g.stampSession || '(靠 --stamp-mine)') + '`），可它**没有盘证**：' +
      (g.stampCorrNote || '文本与 mtime 对不上') + '。' +
      (corr === 'stat-unreadable' ? ' mtime 量不到时不许默认当成一致 —— 读不出就是没拿到第二次同样的读数。' : '') +
      ' 放行依据必须可复跑：拿不到盘上那枚独立读数，就当这一轮没认领（AGENTS §1.05 腿 1）。',
      true,
      '重新认领一次：行首那枚 ISO 从**现场钟**读回（别手敲、别复用上一发的文本），写完立刻 `stat` 复量 mtime 与文本对得上，再问这一发。');
  }

  // ---- 两条盘上证据都读不出 → 单独占一格 ----
  if (g.gitErr || g.statErr) {
    return out('unreadable', g.gitErr ? 'git-status' : 'stat', EXIT.unreadable,
      '腿 2 量不到：' + (g.gitErr
        ? '`git status --porcelain` 没跑出来（' + String(g.gitErr).slice(0, 120) + '）'
        : '有文件的 mtime 读不出来（' + String(g.statErr).slice(0, 120) + '）') +
      ' —— 这一格既不等于"有人在写"，**更不等于"安静"**（AGENTS §2 #12）。' +
      (stamp === 'stale' ? ' stamp 那条旧读数（距今 ' + mins(g.stampAgeMs) + '）不能替它说话 —— stamp 陈旧从来证明不了没人写。' : '') +
      ' 按最保守那一格处置：读不出就当有人在写（AGENTS §1.05）。',
      true,
      '先问通不通：`git status --porcelain` 手跑一次。读不出就多问一轮，别改判据、也别把这一轮当成安静。');
  }

  // ---- 腿 2 前半：脏 且 新 = 活跃写入者（除非**每一份**都在 `--mine` 名单里）----
  if (freshDirty.length) {
    var mc = mineCensus(g, freshDirty);
    var stampAgeTxt = typeof g.stampAgeMs === 'number' ? mins(g.stampAgeMs) : '(读不出)';
    if (stampSelf && !mc.missed.length) {
      var preN = mc.before.length;
      return out('self-claimed', preN ? 'mine-declared-preclaim' : 'mine-declared', EXIT.open,
        '窗口内新且脏的 ' + freshDirty.length + ' 份**全部**在 `--mine` 名单里（条子距今 ' + stampAgeTxt +
        '，基准取' + (REF_SRC_TXT[mc.refSrc] || mc.refSrc || '(读不出)') + '）—— 那是**本会话这一轮刚改的**，不是别人在写。走 ' +
        (preN ? 'self-claimed / mine-declared-preclaim' : 'self-claimed / mine-declared') + ' 那一格。' +
        '可以动、可以跑套件；提交时仍只 `git add` 名单里那几份（AGENTS §3.4）。' +
        (preN ? ' 其中 ' + preN + ' 份 mtime 早于认领（' + names2(mc.before.map(function (d) { return d.path; }), 4) + '）—— 那是「先把台账改完、收尾才认领」这一族正常工序，' +
          '不是别人在写：窗口只兜得住 ' + Math.round(windowMs / 60000) + ' 分钟内的脏，更旧的那一族落 `orphan-dirty`（那一格同样不许把工作树里那份别人的改动一起提交）。' : '') +
        (g.claimNote ? ' 另：' + g.claimNote + '。' : '') +
        (mc.unused.length ? ' 另：名单里有 ' + mc.unused.length + ' 份盘上并不脏（' + names2(mc.unused, 4) + '）—— 多半是名字打错或已经提交掉了，不影响放行，但要说出来（AGENTS §2 #12：对不上单独占一格）。' : ''),
        false,
        '提交只 `git add` 名单里那几份，别 `git add -A`／`git add .`（AGENTS §3.4）；下一轮换了别的文件，`--mine=` 名单要跟着换。名单是**手敲的**，尺只核「条子新鲜且归因到本会话 + 每一份窗口内新脏都在名单上 + 基准由盘上 mtime 与条子里那枚时刻算」这三样，' +
        '所以它挡得住"漏报"（漏一份照样阻塞），**挡不住你把别人刚改的那一份抄进名单** —— 那仍然是 AGENTS §3.4 里「提交掉别人的改动」那一族，靠 `git diff` 通读 + 只 add 名单里那几份兜底。');
    }
    var buildN = freshDirty.filter(function (d) { return d.isBuild; });
    var docN = freshDirty.filter(function (d) { return d.isDoc; });
    var fix = [];
    if (buildN.length) fix.push('不许 `npm run concat`（会把别人的半成品烘进 `page.js`，或把他们刚还原的字节顶掉）');
    if (docN.length) fix.push('两本台账与门面那一页别动（同一次提交会把别人的散文并进你这一个提交，AGENTS §3.4）');
    fix.push('要留证据就写进 `notes/` 草稿本（gitignore 区，不算交付）');
    if (mc.declared) fix.push('这一轮自己刚改的那几份：带 `--mine=<路径,路径>` 重新问一次（漏一份都不放行）');
    var mineRefuse = '';
    if (mc.declared) {
      var why = [];
      if (!stampSelf) why.push('腿 1 那条不新鲜或归因不到本会话（条子距今 ' + stampAgeTxt + '）—— 自认领只在「已认领」成立时才管用，否则等于谁都能把别人的脏文件报成自己的');
      if (mc.missed.length) why.push('窗口内新且脏的 ' + freshDirty.length + ' 份里有 ' + mc.missed.length + ' 份不在名单上（' + names(mc.missed, 4) + '）—— 漏一份就整格按别人在写');
      if (mc.before.length) why.push('名单里的 ' + mc.before.length + ' 份 mtime 早于认领条子（' + names(mc.before, 4) + '）—— 那是认领之前就已经脏着的旧账，本轮没有证据说它是这一家改的');
      mineRefuse = ' 另：带了 `--mine` ' + mc.declared + ' 份自认领，**没有生效** —— ' + why.join('；') + '。';
    }
    return out('writing', buildN.length ? 'dirty-fresh-build' : 'dirty-fresh', EXIT.blocked,
      '腿 2 命中：' + freshDirty.length + ' 份文件**既带未提交改动、mtime 又落在 ' +
      Math.round(windowMs / 60000) + ' 分钟内**（构建输入 ' + buildN.length + ' 份、文档 ' + docN.length + ' 份）—— ' +
      '有人正在写。最近动的：' + names(freshDirty, 4) + '。' +
      (stampSelf ? ' 另：腿 1 也新鲜，且 ' +
        (g.stampMine ? '调用方声明那一行是本会话自己写的（`--stamp-mine`）'
                    : 'stamp 里 `session=' + g.stampSession + '` 与本会话（' + (g.selfSession || '(未带)') + '）逐字相同') +
        '，所以那一格不算"别人在写"。' : '') + mineRefuse,
      true, fix.join('；'));
  }

  // ---- 只有脏、mtime 陈旧 = 未提交的半成品，不是活跃写入者 ----
  if (dirty.length) {
    var dBuild = dirty.filter(function (d) { return d.isBuild; });
    var dDoc = dirty.filter(function (d) { return d.isDoc; });
    var unknown = dirty.filter(function (d) { return typeof d.ageMs !== 'number'; });
    return out('orphan-dirty', dBuild.length ? 'dirty-stale-build' : 'dirty-stale', EXIT.open,
      dirty.length + ' 份未提交的改动，但 mtime 都在窗口之外（最老 ' + mins(oldest(dirty)) + '）—— ' +
      '**这不是活跃写入者**：那是一轮没收尾（或被中断）留下的半成品。' +
      (dBuild.length ? ' 其中构建输入 ' + dBuild.length + ' 份：' + names(dBuild, 4) : '') +
      (dDoc.length ? '；文档 ' + dDoc.length + ' 份：' + names(dDoc, 4) : '') +
      (unknown.length ? '；另有 ' + unknown.length + ' 份拿不到 mtime（多半是被删掉的那一类），拿不到就不算"新"。' : ''),
      false,
      '可以改文件，但**只许 `git add` 自己本轮那几份**，别人的改动一个字都不许提交（AGENTS §3.4「`git status` 里混进别人的改动」那一族）；' +
      (dBuild.length ? '构建输入脏着 → 别跑 `npm run concat`，那会把别人的改动一起烘进 `page.js`；' : '') +
      '先按 AGENTS §1.0 把这条排进队列并记下证据，别拿"没人认领"当"没有"。');
  }

  // ---- 只有 mtime 新、树干净 = 刚有人还原过（可以动）----
  if (Number(g.freshCleanBuild) > 0) {
    return out('restored-not-writing', 'mtime-fresh-clean', EXIT.open,
      g.freshCleanBuild + ' 份构建输入 mtime 落在 ' + Math.round(windowMs / 60000) + ' 分钟内，但 `git status` 里**一份都不脏** —— ' +
      '那是"注入 → 逐字节还原"或"重跑一次拼接"留下的时间戳，**不是此刻在写**。可以动。' +
      (typeof g.concatAgeMs === 'number' ? ' `page.js` 距今 ' + mins(g.concatAgeMs) + '，它只说"跑过一次 concat"，不单独当写者证据。' : ''),
      false,
      '照常干活；开工前把 stamp 写成 `<ISO 带时区>  session=<会话号>`。');
  }

  // ---- 别人只登记了一条 mode=read 的条子，腿 2 又干净 → 放行，但那一格单独说话 ----
  if (stampReadAnnounce) {
    return out('other-reading', 'stamp-fresh-read', EXIT.open,
      '腿 1 有一条新鲜的外部条子写着 `mode=read`（距今 ' + mins(g.stampAgeMs) + '，`session=' + g.stampSession + '`）—— ' +
      '语义是"这一轮只读"，**不阻塞**；放行由腿 2 给（树里没改动、构建输入都在窗口之外）。',
      false,
      '可以动、可以跑套件；自己这一轮要写，照旧先认领条子（`mode=write`），并给对方发一句「已认领，预计 N 分钟内推提交」。');
  }

  // ---- 安静 ----
  var quiet = out('quiet', 'clean', EXIT.open,
    '腿 2 干净：树里没有未提交的跟踪改动，构建输入 mtime 都在窗口之外。' +
    (stamp === 'stale' ? ' 腿 1 那条 stamp 距今 ' + mins(g.stampAgeMs) + ' —— **注意这句话不是"没人写"的证据**，只是"最近没人在这一格里登记过"；放行靠的是腿 2。' : '') +
    (stamp === 'absent' ? ' 腿 1 没有 stamp 文件（同样的：不构成任何一边的证据）。' : '') +
    (stamp === 'blank' ? ' 腿 1 那**个文件在、里面是空的**（`blank`）：谁碰过条子却没写内容，这既不算有人在写也不算安静，放行只能由腿 2 给。' : '') +
    (stamp === 'unparsed' || stamp === 'unreadable' ? ' 腿 1 读不出（' + stamp + '，' + (g.stampNote || '格式不认／文件读不出') + '）：既不算有人在写，也不算安静，放行是腿 2 给的。' : '') +
    (typeof g.commitAgeMs === 'number' && g.commitAgeMs <= windowMs
      ? ' 参考：最近一次提交距今 ' + mins(g.commitAgeMs) + ' —— 上一轮刚交过卷，这本身**不阻塞**（否则任何一轮自己的提交都会锁死下一轮）。'
      : ''),
    false);
  return quiet;
}

function out(verdict, via, exit, note, blocked, fix) {
  var v = { verdict: verdict, via: via, exit: exit, note: note, blocked: blocked === true };
  if (fix) v.fix = fix;
  return v;
}

// ---------------------------------------------------------------------------
// 收尾交回层（`--done`，批次 175）
//
// 这一发回答的**不是**「现在能不能改文件」（那是 classify() 那七格），而是
// 「我能不能把手上那一发认领交回」。两件事不许共用一张判定表：同一个盘上状态，
// 起手要"保守当有人在写"，交回却只认"是不是我自己的条子"。
// 唯一允许动盘的那一格是 `release`，而且它删完必须读回来证明**没了**（releaseRun）。
// 保守方向写死：**归因不到是谁的一律不删** —— 删掉别人正认领的条子 = 替对方把门打开，
// 那比"条子多躺一会儿"贵得多（AGENTS §1.05 腿 1 的语义：这张条子证明的是"我要写"）。
// ---------------------------------------------------------------------------

function plan(action, via, exit, blocked, note, fix) {
  var p = { action: action, via: via, exit: exit, blocked: blocked === true, note: note };
  if (fix) p.fix = fix;
  return p;
}

/** g = classify() 吃的同一份读数（stampState / stampSession / selfSession / stampMine）—— 纯函数，不碰盘 */
function releasePlan(g) {
  if (!g) {
    return plan('keep', 'no-reading', EXIT.unreadable, true,
      '没有读数进来 —— 交回这一发在没有读数时**不动盘**，这一格是读不出，不许读成"没有条子"。',
      '带 `--session=<本会话号>` 重跑 `--done`；跑不动就照 §1.05 手工 Write 那行条子。');
  }
  var stamp = String(g.stampState || 'absent');
  var sess = String(g.selfSession || '');

  // 幂等那一格：盘上本来没有条子，交回无事可做 —— 这既不阻塞也不证明什么。
  if (stamp === 'absent') {
    return plan('noop', 'stamp-absent', EXIT.open, false,
      '盘上没有认领条子 —— 无事可交回（多半已经交过一回，或这一轮压根没认领）。');
  }
  if (stamp === 'unreadable' || stamp === 'unparsed' || stamp === 'blank') {
    return plan('keep', 'stamp-' + stamp, EXIT.unreadable, true,
      '条子读不出这一发是谁认领的（stampState=' + stamp + '）—— **归因不到就不删**：那可能是别人正认领着的一条。' +
      (stamp === 'blank' ? ' 文件在、里面没内容 —— 谁 touch 过却没登记，这一格谁都不该替谁收尾。' : ''),
      '要交回自己那一发，先用 Write 把整行补全（`<ISO 带时区>  session=<会话号>  mode=write  note=…`）再跑 `--done --session=`；不是自己的就等它过期。');
  }
  // fresh / stale：先问"我"是谁。没带 --session 时，自己的条子与别人的条子在盘上长得一模一样。
  if (!sess) {
    return plan('keep', 'no-session', EXIT.blocked, true,
      '`--done` 没带 `--session=<本会话号>` —— 分不出这一发是不是我认领的那一发，不动盘。',
      '重跑：`node tools/check-concurrency.js --done --session=<本会话号>`。');
  }
  var mine = g.stampMine === true || (!!g.stampSession && String(g.stampSession) === sess);
  if (!mine) {
    return plan('keep', 'stamp-foreign', EXIT.blocked, true,
      '这一发认领登记的是 `session=' + (g.stampSession || '(没写，也没带 --stamp-mine)') + '`，不是本会话（' + sess + '）—— **只交回自己的**，替别人删条子等于替别人开门。',
      g.stampSession ? '等对方交回或条子过期；起手照旧问不带 --done 的那一发。'
                     : '如果那一行就是本会话自己写的（旧格式没带 session=），加 `--stamp-mine` 再交回。');
  }
  return plan('release', 'stamp-' + stamp, EXIT.open, false,
    '条子归本会话（`session=' + sess + '`，状态 ' + stamp + '）—— 可以交回；删完会读回来确认盘上真没了。');
}

/** 唯一动盘的出口：releasePlan 判成 `release` 才碰文件，删完**读回来**验没了才算交回。 */
function releaseRun(opts) {
  opts = opts || {};
  var p = releasePlan(opts.g);
  if (p.action !== 'release') {
    return { action: p.action, exit: p.exit, lines: ['交回：' + p.note].concat(p.fix ? ['  处置：' + p.fix] : []),
      json: { action: p.action, exit: p.exit, blocked: p.blocked, via: p.via, note: p.note, fix: p.fix || '', removed: false, verified: false } };
  }
  var rmErr = '';
  try {
    fs.rmSync(STAMP, { force: true });
  } catch (e) {
    rmErr = String((e && e.code) || '') + ': ' + String((e && e.message) || e);
  }
  var after = readStamp().state;
  var verified = after === 'absent';
  var lines = ['交回：' + p.note, '  删除：' + (rmErr ? '报错 ' + rmErr.slice(0, 100) : '已执行') +
    ' / 复查：' + (verified ? '盘上已经没有那一发认领 ✅' : '条子还在（stampState=' + after + '）❌')];
  var exit = verified ? EXIT.open : EXIT.unreadable;
  if (!verified) {
    lines.push('  处置：这一发**没有**当成收口证据 —— 读不回"没了"就当交回没发生（AGENTS §2 #12：读不出单独占一格），先看是不是别人刚认领过。');
  }
  return { action: 'release', exit: exit, lines: lines,
    json: { action: 'release', exit: exit, blocked: !verified, via: p.via, note: p.note, removed: !rmErr || verified, verified: verified, rmErr: rmErr } };
}

function mins(ms) {
  if (typeof ms !== 'number' || !isFinite(ms)) return '(读不出)';
  var m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? m + ' 分钟' : (m / 60).toFixed(1) + ' 小时';
}
function names(list, n) {
  return list.slice(0, n).map(function (d) { return d.path + '（' + mins(d.ageMs) + '）'; }).join(' / ') +
    (list.length > n ? ' 等 ' + list.length + ' 份' : '');
}
function oldest(list) {
  var ages = list.map(function (d) { return d.ageMs; }).filter(function (a) { return typeof a === 'number'; });
  return ages.length ? Math.max.apply(null, ages) : null;
}
function names2(list, n) {
  return list.slice(0, n).join(' / ') + (list.length > n ? ' 等 ' + list.length + ' 份' : '');
}

/** 路径归一：`--mine` 是人在命令行上敲的，反斜杠／引号／首尾空白都不能让它变成"对不上" */
function normPath(p) {
  return String(p == null ? '' : p).replace(/\\/g, '/').replace(/^"|"$/g, '').trim();
}

/**
 * 「本会话自己刚改的那几份」对账（批次 301 / 队列 #108；批次 306 / 队列 #111 补基准）——
 * 纯函数，只做集合与先后两件事，**政策一律在 classify 里**：
 *   covered  窗口内新且脏、且**在名单里**、mtime 不早于基准的那些
 *   missed   窗口内新且脏但**没**在名单里（漏一份 → 整格照旧按别人在写）
 *   before   名单里那些、mtime 却**早于**基准的（认领前就脏着 —— 「先改台账、收尾才认领」那一族）
 *   unused   名单里、盘上压根不在脏名单里的名字（打错／已提交 → 说话但不阻塞）
 * 判"晚于认领"靠 `d.ageMs > refAge`（年龄越大越是旧的）。`refAge` 优先取条子里那枚
 * `claimedAt=`（首次认领），取不到就退回行首那次 touch —— 见 claimBase() 那五格。
 * 输出的 `refAgeMs` / `refSrc` 是说得出基准的凭据，不许只在散文里声称"晚于认领"。
 * ⚠️ 这一手仍是让尺**有牙**的那一手：名单是手敲的，但"哪几份窗口内新且脏"是盘上读数，编不出来。
 */
function mineCensus(g, freshDirty) {
  var declared = [];
  (Array.isArray(g.mine) ? g.mine : String(g.mine || '').split(',')).forEach(function (p) {
    var k = normPath(p);
    if (k && declared.indexOf(k) === -1) declared.push(k);
  });
  var want = {};
  declared.forEach(function (p) { want[p] = 1; });
  var onDirty = {};
  (Array.isArray(g.dirty) ? g.dirty : []).forEach(function (d) { onDirty[normPath(d.path)] = 1; });
  var hasClaim = typeof g.stampClaimMs === 'number' && isFinite(g.stampClaimMs);
  var refAge = hasClaim ? g.stampClaimMs : g.stampAgeMs;
  var c = {
    declared: declared.length, list: declared, covered: [], missed: [], before: [], unused: [],
    refAgeMs: refAge, refSrc: hasClaim ? (g.claimBase || 'claimedAt') : 'stampAgeMs'
  };
  (freshDirty || []).forEach(function (d) {
    var k = normPath(d.path);
    if (!want[k]) { c.missed.push(d); return; }
    if (typeof d.ageMs === 'number' && typeof refAge === 'number' && d.ageMs > refAge) c.before.push(d);
    else c.covered.push(d);
  });
  declared.forEach(function (p) { if (!onDirty[p]) c.unused.push(p); });
  return c;
}

// ---------------------------------------------------------------------------
// 读数层：真的去问盘。任何一条读不出都落成明确的"读不出"，不猜。
// ---------------------------------------------------------------------------

var BUILD_DOC_SET = { 'AGENTS.md': 1, 'CHANGELOG.md': 1, 'HANDOVER.md': 1, 'README.md': 1, 'tools/README.md': 1 };
var BUILD_DOC_RE = /^docs\/.+\.md$/;

/** 构建输入：`src/page/*.js` + `manifest.content_scripts[0].js` 那 15 份（page.js 自己不算，见文件头） */
function buildInputs() {
  var set = {};
  try {
    fs.readdirSync(path.join(ROOT, 'src', 'page')).forEach(function (n) {
      if (/\.js$/.test(n)) set['src/page/' + n] = 1;
    });
  } catch (e) {}
  try {
    var m = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8').replace(/^﻿/, ''));
    var listed = ((m.content_scripts || [])[0] || {}).js || [];
    listed.forEach(function (p) { set[String(p).replace(/\\/g, '/')] = 1; });
  } catch (e) {}
  return set;
}

/** 条子里那一枚时间戳的**唯一**形状：`年-月-日[T|空格]时:分:秒[.毫秒][时区]`。批次 306 起两处共用（行首那次 touch 与 `claimedAt=`） */
var STAMP_TS = /^\s*(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?\s*(Z|[+-]\d{2}:?\d{2})?/;

/**
 * 把 STAMP_TS 那四段拼回 Date.parse 吃得了的串并算出毫秒 —— 同一族只许有一份（AGENTS §5「掩码只许有一份」同规矩）。
 *
 * ⚠️ 毫秒必须**带小数点**拼回去。上一版把捕到的 `563` 直接接在秒后面，拼出
 *   `16:30:43563+08:00` 这种没人写得出的格式，`Date.parse` 回 NaN，于是**任何带毫秒的条子**
 *   都判成 unparsed、归因印成 `session=(无)`：腿 1 那天正好是瞎的，而 verdict 照旧打印。
 * ⚠️ 没写时区按 **UTC** 读 —— 宁可判旧，也不凭空判新（判新等于把门自己拆了）。
 */
function stampIsoMs(datePart, timePart, frac, zone) {
  var iso = datePart + 'T' + timePart + (frac ? '.' + frac : '') + (zone || '');
  return { iso: iso, ms: Date.parse(zone ? iso : iso + 'Z') };
}

/**
 * 把条子那一行解析成读数 —— 纯函数，`--selftest` 喂合成文本走的就是这一发（批次 170）。
 */
function parseStamp(rawText) {
  var text = String(rawText === undefined || rawText === null ? '' : rawText);
  // blank 的成因是「整个文件没有一处非空白」—— 谁 touch 出来却没写内容。
  // 有字但对不上日期（英文速记、只剩注释）那是 unparsed，两格不许混：混了就把
  // 「碰过条子却没登记」读成「格式不认」，而放行/dispatch 说的根本不是同一件事。
  if (!text.trim()) return { state: 'blank', line: '', claimRaw: null, claimAtMs: null };
  var line = text.split(/\r?\n/).filter(function (s) { return s.trim(); })[0] || '';
  if (!line) return { state: 'blank', line: '', claimRaw: null, claimAtMs: null };
  var m = line.match(STAMP_TS);
  if (!m) return { state: 'unparsed', line: line.slice(0, 120), claimRaw: null, claimAtMs: null };
  var parsed = stampIsoMs(m[1], m[2], m[3], m[4]);
  var iso = parsed.iso, t = parsed.ms;
  if (!isFinite(t)) return { state: 'unparsed', line: line.slice(0, 120), claimRaw: null, claimAtMs: null };
  var sess = line.match(/session=([^\s]+)/);
  var mode = line.match(/mode=([^\s]+)/);
  // `window=` 要区分"条子里没这一枚"（null）与"写了个空值/怪值"（字符串）—— 前者照调用方走，
  // 后者是认领的人**本想声明时长却没写对**，必须单独说话（§2 #12：读不出不许塌进"没有"）。
  var wnd = line.match(/window=([^\s]*)/);
  // `claimedAt=` 三态同规矩：null = 没写（照旧拿行首那次 touch 当基准），'' = 写了个空值，
  // 怪串 = 写了但对不上日期 —— 后两格由 claimBase() 交回单独的读数，不许塌进"没写"。
  // ⚠️ 抽取那一手必须认得 STAMP_TS 承诺的**同一族形状**（`年-月-日[T|空格]时:分:秒`）。上一版写
  //   `claimedAt=([^\s]*)`，空格处直接截断 —— 于是条子按**本地写法**（`2026-12-06 15:17:54+08:00`，
  //   与行首那次 touch 逐字同形状）登记时，`claimedAt=` 永远读成「写的是「2026-12-06」—— 对不上日期」，
  //   基准恒退回行首，这一族修的东西一个字没生效（批次 306 现场第一次真写这枚就撞上）。
  //   只多认**恰好一枚**空格：`claimedAt=昨天下午`、`claimedAt=2026-12-06`（只有日期）仍走"读不出"那一格。
  var cl = line.match(/(?:^|\s)claimedAt=(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?(?: ?(?:Z|[+-]\d{2}:?\d{2}))?|[^\s]*)/);
  var claimAtMs = null;
  if (cl) {
    var cm = cl[1] ? cl[1].match(STAMP_TS) : null;
    claimAtMs = cm ? stampIsoMs(cm[1], cm[2], cm[3], cm[4]).ms : NaN;
  }
  return {
    state: 'parsed', atMs: t, session: sess ? sess[1] : '',
    mode: mode ? mode[1] : '', line: line.slice(0, 160), iso: iso,
    windowRaw: wnd ? wnd[1] : null,
    claimRaw: cl ? cl[1] : null, claimAtMs: claimAtMs
  };
}

function readStamp() {
  var raw;
  try {
    raw = fs.readFileSync(STAMP, 'utf8');
  } catch (e) {
    return { state: e && e.code === 'ENOENT' ? 'absent' : 'unreadable', err: String((e && e.message) || e) };
  }
  return parseStamp(raw);
}

/**
 * 条子里那句 `window=<分>` 落到窗口上 —— **只放宽、不收窄、封顶 180 分钟**（批次 297 / 队列 #100）。
 *
 * 为什么不做成 AGENTS 原文那句字面的"覆盖调用方参数"：把窗口**调窄**是唯一一种「自己把自己
 * 那道门拆掉」的写法 —— 认领的人写 `window=1`，等于宣告"1 分钟后谁都能动同一批文件"，
 * 而这一族防的正是两个人同改一份文件互相覆盖。所以现场量出来的那个数只允许往**更安全**的方向生效。
 * 两头各有一格说话：`capped`（超上限，按上限走）与 `below`（比调用方要的还窄，忽略）。
 *
 * 六种状态各占一格并各自印出来（§2 #12，不许压成"生效/没生效"两态）：
 * `absent` 条子没写 / `applied` 放宽了 / `equal` 与调用方同值 / `below` 更窄被忽略 /
 * `capped` 超封顶按 180 / `invalid` 写了但读不出正数。
 *
 * @param g 判定层那块读数（就地改 windowMs / windowSrc / windowNote）
 * @param s parseStamp 的结果
 * @param cw cliWindow 的结果（只贡献那句话，窗口已经含在里面）
 */
function applyWindow(g, s, cw) {
  var base = Number(g.windowMs) > 0 ? Number(g.windowMs) : DEFAULT_WINDOW_MS;
  g.windowMs = base;
  g.windowFrom = (cw && cw.src) || 'default';
  var notes = [];
  if (cw && cw.note) notes.push(cw.note);
  var raw = s && typeof s.windowRaw === 'string' ? s.windowRaw : null;
  if (raw === null) {
    g.windowSrc = 'absent';                       // 条子没声明 —— 调用方要的那个值就是最终值
  } else {
    var n = Number(String(raw).trim());
    if (!isFinite(n) || n <= 0) {
      g.windowSrc = 'invalid';
      notes.push('条子里 window=' + JSON.stringify(String(raw).slice(0, 12)) + ' 读不出正分钟数，照 ' +
        winMin(base) + ' 分钟走 —— 把条子改成 `window=<分>`，别让人以为窗口已经放宽');
    } else {
      var want = n * 60000;
      var allowed = Math.min(want, WINDOW_CAP_MS);
      if (allowed > base) {
        g.windowMs = allowed;
        g.windowSrc = want > WINDOW_CAP_MS ? 'capped' : 'applied';
        notes.push(g.windowSrc === 'capped'
          ? '条子里 window=' + winMin(want) + ' 分钟超封顶，按 ' + winMin(WINDOW_CAP_MS) + ' 分钟走'
          : '条子里 window=' + winMin(want) + ' 分钟比调用方的 ' + winMin(base) + ' 分钟更宽，照它放宽');
      } else if (allowed === base) {
        g.windowSrc = 'equal';
      } else {
        g.windowSrc = 'below';
        notes.push('条子里 window=' + winMin(want) + ' 分钟比调用方的 ' + winMin(base) +
          ' 分钟更窄 —— 只放宽不收窄，窄掉窗口等于认领的人自己把门拆了');
      }
    }
  }
  g.windowNote = notes.join('；');
  return g;
}

/**
 * 「认领基准」取哪一枚时刻的读数 —— **五格，不许压成"有没有 claimedAt="两态**（AGENTS §2 #12）。
 * 只有 `claimedAt` 那一格用的是条子里声明的首次认领；其余四格一律退回行首那次 touch，
 * 因为行首那一枚是**盘上读数**（谁写过它、什么时候写的），而 `claimedAt=` 是手敲的自报值：
 * 拿自报值覆盖盘上读数只能往"更保守"那一边走，不能往"更容易放行"一边走。
 *   claimedAt         写了、对得上日期、且不晚于最近一次 touch → 拿它比"这份脏是不是认领之后改的"
 *   lead              条子里没这一枚（旧格式）→ 拿行首
 *   unreadable        写了但对不上日期（含只写个 `claimedAt=`）→ 拿行首并单独说话
 *   future            在未来 → 拿行首（时钟跳了／手抄错）
 *   newer-than-touch  比行首那次 touch 还新 → 拿行首；条子自己前后矛盾，不能让它把"认领前就脏着"洗白
 * ⚠️ 新鲜度**永远只读行首那次 touch**（applyStamp 那一发不碰这一枚）—— 否则把 `claimedAt=` 往前写
 *    就能让一条早就没人碰的条子读成新鲜，等于把自报条变成永久门卡。
 */
var CLAIM_BASES = ['claimedAt', 'lead', 'unreadable', 'future', 'newer-than-touch'];

/** 放行那一句话要能说清「比的是哪一枚时刻」—— 认不出的值原样印出来，不许塌进"行首"那一格（§2 #12） */
var REF_SRC_TXT = {
  claimedAt: '条子里 claimedAt=（首次认领）',
  lead: '行首那次 touch（条子没写 claimedAt=）',
  stampAgeMs: '行首那次 touch（条子没写 claimedAt=）',
  unreadable: '行首那次 touch（claimedAt= 读不出）',
  future: '行首那次 touch（claimedAt= 在未来）',
  'newer-than-touch': '行首那次 touch（claimedAt= 比 touch 还新）'
};

function claimBase(s, now, touchMs) {
  if (typeof touchMs !== 'number') return { base: 'lead', ageMs: touchMs, note: '' };
  if (s.claimRaw === null || s.claimRaw === undefined) return { base: 'lead', ageMs: touchMs, note: '' };
  if (typeof s.claimAtMs !== 'number' || !isFinite(s.claimAtMs)) {
    return {
      base: 'unreadable', ageMs: touchMs,
      note: '条子里 `claimedAt=` 写的是「' + String(s.claimRaw).slice(0, 40) + '」—— 对不上日期，基准退回行首那次 touch'
    };
  }
  var age = now - s.claimAtMs;
  if (age < 0) {
    return {
      base: 'future', ageMs: touchMs,
      note: '条子里 `claimedAt=` 在未来（比现在还早 ' + mins(-age) + ' 说不通）—— 基准退回行首那次 touch'
    };
  }
  if (age < touchMs) {
    return {
      base: 'newer-than-touch', ageMs: touchMs,
      note: '条子里 `claimedAt=` 比行首那次 touch **还新** ' + mins(touchMs - age) + ' —— 认领之后就没再 touch 过？基准退回行首，不让它把"认领前就脏着"洗白'
    };
  }
  return { base: 'claimedAt', ageMs: age, note: '' };
}

/**
 * 条子文本那枚自报时刻与**盘上 mtime** 对撞 —— 纯函数，真跑与 `--selftest` 共用同一发（口径同 applyStamp）。
 *
 * 七态各占一格，谁都不许塌进"通过"（AGENTS §2 #12）：
 *   `agree`          盘上写时刻 ≥ 文本时刻（容差内）—— 自报有盘证
 *   `text-newer`     文本比盘**新**出容差以上 —— 物理上讲不通，那一发没有盘证
 *   `disk-newer`     盘比文本新 —— 文本偏旧（restamp 之后没回写行首），保守方向，不影响放行但要说
 *   `no-text`        文件在、文本读不出（`blank` / `unparsed` / `unreadable`）—— 没有可比的那一枚
 *   `single-reading` 只拿到一枚读数（合成那一路不走真 `stat`）—— 对撞不成，也不许读成对撞通过
 *   `stat-unreadable` mtime 量不到且不是"文件不在" —— 这一格既不等于对撞通过，也不等于没有条子
 *   `absent`         盘上根本没有条子
 *
 * @param g 判定层那块读数（就地写 g.stampCorr / g.stampCorrNote）
 * @param now 现场毫秒
 */
function stampCorr(g, now) {
  var st = String(g.stampState || 'absent');
  if (g.stampMtimeErr === 'absent') return (g.stampCorr = 'absent');
  if (g.stampMtimeErr) { g.stampCorrNote = '条子的 mtime 量不到（' + String(g.stampMtimeErr).slice(0, 80) + '）'; return (g.stampCorr = 'stat-unreadable'); }
  if (st === 'absent') return (g.stampCorr = 'absent');
  if (st !== 'fresh' && st !== 'stale') return (g.stampCorr = 'no-text');
  var textAge = typeof g.stampAgeMs === 'number' ? g.stampAgeMs : null;
  var diskAge = typeof g.stampMtimeMs === 'number' ? g.stampMtimeMs : null;
  if (textAge === null || diskAge === null) {
    g.stampCorrNote = '这一发只拿到' + (textAge === null ? '盘上 mtime' : '条子文本') + '一枚读数 —— 对撞不成（合成读数没走真 `stat`）';
    return (g.stampCorr = 'single-reading');
  }
  // lag = (盘上写时刻与现在的距离) − (文本声称的时刻与现在的距离)。**正数**意味着文本比文件被写的那一刻还新 —— 物理上讲不通。
  // 符号反了会把现场那一族（文本 14 分／盘 651 分）读成"保守方向"，那一维就永远不响（AGENTS §5 自指空尺）。
  var lag = diskAge - textAge;
  if (lag > STAMP_CORR_TOL_MS) {
    g.stampCorrNote = '条子文本说距今 ' + mins(textAge) + '，盘上 mtime 却说 ' + mins(diskAge) +
      ' —— 文本比文件被写的那一刻还新 ' + mins(lag) + '，那一枚自报时刻**没有盘证**';
    return (g.stampCorr = 'text-newer');
  }
  if (lag < -STAMP_CORR_TOL_MS) {
    g.stampCorrNote = '盘比文本新 ' + mins(-lag) + '（写完又碰过一次，行首那枚没回写）—— 偏旧是保守方向，不改放行';
    return (g.stampCorr = 'disk-newer');
  }
  return (g.stampCorr = 'agree');
}

/**
 * 复跑对撞（批次 406 / 队列 #209）：把一发放行读数压成**可比形状**，两发对撞。
 * 年龄按**分钟**取整比 —— 秒级抖动不是漂移，#209 那一族是「同一发命令两分钟给出另一种判定」。
 */
function recheckShape(v) {
  if (!v || !v.raw) return null;
  var g = v.raw;
  var win = Number(g.windowMs) > 0 ? Number(g.windowMs) : DEFAULT_WINDOW_MS;
  var dirty = Array.isArray(g.dirty) ? g.dirty : [];
  return {
    verdict: String(v.verdict || ''), via: String(v.via || ''), exit: Number(v.exit),
    stampCorr: String(g.stampCorr || ''),
    stampAgeMin: typeof g.stampAgeMs === 'number' ? Math.floor(g.stampAgeMs / 60000) : null,
    stampMtimeMin: typeof g.stampMtimeMs === 'number' ? Math.floor(g.stampMtimeMs / 60000) : null,
    dirtyCount: dirty.length,
    freshDirtyCount: dirty.filter(function (d) { return typeof d.ageMs === 'number' && d.ageMs <= win; }).length,
    freshCleanBuild: Number(g.freshCleanBuild || 0),
    taskState: (v.task && v.task.asked) ? String(v.task.state || '') : ''
  };
}

var RECHECK_KEYS = [
  ['verdict', '判定'], ['via', '出口理由'], ['exit', '出口码'], ['stampCorr', '盘证'],
  ['stampAgeMin', '条子文本年龄(分)'], ['stampMtimeMin', '条子 mtime 年龄(分)'],
  ['dirtyCount', '脏份数'], ['freshDirtyCount', '窗口内新且脏'],
  ['freshCleanBuild', '干净但新鲜'], ['taskState', '条目归属']
];

/**
 * 两发读数对撞 —— **拿不到第二次同样的判定就当没放行**（队列 #209 的原话）。
 * 复跑本身不成是一格（`unreadable`），不许塌进"一致"：只跑到一发就等于没有第二次读数。
 * `RECHECK_SOFT` 那两栏允许 ±1 分钟：两次 `Date.now()` 跨了分钟边界不是漂移，#209 那一族差的是 637 分钟。
 */
var RECHECK_SOFT = { stampAgeMin: 1, stampMtimeMin: 1 };

function recheckCensus(a, b) {
  if (!a || !b) {
    var got = (a ? 1 : 0) + (b ? 1 : 0);
    return { same: false, drift: ['(复跑只拿到 ' + got + ' 发读数)'], exit: EXIT.unreadable,
      note: '复跑没跑到两发 —— 这一格是读不出，**不是**"一致"，也不是"没事"' };
  }
  var drift = [];
  RECHECK_KEYS.forEach(function (r) {
    var k = r[0], x = a[k], y = b[k];
    var soft = RECHECK_SOFT[k];
    if (typeof soft === 'number' && typeof x === 'number' && typeof y === 'number' && Math.abs(x - y) <= soft) return;
    if (x !== y) drift.push(r[1] + ' ' + String(x) + '→' + String(y));
  });
  if (drift.length) {
    return { same: false, drift: drift, exit: EXIT.blocked,
      note: '同一套参数连问两发给出**不同判定**（' + drift.join(' / ') + '）—— 放行依据不可复跑，按没放行处置' };
  }
  return { same: true, drift: [], exit: Number(b.exit),
    note: '复跑两发逐字段一致（判定 ' + b.verdict + '／via ' + b.via + '／盘证 ' + b.stampCorr + '）' };
}

/**
 * 解析结果 → 判定层那一格 stampState。**probe() 与 selftest() 共用这一发**，
 * 否则对照表测的是另一条路径、真盘那一条坏了没人知道（批次 170 立的口径）。
 * 'blank'（文件在、里面没内容）单独占一格：它既不是「没有条子」，也不是「读不出格式」。
 */
function applyStamp(g, s, now) {
  g.stampSession = s.session || '';
  g.stampLine = s.line || '';
  g.stampMode = s.mode || '';
  if (s.state === 'absent') g.stampState = 'absent';
  else if (s.state === 'unreadable' || s.state === 'unparsed') g.stampState = s.state;
  else if (s.state === 'blank') g.stampState = 'blank';
  else {
    g.stampAgeMs = now - s.atMs;
    g.stampTouchMs = g.stampAgeMs;
    var cb = claimBase(s, now, g.stampAgeMs);
    g.claimBase = cb.base;
    g.stampClaimMs = cb.ageMs;
    if (cb.note) g.claimNote = cb.note;
    // 未来的时间戳（时钟跳了 / 抄错）单独按 unparsed 说话：它既不该当"新鲜"阻塞，也不该当"陈旧"放行
    g.stampState = g.stampAgeMs < -g.windowMs ? 'unparsed' : (g.stampAgeMs <= g.windowMs ? 'fresh' : 'stale');
    if (g.stampState === 'unparsed') g.stampNote = 'stamp 里的时间在未来';
  }
  stampCorr(g, now);                          // 盘证那一维：文本与 mtime 对撞（批次 406 / 队列 #209）
  return g;
}

// 那一发 `git status --porcelain` 的 argv —— **只有一份**，由 probe() 消费它（队列 #201）。
// 冻住防的是 #198 那一族：常数被某一场夹具原地改脏，后面每一拍读到的都不是盘上这份。
// 形状两侧盯着：selftest 里 kind:'argv' 那一格 + `tools/check.js` 第 38 项问「调用点有没有人再手敲一份」。
var GIT_STATUS_ARGV = Object.freeze(['-c', 'core.quotePath=false', 'status', '--porcelain']);

function gitJsonish(args) {
  var r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, windowsHide: true });
  if (r.error) return { err: String((r.error && r.error.message) || r.error) };
  if (r.status !== 0) return { err: 'exit ' + r.status + ': ' + String(r.stderr || '').trim().slice(0, 120) };
  return { out: String(r.stdout || '') };
}

/** 把 `git status --porcelain` 切成 [{path, code}]，未跟踪（??）不计 —— 它不是被跟踪文件的写入目标 */
function parsePorcelain(text) {
  var rows = [];
  String(text || '').split(/\r?\n/).forEach(function (line) {
    if (!line.trim()) return;
    var xy = line.slice(0, 2);
    if (xy === '??') return;
    var p = line.slice(2).replace(/\\/g, '/').trim();
    var arrow = p.indexOf(' -> ');
    if (arrow >= 0) p = p.slice(arrow + 4);
    if (!p) return;
    rows.push({ path: p.replace(/^"|"$/g, ''), code: xy });
  });
  return rows;
}

// ---------------------------------------------------------------------------
// 起手第三腿（批次 470 / 队列 #281）：判定是纯函数，读盘／读网只在 gatherRemote 那一发
// ---------------------------------------------------------------------------

/** URL 里带 userinfo（`x-access-token:TOKEN@` 那一形）就摘掉：第三腿只走匿名读，凭据不进 argv 也不进 label */
function stripUrlCreds(url) {
  var s = String(url == null ? '' : url).trim();
  var m = /^([a-zA-Z+][a-zA-Z0-9+.-]*:\/\/)([^\s/]*@)?(.*)$/.exec(s);
  if (!m) return { url: s, label: s };
  return { url: m[1] + m[3], label: m[3] };
}

/** 从子进程读回来的任何文本，落地／打印前先过这一发：已知令牌值与 URL 里的 userinfo 一律替掉 */
function redactCreds(text, secrets) {
  var t = String(text == null ? '' : text);
  var list = Array.isArray(secrets) ? secrets : [];
  for (var i = 0; i < list.length; i++) {
    var v = String(list[i] == null ? '' : list[i]).replace(/[\r\n]+$/, '');
    if (v.length >= 6 && t.indexOf(v) >= 0) t = t.split(v).join('<redacted>');
  }
  return t.replace(/([a-zA-Z+][a-zA-Z0-9+.-]*:\/\/)[^\s/]*@/g, '$1<redacted>@');
}

/** sha 打印成短形；不是 sha 的读数原样留着（读不出要说得出自己读到了什么，不许糊成"无"） */
function shortSha(s) {
  var v = String(s == null ? '' : s).trim();
  if (!v) return '(读不出)';
  return /^[0-9a-f]{7,40}$/i.test(v) ? v.slice(0, 7) : v.slice(0, 12);
}

/** 成因 → 处置句。键集就是 `NET_WHY_PHRASES`（批次 492 / 队列 #303：⛔ 在本函数里再写一遍那些句子）；
 *  认不到的那一枚走兜底句 —— 那一形**不该在实跑里出现**，出现就是产出侧与真源分了家，由自测里
 *  新加的那一格当场点名（只靠这句兜底话顶住，等于把"名单漏一枚"说成"读数有点怪"）。 */
function netWhyPhrase(w) {
  var k = String(w == null ? '' : w);
  if (Object.prototype.hasOwnProperty.call(NET_WHY_PHRASES, k)) return NET_WHY_PHRASES[k];
  return '读数 ' + JSON.stringify((k || '(空)').slice(0, 40));
}

/**
 * `ls-remote --heads` 那一段文本里按**完整 ref 名**取 sha（认不到就交空串，由判定那一格说"远端没这一支"）。
 * ⚠️ 不能再拿「第一枚 `refs/heads/`」当分支头（批次 495 / 队列 #306 现场量到）：不带模式那一发回包是**全部分支**
 * 且按字典序排（本机这一发第一行是 `refs/heads/exp/1.3.1`，而当前分支是 `exp/1.3.4`），
 * 精确认不到就是"没这一支"，⛔ 猜一枚最像的顶上。
 */
function remoteHeadSha(text, ref) {
  var want = String(ref || '').trim();
  if (!want) return '';
  var lines = String(text || '').split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var m = /^\s*([0-9a-f]{7,40})\s+(\S+)\s*$/.exec(lines[i]);
    if (m && m[2] === want) return m[1];
  }
  return '';
}

/**
 * 第三腿的**纯**判定：只吃读数，不碰盘也不碰网 —— `--selftest` 那一路量到的就是这一发。
 * 每一态都自带 `exit: 0` 与 `gates: false`：这一腿的结论再难看也不许改成"本轮不能动文件"，
 * 那是腿 1 / 腿 2 的职责（把两维压成一维 = 断网即全场停工）。
 * r = { skipped, urlWhy, noBranch, branchWhy, localWhy, netWhy, branch, urlLabel,
 *       localSha, remoteSha, ahead, behind, ms }  —— ahead／behind 算不出必须是 undefined，不许填 0
 */
function remoteVerdict(r) {
  r = r || {};
  var o = {
    state: '', note: '', fix: '', why: '', gates: false, exit: 0,
    branch: String(r.branch || ''), urlLabel: String(r.urlLabel || ''),
    localSha: String(r.localSha || ''), remoteSha: String(r.remoteSha || ''),
    ahead: typeof r.ahead === 'number' ? r.ahead : null,
    behind: typeof r.behind === 'number' ? r.behind : null,
    ms: typeof r.ms === 'number' ? r.ms : null
  };
  var tag = '分支 ' + (o.branch || '(读不出)') + '／' + (o.urlLabel || '(URL 读不出)') +
    (typeof o.ms === 'number' ? '／' + o.ms + 'ms' : '');
  function done(state, note, fix, why) {
    o.state = state; o.note = note; o.fix = fix || ''; o.why = why || '';
    return o;
  }
  if (r.skipped) {
    return done('skipped', '这一发没问远端（带了 --no-remote）—— 这一格是"没读"，不是"一致"。',
      '只在离线或通道已知不通时用它；每轮起手都带等于这一腿从来没有证人。');
  }
  if (r.urlWhy) {
    return done('unreadable', '远端 URL 读不出（' + r.urlWhy + '）—— 没有基准就没得比，这一格不许塌进"一致"。',
      '手跑 `git config --get remote.origin.url` 看这一支仓挂在哪；仓里没有 origin 就按 AGENTS §7.3 那串 URL 手读一次。', 'no-url');
  }
  if (r.noBranch) {
    return done('detached', 'HEAD 不在分支上（分离检出，读到 `' + (o.branch || '(空)') + '`），谈不上"远端那一支"。',
      '先看清自己站在哪：`git rev-parse --abbrev-ref HEAD`；要比对就切回有上游的那一条。');
  }
  if (r.branchWhy) {
    return done('unreadable', '当前分支读不出（' + r.branchWhy + '）—— 这一格不许读成"和远端一样"。',
      '手跑 `git rev-parse --abbrev-ref HEAD`；连这一发都起不来就是 git 不通，与远端无关。', 'no-branch');
  }
  if (r.localWhy) {
    return done('unreadable', '本机头读不出（' + r.localWhy + '）—— 没有本机那一枚就没得比。',
      '手跑 `git rev-parse HEAD`（仓里一个提交都没有时本来就没有本机头）。', 'local-head');
  }
  if (r.netWhy) {
    return done('unreadable', '远端那一发问不到：' + netWhyPhrase(r.netWhy) + '（' + tag + '）—— 这一格是"没读到"，不是"比过了"（AGENTS §2 #12）。',
      '通道不通时按 AGENTS §7.3 走 REST 出口，⛔ 把这一格读成"远端和我一样"。', String(r.netWhy));
  }
  if (!o.remoteSha) {
    return done('branch-absent', '远端没有 `' + (o.branch || '(读不出)') + '` 这一支（ls-remote 返回空，' + tag + '）—— 这一支还没推过，与"比过了"是两件事。',
      '首推之前本机头就是全部真相；要确认手跑一发 `git ls-remote --heads <URL> ' + (o.branch || '<分支>') + '`。');
  }
  var shas = '本机 ' + shortSha(o.localSha) + ' / 远端 ' + shortSha(o.remoteSha) + ' ';
  if (o.localSha && o.remoteSha && o.localSha === o.remoteSha) {
    return done('equal', shas + '逐字同一发（' + tag + '）');
  }
  if (typeof o.ahead !== 'number' || typeof o.behind !== 'number') {
    return done('unknown-direction', shas + '不同，方向却量不出：远端那一发不在本地仓里（' + tag + '）—— 这一格只说"量不出"，不说谁新谁旧。',
      '要判方向只读地问两句：`git -c credential.helper= fetch <URL> ' + o.branch + '`，然后 `git rev-list --left-right --count FETCH_HEAD...HEAD`；' +
      '⛔ 这一腿不替你 fetch，更不替你挪指针（AGENTS §7.1）。');
  }
  if (o.ahead === 0 && o.behind === 0) {
    return done('equal', shas + '两枚计数都是 0（' + tag + '）—— 这格出现说明上面的逐字比对漏了什么，来对照表加一格而不是改判据。');
  }
  if (o.ahead === 0) {
    return done('behind', shas + '远端有 ' + o.behind + ' 发本机没有、本机一发都不多（' + tag + '）—— 起手这一轮踩的是旧底。',
      '先只读对账（fetch 那一发 + `git log --oneline HEAD..FETCH_HEAD`）再决定怎么对齐；' +
      '⛔ 工具绝不替你 `reset --hard`：挪的是本地指针，撞别人未提交的活就是销毁（AGENTS §7.1）。');
  }
  if (o.behind === 0) {
    return done('ahead', shas + '本机有 ' + o.ahead + ' 发还没推上去（' + tag + '）—— 这一格说的是"没交出去"，不是"没人写"。',
      '收口那一发按 AGENTS §7.3 推；预览包按 §3.8 只走支线。');
  }
  return done('diverged', shas + '两边各有（本机多 ' + o.ahead + ' 发／远端多 ' + o.behind + ' 发，' + tag + '）—— 谁都不是谁的祖先，压成"落后"就丢了另一半。',
    '先只读对账：`git log --oneline --left-right <远端头>...HEAD`；⛔ 不许在工具里替人挪指针，也不许据此说远端那几发"不影响包"。');
}

/**
 * 门面对账的**纯**判定（批次 495 / 队列 #306）：只吃读数，⛔ 碰网也⛔ 参与出口码。
 * 五态（`same`／`behind`／`ahead`／`diverged`／`unknown-direction`）**不自己写句子** —— 句子交回
 * `tools/audit-facade-ref.js` 的 `judge(…, source:'live-remote')`，那是门面基准身份的唯一真源；
 * 这里只管那把尺离线时根本不知道形状的三格成因（没问远端／远端没 main 这一支／那把尺取不到）。
 * r = { skipped, urlWhy, branchWhy, netWhy, urlLabel, ms, liveMainSha, localMainSha, mainAhead, mainBehind }
 */
function facadeVerdict(r) {
  r = r || {};
  var tag = (r.urlLabel || '(URL 读不出)') + (typeof r.ms === 'number' ? '／' + r.ms + 'ms' : '');
  var o = {
    state: '', note: '', fix: '', why: '', gates: false, exit: 0, source: 'live-remote',
    urlLabel: String(r.urlLabel || ''), liveMainSha: String(r.liveMainSha || ''),
    localMainSha: String(r.localMainSha || ''),
    mainAhead: typeof r.mainAhead === 'number' ? r.mainAhead : null,
    mainBehind: typeof r.mainBehind === 'number' ? r.mainBehind : null,
    ms: typeof r.ms === 'number' ? r.ms : null
  };
  function done(state, note, fix, why) {
    o.state = state; o.note = note; o.fix = fix || ''; o.why = why || '';
    return o;
  }
  if (r.skipped) {
    return done('skipped', '这一发没问远端（带 --no-remote）—— 「门面落后线上几发」这一格是**没读**，不是"没落后"。',
      '只在通道已知不通时用它；每轮起手都带等于这一格从来没有证人。');
  }
  // ⚠️ `branchWhy`／`noBranch`／`localWhy` **不参与这一格**：门面那一维比的是"本机 main vs 线上 main"，
  // 与当前站在哪一支无关。把它们算成"问不到"就等于分支一读不出，这一维又被吞回沉默（§2 #26；批次 495）。
  if (r.urlWhy || r.netWhy) {
    var cause = r.urlWhy ? 'no-url' : String(r.netWhy);
    return done('unreadable', '线上那一发问不到（' +
      (r.netWhy ? netWhyPhrase(r.netWhy) : String(r.urlWhy)) + '，' + tag +
      '）—— 这一格是"没读到"，不是"门面与线上一致"（AGENTS §2 #12）。',
      '手跑一发只读的 `git -c credential.helper= ls-remote --heads <URL> ' + LIVE_MAIN_REF + '` 确认；⛔ 据此说"线上没动过"。', cause);
  }
  if (!o.liveMainSha) {
    return done('no-live-main', '远端回包里没有 `' + LIVE_MAIN_REF + '` 这一支（' + tag +
      '）—— 「门面落后线上」读不出来，这与"落后 0 发"或"逐字同一发"是三件事。',
      '现读一发 `git -c credential.helper= ls-remote --heads <URL>` 看远端到底有哪几支；⛔ 把这一格当"门面没动过"。', 'no-live-main');
  }
  if (!facadeRuler || typeof facadeRuler.judge !== 'function') {
    return done('unreadable', '门面那把尺取不到（`tools/audit-facade-ref.js` require 不回来）—— 判定口径不住本件，' +
      '线上那一枚是 ' + shortSha(o.liveMainSha) + '，但⛔ 在这里自己比两枚 sha 当结论（那是抄第二本账）。',
      '看那把尺还在不在盘上；它不在是这条腿断了，与远端无关。', 'ruler-missing');
  }
  if (!o.localMainSha) {
    return done('unreadable', '本机没有 `main` 这一支（本机那一枚量不到就没得比）—— 线上是 ' + shortSha(o.liveMainSha) +
      '，这一格只说"比不了"，不说"落后"。',
      '手跑 `git rev-parse --verify main` 看这一支仓里门面基准在不在（AGENTS §3.8「转正归他」）。', 'no-local-main');
  }
  var j = facadeRuler.judge({
    localMain: o.localMainSha, remoteMain: o.liveMainSha,
    ahead: o.mainAhead, behind: o.mainBehind, source: 'live-remote'
  });
  o.state = j.state;
  o.note = String(j.readout || '');
  o.fix = (j.problems && j.problems.length) ? String(j.problems[0]) : '';
  return o;
}

/** 真起一发 git：与 `gitJsonish` 同族但**区分超时／起不来／被拒**，且出口一律过 redactCreds */
function gitRaw(args, ms) {
  var r = spawnSync('git', args, {
    cwd: ROOT, encoding: 'utf8', timeout: Number(ms) > 0 ? Number(ms) : REMOTE_TIMEOUT_MS,
    windowsHide: true, env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0' })
  });
  if (r.error) {
    var e = String((r.error && (r.error.code || r.error.message)) || r.error);
    return { err: /ETIMEDOUT|timed out/i.test(e) ? 'timeout' : 'spawn' };
  }
  if (r.signal) return { err: 'timeout' };
  if (r.status !== 0) {
    var se = redactCreds(String(r.stderr || ''), []);
    return { err: /could not read Username|Authentication failed|terminal prompts disabled|Permission denied|invalid username or password/i.test(se) ? 'auth' : 'net' };
  }
  return { out: redactCreds(String(r.stdout || ''), []) };
}

/**
 * 读盘／读网那一发：**只跑只读命令**（config / rev-parse / ls-remote / cat-file / rev-list）。
 * 任何一步量不到都交回"缺哪一枚"，判定归 remoteVerdict —— 两边分开是因为混在一起时
 * `--selftest` 就没法在不碰网的前提下钉住那九格（AGENTS §5「接线与判据各自要有证人」）。
 */
function gatherRemote() {
  var t0 = Date.now();
  var el = function (o) { o.ms = Date.now() - t0; return o; };
  var u = gitJsonish(['config', '--get', 'remote.origin.url']);
  if (u.err || !String(u.out || '').trim()) return el({ urlWhy: u.err || 'config 里没有 remote.origin.url' });
  var clean = stripUrlCreds(String(u.out).trim());
  // 门面对账那一维**与"当前站在哪一支"无关**：所以先把那一发 ls-remote 问完再读分支。
  // 排在分支后面时，分离检出／本机头读不出会让这一维一起消失，而句子是"远端回包里没有 main 这一支"——
  // 那是把"没问"说成"没有"（§2 #12／#26；批次 495 现场量到的形状）。
  var net = gitRaw(LS_REMOTE_PREFIX.concat([clean.url]), REMOTE_TIMEOUT_MS);
  if (net.err) return el({ urlLabel: clean.label, netWhy: net.err });
  var heads = String(net.out || '');
  var out = { urlLabel: clean.label, liveMainSha: remoteHeadSha(heads, LIVE_MAIN_REF) };
  var lm = gitJsonish(['rev-parse', '--verify', 'main']);
  out.localMainSha = (!lm.err && String(lm.out || '').trim()) ? String(lm.out).trim() : '';
  if (out.liveMainSha && out.localMainSha && out.liveMainSha === out.localMainSha) {
    out.mainBehind = 0; out.mainAhead = 0;
  } else if (out.liveMainSha && out.localMainSha &&
      !gitJsonish(['cat-file', '-e', out.liveMainSha + '^{commit}']).err) {
    var rl2 = gitJsonish(['rev-list', '--left-right', '--count', out.liveMainSha + '...main']);
    var mm2 = !rl2.err && String(rl2.out || '').trim().match(/^(\d+)\s+(\d+)$/);
    if (mm2) { out.mainBehind = Number(mm2[1]); out.mainAhead = Number(mm2[0]); }
  }
  // 门面对账那一发在上面已经量完：分支读不出与"线上门面落后几发"是两件事，
  // 把后者挂在前者后面等于分支一坏就把这一维一起吞掉（§2 #12）。
  var b = gitJsonish(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (b.err) return el(Object.assign(out, { branchWhy: b.err }));
  var branch = String(b.out || '').trim();
  out.branch = branch;
  if (!branch || branch === 'HEAD') return el(Object.assign(out, { noBranch: true }));
  var h = gitJsonish(['rev-parse', 'HEAD']);
  if (h.err) return el(Object.assign(out, { localWhy: h.err }));
  var localSha = String(h.out || '').trim();
  out.localSha = localSha;
  out.remoteSha = remoteHeadSha(heads, 'refs/heads/' + branch);
  if (!out.remoteSha) return el(out);                                  // 远端没这一支
  if (gitJsonish(['cat-file', '-e', out.remoteSha + '^{commit}']).err) return el(out);  // 对象不在本地 ⇒ 方向量不出
  var rl = gitJsonish(['rev-list', '--left-right', '--count', out.remoteSha + '...HEAD']);
  if (rl.err) return el(out);
  var mm = String(rl.out || '').trim().split(/\s+/);
  var behind = Number(mm[0]);
  var ahead = Number(mm[1]);
  if (isFinite(behind) && isFinite(ahead)) { out.behind = behind; out.ahead = ahead; }
  return el(out);
}

function probe(opts) {
  opts = opts || {};
  var now = Number(opts.now) || Date.now();
  var cw = opts.cliWindow || cliWindow(opts.windowSec, opts.windowMin);
  var g = { windowMs: cw.windowMs > 0 ? cw.windowMs : DEFAULT_WINDOW_MS, stampState: 'absent', dirty: [], freshCleanBuild: 0,
    mine: opts.mine === undefined ? [] : opts.mine };

  var s = readStamp();
  // 盘证那一发（批次 406 / 队列 #209）：条子文本是手敲的自报值，必须有独立的一枚盘上读数替它说话。
  // ⚠️ 这里的 stat 失败**不进** `g.statErr` —— 那一枚管的是"要问的脏文件量不到"，会走最保守那格；
  //   条子自己的 mtime 由 stampCorr 单独分格，别把两件事并成一个读数。
  g.stampMtimeMs = null;
  g.stampMtimeErr = '';
  try {
    g.stampMtimeMs = Math.max(0, now - fs.statSync(STAMP).mtimeMs);
  } catch (e) {
    g.stampMtimeErr = (e && e.code === 'ENOENT') ? 'absent' : String((e && e.message) || e);
  }
  g.stampMine = opts.stampMine === true;
  g.selfSession = opts.session ? String(opts.session) : (process.env.OMITONE_SESSION ? String(process.env.OMITONE_SESSION) : '');
  applyWindow(g, s, cw);                     // 顺序要紧：窗口先定，applyStamp 才拿它对「新鲜」判定
  applyStamp(g, s, now);

  // git 默认把非 ASCII 路径打成八进制转义，于是 CJK 名的跟踪文件在 `parsePorcelain` 这一侧是转义串、
  // 在 `--mine` 那一侧照原样 —— 两侧永远碰不上（队列 #199）。argv 取自上面那份常数，不在这一发手敲
  // （手敲过一版：摘掉那枚 quote-off，三套套件与门的 selftest 全绿，队列 #201 量到的形状）。
  var st = gitJsonish(GIT_STATUS_ARGV);
  if (st.err) g.gitErr = st.err;
  else {
    var inputs = buildInputs();
    var statErr = null;
    g.dirty = parsePorcelain(st.out).map(function (r) {
      var ageMs = null;
      try {
        ageMs = Math.max(0, now - fs.statSync(path.join(ROOT, r.path)).mtimeMs);
      } catch (e) {
        if (e && e.code !== 'ENOENT') statErr = r.path + ': ' + String(e.message || e);
        ageMs = null;   // 文件不在了（被删）→ 算脏但不算新，不许猜
      }
      return { path: r.path, code: r.code, isBuild: !!inputs[r.path], isDoc: !!BUILD_DOC_SET[r.path] || BUILD_DOC_RE.test(r.path), ageMs: ageMs };
    });
    if (statErr) g.statErr = statErr;
    g.freshCleanBuild = Object.keys(inputs).filter(function (p) {
      try {
        var age = now - fs.statSync(path.join(ROOT, p)).mtimeMs;
        return age >= 0 && age <= g.windowMs;
      } catch (e) { return false; }
    }).length - g.dirty.filter(function (d) { return d.isBuild && typeof d.ageMs === 'number' && d.ageMs <= g.windowMs; }).length;
    if (g.freshCleanBuild < 0) g.freshCleanBuild = 0;
  }

  var lg = gitJsonish(['log', '-1', '--format=%ct']);
  if (!lg.err) {
    var sec = Number(String(lg.out || '').trim());
    if (isFinite(sec) && sec > 0) g.commitAgeMs = Math.max(0, now - sec * 1000);
  }
  try {
    g.concatAgeMs = Math.max(0, now - fs.statSync(path.join(ROOT, 'page.js')).mtimeMs);
  } catch (e) {}

  var v = classify(g);
  v.raw = g;
  // 第三腿：**只有显式要**才读远端（`opts.remote === true`）—— require 进来的调用方（第 38 项、
  // 别家工具）不该因为谁 require 了一次就去碰网。CLI 起手那一发显式带 true。
  // 显式带 false 时仍要打一行 `skipped`：§2 #14「这一拍什么都不说」不许当实现 —— 沉默会被下一轮
  // 读成"问过且一样"。而 `opts.remote` 缺席（程序化调用）时一个字节都不多，老那几行逐字节不变。
  // 结论一律挂在 v.remote 与 v.facade 上，不参与 v.exit / v.blocked（拦线那一维只有腿 1 / 腿 2）。
  // 门面对账复用**同一发** gatherRemote 的读数（批次 495 / 队列 #306）：那一发不带模式，回包本来就含
  // refs/heads/main —— 再问一发网络等于把同一件事付两次钱，而两本读数之间还会夹进时间差。
  if (opts.remote === true) {
    var gr = gatherRemote();
    v.remote = remoteVerdict(gr);
    v.facade = facadeVerdict(gr);
  } else if (opts.remote === false) {
    v.remote = remoteVerdict({ skipped: true });
    v.facade = facadeVerdict({ skipped: true });
  }
  // 条目归属：只在真问了那一发才读板（没人问时一个字节都不多读，与 --task 之前逐字节相同）。
  if (opts.task !== undefined && String(opts.task) !== '') {
    var bd = readBoard();
    applyTask(v, taskReadout({
      task: opts.task, selfSession: g.selfSession, boardText: bd.text, boardWhy: bd.why
    }));
  }
  return v;
}

/** 只读板那一份；读不到**单独占一格**（§2 #12），不许塌进「板上没有这条」 */
function readBoard() {
  var rel = path.relative(ROOT, BOARD).replace(/\\/g, '/');
  try {
    var txt = fs.readFileSync(BOARD, 'utf8');
    if (!String(txt).trim()) return { text: '', why: rel + ' 是空的' };
    return { text: txt, why: '' };
  } catch (e) {
    return { text: '', why: rel + ' 读不到（' + String((e && e.code) || e) + '）' };
  }
}

/** 只剥 markdown 的强调符与尾巴标点 —— 会话号长得像 hex，别拿"清洗"当"识别" */
function cleanOwner(v) {
  return String(v == null ? '' : v).replace(/^[*_~`]+/, '').replace(/[*_~`]+$/, '').trim();
}

/** `--task=` 那个串 → 条目号；问法坏了是**读不出**（exit 2），不是「这枚号没人领」 */
function parseTaskArg(raw) {
  var s = String(raw == null ? '' : raw).trim();
  if (!s) return { asked: false, num: '', why: '' };
  if (s.charAt(0) === '#') s = s.slice(1).trim();
  if (!/^\d+$/.test(s)) return { asked: true, num: '', why: '「' + String(raw).slice(0, 24) + '」去掉 # 之后不是纯数字' };
  var n = Number(s);
  if (!isFinite(n) || n <= 0) return { asked: true, num: '', why: '没有 0 号条目（板上的号从 1 起）' };
  if (n > 9999) return { asked: true, num: '', why: s + ' 大得不像条目号（板上的号还没到五位）' };
  return { asked: true, num: String(n), why: '' };
}

/**
 * 板那份文本 → 这一枚条目号的归属读数。纯函数（不读盘、不看进程），所以 selftest 与现场走同一把尺。
 * 三条纪律：一行只认**一枚**号（并写 `#121 / #122` 时那枚 owner 归谁是我们猜的 → ambiguous）；
 * `owner=` 后面没东西只算「写了没填」（→ 空值不等于归我，§2 #12）；号多行钉不住 → conflict。
 */
function ownerCensus(text, num) {
  var wanted = String(num);
  var res = { rows: 0, owners: [], ambiguous: 0, unfilled: 0 };
  if (!text) return res;
  String(text).split(/\r?\n/).forEach(function (line) {
    var hits = line.match(ITEM_NUM_RE);
    if (!hits) return;
    var distinct = {};
    hits.forEach(function (m) { distinct[String(Number(m.slice(1)))] = 1; });
    if (!distinct[wanted]) return;
    res.rows++;
    if (Object.keys(distinct).length > 1) {
      if (OWNER_ANY_RE.test(line)) res.ambiguous++;
      return;
    }
    var real = [];
    var it = line.matchAll(OWNER_TOKEN_RE);
    for (var step = it.next(); !step.done; step = it.next()) {
      var c = cleanOwner(step.value[1]);
      if (!c) res.unfilled++;
      else real.push(c);
    }
    real.forEach(function (c) { if (res.owners.indexOf(c) === -1) res.owners.push(c); });
  });
  return res;
}

/** 把"板上扫到几行"这件事本身说出来 —— 读者要能分清「只有一行钉得住」与「扫到三行、其中两行没算进来」 */
function rowTail(cs, num) {
  var t = [];
  if (cs.rows > 1) t.push('板上有 ' + cs.rows + ' 行提到 #' + num);
  if (cs.ambiguous) t.push('其中 ' + cs.ambiguous + ' 行一行点了几枚号，没算进归属');
  if (cs.unfilled) t.push('另有 ' + cs.unfilled + ' 行写了 owner= 却没填值');
  return t.length ? '（' + t.join('；') + '）' : '';
}

function taskReadout(o) {
  o = o || {};
  var p = parseTaskArg(o.task);
  var out = {
    asked: p.asked, task: p.num, owner: '', owners: [], rows: 0, ambiguous: 0, unfilled: 0,
    state: 'not-asked', exit: EXIT.open, blocked: false, note: '', fix: ''
  };
  if (!p.asked) {
    out.note = '没问这一维 —— 只有带 `--task=#NN` 才问归属；这一格永远不许被读成「条目没主」';
    return out;
  }
  if (!p.num) {
    out.state = 'bad-task'; out.exit = EXIT.unreadable; out.blocked = true;
    out.note = '条目号读不出：' + p.why + ' —— 问法坏了，不是盘上坏了';
    out.fix = '写成 `--task=#121` 那样重问一发（起手照旧带 `--session=<本会话号>`）；这一格不许据此停工，也不许为把它读绿去动判据';
    return out;
  }
  var text = String(o.boardText == null ? '' : o.boardText);
  if (!text.trim()) {
    out.state = 'no-board';
    out.note = '任务板读不出（' + String(o.boardWhy || '板是空的') + '）—— 归属这一格答不了，与「板上没这条」是两件事';
    out.fix = '先确认板在不在（它在 gitignore 区，起手闸腿 2 对它失明，AGENTS §7.11）；读不出不许当「没登记」，也不许当「没主所以可以领」';
    return out;
  }
  var cs = ownerCensus(text, p.num);
  out.rows = cs.rows; out.owners = cs.owners; out.ambiguous = cs.ambiguous; out.unfilled = cs.unfilled;
  var tail = rowTail(cs, p.num);
  if (!cs.rows) {
    out.state = 'not-registered';
    out.note = '板上一行都没有 #' + p.num + ' —— 要么这条还没登记，要么号写错了（不许读成「没人认领，所以可以领」）';
    out.fix = '回 ' + path.relative(ROOT, BOARD).replace(/\\/g, '/') + ' 核这一枚号；确实没有就按 §1.0 把它排进队尾并登记，别跳过登记直接动手';
    return out;
  }
  if (cs.owners.length > 1) {
    out.state = 'conflict'; out.owner = cs.owners[0]; out.exit = EXIT.blocked; out.blocked = true;
    out.note = '板上 #' + p.num + ' 钉住了 ' + cs.owners.length + ' 个不同 owner（' + cs.owners.join(' / ') + '）—— 归属读不出，最保守当有人在动' + tail;
    out.fix = '让登记的那一家把板改回一行一个 owner；读的人不许挑一个信（挑中的那一个恰好是自己的号时，这一格就恒绿了）';
    return out;
  }
  if (!cs.owners.length) {
    if (cs.ambiguous) {
      out.state = 'ambiguous';
      out.note = '#' + p.num + ' 唯一那些 owner= 全躺在「一行点了几枚号」的那几行上（' + cs.ambiguous + ' 行）—— 归属钉不住，那是并写 #a / #b 的写法给的歧义，不是没主' + tail;
      out.fix = '把板那一行拆成「一行一号 + owner=」再问；**不许**把并写那行的 owner 派给某一张条目（§2 #12 不许猜）';
      return out;
    }
    out.state = 'no-owner';
    out.note = '#' + p.num + ' 在板上有 ' + cs.rows + ' 行，没有一行钉得住 owner= —— 那是旧写法；既不能读成「归我」，也不能读成「没主所以可以领」' + tail;
    out.fix = '往那一行补 `owner=<会话号>`（改板的是**登记的那一家**，不是读的人）；补不上就先问一句再动手（AGENTS §1.06「领任务时把 owner 写成自己」）';
    return out;
  }
  var owner = cs.owners[0];
  out.owner = owner;
  if (TASK_RELEASED[String(owner).toLowerCase()]) {
    out.state = 'released';
    out.note = '板上 #' + p.num + ' 写的是 owner=' + owner + ' —— 已交回，这一枚谁都能领' + tail;
    out.fix = '领的时候把那一行的 owner 改成自己的会话号（别留着 none 让下一家再改一遍）';
    return out;
  }
  var self = String(o.selfSession || '').trim();
  if (!self) {
    out.state = 'self-unknown'; out.exit = EXIT.unreadable; out.blocked = true;
    out.note = '板上 #' + p.num + ' 写着 owner=' + owner + '，而这一发没带 `--session=` —— 归谁答不出' + tail;
    out.fix = '加 `--session=<本会话号>` 重问一发即可（AGENTS §1.05 那句「起手一律带 --session=」在这一维同样成立）；不许据此停工，也不许替别人改板';
    return out;
  }
  if (owner.toLowerCase() === self.toLowerCase()) {
    out.state = 'mine';
    out.note = '板上 #' + p.num + ' 的 owner 就是本会话（' + owner + '）—— 这一枚归我，接着做' + tail;
    return out;
  }
  out.state = 'other'; out.exit = EXIT.blocked; out.blocked = true;
  out.note = '板上 #' + p.num + ' 的 owner=' + owner + '，不是本会话（' + self + '）—— 这一件别领：同做一件就是批次 315 现场那次' + tail;
  out.fix = '按板上的顺序换下一条无主的领；要交回由**它自己**把 owner= 改成 none，不许替别人改板（AGENTS §1.06）';
  return out;
}

/**
 * 两维合并：文件那一维归 classify，条目那一维归 ownerCensus。
 * `blockedFiles` 单独留一格 —— 首行那句「可以动 / 本轮收窄」问的是文件，
 * 压成"整体能不能动"就会把「换一条领」读成「停工」（这一族在 §2 #12 是同一件事）。
 */
function applyTask(v, t) {
  if (!v) return v;
  v.task = t || null;
  if (typeof v.blockedFiles !== 'boolean') v.blockedFiles = !!v.blocked;
  if (!t || !t.asked || t.exit === EXIT.open) return v;
  v.blocked = true;
  v.exit = Math.max(v.exit, t.exit);   // 取更严那一头：文件已被人占住(1) 时不因"问法坏了"降级成读不出
  return v;
}

// ---------------------------------------------------------------------------
// 逐格对照：每格只在它自己身上红（AGENTS §2 #9 / 第 33、37 项的手法）
// ---------------------------------------------------------------------------

// verdict 的名字在这里只有一份真源：selftest 那句「覆盖 verdict N 种」与三处文档里手抄的
// 「七格 / 七种」都由它读回来比（AGENTS §2 #21 / 批次 142 那一族：手抄的数必然过期）。
var VERDICTS = ['quiet', 'other-reading', 'self-claimed', 'writing', 'orphan-dirty', 'restored-not-writing', 'unreadable'];

/**
 * 复跑那一型（`kind:'rc'`）的最小读数：只带 `recheckShape` 会读的字段，
 * 缺 ones 一律走真探针里那一格的默认形状 —— 拿真 `probe()` 的返回值当夹具会把它钉在某个瞬间的盘上。
 */
function rcV(o) {
  o = o || {};
  return {
    verdict: o.verdict || 'quiet', via: o.via || 'clean',
    exit: typeof o.exit === 'number' ? o.exit : 0,
    task: o.task ? { asked: true, state: o.task, blocked: o.task !== 'mine' } : null,
    raw: {
      windowMs: typeof o.windowMs === 'number' ? o.windowMs : 720000,
      dirty: o.dirty || [],
      freshCleanBuild: o.freshCleanBuild || 0,
      stampCorr: o.stampCorr || '',
      stampAgeMs: typeof o.stampAgeMs === 'number' ? o.stampAgeMs : null,
      stampMtimeMs: typeof o.stampMtimeMs === 'number' ? o.stampMtimeMs : null
    }
  };
}

// 第三腿夹具用的两枚假 sha（各 40 位十六进制，短形打印才量得到前 7 位）。
// ⛔ 别换成真 sha：夹具里躺着一枚真 sha，下一轮会有人以为这一格对过盘（AGENTS §5 自指那一族）。
var SHA_LOCAL = '1111111111111111111111111111111111111111';
var SHA_REMOTE = '2222222222222222222222222222222222222222';
// 每一态至少一枚能合成出来的读数（第 121 格遍历它，同时钉"永不拦线"与"夹具与判据对得上"）。
var REMOTE_FIXTURES = {
  'equal': { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: SHA_LOCAL, ahead: 0, behind: 0 },
  'behind': { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: SHA_REMOTE, ahead: 0, behind: 2 },
  'ahead': { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: SHA_REMOTE, ahead: 3, behind: 0 },
  'diverged': { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: SHA_REMOTE, ahead: 1, behind: 1 },
  'unknown-direction': { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: SHA_REMOTE },
  'branch-absent': { branch: 'exp/9.9.9', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: '' },
  'detached': { branch: 'HEAD', urlLabel: 'github.com/x/y.git', noBranch: true, localSha: SHA_LOCAL },
  'unreadable': { urlWhy: 'config 里没有 remote.origin.url' },
  'skipped': { skipped: true }
};

// 门面对账的夹具（批次 495 / 队列 #306）：同样全是合成读数，⛔ 拿真仓或网络当自测的证人。
// 五态那句句子来自 `tools/audit-facade-ref.js` 的 judge —— 夹具只负责把读数喂进去，不复制它的措辞。
var FACADE_FIXTURES = {
  'same': { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: SHA_LOCAL, mainAhead: 0, mainBehind: 0, ms: 900 },
  'behind': { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: SHA_REMOTE, mainAhead: 0, mainBehind: 2, ms: 900 },
  'ahead': { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: SHA_REMOTE, mainAhead: 3, mainBehind: 0, ms: 900 },
  'diverged': { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: SHA_REMOTE, mainAhead: 1, mainBehind: 4, ms: 900 },
  'unknown-direction': { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: SHA_REMOTE, ms: 900 },
  'no-live-main': { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: '', ms: 700 },
  'unreadable': { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, netWhy: 'timeout', ms: 6000 },
  'skipped': { skipped: true }
};

var CELLS = [
  {
    tag: '01干净树 + 陈旧 stamp → 放行，而且不许把放行记在 stamp 头上',
    g: { windowMs: 720000, stampState: 'stale', stampAgeMs: 40 * 60000, dirty: [], freshCleanBuild: 0 },
    verdict: 'quiet', exit: 0, noteHas: '放行靠的是腿 2'
  },
  {
    tag: '02没有 stamp → 放行（不构成任何一边的证据）',
    g: { windowMs: 720000, stampState: 'absent', dirty: [], freshCleanBuild: 0 },
    verdict: 'quiet', exit: 0, noteBan: ['有人在写']
  },
  {
    tag: '03stamp 新鲜 + 别人登记的 → 阻塞（腿 1 单独就够）',
    g: { windowMs: 720000, stampState: 'fresh', stampAgeMs: 3 * 60000, stampSession: 'other-1', selfSession: 'me-1', dirty: [] },
    verdict: 'writing', via: 'stamp-fresh', exit: 1
  },
  {
    tag: '04stamp 新鲜但 session 与本会话相同 → 放行（这一格治的就是"报错人"）',
    g: { windowMs: 720000, stampState: 'fresh', stampAgeMs: 3 * 60000, stampSession: 'me-1', selfSession: 'me-1', dirty: [] },
    verdict: 'quiet', exit: 0, ban: ['writing']
  },
  {
    tag: '05stamp 新鲜但没写 session → 保守阻塞，且处置交出 --stamp-mine 那句话',
    g: { windowMs: 720000, stampState: 'fresh', stampAgeMs: 3 * 60000, stampSession: '', dirty: [] },
    verdict: 'writing', via: 'stamp-fresh-nosession', exit: 1, fixHas: '--stamp-mine', noteHas: '归因不到'
  },
  {
    tag: '06同上一条，但调用方声明 stamp 是自己写的 → 放行',
    g: { windowMs: 720000, stampState: 'fresh', stampAgeMs: 3 * 60000, stampSession: '', stampMine: true, dirty: [] },
    verdict: 'quiet', exit: 0, blocked: false
  },
  {
    tag: '07stamp 内容解析不出 → 不算有人在写，也不算安静，放行由腿 2 给',
    g: { windowMs: 720000, stampState: 'unparsed', dirty: [], freshCleanBuild: 0 },
    verdict: 'quiet', via: 'clean', exit: 0, blocked: false, noteHas: '既不算有人在写'
  },
  {
    tag: '08构建输入脏 + mtime 新 → 阻塞，处置点名不许 concat',
    g: {
      windowMs: 720000, stampState: 'stale', dirty: [
        { path: 'src/page/62-tasks-run.js', isBuild: true, isDoc: false, ageMs: 60000 },
        { path: 'page.js', isBuild: false, isDoc: false, ageMs: 60000 }
      ]
    },
    verdict: 'writing', via: 'dirty-fresh-build', exit: 1, fixHas: 'npm run concat'
  },
  {
    tag: '09只有台账脏 + mtime 新 → 阻塞，处置点名两本台账，且不扯 concat',
    g: { windowMs: 720000, stampState: 'stale', dirty: [{ path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 90000 }] },
    verdict: 'writing', via: 'dirty-fresh', exit: 1, fixHas: '两本台账', fixBan: ['npm run concat']
  },
  {
    tag: '10脏但 mtime 陈旧 → orphan-dirty（不是活跃写入者，但那几份不许提交）',
    g: { windowMs: 720000, stampState: 'stale', dirty: [{ path: 'src/page/60-tasks-detect.js', isBuild: true, isDoc: false, ageMs: 50 * 60000 }] },
    verdict: 'orphan-dirty', via: 'dirty-stale-build', exit: 0, blocked: false, noteHas: '不是活跃写入者', fixHas: 'git add'
  },
  {
    tag: '11mtime 新但树干净（还原形状）→ restored-not-writing，明说可以动',
    g: { windowMs: 720000, stampState: 'stale', dirty: [], freshCleanBuild: 3, concatAgeMs: 4 * 60000 },
    verdict: 'restored-not-writing', via: 'mtime-fresh-clean', exit: 0, blocked: false, noteHas: '可以动', noteBan: ['有人正在写']
  },
  {
    tag: '12只有 page.js 新鲜、输入全干净 → quiet（构建产物不单独当写者证据）',
    g: { windowMs: 720000, stampState: 'absent', dirty: [], freshCleanBuild: 0, concatAgeMs: 60000 },
    verdict: 'quiet', via: 'clean', exit: 0, blocked: false
  },
  {
    tag: '13git status 跑不出来 → unreadable，出口码 2 与阻塞的 1 分家',
    g: { windowMs: 720000, stampState: 'absent', gitErr: 'spawnSync git ETIMEDOUT' },
    verdict: 'unreadable', via: 'git-status', exit: 2, blocked: true, noteBan: ['可以动'], ban: ['quiet', 'writing', 'restored'], fixHas: '多问一轮'
  },
  {
    tag: '14mtime 读不出 → unreadable（单独占一格）',
    g: { windowMs: 720000, stampState: 'absent', dirty: [], gitErr: '', statErr: 'src/page/40-media.js: EACCES' },
    verdict: 'unreadable', via: 'stat', exit: 2, blocked: true, noteBan: ['可以动'], ban: ['quiet', 'writing']
  },
  {
    tag: '15stamp 陈旧 + 树干净，但刚刚有人提交过 → 照旧放行（自己上一轮的提交不许锁死下一轮）',
    g: { windowMs: 720000, stampState: 'stale', stampAgeMs: 40 * 60000, dirty: [], freshCleanBuild: 0, commitAgeMs: 60000 },
    verdict: 'quiet', exit: 0, noteHas: '不阻塞'
  },
  {
    tag: '16仲裁顺序：别人自报在写 + git 同时读不出 → 说话的是"有人在写"，不是"读不出"',
    g: { windowMs: 720000, stampState: 'fresh', stampAgeMs: 60000, stampSession: 'other-2', selfSession: 'me-2', gitErr: 'exit 128: not a repo' },
    verdict: 'writing', via: 'stamp-fresh', exit: 1
  },
  {
    tag: '17脏文件已被删（拿不到 mtime）+ 其余干净 → orphan-dirty，不许把"拿不到"读成"新"',
    g: { windowMs: 720000, stampState: 'absent', dirty: [{ path: 'docs/notes-x.md', isBuild: false, isDoc: false, ageMs: null }] },
    verdict: 'orphan-dirty', via: 'dirty-stale', exit: 0, blocked: false, noteHas: '拿不到 mtime'
  },
  {
    tag: '18窗口换算：脏 + mtime 9 分钟，窗口给 5 分钟 → 落 orphan-dirty（窗口不许写死在判定里）',
    g: { windowMs: 5 * 60000, stampState: 'absent', dirty: [{ path: 'README.md', isBuild: false, isDoc: true, ageMs: 9 * 60000 }] },
    verdict: 'orphan-dirty', via: 'dirty-stale', exit: 0, blocked: false
  },
  {
    // 这一格钉的是**句子对不对**，不是判据：12:14:31 真跑时这句话把 `--stamp-mine` 说成了
    // 「session 与本会话相同」—— 两条出口机制完全不同，说错了下一轮就照着错的那条找。
    tag: '19脏且新 + stamp 新鲜但声明是自己写的 → 那句话必须点名 --stamp-mine，不许冒认 session',
    g: {
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 60000, stampSession: '', stampMine: true,
      dirty: [{ path: 'src/page/70-quiz-flow.js', isBuild: true, isDoc: false, ageMs: 30000 }]
    },
    verdict: 'writing', via: 'dirty-fresh-build', exit: 1, noteHas: '--stamp-mine', noteBan: ['逐字相同']
  },
  {
    tag: '20同一形状靠 session 逐字相同放行 → 那句话必须把两个号都印出来',
    g: {
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 60000, stampSession: 'takeover-7', selfSession: 'takeover-7',
      dirty: [{ path: 'src/page/70-quiz-flow.js', isBuild: true, isDoc: false, ageMs: 30000 }]
    },
    verdict: 'writing', via: 'dirty-fresh-build', exit: 1, noteHas: 'takeover-7', noteBan: ['--stamp-mine']
  },
  // ---- 批次 170：下面五格喂**条子原文**，第一次把 parseStamp 这一层拉进对照表 ----
  //      旧 20 格全喂合成 g，读盘那一层坏了也照样 20 / 20 通过（AGENTS §5「根本没走到那一层」）。
  {
    tag: '21带毫秒的真条子（现场形状）→ 解析得出、session 认得出，腿 1 单独就阻塞',
    raw: '2026-11-22T16:30:43.563+08:00  session=other-9  note=probe  window=12',
    nowMs: Date.parse('2026-11-22T08:30:43.563Z'),
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9' },
    verdict: 'writing', via: 'stamp-fresh', exit: 1, expectStamp: 'fresh', expectSession: 'other-9',
  },
  {
    tag: '22同一条不带毫秒 → 与上一格同判（治的就是拼 ISO 时把小数点丢了那一族）',
    raw: '2026-11-22T16:30:43+08:00  session=other-9  note=probe  window=12',
    nowMs: Date.parse('2026-11-22T08:30:43.000Z'),
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9' },
    verdict: 'writing', via: 'stamp-fresh', exit: 1, expectStamp: 'fresh', expectSession: 'other-9',
  },
  {
    tag: '23带 Z 的条子 → 按 UTC 读出来仍算新鲜（毫秒与 Z 两处都要过）',
    raw: '2026-11-22T08:30:43.500Z  session=zeta  window=12',
    nowMs: Date.parse('2026-11-22T08:35:00Z'),
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9' },
    verdict: 'writing', via: 'stamp-fresh', exit: 1, expectStamp: 'fresh', expectSession: 'zeta',
  },
  {
    tag: '24条子时间在未来 20 分钟 → 落 unparsed 那一格，不许当新鲜阻塞、也不许当陈旧放行',
    raw: '2026-11-22T16:50:00.000+08:00  session=early-bird',
    nowMs: Date.parse('2026-11-22T08:30:00Z'),
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9' },
    verdict: 'quiet', via: 'clean', exit: 0, expectStamp: 'unparsed', noteHas: '在未来'
  },
  {
    tag: '25文件在、里面只有空白（谁 touch 出来却没写内容）→ blank 单独占一格，不许塌进「没有条子」那句话',
    raw: '   ' + String.fromCharCode(10) + '        ',
    nowMs: Date.parse('2026-11-22T08:30:00Z'),
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9' },
    verdict: 'quiet', via: 'clean', exit: 0, expectStamp: 'blank', noteHas: '里面是空的', noteBan: ['没有 stamp 文件', '格式不认']
  },
  {
    tag: '26条子里是一句英文速记（不是日期）→ 读盘这一层落 unparsed，既不许读成「没有条子」也不许读成 blank',
    raw: 'idle, shell only' + String.fromCharCode(10) + '   session=who-knows',
    nowMs: Date.parse('2026-11-22T08:30:00Z'),
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9' },
    verdict: 'quiet', via: 'clean', exit: 0, expectStamp: 'unparsed', noteHas: '格式不认',
    noteBan: ['没有 stamp 文件', '里面是空的'],
  },
  // ---- 协议补丁 #224（批次 172）：mode= 一枚把「只读轮不许拿条子当告知」从约定升成尺 ----
  {
    tag: '27真条子写 mode=read → 只读放行：verdict=other-reading、exit 0，句子必须说出"只读"，不许说成有人在写',
    raw: '2026-11-22T19:10:00.000+08:00  session=other-r  mode=read  note=只读分析  window=12',
    nowMs: Date.parse('2026-11-22T11:12:00Z'),
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-r' },
    verdict: 'other-reading', via: 'stamp-fresh-read', exit: 0, blocked: false,
    expectStamp: 'fresh', expectSession: 'other-r', noteHas: 'mode=read', noteBan: ['有人在写'],
  },
  {
    tag: '28mode=read 但腿 2 抓到脏且新 → 照旧 writing（只读条子不许把活跃写入者也放掉）',
    g: {
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 60000, stampSession: 'other-r', selfSession: 'me-r', stampMode: 'read',
      dirty: [{ path: 'src/page/40-media.js', isBuild: true, isDoc: false, ageMs: 30000 }]
    },
    verdict: 'writing', via: 'dirty-fresh-build', exit: 1
  },
  {
    tag: '29外部条子明写 mode=write → 与无字段同判（向后兼容不许反过来）',
    g: { windowMs: 720000, stampState: 'fresh', stampAgeMs: 60000, stampSession: 'other-r', selfSession: 'me-r', stampMode: 'write', dirty: [] },
    verdict: 'writing', via: 'stamp-fresh', exit: 1
  },
  {
    tag: '30mode= 是认不出的自造词（idle 这种）→ 按最保守的 write 阻塞，句子里必须点名那枚值',
    g: { windowMs: 720000, stampState: 'fresh', stampAgeMs: 60000, stampSession: 'other-r', selfSession: 'me-r', stampMode: 'idle', dirty: [] },
    verdict: 'writing', via: 'stamp-fresh', exit: 1, noteHas: 'mode=idle'
  },
  // ---- 批次 175：收尾交回（`--done`）那族格子。kind:'plan' 走 releasePlan，不是 classify ----
  // 判据只有一句：**归因不到是谁的一律不删**。删掉别人正认领的条子 = 替对方开门，
  // 比"条子多躺 12 分钟"贵；所以 absent 之外每一格 keep 都必须非 0 出口且单独说话。
  {
    kind: 'plan',
    tag: '31盘上没有条子 → noop 放行退出 0，幂等（交回第二回不许报错）',
    g: { windowMs: 720000, stampState: 'absent', dirty: [], freshCleanBuild: 0 },
    action: 'noop', via: 'stamp-absent', exit: 0, blocked: false, noteHas: '无事可交回', noteBan: ['已删除', '有人在写']
  },
  {
    kind: 'plan',
    tag: '32条子是自己认领的且新鲜 → release，唯一允许动盘的那一格',
    g: { windowMs: 720000, stampState: 'fresh', stampAgeMs: 60000, stampSession: 'me-7', selfSession: 'me-7', dirty: [] },
    action: 'release', exit: 0, blocked: false, noteHas: '归本会话'
  },
  {
    kind: 'plan',
    tag: '33条子是自己的但早过期 → 照旧 release（自清理不受新鲜度门管，留着反而继续挡别人）',
    g: { windowMs: 720000, stampState: 'stale', stampAgeMs: 40 * 60000, stampSession: 'me-7', selfSession: 'me-7', dirty: [] },
    action: 'release', exit: 0, noteHas: 'stale'
  },
  {
    kind: 'plan',
    tag: '34条子是别人正认领的 → keep、阻塞，句子点名那枚 session，**绝不许出现"已删除"字样**',
    g: { windowMs: 720000, stampState: 'fresh', stampAgeMs: 60000, stampSession: 'other-9', selfSession: 'me-7', dirty: [] },
    action: 'keep', via: 'stamp-foreign', exit: 1, blocked: true, noteHas: '只交回自己的', noteBan: ['已删除', '无事可交回']
  },
  {
    kind: 'plan',
    tag: '35旧格式条子（没写 session=）但调用方声明 --stamp-mine → release（与起手第 06 格同一条归因通道）',
    g: { windowMs: 720000, stampState: 'fresh', stampAgeMs: 60000, stampSession: '', stampMine: true, selfSession: 'me-7', dirty: [] },
    action: 'release', exit: 0, noteHas: '归本会话'
  },
  {
    kind: 'plan',
    tag: '36没带 --session 就 --done → keep 阻塞：自己的与别人的条子在盘上长得一模一样，不许猜',
    g: { windowMs: 720000, stampState: 'fresh', stampAgeMs: 60000, stampSession: 'me-7', selfSession: '', dirty: [] },
    action: 'keep', via: 'no-session', exit: 1, blocked: true, noteHas: '--session=<本会话号>'
  },
  {
    kind: 'plan',
    tag: '37条子格式认不出（unparsed）→ 出口码 2 单独占一格，不许塌进"没有条子"更不许删',
    g: { windowMs: 720000, stampState: 'unparsed', dirty: [], freshCleanBuild: 0 },
    action: 'keep', exit: 2, blocked: true, noteHas: '归因不到就不删', noteBan: ['无事可交回', '已删除']
  },
  {
    kind: 'plan',
    tag: '38条子是 blank（touch 过没登记内容）→ 同样不删，并说出"谁都不该替谁收尾"',
    g: { windowMs: 720000, stampState: 'blank', dirty: [], freshCleanBuild: 0 },
    action: 'keep', exit: 2, blocked: true, noteHas: '里面没内容'
  },
  {
    kind: 'plan',
    tag: '39连读数都没有（调用方 probe 之前就 --done）→ 读不出当不删，不许读成"没有条子"（§2 #12）',
    g: null,
    action: 'keep', via: 'no-reading', exit: 2, blocked: true, noteHas: '没有读数进来'
  },
  {
    kind: 'out',
    tag: '40默认出口那四行逐字节钉住：--done 是接在同一 CLI 上的旁路，它不许动任何人起手看到的字（批次 297 起读数那块真挂上了 —— 旧那一格钉的是 raw={} 的空形状，"stamp undefined"）',
    g: { windowMs: 720000, stampState: 'absent', stampCorr: 'absent', dirty: [], freshCleanBuild: 0 },
    wantLines: [
      'verdict=quiet  via=clean  （可以动）',
      '  腿 2 干净：树里没有未提交的跟踪改动，构建输入 mtime 都在窗口之外。 腿 1 没有 stamp 文件（同样的：不构成任何一边的证据）。',
      '  读数：stamp absent 盘证=absent（mtime 读不出） session=(无) mode=(无) / 脏 0 份 / 窗口内新且脏 0 份 / 干净但新鲜 0 份 / 最近提交 (读不出) / page.js (读不出)',
      '  窗口 12 分钟（--window=<秒> / --window-min=<分> 可换；条子里 window=<分> 只能放宽，封顶 180 分钟）；这一件只读，一个字节都没写。'
    ]
  },
  // ---- 批次 297 / 队列 #100：AGENTS §1.05 承诺的两个口子 + 条子里那句 window=<分> ----
  //      起因是尺**从来没有对过这两句承诺**：`--window-min=40` 静默无效，条子写 `window=20` 读不回来，
  //      于是"我以为窗口放到 40 分钟"与"12 分钟就放行"并存 —— 同族形状是 AGENTS §3.4「工具都报成功、只有最后一个生效」。
  {
    kind: 'win',
    tag: '41只给 --window-min=40 → 40 分钟真生效（这一格治的就是"文档写了、盘上没有"那半截）',
    sec: null, min: '40', expectMs: 40 * 60000, expectSrc: 'window-min', noteBan: ['读不出正数', '默认']
  },
  {
    kind: 'win',
    tag: '42只给 --window=600（秒）→ 老口子照旧，且不许多说话（两个口子各独立承重）',
    sec: '600', min: null, expectMs: 10 * 60000, expectSrc: 'window-sec', noteBan: ['读不出正数', '两个口子']
  },
  {
    kind: 'win',
    tag: '43两个口子都给了 → 取更宽那一发并点名，不许静默挑一个（早放行才是这一族的危险方向）',
    sec: '600', min: '5', expectMs: 10 * 60000, expectSrc: 'both-max', noteHas: '按更宽的 --window=<秒>'
  },
  {
    kind: 'win',
    tag: '44两个都读不出（abc / 负数）→ invalid 单独占一格并说话，不许塌进"照默认走"却一个字不提（§2 #12）',
    sec: 'abc', min: '-3', expectMs: 0, expectSrc: 'invalid', noteHas: '读不出正数'
  },
  {
    tag: '45条子写 window=30 而条子已 25 分钟 → 放宽后判 fresh 阻塞（不放宽就是 stale 放行：这格证明接口真接到判据，不是只改打印的数）',
    raw: '2026-11-22T16:30:00.000+08:00  session=other-w  mode=write  note=批次297  window=30',
    nowMs: Date.parse('2026-11-22T08:55:00.000Z'),
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9' },
    expectWindow: 30 * 60000, expectWindowSrc: 'applied', winNoteHas: '照它放宽', winNoteBan: ['收窄'],
    verdict: 'writing', via: 'stamp-fresh', exit: 1
  },
  {
    tag: '46条子写 window=999 → 按封顶 180 分钟走并说出"超封顶"，不许照抄成 16 小时（窗口越长门越开不了）',
    raw: '2026-11-22T16:30:00.000+08:00  session=other-c  window=999',
    nowMs: Date.parse('2026-11-22T10:10:00.000Z'),
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9' },
    expectWindow: 180 * 60000, expectWindowSrc: 'capped', winNoteHas: '超封顶',
    verdict: 'writing', via: 'stamp-fresh', exit: 1
  },
  {
    tag: '47条子写 window=abc（本想声明时长却没写对）→ invalid 单独一格、窗口照调用方，并给出怎么改',
    raw: '2026-11-22T16:30:00.000+08:00  session=other-j  window=abc',
    nowMs: Date.parse('2026-11-22T08:55:00.000Z'),
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9' },
    expectWindow: 720000, expectWindowSrc: 'invalid', winNoteHas: '读不出正分钟数',
    expectStamp: 'stale', verdict: 'quiet', via: 'clean', exit: 0
  },
  {
    tag: '48条子写 window=5 而调用方要 20 分钟 → 只放宽不收窄：窗口仍是 20，且要说出自已把门拆了',
    raw: '2026-11-22T16:30:00.000+08:00  session=other-n  window=5',
    nowMs: Date.parse('2026-11-22T08:38:00.000Z'),
    base: { windowMs: 20 * 60000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9' },
    expectWindow: 20 * 60000, expectWindowSrc: 'below', winNoteHas: '只放宽不收窄',
    verdict: 'writing', via: 'stamp-fresh', exit: 1
  },
  {
    tag: '49放宽的窗口必须同时喂给腿 2（自己认领的条子 + 脏 25 分钟）→ writing，不放宽这一格结构上读不出来',
    raw: '2026-11-22T16:30:00.000+08:00  session=me-9  mode=write  note=本轮  window=30',
    nowMs: Date.parse('2026-11-22T08:33:00.000Z'),
    base: {
      windowMs: 720000, selfSession: 'me-9', stampMine: true, freshCleanBuild: 0,
      dirty: [{ path: 'src/page/40-media.js', isBuild: true, isDoc: false, ageMs: 25 * 60000 }]
    },
    expectWindow: 30 * 60000, expectWindowSrc: 'applied',
    verdict: 'writing', via: 'dirty-fresh-build', exit: 1
  },
  {
    kind: 'out',
    tag: '50窗口出处那句话必须落在起手打印里（只写进 --json 等于人看不见）',
    opts: {},
    g: {
      windowMs: 30 * 60000, windowFrom: 'default', windowSrc: 'applied',
      windowNote: '条子里 window=30 分钟比调用方的 12 分钟更宽，照它放宽',
      stampState: 'stale', stampAgeMs: 40 * 60000, dirty: [], freshCleanBuild: 0
    },
    wantLines: [
      'verdict=quiet  via=clean  （可以动）',
      '  腿 2 干净：树里没有未提交的跟踪改动，构建输入 mtime 都在窗口之外。 腿 1 那条 stamp 距今 40 分钟 —— **注意这句话不是"没人写"的证据**，只是"最近没人在这一格里登记过"；放行靠的是腿 2。',
      '  读数：stamp stale（距今 40 分钟） session=(无) mode=(无) / 脏 0 份 / 窗口内新且脏 0 份 / 干净但新鲜 0 份 / 最近提交 (读不出) / page.js (读不出)',
      '  窗口出处：条子里 window=30 分钟比调用方的 12 分钟更宽，照它放宽',
      '  窗口 30 分钟（--window=<秒> / --window-min=<分> 可换；条子里 window=<分> 只能放宽，封顶 180 分钟）；这一件只读，一个字节都没写。'
    ]
  },
  // ---- 批次 301 / 队列 #108：腿 2 的「自认领」出口 ----
  //      起因是这一格现场每轮都要人手工对账一遍（批次 300 复发两次）：条子明明是本会话写的、
  //      脏文件也明明是本轮改的，尺却照样判 writing / EXIT=1。修法落在**尺里**，
  //      而且三条反面对照（漏一份／认领前就脏／条子不新鲜）各占一格 —— 只加出口不加对照，
  //      等于把腿 2 对别人那些脏文件的拦截一起放宽（AGENTS §1.05 的原始职责）。
  {
    tag: '51--mine 认领全部（mtime 晚于条子）→ 放行，走 self-claimed / mine-declared 这一格',
    g: {
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 3 * 60000, stampSession: 'me-1', selfSession: 'me-1',
      dirty: [{ path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 60000 }],
      mine: ['CHANGELOG.md']
    },
    verdict: 'self-claimed', via: 'mine-declared', exit: 0, blocked: false,
    noteHas: '本会话这一轮刚改的', noteBan: ['没有生效'], fixHas: 'git add'
  },
  {
    tag: '52名单漏了一份（窗口内新且脏 2 份、只声明 1 份）→ 照旧阻塞，句子点名漏的那一份',
    g: {
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 3 * 60000, stampSession: 'me-1', selfSession: 'me-1',
      dirty: [
        { path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 60000 },
        { path: 'src/page/40-media.js', isBuild: true, isDoc: false, ageMs: 90000 }
      ],
      mine: ['CHANGELOG.md']
    },
    verdict: 'writing', via: 'dirty-fresh-build', exit: 1,
    noteHas: '不在名单上', fixHas: '--mine=', ban: ['self-claimed']
  },
  {
    tag: '53声明的那一份 mtime 早于认领（条子没写 claimedAt=）→ 放行但走 mine-declared-preclaim，句子点名"早于认领"是哪几份',
    g: {
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 2 * 60000, stampSession: 'me-1', selfSession: 'me-1',
      dirty: [{ path: 'HANDOVER.md', isBuild: false, isDoc: true, ageMs: 10 * 60000 }],
      mine: ['HANDOVER.md']
    },
    verdict: 'self-claimed', via: 'mine-declared-preclaim', exit: 0, blocked: false,
    noteHas: '早于认领', noteBan: ['没有生效'], fixHas: 'git add'
  },
  {
    tag: '54条子陈旧（过期）时 --mine 一律失效 → 照旧阻塞并点名"腿 1 那条不新鲜"，不许把别人的脏报成自己的',
    g: {
      windowMs: 720000, stampState: 'stale', stampAgeMs: 30 * 60000, stampSession: 'me-1', selfSession: 'me-1',
      dirty: [{ path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 5 * 60000 }],
      mine: ['CHANGELOG.md']
    },
    verdict: 'writing', via: 'dirty-fresh', exit: 1, noteHas: '不新鲜或归因不到本会话', ban: ['self-claimed']
  },
  {
    tag: '55条子是别人登记的 mode=read 时 --mine 同样失效 → 阻塞，且句子不许冒认"与本会话逐字相同"',
    g: {
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 3 * 60000, stampSession: 'other-3', selfSession: 'me-1',
      stampMode: 'read', dirty: [{ path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 60000 }],
      mine: ['CHANGELOG.md']
    },
    verdict: 'writing', via: 'dirty-fresh', exit: 1,
    noteBan: ['逐字相同', '不算"别人在写"'], ban: ['self-claimed']
  },
  {
    tag: '56不带 --mine 时与本格改前逐字同形（同一条脏文件仍判 writing，且不许提自认领那句话）',
    g: {
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 3 * 60000, stampSession: 'me-1', selfSession: 'me-1',
      dirty: [{ path: 'src/page/70-quiz-flow.js', isBuild: true, isDoc: false, ageMs: 60000 }]
    },
    verdict: 'writing', via: 'dirty-fresh-build', exit: 1,
    noteHas: '逐字相同', noteBan: ['--mine', '没有生效'], fixBan: ['--mine=']
  },
  {
    tag: '57归因走 --stamp-mine 那一支（旧格式条子没写 session）→ 自认领同样生效',
    g: {
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 3 * 60000, stampSession: '', stampMine: true,
      dirty: [{ path: 'tools/check.js', isBuild: false, isDoc: false, ageMs: 60000 }],
      mine: ['tools\\check.js']
    },
    verdict: 'self-claimed', via: 'mine-declared', exit: 0, blocked: false
  },
  {
    tag: '58名单里打了盘上不脏的名字 → 放行，但那一格单独说话（不许静默吞掉对不上的声明）',
    g: {
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 3 * 60000, stampSession: 'me-1', selfSession: 'me-1',
      dirty: [{ path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 60000 }],
      mine: ['CHANGELOG.md', 'tools/打错的那个.js']
    },
    verdict: 'self-claimed', via: 'mine-declared', exit: 0,
    noteHas: '盘上并不脏', noteBan: ['没有生效']
  },
  {
    // 53 只有**一份**脏文件：covered 天生为空，于是「covered 与 before 同时非空」这一形状
    // 没有任何一格量到过（批次 301 反向验证 K2 撞出来的窟窿）。批次 306 起政策反过来：
    // 「早于认领」不再关出口，而是**要在有晚于认领的邻居时仍被点名到文件**——
    // 只有这一格能证明那一句打印的是份数与名单，而不是随手写的一串。
    tag: '59两份都声明、一份晚于条子一份早于条子 → 放行，且把早的那一份点名到文件与份数（单件形状量不到）',
    g: {
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 3 * 60000, stampSession: 'me-1', selfSession: 'me-1',
      dirty: [
        { path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 60000 },
        { path: 'HANDOVER.md', isBuild: false, isDoc: true, ageMs: 10 * 60000 }
      ],
      mine: ['CHANGELOG.md', 'HANDOVER.md']
    },
    verdict: 'self-claimed', via: 'mine-declared-preclaim', exit: 0, blocked: false,
    noteHas: '其中 1 份 mtime 早于认领（HANDOVER.md）', noteBan: ['其中 2 份', '没有生效']
  },
  // ---- 批次 306 / 队列 #111：`claimedAt=` 那枚「首次认领」基准 ----
  //      起因是 AGENTS §1.05 承诺的「mtime 晚于认领」现场**永远读不出**：条子每完成一步都重 touch，
  //      行首那一枚因此是「最后一笔」而不是「第一次认领」。于是「先改台账、收尾才认领」这一族
  //      正常工序（批次 304 现场那张条子就是 `idle, shell only` + 18 份脏）恒被读成别人在写。
  //      修法只放开**标签**：认领时刻由条子里自报的 `claimedAt=` 回答，新鲜度照旧只读行首那次 touch
  //      （否则把 `claimedAt=` 往前写就把自报条变成永久门卡），且四种拿不到基准的脸
  //      （没写／读不出／在未来／比 touch 还新）一律退回行首并各自单独说话 —— 拿盘上读数盖自报值。
  {
    tag: '60条子写了 claimedAt=（比行首旧）→ 那份"晚于 touch、早于旧基准"的脏现在算本轮，句子说得出基准是哪一枚',
    raw: '2026-11-22T16:38:00.000Z  session=me-9  mode=write  note=本轮  claimedAt=2026-11-22T16:32:00.000Z',
    nowMs: Date.parse('2026-11-22T16:40:00.000Z'),
    base: {
      windowMs: 720000, selfSession: 'me-9', freshCleanBuild: 0,
      dirty: [{ path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 5 * 60000 }],
      mine: ['CHANGELOG.md']
    },
    expectStamp: 'fresh',
    verdict: 'self-claimed', via: 'mine-declared', exit: 0, blocked: false,
    noteHas: '基准取条子里 claimedAt=（首次认领）', noteBan: ['早于认领'], fixHas: 'git add'
  },
  {
    tag: '61claimedAt= 比行首那次 touch 还新 → 基准退回行首并说出"不让它把认领前就脏着洗白"，不许冒认首次认领',
    raw: '2026-11-22T16:35:00.000Z  session=me-9  mode=write  note=本轮  claimedAt=2026-11-22T16:38:00.000Z',
    nowMs: Date.parse('2026-11-22T16:40:00.000Z'),
    base: {
      windowMs: 720000, selfSession: 'me-9', freshCleanBuild: 0,
      dirty: [{ path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 3 * 60000 }],
      mine: ['CHANGELOG.md']
    },
    expectStamp: 'fresh',
    verdict: 'self-claimed', via: 'mine-declared', exit: 0, blocked: false,
    noteHas: '比行首那次 touch **还新**', noteBan: ['条子里 claimedAt=（首次认领）']
  },
  {
    tag: '62claimedAt= 写了但对不上日期 → 单独一格把原值印回来（空值走同一支），基准退回行首，不许塌进"没写"',
    raw: '2026-11-22T16:38:00.000Z  session=me-9  mode=write  note=本轮  claimedAt=昨天下午',
    nowMs: Date.parse('2026-11-22T16:40:00.000Z'),
    base: {
      windowMs: 720000, selfSession: 'me-9', freshCleanBuild: 0,
      dirty: [{ path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 60000 }],
      mine: ['CHANGELOG.md']
    },
    expectStamp: 'fresh',
    verdict: 'self-claimed', via: 'mine-declared', exit: 0, blocked: false,
    noteHas: '写的是「昨天下午」', noteBan: ['条子里 claimedAt=（首次认领）']
  },
  {
    tag: '63claimedAt= 在未来 → 那一格单独说话、基准退回行首（时钟跳了／手抄错不许把门开到未来）',
    raw: '2026-11-22T16:38:00.000Z  session=me-9  mode=write  note=本轮  claimedAt=2026-11-22T17:30:00.000Z',
    nowMs: Date.parse('2026-11-22T16:40:00.000Z'),
    base: {
      windowMs: 720000, selfSession: 'me-9', freshCleanBuild: 0,
      dirty: [{ path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 60000 }],
      mine: ['CHANGELOG.md']
    },
    expectStamp: 'fresh',
    verdict: 'self-claimed', via: 'mine-declared', exit: 0, blocked: false,
    noteHas: '在未来', noteBan: ['条子里 claimedAt=（首次认领）']
  },
  {
    tag: '64基准换成 claimedAt= 之后"早于认领"那一格照旧说话，而且份数按新基准算（旧基准会多数一份）',
    raw: '2026-11-22T16:38:00.000Z  session=me-9  mode=write  note=本轮  claimedAt=2026-11-22T16:32:00.000Z',
    nowMs: Date.parse('2026-11-22T16:40:00.000Z'),
    base: {
      windowMs: 720000, selfSession: 'me-9', freshCleanBuild: 0,
      dirty: [
        { path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 5 * 60000 },
        { path: 'HANDOVER.md', isBuild: false, isDoc: true, ageMs: 10 * 60000 }
      ],
      mine: ['CHANGELOG.md', 'HANDOVER.md']
    },
    expectStamp: 'fresh',
    verdict: 'self-claimed', via: 'mine-declared-preclaim', exit: 0, blocked: false,
    noteHas: '其中 1 份 mtime 早于认领（HANDOVER.md）', noteBan: ['其中 2 份']
  },
  {
    // 这一格钉的是**新鲜度那半截**：claimedAt= 只有 2 分钟、行首 touch 已 30 分钟。
    // 若尺改成都拿自报值，条子会被读成"新鲜"→ 出口打开，而盘上没有任何东西证明这一家还在。
    tag: '65claimedAt= 很新但行首那次 touch 已过期 → 陈旧照旧按行首算，自认领不生效（不许把条子读成永久门卡）',
    raw: '2026-11-22T16:10:00.000Z  session=me-9  mode=write  note=本轮  claimedAt=2026-11-22T16:38:00.000Z',
    nowMs: Date.parse('2026-11-22T16:40:00.000Z'),
    base: {
      windowMs: 720000, selfSession: 'me-9', freshCleanBuild: 0,
      dirty: [{ path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 5 * 60000 }],
      mine: ['CHANGELOG.md']
    },
    expectStamp: 'stale',
    verdict: 'writing', via: 'dirty-fresh', exit: 1,
    noteHas: '条子距今 30 分钟', noteBan: ['走 self-claimed', '基准取'], ban: ['self-claimed']
  },
  {
    // 批次 306 现场自撞的那一格：条子按**本地写法**（`年-月-日 时:分:秒+08:00`，与行首那次 touch 同形状）
    // 登记时，`claimedAt=([^\s]*)` 在空格处截断 → 基准永远退回行首，这一族修的东西一个字没生效。
    // 这一格与 60 格只差时间戳写法（T → 空格），期望逐字相同；旧抽取写法下它会红。
    tag: '66claimedAt= 用行首那种"日期 空格 时间"本地写法 → 与 60 格同判（同形状不许一种认一种不认）',
    raw: '2026-11-22 16:38:00+00:00  session=me-9  mode=write  note=本轮  claimedAt=2026-11-22 16:32:00+00:00',
    nowMs: Date.parse('2026-11-22T16:40:00.000Z'),
    base: {
      windowMs: 720000, selfSession: 'me-9', freshCleanBuild: 0,
      dirty: [{ path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 5 * 60000 }],
      mine: ['CHANGELOG.md']
    },
    expectStamp: 'fresh',
    verdict: 'self-claimed', via: 'mine-declared', exit: 0, blocked: false,
    noteHas: '基准取条子里 claimedAt=（首次认领）', noteBan: ['早于认领', '对不上日期']
  },
  {
    // 放宽只放宽那一族形状：`日期 空格 时:分`（缺秒）仍算读不出 —— 否则"认不出"被空格洗成"认得出"（§2 #12）。
    tag: '67空格写法缺了秒 → 照旧走"对不上日期"那一格并退回行首，不许被放宽读成合法基准',
    raw: '2026-11-22 16:38:00+00:00  session=me-9  mode=write  note=本轮  claimedAt=2026-11-22 16:32',
    nowMs: Date.parse('2026-11-22T16:40:00.000Z'),
    base: {
      windowMs: 720000, selfSession: 'me-9', freshCleanBuild: 0,
      dirty: [{ path: 'CHANGELOG.md', isBuild: false, isDoc: true, ageMs: 5 * 60000 }],
      mine: ['CHANGELOG.md']
    },
    expectStamp: 'fresh',
    verdict: 'self-claimed', via: 'mine-declared-preclaim', exit: 0, blocked: false,
    noteHas: '对不上日期', noteBan: ['基准取条子里 claimedAt=']
  },
  // ---- 批次 319 / 队列 #121：条目归属那一维（正交于"谁在写文件"）----
  //      板在 gitignore 区，起手闸腿 2 对它失明（AGENTS §7.11），所以归属必须有自己的一格读数。
  //      下面每一格只顶一个形状：`#12` 与 `#121` 那一格要**把 ownerCensus 的精确键换成子串匹配**才红
  //      （摘 `(?!\d)` 红 0 条 —— 那枚前瞻恒真，见 ITEM_NUM_RE 上方注释与批次 319 的 422 行语料实测），
  //      「一行一号」那一格摘掉那条约束就红 —— 各道闸各配自己的反面证人（AGENTS §5）。
  {
    kind: 'task',
    tag: '68没带 --task → 那一维一个字都不说，且**不许**被读成「条目没主」',
    task: '', self: 'sessA', board: '- 队尾 **#121** owner=sessB',
    state: 'not-asked', exit: 0, blocked: false,
    noteHas: '没问这一维', noteBan: ['owner=sessB']
  },
  {
    kind: 'task',
    tag: '69--task= 去掉 # 之后不是纯数字 → 读不出（2），不是「没人领」（1）',
    task: '#abc', self: 'sessA', board: '- 队尾 **#121** owner=sessB',
    state: 'bad-task', exit: 2, blocked: true,
    noteHas: '问法坏了', noteBan: ['owner=sessB', '没人领'], fixHas: '不许据此停工'
  },
  {
    kind: 'task',
    tag: '70--task=#0 → 「没有 0 号条目」单独说话，不许走「板上没这条」那一格蒙过去',
    task: '#0', self: 'sessA', board: '- 队尾 **#121** owner=sessB',
    state: 'bad-task', exit: 2, blocked: true, noteHas: '没有 0 号条目'
  },
  {
    kind: 'task',
    tag: '71--task=#12345（五位）→ 大得不像条目号，算问法坏了而不是「没登记」',
    task: '#12345', self: 'sessA', board: '- 队尾 **#121** owner=sessB',
    state: 'bad-task', exit: 2, blocked: true, noteHas: '大得不像条目号'
  },
  {
    kind: 'task',
    tag: '72板读不到 → no-board 放行并说出读不到，**不许**塌进「板上没这条」',
    task: '#121', self: 'sessA', board: '', boardWhy: 'board.md 读不到（ENOENT）',
    state: 'no-board', exit: 0, blocked: false,
    noteHas: '任务板读不出', noteBan: ['一行都没有', '没主所以可以领'], fixHas: '不许当「没登记」'
  },
  {
    kind: 'task',
    tag: '73板读得到、这一枚号一行都没有 → 放行但要说「没登记」，不许读成「没主所以可以领」',
    task: '#121', self: 'sessA', board: '- 队尾 **#900** owner=sessB\n- 队首 **#12** owner=sessC',
    state: 'not-registered', exit: 0, blocked: false,
    noteHas: '一行都没有 #121', noteBan: ['owner=sessB', 'owner=sessC', '归我'], fixHas: '排进队尾并登记'
  },
  {
    kind: 'task',
    tag: '74数字边界：问 #12 而板上只有 #121 → 不是「有主」，是「没登记」（把精确键换成子串匹配这一格才红）',
    task: '#12', self: 'sessA', board: '- 队尾 **#121** owner=sessB',
    state: 'not-registered', exit: 0, blocked: false, rows: 0,
    noteHas: '一行都没有 #12', noteBan: ['owner=sessB']
  },
  {
    kind: 'task',
    tag: '75反方向：问 #121 而板上只有 #12 → 别把短号那一行的 owner 派给长号',
    task: '#121', self: 'sessA', board: '- 队尾 **#12** owner=sessB',
    state: 'not-registered', exit: 0, blocked: false, rows: 0, noteBan: ['owner=sessB']
  },
  {
    kind: 'task',
    tag: '76板上写着别家的会话号 → 拦线（1），处置要说「换一条领」而不是「停工」',
    task: '#121', self: 'sessA', board: '- 队尾 **#121**（批次 315 现场复发） owner=sessB\n- 下一条 **#122** owner=sessD',
    state: 'other', exit: 1, blocked: true, owner: 'sessB', rows: 1,
    noteHas: '不是本会话', noteBan: ['谁都能领'], fixHas: '换下一条无主的领'
  },
  {
    kind: 'task',
    tag: '77owner 就是本会话（大小写不同也算同一枚）→ 放行，这一枚归我',
    task: '#121', self: 'sessA', board: '- 队尾 **#121** owner=SESSA',
    state: 'mine', exit: 0, blocked: false, owner: 'SESSA',
    noteHas: '这一枚归我', noteBan: ['换下一条', '别领']
  },
  {
    kind: 'task',
    tag: '78owner=none（已交回）→ 放行，且话要说「谁都能领」而不是「归他」',
    task: '#121', self: 'sessA', board: '- 队尾 **#121** owner=none',
    state: 'released', exit: 0, blocked: false, owner: 'none',
    noteHas: '已交回，这一枚谁都能领', noteBan: ['别领', '归我'], fixHas: '改成自己的会话号'
  },
  {
    kind: 'task',
    tag: '79owner 被 markdown 加粗包住（板上的号都写成 **#121**）→ 星号要洗干净，否则 owner 读成 **sessB** 认不出别家',
    task: '#121', self: 'sessA', board: '- 队尾 **#121** owner=**sessB**',
    state: 'other', exit: 1, blocked: true, owner: 'sessB',
    noteHas: 'owner=sessB', noteBan: ['owner=**sessB**']
  },
  {
    kind: 'task',
    tag: '80owner= 写了没填值（模板里的 owner=<会话号> 就长成这样）→ 「写了没填」单独占一格，**不许**读成归我',
    task: '#121', self: 'sessA', board: '- 队尾 **#121** owner=<会话号>\n- 队首 **#70**',
    state: 'no-owner', exit: 0, blocked: false, unfilled: 1, rows: 1,
    noteHas: '写了 owner= 却没填值', noteBan: ['就是本会话', '这一枚归我'], fixHas: '补 `owner=<会话号>`'
  },
  {
    kind: 'task',
    tag: '81旧写法：板上有这一行、一个字没钉 owner → 「旧写法」那一格，既不能读成归我也不能读成没主',
    task: '#121', self: 'sessA', board: '- 队尾 **#121**（无 brief 就与别人同做一件队列条目 —— 批次 315 现场复发，本轮只登记）',
    state: 'no-owner', exit: 0, blocked: false, rows: 1, owners: [],
    noteHas: '没有一行钉得住 owner=', noteBan: ['这一枚归我', '谁都能领'], fixHas: '不是读的人'
  },
  {
    kind: 'task',
    tag: '82一行点了几枚号（#121 / #122 并写）→ 归属钉不住走 ambiguous，**不许**把那行 owner 派给某一张条目（摘掉「一行一号」这一格就红）',
    task: '#121', self: 'sessA', board: '- 排队登记 **#121 / #122** owner=sessB',
    state: 'ambiguous', exit: 0, blocked: false, ambiguous: 1, rows: 1, owners: [],
    noteHas: '一行点了几枚号', noteBan: ['归我', 'owner=sessB，不是本会话'], fixHas: '拆成「一行一号 + owner=」'
  },
  {
    kind: 'task',
    tag: '83两行钉了两个不同 owner → conflict 走最保守那一格，处置要写「不许挑一个信」（挑中自己就恒绿了）',
    task: '#121', self: 'sessA', board: '- 队尾 **#121** owner=sessB\n- 复账 **#121** owner=sessD',
    state: 'conflict', exit: 1, blocked: true, owners: 2, rows: 2,
    noteHas: '钉住了 2 个不同 owner', noteBan: ['归我'], fixHas: '不许挑一个信'
  },
  {
    kind: 'task',
    tag: '84多行提到同一枚号、owner 一致 → 仍然放行，但话里要把"扫到几行"说出来（读得出与只扫到一行不是一件事）',
    task: '#121', self: 'sessA', board: '- 队尾 **#121** owner=sessB\n- 复账 **#121** 收口 owner=sessB\n- 无关 **#70** owner=sessZ',
    state: 'other', exit: 1, blocked: true, owner: 'sessB', rows: 2,
    noteHas: '板上有 2 行提到 #121'
  },
  {
    kind: 'task',
    tag: '85没带 --session 而板上写着别家 → self-unknown 算读不出（2）：归谁答不出，不是归别家',
    task: '#121', self: '', board: '- 队尾 **#121** owner=sessB',
    state: 'self-unknown', exit: 2, blocked: true,
    noteHas: '而这一发没带 `--session=`', noteBan: ['不是本会话', '归我'], fixHas: '加 `--session=<本会话号>` 重问一发'
  },
  {
    kind: 'task',
    tag: '86两维合并：文件安静 + 条目归别家 → 拦线，但首行必须说「文件可以动，条目归别家」（压成两态就把"换一条领"读成"停工"）',
    task: '#121', self: 'sessA', board: '- 队尾 **#121** owner=sessB',
    state: 'other', exit: 1, blocked: true,
    merge: {
      g: { windowMs: 720000, stampState: 'absent', dirty: [], freshCleanBuild: 0 },
      exit: 1, blocked: true, blockedFiles: false, phrase: '文件可以动，条目归别家'
    }
  },
  {
    kind: 'task',
    tag: '87两维合并：文件有人在写 + 条目归我 → 首行照旧「本轮收窄」，条目那一格不许把文件维度的阻塞洗掉',
    task: '#121', self: 'sessA', board: '- 队尾 **#121** owner=sessA',
    state: 'mine', exit: 0, blocked: false,
    merge: {
      g: {
        windowMs: 720000, stampState: 'absent', freshCleanBuild: 0,
        dirty: [{ path: 'page.js', isBuild: true, isDoc: false, ageMs: 60000 }]
      },
      exit: 1, blocked: true, blockedFiles: true, phrase: '本轮收窄'
    }
  },
  {
    kind: 'task',
    tag: '88两维合并：文件安静 + 问法坏了 → 出口码走读不出那一头（2），blockedFiles 仍为 false',
    task: '#abc', self: 'sessA', board: '- 队尾 **#121** owner=sessB',
    state: 'bad-task', exit: 2, blocked: true,
    merge: {
      g: { windowMs: 720000, stampState: 'absent', dirty: [], freshCleanBuild: 0 },
      exit: 2, blocked: true, blockedFiles: false, phrase: '文件可以动，条目归属读不出'
    }
  },
  {
    kind: 'out',
    tag: '89默认出口：问了 --task 才在末尾追加条目那一行（没问时逐字节与第 40 格相同）',
    g: { windowMs: 720000, stampState: 'absent', stampCorr: 'absent', dirty: [], freshCleanBuild: 0 },
    task: '#121', taskSelf: 'sessA',
    taskBoard: '- 队尾 **#121** owner=sessB',
    wantLines: [
      'verdict=quiet  via=clean  （文件可以动，条目归别家）',
      '  腿 2 干净：树里没有未提交的跟踪改动，构建输入 mtime 都在窗口之外。 腿 1 没有 stamp 文件（同样的：不构成任何一边的证据）。',
      '  读数：stamp absent 盘证=absent（mtime 读不出） session=(无) mode=(无) / 脏 0 份 / 窗口内新且脏 0 份 / 干净但新鲜 0 份 / 最近提交 (读不出) / page.js (读不出)',
      '  窗口 12 分钟（--window=<秒> / --window-min=<分> 可换；条子里 window=<分> 只能放宽，封顶 180 分钟）；这一件只读，一个字节都没写。',
      '  条目 #121 归谁：板上 #121 的 owner=sessB，不是本会话（sessA）—— 这一件别领：同做一件就是批次 315 现场那次',
      '  条目处置：按板上的顺序换下一条无主的领；要交回由**它自己**把 owner= 改成 none，不许替别人改板（AGENTS §1.06）'
    ]
  },
  {
    kind: 'argv',
    tag: '90那一发 git status 的 argv 收成冻住的常数：quote-off 在位、`-c` 排在配置串之前、`status`／`--porcelain` 原位（摘掉它这一格当场红）',
    g: null
  },
  // ---- 批次 406 / 队列 #209 之一：条子文本 × 盘上 mtime 的**盘证对撞**（kind:'corr' 问纯函数）----
  // 立这一维之前全文一次都没问过 mtime（`grep -n "STAMP" | grep statSync` 命中 0 发），新鲜度 100% 来自手敲文本。
  // 七态各占一格（AGENTS §2 #12），每格都带一发反面证人（`anti`）：换成不该判出同一格的输入必须真判不出。
  {
    kind: 'corr',
    tag: '91盘证·agree：文本距今 10 分、mtime 距今 11 分（差在 2 分钟容差内）→ 自报有盘证',
    in: { stampState: 'fresh', stampAgeMs: 10 * 60000, stampMtimeMs: 11 * 60000 },
    expect: 'agree', noteBan: ['没有盘证'], anti: { stampMtimeMs: 651 * 60000 }
  },
  {
    kind: 'corr',
    tag: '92盘证·text-newer：#209 现场那一族原样（文本 14 分／mtime 651 分）→ 必须读出"文本比文件被写的那一刻还新"',
    in: { stampState: 'fresh', stampAgeMs: 14 * 60000, stampMtimeMs: 651 * 60000 },
    expect: 'text-newer', noteHas: '没有盘证', anti: { stampMtimeMs: 14 * 60000 }
  },
  {
    kind: 'corr',
    tag: '93盘证·容差内那一侧：文本 10 分／mtime 11.5 分（差 90 秒）→ 写盘与取钟的顺序抖动不算造假（容差取 0 就是一把恒红的尺）',
    in: { stampState: 'fresh', stampAgeMs: 10 * 60000, stampMtimeMs: 11.5 * 60000 },
    expect: 'agree', anti: { stampMtimeMs: 13 * 60000 }
  },
  {
    kind: 'corr',
    tag: '94盘证·容差外那一侧：文本 10 分／mtime 13 分（差 3 分钟）→ 与 93 只差 90 秒，符号与阈值同时钉住（反号会把现场那族读成"保守方向"，那一维永不响）',
    in: { stampState: 'fresh', stampAgeMs: 10 * 60000, stampMtimeMs: 13 * 60000 },
    expect: 'text-newer', anti: { stampMtimeMs: 11.5 * 60000 }
  },
  {
    kind: 'corr',
    tag: '95盘证·disk-newer：文本 10 分／mtime 只有 2 分（写完又碰过一次，行首没回写）→ 偏旧是保守方向，单独一格且不改放行',
    in: { stampState: 'fresh', stampAgeMs: 10 * 60000, stampMtimeMs: 2 * 60000 },
    expect: 'disk-newer', noteHas: '不改放行', noteBan: ['没有盘证'], anti: { stampMtimeMs: 651 * 60000 }
  },
  {
    kind: 'corr',
    tag: '96盘证·no-text：条子文本读不出格式而 mtime 量得到 → 「没有可比的那一枚」单独占一格，不许读成对撞通过也不许读成造假',
    in: { stampState: 'unparsed', stampMtimeMs: 5 * 60000 },
    expect: 'no-text', noteBan: ['没有盘证', '一致'], anti: { stampState: 'fresh', stampAgeMs: 10 * 60000 }
  },
  {
    kind: 'corr',
    tag: '97盘证·single-reading：只拿到文本一枚（合成那一路不走真 stat）→ 对撞不成单独占一格，不塌进 agree 也不冒充造假',
    in: { stampState: 'fresh', stampAgeMs: 10 * 60000 },
    expect: 'single-reading', noteHas: '对撞不成', noteBan: ['没有盘证'], anti: { stampMtimeMs: 10 * 60000 }
  },
  {
    kind: 'corr',
    tag: '98盘证·stat-unreadable：mtime 量不到且不是"文件不在"（EBUSY）→ 既不是对撞通过，也不是没有条子',
    in: { stampState: 'fresh', stampAgeMs: 10 * 60000, stampMtimeErr: 'EBUSY: resource busy or locked' },
    expect: 'stat-unreadable', noteHas: '量不到', noteBan: ['没有条子', '一致'], anti: { stampMtimeErr: 'absent' }
  },
  {
    kind: 'corr',
    tag: '99盘证·absent：盘上根本没有条子 → 与 stat-unreadable 分家（"没人认领"与"认领了但量不到"是两件事；反证顺带钉住 `err=absent` 判在 state 之前）',
    in: { stampState: 'absent', stampMtimeErr: 'absent' },
    expect: 'absent', noteBan: ['量不到', '一致'],
    anti: { stampMtimeErr: '', stampState: 'fresh', stampAgeMs: 10 * 60000, stampMtimeMs: 10 * 60000 }
  },
  // ---- 之二：对撞结果必须真接到拦线上（走 parseStamp→applyStamp→classify 那一条真路，不是合成 g）----
  {
    tag: '100真条子文本新鲜、盘上 mtime 老得多 + 归本会话 → 撤回放行：writing / stamp-uncorroborated / 1（#209 现场那一族的落点）',
    raw: '2026-12-16T09:50:00Z  session=me-9  mode=write',
    nowMs: CORR_NOW,
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9', stampMtimeMs: 651 * 60000 },
    verdict: 'writing', via: 'stamp-uncorroborated', exit: 1, blocked: true,
    expectStamp: 'fresh', expectSession: 'me-9', expectCorr: 'text-newer',
    noteHas: '没有盘证', fixHas: '现场钟'
  },
  {
    tag: '101同一发但 mtime 与文本对得上（agree）→ 照旧 quiet 放行：这一格是新维度的正证，不是"加了就恒红"',
    raw: '2026-12-16T09:50:00Z  session=me-9  mode=write',
    nowMs: CORR_NOW,
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9', stampMtimeMs: 10 * 60000 },
    verdict: 'quiet', via: 'clean', exit: 0, blocked: false,
    expectStamp: 'fresh', expectCorr: 'agree', noteBan: ['没有盘证']
  },
  {
    tag: '102mtime 比文本还新（disk-newer，写完又碰过一次）→ 偏旧是保守方向，不许误伤成"没盘证"而把这一轮锁死',
    raw: '2026-12-16T09:50:00Z  session=me-9  mode=write',
    nowMs: CORR_NOW,
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9', stampMtimeMs: 2 * 60000 },
    verdict: 'quiet', via: 'clean', exit: 0, blocked: false, expectCorr: 'disk-newer', noteBan: ['没有盘证']
  },
  {
    tag: '103别家的新鲜条子 + 文本比盘新 → 走上原来那格 stamp-fresh，新维度不许把别人那一族的话抢过来（两族不叠）',
    raw: '2026-12-16T09:50:00Z  session=other-9  mode=write',
    nowMs: CORR_NOW,
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9', stampMtimeMs: 651 * 60000 },
    verdict: 'writing', via: 'stamp-fresh', exit: 1, blocked: true,
    expectCorr: 'text-newer', noteBan: ['没有盘证', 'stamp-uncorroborated']
  },
  {
    tag: '104mtime 根本量不到 + 归本会话 → 读不出当没认领（拿不到盘上那枚独立读数，不许默认当成一致）',
    raw: '2026-12-16T09:50:00Z  session=me-9  mode=write',
    nowMs: CORR_NOW,
    base: { windowMs: 720000, dirty: [], freshCleanBuild: 0, selfSession: 'me-9', stampMtimeErr: 'EBUSY: resource busy or locked' },
    verdict: 'writing', via: 'stamp-uncorroborated', exit: 1, blocked: true,
    expectCorr: 'stat-unreadable', noteHas: '不许默认当成一致'
  },
  // ---- 之三：同一套参数复跑两发必须给出同样判定（kind:'rc'，CLI 的 --recheck 走的就是这一把尺）----
  {
    kind: 'rc',
    tag: '105复跑两发逐字段一致 → same=true 且出口码沿用第二发（"放行可复跑"那一格的形状）',
    a: rcV({ stampCorr: 'agree', stampAgeMs: 10 * 60000, stampMtimeMs: 10 * 60000 }),
    b: rcV({ stampCorr: 'agree', stampAgeMs: 10 * 60000, stampMtimeMs: 10 * 60000 }),
    same: true, exit: 0, noteHas: '逐字段一致', antiKey: 'stampCorr', antiVal: 'text-newer'
  },
  {
    kind: 'rc',
    tag: '106复跑第二发把条子年龄读成 651 分（#209 现场）→ 漂移必须点出**哪一格**变了，出口码走阻塞 1',
    a: rcV({ stampCorr: 'agree', stampAgeMs: 14 * 60000, stampMtimeMs: 14 * 60000 }),
    b: rcV({ stampCorr: 'agree', stampAgeMs: 651 * 60000, stampMtimeMs: 14 * 60000 }),
    same: false, exit: 1, driftHas: '条子文本年龄(分) 14→651', noteHas: '不可复跑'
  },
  {
    kind: 'rc',
    tag: '107只跑到一发（第二发缺席）→ 读不出那一格（2）：既不许报"一致"，也不许读成"没事"（§2 #12）',
    a: rcV({ stampCorr: 'agree', stampAgeMs: 10 * 60000, stampMtimeMs: 10 * 60000 }), b: null,
    same: false, exit: 2, noteHas: '复跑没跑到两发', noteBan: ['逐字段一致']
  },
  {
    kind: 'rc',
    tag: '108两发只差 1 分钟（复跑跨了分钟边界）→ 不算漂移：否则这把尺自己就是 #209 里那族假红',
    a: rcV({ stampAgeMs: 14 * 60000 + 59000 }), b: rcV({ stampAgeMs: 15 * 60000 }),
    same: true, exit: 0, antiKey: 'stampAgeMin', antiVal: 90
  },
  {
    kind: 'rc',
    tag: '109年龄一致但判定变了（复跑之间别人写了条子）→ 漂移逐格点名，不叠成一句"不稳定"',
    a: rcV({ verdict: 'quiet', via: 'clean', exit: 0, stampAgeMs: 10 * 60000, stampMtimeMs: 10 * 60000 }),
    b: rcV({ verdict: 'writing', via: 'stamp-fresh', exit: 1, stampAgeMs: 10 * 60000, stampMtimeMs: 10 * 60000 }),
    same: false, exit: 1, driftHas: '判定 quiet→writing', noteHas: '不同判定'
  },
  // ---- 批次 470 / 队列 #281：起手第三腿（远端那一发）----
  //      起因是批次 465 现场：REST 出口把远端重签成新的一发，本机头原地不动，而下一轮起手没有任何东西
  //      现读过远端（`check-concurrency` 当时只问条子与 mtime）。九格里最贵的不是 `behind`，是
  //      `unknown-direction` —— 量不出方向时把它猜成"落后"，就等于把这条腿接成一个会说谎的证人（§2 #12）。
  {
    kind: 'remote',
    tag: '110本机头与远端逐字同一发 → equal，且不派"处置"那句话（正常起手每轮就该看到这一行）',
    r: { branch: 'exp/1.3.4', urlLabel: 'github.com/TYT0807/Omitone.git', localSha: SHA_LOCAL, remoteSha: SHA_LOCAL, ahead: 0, behind: 0, ms: 900 },
    state: 'equal', why: '', noteHas: '逐字同一发', fixBan: ['fetch', 'reset --hard']
  },
  {
    kind: 'remote',
    tag: '111远端多两发、本机一发不多 → behind：说的是"起手踩了旧底"，处置只给只读对账',
    r: { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: SHA_REMOTE, ahead: 0, behind: 2, ms: 1200 },
    state: 'behind', noteHas: '远端有 2 发本机没有', noteHas2: '踩的是旧底',
    fixHas: 'fetch', fixHas2: 'reset --hard', noteBan: ['还没推']
  },
  {
    kind: 'remote',
    tag: '112本机多三发没推 → ahead：与 behind 反方向，不许共用一句话',
    r: { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: SHA_REMOTE, ahead: 3, behind: 0, ms: 800 },
    state: 'ahead', noteHas: '还没推上去', noteBan: ['踩的是旧底', '两边各有']
  },
  {
    kind: 'remote',
    tag: '113两边各有（1 对 1）→ diverged：压成"落后"就丢了对面那一半（批次 465 的 A／B 两账正是这个形状）',
    r: { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: SHA_REMOTE, ahead: 1, behind: 4, ms: 700 },
    state: 'diverged', noteHas: '两边各有', noteHas2: '远端多 4 发', noteBan: ['踩的是旧底', '还没推上去']
  },
  {
    kind: 'remote',
    tag: '114两枚 sha 不同但远端对象不在本地仓 → unknown-direction 单独占一格，方向不许猜（§2 #12）',
    r: { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: SHA_REMOTE, ms: 950 },
    state: 'unknown-direction', noteHas: '方向却量不出', noteBan: ['落后', '超前', '踩的是旧底', '还没推'],
    fixHas: '不替你 fetch'
  },
  {
    kind: 'remote',
    tag: '115远端 ls-remote 返回空 → branch-absent："这支还没推"，不许读成"落后 0 发"或"一致"',
    r: { branch: 'exp/9.9.9', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: '', ms: 600 },
    state: 'branch-absent', noteHas: '还没推过', noteBan: ['逐字同一发', '落后']
  },
  {
    kind: 'remote',
    tag: '116分离检出（rev-parse 读回 HEAD）→ detached：没有"远端那一支"可比，也不算读不出',
    r: { branch: 'HEAD', urlLabel: 'github.com/x/y.git', noBranch: true, localSha: SHA_LOCAL, ms: 400 },
    state: 'detached', noteHas: '不在分支上', noteBan: ['逐字同一发', '问不到']
  },
  {
    kind: 'remote',
    tag: '117通道超时 → unreadable 且 why=timeout：与"网络不通""要凭据"同态不同因，各占一格说话',
    r: { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, netWhy: 'timeout', ms: 6000 },
    state: 'unreadable', why: 'timeout', noteHas: '超时', noteBan: ['逐字同一发', '一致']
  },
  {
    kind: 'remote',
    tag: '118匿名读被挡（要凭据）→ unreadable 且 why=auth：不许被读成"这一支不存在"',
    r: { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, netWhy: 'auth', ms: 1500 },
    state: 'unreadable', why: 'auth', noteHas: '凭据', noteBan: ['还没推过']
  },
  {
    kind: 'remote',
    tag: '119仓里根本没有 origin → unreadable 且 why=no-url：基准都读不出时最保守，且不碰网',
    r: { urlWhy: 'config 里没有 remote.origin.url', ms: 30 },
    state: 'unreadable', why: 'no-url', noteHas: 'URL 读不出'
  },
  {
    kind: 'remote',
    tag: '120分支名读不出 → unreadable 且 why=no-branch：git 那一路起不来时不许读成"远端没这一支"（批次 479 补的四枚成因之一）',
    r: { branchWhy: 'rev-parse --abbrev-ref HEAD 退出码 128', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: SHA_REMOTE, ms: 200 },
    state: 'unreadable', why: 'no-branch', noteHas: '当前分支读不出',
    noteBan: ['还没推过', '逐字同一发', '远端那一发问不到'], fixHas: 'rev-parse --abbrev-ref HEAD'
  },
  {
    kind: 'remote',
    tag: '121本机头读不出 → unreadable 且 why=local-head：没有本机那一枚就没得比，与"分支读不出"各占一句',
    r: { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localWhy: '仓里一个提交都没有', remoteSha: SHA_REMOTE, ms: 250 },
    state: 'unreadable', why: 'local-head', noteHas: '本机头读不出',
    noteBan: ['当前分支读不出', 'URL 读不出', '逐字同一发'], fixHas: 'git rev-parse HEAD'
  },
  {
    kind: 'remote',
    tag: '122git 本身起不来 → unreadable 且 why=spawn：与 timeout／net 同态不同因，三句各说各的处置',
    r: { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, netWhy: 'spawn', ms: 5000 },
    state: 'unreadable', why: 'spawn', noteHas: 'git 本身起不来',
    noteBan: ['超时', '网络那一层不通', '要凭据', '逐字同一发']
  },
  {
    kind: 'remote',
    tag: '123网络那一层不通 → unreadable 且 why=net：既不是超时也不是要凭据（压成"网络不行"就丢了处置）',
    r: { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, netWhy: 'net', ms: 2500 },
    state: 'unreadable', why: 'net', noteHas: '网络那一层不通',
    noteBan: ['git 本身起不来', '超时', '要凭据', '逐字同一发']
  },
  {
    kind: 'remote',
    whyEvery: true,
    tag: '124成因普查：`REMOTE_WHYS` 每一枚都在对照表里有自己的夹具、名单外没有野生成因（名单加一枚不落格当场红 —— 队列 #290 的根形）'
  },
  {
    kind: 'remote',
    tag: '125带 --no-remote → skipped："没读"这一格永远不许被读成"一致"（离线轮的唯一形状）',
    r: { skipped: true },
    state: 'skipped', noteHas: '"没读"', noteBan: ['逐字同一发', '落后'], print: true
  },
  {
    kind: 'remote',
    tag: '126九态全遍历：任何一态都不改出口码、gates 恒假、句子非空（这一腿只打印 —— 网络抖一下不许把全场锁死）',
    every: true
  },
  {
    kind: 'remote',
    tag: '127第三腿在场时老那四行逐字节不动，只在后面追加；缺席时一个字节都不多（第 40／50／89 格的老口径）',
    r: { branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: SHA_REMOTE, ahead: 0, behind: 2, ms: 900 },
    state: 'behind', print: true
  },
  {
    kind: 'remote',
    tag: '128带凭据的 origin URL：剥净进 argv／label，令牌值进不了打印（AGENTS §7.3「输出可能带令牌」在这一腿同规）',
    r: { branch: 'exp/1.3.4', urlLabel: '', localSha: SHA_LOCAL, remoteSha: SHA_REMOTE, ahead: 0, behind: 2, ms: 900 },
    state: 'behind', creds: true
  },
  // ---- 批次 495 / 队列 #306：第三腿的第二问（门面对账）----
  //      离线那把尺永远看不见「真远端前进了而本机没 fetch」，而这一腿本来就已经花过一次 `ls-remote`，
  //      回包里 `refs/heads/main` 是白拿的。最贵的不是 `behind`，是**句子抄第二本**：交回那把尺的五态必须逐字
  //      从 `tools/audit-facade-ref.js` 的 readout 读回来（第 137 格那枚复用证人就是干这个的）。
  {
    kind: 'facade',
    tag: '129本机 main 与线上 main 逐字同一发 → same，且不派处置；句子必须点名「现问回来的线上 main」（沿用它背 origin/main＝把新读数的口径抹掉）',
    r: { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: SHA_LOCAL, mainAhead: 0, mainBehind: 0, ms: 900 },
    state: 'same', noteHas: '= 现问回来的线上 main', noteBan: ['本机记的 origin/main', '分钟前'],
    fixBan: ['fetch', 'push', 'reset']
  },
  {
    kind: 'facade',
    tag: '130线上多两发、本机不多 → behind：说的是"门面基准早已发旧"，处置只给只读那一发',
    r: { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: SHA_REMOTE, mainAhead: 0, mainBehind: 2, ms: 1200 },
    state: 'behind', noteHas: '落后 现问回来的线上 main', noteHas2: '2 发',
    noteBan: ['本机记的 origin/main', '多 2 发'], fixHas: '不代劳同步', fixBan: ['git push', '--force']
  },
  {
    kind: 'facade',
    tag: '131本机有没推的门面 → ahead：与 behind 反方向，只出声（⛔ 换了口径顺手把"没推的 main"判死或自动 push）',
    r: { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: SHA_REMOTE, mainAhead: 3, mainBehind: 0, ms: 800 },
    state: 'ahead', noteHas: '多 3 发', noteBan: ['落后 现问回来的线上 main', '分叉'],
    fixBan: ['git push', 'push ', 'rev-parse']
  },
  {
    kind: 'facade',
    tag: '132两边各有（1 对 4）→ diverged：两个方向都得在句子里，压成"落后"就丢了对面那一半',
    r: { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: SHA_REMOTE, mainAhead: 1, mainBehind: 4, ms: 700 },
    state: 'diverged', noteHas: '分叉', noteHas2: '多 1 发／少 4 发',
    noteBan: ['本机记的 origin/main'], fixHas: '不代劳并线'
  },
  {
    kind: 'facade',
    tag: '133两枚不同但方向量不出 → unknown-direction：这一格只有句子没有红，换来源时最容易只改会红那三形（§2 #12）',
    r: { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: SHA_REMOTE, ms: 950 },
    state: 'unknown-direction', noteHas: '方向读不出', noteHas2: '现问回来的线上 main',
    noteBan: ['落后 2 发', '多 3 发', '本机记的 origin/main'], fixBan: ['reset --hard']
  },
  {
    kind: 'facade',
    tag: '134远端回包没有 refs/heads/main → no-live-main 单独一格：这与"落后 0 发""逐字同一发"是三件事，⛔ 借隔壁那把尺的句子',
    r: { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: '', ms: 700 },
    state: 'no-live-main', why: 'no-live-main', noteHas: 'refs/heads/main', noteHas2: '读不出来',
    // ⚠️ 这一格的句子**本来就带**「落后 0 发」「逐字同一发」两枚引号里的反例（那句在说"这是三件事"）——
    //    禁它们会把正确的句子判红。真正要禁的是"借了隔壁那把尺的读数形状"：那一族的句子一律以「门面基准取自本机」开头。
    noteBan: ['门面基准取自本机', '方向读不出'], fixHas: 'ls-remote --heads <URL>', fixBan: ['git fetch origin main']
  },
  {
    kind: 'facade',
    tag: '135线上那一发问不到 → unreadable 且带成因：这一格是"没读到"，不是"门面与线上一致"（AGENTS §2 #12）',
    r: { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, netWhy: 'timeout', ms: 6000 },
    state: 'unreadable', why: 'timeout', noteHas: '问不到', noteHas2: '超时',
    noteBan: ['门面基准取自本机', '逐字同一发'], fixHas: 'credential.helper=', fixBan: ['git push']
  },
  {
    kind: 'facade',
    tag: '135b当前分支读不出 → 门面对账照旧出声：这一维比的是两枚 main，与"站在哪一支"无关（§2 #26 装错格子＝分支一坏这维就沉默）',
    r: { urlLabel: 'github.com/x/y.git', branchWhy: 'rev-parse --abbrev-ref HEAD 退出码 128',
      liveMainSha: SHA_LOCAL, localMainSha: SHA_LOCAL, mainAhead: 0, mainBehind: 0, ms: 500 },
    state: 'same', noteHas: '= 现问回来的线上 main', noteBan: ['问不到', '远端回包里没有'],
    fixBan: ['rev-parse --abbrev-ref HEAD']
  },
  {
    kind: 'facade',
    tag: '136带 --no-remote → skipped：「门面落后线上几发」这一格是**没读**，永远不许被读成"没落后"（离线轮的唯一形状）',
    r: { skipped: true },
    state: 'skipped', noteHas: '没问远端', noteHas2: '不是"没落后"',
    noteBan: ['门面基准取自本机', '问不到'], fixBan: ['git fetch'], print: true
  },
  {
    kind: 'facade',
    tag: '137八态全遍历 + 复用证人：任何一态都不改出口码、gates 恒假、句子非空，且交回那把尺的五态**逐字等于它的 readout**（抄第二本句子当场红）',
    every: true
  },
  {
    kind: 'facade',
    tag: '138状态普查：FACADE_STATES 每一枚都有格子盯着、名单外没有野判出的态（名单加一枚不落格当场红 —— 与第三腿的成因普查同形）',
    stateEvery: true
  },
  {
    kind: 'facade',
    tag: '139打印形状：门面对账只在老那几行**之后**追加（两问同场时紧跟远端那一发之后），facade 缺席时一个字节都不多',
    r: { urlLabel: 'github.com/x/y.git', localMainSha: SHA_LOCAL, liveMainSha: SHA_REMOTE, mainAhead: 0, mainBehind: 2, ms: 900 },
    state: 'behind', print: true
  },
  {
    kind: 'facade',
    wire: 'all-heads',
    tag: '140接线（读盘）：`ls-remote` 只带 URL 不带分支模式，回包按**完整 ref 名**精确取两枚 —— 队列 #306 的盘证就是这一条，板上那句前提当场被证伪'
  },
  {
    kind: 'facade',
    wire: 'mounted',
    tag: '141接线（挂载）：probe() 的有效行里既有 `facadeVerdict(gr)` 也有 `--no-remote` 那一途的 skipped —— 函数写完没接上，读数就永远停在 undefined'
  },
  {
    kind: 'facade',
    wire: 'ruler',
    tag: '142接线（判定归属）：本件必须 require 得回 `tools/audit-facade-ref.js` 并只调它的 judge —— 判定口径分家＝两页纸各说一套门面'
  }
];

/**
 * 对照表的一格 → 判定层那个读数。**主循环与通用卫生循环共用这一发**：
 * 真文本格（`raw`）在这里过 parseStamp → applyStamp，与 probe() 走同一把映射，
 * 读盘那一层的两条期望（stampState / session）也在这里点名；合成格（`g`）原样交回。
 * 卫生那一趟若自己去 `classify(c.g)`，真文本格拿到的是 `undefined` —— 于是「调用方
 * 连读数都没给」那一格被当成对照表里的真形状，报出一批根本不存在的红（批次 170 实测：
 * 新增 5 个真文本格 → 5 句「verdict=unreadable 的某一格没交出下一步怎么问」）。
 */
function cellG(c, i, bad) {
  var sink = Array.isArray(bad) ? bad : [];
  if (c.g !== undefined) return c.g;
  if (typeof c.raw !== 'string') return c.g;
  var p = parseStamp(c.raw);
  // 顺序与 probe() 逐字相同：窗口先由条子定，applyStamp 才拿它对「新鲜」判定 ——
  // 反过来写，条子里那句 window= 就只能改打印的数字、改不了 verdict（正是这一族要拦的"接口通了但没接到判据上"）。
  var g = applyWindow(Object.assign({ windowMs: 720000 }, c.base || {}), p, null);
  applyStamp(g, p, c.nowMs || Date.now());
  var tag = '第 ' + (typeof i === 'number' && i >= 0 ? i + 1 : '?') + ' 格[' + c.tag + ']';
  if (c.expectStamp && g.stampState !== c.expectStamp) {
    sink.push(tag + ' 解析读出 stampState=' + g.stampState + '，期望 ' + c.expectStamp +
      '（条子首行=' + JSON.stringify(String(g.stampLine).slice(0, 48)) + '）—— 读盘这一层坏了，判定层再怎么对也不叫覆盖');
  }
  if (c.expectSession && g.stampSession !== c.expectSession) {
    sink.push(tag + ' session 归因成 ' + JSON.stringify(g.stampSession) + '，期望 ' + JSON.stringify(c.expectSession) +
      ' —— 归因读不出时腿 1 就是瞎的');
  }
  if (c.expectCorr && g.stampCorr !== c.expectCorr) {
    sink.push(tag + ' 盘证读成 ' + JSON.stringify(g.stampCorr) + '，期望 ' + JSON.stringify(c.expectCorr) +
      '（文本距今 ' + (typeof g.stampAgeMs === 'number' ? mins(g.stampAgeMs) : '(无)') + '／mtime 距今 ' +
      (typeof g.stampMtimeMs === 'number' ? mins(g.stampMtimeMs) : '(无)') + '）—— 对撞那一层坏了，腿 1 又是只认自己填的票');
  }
  // ---- 批次 297 / 队列 #100：条子里那句 window=<分> 必须真落到窗口上（不只落到打印里） ----
  if (typeof c.expectWindow === 'number' && g.windowMs !== c.expectWindow) {
    sink.push(tag + ' 条子写 window=' + JSON.stringify(String(p.windowRaw)) + '，窗口却是 ' +
      winMin(g.windowMs) + ' 分钟（期望 ' + winMin(c.expectWindow) + '）—— 接口读回来了却没接到判据上，' +
      '这正是 AGENTS §1.05 那句承诺曾经断掉的地方');
  }
  if (c.expectWindowSrc && g.windowSrc !== c.expectWindowSrc) {
    sink.push(tag + ' 窗口出处读成 ' + JSON.stringify(g.windowSrc) + '，期望 ' + JSON.stringify(c.expectWindowSrc) +
      '（§2 #12：applied / equal / below / capped / invalid / absent 六格不许压成"生效/没生效"两态）');
  }
  if (c.winNoteHas && String(g.windowNote || '').indexOf(c.winNoteHas) === -1) {
    sink.push(tag + ' 窗口那句话说不出「' + c.winNoteHas + '」（实际 ' + JSON.stringify(String(g.windowNote).slice(0, 70)) + '）');
  }
  if (c.winNoteBan) {
    var wj = c.winNoteBan.filter(function (s) { return String(g.windowNote || '').indexOf(s) >= 0; });
    if (wj.length) sink.push(tag + ' 窗口那句话说了不属于这一格的话：' + wj.join(' / '));
  }
  return g;
}

function checkPlan(c, g, tag, bad) {
  var p = releasePlan(g);
  var why = [];
  if (c.action && p.action !== c.action) why.push('期望 action=' + c.action + '，实际 ' + p.action);
  if (typeof c.exit === 'number' && p.exit !== c.exit) why.push('期望出口码 ' + c.exit + '，实际 ' + p.exit);
  if (c.via && p.via !== c.via) why.push('期望 via=' + c.via + '，实际 ' + p.via);
  if (typeof c.blocked === 'boolean' && p.blocked !== c.blocked) why.push('期望 blocked=' + c.blocked + '，实际 ' + p.blocked);
  if (p.exit !== 0 && p.blocked !== true) why.push('出口码非 0 却把 blocked 写成 ' + p.blocked +
    ' —— CLI 按 exit 拦、调用方按 blocked 拦，两边不同向其中一边永远不响');
  if (p.exit === 0 && p.action === 'keep') why.push('keep（一个字都没动盘）却退出 0 —— 调用方会把"没交回"读成"已收口"');
  if (c.noteHas && String(p.note || '').indexOf(c.noteHas) === -1) why.push('话里找不到「' + c.noteHas + '」');
  if (c.noteBan) {
    var hb = c.noteBan.filter(function (s) { return String(p.note || '').indexOf(s) >= 0; });
    if (hb.length) why.push('说了不该说的话：' + hb.join(' / ') + '（那是别的格的形状——"删了别人的条子"就藏在这种句子里）');
  }
  if (why.length) bad.push(tag + ' 交回格走岔：' + why.join('；'));
}

function checkOut(c, tag, bad) {
  // 把读数那块一起挂上，与 probe() 交给 CLI 的那一发同形 —— 少这一手，钉住的永远是
  // `raw = {}` 那个空形状（"stamp undefined"），窗口、条子年龄那些字**结构上量不到**。
  var gg = cellG(c, -1, []);
  var v = Object.assign(classify(gg), { raw: gg });
  // 问了条目那一维时，出口要多说的话必须从这里读回来 —— 与 probe() 走同一发 applyTask，
  // 否则这一格钉的是"没有 --task 的那一路"，改动 reportLines 里追加的那两行永远不会有人发现。
  if (c.taskBoard !== undefined) {
    applyTask(v, taskReadout({
      task: c.task, selfSession: c.taskSelf || '', boardText: c.taskBoard, boardWhy: c.taskBoardWhy || ''
    }));
  }
  var got = reportLines(v, c.opts || {});
  if (JSON.stringify(got) !== JSON.stringify(c.wantLines)) {
    bad.push(tag + ' 默认出口的句子变了：期望 ' + JSON.stringify(c.wantLines) + '，实际 ' + JSON.stringify(got) +
      ' —— 起手那一发对每一轮都是这几行字；若这是**有意**改口径，就来这一格同步钉句，别改判据迁就红项');
  }
}

/**
 * 第三腿那一型（批次 470 / 队列 #281）→ 只问 `remoteVerdict` 与打印形状，**不进 classify**。
 * 单独占一型的理由与 `kind:'win'`／`'task'` 同一句：这一族的失败形状是"读得出却没接到出口上"
 * 或"某一态被压进另一态"，拿 classify 量它量到的是文件那一维，第三腿整条坏了照样绿
 * （AGENTS §5「根本没走到那一层」）。
 */
function checkRemote(c, tag, bad) {
  var why = [];
  var has = function (hay, needle, label) {
    if (needle && String(hay).indexOf(needle) === -1) why.push(label + '里找不到「' + needle + '」（实际 ' + JSON.stringify(String(hay).slice(0, 90)) + '）');
  };
  var ban = function (hay, list, label) {
    var hit = (list || []).filter(function (s) { return String(hay).indexOf(s) >= 0; });
    if (hit.length) why.push(label + '里说了不属于这一格的话：' + hit.join(' / ') + '（那是别的态的形状，压格从这里开始）');
  };
  if (c.every) {
    REMOTE_STATES.forEach(function (s) {
      var f = REMOTE_FIXTURES[s];
      if (!f) { why.push('名单上有 ' + s + ' 却没有合成夹具 —— 这一态的"永不拦线"根本没有证人'); return; }
      var r = remoteVerdict(f);
      if (r.state !== s) why.push(s + ' 的夹具被判成 ' + r.state + ' —— 夹具与判据对不上，这一格测的是别的东西');
      if (r.exit !== 0) why.push(s + ' 那一态把出口码改成了 ' + r.exit + ' —— 第三腿只打印，网络抖一发就全场停工等于把它接成了拦线');
      if (r.gates !== false) why.push(s + ' 那一态的 gates 不是假 —— "只打印"这句话从此没有机器在说');
      if (!r.note) why.push(s + ' 那一态没交出句子 —— 空读数会被下一轮读成"这一格不存在"');
    });
    var extra = Object.keys(REMOTE_FIXTURES).filter(function (k) { return REMOTE_STATES.indexOf(k) === -1; });
    if (extra.length) why.push('夹具表里有名单外的态：' + extra.join(' / ') + ' —— 名单与夹具必须一起改，少一边就是假绿');
  }
  if (c.whyEvery) {
    // **成因那一维**（批次 479 / 队列 #290）：`every` 只遍历 `REMOTE_STATES`，证到的是"unreadable 这一态有句子"；
    // 而这一态靠 `why` 再分七枚（`tools/README.md` 专节写着的那句）。三枚夹具撑起七枚名单 ⇒ 另外四枚
    // 的处置句坏了也照样全绿（同一态不同成因混成一句，正是 §2 第 12 条要挡的形状）。
    // 读数只从**内存里那张表**取（⛔ 换成读本文件源码再切片 —— 那是批次 478 那一族自指锚的坏法）。
    if (!REMOTE_WHYS.length) {
      bad.push('`REMOTE_WHYS` 自己读不出（名单空了）—— 普查没有可比的东西，不许塌进"通过"（AGENTS §5 自指空尺）');
    } else {
      var seenW = {};
      CELLS.forEach(function (o) {
        if (o.kind !== 'remote') return;
        if (typeof o.why !== 'string' || !o.why) return;      // equal 那一格的 why 是空串，不算证人
        seenW[o.why] = 1;
        if (!o.r) {
          bad.push('第三腿格 ' + o.tag + ' 只写了期望成因 ' + JSON.stringify(o.why) + ' 却没有 `r` 那份输入 —— 普查会把"没人产出过的一句"记成已覆盖（AGENTS §5 自指空尺）');
        }
        if (REMOTE_WHYS.indexOf(o.why) === -1) {
          bad.push('第三腿格 ' + o.tag + ' 期望成因 ' + JSON.stringify(o.why) + ' 不在 REMOTE_WHYS 名单上 —— 名单与格子必须一起改，少一边就是假绿');
        }
      });
      var missW = REMOTE_WHYS.filter(function (k) { return !seenW[k]; });
      if (missW.length) {
        bad.push('名单上这些成因在对照表里一格都没有：' + missW.join(' / ') + '（共 ' + missW.length + '／' +
          REMOTE_WHYS.length + ' 枚）—— 每一枚的处置句坏了都不会有人知道；补夹具（⛔ 删名单里的项让普查变绿）');
      }
    }
  }
  if (c.r !== undefined) {
    var v = remoteVerdict(c.r);
    if (c.state && v.state !== c.state) why.push('期望 state=' + c.state + '，实际 ' + v.state + '（note=' + JSON.stringify(String(v.note).slice(0, 70)) + '）');
    if (REMOTE_STATES.indexOf(v.state) === -1) why.push('判出的 ' + JSON.stringify(v.state) + ' 不在 REMOTE_STATES 名单上 —— 加一态不落名单，文档与普查都会静默失明');
    if (v.exit !== 0 || v.gates !== false) why.push('state=' + v.state + ' 那一格想拦线（exit=' + v.exit + ' gates=' + v.gates + '）—— 第三腿只许打印');
    if (typeof c.why === 'string' && v.why !== c.why) why.push('期望 why=' + JSON.stringify(c.why) + '，实际 ' + JSON.stringify(v.why) + '（同一态的成因混成一格，取证就只剩一句话）');
    has(v.note, c.noteHas, 'note');
    has(v.note, c.noteHas2, 'note');
    ban(v.note, c.noteBan, 'note');
    has(v.fix, c.fixHas, '处置');
    has(v.fix, c.fixHas2, '处置');
    ban(v.fix, c.fixBan, '处置');
    if (c.print) {
      var gg = { windowMs: 720000, stampState: 'absent', stampCorr: 'absent', dirty: [], freshCleanBuild: 0 };
      var plainBase = reportLines(Object.assign(classify(gg), { raw: gg }), {});
      var withR = reportLines(Object.assign(classify(gg), { raw: gg, remote: v }), {});
      if (withR.slice(0, plainBase.length).join('\n') !== plainBase.join('\n')) {
        why.push('第三腿挤动了老那几行的字 —— 起手那几行是每一轮都看到的（第 40／50／89 格逐字节钉着），要改口径去那几格同步，别在这里插队');
      }
      var want = plainBase.length + (v.fix ? 2 : 1);
      if (withR.length !== want) why.push('第三腿在场时应当打印 ' + want + ' 行（老 ' + plainBase.length + ' 行 + 那一发' + (v.fix ? '＋处置' : '') + '），实际 ' + withR.length);
      if (withR[plainBase.length].indexOf('  远端那一发：' + v.state + ' ') !== 0) {
        why.push('第三腿那一行开头不是「  远端那一发：<state> 」（实际 ' + JSON.stringify(String(withR[plainBase.length]).slice(0, 40)) + '）—— 没有状态名就没有可对的口径');
      }
      var none = reportLines(Object.assign(classify(gg), { raw: gg, remote: null }), {});
      if (none.join('\n') !== plainBase.join('\n')) why.push('remote 缺席时却多打了字 —— 第 40／50／89 格钉的老口径被改动，require 不问远端的人也会看到新行');
    }
    if (c.creds) {
      var secret = 'ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5';
      var dirtyUrl = 'https://x-access-token:' + secret + '@github.com/TYT0807/Omitone.git';
      var st = stripUrlCreds(dirtyUrl);
      if (st.url.indexOf(secret) >= 0 || st.url.indexOf('x-access-token') >= 0) {
        why.push('带凭据的 URL 没剥干净（实读 ' + JSON.stringify(st.url.slice(0, 40)) + '）—— 凭据会进 argv，也会被进程列表读到');
      }
      var red = redactCreds('fatal: unable to access ' + dirtyUrl + ' with token ' + secret, [secret]);
      if (red.indexOf(secret) >= 0) why.push('redactCreds 没把已知令牌值替掉 —— §7.3 那句"输出可能带令牌"在这一腿没有执行者');
      var withLabel = remoteVerdict(Object.assign({}, c.r, { urlLabel: st.label }));
      var gg2 = { windowMs: 720000, stampState: 'absent', stampCorr: 'absent', dirty: [], freshCleanBuild: 0 };
      var printed = reportLines(Object.assign(classify(gg2), { raw: gg2, remote: withLabel }), {}).join('\n');
      if (printed.indexOf(secret) >= 0 || printed.indexOf('x-access-token') >= 0) {
        why.push('打印里出现了凭据（令牌值或 `x-access-token` 那一形）—— 起手那一发的输出会被抄进台账与日志');
      }
      if (printed.indexOf('github.com/TYT0807/Omitone.git') === -1) {
        why.push('剥完凭据后连"问的是哪台仓"都读不回来了（打印 ' + JSON.stringify(printed.slice(-160)) + '）—— 匿名读要能证人，也要能证人它问的是哪一支');
      }
    }
  }
  if (why.length) bad.push(tag + ' 第三腿那一格走岔：' + why.join('；'));
}

/**
 * 接线那一族只扫**顶格函数体**（口径同批次 492 的 `topFnAt`）：整文件扫会让判据自己那句 why 消息当证人 ——
 * 摘掉真接线照样绿，那是最坏的一种绿（AGENTS §5「判据自指＝永远绿的空尺」）。切片交空**单独报错**，⛔ 塌进"没找到就是没坏"。
 */
var gateCodeCache = null;
function gateCodeAll() {
  if (gateCodeCache === null) {
    var txt = '';
    try { txt = String(fs.readFileSync(__filename, 'utf8')); } catch (eRead) { txt = ''; }
    gateCodeCache = txt ? stripComments.strip(txt) : '';
  }
  return gateCodeCache;
}
function gateFnBody(name) {
  var code = gateCodeAll();
  var at = topFnAt(code, 'function ' + name + '(');
  if (at < 0) return '';
  var next = code.indexOf('\nfunction ', at + 1);
  var close = code.indexOf('\n}', at + 1);
  var end = (next >= 0 && close >= 0) ? Math.min(next, close) : (next >= 0 ? next : close);
  return end > at ? code.slice(at, end) : '';
}

/**
 * 门面对账那一型（批次 495 / 队列 #306）→ 只问 `facadeVerdict`、复用证人、打印形状与两处接线，**不进 classify**。
 * 单独占一型的理由与 `kind:'remote'` 同一句：这一族的失败形状是"接线改回带模式那一发"或"把五态的句子抄成第二本"，
 * 拿 classify 量它一律量不到（AGENTS §5「根本没走到那一层」）。
 */
function checkFacade(c, tag, bad) {
  var why = [];
  var has = function (hay, needle, label) {
    if (needle && String(hay).indexOf(needle) === -1) why.push(label + '里找不到「' + needle + '」（实际 ' + JSON.stringify(String(hay).slice(0, 90)) + '）');
  };
  var ban = function (hay, list, label) {
    var hit = (list || []).filter(function (s) { return String(hay).indexOf(s) >= 0; });
    if (hit.length) why.push(label + '里说了不属于这一格的话：' + hit.join(' / ') + '（那是别的态的形状，压格从这里开始）');
  };
  if (c.every) {
    FACADE_STATES.forEach(function (s) {
      var f = FACADE_FIXTURES[s];
      if (!f) { why.push('名单上有 ' + s + ' 却没有合成夹具 —— 这一态的"永不拦线"根本没有证人'); return; }
      var r = facadeVerdict(f);
      if (r.state !== s) why.push(s + ' 的夹具被判成 ' + r.state + ' —— 夹具与判据对不上，这一格测的是别的东西');
      if (r.exit !== 0) why.push(s + ' 那一态把出口码改成了 ' + r.exit + ' —— 门面对账只打印，网络抖一发不许把全场锁死');
      if (r.gates !== false) why.push(s + ' 那一态的 gates 不是假 —— "只打印"这句话从此没有机器在说');
      if (!r.note) why.push(s + ' 那一态没交出句子 —— 空读数会被下一轮读成"这一格不存在"');
      if (FACADE_LOCAL_STATES.indexOf(s) < 0 && facadeRuler) {
        // **复用证人**：那五态的句子必须逐字等于隔壁那把尺的 readout —— 抄第二本句子在这一格当场红
        var j = facadeRuler.judge({ localMain: f.localMainSha, remoteMain: f.liveMainSha,
          ahead: typeof f.mainAhead === 'number' ? f.mainAhead : null,
          behind: typeof f.mainBehind === 'number' ? f.mainBehind : null, source: 'live-remote' });
        if (j.state !== s) why.push(s + ' 那一格交回 judge 却量到 ' + j.state + ' —— 本件的期望与那把尺的判定分家了');
        if (r.note !== String(j.readout || '')) why.push(s + ' 的句子不是从 `audit-facade-ref.js` 读回来的（本件 ' +
          JSON.stringify(String(r.note).slice(0, 46)) + ' / 尺 ' + JSON.stringify(String(j.readout).slice(0, 46)) +
          '）—— 复用判定不等于抄判据，抄了就有了第二本会分家的账');
      }
    });
    var extraF = Object.keys(FACADE_FIXTURES).filter(function (k) { return FACADE_STATES.indexOf(k) === -1; });
    if (extraF.length) why.push('夹具表里有名单外的态：' + extraF.join(' / ') + ' —— 名单与夹具必须一起改，少一边就是假绿');
  }
  if (c.stateEvery) {
    // 与第三腿的成因普查同形：名单加一枚却不落格，遍历那一格照样全绿（它有夹具），**只有"每枚都得有自己的期望"这一格会红**
    if (!FACADE_STATES.length) bad.push('`FACADE_STATES` 自己读不出（名单空了）—— 普查没有可比的东西，不许塌进"通过"（AGENTS §5 自指空尺）');
    var seenF = {};
    CELLS.forEach(function (o) {
      if (o.kind !== 'facade' || !o.state) return;
      seenF[o.state] = 1;
      if (FACADE_STATES.indexOf(o.state) === -1) {
        bad.push('门面对账格 ' + o.tag + ' 期望态 ' + JSON.stringify(o.state) + ' 不在 FACADE_STATES 名单上 —— 名单与格子必须一起改，少一边就是假绿');
      }
      if (!o.r) bad.push('门面对账格 ' + o.tag + ' 只写了期望态却没有 `r` 那份输入 —— 普查会把"没人产出过的一态"记成已覆盖');
    });
    var missF = FACADE_STATES.filter(function (k) { return !seenF[k]; });
    if (missF.length) {
      bad.push('名单上这些态在对照表里一格都没有：' + missF.join(' / ') + '（共 ' + missF.length + '／' + FACADE_STATES.length +
        ' 枚）—— 那一态的处置句坏了都不会有人知道；补夹具（⛔ 删名单里的项让普查变绿）');
    }
  }
  if (c.r !== undefined) {
    var v = facadeVerdict(c.r);
    if (c.state && v.state !== c.state) why.push('期望 state=' + c.state + '，实际 ' + v.state + '（note=' + JSON.stringify(String(v.note).slice(0, 70)) + '）');
    if (FACADE_STATES.indexOf(v.state) === -1) why.push('判出的 ' + JSON.stringify(v.state) + ' 不在 FACADE_STATES 名单上 —— 加一态不落名单，文档与普查都会静默失明');
    if (v.exit !== 0 || v.gates !== false) why.push('state=' + v.state + ' 那一格想拦线（exit=' + v.exit + ' gates=' + v.gates + '）—— 门面对账只许打印');
    if (typeof c.why === 'string' && v.why !== c.why) why.push('期望 why=' + JSON.stringify(c.why) + '，实际 ' + JSON.stringify(v.why) + '（同一态不同成因压成一格）');
    has(v.note, c.noteHas, 'note');
    has(v.note, c.noteHas2, 'note');
    ban(v.note, c.noteBan, 'note');
    has(v.fix, c.fixHas, '处置');
    ban(v.fix, c.fixBan, '处置');
    if (c.print) {
      var gg = { windowMs: 720000, stampState: 'absent', stampCorr: 'absent', dirty: [], freshCleanBuild: 0 };
      var plainBase = reportLines(Object.assign(classify(gg), { raw: gg }), {});
      var withF = reportLines(Object.assign(classify(gg), { raw: gg, facade: v }), {});
      if (withF.slice(0, plainBase.length).join('\n') !== plainBase.join('\n')) {
        why.push('门面对账挤动了老那几行的字 —— 起手那几行是每一轮都看到的（第 40／50／89 格逐字节钉着）');
      }
      var wantF = plainBase.length + (v.fix ? 2 : 1);
      if (withF.length !== wantF) why.push('门面对账在场时应当打印 ' + wantF + ' 行（老 ' + plainBase.length + ' 行 + 那一发' + (v.fix ? '＋处置' : '') + '），实际 ' + withF.length);
      if (withF[plainBase.length].indexOf('  门面对账：' + v.state + ' ') !== 0) {
        why.push('门面对账那一行开头不是「  门面对账：<state> 」（实际 ' + JSON.stringify(String(withF[plainBase.length]).slice(0, 40)) + '）—— 没有状态名就没有可对的口径');
      }
      var noneF = reportLines(Object.assign(classify(gg), { raw: gg, facade: null }), {});
      if (noneF.join('\n') !== plainBase.join('\n')) why.push('facade 缺席时却多打了字 —— require 不问远端的人也会看到新行');
      // 两问同场时的**顺序**：门面对账排在所有「远端…」之后、条目那一维之前（排错了等于把新那一格挤进老口径里）
      var rv = remoteVerdict({ branch: 'exp/1.3.4', urlLabel: 'github.com/x/y.git', localSha: SHA_LOCAL, remoteSha: SHA_LOCAL, ahead: 0, behind: 0, ms: 10 });
      var both = reportLines(Object.assign(classify(gg), { raw: gg, remote: rv, facade: v }), {});
      var lastR = -1;
      both.forEach(function (l, ix) { if (l.indexOf('  远端') === 0) lastR = ix; });
      var iF = both.findIndex(function (l) { return l.indexOf('  门面对账：') === 0; });
      if (lastR < 0) why.push('两问同场却印不出「远端…」那一行 —— 顺序这一格没有对照物，等于没量（§5 自指空尺）');
      else if (iF !== lastR + 1) why.push('门面对账没有紧跟在远端那一发之后（远端最后一行=' + lastR + '，门面=' + iF + '）');
      if (both.length !== plainBase.length + 1 + (rv.fix ? 1 : 0) + 1 + (v.fix ? 1 : 0)) {
        why.push('两问同场时的行数不对：应当 老 ' + plainBase.length + ' 行 + 远端那一发' + (rv.fix ? '＋处置' : '') +
          ' + 门面对账' + (v.fix ? '＋处置' : '') + '＝' + (plainBase.length + 1 + (rv.fix ? 1 : 0) + 1 + (v.fix ? 1 : 0)) +
          ' 行，实际 ' + both.length + ' —— 有一问被吞了或重复打了');
      }
    }
  }
  if (c.wire) {
    if (c.wire === 'all-heads') {
      var grBody = gateFnBody('gatherRemote');
      if (!grBody) {
        why.push('剥完注释的源码里读不回 `gatherRemote()` 的函数体（切片交空）—— 接线这一格没比东西，不许塌进"通过"（AGENTS §2 #12）');
      } else {
        if (grBody.indexOf('LS_REMOTE_PREFIX.concat([clean.url])') === -1) {
          why.push('那一发 ls-remote 又带回模式了 —— 只回一支时 `refs/heads/main` 结构上就不在回包里，门面对账永远不会有新读数');
        }
        if (grBody.indexOf('clean.url, ' + 'branch') !== -1) {
          why.push('`gatherRemote()` 里又出现把当前分支名当模式传给 ls-remote 的那一形 —— 第二问得再花一发网络钱（队列 #306 立这一格的起因）');
        }
        if (grBody.indexOf("remoteHeadSha(heads, 'refs/heads/' + branch)") === -1) {
          why.push('分支头不再按**完整 ref 名**精确认 —— 全分支那一发按字典序排，取第一枚会把别支当成当前分支（批次 495 现场量到的正是这个）');
        }
        if (grBody.indexOf('remoteHeadSha(heads, LIVE_MAIN_REF)') === -1) {
          why.push('线上 main 不再按完整 ref 名精确认 —— 回包里 `refs/heads/exp/*` 排在 `refs/heads/main` 前面，取第一枚等于拿实验支当门面');
        }
        // 顺序也是判据的一部分：ls-remote 排在读分支之后，分离检出那一途就压根没问过远端（"没问"会被印成"远端没这一支"）
        var askAt = grBody.indexOf('LS_REMOTE_PREFIX.concat');
        var brAt = grBody.indexOf("--abbrev-ref");
        if (!(askAt >= 0 && brAt >= 0 && askAt < brAt)) {
          why.push('那一发 ls-remote 不再先于读分支（问远端=' + askAt + '，读分支=' + brAt + '）—— 分支一读不出，门面对账就被早退吞掉，而句子会写"远端回包里没有 main"');
        }
      }
      var rhBody = gateFnBody('remoteHeadSha');
      if (!rhBody) {
        why.push('读不回 `remoteHeadSha()` 的函数体 —— 精确取枚那一格没有证人（切片交空，不许读成"没坏"）');
      } else if (rhBody.indexOf('=== want') === -1) {
        why.push('取枚不再是**整枚 ref 名相等**（`=== want` 扫不到）—— 退回子串匹配时 `refs/heads/mainx` 之类会被认成门面');
      }
    }
    if (c.wire === 'mounted') {
      var pbBody = gateFnBody('probe');
      if (!pbBody) {
        why.push('读不回 `probe()` 的函数体 —— 挂载那一格没比东西，函数写完没接上照样绿（AGENTS §5 自指空尺）');
      } else {
        if (pbBody.indexOf('v.facade = facadeVerdict(gr)') === -1) why.push('probe() 的有效行里没把门面对账接到读数上 —— 这一腿根本没挂');
        if (pbBody.indexOf('v.facade = facadeVerdict({ skipped: true })') === -1) why.push('`--no-remote` 那一途不再打 skipped —— 沉默会被下一轮读成"问过且一样"（§2 #14）');
        if (pbBody.indexOf('opts.remote === true') === -1) why.push('门面对账不再由 remote 那一枚把关 —— require 这件的人（第 38 项、别家工具）会跟着碰网');
      }
    }
    if (c.wire === 'ruler') {
      // 判据自己那句不能当证人：needle 运行时拼（口径同批次 492 的 `'function gitRa' + 'w('`）
      var rulerNeedle = "require('./audit-facade-" + "ref.js')";
      if (gateCodeAll().indexOf(rulerNeedle) === -1) why.push('判定不再交回隔壁那把尺 —— 句子在本件里重写一遍，就有了第二本会分家的账');
      if (!facadeRuler) why.push('本件此刻 require 不回来那把尺（现场就红，别等下一轮）—— 交回它那五态会一律塌进 `unreadable`');
    }
  }
  if (why.length) bad.push(tag + ' 门面对账那一格走岔：' + why.join('；'));
}

/**
 * 条目归属那一维（批次 319 / 队列 #121）→ 只问 taskReadout，不进 classify。
 * 单独占一型的理由与 kind:'win' 同一句：这一族的失败形状是"归属读不出"或"读得出却没接到红绿上"，
 * 拿 classify 量它量到的是文件那一维，条目那一维坏了照样绿（AGENTS §5「根本没走到那一层」）。
 * `merge` 那一栏是这一型唯一能证明"两维没被压成一维"的地方 —— 只看 taskReadout 自己的 exit，
 * 永远量不到"文件安静 + 条目归别家"被合并成一句「本轮停工」那种塌法。
 */
function checkTask(c, tag, bad) {
  var t = taskReadout({
    task: c.task, selfSession: c.self || '',
    boardText: c.board == null ? '' : c.board, boardWhy: c.boardWhy || ''
  });
  var why = [];
  if (c.state && t.state !== c.state) why.push('期望 state=' + c.state + '，实际 ' + t.state);
  if (typeof c.exit === 'number' && t.exit !== c.exit) why.push('期望出口码 ' + c.exit + '，实际 ' + t.exit);
  if (typeof c.blocked === 'boolean' && t.blocked !== c.blocked) why.push('期望 blocked=' + c.blocked + '，实际 ' + t.blocked);
  // 期望自己也要自洽：这一条钉的是"我这个预期有没有把两格写成互相矛盾"，不是被测的尺
  if (typeof c.exit === 'number' && typeof c.blocked === 'boolean' && (c.exit !== 0) !== (c.blocked === true)) {
    why.push('这一格自己的期望就矛盾（出口码 ' + c.exit + ' 与 blocked=' + c.blocked + '）—— 两边不同向时其中一边永远不响');
  }
  if (t.exit !== 0 && t.blocked !== true) why.push('出口码 ' + t.exit + '（非 0）却把 blocked 写成 ' + t.blocked +
    ' —— CLI 按 exit 拦、require 进来的调用方按 blocked 拦，两边不同向就是其中一边永久失明');
  if (t.exit === 0 && t.blocked === true) why.push('放行（exit 0）却把 blocked 立成 true —— 同一格两种说法，调用方不知道听哪一边');
  if (t.exit !== 0 && !t.fix) why.push('state=' + t.state + ' 拦了线却没交出"下一步怎么问"那句话');
  if (typeof c.owner === 'string' && t.owner !== c.owner) why.push('期望 owner=' + JSON.stringify(c.owner) + '，实际 ' + JSON.stringify(t.owner));
  if (typeof c.owners === 'number' && (t.owners || []).length !== c.owners) why.push('期望读出 ' + c.owners + ' 个不同 owner，实际 ' + (JSON.stringify((t.owners || []).join(' / ') || '(无)')));
  if (typeof c.rows === 'number' && t.rows !== c.rows) why.push('期望板上 ' + c.rows + ' 行提到这一枚号，实际 ' + t.rows);
  if (typeof c.ambiguous === 'number' && t.ambiguous !== c.ambiguous) why.push('期望 ' + c.ambiguous + ' 行"一行点了几枚号"，实际 ' + t.ambiguous);
  if (typeof c.unfilled === 'number' && t.unfilled !== c.unfilled) why.push('期望 ' + c.unfilled + ' 行"写了 owner= 没填值"，实际 ' + t.unfilled);
  if (c.noteHas && String(t.note || '').indexOf(c.noteHas) === -1) {
    why.push('话里找不到「' + c.noteHas + '」（实际 ' + JSON.stringify(String(t.note).slice(0, 90)) + '）');
  }
  if (c.noteBan) {
    var hb = c.noteBan.filter(function (s) { return String(t.note || '').indexOf(s) >= 0; });
    if (hb.length) why.push('说了不属于这一格的话：' + hb.join(' / ') + '（"读不出"被塌进别的那一格就长这样）');
  }
  if (c.fixHas && String(t.fix || '').indexOf(c.fixHas) === -1) {
    why.push('处置里找不到「' + c.fixHas + '」（实际 ' + JSON.stringify(String(t.fix).slice(0, 90)) + '）');
  }
  if (c.merge) {
    var mv = classify(c.merge.g);
    var mFiles = !!mv.blocked;
    applyTask(mv, t);
    var mWhy = [];
    if (typeof c.merge.exit === 'number' && mv.exit !== c.merge.exit) mWhy.push('合并后出口码 ' + mv.exit + '，期望 ' + c.merge.exit);
    if (typeof c.merge.blocked === 'boolean' && mv.blocked !== c.merge.blocked) mWhy.push('合并后 blocked=' + mv.blocked + '，期望 ' + c.merge.blocked);
    if (typeof c.merge.blockedFiles === 'boolean' && mv.blockedFiles !== c.merge.blockedFiles) {
      mWhy.push('合并后 blockedFiles=' + mv.blockedFiles + '，期望 ' + c.merge.blockedFiles +
        ' —— 这一格是"两维不许压成一维"唯一的证人：把它去掉，「换一条领」与「停工」就读成同一件事了');
    }
    if (mv.blockedFiles !== mFiles) mWhy.push('applyTask 改了文件那一维（合并前 blocked=' + mFiles + '，合并后 blockedFiles=' + mv.blockedFiles + '）—— 条目维度只许动条目那一格');
    if (c.merge.phrase) {
      var first = reportLines(mv, {})[0] || '';
      if (first.indexOf(c.merge.phrase) === -1) mWhy.push('首行说不出「' + c.merge.phrase + '」（实际 ' + JSON.stringify(first) + '）');
    }
    if (mWhy.length) why.push('两维合并走岔：' + mWhy.join('；'));
  }
  if (why.length) bad.push(tag + ' 条目归属格走岔：' + why.join('；'));
}

/**
 * 命令行那两个口子（kind:'win' 格）→ 只问 cliWindow，不进判定层。
 * 单独占一型的原因：`--window-min=40` 这一族的失败形状是"字不生效"，不是"判错"——
 * 拿 classify 去量它，量到的是判定逻辑，接口本身坏了照样绿（AGENTS §5「根本没走到那一层」）。
 */
function checkWin(c, tag, bad) {
  var w = cliWindow(c.sec, c.min);
  var why = [];
  if (typeof c.expectMs === 'number' && w.windowMs !== c.expectMs) {
    why.push('窗口=' + winMin(w.windowMs) + ' 分钟，期望 ' + winMin(c.expectMs));
  }
  if (c.expectSrc && w.src !== c.expectSrc) {
    why.push('出处=' + JSON.stringify(w.src) + '，期望 ' + JSON.stringify(c.expectSrc));
  }
  if (c.noteHas && String(w.note || '').indexOf(c.noteHas) === -1) {
    why.push('那句话说不出「' + c.noteHas + '」（实际 ' + JSON.stringify(String(w.note).slice(0, 70)) + '）');
  }
  if (c.noteBan) {
    var hb = c.noteBan.filter(function (s) { return String(w.note || '').indexOf(s) >= 0; });
    if (hb.length) why.push('说了不该说的话：' + hb.join(' / '));
  }
  if (why.length) bad.push(tag + ' 窗口口子走岔：' + why.join('；'));
}

/**
 * 那一发 argv 的形状判据 —— 纯函数，selftest 与别的工具问的是同一把尺（口径只许有一份）。
 * 每一格单独说话：读不回／枚数不对／哪一枚错位，都印出来，不许压成一句「形状不对」。
 */
function argvShapeProblems(a) {
  var bad = [];
  if (!Array.isArray(a)) { bad.push('读回来不是数组（' + (a === undefined ? '常数缺席' : typeof a) + '）'); return bad; }
  if (a.length !== 4) bad.push('枚数 ' + a.length + '，期望 4');
  if (a[0] !== '-c') bad.push('第 0 枚是「' + a[0] + '」，期望 -c');
  if (a[1] !== 'core.quotePath=false') bad.push('第 1 枚是「' + a[1] + '」—— quote-off 不在位，CJK 名的跟踪文件会被打成八进制转义（队列 #199 那一族）');
  if (a[2] !== 'status') bad.push('第 2 枚是「' + a[2] + '」，期望 status');
  if (a[3] !== '--porcelain') bad.push('第 3 枚是「' + a[3] + '」，期望 --porcelain');
  return bad;
}

// kind:'argv' 那一格（队列 #201）：钉的是「摘掉 quote-off 会红」，不是「这个函数还在」。
// 三样缺一不可：真常数形状对／反面证人真能被同一把尺判红／常数冻住（#198 那一族）。
function checkArgv(c, tag, bad) {
  var p = argvShapeProblems(GIT_STATUS_ARGV);
  if (p.length) bad.push(tag + ' 那一发 argv 形状不对：' + p.join('；'));
  var witness = ['-c', 'core.quotePath=false', 'status', '--porcelain'];
  witness.splice(1, 1);                       // 摘掉 quote-off 的那一份
  if (!argvShapeProblems(witness).length) {
    bad.push(tag + ' 的反面证人失效：摘掉 quote-off 的那一份没被判红 —— 这一格只是复读常数，是永远绿的空尺（AGENTS §5）');
  }
  if (!Object.isFrozen(GIT_STATUS_ARGV)) {
    bad.push(tag + ' 那份常数没有 Object.freeze —— 任何一场夹具原地改它，后面每一拍读到的都不是盘上那份（#198 同族）');
  }
}

/**
 * 盘证那一型（`kind:'corr'`）→ 只问纯函数 `stampCorr`，不进 classify。
 * 单独占一型的理由与 `win`／`task` 同一句：这一族的失败形状是"对撞算歪"，不是"判错"——
 * 拿 classify 去量它，量到的是拦线那一步，对撞函数自己坏了照样绿（AGENTS §5「根本没走到那一层」）。
 * `anti` 那一栏是这一型的反面证人：换成不该判出同一格的输入，必须真判不出（§5「判据自指 = 永远绿的空尺」）。
 */
function checkCorr(c, tag, bad) {
  var g = Object.assign({}, c.in || {});
  var now = c.nowMs || CORR_NOW;
  var got = stampCorr(g, now);
  var why = [];
  if (STAMP_CORRS.indexOf(c.expect) === -1) {
    why.push('这一格的期望 ' + JSON.stringify(c.expect) + ' 不在 STAMP_CORRS 名单上 —— 名单少一格，读数就会印出没登记过的态');
  }
  if (got !== c.expect) why.push('盘证读成 ' + JSON.stringify(got) + '，期望 ' + JSON.stringify(c.expect));
  if (got !== g.stampCorr) why.push('返回值与就地写的 g.stampCorr 不一致（' + got + ' vs ' + g.stampCorr + '）');
  if (c.noteHas && String(g.stampCorrNote || '').indexOf(c.noteHas) === -1) {
    why.push('话里找不到「' + c.noteHas + '」（实际 ' + JSON.stringify(String(g.stampCorrNote).slice(0, 90)) + '）');
  }
  if (c.noteBan) {
    var hb = c.noteBan.filter(function (s) { return String(g.stampCorrNote || '').indexOf(s) >= 0; });
    if (hb.length) why.push('说了不属于这一格的话：' + hb.join(' / ') + '（"读不出"塌进"对撞通过"就长这样）');
  }
  if (c.anti) {
    var ag = Object.assign({}, c.in || {}, c.anti);
    if (stampCorr(ag, now) === c.expect) {
      why.push('反面证人失效：把输入换成 ' + JSON.stringify(c.anti) + ' 之后仍然读成 ' + c.expect +
        ' —— 这一格只复读期望值，是永远绿的空尺（AGENTS §5）');
    }
  }
  if (why.length) bad.push(tag + ' 盘证格走岔：' + why.join('；'));
}

/**
 * 复跑那一型（`kind:'rc'`）→ 只问 recheckShape / recheckCensus，不进 classify。
 * 每格自带一发反面证人（`a` 与它自己对撞必须"一致"）：少了这一手，「恒报漂移」与「真的复跑不稳」
 * 在盘上长得一模一样，这把尺就成了 #209 里那族新假红。
 */
function checkRc(c, tag, bad) {
  var a = recheckShape(c.a);
  var b = c.b === null ? null : recheckShape(c.b);
  var why = [];
  if (!a) why.push('第一发读数压不出形状（recheckShape 交了空）—— 这一格没量到任何东西');
  var r = recheckCensus(a, b);
  if (typeof c.same === 'boolean' && r.same !== c.same) {
    why.push('期望 same=' + c.same + '，实际 ' + r.same + '（漂移 ' + r.drift.join(' / ') + '）');
  }
  if (typeof c.exit === 'number' && r.exit !== c.exit) why.push('期望出口码 ' + c.exit + '，实际 ' + r.exit);
  if (c.driftHas && r.drift.join(' / ').indexOf(c.driftHas) === -1) {
    why.push('漂移清单里点不出「' + c.driftHas + '」（实际 ' + JSON.stringify(r.drift.join(' / ')) + '）—— 说不出哪一格变了，等于只说"不稳定"');
  }
  if (c.noteHas && String(r.note || '').indexOf(c.noteHas) === -1) why.push('话里找不到「' + c.noteHas + '」');
  if (c.noteBan) {
    var hb = c.noteBan.filter(function (s) { return String(r.note || '').indexOf(s) >= 0; });
    if (hb.length) why.push('说了不属于这一格的话：' + hb.join(' / '));
  }
  if (c.antiKey) {
    var bb = Object.assign({}, b || a || {});
    bb[c.antiKey] = c.antiVal;
    var ar = recheckCensus(a, bb);
    var want = c.antiSame === true;
    if (ar.same !== want) {
      why.push('反面证人失效：把第二发的「' + c.antiKey + '」换成 ' + String(c.antiVal) + ' 之后报 same=' + ar.same +
        '，期望 ' + want + ' —— 这一格测的是"这句话有没有接上判据"，不是"这个函数还在"');
    }
  }
  var self = recheckCensus(a, a);
  if (!self.same) {
    why.push('反面证人失效：同一发读数和它自己对撞报了漂移（' + self.drift.join(' / ') + '）—— 复跑这把尺恒红，与没有尺一样害人（AGENTS §5）');
  }
  if (why.length) bad.push(tag + ' 复跑格走岔：' + why.join('；'));
}

/** CLI 那一段的切片起点：只认**行首**那一句 `if (require.main === module)`，读不出回 -1。
 *  ⛔ 改回 `text.indexOf('if (require.main === module)')` —— 自检拿本文件当扫描面时，那种写法的第一处命中
 *  正是判据自己那一行（真 CLI 在它后面两百来行），切片起点早 ⇒ needle 由判据源码喂饱、摘掉真接线也不会红
 *  （队列 #289／批次 470 修 k 格时现场撞出，批次 478 摘刀 K1 实测：修前摘掉 CLI 那一发仍 123／123 全绿）。
 *  口径同 AGENTS §2 #18：形状只住一处，⛔ 手抄第二份正则。*/
function cliAnchorAt(text) {
  var m = /^if \(require\.main === module\)/m.exec(String(text == null ? '' : text));
  return m ? m.index : -1;
}

/** 顶格函数名的行首锚（批次 492 / 队列 #303）：与 `cliAnchorAt` 同一条规矩 —— **只认顶格那一行**，
 *  所以判据自己那段（写在 `selftest()` 里、带缩进）不会命中，⛔ 退回 `indexOf` 那种"整文件第一处"。
 *  口径同 AGENTS §2 #18：形状只住这一处，⛔ 在调用点手抄第二份正则。 */
function topFnAt(text, head) {
  var esc = String(head == null ? '' : head).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  var m = new RegExp('^' + esc, 'm').exec(String(text == null ? '' : text));
  return m ? m.index : -1;
}

/** 从 `gitRaw()` 那一形里取**产出侧**的成因字面量：只认 `err:` 之后、到那个 `}` 之前那一段里的短字面量。
 *  ⛔ 整函数泛扫 —— 那正是队列 #302 的 K5 抓到的形状（`encoding: 'utf8'`、`spawnSync('git'` 都会混进来，
 *  把"名单漏一枚"洗成"多扫到两枚"）；也⛔ 按行距取窗口（同一族的另一头）。 */
function producedWhys(body) {
  var out = {};
  (String(body || '').match(/\berr:\s*[^}]{0,240}/g) || []).forEach(function (sp) {
    (sp.match(/'([A-Za-z][A-Za-z-]{1,12})'/g) || []).forEach(function (q) { out[q.slice(1, -1)] = 1; });
  });
  return Object.keys(out).sort();
}

function selftest() {
  var bad = [];
  CELLS.forEach(function (c, i) {
    if (c.kind === 'win') { checkWin(c, '第 ' + (i + 1) + ' 格[' + c.tag + ']', bad); return; }
    // 条目归属那一型不看条子/脏文件，它问的是板上那一行 —— 放在 cellG 之前，
    // 否则这一发的 g 会被判成"没有 stamp"，把文件那一维的读数当成条目那一维的结果（两维压成一维）。
    if (c.kind === 'task') { checkTask(c, '第 ' + (i + 1) + ' 格[' + c.tag + ']', bad); return; }
    // argv 那一型问的是模块里那份常数，不看条子也不看脏文件 —— 放在 cellG 之前，与 win／task 同一族。
    if (c.kind === 'argv') { checkArgv(c, '第 ' + (i + 1) + ' 格[' + c.tag + ']', bad); return; }
    // 盘证与复跑这两型各问各的纯函数（批次 406 / 队列 #209）—— 放 cellG 之前：
    // 让它们过 classify 只会验到"拦线那一步"，对撞/对账函数本身坏了照样绿。
    if (c.kind === 'corr') { checkCorr(c, '第 ' + (i + 1) + ' 格[' + c.tag + ']', bad); return; }
    if (c.kind === 'rc') { checkRc(c, '第 ' + (i + 1) + ' 格[' + c.tag + ']', bad); return; }
    // 第三腿那一型不碰条子也不碰脏文件（它问的是远端那一发），且**结构上不碰网**：
    // 只喂合成读数给 remoteVerdict —— 让 selftest 去跑 gatherRemote 就等于把逐格对照挂在网络上。
    if (c.kind === 'remote') { checkRemote(c, '第 ' + (i + 1) + ' 格[' + c.tag + ']', bad); return; }
    if (c.kind === 'facade') { checkFacade(c, '第 ' + (i + 1) + ' 格[' + c.tag + ']', bad); return; }
    var g = cellG(c, i, bad);
    var tag = '第 ' + (i + 1) + ' 格[' + c.tag + ']';
    if (c.kind === 'plan') { checkPlan(c, g, tag, bad); return; }
    if (c.kind === 'out') { checkOut(c, tag, bad); return; }
    var v = classify(g);
    if (v.verdict !== c.verdict) bad.push(tag + ' 期望 verdict=' + c.verdict + '，实际 ' + v.verdict + '（via=' + v.via + '）');
    if (c.via && v.via !== c.via) bad.push(tag + ' 期望 via=' + c.via + '，实际 ' + v.via);
    if (typeof c.exit === 'number' && v.exit !== c.exit) bad.push(tag + ' 期望出口码 ' + c.exit + '，实际 ' + v.exit);
    if (typeof c.blocked === 'boolean' && v.blocked !== c.blocked) bad.push(tag + ' 期望 blocked=' + c.blocked + '，实际 ' + v.blocked +
      '（blocked 是"这一轮能不能改文件"那一格 —— 调用方 require 它的人不看 exit，两边不同向就是其中一边永久失明）');
    if (c.noteHas && String(v.note || '').indexOf(c.noteHas) === -1) bad.push(tag + ' note 里找不到「' + c.noteHas + '」');
    if (c.noteBan) {
      var hitN = c.noteBan.filter(function (s) { return String(v.note || '').indexOf(s) >= 0; });
      if (hitN.length) bad.push(tag + ' note 里出现了不许说的话：' + hitN.join(' / '));
    }
    if (c.fixHas && String(v.fix || '').indexOf(c.fixHas) === -1) bad.push(tag + ' 处置里找不到「' + c.fixHas + '」');
    if (c.fixBan) {
      var hitB = c.fixBan.filter(function (s) { return String(v.fix || '').indexOf(s) >= 0; });
      if (hitB.length) bad.push(tag + ' 处置里说了不属于这一格的话：' + hitB.join(' / ') + '（那是别的格的形状）');
    }
    if (c.ban) {
      var hit = c.ban.filter(function (s) { return String(v.verdict || '').indexOf(s) === 0; });
      if (hit.length) bad.push(tag + ' 不许报成 ' + hit.join(' / ') + '（实际 ' + v.verdict + '）—— 那一族又压回一格了');
    }
  });
  // 通用卫生
  var seen = {};
  CELLS.forEach(function (c) {
    if (c.kind === 'plan' || c.kind === 'out' || c.kind === 'win' || c.kind === 'task' || c.kind === 'argv' || c.kind === 'corr' || c.kind === 'rc' || c.kind === 'remote' || c.kind === 'facade') return;   // 交回格与出口钉格各自有自己的卫生（checkPlan / checkOut），classify 的尺量不到它们的判据
    var v = classify(cellG(c, -1, []));
    seen[v.verdict] = 1;
    if (typeof v.exit !== 'number') bad.push('verdict=' + v.verdict + ' 没有出口码');
    // exit 与 blocked 必须同向：CLI 按 exit 拦、被 require 的调用方按 blocked 拦，
    // 两边不同向时其中一边永远不响（这一族在批次 167 第一版真发生过：unreadable 退 2 却写 blocked:false）。
    if (v.exit !== 0 && v.blocked !== true) bad.push('verdict=' + v.verdict + ' 出口码 ' + v.exit + '（非 0）却把 blocked 写成 ' + v.blocked +
      ' —— 走 CLI 的人被拦住、读返回值的人被放行');
    if (v.exit === 0 && v.blocked === true) bad.push('verdict=' + v.verdict + ' 是放行（exit 0）却把 blocked 立成 true —— 同一格两种说法，调用方不知道听哪一边');
    if (v.verdict === 'writing' && !v.fix) bad.push('verdict=writing 的某一格没交出处置那句话');
    if (v.verdict === 'unreadable' && !v.fix) bad.push('verdict=unreadable 的某一格没交出"下一步怎么问"那句话');
  });
  ['quiet', 'writing', 'orphan-dirty', 'restored-not-writing', 'unreadable', 'other-reading', 'self-claimed'].forEach(function (k) {
    if (!seen[k]) bad.push('verdict ' + k + ' 在对照表里一格都没有 —— 那一格坏了也不会有人知道');
  });
  // 条目那一维同样要"每一格都有证人"（AGENTS §5「立新尺时自带『一处都没扫到就单独说话』那一格」）。
  // 只数 task 型那些格：把 verdict 的对照格算进来，等于用另一维的覆盖冒充这一维已证过。
  var seenTask = {};
  CELLS.filter(function (c) { return c.kind === 'task'; }).forEach(function (c) {
    seenTask[c.state] = 1;
    if (typeof c.exit !== 'number') bad.push('条目格 ' + c.tag + ' 没写预期出口码 —— 无预期等于这一格只打印不承重');
  });
  TASK_STATES.forEach(function (k) {
    if (!seenTask[k]) bad.push('条目归属 state ' + k + ' 在对照表里一格都没有 —— 那一格坏了也不会有人知道（板上的写法一变就静默失灵）');
  });
  // 盘证那一维也要"每一态都有证人"（批次 406 / 队列 #209 按 §2 #12 拆的七格）。
  // 只数 corr 型那些格：把 verdict 的对照格算进来，等于用拦线那一层的覆盖冒充对撞函数已证过。
  var seenCorr = {};
  CELLS.filter(function (c) { return c.kind === 'corr'; }).forEach(function (c) {
    seenCorr[c.expect] = 1;
    if (STAMP_CORRS.indexOf(c.expect) === -1) bad.push('盘证格 ' + c.tag + ' 期望 ' + JSON.stringify(c.expect) + ' 不在名单上 —— 名单与格子必须一起改，少一边就是假绿');
  });
  STAMP_CORRS.forEach(function (k) {
    if (!seenCorr[k]) bad.push('盘证 state ' + k + ' 在对照表里一格都没有 —— 那一格坏了也不会有人知道（文本与 mtime 一旦换口径就静默失灵）');
  });
  // 第三腿同样要"每一态都有证人"（批次 470 / 队列 #281，照抄上面 `STAMP_CORRS` 那一族）。
  // 只数 remote 型那些格：把 verdict 的对照格算进来，等于用文件那一维的覆盖冒充远端那一维已证过。
  var seenRemote = {};
  CELLS.filter(function (c) { return c.kind === 'remote'; }).forEach(function (c) {
    if (c.state) seenRemote[c.state] = 1;
    if (c.state && REMOTE_STATES.indexOf(c.state) === -1) {
      bad.push('第三腿格 ' + c.tag + ' 期望 ' + JSON.stringify(c.state) + ' 不在 REMOTE_STATES 名单上 —— 名单与格子必须一起改，少一边就是假绿');
    }
    if (!c.state && !c.every && !c.whyEvery) bad.push('第三腿格 ' + c.tag + ' 既没写期望 state 也不是遍历格／成因普查格 —— 无预期等于这一格只打印不承重');
  });
  REMOTE_STATES.forEach(function (k) {
    if (!seenRemote[k]) bad.push('远端 state ' + k + ' 在对照表里一格都没有 —— 那一格坏了也不会有人知道（远端换写法、或分支被删，就这样静默失灵）');
  });
  // ---- 接线（批次 406 / 队列 #209）：两维都得证明"真的在扫盘"，不是函数写完挂在模块里 ----
  // 现场那一条命令之所以能印「条子距今 14 分钟」，正是因为 probe() 从来没问过 mtime —— 加函数不等于接线。
  var wire = fs.readFileSync(__filename, 'utf8');
  var wireCode = stripComments.strip(wire);   // 提前剥一发：接线族与第三腿共用同一枚剥面（队列 #302）
  // ⛔ 接线族一律问**有效行**（队列 #302）：裸面起切片时，注释里提一句 `fs.statSync(STAMP)` 就能把
  //    没接盘的说成接了盘 —— 第三腿那一族（批次 469 摘刀）已为同一件事裁过口径，⛔ 一族两制。
  //    `strip()` 带等长不变式（`tools/strip-comments.js`，第 45 项钉着），两面的下标可互换。
  var pCodeAt = wireCode.indexOf('function probe(');
  var pNextFn = pCodeAt < 0 ? -1 : wireCode.indexOf('\nfunction ', pCodeAt);
  var pBodyCode = (pCodeAt < 0 || pNextFn < 0) ? '' : wireCode.slice(pCodeAt, pNextFn);
  if (pCodeAt < 0) bad.push('剥完注释的源码里读不回 probe() 的函数体 —— 接线那一格没量到任何东西（AGENTS §2 #12）');
  if (pBodyCode.indexOf('fs.stat' + 'Sync(STAMP)') < 0) {
    bad.push('probe() 的**有效行**里没有 `fs.statSync(STAMP)` —— 盘证那一维压根没接上盘，七格对撞全在合成读数上空转（AGENTS §5 自指空尺；剥注释后比：注释里本来就写着这句话）');
  }
  // ⚠️ needle 里那对引号**运行时拼**：判据自己那一行也写着 `hasFlag('recheck')`，
  //    直接写死的 needle 会被检查器自身的源码命中 ⇒ 掰断 CLI 也照样绿（反向验证实测出来的）。
  var rcNeedle = 'hasFlag(' + "'recheck'" + ')';
  // ⛔ 锚点与切片都不许问裸面（队列 #302，口径同批次 469 的第三腿那一族）：裸面那一枚 `wire.indexOf(` +
  //    "'if (require.main")` 还有一层自指 —— 本文件里搜锚点的那行字符串本身就会被命中，切片会把判据自己的源码
  //    算进"CLI 那一路"（批次 478 摘刀 K1 实测：修前摘掉 CLI 那一发仍 123／123 全绿）。
  var cliCodeAt = cliAnchorAt(wireCode);
  var cliCode = cliCodeAt < 0 ? '' : stripComments.strip(wire.slice(cliCodeAt));
  if (cliCodeAt < 0) bad.push('剥完注释的源码里读不出行首那一句 `if (require.main === module)` —— CLI 接线那一格没有可比的东西，单独占一格');
  // 两枚 needle 逐枚点名（⛔ 合成一句）：合并成"缺一"时，**哪一半不承重**量不到 —— 队列 #289 的 K1 就这么躲过去的。
  // needle 一律运行时拼：判据自己那一行不许成为自己的证人（同下面 rcNeedle 那对引号的口径）。
  var missSwitch = cliCodeAt >= 0 && cliCode.indexOf(rcNeedle) < 0;
  var missCensus = cliCodeAt >= 0 && cliCode.indexOf('recheckCensus' + '(') < 0;
  if (missSwitch || missCensus) {
    bad.push('CLI 里没有 `--recheck` 那一发接线（缺' + (missSwitch ? '开关' : 'recheckCensus 调用') +
      '）—— 复跑对账只是模块里的函数，命令行上没人执行得到（同 §1.05 --quiet 那一族）');
  }
  // 两发才是"复跑"：只 probe 一发再和自己对撞 = 恒绿（§5「判据自指 = 永远绿的空尺」在这一维的形状）
  var probeCalls = (cliCode.match(/probe\(probeOpts\)/g) || []).length;
  if (probeCalls < 2) {
    bad.push('CLI 起手那一路只 probe 了 ' + probeCalls + ' 发 —— `--recheck` 要的是**再问一发**，' +
      '拿同一发读数和自己对撞，漂移结构上量不到');
  }
  // ---- 第三腿的接线（批次 470 / 队列 #281）：函数写完挂在模块里 ≠ 起手那一发真读了远端 ----
  // 与上面 corr／recheck 那一族同一手法，且**一律先剥注释**：批次 469 摘刀实测，不剥注释时
  // 把承重那一行整段注释掉，针脚照旧被注释里的字喂饱（AGENTS §5「判据自指 = 永远绿的空尺」）。
  // `wireCode` 已在读回源码那一行之后剥好（队列 #302 把接线族也接到同一枚剥面上，⛔ 剥第二遍）。
  // probe() 那枚切片（`pCodeAt`／`pBodyCode`）已在上面接进剥面那一发时算好（队列 #302），⛔ 在同一函数里算第二遍。
  var rvNeedle = 'remoteVerdict' + '(';                    // 运行时拼：判据自己那行不许成为自己的证人
  var ggNeedle = 'gatherRemote' + '(';
  if (pBodyCode.indexOf(rvNeedle) < 0 || pBodyCode.indexOf(ggNeedle) < 0) {
    bad.push('probe() 的**有效行**里没有真的去读远端（remoteVerdict／gatherRemote 缺一）—— 第三腿只是模块里两个没人执行的函数，' +
      '每轮起手照旧谁都不问远端（剥注释后比：注释里本来就写着这两个名字）');
  }
  if (pBodyCode.indexOf('opts.remote === true') < 0) {
    bad.push('probe() 里的第三腿不再由 `opts.remote === true` 把关 —— require 这件的人（第 38 项、别家工具）会跟着碰网，' +
      '而"起手问一次"的承诺也变成了"谁调谁上网"');
  }
  // 显式带 `--no-remote` 必须**照样打一行** `skipped`：只把这一腿静掉，下一轮会把沉默读成"问过且一样"（§2 #14）。
  if (pBodyCode.indexOf('opts.remote === false') < 0) {
    bad.push('probe() 里读不出 `opts.remote === false` 那一支 —— `--no-remote` 退化成"什么都不印"，' +
      '而 `skipped` 这一态在实跑里再也见不到，对照表里那格只能在合成夹具上空转');
  }
  // ---- 切片锚自指那一格（批次 478 / 队列 #289）----
  // 判据只认形状，不认「这串字在不在」：**切片里若含它自己那一行定义**，起点就一定落在判据那一段里 ⇒ 早了。
  // 两枚一起问（批次 491 之后只剩这两枚承重切片；坏法同形：判据写在目标之前）。
  var SLICE_MARKS = [
    ['probe() 的切片（剥注释面）', pBodyCode, 'var pCo' + 'deAt = '],
    ['CLI 那一路的切片（剥注释面）', cliCode, 'var cl' + 'iCode = ']
  ];
  var selfAnchored = [];
  SLICE_MARKS.forEach(function (m) {
    if (m[1].indexOf(m[2]) >= 0) selfAnchored.push(m[0]);
  });
  if (selfAnchored.length) {
    bad.push('切片锚命中在判据自身那一行（' + selfAnchored.join(' / ') + ' 里含它自己那行定义）—— 起点早于判据，' +
      'needle 现读数会被判据源码喂饱、摘掉真接线也不会红；锚点只认行首那一句（号现读 `grep -n "function cliAnchorAt" tools/check-concurrency.js`）');
  }
  // ---- 产出侧 ↔ 处置句真源 那一格（批次 492 / 队列 #303）----
  // 批次 479 那枚普查只问「名单里每一枚有没有夹具」，读的是内存里那张 `CELLS` 表（⛔ 把它改成源码切片 ——
  // 它证的正是"表与名单同侧"这一维）。它**看不见产出**：真正的成因住在 `gitRaw()` 两处正则的分派里。
  // 两侧不闭合各有一个方向：处置句加一枚而 `gitRaw` 产不出 ⇒ 那句没人走到；`gitRaw` 改个名而真源没跟上 ⇒
  // 现场只剩兜底那句「读数 "x"」，名单、普查、夹具全绿。"产出集合 == 名单集合"这句话以前没人说（AGENTS §2 #18）。
  var grAt = topFnAt(wireCode, 'function gitRa' + 'w(');   // 运行时拼名：⛔ 让判据自己的字面量当证人
  var grNext = grAt < 0 ? -1 : wireCode.indexOf('\nfunction ', grAt);
  var grBody = (grAt < 0 || grNext < 0) ? '' : wireCode.slice(grAt, grNext);
  var phraseKeys = Object.keys(NET_WHY_PHRASES);
  var producedNow = producedWhys(grBody);
  if (!grBody) {
    bad.push('剥完注释的源码里读不回 `gitRaw()` 的函数体 —— 产出侧对账压根没比东西，单独占一格，不许读成"都闭合"（AGENTS §2 #12）');
  } else if (!producedNow.length) {
    bad.push('`gitRaw()` 的**有效行**里一枚 `err:` 产出都扫不到 —— 那不是"没有成因"，是切片或取字面量那一发坏了（AGENTS §5 判据自指＝永远绿的空尺）');
  } else {
    var wildW = producedNow.filter(function (k) { return phraseKeys.indexOf(k) === -1; });
    var deadW = phraseKeys.filter(function (k) { return producedNow.indexOf(k) === -1; });
    if (wildW.length) bad.push('`gitRaw()` 产出了处置句真源之外的成因：' + wildW.join(' / ') +
      ' —— 现场只看得见兜底那句「读数 "x"」，名单与普查照旧全绿（假绿那一头；补真源，⛔ 改正则迁就）');
    if (deadW.length) bad.push('处置句真源里这些枚 `gitRaw()` 压根产不出：' + deadW.join(' / ') +
      ' —— 那句处置没人走到，删了也不会红（反方向；要么让它真产出，要么删句子）');
  }
  // 名单必须是**派生**的那一枚：手写第二份名单时，加处置句而忘加名单，上面两发都量不到（`deadW`／`wildW` 全空）。
  var unlisted = phraseKeys.filter(function (k) { return REMOTE_WHYS.indexOf(k) === -1; });
  if (unlisted.length) bad.push('处置句真源里这些枚不在 `REMOTE_WHYS` 上：' + unlisted.join(' / ') +
    ' —— 名单被改回手抄那一形了，本枚要收的就是这本第二账');
  // 夹具（合成，⛔ 换成读真文件那一份）：证明上面那把"取产出"的针自己承重 —— 三个方向各钉一句：
  // 好形认得出三枚；野名必须落进"真源之外"；没有 `err:` 的函数必须交空表（那一形在上面单独占一格）。
  var fx303 = "function gitRaw(a) {\n  if (a) return { err: 'timeout' };\n  return { err: /x/i.test(a) ? 'auth' : 'net' };\n}\n";
  var fx303Wild = fx303.replace("'net'", "'dn'");
  var fx303Empty = "function gitRaw(a) {\n  return { out: String(a) };\n}\n";
  var fx303Read = producedWhys(fx303).join(',');
  var fx303WildRead = producedWhys(fx303Wild).filter(function (k) { return phraseKeys.indexOf(k) === -1; });
  var fx303EmptyRead = producedWhys(fx303Empty);
  if (fx303Read !== 'auth,net,timeout') {
    bad.push('产出侧那一把针读不出合成夹具的三枚（实得 ' + JSON.stringify(fx303Read) + '）—— 上面那句对账是空尺，' +
      '真盘上分家也不会红（AGENTS §5）');
  }
  if (fx303WildRead.length !== 1 || fx303WildRead[0] !== 'dn') {
    bad.push('把夹具里的 `net` 换成野名之后，"真源之外"那一维没抓到（实得 ' + JSON.stringify(fx303WildRead) +
      '）—— 野生成因会一路绿到线上');
  }
  if (fx303EmptyRead.length) {
    bad.push('没有 `err:` 的夹具被读出了产出：' + fx303EmptyRead.join(' / ') +
      ' —— 取字面量那一发在函数体外乱抓，上面那一格会拿假产出闭合真源');
  }
  // 夹具（合成，⛔ 换成读真文件那一份）：把真 bug 那一发重演一遍 —— 朴素 indexOf 的起点落在**判据行内**，
  // 于是它后面那行「拿 needle 问切片」的判据自己被算进切片：摘掉真接线后，早切片照样命中（＝静默通过），
  // 行首正则那一发命中不到（＝会红）。两形同侧＝这一格测的是别的东西（AGENTS §5 自指空尺）。
  var fx289 = '  var at = src.indexOf("if (require.main === module)");\n' +
              '  var body = src.slice(at);\n' +
              "  if (body.indexOf('censusFn" + "(') < 0) fail();\n" +
              'if (require.main === module) {\n  flagOn();\n  censusFn();\n}\n';
  var fxAnchor = cliAnchorAt(fx289);
  var fxCut = fx289.replace('  c' + 'ensusFn();\n', '  null;\n');      // 摘掉真接线那一发＝摘刀 K1 的形状
  var fxCutAnchor = cliAnchorAt(fxCut);
  if (fxAnchor < 0 || fxCutAnchor < 0) {
    bad.push('289 那枚夹具自己读不出行首锚点（整发 ' + fxAnchor + '／摘线后 ' + fxCutAnchor +
      '）—— 这一格没有可比的东西，不许塌进"通过"');
  } else {
    var fxNaive = fx289.indexOf('if (require.main' + ' === module)');
    var naiveOfCut = fxCut.indexOf('if (require.main' + ' === module)');
    var earlyFeeds = fxCut.slice(naiveOfCut).indexOf('censusFn' + '(') >= 0;
    var lateFeeds = fxCut.slice(fxCutAnchor).indexOf('censusFn' + '(') >= 0;
    if (!(fxAnchor > fxNaive)) {
      bad.push('锚点形状那一格没抓到自指：夹具里行首正则命中 ' + fxAnchor + '，朴素 indexOf 命中 ' + fxNaive +
        ' —— 要正则那一发**更晚**（判据行在前）');
    } else if (!earlyFeeds || lateFeeds) {
      bad.push('夹具与判据对不上（摘掉真接线后：早切片仍命中 ' + earlyFeeds + '／晚切片仍命中 ' + lateFeeds +
        '）—— 要的是"早切片被自己的判据行喂饱、晚切片读不到"，同侧说明锚点两形没分开');
    }
  }
  if (cliAnchorAt('  if (require.main' + ' === module) {') !== -1) {
    bad.push('`cliAnchorAt` 认了非行首的命中 —— 它已退化成 indexOf，上面那一格随之失效（队列 #289 的根因回潮）');
  }

  // 两脸必须分家才有证人（队列 #302）：同一枚合成源，把真接线摘掉、只在**注释**里留一句 `recheckCensus()` ——
  // 裸面命中（＝读裸面的判据会静默通过）、剥面命中不到（＝现在这一格会红）。两形同侧＝这一格只是在自证（§5 空心绿）。
  var fx302 = 'if (require.main === module) {' + '\n' + '  hasFlag(' + "'recheck'" + ');' + '\n' +
              '  // recheckCensus' + '();' + '\n' + '}';
  var fx302Code = stripComments.strip(fx302);
  var fx302At = cliAnchorAt(fx302);
  var fx302CodeAt = cliAnchorAt(fx302Code);
  var censNdl302 = 'recheckCensus' + '(';
  if (fx302At < 0 || fx302CodeAt < 0) {
    bad.push('302 那枚两脸夹具自己读不出锚点（裸面 ' + fx302At + '／剥面 ' + fx302CodeAt +
      '）—— 这一格没有可比的东西，不许塌进"通过"');
  } else {
    var rawFeeds = fx302.slice(fx302At).indexOf(censNdl302) >= 0;
    var codeFeeds = fx302Code.slice(fx302CodeAt).indexOf(censNdl302) >= 0;
    if (!rawFeeds || codeFeeds) {
      bad.push('两脸没分开（裸面命中 ' + rawFeeds + '／剥面命中 ' + codeFeeds +
        '）—— 要的是"注释喂饱裸面、剥面读不到"；同侧说明接线那一格量的是别的东西，剥注释这一步等于白剥');
    }
  }
  var nrNeedle = 'hasFlag(' + "'no-remote'" + ')';
  if (cliCode.indexOf(nrNeedle) < 0) {
    bad.push('CLI 的有效行里没有 `--no-remote` 那一发接线 —— 开关只活在文档与注释里，等于承诺了一条谁都不执行的出口（同 --quiet 那一族）');
  }
  var remoteAssign = (cliCode.match(/remote:/g) || []).length;
  if (remoteAssign !== 1) {
    bad.push('CLI 起手那一路的 `remote:` 赋值现读 ' + remoteAssign + ' 处（要正好 1 处）—— 多于 1 处说明 --done 或复跑那一发也被接上了网，' +
      '一把只读探针开始碰网就再没人敢在离线轮跑它');
  }
  var doneAt2 = cliCode.indexOf('done');
  var doneEnd2 = doneAt2 < 0 ? -1 : cliCode.indexOf('} else {', doneAt2);
  var doneSeg = doneAt2 < 0 ? '' : cliCode.slice(doneAt2, doneEnd2 > doneAt2 ? doneEnd2 : doneAt2 + 700);
  if (doneAt2 < 0 || doneEnd2 < 0) {
    bad.push('CLI 里读不出 `--done` 那一段的边界（锚点漂了）—— 接线那一格没量到东西，单独占一格，不许塌进"交回不碰网"');
  } else if (doneSeg.indexOf('rem' + 'ote:') >= 0 || doneSeg.indexOf(ggNeedle) >= 0) {
    bad.push('--done 那一路掺进了第三腿 —— 交回那一发不该碰网（打印那句承诺的是"一个字节都没写"，多花一次网络同样是不该花的成本）');
  }
  var rcKeyBlob = RECHECK_KEYS.map(function (k) { return String(k[0]) + '=' + String(k[1]); }).join(' | ');
  if (/remote/i.test(rcKeyBlob)) {
    bad.push('复跑对账的字段表里掺进了第三腿（' + rcKeyBlob.slice(0, 80) + '）—— 网络抖一发就把一次放行对账成漂移，' +
      '那是把"只打印"偷偷接成"拦线"');
  }
  // 文件头那句「比出九格」是手抄的数量词：它与名单长度对不上时，文档就在替一把改过的尺说谎（§2 #21）。
  var CN = { '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
  var claimM = /比出([一二两三四五六七八九十\d]+)格/.exec(wire);
  if (!claimM) {
    bad.push('文件头里那句「与本机 `HEAD` 比出 N 格」读不到了（现读正则 /比出(... )格/）—— 措辞整段改写时扫描静默变成 0 命中，那是最坏的一种绿');
  } else {
    var claimN = /^\d+$/.test(claimM[1]) ? Number(claimM[1]) : CN[claimM[1]];
    if (!claimN) bad.push('头里那枚数量词「' + claimM[1] + '」读不出数 —— 不许猜，单独占一格');
    else if (claimN !== REMOTE_STATES.length) {
      bad.push('文件头写「比出 ' + claimM[1] + ' 格」，而 REMOTE_STATES 有 ' + REMOTE_STATES.length +
        ' 态（' + REMOTE_STATES.join(' / ') + '）—— 要改头里那句话，不许删名单凑数');
    }
  }

  // 「--quiet 只看退出码」这句承诺（AGENTS §1.05）以前没有任何东西执行它 —— 下面四格分别钉
  // 打印函数的三格形状 + CLI 那一发接线，缺一格就回到"文档里有、盘上没有"。
  var sampleQ = classify(cellG(CELLS[0], -1, []));
  if (reportLines(sampleQ, { quiet: true }).length !== 0) {
    bad.push('--quiet 那一路打印了 ' + reportLines(sampleQ, { quiet: true }).length +
      ' 行 —— §1.05 说的是「只看退出码」，打印了就等于这一族从来没有 --quiet');
  }
  var plain = reportLines(sampleQ, {});
  if (plain.length < 4 || plain[0].indexOf('verdict=') !== 0 || plain.join('\n').indexOf('读数') < 0) {
    bad.push('不加 --quiet 时打印 ' + plain.length + ' 行（要 ≥4 且首行 verdict=、含「读数」）—— ' +
      '这一格是 --quiet 那一格的对照：没有它，"少打印"与"没打印"分不开');
  }
  var asJson = reportLines(sampleQ, { json: true });
  var parsedJson = null;
  try { parsedJson = asJson.length === 1 ? JSON.parse(asJson[0]) : null; } catch (e) { parsedJson = null; }
  if (!parsedJson || parsedJson.verdict !== sampleQ.verdict || parsedJson.exit !== sampleQ.exit) {
    bad.push('--json 那一路要交出**一行**能 parse 回 verdict / exit 的 json（实际行数 ' + asJson.length + '）');
  }
  // 接线：格式化函数自己正确没用，CLI 必须真把 --quiet 传进去（锚点紧到只认那一发赋值）
  var src = fs.readFileSync(__filename, 'utf8').split(/\r?\n/).filter(function (l) {
    return l.replace(/^\s+/, '').indexOf('//') !== 0;
  }).join('\n');
  if (src.indexOf('quiet: hasFlag(\'quiet\')') < 0) {
    bad.push('CLI 里没有 `quiet: hasFlag(\'quiet\')` 那一发接线 —— 打印函数支持 --quiet 而调用方不传，' +
      '等于文档承诺了一条谁都不执行的开关（剥注释后比，注释里本来就写着这句话）');
  }
  if (bad.length) {
    var failed = {};
    bad.forEach(function (b) { failed[b.split(' 格[')[0]] = 1; });
    console.log('自检：' + (CELLS.length - Object.keys(failed).length) + ' / ' + CELLS.length + ' 格通过 —— 以下 ' + bad.length + ' 条：');
    bad.forEach(function (b) { console.log('  [FAIL] ' + b); });
    return 1;
  }
  console.log('并发判定逐格对照：' + CELLS.filter(function (c) { return !c.kind || c.kind === 'classify'; }).length + ' 格（classify） + ' +
    CELLS.filter(function (c) { return c.kind === 'win'; }).length + ' 格（命令行那两个窗口口子） + ' +
    CELLS.filter(function (c) { return c.kind === 'plan'; }).length + ' 格（收尾交回 --done） + ' +
    CELLS.filter(function (c) { return c.kind === 'out'; }).length + ' 格（默认出口逐字节） + ' +
    CELLS.filter(function (c) { return c.kind === 'task'; }).length + ' 格（条目归属 --task=#NN） + ' +
    CELLS.filter(function (c) { return c.kind === 'argv'; }).length + ' 格（那一发 argv 的形状） + ' +
    CELLS.filter(function (c) { return c.kind === 'corr'; }).length + ' 格（条子文本 × 盘上 mtime 的盘证对撞） + ' +
    CELLS.filter(function (c) { return c.kind === 'rc'; }).length + ' 格（同一套参数复跑两发的对账） + ' +
    CELLS.filter(function (c) { return c.kind === 'remote'; }).length + ' 格（第三腿：远端那一发） + ' +
    CELLS.filter(function (c) { return c.kind === 'facade'; }).length + ' 格（第三腿第二问：门面对账）' +
    '，覆盖 verdict ' + VERDICTS.length + ' 种（' + VERDICTS.join(' / ') + '）与 state ' + TASK_STATES.length + ' 种、盘证 ' +
    STAMP_CORRS.length + ' 态（' + STAMP_CORRS.join(' / ') + '）、远端 ' + REMOTE_STATES.length + ' 态（' +
    REMOTE_STATES.join(' / ') + '）、门面 ' + FACADE_STATES.length + ' 态（' + FACADE_STATES.join(' / ') + '），' +
    '出口码 0/1/2 分家；第三腿不参与出口码');
  console.log('对照格数: ' + CELLS.length);
  console.log('自检：' + CELLS.length + ' / ' + CELLS.length + ' 格通过');
  return 0;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

// 打印单独折成一个函数，是因为 AGENTS §1.05 那句「加 --quiet 只看退出码」以前**没有任何东西执行它** ——
// 写在 console.log 串里的话没法被自检问一次，"承诺了却没实现"与"根本没承诺"在盘上长得一模一样。
function reportLines(v, opts) {
  opts = opts || {};
  var raw = v.raw || {};
  if (opts.quiet) return [];
  if (opts.json) {
    // 自认领那一族在 --json 里也要读得回"为什么没生效"：正文那句是给人看的散文，
    // 机器只拿 verdict=self-claimed/writing 分不出「名单漏了一份」与「条子不新鲜」。
    var fd = (raw.dirty || []).filter(function (d) {
      return typeof d.ageMs === 'number' && d.ageMs <= (raw.windowMs || DEFAULT_WINDOW_MS);
    });
    var mc = mineCensus(raw, fd);
    var justPaths = function (l) { return l.map(function (d) { return normPath(d.path); }); };
    return [JSON.stringify({
      verdict: v.verdict, via: v.via, exit: v.exit, blocked: v.blocked, note: v.note, fix: v.fix || '',
      // 两维各留各的读数：blocked 是合并后的"这一轮怎么走"，blockedFiles 只回答"文件能不能动"。
      // 少这一枚，require 进来的人拿不到"是条目挡的还是文件挡的"，只能重新猜一遍。
      blockedFiles: typeof v.blockedFiles === 'boolean' ? v.blockedFiles : !!v.blocked,
      task: v.task || null,
      // 第三腿也要机器读得回（同 stampCorr 那一族）：散文那行是给人看的，require 的人只看
      // verdict 分不出"远端和我一样"与"这一发压根没问远端"。
      remote: (v.remote && v.remote.state) ? {
        state: v.remote.state, why: v.remote.why || '', gates: v.remote.gates === true,
        exit: v.remote.exit, branch: v.remote.branch, urlLabel: v.remote.urlLabel,
        localSha: v.remote.localSha, remoteSha: v.remote.remoteSha,
        ahead: v.remote.ahead, behind: v.remote.behind, ms: v.remote.ms
      } : null,
      // 门面对账同样要机器读得回：require 的人只看 verdict 分不出「线上没动」与「这一发压根没问线上」。
      facade: (v.facade && v.facade.state) ? {
        state: v.facade.state, why: v.facade.why || '', gates: v.facade.gates === true,
        exit: v.facade.exit, source: v.facade.source, urlLabel: v.facade.urlLabel,
        localMainSha: v.facade.localMainSha, liveMainSha: v.facade.liveMainSha,
        mainAhead: v.facade.mainAhead, mainBehind: v.facade.mainBehind, ms: v.facade.ms
      } : null,
      windowMs: raw.windowMs, windowMin: winMin(raw.windowMs), windowFrom: raw.windowFrom || 'default',
      windowSrc: raw.windowSrc || 'absent', windowNote: raw.windowNote || '', windowCapMin: winMin(WINDOW_CAP_MS),
      stampState: raw.stampState, stampAgeMs: raw.stampAgeMs,
      // 盘证那一维必须机器也读得回（批次 406）：散文那句是给接手的人看的，
      // require 进来的人只看 verdict 分不出「条子过期」与「条子没有盘证」。
      stampCorr: raw.stampCorr || '', stampMtimeMs: typeof raw.stampMtimeMs === 'number' ? raw.stampMtimeMs : null,
      stampMtimeErr: raw.stampMtimeErr || '', stampCorrNote: raw.stampCorrNote || '',
      stampSession: raw.stampSession, stampMode: raw.stampMode || '', dirty: raw.dirty, freshCleanBuild: raw.freshCleanBuild,
      mine: mc.list, mineCensus: { declared: mc.declared, covered: justPaths(mc.covered), missed: justPaths(mc.missed), before: justPaths(mc.before), unused: mc.unused },
      commitAgeMs: raw.commitAgeMs, concatAgeMs: raw.concatAgeMs, gitErr: raw.gitErr || '', statErr: raw.statErr || ''
    }, null, 1)];
  }
  // 首行那句"能不能动"必须把两维分开说：文件那一维（blockedFiles）与条目那一维（task.blocked）。
  // 压成一格的话，「换一条无主的领」会被读成「停工」—— 那是 §2 #12 在出口句上的同形版。
  var fileBlocked = typeof v.blockedFiles === 'boolean' ? v.blockedFiles : !!v.blocked;
  var t = v.task || null;
  var asked = !!(t && t.asked);
  var tail = fileBlocked ? '  （本轮收窄）'
    : (asked && t.blocked ? (t.exit === EXIT.unreadable ? '  （文件可以动，条目归属读不出）' : '  （文件可以动，条目归别家）') : '  （可以动）');
  var out = [
    'verdict=' + v.verdict + '  via=' + v.via + tail,
    '  ' + v.note,
    v.fix ? '  处置：' + v.fix : '',
    '  读数：stamp ' + raw.stampState + (typeof raw.stampAgeMs === 'number' ? '（距今 ' + mins(raw.stampAgeMs) + '）' : '') +
      (raw.stampCorr ? ' 盘证=' + raw.stampCorr + (typeof raw.stampMtimeMs === 'number' ? '（mtime 距今 ' + mins(raw.stampMtimeMs) + '）' : '（mtime 读不出）') : '') +
      ' session=' + (raw.stampSession || '(无)') + ' mode=' + (raw.stampMode || '(无)') + ' / 脏 ' + ((raw.dirty || []).length) + ' 份 / ' +
      '窗口内新且脏 ' + ((raw.dirty || []).filter(function (d) { return typeof d.ageMs === 'number' && d.ageMs <= (raw.windowMs || DEFAULT_WINDOW_MS); }).length) + ' 份 / ' +
      '干净但新鲜 ' + (raw.freshCleanBuild || 0) + ' 份 / 最近提交 ' + mins(raw.commitAgeMs) +
      ' / page.js ' + mins(raw.concatAgeMs),
    raw.windowNote ? '  窗口出处：' + raw.windowNote : '',
    '  窗口 ' + winMin(raw.windowMs) + ' 分钟（--window=<秒> / --window-min=<分> 可换；条子里 window=<分> 只能放宽，封顶 ' +
      winMin(WINDOW_CAP_MS) + ' 分钟）；这一件只读，一个字节都没写。'
  ];
  // 第三腿那一行排在**文件那一维之后、条目那一维之前**：前面那四行是每一轮起手都看到的字
  // （第 40／50／89 格逐字节钉着），插进去等于改动老口径；排在最后又会把条目那一维挤离末尾。
  var rm = v.remote || null;
  if (rm && rm.state) {
    out.push('  远端那一发：' + rm.state + ' ' + rm.note);
    if (rm.fix) out.push('  远端处置：' + rm.fix);
  }
  // 门面对账排在远端那一发**之后**、条目那一维之前：前四行是每一轮起手的老字（第 40／50／89／127 格逐字节钉着），
  // 而条目那一维必须留在末尾（第 38 项的 out 格钉的是位置，不只是内容）。
  var fad = v.facade || null;
  if (fad && fad.state) {
    out.push('  门面对账：' + fad.state + ' ' + fad.note);
    if (fad.fix) out.push('  门面处置：' + fad.fix);
  }
  // 条目那一维的话追加在**末尾**，不插进文件那一维的四行里 —— 插进去，老那四行就不再是
  // 「起手那一发对每一轮都是这几行字」（第 38 项 out 格钉的是逐字节，位置变了同样红）。
  if (asked) {
    out.push('  条目 #' + t.task + ' 归谁：' + t.note);
    if (t.fix) out.push('  条目处置：' + t.fix);
  }
  return out.filter(function (l) { return l !== ''; });
}

if (require.main === module) {
  if (process.argv.indexOf('--selftest') !== -1) {
    process.exitCode = selftest();
  } else if (hasFlag('done')) {
    // 收尾交回（批次 175）：全场唯一动盘的出口。读数走的是 probe() 同一把尺，判据全在 releasePlan 那张表里。
    var pv = probe({
      windowSec: argStr('window', null), windowMin: argStr('window-min', null),
      session: argStr('session', ''),
      stampMine: hasFlag('stamp-mine'),
      mine: argStr('mine', '')
    });
    var rr = releaseRun({ g: pv.raw });
    if (hasFlag('json')) console.log(JSON.stringify(rr.json));
    else if (!hasFlag('quiet')) rr.lines.forEach(function (l) { console.log(l); });
    process.exitCode = rr.exit;
  } else {
    var probeOpts = {
      windowSec: argStr('window', null), windowMin: argStr('window-min', null),
      session: argStr('session', ''),
      stampMine: hasFlag('stamp-mine'),
      mine: argStr('mine', ''),
      // 第三腿默认开（每轮起手都要现读远端那一发，队列 #281）；`--no-remote` 只让这一腿少打印一行，
      // 它改不了 verdict / 退出码 —— 这一条由对照表里那几格钉着，不靠这句注释。
      remote: !hasFlag('no-remote'),
      // 只在起手读取那一发问条目归属；--done 那一支不接 --task（交回只看条子，不板块上的 owner，
      // 否则"替别人删条子"那一族会多一条把板读成许可的路径）。
      task: argStr('task', '')
    };
    var v = probe(probeOpts);
    reportLines(v, { json: hasFlag('json'), quiet: hasFlag('quiet') }).forEach(function (l) { console.log(l); });
    process.exitCode = v.exit;
    // `--recheck`（批次 406 / 队列 #209）：同一套参数**再问一发**，把两发压成可比形状对账。
    // 现场那一族是「同一条命令两分钟给出两种判定」—— 换判定的人拿的是不可复跑的放行依据。
    // 复跑只拿到一发＝读不出（2），不许塌进"一致"；两发不一致＝按没放行（1），不许挑一发绿的用。
    if (hasFlag('recheck')) {
      // 复跑那一发不重问远端：同一轮里对 github.com 发两回只是把网络成本翻倍，而第三腿
      // 天生不在 `RECHECK_KEYS` 里（网络抖动不该把一次放行对账成漂移 —— 对照表里有一格钉这句）。
      probeOpts.remote = false;
      var v2 = probe(probeOpts);
      var cen = recheckCensus(recheckShape(v), recheckShape(v2));
      if (hasFlag('json')) {
        console.log(JSON.stringify({ recheck: cen, a: recheckShape(v), b: recheckShape(v2) }));
      } else if (!hasFlag('quiet')) {
        var sa = recheckShape(v), sb = recheckShape(v2);
        console.log('  复跑第 2 发：' + (sb ? 'verdict=' + sb.verdict + ' via=' + sb.via + ' 盘证=' + sb.stampCorr : '(没跑到)'));
        if (sa && sb) {
          console.log('  两发形状：' + RECHECK_KEYS.map(function (r) {
            return r[1] + ' ' + String(sa[r[0]]) + (String(sa[r[0]]) === String(sb[r[0]]) ? '' : '→' + String(sb[r[0]]));
          }).join(' / '));
        }
        console.log('  ' + cen.note);
      }
      if (!cen.same) process.exitCode = cen.exit;
    }
  }
}

module.exports = {
  classify: classify, probe: probe, selftest: selftest, readStamp: readStamp, parseStamp: parseStamp,
  applyStamp: applyStamp, applyWindow: applyWindow, cliWindow: cliWindow, winMin: winMin, parsePorcelain: parsePorcelain,
  reportLines: reportLines,
  releasePlan: releasePlan, releaseRun: releaseRun,
  // 自认领那一族（批次 301 / 队列 #108）导出来给第 38 项直接问性质，不靠对照表里那句话
  mineCensus: mineCensus, normPath: normPath,
  claimBase: claimBase, CLAIM_BASES: CLAIM_BASES, REF_SRC_TXT: REF_SRC_TXT,
  buildInputs: buildInputs, DEFAULT_WINDOW_MS: DEFAULT_WINDOW_MS, WINDOW_CAP_MS: WINDOW_CAP_MS, EXIT: EXIT, CELLS: CELLS,
  // argv 那一发（批次 398 / 队列 #201）导出去给第 38 项直接问形状 —— 形状判据只许有一份
  GIT_STATUS_ARGV: GIT_STATUS_ARGV, argvShapeProblems: argvShapeProblems,
  VERDICTS: VERDICTS,
  // 条目归属那一维（批次 319 / 队列 #121）导出来给第 38 项直接问性质，不靠对照表里那句话
  taskReadout: taskReadout, ownerCensus: ownerCensus, parseTaskArg: parseTaskArg, applyTask: applyTask,
  cleanOwner: cleanOwner, readBoard: readBoard, TASK_STATES: TASK_STATES,
  TASK_RELEASED: TASK_RELEASED, BOARD: BOARD,
  // 条子的**盘证**与**复跑对账**（批次 406 / 队列 #209）：判据只许有一份 —— 第 38 项与 CLI 都问这里，
  // 别在调用方再抄一份对撞逻辑（抄一份就会有两套口径，#209 那一族正是这么藏的）。
  stampCorr: stampCorr, STAMP_CORRS: STAMP_CORRS, STAMP_CORR_TOL_MS: STAMP_CORR_TOL_MS, CORR_NOW: CORR_NOW, STAMP: STAMP,
  recheckShape: recheckShape, recheckCensus: recheckCensus, RECHECK_KEYS: RECHECK_KEYS, RECHECK_SOFT: RECHECK_SOFT, rcV: rcV,
  // 起手第三腿（批次 470 / 队列 #281）：判定与读盘分开导出 —— 第 38 项问的是**纯函数**的性质，
  // 不靠跑一次网络当证人（跑一次网络当证人 = 每轮 CI 都挂在 github.com 上）。
  remoteVerdict: remoteVerdict, REMOTE_FIXTURES: REMOTE_FIXTURES, REMOTE_STATES: REMOTE_STATES, REMOTE_WHYS: REMOTE_WHYS,
  stripUrlCreds: stripUrlCreds, redactCreds: redactCreds, shortSha: shortSha, remoteHeadSha: remoteHeadSha,
  gatherRemote: gatherRemote, REMOTE_TIMEOUT_MS: REMOTE_TIMEOUT_MS, LS_REMOTE_PREFIX: LS_REMOTE_PREFIX,
  // 第三腿的第二问（批次 495 / 队列 #306）：判定同样只导**纯函数**与名单 —— 门面对账只打印，
  // 谁要接这一维就接 `facadeVerdict`，⛔ 在自己的文件里再比一次两枚 sha（那是第二本会分家的账）。
  facadeVerdict: facadeVerdict, FACADE_FIXTURES: FACADE_FIXTURES,
  FACADE_STATES: FACADE_STATES, FACADE_LOCAL_STATES: FACADE_LOCAL_STATES, LIVE_MAIN_REF: LIVE_MAIN_REF
};
