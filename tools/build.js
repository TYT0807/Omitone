#!/usr/bin/env node
/**
 * 打包扩展：`npm run build`
 *
 * 产物：
 *   dist/omitone-<version>/        —— 可直接"加载已解压的扩展程序"的目录
 *   dist/omitone-<version>.zip     —— 可上传到 Edge/Chrome 开发者后台的压缩包
 *
 * 只用 Node 内置模块（zlib + 自实现 crc32），不引入任何依赖，
 * 避免为了打一个包而给这个零依赖项目加 node_modules。
 */
'use strict';

var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var execFileSync = require('child_process').execFileSync;

var ROOT = path.join(__dirname, '..');
var DIST = path.join(ROOT, 'dist');
// 这一枚在**装载时**算一次：对账尺 `require('./build.js')` 只为调 `isExcluded`，那时它是 false。
// `typeof` 那一层是给 `omitone-log-store-test.cjs` 的 vm 切片留的：那份沙箱只交 require/__dirname/Buffer/console，
// 直接写 `module` 会在 `Script.runInContext` 里 ReferenceError。
var IS_DIRECT_RUN = typeof module !== 'undefined' && require.main === module;

/** 打进扩展包的路径（白名单，而不是黑名单 —— 新增开发文件时不会被误打包）。 */
var INCLUDE = [
  'manifest.json',
  'background.js',
  'runtime-log-store.js',
  'popup-log-view.js',
  'content.js',
  'page.js',
  'libs',
  'icons',
  'popup',
  'resources',
  'LICENSE'
];

/**
 * 不打进扩展包的文件。
 *
 * `resources/table.json` 是字形映射表的**可读源文件**（347KB）；
 * 运行时读的是由它生成的 `resources/table.bin`（122KB）。
 * 两个都塞进去等于白白多背 347KB —— 源文件留在仓库里就够维护用了。
 */
var EXCLUDE = ['resources/table.json'];

/**
 * 按扩展名整族剔除的件。
 *
 * 这一族以前**只活在那句打印里**（「以及全部 .md」），代码一条都没实现 ——
 * 实测 1.3.3 的包里躺着 4 枚 `README.md` 共 8828 字节（`libs`／`popup`／`resources`／`icons` 各一枚）。
 * 它们不该随包：运行时没有任何一处读它们（`grep` 整包只找到注释里的 `notes/*.md`，而 `notes/` 不在白名单），
 * 而且 `resources/README.md` 第一行表格点名的 `table.json` 恰好就是上面 `EXCLUDE` 剔掉的那一枚 ——
 * 用户解压出来的一份说明，指着包里没有的文件。根目录那批开发文档（`README.md`／`HANDOVER.md`／`AGENTS.md`）
 * 本来就不在 `INCLUDE` 里，所以"开发文档不随包"是这份脚本一直的口径，`.md` 只是随整目录拷贝漏进来的。
 */
var EXCLUDE_EXT = ['.md'];

/** 两条打包路（zip 收集 / 解压目录）共用这一张嘴，否则会出现「zip 里没有、目录里躺着」。 */
function isExcluded(rel) {
  if (EXCLUDE.indexOf(rel) !== -1) return true;
  var slash = rel.lastIndexOf('/');
  var dot = rel.lastIndexOf('.');
  if (dot <= slash) return false;                     // 没有扩展名（LICENSE）
  return EXCLUDE_EXT.indexOf(rel.slice(dot).toLowerCase()) !== -1;
}

function listFiles(dir, base) {
  var out = [];
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (entry) {
    var full = path.join(dir, entry.name);
    if (entry.isDirectory()) out = out.concat(listFiles(full, base));
    else out.push(path.relative(base, full).replace(/\\/g, '/'));
  });
  return out;
}

// ---------------------------------------------------------------------------
// crc32（ZIP 每个条目都要带）
// ---------------------------------------------------------------------------
var CRC_TABLE = (function () {
  var table = new Int32Array(256);
  for (var n = 0; n < 256; n++) {
    var c = n;
    for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  var c = 0 ^ -1;
  for (var i = 0; i < buffer.length; i++) {
    c = (c >>> 8) ^ CRC_TABLE[(c ^ buffer[i]) & 0xff];
  }
  return (c ^ -1) >>> 0;
}

// ---------------------------------------------------------------------------
// 最小 ZIP writer
// ---------------------------------------------------------------------------
function dosDateTime(date) {
  var time = ((date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() / 2)) & 0xffff;
  var day = (((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()) & 0xffff;
  return { time: time, date: day };
}

function createZip(entries) {
  var chunks = [];
  var central = [];
  var offset = 0;
  var stamp = dosDateTime(new Date());

  entries.forEach(function (entry) {
    var nameBytes = Buffer.from(entry.name, 'utf8');
    var isDir = entry.name.slice(-1) === '/';
    var raw = isDir ? Buffer.alloc(0) : entry.data;
    var compressed = isDir ? Buffer.alloc(0) : zlib.deflateRawSync(raw, { level: 9 });
    var crc = isDir ? 0 : crc32(raw);

    var local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);              // version needed
    local.writeUInt16LE(0x0800, 6);          // flag: 文件名按 UTF-8 解释
    local.writeUInt16LE(isDir ? 0 : 8, 8);   // 0=store 8=deflate
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);              // extra length

    chunks.push(local, nameBytes, compressed);

    var cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);                 // version made by
    cd.writeUInt16LE(20, 6);                 // version needed
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(isDir ? 0 : 8, 10);
    cd.writeUInt16LE(stamp.time, 12);
    cd.writeUInt16LE(stamp.date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBytes.length, 28);
    cd.writeUInt16LE(0, 30);                 // extra
    cd.writeUInt16LE(0, 32);                 // comment
    cd.writeUInt16LE(0, 34);                 // disk start
    cd.writeUInt16LE(0, 36);                 // internal attrs
    cd.writeUInt32LE(isDir ? 0x10 : 0, 38);  // external attrs
    cd.writeUInt32LE(offset, 42);

    central.push(cd, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  });

  var centralBuffer = Buffer.concat(central);
  var end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([Buffer.concat(chunks), centralBuffer, end]);
}

// ---------------------------------------------------------------------------
// 收集文件
// ---------------------------------------------------------------------------
function collect(target, prefix) {
  var full = path.join(ROOT, target);
  if (!fs.existsSync(full)) return [];

  var stat = fs.statSync(full);
  if (stat.isFile()) {
    return [{ name: prefix, abs: full }];
  }

  var files = [];
  fs.readdirSync(full, { withFileTypes: true }).forEach(function (entry) {
    var nextRel = prefix + '/' + entry.name;
    if (entry.isDirectory()) files = files.concat(collect(path.join(target, entry.name), nextRel));
    else files.push({ name: nextRel, abs: path.join(full, entry.name) });
  });
  return files;
}

function copyRecursive(from, to) {
  var stat = fs.statSync(from);
  if (stat.isFile()) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    return;
  }
  fs.mkdirSync(to, { recursive: true });
  fs.readdirSync(from, { withFileTypes: true }).forEach(function (entry) {
    copyRecursive(path.join(from, entry.name), path.join(to, entry.name));
  });
}

// ---------------------------------------------------------------------------
/**
 * 换包那一刻把 README 的体积账本对着**刚写出来的这一枚 zip** 比一遍（队列 #279，批次 468）。
 *
 * 判据本身不住在这里 —— 真源是 `tools/audit-readme-size.js`，这里只把它的读数翻成三态：
 * `ok` / `drift` / 「这一格没量到」（AGENTS §2 第 12 条：读不出单独占一格，不许压成通过）。
 * 参数全从 `deps` 喂进来、连那把尺都由调用方交，是为了让对账尺能拿**假包假账本**逐格撞它，
 * 而不是正则抄一份判据（§2 第 18 条同一件事两种写法）。
 */
function sizeLedgerCheck(deps) {
  var d = deps || {};
  var audit = d.audit;
  if (!audit || typeof audit.auditPages !== 'function') {
    return { state: 'no-audit', lines: ['体积账本那把尺导不出 `auditPages` —— 换包这一发压根没比过（读不出，不当通过）'], readouts: [] };
  }
  var act = d.actual;
  if (!act || typeof act !== 'object') {
    return { state: 'unreadable-actual', lines: ['量回来的不是一份对象 —— 没有基准就没资格说"对上了"（不当通过）'], readouts: [] };
  }
  if (act.verdict !== 'ok') {
    return { state: 'no-zip', lines: ['体积账本这一格**没量到**：' + (act.verdict || '读不出') +
      ' —— 没有包就没有「用户下载到的字节」这份真源（单独占一格，不当通过）'], readouts: [] };
  }
  if (typeof d.readmeText !== 'string' || !d.readmeText) {
    return { state: 'no-readme', lines: ['README.md 读不回文本 —— 账本不在就等于没比，不许读成"这一格过了"'], readouts: [] };
  }
  var res = null;
  try {
    res = audit.auditPages([{ text: d.readmeText, from: d.from || 'README.md（工作树）' }], act);
  } catch (eAudit) {
    return { state: 'audit-threw', lines: ['体积账本跑挂了：' + String((eAudit && eAudit.message) || eAudit)], readouts: [] };
  }
  if (!res || !Array.isArray(res.problems)) {
    return { state: 'unreadable-verdict', lines: ['体积账本没交回 `problems` 数组（读到 ' +
      JSON.stringify(res && typeof res === 'object' ? Object.keys(res) : res) + '）—— 读不出不当通过'], readouts: [] };
  }
  if (res.problems.length) {
    return { state: 'drift', lines: res.problems, readouts: res.readouts || [], zipName: act.zipName, entries: act.entries };
  }
  return { state: 'ok', lines: [], readouts: res.readouts || [], zipName: act.zipName, entries: act.entries };
}

// 主流程
// ---------------------------------------------------------------------------
function main() {
  if (!IS_DIRECT_RUN) return;   // 被 require 时只交函数不干活：这一发会重写 dist 与 table.bin
  var manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));
  var version = manifest.version;
  var stageName = 'omitone-' + version;
  var stageDir = path.join(DIST, stageName);
  var zipPath = path.join(DIST, stageName + '.zip');

  if (!/^[\d.]+$/.test(version)) {
    console.error('版本号含非法字符: ' + version);
    process.exitCode = 1;
    return;
  }

  // 0) 先把字形映射表按源文件重新生成一遍。
  //    不这样做的话，改了 table.json 却忘了 pack，就会打出一份过期的 bin ——
  //    这种错不会报错，只会让部分题干继续显示乱码，非常难查。
  try {
    var packOut = execFileSync(process.execPath, [path.join(__dirname, 'table-pack.js'), '--pack'],
      { encoding: 'utf8' });
    packOut.trim().split('\n').forEach(function (line) { if (line.trim()) console.log('  ' + line.trim()); });
  } catch (e) {
    console.error('生成 resources/table.bin 失败：' + (e.stdout || e.message));
    process.exitCode = 1;
    return;
  }

  // 清空上一次的产物
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.rmSync(zipPath, { force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  // 1) 收集
  var entries = [];
  INCLUDE.forEach(function (target) {
    collect(target, target).forEach(function (file) { entries.push(file); });
  });
  var collected = entries.length;
  var dropped = [];
  entries = entries.filter(function (file) {
    if (!isExcluded(file.name)) return true;
    dropped.push(file);
    return false;
  });

  if (!entries.length) {
    console.error('没有收集到任何文件，检查 INCLUDE 列表');
    process.exitCode = 1;
    return;
  }

  // 2) 展开到 dist/<name>/ 供"加载已解压的扩展程序"使用
  //    这里不再累加"拷了几枚"：那枚数在剔完之后就是错的，最终只认从目录走回来的那一枚。
  INCLUDE.forEach(function (target) {
    var from = path.join(ROOT, target);
    if (!fs.existsSync(from)) return;
    copyRecursive(from, path.join(stageDir, target));
  });

  // 展开目录也要剔掉同一张嘴（zip 那一边在收集时已经滤掉了，两边必须一致）
  var removedFromStage = 0;
  dropped.forEach(function (file) {
    if (fs.existsSync(path.join(stageDir, file.name))) removedFromStage++;
    fs.rmSync(path.join(stageDir, file.name), { force: true });
  });

  // 2.5) 给本次构建盖一个**可追溯的戳**（只写进产物，源码的 manifest 一个字不动）
  //
  // 为什么：几个包都叫 1.2.8，用户发来的日志里**看不出跑的是哪一版**。
  // 本轮排查就因为分不清版本，白走了一轮（用户日志的时间戳比修复还早）。
  // 写进 `version_name`（Chrome/Edge 认这个字段，只用于显示、不参与版本比较），
  // 再由 `content.js` 在启动日志里打出来 —— 以后任何一份日志都能自报家门。
  var builtAt = new Date();
  var pad2 = function (n) { return (n < 10 ? '0' : '') + n; };
  var buildStamp = 'b' + builtAt.getFullYear() + pad2(builtAt.getMonth() + 1) + pad2(builtAt.getDate()) +
    '-' + pad2(builtAt.getHours()) + pad2(builtAt.getMinutes());
  var stagedManifestPath = path.join(stageDir, 'manifest.json');
  var stagedManifestText = '';
  try {
    var stagedManifest = JSON.parse(fs.readFileSync(stagedManifestPath, 'utf8').replace(/^\uFEFF/, ''));
    stagedManifest.version_name = version + (/\bexperimental\b/.test(stagedManifest.version_name || '') ? ' experimental' : '') + ' ' + buildStamp;
    stagedManifestText = JSON.stringify(stagedManifest, null, 2);
    fs.writeFileSync(stagedManifestPath, stagedManifestText);
    console.log('  构建戳     ' + stagedManifest.version_name);
  } catch (eStamp) {
    console.error('写构建戳失败：' + (eStamp && eStamp.message ? eStamp.message : eStamp));
    process.exitCode = 1;
    return;
  }

  // 3) 打包 zip
  var zipEntries = [];
  var seenDirs = Object.create(null);
  entries.forEach(function (file) {
    var parts = file.name.split('/');
    for (var i = 1; i < parts.length; i++) {
      var dir = parts.slice(0, i).join('/') + '/';
      if (!seenDirs[dir]) {
        seenDirs[dir] = true;
        zipEntries.push({ name: dir, data: null });
      }
    }
    // manifest.json 必须用**盖过戳的那一份**（dist 里的），否则 zip 与展开目录不一致：
    // 用户装 zip 与直接加载 dist 目录会拿到两个行为不同的包。
    var entryData = file.name === 'manifest.json'
      ? Buffer.from(stagedManifestText, 'utf8')
      : fs.readFileSync(file.abs);
    zipEntries.push({ name: file.name, data: entryData });
  });

  var zipBuffer = createZip(zipEntries);
  fs.mkdirSync(DIST, { recursive: true });
  fs.writeFileSync(zipPath, zipBuffer);

  var rawSize = entries.reduce(function (sum, f) { return sum + fs.statSync(f.abs).size; }, 0);
  // 解压目录那枚数**从产物走回来**，不拿拷贝过程中的累加：以前这里印的是「共 136 个」，
  // 而目录实测 135 —— `copied` 数的是"剔掉之前"，被剔的件已经从盘上没了，那个数没人再核对过。
  var stagedFiles = listFiles(stageDir, stageDir);
  var stagedCount = stagedFiles.length;

  console.log('\nOmitone 打包完成\n');
  console.log('  版本       ' + version);
  console.log('  文件数     ' + entries.length + '（解压目录实测 ' + stagedCount + ' 个）');
  if (stagedCount !== entries.length) {
    var onlyStage = stagedFiles.filter(function (n) {
      return entries.every(function (f) { return f.name !== n; });
    });
    var onlyZip = entries.filter(function (f) {
      return stagedFiles.indexOf(f.name) === -1;
    }).map(function (f) { return f.name; });
    console.log('  ⚠️ 两处不一致：只在解压目录 ' + onlyStage.length + ' 枚' +
      (onlyStage.length ? '（' + onlyStage.slice(0, 5).join(', ') + '）' : '') +
      '，只在 zip ' + onlyZip.length + ' 枚' + (onlyZip.length ? '（' + onlyZip.slice(0, 5).join(', ') + '）' : '') +
      ' —— zip 与"加载已解压的扩展程序"会拿到两个不同的东西');
  }
  console.log('  原始大小   ' + (rawSize / 1024).toFixed(1) + ' KB');
  console.log('  zip 大小   ' + (zipBuffer.length / 1024).toFixed(1) + ' KB'
    + (rawSize ? '（压缩率 ' + (100 - (zipBuffer.length / rawSize) * 100).toFixed(0) + '%）' : ''));
  console.log('');
  console.log('  解压目录   ' + path.relative(ROOT, stageDir).replace(/\\/g, '/'));
  console.log('  zip 包     ' + path.relative(ROOT, zipPath).replace(/\\/g, '/'));
  console.log('');
  // 剔除面全部从上面量回来的数生成 —— 这句以前是手写散文（「以及全部 .md」），
  // 而代码一条都没实现：承诺比过滤器宽，是这一族唯一的失败形状。
  var byExt = dropped.filter(function (f) { return EXCLUDE.indexOf(f.name) === -1; });
  var byName = dropped.filter(function (f) { return EXCLUDE.indexOf(f.name) !== -1; });
  var extBytes = byExt.reduce(function (s, f) { return s + fs.statSync(f.abs).size; }, 0);
  console.log('已排除: tools/ legacy/ .workbuddy/ dist/ node_modules/ 与工程配置文件（白名单 INCLUDE 未列它们）');
  console.log('        按扩展名 ' + EXCLUDE_EXT.join('/') + ' 剔下 ' + byExt.length + ' 枚' +
    (byExt.length
      ? '，共 ' + extBytes + ' 字节：' + byExt.map(function (f) { return f.name; }).join(', ')
      : ' 枚 —— 本轮收集面里一枚都没命中（不是"没有这一族"，是这一趟没扫到）'));
  console.log('        按名字点名剔下 ' + byName.length + ' 枚：' +
    (byName.length ? byName.map(function (f) { return f.name; }).join(', ') : '无（EXCLUDE 名单 ' + EXCLUDE.length + ' 枚都没命中）'));
  console.log('        收集面 ' + collected + ' 枚 → 进包 ' + entries.length + ' 枚');
  console.log('');
  // ---- 换包即比体积账本（队列 #279，批次 468）----
  // 六件套②那发绿，量的是**当时盘上那枚 zip**；发预览包（⑥）紧跟着 `npm run build` 就把包换了，
  // 于是 README 的体积账本当场变旧却一句不出 —— 批次 464 与批次 467 两轮都是下一发 `npm test`
  // 偶然跑到才发现。⛔ 把这一格挪进 `check.js`：那一条不在发布链上，而 build 是唯一产出
  // 「用户下载到的字节」的动作，**换包的这一刻**才是它该出声的时刻。
  var ledger;
  try {
    var ledgerAudit = require('./audit-readme-size.js');
    ledger = sizeLedgerCheck({
      audit: ledgerAudit,
      actual: ledgerAudit.measure(),
      readmeText: fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
    });
  } catch (eLedger) {
    ledger = { state: 'audit-threw', lines: ['体积账本这一发起不来：' + String((eLedger && eLedger.message) || eLedger)], readouts: [] };
  }
  if (ledger.state === 'ok') {
    console.log('  体积账本   已对着刚写出的 ' + ledger.zipName + '（' + ledger.entries + ' 个条目）逐格比过 ' +
      (ledger.readouts.length ? ledger.readouts.join(' + ') : '**读出数没交回来**'));
  } else if (ledger.state === 'drift') {
    console.log('');
    ledger.lines.forEach(function (l) { console.log('    × ' + l); });
    console.log('  ⛔ 包换了而 README 的体积账本没回填 —— 改的是 README 那几处数字（同一判据见 `npm run check` 第 34 项第 8 格），' +
      '⛔ 改那把尺、也⛔ 把这一发从 build 里摘掉');
    process.exitCode = 1;
  } else {
    console.log('');
    ledger.lines.forEach(function (l) { console.log('    ! ' + l); });
    console.log('  ⚠️ 体积账本这一格**没量到**（' + ledger.state + '）—— 单独占一格：不挡这一发，也不许当"已核对"');
  }
  console.log('');
}

// 让对账尺能把这一张嘴**当函数调**（而不是正则抄一份名单，§2 #18/#23）。
// ⚠️ 那一枚裸 `main();` 必须是**单独一行、全文只出现一次**，且 `module.exports` 要写在**它之后**：
//    `omitone-log-store-test.cjs` 拿 `indexOf('\nmain();') === lastIndexOf('\nmain();')` 定「定义段 /
//    执行段」这条边界，再把**它之前**那一段塞进 vm（沙箱只交 require/__dirname/Buffer/console）。
//    所以尾行写成 `if (require.main === module) main();` 会让切片切不到执行段，而 exports 写在那一行
//    之前会在沙箱里 `ReferenceError: module is not defined`。require 时不干活由 `IS_DIRECT_RUN`
//    在 `main()` 顶上挡（见文件头），不靠这一行。
main();

module.exports = {
  INCLUDE: INCLUDE,
  EXCLUDE: EXCLUDE,
  EXCLUDE_EXT: EXCLUDE_EXT,
  isExcluded: isExcluded,
  sizeLedgerCheck: sizeLedgerCheck
};
