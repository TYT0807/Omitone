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
 *   ⑤ `no-phrase`／`mixed-eol`／`family-absent`／`unreadable`：读不出或扫描面空转 ⇒ 退出码 **2**，
 *      既不放行也不判漂。⛔ 「整份一枚都没扫到」绝不能读成「通过」（§5 空尺禁令）。
 *
 * ⚠️ 这一尺**量不到**的（写在盘上，免得被当成核过了）：
 *   「连续 ≥3 轮总和不动而行数涨」这个**信号**要跨轮才成立，单轮永远量不到 —— 本件只保证
 *   每一轮记下的那一对是真的，不判那个信号，也不许任何一轮据它写「已防住」。
 *   还有：总和只算 `*_SELF_MIN_CELLS` 那一族名字，尺面另有若干枚地板不住这一族名（批次 459
 *   的普查量到 24 枚）—— 所以「总和不动」说的是**这一族**不动，不等于夹具一枚没加。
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
var PHRASE_RE = /尺面\s*\*\*\s*(\d+)\s*行／地板总和\s*(\d+)／(\d+)\s*枚\s*\*\*/;
var HEAD_RE = /^### 批次 /;
var FLOOR_RE = /_SELF_MIN_CELLS = (\d+)/g;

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
  if (!cells) return { state: 'family-absent', why: '尺面一枚 `*_SELF_MIN_CELLS` 都没扫到 —— 那一族被改名了，0 不能当通过' };
  return { state: 'ok', rows: rows, newlines: crlf, sum: sum, cells: cells };
}

/** 台账：返回「最新段」边界与全份第一枚（=最近一次）记录。 */
function readLedger(lines) {
  var heads = [];
  lines.forEach(function (ln, i) { if (HEAD_RE.test(ln)) heads.push(i); });
  if (!heads.length) return { state: 'no-phrase', why: '台账里一枚 `^### 批次 ` 段标题都没有，"最新段"无从定位' };
  var newestEnd = heads.length > 1 ? heads[1] : lines.length;
  var inNewest = null;
  var latest = null;
  for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(PHRASE_RE);
    if (!m) continue;
    var hit = { ln: i + 1, rows: num(m[1]), sum: num(m[2]), cells: num(m[3]) };
    if (!latest) latest = hit;
    if (!inNewest && i >= heads[0] && i < newestEnd) inNewest = hit;
  }
  if (!latest) return { state: 'no-phrase', why: '整份台账扫不到那句 `尺面 **N 行／地板总和 N／N 枚**`' };
  return { state: 'ok', newest: inNewest, latest: latest, headLine: heads[0] + 1, newestEnd: newestEnd };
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
  var rec = led.newest || led.latest;
  var drift = diffPair(rec, live);
  if (drift.length) {
    return {
      verdict: led.newest ? 'stale' : 'unrecorded-drift',
      atLine: rec.ln,
      inNewestSection: !!led.newest,
      bad: drift,
      live: live,
      why: (led.newest ? '最新段记的那一对与盘上现读不符' : '最新段没记，而台账最后一次记录（第 ' + rec.ln + ' 行）已与盘上现读不符')
    };
  }
  return {
    verdict: led.newest ? 'ok' : 'not-this-round',
    atLine: rec.ln,
    inNewestSection: !!led.newest,
    live: live,
    why: led.newest ? '最新段记的三枚逐枚等于现读' : '最新段没记，尺面自最后一次记录起零改动'
  };
}

var RED = { stale: 1, 'unrecorded-drift': 1 };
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
// 自证：十一格，含「一处都没扫到」那一格与「段边界真的在切」那一格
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

  if (fails.length) {
    console.log('SELFTEST-RED 共 ' + n + ' 格，红 ' + fails.length + '：' + fails.join('、'));
    return 1;
  }
  console.log('自证共 ' + n + ' 格全部通过');
  return 0;
}

module.exports = { audit: audit, measureRuler: measureRuler, readLedger: readLedger };

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) process.exit(selftest());
  var r = runLive();
  if (argv.indexOf('--json') >= 0) { console.log(JSON.stringify(r)); process.exit(UNKNOWN[r.verdict] || RED[r.verdict] || 0); }
  var live = r.live;
  if (live) {
    console.log('  尺面现读：' + live.rows + ' 行（切开口径；换行符 ' + live.newlines + ' 枚，两形差 1 是尾部空元素，⛔ 混用）' +
      '／地板总和 ' + live.sum + '／' + live.cells + ' 枚');
  }
  if (r.atLine) console.log('  台账落点：第 ' + r.atLine + ' 行' + (r.inNewestSection ? '（最新段）' : '（历史段 —— 最新段没记）'));
  if (r.bad) console.log('  对不上：' + r.bad.join('；'));
  console.log('  结论：' + r.verdict + ' —— ' + (r.why || ''));
  console.log('  ⚠️ 本尺不判「连续 ≥3 轮总和不动」那个信号（单轮量不到），也不判 `*_SELF_MIN_CELLS` 那一族之外的地板。');
  process.exit(UNKNOWN[r.verdict] || RED[r.verdict] || 0);
}

try {
  main();
} catch (err) {
  console.log('FAIL crash ' + (err && err.name) + ': ' + (err && err.message));
  process.exit(2);
}
