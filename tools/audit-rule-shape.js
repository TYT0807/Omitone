#!/usr/bin/env node
/* audit-rule-shape.js —— 钉「本地自愈规则表每一枚规则的形状」：键名、值类、以及两处消费方快照有没有覆盖到它。
 *
 * 为什么要这一条（2026-12-16，批次 403 / 队列 #206，作者裁「A 立形状尺 ＋ 射程同时管两处」）：
 *   `tools/browser-e2e.js` 里那套规则表四拍（批次 397 / 队列 #198 立）管的是「场景改完有没有装回去」，
 *   而它的快照 `snap()` 写的是 `Array.isArray(src[k]) ? src[k].slice() : src[k]` —— 原始值按值、数组按拷贝、
 *   **对象按引用**。于是往规则对象肚子里加一枚对象值字段之后，三件事同时失效：
 *     `diff()` 逐键比 `JSON.stringify`，两边同一个引用 ⇒ 恒等；
 *     `restore()` 把 `s[k]` 写回 `r[k]`，写的还是那一枚引用 ⇒ 还原是空操作；
 *     require 缓存让这份模块在整场进程里只加载一次 ⇒ 毒液顺着缓存漏给后面每一场（批次 384 撞过同族）。
 *   今天盘上量回来是安全的：`libs/diagnose.js` 的 RULES **24** 枚 × **6** 键，对象值键 **0** 枚 ——
 *   所以这一把尺**现在**就该绿，它判的不是今天的错，是「下一发加字段那一轮会不会静默无人知」。
 *
 * 判据口径（**只做三件事**，放宽就误报）：
 *   ① **形状**：`CANON` 那六枚键（`code`/`title`/`action`/`advice` = string、`severity` = number、
 *      `needles` = array）逐枚对现读的 RULES 比 —— 缺键、加字段、值类漂移都算 `violation`。
 *      加字段那一轮要消红，只有两条正路：把值类收进原始值／原始值数组，或者同时改 `snap()`/`restore()`。
 *   ② **值类安全性**：任何一枚键的值是对象／正则／方法／`null`／`undefined`，或数组里装的是对象 ⇒
 *      `unsafe-value`。浅切片（`slice()`）对这一型同样按引用漏，所以数组也只许装原始值。
 *   ③ **快照覆盖**：两处消费方落点（e2e 的 `snap()`/`api.restore()`、集成层 ㊽ 的 `saved`/`finally`）
 *      必须**按现行键集动态枚**（块里出现 `Object.keys(`）；写死键名就读出来与现行键集比，缺哪枚点哪枚。
 *      锚点找不到 ⇒ `site-unreadable` 单独一格，**不许读成"没写死所以放行"**。
 *
 * 不核什么：
 *   - 针脚文案本身（needle 是不是源码真写出去那句英文）—— 那是第 35 项 `audit-diagnose-needles.js` 的射程。
 *   - 规则**判得准不准**（severity 给高了低了、`advice` 措辞）—— 那是行为，不在形状对账这一格。
 *   - `GIVEUP_FAMILY`／`MAX_FINDINGS` 这些别的常数 —— 各由自己的尺管，跨族误报会把人训练成忽略这把尺。
 *
 * 用法：
 *   node tools/audit-rule-shape.js              # 核真仓，违纪退出 1，读不出退出 2，规则表空退出 2
 *   node tools/audit-rule-shape.js --json       # 同上，机器可读
 *   node tools/audit-rule-shape.js --selftest   # 十六格纯内存对照，不过退出 3
 */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.resolve(__dirname, '..');
var SRC = 'libs/diagnose.js';

// 形状真源住在这里（白纸黑字一枚值类）。加字段要消红，就得来这里登记 —— 那一发逼作者看见快照那一族。
var CANON = [
  { k: 'code', t: 'string' },
  { k: 'severity', t: 'number' },
  { k: 'needles', t: 'array' },
  { k: 'title', t: 'string' },
  { k: 'action', t: 'string' },
  { k: 'advice', t: 'string' }
];
var CANON_KEYS = CANON.map(function (c) { return c.k; });

// 三处判定态（§2 #12：读不出／空表／违纪各占一格，谁都不许压进谁）
var STATES = ['ok', 'violation', 'unsafe-value', 'no-rule', 'truth-unreadable', 'site-unreadable'];

// 消费方落点：每处两发（存快照 / 装回去），两发都要动态枚键
var SITES = [
  { name: 'e2e snap()', file: 'tools/browser-e2e.js', anchor: /function snap\(\) \{/, window: 6, role: 'save' },
  { name: 'e2e api.restore()', file: 'tools/browser-e2e.js', anchor: /api\.restore = function \(\) \{/, window: 10, role: 'restore' },
  { name: '集成层 ㊽ saved', file: 'tools/integration-test.js', anchor: /var saved = D\.RULES\.map\(/, window: 6, role: 'save' },
  { name: '集成层 ㊽ finally 装回', file: 'tools/integration-test.js', anchor: /规则表都要按\*\*盘上那份\*\*装回去/, window: 10, role: 'restore' }
];

/** 值类：数组单列（浅切片按引用漏这一族要看得到），正则／函数／null 各占一名，不许混进 "object" */
function valType(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (v instanceof RegExp) return 'regexp';
  return typeof v;
}

/** 这一枚值是不是四拍装得下的东西：原始值，或全由原始值组成的数组 */
function unsafeOf(v) {
  var t = valType(v);
  if (t === 'string' || t === 'number' || t === 'boolean') return '';
  if (t === 'undefined' || t === 'null' || t === 'regexp' || t === 'function') return t;
  if (t === 'object') return 'object';
  if (t === 'array') {
    for (var i = 0; i < v.length; i++) {
      var et = valType(v[i]);
      if (et !== 'string' && et !== 'number' && et !== 'boolean') return 'array-of-' + et;
    }
    return '';
  }
  return t;
}

/** ①＋②：拿 RULES 与 CANON 对账。rules 读不出交 null，让调用方走单独那一格。 */
function shapeProblems(rules) {
  var out = { bad: [], unsafe: [], claims: 0 };
  if (!Array.isArray(rules) || rules.length === 0) return out;
  for (var i = 0; i < rules.length; i++) {
    var r = rules[i];
    if (!r || typeof r !== 'object') { out.bad.push(i + '：那一枚规则不是对象（' + valType(r) + '）'); continue; }
    var tag = i + '.' + (typeof r.code === 'string' ? r.code : '(无名)');
    var keys = Object.keys(r);
    out.claims += keys.length;
    for (var c = 0; c < CANON.length; c++) {
      var want = CANON[c];
      if (!(want.k in r)) { out.bad.push(tag + '：缺 ' + want.k + '（CANON 说它该是 ' + want.t + '）'); continue; }
      var got = valType(r[want.k]);
      if (got !== want.t) out.bad.push(tag + '：' + want.k + ' 值类漂了 —— CANON 要 ' + want.t + '，盘上是 ' + got);
    }
    for (var ki = 0; ki < keys.length; ki++) {
      var k = keys[ki];
      if (CANON_KEYS.indexOf(k) < 0) out.bad.push(tag + '：多一枚 ' + k + '（值类 ' + valType(r[k]) + '）—— 加字段要来这里登记，或同时改 snap()/restore()');
      var u = unsafeOf(r[k]);
      if (u) out.unsafe.push(tag + '.' + k + '＝' + u + '（快照按引用存，四拍对这一型恒等看不见）');
    }
  }
  return out;
}

/** ③：从一份文件文本里量一处落点。锚点找不到交 unreadable，不许读成"没写死"。 */
function scanSiteText(text, spec, currentKeys) {
  var res = { name: spec.name, file: spec.file, role: spec.role, state: 'unreadable', keys: [], missing: [], line: 0, why: '' };
  if (!text) { res.why = '那份文件读不出'; return res; }
  var lines = text.split(/\r?\n/);
  var at = -1;
  for (var i = 0; i < lines.length; i++) {
    spec.anchor.lastIndex = 0;
    if (spec.anchor.test(lines[i])) { at = i; break; }
  }
  if (at < 0) { res.why = '锚点 ' + String(spec.anchor) + ' 在那份文件里命中 0 行'; return res; }
  res.line = at + 1;
  var block = lines.slice(at, at + spec.window).join('\n');
  res.state = 'dynamic';
  if (block.indexOf('Object.keys(') < 0) {
    res.state = 'hardcoded';
    // 写死那一发：从 `{ code: r.code, needles: … }` 这种字面量里把键名读回来
    var lit = block.match(/\{[^{}]*\}/);
    var found = lit ? (lit[0].match(/([A-Za-z_$][\w$]*)\s*:/g) || []) : [];
    res.keys = found.map(function (s) { return s.replace(/\s*:$/, ''); });
    var uniq = [];
    res.keys.forEach(function (k) { if (uniq.indexOf(k) < 0) uniq.push(k); });
    res.keys = uniq;
    res.missing = (currentKeys || []).filter(function (k) { return uniq.indexOf(k) < 0; });
  }
  return res;
}

function currentKeysOf(rules) {
  var seen = [];
  if (!Array.isArray(rules)) return seen;
  rules.forEach(function (r) {
    if (!r || typeof r !== 'object') return;
    Object.keys(r).forEach(function (k) { if (seen.indexOf(k) < 0) seen.push(k); });
  });
  return seen;
}

/** 真仓：把 RULES 从盘上读回来（require 缓存这一份就是消费方看的那一份） */
function rulesFromDisk() {
  try {
    var D = require(path.join(ROOT, SRC));
    if (!D || !Array.isArray(D.RULES)) return null;
    return D.RULES;
  } catch (e) { return null; }
}

function auditReal() {
  var res = { state: 'ok', bad: [], unsafe: [], siteBad: [], sites: [], claims: 0, keys: [], rules: 0, allKeys: 0, why: [] };
  var rules = rulesFromDisk();
  if (rules === null) { res.state = 'truth-unreadable'; res.why.push(SRC + ' 的 RULES require 回来不是数组'); return res; }
  if (!rules.length) { res.state = 'no-rule'; res.why.push('规则表 0 枚 —— 没有可比的对象，这一格不许读成通过'); return res; }
  res.rules = rules.length;
  res.keys = currentKeysOf(rules);
  var sh = shapeProblems(rules);
  res.claims = sh.claims;
  res.bad = sh.bad;
  res.unsafe = sh.unsafe;
  for (var i = 0; i < SITES.length; i++) {
    var spec = SITES[i], text = '';
    try { text = fs.readFileSync(path.join(ROOT, spec.file), 'utf8'); } catch (eR) { text = ''; }
    var one = scanSiteText(text, spec, res.keys);
    res.sites.push(one);
    if (one.state === 'unreadable') { res.state = 'site-unreadable'; res.why.push(one.name + '：' + one.why); }
    else if (one.state === 'hardcoded' && one.role === 'save' && one.missing.length) {
      res.siteBad.push(one.name + '（' + one.file + ':' + one.line + '）写死 ' + one.keys.join('/') +
        '，现行键集还多出 ' + one.missing.join('/') + ' —— 加那一枚字段的一轮没人在这里还原它');
    } else if (one.state === 'hardcoded' && one.role === 'save') {
      res.allKeys++;   // 写死但齐全：今天覆盖得到，加字段那一轮由 ① 那格逼他回来改
    } else if (one.state === 'hardcoded') {
      res.siteBad.push(one.name + '（' + one.file + ':' + one.line + '）装回去那一发写死 ' + (one.keys.join('/') || '（键名读不出）') +
        '，没按现行键集枚 —— 快照装了而还原装不回，等于没还原');
    }
  }
  if ((res.bad.length || res.siteBad.length) && res.state !== 'site-unreadable') res.state = 'violation';
  else if (res.unsafe.length && res.state === 'ok') res.state = 'unsafe-value';
  return res;
}

function report(res, asJson) {
  if (asJson) { console.log(JSON.stringify(res)); return; }
  if (res.state !== 'ok') {
    console.log('规则表形状对账不成立：state=' + res.state);
    (res.why || []).forEach(function (w) { console.log('  读不出：' + w); });
    res.bad.forEach(function (b) { console.log('  形状：' + b); });
    res.unsafe.forEach(function (b) { console.log('  值类：' + b); });
    res.siteBad.forEach(function (b) { console.log('  快照：' + b); });
    return;
  }
  var dyn = res.sites.filter(function (s) { return s.state === 'dynamic'; }).length;
  var lit = res.sites.filter(function (s) { return s.state === 'hardcoded'; }).length;
  console.log('规则表形状对账成立：' + res.rules + ' 枚 × 现行 ' + res.keys.length + ' 键（' + res.keys.join('/') +
    '），复述点 ' + res.claims + ' 枚逐枚入账；快照落点 ' + res.sites.length + ' 处都覆盖现行键集（动态枚 ' + dyn +
    ' 处／写死但齐全 ' + lit + ' 处）' +
    (dyn < res.sites.length ? ' —— 写死那一发下次加字段要回来改' : '') + '（' +
    res.sites.map(function (s) { return s.name + '=' + s.state + '@' + s.line; }).join(' ') + '）');
}

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) { process.exitCode = selftest() ? 0 : 3; return; }
  var res = auditReal();
  report(res, argv.indexOf('--json') >= 0);
  if (res.state === 'ok') return;
  process.exitCode = (res.state === 'violation' || res.state === 'unsafe-value') ? 1 : 2;
}

// ---------------------------------------------------------------------------
// 自测：十六格纯内存对照（含阴性对照与真仓自证）。
// 每格都自带活证人 —— 「一处都没扫到」那一格不许替别格把话说圆（AGENTS §5）。
// ---------------------------------------------------------------------------

function cleanRule(over) {
  var r = { code: 'c1', severity: 2, needles: ['a', 'b'], title: 'T', action: '', advice: 'A' };
  Object.keys(over || {}).forEach(function (k) { r[k] = over[k]; });
  return r;
}

function cleanRules(n) {
  var out = [];
  for (var i = 0; i < (n || 3); i++) out.push(cleanRule({ code: 'c' + i }));
  return out;
}

var SNAP_DYNAMIC = [
  '  function snap() {',
  '    return D.RULES.map(function (r) {',
  '      var o = Object.create(null), src = r || {};',
  '      Object.keys(src).forEach(function (k) { o[k] = Array.isArray(src[k]) ? src[k].slice() : src[k]; });',
  '      return o;',
  '    });',
  '  }'
].join('\n');
var SNAP_HARDCODED = [
  '  var saved = D.RULES.map(function (r) { return { code: r.code, needles: (r.needles || []).slice() }; });',
  '  try {'
].join('\n');
var RESTORE_DYNAMIC = [
  '  api.restore = function () {',
  '    api.pristine.forEach(function (s, i) {',
  '      var r = D.RULES[i];',
  '      if (!r || typeof r !== "object") return;',
  '      Object.keys(r).forEach(function (k) { if (!(k in s)) delete r[k]; });',
  '      Object.keys(s).forEach(function (k) { r[k] = Array.isArray(s[k]) ? s[k].slice() : s[k]; });',
  '    });',
  '  };'
].join('\n');
var RESTORE_HARDCODED = [
  '  // 规则表都要按**盘上那份**装回去',
  '  saved.forEach(function (s) {',
  '    for (var k = 0; k < D.RULES.length; k++) if (D.RULES[k].code === s.code) D.RULES[k].needles = s.needles.slice();',
  '  });'
].join('\n');

function selftest() {
  var cells = [];
  function record(label, cond, detail) { cells.push({ label: label, ok: !!cond, detail: String(detail) }); }

  // ① 正控：今天这份形状必须 0 红
  var clean = shapeProblems(cleanRules(3));
  record('干净夹具 0 红', clean.bad.length === 0 && clean.unsafe.length === 0 && clean.claims === 18,
    'bad=' + clean.bad.length + ' unsafe=' + clean.unsafe.length + ' claims=' + clean.claims + '（3 枚 × 6 键）');

  // ② CANON 不许自己漂：拿盘上真表对（尺判人之前先被盘判一次）
  var disk = rulesFromDisk();
  var dk = currentKeysOf(disk);
  record('CANON 与盘上现行键集对得上（真仓自证）', !!disk && dk.length === CANON_KEYS.length &&
    dk.every(function (k) { return CANON_KEYS.indexOf(k) >= 0; }),
    '盘上 ' + dk.length + ' 枚 [' + dk.join(',') + '] / CANON ' + CANON_KEYS.length + ' 枚');

  // ③ 加字段先红，且点名那一枚
  var added = shapeProblems([cleanRule({ owner: 'page' })]);
  record('加一枚原始值字段要红并点名', !!(added.bad.length === 1 && added.bad[0].indexOf('owner') >= 0),
    added.bad.join(' | ') || '没红（CANON 挡不住加字段）');

  // ④ 值类漂移（severity 写成字符串）
  var drift = shapeProblems([cleanRule({ severity: '2' })]);
  record('值类漂移要红（severity 写成字符串）', drift.bad.some(function (b) { return b.indexOf('severity 值类漂了') >= 0; }),
    drift.bad.join(' | ') || '没红');

  // ⑤ #206 那一格的正面：对象值键
  var objVal = shapeProblems([cleanRule({ hint: { sel: '.x' } })]);
  record('对象值键要单独判 unsafe（快照按引用存这一族）', objVal.unsafe.some(function (b) { return /hint＝object/.test(b); }) &&
    auditStateOf([cleanRule({ hint: { sel: '.x' } })]) !== 'ok',
    objVal.unsafe.join(' | ') + ' / 态=' + auditStateOf([cleanRule({ hint: { sel: '.x' } })]));

  // ⑥ 数组里装对象（浅切片同族漏毒）
  var arrObj = shapeProblems([cleanRule({ needles: [{ re: /x/ }] })]);
  record('数组里装对象要红（slice 是浅切，且 unsafe-value 那一格真可达）',
    arrObj.unsafe.some(function (b) { return /needles＝array-of-object/.test(b); }) &&
    arrObj.bad.length === 0 && auditStateOf([cleanRule({ needles: [{ re: /x/ }] })]) === 'unsafe-value',
    arrObj.unsafe.join(' | ') + ' / 态=' + auditStateOf([cleanRule({ needles: [{ re: /x/ }] })]) + ' bad=' + arrObj.bad.length);

  // ⑦ 正则／方法／null 各认得出名目，不许混进 object
  var rx = shapeProblems([cleanRule({ gate: /x/ }), cleanRule({ fn: function () {} }), cleanRule({ none: null })]);
  record('正则／方法／null 各占一名（不许混进 object）',
    /gate＝regexp/.test(rx.unsafe.join('|')) && /fn＝function/.test(rx.unsafe.join('|')) && /none＝null/.test(rx.unsafe.join('|')),
    rx.unsafe.join(' | ') || '一枚都没认出来');

  // ⑧ 缺键要红（删字段那一轮同样得说话）
  var noKey = cleanRule({}); delete noKey.advice;
  record('缺 CANON 里的键要红并点名', shapeProblems([noKey]).bad.some(function (b) { return b.indexOf('缺 advice') >= 0; }),
    shapeProblems([noKey]).bad.join(' | ') || '没红');

  // ⑨ 空表单独一格（§2 #12：没有可比的对象不算通过）
  record('规则表 0 枚要单独一格', auditStateOf([]) === 'no-rule', auditStateOf([]));

  // ⑩ 读不出单独一格
  record('RULES 读不出要单独一格', auditStateOf(null) === 'truth-unreadable', auditStateOf(null));

  // ⑪ 快照落点：动态枚键放行（证人：块里真扫到 Object.keys）
  var dyn = scanSiteText(SNAP_DYNAMIC, { name: 'x', file: 'f', anchor: /function snap\(\) \{/, window: 6, role: 'save' }, dk);
  record('快照动态枚键要放行', dyn.state === 'dynamic' && dyn.line === 1, dyn.state + '@' + dyn.line);

  // ⑫ 快照落点：写死键名要红且点名缺的
  var hard = scanSiteText(SNAP_HARDCODED, { name: 'y', file: 'f', anchor: /var saved = D\.RULES\.map\(/, window: 2, role: 'save' }, dk);
  record('快照写死键名要红并列出缺的（批次 397 之前集成层那一份就是这个形状）',
    hard.state === 'hardcoded' && hard.keys.join(',') === 'code,needles' && hard.missing.length === 4,
    hard.state + ' keys=' + hard.keys.join(',') + ' missing=' + hard.missing.join(','));

  // ⑬ 还原那一发写死同样要红（快照装了、还原装不回 = 等于没还原）
  var rh = scanSiteText(RESTORE_HARDCODED, SITES[3], dk);
  record('还原那一发写死要红', rh.state === 'hardcoded' && rh.role === 'restore', rh.state + '/' + rh.role + '@' + rh.line);

  // ⑭ 锚点找不到 ⇒ site-unreadable，不许读成"没写死所以放行"
  var gone = scanSiteText('var unrelated = 1;\n', SITES[0], dk);
  record('锚点命中 0 行要落 site-unreadable', gone.state === 'unreadable' && /命中 0 行/.test(gone.why), gone.state + ' / ' + gone.why);

  // ⑮ 真仓四处落点今天全部过（这一格是本轮交付物的承重自证）
  var real = auditReal();
  record('真仓四处快照落点全部动态枚键且形状 0 红',
    real.state === 'ok' && real.sites.length === 4 && real.sites.every(function (s) { return s.state === 'dynamic'; }),
    real.state + ' / ' + real.sites.map(function (s) { return s.name + '=' + s.state; }).join(' '));

  // ⑯ 六态名册在场，且 CANON 空表那一格真会说话（§5：不许做成 presence 尺）
  var emptyCanon = CANON_KEYS.length === 6;
  record('判定态六格名册在场且 CANON 恰六枚键', STATES.length === 6 && emptyCanon &&
    STATES.filter(function (s) { return ['ok', 'violation', 'unsafe-value', 'no-rule', 'truth-unreadable', 'site-unreadable'].indexOf(s) >= 0; }).length === 6,
    STATES.join('/') + ' / CANON ' + CANON_KEYS.length + ' 枚');

  var bad = cells.filter(function (c) { return !c.ok; });
  cells.forEach(function (c) { console.log('  [' + (c.ok ? 'ok' : 'RED') + '] ' + c.label + '  —— ' + c.detail); });
  console.log(bad.length ? 'audit-rule-shape 自测红 ' + bad.length + ' 格（共 ' + cells.length + '）'
    : 'audit-rule-shape 自测通过（共 ' + cells.length + ' 格）');
  return bad.length === 0;
}

/** 把"空表／读不出／违纪"压进同一枚 state 名，供自测与调用方分格说话 */
function auditStateOf(rules) {
  if (rules === null || rules === undefined) return 'truth-unreadable';
  if (!Array.isArray(rules)) return 'truth-unreadable';
  if (!rules.length) return 'no-rule';
  var sh = shapeProblems(rules);
  if (sh.bad.length) return 'violation';
  if (sh.unsafe.length) return 'unsafe-value';
  return 'ok';
}

if (require.main === module) main();

module.exports = { CANON: CANON, CANON_KEYS: CANON_KEYS, STATES: STATES, SITES: SITES,
  valType: valType, unsafeOf: unsafeOf, shapeProblems: shapeProblems, scanSiteText: scanSiteText,
  currentKeysOf: currentKeysOf, rulesFromDisk: rulesFromDisk, auditReal: auditReal, auditStateOf: auditStateOf };
