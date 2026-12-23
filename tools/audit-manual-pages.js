#!/usr/bin/env node
/**
 * 说明书页数那一格的**双份量**对账（队列 #285 / 批次 472）。
 *
 * 立尺现场（批次 467 抓到的那格）：`npm run check` 第 34 项第 6 格只读工作树那份 README，
 * 而同一项的体积那一族从队列 #275 起就是**两页都扫**（工作树 + `git show main:README.md`）。
 * 同项之内一个量两份、一个只量一份 —— 门面一旦抄进页数，抄错不会红、改文案也不会红。
 *
 * 裁定（本件写死的口径）：**门面可以写页数，写了就按门面那一通道的基准量** —— 稳定版门面描述的是
 * `main` 那一发，同 commit 里就有 `main:使用说明.pdf`，基准离线可得、不走网络；
 * ⛔ 拿工作树（预览通道）那枚数顶上去比大小（AGENTS §2 #19 跨口径读数不许比大小）。
 *
 * 本件只管**判定**，不管红绿：`auditPages()` 交回 problems / readouts，打印与红绿由第 34 项决定。
 *
 *   node tools/audit-manual-pages.js                # 现场双份量（工作树 + 门面），只读
 *   node tools/audit-manual-pages.js --selftest     # 逐格对照（check.js 钉这枚格数的地板）
 *   node tools/audit-manual-pages.js --root=<路径>  # 取证：把"现场"指到别的工作树
 */
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var MANUAL_PDF = '使用说明.pdf';
var MAIN_REF = 'main';
// 承诺形状：**全角括号紧跟数字再跟「页」**，且那个「页」不能是「页面」的量词。
// ⚠️ 尾部的 `(?!面)` 是自证里第 13 格的证人：少了它，「（5 页面）」会被读成 5 页的承诺（假红）。
var CLAIM_RE = /（\s*(\d+)\s*页(?!面)/;
// 锚点：说明书在文档里的几种出现名。只用它挑"这一行有没有资格写页数"，本身不当承诺。
var ANCHOR_RE = /使用说明\.pdf|Omitone-manual(-preview)?\.pdf|图文说明书|图解说明书|在线说明书/;
// 历史掩码：带「当时／按史实／旧版／上一版／曾是／历史」的那一行是叙述，不是承诺（AGENTS §7.11 同一族）。
var HISTORY_RE = /(当时|按史实|旧版|上一版|曾经是|曾是|历史)/;

// ---------------------------------------------------------------------------
// 1. 从盘上／从 git 里量基准
// ---------------------------------------------------------------------------

/** 数 PDF 里的 `/Type /Page`（非 /Pages）。数不出来返回 0，⛔ 不许返回 1 凑数。 */
function countPages(buf) {
  var text = Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf || '');
  return (text.match(/\/Type \/Page[^s]/g) || []).length;
}

function realPagesFromFile(root) {
  var p = path.join(root || path.join(__dirname, '..'), MANUAL_PDF);
  try {
    return { state: 'ok', pages: countPages(fs.readFileSync(p)), label: MANUAL_PDF + '（工作树）' };
  } catch (e) {
    return { state: 'missing', pages: 0, label: MANUAL_PDF + '（工作树）', why: String((e && e.code) || (e && e.message) || e) };
  }
}

/**
 * 门面那一通道的基准：从 `main` 那一发里取同名 PDF。这是「同 commit 同通道」唯一离线可得的基准。
 * 只在门面**真写了承诺**时才被调用 —— 没承诺就没有可比的东西，不必读那 2.3 MB。
 */
function realPagesFromRef(ref, root) {
  var name = String(ref || MAIN_REF);
  var label = name + ':' + MANUAL_PDF;
  var r;
  try {
    r = cp.spawnSync('git', ['-c', 'credential.helper=', 'show', name + ':' + MANUAL_PDF],
      { cwd: root || path.join(__dirname, '..'), timeout: 30000, maxBuffer: 96 * 1024 * 1024 });
  } catch (e) {
    return { state: 'spawn-failed', pages: 0, label: label, why: String((e && e.message) || e) };
  }
  if (r.error) return { state: 'spawn-failed', pages: 0, label: label, why: String(r.error.code || r.error.message) };
  if (r.status !== 0) {
    return { state: 'ref-miss', pages: 0, label: label, why: '退出码 ' + r.status + '（' +
      String(r.stderr || '').split(/\r?\n/)[0] + '）' };
  }
  var n = countPages(r.stdout);
  if (!n) return { state: 'unreadable-pdf', pages: 0, label: label, why: '数不出 /Type /Page' };
  return { state: 'ok', pages: n, label: label };
}

/** 门面那份 README 的文本（读法与 `tools/check.js` 的 `facadeReadme` 同形；本件只复制"读"，不复制判定）。 */
function facadeText(ref, root) {
  var name = String(ref || MAIN_REF);
  var from = name + ':README.md';
  var r;
  try {
    r = cp.spawnSync('git', ['-c', 'credential.helper=', 'show', name + ':README.md'],
      { cwd: root || path.join(__dirname, '..'), encoding: 'utf8', timeout: 15000 });
  } catch (e) {
    return { text: null, from: from, why: String((e && e.message) || e) };
  }
  if (r.error) return { text: null, from: from, why: String(r.error.code || r.error.message) };
  if (r.status !== 0) return { text: null, from: from, why: '退出码 ' + r.status };
  if (!String(r.stdout || '').trim()) return { text: null, from: from, why: '回包是空的' };
  return { text: String(r.stdout).replace(/\r\n/g, '\n'), from: from, why: '' };
}

// ---------------------------------------------------------------------------
// 2. 扫承诺
// ---------------------------------------------------------------------------

/** 一本文档 → 锚点行枚数 / 承诺清单（带行号，红名要点名到行）/ 被历史掩码摘掉的枚数。 */
function scan(text) {
  var lines = String(text == null ? '' : text).replace(/\r\n/g, '\n').split('\n');
  var anchors = 0, claims = [], masked = 0, firstAnchor = 0;
  lines.forEach(function (ln, i) {
    if (!ANCHOR_RE.test(ln)) return;
    anchors++;
    if (!firstAnchor) firstAnchor = i + 1;
    var m = ln.match(CLAIM_RE);
    if (!m) return;
    if (HISTORY_RE.test(ln)) { masked++; return; }
    claims.push({ line: i + 1, claim: m[1], text: ln.trim().slice(0, 46) });
  });
  return { anchors: anchors, claims: claims, masked: masked, firstAnchor: firstAnchor,
    hasManualFile: String(text == null ? '' : text).indexOf(MANUAL_PDF) >= 0 };
}

// ---------------------------------------------------------------------------
// 3. 判定
// ---------------------------------------------------------------------------

/**
 * @param pages 每份 { from, role: 'worktree'|'facade', text|null, why, baseline }
 * @param withFacade 这一轮站在线上该不该扫门面（稳定线上门面＝工作树那一份，不许凭空指认 `main:`）
 */
function auditPages(pages, withFacade) {
  var problems = [], readouts = [], verdicts = [];
  (pages || []).forEach(function (pg, i) {
    var role = pg.role === 'facade' ? 'facade' : 'worktree';
    var label = pg.from || (role === 'facade' ? '门面' : '工作树');
    if (pg.text === null || pg.text === undefined) {
      if (role === 'facade' && withFacade) {
        problems.push(label + ' 读不到（' + (pg.why || '没交回文本') + '）—— 门面是用户默认看到的' +
          '那一页，读不到就单独占一格，⛔ 只量工作树那一份就打印页数通过（口径同第 34 项第 8 格体积）');
        readouts.push(label + '(读不出)');
        verdicts[i] = 'unreadable';
      } else if (role === 'facade') {
        // 门面在这一轮压根不该扫：交回一枚有名有姓的 `not-scanned`，⛔ 让调用方把「没扫」读成「门面也过了」
        verdicts[i] = 'not-scanned';
      } else {
        // 工作树自己读不到：以前这里静默跳过，整发还打印「✓ 逐枚等于各自通道的基准」—— 同一族第 8 格体积的坑
        problems.push(label + ' 读不到（' + (pg.why || '没交回文本') + '）—— 承诺不在盘上就不许当「已核对」，这一格单独站');
        readouts.push(label + '(读不出)');
        verdicts[i] = 'unreadable';
      }
      return;
    }
    var s = scan(pg.text);
    var base = pg.baseline || { state: 'ok', pages: 0, label: MANUAL_PDF };
    if (!s.claims.length) {
      if (role === 'facade') {
        // 这一格的关键：**0 处也要出声**。门面以前是"结构上看不见"，绿得没有内容；
        // 现在明说量过、量到 0 枚，下一轮不必再猜这一格到底跑没跑。
        readouts.push(label + '（锚点 ' + s.anchors + ' 行 / 0 处页数承诺' +
          (s.masked ? ' / 历史句摘掉 ' + s.masked + ' 处' : '') + '：门面不写页数，无需对账）');
        verdicts[i] = 'nopromise';
        return;
      }
      if (!s.hasManualFile) {
        problems.push(label + ' 里扫不到 `' + MANUAL_PDF + '` 那一行 —— 说明书页数的承诺不在门面表里了，' +
          '页数那一格**没量到**（读不到单独占一格，不许读成"已核对"）');
      } else {
        problems.push(label + ' 带 `' + MANUAL_PDF + '`（第 ' + s.firstAnchor + ' 行）却扫不到「（N 页」这个形状 —— ' +
          '页数承诺被改写或删掉了，页数那一格**当场失明**（锚点 ' + s.anchors + ' 行）');
      }
      readouts.push(label + '（锚点 ' + s.anchors + ' 行 / 0 处承诺）');
      verdicts[i] = 'blind';
      return;
    }
    if (base.state !== 'ok') {
      problems.push(label + ' 写了 ' + s.claims.length + ' 处页数承诺（第 ' +
        s.claims.map(function (c) { return c.line; }).join('、') + ' 行），基准 ' + (base.label || MANUAL_PDF) +
        ' 却量不到（' + base.state + '：' + (base.why || '没交回原因') + '）—— 没有同一通道的基准就不许比大小，' +
        '⛔ 拿别的通道那枚数顶上，也⛔ 不许因为比不了就当通过');
      readouts.push(label + '（' + s.claims.length + ' 处承诺 / 基准读不出）');
      verdicts[i] = 'nopages';
      return;
    }
    var bad = s.claims.filter(function (c) { return Number(c.claim) !== base.pages; });
    if (bad.length) {
      problems.push(label + ' 第 ' + bad[0].line + ' 行说说明书 ' + bad[0].claim + ' 页，而 ' +
        (base.label || MANUAL_PDF) + ' 实际是 ' + base.pages + ' 页（承诺 ' + s.claims.length +
        ' 处、不符 ' + bad.length + ' 处）—— 改完说明书要跑 `npm run manual` 并同步这一处');
      verdicts[i] = 'stale';
    } else {
      verdicts[i] = 'match';
    }
    readouts.push(label + '（' + s.claims.length + ' 处承诺' + (bad.length ? ' / 不符 ' + bad.length : ' 逐枚对上') +
      ' @ 基准 ' + base.pages + ' 页）');
  });
  return { problems: problems, readouts: readouts, verdicts: verdicts, ok: problems.length === 0 };
}

/**
 * 门面那一格怎么站：稳定线上不指认 `main:`（门面＝工作树）；支线上门面 = `git show main:README.md`，
 * 只有它真写了页数承诺才去量**门面那一通道**的 PDF，⛔ 拿工作树那枚顶上。
 * `auditLive`（第 34 项）与说明书重印收尾（`manual-pdf.js`）共用这一枚接线 —— ⛔ 两条路各抄一份。
 */
function facadePage(root, isExp) {
  var base = root || path.join(__dirname, '..');
  var exp = (typeof isExp === 'boolean') ? isExp : (function () {
    try {
      var gate = require('./channel-gate.js');
      return gate.isExperimental(gate.readChannelNames().version_name);
    } catch (e) { return true; }
  })();
  if (!exp) {
    return { withFacade: false, page: null, baseline: null, why: '稳定线上门面＝工作树那一份，不扫第二份' };
  }
  var f = facadeText(MAIN_REF, base);
  var fbase = null;
  if (f.text && scan(f.text).claims.length) fbase = realPagesFromRef(MAIN_REF, base);
  return { withFacade: true, page: { from: f.from, role: 'facade', text: f.text, why: f.why, baseline: fbase }, baseline: fbase };
}

/** 现场那一发：工作树 + 门面双份量，基准各按各的通道取。 */
function auditLive(root) {
  var base = root || path.join(__dirname, '..');
  var wt = { from: 'README.md（工作树）', role: 'worktree', baseline: realPagesFromFile(base) };
  try { wt.text = fs.readFileSync(path.join(base, 'README.md'), 'utf8'); }
  catch (e) { wt.text = null; wt.why = String((e && e.message) || e); }
  var fp = facadePage(base);
  var pages = [wt];
  if (fp.page) pages.push(fp.page);
  var res = auditPages(pages, fp.withFacade);
  res.withFacade = fp.withFacade;
  res.facadeBaseline = fp.baseline;
  if (fp.withFacade) {
    // 门面这一发读的是**本机** `main` ref（不是远端）—— 身份与 fetch 年龄随读数一起带回（批次 482 / 队列 #293）。
    // 判定住 `tools/audit-facade-ref.js`，本件只调不抄；⛔ 在这上面 fetch、⛔ 替用户同步 `main`。
    // 局部名沿用 `facadeStanding`：邻居尺 `audit-facade-ref.js` 第 20 格的针脚钉的就是这个名字（批次 488 撞过）
    var facadeStanding = null;
    try { facadeStanding = require('./audit-facade-ref.js').standing(base); } catch (e) { facadeStanding = null; }
    if (facadeStanding) {
      facadeStanding.problems.forEach(function (p) { res.problems.push(p); });
      if (facadeStanding.readout) res.readouts.push(facadeStanding.readout);
      res.ok = res.problems.length === 0;
      res.facadeStanding = facadeStanding;
    }
  }
  return res;
}

// ---------------------------------------------------------------------------
// 4. 挂载对照（队列 #280 的口径：只认有效行里的调用，不认注释里的子串）
// ---------------------------------------------------------------------------

var MOUNT_PROBES = [
  { name: 'require 这把尺并调 auditPages', res: [/require\(\s*['"][^'"]*audit-manual-pages\.js['"]\s*\)/, /pageAudit\.auditPages\s*\(/] },
  // 批次 488 / 队列 #299：门面那一通道怎么取，整块搬进了本件的 `facadePage`（⛔ 三条路各抄一份）。
  // 于是挂载问句改问「check.js 有没有向真源要这一格」，`FACADE_PROBES` 盯住真源内部那三枚针脚。
  { name: '门面那一发按通道取基准', res: [/pageAudit\.facadePage\s*\(/] },
  { name: '两页都在场', res: [/role:\s*'worktree'/, /pagePages\.push\(\s*pageFp\.page\s*\)/] },
  { name: '逐格对照真跑过且格数钉了地板', res: [/audit-manual-pages\.js/, /--selftest/, /MANUAL_PAGE_CELLS_MIN\s*=\s*\d+/] }
];

/** 真源内部：`facadePage` 自己那三枚针脚（挂载问句搬层之后，这一族必须有尺盯着）。 */
var FACADE_PROBES = [
  { name: '门面文本取本机 main 那一份', res: [/facadeText\(\s*MAIN_REF\s*,\s*base\s*\)/] },
  { name: '写了承诺才按门面通道量 PDF', res: [/scan\(f\.text\)\.claims\.length/, /realPagesFromRef\(\s*MAIN_REF\s*,\s*base\s*\)/] },
  { name: '交回的那一格带 role:facade', res: [/role:\s*'facade'/] },
  { name: '稳定线上不指认 main 而是明说不扫', res: [/withFacade:\s*false/] }
];

// ---------------------------------------------------------------------------
// 5. 逐格自证（每格只在该红的那一维红）
// ---------------------------------------------------------------------------

var WT_CLEAN = [
  '| 附件 | 说明 |',
  '| --- | --- |',
  '| **`使用说明.pdf`** | **图文说明书 · PDF 版**（42 页，含界面示意图） |',
  '浏览器会直接开始下载 `omitone.zip`。'
].join('\n');
var FACADE_CLEAN = [
  '[**在线看图解说明书**](https://tyt0807.github.io/Omitone/docs/manual.html)',
  '[**下载 PDF 版**](https://github.com/TYT0807/Omitone/releases/latest/download/Omitone-manual.pdf)',
  '说明书每个要动手的地方都配了四问 ——'
].join('\n');
var B42 = { state: 'ok', pages: 42, label: '使用说明.pdf（工作树）' };
var B41 = { state: 'ok', pages: 41, label: 'main:使用说明.pdf' };
var NOBASE = { state: 'ref-miss', pages: 0, label: 'main:使用说明.pdf', why: '退出码 128' };

function wt(text, base) { return auditPages([{ from: 'WT', role: 'worktree', text: text, baseline: base || B42 }], false); }
function both(wtText, facText, wbase, fbase) {
  return auditPages([
    { from: 'WT', role: 'worktree', text: wtText, baseline: wbase || B42 },
    { from: 'main:README.md', role: 'facade', text: facText, baseline: fbase }
  ], true);
}
function mutated(base, mut, fn) {
  if (base.indexOf(mut[0]) < 0) return '锚点没动到（' + mut[0] + '）';
  var r = fn(base.replace(mut[0], mut[1]));
  return r.problems.length > 0 ? 'ok' : '不红';
}

function runSelfTest() {
  var cells = [];
  cells.push(['干净工作树一处承诺零红', wt(WT_CLEAN).ok ? 'ok' : '不该红：' + wt(WT_CLEAN).problems[0]]);

  var fc = both(WT_CLEAN, FACADE_CLEAN, B42, null);
  cells.push(['干净门面 0 处承诺零红**且必须点名**',
    (fc.ok && /0 处页数承诺/.test(fc.readouts[1] || '') && /门面不写页数/.test(fc.readouts[1] || ''))
      ? 'ok' : '不成立：' + JSON.stringify(fc.readouts[1] || fc.problems[0] || '')]);

  cells.push(['工作树数字抄错要红', mutated(WT_CLEAN, ['（42 页', '（41 页'], wt)]);
  cells.push(['工作树那一行整行删掉要红（失明）',
    wt(WT_CLEAN.split('\n').filter(function (l) { return l.indexOf(MANUAL_PDF) < 0; }).join('\n')).problems.length > 0 ? 'ok' : '不红']);
  cells.push(['承诺改成中文数字要红', mutated(WT_CLEAN, ['（42 页', '（四十页'], wt)]);
  cells.push(['承诺前加字（"（约 42 页"）要红', mutated(WT_CLEAN, ['（42 页', '（约 42 页'], wt)]);
  cells.push(['同一页两处承诺、第二处抄错也要红', mutated(WT_CLEAN, ['浏览器会直接开始下载',
    '另一处见 `图文说明书`（39 页）。\n浏览器会直接开始下载'], wt)]);
  cells.push(['工作树基准数不出 PDF 要红', (function (r) {
    return (!r.ok && /基准.*量不到/.test(r.problems.join('|'))) ? 'ok' : '不成立：' + r.problems.join('|');
  })(wt(WT_CLEAN, { state: 'unreadable-pdf', pages: 0, label: '使用说明.pdf（工作树）', why: '数不出 /Type /Page' }))]);

  cells.push(['门面写了页数与门面基准不符要红',
    both(WT_CLEAN, FACADE_CLEAN + '\n| **`使用说明.pdf`** | 说明书（44 页） |', B42, B41).problems.length > 0 ? 'ok' : '不红']);
  cells.push(['门面写了页数而门面基准读不出要红（⛔ 拿工作树顶上）',
    both(WT_CLEAN, FACADE_CLEAN + '\n| **`使用说明.pdf`** | 说明书（42 页） |', B42, NOBASE).problems.length > 0 ? 'ok' : '不红']);
  cells.push(['门面写了页数且与门面基准一致要绿',
    both(WT_CLEAN, FACADE_CLEAN + '\n| **`使用说明.pdf`** | 说明书（41 页） |', B42, B41).ok ? 'ok' : '不该红']);
  cells.push(['门面读不到要红且点名来源', (function (r) {
    return (!r.ok && /main:README\.md 读不到/.test(r.problems.join('|'))) ? 'ok' : '不成立：' + r.problems.join('|');
  })(both(WT_CLEAN, null, B42, null))]);
  cells.push(['稳定线上门面不参与（不凭空指认 main:）', (function (r) {
    return (r.ok && r.readouts.length === 1 && r.readouts[0].indexOf('main:') < 0) ? 'ok' : '不成立：' + JSON.stringify(r.readouts);
  })(auditPages([
    { from: 'WT', role: 'worktree', text: WT_CLEAN, baseline: B42 },
    { from: 'main:README.md', role: 'facade', text: null, why: '稳定线上门面＝工作树，不扫第二份', baseline: null }
  ], false))]);
  cells.push(['跨族阴性：量词「（5 页面）」与历史句都不算承诺', (function (r) {
    return (r.ok && /0 处页数承诺/.test(r.readouts[1] || '') && /历史句摘掉 1 处/.test(r.readouts[1] || ''))
      ? 'ok' : '不成立：' + JSON.stringify(r.readouts[1] || r.problems[0] || '');
  })(both(WT_CLEAN, FACADE_CLEAN + '\n`图文说明书`（5 页面）排过；旧版 `使用说明.pdf`（41 页）是历史数字。', B42, null))]);

  // 批次 475 / 队列 #286：重印那一发的收尾必须自己比账 —— 判据住在本件，那一发只**委托**。
  // 七格恒打印（读不到也只让格子里点名，⛔ 少格：地板与实跑两向都要红）
  var mpMod = null;
  try { mpMod = require('./manual-pdf.js'); } catch (eE) { mpMod = null; }
  var PG = (mpMod && typeof mpMod.pageGate === 'function') ? mpMod.pageGate : null;
  var noGate = '读不到 manual-pdf.js 交回的 pageGate —— 读不出当失败，不许当已比过';
  cells.push(['重印收尾那一枚交得出判定函数', PG ? 'ok' : noGate]);
  cells.push(['pageGate 干净 42／42 判 match', !PG ? noGate
    : (PG(WT_CLEAN, 42).verdict === 'match' ? 'ok' : '不成立：' + JSON.stringify(PG(WT_CLEAN, 42)))]);
  cells.push(['重印把页数顶到 42 而 README 还写 41 → stale 且点名那一行', !PG ? noGate
    : (function (r) {
      return (r.verdict === 'stale' && /第 3 行/.test(r.problems.join(''))) ? 'ok' : '不成立：' + JSON.stringify(r.problems);
    })(PG(WT_CLEAN.replace('（42 页', '（41 页'), 42))]);
  cells.push(['承诺那一行整行删掉 → blind（⛔ 读成"没承诺就不用比"）', !PG ? noGate
    : (function (r) {
      return (r.verdict === 'blind' && r.problems.length) ? 'ok' : '不成立：' + JSON.stringify(r);
    })(PG(WT_CLEAN.split('\n').filter(function (l) { return l.indexOf(MANUAL_PDF) < 0; }).join('\n'), 42))]);
  cells.push(['README 读不到 → unreadable（⛔ 塌进 match）', !PG ? noGate
    : (function (r) {
      return (r.verdict === 'unreadable' && r.problems.length) ? 'ok' : '不成立：' + JSON.stringify(r);
    })(PG(null, 42))]);
  cells.push(['刚印那份数不出 → nopages（⛔ 拿 README 自己的数当基准）', !PG ? noGate
    : (function (r) {
      return (r.verdict === 'nopages' && r.problems.length) ? 'ok' : '不成立：' + JSON.stringify(r);
    })(PG(WT_CLEAN, NaN))]);
  cells.push(['挂载对照：manual-pdf.js 收尾真调那一发', mountVerdictManual()]);

  // 批次 488 / 队列 #299：重印那一发的收尾以前**只比工作树那一份 README** —— 门面写了页数也不会提醒同步。
  // 下面六格钉的是「门面那一格进了重印收尾，而且每一格各占一格」；判据仍住本件，manual-pdf 只委托。
  var facOK = function (text, fbase) {
    return { withFacade: true, page: { from: 'main:README.md', role: 'facade', text: text, baseline: fbase } };
  };
  cells.push(['工作树交进判定却读不到文本也要红（搬层前那发静默打 ✓）', (function (r) {
    return (!r.ok && (r.verdicts[0] || '') === 'unreadable' && /读不到/.test(r.problems.join('|')))
      ? 'ok' : '不成立：' + JSON.stringify([r.ok, r.verdicts, r.problems[0] || '']);
  })(auditPages([{ from: 'WT', role: 'worktree', text: null, why: '盘上读不到' }], false))]);
  cells.push(['重印收尾带上门面：门面没写页数 → 仍 match 且门面格点名（⛔ 静音）', !PG ? noGate
    : (function (r) {
      return (r.verdict === 'match' && r.facadeVerdict === 'nopromise' && /门面不写页数/.test(r.facadeReadout))
        ? 'ok' : '不成立：' + JSON.stringify([r.verdict, r.facadeVerdict, r.facadeReadout]);
    })(PG(WT_CLEAN, 42, null, facOK(FACADE_CLEAN, null)))]);
  cells.push(['门面写了页数与门面基准不符 → 合起来顶成 stale 且点名门面那一页', !PG ? noGate
    : (function (r) {
      return (r.verdict === 'stale' && r.facadeVerdict === 'stale' && /main:README\.md 第/.test(r.problems.join('|')))
        ? 'ok' : '不成立：' + JSON.stringify([r.verdict, r.facadeVerdict, r.problems[0] || '']);
    })(PG(WT_CLEAN, 42, null, facOK(FACADE_CLEAN + '\n| **`使用说明.pdf`** | 说明书（44 页） |', B41)))]);
  cells.push(['门面那一格读不到 → unreadable（工作树逐枚对上也不许合起来算过）', !PG ? noGate
    : (function (r) {
      return (r.verdict === 'unreadable' && r.facadeVerdict === 'unreadable' && r.problems.length)
        ? 'ok' : '不成立：' + JSON.stringify([r.verdict, r.facadeVerdict, r.problems[0] || '']);
    })(PG(WT_CLEAN, 42, null, facOK(null, null)))]);
  cells.push(['稳定线上门面不扫 → not-scanned 且合起来只看工作树（⛔ 读成门面也过了）', !PG ? noGate
    : (function (r) {
      return (r.verdict === 'match' && r.facadeVerdict === 'not-scanned' && /不扫第二份/.test(r.facadeReadout))
        ? 'ok' : '不成立：' + JSON.stringify([r.verdict, r.facadeVerdict, r.facadeReadout]);
    })(PG(WT_CLEAN, 42, null, { withFacade: false, page: null, why: '稳定线上门面＝工作树那一份，不扫第二份' }))]);
  cells.push(['挂载对照：真源内部 facadePage 那几枚针脚还在', mountVerdictFacade()]);

  var mres = mountVerdictReal();
  cells.push(['挂载对照：check.js 有效行里真调本尺两页', mres]);

  return cells;
}

/** 挂载那一格**薄委托** `audit-readme-size.js` 的真源（AGENTS §5：剥注释只有一把尺，本件不写副本）。 */
function mountVerdictReal() {
  var sizeMod = null;
  try { sizeMod = require('./audit-readme-size.js'); }
  catch (e) { return '读不到 audit-readme-size.js —— 挂载 machinery 没有副本，读不出当失败'; }
  var src = '';
  try { src = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8'); }
  catch (e) { return '读不到 tools/check.js —— 读不出当失败，不许当没挂'; }
  var res = sizeMod.mountWiring(src, MOUNT_PROBES);
  return sizeMod.mountVerdict(res, MOUNT_PROBES.map(function (p) { return p.name; }), 'tools/check.js');
}

/** 第三页挂载：门面那一格的接线搬进本件 `facadePage` 之后，针脚本身要有尺盯着（⛔ 搬层=搬进盲区）。 */
function mountVerdictFacade() {
  var sizeMod = null;
  try { sizeMod = require('./audit-readme-size.js'); }
  catch (e) { return '读不到 audit-readme-size.js —— 挂载 machinery 没有副本，读不出当失败'; }
  var src = '';
  try { src = fs.readFileSync(path.join(__dirname, 'audit-manual-pages.js'), 'utf8'); }
  catch (e) { return '读不到 tools/audit-manual-pages.js —— 读不出当失败，不许当没挂'; }
  return sizeMod.mountVerdict(sizeMod.mountWiring(src, FACADE_PROBES),
    FACADE_PROBES.map(function (p) { return p.name; }), 'tools/audit-manual-pages.js');
}

/** 第二页挂载：`manual-pdf.js` 的收尾有没有真调那一发（机械同样薄委托 `audit-readme-size.js`）。 */
function mountVerdictManual() {
  var sizeMod = null;
  try { sizeMod = require('./audit-readme-size.js'); }
  catch (e) { return '读不到 audit-readme-size.js —— 挂载 machinery 没有副本，读不出当失败'; }
  var src = '';
  try { src = fs.readFileSync(path.join(__dirname, 'manual-pdf.js'), 'utf8'); }
  catch (e) { return '读不到 tools/manual-pdf.js —— 读不出当失败，不许当没挂'; }
  var probes = [
    { name: '收尾调 runPageCheck', res: [/runPageCheck\s*\(ROOT,\s*info\.pages\s*\)/] },
    { name: '非 match 就置退出码', res: [/pc\.verdict\s*!==\s*'match'/, /process\.exitCode\s*=\s*1/], win: 8 },
    { name: '判定委托真源而非自写', res: [/P\.auditPages\s*\(/] },
    { name: '门面那一格也薄委托真源', res: [/P\.facadePage\s*\(/] },
    { name: '重印收尾把门面那一行印出来', res: [/门面页数/, /pc\.facadeVerdict/], win: 3 },
    { name: 'pagecheck 子命令也印门面那一行', res: [/门面页数/, /pc0\.facadeVerdict/], win: 3 }
  ];
  return sizeMod.mountVerdict(sizeMod.mountWiring(src, probes),
    probes.map(function (p) { return p.name; }), 'tools/manual-pdf.js');
}



function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) {
    var cells = runSelfTest();
    var pass = 0, bad = [];
    cells.forEach(function (c, i) {
      if (c[1] === 'ok') pass++;
      else bad.push('  [x] 第 ' + (i + 1) + ' 格「' + c[0] + '」：' + c[1]);
    });
    bad.forEach(function (b) { console.log(b); });
    console.log('自检：' + pass + ' / ' + cells.length + ' 格通过');
    process.exit(bad.length ? 1 : 0);
  }
  var root = null;
  argv.forEach(function (a) { var m = a.match(/^--root=(.+)$/); if (m) root = m[1]; });
  var r = auditLive(root);
  console.log('说明书页数对账：' + r.readouts.join(' + ') +
    (r.ok ? ' —— ✓ 逐枚等于各自通道的基准' : ' —— ✗ ' + r.problems.length + ' 条要说'));
  r.problems.forEach(function (p) { console.log('  · ' + p); });
  process.exit(r.ok ? 0 : 1);
}

module.exports = {
  MANUAL_PDF: MANUAL_PDF, MAIN_REF: MAIN_REF, countPages: countPages, scan: scan,
  realPagesFromFile: realPagesFromFile, realPagesFromRef: realPagesFromRef, facadeText: facadeText,
  auditPages: auditPages, auditLive: auditLive, facadePage: facadePage, MOUNT_PROBES: MOUNT_PROBES,
  ANCHOR_RE: ANCHOR_RE, CLAIM_RE: CLAIM_RE
};

if (require.main === module) main();
