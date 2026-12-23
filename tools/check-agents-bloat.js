#!/usr/bin/env node
/* check-agents-bloat.js —— `AGENTS.md` 的体量与结构尺（队列 #150 / 批次 351）。
 *
 * 为什么要这一条：
 *   `AGENTS.md` 是**每轮都要被注入**的那一份。它一旦长过注入窗，后半截就静默不进上下文 ——
 *   不报错、不留日志，而守在最后面的 §7「环境地雷」恰好是代价最高的那几枚。
 *   2026-12-11 在压缩过的会话里实测：截断点落在含 CR **13,357** / 去 CR **13,122** / 第 **235** 行，
 *   也就是只有 **31.8%** 进了窗；新鲜会话能进更多，但「能进更多」不是可以依赖的量。
 *
 * ⚠️ LIMIT 是**规划值，不是量出来的天花板**（这条必须跟常量待在一起，否则下一个人会把它读成实测上限）：
 *   实测截断点是 13,357，取 12,000 是**留足余量的计划数**。别为了"它离实测还有一段"而放宽，
 *   也别把它当成"量到的红线"去论证别的文档 —— 两件事的口径不同。
 *
 * 计数口径（写死在这里，别让三处手抄各自解释）：
 *   装机后那份是 **CRLF**，所以量的是「含 CR」：**先把行尾归一成 LF，再把每一枚行尾按两枚字符算**。
 *   这个写法与输入是 LF 还是 CRLF 无关 —— 草稿（LF）与装机件（CRLF）量出来同一个数。
 *   ⚠️ 别写成「去 CR + (行数−1) + CR 枚数」：那个式子在 LF 输入上刚好对，喂 CRLF 就会每行多算一枚，
 *   于是"改完刚好过、装机就红"。自测里「LF 与 CRLF 的含 CR 相同」那格钉的就是这个。
 *
 * 判据为什么只剩这六格（**故意做窄**，口径同 `tools/audit-live-pointers.js`）：
 *   ① 只量**字数**，不量"内容好不好" —— 后者没有尺，认了就是空心；
 *   ② 只钉**八枚节标题按序不重编号**（规则 B：节沉下去时原位留一行指针占住编号），
 *      不钉每一节写了什么 —— 那归 `tools/check.js` 的登记面那些项；
 *   ③ **下沉档案必须真在盘上**：`AGENTS.md` 变短而 `docs/AGENTS-why.md` 里没有对应档案块，
 *      就是这一族最坏的绿 —— 判据被删了却没人知道。所以档案块数 ≥1 且切片 ≥8 才放行；
 *   ④ **定位规矩**：提到 `README.md` / `docs/AGENTS-why.md` 的行里若出现「通读 / 整份读 / 整份 / 读全部」，
 *      同一行必须有 `grep -n` 或 `offset`；且两份大文件各有一处 `grep -n` 定位行。
 *      这一格钉的是"别整份读"那句话有没有**出口**（只讲道理不指尺，等于没有尺）；
 *   ⑤ 相对 markdown 链接指得到的文件真在盘上；
 *   ⑥ **下沉指针 ↔ 档案切片成对**（批次 480）：`AGENTS.md` 里每一枚「存档/why §N」都要在档案里
 *      指到一条**底下有正文（≥40 字）**的切片。第 ③ 格只数块数与片数 —— 那是 presence 尺，
 *      指针改指不存在的节时①②③④⑤ 全绿（修前实测），于是"判据搬走了却没落档"这件事没人知道。
 *      批次 493（队列 #304）补**方向相反那一半**：尺绿不等于读者到得了。档案是 append-only，
 *      同一节号会有数枚同名切片，其中「0 字」或「末尾把话头留在冒号上」的那些是**引子**；
 *      以前只报不红，于是 `§7.10` 那一枚 31 字引子（正文住在另外两枚里）一路绿到线上 ——
 *      按 §N 搜过来的人先撞上哪一枚由编辑器决定。现在每一枚引子必须自带 `grep -n "<串>" <文件>`
 *      出口句，且那枚串在本档案的**标题行**里真对得到；短而不空（句号收尾的合法短条目）仍只报不红。
 *
 * ⚠️ **一处都没扫到就单独说话**（口径同批次 315「判据自指 = 永远绿的空尺」）：
 *   链接 0 枚会让 ⑤ 空转成绿、定位行 0 处会让 ④ 空转成绿、下沉指针 0 枚会让 ⑥ 空转成绿、
 *   档案块 0 块会让 ③ 空转成红。
 *   所以第 ⑦ 格专门数这四样的**命中枚数**，任一为 0 就单独报出来，不许塌进"通过"。
 *
 * 用法：
 *   node tools/check-agents-bloat.js              只量（已挂进 `npm test` 链尾）
 *   node tools/check-agents-bloat.js --selftest   纯内存自测，不落盘、不碰仓库
 *   node tools/check-agents-bloat.js --json       机器读
 *   退出码：0 放行 / 1 有格红 / 2 读不出（目标或档案读不到 —— 不知道不是没事，§2 #12）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const NAME = 'check-agents-bloat';
const TARGET = 'AGENTS.md';
const WHY = 'docs/AGENTS-why.md';

// 全文硬上限（含 CR 的字符数）。⚠️ 规划值，不是实测天花板 —— 实测截断点含 CR 13,357。
const LIMIT = 12000;
const LIMIT_DERIVED_AT = '2026-12-11';

const BIG_FILES = ['README.md', 'docs/AGENTS-why.md'];
const BLIND = /通读|整份读|整份|读全部/;
const SEC_WANT = ['## 0.', '## 1.', '## 2.', '## 3.', '## 4.', '## 5.', '## 6.', '## 7.'];
const ARCHIVE_BLOCK = /^## AGENTS\.md 第[^\n]*批搬出的完整原文/gm;
const ARCHIVE_SLICE = /^### 原第 /gm;

// ---- 量 ----
function measure(raw) {
  // ⚠️ 口径必须与输入无关：先把行尾归一成 LF，再把**每一枚行尾按 CRLF 两枚字符**算。
  //   写成「去 CR + (行数−1) + CR 枚数」在 LF 输入上刚好对、在 CRLF 输入上会多算一枚/行
  //   （自测里那格「LF 与 CRLF 的含 CR 相同」就是钉这个的）。
  const norm = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const nl = (norm.match(/\n/g) || []).length;
  const L = norm.split('\n');
  return {
    withCr: norm.length + nl,
    noCr: norm.length,
    lines: L.length,
    crlf: (raw.match(/\r\n/g) || []).length,
    bytes: Buffer.byteLength(raw, 'utf8'),
    L: L,
  };
}

function analyze(raw, whyRaw) {
  const m = measure(raw);
  const L = m.L;
  const cells = [];
  const stats = [];
  function cell(id, label, pass, detail) { cells.push({ id: id, label: label, pass: !!pass, detail: detail || '' }); }

  // ① 字数预算
  stats.push('计数口径：先把行尾归一成 LF，再按「每一枚行尾算 CRLF 两枚字符」量 —— 与输入是 LF 还是 CRLF 无关');
  stats.push('含 CR=' + m.withCr + '（去 CR=' + m.noCr + ' + 行尾 ' + (m.lines - 1) + ' 枚 × 2）、行=' + m.lines +
    '、字节=' + m.bytes + '、盘上行尾 ' + (m.crlf === m.lines - 1 ? 'CRLF' : (m.crlf === 0 ? 'LF' : '混行尾 ' + m.crlf)) +
    '、上限 ' + LIMIT + '（规划值，量于 ' + LIMIT_DERIVED_AT + '）、余=' + (LIMIT - m.withCr));
  cell('budget', '① 字数预算 含 CR ≤ ' + LIMIT, m.withCr <= LIMIT,
    '含 CR=' + m.withCr + '，余 ' + (LIMIT - m.withCr));

  // ② 八枚节标题按序、不重编号（规则 B）
  const got = L.filter(x => /^## \d+\./.test(x)).map(x => x.match(/^## \d+\./)[0]);
  const seq = got.length === SEC_WANT.length && SEC_WANT.every((w, i) => got[i] === w);
  cell('order', '② 八枚节标题按序不重编号（规则 B）', seq,
    '读到 ' + got.length + ' 枚：' + (got.length ? got.join(' ') : '一枚都没有'));

  // ③ 下沉档案真在盘上
  let blocks = 0, slices = 0, whyErr = '';
  if (whyRaw == null) {
    whyErr = WHY + ' 读不到';
  } else {
    blocks = (whyRaw.match(ARCHIVE_BLOCK) || []).length;
    slices = (whyRaw.match(ARCHIVE_SLICE) || []).length;
  }
  cell('archive', '③ 下沉档案真在盘上（块 ≥1 且切片 ≥8）', whyErr === '' && blocks >= 1 && slices >= 8,
    whyErr || ('档案块 ' + blocks + ' 块 / 「### 原第 」切片 ' + slices + ' 片'));

  // ④ 定位规矩
  const blind = [];
  L.forEach((line, i) => {
    if (!BIG_FILES.some(f => line.indexOf(f) >= 0)) return;
    if (!BLIND.test(line)) return;
    if (line.indexOf('grep -n') >= 0 || line.indexOf('offset') >= 0) return;
    blind.push('第 ' + (i + 1) + ' 行');
  });
  const loc = {};
  BIG_FILES.forEach(f => { loc[f] = L.filter(l => l.indexOf('grep -n') >= 0 && l.indexOf(f) >= 0).length; });
  const noLoc = BIG_FILES.filter(f => loc[f] === 0);
  cell('blind', '④ 提到大文件的「盲读」措辞都带定位（同行有 grep -n / offset）', blind.length === 0,
    blind.length ? '违规：' + blind.join('、') : '0 处违规');
  cell('locator', '④ 两份大文件各有一处 grep -n 定位行', noLoc.length === 0,
    noLoc.length ? '缺 ' + noLoc.join('、') : BIG_FILES.map(f => f + ' ' + loc[f] + ' 处').join(' / '));

  // ⑤ 相对链接
  const links = [];
  { const re = /\[[^\]]*\]\(([^)#\s]+)\)/g; let x; while ((x = re.exec(raw))) links.push(x[1]); }
  const rel = links.filter(p => !/^https?:/.test(p));
  const bad = rel.filter(p => !fs.existsSync(path.join(process.cwd(), p)));
  cell('links', '⑤ 相对链接 ' + rel.length + ' 枚都指得到', bad.length === 0,
    bad.length ? '指不到：' + bad.join('、') : (rel.length ? '全在盘上' : '一枚都没有（见第 ⑦ 格）'));

  // ⑥ 「见存档 §N」指针 ↔ 档案切片（批次 480 / 队列 #291）—— 补第 ③ 格的盲区。
  //   ③ 只数块数与片数，是 presence 尺：把指针改指档案里根本没有的节，③ 与 ①②④⑤ 全绿
  //   （修前实测 `见存档 §7.99` 退出码 0）。§0 要求「原位留一行指针占住编号」—— 占住编号这一手
  //   有没有真把原文接住，此前没有尺。读数只从**两份文件的标题行**取（⛔ 拿本文件源码切片，
  //   那是批次 478 那一族自指锚；节号边界走 (?![0-9]) 与 (?![0-9]|\.)，防 §3 认错 §3.4）。
  const ptrs = [];
  L.forEach((line, i) => {
    const re = /(?:存档|why)\s*§\s*([0-9]+(?:\.[0-9]+)*)/g;
    let x;
    while ((x = re.exec(line)) !== null) ptrs.push({ n: x[1], at: i + 1 });
  });
  const sinkBad = [];
  const shells = [];
  const leadBad = [];
  const thin = [];
  const seen = {};
  if (whyErr !== '') {
    sinkBad.push(WHY + ' 读不到 —— 指针无从对账，不许塌进通过（§2 #12）');
  } else {
    const wn = String(whyRaw).replace(/\r\n/g, '\n').split('\n');
    const hs = [];
    wn.forEach((l, i) => { if (/^#{2,3}\s/.test(l)) hs.push({ t: l, at: i + 1 }); });
    hs.forEach((h, i) => { h.end = i + 1 < hs.length ? hs[i + 1].at - 1 : wn.length; });
    const bodyOf = (h) => {
      let s = '';
      for (let i = h.at; i < h.end; i++) s += wn[i].replace(/\s+/g, '');
      return s.length;
    };
    // 引子只有两种形状，都从盘上量：**正文 0 字**，或**末尾把话头留在冒号上**（现场 §7.10@2249：
    // 「批次 170 反向验证 K2 实测（…）：」后面直接就是下一枚标题）。
    // ⛔ 拿「剩 <40 字」当引子 —— `## §2 #7` 那枚 38 字是句号收尾的**合法短条目**，判它没正文就是假红。
    // ⚠️ 补完指向句之后那一节的字数会涨过 40，所以再加一枚**声明标记**：写了「本节是引子」的切片
    //   永远留在这一维射程内 —— 否则修完就空转，「没有缺失」与「尺没在扫」再也分不开（§5 自指空尺）。
    const bodyRaw = (h) => wn.slice(h.at, Math.max(h.at, h.end)).join('\n');
    const LEAD_MARK = /本节是引子|本节为引子/;
    // 引子必须**指得到路**：那一节里要有 `grep -n "<串>" <文件>` 形状的出口句，且 `<串>` 在本档案的
    // 标题行里真对得到（⛔ 裸行号，§7.11；对不到任何标题的串，指过去还是这枚空标题）。
    const NEEDLE = /`grep\s+-[a-z]{1,3}(?:\s+-[a-z]{1,3})*\s+"([^"]+)"\s+([^\s`]+)`/g;
    const pointOf = (h) => {
      const raw = bodyRaw(h);
      let m, found = 0, miss = 0, unreadable = 0;
      NEEDLE.lastIndex = 0;
      while ((m = NEEDLE.exec(raw)) !== null) {
        found++;
        let re2 = null;
        try { re2 = new RegExp(m[1]); } catch (e) { re2 = null; }
        if (!re2) { unreadable++; continue; }
        let ok = false;
        for (let k = 0; k < hs.length; k++) { if (re2.test(hs[k].t)) { ok = true; break; } }
        if (!ok) miss++;
      }
      return { found: found, miss: miss, unreadable: unreadable };
    };
    ptrs.forEach((p) => {
      const esc = p.n.replace(/\./g, '\\.');
      const tail = p.n.indexOf('.') >= 0 ? '(?![0-9])' : '(?![0-9]|\\.)';
      const rx = new RegExp('(^|[^0-9.])' + esc + tail);
      const hits = hs.filter((h) => rx.test(h.t));
      if (!hits.length) { sinkBad.push('§' + p.n + '（AGENTS 第 ' + p.at + ' 行指过去没有对应切片）'); return; }
      // ⚠️ 同名切片可以不止一枚（档案里 `### 7.10` 有三枚，第一枚是 31 字的空壳引子）：
      //   **任一接得住原文就放行** —— 只认第一枚会把尺指到错的那一节；一律判红又逼人回改
      //   历史档案（§0「只追加不回改」）。批次 493（队列 #304）补的是**另一半**：尺绿不等于
      //   读者到得了 —— 按 §N 搜过来落在哪一枚由编辑器决定，所以接不住原文的那些**必须自带出口句**。
      hits.forEach((h) => {
        const n = bodyOf(h);
        const raw = bodyRaw(h);
        const tailRaw = raw.replace(/\s+$/, '');
        const lead = LEAD_MARK.test(raw) || n === 0 || /[：:]$/.test(tailRaw);
        if (!lead && n >= 40) return;
        const key = '§' + p.n + '@' + h.at;
        if (seen[key]) return;
        seen[key] = 1;
        if (!lead) { thin.push(key + '（剩 ' + n + ' 字，短而不空）'); return; }
        const declared = LEAD_MARK.test(raw);
        const shape = (n === 0 ? '正文 0 字' : '剩 ' + n + ' 字') + (/[：:]$/.test(tailRaw) ? '、末尾留冒号' : '');
        shells.push(key + '（' + (declared ? '已声明，' : '未声明，') + shape + '）');
        const pc = pointOf(h);
        if (!declared) leadBad.push(key + ' 接不住原文（' + shape + '）却没声明「本节是引子」 —— 读者按 §N 搜过来只撞见一枚空标题，而此刻尺是绿的（尺绿不等于读者到得了）');
        else if (!pc.found) leadBad.push(key + ' 声明了是引子，却没带 `grep -n` 出口句 —— 光说「正文在另一枚」而不指路');
        else if (pc.unreadable) leadBad.push(key + ' 的指向句里有 ' + pc.unreadable + ' 枚串本尺认不出（正则不成立）—— 数不清单独说话，⛔ 读成「指得到」');
        else if (pc.miss) leadBad.push(key + ' 带了 ' + pc.found + ' 枚出口句，其中 ' + pc.miss + ' 枚在本档案的标题行里对不到 —— 指过去还是这枚空标题');
      });
      if (Math.max.apply(null, hits.map(bodyOf)) < 40) {
        sinkBad.push('§' + p.n + '（AGENTS 第 ' + p.at + ' 行指过来，' +
          (hits.length > 1 ? hits.length + ' 枚同名切片' : '那枚切片') + '都接不住原文 —— 标题有了、正文没落档：' +
          hits.map((h) => '档案第 ' + h.at + ' 行剩 ' + bodyOf(h) + ' 字').join('；') + '）');
      }
    });
  }
  const sinkAll = sinkBad.concat(leadBad);
  cell('sink', '⑥ 每一枚「存档/why §N」指针都对着有正文的切片；同名引子还须自带**指得到路**的出口句', sinkAll.length === 0,
    sinkAll.length ? '对不上：' + sinkAll.join('、')
      : (ptrs.length ? '指针 ' + ptrs.length + ' 枚全对得到（切片正文 ≥40 字）' +
        (shells.length ? '；同名引子 ' + shells.length + ' 枚：' + shells.join('、') +
          (leadBad.length ? '' : '（全部已声明且指向句在本档案标题行里对得到）')
          : '；今天一枚引子都没有（这一维**空转**，证人只有 --selftest 那几发；⛔ 把它读成「档案没有空壳」）') +
        (thin.length ? '；短而不空 ' + thin.length + ' 枚只报不红：' + thin.slice(0, 6).join('、') +
          (thin.length > 6 ? '…（余 ' + (thin.length - 6) + ' 枚同形）' : '') : '') +
        '（口径现读 `grep -n "同名切片" tools/README.md`）' : '一枚都没有（见第 ⑦ 格）'));

  // ⑦ 「一处都没扫到就单独说话」—— 防 ③④⑤⑥ 空转成绿
  const zero = [];
  if (links.length === 0) zero.push('相对链接 0 枚（⑤ 会空转成绿）');
  if (whyErr === '' && ptrs.length === 0) zero.push('存档指针 0 枚（⑥ 会被读成"没有下沉"而不是"尺没扫到"）');
  if (BIG_FILES.some(f => loc[f] === 0)) zero.push('定位行缺 ' + BIG_FILES.filter(f => loc[f] === 0).join('、'));
  if (whyErr === '' && blocks === 0) zero.push('档案块 0 块（③ 会被读成"没有档案"而不是"尺没扫到"）');
  cell('scanned', '⑦ 四样尺面都真扫到了东西（链接 / 定位行 / 档案块 / 存档指针）', zero.length === 0,
    zero.length ? zero.join('；') : ('链接 ' + links.length + ' 枚 / 定位行 ' +
      BIG_FILES.map(f => loc[f]).join('+') + ' 处 / 档案块 ' + blocks + ' 块 / 指针 ' + ptrs.length + ' 枚'));

  // 附：按节偏移表（**只印不断言** —— 它是验收用的读数，不是判据）。
  // ⚠️ 行号一律 1-based，`from` 就是那枚 `## N.` **自己**所在的行，`to` 是下一节首行**之前**那一行
  //   （末节到文件末，且不计行尾那枚空串）。早先那版把 `from` 写成「上一节末行 + 1」，于是每一行
  //   印出来的范围与字数其实属于**上一节** —— 标签 `0.` 配着文件头那 6 行，整整错开一节。
  //   只印不断言的读数也会把人引到别的节上去，所以这里由自测两格钉住（见 selftest）。
  const table = [];
  const heads = [];
  L.forEach((line, i) => { if (/^## \d+\./.test(line)) heads.push(i); });
  heads.forEach((start, k) => {
    let stop = k + 1 < heads.length ? heads[k + 1] - 1 : L.length - 1;
    if (stop === L.length - 1 && L[stop] === '') stop--;
    let n = 0;
    for (let i = start; i <= stop; i++) n += L[i].length + 1;
    table.push({ head: L[start].replace(/^## /, '').slice(0, 30), from: start + 1, to: stop + 1, chars: n });
  });

  return { ok: cells.every(c => c.pass), cells: cells, stats: stats, table: table, measure: m };
}

// ---- 自测：纯内存，每一格都要能红 ----
function selftest() {
  const good = [
    '# T', '', '## 0. 甲', '见 [`README.md`](README.md)：`grep -n "x" README.md`。', '',
    '## 1. 乙', '见 [`docs/AGENTS-why.md`](docs/AGENTS-why.md)：`grep -n "^## §7" docs/AGENTS-why.md`。', '',
    '## 2. 丙', '', '## 3. 丁', '', '## 4. 戊', '', '## 5. 己', '', '## 6. 庚', '', '## 7. 辛',
    '附件命名与改名口径见存档 §7.6。', '',
  ].join('\n');
  const goodWhy0 = '## AGENTS.md 第五批搬出的完整原文（12-11）\n\n' +
    [1, 2, 3, 4, 5, 6, 7, 8].map(n => '### 原第 ' + (n * 8 - 7) + '–' + (n * 8) + ' 行 · ## ' + (n - 1) + '. 节\n\nx\n').join('\n');
  // 第八批那一种形状：切片标题带「（§N）」，底下紧跟一段逐字原文 —— 第 ⑥ 格认的就是它
  const SLICE = '### 原第 155 行（§7.6）：附件命名与改名\n\n> README 顶部下载入口按附件名取最新一版，' +
    '这一句足够长以便"只剩标题"那一格与它有正文区分开。\n';
  const goodWhy = goodWhy0 + '\n' + SLICE;
  const cases = [];
  // 每一格都要能红：期望值写死在调用处，不许从标签文字里推（那一推会把红判成绿）
  function t(label, id, expected, raw, whyRaw) {
    const r = analyze(raw, whyRaw === undefined ? goodWhy : whyRaw);
    const hit = r.cells.filter(c => c.id === id);
    cases.push({ label: label, pass: hit.length === 1 && hit[0].pass === expected });
  }
  // 基线：八格全绿（这一格红了说明夹具自己坏了，后面每一格都不可信）
  {
    const r = analyze(good, goodWhy);
    cases.push({ label: '基线八格全绿', pass: r.ok && r.cells.length === 8 });
  }
  t('红 字数超预算', 'budget', false, good + '字'.repeat(LIMIT + 10), goodWhy);
  t('绿 字数在预算内', 'budget', true, good, goodWhy);
  t('红 节被重编号（## 2. 变成 ## 8.）', 'order', false, good.replace('## 2. 丙', '## 8. 丙'), goodWhy);
  t('红 档案读不到（单独说话，不塌进通过）', 'archive', false, good, null);
  t('红 档案块 0 块', 'archive', false, good, '## 别的标题\n\n没有搬出块\n');
  t('红 提到 README 说「整份读」却没给出口', 'blind', false,
    good.replace('见 [`README.md`](README.md)：`grep -n "x" README.md`。', 'README.md 要整份读。'), goodWhy);
  t('红 缺 docs/AGENTS-why.md 的定位行', 'locator', false,
    good.replace('见 [`docs/AGENTS-why.md`](docs/AGENTS-why.md)：`grep -n "^## §7" docs/AGENTS-why.md`。', '见存档。'), goodWhy);
  t('红 链接断', 'links', false, good.replace('README.md)', 'NOPE.md)'), goodWhy);
  // ⚠️ 空转自证：把链接全删之后 ⑤ 是**空转的绿**（0 枚断链），只有 ⑦ 还说话
  {
    const stripped = good.replace(/\[[^\]]*\]\([^)]*\)/g, '');
    const r = analyze(stripped, goodWhy);
    const five = r.cells.filter(c => c.id === 'links')[0];
    const six = r.cells.filter(c => c.id === 'scanned')[0];
    cases.push({ label: '链接 0 枚时 ⑤ 空转成绿、⑦ 必须红', pass: five.pass === true && six.pass === false });
  }
  t('红 档案块 0 块时 ⑦ 单独说话', 'scanned', false, good, '## 别的标题\n\n没有搬出块\n');
  // 第 ⑥ 格（批次 480 / 队列 #291）：指针 ↔ 切片。修前这一族整维没人守 —— 反证见证件
  // `.workbuddy/trap480-1fd1c8df.log` 的 P1（把 `见存档 §7.10` 改成 `§7.99`，旧尺印「通过（7 格）」、退出码 0）。
  t('绿 存档指针都对得到有正文的切片', 'sink', true, good, goodWhy);
  t('红 指针指向档案里没有的节', 'sink', false, good.replace('见存档 §7.6。', '见存档 §7.99。'), goodWhy);
  t('红 切片只剩标题、底下没有原文', 'sink', false, good,
    goodWhy.replace(SLICE, '### 原第 155 行（§7.6）：附件命名与改名\n'));
  t('红 §7.6 不许认错档案里更长的 §7.61', 'sink', false, good,
    goodWhy.replace('（§7.6）：附件命名', '（§7.61）：附件命名'));
  t('红 档案读不到时第 ⑥ 格单独说话（不塌进通过）', 'sink', false, good, null);
  // 现场形状（批次 480 第 ⑥ 格上线第一发红就是它）：档案里 `### 7.10` 有三枚同名切片，第一枚是空壳。
  // ⛔ 只认第一枚 —— 那样会把有正文的那枚挡在尺外，尺反倒指错地方。
  // 批次 493（队列 #304）把另一半钉上：**任一有正文即绿**仍成立，但接不住原文那一枚必须**自带指得到路的出口句**，
  //   否则尺绿而读者撞空标题。四发分别钉：缺句红／带句且对得到绿／句子里那枚串对不到任何标题红／短而不空不许误判。
  {
    const leadBare = '\n### 7.6 附件命名另有一枚\n\n批次 170 实测（不是推的）：\n';
    const leadSaid = '\n### 7.6 附件命名另有一枚\n\n本节是引子，正文在同名另一枚。\n';
    const leadPointed = '\n### 7.6 附件命名另有一枚\n\n本节是引子，正文在同名另一枚：现读 `grep -n "原第 155 行" docs/AGENTS-why.md`。\n';
    const leadDangling = '\n### 7.6 附件命名另有一枚\n\n本节是引子，现读 `grep -n "档案里根本没有的那一枚" docs/AGENTS-why.md`。\n';
    const shortButReal = '\n### 7.6 附件命名少了一枚\n\n7. **跳过用户的任务点必须留日志** —— 静默永久跳过不可接受。\n';
    const cellOf = (r) => r.cells.filter(c => c.id === 'sink')[0].pass;
    const a = analyze(good, goodWhy + leadBare);
    const g = analyze(good, goodWhy + leadSaid);
    const c1 = analyze(good, goodWhy + leadPointed);
    const d = analyze(good, goodWhy + leadDangling);
    const e = analyze(good, goodWhy + shortButReal);
    const twoThin = goodWhy.replace(SLICE, '### 原第 155 行（§7.6）：附件命名\n\n引子：\n') + leadPointed;
    const b = analyze(good, twoThin);
    cases.push({ label: '未声明的引子（末尾把话头留在冒号上）→ 红（批次 493 新那一半）', pass: cellOf(a) === false });
    cases.push({ label: '声明了「本节是引子」却没带出口句 → 红（光说不指路）', pass: cellOf(g) === false });
    cases.push({ label: '声明了且出口句在本档案标题行对得到 → 绿（尺绿且读者到得了）', pass: cellOf(c1) === true });
    cases.push({ label: '出口句那枚串指不到任何标题 → 红（「指得到路」承重，不是有 `grep -n` 就放行）', pass: cellOf(d) === false });
    cases.push({ label: '短而不空（句号收尾的合法短条目）不许误判成引子 → 绿（反向对照，防假红）', pass: cellOf(e) === true });
    cases.push({ label: '两枚都接不住原文时仍红（指向句救不了"压根没落档"）', pass: cellOf(b) === false });
  }
  // 空转自证：把指针全删之后 ⑥ 是**空转的绿**（0 枚对不上），只有 ⑦ 还说话
  {
    const r = analyze(good.replace('附件命名与改名口径见存档 §7.6。', '附件命名口径另有一页。'), goodWhy);
    const six = r.cells.filter(c => c.id === 'sink')[0];
    const seven = r.cells.filter(c => c.id === 'scanned')[0];
    cases.push({ label: '存档指针 0 枚时 ⑥ 空转成绿、⑦ 必须红',
      pass: six.pass === true && seven.pass === false });
  }
  // 口径自证：同内容 LF 与 CRLF 量出来的「含 CR」必须相同（否则"改完刚好过、装机就红"）
  {
    const a = analyze(good, goodWhy), b = analyze(good.split('\n').join('\r\n'), goodWhy);
    cases.push({ label: '口径 LF 与 CRLF 的含 CR 相同（' + a.measure.withCr + ' vs ' + b.measure.withCr + '）',
      pass: a.measure.withCr === b.measure.withCr });
  }
  // 边界自证：正好等于上限要放行，多一枚字符要红
  {
    const pad = LIMIT - analyze(good, goodWhy).measure.withCr;
    const exact = analyze(good + '字'.repeat(pad), goodWhy);
    const over = analyze(good + '字'.repeat(pad + 1), goodWhy);
    const c1 = exact.cells.filter(c => c.id === 'budget')[0], c2 = over.cells.filter(c => c.id === 'budget')[0];
    cases.push({ label: '边界：正好 ' + LIMIT + ' 放行、多一枚字符红', pass: c1.pass === true && c2.pass === false });
  }

  // 偏移表自证（**只印不断言的读数也会错**）：每行的 `from` 必须是那枚 `## N.` **自己**所在的 1-based 行、
  // `to` 必须是下一节首行之前那一行。早先那版整体错开一节（标签 `0.` 配着文件头那 6 行），
  // 这一格在旧写法上必红 —— 它钉的就是那个错开。
  {
    const r = analyze(good, goodWhy);
    const fl = good.split('\n');
    const at = re => fl.findIndex(x => re.test(x)) + 1;
    const first = r.table[0], last = r.table[r.table.length - 1];
    cases.push({ label: '偏移表：首行从 `## 0.` 自己那行起（读到 ' + first.from + '–' + first.to +
      '，应为 ' + at(/^## 0\./) + '–' + (at(/^## 1\./) - 1) + '）',
      pass: first.from === at(/^## 0\./) && first.to === at(/^## 1\./) - 1 && /^0\./.test(first.head) });
    cases.push({ label: '偏移表：八行齐全、每行 `from` 那行真以自己那枚标题开头、末节到文件末（不计行尾空串）',
      pass: r.table.length === 8 && /^7\./.test(last.head) && last.to === fl.length - 1 &&
        r.table.every(t => t.chars > 0) &&
        r.table.every(t => fl[t.from - 1].indexOf('## ' + t.head.slice(0, 3)) >= 0) });
  }

  const n = cases.length, bad = cases.filter(c => !c.pass).length;
  cases.forEach(c => console.log((c.pass ? '  [ok]   ' : '  [FAIL] ') + c.label));
  console.log(bad ? '自测未通过：' + bad + '/' + n + ' 格红' : '自测通过（共 ' + n + ' 格）');
  process.exit(bad ? 1 : 0);
}

// ---- 主 ----
function main() {
  const argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) return selftest();
  const asJson = argv.indexOf('--json') >= 0;

  let raw, whyRaw, whyErr = '';
  try { raw = fs.readFileSync(path.join(process.cwd(), TARGET), 'utf8'); }
  catch (e) {
    console.log('[FAIL] ' + TARGET + ' 读不到（' + e.message + '）—— 读不出不是通过');
    process.exit(2);
  }
  try { whyRaw = fs.readFileSync(path.join(process.cwd(), WHY), 'utf8'); }
  catch (e) { whyRaw = null; whyErr = WHY + ' 读不到：' + e.message; }

  const r = analyze(raw, whyRaw);
  if (asJson) {
    console.log(JSON.stringify({
      tool: NAME, ok: r.ok, limit: LIMIT, limitDerivedAt: LIMIT_DERIVED_AT,
      measure: { withCr: r.measure.withCr, noCr: r.measure.noCr, lines: r.measure.lines, bytes: r.measure.bytes },
      cells: r.cells, table: r.table, whyErr: whyErr,
    }, null, 2));
    process.exit(r.ok ? 0 : 1);
  }

  r.stats.forEach(s => console.log('  · ' + s));
  r.cells.forEach(c => console.log((c.pass ? '  [ok]   ' : '  [FAIL] ') + c.label + (c.detail ? '  —— ' + c.detail : '')));
  console.log('  按节偏移表（只印不断言，验收用）：');
  r.table.forEach(t => console.log('    ' + String(t.from).padStart(4) + '–' + String(t.to).padStart(4) +
    ' 行  ' + String(t.chars).padStart(6) + ' 字  ' + t.head));
  if (!r.ok) { console.log(NAME + ' 未通过：' + r.cells.filter(c => !c.pass).length + ' 格红'); process.exit(1); }
  console.log(NAME + ' 通过（' + r.cells.length + ' 格）');
  process.exit(0);
}

main();