#!/usr/bin/env node
/**
 * 三本计数账本的「跑的是哪一份源码」指纹（批次 274，队列 #75；批次 354 加了 worker 那一本）。
 *
 * 要拦的事：`tools/check.js` 第 9 项拿 `.workbuddy/{itest,e2e}-counts.json` 去核
 * 文档里承诺的「集成 N 项」「e2e M 项」「worker N 项」。这三本账是**上一次跑测试时**留下的读数，
 * 而项目里 90% 的改动都不重跑测试 —— 于是「文档写 1016、账本写 1016」这句绿，
 * 证明的是**那一份旧源码**，改过的断言数一条都没被量到，红的是文档、文档一字没错。
 *
 * 判据用**内容指纹**，不用 mtime：`git checkout`、`npm run concat`、跑测试本身
 * 都会碰文件时间（AGENTS §1.05 腿 2 记着同一族教训 —— 只看 mtime 会一直红）。
 *
 * ⚠️ 这份清单是**唯一真源**：写入方（integration-test / browser-e2e）与核对方
 * （check.js 第 9 项）都必须 require 本模块，不许各自再写一份名单
 * （AGENTS §2 #23：同一件事的基准有两份，早晚会漂）。
 */
'use strict';

var fs = require('fs');
var path = require('path');
var crypto = require('crypto');

var ROOT = path.join(__dirname, '..');

// 参与指纹的文件：跑一次测试真正依赖的那批字节。
// runtime-log-store.js 也在名单里 —— 集成层从它的原文读日志环的格数，改了它三本账就该判旧。
// 顺序固定（对象键序在 V8 里按插入序），所以同一棵树两次算出来的指纹逐字相同。
var LOOSE_FILES = ['manifest.json', 'background.js', 'content.js', 'page.js', 'runtime-log-store.js'];
var LOOSE_DIRS = [
  { dir: 'src/page', ext: ['.js'] },
  { dir: 'libs', ext: ['.js'] },
  { dir: 'popup', ext: ['.js', '.html'] },
  { dir: 'resources', ext: ['.json', '.bin'] }
];

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function listDir(relDir, exts) {
  var out = [];
  try {
    fs.readdirSync(path.join(ROOT, relDir)).forEach(function (name) {
      for (var i = 0; i < exts.length; i++) {
        if (name.slice(-exts[i].length) === exts[i]) { out.push(relDir + '/' + name); return; }
      }
    });
  } catch (e) { /* 读不到目录交给 missing 那一格说话 */ }
  return out.sort();
}

// 把「哪些文件参与」摊平成名单（含 extra，去重后按插入序）。
function fileList(extra) {
  var seen = {};
  var names = [];
  function push(rel) {
    if (seen[rel]) return;
    seen[rel] = 1;
    names.push(rel);
  }
  LOOSE_FILES.forEach(push);
  LOOSE_DIRS.forEach(function (d) { listDir(d.dir, d.ext).forEach(push); });
  (extra || []).forEach(push);
  return names;
}

/**
 * 纯函数：给定 { 文件名: 内容摘要 } 算出这组的指纹。
 * 单独拆出来是为了让自证能在内存里造表，不碰盘（并发窗口里也能安全跑）。
 */
function digestOf(parts) {
  var keys = Object.keys(parts).sort();
  var lines = keys.map(function (k) { return k + '=' + parts[k]; });
  return sha256(Buffer.from(lines.join('\n'), 'utf8'));
}

/**
 * 读盘算指纹。
 * @param {string[]} extra 调用方自己的文件（runner 的断言数由 runner 源码决定）
 * @return {{fp:string, parts:Object, missing:string[], count:number}}
 */
function collect(extra) {
  var parts = {};
  var missing = [];
  fileList(extra).forEach(function (rel) {
    try {
      parts[rel] = sha256(fs.readFileSync(path.join(ROOT, rel)));
    } catch (e) {
      parts[rel] = 'MISSING';
      missing.push(rel);
    }
  });
  return { fp: digestOf(parts), parts: parts, missing: missing, count: Object.keys(parts).length };
}

/**
 * 两份摘要是不是「同一份内容」—— 两侧宽度可以不等。
 *
 * ⚠️ 这里必须按**短的那一侧比前缀**：账本 json 里存的是 `shortParts` 裁过的 16 位
 * （见上面那句「不至于撑到几十 KB」），而核对方现算的是整串 64 位。逐字比会让
 * 「每一份都动了」每次成立 —— 批次 280 实测：一次 `git checkout --ours` 只翻了
 * `content.js` 的换行，红名清单却点了 **42 份**文件，而那份账实际只旧了一格。
 * 一句点错名的取证比没有取证更贵：它会让人去重跑整套 20 分钟的套件。
 * - 等长 → 前缀就是整串，等价于逐字比；
 * - 一侧被裁到 <8 位 → 只当线索，进 `weak` 单独说话，不许与"没差异"塌成一格（§2 #12）。
 */
var MIN_TRUSTED_PREFIX = 8;
function sameDigest(a, b) {
  var sa = String(a), sb = String(b);
  if (!sa.length || !sb.length) return { same: sa === sb, weak: true };
  var n = Math.min(sa.length, sb.length);
  return { same: sa.slice(0, n) === sb.slice(0, n), weak: n < MIN_TRUSTED_PREFIX };
}

/** 两份 parts 表之间：哪些文件变了 / 新增 / 少了。用于把「账本比源码旧」说到文件名。 */
function diffParts(oldParts, newParts) {
  var changed = [], added = [], removed = [], weak = [];
  if (!oldParts || !newParts) return { changed: changed, added: added, removed: removed, weak: weak, unreadable: true };
  var keys = {};
  Object.keys(oldParts).forEach(function (k) { keys[k] = 1; });
  Object.keys(newParts).forEach(function (k) { keys[k] = 1; });
  Object.keys(keys).sort().forEach(function (k) {
    var a = oldParts[k], b = newParts[k];
    if (a === undefined) added.push(k);
    else if (b === undefined) removed.push(k);
    else {
      var r = sameDigest(a, b);
      if (!r.same) changed.push(k);
      if (r.weak) weak.push(k);
    }
  });
  return { changed: changed, added: added, removed: removed, weak: weak, unreadable: false };
}

/**
 * 只回「比文件内容这件事用得上的那几句摘要」，让账本 json 不至于撑到几十 KB。
 * 保留文件名当键，核对时才能点名是哪几份动了。
 */
function shortParts(parts, len) {
  var n = len || 16;
  var out = {};
  Object.keys(parts).sort().forEach(function (k) { out[k] = String(parts[k]).slice(0, n); });
  return out;
}

// ---------------------------------------------------------------------------
// 自证：纯内存造表，一个字节都不落盘。每格各对应本模块的一处判据。
// ---------------------------------------------------------------------------
function selftest() {
  var cells = [];
  function cell(name, pass, note) { cells.push({ name: name, pass: !!pass, note: note || '' }); }

  var a = { 'a.js': '11', 'b.js': '22' };
  var b = { 'a.js': '11', 'b.js': '22' };
  cell('①同一组摘要两次算出的指纹逐字相同（否则账本永远对不上）',
    digestOf(a) === digestOf(b), digestOf(a).slice(0, 8));

  var c = { 'a.js': '11', 'b.js': '22' };
  var d = { 'b.js': '22', 'a.js': '11' };
  cell('②键序不同也算同一组（对象插入序不该改成指纹）', digestOf(c) === digestOf(d));

  var e = { 'a.js': '11', 'b.js': '23' };
  cell('③任一文件字节变了指纹必须变（这是这一族唯一的承重）', digestOf(a) !== digestOf(e));

  var f1 = { 'a.js': '11' };
  var f2 = { 'a.js': '11', 'c.js': 'MISSING' };
  cell('④少一份文件也算不同指纹，不许塌进"内容一样"', digestOf(f1) !== digestOf(f2));

  var diff = diffParts({ 'a.js': '11', 'b.js': '22' }, { 'a.js': '11', 'b.js': '23' });
  cell('⑤差动能点名到文件名', diff.changed.length === 1 && diff.changed[0] === 'b.js' && !diff.unreadable,
    JSON.stringify(diff));

  var diff2 = diffParts({ 'a.js': '11' }, { 'a.js': '11', 'z.js': '9' });
  var diff3 = diffParts(null, { 'a.js': '11' });
  cell('⑥读不出表单独占一格，不许当成"没有差异"',
    diff2.added.length === 1 && diff3.unreadable === true && diff3.changed.length === 0);

  // ⑦ 账本存的是裁过的 16 位，核对方现算整串 64 位 —— 逐字比会让「每份都动了」每次成立。
  var full = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  var cut = full.slice(0, 16);
  var d16 = diffParts({ 'content.js': cut }, { 'content.js': full });
  var dreal = diffParts({ 'content.js': cut }, { 'content.js': 'bbbbbbbbbbbbbbbb' + full.slice(16) });
  var dthin = diffParts({ 'content.js': 'aaa' }, { 'content.js': full });
  cell('⑦等前缀不点名（16 位账本 vs 64 位现算）／真变了仍点名／裁太短进 weak 单独说话',
    d16.changed.length === 0 && d16.weak.length === 0 &&
    dreal.changed.length === 1 && dreal.changed[0] === 'content.js' &&
    dthin.weak.length === 1,
    JSON.stringify([d16.changed, dreal.changed, dthin.weak]));

  return cells;
}

if (require.main === module) {
  var arg = process.argv[2] || '';
  if (arg === '--selftest') {
    var cs = selftest();
    var bad = cs.filter(function (x) { return !x.pass; });
    cs.forEach(function (x) { console.log('  ' + (x.pass ? '[ok]' : '[FAIL]') + ' ' + x.name + (x.note ? ' ' + x.note : '')); });
    console.log('指纹模块自证：' + (cs.length - bad.length) + ' / ' + cs.length + ' 格通过');
    if (bad.length) process.exitCode = 1;
  } else {
    var r = collect(['tools/integration-test.js', 'tools/browser-e2e.js']);
    console.log('指纹 ' + r.fp);
    console.log('参与 ' + r.count + ' 份文件' + (r.missing.length ? '，缺件：' + r.missing.join(', ') : '，无缺件'));
  }
}

module.exports = {
  ROOT: ROOT,
  LOOSE_FILES: LOOSE_FILES,
  LOOSE_DIRS: LOOSE_DIRS,
  fileList: fileList,
  digestOf: digestOf,
  collect: collect,
  diffParts: diffParts,
  shortParts: shortParts,
  selftest: selftest
};
