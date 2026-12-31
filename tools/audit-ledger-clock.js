#!/usr/bin/env node
/* audit-ledger-clock.js —— 核「本轮新写进台账的那枚**带年份带时分的时刻**，不许比该文件落盘那一刻还晚」（批次 523，队列 #334 裁定 C）。
 *
 * 为什么要这一条（现场来历，全部现量在册）：
 *   同一会话里被咬了两回 —— 台账正文写的是手敲的 `20:46`，盘上 mtime 量回来是 `20:18`，**超前 27 分钟**；
 *   第二回写在归属表那一行。两回都不是"时刻写错"，是**落笔那一刻没人把它和盘对一遍**。
 *   历轮已有的两把尺都问不到这一维：`tools/check-concurrency.js` 只盯 `.workbuddy/main-active.stamp`
 *   那一枚条子（AGENTS §1.05 的盘证），`tools/audit-live-pointers.js` 的 mtime 轴**只到天**且只出声。
 *   也就是说「时分」这一维以前**没有尺**（登记条目时按 §1.0 交的是全域命中清单，不是"大概没有"）。
 *
 * 判据为什么只判「本轮新写的行」（这是裁定 C 明写的射程，不是偷懒）：
 *   台账按史实不回改（AGENTS §4 末与批次 466 那一族）—— 旧段落里那枚当时写对的时刻，在新口径下
 *   与后来的 mtime 比大小毫无意义。所以射程由**新增行**定义，旧行整批留作史实、一个字不判。
 *   · 跟踪文件：优先 `git diff HEAD -U0` 的 `+` 行（这一轮还没提交时的现场形），空则退回
 *     `git show HEAD --format= -U0`（这一轮刚提交完、`npm test` 复跑时的现场形）。
 *   · `.workbuddy/partners/board.md` 是 gitignore 的、没有 VCS 基线：取**最后一个 `^## ` 节**当本轮
 *     （本轮没 append 时那一节比 mtime 早，永远判得过 —— 那一格是"没东西要判"，不是"判过了"）。
 *     ⚠️ 已知边界：**改写表格里那一枚旧行**不在射程内（板面没有 VCS 基线可依赖），靠脚本生成时刻兜住。
 *
 * 判据口径：
 *   ① 射程 = `YYYY-MM-DD` + `T`或空格 + `HH:MM`（秒可缺）。**只有日期**、**无年份短形**（`12-31 20:46`）
 *      各占一格**只报不判**：前者对不上"时分"，后者要先把年份猜回来才能算绝对时刻（§2 #18「认不出来就
 *      交空串、绝不猜」）。
 *   ② 带偏移（`Z` / `+08:00`）按**绝对时刻**比；不带偏移按**本机时区**比（V8 无偏移的 ISO 串即本地时间，
 *      这一条写死在口径里，⛔ 让读的人自己猜）。空格形先归一成 `T` 形再解析 —— 不依赖 V8 的兜底解析器。
 *   ③ 容差 `TOLERANCE_MS`（默认 2000ms）只兜"同一次 `utimesSync` 钉住的舍入"，`--tolerance=` 只给刀用，
 *      ⛔ 拿来放宽现行判定。
 *   ④ 读不出永远单独占一格、⛔ 塌进「0 枚所以通过」（§2 #12 / §2 #20）：git 跑不动、文件读不到、
 *      板不存在、日期串解析成 `Invalid Date` —— 四形各印各的数。
 *   ⑤ **一枚可判的时刻都没扫到** → 落 `empty-scan`，单独出声（§5 批次 315「判据自指＝永远绿的空尺」）：
 *      这是合法状态（这一轮没往台账写时刻），但不是"通过"，两句话必须分开印。
 *   ⑥ 本工具自己那份源码**不在射程内**（它带着夹具字面量），`tools/check.js` 同理 —— 否则判据吃自己的输出。
 *
 * 用法：
 *   node tools/audit-ledger-clock.js                # 逐面出声 + 结论
 *   node tools/audit-ledger-clock.js --json         # 机器可读出口（第 56 项吃这一发）
 *   node tools/audit-ledger-clock.js --face=CHANGELOG.md   # 只看一枚（补写台账前自查）
 *   node tools/audit-ledger-clock.js --tolerance=0  # 刀用：把容差收到零，证这一格真咬得住
 *   node tools/audit-ledger-clock.js --selftest     # 纯内存逐格对照，一个字节都不落盘
 *
 * 退出码：0 通过 / 1 有超前的 / 2 所有面都读不出 / 3 自测红。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// 射程：跟踪的台账／指令页（⛔ 把 tools/check.js 与本文件拖进来 —— ⑥）
const TARGETS = ['CHANGELOG.md', 'HANDOVER.md', 'AGENTS.md', 'docs/AGENTS-why.md', 'docs/DEVELOPER.md', 'tools/README.md'];
const BOARD = '.workbuddy/partners/board.md';

const LITERAL_RE = /\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?)?/g;
const SHORT_RE = /\b\d{2}-\d{2} \d{2}:\d{2}\b/g;   // 无年份短形：只报不判（①）

let TOLERANCE_MS = 2000;

/** 把一枚字面量解析成绝对毫秒。空格归一成 `T`，⛔ 依赖 V8 的兜底解析。 */
function toMs(y, mo, d, h, mi, s, off) {
  var norm = y + '-' + mo + '-' + d + 'T' + (h || '00') + ':' + (mi || '00') + ':' + (s || '00');
  if (off === 'Z') norm += 'Z';
  else if (off) norm += /^([+-]\d{2})(\d{2})$/.test(off) ? off.slice(0, 3) + ':' + off.slice(3) : off;
  var t = Date.parse(norm);
  return Number.isFinite(t) ? t : null;
}

/**
 * 判一组「本轮新写的行」。lines = [{line, text}]，mtimeMs = 该文件落盘那一刻。
 * 纯函数 —— 第 56 项的注入柱直接吃它，⛔ 不碰盘、不碰 git。
 */
function judgeLines(lines, mtimeMs) {
  var out = { checked: 0, violations: [], dateOnly: 0, shortForm: 0, unparseable: 0 };
  lines.forEach(function (rec) {
    var text = String(rec.text);
    out.shortForm += (text.match(SHORT_RE) || []).length;
    LITERAL_RE.lastIndex = 0;
    var m;
    while ((m = LITERAL_RE.exec(text))) {
      if (!m[4]) { out.dateOnly++; continue; }   // 只有日期 —— 对不上"时分"那一维
      out.checked++;
      var t = toMs(m[1], m[2], m[3], m[4], m[5], m[6], m[7]);
      if (t === null) { out.unparseable++; continue; }
      var lead = t - mtimeMs;
      if (lead > TOLERANCE_MS) {
        out.violations.push({
          line: rec.line, lit: m[0], leadMs: lead, offset: m[7] || '(无偏移→按本机时区)',
          text: text.trim().slice(0, 90)
        });
      }
    }
  });
  return out;
}

/** 从 unified diff 文本里取 `+` 行，并用 hunk 头换算**新文件**的行号。 */
function diffAddedLines(diffText) {
  var out = [];
  var at = 0;
  String(diffText).split(/\r?\n/).forEach(function (ln) {
    var h = ln.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (h) { at = Number(h[1]); return; }
    if (ln.startsWith('+++') || ln.startsWith('---') || ln.startsWith('diff ') ||
        ln.startsWith('index ') || ln.startsWith('new file') || ln.startsWith('deleted file') ||
        ln.startsWith('similarity') || ln.startsWith('rename')) return;
    if (ln.startsWith('+')) out.push({ line: at, text: ln.slice(1) });
    if (!ln.startsWith('-')) at++;
  });
  return out;
}

/** 板面（无 VCS）：取最后一个 `^## ` 节的行 —— 本轮 append 落在哪里，射程就在哪里。 */
function boardTail(text) {
  var lines = String(text).replace(/\r\n/g, '\n').split('\n');
  var start = -1;
  for (var i = 0; i < lines.length; i++) if (/^## /.test(lines[i])) start = i;
  if (start < 0) return null;
  return lines.slice(start).map(function (t, k) { return { line: start + k + 1, text: t }; });
}

function localIso(d) {
  function z(n) { return (n < 10 ? '0' : '') + n; }
  var off = -d.getTimezoneOffset(), sg = off >= 0 ? '+' : '-', a = Math.abs(off);
  return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + 'T' + z(d.getHours()) + ':' +
    z(d.getMinutes()) + ':' + z(d.getSeconds()) + sg + z(Math.floor(a / 60)) + ':' + z(a % 60);
}

/** 真跑：逐面取「本轮新写的行」并判。opts.git = 注入的 git 跑手（只给自测用）。 */
function collect(opts) {
  opts = opts || {};
  var faces = [];
  var runGit = opts.git || function (args) {
    var r = spawnSync('git', args, { encoding: 'utf8', timeout: 30000, cwd: opts.cwd || process.cwd() });
    if (r.error) return { ok: false, why: 'spawn:' + String(r.error.code || r.error.message) };
    if (r.status !== 0) return { ok: false, why: 'exit:' + r.status };
    return { ok: true, out: String(r.stdout || '') };
  };
  var files = opts.files || TARGETS;
  files.forEach(function (f) {
    var face = { file: f, via: 'none', newLines: 0, unreadable: '', mtime: '', checked: 0, violations: [], dateOnly: 0, shortForm: 0, unparseable: 0 };
    var st = null;
    try { st = fs.statSync(path.join(opts.cwd || process.cwd(), f)); } catch (e) { face.unreadable = 'file-unreadable'; }
    if (!face.unreadable) {
      var w = runGit(['diff', 'HEAD', '-U0', '--', f]);
      if (!w.ok) face.unreadable = 'git-diff:' + w.why;
      else {
        var added = diffAddedLines(w.out);
        if (added.length) {
          face.via = 'worktree';
          face.lines = added;
        } else {
          var c = runGit(['show', 'HEAD', '--format=', '-U0', '--', f]);
          if (!c.ok) face.unreadable = 'git-show:' + c.why;
          else { var ca = diffAddedLines(c.out); if (ca.length) { face.via = 'last-commit'; face.lines = ca; } }
        }
      }
    }
    face.newLines = (face.lines || []).length;
    if (st) face.mtime = localIso(st.mtime);
    if (face.lines) {
      var j = judgeLines(face.lines, st.mtime.getTime());
      face.checked = j.checked; face.violations = j.violations;
      face.dateOnly = j.dateOnly; face.shortForm = j.shortForm; face.unparseable = j.unparseable;
    } else if (face.unreadable) {
      face.via = 'unreadable';
    }
    faces.push(face);
  });

  // 板面：无 VCS 基线，取末节（读不到分两格：文件不在 / 没有 `^## ` 节）
  var bface = { file: BOARD, via: 'tail-section', newLines: 0, unreadable: '', mtime: '', checked: 0, violations: [], dateOnly: 0, shortForm: 0, unparseable: 0 };
  var btxt = null, bst = null;
  try { bst = fs.statSync(path.join(opts.cwd || process.cwd(), BOARD)); btxt = fs.readFileSync(bst ? path.join(opts.cwd || process.cwd(), BOARD) : BOARD, 'latin1'); } catch (e) { btxt = null; }
  if (btxt === null) { bface.via = 'unreadable'; bface.unreadable = fs.existsSync(path.join(opts.cwd || process.cwd(), BOARD)) ? 'board-unreadable' : 'board-absent'; }
  else {
    var bt = boardTail(Buffer.from(btxt, 'latin1').toString('utf8'));
    if (!bt) { bface.via = 'unreadable'; bface.unreadable = 'no-section'; }
    else {
      bface.lines = bt; bface.newLines = bt.length; bface.mtime = localIso(bst.mtime);
      var bj = judgeLines(bt, bst.mtime.getTime());
      bface.checked = bj.checked; bface.violations = bj.violations;
      bface.dateOnly = bj.dateOnly; bface.shortForm = bj.shortForm; bface.unparseable = bj.unparseable;
    }
  }
  faces.push(bface);
  return faces;
}

function verdictOf(faces) {
  var v = { faces: faces, faceCount: faces.length, readable: 0, judged: 0, violations: [], shortForm: 0, dateOnly: 0,
    unparseable: 0, unreadableFaces: [], emptyScan: 0 };
  faces.forEach(function (f) {
    if (f.via === 'unreadable') { v.unreadableFaces.push(f.file + '（' + f.unreadable + '）'); return; }
    v.readable++;
    v.judged += f.checked;
    v.shortForm += f.shortForm;
    v.dateOnly += f.dateOnly;
    v.unparseable += f.unparseable;
    f.violations.forEach(function (x) { v.violations.push({ file: f.file, line: x.line, lit: x.lit, leadMs: x.leadMs, offset: x.offset, mtime: f.mtime, text: x.text }); });
    if (!f.checked && f.newLines) v.emptyScan++;
  });
  if (v.readable === 0) { v.verdict = 'unreadable'; v.exit = 2; return v; }
  if (v.violations.length) { v.verdict = 'ahead'; v.exit = 1; return v; }
  if (v.judged === 0) { v.verdict = 'empty-scan'; v.exit = 0; return v; }
  v.verdict = 'clean'; v.exit = 0;
  return v;
}

function linesOf(v) {
  var out = [];
  v.faces && v.faces.forEach(function (f) {
    out.push('  面 ' + f.file + '  via=' + f.via + ' 新行 ' + f.newLines + ' 枚 可判时刻 ' + f.checked + ' 枚' +
      ' 超前 ' + f.violations.length + ' 枚 只报（短形 ' + f.shortForm + '／只有日期 ' + f.dateOnly + '／解析失败 ' + f.unparseable + '）' +
      (f.mtime ? ' mtime=' + f.mtime : '') + (f.unreadable ? ' ⛔ ' + f.unreadable : ''));
  });
  v.violations.forEach(function (x) {
    out.push('  [超前] ' + x.file + ':' + x.line + ' 写着 ' + x.lit + '（' + x.offset + '）比盘上 mtime ' +
      x.mtime + ' 晚 ' + Math.round(x.leadMs / 1000) + ' 秒 —— 行首：' + x.text);
  });
  if (v.verdict === 'unreadable') out.push('  ⛔ 所有面都读不出：' + v.unreadableFaces.join(' / ') + ' —— 这一格是"没跑到"，不是"没有超前"（§2 #12）');
  if (v.verdict === 'empty-scan') out.push('  ⚠️ empty-scan：可判面里**一枚带年份带时分的字面量都没扫到**（本轮没往台账写时刻，或射程被挪走了）—— 单独说话，不当"查过且干净"（§5 批次 315）');
  if (v.unreadableFaces.length && v.verdict !== 'unreadable') out.push('  ⚠️ 读不出的面单独说话（不判、也不算通过）：' + v.unreadableFaces.join(' / '));
  return out;
}

function selftest() {
  var cells = [];
  function record(label, ok, detail) { cells.push({ label: label, ok: !!ok, detail: detail }); }
  // 夹具全部从**本机**推：本地墙上时钟 L(ms)、同一瞬间的 UTC 写法 Z(ms)、本机偏移的无冒号形 ——
  // ⛔ 把 +08:00 写死进夹具，换一台机器自测就会假红（§2 #23「同一份配置的指纹三处同一基准」同一族）。
  function z2(n) { return (n < 10 ? '0' : '') + n; }
  function L(ms) { var d = new Date(ms); return d.getFullYear() + '-' + z2(d.getMonth() + 1) + '-' + z2(d.getDate()) + 'T' + z2(d.getHours()) + ':' + z2(d.getMinutes()) + ':' + z2(d.getSeconds()); }
  function Z(ms) { return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z'); }
  var base = Date.parse('2026-12-31T21:00:00');   // 本机本地时刻（②的无偏移口径与它同源）
  var tzMs = -new Date(base).getTimezoneOffset() * 60000;
  var offNoColon = (tzMs >= 0 ? '+' : '-') + z2(Math.floor(Math.abs(tzMs) / 3600000)) + z2(Math.round(Math.abs(tzMs) % 3600000 / 60000));

  var c1 = judgeLines([{ line: 8, text: '- 收口于 ' + L(base) + '，会话 1fd1c8df' }], base);
  record('等式那一发：字面量 == mtime → 无违规且计入可判', c1.violations.length === 0 && c1.checked === 1,
    'checked=' + c1.checked + ' 红=' + c1.violations.length);

  var c2 = judgeLines([{ line: 12, text: '| #333 | **已收口（' + L(base + 27 * 60000) + '）**：…' }], base);
  record('手敲超前 27 分钟 → 咬得住并点名行号与字面量', c2.violations.length === 1 && c2.violations[0].line === 12 &&
    Math.round(c2.violations[0].leadMs / 60000) === 27, '红=' + JSON.stringify(c2.violations));

  var c3 = judgeLines([{ line: 3, text: '写入 ' + L(base + 1000) }], base);
  record('容差内（+1 秒 < 2000ms）→ 不红，且容差确实在兜舍入', c3.violations.length === 0 && c3.checked === 1,
    '红=' + c3.violations.length + ' 容差=' + TOLERANCE_MS);

  var c4 = judgeLines([{ line: 4, text: 'done at ' + Z(base) }], base);
  var c4b = judgeLines([{ line: 4, text: 'done at ' + Z(base + 5000) }], base);
  record('带 Z 的 UTC 写法与本地那一瞬间是同一枚 → 不误判（超 5 秒才红）',
    c4.violations.length === 0 && c4b.violations.length === 1, 'Z等=' + c4.violations.length + ' Z超=' + c4b.violations.length);

  var c5 = judgeLines([{ line: 5, text: '写入 ' + L(base) + 'Z' }], base);
  record('本地墙上时钟错标成 Z → 超前整整一枚时区差，当场咬（②的绝对时刻口径在承重）',
    tzMs > 0 ? (c5.violations.length === 1 && c5.violations[0].leadMs === tzMs) : c5.violations.length === 0,
    'tzMs=' + tzMs + ' 红=' + JSON.stringify(c5.violations.map(function (x) { return x.lit + '/' + x.leadMs; })));

  var c6 = judgeLines([{ line: 6, text: '落盘 ' + L(base + 30 * 60000).replace('T', ' ') + ' 与 ' + L(base) + offNoColon }], base);
  record('空格形／无偏移／偏移不带冒号（' + offNoColon + '）三种写法都归一得动 → 两枚可判、超前那一枚照样咬',
    c6.checked === 2 && c6.violations.length === 1,
    'checked=' + c6.checked + ' 红=' + JSON.stringify(c6.violations.map(function (x) { return x.lit + '/' + x.offset; })));

  var c7 = judgeLines([{ line: 7, text: '现场量于 12-31 21:40，另一处 2026-12-30' }], base);
  record('无年份短形 + 只有日期 → 只报不判（两枚各占自己的数）',
    c7.violations.length === 0 && c7.checked === 0 && c7.shortForm === 1 && c7.dateOnly === 1,
    '短形=' + c7.shortForm + ' 日期=' + c7.dateOnly + ' 可判=' + c7.checked);

  var fut = L(base + 2 * 86400000), past = L(base - 3600000);
  var c8 = judgeLines([{ line: 20, text: '前 ' + fut + ' 后 ' + past }], base);
  record('一行两枚、一枚超前 → 违规数 1 且行号不错（另一枚是过去时刻）',
    c8.violations.length === 1 && c8.checked === 2 && c8.violations[0].lit === fut && c8.violations[0].line === 20,
    'checked=' + c8.checked + ' 红=' + JSON.stringify(c8.violations));

  var d1 = diffAddedLines('@@ -10,0 +11,2 @@\n+a\n+b\n');
  record('hunk 头换算新文件行号：+11,2 的两枚 + 行落在 11／12',
    d1.length === 2 && d1[0].line === 11 && d1[1].line === 12, JSON.stringify(d1));
  var d2 = diffAddedLines('diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -3 +4 @@\n-old\n+new\n');
  record('头部噪声（diff/index/---/+++/删除行）不进射程，且 `-` 行不推行号',
    d2.length === 1 && d2[0].line === 4, JSON.stringify(d2));

  var bt = boardTail('## 旧节\n- 2026-12-30T10:00:00+08:00\n## 新节\n- 本轮写的\n');
  record('板面射程只取**最后一个** `^## ` 节 —— 旧节按史实留着不判',
    bt.length === 3 && bt.some(function (x) { return x.text === '- 本轮写的'; }) &&
    !bt.some(function (x) { return x.text.indexOf('2026-12-30T10') !== -1; }),
    '取回 ' + JSON.stringify(bt.map(function (x) { return x.line + ':' + x.text; })));
  record('板面一个 `^## ` 节都没有 → 读不出（返回 null，不许读成"没有新行"）',
    boardTail('# 标题\n散文\n') === null, '读回 ' + String(boardTail('# 标题\n散文\n')));

  var empty = verdictOf([{ file: 'x', via: 'worktree', newLines: 5, mtime: '', checked: 0, violations: [], dateOnly: 0, shortForm: 2, unparseable: 0, unreadable: '' }]);
  record('可判面存在但一枚时分都没扫到 → verdict=empty-scan 且单独出声（⛔ 塌进"通过"）',
    empty.verdict === 'empty-scan' && empty.exit === 0 && linesOf(empty).join('\n').indexOf('empty-scan') !== -1,
    empty.verdict + '/' + empty.exit);

  var unread = verdictOf([{ file: 'x', via: 'unreadable', newLines: 0, mtime: '', checked: 0, violations: [], dateOnly: 0, shortForm: 0, unparseable: 0, unreadable: 'git-diff:exit:128' }]);
  record('所有面都读不出 → exit 2 并点名成因，不许印"0 枚超前所以通过"',
    unread.verdict === 'unreadable' && unread.exit === 2 && linesOf(unread).join('\n').indexOf('git-diff:exit:128') !== -1,
    unread.verdict + '/' + unread.exit);

  var mixed = collect({ cwd: process.cwd(), files: ['CHANGELOG.md'], git: function (args) {
    if (args[0] === 'diff') return { ok: true, out: '@@ -1 +1 @@\n-旧\n+写于 2031-01-01T00:00:00+08:00\n' };
    return { ok: true, out: '' };
  } });
  var mv = verdictOf(mixed);
  record('真跑链（注入 git 那一发）：worktree 支取到 + 行并判红，via 记成 worktree',
    mv.violations.length === 1 && mixed[0].via === 'worktree',
    'via=' + mixed[0].via + ' 红=' + mv.violations.length);

  var bad = cells.filter(function (c) { return !c.ok; });
  cells.forEach(function (c) { console.log((c.ok ? '  [ok]   ' : '  [FAIL] ') + c.label + ' → ' + c.detail); });
  console.log(bad.length
    ? '[FAIL] audit-ledger-clock 自测红 ' + bad.length + ' / ' + cells.length + ' 格：' + bad.map(function (c) { return c.label; }).join(' / ')
    : '[ok] audit-ledger-clock 自测通过（共 ' + cells.length + ' 格）');
  return !bad.length;
}

function main() {
  const argv = process.argv.slice(2);
  const has = (f) => argv.indexOf(f) !== -1;
  const val = (pre) => { const hit = argv.filter((x) => x.indexOf(pre) === 0)[0]; return hit ? hit.slice(pre.length) : ''; };
  if (has('--selftest')) { process.exitCode = selftest() ? 0 : 3; return; }
  const raw = val('--tolerance=');
  if (raw !== '') {
    const n = Number(raw);
    if (!Number.isFinite(n)) {
      console.log('[FAIL] --tolerance 读不出数字：' + raw + ' —— 读不出不当通过');
      process.exitCode = 2;
      return;
    }
    TOLERANCE_MS = n;
  }
  const only = val('--face=');
  let faces = collect({});
  if (only) {
    faces = faces.filter((f) => f.file === only);
    if (!faces.length) { console.log('[FAIL] --face 指不到任何一面：' + only + ' —— 读不出，不是"没有超前"'); process.exitCode = 2; return; }
  }
  const v = verdictOf(faces);
  if (has('--json')) {
    console.log(JSON.stringify({
      targets: faces.length, toleranceMs: TOLERANCE_MS, readable: v.readable, judged: v.judged,
      ahead: v.violations.length, shortForm: v.shortForm, dateOnly: v.dateOnly, unparseable: v.unparseable,
      unreadableFaces: v.unreadableFaces, emptyScan: v.emptyScan, verdict: v.verdict, exit: v.exit,
      violations: v.violations, faces: faces.map((f) => ({ file: f.file, via: f.via, newLines: f.newLines, checked: f.checked, ahead: f.violations.length, mtime: f.mtime, unreadable: f.unreadable }))
    }));
    process.exitCode = v.exit;
    return;
  }
  console.log('台账时刻对账（容差 ' + TOLERANCE_MS + 'ms；射程＝本轮新写的行，旧段落按史实不判）');
  linesOf(v).forEach((ln) => console.log(ln));
  console.log(v.verdict === 'clean' ? '结论 clean：可判 ' + v.judged + ' 枚全部不晚于盘上 mtime' :
    (v.verdict === 'ahead' ? '结论 ahead：' + v.violations.length + ' 枚超前 —— 时刻要由脚本量回来，⛔ 手敲（AGENTS §1.05 现行做法）' :
      (v.verdict === 'empty-scan' ? '结论 empty-scan：本轮没有可判的时刻（单独一格，不当"查过且干净"）' : '结论 unreadable：面读不出')));
  process.exitCode = v.exit;
}

module.exports = { TARGETS, BOARD, LITERAL_RE, toMs, judgeLines, diffAddedLines, boardTail, collect, verdictOf, linesOf, selftest, localIso, get TOLERANCE_MS() { return TOLERANCE_MS; } };

if (require.main === module) main();
