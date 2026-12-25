#!/usr/bin/env node
/* audit-floor-series.js —— 核「台账最新段记下的那一对 `(尺面行数, 地板总和, 枚数)`，今天还量得到吗」。
 *
 * 为什么要这一条（批次 461，队列 #271）：
 *   #271 这一维要求**每轮记一对**，用来看出「只改判据不加夹具」（行数在涨而总和连续 ≥3 轮不动）。
 *   批次 459 把形制定下来，复算口却写成两枚散在散文里的数，而**没有任何东西盯着那两枚**：
 *   本轮现量才发现「尺面行数」在同一份文件上有两形读数 —— 换行符数 13629、按 CRLF 切开 13630，
 *   差 1 且都"对"。谁换了形去量，下一轮就会把「本轮没改尺面」读成「尺面少了一行」，
 *   或反过来把真涨了一行读成没涨 —— 而那正是这一维想抓的信号形状本身。
 *   所以本件只做三件事：① 把行数口径**钉死成切开口径**（并印另一形，说明差 1 的成因）；
 *   ② 把「记了就得对」变成会红的；③ 把「改了尺面却没记」也变成会红的。
 *
 * 判据口径（**故意只做这几态**，§2 #12：读不出永远单独占一格）：
 *   ① `ok`：最新段记了，三枚逐枚相等。
 *   ② `stale`：最新段记了，任一枚对不上 ⇒ **红**，逐枚点名「记的是几／现读是几」。
 *   ③ `unrecorded-drift`：最新段没记，而台账里**最近一次**记录的那一对已与盘上现读不同 ⇒ **红**
 *      （尺面漂了却没留新读数 —— 正是「每轮记一对」想拦的那一发）。
 *   ④ `not-this-round`：最新段没记，且现读与最近一次记录逐枚相等 ⇒ 放行（尺面确实一个字没动）。
 *      ⚠️ 这一格只说明**盘上没动**，⛔ 不许读成「这一轮回填过」—— 回填那一句有没有落，看 ⑥。
 *   ⑤ `no-phrase`／`mixed-eol`／`family-absent`／`unreadable`：读不出或扫描面空转 ⇒ 退出码 **2**，
 *      既不放行也不判漂。⛔ 「整份一枚都没扫到」绝不能读成「通过」（§5 空尺禁令）。
 *   ⑥ `phrase-drift`（批次 499，队列 #310）：最新段里**有**那三枚数字（`N 行／地板总和 M／K 枚`），
 *      却没钉成粗体那一句式 ⇒ **红**并点名行号。立这一格的现场：批次 484 与 485 头一版写的是
 *      `**尺面**：现读 **…**`，而当时 `PHRASE_RE` 只认 `尺面 **…**` 一形 —— 于是本件读成
 *      「最新段没记」，又因为**那一轮恰好没动尺面**而落进 ④ 放行，把「这一轮记过（只是形不对）」
 *      说成「这一轮没动」。⛔ 补一形不算防住：下一轮换第三形照样静默，所以钉的是
 *      「数字在、粗体不在」这个**差集**，不是某一枚具体装饰（§5 判据自指禁令）。
 *      ⚠️ 记录判据 = **甲（行首「尺面」）+ 乙（一枚粗体标签 + 冒号 +「尺面」）两形取并集，段内甲形优先**；
 *      散形网**比两形都宽**（不锚行首、不问「尺面」、不问粗体）。批次 499 第一版只加宽不锚行，台账里
 *      **引用**别轮数字那一行当场冒充本轮记录（`stale`，`npm test` 当场红）；第二版只锚行首，又把
 *      批次 461..470 连着八轮真写过的乙形挡在门外 —— 那是拿尺逼文档迁就判据（AGENTS §1）。
 *      盘上量过：甲 27／并集 **35**（旧尺 34 一枚不丢），第 10 行那枚引用仍挡住 —— 见自证 16／17／20／21／22 格。
 *
 * ⚠️ 这一尺**量不到**的（写在盘上，免得被当成核过了）：
 *   「连续 ≥3 轮总和不动而行数涨」这个**信号**要跨轮才成立，单轮永远量不到 —— 本件只保证
 *   每一轮记下的那一对是真的，不判那个信号，也不许任何一轮据它写「已防住」。
 *   还有：总和只算 `*_SELF_MIN_CELLS` 那一族名字。尺面另有**不住这一族名**的地板 —— `*_CELLS_MIN`
 *   那一族是倒装的，函数里还有三枚重名的裸 `CELLS_MIN`。批次 459 的普查当时量到 24 枚，那个数
 *   早就烂了（批次 502 / 队列 #313 起改成每轮现印，口径见 `main()` 里「射程外的地板」那一行）：
 *   枚数与总和**只报不判**，且⛔ **不并入上面那枚总和** —— 序列账本历轮记的都是窄族那一枚，
 *   并进来会让所有历史段当场变成 `unrecorded-drift`，那是拿尺逼台账迁就判据（AGENTS §1）。
 *   这一族自己的红绿住在 `tools/check.js` 各自的对照格里（加格没回来钉与掉格双向都红），出口句
 *   现读 `grep -nE "[A-Za-z0-9_]*CELLS_MIN = " tools/check.js`（⛔ 写成 `grep -n "_CELLS_MIN = "`：
 *   那把裸名的三枚顶着一枚下划线扫不到，12 枚会读成 9 枚）；本件只负责让它**每轮在盘上有个数**，
 *   免得「总和不动」被读成「夹具一枚没加」。
 *
 * 用法：
 *   node tools/audit-floor-series.js            只量（已挂进 `npm test` 链尾）
 *   node tools/audit-floor-series.js --json     机器读
 *   node tools/audit-floor-series.js --selftest 纯内存自证，不落盘、不 spawn 任何工具
 *   退出码：0 放行 / 1 真漂了 / 2 读不出或空转。
 */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.join(__dirname, '..');
var RULER = path.join('tools', 'check.js');
var LEDGER = 'CHANGELOG.md';
// 记录行判据 = **两形取并集，并分先后**（批次 499，队列 #310）：
//   甲形「行首就是尺面」——`尺面 **…**`／`- 尺面 **…**`／`- **尺面**：现读 **…**`（粗体、冒号、「现读」都不问）；
//   乙形「一枚粗体标签 + 冒号 + 尺面」——批次 461..470 连着八轮写的是 `- **尺面现读（…）**：尺面 **…**`。
// ⛔ 只要求「行里某处出现那三枚」：批次 499 第一版这么写，台账里**引用**别轮数字那一行当场冒充本轮记录（`stale`）；
// ⛔ 也只锚行首：第一版补的锚把乙形那 8 枚真记录挡在门外，下一轮照乙形落账就红成「散形」——那是拿尺逼文档迁就判据。
// 并集在盘上量过：甲 27／乙补回 8／合 **35** 枚，旧尺 34 枚一枚不丢，第 10 行那枚引用仍挡得住。
var TRAIL = '\\*\\*\\s*(\\d+)\\s*行／地板总和\\s*(\\d+)／(\\d+)\\s*枚\\s*\\*\\*';
var LEAD_A = '^\\s*(?:[-*]\\s*)?\\*{0,2}尺面\\*{0,2}[^\\d]{0,16}';
var LEAD_B = '^\\s*(?:[-*]\\s*)?\\*\\*[^*\\d]{0,44}\\*\\*[：:]\\s*尺面[^\\d]{0,8}';
var PHRASES = [
  { rank: 1, re: new RegExp(LEAD_A + TRAIL) },
  { rank: 2, re: new RegExp(LEAD_B + TRAIL) }
];
var PHRASE_RE = PHRASES[0].re;
// 散形网**比记录判据宽**（不锚行首、不问粗体）：最新段里只要出现过那三枚，就一定有个落点说话 ——
// 判据若与网共用同一个锚，写成「`- **计数回填**：… 尺面 **N 行／…**」那一形会**两把都扫不到**，
// 又退回本轮要治的那一发（静默）。宽网 + 严记录 = 「看见了但没当成记录」这件事是可说的。
var LOOSE_RE = /(\d+)\s*行\s*／\s*地板总和\s*(\d+)\s*／\s*(\d+)\s*枚/;
var HEAD_RE = /^### 批次 /;
var FLOOR_RE = /_SELF_MIN_CELLS = (\d+)/g;
// 射程外那一族的名字是**倒装**的（`*_CELLS_MIN`，另有函数里重名的裸 `CELLS_MIN`）。本尺不判它，
// 但每轮把枚数与总和印出来 —— 「没印」与「印了 0 枚」是两格，⛔ 拿前者当后者（§2 #12）。
var OFF_RE = /[A-Za-z0-9_]*CELLS_MIN = (\d+)/g;

function num(x) { return Number(x); }

/** 尺面现读：行数只认「按 CRLF 切开的元素数」，另印换行符数说明差 1 的成因。 */
function measureRuler(raw) {
  var crlf = 0;
  var lf = 0;
  for (var i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) !== 10) continue;
    if (i > 0 && raw.charCodeAt(i - 1) === 13) crlf++;
    else lf++;
  }
  if (!crlf) return { state: 'mixed-eol', why: '尺面读不到 CRLF（' + lf + ' 枚裸 LF）' };
  if (lf) return { state: 'mixed-eol', why: '尺面 CR ' + crlf + '／裸 LF ' + lf + ' —— 两形混用，行数口径无意义' };
  var rows = raw.split('\r\n').length;
  var sum = 0;
  var cells = 0;
  var m;
  FLOOR_RE.lastIndex = 0;
  while ((m = FLOOR_RE.exec(raw))) { sum += num(m[1]); cells++; }
  var off = 0;
  var offSum = 0;
  var om;
  OFF_RE.lastIndex = 0;
  while ((om = OFF_RE.exec(raw))) { offSum += num(om[1]); off++; }
  var offRead = { off: off, offSum: offSum, offState: off ? 'ok' : 'off-family-absent' };
  if (!cells) return Object.assign({ state: 'family-absent', why: '尺面一枚 `*_SELF_MIN_CELLS` 都没扫到 —— 那一族被改名了，0 不能当通过' }, offRead);
  return Object.assign({ state: 'ok', rows: rows, newlines: crlf, sum: sum, cells: cells }, offRead);
}

/** 这一行是不是记录行；返回甲／乙形与那三枚。甲形优先不是审美：同一节里「引用别轮」那一发多是乙形。 */
function matchRecord(line) {
  for (var k = 0; k < PHRASES.length; k++) {
    var m = line.match(PHRASES[k].re);
    if (m) return { rank: PHRASES[k].rank, rows: num(m[1]), sum: num(m[2]), cells: num(m[3]) };
  }
  return null;
}

/** 台账：返回「最新段」边界与全份第一枚（=最近一次）记录。段内取记录按**甲形优先**，再按行号。 */
function readLedger(lines) {
  var heads = [];
  lines.forEach(function (ln, i) { if (HEAD_RE.test(ln)) heads.push(i); });
  if (!heads.length) return { state: 'no-phrase', why: '台账里一枚 `^### 批次 ` 段标题都没有，"最新段"无从定位' };
  var newestEnd = heads.length > 1 ? heads[1] : lines.length;
  var inNewest = null;
  var latest = null;
  var loose = [];
  var formB = 0;
  for (var i = 0; i < lines.length; i++) {
    var hit = matchRecord(lines[i]);
    if (i >= heads[0] && i < newestEnd && !hit) {
      var lm = lines[i].match(LOOSE_RE);
      if (lm) loose.push({ ln: i + 1, rows: num(lm[1]), sum: num(lm[2]), cells: num(lm[3]) });
    }
    if (!hit) continue;
    if (!lines[i].match(PHRASES[0].re)) formB++;
    var rec = { ln: i + 1, rows: hit.rows, sum: hit.sum, cells: hit.cells, rank: hit.rank };
    // 台账倒序落账 ⇒ 行序上第一枚就是最近一次记录；这段不许看 rank（历史段的甲形不许盖掉更新的那一节）。
    if (!latest) latest = rec;
    if (i >= heads[0] && i < newestEnd && (!inNewest || rec.rank < inNewest.rank)) inNewest = rec;
  }
  if (!latest) return { state: 'no-phrase', why: '整份台账扫不到记录行（甲形「行首尺面」或乙形「粗体标签：尺面」+ 被粗体钉住的那三枚）—— ⛔ 不许退回散形网放行，那张网本来就不是记录判据' };
  return { state: 'ok', newest: inNewest, latest: latest, loose: loose, formB: formB, headLine: heads[0] + 1, newestEnd: newestEnd };
}

function diffPair(rec, live) {
  var out = [];
  if (rec.rows !== live.rows) out.push('行数（记 ' + rec.rows + '／现读 ' + live.rows + '）');
  if (rec.sum !== live.sum) out.push('地板总和（记 ' + rec.sum + '／现读 ' + live.sum + '）');
  if (rec.cells !== live.cells) out.push('枚（记 ' + rec.cells + '／现读 ' + live.cells + '）');
  return out;
}

/** 纯函数内核：自证与实跑共用同一份判据，不许各写一套。 */
function audit(input) {
  var live = measureRuler(input.rulerText);
  if (live.state !== 'ok') return { verdict: live.state, why: live.why };
  var led = readLedger(input.ledgerLines);
  if (led.state !== 'ok') return { verdict: led.state, why: led.why };
  if (!led.newest && led.loose.length) {
    return {
      verdict: 'phrase-drift',
      atLine: led.loose[0].ln,
      loose: led.loose, formB: led.formB,
      live: live,
      why: '最新段（第 ' + led.headLine + '..' + led.newestEnd + ' 行）没有一行是记录行，那三枚只落在非记录行上（' +
        led.loose.map(function (d) { return '第 ' + d.ln + ' 行 ' + d.rows + '/' + d.sum + '/' + d.cells; }).join('、') +
        '）—— 散形或引用别轮都算，甲乙两形都不认它，⛔ 更不许退回历史段冒充「这一轮没动」'
    };
  }
  var rec = led.newest || led.latest;
  var drift = diffPair(rec, live);
  if (drift.length) {
    return {
      verdict: led.newest ? 'stale' : 'unrecorded-drift',
      atLine: rec.ln,
      inNewestSection: !!led.newest,
      loose: led.loose, formB: led.formB,
      bad: drift,
      live: live,
      why: (led.newest ? '最新段记的那一对与盘上现读不符' : '最新段没记，而台账最后一次记录（第 ' + rec.ln + ' 行）已与盘上现读不符')
    };
  }
  return {
    verdict: led.newest ? 'ok' : 'not-this-round',
    atLine: rec.ln,
    inNewestSection: !!led.newest,
    loose: led.loose, formB: led.formB,
    live: live,
    why: led.newest ? '最新段记的三枚逐枚等于现读' : '最新段没落那一句式，且现读与最后一次记录逐枚相等 —— 这一格只说盘上没动，⛔ 不等于这一轮回填过'
  };
}

var RED = { stale: 1, 'unrecorded-drift': 1, 'phrase-drift': 1 };
var UNKNOWN = { 'no-phrase': 2, 'mixed-eol': 2, 'family-absent': 2, unreadable: 2 };

function runLive() {
  var raw;
  var log;
  try {
    raw = fs.readFileSync(path.join(ROOT, RULER), 'utf8');
  } catch (e) {
    return { verdict: 'unreadable', why: '读不回 ' + RULER + '：' + String(e.message || e).slice(0, 80) };
  }
  try {
    log = fs.readFileSync(path.join(ROOT, LEDGER), 'utf8').replace(/\r\n/g, '\n').split('\n');
  } catch (e2) {
    return { verdict: 'unreadable', why: '读不回 ' + LEDGER + '：' + String(e2.message || e2).slice(0, 80) };
  }
  return audit({ rulerText: raw, ledgerLines: log });
}

// ---------------------------------------------------------------------------
// 自证：枚数**以 `--selftest` 末行打印的那一枚为准**（⛔ 在这儿手抄 —— 本文件头一版抄的「21 格」
// 在磁盘上已经是 22 格，正是批次 501 那一轮治的「计数会烂」）。格子里含「一处都没扫到」那一格、
// 「段边界真的在切」那一格、「散形必须单独红」那三格、「引用别轮的数不许冒充」那一格，
// 以及射程外那一族的三格（算得回来／与主尺互不相认／整族改名单独说话）。
// ---------------------------------------------------------------------------
function selftest() {
  var fails = [];
  var n = 0;
  function t(name, cond, extra) {
    n++;
    if (cond) console.log('  ok ' + name);
    else { console.log('  NO ' + name + (extra ? ' -> ' + extra : '')); fails.push(name); }
  }
  var LIVE_TEXT = 'var A_SELF_MIN_CELLS = 7;\r\nvar B_SELF_MIN_CELLS = 5;\r\n// tail\r\n';
  var live = measureRuler(LIVE_TEXT);
  t('1 现读口径钉死：按 CRLF 切开 = 4 行（换行符 3 枚，差的 1 是尾部那枚空元素）',
    live.state === 'ok' && live.rows === 4 && live.newlines === 3 && live.sum === 12 && live.cells === 2,
    JSON.stringify(live));

  function wrap(body) { return ['### 批次 999 · x', body, '', '### 批次 998 · y', '尺面 **9 行／地板总和 7／1 枚**']; }
  var good = wrap('尺面 **4 行／地板总和 12／2 枚**');
  t('2 最新段记对 ⇒ ok（不红）',
    audit({ rulerText: LIVE_TEXT, ledgerLines: good }).verdict === 'ok');
  t('3 行数抄旧（差 1）⇒ 红且点名行数',
    audit({ rulerText: LIVE_TEXT, ledgerLines: wrap('尺面 **3 行／地板总和 12／2 枚**') }).bad.join(',').indexOf('行数') === 0);
  t('4 地板总和抄旧 ⇒ 红且点名总和',
    audit({ rulerText: LIVE_TEXT, ledgerLines: wrap('尺面 **4 行／地板总和 11／2 枚**') }).bad.join(',').indexOf('地板总和') >= 0);
  t('5 那一族被改名（枚数漂）⇒ 红且点名枚',
    audit({ rulerText: LIVE_TEXT, ledgerLines: wrap('尺面 **4 行／地板总和 12／1 枚**') }).bad.join(',').indexOf('枚（') >= 0);
  t('6 最新段没记而尺面确实没动 ⇒ not-this-round（放行）',
    audit({ rulerText: LIVE_TEXT, ledgerLines: ['### 批次 999 · x', '- 本轮未碰尺面', '', '### 批次 998 · y', '尺面 **4 行／地板总和 12／2 枚**'] }).verdict === 'not-this-round');
  t('7 最新段没记而尺面漂了 ⇒ unrecorded-drift（红）',
    audit({ rulerText: LIVE_TEXT, ledgerLines: ['### 批次 999 · x', '- 本轮未碰尺面', '', '### 批次 998 · y', '尺面 **9 行／地板总和 7／1 枚**'] }).verdict === 'unrecorded-drift');
  t('8 整份一枚都没扫到 ⇒ no-phrase（⛔ 塌进通过）',
    audit({ rulerText: LIVE_TEXT, ledgerLines: ['### 批次 999 · x', '- 本轮什么数都没记'] }).verdict === 'no-phrase');
  t('9 尺面 CR 与裸 LF 混用 ⇒ mixed-eol（既不放行也不判漂）',
    audit({ rulerText: 'var A_SELF_MIN_CELLS = 7;\nvar B_SELF_MIN_CELLS = 5;\r\n', ledgerLines: good }).verdict === 'mixed-eol');
  t('10 那一族一枚都扫不到 ⇒ family-absent（0 不能当通过）',
    audit({ rulerText: 'var NOPE = 3;\r\n', ledgerLines: good }).verdict === 'family-absent');
  t('11 段边界真的在切：历史段那枚旧数不许顶替最新段（记在最新段才判最新段）',
    (function () {
      var r = audit({ rulerText: LIVE_TEXT, ledgerLines: ['### 批次 999 · x', '- 没记', '', '### 批次 998 · y', '尺面 **4 行／地板总和 12／2 枚**', '', '### 批次 997 · z', '尺面 **9 行／地板总和 7／1 枚**'] });
      return r.verdict === 'not-this-round' && r.atLine === 5;
    })());
  t('12 第二形 `**尺面**：现读 **…**` 现在认得 ⇒ ok 且落点在最新段（批次 484／485 头一版正是这一形被静默漏掉）',
    (function () {
      var r = audit({ rulerText: LIVE_TEXT, ledgerLines: wrap('**尺面**：现读 **4 行／地板总和 12／2 枚**') });
      return r.verdict === 'ok' && r.inNewestSection === true && r.atLine === 2;
    })());
  t('13 最新段把三枚写成散形（没被粗体钉住）⇒ phrase-drift 红，且点名那一行',
    (function () {
      var r = audit({ rulerText: LIVE_TEXT, ledgerLines: wrap('尺面现读 4 行／地板总和 12／2 枚') });
      return r.verdict === 'phrase-drift' && RED['phrase-drift'] === 1 && r.atLine === 2 && (r.loose || []).length === 1;
    })());
  t('14 三枚全对也拦不住散形；同一行只补粗体就立刻 ok ⇒ 红的是"形"不是"值"（⛔ 两形同义）',
    (function () {
      var a = audit({ rulerText: LIVE_TEXT, ledgerLines: wrap('尺面现读 4 行／地板总和 12／2 枚') }).verdict;
      var b = audit({ rulerText: LIVE_TEXT, ledgerLines: wrap('尺面现读 **4 行／地板总和 12／2 枚**') }).verdict;
      return a === 'phrase-drift' && b === 'ok';
    })());
  t('15 散形只在最新段那一格判：历史段那枚散形不许拉红，也不许塞进出参（网加宽之后，段界仍是唯一射程）',
    (function () {
      var r = audit({ rulerText: LIVE_TEXT, ledgerLines: ['### 批次 999 · x', '尺面 **4 行／地板总和 12／2 枚**', '', '### 批次 998 · y', '尺面现读 9 行／地板总和 7／1 枚'] });
      return r.verdict === 'ok' && r.inNewestSection === true && (r.loose || []).length === 0;
    })());
  t('16 带标签却不提「尺面」（`- **计数回填**：现读 **…**`）⇒ 甲乙两形都不认，宽网兜住：phrase-drift 点名，⛔ 静默',
    (function () {
      var r = audit({ rulerText: LIVE_TEXT, ledgerLines: wrap('- **计数回填**：现读 **4 行／地板总和 12／2 枚**') });
      return r.verdict === 'phrase-drift' && r.atLine === 2 && (r.loose || []).length === 1;
    })());
  t('17 同一节里先引用别轮那三枚、后落真记录 ⇒ 记录行赢：ok 且点名第 3 行，引用只作证人被宽网看见（批次 499 第一版的真伤）',
    (function () {
      var r = audit({ rulerText: LIVE_TEXT, ledgerLines: ['### 批次 999 · x',
        '- 动手前引用：第 130 行嵌着「现读 **9 行／地板总和 7／1 枚**」（那是别轮的数，只当证人）',
        '尺面 **4 行／地板总和 12／2 枚**', '', '### 批次 998 · y', '尺面 **9 行／地板总和 7／1 枚**'] });
      return r.verdict === 'ok' && r.atLine === 3 && r.inNewestSection === true && (r.loose || []).length === 1 && r.loose[0].ln === 2;
    })());
  t('18 台账一枚记录都没有 ⇒ no-phrase 红（⛔ 空表塌进「没刷新」那格放行）',
    audit({ rulerText: LIVE_TEXT, ledgerLines: [] }).verdict === 'no-phrase');
  t('19 那一节只有引用没有记录 ⇒ 宽网兜住：phrase-drift 点名引用行，⛔ 不许静默退回历史段说「这一轮没动」',
    (function () {
      var r = audit({ rulerText: LIVE_TEXT, ledgerLines: ['### 批次 999 · x',
        '- 动手前引用：第 130 行嵌着「现读 **9 行／地板总和 7／1 枚**」（那是别轮的数，只当证人）',
        '- 本轮没落尺面那一行', '', '### 批次 998 · y', '尺面 **9 行／地板总和 7／1 枚**'] });
      return r.verdict === 'phrase-drift' && r.atLine === 2 && RED['phrase-drift'] === 1;
    })());
  t('20 乙形 `- **尺面现读（…）**：尺面 **…**` 认得 ⇒ ok 且落点 2（批次 461..470 连着八轮写的是这一形，⛔ 只锚行首会把它们全挡在门外）',
    (function () {
      var r = audit({ rulerText: LIVE_TEXT, ledgerLines: wrap('- **尺面现读（`tools/x.js` 要的那一句）**：尺面 **4 行／地板总和 12／2 枚**') });
      return r.verdict === 'ok' && r.atLine === 2 && r.inNewestSection === true;
    })());
  t('21 同一节里乙形在前甲形在后 ⇒ 取甲形那一枚当记录（段内甲形优先，不是审美：引用别轮那一发多是带标签的乙形）',
    (function () {
      var led = readLedger(['### 批次 999 · x',
        '- **上一轮的证人**：尺面 **9 行／地板总和 7／1 枚**',
        '尺面 **4 行／地板总和 12／2 枚**', '', '### 批次 998 · y', '尺面 **9 行／地板总和 7／1 枚**']);
      return led.newest.ln === 3 && led.newest.rank === 1 && led.formB >= 1;
    })());
  t('22 别轮那三枚**嵌在本轮句子中间**且「尺面」紧邻 ⇒ 行首锚挡住它（去掉锚这一格就红：批次 499 那发 stale 的原形）',
    (function () {
      var r = audit({ rulerText: LIVE_TEXT, ledgerLines: ['### 批次 999 · x',
        '- 动手前引用：那一轮原话「尺面 **9 行／地板总和 7／1 枚**」只当证人',
        '- 尺面 **4 行／地板总和 12／2 枚**', '', '### 批次 998 · y', '尺面 **9 行／地板总和 7／1 枚**'] });
      return r.verdict === 'ok' && r.atLine === 3 && (r.loose || []).length === 1;
    })());

  // 射程外那一族（批次 502 / 队列 #313）：只报不判，但必须**每轮在盘上有个数**，且两族互不相认。
  var OFF_TEXT = 'var A_SELF_MIN_CELLS = 7;\r\nvar P_CELLS_MIN = 5;\r\nvar Q_CELLS_MIN = 4;\r\nvar CELLS_MIN = 3;\r\n';
  t('23 射程外的枚数与总和是从文本算回来的（倒装那一族 + 裸名那一枚都算进来，⛔ 只数带前缀的）',
    (function () {
      var m = measureRuler(OFF_TEXT);
      return m.state === 'ok' && m.cells === 1 && m.sum === 7 && m.off === 3 && m.offSum === 12 && m.offState === 'ok';
    })());
  t('24 两族互不相认：`*_SELF_MIN_CELLS` 整族改名了，射程外那一族照样读得回（⛔ 主尺红就顺带把它压成 0）',
    (function () {
      var m = measureRuler('var P_CELLS_MIN = 5;\r\nvar CELLS_MIN = 3;\r\n');
      return m.state === 'family-absent' && m.off === 2 && m.offSum === 8 && m.offState === 'ok';
    })());
  t('25 射程外那一族也被改名 ⇒ 单独一格 `off-family-absent`（⛔ 印成 0 枚／总和 0 当通过，§5 空尺禁令）',
    (function () {
      var m = measureRuler('var A_SELF_MIN_CELLS = 7;\r\nvar NOPE = 3;\r\n');
      return m.state === 'ok' && m.cells === 1 && m.off === 0 && m.offState === 'off-family-absent';
    })());
  t('26 射程外加多少格都不改判定（账本记的仍是窄族那三枚）⇒ ok（这一尺不许因为只报的那维变胖而变红）',
    audit({ rulerText: OFF_TEXT, ledgerLines: wrap('尺面 **5 行／地板总和 7／1 枚**') }).verdict === 'ok');

  if (fails.length) {
    console.log('SELFTEST-RED 共 ' + n + ' 格，红 ' + fails.length + '：' + fails.join('、'));
    return 1;
  }
  console.log('自证共 ' + n + ' 格全部通过');
  return 0;
}

module.exports = { audit: audit, measureRuler: measureRuler, readLedger: readLedger, matchRecord: matchRecord, PHRASES: PHRASES, PHRASE_RE: PHRASE_RE, LOOSE_RE: LOOSE_RE };

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) process.exit(selftest());
  var r = runLive();
  if (argv.indexOf('--json') >= 0) { console.log(JSON.stringify(r)); process.exit(UNKNOWN[r.verdict] || RED[r.verdict] || 0); }
  var live = r.live;
  if (live) {
    console.log('  尺面现读：' + live.rows + ' 行（切开口径；换行符 ' + live.newlines + ' 枚，两形差 1 是尾部空元素，⛔ 混用）' +
      '／地板总和 ' + live.sum + '／' + live.cells + ' 枚');
    // 只报不判（批次 502 / 队列 #313）：这一族的红绿住在 check.js 各自的对照格，这里只让它在盘上每轮有个数。
    console.log('  射程外的地板（`*_CELLS_MIN` 倒装那一族，含裸 `CELLS_MIN`；只报不判，⛔ 不并入上面那枚总和）：' +
      (live.offState === 'ok' ? live.off + ' 枚／总和 ' + live.offSum
        : '一枚都没扫到 —— 那一族也被改名了，⛔ 印成 0 枚／总和 0 当通过'));
  }
  if (r.atLine) console.log('  台账落点：第 ' + r.atLine + ' 行' + (r.verdict === 'phrase-drift' ? '（最新段里那一行散形）' : (r.inNewestSection ? '（最新段）' : '（历史段 —— 最新段没记）')));
  if (r.formB) console.log('  乙形（`- **标签**：尺面 **…**`）那一路认出 ' + r.formB + ' 枚 —— 只锚行首会把这一族全挡在门外（⛔ 别改台账迁就尺）');
  if (r.loose && (r.loose || []).length) console.log('  非记录行 ' + (r.loose || []).length + ' 行：' + r.loose.map(function (d) { return '第 ' + d.ln + ' 行（' + d.rows + '／' + d.sum + '／' + d.cells + '）'; }).join('、'));
  if (r.bad) console.log('  对不上：' + r.bad.join('；'));
  console.log('  结论：' + r.verdict + ' —— ' + (r.why || ''));
  console.log('  ⚠️ 本尺不判「连续 ≥3 轮总和不动」那个信号（单轮量不到）；`*_SELF_MIN_CELLS` 那一族之外的地板**只报不判** —— 枚数与总和就是上面「射程外的地板」那一行，它自己的红绿住在 check.js 各自的对照格里。');
  process.exit(UNKNOWN[r.verdict] || RED[r.verdict] || 0);
}

// ⛔ 裸 `main()`：被 require 的一代（取证探针／台账侧普查）会连本件那次 `process.exit` 一起端走，
//    于是探针一个字没印、外面却读回退出码 0 —— 这是 §5「绿不等于执行过」那一族的现场形状（批次 499 量到）。
if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.log('FAIL crash ' + (err && err.name) + ': ' + (err && err.message));
    process.exit(2);
  }
}
