#!/usr/bin/env node
/* audit-e2e-payload.js —— 普查 `tools/browser-e2e.js` 里「打红时带不出 payload」的 `check(`（批次 494，队列 #305）。
 *
 * 为什么要这一条：
 *   `check(name, ok, detail)` 的红形是 `[FAIL] <场景> · <name>[ → <detail>]`，而实现是
 *   `failures.push(label + (detail ? ' → ' + detail : ''))` —— **空串等于没带**。批次 481 只收了 `/quiz`
 *   那两处，剩下的靠一次性件 `.workbuddy/census481-payload-1fd1c8df.js` 数过一次就丢了，于是下一次自然红
 *   仍然只有标题可读、还得重新上取证。这一族不是「一处 bug」而是「没有常驻尺」。
 *
 * 为什么必须**两把口径同时跑**（不是挑一把）：
 *   481 那枚一次性件按花括号深度切顶层参数，**不认正则字面量** —— `!/\{/.test(x)` 里那枚 `\{` 把深度永久
 *   顶高一格，于是行 5731 那枚**明明带 `JSON.stringify` 参数**的 check 被数成了空 payload。登记那句
 *   「35 枚」就是这么来的。本轮现量见下面 `--json` 的 `bare` / `bareB` 两枚数：差集逐枚点名，
 *   **两枚数谁都不是结论，只有逐枚看源码才是**（§2 #12）。
 *
 * 判据口径：
 *   ① 射程 = 全量 `check(` 调用点，⛔ 只认行首：形如 `if (!got) { check(…); continue; }` 与
 *      `);    check(…` 都在行中，481 那一族漏掉它们（面数少 2 枚 —— 本尺把这一维单独印出来）。
 *   ② 面里⛔ 这些：`function check(` 定义自身、行注释／块注释里的 `check(`、字符串字面量里的 `check(`。
 *   ③ 「无 payload」分两形各自计数：**压根只传两参** 与 **第三参写成空串**（`''` / `""` / `` `` ``，含纯空白）——
 *      后者是「意图有、执行空」，最容易被「我以为带了」骗过去，所以单独占一格。
 *   ④ 标题是拼出来的（`key + '：…'`）单独报数：这些枚在日志里对不上静态标题，属另一维欠账，**只报不红**。
 *   ⑤ `BARE_MAX` 是**只降不升的地板**，且**这一枚数在本仓库只住在这里** —— 台账与工具页只许写
 *      「现读 `node tools/audit-e2e-payload.js`」，⛔ 抄成第二本账（§2 #19）。
 *   ⑥ 读不出永远单独占一格：目标文件读不到／空源码 ⇒ **exit 2**，⛔ 塌进「0 枚所以通过」（§2 #12 / §2 #20）；
 *      出现「扫不完」（花括号一路不配对或超长找不到收尾）⇒ 解析器被新形状打败，计数不可信，**判红**。
 *
 * 已知边界（⛔ 拿「尺绿」当「这一维闭合」）：
 *   · 场景名是从 `name: '…'` / `section('…')` 现读的**近似值** —— 运行期是 `section(scenario.name + …)` 拼的，
 *     静态只能取「最近一枚」，所以 `--list` 那一列只作定位用，不当结论。
 *   · 口径 B 是**刻意保留**的盲区复现（正则里的引号照样被当字符串起点），它存在的意义只是让差集说话。
 *
 * 用法：
 *   node tools/audit-e2e-payload.js              # 结论 + 两把口径 + 分形计数
 *   node tools/audit-e2e-payload.js --list       # 逐枚印「行号 · 场景 · 标题 · 参数数」（补参数时按这份挑）
 *   node tools/audit-e2e-payload.js --json       # 机器可读出口
 *   node tools/audit-e2e-payload.js --bare-max=9 # 临时改地板（自测与刀用；⛔ 拿来放宽现行判定）
 *   node tools/audit-e2e-payload.js --selftest   # 纯内存逐格对照，一个字节都不落盘
 *
 * 退出码：0 通过 / 1 超地板或扫不完 / 2 目标读不出 / 3 自测红。
 */
'use strict';

const fs = require('fs');

const TARGET = 'tools/browser-e2e.js';
// 只降不升。枚数现读它自己打印那一行，⛔ 抄进 README／台账当第二本账。
const BARE_MAX = 26;
// 一枚调用最多往后看这些字符 —— 超了判「扫不完」，⛔ 让一整份文件被一枚坏括号拖成 O(n²)。
const SCAN_CAP = 60000;

/** 逐字符扫源码，收集 `check(` 调用点。opts.skipRegex=false 复现 481 那枚一次性件的盲区。 */
function parseCalls(src, opts) {
  opts = opts || {};
  const skipRx = opts.skipRegex !== false;
  const marks = opts.sceneMarks || [];
  const out = [];
  const n = src.length;
  // 行号从「换行的枚数」算，不从 lastIndexOf 的下标算 —— 下标是字符位置，不是行号（自测 S2 当场抓到）。
  const lineStarts = [0];
  for (let k = 0; k < n; k++) if (src[k] === '\n') lineStarts.push(k + 1);
  const lineOf = (idx) => {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= idx) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
  let i = 0;
  let lastSig = '';
  let markAt = 0;
  let scene = '(无场景)';
  const isRxStart = (prev) => !/[a-zA-Z0-9_$)\]]/.test(prev || '');
  // 正则字面量：从 src[i]==='/' 起吃到收尾斜杠；[i] 之后指向收尾的下一位（不成立时返回 -1）
  const eatRegex = (from) => {
    let k = from + 1, inCls = false;
    for (; k < n; k++) {
      const c = src[k];
      if (c === '\n') return -1;
      if (c === '\\') { k++; continue; }
      if (c === '[') inCls = true;
      else if (c === ']') inCls = false;
      else if (c === '/' && !inCls) return k + 1;
    }
    return -1;
  };
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (c === '/' && skipRx && isRxStart(lastSig)) {
      const next = eatRegex(i);
      if (next > 0) { i = next; lastSig = '/'; continue; }
      i++; lastSig = c; continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < n) { if (src[i] === '\\') { i += 2; continue; } if (src[i] === q) { i++; break; } i++; }
      lastSig = 'x';
      continue;
    }
    if (c === 'c' && /^check\s*\(/.test(src.slice(i, i + 12)) && !/[A-Za-z0-9_$.]/.test(src[i - 1] || '') &&
        !/\bfunction\s+$/.test(src.slice(Math.max(0, i - 12), i))) {
      const line = lineOf(i);
      const atLineStart = /^[ \t]*$/.test(src.slice(lineStarts[line - 1], i));
      while (markAt < marks.length && marks[markAt].line <= line) { scene = marks[markAt].name; markAt++; }
      let j = i + (src.slice(i).match(/^check\s*\(/) || ['check('])[0].length - 1; // 指向那枚左括号
      const args = [];
      let depth = 0, cur = '', started = false, done = false;
      for (; j < n && j - i < SCAN_CAP && !done; j++) {
        const ch = src[j];
        if (!started) { if (ch === '(') { started = true; depth = 1; } continue; }
        if (ch === '"' || ch === "'" || ch === '`') {
          cur += ch;
          const q = ch; j++;
          while (j < n) {
            if (src[j] === '\\') { cur += src[j] + (src[j + 1] || ''); j += 2; continue; }
            if (src[j] === q) { cur += q; break; }
            cur += src[j]; j++;
          }
          continue;
        }
        if (ch === '/' && skipRx && isRxStart(tailSig(cur))) {
          const next = eatRegex(j);
          if (next > 0) { cur += src.slice(j, next); j = next - 1; } else { cur += ch; }
          continue;
        }
        if (ch === '(' || ch === '[' || ch === '{') { depth++; cur += ch; continue; }
        if (ch === ')' || ch === ']' || ch === '}') {
          depth--;
          if (depth === 0 && ch === ')') { args.push(cur); done = true; break; }
          cur += ch; continue;
        }
        if (ch === ',' && depth === 1) { args.push(cur); cur = ''; continue; }
        cur += ch;
      }
      const a = args.map((x) => x.trim());
      const lit = (a[0] || '').match(/^['"`]([\s\S]*?)['"`]$/);
      const third = done && a.length >= 3 ? a[2] : null;
      // 空串与「纯空白串」同一形：check 里 `detail ? … : ''` 只看是否空字符串，但印出来是一格空白，等于没带
      const emptyString = third !== null && /^(['"`])\s*\1$/.test(third);
      out.push({
        line, scene, atLineStart,
        unbalanced: !done,
        title: lit ? lit[1] : '(表达式) ' + (a[0] || '').replace(/\s+/g, ' ').slice(0, 44),
        literal: !!lit,
        nArgs: done ? a.length : -1,
        emptyString,
        hasDetail: third !== null && third !== '' && !emptyString,
      });
      i = j + 1; lastSig = ')';
      continue;
    }
    if (!/\s/.test(c)) lastSig = c;
    i++;
  }
  return out;
}

function tailSig(s) {
  for (let k = s.length - 1; k >= 0; k--) if (!/\s/.test(s[k])) return s[k];
  return '';
}

/** 场景名近似值：`name: '…'` / `section('…')` 的行号清单（只作定位，见文件头「已知边界」）。 */
function sceneMarks(src) {
  const out = [];
  const re = /^[ \t]*(?:section\(\s*|name:\s*)['"`]([^'"`\n]{1,200})['"`]/gm;
  let m, pos = 0, line = 1;
  while ((m = re.exec(src))) {
    for (let k = pos; k < m.index; k++) if (src[k] === '\n') line++;
    out.push({ line, name: m[1] });
    pos = m.index;
  }
  return out;
}

function audit(src, opts) {
  const marks = sceneMarks(src);
  const A = parseCalls(src, { skipRegex: true, sceneMarks: marks, ...opts });
  const B = parseCalls(src, { skipRegex: false, sceneMarks: marks, ...opts });
  const bareA = A.filter((c) => !c.hasDetail);
  const bareB = B.filter((c) => !c.hasDetail);
  const setA = new Set(bareA.map((c) => c.line));
  const setB = new Set(bareB.map((c) => c.line));
  return {
    calls: A.length,
    bare: bareA.length,
    bareB: bareB.length,
    onlyA: bareA.filter((c) => !setB.has(c.line)).map((c) => c.line),
    onlyB: bareB.filter((c) => !setA.has(c.line)).map((c) => c.line),
    twoArgs: bareA.filter((c) => c.nArgs === 2).length,
    emptyStr: bareA.filter((c) => c.emptyString).length,
    exprTitle: bareA.filter((c) => !c.literal && !c.unbalanced).length,
    unbalanced: A.filter((c) => c.unbalanced).length,
    offLineStart: A.filter((c) => !c.atLineStart).length,
    bareList: bareA,
    A,
  };
}

function judge(r, max) {
  const lines = [];
  if (!r.calls) {
    lines.push('[FAIL] 扫描面 0 枚 —— 面空或读不出，⛔ 当成「没有欠账」（§2 #12 / §2 #20）');
    return { code: 2, lines, verdict: 'unreadable-face' };
  }
  if (r.unbalanced) {
    lines.push('[FAIL] ' + r.unbalanced + ' 枚一路配不上对（解析器被新形状打败，枚数不可信）：行 ' +
      r.A.filter((c) => c.unbalanced).map((c) => c.line).join(','));
    return { code: 1, lines, verdict: 'unbalanced' };
  }
  lines.push('[ok]   扫描面 ' + r.calls + ' 枚 check( ／ 其中非行首 ' + r.offLineStart + ' 枚（只认行首就漏这一维）');
  lines.push('  口径 A（跳正则字面量）无 payload ' + r.bare + ' 枚 ＝ 只传两参 ' + r.twoArgs + ' ＋ 第三参空串 ' + r.emptyStr);
  lines.push('  口径 B（不跳，同 481 那一族）无 payload ' + r.bareB + ' 枚');
  if (r.onlyA.length || r.onlyB.length) {
    lines.push('  ⚠ 两把口径的差集：只 A 报 ' + (r.onlyA.join(',') || '0') + ' ／ 只 B 报 ' + (r.onlyB.join(',') || '0') +
      '（逐枚看源码才知道谁对，⛔ 任一枚数直接当结论）');
  } else {
    lines.push('  两把口径的差集：逐枚一致（0 枚）');
  }
  if (r.exprTitle) lines.push('  标题是拼出来的 ' + r.exprTitle + ' 枚（日志里对不上静态标题）—— 另一维欠账，本尺只报不红');
  if (r.bare > max) {
    lines.push('[FAIL] 无 payload ' + r.bare + ' 枚，超出地板 ' + max + ' 枚（地板只降不升）');
    return { code: 1, lines, verdict: 'over-floor' };
  }
  lines.push('[ok]   无 payload ' + r.bare + ' 枚 ≤ 地板 ' + max +
    (r.bare < max ? '（比地板少 ' + (max - r.bare) + ' 枚 —— 记得把地板一并降下来，⛔ 留着当余量）' : '') +
    '；这一枚数只住在本文件，⛔ 抄进别处当第二本账');
  return { code: 0, lines, verdict: 'ok' };
}

// —— 自测：纯内存逐格对照，一个字节都不落盘
function selftest() {
  const cells = [];
  const record = (label, ok, detail) => cells.push({ label, ok, detail: detail === undefined ? '' : String(detail) });

  const r1 = audit("check('a', x, 'y');\ncheck('b', x, z.w);\ncheck('c', x, JSON.stringify(o));", {});
  record('干净面：每枚都带第三参 → 无 payload 0 枚', r1.calls === 3 && r1.bare === 0 && r1.unbalanced === 0,
    'calls=' + r1.calls + ' bare=' + r1.bare);

  const r2 = audit("check('a', x, 'y');\ncheck('缺 payload 的那枚', x);", {});
  record('只传两参 → 报 1 枚、带行号、计入 twoArgs', r2.bare === 1 && r2.bareList[0].line === 2 &&
    r2.twoArgs === 1 && r2.emptyStr === 0, 'bare=' + r2.bare + ' line=' + (r2.bareList[0] || {}).line);

  const r3 = audit("check('a', x, '');\ncheck('b', x, \"\");\ncheck('c', x, `  `);", {});
  record('第三参空串三种写法都算「带了个空的」，且单独计入 emptyStr',
    r3.bare === 3 && r3.emptyStr === 3 && r3.twoArgs === 0, 'bare=' + r3.bare + ' emptyStr=' + r3.emptyStr + ' twoArgs=' + r3.twoArgs);

  const r4 = audit("check('跨行',\n  a === b,\n  String(a));", {});
  record('标题一行、判定换行的跨行调用 → 仍算一枚且不算欠账', r4.calls === 1 && r4.bare === 0,
    'calls=' + r4.calls + ' bare=' + r4.bare);

  const rxSrc = "check('带 payload 却被 B 误报', !/\\{/.test(s.attr) && !/undefined/.test(s.attr), JSON.stringify(s));";
  const r5 = audit(rxSrc, {});
  record('正则字面量 `!/{/` 不再骗过 A 口径；B 口径必须复现 481 的盲区（差集非空且逐枚点名）',
    r5.bare === 0 && r5.bareB === 1 && r5.onlyB.join() === '1' && r5.onlyA.length === 0,
    'A=' + r5.bare + ' B=' + r5.bareB + ' onlyB=' + r5.onlyB.join(','));

  const r6 = audit("check('开不来', {a: 1, b: [2", {});
  const v6 = judge(r6, 5);
  record('花括号一路配不上对 → 落 unbalanced 那一格并判红（⛔ 读成「0 枚欠账所以通过」）',
    r6.unbalanced === 1 && r6.calls === 1 && v6.code === 1 && v6.verdict === 'unbalanced',
    'unbalanced=' + r6.unbalanced + ' exit=' + v6.code + ' verdict=' + v6.verdict);

  const r7 = audit("if (!g) { check('行中一枚', false, JSON.stringify(g)); continue; }\n);    check('另一枚', ok, d);", {});
  record('非行首的调用也进面（481 那一族漏扫的形状），且 offLineStart 单独印出',
    r7.calls === 2 && r7.offLineStart === 2, 'calls=' + r7.calls + ' off=' + r7.offLineStart);

  const r8 = audit("// check('被注掉的', a);\n/* check('块注释里的', b); */\ncheck('真的', a, b);", {});
  record('行注释与块注释里的 `check(` 不进面', r8.calls === 1, 'calls=' + r8.calls);

  const r9 = audit("var hint = '把 check(\"x\", y) 换成别的';\ncheck('真的', a, b);", {});
  record('字符串字面量里的 `check(` 不进面', r9.calls === 1 && r9.bare === 0, 'calls=' + r9.calls);

  const r10 = audit("function check(name, ok, detail) { checks++; }\ncheck('调用', 1, 2);", {});
  record('`function check(` 定义自身不算调用', r10.calls === 1, 'calls=' + r10.calls);

  const srcS11 = "check('a', 1, 2);\ncheck('b', 1);\ncheck('c', 1);";
  const r11 = audit(srcS11, {});
  const loose = judge(r11, 5), tight = judge(r11, 1);
  record('地板只降不升：同一份源码，max 从 5 收到 1 必须红并点名「超出地板」',
    r11.bare === 2 && loose.code === 0 && tight.code === 1 && /超出地板/.test(tight.lines.join('')),
    'bare=' + r11.bare + ' loose=' + loose.code + ' tight=' + tight.code);

  const r12 = audit('', {});
  const v12 = judge(r12, 5);
  record('空面／读不出 → 单独一格 exit 2，⛔ 塌进「0 枚通过」（早期出口形状：不跑后面的清单打印）',
    r12.calls === 0 && v12.code === 2 && v12.verdict === 'unreadable-face', 'exit=' + v12.code);

  const r13 = audit("check('拼出来的标题', k === 1, v);", {});
  const r13b = audit("check(k + '：拼出来的标题', v);", {});
  record('标题是表达式 → 单独报数、不算 payload 欠账之外的格，且仍计入无 payload',
    r13.exprTitle === 0 && r13b.exprTitle === 1 && r13b.bare === 1,
    'expr=' + r13b.exprTitle + ' bare=' + r13b.bare);

  var bad = cells.filter((c) => !c.ok);   // 收尾标记接 `var bad = cells.filter` —— 第 55 项靠它数调用点，⛔ 换成 const
  cells.forEach((c) => console.log((c.ok ? '  [ok]   ' : '  [FAIL] ') + c.label + ' → ' + c.detail));
  console.log(bad.length
    ? '[FAIL] audit-e2e-payload 自测红 ' + bad.length + ' / ' + cells.length + ' 格：' + bad.map((c) => c.label).join(' / ')
    : '[ok] audit-e2e-payload 自测通过（共 ' + cells.length + ' 格）');
  return !bad.length;
}

function main() {
  const argv = process.argv.slice(2);
  const has = (f) => argv.indexOf(f) !== -1;
  if (has('--selftest')) { process.exitCode = selftest() ? 0 : 3; return; }
  let src = '';
  try { src = fs.readFileSync(TARGET, 'utf8'); } catch (e) { src = ''; }
  if (!src.trim()) {
    console.log('[FAIL] 目标读不到：' + TARGET + ' —— 读不出单独占一格，⛔ 报「没有欠账」（§2 #12）');
    process.exitCode = 2;
    return;
  }
  const r = audit(src, {});
  const rawMax = (argv.filter((x) => x.indexOf('--bare-max=') === 0)[0] || '').slice(11);
  const max = rawMax === '' ? BARE_MAX : Number(rawMax);
  if (rawMax !== '' && !Number.isFinite(max)) {
    console.log('[FAIL] --bare-max 读不出数字：' + rawMax + ' —— 读不出不当通过');
    process.exitCode = 2;
    return;
  }
  const v = judge(r, max);
  if (has('--json')) {
    console.log(JSON.stringify({
      target: TARGET, floor: BARE_MAX, effectiveMax: max, calls: r.calls, bare: r.bare, bareB: r.bareB,
      onlyA: r.onlyA, onlyB: r.onlyB, twoArgs: r.twoArgs, emptyStr: r.emptyStr, exprTitle: r.exprTitle,
      unbalanced: r.unbalanced, offLineStart: r.offLineStart, verdict: v.verdict, exit: v.code,
    }));
    process.exitCode = v.code;
    return;
  }
  if (has('--list')) {
    r.bareList.forEach((c) => console.log('  行' + String(c.line).padEnd(7) + '参数 ' + String(c.nArgs).padEnd(3) +
      (c.emptyString ? '空串 ' : '两参 ') + (c.scene === '(无场景)' ? '' : c.scene.slice(0, 24) + ' · ') +
      c.title.slice(0, 70)));
  }
  v.lines.forEach((ln) => console.log(ln));
  process.exitCode = v.code;
}

module.exports = { parseCalls, sceneMarks, audit, judge, selftest, TARGET, BARE_MAX };

if (require.main === module) main();
