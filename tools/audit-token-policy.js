#!/usr/bin/env node
/* audit-token-policy.js —— 核「谈令牌清理的那一页，必须同时写着现行口径」（批次 328，队列 #120）。
 *
 * 为什么要这一条：
 *   批次 314 量到的现场缺陷是**句子层面的**：`tools/README.md` 当时写着
 *   「用完**立刻 revoke 并删掉**，它不该长期留在磁盘上；顺序是"发版 → 核验远端 → 再删令牌"」，
 *   而用户 2026-11-21 已经把口径改成「一个月有效期内每轮直接复用、不许催 revoke、不许主动删那份文件」。
 *   那句话不报错、不留日志，只会让下一轮接手的人**照着删掉自己的令牌**，
 *   然后 Release 与附件发不出去（§7.5 记载的那次真实翻车就是同一族）。
 *   跨页各写一份，就必然各自漂移 —— 这是 §3.8 那句「同一件事的口径要有真源」在令牌这一族的形状。
 *
 * 判据为什么是「按页反 polarity」而不是「禁句 + 掩码表」（**两族都量过才选的，不是拍的**）：
 *   一次性只读探针（`.workbuddy/probe120-1fd1c8df.js` / `probe120b-1fd1c8df.js`，跑完即删）量到的阶梯：
 *   ① 跟踪文件 **553 行**含「删掉／删除／清理／revoke／撤销／抹掉／回收」；
 *      叠「令牌」主语 → 13 行；再排否定句（不许／不要／不该／别／禁止）→ 5 行；
 *      再排史实句（当时／按史实／已作废／叫停）→ 3 行；再排**顺序句**（才谈／再谈／之后／核验远端）→ **1 行**。
 *   ② 剩下那 1 行是 `HANDOVER.md:906`「⚠️ **令牌还没 revoke。** …本次实测仍有效」—— **一句真话**。
 *      也就是说这一族的假红面 = 1、真阳性 = **0**：批次 314 那句**违纪原话**在 L2 被「不该」拦掉、
 *      在 L4 被同一行的「顺序是…」拦掉，**命令句与免责句躺在同一行里，行级掩码天生分不开它们**。
 *   ③ 反手把口径摘掉再测禁句表，命中数还从 11 涨到 13 —— 修它的那段话自己就带着 needle（§5 自指族）。
 *   ⇒ 结论：**禁句 + 行级掩码表**这一族放弃（承重全在手抄词表上，且对 motivating bug 结构性失明）。
 *     换成反向极性：**允许页面怎么写，只要这一页同时把现行口径写在场里**。
 *     同一发探针按这个形状复量（`.workbuddy/probe120c-1fd1c8df.js`）：干净树「谈清理 3 页 / 缺口径 **0** 页」，
 *     而 314 改前那一版「缺口径 **1** 页」且点名的正是 `tools/README.md` —— 假红 0、真阳性 1，两格都过才立尺。
 *
 * 判据口径（**故意做窄**，同 §5「会误报的守卫和没有守卫一样害人」）：
 *   ① 射程 = **同一行**里既出现「令牌／ghtoken」主语、又出现「删／revoke／清理」这一族动词。
 *      只谈令牌不谈清理的页（「令牌存在用户主目录里」）**不进射程**；只谈删临时文件的页也不进射程。
 *   ② 要求的是**同一页之内**出现至少一句现行口径标记（不要求同一行 —— ① 的教训正是要避免行级配对）。
 *   ③ `CHANGELOG.md` **整页豁免**：那是台账，按史实不回改（§4 末），
 *      而批次 314 那一节把违纪原话**逐字留着当史实**并旁边补更正 —— 把它拖进射程就是判台账违纪。
 *   ④ 本工具自己与 `tools/check.js` **也豁免**：两份都要把那几枚口径短语当字面量写进源码
 *      （⑤ 那一格还逐枚枚举），不豁免就是判据吃自己的输出（§5「自述 0 处的那句话自己就带着那个 needle」）。
 *   ⑤ 读不出分两格，谁都不许塌进谁：**git 列不出面** → 红「面读不出」；
 *      **某一页列出了却读不到** → 红「没能比」；两者都不许被读成「0 页违纪所以通过」（§2 #12）。
 *   ⑥ 整面**一页都没谈清理，且豁免页里也没一页谈清理** → 单独红：措辞被整体改写时扫描会静默变成 0 命中，
 *      那是最坏的一种绿（§2 #21）。把豁免页那一维算进来是因为：**台账还在说这件事**就证明尺没瞎，
 *      只是这一轮没有非豁免页需要被管 —— 那与「口径被整体改写掉」是两件事。
 *
 * 用法：
 *   node tools/audit-token-policy.js              # 只印结论与统计
 *   node tools/audit-token-policy.js --report     # 逐页把「命令句在第几行 / 口径句在第几行」印出来
 *   node tools/audit-token-policy.js --json       # 机器可读出口（stats / talking / missing）
 *   node tools/audit-token-policy.js --selftest   # 纯内存逐格对照，一个字节都不落盘
 *
 * 退出码：0 通过 / 1 有页违纪 / 2 尺自己读不出（面或某页）/ 3 自测红。
 */

'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var NAME = 'audit-token-policy.js';
var ROOT = path.join(__dirname, '..');

/* ------------------------------------------------ 判据表（真源就这两张） */

// 主语：这一行谈的是不是令牌
var SUBJECT_ALTS = ['令牌', 'ghtoken'];
// 动词：是不是在说"把它删了／撤销掉"这一族动作
var CLEANUP_ALTS = ['revoke', '撤销', '回收站', '删掉', '删除', '清理', '抹掉', '留在磁盘', '留在盘'];
// 现行口径标记（用户 2026-11-21 的口径）：任一在场即算这一页说的是现行规矩
var SANCTION_ALTS = [
  '不许催', '不要一直催', '不得催', '不许主动删', '不许主动 rm', '不许 rm',
  '直接复用', '有效期内', '才谈令牌', '再谈清理', '再谈令牌'
];

function altRe(list, flags) {
  return new RegExp(list.map(function (s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('|'), flags || 'i');
}

var SUBJECT = altRe(SUBJECT_ALTS);
var CLEANUP = altRe(CLEANUP_ALTS);
var SANCTION = altRe(SANCTION_ALTS);

// 豁免页（③④）—— 相对仓库根、正斜杠
var EXEMPT = ['CHANGELOG.md', 'tools/' + NAME, 'tools/check.js'];
// 进射程的文件形状：给人／AI 读的那几类
var IN_FACE = /\.(md|markdown|txt|js|cjs|mjs|html)$/i;

/* ------------------------------------------------------------------ 对账 */

function talkingLines(text) {
  var out = [];
  String(text).split(/\r?\n/).forEach(function (line, i) {
    if (SUBJECT.test(line) && CLEANUP.test(line)) {
      out.push({ line: i + 1, quote: line.replace(/\s+/g, ' ').trim().slice(0, 90) });
    }
  });
  return out;
}

function sanctionLine(text) {
  var lines = String(text).split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) if (SANCTION.test(lines[i])) return i + 1;
  return 0;
}

/**
 * @param {Array<{name:string,text:?string}>} opts.pages  text=null 表示这一页读不出
 * @param {Array<string>} [opts.exempt]                    注入用（自测要能关掉豁免证它承重）
 */
function auditPages(opts) {
  var pages = (opts && opts.pages) || [];
  var exempt = opts && opts.exempt ? opts.exempt : EXEMPT;
  var problems = [], warnings = [], talking = [], missing = [], unreadable = [], skipped = 0;

  if (!pages.length) {
    return {
      ok: false, problems: ['面是空的 —— 一个字节都没读到（git 没装／不是仓库／列面失败），' +
        '这一族读不出不许读成"没有一页谈令牌清理"（§2 #12）'],
      warnings: warnings, talking: talking, missing: missing, unreadable: [],
      skipped: 0, stats: ['面读不出 0 页']
    };
  }

  pages.forEach(function (p) {
    if (p.text === null || p.text === undefined) { unreadable.push(p.name); return; }
    if (exempt.indexOf(p.name) >= 0) {
      var hits = talkingLines(p.text);
      if (hits.length && !sanctionLine(p.text)) skipped += 1;
      return;
    }
    var hits2 = talkingLines(p.text);
    if (!hits2.length) return;
    talking.push({ page: p.name, count: hits2.length, first: hits2[0] });
    var sLine = sanctionLine(p.text);
    if (!sLine) {
      missing.push({ page: p.name, first: hits2[0] });
      problems.push(p.name + ' 谈令牌清理 ' + hits2.length + ' 行（首处 :' + hits2[0].line +
        '「' + hits2[0].quote + '」），可整页没有一句现行口径 —— ' +
        '要么补「有效期内直接复用／不许催 revoke／不许主动删那份文件」，要么把那句违纪话写成历史句');
    }
  });

  // ⑥ 卫生格：整面没一页谈清理 = 尺扫不到东西，不是口径统一（豁免页谈过也算"尺没瞎"）
  if (!talking.length && !skipped && !unreadable.length) {
    problems.push('整个面一页都没谈令牌清理（' + pages.length + ' 份里 0 命中）—— ' +
      '一处都没扫到不等于通过：措辞被整体改写时这把尺会静默变成恒绿（§2 #21）');
  }
  // ⑤ 某一页读不出：单独说话，不许塌进"没谈"
  if (unreadable.length) {
    problems.push('有 ' + unreadable.length + ' 页列在面上却读不出（' + unreadable.slice(0, 4).join('、') +
      (unreadable.length > 4 ? ' …' : '') + '）—— 本轮没能比，不许读成"0 页违纪"');
  }

  var stats = ['面 ' + pages.length + ' 份（豁免 ' + EXEMPT.length + ' 页：台账与本尺自己）',
    '谈令牌清理 ' + talking.length + ' 页', '缺现行口径 ' + missing.length + ' 页',
    '读不出 ' + unreadable.length + ' 页'];
  if (skipped) stats.push('豁免页里本会被判的 ' + skipped + ' 页（只计数不判）');

  return {
    ok: problems.length === 0, problems: problems, warnings: warnings,
    talking: talking, missing: missing, unreadable: unreadable,
    skipped: skipped, stats: stats
  };
}

/* -------------------------------------------------------------- 读真面 */

function trackedFiles() {
  try {
    return cp.execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
      .split(/\r?\n/).filter(Boolean);
  } catch (e) {
    return null;
  }
}

function readRealPages() {
  var all = trackedFiles();
  if (!all) return [];
  return all.filter(function (f) { return IN_FACE.test(f); }).map(function (f) {
    var text = null;
    try { text = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (e) { text = null; }
    return { name: f.split(path.sep).join('/'), text: text };
  });
}

/* ------------------------------------------------------------------ 自测 */

function runSelfTest() {
  var cases = [];
  var okAll = true;

  function record(label, pass, detail) {
    cases.push({ label: label, pass: !!pass, detail: detail || '' });
    if (!pass) okAll = false;
  }

  // 注意这一句**故意不含任何口径标记** —— 它要当"谈清理但没带口径"的那一发反面证人。
  var TALK = '- 那份 ghtoken 的清理时机放在下面一节说，先别动手。\n';
  var SANC = '- **口径**：令牌一个月内每轮**直接复用**，不许一直要新令牌。\n';
  var HEADLINE = '- 用完**立刻 revoke 并删掉**，它不该长期留在磁盘上；顺序是"发版 → 核验远端 → 再删令牌"。\n';

  var clean = auditPages({ pages: [{ name: 'AGENTS.md', text: TALK + SANC }] });
  record('①干净夹具（谈清理 + 带口径）→ 0 红且谈清理恰 1 页',
    clean.ok && clean.talking.length === 1 && clean.missing.length === 0,
    clean.stats.join(' / '));

  var stripped = auditPages({ pages: [{ name: 'AGENTS.md', text: TALK }] });
  record('②把口径那一行整行摘掉 → 点名这一页且取证带行号',
    !stripped.ok && stripped.missing.length === 1 && stripped.missing[0].page === 'AGENTS.md' &&
    /:1「/.test(stripped.problems[0] || ''),
    (stripped.problems[0] || '没报').slice(0, 70));

  var decoy = auditPages({ pages: [{ name: 'docs/a.md', text: '- 令牌放在用户主目录下的 `.omitone-release.ghtoken`。\n' }] });
  record('③诱饵页：只谈令牌不谈清理 → 根本不进射程（否则满仓假红）',
    decoy.talking.length === 0,
    decoy.stats.join(' / '));

  var noSubject = auditPages({ pages: [{ name: 'docs/b.md', text: '- 跑完把 `.workbuddy/` 里的一次性脚本删掉。\n' }] });
  record('④诱饵页反方向：只谈"删掉"而主语不是令牌 → 不进射程',
    noSubject.talking.length === 0,
    noSubject.stats.join(' / '));

  var each = SANCTION_ALTS.every(function (alt) {
    var r = auditPages({ pages: [{ name: 'AGENTS.md', text: TALK + '- 口径：' + alt + '。\n' }] });
    return r.ok;
  });
  record('⑤口径表每一型各造一页都认（' + SANCTION_ALTS.length + ' 枚针逐枚试）—— 掺一枚盘上不存在的短语就是空守卫',
    each, '');

  var crossPage = auditPages({ pages: [
    { name: 'docs/c.md', text: HEADLINE },
    { name: 'docs/d.md', text: SANC }
  ] });
  record('⑥命令句与口径句分处两页 → 谈清理那一页照旧红（判据按页，不按全仓）',
    !crossPage.ok && crossPage.missing.length === 1 && crossPage.missing[0].page === 'docs/c.md',
    (crossPage.problems[0] || '没报').slice(0, 60));

  var none = auditPages({ pages: [{ name: 'docs/e.md', text: '# 与令牌无关的一页\n' }] });
  record('⑦整面一处都没扫到 → 单独红「不等于通过」（§2 #21 最坏的一种绿）',
    !none.ok && none.problems.some(function (p) { return /一处都没扫到|一页都没谈/.test(p); }),
    (none.problems[0] || '没报').slice(0, 60));

  var blind = auditPages({ pages: [
    { name: 'AGENTS.md', text: TALK + SANC },
    { name: 'docs/f.md', text: null }
  ] });
  record('⑧某一页列在面上却整个读不到 → 单独占格「没能比」，不许塌进 0 违纪',
    !blind.ok && blind.unreadable.length === 1 &&
    blind.problems.some(function (p) { return /没能比/.test(p); }),
    blind.stats.join(' / '));

  var empty = auditPages({ pages: [] });
  record('⑨面本身读不出（git 列不出面）→ 红而不是"没东西可判"',
    !empty.ok && /面是空的/.test(empty.problems[0] || ''),
    (empty.problems[0] || '没报').slice(0, 50));

  var ledger = auditPages({ pages: [{ name: 'CHANGELOG.md', text: HEADLINE }] });
  record('⑩台账豁免真生效：`CHANGELOG.md` 写违纪原话不判（批次 314 按史实留着当史实）',
    ledger.ok && ledger.skipped === 1,
    ledger.stats.join(' / '));

  var notExempt = auditPages({ pages: [{ name: 'tools/README.md', text: HEADLINE }] });
  record('⑪同一份内容搬到非豁免页 → 当场红（证明 ⑩ 靠的是豁免名单而不是尺哑了）',
    !notExempt.ok && /tools\/README\.md/.test(notExempt.problems[0] || ''),
    (notExempt.problems[0] || '没报').slice(0, 55));

  var real314 = auditPages({ pages: [
    { name: 'tools/README.md', text: HEADLINE },
    { name: 'AGENTS.md', text: TALK + SANC },
    { name: 'HANDOVER.md', text: '- ⚠️ **令牌还没 revoke。** 本次实测仍有效。\n' + SANC }
  ] });
  // 谈清理 3 页：tools/README（违纪那句）+ AGENTS 夹具那句 + HANDOVER 那句「令牌还没 revoke」（真话，带口径所以不红）
  record('⑫真历史阳性：只把 314 改前那句摆上盘（干净页照旧带口径）→ 必须点名 tools/README.md',
    !real314.ok && real314.talking.length === 3 && real314.missing.length === 1 &&
    real314.missing[0].page === 'tools/README.md',
    real314.stats.join(' / '));

  var selfExempt = auditPages({ pages: [{ name: 'tools/' + NAME, text: HEADLINE }] });
  record('⑬本尺自己豁免（源码里逐枚枚举口径短语，不豁免就是吃自己的输出）',
    selfExempt.ok && selfExempt.skipped === 1,
    selfExempt.stats.join(' / '));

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

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) {
    process.exit(runSelfTest().ok ? 0 : 3);
  }
  var pages = readRealPages();
  var res = auditPages({ pages: pages });
  if (argv.indexOf('--json') >= 0) {
    console.log(JSON.stringify({
      tool: NAME, ok: res.ok, face: pages.length, talking: res.talking.length,
      missing: res.missing.map(function (m) { return m.page; }),
      unreadable: res.unreadable.length, stats: res.stats
    }));
    process.exit(res.ok ? 0 : 1);
  }
  res.stats.forEach(function (s) { console.log('  · ' + s); });
  if (argv.indexOf('--report') >= 0) {
    res.talking.forEach(function (t) {
      console.log('  ' + t.page + '  谈清理 ' + t.count + ' 行，首处 :' + t.first.line +
        '「' + t.first.quote + '」');
    });
  }
  res.warnings.forEach(function (w) { console.log('  [warn] ' + w); });
  if (!res.ok) {
    res.problems.forEach(function (p) { console.log('  [FAIL] ' + p); });
    console.log('令牌口径对账未通过：' + res.problems.length + ' 条');
    process.exit(res.unreadable.length || !pages.length ? 2 : 1);
  }
  console.log('令牌口径对账：谈清理 ' + res.talking.length + ' 页全部带着现行口径（' + res.stats.join('；') + '）');
  process.exit(0);
}

if (require.main === module) main();

module.exports = {
  NAME: NAME, SUBJECT_ALTS: SUBJECT_ALTS, CLEANUP_ALTS: CLEANUP_ALTS,
  SANCTION_ALTS: SANCTION_ALTS, EXEMPT: EXEMPT, IN_FACE: IN_FACE,
  talkingLines: talkingLines, sanctionLine: sanctionLine, auditPages: auditPages,
  readRealPages: readRealPages, runSelfTest: runSelfTest
};
