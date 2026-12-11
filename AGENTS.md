# AGENTS.md — 给 AI 的守则

**技术细节不在这份文件里** —— 全部集中在 [`README.md`](README.md)，那里是唯一真源。
这份文件只规定"怎么做事"，避免两份文档内容分叉。

---

## 0. 它会告诉你"别通读代码"

`page.js` 原本是 **9899 行 / 330 个方法**的巨石（现在拆成 16 个片段后仍有约 2 万行）。
通读一遍是巨大的浪费，而且读到的绝大多数内容与你的任务无关。

> ⚠️ **`page.js` 现在是构建产物**，源码在 `src/page/` 下的 16 个**按域**片段里（见
> [`src/page/README.md`](src/page/README.md) 的模块地图）。**改代码改片段，然后跑
> `npm run concat`** —— 直接改根目录的 `page.js` 会「改完立刻生效、下次拼接全丢」，
> `npm test` 里有专门一条拦这个漂移。

正确顺序：

1. 读 [`README.md`](README.md) 的**第一屏**（「给接手的人 / AI：先看这里」）
2. 按任务类型跳到 README 的对应章节 —— 尤其
   **§5 代码易纠缠点** 与 **§6 易错点清单**
3. 用 README **§8 的定位表** 找到**片段文件**（表里已经是 `src/page/xx.js` 了），
   再 `grep -n "关键字" src/page/*.js` 缩小范围
4. `Read` 时用 `offset` + `limit` **只读目标函数附近**（定义行号从 `grep` 拿）
5. 先跑 `npm test` 建立基线，改完再跑一次 —— 比通读代码更能发现回归

提示词相关改动**不要**读 `page.js` / `src/page/` —— 提示词只在 `libs/prompt.js`。

---

## 1. 动手前

```bash
npm test          # 工程自检 + 提示词基准 + 集成测试（1242 项）+ worker 单测（149 项）
                  # + 根目录那批秒级独立套件（回归 / 暴力 / 宠物 / 日志 / 弹窗日志 / 验收）—— 必须全绿
```

两本账带一枚**源码身份**（真源 `tools/source-fingerprint.js`，尺在第 9 项）：
`[FAIL] …计数账本比源码旧` 红的是**"改完没重跑"**，不是文档过期 —— **别改文档迁就它**
（同一处另有两条**告警**：账本不带身份 / 身份字段畸形，各自单独占一格，不许压成两态）。
`tools/` 与文档**不在**指纹里 —— 只改台账不该把账本判旧。

改动可能影响真实浏览器行为时（答题链路、抠题、媒体、任务点调度）**先跑一次基线**：

```bash
npm run e2e       # 真实 Edge 功能交叉检验（174 个场景 / 1885 项）
```

不要复用用户正在使用的浏览器实例。`npm run e2e` 自己起独立临时 profile 并自动收尾。

### 1.0 任务先排序，手上的事先做完（用户明确要求，2026-11-20）

**无论用户一次给了多少任务，除非明确要求"立刻解决"，都不许插队。**
新报告先**排进队列**并**把证据一起登记**（日志导出、复现步骤），然后**继续把手上这一轮跑完**
—— 正在改的批次要走到"断言 + `npm test` / `npm run e2e` 全绿 + 文档计数回填 + 提交"才算收口。

- **半成品比没改更难查**：改到一半被拐走，盘上留着半成品（片段改了没 `npm run concat`、
  断言写了一半、计数没回填）。
- 排队时"已知症状"与"已经排除掉的解释"要一起记下。
- ⚠️ **登记一条队列任务时，症状里出现的每一个名字都要带出处**，三样缺一不可：
  ① **标识符与日志名要附 `grep -n` 回来的 `文件:行号`**；读不出就写一句「这个名字我没有出处」，
     **不许把它写进条目标题**（§5 同一族）。
  ② **说「这个数没有尺盯着」之前**，交 `grep -rn "<常量真名>" tools/ src/` 的**全域命中清单**：
     只扫一个目录会"假没有"（§2 #22 同一族）。
  ③ **说「已修／未修」之前**跑一次 `git log --oneline -S "<断言真名>"`，把提交号抄进条目；
     **命中几发要逐发复量再抄**，别只抄第一发。**行号不写死**，现读。
- ⚠️ 这一族**只往登记侧加闸**：`_nextUnitNoopStuck` 与 `noop.rounds` 的行为口径照旧在 §2 #13／#20，
  **不许在这里顺手改**。
- ⚠️ 唯一例外：手上的改动**正是**新报告的成因 —— 并到这一轮一起修，取证要补进同一轮的断言里，
  不许"顺手改一下"就交（§3.7 不升版本号）。

### 1.05 起手先问两道，再动文件（批次 167 立的闸，会话任务 #52）

开工前先跑 `node tools/check-concurrency.js --session=<本会话号>`（加 `--quiet` 只看退出码）。
**EXIT=0 才按常规节奏继续；EXIT≠0 这一轮绝不改文件、绝不跑测试套件**，只做只读现场监测并简短汇报后结束。
两道缺一不可：

- **腿 1 —— 自报条**：`.workbuddy\main-active.stamp` 新鲜。格式写死
  `<ISO 带时区>  session=<会话号>  mode=write  note=<一句话>`；
  干活过程中**每完成一步就再 touch 一次** —— 行首那枚读回来是**最后一次 touch**。
  条子里可再补一枚可选的 `claimedAt=<ISO 带时区>`（缺秒／只写日期算读不出并退回行首）。
  ⚠️ **它只挪「哪几份算本轮改的」这把标签的基准，永远不参与新鲜判定**（§2 #12：门卡只能从盘上量）。
  写歪了（认不出日期／在未来／比 touch 还新）**各单独占一格并退回行首那枚**。
  窗口默认 **12 分钟**，`--window=<秒>` 与 `--window-min=<分>` 两个口子都能换（都给时按**更宽**那一发）、
  条子里那句 `window=<分>` **只能放宽不能收窄**，放宽**封顶 180 分钟**，读不出的值（`window=abc`）单独占一格并照调用方走。
  ⚠️ **条子只在真要写的时候填，只读轮一个字都不许 touch**。
  要改文件或跑套件之前才认领，认领完**立即给对方发一句「已认领，预计 N 分钟内推提交」**，之后**不再 touch**。
  `mode=` 由尺执行：只在 `mode=write`（**或没有这一枚**，向后兼容）时才判 `writing`；
  `mode=read` 不静音、单独走 `other-reading` 那一格并报 EXIT=0；**认不出的值按最保守的 `write` 处置**（§2 #12）。
  ⚠️ **收尾那一发同样不许 touch**：提交后条子还挂着，别人起手问门就读成"这一家在写"，**门永远开不了**。
  交回走 `node tools/check-concurrency.js --done --session=<本会话号>`：它**只删自己认领的那一发**；
  读不出、没带 `--session`、条子登记的是**别的会话号** —— 三种一律**不删并各自单独说话**。
  真删了还要**读回来确认盘上已经没有那一发**才打印收口。⚠️ **收口证据落在盘上，不落在条子上**：
  凭证是三样 —— `git log -1`、`git show --stat HEAD`、`git status --porcelain` **空**。
- **腿 2 —— 盘上的证据**：`git status --porcelain` 当下**有脏** **且**那些脏文件的 mtime **也在窗口内**，
  两个同时成立才算有人在写。⚠️ **两个半截各自都不能单独用**：只看 mtime 会一直红（`git checkout`、构建、
  跑测试都碰文件时间）；只看"有脏"也不行 —— 那是**无人认领的历史改动**。
  **腿 2 的边界**：`git status` 只认「与 HEAD 不一致」，**别人已经提交的改动量不到**。
  ⚠️ 它也**分不清"我这轮刚改的"与"别人正在改的"**：把每一份都点名 ——
  `node tools/check-concurrency.js --mine=CHANGELOG.md,tools/check.js` —— 尺自己核「条子归本会话 +
  窗口内新脏一份都不许漏 + 早于认领的那几份逐份点名」，成立才交 `self-claimed`／EXIT=0。
  基准取条子里那句 `claimedAt=`（没写才退回行首那次 touch）；早于认领**不关出口，但必须点名到文件**
  （`via=mine-declared-preclaim`）。
  **名单是手敲的**：**挡不住你把别人刚改的那一份抄进名单**（§3.4 同一族），提交时只 `git add` 名单里那几份，
  不许 `git add -A`／`git add .`。
  ⚠️ **同族第四张脸：`git status` 报 ` M <文件>`，而 `git diff --quiet -- <文件>` 退 **0**** —— 那是**索引里的 stat 信息过期**
  （`core.autocrlf=true` 下把字节按 HEAD 那份 LF 写回），盘上根本没有改动，而它会让**腿 2 与发版闸同时假红**。
  判据两句：**先证字节**（`sha256(盘上那份)` 与 `sha256(git show HEAD:<文件>)` 相同）再 `git add <文件>` **只刷 stat**
  —— 加完看 `git diff --cached --numstat` **为空**，非空就是真改动。
  ⚠️ **不许为了过闸去放宽腿 2 或发版闸**（§5：改的是解释，不是尺）。
  （现场叙述见 [`docs/AGENTS-why.md`](docs/AGENTS-why.md) §1 那一节）

读回来的判定分**七格，不许压成"有没有人"两态**（§2 #12 同一族）：`quiet` 放行 / `writing` 别人在写 /
`other-reading` 新鲜的外部条子写着 `mode=read` → **放行**，那一格单独说话、不许静音 /
`orphan-dirty` 有脏但文件早就不碰了 —— **只禁"把工作树里那份别人的改动一起提交"，不禁改文件、不禁跑测试** /
`restored-not-writing` mtime 新而盘是干净的 → 放行 /
`self-claimed` 条子归本会话、`--mine=` 名单把窗口内每一份新脏文件都点名 → 放行 /
`unreadable` git 自己读不出（没装／不是仓库／超时）→ **最保守，当有人在写**。
出口码 0／1／2 分家（0 放行 / 1 阻塞 / 2 读不出）：`orphan-dirty` 与 `self-claimed` 都走 **0**，
`writing` 才是 1，`unreadable` 才是 2。
**取 EXIT 不许接在 `&&` 或管道后面**（§5「管道吞退出码」）。
自证 `node tools/check-concurrency.js --selftest` —— 纯内存、不落盘，并发窗口里也能安全跑。
⚠️ **起手一律带 `--session=<本会话号>`**：裸跑 `--quiet` 读不出"这条子是谁写的"，**自己认领的那一发会被读成
别人在写**（`verdict=writing`／EXIT=1）—— 加 `--session=` 重问即可，不许据此停工，也不许为把它读绿去动窗口。

✅ **第三个口子**：`node tools/check-concurrency.js --session=<本会话号> --task=#NN` 把「这一枚条目归谁」也变成起手读得回来的格子
（不加 `--task=` 时那一格说「没问这一维」，**永远不许被读成「条目没主」**）。判据读 `.workbuddy/partners/board.md`「条目归属」那张表里的
`owner=`（`none` 才是无主可领、`hold` 是用户叫停别领），**十一型 state 各占一格**：`not-asked` 没问 / `bad-task` 问法坏了 /
`no-board` 板读不出 / `not-registered` 板上没这枚号 / `no-owner` 有行但没有一行钉得住 owner /
`ambiguous` owner 全躺在"一行写了两枚号"那些行上 / `self-unknown` 没带 `--session=` /
`mine` 归我 / `other` 归别家 / `conflict` 一行钉了多个 owner / `released` 已交回谁都能领。
**只有 `other` 与 `conflict` 挡线（EXIT=1）**；`bad-task`／`self-unknown` 走 **2**（问法坏了不是盘上坏了）；余下一律放行并各说各的话。
- ⚠️ **这一维与文件那一维是两根，不许压成一根**：合并后 `blockedFiles` 单独留一格，首行那句「可以动／本轮收窄」只回答文件；
  条目归别家时打印的是「文件可以动，条目归别家」（§2 #12 同一族）。
- ⚠️ **`--task=` 只接起手那一发，`--done` 那一路不接**：交回只看条子归谁（第 38 项 i 格钉在源码上，接进去就红）。
- ⚠️ **「一行只写一枚条目号」是这一格唯一的前提**：并写 `#a / #b` 的那一行读出来是 `ambiguous`（归属钉不住），**不是**「没主所以可以领」。
- ⚠️ **`--task=` 不参与新鲜判定**：与 `claimedAt=` 同一族，只挪「这一枚算不算归我」那把标签（§2 #12）。

### 1.06 搭档分工与单写者规则（2026-11-25 立，用户点单）

仓库同时可能有三个会话：**主会话 `1fd1c8df`（现场与收口）**、**定时搭档 `9b9cc386`（每 45 分钟一轮）**、
**沙盒搭档 `9cc98d91`（全量与夹具）**。分工按「一轮一件、盘上交接」来：

- **主会话**：实战页部署与验证、提交签收、跨轮规划、写 brief、发版与转正。实战浏览器（CDP 9334 /
  `.workbuddy/real-edge-profile`）只归主会话操作，别家只读。
- **定时搭档**：每轮只做 `.workbuddy/partners/board.md` 上的**一件事**，预算 **40 分钟**；
  最多 **3 个文件 + 1 个定向套件**；**不跑全量 `npm test` / 全量 e2e**。
  绿了就单笔本地提交，把「sha / 实测数 / 下一件事」写回 board；红或超时就**先还原本轮所有临时注入**
  （`git grep -n "REV[0-9]"` 必须 0 处 + `npm run concat` + `node --check page.js`）再交回。
- **沙盒搭档**：只在**隔离 worktree** 里跑全量 e2e、新夹具与反向验证；产出报告文件，不碰主工作树。

交接只认三样盘上凭据：`board.md`、`brief-*.md`（≤40 行：允许改的文件 / 命令 / 验收 / 禁做）、
以及 §1.05 那张条子。**没有 brief 的轮次不许自行找活**；brief 不存在或超过 2 小时没更新就写一行状态退出。
全量套件只由收口轮跑（主会话或沙盒搭档）。
- **领条目先问归属，再动手**：起手那一发带上 `--task=#NN`。
  读到 `mine`／`released`／`no-owner` 才领，读到 `other`／`conflict` **就按板上的顺序换下一条**，
  不许替别人改板；**领的那一家自己**把那一行 `owner=` 改成自己的会话号
  （`none` 才是无主可领、`hold` 是用户叫停别领）。要交回由它自己改回 `none`，
  交回动作仍走 §1.05 的 `--done`（**那一支不读板**）。
- ✅ **「条目归属」那张表有机器尺**（`npm run check` 第 34 项 i3 六维，真源 `tools/check.js`，**不新开项号**）：
  写那一行时六条要一次合上 —— ① **收口写在行首**；② **已收口必须同时交回 `owner=none`**；
  ③ **行首那句指的批次要在 `CHANGELOG.md` 真有 `### 批次 N` 那一节**；④ **一行正好 3 格，格子里的竖线写成转义那一族**
  ⑤ **一行只写一枚条目号**；
  ⑥ **散文里提别的批次不要落 `owner=` 字样**。⛔ **D4（「未领」与「已收口」并存）不做**。
- ⚠️ **派子智能体做盘点／起草时，「只读」不许只写在简报里**（批次 346 现场立的规矩
  ）：委派时只给它**一个 `.workbuddy/` 下的落点**，
  跟踪文件由我一个人的手写；**交回后第一件事跑 `git status --porcelain`**，名单里出现不在本轮 `--mine=` 账上的
  跟踪文件就当事故处理 —— 先保原件（`cp` 到 `.workbuddy/`）、再 `TaskStop`、再 `git checkout HEAD -- <文件>`，
  回滚后**按 CRLF 口径验字节**（`sha256(盘上)` 对 `sha256(git show HEAD:<文件> 换 crlf)`，本仓库工作树是 CRLF）。
  **它自称「我只读了」也一样要复量，复量的是盘，不是它的话。**

### 1.1 队列自己走到底，不许停下来等用户点单（用户明确要求，2026-11-21）

**整条队列都归我，一路走到底。** 收口一轮之后**立刻领下一条**，按队列顺序来 ——
用户原话：「我不是一直说的是跟着队列走？为什么要我点单？」
「你直接接管所有对话任务，全部接管过来。」
「你接手的任务都是放在队列中，先完成顺序的任务，接手任务永远排在你手中的任务的最后面，以此类推。」
**"下一步做什么"不是要问用户的问题**；用户只在两件事上说了算：**预览版转正**（§3.8），
以及他主动叫停。

- **新任务永远排在队尾**：新来的报告／新领的任务一律**登记进队列末尾**（§1.0），
  先把手上这一轮按下面的六件套走完，再按顺序往前领 —— 不许插队，也不许攒着不领。
- **收口六件套**（缺一件就不算收口，下一条不许开工）：
  ① 断言写完并跑绿；② `npm test` / `npm run e2e` 全绿；③ 新断言做过反向验证；
  ④ 两本计数与用户看得见的每一页回填（§3.2 / §4）；⑤ `CHANGELOG.md` + `HANDOVER.md` 记台账
  （含 `- **门面**：` 那一行，§3.8 i 格）；⑥ **提交推送 + 把预览包发出去**
  （§3.8：`build` → `release -- preview` → `release -- verify preview`）。
- ⚠️ **一条任务需要用户裁决时，不许把整轮停在那儿**：先把**能自己推进的那半**做完（取证、量现场、
  立尺、写方案），把问题写成一句"带着证据的选择题"放进这一轮的收尾汇报，然后**继续领下一条**。
- ⚠️ 反过来仍然成立：**不许为了"一直在走"而把一轮做半**
- 领任务时把 `owner` 写成自己，别让队列里的条目看起来没人负责。

## 2. 改代码时的硬性约束

末尾 `(why §2)` → [`docs/AGENTS-why.md`](docs/AGENTS-why.md) §2 同条号事故叙述；展开见 README §5 / §6。

1. **跨域 iframe 永远不要裸读 `.document`** —— 只走 `_safeDocOf()` / `_safeWinDoc()`（裸读抛的 `SecurityError` 会静默打断 tick)。机检 `npm run check` 第 24 项（真源 `tools/audit-safedoc.js`：按字符位置判裸读是否在 try 体内，`catch` / `finally` 不算受保护）；改审计先跑 `node tools/audit-safedoc.js` 看九格自检，`tools/check.js` 那份按 `pin` 复算的期望表改 `expect` 蒙不过去。(README §6 #2)(why §2)

2. **新增 `await` 必须可超时** —— `fetch` / 响应体 `.text()` `.json()` `.arrayBuffer()` / 媒体 `.play()` 一律包 `this._withTimeout(p, ms)`(`npm run check` 第 16 项）；交回的 `resolve(undefined)` 必须有 `undefined` 分支，不许被算术/布尔转成合法读数。判据：每个数先过「答案可用」格（`ok ? Number(x) : NaN`)，拿不到写 `-1`,「数不清」单独一格且不许导航（§2 #15、#12)。(why §2)

3. **删方法前 grep 全部调用点** —— 不许留裸调用点（多数没有 `try/catch`)。(README §6 #9)(why §2)

4. **提示词与 API 地址构造都不许内联** —— 真源 `libs/prompt.js` 与 `libs/api-url.js`;`page.js` 同理不许直接编辑（是 `src/page/*.js` 拼接产物，见 §0)。(why §2)

5. **`_getAttachmentWorkType` 的判断顺序不能动** —— `isPassed` → `job:true` → `job:false` → 模块名推断。(README §5.7)(why §2)

6. **`_isJobCompleted` 拿不准时必须返回 `true`**（它喂「放弃」计数）。(README §5.8)(why §2)

7. **跳过用户的任务点必须留日志 + 可恢复** —— 不许静默永久跳过。(why §2)

8. **改 `_runTick` 的判定顺序 = 高风险操作** —— 顺序即仲裁（README §5.1);`finally` 里那个 `_tickEpoch` 代号判断别删（看门狗挂起 150 秒强制放锁）。(why §2)

9. **公开文档表格的代码片段里，竖线 `|` 必须写成 `\|`** —— GitHub 把片段内的 `|` 当列分隔符，改完公开文档必须跑 `node tools/audit-md-tables.js`(`npm run check` 第 25 项），别用眼睛数。追加的句子与标记都要落在收尾竖线之内、按 GFM 数格子；缺行首竖线 → GFM 当场收表，围栏没关上 → 整篇变代码。第 25 项与它复用同一台围栏状态机（「开/闭」口径逐字相同）。(why §2)

10. **「让这一门开始刷」的落点必须是顶层帧，地址只许照抄站点那一串** —— `content_scripts` 没有 `all_frames`,`page.js` / `content.js` 只在顶层帧跑。验收只认：跳完顶层帧 href 落在 `mooc1.chaoxing.com/mycourse/studentstudy?…&enc=…`（日志没报错不算数）。
    地址从站点 `toOld()` 末行复原（`transfer?…&refer=<signed studentstudy>`)，少 `enc` 直接 404;`mooc1Domain` 读 `window.ServerHost`，不要正则 `ServerHost.js`。首页只进门，选节交给学习页 `_catalogCourseScan` + 下一节链路。(why §2)

11. **同源 iframe 读不到 ≠ 内容拿不到** —— 父页 `document.domain` 放宽成 `chaoxing.com` 时裸读 `contentDocument` 仍抛 `SecurityError`(§2 #1)；别读 DOM，走 `fetch(iframe.src, {credentials:'include'})` 拿同一份服务端 HTML。SW 里没有 `DOMParser`，只能正则原始 HTML。(why §2)

12. 「这一门进不去 / 不用刷」是四态判定，不许压成两态 —— 分 `还要刷 / 已完成 / 读不出 / 进不去` 四格报数，**「读不出」单独一格**；升格要拿证据。兜底顺序：`X/Y` → `catalog_points_yi` → `catalog_jindu>0`→「还要刷」 → `icon_yiwanc===toOld 且 catalog_jindu===0`→「已完成」 → 都没有才「读不出」，插中间归错格（§2 #5)；判据只认 class（中文字样恒 0 次），升格后再跑全表才算结论。
    403 先自查 `courseid` / `clazzid` / `cpi` 是否成对来自同一张课程卡片；「暂无章节内容」合法，`len` 不是判据，定性只许站点原话 + `emptyCatalog`。「可点目录节点」用带引号参数的严格式（宽松式 `toOld(` 恒 1 次命中 = 函数定义本身）；自种的 URL 参数（`omitonePick`）站点会改写大小写：写死小写、读时两侧都认。(why §2)

13. **跨轮的「防空转」记账不许被同一轮动作清零** —— `_nextUnitNoop*` / `_courseSwitchBudget` 靠跨拍累积。判据：(a) 只在「事情真前进」的证据下清零；(b) 每轮自增的路径不经过会重置它的入口；(c) 现场一次读回 `_courseSwitchAt` / `_nextUnitNoopStuck` / `sessionStorage['omitone:course-switch']`;(d) 补一条「连续 N 轮无进展应当换课/放手」的 e2e。(why §2)

14. **「放弃换课」与「收尾复位」不许停在「决定不做」** —— 收尾动作本身也要做一次：日志点名是谁判的错、把页面交到它说得出地址的地方；改完用技能 `omitone-chaoxing-field-triage` 去现场量一轮，别拿沙盒绿当现场对。「还不知道」不许实现成「这一拍什么都不说」；新增分格时老那句地板日志留在「还没问到」与「读不出」两格；改「谁先说话」的顺序，定向跑只覆盖新格。(why §2)

15. **同一账号一次只许有一枚学习页** —— 换课必须是同一枚标签页内导航（`top.location.href = transfer`),`window.open` 式不成立；「落实下一门」只能串行。送回被顶走那枚的账落后台（`sessionStorage` 按 origin × 标签页隔离）：靶地址与计数按 `tabId` 记在 SW，页面走只读桥 `study_tab_state` 问（两头各带超时），不许加 `tabs` 权限。
    判据五格分开，都不许压成「这一页认不出课程结构」：能回去 / 别处占着不能抢 / 回去过两次就收手 / 这页不是插件带来的 / 问不出。(why §2)

16. **「这一页没资格说这句话」≠「这话不该存在」** —— 静音闸管住三条：(a) 判据两半，`_pageCouldHoldTaskList()` = 形状 或 网址；(b) 静音≠忘记，跨拍记账（`_searchEmptySince`）照旧要拨，闸只圈 `emitRuntimeLog`;(c) `study idle declined`（每 120 秒、带当前地址）不许被降噪轮顺手关掉。(why §2)

17. **「这一支拖不动」要先等区间长出来，不许当场下结论** —— `currentTime` 写到 `TimeRanges.seekable` 外是静默忽略；区间 ≠ 缓冲，别拿 `buffered` 当上限。`_seekableCovers()` 报 `not yet` / `empty` 先等，到点真拖一次；等待路径不许登记 `_seekTriedKeys`，闸门也不许自己写 `_seekRevertedKeys`;「等不到证据」不许实现成「这一拍什么都不说」(§2 #14)。
    先问卡片标语 `span.task-condition-text`（按这一支现拼，「在场但没那三个字」也合法），不许读成倍速或阈值的证据。`_readSiteSeekCondition()` 上爬 ≤4 层文档（`contains()` 不跨文档）；五格 `forbidden / silent / ambiguous / absent / unreadable` 各占一格，只 `forbidden` 算证据、只许减少动手（§2 #12)：挡下时不登记试拖键／回退键，每支媒体只问一次，一句 info 抄站点原话、`reason` 留空。
    课程格落 `sessionStorage['omitone:course-guard']`；三枚 `_COURSE_GUARD_*` 挂 app 上是真源，断言从页面读回比，不许写死。三条边界不许松：只许减少动手、不许当许可、不许伪造读数（倍速命中交 `0`，挡者由 `_rateLockedBy` 的 `'' / menu / course` 三格说）;`courseid` 与 `clazzid` 都空单占一格，数不清不许免动手。`_seekNoDragSource()` 按「行为证据 → 声明证据 → 课程策略」回 `'reverted' / 'banner' / 'course' / ''`，课程格最后；反证只有真拖成功、菜单量到高于 1x 的档。(why §2)

18. **同一件事有三个来源，比较前必须先收敛成一种写法** —— 规范形必须全序（大写、去空白、去重、排序、连接）；认不出来就交空串、绝不猜，且每一把尺都装；写入口与读出口两侧过同一把尺。闸门按「类型清单」串起来时，新增一型必须同步进那份清单；写反例进文档前先拿那几个输入真跑一次。「认得到第几枚字母」的上界从产出组合那一族读，别拿点击路径的正则字符类当上界；断言别写死字母，把数从源码读回再比。(why §2)

19. **拿「盘外档案」（浏览器历史 / 系统日志）做时间线取证，先证这条记录属于这一行** —— `visits` 外键是 `visits.url → urls.id`，不是 `v.id`；写成 `ON u.id = v.id` 不报错也不空表。落历史结论前先加「错 JOIN 不可能通过」的自证：每枚 url 的 `max(visit_time)` = `urls.last_visit_time`；时间戳超 JS 安全整数要 `CAST(… AS TEXT)` + `BigInt`。先证「档案属于这台浏览器」,「今天几行」要带量回的时刻。`visit_time` 是 1601 起算的 UTC 微秒、**本地 = 原生值 + 8 小时** → 拿独立已知的本地时刻标定，**两侧各一次**。
    「档案里没有 ≠ 没发生」，也不许换新 needle 当尺（`transition` 只有数字）；刷新唯一来源仍是日志环（`content bridge ready` 带 `href` + `doc = {at, id}`，读不出交 `-1`)，只答「哪一次执行」、不答「是谁按的刷新」,「那一窗没有刷新的行」是**读不出**(§2 #12)。`visited_links` 没有时间列、不许出窗口；跨口径读数不许比大小，只比同一表达式跑出的两份 json 的字段级差分。
    「站点改判」与「回滚旧快照」看两格计数对冲（`icon_yiwanc` −20 配 `catalog_jindu` +20)，机制只引站点页面上的完成条件原话，不要自己发明。长跑：有界轮次、每轮同口径复账；`hidden:true` 视频认，但只按 1x 认，未证最小化/整机休眠。(why §2)

20. **"0 条日志「有两种成因、方向相反 —— 先数轮次，再谈判据** —— `next-noop` 要先攒满 3 轮同一进度键（真源 `src/page/60-tasks-detect.js` 的 `noop.rounds`)。(a) 排时间戳：收尾日志到读日志之间攒没攒满 3 轮同键。(b) 现场读回 `memo`(`{key, rounds, notified}`):`rounds:0` + 键在变 = 正常前进，`rounds:0` + 键恒定才是」被自己清零「的死形；单格读数不能定性（§2 #12)。
    排除「旧构建」要两份产物各自证明：`page.js` 认 `OMITONE_CODE_REV`、`background.js` 只能比 SHA-256(§7.7)。缺席的证据不能当证据，详见技能 R22。(why §2)

21. **成对写给用户的那两个数字，拿其中一个当「这句是不是在说现在」的判据** —— 别把整族放宽（§5)。同一处写的 `M 项` 等于账本当前读数才认定它承诺现行基线，于是要求 `N` 等于代码数出来的数（历史句天然出界）。卫生检查那格：一对并排承诺都扫不到就**报红**，别打印通过。(why §2)

22. **数「某句话现场说了几次」前，先从源码 grep 回英文真名；命中行数 ≠ 调用次数** —— 真名靠 grep `emitRuntimeLog(`；与 #20 是两种 0 条（#20 要等，本条要改探针）。needle 写错三成因：① 名字是猜的；② `tools/field-logs.js --grep=` 是纯子串匹配，写成 `a|b` 永不命中（按词表筛就二次过滤，或一词一发）;③ 把枚举值当位标记（位测先数取值域）。命中数读错另两种：数进工具自己的回显（恒多 1)、拿印出行数当命中数；判据取 `--json` 的 `hits` / `ringTotal` / `echoed`，读不到环是 `-1` 与 `null`,「不知道」不许读成 0 命中；散文口径只读「命中 N 条」并说清是环内。
    「命中 15 行」≠"15 处调用「（多数是注释）;**日志名对上 ≠ 成因对上**，定性要把那一发的 meta 整份读回，未观察不许写成已证否。`toISOString().slice(11,19)` 印的是 UTC 当本地，引任何时刻先问」哪台钟「。(why §2)

23. **「同一份配置的指纹」三处必须同一基准 —— 谁补了默认值谁就永远对不上** —— 后台与内容脚本指纹原始存档快照，弹窗若算 `{ ...DEFAULTS, ...存储 }` 则新用户两边恒不等 → 竞争闸一律回 `stale_config`。两侧基准必须是同一份字节；写入口有 `DEFAULTS` 参与时读回的快照单独存一格，`load()` 与 `patchConfig` 两条成功路径都要写。不许为了测试绿放宽后台竞争闸；这一族必须有「新用户那一格」。(why §2)

24. **测试台的残留要跑完就清，「可手动删除」不算交付** —— 三层：跑完自动清（runner 收尾 `sweepE2eProfiles()`)、手工入口（`npm run clean:profiles`)、闸（`npm run check` 第 33 号闸 + `--selftest` 逐闸对照）；真源 `tools/clean-e2e-profiles.js`。清理不许顶掉验收结论：`finally` 里调用，任何情况都不抛、自带超时（§2 #2)。「跳过」与「没删」必须分开报：干跑、在跑、带登录态三种「没动」各占一格并印数量；四道闸口径见 §7.8 / §7.9。(why §2)

25. **「内存里那本账」活不过一次 service worker 回收 —— 跨事件的账要落 `chrome.storage.session`，落笔前先补账** —— SW 空闲约 30 秒就回收。账落 `session`(`local` 是用户存档与 API Key，不该被事务记账写脏）；写之前先把盘上那份读回合并（时间新者胜 + 条数上限照旧生效）。
    读不回账不许塌进「这一页压根没刷过课」：单独一格 `memory-unreadable`，页面那侧落 `unknown`，不导航（§2 #15)、地板日志照旧留话；写侧那格是「干脆不写」。补账排在落盘之前，判据要能读出这一发写没写（`storageSet` 次数增量）。(why §2)

26. **「这条修复该装在哪一格」要由现场读数选，不许由方法名的直觉选** —— 别装进上游必先 `return` 的格子。落点写成「哪一格现场真被走到」的证据：读回 `loopId` / `note` / `_checkInterval` / `tickEpoch` 分开谁认领这一拍。两种页形各要一处（`60-tasks-detect.js` 的 `ocs-runner-active-job` 与 `62-tasks-run.js` 的 `ocs-style-active-job`)，别写成两份逻辑。补句柄的助手自带「已经有句柄就不动」那道门（§2 #13)。(why §2)

27. **讨论任务点不能用新标签页发帖；`window.name` 在 groupweb 上会被站点覆盖** —— 讨论页必须当前标签页打开（发完 `history.back()` 或回程网址回学习页），不许再优先 `window.open`。跨页回执走网址参数：打开带 `omitoneKey` / `omitoneReturn`，回来带 `omitoneDisc=ok|failed`;`window.name` 只兜底。重试次数只在实际打开话题页时记（`_tryDiscussionTask` 真正导航前），失败收口只读计数、不自增。
    兜底入口 `_findDiscussionEntry` 必须拒绝 `topicList` / `topiclist` / `topic_list`;`isFinished` 仍 `false` 而回复真在话题页落地时记 `ok|` 并补发 `{opType:"completeTopic"}`（站点没回 `true` 只说明没记，不许当成「没发出去」永久按住）。(why §2)

28. **平台的「下一节」会整组跳过小节，nextUnit 必须先按目录找最前面那条未完成** —— 点 `#prevNextFocusNext` 前先扫目录 `.posCatalog_select`，取第一条 `input.jobUnfinishCount > 0` 且没有 `.icon_Completed` 的小节，点它自己的 `.posCatalog_name[onclick*="getTeacherAjax"]`；找不到才回落到平台 next。必须从目录最前面找、不是从当前节往后；只认 `jobUnfinishCount > 0`（已关闭/锁住的小节没有这个计数，不能当目标）。(why §2)

## 3. 改完的固定动作

1. **`npm test` 全绿**（清单见 §1）；动了答题链路 / 抠题 / 媒体 / 任务点调度再跑 `npm run e2e`。
   **新增的秒级套件必须挂进 `npm test`**（尺名「独立套件挂载」）。
   **改了 `src/page/` 的片段先跑 `npm run concat`** —— 根目录 `page.js` 才是浏览器加载那份
   （尺：`page.js 与 src/page/ 一致`）。
2. **同步版本号五处** —— `manifest.json`、`popup/popup.html`、`content.js` 状态面板品牌位、`package.json`、
   `README.md` 顶部「版本」徽章；漏一处 `npm run check` 直接报错。
3. `edge://extensions` 重新加载 + **刷新学习通页面（F5）**。
   - 这一步**量得到**：`npm run field-bridge`（只读，一条消息都不发）把 **等 / F5 / 重装 / 来错页 / 读不出**
     五格分开说，`verdict=invalidated` = 只重载扩展没 F5；坐实才加 `--wake`（多发**一条** ping）。
     ⚠️ **`worker 目标不在列表` 单独永不等于桥断**（MV3 约 30 秒回收 SW）；**「读不出」不许塌进任何一格**。
4. `git diff` 通读一遍；改同一文件的多个位置必须**串行**，每次改完 grep 回读确认落盘。用一次性脚本批量改
   文件会「报成功、结果不对」，坑逐条实测在 `docs/AGENTS-why.md` §3（CRLF 锚点、`.join('\n')`、中文引号、
   内联补丁吃转义、`node -e "…"` 后跟 `$变量`）。判据三条：① 命令**落成脚本文件再跑**（路径交给
   `path.join`）；② 动手前 `git status --porcelain` 干净 + 已提交；③ 改完先量字节数（`git diff --numstat`
   里 `0 N`）。
5. **提交信息只写一行主题，不要写正文** —— 主题 **≤ 30 字**、不加 `chore:` / `docs:` 前缀；「为什么这么做」
   写进 `CHANGELOG.md`。主题用「用户能看见的症状」当主语。`tools/github-release.js` 的 `push` 从
   `--message-file` 读信息，写一行就够。
6. **Release 说明写给「用户」，不写「过程」** —— 写清 **这版修了什么 · 有没有影响我 · 怎么升级**；
   正式版那一页 **600~800 字足够**。

   | | |
   | --- | --- |
   | ✅ 写 | 用户看得见的**症状** · **影响范围** · **升级方式**（解压覆盖 → 重新加载 → F5） |
   | ❌ 不写 | 内部函数名 / 字段名 · 代码与 diff · **调试过程** · **测试数字** · 对话相关措辞 · **自我更正 / 踩坑叙事** |

   ⚠️ 预览版那一页不走这个体量：`release-notes-preview.md` 里**每一条就一行**，不加粗、不写转折长句、
   不写取证数字。⚠️ 旧条目不顺手重写（第 34 项 i 格拿预览说明当门面比对面）。
7. **不要为每一个小修复都发新版本** —— 修完 bug 先**并进当前版本的说明**：README「本版新增」写成一段合并
   说明、Release 页合并成一条 —— 改 `release-notes-<版本>.md` 源文件再 `npm run release -- notes vX.Y.Z`
   推上去（**不要**临时 curl `PATCH` 线上），然后跑 `npm run check` + `npm test`。**硬标准：一次只修了
   不到五条 bug，不升版本号。** 合并说明 ≠ 忘了附件：改动影响用户下载到的东西时必须 `npm run build`
   （改过说明书先 `npm run manual`）再 `npm run release -- replace-asset vX.Y.Z`。
   ⚠️ **两个附件是两个东西**：`page.js` / `content.js` / `libs/` / `resources/` 打进 **`omitone.zip`**；
   `使用说明.pdf`（上传名 `Omitone-manual.pdf`）是独立附件、**不在 zip 里**；判重按 sha256（同 `verify`）。
   ⚠️ `npm run build` 不许跳过，也别指望 `verify` 替你发现；看到那条红就重跑 `npm run build` +
   `replace-asset`，**别改判据**；**`verify` 不是可选项**。
8. **发布线：稳定版在 `main`（当前 1.3.2）已冻结；实验支线 `exp/1.3.3` 继续维护，预览通道在发** ——
   **已经转正的那一版不再追加改动** —— 不再往 `v1.3.2` 并修复，也不再换它的 `omitone.zip` 与说明书附件；
   每轮收口的改动只进支线与预览包。
   **但实验版不许被孤立**：每轮把 `main` 合进 `exp/1.3.3`，并把 `version` / `version_name` 保持在实验支线自己的版本
   稳定版的 experimental（当前 **1.3.3 experimental**，不另升号）。预览包**每轮收口都发**（§1.1 六件套
   第 ⑥ 件）：`build` → `release -- preview` → `release -- verify preview`。
   稳定批次（转正那一次）照常 `npm test` + 全量 e2e 后推 `main`；实验支线同一批也要跑至少定向套件并 `npm run build`。
   `manifest.json` 的 `version_name` 带 `experimental`（`tools/build.js` 拼构建戳**会保留**它），`version`
   仍写纯三段号 —— 版本一致性与门面都跟 `version` 走。
   - **给人看的那一页（README / 说明书 / Release 说明）写在 `main` 上、只写那一份**：门面三行 = 稳定版那
     两条链接 + 一小条 🧪 预览入口（`releases/download/preview/omitone-preview.zip`，与永久直链**互不顶替**）
     + 一句「实验版可能把你正在刷的课弄坏」。**支线那份 README 顶部是一句指针，不是第二份门面**；这条线上
     别润人类向措辞，并回时顶部那段**取 `main` 侧**、只并技术章节；第 34 项按通道取对文本：**支线上再抄
     一遍门面就红**。
   - **这条线上跑 `npm run release -- release` / `replace-asset` 会被当场挡下** —— 真源
     [`tools/channel-gate.js`](tools/channel-gate.js)（**联网之前**问一次：`version_name` 带 `experimental`
     就打印出口并退出非 0）；`verify`（§3.7 必跑的只读核验）、`notes`、`push` 不受影响，`preview` 反过来
     **只在支线上打得开**；也不许「合回 `main` 就算发了」。
   - ⚠️ **职责边界：发预览包归我、转正归他** —— 发预览包**不许问、不许攒**，六件套全绿后同一轮内发，并把
     「verify 跑过、附件摘要与磁盘对上」写进 CHANGELOG。转正（去 `version_name` 的 `experimental`、草稿并回
     `main` 门面、发正式版、换 `omitone.zip` 与说明书两个附件）**只在用户明确说了之后做**，唯一出口是
     **现场串行刷完剩下的课 + 用同一口径复账一轮进度没有被事后收回**。
   - 机检是 `npm run check` 第 34 项：**闸自带 20 格**逐格对照、各格独立承重（含「发布线不许被挡」两格
     反向对照、`prerelease`、门面按通道取文本、k 格口径跨页一致、门面逐轮登记）。⚠️ 改闸加格时把
     `AGENTS.md` / `HANDOVER.md` / `tools/README.md` 三处手抄的格数一起改。
   - ⚠️ 支线版本号一升，`docs/manual.html` 的界面字样跟着变而线上 PDF 是旧的：`npm run manual` 重出的
     **只留在工作区**，不许单独上传（第 7 条「两个附件是两个东西」）。
   - **推送口径**：这轮该跑的都绿了、断言与文档计数也回填了，就**直接推** —— 支线推 `exp/1.3.3`，门面推 `main`。
     ⚠️ 那个号是手抄的，有尺对着（`npm run check` 第 41 项，真源 `tools/audit-release-line-claims.js`）：
     切支线没改这里就当场红；同一项还扫身份句（大于 `main` 那一版写成正式版）与冻结口径（与本节反着说）
     两面，都点名到 `文件:行号`，引述句只登记不判；冻结口径没有布尔开关，尺读 §3.8 开头那节的**形状**，
     两种读不出各自单独红（§2 #12）。
     - **`main` 只动 `README.md`，代码文件一个都不改**；每轮在门面补**一两句预览版更新**（反复改那一页
       不算「门面大改」）；**预览版完成一轮就推一轮**，别攒着。
     - **只有转正那一次才动门面其余部分**：README 全量重写、`docs/manual.html` 与重出的 `使用说明.pdf`、
       版本号五处、tag 与那两个正式附件 —— 照第 6、7 条走，别混着做。
     ⚠️ 切分支推之前先看 `git status --porcelain`；有未提交的改动就别切（§1.0）。
     ⚠️ **门面逐轮是一行要写的账，不是自觉**（第 34 项 i 格）：每轮在 `CHANGELOG.md` 自己那一节标题下写
     `- **门面**：`，反引号包住门面那一页**真取得到的一句原话**（短到谁都凑得上的不算），或写
     `不用补（一句理由）`；取不回来 vs 有片段要分开，不许塌进「不用补」（§2 #12）。同一项 i2 格数
     **台账断档**：别的页写了这一轮，`CHANGELOG.md` 就得有 `### 批次 N`，⛔ 不拿连续整数硬推。
     ⚠️ 推完**从远端读回来比一次**（`git ls-remote origin <分支>` 与本地 sha 逐字相同），只看退出码不算（§7.3）。

---

## 4. 验证清单

- [ ] `npm test` 全绿
- [ ] 动了真实浏览器行为 → `npm run e2e` 全绿
- [ ] 改了 `src/page/` 的片段 → **跑过 `npm run concat`**，且 `npm run concat:check` 通过
- [ ] **方法搬片段 / 改名 → 同步那个片段的头部注释**（序号 + 「本段的方法」清单，第 15 项核对）；
      `src/page/README.md` 那行「*N 行 / M 方法*」必然过期，第 26 项（真源 `tools/audit-slice-stats.js`）
      逐段核它和合计句 —— **要改文档，不许改判据**
- [ ] **改过界面字样（面板徽标 / 弹窗顶部 / 任务种类词 / 弹窗开关名 / 白名单按钮名）→ 说明书必须跟着改**：
      第 27 项（真源 `tools/audit-manual-ui-labels.js`）要求每个字样出现在 `docs/manual.html` 可见正文里；
      新按钮 id 写进 `TAUGHT_BUTTON_IDS`（读不出字当场报红，不许全列）；新任务种类 → `jobKindLabel`
      要有中文取值；
      新弹窗开关 → 说明书必须教它的名字（审计枚数与 `role="switch"` 根数**逐枚相等**）
- [ ] **新增「面板会发的、名字带中文」的日志名 → 说明书 §7 那张表必须教它**：尺在第 32 项**反向那一格**
      （真源 `tools/audit-manual-log-names.js` 的 `reverseAudit()`）；写进 `<code>` 才算教过；改完
      `docs/manual.html` 要走下面那一格
- [ ] **改过 `docs/manual.html` → 当场 `npm run manual` 重出 pdf，再看 `README.md` 那句页数要不要同步**
      （改页数会被用户入口守卫点名，照它改数、别改判据）；pdf 是独立附件（`Omitone-manual.pdf`）、
      **不在 `omitone.zip` 里**，两个附件别混（§3.7）
- [ ] **改过「对用户承诺的数字」（换课上限 / 封顶次数 / 冷却时长）→ 用户看得见的每一页都要改，而且要有闸**：
      第 30 项（真源 `tools/audit-switch-budget.js`）从代码读真源数，逐个核 README / HANDOVER / 说明书 /
      Release 说明；旧数别照抄进这几页，`CHANGELOG.md` 的数按史实不回改。同一族还有倍速问价、弹题问价
      （**天生两档数**）、e2e 夹具页数几把尺，各钉自己的真源、改哪族别动另一族；通用规矩：掩码函数只许
      一份（同一个 `maskInvisible`）、口径只认本族（跨族各留一枚阴性对照）、格数由那一号闸当场真跑
      读回来；再立数字承诺照这手法，**别新开项号**
- [ ] 版本号五处已同步（§3.2）
- [ ] 改动涉及的页面路径手动跑过（视频 / 答题 / 验证码 / 讨论）
- [ ] **新增的断言做过反向验证**（临时造一个已知错误，确认抓得住）
- [ ] **发版时**：README「本版新增」已更新到当前版本且**用户向**，Release 说明按 §3.6 写（症状 / 影响 /
      升级方式，600~800 字，不写调试过程）
- [ ] **README 的体积 / 行数声明与实际对得上**：体积由第 5 项「用户入口守卫」核（真源
      `tools/audit-readme-size.js`），对 `npm run build` 那份 `dist/omitone-<版本>.zip` 的**中央目录逐条目
      解压字节**重算（不是磁盘目录、不是 `du`），按通道把门面一起量；行数/方法数仍对 `wc -l page.js`
      （片段侧由第 15/26 项看住）。新增打包件要在账本加行；没有 zip / 量不出 / 门面读不到 / 一行都没扫到
      各占一格，不许压成通过（§2 #12）
- [ ] **跑过 `npm run e2e` / 沙盒 / 探针之后，临时 profile 已经收了**：收尾自动清（§7.9），「没跑成」或
      「超时」就手工补 `npm run clean:profiles`，不确定还有几枚先 `npm run clean:profiles:dry`；这把尺
      **不碰** `.workbuddy/` 那三台命名 profile，现场那台（CDP 9334）更不许动（§7.8 表）
- [ ] 没有留下临时文件、探测脚本、调试 `console.log` 洪水

只改提示词：至少跑 `npm run bench` 确认 token 没反弹、题干选项没被压掉。
改了 `content.js` 答题链路：必须跑 `npm run itest`。
（现场叙述见 [`docs/AGENTS-why.md`](docs/AGENTS-why.md) §3、§4 那一节）

## 5. 加测试时的自问

搬走的叙述与论证按原行号逐字存档在 [`docs/AGENTS-why.md`](docs/AGENTS-why.md) §5，复原按行号回读。

- 断言**失败会不会误报**？先塞一个已知错误验证它抓得到；断**行为**、别断实现细节。
- 失败信息**够不够定位**？宁可多打细节、别只交一个 `false`；端到端发现的问题，**回归尽量下沉到集成层**。
- ⚠️ **反向验证先想这条断言还有没有别的保护在兜底**：**一处注入只对应一条断言**，「改坏没人报警」先怀疑覆盖不全；**两层各独立承重不许两层一起摘**：一次只摘一层、另一层保留并把它污染的状态钉成确定值，另补一条把第一层排除掉的场景；「预期红的没红」先问那条路径上哪个输入还是随机的。
- ⚠️ **「已还原」必须覆盖『被加载的那一份』、不只被注入的那一份**；基线在**注入之前**捕获（含构建产物）。
  动过构建输入 → 再 concat + 产物与注入前基线逐字节比 + 收尾 grep 注入标记；「整套复跑」用 mtime 判覆盖到哪轮：日志必须晚于最后一次写输入。
  needle 自己出现在「标记 0 处」那句自述里 → **把排除写进命令**（`git grep -l REV97 -- ':!CHANGELOG.md'`）。
  `inject()` 前先断言盘上无 marker；`restore()` 每次都真写并读回比对、不许一次性开关；「通过」只能在还原被证明后打印；还原不许只写在 `finally`（`process.exit()` 不跑 `finally` → 报错出口里就地还原），错误出口判据不许递归回同一个 `fail()`；还原以盘上基线为准、内存只兜底。
  `cmd > log 2>&1; echo EXIT=$?` → 那句 `echo` 要追进同一份日志；脚本自己占锁（锁写 pid、pid 活着就拒启），一次只起一轮。
  清单写到备份目录之外、捕获时大小写不敏感查重落点；还原前先验基线自己的形状。
  拿 `git show HEAD:<文件>` 当尺必须先归一换行再比（正解 `replace(/\r\n/g,'\n')` 或 `tr -d '\r'` 后比 sha256；`split('\r').join('\n')` 错）；换行当场量，还原权威是捕获那份。
  读到 `账本比源码旧` 先跑 `git ls-files --eol <文件>`（`i/lf w/crlf` 即这一族）、不许放宽指纹尺压绿。
  否定性结论落笔前先 `ls .workbuddy/*<批次号>*` 数本轮做过几刀；错判那句留着、旁边补一句更正。
- ⚠️ **跑测试那层自己也在写共享文件**：中途 `process.exit`／少跑断言的 runner 写下的账也算共享状态 → 那本账一起捕获、每轮还原，收尾拿账里的数与文档承诺比一次；被闸门挡住的断言单独放 `absent` 栏、不许混进 `keepGreen`。
- ⚠️ **「注入落盘」≠「注入生效」：判据要跑被注入的那条命令本身**：注入后先 grep 那处改动或 `git diff` 确认真下落盘再解读；注入标记一律挂在自己的注释行尾（别拼在被验内容行尾；`.gitignore` 一行里的 `#` 不是注释，详见 §7.10），裸表达式 = 测试台自杀；跑不回预期行为就当「注入没生效」作废这一刀；同轮补进驱动脚本：基线落盘、干净树先跑一趟（交出总账且 0 条红才许注入）、越界红按「干净树没有的红」判。
- ⚠️ **`&&` 链／管道在第一步失败时静默断掉**：反向验证前先确认前置条件成立、输出里有注入那一步的日志（取 EXIT 那格见 §1.05）。
- ⚠️ **`omitone-sandbox.cjs --filter` 先跑完整批基线、任一条非 0 就 reject → 浏览器场景一条不跑**：解析末尾 `SANDBOX_REPORT`，断 `report.scenarios.length > 0` 且 `report.assertions > 0`；「没跑」只能由 `scenarios.length === 0` 给出、别用 `!report.error` 分它。
- ⚠️ **注入脚本的写法**：`from` 与 `to` 必须互不包含（事先断言互不为子串、落盘检查用 `indexOf(to) >= 0`）；`background-test.js` fail-fast → 验两条就做两处注入，`integration-test.js` → 两种 runner 的失败名解析分开写。
- ⚠️ **断言「绿」有两种：走到了、根本没走到那一层：「红 0 条」第一嫌疑人是没跑到**：先在断言里打印中间量证明走到了，再补一条真会走到那一层的形状才算覆盖。
  `concat()` 后立刻 `node --check page.js`；红得比预期多先读日志找 `ReferenceError`。
  注入清单收尾问一句：有没有哪格只测了「拿到之后算错」、没测「根本没拿到」。
  测试台自己那发会抛的 guardrail → 预期写 `abortWith` + 抛后的格子全进 `mustAbortAfter`，并先问总账交没交；绕过真源那一发若先撞死在别的格子上 → 单开一刀只顶它自己。
- ⚠️ **几道闸串在一个判据上：只读「事情没发生」分不清谁挡的** → 让「为什么没做」变成读得回来的值、断言按名字点名哪一道；等待用页面登记的截止时刻、别猜毫秒；单独破归因通道那一刀应当红。
- ⚠️ **e2e 里断言日志必须等一拍再读缓冲**：`Promise.resolve(...).then(() => setTimeout(read, 300))`，断言带 `seen:got.length`。
- ⚠️ **夹具必须自己钉住依赖的共享状态**：前提按「哪个动作被调了几次」归因、不按「本来没有」归因；每场景自己 `writeConfig(...)` + 赋 `app.configs` + 清相关计数。
  `xxtRunning` 每页加载自动续跑 → 动手前先把自启那一支的循环按掉；清理要成套（循环 + 定时器 + 那本账每个键）并写成「这一页只有本场景在动」的前提断言；定向跑绿、全量跑红 = 先怀疑共享状态。
- ⚠️ **生产新增一条「读某个字段」的判据 = 一次全夹具审计**：新旧场景都按现场值钉住该字段并在夹具自证里量回来，再把「摘掉打桩」当一次反向验证；这类红先问「这字段在夹具里是谁钉的」。
- ⚠️ **夹具要像现场、不像实现**：修复要在夹具上造出现场那种形状并加一条夹具自证；有分歧跑 `npm run field-shape` 量一遍；量不出的形状就是无效沙盒 → 改夹具、别改断言迁就它。
- ⚠️ **弹窗类场景等 `readyState==="complete"`、不是 `getElementById` 拿到元素**：跨 `reload()` 的轮询一律带 readyState，断言里把「点击有没有走进应用」记成中间量。
- ⚠️ **量测类断言**：采样窗口必须大于被测的那个超时（写探针前先说出被测数：超时／等待上限，窗口至少 1.5 倍）；弱断言收紧成实值前先跑一次量实际值、同一轮就要跑。
- ⚠️ **场景取舍**：用被测字段筛出条目再断该字段是第四类假绿 → 取证按**名字**指向那一格、逐格钉，并补一条「这一支真走到了」的前置；删「重叠」检测要有判据、别按方法名集合的真子集删场景 —— 须同时满足**同一生产分支 + 同一层 + 同一夹具形状**。
- ⚠️ **浏览器自己维护的状态在页面世界打不了桩给内容脚本**（world 隔离；同理 `:hover`、真焦点）→ 只能造真场景并断前提，再配一条不切后台的对照。
  `document.hidden` 跨窗口激活无效 → 三道自证：核对候选标签与这一页 `windowId` 相同 → 激活 → 轮询到 `hidden===true` → 收尾轮询回 false；抖动靠「整趟重来（带上限）」吸收、别把断言改松。
  启动参数 `--disable-features=CalculateNativeWinOcclusion`；开关写进 `omitone-sandbox.cjs` 的 `launchEdge` 与 `tools/browser-e2e.js` 的 spawn：**两处成对、别只改一处**。
- ⚠️ **注入必须改到「真实状态」**：写注入前说出它破坏哪个动作／状态；避开两种空转 —— 改兜底默认值（夹具已显式设值时从不生效）、把补救插在同函数更早的 `return` 之前；兜底用脚本自断「至少动掉一行真代码」（去注释行后 from/to 逐行比对）。
- ⚠️ **桩打在「动作」上、别把整句生产方法换成计数器**：下界是那个会把页面带走的 API、不是含它的那句方法；断言不许依赖 runner 的导航深度／窗口位置／profile，那些数一律从页面读回来再比。
- ⚠️ **同一条表达不许同时出现在 if 的两个分支里**：写完复合谓词把括号补齐再读一遍，`a && b || a && !b` 就是恒真。
- ⚠️ **两个测试台有「字面耦合」时，改一侧尾部必须让另一侧量得到**：往被切片／`require`／`eval` 的文件加代码 → 另一侧补一条静态自证（锚点顶格唯一、前缀无裸 `process.argv`、分支以 `process.exit(` 收尾）并挂进 `npm run check`；守卫的 spawn 一律带 `timeout`，EBUSY 与 ETIMEDOUT 分开报。
- ⚠️ **阴性对照必须含「不许误报」那一格**：负向判据先摘掉注释与字符串体再匹配，并固定加一支「只在注释里提及、必须 0 条」的对照注入；接线类锚点要紧到会红（`indexOf('scanFixture(')` 改成带完整实参那一串才测到调用点）。
- ⚠️ **「按行」算结构一定在同行闭合的形状上出错** → 深度在命中点当下那一列算（逐字符走、在处理该字符之前判定）；同族：`catch` / `finally` 体不是保护、剥注释/字符串每行必须剥成等长、每处命中回原文核对那一列，不过就作废（退出码 2）。
- ⚠️ **反向验证判「红没红」要按块采、不能只挑带 `[FAIL]` 的那行**：从 `[FAIL]` 行起把后续缩进续行收进同一条再 needle，needle 同时含「标题串 + 位置串」。
  块边界五环：① 下一个红头处断开；② 按**缩进深度**判头（头 = 与红头等深、续行 = 严格更深）；③ 收进块的行要让游标跨过（`i = j - 1`）；④ 整表红传上来那一刀，`mustRed` 只写闸门 echoed 的「第 N 格」、格数交给 `expectCells`、两栏不许合并；⑤ `--json` 从第一个 `{` 取到最后一个 `}` 整段 parse，parse 不出就明说「探针读不出」、不许塌进「注入没生效」；定性靠一次性只读探针逐块打印。
- ⚠️ **needle 分「该红的」与「不该红的」只能落在断言名那一截、不能拿整块比**：`block.split(' → ')[0]` 之后再 needle；同写 `mustRed` 与 `mustGreen` 首跑就拿「条数」与「越界判定」互查；一条闸有两种红头时归属用**任一命中**认：`ownItem`（认红头）与 `mustRed`（认断言名）分两栏，再补一条整轮条数上限兜住越界。
- ⚠️ **断言名里不许出现 ` → `**：清单用中文逗号／顿号写，箭头只留给「名字 → 取证」。
- ⚠️ **计数与预期都不许是拍的**：「静态数到几个 `check(`」与「计数账涨了几条」可不等，但差额要点名到那一句（合法成因只有循环／多页跑多次、多一场共用一次公共自证）→ 按名字对回全量日志，数得拢就把机制写进台账，数不拢按 §2 #12 单独占一格、不许把差额压进任何一边；「预期红几条」写成语义判据、条数只留下限，说得出从盘上量回来才许改预期。
- ⚠️ **断言里每个数都要说得出它从页面／存储读回来**；同一个数既当夹具常量又当断言实参就是危险信号，但**不要**为消除重复把生产用的窗口灌给断言。
- ⚠️ **放宽一把尺（正则、词表、口径）前先用只读探针量出「放宽后新增哪些命中、其中几条当场会红」**：量过才知该换判据（§2 #21）、不是把尺调松，那两个数要抄进 CHANGELOG。
- ⚠️ **「整行替换」改一条多行 bullet 会把旧续行留在原地** → 把续行一起纳入锚点（起点终点各按内容断言唯一、整段 splice），改完把整段读回来打印。
- ⚠️ **给「文档数字对账」这类尺写说明时，那句说明自己就在被扫的文档里**：① 反例照抄进正文 = 新增一条断言 → 说明要用它教的写法写，改完任何数字表述一律重跑闸；② 承诺尺必须排掉叙述形状、排掉后要自证不越界；③ 「扫到 N 处」这类自指读数只印不钉，要钉就钉「逐处同数」+「一处都扫不到就红」。
- ⚠️ **对端／子代理交回的「文件：行号 + 函数名」，落进任何判据前自己复量一遍**：行号用带磁盘行号的 Read／`grep -n` 坐实、函数名用 `grep -rn` 坐实；「我也量过、也是这个数」不能当复核，要交出处（命令 + 文件：行号）。
- ⚠️ **台账写死的「文件：行号」指针会烂**（从批次 313 起有机器尺：`npm run check` 第 43 项、真源 `tools/audit-live-pointers.js`）：`--selftest` 逐格对照、格数从它打印那行读回（文档不抄）；只判代码文件的裸行号、文档互指的号不判；写指针**要么指出口**（「号现读 `grep -n <真名> <文件>`」「号不写死」）、**要么写成历史句**（带「当时」「按史实」「已作废」等掩码）。
- ⚠️ **静态 grep 方法体时注释照样进证据：落进断言的只能是代码**：拼函数那一路仍拿原文、别把代码一起剥了；给「剥」补一条自证（剥完行数不变、几句真代码仍在原处、上界仍读得出），反向验证就摘掉「剥」这一步；注释里别原样抄别处字面量，要指出处就指「哪个文件的哪一句」。
- ⚠️ **剥注释只有一把尺：真源 `tools/strip-comments.js`、尺是 `npm run check` 第 45 项**。两档口径不可互换：`strip`（JS，认正则字面量）与 `stripCss`（CSS / HTML，不认 `//`）；新写副本只有两条出路：**薄委托真源**，或进第 45 项 `EXEMPT`（按「文件 + 名字 + 理由」逐条留名、不靠行号，口径同第 43 项）；取不到真源时要说话或直接抛，**静默换一把尺比抛出来贵**（§2 #12）。
- ⚠️ **断言名字里的清单要和谓词一一对应**：加半句名字就得补半句谓词，删谓词时把名字一起删干净。
- ⚠️ **e2e 里手动驱动 `_runTick()` 必须先补 `run()` 开头那发 `_resetRuntimeState()`**：版本闸拿 `_runtimeVersion` 当退出条件。
  取证读数不许用 `Number(x || 0)` 把「未初始化」洗成合法值（拿不到写明显非法的哨兵值）；时间戳钉不住时先 burn 一次识别再钉；摘掉上游那格时受影响的邻居合法地跟着红 → 预期表要把这类邻居列进 `mustRed`。
- ⚠️ **拼给字符串再交给页面执行的那类脚本有静态解析闸**（`npm run check` 第 28 条、真源 `tools/e2e-expr-guard.js`）：新增或改动先单独跑一次那个守卫再跑全量；它只折纯字面串、含变量的一律计入 `skipped` → 别把「0 条问题」读成「全都干净」。
- ⚠️ **要跑真实浏览器的反向验证不许走 `omitone-sandbox.cjs --filter`；正解 `OMITONE_E2E_FILTER=<场景子串> node tools/browser-e2e.js`**：注入只挂集成层的就不起浏览器；起了就必须断言筛选场景数 `N > 0`，并单独认出「测试异常终止」。
- ⚠️ **注入按「只破那一格」写、预期表按「谁在读这一栏」写**：① 一处注入只动一个比较符，把它不该碰的断言名写进 `keepGreen` 要求照旧绿；驱动脚本要 runner 自己交出总账（没有就说「没跑到」、别拿红条数当结论）；裸读 `arr[i].x` 的那几处补上「这一发真存在」的断言。
  ② 写预期表前先 `grep -n "<那道闸的真名>" tools/integration-test.js`，命中几格就预期几格红、条数必须等于本轮声明的邻居数（漏填合法受影响的邻居 = 误判成注入越界）；③ 加断言那一轮要把旧注入轮的预期表整张重算。
- ⚠️ **注入删掉的那个字面量可能正是另一格当判据用的读数：动手前先问「断言层从源码读了哪些数」** —— 把同轮断言从生产源码读回的字面量（预算／上限／毫秒数）列一遍，要摘的那半截只许落在它们旁边而不是身上；摘完回读 `git diff` 看动的是判据分支还是常数。
- ⚠️ **取证串与 needle 表**：取证用的那个字符串不许同时是被 needle 比对的那个 → 在页面里把「完整原话含不含 needle」算成一个布尔读回来、截断那份只用来打印取证；`mustRed` 与 `mustNot` 每一支 needle 都要先 `grep -cF` 回真源数到 ≥1：改 `mustNot` 后当场 `grep -cF` 新短语（数到 0 就是写错）、并挑只在别的格子里出现的长短语。
  按行替换前先数锚点命中行数 → 先定位唯一的外层函数签名再进函数体找那行，判据写成「命中那行等于新行 + 标记数恰为 1"、而不是要求旧行必须消失。
- ⚠️ **两族量完误报／假红面后决定不立机器尺、改走动手规程**：「判据自指 = 永远绿的空尺」（批次 315 / 队列 #118）**不许做成 presence 尺**、**立新尺自带「一处都没扫到就单独说话」那格**并写成新闸的默认纪律、**判空尺按名字问它「0 命中时说什么」**，两维都读不硬就不许参与红绿（§2 #12），规程见 §7.11；「文里引到的路径在不在盘上」（批次 316 / 队列 #119）**不许做成横切 presence 尺**，证某条引用是死的就按名字手工核那一条：`ls <路径>` 问现在、`git log --all --name-only` 问历史。
- ⚠️ **给文档立尺时取证窗按「节标题」切、不按「短语第一次命中 + 定长字符窗」**；判据六条：锚点收成唯一一枚节标题常数、命中必须在行首、标题串后紧跟的不是数字、窗 = 该标题到下一枚同级标题、同一项多处读同一节共用同一份切片、「那一节取不到」单独占一格、不许塌进「那一节里没写东西」（§2 #12）。
  每道闸各配「摘掉它」+「红来自成因」两刀对照：摘守卫前先把诱饵改转述／改名，红 0 条。
- ⚠️ **注入轮「顺手改文档」会污染本轮自己的读数**：被闸门扫的文件（`CHANGELOG.md` / `release-notes-*.md` / `tools/README.md` / 门面那一页）都是共享状态，注入期间一个字都不改；红名出现与本轮注入无关的闸门，先问「这一趟跑的时候谁动过盘」，复跑一趟才算证据、错的那趟日志留着当史实。

## 6. 关于 `legacy/`

`legacy/background-core.js` 是**死代码**，不加载，也不要接回去
（原因见 `legacy/README.md`：缺 `alarms` 权限 + 会造出第三份提示词分叉）。
打包脚本会排除整个 `legacy/`。

---





## 7. 环境地雷（本仓库真实踩过，代价很高）

（现场叙述见 [`docs/AGENTS-why.md`](docs/AGENTS-why.md) §7）

### 7.1 **不要用 `git stash`**

- 比基线用 `git diff` 读，或 `git worktree`/复制目录
- 多发改动前先**提交**或整目录备份（`robocopy`），再动手
- 恢复只剩 `git init` + 重提当前快照 —— **勤提交是唯一兜底**

### 7.2 换 shell 会让 `npm run e2e` 全线失败 —— 但错不在扩展

打包扩展 ID = `SHA256(目录绝对路径, UTF-16LE)`，大小写敏感（Git Bash cwd 下 `__dirname` 盘符变小写 → 哈希错开）。判据：跑 `npm run e2e` 先看 `扩展 ID:` 那一行再怀疑代码。

### 7.3 `git push` 用不了 —— 但**不是网络问题，是缺凭据**

**push 能用，把令牌放进 URL 即可**:

```bash
TOKEN=$(cat ~/.omitone-release.ghtoken | tr -d '\r\n')
git -c credential.helper= push "https://x-access-token:${TOKEN}@github.com/TYT0807/Omitone.git" main
```

- ⛔ 绝不裸跑 `git push origin <分支>`（弹用户登录框，取消后报 `User cancelled dialog.`、退出码 128)；联网的 `push`/`ls-remote` 一律带 `-c credential.helper=` 与令牌 URL,`status`/`log`/`add`/`commit` 照旧裸跑；输出可能带令牌，需要就打码。
- 「连不上」是另一回事：先隔 20 秒重问几发，探活用真实端点；持续不可达且接受压掉历史才走 REST（用户级技能 `github-publish-via-api`)。
- ⛔ 别 `git push ... | sed ...` 再看管道退出码：那是 `sed` 的码，推送失败也显示「成功」(§5 管道吞退出码）。

#### ⚠️ 「先重试」这一手现在由发版脚本自己做

`api()` 对 `api.github.com` 的传输层抖动（`fetch failed`/`socket hang up`/TLS 握手之前就断）自己做退避重试：隔 20 秒、再 45 秒各一发（共三发）；逐格对照 `node tools/github-release.js retry-selftest`（接线在 `npm run check` 第 42 项）。边界：`404`/`403`/`401` 一个字都不重试；POST 永不重发已经发出去的那一发（只有「TLS 握手之前就没连上」才重发），用尽后抛的消息要点名「可能已在服务端生效，先只读查远端」；每一发都要说话。

#### ⚠️ 预览那一发的 tag 落在哪，要靠日志读回来，不是靠人脑补

`npm run release -- preview` 同时印「本地 HEAD」与「远端分支头」 → 四态 `match`/`reflow`（号不同树相同 = REST 提交被重新签名，合法）/`behind`/`unreadable`；后两态一律挡线，出口只有一句「先 push 再重跑 preview（本工具不会替你 push)",⛔ 不许自动替人 push。移动 tag 后要从线上再读一次，回读报错单独占一格。逐格对照 `node tools/github-release.js preview-selftest`（第 42 号闸的 f 格）。

#### ⚠️ 换附件必须**先传新、证到位了才删旧** —— 顺序倒了既不报错也不留日志

三个落点（`release`/`replace-asset`/`preview`）走同一枚 `swapAsset()`：传 `<原名>` + `.omitone-pending` → 等线上 `state` 转 `uploaded`（不靠上传响应）→ `DELETE` 旧附件 → `PATCH` 改名顶上 → 线上读回比一次；等不到 `uploaded` 就收手并说「旧附件照旧在位」，下一轮按摘要认暂存件续上。⛔ 不许先删后传，不许在 `swapAsset()` 之外另写一处删附件。逐格对照 `node tools/github-release.js swap-selftest`（第 42 号闸的 g 格；这一族不新开项号）。

#### 发版脚本 `tools/github-release.js`（`npm run release -- <子命令>`）

`push --message-file <文件> <文件...>`;`release <tag> --notes-file <文件>`（打 tag + 建 Release + 传两个附件）;`notes <tag>`（正文只从 `release-notes-<版本>.md` 读）;`verify <tag>`（发完必须跑：tag 指向、附件 state、下载直链、sha256、dist 不比源码旧、说明逐字一致）;`replace-asset <tag>`（按同名替换，先 `npm run build`，附件名不许改 §7.6)。令牌 = `~/.omitone-release.ghtoken`（在仓库之外，HANDOVER §0.5);`GITHUB_TOKEN` 仍优先但本机不可靠（§7.4)。

### 7.4 令牌经**环境变量**传入在本机不可靠 —— 走文件

本机经环境变量传令牌会读到空值，写进文件立刻可用。**别去查「环境变量为什么是空的」**（本机环境特性，不是操作错误）—— 直接让使用者写进 `~/.omitone-release.ghtoken`（细节见 HANDOVER §7.9)。

### 7.5 令牌要等整件事做完再谈清理 —— 但**不许催用户 revoke**

顺序是「发版 → 核验远端 → 再谈令牌」。⚠️ 口径 2026-11-21 由用户改了：那枚是有效期一个月的 fine-grained PAT，写进 `~/.omitone-release.ghtoken` 后一个月内每轮收口直接复用。

- 不许催 revoke、不许每轮要新令牌、不许把「令牌该删了」写进收尾汇报、不许主动 `rm` 那份文件（用户说了才删）；过期或 401 照 §7.4 换一枚写进同一路径。
- 令牌值一个字都不许进日志、命令输出或提交（要出现就打码）；发版没核验完之前不许动它。
- ✅ 这一族有尺了（`npm run check` 第 44 项，真源 `tools/audit-token-policy.js`)：谈令牌清理的那一页必须同页带一句现行口径，判页不判行。旧那句「用完提醒他去 revoke」已作废，台账不回改。

### 7.6 **发布附件名固定为 `omitone.zip`，不要改**

README 顶部下载入口用的是按**附件名**取最新一版的永久链接 `.../releases/latest/download/omitone.zip`：

- `build.js` 产物仍叫 `dist/omitone-<版本>.zip`，**上传时改名**即可（`tools/github-release.js` 已写死名字）
- 说明书附件必须用 ASCII 名上传：仓库里仍叫 `使用说明.pdf`，上传用 `Omitone-manual.pdf`(`ASSETS` 写死，别改）;README 的说明书链接指向仓库文件
- 配套守卫：`tools/check.js`「用户入口守卫」查直链不带版本号、根目录有 `使用说明.pdf`、README 相对链指向真实文件

### 7.7 「把部署中那份代码取出来跑」在 service worker 里走不通 —— MV3 的 CSP 禁 `unsafe-eval`

SW 里 `fetch(chrome.runtime.getURL('background.js'))` → 切出函数原文 → `new Function` 必死（`script-src 'self'` 无 `'unsafe-eval'`，当场抛 `EvalError`)。

正解是换证法不是换判据：① SW 里用 `crypto.subtle.digest('SHA-256', …)` 算摘要，与磁盘那份比摘要+解码后字符数；② 磁盘那份在 node 里判现场抓回的 HTML。台账要写清哪些门是真跑、哪些仍是计数器。

⚠️ 证的是「服务到的字节 == 磁盘」，不是「跑着的那份 == 磁盘」：已注入页面的 `content.js` 副本不随重载扩展而换（要 F5)。「哪一份桥」由首行的 `OMITONE_CODE_REV_BRIDGE` 回答（日志那一格叫 `bridgeCode:`，第 14 号闸守它别过期）;"SW 每次唤醒都从注册目录重读字节「那句按现场实测作废。

尺落在 `npm run sw-rev`（真源 `tools/sw-loaded-rev.js`，只读）：八格 `match`/`stale`/`no-target`/`not-ours`/`id-unknown`/`id-unasked`/`no-script`/`unreadable`，读不出永远不许读成 `stale`。`background.js` 这个名字不是身份：尺先问身份再取正文，认牌只有一份规则（`tools/field-logs.js` 的 `pickOurs()`/`identityCell()`，品牌串从 `logs.BRAND` 读），认不到就落 `not-ours`/`id-unknown`/`id-unasked` 且不比字节，没问到的交 `-1`、台账交空数组。「本轮没问身份」不许读成「问过了且是我们的」。

### 7.8 沙盒／探针多开的 Edge 会把盘吃光 —— 清理前先分清「组件缓存」与「登录态」

- **`.workbuddy/real-edge-profile`** = CDP 9334 那台现场浏览器（`tools/field-browser.js` 写死的 `--user-data-dir`)，带学习通登录态：跑着的时候整个不许动，关掉之后才收它的纯缓存。
- `.workbuddy/probe-profile`、`miniwin-profile` = 一次性探针脚本起的：只删组件缓存那一族，留 `Default/`。
- `%LOCALAPPDATA%\Temp\omitone-e2e-*` = `tools/browser-e2e.js` 每次跑的临时台，没有登录态：整枚删。

大头是 Edge 自造的 `component_crx_cache` + `ProvenanceData`；唯一的身份在 `Default/Network/Cookies`，那个不许碰。

**动手前四个断言，缺一条就不删**（`node .workbuddy/sweep-edge-cache.js` 干跑，加 `--apply` 才真删）：

1. 那台在跑吗：列 msedge browser 进程的 `--user-data-dir`（真源 `tools/list-edge-user-data-dirs.ps1`,`node tools/clean-e2e-profiles.js` 自己会调）。在跑那台连缓存都别删；读不到进程列表当 FATAL 退出；名单不许在空格处截断带空格的引号路径。尺：`.ps1` 与 `tools/clear-e2e-ports.js` 各自自证，第 33 号闸真跑两份取径；后者截断 err 得安全（认不出归属判 `not-ours`、拒绝杀）—— 修只修真源一次，两边各自要有证人。
2. 有没有登录态：只删纯缓存（`component_crx_cache`/`ProvenanceData` + `Default/{Cache,Code Cache,GPUCache}`);`Default/Network/Cookies` 那族不列进候选。
3. 散件有没有长期引用：跟踪文档 + `notes/` + `tools/` `src/` + 技能目录 grep(`.workbuddy/audit-wb-refs.js`)，被引用的一律留。
4. 候选里不许混进登录态（阴性对照）：每条候选过 `/(Network|Cookies|Login Data|Local Storage|Session Storage)/i`，命中就整轮 FATAL。

记账要说清释放的是哪个盘（`Temp` 在 C:、`.workbuddy` 在 D:)。⚠️ PowerShell 别用 `-Command` 内联，写成 `.ps1` 走 `-File`(§3.4 同一族）。

### 7.9 临时测试浏览器跑完就清 ——「可手动删除」已经变成一条命令加一道闸

三层缺一层就回到「没人删」:

- 跑完自动清：runner 收尾调 `sweepE2eProfiles()` → `node tools/clean-e2e-profiles.js --apply --quiet`；那一发任何情况下都不抛、自带 90 秒超时（失败只许变成一句话，不许顶掉本次验收结论）；唯一不自动清的路径是 `OMITONE_E2E_DEBUG`。
- 手工入口：`npm run clean:profiles`（真删）/`npm run clean:profiles:dry`（先看名单和体积）/`npm run clean:profiles:selftest`（逐闸对照）。
- 闸：`npm run check` 第 33 号闸 —— profile 那一族钉四格（自证全绿且对照格数不许掉、runner 收尾真的调用并带 `--apply`、npm 入口指向真源、本文件这条规矩还在），同一项再并端口自收那一族，不新开项号。

这把尺只碰临时目录直属层里 `omitone-e2e-`/`omitone-sandbox-`/`omitone-manual-` 开头的整枚目录，四道闸照 §7.8 且每条都有对照格。⛔ 不许扩成 `.workbuddy/` 那三台命名 profile（按 §7.8 处置）。⚠️ 「没动」有三种成因必须分开印：干跑/在跑/带登录态被留（§2 #12)。

### 7.9b e2e 开局的端口被占 —— 收得住的自己收，收不掉的点名（批次 273，队列 #68）

真源 [`tools/clear-e2e-ports.js`](tools/clear-e2e-ports.js):runner 在 `waitForPortFree(12000)` 之前先调 `clearPortsForRun([CDP_PORT, PORT])`，两枚都覆盖。

- 归属只从命令行判，永远不从端口判：五格 `ours-node`/`ours-browser`/`not-ours`/`unknown`/`self` 各占一格，「读不出」不许塌进「不是我们的」、也不许塌进「是我们的」。`ours-browser` 认 `--user-data-dir` 落在 `omitone-sandbox-`/`omitone-manual-` 三族（复用 `tools/clean-e2e-profiles.js` 的 `isOursPath`)；祖先链 ≤4 跳只用来把浏览器挂到我们的 runner 上，不作为杀的理由。
- ⚠️ 现场那台（CDP 9334 的 `real-edge-profile`，带学习通登录态）永远落在 `not-ours`。
- 杀完必须打印两枚端口的读数（`free`/`仍被占(pid …)`/`读不出`)，干跑不产生复核行；读不到进程列表退出 2(§7.8 第 1 道闸同规矩）。
- 自证那一族（`npm run e2e:unblock:selftest`）一格都不许真杀；第 33 号闸拿正则钉住 `selfTest` 函数体。
- 手工入口：`npm run e2e:unblock`（真收）/`npm run e2e:unblock:dry`（不许带 `--apply`)/`npm run e2e:unblock:selftest`（逐格对照）/`npm run e2e:unblock:named`（命名 profile 只读点名，永不杀）—— 四条各占第 33 号闸一格，名字与行为错边就红。
- `--named` 只读点名：按 `--user-data-dir` 归 `field-live`/`named-idle`/`temp-e2e` 三格，现场那台单列打 ⛔「永远不许动」，有目录没监听的补 `disk-idle`；一个进程都不碰（`NAMED-PORTS … killed=0` 的 0 是常数）。判据按源码顺序静态钉（闸排在 `cp.spawnSync` 之前），第 33 号闸的 j 格拦这一手；「读不出」各占一格（`blocked`/`diskBlocked`/`no-cmd`/`no-dir`)，不许读成「没有遗留」。现场那台目录只有一个真源 = `tools/field-browser.js` 的 `PROFILE`。
- ⚠️ `spawnSync` 默认只收 1 MiB，超了给 `ENOBUFS` + 空 stdout:「读不出」不许当成「没有」。修法只有一处 `var READ_BUF = 64 * 1024 * 1024;`（号现读 `grep -n READ_BUF tools/clear-e2e-ports.js`)，只装在 `netstat -ano` 与进程名单那三发上；不许全局调 `maxBuffer`。
- 同族判据：凡靠子进程 stdout 做归属判定的地方（`tools/field-logs.js`、`tools/sw-loaded-rev.js`),「空 stdout」与「读不出」不是一格，`ENOBUFS` 必须点名 —— 任何「没有遗留」的句子，先问尺自己有没有把表读完。
- mock 端口起不来报具名错（含端口号与 `OMITONE_E2E_PORT`)，出口：「换一枚端口并行跑：`OMITONE_E2E_PORT=8901 npm run e2e`"。

### 7.10 `.gitignore` 一行里的 `#` **不是注释** —— "追加一条规则"这种注入天然容易做成空操作

整行（含空格与 `# MARK`）都是 pattern：标记拼在被验内容那一行尾部 = 规则一个字都没生效（`git check-ignore -q` 退 1)，写在独立注释行上才退 0。

第二条：`git check-ignore` 对已跟踪文件也退 1（跟踪优先于忽略）—— 判据是拿一个未跟踪路径跑同一条命令，再与被注入的那条命令本身（`cut.effective()`）的结果对在一起读。

### 7.11 `.workbuddy/` 的一次性取证件必须带**会话号后缀** —— 并发门腿 2 对 gitignore 区结构性失明

§1.05 腿 2 读 `git status --porcelain`，只认跟踪文件；`.workbuddy/` 与 `notes/` 都在 `.gitignore` 里，并发写入/改名/删除在这里一个字都量不到。

- 判据两条：① 一次性取证件的落点一律带 `-<会话号>` 后缀；② 对端交回的、或与别人同名的读数不许当自己量过的，要引用就自己重跑一趟。
- ⚠️ 对端段落里的状态句同理：「谁已提交/已收口/已推上远端」说出口前先三发复量 —— `git cat-file -t <sha>` + `grep -n '^### 批次 N' CHANGELOG.md` + 带令牌读一次远端 ref。
- 读不出就说读不出，不许替它挑成因（§2 #12)；领条目先读板上的 owner 与条子（§1.06)。

