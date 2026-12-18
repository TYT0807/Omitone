#!/usr/bin/env node
'use strict';
// 批次 435 / 队列 #248 —— `.workbuddy/` 根目录一次件的清理档口（默认干跑，`--apply` 才真删）。
//
// 为什么这里是一把**档口**而不是一把「体量超限就报红」的尺：假红面在 435 轮先量过一轮，
// 读数落 `.workbuddy/t435-census-1fd1c8df.log`，裁决记 CHANGELOG 批次 435 —— 四条都在下面这几行里，
// 因为「为什么没立尺」比「怎么清」更容易被下一轮重新想一遍又想错：
//   · 年龄当判据没有射程：根目录里 >60 天只剩 2 份、>90 天 0 份 —— 一把常态不红的尺就是空心尺；
//   · 体量当判据只有两种红法：阈值高到永不响（等于没尺），或低到一响就要人当场删 5,000+ 份；
//   · 名册删的假红面最硬的一维：**58.4%** 的根目录件认不出归属，其中最大几枚是现场取证的库副本；
//   · 按年龄清会造悬空引用：14 天以上**仍被跟踪台账点名**的有 303 份。
// 所以谓词只有三件，缺一不删：名册认得出 ∧ 没被跟踪文档点名 ∧ 不在最近活跃窗内。
// ⚠️ 年龄在这里只当**地板**（能阻止删除），永远不当天花板（不能凭"够旧了"判该删）——
//    上面第一条说的正是"够旧了"这件事在本仓库根本推不出"该删"。

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var WB_ROOT = path.join(__dirname, '..', '.workbuddy');
var STAMP_REL = path.join('partners', 'board.md');   // 交接面（未跟踪，git 那份名单里没有它）

// 具名豁免：三本计数账与并发条子是**活着**的件，与"一次件"无关（AGENTS §1.05 腿 1）。
var KEEP_NAMED = ['itest-counts.json', 'bg-counts.json', 'e2e-counts.json'];
var KEEP_SUFFIX = ['.stamp'];
// 备份类绝对不自动删：误删的代价是「某一轮的恢复点没了」，而它在根目录只占 14.9 MB / 75 份（435 轮实测）——
// 拿 14.9 MB 换"永不制造不可恢复"，这一笔不亏。
var RE_BACKUP = /\.bak\b|\.bak[-._]|bak\d|backup/i;

// 名册两条：会话号后缀（AGENTS §7.11 的约定）与批次前缀（`t435-` / `213-` 这类）。
var RE_SESSION = /(?:^|[-._])[0-9a-f]{8}(?:$|[-._])/;
var RE_BATCH = /^(?:t\d{2,3}|\d{2,4})[-._]/;

// 引用面只从这些后缀的文本里取 —— 台账与尺都在里面；二进制（库副本／截图）不参与点名。
var TEXT_EXT = ['.md', '.js', '.json', '.html', '.txt', '.ps1', '.css', '.yml'];
var TOKEN = /[A-Za-z0-9_.\-]{4,}/g;

var DEFAULT_ACTIVE_MINUTES = 240;

function parseArgs(argv) {
  var idx = argv.indexOf('--active-minutes');
  var am = DEFAULT_ACTIVE_MINUTES;
  if (idx !== -1 && argv[idx + 1]) {
    var v = Number(argv[idx + 1]);
    if (!isFinite(v) || v < 0) v = DEFAULT_ACTIVE_MINUTES;   // 读不回就用默认，绝不猜成 0
    am = Math.round(v);
  }
  return {
    apply: argv.indexOf('--apply') !== -1,
    selftest: argv.indexOf('--selftest') !== -1,
    top: argv.indexOf('--top') !== -1,
    list: argv.indexOf('--list') !== -1,
    activeMinutes: am,
    protect: argv.filter(function (s) { return s.indexOf('--protect=') === 0; })
      .map(function (s) { return s.slice('--protect='.length); }).filter(Boolean)
  };
}

function mb(bytes) { return (bytes / 1024 / 1024).toFixed(1); }

// ---------------------------------------------------------------- 快照 / 引用面

// 射程由结构守：**只有根目录直属的普通文件**进快照，目录与下一层（memory/ partners/ 三台命名
// profile）在入口就被挡掉，不靠一份"排除名单"—— 名单会漏，结构不会。
function keepEntry(ent) {
  try { return ent.isFile(); } catch (e) { return false; }   // 判断本身抛了 → 不进快照，宁可不删
}

function snapshot(dir) {
  var ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return { err: e.code || e.message, files: [], dirs: 0 };
  }
  var files = [];
  var dirs = 0;
  ents.forEach(function (ent) {
    if (!keepEntry(ent)) { if (ent.isDirectory()) dirs++; return; }
    var full = path.join(dir, ent.name);
    var st = null;
    try { st = fs.statSync(full); } catch (e) { files.push({ name: ent.name, unreadable: true }); return; }
    files.push({ name: ent.name, bytes: st.size, mtimeMs: st.mtimeMs });
  });
  return { err: null, files: files, dirs: dirs };
}

// 引用面：跟踪文档（git ls-files）+ 交接面那一份，逐份抽 token 与根目录件名对撞。
// git 读不出 ⇒ 整轮不许动手：这一族最坏的形状是「把读不出当成没有引用」然后批量删掉被点名的取证件。
function collectRefs(rootNames) {
  var res = { status: 'ok', files: 0, readFail: [], names: {} };
  var list = [];
  var out = '';
  try {
    out = String(cp.execFileSync('git', ['ls-files'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  } catch (e) {
    res.status = 'git-unreadable';
    res.error = e.code || e.message;
    return res;
  }
  list = out.split(/\r?\n/).filter(Boolean).filter(function (rel) {
    return TEXT_EXT.indexOf(path.extname(rel).toLowerCase()) !== -1;
  });
  // 交接面：板上点过名的一次件删掉就是让下一轮接手的人指到空处
  [path.join(WB_ROOT, STAMP_REL)].forEach(function (p) {
    if (fs.existsSync(p)) list.push(p);
  });
  res.files = list.length;
  var set = rootNames;
  list.forEach(function (rel) {
    var abs = path.isAbsolute(rel) ? rel : path.join(__dirname, '..', rel);
    var text = null;
    try {
      // 超大文本也读 —— 这一维是"少认引用就多删件"的方向，封顶只会把闸关小，不许有。
      text = fs.readFileSync(abs, 'utf8');
    } catch (e) {
      res.readFail.push(rel);
      return;
    }
    var ms = text.match(TOKEN);
    if (!ms) return;
    for (var i = 0; i < ms.length; i++) {
      if (set[ms[i]]) res.names[ms[i]] = true;
    }
  });
  res.hits = Object.keys(res.names).length;
  return res;
}

// ---------------------------------------------------------------- 分类（纯函数，--selftest 直接喂假快照）

function classify(files, refs, opts) {
  var now = opts.now;
  var b = {
    named: [], stamp: [], protected: [], backups: [], cited: [], unattributed: [],
    recent: [], unreadable: [], deletable: []
  };
  var bytes = { deletable: 0, cited: 0, unattributed: 0, recent: 0 };
  files.forEach(function (f) {
    if (f.unreadable) { b.unreadable.push(f.name); return; }        // 数不清的那一格单独站着
    if (KEEP_NAMED.indexOf(f.name) !== -1) { b.named.push(f.name); return; }
    if (KEEP_SUFFIX.some(function (x) { return f.name.slice(-x.length) === x; })) { b.stamp.push(f.name); return; }
    if (opts.protect.indexOf(f.name) !== -1) { b.protected.push(f.name); return; }
    if (RE_BACKUP.test(f.name)) { b.backups.push(f.name); return; }
    // 引用闸排在名册之前：被跟踪台账点过名的件必须自己占一格，
    // 不许因为"名册认不出"就滑进 unattributed —— 那一格的语义是"没归属所以不删"，不是"被引用所以留着"。
    if (refs[f.name]) { b.cited.push(f.name); bytes.cited += f.bytes; return; }
    var roster = RE_SESSION.test(f.name) || RE_BATCH.test(f.name);
    if (!roster) { b.unattributed.push(f.name); bytes.unattributed += f.bytes; return; }
    // 地板：最近还在动的件一律不碰（年龄只能阻止删除，永远不能造成删除）
    if (now - f.mtimeMs < opts.activeMinutes * 60 * 1000) { b.recent.push(f.name); bytes.recent += f.bytes; return; }
    b.deletable.push(f);
    bytes.deletable += f.bytes;
  });
  return { buckets: b, bytes: bytes };
}

// 引用面读不出 ⇒ 整轮不许动手。「不知道有没有被点名」绝不能读成「没被点名」——
// 这一枚做成纯函数是为了 --selftest 能按**行为**问它，而不是去 grep main 的代码形状。
function blocked(refsStatus) { return refsStatus !== 'ok'; }

// 删完之后必须**复量**：unlink 没抛但名字还在，就是"报成功、结果不对"那一族。
function applyPlan(deletable, removeOne) {
  var out = { removed: 0, stillThere: 0, inUse: 0, errored: 0, errors: [] };
  deletable.slice().forEach(function (f) {
    var r = removeOne(f.name);
    if (r === 'removed') out.removed++;
    else if (r === 'still-there') out.stillThere++;
    else if (r === 'in-use') out.inUse++;
    else { out.errored++; if (out.errors.length < 6) out.errors.push(f.name + ' → ' + r); }
  });
  return out;
}

// ---------------------------------------------------------------- 主流程

function main() {
  var opts = parseArgs(process.argv.slice(2));
  if (opts.selftest) return selfTest();

  var snap = snapshot(WB_ROOT);
  if (snap.err) {
    console.log('一次件档口：`.workbuddy/` 根目录读不出（' + snap.err + '）—— 这一格不当"盘是干净的"，一枚都不动');
    console.log('WB-MACHINE verdict=unreadable-root files=0 bytes=0 apply=' + opts.apply + ' removed=0 confirmed=0 blocked=1');
    process.exit(2);
    return;
  }

  var nameSet = {};
  snap.files.forEach(function (f) { nameSet[f.name] = true; });
  var refs = collectRefs(nameSet);
  if (blocked(refs.status)) {
    console.log('一次件档口：引用面读不出（git ls-files 那一发失败：' + refs.error + '）—— ' +
      '「不知道有没有被点名」不许读成「没被点名」，这一轮一枚都不动');
    console.log('WB-MACHINE verdict=refs-unreadable files=' + snap.files.length +
      ' bytes=0 apply=' + opts.apply + ' removed=0 confirmed=0 blocked=1');
    process.exit(2);
    return;
  }

  var live = '';
  try {
    var stamp = fs.readFileSync(path.join(WB_ROOT, 'main-active.stamp'), 'utf8');
    var mm = stamp.match(/session=([0-9a-f]{8})/);
    live = mm ? mm[1] : '';
  } catch (e) { live = ''; }

  var now = Date.now();
  var cls = classify(snap.files, refs.names, {
    now: now, activeMinutes: opts.activeMinutes, protect: opts.protect
  });
  var B = cls.buckets;
  var totalBytes = snap.files.reduce(function (a, f) { return a + (f.bytes || 0); }, 0);

  console.log('快照：`.workbuddy/` 根目录文件 ' + snap.files.length + ' 份 / ' + mb(totalBytes) +
    ' MB（同层目录 ' + snap.dirs + ' 个 —— 目录与下一层永不进快照）');
  console.log('引用面：跟踪文本 ' + refs.files + ' 份 + 交接面，命中件名 ' + refs.hits + ' 枚，读不出 ' + refs.readFail.length + ' 份');
  if (live) console.log('并发条子：session=' + live + ' —— 只报是谁在写，**不参与判定**：' +
    '名字属于哪一家证不了"还在用"，那件事由活跃窗那枚量（拿名册当护栏会把堆永久留在原地）');
  console.log('分格：具名豁免 ' + B.named.length + ' ／ 条子类 ' + B.stamp.length + ' ／ 显式保留 ' +
    B.protected.length + ' ／ 备份类 ' + B.backups.length + ' ／ 被点名 ' + B.cited.length +
    '（' + mb(cls.bytes.cited) + ' MB）／ 认不出归属 ' + B.unattributed.length + '（' +
    mb(cls.bytes.unattributed) + ' MB）／ 活跃窗内 ' + B.recent.length + '（' + mb(cls.bytes.recent) +
    ' MB，窗 ' + opts.activeMinutes + ' 分）／ 读不出 ' + B.unreadable.length);
  console.log('候选：名册认得出、没被点名、不在活跃窗 —— ' + B.deletable.length + ' 份 / ' +
    mb(cls.bytes.deletable) + ' MB');
  if (B.deletable.length && opts.list) {
    B.deletable.slice().sort().forEach(function (f) { console.log('  候选 ' + f.name); });
  }
  if (B.deletable.length && opts.top) {
    B.deletable.slice().sort(function (a, c) { return c.bytes - a.bytes; }).slice(0, 10)
      .forEach(function (f) { console.log('  ' + pad(f.name, 46) + ' ' + mb(f.bytes) + ' MB'); });
  }
  if (B.unattributed.length) {
    var big = B.unattributed.slice();
    console.log('⚠️ 认不出归属那一格**只报不删**（前 6 枚）：' + big.slice(0, 6).join(', '));
  }
  if (B.unreadable.length) {
    console.log('⚠️ 读不出的件单独站着，既不并进"可删"也不并进"没有"：' + B.unreadable.slice(0, 6).join(', '));
  }
  if (!snap.files.length) {
    console.log('⚠️ 一处都没扫到（根目录是空的）—— 这一句只说明快照为空，不说明"没有需要清的一次件"');
  }

  var ap = { removed: 0, stillThere: 0, inUse: 0, errored: 0, errors: [] };
  if (!opts.apply) {
    console.log('干跑：一枚都没删。要真收 —— node tools/clean-workbuddy.js --apply');
  } else if (!B.deletable.length) {
    console.log('带 --apply 但候选为空：一枚都不动（空集不是"已经清干净"，见上面分格）');
  } else {
    ap = applyPlan(B.deletable, function (name) {
      var p = path.join(WB_ROOT, name);
      try {
        fs.unlinkSync(p);
      } catch (e) {
        if (e.code === 'EBUSY' || e.code === 'EPERM') return 'in-use';
        return e.code || String(e.message).slice(0, 24);
      }
      return fs.existsSync(p) ? 'still-there' : 'removed';
    });
    console.log('真删：删除 ' + ap.removed + ' ／ 复量还在 ' + ap.stillThere + ' ／ 占用中 ' + ap.inUse +
      ' ／ 其它失败 ' + ap.errored + '；回收 ' + mb(cls.bytes.deletable - ap.stillThere * 0) + ' MB 名义、' +
      '实收按复量 ' + ap.removed + ' 份计');
    ap.errors.forEach(function (x) { console.log('  失败：' + x); });
  }
  console.log('WB-MACHINE verdict=' + (opts.apply ? 'applied' : 'dry') +
    ' files=' + snap.files.length + ' candidates=' + B.deletable.length +
    ' bytes=' + cls.bytes.deletable + ' unattributed=' + B.unattributed.length +
    ' cited=' + B.cited.length + ' recent=' + B.recent.length + ' unreadable=' + B.unreadable.length +
    ' refsFiles=' + refs.files + ' refReadFail=' + refs.readFail.length +
    ' apply=' + opts.apply + ' removed=' + ap.removed + ' stillThere=' + ap.stillThere +
    ' inUse=' + ap.inUse + ' errored=' + ap.errored + ' blocked=0');
}

function pad(s, n) { while (s.length < n) s += ' '; return s; }

// ---------------------------------------------------------------- 逐闸自证（不落盘、不删任何一件真文件）

function selfTest() {
  var results = [];
  function expect(label, ok, detail) { results.push({ label: label, ok: !!ok, detail: detail || '' }); }

  var NOW = 1780000000000;   // 常数基准，跑一百次同一份输入必须同一结论
  var HOUR = 3600 * 1000;
  var OLD = NOW - 400 * 24 * HOUR;      // 400 天前
  var FRESH = NOW - 10 * 60 * 1000;     // 10 分钟前

  function mk(files, opts) {
    var refs = {};
    (opts && opts.cited || []).forEach(function (n) { refs[n] = true; });
    return classify(files.map(function (x) {
      return typeof x === 'string' ? { name: x, bytes: 1024, mtimeMs: OLD } : x;
    }), refs, {
      now: NOW,
      activeMinutes: (opts && opts.activeMinutes) != null ? opts.activeMinutes : DEFAULT_ACTIVE_MINUTES,
      protect: (opts && opts.protect) || []
    });
  }
  function names(r, k) { return r.buckets[k].map(function (x) { return typeof x === 'string' ? x : x.name; }); }
  function has(r, k, n) { return names(r, k).indexOf(n) !== -1; }

  var r1 = mk(['t435-census-9b9cc386.py', 'fix72-1fd1c8df.log']);
  expect('1 名册认得出且没被点名 → 进候选', r1.buckets.deletable.length === 2,
    'deletable=' + names(r1, 'deletable').join(','));

  var r2 = mk(['probe-field-9cc98d91.js']);
  expect('2 只有会话号后缀也认得出', r2.buckets.deletable.length === 1, JSON.stringify(names(r2, 'unattributed')));

  var r3 = mk(['213-preconcat.diff']);
  expect('3 只有批次前缀也认得出', r3.buckets.deletable.length === 1, JSON.stringify(names(r3, 'unattributed')));

  var r4 = mk(['hist-copy.db', 'v256-user.sqlite']);
  expect('4 两者都无 → 落"认不出归属"且**不在**候选',
    r4.buckets.deletable.length === 0 && r4.buckets.unattributed.length === 2,
    'del=' + r4.buckets.deletable.length + ' unatt=' + r4.buckets.unattributed.length);

  var r5 = mk(['t434-patrol-1fd1c8df.py', 't999-audit-1fd1c8df.js'], { cited: ['t434-patrol-1fd1c8df.py'] });
  expect('5 被跟踪文档点名 → 只报不删（哪怕名册认得出）',
    has(r5, 'cited', 't434-patrol-1fd1c8df.py') && has(r5, 'deletable', 't999-audit-1fd1c8df.js'),
    'cited=' + names(r5, 'cited').join(','));

  var r6 = mk(['itest-counts.json', 'bg-counts.json', 'e2e-counts.json']);
  expect('6 三本计数账具名豁免', r6.buckets.deletable.length === 0 && r6.buckets.named.length === 3,
    'named=' + r6.buckets.named.length);

  var r7 = mk(['main-active.stamp', 'other.lockfile.9b9cc386.txt']);
  expect('7 条子类（.stamp）永不删', has(r7, 'stamp', 'main-active.stamp') && !has(r7, 'deletable', 'main-active.stamp'),
    JSON.stringify(names(r7, 'stamp')));

  var r8 = mk(['t1-aaa-9b9cc386.log', 't1-bbb-1fd1c8df.log']);
  expect('8 条子在谁手上**不参与判定**（换号那一家的一次件照旧按同一套谓词走）',
    r8.buckets.deletable.length === 2 && !r8.buckets.liveSession,
    'del=' + r8.buckets.deletable.length + ' liveSession 那枚桶还在吗=' + !!r8.buckets.liveSession);

  var r9 = mk([{ name: 't1-aaa-9b9cc386.log', bytes: 10, mtimeMs: NOW - 3 * HOUR }]);
  expect('9 活跃窗内只报不删（默认 240 分）', r9.buckets.deletable.length === 0 && r9.buckets.recent.length === 1,
    'recent=' + names(r9, 'recent').join(','));

  var r10 = mk(['t400-old-9b9cc386.log'], { activeMinutes: 0 });
  expect('10 年龄不是天花板：400 天前的件照样进候选', r10.buckets.deletable.length === 1,
    'del=' + r10.buckets.deletable.length + ' recent=' + names(r10, 'recent').join(','));

  var rb = mk(['00.bak97', 'bg-counts.bak-1fd1c8df.json', 'board.bak.md', 't1-aaa-9b9cc386.log']);
  expect('12 备份类绝对豁免（.bak／bakNN／backup 三种形都不删，一次件照旧）',
    rb.buckets.deletable.length === 1 && rb.buckets.backups.length === 3,
    'backups=' + names(rb, 'backups').join(',') + ' del=' + names(rb, 'deletable').map(function (x) { return x.name; }).join(','));

  var r11 = mk(['t1-aaa-9b9cc386.log', 't1-bbb-9b9cc386.log'], { protect: ['t1-aaa-9b9cc386.log'] });
  expect('11 显式保留点名生效', has(r11, 'protected', 't1-aaa-9b9cc386.log') && r11.buckets.deletable.length === 1,
    'protected=' + names(r11, 'protected').join(','));

  var empty = mk([]);
  var sum = ['named', 'stamp', 'protected', 'backups', 'cited', 'unattributed', 'recent', 'unreadable']
    .reduce(function (a, k) { return a + empty.buckets[k].length; }, 0) + empty.buckets.deletable.length;
  expect('13 计数守恒：各格之和 == 快照份数（没有一件凭空蒸发）', sum === 0 && empty.buckets.deletable.length === 0,
    'sum=' + sum);

  var mixed = mk(['a.db', 'b.sqlite', 't5-x-1fd1c8df.log', 't5-y-1fd1c8df.log'], { cited: ['t5-x-1fd1c8df.log'] });
  var tot = ['named', 'stamp', 'protected', 'backups', 'cited', 'unattributed', 'recent', 'unreadable']
    .reduce(function (a, k) { return a + mixed.buckets[k].length; }, 0) + mixed.buckets.deletable.length;
  expect('14 四格并存时分格不塌（认不出／被点名／候选各占一格）',
    tot === 4 && mixed.buckets.unattributed.length === 2 && mixed.buckets.cited.length === 1 &&
    mixed.buckets.deletable.length === 1, 'tot=' + tot);

  var noFiles = mk([], { cited: [] });
  expect('15 一处都没扫到 → 快照为空单独说，不当"已清干净"',
    noFiles.buckets.deletable.length === 0 && noFiles.bytes.deletable === 0, 'bytes=' + noFiles.bytes.deletable);

  var d1 = applyPlan([{ name: 'x.log' }, { name: 'y.log' }, { name: 'z.log' }, { name: 'w.log' }],
    function (n) { return n === 'x.log' ? 'removed' : n === 'y.log' ? 'still-there' : n === 'z.log' ? 'in-use' : 'ENOENT'; });
  expect('16 复量：unlink 没抛但还在 → 单独计数，不算删除成功', d1.removed === 1 && d1.stillThere === 1,
    JSON.stringify({ r: d1.removed, s: d1.stillThere }));

  expect('17 占用中（EBUSY/EPERM）与"其它失败"分两格', d1.inUse === 1 && d1.errored === 1,
    JSON.stringify({ u: d1.inUse, e: d1.errored }));

  // 17 —— 引用面读不出时整轮不许动手：按**行为**问，不去 grep main 的代码形状
  var mod = require('./clean-workbuddy.js');
  expect('18 引用面读不出 ⇒ 判"这一轮不许动手"（好的那一路才放行）',
    mod.blocked('git-unreadable') === true && mod.blocked('ok') === false,
    'blocked(git-unreadable)=' + mod.blocked('git-unreadable') + ' blocked(ok)=' + mod.blocked('ok'));

  // 18 —— 射程由结构守：目录条目在入口就进不了快照（不靠一份排除名单，名单会漏、结构不会）
  function ent(kind) {
    return {
      isFile: function () { return kind === 'file'; },
      isDirectory: function () { return kind === 'dir'; }
    };
  }
  expect('19 目录／判断抛错的条目都不进快照',
    mod.keepEntry(ent('file')) === true && mod.keepEntry(ent('dir')) === false &&
    mod.keepEntry({}) === false, 'keepEntry 那一手不是只认真文件');

  var bad = results.filter(function (r) { return !r.ok; });
  console.log('自检：' + (results.length - bad.length) + ' / ' + results.length + ' 格通过');
  console.log('WB-SELFTEST pass=' + (results.length - bad.length) + ' total=' + results.length);
  bad.forEach(function (b) { console.log('  未通过：' + b.label + ' —— ' + b.detail); });
  process.exit(bad.length ? 1 : 0);
}

// 出口要在执行段之前挂上：--selftest 是按**行为**问这几个函数的，而它跑在 main() 里面 ——
// 放在文件末尾会让 selfTest 拿到一份还没赋值的空 exports（两格当场读成 undefined）。
module.exports = {
  classify: classify,
  applyPlan: applyPlan,
  snapshot: snapshot,
  blocked: blocked,
  keepEntry: keepEntry,
  KEEP_NAMED: KEEP_NAMED,
  RE_SESSION: RE_SESSION,
  RE_BATCH: RE_BATCH
};

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.log('一次件档口异常：' + (e && e.stack ? String(e.stack).split('\n')[0] : e));
    console.log('WB-MACHINE verdict=crash files=0 candidates=0 bytes=0 apply=false removed=0 confirmed=0 blocked=1');
    process.exit(1);
  }
}
