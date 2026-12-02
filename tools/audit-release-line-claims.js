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
// CHANGELOG 故意不在这里（见头注）；docs/manual.html 也不在 —— 那是用户向说明书，
// 教的是「怎么装哪一版」，不承诺 git 里的分支号（由第 27/30 项各自看住）。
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

  var stats = [
    '真源：main=' + (stable || '读不出') + (truth.stable ? '/' + truth.stable.versionName : '') +
      (line === 'main' ? '（工作树那份）' : '') +
      ' · 工作树=' + (exp || (skipExp ? '稳定线没有' : '读不出')) + (truth.exp ? '/' + truth.exp.versionName : '') +
      ' · 分支=' + (expBranch || '读不出'),
    '文档命中 ' + claims.length + ' 处（' + CELLS.map(function (c) { return c.key + '×' + perCell[c.key]; }).join(' / ') + '）',
    '门面[' + (truth.facadeLabel || (truth.facade ? '未标注来源' : '未取到')) + ']：' + (truth.facade ? (facadeBadges(truth.facade) ? facadeBadges(truth.facade).map(function (b) { return b.kind + '-' + b.value; }).join(' / ') : '一枚徽章都没扫到') : '读不出（' + (truth.facadeWhy || '没给') + '）'),
    skipExp ? '支线那一侧 ' + skipped.length + ' 处本轮**没比**（稳定线的工作树里没有实验支线那份）—— 不是"比过且一致"'
      : '四条句式全部与 git 比过（' + (line === 'exp' ? '支线工作树' : '线别认不出') + '）'
  ];
  return { ok: problems.length === 0, problems: problems, stats: stats, claims: claims, skipped: skipped, line: line };
}

/** 干净夹具：三条句式各一处（照 AGENTS §3.8 实测形状写），并把"不该算"的形状各埋一条诱饵。 */
function cleanFixture() {
  return {
    'AGENTS.md': [
      '# 守则',
      '',
      '8. **发布线：稳定版在 `main`（当前 1.3.2）；实验支线 `exp/1.3.3` 继续维护，预览通道暂停** ——',
      '   **但实验版不许被孤立**：每轮把 `main` 合进 `exp/1.3.3`，并把 `version` / `version_name` 保持在实验支线自己的版本',
      '   稳定版的 experimental（当前 **1.3.3 experimental**（不另升号））—— 本机实验版必须先吃到正式版的全部修复。',
      '   **（恢复预览时）实验版支线（旧名 `exp/1.3.1` / `exp/1.3.2` 保留为归档）是草稿本，门面在 `main`。**',
      '     - **`main` 只动 `README.md`，代码文件一个都不改**；支线推 `exp/1.3.3`，门面推 `main`。',
      '',
      '```',
      '围栏里这句用户看不见：支线推 `exp/9.9.9`',
      '```',
      '<!-- 注释里这句不算：稳定版在 `main`（当前 9.9.9） -->',
      ''
    ].join('\n'),
    'README.md': '# 门面\n\n这里只说装哪一份：`releases/latest` 是 `v1.3.2`。\n',
    'HANDOVER.md': '> 状态：`v1.3.2` 的 `omitone.zip` 换过、`verify v1.3.2` 通过；分支 `exp/1.3.1`（2026-11-19 从稳定版切出来，历史快照）。\n',
    'tools/README.md': '# 工具\n\n`exp/1.3.2` 那条线的规矩原本是 AGENTS §3.8 里一句「别跑那条命令」（历史叙述）。\n'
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
  record('①干净夹具 0 条问题，四条句式各扫到 1 处',
    clean.ok && clean.claims.filter(function (c) { return c.line; }).length === 4,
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

  record('⑮CHANGELOG 与说明书不在扫描面里（历史条目与用户向文档各归别的尺）',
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
  DOCS.forEach(function (f) {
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
