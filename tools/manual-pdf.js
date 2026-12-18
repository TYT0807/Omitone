#!/usr/bin/env node
/**
 * 生成面向使用者的图文说明书 PDF：`npm run manual`
 *
 *   源文件   docs/manual.html          （排版真源，给人改的模板）
 *   产物     使用说明.pdf              （仓库根目录 —— 非技术用户要一眼能看到）
 *   记录     docs/manual-print.json    （这一份 PDF 印自哪一份 HTML；由 `npm run check`「用户入口守卫」那一项核它 ——
 *                                        按**名字**指不按编号指：那一项在 tools/README.md 与 check.js 里编号不同）
 *
 * 为什么产物放根目录而不是 docs/：
 *   这份 PDF 是给"完全不懂 GitHub 的同学"看的，放 docs/ 里他们找不到。
 *   根目录 + README 顶部的直链，是他们唯一能顺利拿到说明书的路径。
 *
 * 只用 Node 内置模块 + 系统已装的 Edge/Chrome 无头模式，不引入任何依赖。
 * 内联 SVG 会保留为矢量，缩放和印刷都清晰（不用截图贴图）。
 *
 * 版本号自动从 manifest.json 取并盖进 HTML —— 手册以前会忘了跟着升版本
 * （1.1.1 发布时它还写着旧号），所以这里不给人手工同步的机会。
 */
'use strict';

var fs = require('fs');
var os = require('os');
var path = require('path');
var crypto = require('crypto');
var spawnSync = require('child_process').spawnSync;

var ROOT = path.join(__dirname, '..');
var SRC = path.join(ROOT, 'docs', 'manual.html');
var OUT = path.join(ROOT, '使用说明.pdf');
// 印刷记录：把「这一份 PDF 印自哪一份 HTML」钉在盘上（队列 #192）。
// 放 docs/ 而不是根目录 —— 根目录是非技术用户唯一会看的地方，别在那儿堆机器用的件。
var RECORD = path.join(ROOT, 'docs', 'manual-print.json');

/** 发布附件名固定为 omitone.zip（不带版本号），README 的永久直链依赖它。 */
var ZIP_NAME = 'omitone.zip';

// ---------------------------------------------------------------------------
// 1) 找浏览器
// ---------------------------------------------------------------------------
function findBrowser() {
  var pf = process.env['ProgramFiles'] || 'C:\\Program Files';
  var pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  var lad = process.env['LOCALAPPDATA'] || '';

  var candidates = [
    path.join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe'),
    lad && path.join(lad, 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(pf, 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(pf86, 'Google\\Chrome\\Application\\chrome.exe'),
    lad && path.join(lad, 'Google\\Chrome\\Application\\chrome.exe')
  ].filter(Boolean);

  for (var i = 0; i < candidates.length; i++) {
    if (fs.existsSync(candidates[i])) return candidates[i];
  }
  return null;
}

// ---------------------------------------------------------------------------
// 2) 把版本号与附件名盖进 HTML
// ---------------------------------------------------------------------------
function stamp(html, version) {
  var counts = {};

  function sub(re, repl, key) {
    var n = 0;
    html = html.replace(re, function () {
      n++;
      return repl.apply(null, arguments);
    });
    counts[key] = n;
  }

  // `Omitone-1.1.1` / `Omitone 1.1.1` —— 保留原来的连接符（连字符或空格）
  sub(/Omitone([- ])\d+\.\d+\.\d+/g, function (m, sep) { return 'Omitone' + sep + version; }, '品牌名');
  // `版本 1.1.1`
  sub(/版本\s+\d+\.\d+\.\d+/g, function () { return '版本 ' + version; }, '版本行');
  // `omitone-1.1.1.zip` → 固定名
  sub(/omitone-\d+\.\d+\.\d+\.zip/g, function () { return ZIP_NAME; }, '压缩包名');

  return { html: html, counts: counts };
}

// ---------------------------------------------------------------------------
// 2b) 身份摘要
//
// 只按**换行折叠后**的字节算：本机 `core.autocrlf=true`，同一份手册在别的机器上
// 可能是纯 LF 落盘。拿原始字节算摘要会把"换行约定"当成"内容变了"，
// 于是这把尺在换一台电脑、换一次 clone 时凭空报红 —— 那是 §5 说的会误报的守卫。
// ---------------------------------------------------------------------------
function foldNewlines(text) { return text.replace(/\r\n/g, '\n'); }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function textSha(text) { return sha256(Buffer.from(foldNewlines(text), 'utf8')); }

// ---------------------------------------------------------------------------
// 3) 打印
// ---------------------------------------------------------------------------
function print(browser, htmlPath, pdfPath, profileDir) {
  return spawnSync(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--user-data-dir=' + profileDir,
    '--print-to-pdf=' + pdfPath,
    '--no-pdf-header-footer',
    '--print-to-pdf-no-header',
    'file:///' + htmlPath.replace(/\\/g, '/').replace(/^\/+/, '')
  ], { encoding: 'utf8', timeout: 120000 });
}

// ---------------------------------------------------------------------------
// 4) 校验产物（无头模式 stdout 没有任何有用信息，只能看产物）
// ---------------------------------------------------------------------------
function verify(pdfPath) {
  var buf = fs.readFileSync(pdfPath);
  var s = buf.toString('latin1');
  return {
    bytes: buf.length,
    pages: (s.match(/\/Type \/Page[^s]/g) || []).length,
    images: (s.match(/\/Subtype \/Image/g) || []).length,
    fonts: new Set(s.match(/\/BaseFont \/([A-Za-z0-9+\-]+)/g) || []).size,
    // PDF 自带的打印时刻是明文字节，零依赖就读得到（`Producer=Skia/PDF` 那份 Info 字典）。
    // 拿它当"这条记录确实描述这一次打印"的凭据，比记录里手写的 `at` 硬 —— 换 PDF 就串不上。
    created: readPdfCreated(s),
    sha256: sha256(buf)
  };
}

/** `D:20261213160723+00'00'` → `2026-12-13T16:07:23+00:00`；读不出返回 null，绝不猜一个。 */
function readPdfCreated(latin1) {
  var m = latin1.match(/\/CreationDate\s*\(D:(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(Z|[+-]\d{2}'?\d{2})/);
  if (!m) return null;
  var off = m[7] === 'Z' ? 'Z' : m[7].slice(0, 3) + ':' + m[7].slice(-2);
  return m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6] + off;
}

function waitForPdf(file, timeoutMs) {
  return new Promise(function (resolve) {
    var started = Date.now();
    (function poll() {
      try {
        if (fs.existsSync(file) && fs.statSync(file).size > 0) return resolve(true);
      } catch (e) {}
      if (Date.now() - started > timeoutMs) return resolve(false);
      setTimeout(poll, 200);
    })();
  });
}

// 收尾清理只是卫生，绝不能把一次**已经成功**的生成说成失败（2026-12-02 实测）：
// 产物已复制到根目录、字节与临时那份相同，只因为 Edge 还攥着 profile 里的缓存，
// rmSync 抛 EPERM 就被外层 catch 打成「生成失败」—— 而它排在 verify 之前，
// 于是页数 / 字体数这些要回填 README 的读数也一并没了，人只能重跑一次赌它这次不锁。
// 判据同 AGENTS §7.9：清理那一发任何情况下都不许顶掉验收结论，失败只变成一句话。
function dropWork(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    console.log('  临时目录   没清掉（' + (e.code || e.message) + '）—— 不影响产物，' +
      '稍后跑 npm run clean:profiles 收');
  }
}

async function main() {
  if (!fs.existsSync(SRC)) {
    console.error('找不到源文件 ' + path.relative(ROOT, SRC));
    process.exitCode = 1;
    return;
  }

  var manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));
  var version = manifest.version;

  var browser = findBrowser();
  if (!browser) {
    console.error('没找到 Edge 或 Chrome，无法生成 PDF。');
    console.error('（说明书源文件 docs/manual.html 仍然可以用浏览器直接打开）');
    process.exitCode = 1;
    return;
  }

  var raw = fs.readFileSync(SRC, 'utf8');
  var result = stamp(raw, version);
  var srcSha = textSha(raw);
  var stampedSha = textSha(result.html);

  // 临时目录放 %TEMP%：不给 --user-data-dir 会去抢用户正在用的浏览器 profile
  var work = path.join(os.tmpdir(), 'omitone-manual-' + process.pid);
  fs.mkdirSync(work, { recursive: true });
  var tmpHtml = path.join(work, 'manual.html');
  var tmpPdf = path.join(work, 'manual.pdf');
  fs.writeFileSync(tmpHtml, result.html, 'utf8');

  console.log('\nOmitone 说明书生成\n');
  console.log('  浏览器     ' + browser);
  console.log('  版本       ' + version);
  Object.keys(result.counts).forEach(function (k) {
    console.log('  盖入' + k + '  ' + result.counts[k] + ' 处');
  });

  var run = print(browser, tmpHtml, tmpPdf, work);
  // 新版 Edge 的启动器会把打印任务交给后台后立刻返回，PDF 几秒后才落盘。
  // 旧脚本 spawnSync 一回来就查文件，于是退 0 却说“没产出”（2026-11-26 实测）。
  var printed = await waitForPdf(tmpPdf, 30000);

  if (!printed) {
    console.error('\n生成失败：等待 30 秒仍没有产出 PDF。');
    if (run.error) console.error('  ' + run.error.message);
    if (run.stderr) console.error('  ' + String(run.stderr).trim().split('\n').slice(0, 5).join('\n  '));
    dropWork(work);
    process.exitCode = 1;
    return;
  }

  // 先输出到 ASCII 临时路径再改名 —— 避免把中文路径交给浏览器命令行
  fs.copyFileSync(tmpPdf, OUT);
  dropWork(work);

  var info = verify(OUT);
  console.log('  产物       ' + path.basename(OUT) + '  ' + (info.bytes / 1024).toFixed(1) + ' KB');
  console.log('  页数       ' + info.pages);
  console.log('  位图数     ' + info.images + (info.images === 0 ? '（全矢量，缩放印刷不糊）' : ' ← 有图退化成了位图，检查一下'));
  console.log('  字体数     ' + info.fonts);
  console.log('');

  if (info.pages < 5) {
    console.error('页数异常偏少（' + info.pages + ' 页），多半是 HTML 没渲染完就打印了。');
    process.exitCode = 1;
    return;
  }

  // 印刷记录排在页数闸门**之后**：一份连渲染都没渲染完的 PDF 不配上"已对账"的身份。
  // 没有这一份记录，`npm run check` 只能拿时间猜"PDF 是不是印自当前 HTML"，而时间猜不准 ——
  // 先改后印（AGENTS §4 checklist 那个顺序）与先印后改（队列 #192 那一次）在时间轴上同形。
  fs.writeFileSync(RECORD, JSON.stringify({
    at: new Date().toISOString(),
    version: version,
    pages: info.pages,
    srcSha256: srcSha,
    stampedSha256: stampedSha,
    pdfSha256: info.sha256,
    pdfCreated: info.created,
    stamps: result.counts
  }, null, 2) + '\n', 'utf8');

  console.log('  印刷记录   ' + path.relative(ROOT, RECORD).replace(/\\/g, '/') +
    '  src ' + srcSha.slice(0, 12) + ' / pdf ' + String(info.sha256).slice(0, 12) +
    ' / created ' + (info.created || '读不出'));
  console.log('');

  console.log('完成。改内容请改 ' + path.relative(ROOT, SRC).replace(/\\/g, '/') + ' 再跑一次本命令。\n');
}

// `npm run check`「用户入口守卫」那一项要拿同一套摘要口径复算 HTML —— 摘要算法只能有一份，
// 否则两侧算出的 sha 对不上，这条尺就会在"什么都没改"的时候报红（§2 #18 那一族）。
// 顶部的 `main()` 因此挂在 `require.main` 上：被 require 时只交工具，不许真去开浏览器。
module.exports = {
  SRC: SRC,
  OUT: OUT,
  RECORD: RECORD,
  stamp: stamp,
  foldNewlines: foldNewlines,
  textSha: textSha,
  sha256: sha256,
  readPdfCreated: readPdfCreated,
  verify: verify
};

if (require.main === module) {
  main().catch(function (error) {
    console.error('\n生成失败：' + (error && error.message ? error.message : error));
    process.exitCode = 1;
  });
}
