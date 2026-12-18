#!/usr/bin/env node
/* audit-release-line-claims.js —— 核「发布线」的那几个版本号：文档写的与 git 里真有的是不是同一个。
 *
 * 为什么要这一条（批次 279，队列 #89 + #90）：
 *   用户 2026-12-02 的原话是「那条还写着稳定版 1.3.1 的旧口径就在 AGENTS §3.8，这轮收口时连尺
 *   一起改成 1.3.2；还是强调！正式版必须可用！那样才叫做正式版！」。现场量到的正是这一族：
 *   `AGENTS.md:902` 写「支线推 `exp/1.3.2`」，而盘上 `manifest.json` 与 `git branch` 都是 1.3.3；
 *   `AGENTS.md:826` 那句「稳定版在 `main`（当前 1.3.2）」当时**碰巧是对的**，但没有任何东西保证它
 *   一直对 —— 改 main 的发布状态时，这条线上**没有任何一处会因此变红**（第 34 项门面闸只比
 *   门面句与 CHANGELOG 引句，版本号一致性那一格拿的是**工作树**的 `version`，量不到 main）。
 *   这一族的失败形状与批次 85/86 那句「换课上限改了而 Release 页活了 8 个批次」逐字相同：
 *   **行为（或线上状态）改了而文档没改，一条测试都不会红**，而读文档的人（含下一轮接手的 AI）
 *   会照着那句去推「正式版现在报废了吗」。
 *
 * 判据口径（**故意只做三件事**，放宽就会误报）：
 *   ① 真源**全部从 git／盘上读回**，文档里一个数都不许是手抄的对照组：
 *      `main:manifest.json` 的 version/version_name、工作树 `manifest.json`、`git branch --show-current`、
 *      `main:README.md` 上那两枚徽章。任一读不出 → **单独占一格**（§2 #12），不许塌进"没问题"。
 *   ② 文档只认**四条引导词钉死的句式**（稳定版在／实验支线／每轮把 main 合进／支线推）。
 *      「旧名 `exp/1.3.1` / `exp/1.3.2` 保留为归档」那一类史实句**天生不在口径里**（自证 ④）；
 *      围栏代码块、HTML 注释里的版本号**不算承诺**（自证 ⑤）。
 *   ③ 四条句式**每条至少要扫到一处**，一条都扫不到就报红 —— 措辞被整体改写时扫描会静默变成
 *      0 命中并打印"通过"，那是最坏的一种绿（§2 #21）。扫到几处要印出来。
 *
 * 不核什么：
 *   - **`CHANGELOG.md` 不扫**（历史条目写的是当时的发布线，回改等于抹史实）；
 *   - 不核「正式版附件是不是最新那一份字节」—— 那是 `npm run release -- verify v<版本>` 的活，
 *     静态尺量不到线上；这一条只保证**说的话与 git 里的事实是同一个数**。
 *
 * 第五族「身份句」（批次 290，队列 #98）：
 *   上面四条句式量的是 AI 台账那四页；**对用户说话的那几页不在扫描面里**，于是支线手册里一节
 *   标题「9.4 1.3.3 正式版改了什么」与 `release-notes-1.3.3.md` 第一行「Omitone 1.3.3 正式版」
 *   **同时**宣称了一个 git 里根本不存在的正式版（`git tag -l 'v*'` 末尾是 `v1.3.2`，`main` 的
 *   `version_name` 是 `1.3.2`，工作树是 `1.3.3 experimental`），而四条句式全绿、集成与真实浏览器全绿、
 *   只有照那一页等"1.3.3 正式版"的用户被骗。这正是 §3.8 那次叫停（「最好不要又改正式版了」）留下的旧句子。
 *   判据：`N 正式版` / `正式版 N`（含 `N — 正式版` 那种破折号写法）里的 **N 大于 main 那个数就红** ——
 *   写成小于等于稳定版的都是史实（手册里那些旧章节），一刀切会全表误报（口径同第 30 项「承诺 vs 引述旧数」）；
 *   带「按史实／当时／已作废／已叫停／不转正／旧口径／原话／没有 v」的那一行只登记不报红。
 *   身份面 = 四条句式那四页 + `docs/manual.html` + `release-notes-preview.md` + 当前版本那页 Release 说明
 *   （由 `releaseNotesDoc` 按线别推）；`CHANGELOG.md` 照旧不进面。**少一页单独红**，不许读成"扫过了"。
 *   实测（修完文档之后，`.workbuddy/probe290b.js` 两视角各数一遍）：支线面命中 16 处（live 14、引述 2、
 *   等于稳定版 9）、main 面命中 20 处（live 18、引述 2、等于稳定版 13），**两边红都是 0 条** ——
 *   也就是这把尺加上去不会把 `main` 的全量套件判红，而它拦得住修之前那三处假身份。
 *
 * 第六族「冻结口径」（批次 294，队列 #103）：
 *   用户 2026-12-04 把发布线改成「`v1.3.2` 已冻结，改动只进支线与预览包」，而**这一族没有任何尺对着它**：
 *   第 34 项 k 格管的是「预览包发不发」，四条句式管的是分支号，身份句管的是「哪一版算正式版」——
 *   三把尺都读不到「还能不能往正式版并修复、换正式附件」。于是下一轮（含别的会话）照一份过期台账
 *   写「后续所有改动直接进正式版」并 `replace-asset v1.3.2`，**集成、真实浏览器、门面闸全部照旧绿**，
 *   而用户明确叫停的那件事又被做了一遍（叫他改口的正是 `b365f30` / `40f00de` 那两发「正式版补齐」）。
 *   判据三条：
 *   ① **口径从盘上读回来，不写死布尔**：在 `AGENTS.md` 里找锚点「发布线：稳定版在」，取那一行加后面
 *      8 行这个窗口，读「冻结形状」与「并进正式版形状」——**两样都有 = 真源自相矛盾**，**一样都没有 =
 *      真源读不出**，两种各自单独红，不许塌进"文档没问题"（§2 #12）。
 *   ② **只判与真源反着说的那一族**：真源是 frozen 才扫「改动直接进正式版／每轮换正式附件」，
 *      真源是 live 才扫「正式版已冻结／不再追加改动」。把两族同时当红线就是把尺写成恒红
 *      （批次 289 那一族同规矩：会误报的守卫和没有守卫一样害人）。
 *   ③ **引述句只登记不判**：带「叫停／旧那句／的口径／原话／按史实／当时／已作废／不构成承诺」
 *      的那一行是在**谈**这个口径，不是在**用**它 —— 盘上实测两处（`AGENTS.md:840`、`HANDOVER.md:9`）
 *      都是这种形状，不掩码就一上来假红 2 条。⚠️ 这一手的代价要说清：把假口径写成
 *      「用户 X 日的口径是改动直接进正式版」能绕过尺，所以这一格拦的是**没人认领的现在时承诺**。
 *   扫面 = 四条句式那几页 + 身份面那几页 + 门面（`truth.facade`，来源名按线别标注）。
 *   **0 命中是这一族的合法结果**（现状就该一处都不反着说），所以"这条针真的会红"由 `--selftest`
 *   的两个方向各一刀当证人，而不是由文档里的命中数当证人（口径同第 30 项"逐格对照由闸门真跑"）。
 *
 * 用法：
 *   node tools/audit-release-line-claims.js            # 核真文档，有问题退出 1
 *   node tools/audit-release-line-claims.js --json     # 同上，机器可读
 *   node tools/audit-release-line-claims.js --selftest # 逐格自证（含跨句式阴性对照），不过退出 2
 *     —— 格数**只由它自己打印的那一行交出**（`自证通过（共 N 格）`），本注释与任何文档都不抄这个数
 */
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

// 掩码只许有一份（§4 那条硬口径）：复用第 30 项那把尺的同一函数引用
var maskInvisible = require('./audit-switch-budget.js').maskInvisible;

var ROOT = path.resolve(__dirname, '..');
// CHANGELOG 故意不在这里（见头注）。`docs/manual.html` 也不在**四条句式**这一面 ——
// 那四条承诺的是 git 里的分支号，说明书教的是「怎么装哪一版」；但它**在身份面**（批次 290）：
// 那一页有整节标题长成「N 正式版改了什么」，正是对用户撒谎最省事的地方。
var DOCS = ['README.md', 'AGENTS.md', 'HANDOVER.md', 'tools/README.md'];
var V = '([0-9]+\\.[0-9]+\\.[0-9]+)';
var BR = '(?:origin\\/)?exp\\/';

/** 四条句式：`re` 抓数，`lead` 是这句在文档里的名字，`side` 说它该等于哪一侧的真源。 */
var CELLS = [
  { key: 'stable-in-main', lead: '稳定版在 `main`（当前 N）', side: 'stable',
    re: new RegExp('稳定版在\\s*`main`（当前\\s*' + V, 'g') },
  { key: 'exp-branch-mention', lead: '实验支线 `exp/N`', side: 'exp',
    re: new RegExp('实验支线\\s*`' + BR + V, 'g') },
  { key: 'merge-main-into-exp', lead: '每轮把 `main` 合进 `exp/N`', side: 'exp',
    re: new RegExp('每轮把\\s*`main`\\s*合进\\s*`' + BR + V, 'g') },
  { key: 'push-exp', lead: '支线推 `exp/N`', side: 'exp',
    re: new RegExp('支线推\\s*`' + BR + V, 'g') }
];

/**
 * 身份句那一族：把一枚**比 main 那个数还大**的版本号写成「正式版／稳定版」，就是宣称了一个没转正的身份。
 * `V` 自带一个捕获组，两支都用裸 `V` —— 取值一律读 `m[1] || m[2]`（写成 `(V)` 会把第二支挤到第 3 组，
 * 量出来是一片 `[undefined]`，批次 290 的探针第一版就栽在这里）。
 */
var IDENTITY_KEY = 'stable-identity-claim';
var IDENTITY_SHAPE = new RegExp(V + '\\s*[-—–]*\\s*(?:正式版|稳定版)|(?:正式版|稳定版)\\s*' + V, 'g');
/** 引述句不算承诺（口径同第 30 项「承诺 vs 引述旧数」）：带着这些字样的一行只登记、不报红。 */
var IDENTITY_QUOTE = /按史实|史实保留|当时|已作废|已叫停|没有 v|不转正|旧口径|原话|不构成承诺/;
/** 身份面比四条句式多出来的那两页；当前版本那页 Release 说明由 `releaseNotesDoc` 按线别推。 */
var IDENTITY_EXTRA = ['docs/manual.html', 'release-notes-preview.md'];

/**
 * 第六族「冻结口径」的常数。锚点与窗口都照盘上 §3.8 的实测形状写（`AGENTS.md:836` 起，冻结那句在 `:838`）。
 * 正则里的 `\*{0,2}` 是为了台账里那种加粗写法（`**已冻结**`）不会静默脱检。
 */
var FREEZE_KEY = 'stable-freeze-stance';
var FREEZE_SRC_DOC = 'AGENTS.md';
var FREEZE_ANCHOR = /发布线：稳定版在/;
var FREEZE_WINDOW = 8;
/** 真源里的两种口径形状（同一窗口里都有 = 自相矛盾）。 */
var FREEZE_FROZEN_SRC = /不再追加(?:改动|修复)|不再往\s*`?v?[0-9]+\.[0-9]+\.[0-9]+`?\s*并修复|从此\*{0,2}冻结|\*{0,2}已冻结\*{0,2}|\*{0,2}冻结\*{0,2}，?不再/;
var FREEZE_LIVE_SRC = /改动直接进正式版|(?:每轮|每次收口|后续|以后)[^。\n]{0,16}(?:换|替换|重传)[^。\n]{0,12}(?:正式|稳定)[^。\n]{0,12}附件/;
/** 与真源反着说的两族（各自只在对方当令时判）。 */
var FREEZE_CLAIM_LIVE = [
  { lead: '改动直接进正式版', re: /改动直接进正式版/ },
  { lead: '每轮（每次收口）换正式／稳定附件', re: /(?:每轮|每次收口|后续|以后)[^。\n]{0,16}(?:换|替换|重传)[^。\n]{0,12}(?:正式|稳定)[^。\n]{0,12}附件/ },
  { lead: '把修复并进某一版正式版', re: /(?:并进|追加进)[^。\n]{0,12}(?:正式版|稳定版|`v[0-9])/ }
];
var FREEZE_CLAIM_FROZEN = [
  { lead: '正式版已冻结／不再追加改动', re: /(?:正式版|稳定版)[^。\n]{0,12}冻结|不再追加(?:改动|修复)|不再往\s*`?v?[0-9]+\.[0-9]+\.[0-9]+/ }
];
/** 引述句不算承诺（口径同身份面那一族，针按本族扩）：带这些字样的一行是在谈口径，不是在用它。 */
var FREEZE_QUOTE = /叫停|旧那句|旧口径|的口径|原话|按史实|史实|当时|已作废|作废|不构成承诺|已恢复|反着说/;

/**
 * 读「冻结口径」的真源：锚点行 + 其后 `FREEZE_WINDOW` 行里，冻结形状与并进正式版形状各有几处。
 * 引述行两侧都不数（口径同判据 ③）。交回 `{stance, why, hits, at}`，
 * `why` 说清"为什么读不出"——**读不出不许读成"没有冻结这回事"**（§2 #12）。
 * @returns {{stance:string, why:string, short:string, hits:Object, at:string}}
 */
function readFreezeStance(text) {
  var out = { stance: 'unreadable', why: '', short: '', hits: { frozen: 0, live: 0 }, at: '' };
  if (!text) { out.why = out.short = '真源那一页（' + FREEZE_SRC_DOC + '）没读进来'; return out; }
  var lines = maskInvisible(text, false).split(/\r?\n/);
  var anchorAt = -1;
  for (var i = 0; i < lines.length; i++) {
    if (FREEZE_ANCHOR.test(lines[i])) { anchorAt = i; break; }
  }
  if (anchorAt < 0) {
    out.short = '锚点没扫到';
    out.why = '整套文档里没扫到锚点「发布线：稳定版在」——多半是那一节被整段改写或挪走了（静默 0 命中是最坏的一种绿，§2 #21）';
    return out;
  }
  var stop = Math.min(lines.length - 1, anchorAt + FREEZE_WINDOW);
  for (var j = anchorAt; j <= stop; j++) {
    var ln = lines[j];
    if (FREEZE_QUOTE.test(ln)) continue;
    if (FREEZE_FROZEN_SRC.test(ln)) { out.hits.frozen++; if (!out.at) out.at = FREEZE_SRC_DOC + ':' + (j + 1); }
    if (FREEZE_LIVE_SRC.test(ln)) { out.hits.live++; if (!out.at) out.at = FREEZE_SRC_DOC + ':' + (j + 1); }
  }
  if (out.hits.frozen && out.hits.live) {
    out.stance = 'conflict';
    out.short = '真源两样都有';
    out.why = '同一个窗口里既写着「不再追加改动」又写着「改动直接进正式版」（冻结 ' + out.hits.frozen +
      ' 处、并进正式版 ' + out.hits.live + ' 处）—— 真源自己就反着说，判据无从对照';
    return out;
  }
  if (out.hits.frozen) { out.stance = 'frozen'; return out; }
  if (out.hits.live) { out.stance = 'live'; return out; }
  out.short = '窗口里两种形状都没有';
  out.why = '锚点找到了（' + FREEZE_SRC_DOC + ':' + (anchorAt + 1) + '），但那 ' + FREEZE_WINDOW +
    ' 行里既没有冻结形状也没有"并进正式版"形状 —— 冻结口径没写在盘上，本轮没能比（不许读成"文档没问题"）';
  return out;
}

/** a 是否严格大于 b（三段号逐位比）。任一侧不是三段号就**不判大小**（读不出不等于零，§2 #12）。 */
function semGt(a, b) {
  var re = /^[0-9]+\.[0-9]+\.[0-9]+$/;
  if (!re.test(String(a == null ? '' : a)) || !re.test(String(b == null ? '' : b))) return false;
  var x = String(a).split('.');
  var y = String(b).split('.');
  for (var i = 0; i < 3; i++) {
    var d = (Number(x[i]) || 0) - (Number(y[i]) || 0);
    if (d) return d > 0;
  }
  return false;
}

/**
 * 该扫哪一份 Release 说明：**取线别**，不取文档里的数。
 * 支线 → 工作树那一版（当前 `release-notes-1.3.3.md`）；稳定线 → `main` 那一版。
 * 两个数都读不出时交回 `why`，由调用方**单独占一格**（§2 #12：不许塌进"没有这一页"）。
 */
function releaseNotesDoc(truth) {
  var t = truth || {};
  var v = (t.exp && t.exp.version) || (t.stable && t.stable.version);
  if (!v) return { doc: '', why: '两条线的版本号都读不出（见真源那一格），当前该扫哪一份 Release 说明无从判定' };
  return { doc: 'release-notes-' + v + '.md', why: '' };
}

function readText(abs) {
  return fs.readFileSync(abs, 'utf8');
}

/** 跑 git；读不出就交回 {ok:false, why:...}，**绝不交回空串冒充"没有"**。 */
function git(args) {
  var r;
  try {
    r = cp.spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 20000, maxBuffer: 8 * 1024 * 1024 });
  } catch (e) {
    return { ok: false, why: 'git 起不来：' + ((e && e.message) || e) };
  }
  if (r.error) return { ok: false, why: 'git ' + args.join(' ') + ' 起不来：' + r.error.message };
  if (r.status !== 0) {
    return { ok: false, why: 'git ' + args.join(' ') + ' 退出 ' + r.status + '：' + String(r.stderr || '').trim().slice(0, 120) };
  }
  return { ok: true, text: String(r.stdout || '') };
}

function parseVersion(raw, where) {
  var obj;
  try {
    obj = JSON.parse(raw);
  } catch (e) {
    throw new Error(where + ' 不是合法 JSON：' + ((e && e.message) || e));
  }
  var v = String(obj.version || '');
  var vn = String(obj.version_name || obj.versionName || '');
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(v)) throw new Error(where + ' 的 version 读不出三段号：「' + v + '」');
  return { version: v, versionName: vn };
}

/**
 * 读真源。**取哪一份随「这一轮站在哪条线上」变**，口径照 `tools/check.js` 第 34 项的门面取文本：
 *   支线（`exp/*`）  → 稳定版取 `main:manifest.json`、实验版取**工作树**、门面取 `main:README.md`；
 *   稳定线（`main`） → 稳定版与门面都取**工作树**那一份（不许改成读 HEAD —— 那是只会读旧账的尺，
 *                      未提交的门面/版本改动量不到），而**支线那一侧在本台工作树里没有对照物**，
 *                      三格记成"本轮没比"并大声说出来，不许静默读成"比过了"（§2 #12）。
 *   认不出（detached / 别的分支名） → 单独一格红，按最保守处置。
 * 任何一份读不出都不抛，落成 `why` 字段，由 auditFiles 单独占一格。
 * @returns {{line:string,stable:Object|null,stableWhy:string,exp:Object|null,expWhy:string,
 *            branch:string,branchWhy:string,facade:string,facadeWhy:string,facadeLabel:string}}
 */
function readTruth() {
  var out = { line: '', stable: null, stableWhy: '', exp: null, expWhy: '', branch: '', branchWhy: '', facade: '', facadeWhy: '', facadeLabel: '' };
  var b = git(['branch', '--show-current']);
  if (!b.ok) out.branchWhy = '读不出当前分支（' + b.why + '）';
  else out.branch = String(b.text || '').trim();

  if (/^exp\//.test(out.branch)) out.line = 'exp';
  else if (out.branch === 'main') out.line = 'main';
  else out.line = 'unknown';

  if (out.line === 'exp') {
    var m = git(['show', 'main:manifest.json']);
    if (!m.ok) out.stableWhy = '读不到 main 的 manifest（' + m.why + '）';
    else {
      try { out.stable = parseVersion(m.text, 'main:manifest.json'); }
      catch (e) { out.stableWhy = (e && e.message) || String(e); }
    }
    var f = git(['show', 'main:README.md']);
    if (!f.ok) out.facadeWhy = '读不到 main 的门面（' + f.why + '）';
    else { out.facade = f.text; out.facadeLabel = 'main:README.md'; }
    try {
      out.exp = parseVersion(readText(path.join(ROOT, 'manifest.json')), '工作树 manifest.json');
    } catch (e2) {
      out.expWhy = '读不出工作树 manifest 的版本：' + ((e2 && e2.message) || e2);
    }
  } else if (out.line === 'main') {
    // 稳定线上：工作树那一份就是发布线本体，实验支线的 manifest 不在这个工作树里。
    try {
      out.stable = parseVersion(readText(path.join(ROOT, 'manifest.json')), '工作树 manifest.json');
    } catch (e3) {
      out.stableWhy = '读不出工作树 manifest 的版本：' + ((e3 && e3.message) || e3);
    }
    out.expWhy = '稳定线的工作树里没有实验支线那一份（支线三格本轮没比，不是比过了）';
    try {
      out.facade = readText(path.join(ROOT, 'README.md'));
      out.facadeLabel = '工作树 README.md';
      if (!out.facade) out.facadeWhy = '工作树 README.md 是空的';
    } catch (e4) {
      out.facadeWhy = '读不出工作树 README.md：' + ((e4 && e4.message) || e4);
    }
  } else {
    out.stableWhy = out.branchWhy || ('当前分支 `' + out.branch + '` 既不是 `main` 也不是 `exp/*`');
    out.expWhy = out.branchWhy || ('当前分支 `' + out.branch + '` 认不出属于哪条发布线');
    out.facadeWhy = out.branchWhy || ('当前分支 `' + out.branch + '` 认不出该取哪一份门面');
  }
  return out;
}

/** 从门面那一页读两枚徽章里的版本号；一枚都没有交 null 让调用方单独说话。 */
function facadeBadges(text) {
  if (!text) return null;
  var hits = [];
  var re = /img\.shields\.io\/badge\/(版本|通道)-([^/)?"]+)/g;
  var m;
  while ((m = re.exec(text)) !== null) {
    var vm = /([0-9]+\.[0-9]+\.[0-9]+)/.exec(decodeURIComponent(m[2]));
    if (vm) hits.push({ kind: m[1], value: vm[1] });
  }
  return hits.length ? hits : null;
}

/**
 * 纯函数对账：文档 + 真源读数 → 问题清单。真源缺失也照样出结论（各占一格）。
 * @param {{docs:Object, truth:Object}} opts
 * @returns {{ok:boolean, problems:string[], stats:string[], claims:Array}}
 */
function auditFiles(opts) {
  var docs = (opts && opts.docs) || {};
  var truth = (opts && opts.truth) || {};
  var problems = [];
  var claims = [];

  // —— ① 真源自身的几格（先立事实，再拿文档去比）——
  // `line` 没给就从分支名推（自证夹具只写 branch），推不出按 unknown 走最保守那一格。
  var line = truth.line || (/^exp\//.test(truth.branch || '') ? 'exp' : (truth.branch === 'main' ? 'main' : 'unknown'));
  var stable = truth.stable && truth.stable.version;
  var exp = truth.exp && truth.exp.version;
  var skipExp = line === 'main';   // 稳定线没有实验支线的工作树可比 —— 这一族要**说话**，不许静默
  var skipped = [];
  if (line === 'unknown') {
    problems.push('这一轮站在认不出的发布线上（分支「' + (truth.branch || '读不出') + '」）—— '
      + '既不是 `main` 也不是 `exp/*`，四份真源该取哪一份都无从判定，按最保守处置（§2 #12：读不出不许塌进"没问题"）');
  }
  if (!stable) problems.push('稳定版真源读不出：' + (truth.stableWhy || '没给 main 的 manifest 读数') + ' —— 这一格不许塌进"文档没问题"');
  if (!exp && !skipExp) problems.push('实验支线真源读不出：' + (truth.expWhy || '没给工作树 manifest 读数') + ' —— 同上');
  if (truth.stable && stable && /experimental/i.test(truth.stable.versionName)) {
    problems.push('稳定线的 `version_name` 带着 experimental（「' + truth.stable.versionName + '」）—— 稳定线不该带实验身份，门面承诺的正式版就不是正式版');
  }
  if (line === 'exp' && truth.exp && exp && !/experimental/i.test(truth.exp.versionName)) {
    problems.push('实验支线的 `version_name` 没带 experimental（「' + truth.exp.versionName + '」）—— §3.8 那条支线身份丢了，产物里读不出这是草稿');
  }
  var expBranch = truth.branch;
  if (!expBranch) problems.push('当前分支读不出：' + (truth.branchWhy || '没给读数') + ' —— 「支线推哪一条」没有对照，不许当成没东西要核');
  else if (line === 'exp' && exp && expBranch !== 'exp/' + exp) {
    problems.push('当前分支是 `' + expBranch + '`，而工作树 manifest 的版本是 ' + exp + ' —— 分支名与版本号不同数（§3.8 那条「每轮把 main 合进 exp/<版本>」的口径断了）');
  } else if (line === 'main' && expBranch !== 'main') {
    problems.push('分支判定与分支名互相矛盾（判定 main，分支名 `' + expBranch + '`）—— 这一族的取文本口径断了');
  }

  // —— ② 门面那两枚徽章（用户点进来看到的那个数）——
  // ⚠️ 「读不出」这一格不许挂在"有没有给原因"上：自证 ⑧ 第一版就是只给了 facadeWhy 没给 facade，
  //    于是那一格一个字都不出，读起来像"门面没问题"（§2 #12 那一族的现场复刻）。
  if (!truth.facade) {
    problems.push('门面那一页读不出（' + (truth.facadeWhy || '没给读数，也没说不通的原因') + '）—— 没能比，不许读成"门面对上了"');
  } else {
    var fLabel = truth.facadeLabel || '门面那一页';
    var badges = facadeBadges(truth.facade);
    if (!badges) problems.push(fLabel + ' 里一枚版本徽章都没扫到 —— 没能比（不许读成"门面对上了"）');
    else badges.forEach(function (b) {
      claims.push({ file: fLabel, line: 0, text: '徽章 `' + b.kind + '-' + b.value + '`', side: 'stable' });
      if (stable && b.value !== stable) {
        problems.push(fLabel + ' 的徽章「' + b.kind + '」写 ' + b.value + '，而' + (line === 'main' ? '这一条线自己' : ' main') + '的 manifest 是 ' + stable + ' —— 门面给用户的版本号与线上那份不是一回事');
      }
    });
  }

  // —— ③ 四条句式逐处比 ——
  var perCell = {};
  CELLS.forEach(function (cell) {
    perCell[cell.key] = 0;
  });
  Object.keys(docs).sort().forEach(function (file) {
    var lines = maskInvisible(docs[file], /\.html$/i.test(file)).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      CELLS.forEach(function (cell) {
        cell.re.lastIndex = 0;
        var m;
        while ((m = cell.re.exec(lines[i])) !== null) {
          perCell[cell.key]++;
          var want = cell.side === 'stable' ? stable : exp;
          claims.push({ file: file, line: i + 1, text: m[0], value: m[1], side: cell.side, key: cell.key });
          if (cell.side === 'exp' && skipExp) { skipped.push(cell.key + '@' + file + ':' + (i + 1)); continue; }
          if (!want) continue; // 真源那一格已经单独红过，这里不重复报"不符"
          if (m[1] !== want) {
            problems.push(file + ':' + (i + 1) + ' 写「' + m[0] + '」，而 git 里真有的是 ' + want +
              '（句式：' + cell.lead + '）');
          }
        }
      });
    }
  });
  // —— ④ 卫生格：每条句式至少要有一处，否则等于这条尺不存在 ——
  CELLS.forEach(function (cell) {
    if (perCell[cell.key] === 0) {
      problems.push('整套文档一句「' + cell.lead + '」都没扫到（判据：每条句式至少 1 处）—— '
        + '多半是那句被整体改写或挪走了，而不是这一族不再需要说；静默 0 命中是最坏的一种绿');
    }
  });

  // —— ⑤ 身份句：用户向那几页不许宣称一枚还没转正的版本是「正式版」——
  // 先问「这一面齐不齐」再问「说了什么」：文件被改名时，扫描静默少一页而红名一条都不多。
  var rnd = releaseNotesDoc(truth);
  var wantFace = IDENTITY_EXTRA.slice();
  if (rnd.doc) wantFace.push(rnd.doc);
  var idMissing = wantFace.filter(function (f) { return !docs[f]; });
  if (idMissing.length) {
    problems.push('身份句那一面缺页（读不到或没传进来）：' + idMissing.join(' / ') +
      (rnd.doc ? '' : '（且' + rnd.why + '）') + ' —— 少一页就少一处能撒谎的地方，不许读成"扫过了"（§2 #12）');
  }
  var idHits = 0, idQuoted = 0, idLiveAtStable = 0, idReds = 0;
  Object.keys(docs).sort().forEach(function (file) {
    var lines = maskInvisible(docs[file], /\.html$/i.test(file)).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      IDENTITY_SHAPE.lastIndex = 0;
      var mm;
      while ((mm = IDENTITY_SHAPE.exec(lines[i])) !== null) {
        var val = mm[1] || mm[2];
        var quoted = IDENTITY_QUOTE.test(lines[i]);
        idHits++;
        if (quoted) idQuoted++;
        else if (stable && val === stable) idLiveAtStable++;
        claims.push({ file: file, line: i + 1, text: mm[0], value: val, side: 'stable',
          key: IDENTITY_KEY, quoted: quoted });
        if (quoted || !stable) continue;      // 引述句与"真源没读出来"都由别的格子说话
        if (semGt(val, stable)) {
          idReds++;
          problems.push(file + ':' + (i + 1) + ' 把 ' + val + ' 写成「正式版／稳定版」，而 git 里的'
            + (line === 'main' ? '稳定版（这一条线自己那份 manifest）是 ' : ' main 是 ') + stable
            + (exp && val === exp ? '（' + val + ' 正是工作树那一版，还挂在 `' + (truth.branch || 'exp/*') + '` 上没转正）'
              : (line === 'exp' ? '（工作树那版是 ' + exp + '，`version_name` 带着 experimental）' : ''))
            + ' —— 症状：用户照这一页等一个不存在的正式版');
        }
      }
    }
  });
  if (idHits && !stable) {
    problems.push('身份句扫到 ' + idHits + ' 处但**本轮没能比**（稳定版真源读不出）—— 不许把这句登记读成"没有假身份句"');
  } else if (stable && idHits === 0) {
    problems.push('身份面（' + Object.keys(docs).length + ' 页）里「N 正式版」那一族形状命中 0 处 —— '
      + '要么这些页不再对用户说版本身份，要么措辞被整体改写让尺静默脱检；两种都要人先看一眼再放行（§2 #21）');
  } else if (stable && idLiveAtStable === 0) {
    problems.push('身份句扫到 ' + idHits + ' 处，却没有一处**是现行承诺且等于稳定版 ' + stable + '** —— '
      + '说明这一族只剩下史实引述，尺对自己该拦的那一格（大于稳定版）从没亮过；先确认这些页还在对用户说版本身份');
  }

  // —— ⑥ 冻结口径：文档不许与盘上那份「正式版还能不能追加改动」反着说 ——
  // 真源从 `AGENTS.md` 的锚点窗口读回来（判据 ①），两样都有 / 一样都没有各占一格，不许塌进"没问题"。
  var fz = readFreezeStance(docs[FREEZE_SRC_DOC]);
  var fHits = 0, fQuoted = 0, fReds = 0, fZeroOk = false;
  // 只扫与真源反着说的那一族（判据 ②）：两族同时当红线 = 恒红的尺（批次 289 同规矩）。
  var fClaims = fz.stance === 'frozen' ? FREEZE_CLAIM_LIVE : (fz.stance === 'live' ? FREEZE_CLAIM_FROZEN : []);
  if (fz.stance === 'conflict') {
    problems.push('「冻结口径」真源自相矛盾（' + fz.at + '）：' + fz.why);
  } else if (fz.stance === 'unreadable') {
    problems.push('「冻结口径」真源读不出（' + fz.why + '）—— 本轮没能比，不许读成"发布线口径没问题"（§2 #12）');
  } else {
    var fFace = {};
    Object.keys(docs).forEach(function (f) { fFace[f] = docs[f]; });
    if (truth.facade) fFace[truth.facadeLabel || '门面那一页'] = truth.facade;
    Object.keys(fFace).sort().forEach(function (file) {
      var flines = maskInvisible(fFace[file], /\.html$/i.test(file)).split(/\r?\n/);
      for (var fi = 0; fi < flines.length; fi++) {
        var fl = flines[fi];
        fClaims.forEach(function (claim) {
          claim.re.lastIndex = 0;
          var fm = claim.re.exec(fl);
          if (!fm) return;
          fHits++;
          var fq = FREEZE_QUOTE.test(fl);
          if (fq) { fQuoted++; return; }   // 引述句只登记不判（判据 ③）
          fReds++;
          problems.push(file + ':' + (fi + 1) + ' 写着「' + fm[0] + '」，而盘上的口径是**'
            + (fz.stance === 'frozen' ? '已冻结（改动只进支线与预览包，转正要用户点单并另起版本号）'
                                        : '未冻结（改动直接进正式版）') + '**（' + fz.at + '）—— '
            + '句式：' + claim.lead + '。这一族不报错、不留日志，表现是又把人明确叫停的那件事做一遍');
        });
      }
    });
    // 卫生格刻意**不**要求"反着说那一族至少扫到一处"：现状就该一处都没有（0 命中是合法结果），
    // 尺会不会红由 --selftest 两个方向各一刀当证人，而不是由文档里的命中数当证人。
    if (fClaims.length && fHits === 0) fZeroOk = true;
  }

  var stats = [
    '真源：main=' + (stable || '读不出') + (truth.stable ? '/' + truth.stable.versionName : '') +
      (line === 'main' ? '（工作树那份）' : '') +
      ' · 工作树=' + (exp || (skipExp ? '稳定线没有' : '读不出')) + (truth.exp ? '/' + truth.exp.versionName : '') +
      ' · 分支=' + (expBranch || '读不出'),
    '文档命中 ' + claims.length + ' 处（' + CELLS.map(function (c) { return c.key + '×' + perCell[c.key]; }).join(' / ') + '）',
    '门面[' + (truth.facadeLabel || (truth.facade ? '未标注来源' : '未取到')) + ']：' + (truth.facade ? (facadeBadges(truth.facade) ? facadeBadges(truth.facade).map(function (b) { return b.kind + '-' + b.value; }).join(' / ') : '一枚徽章都没扫到') : '读不出（' + (truth.facadeWhy || '没给') + '）'),
    skipExp ? '支线那一侧 ' + skipped.length + ' 处本轮**没比**（稳定线的工作树里没有实验支线那份）—— 不是"比过且一致"'
      : '四条句式全部与 git 比过（' + (line === 'exp' ? '支线工作树' : '线别认不出') + '）',
    '身份句：扫 ' + Object.keys(docs).length + ' 页（含 ' + wantFace.join(' / ') + '）命中 ' + idHits +
      ' 处（引述 ' + idQuoted + '、现行承诺等于稳定版 ' + idLiveAtStable + '），红 ' + idReds +
      ' 处；判据只拦「大于 main 的 ' + (stable || '读不出') + '」那一形',
    '冻结口径：真源=' + fz.stance + '（' + (fz.at || fz.short) + '）（冻结 ' + fz.hits.frozen +
      ' / 并进正式版 ' + fz.hits.live + '）· 反着说扫 ' + fClaims.length + ' 族命中 ' + fHits +
      ' 处（引述不判 ' + fQuoted + (fZeroOk ? ' · 一处都没有：现状合法' : '') + '），红 ' + fReds +
      ' 处· 面=' + (fz.stance === 'frozen' || fz.stance === 'live'
        ? Object.keys(docs).length + (truth.facade ? '+门面' : '') + ' 页'
        : '本轮没能比')
  ];
  return { ok: problems.length === 0, problems: problems, stats: stats, claims: claims, skipped: skipped, line: line };
}

/** 干净夹具：三条句式各一处（照 AGENTS §3.8 实测形状写），并把"不该算"的形状各埋一条诱饵。 */
function cleanFixture() {
  return {
    'AGENTS.md': [
      '# 守则',
      '',
      '8. **发布线：稳定版在 `main`（当前 1.3.2）已冻结；实验支线 `exp/1.3.3` 继续维护，预览通道在发** ——',
      '   **已经转正的那一版不再追加改动** —— 不再往 `v1.3.2` 并修复，也不再换它的 `omitone.zip` 与说明书附件；',
      '   **但实验版不许被孤立**：每轮把 `main` 合进 `exp/1.3.3`，并把 `version` / `version_name` 保持在实验支线自己的版本',
      '   稳定版的 experimental（当前 **1.3.3 experimental**（不另升号））—— 本机实验版必须先吃到正式版的全部修复。',
      '   **（恢复预览时）实验版支线（旧名 `exp/1.3.1` / `exp/1.3.2` 保留为归档）是草稿本，门面在 `main`。**',
      '     - **`main` 只动 `README.md`，代码文件一个都不改**；支线推 `exp/1.3.3`，门面推 `main`。',
      '',
      '```',
      '围栏里这句用户看不见：支线推 `exp/9.9.9`',
      '围栏里这句也不算承诺：后续所有改动直接进正式版',
      '```',
      '<!-- 注释里这句不算：稳定版在 `main`（当前 9.9.9） -->',
      '<!-- 注释里这句不算：正式版已冻结，不再追加改动 -->',
      ''
    ].join('\n'),
    'README.md': '# 门面\n\n这里只说装哪一份：`releases/latest` 是 `v1.3.2`。\n',
    'HANDOVER.md': '> 状态：`v1.3.2` 的 `omitone.zip` 换过、`verify v1.3.2` 通过；分支 `exp/1.3.1`（2026-11-19 从稳定版切出来，历史快照）。\n',
    'tools/README.md': '# 工具\n\n`exp/1.3.2` 那条线的规矩原本是 AGENTS §3.8 里一句「别跑那条命令」（历史叙述）。\n',
    // —— 身份面三页（批次 290）：各埋一种"该红/不该红"的形状 ——
    'docs/manual.html': [
      '<h3>9.3 1.3.2 正式版改了什么</h3>',
      '<p>这一本对着 <b>1.3.3 实验版</b> 写；<b>①②</b> 那两枚是正式版 1.3.2 的下载入口。</p>',
      '<p>旧稿留下的注释不算承诺：<!-- 1.3.7 正式版 -->这行用户看不到。</p>',
      '```',
      '围栏里这句用户看不见：1.3.6 正式版',
      '```',
      '',
      '<!-- 注释里这句冻结口径不算承诺：正式版已冻结，不再追加改动 -->',
      ''
    ].join('\n'),
    'release-notes-preview.md': '# 预览版说明\n\n- 预览包每轮收口都在发，跟着实验支线走。\n',
    'release-notes-1.3.2.md': '# Omitone 1.3.2 正式版\n\n- 这一版是稳定线，附件与说明书都已核验。\n',
    'release-notes-1.3.3.md': [
      '# Omitone 1.3.3 实验版（未转正）',
      '',
      '- 正式版 1.3.2 已冻结；这一版还在实验支线上，要转正由作者点单。',
      '- CHANGELOG 里「1.3.3 — 正式版」那一节按史实保留，不构成承诺。',
      ''
    ].join('\n')
  };
}

function cleanTruth() {
  return {
    stable: { version: '1.3.2', versionName: '1.3.2' },
    exp: { version: '1.3.3', versionName: '1.3.3 experimental' },
    branch: 'exp/1.3.3',
    facadeLabel: 'main:README.md',
    facade: '![版本](https://img.shields.io/badge/版本-1.3.2-orange)\n![通道](https://img.shields.io/badge/通道-正式版%20·%201.3.2-green)\n'
  };
}

/** 在夹具里把 `from` 换成 `to`（每份文件里的每一处），供反向验证用。 */
function mutate(files, from, to) {
  var out = {};
  Object.keys(files).forEach(function (k) {
    out[k] = String(files[k]).split(from).join(to);
  });
  return out;
}

function runSelfTest() {
  var cases = [];
  var okAll = true;
  function record(label, cond, detail) {
    cases.push({ label: label, pass: !!cond, detail: detail || '' });
    if (!cond) okAll = false;
  }
  function run(docs, truth) {
    return auditFiles({ docs: docs, truth: truth == null ? cleanTruth() : truth });
  }

  var clean = run(cleanFixture());
  var cleanShape = clean.claims.filter(function (c) { return c.line && c.key !== IDENTITY_KEY; });
  record('①干净夹具 0 条问题，四条句式各扫到 1 处',
    clean.ok && cleanShape.length === 4,
    clean.problems.join(' | ') + ' / ' + clean.claims.map(function (c) { return c.key || c.text; }).join(' '));
  var hist = clean.claims.filter(function (c) { return /1\.3\.1|1\.3\.2.*归档|9\.9\.9/.test(c.text); });
  record('②历史快照句（分支 `exp/1.3.1`、旧名 `exp/1.3.2` 保留为归档）一条都不报',
    clean.ok && hist.length === 0, hist.map(function (c) { return c.text; }).join(' | '));

  var stale = run(mutate(cleanFixture(), '支线推 `exp/1.3.3`', '支线推 `exp/1.3.2`'));
  record('③「支线推」退成旧支线号 → 恰好红那一条且点名句式',
    !stale.ok && stale.problems.length === 1 && /支线推/.test(stale.problems[0]),
    stale.problems.join(' | '));

  var wrong = run(mutate(cleanFixture(), '稳定版在 `main`（当前 1.3.2）', '稳定版在 `main`（当前 1.3.1）'));
  record('④「稳定版在」写成 1.3.1 而 main 是 1.3.2 → 红（用户点单那一族）',
    !wrong.ok && wrong.problems.length === 1 && /稳定版在/.test(wrong.problems[0]),
    wrong.problems.join(' | '));

  var fenced = run(mutate(cleanFixture(), '支线推 `exp/9.9.9`', '支线推 `exp/8.8.8`'));
  record('⑤围栏代码块里的错号不算承诺（摘掉掩码这一手它就会红）',
    fenced.ok, fenced.problems.join(' | '));
  var commented = run(mutate(cleanFixture(), '稳定版在 `main`（当前 9.9.9）', '稳定版在 `main`（当前 8.8.8）'));
  record('⑥HTML 注释里的错号不算承诺',
    commented.ok, commented.problems.join(' | '));

  var rewritten = run({ 'README.md': '这一页把发布线整个换了说法：走的是主干与试验分支。\n' });
  var noShape = rewritten.problems.filter(function (p) { return /都没扫到/.test(p); });
  record('⑦句式被整体改写光 → 四条卫生格各红一条，不许打印通过',
    !rewritten.ok && noShape.length === 4, '卫生红 ' + noShape.length + ' 条：' + rewritten.problems.join(' | '));

  var blind = run(cleanFixture(), { stable: null, stableWhy: 'git 超时', exp: cleanTruth().exp, branch: 'exp/1.3.3', facade: '', facadeWhy: 'git 超时' });
  record('⑧main 读不出 → 「稳定版真源读不出」与「门面读不出」各占一格，不塌进通过',
    !blind.ok && blind.problems.some(function (p) { return /稳定版真源读不出/.test(p); })
      && blind.problems.some(function (p) { return /门面那一页读不出/.test(p); })
      && blind.problems.filter(function (p) { return /句式/.test(p); }).length === 0,
    blind.problems.join(' | '));

  var notStable = run(cleanFixture(), (function () { var t = cleanTruth(); t.stable = { version: '1.3.2', versionName: '1.3.2 experimental' }; return t; })());
  record('⑨main 的 version_name 带 experimental → 红（稳定线不许挂实验身份）',
    notStable.problems.some(function (p) { return /稳定线不该带实验身份/.test(p); }),
    notStable.problems.join(' | '));

  var noExpTag = run(cleanFixture(), (function () { var t = cleanTruth(); t.exp = { version: '1.3.3', versionName: '1.3.3' }; return t; })());
  record('⑩工作树 version_name 丢了 experimental → 红',
    noExpTag.problems.some(function (p) { return /支线身份丢了/.test(p); }),
    noExpTag.problems.join(' | '));

  var offBranch = run(cleanFixture(), (function () { var t = cleanTruth(); t.branch = 'exp/1.3.2'; return t; })());
  record('⑪分支名与 manifest 版本不同数 → 红且两个数都印出来',
    offBranch.problems.some(function (p) { return /分支名与版本号不同数/.test(p) && /exp\/1\.3\.2/.test(p); }),
    offBranch.problems.join(' | '));

  var badgeOff = run(cleanFixture(), (function () { var t = cleanTruth(); t.facade = '![版本](https://img.shields.io/badge/版本-1.3.1-orange)\n'; return t; })());
  record('⑫门面徽章与 main manifest 不符 → 红（用户看到的数就是错的）',
    badgeOff.problems.some(function (p) { return /门面给用户的版本号/.test(p); }),
    badgeOff.problems.join(' | '));

  var noBadge = run(cleanFixture(), (function () { var t = cleanTruth(); t.facade = '# 门面\n\n这一版把徽章整行删了。\n'; return t; })());
  record('⑬门面一枚徽章都没有 → 「没能比」单独说话，不许读成对上了',
    noBadge.problems.some(function (p) { return /一枚版本徽章都没扫到/.test(p); }),
    noBadge.problems.join(' | '));

  var compact = run(mutate(mutate(cleanFixture(), '稳定版在 `main`（当前 1.3.2）', '稳定版在 `main`（当前1.3.2）'),
    '支线推 `exp/1.3.3`', '支线推 `origin/exp/1.3.3`'));
  record('⑭无空格的「（当前1.3.2）」与带 `origin/` 前缀的写法都要抓到（换写法不许静默脱检）',
    compact.ok && compact.claims.filter(function (c) { return c.key === 'stable-in-main'; }).length === 1
      && compact.claims.filter(function (c) { return c.key === 'push-exp'; }).length === 1,
    compact.problems.join(' | ') + ' / ' + compact.claims.map(function (c) { return c.text; }).join(' | '));

  record('⑮CHANGELOG 与说明书不在**四条句式**那一面里（历史条目按史实不回改，说明书只进身份面）',
    DOCS.indexOf('CHANGELOG.md') === -1 && DOCS.indexOf('docs/manual.html') === -1,
    DOCS.join(' / '));

  // —— 站错线那一族（任务 #96 要在 main 上跑全量套件：这条尺自己在稳定线上必须先不误报）——
  function mainTruth(extra) {
    var t = {
      stable: { version: '1.3.2', versionName: '1.3.2' },
      exp: null, expWhy: '稳定线的工作树里没有实验支线那一份',
      branch: 'main',
      facadeLabel: '工作树 README.md',
      facade: cleanTruth().facade
    };
    Object.keys(extra || {}).forEach(function (k) { t[k] = extra[k]; });
    return t;
  }
  var onMain = run(cleanFixture(), mainTruth());
  record('⑯站在稳定线（branch=main）：支线那三格记"本轮没比"且**不红**，同时把没比这件事印出来',
    onMain.ok && onMain.skipped.length === 3 && onMain.stats.join(' ').indexOf('本轮**没比**') >= 0,
    onMain.problems.join(' | ') + ' / skipped=' + onMain.skipped.length + ' / ' + onMain.stats.join(' § '));

  var mainBad = run(mutate(cleanFixture(), '稳定版在 `main`（当前 1.3.2）', '稳定版在 `main`（当前 1.3.1）'), mainTruth());
  record('⑰稳定线上照样比稳定版那一格：写成 1.3.1 而工作树是 1.3.2 → 红',
    !mainBad.ok && mainBad.problems.some(function (p) { return /稳定版在/.test(p); }),
    mainBad.problems.join(' | '));

  var mainExpTag = run(cleanFixture(), mainTruth({ stable: { version: '1.3.2', versionName: '1.3.2 experimental' } }));
  record('⑱稳定线的工作树 `version_name` 挂着 experimental → 红（正式版报废那一族的形状）',
    mainExpTag.problems.some(function (p) { return /稳定线的 `version_name` 带着 experimental/.test(p); }),
    mainExpTag.problems.join(' | '));

  var offLine = run(cleanFixture(), { stable: null, exp: null, branch: 'fix/whatever', facade: cleanTruth().facade });
  record('⑲线别认不出（分支既不是 main 也不是 exp/*）→ 单独红且不许打印通过',
    !offLine.ok && offLine.problems.some(function (p) { return /认不出的发布线/.test(p); })
      && offLine.skipped.length === 0,
    offLine.problems.join(' | ') + ' / skipped=' + offLine.skipped.length);

  // 门面来源的名字要跟着线别走：在稳定线上把红写成「main:README.md」是一次凭空指认（读到的是工作树那份）
  var mainBadgeOff = run(cleanFixture(), mainTruth({ facade: '![版本](https://img.shields.io/badge/版本-1.3.9-orange)\n' }));
  record('⑳稳定线上门面徽章不符 → 红句点名「工作树 README.md」，不许写成 main:',
    mainBadgeOff.problems.some(function (p) { return /门面给用户的版本号/.test(p) && /工作树 README\.md/.test(p) && p.indexOf('main:') === -1; }),
    mainBadgeOff.problems.join(' | '));

  var srcLabel = run(cleanFixture(), mainTruth());
  record('㉑门面那一格的来源名按线别标注（稳定线=工作树 README.md，不许仍印 main:）',
    srcLabel.stats.join(' ').indexOf('门面[工作树 README.md]') >= 0
      && run(cleanFixture(), cleanTruth()).stats.join(' ').indexOf('门面[main:README.md]') >= 0,
    srcLabel.stats.join(' § '));

  // —— 身份句那一族（批次 290，队列 #98）——
  var idClean = clean.claims.filter(function (c) { return c.key === IDENTITY_KEY; });
  record('㉒干净夹具的身份面有命中且 0 条红（每处都登记，含引述句）',
    clean.ok && idClean.length > 0 && idClean.every(function (c) { return !!c.file && !!c.line; }),
    '命中 ' + idClean.length + ' 处：' + idClean.map(function (c) { return c.file + ':' + c.line + c.text; }).join(' | '));

  var idHigh = run(mutate(cleanFixture(), '9.3 1.3.2 正式版', '9.3 1.3.4 正式版'));
  record('㉓手册标题写成「1.3.4 正式版」而 main 是 1.3.2 → 恰好红那一条且点名文件行号',
    !idHigh.ok && idHigh.problems.length === 1 && /docs\/manual\.html:1/.test(idHigh.problems[0])
      && /1\.3\.4/.test(idHigh.problems[0]) && /不存在/.test(idHigh.problems[0]),
    idHigh.problems.join(' | '));

  var idOther = run(mutate(cleanFixture(), '9.3 1.3.2 正式版', '9.3 1.4.0 正式版'));
  record('㉔换一个版本号照样红（尺读的是「大于稳定版」，不是写死 1.3.3）',
    idOther.problems.some(function (p) { return /1\.4\.0/.test(p) && /main 是 1\.3\.2/.test(p); }),
    idOther.problems.join(' | '));

  var idHist = run(mutate(cleanFixture(), '1.3.3 — 正式版', '1.3.9 — 正式版'));
  record('㉕带「按史实／不构成承诺」的引述句不报红（破折号写法也要认得到形状，只免判定）',
    idHist.claims.some(function (c) { return c.text === '1.3.9 — 正式版' && c.quoted === true; }) && idHist.ok,
    idHist.problems.join(' | ') + ' / ' + idHist.claims.filter(function (c) { return c.key === IDENTITY_KEY; })
      .map(function (c) { return c.text + (c.quoted ? '(引)' : ''); }).join(' | '));

  var idFence = run(mutate(cleanFixture(), '1.3.6 正式版', '1.3.9 正式版'));
  record('㉖围栏代码块里的假身份不算承诺（摘掉掩码这一手它就会红）',
    idFence.ok, idFence.problems.join(' | '));
  var idComment = run(mutate(cleanFixture(), '1.3.7 正式版', '1.3.9 正式版'));
  record('㉗HTML 注释里的假身份不算承诺',
    idComment.ok, idComment.problems.join(' | '));

  var idQuiet = run(mutate(cleanFixture(), '正式版', '稳定通道'));
  record('㉘整套身份面被改写光（命中 0 处）→ 卫生格红，不许打印通过',
    !idQuiet.ok && idQuiet.problems.some(function (p) { return /身份面/.test(p) && /命中 0 处/.test(p); }),
    idQuiet.problems.join(' | '));

  var noFace = cleanFixture();
  delete noFace['docs/manual.html'];
  var idMiss = run(noFace);
  record('㉙身份面少一页 → 「缺页」单独红，不许读成"扫过了"',
    !idMiss.ok && idMiss.problems.some(function (p) { return /身份句那一面缺页/.test(p) && /docs\/manual\.html/.test(p); }),
    idMiss.problems.join(' | '));

  var idBlind = run(cleanFixture(), (function () { var t = cleanTruth(); t.stable = null; t.stableWhy = 'git 超时'; return t; })());
  record('㉚稳定版真源读不出时，身份句只登记不判定，且「没能比」单独说话',
    !idBlind.ok && idBlind.problems.some(function (p) { return /本轮没能比/.test(p); })
      && !idBlind.problems.some(function (p) { return /不存在/.test(p); }),
    idBlind.problems.join(' | '));

  record('㉛身份面与句式面是两份名单（说明书照旧不进四条句式）',
    DOCS.indexOf('docs/manual.html') === -1 && IDENTITY_EXTRA.indexOf('docs/manual.html') >= 0
      && IDENTITY_EXTRA.indexOf('release-notes-preview.md') >= 0
      && releaseNotesDoc(cleanTruth()).doc === 'release-notes-1.3.3.md'
      && releaseNotesDoc(mainTruth()).doc === 'release-notes-1.3.2.md'
      && releaseNotesDoc({}).doc === '' && /无从判定/.test(releaseNotesDoc({}).why),
    'DOCS=' + DOCS.join(' / ') + ' · 身份面多出 ' + IDENTITY_EXTRA.join(' / ') +
      ' · 线别推的说明页=' + releaseNotesDoc(cleanTruth()).doc + '/' + releaseNotesDoc(mainTruth()).doc);

  record('㉜semGt 三段号逐位比：1.3.10 大于 1.3.9，1.3.2 不大于 1.3.2，读不出当 0',
    semGt('1.3.10', '1.3.9') && !semGt('1.3.9', '1.3.10') && !semGt('1.3.2', '1.3.2')
      && semGt('1.4.0', '1.3.99') && !semGt('1.3.2', null) && !semGt(null, '1.3.2'),
    '1.3.10>1.3.9=' + semGt('1.3.10', '1.3.9'));

  // —— 冻结口径那一族（批次 294，队列 #103）——
  record('㉝真源读到的是「已冻结」：读回来的行号与两样形状的条数都印在 stats 里',
    readFreezeStance(cleanFixture()['AGENTS.md']).stance === 'frozen'
      && clean.stats.join(' § ').indexOf('冻结口径：真源=frozen（AGENTS.md:3）（冻结 2 / 并进正式版 0）') >= 0,
    clean.stats.join(' § '));

  var fzInject = (function () {
    var f = cleanFixture();
    f['HANDOVER.md'] += '\n后续所有改动直接进正式版。\n';
    return run(f);
  })();
  record('㉞冻结口径下写「改动直接进正式版」→ 恰好红一条且点名文件行号',
    !fzInject.ok && fzInject.problems.length === 1 && /HANDOVER\.md:3/.test(fzInject.problems[0])
      && /已冻结/.test(fzInject.problems[0]) && /改动直接进正式版/.test(fzInject.problems[0]),
    fzInject.problems.join(' | '));

  var fzQuote = (function () {
    var f = cleanFixture();
    f['HANDOVER.md'] += '\n> 旧那句「后续所有改动直接进正式版」是 2026-11-29 的口径，已被叫停。\n';
    return run(f);
  })();
  record('㉟同句子带「旧那句／的口径／叫停」→ 只登记不判定（盘上那两处都是这种形状）',
    fzQuote.ok && fzQuote.stats.join(' ').indexOf('反着说扫 3 族命中 1 处（引述不判 1') >= 0,
    fzQuote.problems.join(' | ') + ' § ' + fzQuote.stats.join(' § '));

  var flipFix = mutate(mutate(cleanFixture(),
    '（当前 1.3.2）已冻结；实验支线 `exp/1.3.3` 继续维护，预览通道在发',
    '（当前 1.3.2）；实验支线 `exp/1.3.3` 继续维护'),
    '**已经转正的那一版不再追加改动** —— 不再往 `v1.3.2` 并修复，也不再换它的 `omitone.zip` 与说明书附件；',
    '**后续所有改动直接进正式版** —— 每轮都要换一次它的 `omitone.zip` 与说明书附件；');
  var fzFlip = run(flipFix);
  record('㊱方向反过来也管用：真源是「并进正式版」时，写「正式版已冻结」照样红',
    readFreezeStance(flipFix['AGENTS.md']).stance === 'live'
      && !fzFlip.ok && fzFlip.problems.length === 1 && /release-notes-1\.3\.3\.md:3/.test(fzFlip.problems[0])
      && /未冻结/.test(fzFlip.problems[0]) && /已冻结/.test(fzFlip.problems[0]),
    fzFlip.problems.join(' | ') + ' § 真源=' + readFreezeStance(flipFix['AGENTS.md']).stance);

  var fzBoth = (function () {
    var f = cleanFixture();
    f['AGENTS.md'] = f['AGENTS.md'].replace('门面在 `main`。**', '门面在 `main`。**\n   后续所有改动直接进正式版。');
    return run(f);
  })();
  record('㊲真源自己就反着说（同一窗口两种口径）→ 红的是「自相矛盾」那一格，不是文档',
    !fzBoth.ok && fzBoth.problems.length === 1 && /自相矛盾/.test(fzBoth.problems[0])
      && /冻结 2 处、并进正式版 1 处/.test(fzBoth.problems[0]),
    fzBoth.problems.join(' | '));

  var fzBlind = run(mutate(cleanFixture(), '发布线：稳定版在', '发布线（换了说法）稳定版在'));
  record('㊳锚点被整段改写 → 「真源读不出」单独红，不许读成"口径没问题"，且 stats 也印出读不出的原因',
    !fzBlind.ok && fzBlind.problems.length === 1 && /冻结口径」真源读不出/.test(fzBlind.problems[0])
      && /没扫到锚点/.test(fzBlind.problems[0]) && /锚点没扫到/.test(fzBlind.stats[5] || ''),
    fzBlind.problems.join(' | ') + ' § ' + (fzBlind.stats[5] || '(没有第 6 行)'));

  var fzFace = (function () {
    var t = cleanTruth();
    t.facade += '\n每轮收口都要替换一次正式版那两个附件。\n';
    return run(cleanFixture(), t);
  })();
  record('㊴门面那一页也在扫面上：反着说的那句要点名「main:README.md」（不是凭空指认工作树）',
    !fzFace.ok && fzFace.problems.length === 1 && /main:README\.md:4/.test(fzFace.problems[0])
      && /每轮收口都要替换/.test(fzFace.problems[0]),
    fzFace.problems.join(' | '));

  var fzMain = run(cleanFixture(), mainTruth());
  record('㊵站在稳定线：冻结口径照旧比（门面取工作树那份），干净夹具仍 0 条红',
    fzMain.ok && fzMain.stats[5].indexOf('冻结口径：真源=frozen') === 0
      && fzMain.stats[5].indexOf('+门面') > 0,
    fzMain.stats.join(' § '));

  record('㊶stats 交出 6 行且第 6 行以「冻结口径：」开头（文档里那句手抄的格数由这一行读回来）',
    clean.stats.length === 6 && /^冻结口径：/.test(clean.stats[5]),
    '行数=' + clean.stats.length + ' / 第 6 行=' + clean.stats[5]);

  cases.forEach(function (c) {
    console.log((c.pass ? '  [ok] ' : '  [XX] ') + c.label + (c.pass || !c.detail ? '' : ' —— ' + c.detail));
  });
  console.log(okAll ? '自证通过（共 ' + cases.length + ' 格）' : '自证失败（共 ' + cases.length + ' 格）');
  return okAll;
}

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) {
    process.exitCode = runSelfTest() ? 0 : 2;
    return;
  }
  var truth = readTruth();
  var docs = {};
  var face = DOCS.concat(IDENTITY_EXTRA);
  var rn = releaseNotesDoc(truth);
  if (rn.doc) face.push(rn.doc);
  face.forEach(function (f) {
    var p = path.join(ROOT, f);
    if (fs.existsSync(p)) docs[f] = readText(p);
  });
  var r = auditFiles({ docs: docs, truth: truth });
  var stable0 = truth.stable && truth.stable.version;
  var exp0 = truth.exp && truth.exp.version;
  var missing = DOCS.filter(function (f) { return !docs[f]; });
  if (missing.length) r.problems.push('该扫的页面读不到：' + missing.join(' / ') + '（读不到不许当"没问题"）');
  if (r.problems.length) r.ok = false;
  if (argv.indexOf('--json') >= 0) {
    console.log(JSON.stringify({
      ok: r.ok, line: r.line, skipped: r.skipped, truth: truth, stats: r.stats,
      claims: r.claims.map(function (c) { return c.file + ':' + c.line + ' ' + c.text; }),
      problems: r.problems
    }, null, 2));
  } else {
    r.claims.forEach(function (c) {
      console.log('  命中 ' + c.file + (c.line ? ':' + c.line : '') + ' 「' + c.text + '」');
    });
    r.stats.forEach(function (s) { console.log('  ' + s); });
    if (r.ok) {
      console.log('✓ 发布线对账通过（站在' + (r.line === 'exp' ? '实验支线' : r.line === 'main' ? '稳定线' : '认不出的那条线')
        + '）：稳定版=' + (stable0 || '读不出') + ' · 支线=' + (r.line === 'main' ? '本轮没比' : (exp0 || '读不出'))
        + '（分支 ' + truth.branch + '），文档 ' + r.claims.length + ' 处逐个与 git 比过（CHANGELOG 按史实不扫）');
    } else {
      r.problems.forEach(function (p) { console.log('✗ ' + p); });
    }
  }
  process.exitCode = r.ok ? 0 : 1;
}

if (require.main === module) main();

module.exports = {
  NAME: '发布线版本号文档对账',
  DOCS: DOCS,
  CELLS: CELLS,
  IDENTITY_KEY: IDENTITY_KEY,
  IDENTITY_EXTRA: IDENTITY_EXTRA,
  IDENTITY_QUOTE: IDENTITY_QUOTE,
  FREEZE_KEY: FREEZE_KEY,
  FREEZE_SRC_DOC: FREEZE_SRC_DOC,
  FREEZE_WINDOW: FREEZE_WINDOW,
  FREEZE_QUOTE: FREEZE_QUOTE,
  FREEZE_CLAIM_LIVE: FREEZE_CLAIM_LIVE,
  FREEZE_CLAIM_FROZEN: FREEZE_CLAIM_FROZEN,
  readFreezeStance: readFreezeStance,
  releaseNotesDoc: releaseNotesDoc,
  semGt: semGt,
  maskInvisible: maskInvisible,
  readTruth: readTruth,
  facadeBadges: facadeBadges,
  audit: auditFiles,
  auditFiles: auditFiles,
  cleanFixture: cleanFixture,
  cleanTruth: cleanTruth,
  mutate: mutate,
  runSelfTest: runSelfTest
};
