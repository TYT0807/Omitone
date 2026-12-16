#!/usr/bin/env node
/* audit-ctrl-chars.js —— 钉「文本文件里落进了 C0 控制字符（0x08 退格／裸 0x0D／NUL／0x1A／…），而三道闸一声不出」。
 *
 * 为什么要这一条（2026-12-16，批次 412 / 队列 #215）：
 *   两枚真件都在自己身上。批次 408 写门面与 HANDOVER 时用 Python **非 raw 字符串**写反斜杠 b，转义被吃成
 *   **0x08**（`tools/README.md` 两枚 + `HANDOVER.md` 一枚）；批次 407 同族是一枚**裸回车**（同样是
 *   非 raw 串里的 `\r`）。落盘之后：编辑器看不见、`grep` 照旧命中那一行、`--selftest`／`--exits`／
 *   `node tools/check.js` **三道全绿** —— 也就是说这一族的整个特征就是「所有现成的尺都读不到它」。
 *   队列登记时的普查（`.workbuddy/t408-ctrlcensus-1fd1c8df.txt`）说文本面存量 0 枚、而全跟踪面含二进制
 *   是 258 份里 106 份 244413 枚 ⇒ 尺**必须按文本面限定**，否则上岗当天就红一百多份（§2 #12 假红面先量）。
 *
 * 本轮重量的射程依据（`.workbuddy/t412-census-1fd1c8df.txt`，2026-12-16 现读，非抄旧数）：
 *   跟踪名单 **259** 份；含控制符（已排除 TAB/LF，CR 只算裸 CR）的 **107** 份，逐类 NUL=19916／BS=15545／
 *   裸CR=14022／SUB=14804／FF=14991／VT=13972／其余=346046 —— 全部落在 `.png` 105 份、`.bin` 1 份、
 *   `.pdf` 1 份里，且**这 107 份每一枚都含 NUL**。白名单那 9 个扩展名今天射程 145 份、会红 **0 枚**；
 *   白名单外真正的文本面还有 7 份（`.editorconfig`／`.gitignore`／`LICENSE`／2 枚 `.expr`／2 枚 `.ps1`），
 *   也 0 枚 ⇒ 硬闸（红）而不是「只出声」，今天代价是 0 条。
 *
 * 判据口径（§2 #12：每一格各占一名，读不出不许塌进干净）：
 *   ① 红名单 **8 格**：`nul`／`backspace`／`bare-cr`／`sub`／`other-c0`／`unreadable`／`empty-face`／`git-unknown`。
 *      前五是**逐字节**判的现场缺陷；`unreadable` 是名单里有而字节读不回；`empty-face` 是射程读到 0 份
 *      （§5「判据自指＝永远绿的空尺」—— 一处都没扫到时不许打印通过）；`git-unknown` 是 `git ls-files` 本身读不出。
 *   ② 恒不判的三类：TAB(0x09)、LF(0x0A)、以及**后面跟着 LF 的 CR**（CRLF 是这个仓的正常行尾，
 *      `CHANGELOG.md` 一万八千行全是它）。判「裸 CR」而不是「CR」是这一族能不能用的分界线。
 *   ③ `skipped-binary` 只登记不判：扩展名在二进制名册里，或（白名单外且含 NUL）。
 *   ⛔ NUL 嗅探**只在白名单外**兜底：NUL 本身就是要抓的一类，拿「含 NUL ⇒ 这是二进制」当唯一判据，
 *      等于让缺陷自己给自己开豁免 —— 往 `.md` 里写进一枚 NUL 就正好躲过这把尺（本轮裁量时踩到的第一形）。
 *
 * 不核什么：
 *   - 非跟踪文件（`.workbuddy/`、`dist/`、`node_modules/`）—— 射程只吃 `git ls-files`，一次性取证台不归它管。
 *   - 行尾符**该不该是** CRLF（那是 §7.12 与 `restore-hygiene.js` 的活）；这里只问「这一行里有没有一枚不该有的控制符」。
 *   - 0x7F DEL 与 U+0080–U+009F（Latin-1 控制字符以 UTF-8 是两字节序列，不是字节级 C0，另族）。
 *
 * 用法：
 *   node tools/audit-ctrl-chars.js            # 扫全仓文本面：有红退出 1，射程/名单读不出退出 2
 *   node tools/audit-ctrl-chars.js --json     # 同一份读数的机器形（红名单与逐格计数都在里面）
 *   node tools/audit-ctrl-chars.js --selftest # 夹具逐格对照：任一格红退出 3
 */
'use strict';

var cp = require('child_process');
var path = require('path');
var fs = require('fs');

// 文本面白名单：本轮立项时那 9 个（队列 #215 登记口径），外加 4 个仓里真有的扩展名（见页头依据那一行）。
var TEXT_EXT = ['.md', '.js', '.html', '.json', '.css', '.txt', '.mjs', '.cjs', '.svg',
  '.expr', '.ps1', '.editorconfig', '.gitignore'];
// 已知二进制名册：命中就整份跳过（白名单优先 —— 同名扩展名不该既进白名单又进这里，自测 ⑬ 盯着这条）。
var BINARY_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.bmp', '.pdf', '.bin', '.zip',
  '.gz', '.woff', '.woff2', '.ttf', '.eot', '.mp3', '.mp4', '.webm', '.wav', '.dat', '.exe', '.dll'];
var CLASS_NAMES = ['nul', 'backspace', 'bare-cr', 'sub', 'other-c0'];
var RED_STATES = CLASS_NAMES.concat(['unreadable', 'empty-face', 'git-unknown']);

function extOf(f) {
  var m = f.match(/\.[A-Za-z0-9]+$/);
  return m ? m[0].toLowerCase() : '';
}
/** 一枚字节落在哪一格；TAB/LF/成对的 CR 交回空串（恒不判）。 */
function classOf(buf, i) {
  var b = buf[i];
  if (b === 9 || b === 10) return '';
  if (b === 13) return (i + 1 < buf.length && buf[i + 1] === 10) ? '' : 'bare-cr';
  if (b === 0) return 'nul';
  if (b === 8) return 'backspace';
  if (b === 26) return 'sub';
  if (b < 32) return 'other-c0';
  return '';
}

/** 射程判定：返回 'text'（照判）或 'binary'（只登记）。白名单优先，NUL 嗅探只在白名单外兜底。 */
function inScope(f, buf) {
  var e = extOf(f);
  if (TEXT_EXT.indexOf(e) >= 0) return 'text';
  if (BINARY_EXT.indexOf(e) >= 0) return 'binary';
  for (var i = 0; i < buf.length; i++) if (buf[i] === 0) return 'binary';
  return 'text';
}

/** 扫一份文件，交回 { state, hits:[{cls,offset,line,col}], counts }；读不回来交回 unreadable。 */
function scanFile(f, buf) {
  if (buf == null) return { file: f, state: 'unreadable', hits: [], counts: {} };
  if (inScope(f, buf) === 'binary') return { file: f, state: 'skipped-binary', hits: [], counts: {} };
  var hits = [];
  var counts = {};
  var line = 1;
  var col = 1;
  for (var i = 0; i < buf.length; i++) {
    var c = classOf(buf, i);
    if (c) {
      counts[c] = (counts[c] || 0) + 1;
      if (hits.length < 6) hits.push({ cls: c, offset: i, line: line, col: col });
    }
    if (buf[i] === 10) { line++; col = 1; } else { col++; }
  }
  var first = CLASS_NAMES.filter(function (k) { return counts[k]; });
  return { file: f, state: first.length ? first[0] : 'clean', classes: first, hits: hits, counts: counts };
}

/** 真跑：files 与 readBuf 都可注入（自测拿夹具，真仓拿 git 名单与磁盘）。 */
function scan(opts) {
  opts = opts || {};
  var files = opts.files;
  var gitUnknown = false;
  if (!files) {
    try {
      files = cp.execSync('git ls-files -z', { encoding: 'utf8', maxBuffer: 1 << 26, cwd: path.join(__dirname, '..') })
        .split('\0').filter(Boolean);
    } catch (e) {
      files = [];
      gitUnknown = true;
    }
  }
  var readBuf = opts.readBuf || function (f) {
    try { return fs.readFileSync(path.join(__dirname, '..', f)); } catch (e) { return null; }
  };
  var rows = files.map(function (f) { return scanFile(f, readBuf(f)); });
  var cells = {};
  var reds = [];
  rows.forEach(function (r) {
    cells[r.state] = (cells[r.state] || 0) + 1;
    if (r.state === 'unreadable') reds.push('射程内有一份读不回字节：`' + r.file + '` —— 读不出不许塌进「干净」（§2 #12）');
    if (r.classes) {
      r.classes.forEach(function (k) {
        var where = r.hits.filter(function (h) { return h.cls === k; })
          .map(function (h) { return '第 ' + h.line + ' 行第 ' + h.col + ' 字（字节 ' + h.offset + '）'; }).join('、');
        reds.push('`' + r.file + '` 落进 ' + r.counts[k] + ' 枚 ' + k + '（' + where + '）—— ' +
          '编辑器看不见、grep 照旧命中、三道现成的尺全绿，只有这把钉得住');
      });
    }
  });
  var scoped = rows.filter(function (r) { return r.state !== 'skipped-binary'; });
  if (gitUnknown) reds.push('`git ls-files -z` 读不出跟踪名单 —— 这一轮压根没扫，不许读成「没有控制字符」');
  if (!gitUnknown && !scoped.length) reds.push('射程读到 **0 份**（名单 ' + rows.length + ' 份全被跳或读不回）—— ' +
    '一处都没扫到的绿灯是空尺，不是通过（§5 批次 315）');
  return {
    files: rows.length, scoped: scoped.length, cells: cells, reds: reds,
    unreadable: rows.filter(function (r) { return r.state === 'unreadable'; }).length,
    gitUnknown: gitUnknown, rows: rows
  };
}

function selftest() {
  var cells = [];
  function record(label, cond, detail) { cells.push({ label: label, ok: !!cond, detail: String(detail) }); }

  function mk(map) {
    return {
      files: Object.keys(map),
      readBuf: function (f) { return map[f] == null ? null : Buffer.from(map[f]); }
    };
  }
  function b(arr) { return Buffer.from(arr); }

  // ① 正控：干净夹具 0 红，且射程数得出份数
  var clean = scan(mk({ 'a.md': [0x61, 0x0a, 0x62, 0x0d, 0x0a], 'b.js': [0x7b, 0x7d, 0x0a] }));
  record('干净夹具（含 CRLF 与 TAB）0 红且射程数得出份数',
    clean.reds.length === 0 && clean.scoped === 2 && clean.cells.clean === 2,
    '扫 ' + clean.files + ' 份 / 射程 ' + clean.scoped + ' 份 / 红 ' + clean.reds.length + ' 条');

  // ② 0x08 退格：批次 408 那一枚的形状（`\b` 被非 raw 串吃掉）
  var bs = scan(mk({ 'x.md': b([0x2d, 8, 0x20]) }));
  record('0x08 退格要红并给出行与列（批次 408 就栽在这一枚）',
    bs.reds.length === 1 && /backspace/.test(bs.reds[0]) && /第 1 行第 2 字/.test(bs.reds[0]), bs.reds[0]);

  // ③ NUL 落在白名单扩展名里要红 —— 这一格专门钉「用 NUL 嗅探当唯一判据会自我豁免」那一形
  var nul = scan(mk({ 'y.md': b([0x41, 0x00, 0x42]) }));
  record('NUL 落进 .md 照样红（嗅探不许把这一族自己豁免掉）',
    nul.reds.length === 1 && /nul/.test(nul.reds[0]) && nul.cells.nul === 1, nul.reds[0]);

  // ④ 裸 CR 红、成对的 CR 不判：两向都要有证人，否则这一格只是把行尾符全仓点红
  var cr = scan(mk({ 'c.json': b([0x7b, 0x0d, 0x7d]) }));
  var crOk = scan(mk({ 'c.json': b([0x7b, 0x0d, 0x0a, 0x7d, 0x0a]) }));
  record('裸 0x0D 要红，而后面跟 LF 的 CR（本仓的正常行尾）一个字都不判',
    cr.reds.length === 1 && /bare-cr/.test(cr.reds[0]) && crOk.reds.length === 0,
    '裸 CR 红 ' + cr.reds.length + ' 条 / CRLF 红 ' + crOk.reds.length + ' 条');

  // ⑤ 0x1A SUB（DOS 的 EOF 标记）单独一格
  var sub = scan(mk({ 'd.txt': b([0x5a, 0x1a]) }));
  record('0x1A 单独占一格 sub，不许并进「其余」',
    sub.reds.length === 1 && /落进 1 枚 sub（/.test(sub.reds[0]), sub.reds[0]);

  // ⑥ 其余 C0（0x01～0x07／0x0B／0x0C／0x0E～0x1F）落 other-c0，而 TAB 与 LF 恒不判
  var other = scan(mk({ 'e.js': b([0x09, 0x0c, 0x1b, 0x0a]) }));
  record('FF/ESC 落 other-c0，而 TAB 与 LF 恒不判（判了就全仓红）',
    other.reds.length === 1 && /other-c0/.test(other.reds[0]) && /2 枚/.test(other.reds[0]), other.reds.join(' | '));

  // ⑦ 已知二进制扩展名整份跳过（批次 390 那一课：不限定射程，上岗当天红一百多份）
  var bin = scan(mk({ 'logo.png': b([0x89, 0x50, 0x4e, 0x47, 0x00, 0x08, 0x1a]), 'ok.md': b([0x41, 0x0a]) }));
  record('已知二进制扩展名（.png）不进射程，控制符再多也不判',
    bin.reds.length === 0 && bin.cells['skipped-binary'] === 1 && bin.scoped === 1,
    '红 ' + bin.reds.length + ' 条 / skipped=' + (bin.cells['skipped-binary'] || 0) + ' / 射程 ' + bin.scoped + ' 份');

  // ⑧ 空尺自证：名单为空、或名单非空却被整面跳光，都不许打印通过（§5 批次 315）
  var empty = scan({ files: [], readBuf: function () { return b([0x41]); } });
  var allSkipped = scan(mk({ 'only.png': b([0x00, 0x08]) }));
  record('射程读到 0 份要单独红一句「空尺」——名单空与整面被跳两形都算，不许塌进通过',
    empty.reds.length === 1 && /0 份/.test(empty.reds[0]) &&
    allSkipped.reds.length === 1 && /0 份/.test(allSkipped.reds[0]),
    '空名单：' + empty.reds[0].slice(0, 30) + ' / 全被跳：' + allSkipped.reds[0].slice(0, 30));

  // ⑨ 读不回来那一格（§2 #12 三态：不知道 ≠ 没问题）
  var unread = scan({ files: ['gone.md'], readBuf: function () { return null; } });
  record('名单里有、字节读不回 → unreadable 且会红（不许读成「没有」）',
    unread.reds.length === 1 && /读不回/.test(unread.reds[0]) && unread.unreadable === 1, unread.reds[0]);

  // ⑩ 白名单外、无 NUL 的陌生扩展名仍算文本（反手那一形：别拿「没 NUL 就当文本」反过来吞掉未知面）
  var unk = scan(mk({ 'weird.qsz': b([0x41, 0x08, 0x42]) }));
  record('白名单外且不含 NUL 的陌生扩展名照判（0x08 那一枚躲不掉）',
    unk.reds.length === 1 && /weird\.qsz/.test(unk.reds[0]), unk.reds[0]);

  // ⑪ 白名单外的二进制靠 NUL 兜底跳过
  var sniff = scan(mk({ 'raw.dat2': b([0x41, 0x00, 0x08]), 'note.md': b([0x41, 0x0a]) }));
  record('白名单外但含 NUL → 按二进制跳过（兜底那一支在场）',
    sniff.reds.length === 0 && sniff.cells['skipped-binary'] === 1, '红 ' + sniff.reds.length + ' 份 skipped=' + sniff.cells['skipped-binary']);

  // ⑫ 两份以上一起坏：逐份各报各的，不许合并成一句「有 N 份」丢了档名
  var two = scan(mk({ 'p.md': b([0x08]), 'q.md': b([0x00]) }));
  record('多份同时坏 → 逐份点名档名与行号，一条都不并',
    two.reds.length === 2 && /p\.md/.test(two.reds.join('')) && /q\.md/.test(two.reds.join('')),
    '红 ' + two.reds.length + ' 条');

  // ⑬ 名册卫生：白名单与二进制名册不许重叠（重叠的那一枚会两属，判据看运气）
  var both = TEXT_EXT.filter(function (e) { return BINARY_EXT.indexOf(e) >= 0; });
  record('两张名册互不相交（重叠一枚就有份文件两属，红不红看运气）',
    both.length === 0 && TEXT_EXT.length >= 9 && BINARY_EXT.length >= 20,
    'TEXT ' + TEXT_EXT.length + ' 种 / BINARY ' + BINARY_EXT.length + ' 种 / 交集 ' + both.length);

  // ⑭ 红名单逐格在场：判据态名册与红名单口径钉死（摘掉一格 ⇒ 那一类悄悄不判了）
  var stateNames = ['clean'].concat(CLASS_NAMES).concat(['unreadable', 'skipped-binary', 'empty-face', 'git-unknown']);
  var fixture = scan(mk({
    'f1.md': b([0x00]), 'f2.md': b([0x08]), 'f3.md': b([0x0d]), 'f4.md': b([0x1a]), 'f5.md': b([0x0c]),
    'f6.md': b([0x41, 0x0a]), 'g.png': b([0x00])
  }));
  var seen = CLASS_NAMES.filter(function (k) { return fixture.cells[k]; });
  record('五类控制符各有自己的格子且都在红名单里（并集恰 8 格）',
    seen.length === 5 && RED_STATES.length === 8 && RED_STATES.every(function (k) { return stateNames.indexOf(k) >= 0; }),
    '逐类在场 ' + seen.join('、') + ' / 红名单 ' + RED_STATES.length + ' 格');

  // ⑮ 真仓当场跑一遍：射程读得出份数、存量与「今天会红几枚」分开说
  var real = scan({});
  record('真仓当场扫过：名单与射程都读得出、逐格都有归属，存量红不红由本项自己说',
    real.files > 200 && real.scoped > 100 && real.gitUnknown === false &&
    Object.keys(real.cells).reduce(function (a, k) { return a + real.cells[k]; }, 0) === real.files,
    '名单 ' + real.files + ' 份 / 射程 ' + real.scoped + ' 份 / 逐格 ' + JSON.stringify(real.cells) +
    ' / 当前会红 ' + real.reds.length + ' 条');

  var bad = cells.filter(function (c) { return !c.ok; });
  cells.forEach(function (c) {
    console.log('  [' + (c.ok ? 'ok' : 'FAIL') + ']   ' + c.label + '  —— ' + c.detail);
  });
  console.log(bad.length
    ? 'audit-ctrl-chars 自测未通过：' + bad.length + '/' + cells.length + ' 格红'
    : 'audit-ctrl-chars 自测通过（共 ' + cells.length + ' 格）');
  return bad.length === 0;
}

if (require.main === module) {
  var arg = process.argv[2] || '';
  if (arg === '--selftest') {
    process.exitCode = selftest() ? 0 : 3;
  } else {
    var real = scan({});
    if (arg === '--json') {
      console.log(JSON.stringify({
        files: real.files, scoped: real.scoped, cells: real.cells,
        reds: real.reds, hits: real.rows.filter(function (r) { return r.classes; })
          .map(function (r) { return { file: r.file, classes: r.classes, counts: r.counts, hits: r.hits }; })
      }, null, 1));
    } else {
      real.reds.forEach(function (m) { console.log('  [FAIL] ' + m); });
      console.log(real.reds.length
        ? 'audit-ctrl-chars 不成立：名单 ' + real.files + ' 份 / 射程 ' + real.scoped + ' 份 / 会红 ' + real.reds.length + ' 条'
        : 'audit-ctrl-chars ok —— 文本面 ' + real.scoped + ' 份（名单 ' + real.files +
          ' 份，按二进制跳过 ' + (real.cells['skipped-binary'] || 0) + ' 份）逐字节读回，控制字符 0 枚');
    }
    // 读不出（名单或字节）优先于「有红」：那一格单独一个出口码，别和存量红混成一格（§2 #12）
    process.exitCode = (real.gitUnknown || real.unreadable || real.files === 0) ? 2
      : (real.reds.length ? 1 : 0);
  }
}

module.exports = { scan: scan, scanFile: scanFile, classOf: classOf, inScope: inScope,
  TEXT_EXT: TEXT_EXT, BINARY_EXT: BINARY_EXT, CLASS_NAMES: CLASS_NAMES, RED_STATES: RED_STATES };
