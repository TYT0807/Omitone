#!/usr/bin/env node
/**
 * 工程自检。`npm run check` / `npm test` 的第一段。
 *
 * 覆盖这个项目历史上真正踩过的坑：
 *   - 改完代码忘了同步版本号（manifest / popup.html / content.js 三处）
 *   - manifest 被编辑器写回 UTF-8 BOM，Chrome 能忍但 JSON.parse 会炸
 *   - 往 manifest 里加了文件却没真的创建（或反过来，文件成了死代码）
 *   - 某个 JS 文件被外部编辑器用旧快照覆盖后留下语法错误
 *
 * 不做任何网络请求、不写任何文件，可安全地反复执行。
 */
'use strict';

var fs = require('fs');
var path = require('path');
var vm = require('vm');
var os = require('os');
var spawnSync = require('child_process').spawnSync, sourceFp = (function () { try { return require('./source-fingerprint.js'); } catch (e) { return null; } })();   // 取不到交给第 9 项「尺失效」那一格说话，不许让 require 抛死顶掉整项

var ROOT = path.join(__dirname, '..');

var problems = [];
var warnings = [];
var passed = [];

function rel(p) {
  return path.relative(ROOT, p).replace(/\\/g, '/');
}

// 运行时「出过声的项」账：每一发 pass/fail/warn 顺着调用栈取**最外面**那一枚 `checkXxx` 帧记在谁名下，
// 供第 49 项与执行段的调用点对账。取最外层而不是最近一层：段里的项才叫"一项"，而它内部那些同样叫
// `checkXxx` 的助手（第 15 项里的 `checkMaskShape`、第 14 项里的 `checkBridgeStamp`）不许把声抢到自己名下。
// 认不到帧的单独计数，不许悄悄并进某一名下。
var spokenItems = {};
var spokenVoices = 0;
var spokenAnon = 0;

function _spokenBy() {
  var frames = String((new Error().stack) || '').split('\n');
  var found = '';
  for (var i = 0; i < frames.length; i++) {
    var m = /\bat (check[A-Z][A-Za-z0-9]*)\s*\(/.exec(frames[i]);
    if (m) found = m[1];
  }
  return found;
}

function _bookkeep() {
  var n = _spokenBy();
  spokenVoices++;
  if (n) spokenItems[n] = (spokenItems[n] || 0) + 1;
  else spokenAnon++;
}

function fail(msg) {
  _bookkeep();
  problems.push(msg);
}

function warn(msg) {
  _bookkeep();
  warnings.push(msg);
}

function pass(msg) {
  _bookkeep();
  passed.push(msg);
}

function read(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

function exists(file) {
  return fs.existsSync(path.join(ROOT, file));
}

// ---------------------------------------------------------------------------
// 1. 所有 JS 通过语法编译
// ---------------------------------------------------------------------------
function collectJsFiles() {
  var out = [];
      // scratch 与生成物的排除走 tools/scratch-dirs.js（唯一真源，第 40 项看住它）。
      // src/ 是这里的**额外**排除：src/page/*.js 是 page.js 的**切片**，不是独立的 JS 文件
      // （单独看必然语法错误）。它们由 tools/concat-page.js 拼成根目录的 page.js，
      // 而 page.js 本身就在扫描范围内 —— 所以排掉 src/ 不会漏检任何东西，
      // 只是避免把「片段语法错误」当成真错误刷屏。
      var EXCLUDED_DIRS = require('./scratch-dirs.js').SCRATCH_DIRS.concat(['src']);
      function walk(dir) {
        var base = path.join(ROOT, dir);
        if (!fs.existsSync(base)) return;
        fs.readdirSync(base, { withFileTypes: true }).forEach(function (entry) {
          var relPath = dir ? dir + '/' + entry.name : entry.name;
          if (EXCLUDED_DIRS.indexOf(entry.name) !== -1) return;
          if (entry.isDirectory()) return walk(relPath);
          if (!/\.js$/.test(entry.name)) return;
          out.push(relPath);
        });
      }
  walk('');
  return out;
}

function checkSyntax() {
  var files = collectJsFiles();
  var bad = [];
  files.forEach(function (file) {
    // 源码里可能出现 UTF-8 BOM，vm 会把它当成非法 token，先去干净
    var source = read(file).replace(/^\uFEFF/, '');
    try {
      new vm.Script(source, { filename: file });
    } catch (error) {
      bad.push(rel(file) + ' → ' + (error && error.message ? error.message : error));
    }
  });
  if (bad.length) fail('JS 语法错误:\n      ' + bad.join('\n      '));
  else pass(files.length + ' 个 JS 文件语法通过');
  return files;
}

// ---------------------------------------------------------------------------
// 2. manifest.json 可解析、无 BOM、必填字段齐全
// ---------------------------------------------------------------------------
function checkManifest() {
  var raw = fs.readFileSync(path.join(ROOT, 'manifest.json'));
  if (raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    fail('manifest.json 带 UTF-8 BOM —— 浏览器能加载，但 JSON.parse 会失败（node tools/fix-bom.js 可修）');
  }

  var manifest;
  try {
    manifest = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    fail('manifest.json 解析失败: ' + error.message);
    return null;
  }

  ['manifest_version', 'name', 'version', 'background', 'content_scripts', 'action'].forEach(function (key) {
    if (manifest[key] === undefined) fail('manifest.json 缺少必填字段: ' + key);
  });

  if (manifest.manifest_version !== 3) warn('manifest_version 不是 3，与当前 MV3 代码结构不符');

  pass('manifest.json 解析正常 (v' + manifest.version + ')');
  return manifest;
}

// ---------------------------------------------------------------------------
// 3. manifest 引用的文件都必须真实存在
// ---------------------------------------------------------------------------
/** Classic-worker dependencies resolve against the worker entry URL, not each imported file. */
function collectWorkerScripts(entry) {
  var files = [], issues = [], visited = Object.create(null);
  var base = path.posix.dirname(String(entry || '').replace(/\\/g, '/'));
  function visit(file) {
    if (visited[file]) return;
    visited[file] = true;
    files.push(file);
    if (!exists(file)) { issues.push('Worker 依赖不存在: ' + file); return; }
    if (files.length > 100) { issues.push('Worker 依赖图超过 100 个文件'); return; }
    var source = stripComments(read(file));
    var re = /\b(?:self\.)?importScripts\s*\(([^)]*)\)/g, match;
    while ((match = re.exec(source))) {
      var args = match[1].trim();
      if (!args) continue;
      // Literal-only imports are deliberate: dynamic paths cannot be statically packaged.
      if (!/^(['"])[^'"\\]*\1(?:\s*,\s*(['"])[^'"\\]*\2)*\s*,?$/.test(args)) {
        issues.push(file + ': importScripts 只支持可核对的本地字面量路径');
        continue;
      }
      var literal = /['"]([^'"]*)['"]/g, item;
      while ((item = literal.exec(args))) {
        var name = item[1];
        if (!name || /[:?#%\\]/.test(name) || name.charAt(0) === '/') {
          issues.push(file + ': 非本地 Worker 依赖: ' + name); continue;
        }
        var resolved = path.posix.normalize(path.posix.join(base, name));
        if (resolved === '..' || resolved.indexOf('../') === 0 || !/\.js$/.test(resolved)) {
          issues.push(file + ': Worker 依赖越界或非 JS: ' + name); continue;
        }
        visit(resolved);
      }
    }
  }
  if (entry) visit(entry);
  return { files: files, issues: issues };
}

function checkManifestFiles(manifest) {
  if (!manifest) return;

  var referenced = [];

  var background = manifest.background || {};
  var worker = collectWorkerScripts(background.service_worker);
  referenced = referenced.concat(worker.files);
  worker.issues.forEach(fail);
  // Build whitelist must include worker-only modules too; don't add them to page permissions.
  var buildList = read('tools/build.js').match(/var INCLUDE\s*=\s*\[([\s\S]*?)\];/);
  if (!buildList) fail('打包 INCLUDE 清单不可解析');
  else {
    var includes = (buildList[1].match(/['"][^'"]+['"]/g) || []).map(function (value) { return value.slice(1, -1); });
    worker.files.forEach(function (file) {
      if (!includes.some(function (include) { return file === include || file.indexOf(include + '/') === 0; })) {
        fail('Worker 依赖未纳入打包白名单: ' + file);
      }
    });
  }

  (manifest.content_scripts || []).forEach(function (entry) {
    (entry.js || []).forEach(function (f) { referenced.push(f); });
    (entry.css || []).forEach(function (f) { referenced.push(f); });
  });

  ((manifest.web_accessible_resources || [])[0] || {}).resources &&
    ((manifest.web_accessible_resources || [])[0].resources || []).forEach(function (f) { referenced.push(f); });

  if (manifest.action && manifest.action.default_popup) referenced.push(manifest.action.default_popup);

  Object.keys(manifest.icons || {}).forEach(function (size) { referenced.push(manifest.icons[size]); });
  var actionIcons = (manifest.action && manifest.action.default_icon) || {};
  Object.keys(actionIcons).forEach(function (size) { referenced.push(actionIcons[size]); });

  referenced = Array.from(new Set(referenced));
  // web_accessible_resources 的资源条目支持通配（如 popup/pet*.png）——
  // 逐字 exists() 会把合法的 glob 当成"不存在的文件"。展开成真实文件再验，
  // 顺带保证 glob 至少能匹配到一个文件（写错模式名照样报红）。
  function expandGlob(pattern) {
    if (pattern.indexOf('*') === -1) return exists(pattern) ? [pattern] : [];
    var starAt = pattern.indexOf('*');
    var dir = path.dirname(pattern.slice(0, starAt));
    var prefix = pattern.slice(0, starAt).slice(dir.length + 1);
    var suffix = pattern.slice(starAt + 1);
    var matched = [];
    try {
      fs.readdirSync(path.join(ROOT, dir)).forEach(function (f) {
        if (f.indexOf(prefix) !== 0) return;
        if (suffix && !f.slice(prefix.length).endsWith(suffix)) return;
        matched.push(dir ? dir + '/' + f : f);
      });
    } catch (e) {}
    return matched;
  }
  var missing = [];
  var globTotal = 0;
  referenced.forEach(function (f) {
    if (f.indexOf('*') !== -1) {
      var expanded = expandGlob(f);
      globTotal += expanded.length;
      if (!expanded.length) missing.push(f + '（通配没匹配到任何文件）');
    } else if (!exists(f)) {
      missing.push(f);
    }
  });
  if (missing.length) fail('manifest 引用了不存在的文件: ' + missing.join(', '));
  else pass(referenced.length + ' 个 manifest / Worker 依赖文件全部存在' +
    (globTotal ? '（含通配展开 ' + globTotal + ' 个资源）' : ''));
}

// ---------------------------------------------------------------------------
// 4. 版本号三处一致（manifest.json / popup.html / content.js 品牌位）
// ---------------------------------------------------------------------------
function checkVersionConsistency(manifest) {
  if (!manifest) return;
  var version = manifest.version;
  var mismatch = [];

  if (manifest.name && manifest.name.indexOf(version) === -1) {
    mismatch.push('manifest.name = "' + manifest.name + '"');
  }
  var title = manifest.action && manifest.action.default_title;
  if (title && title.indexOf(version) === -1) {
    mismatch.push('manifest.action.default_title = "' + title + '"');
  }

  try {
    var html = read('popup/popup.html');
    var htmlHits = html.match(/Omitone-(\d+\.\d+\.\d+)/);
    if (!htmlHits) mismatch.push('popup/popup.html 未找到 Omitone-<版本> 标记');
    else if (htmlHits[1] !== version) mismatch.push('popup/popup.html = ' + htmlHits[1]);
    var verMatch = html.match(/<span class="ver">([\d.]+)<\/span>/);
    if (verMatch && verMatch[1] !== version) mismatch.push('popup/popup.html .ver = ' + verMatch[1]);
  } catch (e) {
    mismatch.push('popup/popup.html 读取失败');
  }

  try {
    var content = read('content.js');
    var brand = content.match(/<span class="brand">Omitone ([\d.]+)<\/span>/);
    if (!brand) mismatch.push('content.js 未找到状态面板品牌版本标记');
    else if (brand[1] !== version) mismatch.push('content.js 状态面板 = ' + brand[1]);
  } catch (e) {
    mismatch.push('content.js 读取失败');
  }

  // package.json —— 以前只查 manifest / popup / content 三处，package.json 漏在检查之外。
  // 它是 npm 脚本与发版脚本读的版本号，漂了不会有人发现。
  try {
    var pkg = JSON.parse(read('package.json'));
    if (pkg.version !== version) mismatch.push('package.json = ' + pkg.version);
  } catch (e) {
    mismatch.push('package.json 读取或解析失败');
  }

  // README 顶部的「版本」徽章 —— 它是用户第一眼看到的版本号，
  // 但一直没纳入自检，每发一版都可能忘了改（README 里其他 1.x.y 多是历史对照，不查）。
  try {
    var readme = read('README.md');
    var badge = readme.match(/badge\/版本-(\d+\.\d+\.\d+)-/);
    if (!badge) mismatch.push('README.md 未找到「版本」徽章');
    else if (badge[1] !== version) mismatch.push('README.md 版本徽章 = ' + badge[1]);
  } catch (e) {
    mismatch.push('README.md 读取失败');
  }

  if (mismatch.length) {
    fail('版本号不一致（manifest.version = ' + version + '）:\n      ' + mismatch.join('\n      '));
  } else {
    pass('版本号一致（manifest / popup / content / package.json / README 徽章）: ' + version);
  }
}

// ---------------------------------------------------------------------------
// 5. 唯一真源：提示词与 API 地址构造都不许内联
//
// 这两块历史上都在多处各写过一份，并且真的分叉过：
//   - 提示词曾同时存在于 content.js 与 legacy/background-core.js
//   - API 地址构造曾同时存在于 content.js 与 popup/popup.js，
//     且只有 popup 那份会剥掉用户粘贴时带的引号
// 分叉的后果是"弹窗测试通过、页面回答题失败"这类很难查的现象。
// ---------------------------------------------------------------------------
function checkSingleSources(manifest) {
  var content = read('content.js');
  var popup = read('popup/popup.js');
  var problems = [];

  // content.js 依赖的两个扩展模块必须真的在注入清单里，否则运行期会读成 null
  // （这个坑真踩过：抽走 API 构造函数后忘了加进 manifest）
  var injected = [];
  ((manifest && manifest.content_scripts) || []).forEach(function (entry) {
    (entry.js || []).forEach(function (f) { injected.push(f); });
  });
  if (content.indexOf('OmitoneApiUrl') !== -1 && injected.indexOf('libs/api-url.js') === -1) {
    problems.push('manifest.content_scripts 未注入 libs/api-url.js，但 content.js 依赖它');
  }
  if (content.indexOf('OmitonePrompt') !== -1 && injected.indexOf('libs/prompt.js') === -1) {
    problems.push('manifest.content_scripts 未注入 libs/prompt.js，但 content.js 依赖它');
  }
  if (content.indexOf('OmitoneFontTable') !== -1 && injected.indexOf('libs/font-table.js') === -1) {
    problems.push('manifest.content_scripts 未注入 libs/font-table.js，但 content.js 依赖它');
  }
  if (content.indexOf('OmitoneThinking') !== -1 && injected.indexOf('libs/thinking.js') === -1) {
    problems.push('manifest.content_scripts 未注入 libs/thinking.js，但 content.js 依赖它');
  }

  // 提示词
  [['buildQuestionsText', '提示词应只在 libs/prompt.js'],
   ['buildOutputFormat', '提示词应只在 libs/prompt.js'],
   ['Return format:', '不应内联 "Return format:" 字面量，应改用 PROMPT.buildUserPrompt']
  ].forEach(function (pair) {
    if (content.indexOf(pair[0]) !== -1) problems.push('content.js: ' + pair[1]);
  });
  if (content.indexOf('OmitonePrompt') === -1) {
    problems.push('content.js 未引用 OmitonePrompt，提示词模块可能未接入');
  }

  // API 地址构造
  [['content.js', content], ['popup/popup.js', popup]].forEach(function (pair) {
    var file = pair[0];
    var src = pair[1];
    // 只允许"转发"形态：函数体里应当出现 API_URL.xxx(...)
    ['buildOpenAICompatibleUrl', 'buildClaudeApiUrl', 'buildGeminiApiUrl'].forEach(function (fn) {
      var re = new RegExp('function\\s+' + fn + '\\s*\\([^)]*\\)\\s*\\{[^}]*\\}', 'm');
      var body = src.match(re);
      if (body && body[0].indexOf('API_URL.') === -1) {
        problems.push(file + ': ' + fn + ' 未走 libs/api-url.js（又内联了一份实现）');
      }
    });
  });
  if (content.indexOf('OmitoneApiUrl') === -1) problems.push('content.js 未引用 OmitoneApiUrl');
  if (popup.indexOf('OmitoneApiUrl') === -1) problems.push('popup/popup.js 未引用 OmitoneApiUrl');
  if (read('popup/popup.html').indexOf('libs/api-url.js') === -1) {
    problems.push('popup/popup.html 未加载 libs/api-url.js（弹窗会直接报错）');
  }

  if (problems.length) fail('唯一真源检查未通过:\n      ' + problems.join('\n      '));
  else pass('唯一真源检查通过（libs/prompt.js + libs/api-url.js）');
}

// ---------------------------------------------------------------------------
// 5b. 字形映射表：resources/table.bin 必须与 table.json 完全一致
//
// table.json 是**唯一真源**（可读、可维护，347KB），table.bin 是给运行时用的
// 紧凑二进制（122KB，占扩展体积的大头）。改了一个忘了重新打包，症状是
// "部分题干继续显示乱码"——不报错、不影响启动，非常难查。
// 所以这里逐条比对，而不是只比文件大小。
// ---------------------------------------------------------------------------
function checkFontTable() {
  // 注意 exists() 会再拼一次 ROOT，这里用相对路径传参
  var binRel = 'resources/table.bin';
  var jsonRel = 'resources/table.json';
  if (!exists(jsonRel)) { fail('resources/table.json 缺失（字形映射表的唯一真源）'); return; }
  if (!exists(binRel)) {
    fail('resources/table.bin 缺失 —— 跑 `node tools/table-pack.js --pack` 生成');
    return;
  }
  var result = spawnSync(process.execPath, [path.join(__dirname, 'table-pack.js'), '--verify'],
    { encoding: 'utf8' });
  if (result.status !== 0) {
    // ⚠️ 必须把 `result.error` 一起打出来。否则**spawn 本身失败**（实测本机
    // `spawnSync node.exe → EBUSY`）时，stdout/stderr 都是空的，
    // 报出来就是一句"字形映射表 bin/json 不同步:"后面**什么都没有** ——
    // 看起来像两个文件不一致，实际是两个文件根本没被比较过。
    // 这类"诊断信息把真实原因吞掉"的坑，本项目已经栽过好几次。
    var detail = String((result.stderr || '') + (result.stdout || '')).trim();
    if (!detail && result.error) detail = String(result.error);
    if (!detail) detail = '子进程没有输出（status=' + result.status + ' signal=' + result.signal + '）';
    fail('字形映射表 bin/json 不同步:\n      ' +
      detail.split('\n').join('\n      '));
    return;
  }
  var jsonSize = Math.round(fs.statSync(path.join(ROOT, jsonRel)).size / 1024);
  var binSize = Math.round(fs.statSync(path.join(ROOT, binRel)).size / 1024);
  pass('字形映射表同步（json ' + jsonSize + 'KB → bin ' + binSize + 'KB）');
}

// ---------------------------------------------------------------------------
// 5c. 用户入口守卫：下载直链与说明书
//
// 这两样是**非技术用户唯一的入手路径**。他们在 GitHub 上不会点绿色的 Code 按钮、
// 不会装 Git、也不看 Release 页面长什么样 —— 只会点 README 顶部那个下载链接。
//
// 链接一断，整个项目对他们就是"打不开"，而且**不会报错、不会留日志**，
// 只有用户默默走掉。所以当硬性检查：
//
//   1. 说明书 PDF 必须在**仓库根目录**（放 docs/ 里他们找不到）—— 它现在是
//      "离线 / 转发"入口，**在线**入口是 docs/manual.html（见第 7 条）
//   2. README 必须含指向 releases/latest/download/<固定附件名> 的直链
//   3. README 里所有相对链接指向的本地文件/目录必须真实存在
//   4. 说明书源文件里不许写死带版本号的压缩包名
// ---------------------------------------------------------------------------
var MANUAL_FILE = '使用说明.pdf';
var ZIP_ASSET = 'omitone.zip';

// 门面那一份 README —— 用户口径 2026-11-20「稳定版是我们的门面，树枝那边只为 AI 做事服务」：
// 稳定线上门面 = 工作树这一份（**不许**改成读 HEAD，否则未提交的门面改动量不到，
// 那是一条只会读旧账的尺）；支线上工作树那份是工作笔记，门面只能从 `git show main:README.md` 取。
// 第 5c 项（预览直链附件名形状）与第 34 项（门面该不该有入口）共用这一把尺，免得两处各判各的通道。
function facadeReadme(isExp) {
  if (!isExp) return { text: read('README.md'), from: 'README.md（工作树 = 门面）', why: '' };
  try {
    var gres = spawnSync('git', ['show', 'main:README.md'], {
      encoding: 'utf8', timeout: 15000, cwd: ROOT
    });
    if (gres.error) return { text: null, from: 'main:README.md', why: String(gres.error.code || gres.error.message) };
    if (gres.status !== 0) {
      return { text: null, from: 'main:README.md', why: '退出码 ' + gres.status + '（' +
        String(gres.stderr || '').trim().split(/\r?\n/)[0] + '）' };
    }
    if (!String(gres.stdout || '').trim()) return { text: null, from: 'main:README.md', why: '回包是空的' };
    return { text: String(gres.stdout).replace(/\r\n/g, '\n'), from: 'main:README.md', why: '' };
  } catch (e) { return { text: null, from: 'main:README.md', why: String((e && e.message) || e) }; }
}

/**
 * 门面那一发的**身份**（批次 482 / 队列 #293）：`facadeReadme` 走的是 `git show main:` —— 读的是**本机那枚 ref**，
 * 不是远端。本机 `main` 落后线上时，体积与页数两族都在拿旧门面比新工作树，而此前没有一格出声。
 * 判定住 `tools/audit-facade-ref.js`（七格），本处只管接线：⛔ 在这里 `fetch`、⛔ 替用户同步 `main`。
 * 红**只在本链报一声**（调用点唯一）—— 同一故障两处各报一次，下一轮只会被人删掉其中一条，口径同上面第 6 条。
 */
function facadeStanding(pushProblem, pushWarn) {
  var refMod = null;
  try { refMod = require('./audit-facade-ref.js'); }
  catch (e) {
    pushWarn('门面基准身份那一格没跑成（读不到 tools/audit-facade-ref.js：' + String((e && e.message) || e) +
      '）—— 读不出单独占一格，不许当成"已比过"');
    return null;
  }
  var st = refMod.standing(ROOT);
  (st.problems || []).forEach(function (p) { pushProblem(p); });
  (st.warns || []).forEach(function (w) { pushWarn(w); });
  return st;
}

function checkUserEntryPoints() {
  var problemsHere = [];

  // 1) 说明书在根目录
  if (!exists(MANUAL_FILE)) {
    problemsHere.push('仓库根目录缺少 ' + MANUAL_FILE +
      ' —— 跑 `npm run manual` 生成（README 顶部的下载入口直接指向它，缺了就是死链）');
  } else {
    var manualKb = Math.round(fs.statSync(path.join(ROOT, MANUAL_FILE)).size / 1024);
    if (manualKb < 100) problemsHere.push(MANUAL_FILE + ' 只有 ' + manualKb + 'KB，疑似生成失败的空壳');
  }
  if (exists('docs/Omitone-manual.pdf')) {
    problemsHere.push('docs/Omitone-manual.pdf 还在 —— 说明书已挪到根目录，' +
      '旧文件留着会变成两份各自漂移的说明书');
  }

  var readme = read('README.md');

  // 2) 下载直链
  var zipRe = ZIP_ASSET.replace(/\./g, '\\.');
  if (!new RegExp('releases/latest/download/' + zipRe).test(readme)) {
    problemsHere.push('README.md 里没有 releases/latest/download/' + ZIP_ASSET + ' 直链 —— ' +
      '不懂 GitHub 的人只认这个链接');
  }
  if (/releases\/latest\/download\/omitone-\d/.test(readme)) {
    problemsHere.push('README.md 的下载直链用了带版本号的附件名 —— ' +
      '附件名必须固定为 ' + ZIP_ASSET + '，否则每发一版直链就失效一次');
  }

  // 2b) 预览直链的形状（**门面**上的第二个入口，不管当前在哪条线工作）
  //
  // ⚠️ 这里只钉**形状**，不钉"该不该有"（那归第 34 项按通道判）。理由：
  //    这一条一旦写错，两种错法都不报错 —— 挂到 `/releases/latest` 下面就是 404
  //    （预览附件不在正式版那一版里），复用 `omitone.zip` 这个名字就是把实验版
  //    发到正式口上（`releases/latest/download/omitone.zip` 按**名字**取件）。
  //    前者同学骂作者链接坏了，后者是**所有人静悄悄地换上实验版**，都只有人来反馈才知道。
  // ⚠️ 这一族**两页都要扫**：工作树那份与门面那一份。只扫工作树，在支线上等于
  //    给草稿本查门面的错（main 上写错形状没人管）；只扫门面，支线工作树上真写错了又抓不住。
  var pvShapes = [
    [/releases\/download\/preview\/omitone\.zip/, '写成 releases/download/preview/omitone.zip —— 那是稳定通道的附件名，' +
      '两条通道共用一个名字，正式版那条永久直链就变成给实验版发件'],
    [/releases\/latest\/download\/omitone-preview/, '挂在 /releases/latest 下面 —— 预览附件不在正式版那一版里，点开就是 404']
  ];
  var pvScanTexts = [{ from: 'README.md（工作树）', text: readme }];
  var PV_OK = ['omitone-preview.zip', 'Omitone-manual-preview.pdf'];
  // ⚠️ 提取只取**文件名那一截**的合法字符。上一版的字符类是「除空白和括号引号之外都吃」，
  //    而 README 除了完整直链，还把路径写进反引号小字（`…/preview/omitone-preview.zip`）——
  //    闭引号和全角括号一起进了匹配，切出的尾巴带着那两个字符，**干净文档也报红**。
  //    会误报的守卫和没有守卫一样害人（AGENTS §5），所以这一格配三条对照自己钉住提取器。
  var pvNamesOf = function (text) {
    var out = [], mm, re = /releases\/download\/preview\/([A-Za-z0-9._\-]+)/g;
    while ((mm = re.exec(text))) out.push(mm[1]);
    return out;
  };
  var pvSelf = [
    ['名字写错的完整直链必须被逮住', pvNamesOf('https://git.io/x/releases/download/preview/omitone.zip').join() === 'omitone.zip'],
    ['反引号里的相对路径不许读成名字对不上', pvNamesOf('写在 `releases/download/preview/omitone-preview.zip`）里').join() === 'omitone-preview.zip'],
    ['说明书附件名照旧在许可名单里', pvNamesOf('releases/download/preview/Omitone-manual-preview.pdf').join() === 'Omitone-manual-preview.pdf']
  ];
  var pvSelfBad = pvSelf.filter(function (c) { return c[1] === false; });
  if (pvSelfBad.length) {
    problemsHere.push('预览直链提取器自己的对照格没过：' + pvSelfBad.map(function (c) { return c[0]; }).join(' / ') +
      ' —— 这一闸现在要么抓不住写错的名字，要么会误报');
  }
  // 门面那一页才有人类看得见的下载入口 —— 支线上工作树是工作笔记，只扫它会得到"0 处命中"这种
  // **最坏的绿**（闸没跑却像跑过）。所以这一格与第 34 项同一把尺：按通道取门面文本，两页各扫一遍。
  var pvGate = require('./channel-gate.js');
  var pvIsExp = pvGate.isExperimental(pvGate.readChannelNames().version_name);
  var pvFacade = facadeReadme(pvIsExp);
  // 门面基准的身份只在支线上比（稳定线上门面就是工作树，没有"旧 ref"那一维）—— 批次 482 / 队列 #293
  var facadeStandingRes = pvIsExp ? facadeStanding(function (p) { problemsHere.push(p); }, warn) : null;
  var standingReadout = facadeStandingRes ? '；门面基准 ' + facadeStandingRes.state + '：' + facadeStandingRes.readout : '';
  if (pvFacade.text && pvFacade.text !== readme) pvScanTexts.push({ from: pvFacade.from, text: pvFacade.text });
  pvScanTexts.forEach(function (t) {
    pvShapes.forEach(function (p) {
      if (p[0].test(t.text)) problemsHere.push(t.from + ' 的预览直链' + p[1]);
    });
  });
  var pvLinks = pvFacade.text ? pvNamesOf(pvFacade.text) : [];
  var pvBad = pvFacade.text ? pvLinks.filter(function (u) { return PV_OK.indexOf(u) === -1; }) : [];
  if (pvBad.length) {
    problemsHere.push('门面（' + pvFacade.from + '）的预览直链里有对不上预览附件名的地址：' + pvBad.join(' / ') +
      '（只许 ' + PV_OK.join(' / ') + '）—— 名字写错就是 404，而 README 那一页看不出来');
  }
  if (!pvFacade.text) {
    problemsHere.push('取不回门面那一页（' + pvFacade.why + '）—— 「预览附件名对不对」这一格本轮**根本没跑**，' +
      '别把没跑读成通过（支线上门面只能从 git 取，第 34 项 g 同一发）');
  } else if (!pvLinks.length) {
    // 实验版已按作者口径冻结：不更新、不提供下载渠道。门面上此时**不该**再出现预览直链；
    // 但必须有一句明确的冻结说明，否则「一处都没扫到」和「措辞被改没了」分不开。
    var pvFrozen = pvFacade.text.indexOf('实验版已冻结') >= 0 && pvFacade.text.indexOf('不提供下载渠道') >= 0;
    if (!pvFrozen) {
      problemsHere.push('门面（' + pvFacade.from + '）里一处预览直链都没扫到，也没有「实验版已冻结 / 不提供下载渠道」的说明 —— ' +
        '前者会让「预览附件名对不对」这一闸空跑，后者会让读者以为实验版还能下载');
    }
  }

  // 3) 给人读的文档里的相对链接必须真实存在
  //
  // 只查 README 是不够的：HANDOVER / AGENTS / ARCHITECTURE 之间互相引用很多，
  // 而"重命名了文件却忘了改引用"不会报错、不会有人发现，点开就是 404。
  // 文档链接的死活恰恰是接手的人最先踩到的坑。
  var DOCS = ['README.md', 'HANDOVER.md', 'AGENTS.md', 'ARCHITECTURE.md'];
  var broken = [];
  DOCS.forEach(function (doc) {
    if (!exists(doc)) return;
    var text = read(doc);
    var linkRe = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    var m;
    while ((m = linkRe.exec(text))) {
      var target = m[1];
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.charAt(0) === '#') continue; // 外链 / 页内锚点
      target = target.split('#')[0];
      if (target && !exists(target)) broken.push(doc + ' → ' + target);
    }
  });
  if (broken.length) {
    problemsHere.push('文档里有指向不存在文件的链接（点开就是 404）: ' + broken.join(', '));
  }

  // 3b) README 里的 `<img>` **不许用相对路径**（GitHub 只重写 markdown 图片，不重写 HTML 的）
  //
  // 真实故障：门面两张弹窗截图写成 `<img src="docs/images/popup.png">`。
  // GitHub 的渲染器把 markdown `![]()` 的相对路径改写成 raw 直链，
  // 却**原样留着 HTML `<img src>`** —— 浏览器于是按当前页面地址去拼，
  // 请求打到 `https://github.com/TYT0807/Omitone/blob/main/docs/images/popup.png`，
  // 那是一整张网页而不是 PNG，**图片当场裂掉、什么错都不报**。
  // 上面第 3 条只查"文件在不在仓库里"，它一直是通过的 —— 所以这条单独查**能不能渲染**。
  // 写法只有两种是对的：绝对 raw 直链，或改用 markdown `![alt](路径)` 语法。
  var imgRe = /<img[^>]+src\s*=\s*["']([^"']+)["']/gi;
  var badImg = [];
  var imgM;
  while ((imgM = imgRe.exec(readme))) {
    var src = imgM[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.charAt(0) === '/') continue; // 绝对地址 / 站根路径
    badImg.push(src);
  }
  if (badImg.length) {
    problemsHere.push('README.md 的 HTML <img> 用了相对路径（GitHub 不会重写，页面上就是裂图）: ' +
      badImg.join(', ') + ' —— 改成绝对 raw 直链，或换成 markdown 图片语法');
  }

  // 4) 说明书源文件里不许写死带版本号的压缩包名
  var hardcoded = read('docs/manual.html').match(/omitone-\d+\.\d+\.\d+\.zip/);
  if (hardcoded) {
    problemsHere.push('docs/manual.html 写死了压缩包名 ' + hardcoded[0] + ' —— ' +
      '附件名固定为 ' + ZIP_ASSET + '，写版本号会让说明书一升级就过期');
  }

  // 5) 发布附件名必须是纯 ASCII
  //
  // GitHub 的上传接口会把非 ASCII 附件名**洗成 `default.pdf`**，而且照常返回 201 成功 ——
  // 不报错、不留日志，用户看到的就是 Release 页面上一个叫 default.pdf 的附件。
  // v1.1.2 发布时真踩过（附件 `使用说明.pdf` 落成了 `default.pdf`），
  // 所以在这里静态拦下：**文件可以叫中文名，上传的名字必须是 ASCII**。
  var relSrc = read('tools/github-release.js');
  var assetsBlock = relSrc.match(/var ASSETS = \[[\s\S]*?\];/);
  if (!assetsBlock) {
    problemsHere.push('tools/github-release.js 里找不到 ASSETS 声明 —— ' +
      '附件名守卫读不到目标，请同步这段正则');
  } else {
    var nameRe = /name:\s*'([^']*)'/g;
    var nm;
    while ((nm = nameRe.exec(assetsBlock[0]))) {
      if (/[^\x00-\x7F]/.test(nm[1])) {
        problemsHere.push('发布附件名 "' + nm[1] + '" 含非 ASCII 字符 —— ' +
          'GitHub 会把它洗成 default.pdf，且返回 201 不报错。附件名必须纯 ASCII');
      }
    }
  }


  // 6) 说明书**源文件**里的版本号必须与当前版本一致
  //
  // 为什么单列一条：stamp() 只在生成 PDF 时盖**临时副本**，
  // 源文件 docs/manual.html 不会被改回去 —— 于是它会一直烂着。
  // 实测 1.1.6 时源文件里同时躺着 `1.1.1`（三处）与 `1.1.5`（两处）。
  //
  // 为什么是**真问题**：只要有人直接打开 docs/manual.html
  // （浏览器打开、或将来开 GitHub Pages 当网页版入口），
  // 他看到的就是一份自己写着"版本 1.1.1"的说明书。不报错、不留日志。
  //
  // 判定口径：带历史措辞的引用（「1.1.0 专门修过」）允许保留；
  // 裸的 `版本 x.y.z` / `Omitone-x.y.z` 必须等于当前版本。
  var manualHtml = read('docs/manual.html');
  var manualVer = JSON.parse(read('manifest.json').replace(/^\uFEFF/, '')).version;
  [['版本行', /版本\s+(\d+\.\d+\.\d+)/g], ['品牌名', /Omitone[-\s](\d+\.\d+\.\d+)/g]]
    .forEach(function (pair) {
      var label = pair[0], re = pair[1], m;
      re.lastIndex = 0;
      while ((m = re.exec(manualHtml))) {
        if (m[1] === manualVer) continue;
        var ls = manualHtml.lastIndexOf('\n', m.index) + 1;
        var le = manualHtml.indexOf('\n', m.index);
        var line = manualHtml.slice(ls, le === -1 ? undefined : le);
        // 历史措辞（「1.1.0 专门修过」这类）是正文引用，允许保留
        if (/\d+\.\d+\.\d+\s*(起|已修|专门|新增|时|之前|那时)/.test(line)) continue;
        problemsHere.push('docs/manual.html 第 ' +
          (manualHtml.slice(0, m.index).split('\n').length) + ' 行「' + m[0].trim() +
          '」与当前版本 ' + manualVer + ' 不符 —— ' +
          '直接打开这份源文件的人会看到过期版本号。跑 `npm run manual` 或手工同步');
      }
    });

  // 7) 说明书必须有**双入口**：在线版 + PDF 版
  //
  // 本项目的真实故障：原来只有 `使用说明.pdf` 相对链接，在 GitHub 上会落到
  // `blob/main/使用说明.pdf` —— 代码视图。PDF 走这条路是"赌运气"：
  // GitHub 社区里 `Unable to render code block` 的头号成因是浏览器扩展
  // （暗色模式 / 翻译 / 广告拦截），其次是代理与渲染器超时。用户实测点开就是报错。
  //
  // 所以两条都要有，且各自不赌渲染器：
  //   - 在线版 docs/manual.html：纯 HTML，GitHub 一定显示得出来
  //   - PDF 版 走 Release 附件直链：下载通道，与渲染器完全无关
  //
  // 将来若有人图省事删掉在线入口、只留 PDF，故障会原样复发 —— 且不报错。
  var MANUAL_ONLINE = 'docs/manual.html';
  var MANUAL_PDF_ASSET = 'Omitone-manual.pdf';
  if (!exists(MANUAL_ONLINE)) {
    problemsHere.push('缺少在线说明书 ' + MANUAL_ONLINE +
      ' —— README 顶部的"在线看图解说明书"指向它，缺了就是死链');
  }
  // 在线入口当前走 GitHub Pages（真网页，比 blob 源码视图体验好得多），
  // 但两种写法都认 —— 判据只看"有没有指向说明书的链接目标"：
  //   1) Pages 外链   ](https://<user>.github.io/.../docs/manual.html)
  //   2) 仓库内相对路径 ](docs/manual.html)
  //
  // ⚠️ 别把这里改成"README 里必须出现 docs/manual.html 这个字符串" ——
  // 那会让"只留 Pages 外链"这种完全正确的写法被误判成失败（反向验证抓到过）。
  var hasPagesLink = /\]\(https:\/\/[a-z0-9-]+\.github\.io\/[^)\s]*docs\/manual\.html/i.test(readme);
  var hasRelLink = readme.indexOf('](' + MANUAL_ONLINE + ')') !== -1;
  var hasOnlineEntry = hasPagesLink || hasRelLink;
  if (!hasOnlineEntry) {
    problemsHere.push('README.md 里没有指向在线说明书的入口（' + MANUAL_ONLINE + '）—— ' +
      'Pages 外链或仓库内相对路径都行，但**必须有**。只留 PDF 的话，' +
      'PDF 在 GitHub 上会赌渲染器（报 Unable to render code block）。双入口缺一不可');
  }
  if (readme.indexOf('releases/latest/download/' + MANUAL_PDF_ASSET) === -1) {
    problemsHere.push('README.md 里没有指向 releases/latest/download/' + MANUAL_PDF_ASSET +
      ' 的 PDF 下载入口 —— 走附件通道才不会赌渲染器（附件名必须是纯 ASCII）');
  }

  // 5) 说明书的「四问结构」不许漏
  //
  // 这份说明书的全部价值就在那四问上：读者卡住几乎从来不是"不知道要装扩展"，
  // 而是"不知道自己看到的那一屏算不算对"。所以每一处动手点都必须四问齐全 ——
  // 漏掉"怎样才算对"这一行，读者就只能靠猜，而这是**看不出来**的（页面照样渲染）。
  //
  // 只数总数没用：四问是四行，光看「怎样才算对」出现几次，漏一个也发现不了
  // —— 必须逐个检查每一张表里的四个关键词。
  if (exists(MANUAL_ONLINE)) {
    var man = read(MANUAL_ONLINE);
    var blocks = man.split('class="do"').slice(1);
    if (!blocks.length) {
      problemsHere.push(MANUAL_ONLINE + ' 里一个"四问表"（class="do"）都没有 —— ' +
        '说明书改版时把担架段删了？读者就没法判断"做对了没有"了');
    }
    var FOUR = ['你会看到什么', '点哪里', '怎样才算对', '不对怎么办'];
    blocks.forEach(function (blk, i) {
      var cut = blk.indexOf('</table>');
      var inner = cut >= 0 ? blk.slice(0, cut) : blk;
      var lack = FOUR.filter(function (k) { return inner.indexOf(k) === -1; });
      if (lack.length) {
        problemsHere.push('说明书第 ' + (i + 1) + ' 个四问表缺少：' + lack.join('、') +
          ' —— 四问少一问，读者就只能靠猜（页面不会报错，只能靠这条守卫）');
      }
    });
  }

  // 6) README 写的说明书页数必须与 PDF 实际页数一致
  var pageReadout = '';
  //
  // 这条以前是"等下次有人发现"的：README 长期写着 13 页而 PDF 是 14 页，
  // 后来又写成 14 页而 PDF 变成 20 页。页数会随内容变，**必须机器核对**。
  //
  // ⚠️ 只在 PDF 存在时才查 —— 缺 PDF 那件事上面第 1 条已经报过了，
  //    这里再报一次只会让同一个故障出现两条信息。
  // 形状上的两枚坑（不能拿 `\.pdf\*{0,2}` 起头、固定窗口够不到括号）与批次 467 那四种静默形状
  // 都随判据一起搬进真源 `tools/audit-manual-pages.js`，本处只管接线与打印（队列 #285 / 批次 472）。
  if (exists(MANUAL_FILE)) {
    var pageAudit = require('./audit-manual-pages.js');
    // 门面那一份按通道取：支线上门面 = `git show main:README.md`，稳定线上门面就是工作树那一份，
    // ⛔ 在稳定线上凭空指认 `main:`（那会把读到的工作树写成别人的页）—— 口径同第 8 格体积与第 41 项。
    var pageFp = pageAudit.facadePage(ROOT);
    var pageIsExp = pageFp.withFacade === true;
    var pagePages = [{
      from: 'README.md（工作树）', role: 'worktree', text: readme,
      baseline: pageAudit.realPagesFromFile(ROOT)
    }];
    if (pageFp.page) pagePages.push(pageFp.page);
    var pageRes = pageAudit.auditPages(pagePages, pageIsExp);
    pageRes.problems.forEach(function (p) { problemsHere.push(p); });
    if (pageRes.ok && pageRes.readouts.length) {
      var wtClaims = pageAudit.scan(readme).claims;
      // 绿线证人的句式是历史出口句指着的（HANDOVER 批次 467 那一节），⛔ 为省事改写法
      pageReadout = '，说明书页数 README 第 ' + wtClaims[0].line + ' 行 ' + wtClaims[0].claim + ' 页 = PDF ' +
        pagePages[0].baseline.pages + ' 页；' + pageRes.readouts.slice(1).join(' + ');
    }

    // 6b) 这把尺自己得跑过逐格对照，且格数钉到实跑（批次 458 那一族的口径：加格不回来钉也要响）
    var MANUAL_PAGE_CELLS_MIN = 28;   // 实测 28 格（批次 475 补重印收尾 7 格、批次 488 补门面进收尾 6 格）—— 数是从 `--selftest` 打印那行读回来的，⛔ 手抄
    var pageSelf = spawnSync(process.execPath, [path.join(__dirname, 'audit-manual-pages.js'), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    var pageSelfTxt = String(pageSelf.stdout || '') + String(pageSelf.stderr || '');
    var pageSelfM = pageSelfTxt.match(/自检：(\d+)\s*\/\s*(\d+)\s*格通过/);
    if (pageSelf.error) {
      problemsHere.push('页数对账的逐格对照没跑成：' + String(pageSelf.error.code || pageSelf.error.message));
    } else if (pageSelf.status !== 0 || !pageSelfM) {
      problemsHere.push('页数对账自测退出码 ' + pageSelf.status + '，或那句「自检：N / M 格通过」根本没打印（末行=' +
        JSON.stringify(pageSelfTxt.trim().split(/\r?\n/).pop()) + '）—— 读不出当失败，不当通过');
    } else if (Number(pageSelfM[1]) !== Number(pageSelfM[2])) {
      problemsHere.push('页数对账自测自己报了 ' + pageSelfM[1] + ' / ' + pageSelfM[2] + ' 两数不等，却退出 ' +
        pageSelf.status + ' —— 有格没过还被当成通过');
    } else if (Number(pageSelfM[2]) !== MANUAL_PAGE_CELLS_MIN) {
      problemsHere.push('页数对账的对照格数与地板 ' + MANUAL_PAGE_CELLS_MIN + ' 不符（实跑 ' + pageSelfM[2] +
        '）—— 少了就是有人删格（删掉的那格不会自己喊），多了就是没人回来钉地板，两向都堵');
    }
  }
  // 6c) 门面基准身份这把尺自己得跑过逐格对照，格数同样钉到实跑（批次 482 / 队列 #293，口径同上第 6b）
  var FACADE_REF_CELLS_MIN = 26;   // 实测 26 格（批次 495 / 队列 #306 补了六格「live-remote 那一形必须换 ref 名」，最后一格专盯只有 readout+warns 的 `unknown-direction`；数是从 `--selftest` 打印那行读回来的，⛔ 手抄）
  var refSelf = spawnSync(process.execPath, [path.join(__dirname, 'audit-facade-ref.js'), '--selftest'],
    { encoding: 'utf8', timeout: 60000 });
  var refSelfTxt = String(refSelf.stdout || '') + String(refSelf.stderr || '');
  var refSelfM = refSelfTxt.match(/自检：(\d+)\s*\/\s*(\d+)\s*格通过/);
  if (refSelf.error) {
    problemsHere.push('门面基准身份的逐格对照没跑成：' + String(refSelf.error.code || refSelf.error.message));
  } else if (refSelf.status !== 0 || !refSelfM) {
    problemsHere.push('门面基准身份自测退出码 ' + refSelf.status + '，或那句「自检：N / M 格通过」根本没打印（末行=' +
      JSON.stringify(refSelfTxt.trim().split(/\r?\n/).pop()) + '）—— 读不出当失败，不当通过');
  } else if (Number(refSelfM[1]) !== Number(refSelfM[2])) {
    problemsHere.push('门面基准身份自测自己报了 ' + refSelfM[1] + ' / ' + refSelfM[2] + ' 两数不等，却退出 ' +
      refSelf.status + ' —— 有格没过还被当成通过');
  } else if (Number(refSelfM[2]) !== FACADE_REF_CELLS_MIN) {
    problemsHere.push('门面基准身份的对照格数与地板 ' + FACADE_REF_CELLS_MIN + ' 不符（实跑 ' + refSelfM[2] +
      '）—— 少了就是有人删格，多了就是没人回来钉地板，两向都堵');
  }
  // 7) 说明书**自己**也要能点着下载
  //
  // 这条是补漏：README 有双入口（上面第 4 条盯着），但说明书**正文里一个可点的
  // 下载链接都没有** —— 只写着"打开项目首页，点最上面那个按钮"。
  // 问题在于说明书是会被**单独转发**的：有人把 PDF 或在线版链接发给同学，
  // 对方手里只有这一份文件，上面那句"打开项目首页"就成了空话 —— 他得自己
  // 去搜仓库名。而且这两件事都不会报错，页面照样渲染得好好的。
  //
  // ⚠️ 判据只看"说明书里有没有指向这两个附件直链的 <a href>"，
  //    不要求它出现在封面 —— 放哪儿都行，改版时挪位置不算故障。
  if (exists(MANUAL_ONLINE)) {
    var manLinks = read(MANUAL_ONLINE);
    if (manLinks.indexOf('releases/latest/download/' + ZIP_ASSET) === -1) {
      problemsHere.push(MANUAL_ONLINE + ' 里没有指向 releases/latest/download/' + ZIP_ASSET +
        ' 的下载链接 —— 说明书会被单独转发，对方手里只有这一份，' +
        '没有可点的链接他就只能自己去找仓库');
    }
    if (manLinks.indexOf('releases/latest/download/' + MANUAL_PDF_ASSET) === -1) {
      problemsHere.push(MANUAL_ONLINE + ' 里没有指向 releases/latest/download/' + MANUAL_PDF_ASSET +
        ' 的 PDF 下载链接 —— 同上：单独拿到这份说明书的人应该能就地转存 PDF 版');
    }
  }

  // 8) 体积账本：README 里那些「约 N MB (P%)」必须对着构建出来的 zip 逐条目对得上
  //
  // 这一族以前只能靠人肉 `wc -c` 加心算，实测一批就漂了五格（文档写 3.3 / 2.02 / 1.75 MB，
  // zip 里实际是 3.50 / 2.25 / 1.80）—— 文件语法正常、集成与 e2e 全绿，
  // 只有用户在 GitHub 那一页看得见（§2 #9 那一族"只有人眼能看见"的失败形状）。
  // ⚠️ 真源是 **`dist/*.zip` 的中央目录**，不是磁盘目录：磁盘上躺着不打包的件
  //    （`resources/table.json` 347 KB、各处 README、`src/`），拿磁盘合计会得出另一套"错"数。
  // ⚠️ 缺 zip / 量不出来 / 门面读不到 / 一行表格都没扫到，各自单独占一格（§2 #12），不许压成通过。
  var sizeReadout = '';
  try {
    // 先跑这把尺自己的逐格对照，再拿它量文档 —— 尺坏了，量出来的"对"没有内容
    var sizePath = path.join(__dirname, 'audit-readme-size.js');
    var stRes = spawnSync(process.execPath, [sizePath, '--selftest'], { encoding: 'utf8', timeout: 60000 });
    var stTxt = String(stRes.stdout || '') + String(stRes.stderr || '');
    var stM = stTxt.match(/自检\s*(\d+)\s*\/\s*(\d+)\s*格通过/);
    var SIZE_LEDGER_SELF_MIN_CELLS = 26;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里；批次 469 随挂载夹具 6 格钉到 26）
    if (stRes.error) {
      problemsHere.push('体积账本的逐格对照没跑成：' + String(stRes.error.code || stRes.error.message));
    } else if (!stM) {
      problemsHere.push('体积账本的逐格对照没打印那句「自检 N / M 格」（末行=' +
        JSON.stringify(stTxt.trim().split(/\r?\n/).pop()) + '）—— 读不出当失败，不当通过');
    } else if (stRes.status !== 0) {
      // 退出码非 0 的两种成因分开说：某一格红了要点名是哪一格（要修尺），
      // 中途崩了连格子名单都没交出来才是读不出（§2 #12，不许压成同一格）
      var stFails = stTxt.split(/\r?\n/).filter(function (l) { return /^\[FAIL\]/.test(l); })
        .map(function (l) { return l.split('[FAIL]')[1].split(' → ')[0].trim(); });
      problemsHere.push(stFails.length ?
        '体积账本的逐格对照红在 ' + stFails.join(' / ') + '（绿 ' + stM[1] + ' / ' + stM[2] + ' 格）—— 尺自己坏了，' +
          '它量出来的「对」没有内容（摘掉任意一格，红就点那一格的名）' :
        '体积账本的逐格对照退出码 ' + stRes.status + ' 却没交回任何格子名（末行=' +
          JSON.stringify(stTxt.trim().split(/\r?\n/).pop()) + '）—— 读不出当失败，不许当通过');
    } else if (Number(stM[1]) !== Number(stM[2]) || Number(stM[2]) !== SIZE_LEDGER_SELF_MIN_CELLS) {
      problemsHere.push('体积账本的逐格对照只绿 ' + stM[1] + ' / ' + stM[2] + ' 格（下限 ' + SIZE_LEDGER_SELF_MIN_CELLS + '）—— ' +
        '有格被跳过或被删时，"全绿"这两个字就没有内容；地板比实跑松了同样红（批次 459 钉到实跑）');
    } else {
      var sizeAudit = require('./audit-readme-size.js');
      var sizeAct = sizeAudit.measure();
      if (sizeAct.verdict === 'missing-zip') {
        problemsHere.push('体积账本这一格本轮没跑：没有 ' + sizeAct.zipName +
          ' —— 先 `npm run build`，没有包就没有"用户下载到的字节"这份真源，不许拿磁盘目录顶上');
      } else if (sizeAct.verdict !== 'ok') {
        problemsHere.push('体积账本量不出来：' + sizeAct.verdict + '（读不出单独占一格，不许当成通过）');
      } else {
        var sizeGate = require('./channel-gate.js');
        var sizeExp = sizeGate.isExperimental(sizeGate.readChannelNames().version_name);
        var sizePages = [{ text: readme, from: 'README.md（工作树）' }];
        var sizeFacadeNote = '';
        if (sizeExp) {
          var sizeFacade = facadeReadme(true);
          if (sizeFacade.text === null) {
            problemsHere.push('体积账本没量到门面那一份（' + sizeFacade.why + '）—— 门面是用户默认看到的' +
              '那一页，读不到就单独占一格，不许只量工作树那一份就打印通过');
          } else {
            // 门面写的是**稳定版**的承诺，要量就得拿那一版发出来的字节量（队列 #275）。
            // 旧注释在这里写「由稳定工作树那条 check 自己核」—— 但全仓 grep「稳定工作树」只命中
            // 那句注释自己，`tools/` 里没有任何一条 check 跑过稳定工作树：门面那一格其实零把尺盯着。
            // ⛔ 拿工作树（实验包）的数逐条量门面必然失真：用户从默认入口下到的是稳定包。
            var sizeTruth = require('./audit-release-line-claims.js').readTruth();
            var sizeStableZip = (sizeTruth.stable && sizeTruth.stable.version)
              ? 'omitone-' + sizeTruth.stable.version + '.zip' : '';
            if (!sizeStableZip) {
              warn('门面体积那一格本轮没量到：读不出稳定版版本号（' + (sizeTruth.stableWhy || 'readTruth 没交回 stable') + '）');
              sizeFacadeNote = '；main 门面那一格本轮**没量到**（读不出稳定版版本号）';
            } else {
              var sizeStable = sizeAudit.measure(sizeStableZip);
              if (sizeStable.verdict !== 'ok') {
                // ⛔ 换机没包就红：稳定包的 zip 是发版那一刻的产物，不随仓库走；
                //    读不出单独占一格（写进 warn 与 pass 那行），但不许压成"这一格过了"
                warn('门面体积那一格本轮没量到：' + sizeStable.verdict + '（要 ' + sizeStableZip + '）');
                sizeFacadeNote = '；main 门面那一格本轮**没量到**（' + sizeStable.verdict + ' ' + sizeStableZip + '）';
              } else {
                var sizeFacadeRes = sizeAudit.auditPages(
                  [{ text: sizeFacade.text, from: sizeFacade.from + '（稳定版 ' + sizeTruth.stable.version + ' 承诺）' }], sizeStable);
                sizeFacadeRes.problems.forEach(function (p) { problemsHere.push(p); });
                sizeFacadeNote = '；main 门面另对着 ' + sizeStable.zipName + '（' + sizeStable.entries + ' 个条目）逐格比过 ' +
                  sizeFacadeRes.readouts.join(' + ');
              }
            }
          }
        }
        var sizeRes = sizeAudit.auditPages(sizePages, sizeAct);
        sizeRes.problems.forEach(function (p) { problemsHere.push(p); });
        // 扫到几行、几处承诺必须印出来：措辞被整体改写时扫描会静默变成 0 命中，那是最坏的一种绿（§2 #21）
        sizeReadout = '，体积账本对着 ' + sizeAct.zipName + '（' + sizeAct.entries + ' 个条目 / ' +
          Math.round(sizeAct.zipBytes / 1048576 * 100) / 100 + ' MB）逐格比过 ' + sizeRes.readouts.join(' + ') + sizeFacadeNote;
      }
    }
  } catch (sizeErr) {
    problemsHere.push('体积账本这一格跑挂了：' + String((sizeErr && sizeErr.message) || sizeErr));
  }

  // 9) 说明书 PDF 必须**印自当前这一份** HTML —— 只认打印那一刻写下的记录（队列 #192）
  //
  // 真出过的事：批次 381 修了手册里两枚被界面截掉的按钮名，HTML 进了仓库，PDF 却停在五天前 ——
  // 上面第 6 条核的是**源文件**的版本号，第 6/7 条那两枚核的是 README 抄过去的页数，
  // `npm run release` 只比 PDF 自己的 sha。三道尺全绿，而**用户实际下载的那份 PDF 里名字照旧错着**。
  //
  // ⛔ 为什么不做「抽文本比对」—— 本轮实测的假红面（`.workbuddy/t386-pdfprobe-1fd1c8df.js`）：
  //   pdftotext 抽出的文本（41 枚换页符＝41 页，与记录里的 pages 对上），逐字含口径 **545/2164 段漏 = 25.2%**；
  //   把两边空白全删掉仍有 **6/2164 = 0.3%** 漏。那 6 段逐枚定性，定论那一发是 `.workbuddy/t386-qual3-1fd1c8df.js`
  //   （前两发 qual1／qual2 的方法错了、已被取代），分成两族、**没有一枚是真丢了字**：
  //   ① **四枚是折行吃掉了连字符** —— 版面口径里上一行以 `no-` / `server-says-` / `kimi-` / `compatible-` 收尾、
  //      下一行以断开的后半起头，抽取器按「行尾连字符＝断词」那条通行启发式把连字符吃了；
  //   ② **两枚是邻列表格列串进来** —— `自动识别验证码（和答题开关各自独立）` 中间插进了左邻那一列的「开」。
  //   ⇒ 当聚合尺要么恒红（25.2% 那一档根本没法用），要么挂一张逐串白名单（0.3% 那一档每一枚都是抽取器的锅）——
  //   §5「会误报的守卫和没有守卫一样害人」，所以这条**不比对 PDF 里的字**，只比对印刷记录的身份。
  //
  // ⛔ 为什么也不能只比时间：PDF 自己带着明文 `/CreationDate`（零依赖读得到），但
  //   「先改 HTML 后印 PDF」（AGENTS §4 checklist 那个顺序）与「先印 PDF 后改 HTML」（#192 那次）
  //   在时间轴上是**同一个形状**，拿 CreationDate 比提交时刻或比 mtime 都必然一头误报。
  //   ⇒ 唯一站得住的判据是 `npm run manual` 在打印那一刻自己写下的摘要记录。
  var printReadout = '';
  try {
    var mpdf = require('./manual-pdf.js');
    var REC_FILE = 'docs/manual-print.json';
    if (!exists(MANUAL_FILE)) {
      // 缺 PDF 上面第 1 条已经报过，这里只闭嘴，不再给同一个故障补第二条（§2 同一故障一条信息）
    } else if (!exists(REC_FILE)) {
      problemsHere.push(REC_FILE + ' 不存在 —— 盘上没有"这一份 PDF 印自哪一份 HTML"的凭据，' +
        '手册的新鲜度就没人量过（队列 #192 那一族）。跑一次 `npm run manual` 生成');
    } else {
      var rec = null, recBad = null;
      try { rec = JSON.parse(read(REC_FILE).replace(/^\uFEFF/, '')); } catch (recErr) { recBad = String((recErr && recErr.message) || recErr); }
      var NEED = ['at', 'version', 'pages', 'srcSha256', 'stampedSha256', 'pdfSha256', 'pdfCreated', 'stamps'];
      var lack = rec && typeof rec === 'object'
        ? NEED.filter(function (k) { return rec[k] === undefined || rec[k] === null || rec[k] === ''; })
        : NEED.slice();
      if (!rec || typeof rec !== 'object') {
        problemsHere.push(REC_FILE + ' 读不出 JSON（' + (recBad || '不是对象') + '）—— ' +
          '这条尺没法判，重跑 `npm run manual`');
      } else if (lack.length) {
        problemsHere.push(REC_FILE + ' 缺字段：' + lack.join('、') + ' —— 记录不完整时不许当成"已对账"，' +
          '重跑 `npm run manual`');
      } else {
        // 摘要口径必须与打印那一发**同一个真源**，两侧各写一份会算出两个 sha（§2 #18）
        var nowSrc = mpdf.textSha(manualHtml);
        var nowStamp = mpdf.stamp(manualHtml, manualVer);
        var nowStamped = mpdf.textSha(nowStamp.html);
        var nowPdfSha = mpdf.sha256(fs.readFileSync(path.join(ROOT, MANUAL_FILE)));
        var nowCreated = mpdf.readPdfCreated(fs.readFileSync(path.join(ROOT, MANUAL_FILE)).toString('latin1'));

        if (nowPdfSha !== rec.pdfSha256) {
          problemsHere.push(MANUAL_FILE + ' 的摘要与 ' + REC_FILE + ' 对不上（盘上 ' +
            nowPdfSha.slice(0, 12) + ' ≠ 记录 ' + String(rec.pdfSha256).slice(0, 12) + '）—— ' +
            'PDF 被换过而记录没跟上，或记录是手改的。跑 `npm run manual` 重出成对的一份');
        }
        if (!nowCreated) {
          problemsHere.push(MANUAL_FILE + ' 里读不出 `/CreationDate` —— 没法证明这条记录描述的就是' +
            '这一次打印（**读不出单独占一格，不许读成"已核对"**）。换一份能读出打印时刻的 PDF 或重跑 `npm run manual`');
        } else if (nowCreated !== rec.pdfCreated) {
          problemsHere.push(REC_FILE + ' 说的打印时刻（' + rec.pdfCreated + '）与 PDF 自己带的（' +
            nowCreated + '）不是同一次 —— 记录和产物串了，重跑 `npm run manual`');
        }
        if (nowStamped !== rec.stampedSha256) {
          // 盖完版本那一份对不上。两种成因方向不同，必须分开说（§2 #12）：
          nowSrc === rec.srcSha256
            ? problemsHere.push('docs/manual.html 一个字没改，但 `manifest.json` 升到 ' + manualVer +
              ' 而 ' + MANUAL_FILE + ' 还是按 ' + rec.version + ' 印的 —— 说明书里的版本号是旧的那一枚，跑 `npm run manual`')
            : problemsHere.push(MANUAL_FILE + ' 印的是 ' + (rec.at || '时刻读不出') + ' 那一份 HTML，' +
              '而 docs/manual.html 已经变了（盖完版本后的摘要 ' + String(rec.stampedSha256).slice(0, 12) +
              ' ≠ 现在 ' + nowStamped.slice(0, 12) + '）—— 改过手册没重印，' +
              '用户下载的那份 PDF 里还是旧内容（队列 #192 那一族），跑 `npm run manual` 并把 README 那句页数跟着核一遍');
        } else if (JSON.stringify(nowStamp.counts) !== JSON.stringify(rec.stamps || {})) {
          // 只有两侧内容都对得上时才比这三枚计数：那时唯一的变量就是 `stamp()` 本身。
          // 这才是"钉住那三枚盖入计数"的正确形状 —— 钉**两侧算得一样**，不钉 4/2/0 那三个字面数
          // （字面数是实现细节，手册加一行版本提及就会红，§5 自指空尺那一族）。
          problemsHere.push('`tools/manual-pdf.js` 的盖入计数与记录对不上：现算 ' +
            JSON.stringify(nowStamp.counts) + ' ≠ ' + REC_FILE + ' 里的 ' + JSON.stringify(rec.stamps) +
            ' —— 记录是旧口径 stamp() 写的，重跑 `npm run manual` 让两侧同基准');
        } else {
          printReadout = '，说明书印自 src ' + nowSrc.slice(0, 12) + '（' + rec.pages +
            ' 页 · 印于 ' + rec.at + ' · 盖入 ' + Object.keys(rec.stamps).map(function (k) {
              return k + ' ' + rec.stamps[k];
            }).join('/') + '）';
        }
      }
    }
  } catch (printErr) {
    // 尺自己跑挂 ≠ 手册没问题（§2 #12：拿不到就是拿不到，单独一格）
    problemsHere.push('说明书印刷对账这一格跑挂了：' + String((printErr && printErr.message) || printErr) +
      ' —— 这一格没量到，不许读成通过');
  }

  if (problemsHere.length) fail('用户入口检查未通过:\n      ' + problemsHere.join('\n      '));
  else pass('用户入口完好（根目录 ' + MANUAL_FILE + ' + README 直链 ' + ZIP_ASSET + sizeReadout + printReadout + pageReadout + standingReadout + '）');
}

// ---------------------------------------------------------------------------
// 6. 死代码探测：没人引用的 .js
//
// 一个 JS 文件可以通过五种途径被加载，五种都要认，否则会误报（批次 521 / 队列 #331 补上第五路）：
//   1. manifest.content_scripts[].js —— content.js 及其依赖
//   2. manifest.background.service_worker —— background.js
//   3. manifest.web_accessible_resources —— page.js（运行时动态插入 <script src>）
//   4. 任意 .html 里的 <script src="...">
//   5. 生产 JS 自己拼出来的 <script>：`document.createElement("script")` 之后把
//      `chrome.runtime.getURL("x.js")` 挂到 `.src` 上（懒加载，弹窗只为调试多付那一枚脚本走的就是这一路）。
//      ⚠️ 这一路**只认写全的字符串字面量**：`getURL("popup/" + role.file)` 那种拼接认不出，
//      认不出就**不进装载名单**（§2 #18 绝不猜），代价是那一枚仍会被点名成游离 —— 由人去判，不由尺猜。
// ---------------------------------------------------------------------------
function collectHtmlScriptRefs() {
  var refs = [];
  function walk(dir) {
    var base = path.join(ROOT, dir);
    if (!fs.existsSync(base)) return;
    fs.readdirSync(base, { withFileTypes: true }).forEach(function (entry) {
      if (require('./scratch-dirs.js').isScratch(entry.name)) return;
      var relPath = dir ? dir + '/' + entry.name : entry.name;
      if (entry.isDirectory()) return walk(relPath);
      if (!/\.html$/.test(entry.name)) return;
      var html = read(relPath);
      var re = /<script[^>]*\ssrc\s*=\s*["']([^"']+)["']/gi;
      var m;
      while ((m = re.exec(html))) {
        if (/^https?:|^chrome-extension:/.test(m[1])) continue;
        refs.push(path.posix.normalize(path.posix.join(path.posix.dirname(relPath), m[1])));
      }
    });
  }
  walk('');
  return refs;
}

// 第五路的取证面：扫生产 JS 里 `getURL('...js')` 那枚**字面量**。
// ⛔ 扫 tools/ 与 legacy/ —— 开发期脚本引用运行时文件不等于运行时装载它（§2 #22：命中行数 ≠ 装载次数）。
// ⛔ 拼出来的路径（`getURL("popup/" + f)`）不进名单：认不出交空、绝不猜（§2 #18）。
function collectDynamicScriptRefs(jsFiles) {
  var refs = [];
  (jsFiles || []).forEach(function (file) {
    if (file.indexOf('tools/') === 0 || file.indexOf('legacy/') === 0) return;
    var src = read(file).replace(/^\uFEFF/, '');
    var re = /getURL\(\s*(?:'([^']*)'|"([^"]*)"|`([^`]*)`)\s*\)/g, m;
    while ((m = re.exec(src))) {
      var p = m[1] || m[2] || m[3] || '';
      if (!/\.js$/.test(p) || p.charAt(0) === '/' || p.indexOf('..') !== -1) continue;
      refs.push(path.posix.normalize(p));
    }
  });
  return refs;
}

// ---------------------------------------------------------------------------
// 12. 配置接线守卫（两件事，都属于"配好了却没生效"这一类）
//
// A) 读了就必须有自己的默认值
//    三份默认值（page.js 的 DEFAULT_CONFIG / content.js 的 configs / popup.js 的 DEFAULTS）
//    服务的目的本来就不同，**不该长得一样**：page 是全部运行期开关，popup 只管界面上有的，
//    content 是"配置还没加载时"的兜底。所以"三份键不一致"本身不是 bug ——
//    真正会出事的是：**某个文件读了 configs.X，但它自己的默认值里没有 X。**
//    这时读到的永远是 undefined，开关表现成"打开了也没用"，不报错、不留日志。
//    （实测查出过 popupQuizMaxAttempts / apiConnectionError 两个。）
//
// B) 界面上有的开关，就必须完整接线
//    一个开关要能用，得同时满足三件事：bindToggle 绑上、load() 里读回、保存时写出去。
//    少任何一件，开关就是"看着能点、其实不生效"或"存不住"。
//    ⚠️ 不能用"UI 的 id 就是配置键"来推断 —— 实测 autoMaxRate 的配置键叫
//    autoMaxPlaybackRate，按 id 猜会误报。这里用**变量名**做纽带：
//    bindToggle(els.<id>, () => <VAR> …) 拿到 VAR，再看 VAR 与哪个 config.<KEY> 对应。
//
// C) 界面能存的键，后台策略（libs/runtime-policy.js）必须认
//    A/B 全绿也照样能废掉整张配置表：弹窗保存发的是**一整张补丁**，
//    策略里 `validatePatch` 遇到任何没登记（或值不合法）的键就拒**整张**，
//    于是"一个键没登记"表现成"所有开关都存不住"。
//    （2026-11-12 同学机器实测：slowMachineMode 自 2026-11-10 起没登记，
//    弹窗每次保存都带上它 → 用户点任何一个开关都失败。）
//    这一条拿 DEFAULTS 当"界面可存词汇表"逐键喂给真的 validatePatch，
//    并顺带核对该键在界面上**实际会发出的字面量**（三元分支，如 "on"/"auto"）。
//
// D) 存得住 ≠ 生效：页面会读的键必须真的被 publicConfig(study) 投影出去
//    页面那份 configs 只装得下投影结果，没投影的键页面读到的永远是自己的默认值，
//    症状同样是"打开了也没用"。这一条把 C 的词汇表接着往下游查一层。
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 13. 测试数字守卫：文档里写的场景数必须等于代码里真实的场景数
//
// 这个数字散在六份文档里（含 docs/DEVELOPER.md，批次 376 接进来），全靠手工同步 —— 历史上已经漂过三轮（14 → 18 → 19），
// 每次都要人工找出"哪几份忘了改"。
//
// 场景数是**静态可数**的（browser-e2e.js 里几个 `SCENARIOS.push` 就是几个场景），
// 所以这条能真正守住。断言总数是**运行期**才算出来的（含每场景动态断言），
// 静态守不住，只能靠 e2e 自己打印，这里不查。
//
// ⚠️ CHANGELOG 是历史记录：里面「14 个场景」「18 个场景」都是**当时的事实**，
// 不能拿今天的数字去要求它。所以只查它的「未发布」段，其余整篇跳过。
// ---------------------------------------------------------------------------
function checkTestCounts() {
  var problems = [];
  // ⚠️ 这两个标志必须声明在**所有**用到它们的代码块之前。
  // 踩过：itestChecked 原先声明在集成校验块后面，块里刚置的真被后面的 var 重置回 false ——
  // 症状是明明跑过 itest、守卫却说「集成条数未校验」。
  var assertionsChecked = false;
  var ledgerAt = '', e2eFpNote = '';      // 批次 274（队列 #75）：账本「跑的是哪一份源码」那一格的措辞
  var itestChecked = false, itestFpNote = '';
  var itestPairHits = 0;
  // 批次 354（队列 #153）：worker 那一族的同一条教训 —— 声明必须在校验块之前。
  var workerChecked = false, workerFpNote = '';
  var workerPairHits = 0;
  var selfCheckChecked = false;
  // ⚠️ 同上一条教训：这两格也必须声明在所有用到它的代码块之前（下面「N 场景 / M 项」那一段才置位）。
  var scenePairChecked = false;
  var scenePairHits = 0;

  var src = read('tools/browser-e2e.js');
  var actualScenes = (src.match(/SCENARIOS\.push\(/g) || []).length;
  if (!actualScenes) {
    problems.push('tools/browser-e2e.js 里没数到 SCENARIOS.push —— 守卫失效，请同步这段正则');
  }

  // 取 CHANGELOG 的**最新一段**（第一个二级标题到下一个二级标题之间）。
  // 别写死找「## 未发布」—— 发版时那一段会被改名成 `## 1.2.0 — …`，
  // 写死的话守卫会静默失去覆盖（找不到就当空字符串跳过了）。
  var latest = '';
  try {
    var cl = read('CHANGELOG.md');
    var start = cl.search(/^## /m);
    if (start >= 0) {
      var rest = cl.slice(start + 1);
      var next = rest.indexOf('\n## ');
      latest = next >= 0 ? rest.slice(0, next) : rest;
    }
  } catch (e) {}

  // ⚠️ **历史记录豁免**（2026-11-10 加，代价极高的一次教训）：
  // 这条守卫原先把文档**整文件逐行**核数，于是「新一轮实测项数变多」会逼着
  // 把历轮台账里的旧实测值一起刷新 —— 上一轮就为了绿灯，把 20 多处历史行
  // 整片 610→635，1.2.9 那一行现在写着「集成 106 项 / e2e 635 项」这种
  // **从来没同时存在过的组合**。假记录比旧记录更糟：它会误导下一个接手的人，
  // 而他自己没法分辨。
  //
  // 写法**只有一种**：把 `<!-- 历史计数:start --><!-- 历史计数:end -->` 成对写在
  // **那一行的行尾**，它只豁免**自己这一行**。
  // 为什么不提供"区间式"豁免（start 一行、end 一行）：两个实测踩到的理由 ——
  //   ① 这些历史行是 **markdown 表格行 / 引用块 / 列表续行**，中间插一整行注释会
  //      **打断表格与引用块的结构**（渲染出来就不是那张表了）；
  //   ② 区间式一旦漏写 end，它**下面的所有内容静默脱检**，守卫照样绿灯。
  //      （本轮反向验证就是这么发现我自己的 bug 的：把单行标记误判成区间起点后，
  //       从第一条历史行起整篇 HANDOVER 全部免检，而抹掉标记的注入**照样不报红**。）
  // 半截标记（只有 start 或只有 end）直接报错；把整篇计数全豁免掉也直接报错。
  //
  // 覆盖率没有下降：现行声明（HANDOVER 页首基线、§1 三十秒速览、§9 当前已知未解决、
  // README「本版新增」、AGENTS §1、CHANGELOG 最新段）全在标记之外，照旧逐行硬核。
  var HIST_START = /<!--\s*历史计数:start\s*-->/;
  var HIST_END = /<!--\s*历史计数:end\s*-->/;
  var HIST_COUNT = /(?:e2e|交叉检验|端到端)[^。\n]{0,40}?\d+\**\s*项/;
  function liveOnly(file, text) {
    if (!text) return '';
    var lines = String(text).split(/\r?\n/);
    var out = [];
    lines.forEach(function (line) {
      var s = HIST_START.test(line), e = HIST_END.test(line);
      if (!s && !e) { out.push(line); return; }
      if (s !== e) {
        problems.push(file + ' 有一处「历史计数」标记只写了半截（start=' + s + ' end=' + e + '）：' +
          line.slice(0, 60) + ' —— 只支持**同一行成对**的写法，半截等于没说清豁免哪一行');
        out.push(line);   // 半截时**不豁免**，宁可多报也不静默脱检
        return;
      }
      // 同行成对 = 只豁免这一行
    });
    // **豁免面自证**：原文有计数声明、豁免后一条不剩 → 这条守卫对该文件已等于不存在，必须响。
    var before = lines.filter(function (l) { return HIST_COUNT.test(l); }).length;
    var after = out.filter(function (l) { return HIST_COUNT.test(l); }).length;
    if (before > 0 && after === 0) {
      problems.push(file + ' 的「历史计数」标记把全部 ' + before + ' 条计数声明都豁免了 —— ' +
        '这条守卫对它已经等于不存在；只该给**当时的事实**那一行加标记，现行的基线声明必须留检');
    }
    return out.join('\n');
  }

  var targets = [
    ['AGENTS.md', null],
    ['README.md', null],
    ['tools/README.md', null],
    ['HANDOVER.md', null],
    // 批次 376（队列 #181）：这一页是「怎么跑测试」的门面，此前全仓没有一把尺扫过它
    // （`grep -rn "DEVELOPER" tools/*.js` 曾量回 0 命中），三处手抄计数漂了多久都不响。
    ['docs/DEVELOPER.md', null],
    ['CHANGELOG.md', latest]
  ].map(function (t) {
    var text = t[1];
    if (text === null) { try { text = read(t[0]); } catch (e) { text = ''; } }
    return [t[0], liveOnly(t[0], text)];
  });

  targets.forEach(function (t) {
    var file = t[0], text = t[1];
    if (text === null) {
      try { text = read(file); } catch (e) { return; }
    }
    if (!text) return;
    var re = /(\d+)\s*个场景/g, m;
    while ((m = re.exec(text))) {
      if (Number(m[1]) !== actualScenes) {
        problems.push(file + ' 写的是 ' + m[1] + ' 个场景，代码里实际是 ' + actualScenes + ' 个');
      }
    }
  });

  // ---- 集成测试条数：同样由测试自己落盘（`.workbuddy/itest-counts.json`）----
  // 与上面 e2e 那段同款。**为什么也要守**：改了集成测试条数就得手工同步十几处文档，
  // 漏一处不会有任何提示（1.2.7 那次 77 → 106 就是手工改了 14 处）。
  //
  // ⚠️ 关键词用 `集成`，取它**之后**的第一个 `N 项`。
  // 同一行常同时含「自检 17 项 · 集成 106 项 · e2e 312 项」，
  // 所以不能整行扫数字（那会把自检、e2e 的数字一起误伤 —— 上面那段注释记着这个坑）。
  var itestFile = path.join(ROOT, '.workbuddy', 'itest-counts.json');
  if (fs.existsSync(itestFile)) {
    try {
      var itestCounts = JSON.parse(fs.readFileSync(itestFile, 'utf8'));
      var actualItest = Number(itestCounts.assertions);
      if (actualItest > 0) {
        itestChecked = true;
        targets.forEach(function (t) {
          var file = t[0], text = t[1];
          if (text === null) { try { text = read(file); } catch (e) { return; } }
          if (!text) return;
          text.split(/\r?\n/).forEach(function (line) {
            // ⚠️ 判据是「`集成` 之后**很短一段内**出现数字 + 项」——
            // 不能写成"关键词之后的第一个数字 + 项"：正文里凡是提到"集成"的行
            // （比如「把集成条数 77 → 106 改了一遍…加第 18 项自检」）
            // 都会把那个无关数字当成集成条数（实测被自己的说明文字误报过 3 次）。
            // 6 个字符够覆盖「集成测试（106 项）」这种写法，又够不着下一句的数字。
            // 也不能跨句（`[^。\n]`）—— 计数声明不会跨句。
            // ⚠️ 间隔里**不许出现数字**（`[^。\n\d]`）：否则 `集成 106 项` 会被
            // 拆成"间隔吃掉了 10、数字只匹配到 6"（实测报出「集成 6 项」）。
            var m2 = line.match(/集成[^。\n\d]{0,6}(\d+)\**\s*项/);
            if (!m2) return;
            itestPairHits++;
            var n2 = Number(m2[1]);
            if (n2 !== actualItest) {
              problems.push(file + ' 写的是「集成 ' + n2 + ' 项」，实测是 ' + actualItest + ' 项');
            }
          });
        });
        if (itestPairHits === 0) {
          problems.push('「集成 N 项」这一族一条都没扫到（当前 ' + actualItest + ' 项）—— ' +
            '要么基线写法被整体改写、这条尺已等于不存在，要么数字与「集成」二字被拆到两句说话；' +
            '请把它俩写回同一处且间隔不超过 6 字符（AGENTS §2 #21：会误报的守卫和没有守卫一样害人）');
        }
      }
    } catch (e) {}
  }


  // ---- worker 单测条数：同样由测试自己落盘（`.workbuddy/bg-counts.json`）----
  // 批次 354（队列 #153）：AGENTS §1 那一行里，「集成 N 项」有上面那族盯着、「N 场景 / M 项」有 e2e
  // 那族盯着，**只有 worker 那一枚全仓没有任何尺比过盘** —— 手抄的数漂了不会响，而读它的人拿假基线
  // 判断「这一轮 worker 是不是少跑了」。判据形状逐字照上面「集成」那族，同一件事只许有一种写法（§2 #18）。
  //
  // ⚠️ 关键词 `worker`，间隔封顶 6 字符且中间不许出现数字：整行扫会把同行的「集成 1242 项」读成 worker
  //   条数（§2 #21 同一族）。这一族也是「一处都没扫到就单独说话」那格的下场，见块尾那条红名。
  var bgFile = path.join(ROOT, '.workbuddy', 'bg-counts.json');
  if (fs.existsSync(bgFile)) {
    try {
      var bgCounts = JSON.parse(fs.readFileSync(bgFile, 'utf8'));
      var actualWorker = Number(bgCounts.assertions);
      if (actualWorker > 0) {
        workerChecked = true;
        targets.forEach(function (t) {
          var wfile = t[0], wtext = t[1];
          if (wtext === null) { try { wtext = read(wfile); } catch (e) { return; } }
          if (!wtext) return;
          wtext.split(/\r?\n/).forEach(function (line) {
            var mw = line.match(/worker[^。\n\d]{0,6}(\d+)\**\s*项/i);
            if (!mw) return;
            workerPairHits++;
            var nw = Number(mw[1]);
            if (nw !== actualWorker) {
              problems.push(wfile + ' 写的是「worker ' + nw + ' 项」，worker 单测实测是 ' + actualWorker + ' 项');
            }
          });
        });
        if (workerPairHits === 0) {
          problems.push('「worker N 项」这一族一条都没扫到（当前 ' + actualWorker + ' 项）—— ' +
            '要么那一族的写法被整体改写、这条尺已等于不存在，要么数字与「worker」被拆到两句说话；' +
            '请把它俩写回同一处且间隔不超过 6 字符（AGENTS §2 #21：会误报的守卫和没有守卫一样害人）');
        }
      }
    } catch (e) {}
  }

  // ---- 自检项数：直接数 check.js **执行段**里的 checkXxx() 调用 ----
  //
  // ⚠️ 判据与上面两条**不同**，这里用「`自检` 紧跟着 `数字 + 项`」的**正向匹配**，
  // 而不是"关键词之后的第一个数字"。因为文档里有
  // 「`npm test  # 自检 + 提示词基准 + 集成测试（106 项）`」这种**没有给自检报数**的行 ——
  // "取第一个数字"会把集成条数误当成自检项数。
  //
  // 为什么只数**执行段**：函数定义（`function checkXxx(`）也长得一样，
  // 而执行段里只有调用、没有定义。
  var selfSrc = read('tools/check.js');
  var execAt = selfSrc.indexOf("console.log('\\nOmitone 工程自检");
  // ⚠️ 字符类里**要带数字**：`checkE2eExprParsable`（第 28 项）这个名字含「2」，
  //    旧口径 `[A-Za-z]*` 走到那里就断在 `(` 之前 —— 于是"31 项自检"数出来是 30，
  //    文档里那句「自检 29 项」与注释里最大的编号 30 长期差一格而没人发现。
  //    口径改成"能数到人写的编号"：**声明覆盖的范围与实际走的分支之间的差，不会自己喊出来**（AGENTS §2 #18）。
  var actualChecks = execAt < 0
    ? 0
    : new Set(selfSrc.slice(execAt).match(/\bcheck[A-Z][A-Za-z0-9]*\(/g) || []).size;
  if (actualChecks > 0) {
    selfCheckChecked = true;
    targets.forEach(function (t) {
      var file = t[0], text = t[1];
      if (text === null) { try { text = read(file); } catch (e) { return; } }
      if (!text) return;
      text.split(/\r?\n/).forEach(function (line) {
        var m = line.match(/自检\s*\**\s*(\d+)\s*\**\s*项/);
        if (!m) return;
        if (Number(m[1]) !== actualChecks) {
          problems.push(file + ' 写的是「自检 ' + m[1] + ' 项」，实际 ' + actualChecks + ' 项');
        }
      });
    });
  } else {
    problems.push('自检项数守卫失效：在 tools/check.js 的执行段里没数到 checkXxx() 调用 —— ' +
      '守卫失效比没有守卫更糟，请同步这段正则');
  }

  // 静态数不出来（含每场景动态断言），所以只能由 e2e 自己交出来。
  // 没跑过 e2e 就跳过 —— 不能因为「文件不存在」就判失败。
  var countsFile = path.join(ROOT, '.workbuddy', 'e2e-counts.json');
  if (fs.existsSync(countsFile)) {
    try {
      var counts = JSON.parse(fs.readFileSync(countsFile, 'utf8'));
      var actualAssertions = Number(counts.assertions);
      // 批次 267：写账失败那一格出声后（browser-e2e 不再空 catch），汇报里也要说清
      // 这一次核的是**哪一刻**的账 —— 「断言总数一致」如果对的是旧账，那句话没有内容。
      ledgerAt = String(counts.at || '(账本里没有时刻字段)');
      if (actualAssertions > 0) {
        assertionsChecked = true;
        targets.forEach(function (t) {
          var file = t[0], text = t[1];
          if (text === null) { try { text = read(file); } catch (e) { return; } }
          if (!text) return;
          // 只看「提到了 e2e / 交叉检验 / 端到端」的行 —— 否则会把「集成 52 项」
          // 「自检 13 项」这些别的数字一起误伤
          text.split(/\r?\n/).forEach(function (line) {
            // ⚠️ 只取**关键词之后的第一个**数字。整行扫所有数字会误伤：
            // HANDOVER 有一行同时含「自检 13 项 / 集成 52 项 / 端到端 190 项」，
            // 整行扫会把 13 和 52 也当成 e2e 项数报错（实测踩过）。
            var km = line.search(/e2e|交叉检验|端到端/i);
            if (km === -1) return;
            // `\**` 同下面那段：数字常被加粗（`e2e **312** 项`），
            // 不写会把正则跳到行里下一个数字去。
            var m2 = line.slice(km).match(/(\d+)\**\s*项/);
            if (!m2) return;
            var n2 = Number(m2[1]);
            if (n2 !== actualAssertions && n2 !== Number(counts.scenarios)) {
              problems.push(file + ' 写的是 ' + n2 + ' 项，e2e 实测是 ' + actualAssertions + ' 项');
            }
          });
        });

        // ---- 「N 场景 / M 项」成对声明：M 等于账本当前项数时，N 必须等于代码里的场景数 ----
        //
        // 为什么要这一条（2026-11-18，批次 111）：上面那段场景尺只认 **带「个」的** `N 个场景`，
        // 而公开面写基线用的是不带「个」的那一族（`136 场景 / 1556 项`）。于是加/删一个场景后
        // **那一族一条都不会红** —— 与批次 105 那族「恒绿的尺」同一形状（声明覆盖的范围与实际
        // 走的分支之间的差，不会自己喊出来，AGENTS §2 #18）。
        //
        // ⚠️ **为什么不干脆把尺放宽成 `N 个?场景`**：实测会一次报出 28 条假红，而假红里大半
        //   根本不是在承诺当前基线 —— `402 场景` 是 HTTP 状态码、`104 场景一个都没跑` 是失败现场、
        //   `5 场景` 是定向筛选跑掉的条数、`批次 74 场景内` 是编号、`136 场景` 后面接的是**当时的**项数。
        //   **会误报的守卫和没有守卫一样害人**（AGENTS §5），所以不放宽。
        //
        // 判据因此只做一件事：**看这句话说的是不是"现在"**。同一处并排写的 `M 项` 等于账本当前读数
        // （1556），才认定这句在承诺现行基线，于是要求 `N` 等于代码场景数。历史句写的是
        // `104 场景 / 1280 项`、`136 场景 / 1529 项`，M 对不上就天然出界 —— 既不用给它们贴
        // 「历史计数」标记，也不用把判据改松（口径同 `tools/audit-switch-budget.js` 的"承诺 vs 引述旧数"）。
        //
        // ⚠️ 反面的一条**卫生检查**：若整套文档里一对「与当前项数并排的场景数」都扫不到，这条尺
        //   等于不存在（措辞被整体改写就会静默脱检，那是最坏的一种绿），必须响。
        var pairRe = /(\d{1,4})\s*个?场景\s*[/／]\s*(\d{1,5})\**\s*项/g;
        var pairHits = 0;
        var pairFiles = {};
        targets.forEach(function (t) {
          var file = t[0], text = t[1];
          if (text === null) { try { text = read(file); } catch (e) { return; } }
          if (!text) return;
          text.split(/\r?\n/).forEach(function (line) {
            pairRe.lastIndex = 0;
            var mp;
            while ((mp = pairRe.exec(line)) !== null) {
              if (Number(mp[2]) !== actualAssertions) continue;   // 引述的是别的日子那份账，不算承诺
              pairHits++;
              pairFiles[file] = (pairFiles[file] || 0) + 1;
              if (Number(mp[1]) !== actualScenes) {
                problems.push(file + ' 写的是「' + mp[0] + '」—— 项数对得上当前账本（' + actualAssertions +
                  '），那同一处的场景数就该是代码里的 ' + actualScenes + '，不是 ' + mp[1]);
              }
            }
          });
        });
        scenePairChecked = true;
        scenePairHits = pairHits;
        if (pairHits === 0) {
          problems.push('「N 场景 / M 项」这一族一条都没扫到（当前项数 ' + actualAssertions +
            '）—— 要么基线写法被整体改写、这条尺已等于不存在，要么场景数与项数被拆到两处说话；' +
            '请把它俩并排写回同一处（AGENTS §4：改了承诺的数字，用户看得见的每一页都要跟着改，而且要有闸）');
        }
      }
    } catch (e) {}
  }

  // ---- 批次 274（队列 #75）：这三本账各自「跑的是哪一份源码」（批次 354 起了 worker 那本）----
  // 要拦的是现场那类**假过期**：跑完测试之后又改了 `src/page/` 或文档，本项还在拿上一趟的
  // 读数核文档 —— 于是「文档写 1016、账本写 1016」这句绿证明的是**那份旧源码**，而红出来的
  // 那句听起来像"文档写错了"，真相是账本旧。原先没有任何一格能把这两件事分开。
  // 尺用**内容指纹**不用 mtime：`git checkout`、`npm run concat`、跑测试本身都会碰文件时间
  // （AGENTS §1.05 腿 2 记着同一族教训 —— 只看 mtime 的尺会一直红）。
  // 名单的唯一真源是 tools/source-fingerprint.js，两个写入方与本项都 require 它，
  // 不许各自再抄一份（AGENTS §2 #23：同一件事的基准有两份，早晚会漂）。
  //
  // ⚠️ 五格各占一格，不许压成「对不对」两态（AGENTS §2 #12）：
  //   match      → 不红，ok 行那句升级成「跑的是当前源码」；
  //   stale      → 红：文档核对读的是旧账，点名动了哪几份文件 + 该重跑哪条命令；
  //   no-fp      → **告警** + ok 行改口：盘上那两份账是这批之前那版 runner 写的，
  //                判红会让 `npm test` 在本轮收口之前恒红 —— 而"改判据迁就现场"是错的方向；
  //   fp-error   → 告警：runner 自己算指纹失败（那一发它自己会出声），这里只补一句身份缺失；
  //   unreadable → 红（尺自己失效），不许塌进「账本对得上」；
  //   账本压根不存在／没交出项数 → 沿用 ok 行「还没跑过」那句，不新增红。
  var fpBooks = [
    { label: '集成', file: '.workbuddy/itest-counts.json', runner: 'tools/integration-test.js',
      anchor: "fs.writeFileSync(path.join(ROOT, '.workbuddy', 'itest-counts.json')",
      claims: '「集成 N 项」', rerun: 'node tools/integration-test.js',
      get: function () { return typeof itestCounts === 'undefined' ? null : itestCounts; },
      note: function (n) { itestFpNote = n; } },
    { label: 'e2e', file: '.workbuddy/e2e-counts.json', runner: 'tools/browser-e2e.js',
      anchor: "fs.writeFileSync(path.join(ROOT, '.workbuddy', 'e2e-counts.json')",
      claims: '「N 场景 / M 项」并排承诺与 e2e 实测项数', rerun: 'npm run e2e',
      get: function () { return typeof counts === 'undefined' ? null : counts; },
      note: function (n) { e2eFpNote = n; } },
    { label: 'worker', file: '.workbuddy/bg-counts.json', runner: 'tools/background-test.js',
      anchor: "fs.writeFileSync(path.join(root, '.workbuddy', 'bg-counts.json')",
      claims: '「worker N 项」', rerun: 'node tools/background-test.js',
      get: function () { return typeof bgCounts === 'undefined' ? null : bgCounts; },
      note: function (n) { workerFpNote = n; } },
  ];
  fpBooks.forEach(function (book) {
    var c = null;
    try { c = book.get(); } catch (e) { c = null; }
    if (!c || !(Number(c.assertions) > 0)) return;   // 没跑过 / 读不出 json / 没交出项数：那是「未校验」那一格
    var v = ledgerFpVerdict(book, c);
    if (v.problem) problems.push(v.problem);
    if (v.warning) warn(v.warning);
    book.note(v.note || '');
  });

  // 批次 267：本项的原始 bug 是「写盘抛错被空 catch 吞掉」，而 trap 那一趟只证这一趟 ——
  // 下次有人把 catch 写回空壳，账照样静默不落地。所以这里要一把**常驻尺**，钉行为不钉实现：
  // catch 体非空 + 点名出声 + 把这一趟当失败收口。锚点先剥注释（块里那句说明自己就写着
  // 「计数账」，拿原文比等于把散文当代码 —— AGENTS §5 批次 98 同一族）。
  // 锚点先剥注释（块里那句说明自己就写着「计数账」，拿原文比等于把散文当代码 —— AGENTS §5 批次 98 同一族）。
  // 批次 274（队列 #75）：这一族原先只盯 e2e 那一本，集成那本写盘失败照样静默；两块挪进
  // ledgerBookGuard 各走一次，并补上「写账那一发得带上源码指纹」那一格。
  fpBooks.forEach(function (book) { ledgerBookGuard(book, problems); });
  // 新尺自己的在场对照（模块在不在、自证跑不跑、名单有没有第二份）——
  // 「尺读不到目标就当通过」是这一族最坏的一种绿，AGENTS §2 #22 / §5 同一族。
  ledgerFpRuler(problems);

  var sceneNote = '场景数与代码一致: ' + actualScenes + ' 个' +
    (assertionsChecked ? '；断言总数与 e2e 实测一致（账本时刻 ' + ledgerAt + e2eFpNote + '）' : '（断言总数未校验：还没跑过 e2e，跑一次即可）') +
    // ⚠️ 这一格要说清**扫到几对**：一条都没扫到时上面已经报错，但"扫到 1 对"与"扫到 8 对"
    //    是完全不同的覆盖面 —— 数字印出来，下一次改措辞的人才有东西可对照。
    (scenePairChecked ? '；「N 场景 / M 项」并排承诺 ' + scenePairHits + ' 处逐个与代码同数'
                      : '（并排的场景数未校验：还没跑过 e2e 交账）') +
    (itestChecked ? '；集成条数与实测一致（在检 ' + itestPairHits + ' 处' + itestFpNote + '）'
                      : '（集成条数未校验：还没跑过 itest，跑一次即可）') +
    (workerChecked ? '；worker 条数与实测一致（在检 ' + workerPairHits + ' 处' + workerFpNote + '）'
                      : '（worker 条数未校验：还没跑过 background-test，跑一次即可）') +
    (selfCheckChecked ? '；自检项数与实际一致' : '（自检项数未校验：守卫失效）') +
    '（CHANGELOG 只查最新一段，历史记录不查）';

  if (problems.length) fail('测试数字检查未通过:\n      ' + problems.join('\n      '));
  else pass(sceneNote);
}

// ---------------------------------------------------------------------------
// 批次 274（队列 #75）：计数账本的「跑的是哪一份源码」读数，与这把新尺的在场对照。
//
// ⚠️ 这几个函数写在 checkTestCounts() **之后**，靠函数声明提升在调用点可见
// （本文件早就这样用：stripComments 定义在 :1671、用在它上面那一段）。
// 插在 checkTestCounts 之前会把盘上那些指向本文件的「check.js:行号」指针整体顶移 ——
// 指针是会烂的引用，能不动就不动。
// ---------------------------------------------------------------------------

// 账本指纹的读数：只回 {problem? / warning? / note}。红与告警各走各的出口，
// 「读不出」单独占一格，不许压成「对不对」两态。
function ledgerFpVerdict(book, c) {
  var at = String(c.at || '(账本里没有时刻字段)');
  if (!Object.prototype.hasOwnProperty.call(c, 'fp')) {
    return {
      warning: book.label + '账本不带源码身份（' + at + '）—— 那是这批之前那版 runner 写的账，' +
        book.claims + '只证明与**那份旧源码**相等，证不到「跑的是当前源码」；重跑 `' + book.rerun + '` 一次即可补上（队列 #75）',
      note: '，但那份账没带源码身份，只能当旧账读'
    };
  }
  var want = String(c.fp);
  if (want.length < 8) {
    return {
      warning: book.label + '账本里的 fp 是空/畸形（"' + want.slice(0, 12) + '"，' + at + '）—— runner 那一趟算指纹失败了，' +
        '原因看它自己打印的那句「计数账」告警；这一趟' + book.claims + '同样只能当旧账读（队列 #75）',
      note: '，但那份账的源码身份算不出来，只能当旧账读'
    };
  }
  var now = null, why = '';
  try { now = sourceFp.collect([book.runner]); } catch (e) { why = String((e && e.message) || e); }
  if (!now || !now.fp) {
    return {
      problem: '指纹尺读不出（' + book.label + '）' + (why ? '：' + why : '') + ' —— 这一格不许塌进「账本对得上」：' +
        '没有身份读数时，本项对文档的核对一律只能当旧账（队列 #75）',
      note: '，但源码身份读不出'
    };
  }
  if (now.fp === want) {
    return { note: '，且跑的是当前源码（' + now.count + ' 份摘要对上' +
      (now.missing.length ? '，缺件 ' + now.missing.length + ' 份' : '') + '）' };
  }
  var d = sourceFp.diffParts(c.parts && typeof c.parts === 'object' ? c.parts : null, now.parts);
  var names = d.changed.concat(d.added, d.removed);
  return {
    problem: book.label + '账本比源码旧：这份账（' + at + '）跑的不是当前源码 —— ' +
      (names.length
        ? '动的文件：' + names.slice(0, 6).join(' / ') + (names.length > 6 ? '（共 ' + names.length + ' 份）' : '')
        : '那份账没带逐份摘要，点名不到是哪几份文件') +
      (d.weak && d.weak.length
        ? '；另有 ' + d.weak.length + ' 份的摘要裁得太短（<8 位），那几处只能当线索不是结论'
        : '') +
      '；于是' + book.claims + '核的是旧读数 —— 先重跑 `' + book.rerun + '` 再解读文档那条红名（队列 #75）',
    note: ''
  };
}

// markdown 节标题的**行锚点**：标题必须落在行首才算命中（批次 299 第二张脸，本轮自己撞上的）：
// 台账笔记里原样抄了一遍 `### 0.45 起手工序`，`indexOf` 的首次命中就从 91746 跳到 10264，
// 取证窗切到 48848 字符外的那一大段，真的那一节一个字没被读到 —— 而窗口"取到了内容"，所以话还说得出。
//
// 另一半：节号**后面不许再跟数字** —— `### 1.0` 否则会命中 `### 1.05` 那一行（同族第三张脸，
// 今天靠 §1.0 排在前面才没出事）。命中点是行首、且下一字符不是数字，才算这枚标题。
function mdHeadingAt(text, title) {
  if (!text || !title) return -1;
  var at = text.indexOf(title);
  while (at !== -1) {
    var atLineStart = at === 0 || text.charAt(at - 1) === '\n';
    if (atLineStart && !/\d/.test(text.charAt(at + title.length))) return at;
    at = text.indexOf(title, at + 1);
  }
  return -1;
}

// 从 from 往后找 needle，返回它后面第一个花括号块的**内容**；取不出交 null
// （交空串会被「空 catch」那一格当成真凶，两种成因必须分开）。
function braceBlockAfter(code, from, needle) {
  var hit = code.indexOf(needle, from);
  if (hit === -1) return null;
  var open = code.indexOf('{', hit);
  if (open === -1) return null;
  var depth = 0;
  for (var i = open; i < code.length; i++) {
    var ch = code.charAt(i);
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return code.slice(open + 1, i);
    }
  }
  return null;
}

// 记账块得是「失败会出声」的形状（批次 267），且写账那一发要带上源码身份（批次 274）。
// 钉行为不钉实现；三本账各走一次，读不到目标单独说话，不许当通过。
function ledgerBookGuard(book, probs) {
  var code = '';
  try { code = stripComments(read(book.runner)); } catch (e) {
    probs.push(book.label + ' 记账块的尺读不到 ' + book.runner + '：' + String((e && e.code) || e) +
      ' —— 读不到目标不等于没问题');
    return;
  }
  var at = code.indexOf(book.anchor);
  if (at === -1) {
    probs.push(book.label + ' 记账块的尺失效：' + book.runner + ' 里找不到写 ' +
      book.file.replace('.workbuddy/', '') + ' 那一发 —— 守卫读不到目标就等于没有守卫，请同步锚点');
    return;
  }
  var body = braceBlockAfter(code, at, 'catch (');
  if (body === null) {
    probs.push(book.label + ' 记账块读不出 catch 体（尺失效：锚点之后没有 catch）—— 写账失败必须有自己那一格出口，' +
      '整块被外层兜住时，全绿的一趟没落账而文档核对继续拿旧账');
  } else {
    if (!body.trim()) {
      probs.push(book.label + ' 记账块的 catch 是空的：writeFileSync 抛错会被吞掉，check 第 9 项照旧拿上一份旧账核文档（批次 267 的原始 bug）');
    }
    if (body.indexOf('console.') === -1 || body.indexOf('计数账') === -1) {
      probs.push(book.label + ' 记账块失败时没点名出声（要一句带「计数账」的输出）—— 沉默的旧账比没有账更糟');
    }
    if (body.indexOf('process.exitCode') === -1 && body.indexOf('throw ') === -1) {
      probs.push(book.label + ' 记账块失败时没把这一趟当失败收口（置 process.exitCode 或抛出）—— ' +
        '否则「退出码 0」与「账没写成」会同时成立，收口六件套读不出这一趟废了');
    }
  }
  if (code.indexOf('sourceFp.collect(') === -1) {
    probs.push(book.runner + ' 没调 sourceFp.collect —— 名单的真源是 tools/source-fingerprint.js，' +
      '写入方自己另算一份等于把基准抄成第二份（AGENTS §2 #23）');
  }
  // fp 字段要落在同一发写账之内（取锚点后 1600 字符窗口；那块 json 实际只有 8 行）。
  if (!/[^A-Za-z_]fp\s*:/.test(code.slice(at, at + 1600))) {
    probs.push(book.label + ' 记账块写的那份 json 里没有 fp 字段 —— 没有源码身份，' +
      'check 第 9 项的文档核对只能当旧账读（批次 274，队列 #75）');
  }
}

// 这把新尺自己的在场对照：真源在不在、自证跑不跑、名单有没有第二份定义。
// ⚠️ 格数从模块自己打印的那一行读回来，不在文档里手抄（批次 142 那一族：手抄的格数本身就是一条没人钉的假设）。
function ledgerFpRuler(probs) {
  var modRel = 'tools/source-fingerprint.js';
  if (!fs.existsSync(path.join(ROOT, modRel))) {
    probs.push('指纹真源缺失：' + modRel + ' 不存在 —— 「跑的是哪一份源码」这一格从此恒读不出（这是**尺失效**，不是账本没问题）');
    return;
  }
  var mod = '';
  try { mod = stripComments(read(modRel)); } catch (e) {}
  if (mod.indexOf('LOOSE_FILES') === -1 || mod.indexOf('LOOSE_DIRS') === -1) {
    probs.push('指纹真源里读不到那份名单（LOOSE_FILES / LOOSE_DIRS）—— 正控断了：名单形状改了而本项的对照照旧绿，等于没有对照');
  }
  var run = null, spawnErr = '';
  try {
    run = spawnSync(process.execPath, [path.join(ROOT, modRel), '--selftest'], { encoding: 'utf8', timeout: 60000 });
  } catch (e) { spawnErr = String((e && e.message) || e); }
  var out = String((run && run.stdout) || '');
  var m = out.match(/自证：(\d+)\s*\/\s*(\d+)\s*格通过/);
  var FP_MODULE_SELF_MIN_CELLS = 7;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）；批次 459 钉到实跑（现读 7）
  if (spawnErr || !run || run.error) {
    probs.push('指纹模块自证跑不动：' + (spawnErr || (run && run.error && run.error.message) || '子进程一个字都没交回来') +
      ' —— 读不出当失败，不许当通过');
  } else if (!m) {
    probs.push('指纹模块自证读不出总账行（退出码 ' + (run && run.status) + '）—— 拿「没扫到」当「通过」是最坏的一种绿，请同步这句 needle');
  } else if (run.status !== 0 || Number(m[1]) !== Number(m[2]) || Number(m[2]) !== FP_MODULE_SELF_MIN_CELLS) {
    probs.push('指纹模块自证未全绿：' + m[1] + ' / ' + m[2] + ' 格通过（退出码 ' + run.status + '，格数下限 ' + FP_MODULE_SELF_MIN_CELLS + '，地板已钉到实跑）');
  }
  // 名单只许有一份：**定义**在别的 tools/*.js 里才算第二份（提到这些名字的注释与句子不算 —— 本函数自己就写着）。
  var dup = [];
  try {
    fs.readdirSync(path.join(ROOT, 'tools')).forEach(function (n) {
      if (!/\.js$/.test(n) || n === 'source-fingerprint.js') return;
      var t = '';
      try { t = stripComments(read('tools/' + n)); } catch (e) { return; }
      if (/(?:var|let|const)\s+LOOSE_(?:FILES|DIRS)\s*=/.test(t)) dup.push('tools/' + n);
    });
  } catch (e) {
    probs.push('指纹名单在场对照读不到 tools/ 目录：' + String((e && e.message) || e) + ' —— 这一格读不出时不许当通过');
  }
  if (dup.length) {
    probs.push('指纹名单出现了第二份定义：' + dup.join(' / ') + ' 里也定义了 LOOSE_FILES / LOOSE_DIRS —— ' +
      '写入方与核对方各有一份基准，早晚会漂（AGENTS §2 #23：同一份配置的指纹三处必须用同一个基准）');
  }
}

function checkConfigDefaults() {
  // 运行时注入、不写进默认值对象的键。
  //   pageScope 是 content.js 每次下发的「当前页面属于哪一类场景」
  //   （study / captcha / none），不是用户配置 —— 写进 DEFAULT_CONFIG
  //   反而会被存盘、出现在配置列表里。
  var RUNTIME_INJECTED = { 'page.js': ['pageScope'] };
  var specs = [
    ['page.js', /var DEFAULT_CONFIG = \{/, /\bthis\.configs\.([A-Za-z_][A-Za-z0-9_]*)/g],
    ['content.js', /let configs = \{/, /\bconfigs\.([A-Za-z_][A-Za-z0-9_]*)/g],
    ['popup/popup.js', /const DEFAULTS = \{/, /\bconfig\.([A-Za-z_][A-Za-z0-9_]*)/g]
  ];
  var problems = [];

  specs.forEach(function (spec) {
    var file = spec[0], objRe = spec[1], useRe = spec[2];
    var src = read(file);
    var m = src.match(objRe);
    if (!m) {
      problems.push(file + ' 里找不到默认值对象 —— 守卫读不到目标，请同步这段正则');
      return;
    }
    // 括号配平，取出整个对象字面量
    var i = src.indexOf('{', m.index), depth = 0, end = -1;
    for (var j = i; j < src.length; j++) {
      if (src.charAt(j) === '{') depth++;
      else if (src.charAt(j) === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    var keys = Object.create(null);
    src.slice(i + 1, end).split(/\r?\n/).forEach(function (line) {
      var t = line.trim();
      if (!t || t.indexOf('//') === 0) return;
      var km = t.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:/);
      if (km) keys[km[1]] = true;
    });
    var used = Object.create(null), mm;
    useRe.lastIndex = 0;
    while ((mm = useRe.exec(src))) used[mm[1]] = true;
    var missing = Object.keys(used).filter(function (k) {
      return !keys[k] && (RUNTIME_INJECTED[file] || []).indexOf(k) === -1;
    }).sort();
    if (missing.length) {
      problems.push(file + ' 读了但没有默认值的配置项: ' + missing.join(', ') +
        '（读到的永远是 undefined，开关会表现成「打开了也没用」）');
    }
  });

  // ---- B) 界面上的开关必须完整接线 ----
  try {
    var html = read('popup/popup.html');
    var popupJs = read('popup/popup.js');
    // 视觉调试 API 是维护工具，不能常驻生产弹窗：加载器与文件自身都必须认显式查询参数。
    // 少任何一半，要么调试接口永远在、要么 ?visualDebug=1 也不出来 —— 两种都让下次定位视觉问题变困难。
    try {
      var vdebugSrc = read('popup/visual-debug.js');
      if (popupJs.indexOf('get("visualDebug") === "1"') < 0 ||
          popupJs.indexOf('chrome.runtime.getURL("popup/visual-debug.js")') < 0 ||
          vdebugSrc.indexOf("get('visualDebug') !== '1'") < 0) {
        problems.push('视觉调试 API 的显式开关没接牢（加载器或文件自身少了一处 query 判据）');
      }
    } catch (eVdebug) {
      problems.push('视觉调试 API 文件缺失或读不出（popup/visual-debug.js）');
    }
    var ids = [], mm2, reId = /class="toggle[^"]*"[^>]*id="([^"]+)"/g;
    while ((mm2 = reId.exec(html))) ids.push(mm2[1]);
    if (!ids.length) {
      problems.push('popup/popup.html 里没找到开关 —— 守卫失效，请同步这段正则');
    }
    var PET_LOCAL_TOGGLES = {
      pagePetEnabled: {
        key: 'omitonePagePetMinimal',
        clickNeedle: 'els.pagePetEnabled.addEventListener("click", togglePagePetEnabled)',
        saveNeedle: 'writeLocalFlag("omitonePagePetMinimal", value ? 0 : 1)',
        loadNeedle: 'pagePetEnabledVal = !(r && r.omitonePagePetMinimal)'
      },
      petChatEnabled: {
        key: 'omitonePetChatOn',
        clickNeedle: 'els.petChatEnabled.addEventListener("click", togglePetChatEnabled)',
        saveNeedle: 'writeLocalFlag("omitonePetChatOn", value ? 1 : 0)',
        loadNeedle: 'petChatEnabledVal = !!(r && r.omitonePetChatOn === 1)'
      },
      // 医生主动提醒：默认**关**（问模型那一发按量计费，不许用户看不见时默认烧钱），
      // 所以「缺席/0/false 都算关」，只有 1/true 算开 —— 与上面两枚都不一样，
      // 这正是每个开关各带一份 needle 的理由。
      // pageNeedle 那一格是这一族最贵的一处（批次 130 实测踩过）：**页面侧读回的基准
      // 必须和弹窗写出去的是同一种写法**。原先写成 `=== false`，而弹窗写的是 `0`，
      // `0 === false` 不成立 → 开关关掉、提醒照旧响，界面和日志都不报错。
      petDoctorEnabled: {
        key: 'omitonePetDoctorOn',
        clickNeedle: 'els.petDoctorEnabled.addEventListener("click", togglePetDoctorEnabled)',
        saveNeedle: 'writeLocalFlag("omitonePetDoctorOn", value ? 1 : 0)',
        // 默认改关之后弹窗那一支只认 1/true —— 缺席 = 关，不许再走"算关"的旧尺。
        // ⚠️ 这一格只钉"弹窗那一行长成这样"；**两侧是不是真的同一把尺**由集成层 [27] ⑰
        // 拿五个值（缺席/0/false/1/'0'）分别喂两份读回来的代码比出来，别只靠这里的字面串。
        loadNeedle: 'petDoctorEnabledVal = raw === 1 || raw === true',
        // 批次 183 把这条尺钉的三个字面量搬进了一枚共用助手 `isPetSwitchOn`（同一件事三种来源
        // 只许一种写法，AGENTS §2 #18）。字面串尺跟着改**不许变松**：委派与助手本体两句都要在，
        // 助手哪天被改成 `!!v`（把 0/'0' 也算开）当场红 —— 只认委派那一行就是一次恒绿的尺。
        pageNeedle: [
          'function isDoctorOn(v) { return isPetSwitchOn(v); }',
          'function isPetSwitchOn(v) { return v === 1 || v === true; }'
        ]
      },
      // 联网搜索（批次 183）：付费那一枚，出厂关，且**页面侧那一路（刷课页医生问模型）也要读它**。
      // 缺这一条会怎样：弹窗照旧打勾、开关照旧存盘，而注入页里那一发永远按"没开"拼请求 ——
      // 用户点了开关、钱没多花、话也没搜，一条日志都不留（§2 #12「读不出/没读到」不许塌成"关"）。
      petWebSearchEnabled: {
        key: 'omitonePetWebSearchOn',
        clickNeedle: 'els.petWebSearchEnabled.addEventListener("click", togglePetWebSearchEnabled)',
        saveNeedle: 'writeLocalFlag("omitonePetWebSearchOn", value ? 1 : 0)',
        loadNeedle: 'petWebSearchVal = raw === 1 || raw === true',
        pageNeedle: [
          'function isPetSwitchOn(v) { return v === 1 || v === true; }',
          'isPetSwitchOn(r[PAGE_WEB_SEARCH_KEY])'
        ]
      }
    };
    // 白名单的 id 不走下面的 bindToggle 尺（放在 forEach **之前**——先前放后面，flag 完才过滤，等于没豁免）
    ids = ids.filter(function (id) { return !PET_LOCAL_TOGGLES[id]; });
    ids.forEach(function (id) {
      // 用 bindToggle(els.<id>, () => <VAR> …) 里的变量名做纽带
      var reBind = new RegExp('bindToggle\\(els\\.' + id + '\\b[^,]*,\\s*\\(\\)\\s*=>\\s*([A-Za-z_][A-Za-z0-9_]*)');
      var bm = popupJs.match(reBind);
      if (!bm) {
        problems.push('开关 ' + id + ' 没有 bindToggle 绑定 —— 点了不会有反应');
        return;
      }
      var v = bm[1];
      var reLoad = new RegExp('\\b' + v + '\\s*=\\s*[^;]*config\\.([A-Za-z_][A-Za-z0-9_]*)');
      var lm = popupJs.match(reLoad);
      if (!lm) {
        problems.push('开关 ' + id + '（变量 ' + v + '）在 load() 里没有从 config 读回 —— 重新打开弹窗会显示错误的状态');
        return;
      }
      var key = lm[1];
      var reSave = new RegExp('\\n\\s*' + key + '\\s*:\\s*' + v + '\\b');
      if (!reSave.test(popupJs)) {
        problems.push('开关 ' + id + '（配置键 ' + key + '）保存时没有写出去 —— 改了存不住');
      }
    });

    // 吉祥物本地开关不走主配置：存档一族（收起/聊天）全在 storage.local 的独立键上，
    // 与调度零耦合，页面端有独立监听器即时生效。白名单不是免检 —— 换一把尺按「真接线」核对：
    // 点击/键盘两路都挂上、落盘写的就是她自己的键、打开弹窗从她的键读回。
    // ⚠️ 三个 needle 必须**每个开关各带一份**，不许共用 pagePetEnabled 的形状 ——
    // 两枚开关语义相反：收起是「存 1 = 关」（pagePetEnabled），聊天是「存 1 = 开」（petChatEnabled，
    // 付费功能出厂关）。照抄同一把尺会把第二枚的接线判死；每份 needle 按 popup.js 的现形写死，
    // 少任何一条当场红。开关从 HTML 里摘掉时 ids 里不再出现，这些条照旧对 popup.js 核 ——
    // 界面没了代码还在，同样算失配。
    // 四枚开关的 saveNeedle 钉的是**调用点**（键名 + 值表达式）；真写入在同一条写入口
    // `writeLocalFlag` 里。少了这一条，把助手改成空函数时四个调用点照旧逐字命中、
    // 开关其实一个字节都没写 —— 恒绿的尺比没有尺更贵（AGENTS §5「断言绿有两种」）。
    ['function writeLocalFlag(key, value) {',
      'chrome.storage.local.set({ [key]: value }, () => {',
      'if (err) reject(new Error(err.message || "storage write failed"))'
    ].forEach(function (one) {
      if (popupJs.indexOf(one) < 0) {
        problems.push('四枚本地开关共用的 writeLocalFlag 形状变了（缺：' + one + '）—— 开关会「报保存成功、其实没写」');
      }
    });
    Object.keys(PET_LOCAL_TOGGLES).forEach(function (id) {
      var t = PET_LOCAL_TOGGLES[id];
      if (popupJs.indexOf(t.clickNeedle) < 0 ||
          popupJs.indexOf('els.' + id + '.addEventListener("keydown"') < 0) {
        problems.push('开关 ' + id + ' 没有接上点击/键盘两路 —— 点了不会有反应');
      }
      if (popupJs.indexOf(t.saveNeedle) < 0) {
        problems.push('开关 ' + id + ' 落盘没有写她自己的键 ' + t.key + ' —— 改了存不住');
      }
      if (popupJs.indexOf(t.key + '", (r)') < 0 ||
          popupJs.indexOf(t.loadNeedle) < 0) {
        problems.push('开关 ' + id + ' 打开弹窗没有从 ' + t.key + ' 读回 —— 重开会显示错的状态');
      }
      // pageNeedle：这一枚的存档**页面侧也要读**（弹窗与学习页两份代码各自算一次开关）。
      // 只核弹窗两路 = 半边覆盖：弹窗写 0/1、页面比 === false，界面照常打勾、日志照常响，
      // 一条测试都不红（批次 130 实测）。判据只认「读回的基准写死在这一串里」，
      // 页面源码取不到就当失败 —— 宁可红，不要一声不响地跳过这一格。
      if (t.pageNeedle) {
        var contentJs = '';
        try { contentJs = read('content.js'); } catch (eRead) { contentJs = ''; }
        // 数组 = 这一枚的页面侧写法由**几句共同**成立（委派 + 助手本体那种）；少任何一句都点名，
        // 不许"其中一句在就算过"—— 只认委派那一句，助手被改成 `!!v` 时这把尺恒绿。
        var pnList = Array.isArray(t.pageNeedle) ? t.pageNeedle : [t.pageNeedle];
        if (!contentJs) {
          problems.push('开关 ' + id + ' 声明了页面侧判据，但 content.js 读不到 —— 这一格没验到');
        } else if (contentJs.indexOf(t.key) < 0) {
          problems.push('开关 ' + id + ' 页面侧根本没读 ' + t.key + ' —— 关掉了她照样提醒');
        } else {
          var pnMiss = pnList.filter(function (one) { return contentJs.indexOf(one) < 0; });
          if (pnMiss.length) {
            problems.push('开关 ' + id + ' 页面侧读回的基准和弹窗写出去的不是一套（content.js 里缺 ' +
              pnMiss.length + '/' + pnList.length + ' 句：' + pnMiss.join(' ;; ') + '）—— 关掉开关可能没反应');
          }
        }
      }
    });
  } catch (e) {
    problems.push('开关接线检查自身出错: ' + e.message);
  }

  // ---- C) 界面能存的键，后台策略必须认 ----
  // 同学机器现场（2026-11-12）：弹窗每次都带上 `slowMachineMode:"auto"`，
  // 而 libs/runtime-policy.js 没登记这个键 → `validatePatch` 拒掉**整张补丁** →
  // 症状不是"这一个开关坏了"，而是**任何设置都存不住**（一次保存里的其它改动一起被吞）。
  // B) 管的是"界面 ↔ popup.js 接线"，接得上却登记漏了照样全废 —— 所以这一条独立存在。
  try {
    var POLICY = require(path.join(ROOT, 'libs', 'runtime-policy.js'));
    var popupSrc = read('popup/popup.js');
    var popupDefaults = literalMap(popupSrc, /const DEFAULTS = \{/);
    if (!Object.keys(popupDefaults).length) {
      problems.push('popup/popup.js 里没读到 DEFAULTS —— 守卫失效，请同步这段正则');
    }
    var rejected = [];
    Object.keys(popupDefaults).forEach(function (key) {
      // 默认值本身必须能存（DEFAULTS 是"恢复默认"整张写回去的内容）
      var v = sampleLiteral(popupDefaults[key]);
      var bad = null;
      if (v === undefined) {
        bad = '取不到样本值「' + popupDefaults[key] + '」，守卫无法判定 —— 请把它写成字面量';
      } else if (!POLICY.validatePatch(mkPatch(key, v), 'popup').success) {
        bad = '策略不认这个键/值（存下去会被整张补丁拒绝）';
      }
      // 再看这个键在界面上**实际会发出去**的其它字面量（三元分支等）——
      // 只认引号串和纯数字，长表达式一律跳过，避免把 .slice(0, 300) 里的 300 当成值。
      if (!bad) {
        var reLine = new RegExp('^[ \\t]*' + key + '[ \\t]*:[ \\t]*(.*)$', 'gm');
        var lm3, seen = Object.create(null);
        while ((lm3 = reLine.exec(popupSrc))) {
          var expr = lm3[1];
          if (expr.length > 120) continue;
          var cands = [];
          var pure = expr.replace(/,$/, '').trim();
          if (/^-?[\d.]+$/.test(pure)) cands.push(Number(pure));
          // 只在"界面自己会在几个字面量里挑一个"（三元）时收集分支值 ——
          // 否则 els 表里 `apiUrl: document.getElementById("apiUrl")` 这种行，
          // 会把**元素 id**当成要保存的值来验，报出一屏假红。
          else if (expr.indexOf('?') !== -1 && expr.indexOf('getElementById') === -1) {
            var qm, reQ = /"([^"]*)"|'([^']*)'/g;
            while ((qm = reQ.exec(expr))) cands.push(qm[1] !== undefined ? qm[1] : qm[2]);
          }
          cands.forEach(function (c) {
            var sig = typeof c + ':' + c;
            if (seen[sig]) return;
            seen[sig] = true;
            if (!POLICY.validatePatch(mkPatch(key, c), 'popup').success) {
              bad = '界面会发出的值 ' + JSON.stringify(c) + ' 被策略拒掉（存下去会连带整张补丁一起失败）';
            }
          });
          if (bad) break;
        }
      }
      if (bad) rejected.push(key + '（' + bad + '）');
    });
    if (rejected.length) {
      problems.push('界面存得出去、但策略不认的配置项: ' + rejected.join(', ') +
        '\n      —— 一个没登记在 libs/runtime-policy.js 里的键，会让**所有**设置一起存不住' +
        '（用户看到的是"点哪个开关都保存失败"），不是只有它自己坏');
    }

    // ---- D) 界面存得下、页面却要读的键，必须真的投影给页面 ----
    // C 通过只说明"存得住"。存住之后还要能被 `publicConfig(config,'study')` 带到页面，
    // 否则页面读到的永远是它自己那份默认值 —— 开关一样"打开了也没用"。
    // （实测：slowMachineMode 存得住之后仍然不生效，就是因为没进 runtimeFields。）
    // ⚠️ 页面读配置不全走 `this.configs.X`：慢机开关是在 perfFactor() 里
    // `var cfg = window._xxtApp && window._xxtApp.configs; cfg.slowMachineMode` 读的。
    // 只按 `this.configs.` 找会漏掉这一族（反向验证实测：注入"没进 runtimeFields"照样绿）。
    // 所以别名从源码现推：`var <名字> = ….configs;` 这种收尾才算数，
    // 免得把 `var max = configs.visionMax…` 这类**取值**的变量名误当成别名。
    var pageSrc = read('page.js');
    var readNames = ['configs'];
    var am, aliasRe = /\b(?:var|let|const)\s+([\w$]+)\s*=\s*[^;]*?\.configs\s*;/g;
    while ((am = aliasRe.exec(pageSrc))) {
      if (readNames.indexOf(am[1]) === -1) readNames.push(am[1]);
    }
    var notProjected = Object.keys(popupDefaults).filter(function (key) {
      return new RegExp('\\b(?:' + readNames.map(function (n) {
        return n.replace(/[$]/g, '\\$&');
      }).join('|') + ')\\.' + key + '\\b').test(pageSrc) &&
        !Object.prototype.hasOwnProperty.call(
          POLICY.publicConfig(mkConfigSample(popupDefaults), 'study'), key);
    }).sort();
    if (notProjected.length) {
      problems.push('页面会读、但 publicConfig(study) 不投影的配置项: ' + notProjected.join(', ') +
        '\n      —— 存进去了却送不到页面，开关表现成「打开了也没用」；' +
        '要它生效就加进 runtime-policy.js 的 runtimeFields（能到页面 = 页面脚本看得见，' +
        '带密钥或服务商原话的字段绝对不要投影）');
    }
  } catch (e) {
    problems.push('配置策略守卫自身出错: ' + e.message);
  }

  if (problems.length) fail('配置接线检查未通过:\n      ' + problems.join('\n      '));
  else pass('配置接线完整（默认值齐全 · 界面开关的绑定/读取/保存三件齐全 · 策略认键且投影到页面）');
}

// 取出源码里某个对象字面量的「键 → 冒号后面那段原文（第一行）」，只认顶层键。
// 用于 C/D：这里要的是"界面会存出去什么"，不是运行时求值。
function literalMap(src, anchorRe) {
  var m = src.match(anchorRe);
  var result = Object.create(null);
  if (!m) return result;
  var i = src.indexOf('{', m.index), depth = 0, end = -1;
  for (var j = i; j < src.length; j++) {
    if (src.charAt(j) === '{') depth++;
    else if (src.charAt(j) === '}') { depth--; if (depth === 0) { end = j; break; } }
  }
  if (end < 0) return result;
  src.slice(i + 1, end).split(/\r?\n/).forEach(function (line) {
    var t = line.trim();
    if (!t || t.indexOf('//') === 0) return;
    var km = t.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/);
    if (km) result[km[1]] = km[2];
  });
  return result;
}

// 把字面量文本转成 JS 值。认不出的一律返回 undefined（守卫会点名"取不到样本"，
// 不会静默放过 —— 静默跳过的守卫等于没有守卫）。
function sampleLiteral(text) {
  var t = String(text || '').replace(/,$/, '').trim();
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (/^-?[\d.]+$/.test(t)) return Number(t);
  var q = t.match(/^"([^"]*)"$/) || t.match(/^'([^']*)'$/);
  if (q) return q[1];
  return undefined;
}

function mkPatch(key, value) {
  var patch = {};
  patch[key] = value;
  return patch;
}

// publicConfig 的输入：整份界面默认值 + 一个非空 apiKey（hasApiKey 需要它才为 true）。
function mkConfigSample(defaults) {
  var cfg = {};
  Object.keys(defaults).forEach(function (key) {
    var v = sampleLiteral(defaults[key]);
    if (v !== undefined) cfg[key] = v;
  });
  cfg.apiKey = 'sample-key';
  return cfg;
}

function checkDeadFiles(jsFiles, manifest) {
  var loaded = [];
  if (manifest) {
    (manifest.content_scripts || []).forEach(function (e) {
      (e.js || []).forEach(function (f) { loaded.push(f); });
    });
    if (manifest.background && manifest.background.service_worker) {
      loaded = loaded.concat(collectWorkerScripts(manifest.background.service_worker).files);
    }
    (manifest.web_accessible_resources || []).forEach(function (entry) {
      (entry.resources || []).forEach(function (f) {
        if (/\.js$/.test(f)) loaded.push(f);
      });
    });
  }
  collectHtmlScriptRefs().forEach(function (f) { loaded.push(f); });
  var dyn = collectDynamicScriptRefs(jsFiles);
  dyn.forEach(function (f) { loaded.push(f); });

  var dead = jsFiles.filter(function (file) {
    if (file.indexOf('tools/') === 0) return false;
    if (file.indexOf('legacy/') === 0) return false;
    return loaded.indexOf(file) === -1;
  });

  if (dead.length) {
    warn('以下 JS 文件未通过五种途径里的任何一种加载，确认是否为死代码: ' + dead.join(', ') +
      '（动态装载那一路本轮扫到 ' + dyn.length + ' 枚字面量引用）');
  } else {
    pass('无游离 JS 文件（tools/ 与 legacy/ 为开发期目录，不计入；动态装载那一路扫到 ' + dyn.length + ' 枚字面量引用）');
  }
  // 第五路自己那一格（§5 空尺禁令）：扫得到东西才算这一路在用。扫到 0 枚**单独说话**，
  // 不许塌进上面那句「无游离 JS 文件」—— 那会把「尺瞎了」读成「这个项目没有懒加载」（§2 #20）。
  if (!dyn.length) warn('动态装载那一路（第五路）这一轮一枚字面量引用都没扫到 —— 两种成因分不开：' +
    '项目里真没有懒加载，或者写法换了让尺认不出（`getURL` 改名／字面量不再以 .js 结尾）。' +
    '⛔ 拿上一句「无游离 JS 文件」当这一路的证人');
}

// ---------------------------------------------------------------------------
// 7. 编码损坏探测（告警级）
//
// 这个项目出现过把 UTF-8 字节按 GBK 解码后写回源码的事故，
// 例如 `选项` 变成 `閫夐」`，导致正则永远匹配不上、功能静默失效。
// 这类字符肉眼极易漏看，所以单独扫一遍。
//
// 判定方式：在非注释行里找"几乎只出现在乱码里"的字符。
// 只报警告不报错 —— 引文里出现生僻字是可能的，需要人来判断。
// 注释行被排除，因为解释这类事故的注释本身就要写出乱码字符。
// ---------------------------------------------------------------------------
var MOJIBAKE_CHARS = '閫夐鐨勬槸涓浜嗗湪鏈夎繖涔堝彲浠ヤ负鎴戜綘浠栧ス锛鐢鐩鍙鍚鍜鍦璁粯搴鐜潵鍒鏂鏃閿欏鐣珮';

function isCommentLine(line) {
  var t = line.trim();
  return t.indexOf('//') === 0 || t.indexOf('*') === 0 || t.indexOf('/*') === 0;
}

function checkEncodingDamage(jsFiles) {
  var hits = [];
  jsFiles.forEach(function (file) {
    if (file.indexOf('tools/') === 0) return; // 工具脚本自己会写出这些字符做说明
    var lines = read(file).split('\n');
    lines.forEach(function (line, i) {
      if (isCommentLine(line)) return;
      for (var k = 0; k < MOJIBAKE_CHARS.length; k++) {
        if (line.indexOf(MOJIBAKE_CHARS[k]) !== -1) {
          hits.push(rel(path.join(ROOT, file)) + ':' + (i + 1) + ' 含可疑乱码字符 "' + MOJIBAKE_CHARS[k] + '"');
          return;
        }
      }
    });
  });

  if (hits.length) {
    warn('疑似 GBK 乱码残留（请人工确认，注释行已排除）:\n      ' + hits.join('\n      '));
  } else {
    pass('无编码损坏迹象');
  }
}

// ---------------------------------------------------------------------------
// 7. 未定义方法调用（幽灵调用）
//
// 这个项目真实发生过：早前一轮"清理调试代码"删掉了 `_diagnoseBlockedPage`，
// 但**调用点没删**，于是 `_checkCaptchaDialog()` 在没有验证码时每次都会抛
// TypeError。4 处调用点里只有 1 处包了 try/catch，另外 3 处直接把链路打断，
// 表现为"验证码功能整体失灵"。
//
// 这里做一次粗粒度但有效的静态检查：把所有 `this._x(` / `app._x(` / `self._x(`
// 的调用名收集起来，和文件里定义的方法名对一遍，缺的就报出来。
// 只查 `_` 开头的方法 —— 它们占绝大多数，且不会和 DOM/库函数混淆，误报极低。
// ---------------------------------------------------------------------------
/**
 * 去掉注释后再做标识符扫描。
 *
 * 必要：注释里天然会提到方法名（比如"这里原本调用 _foo()"），
 * 不剥注释就会把这些说明当成真实调用，产生误报。
 *
 * 真源是 `tools/strip-comments.js`（批次 332 / 队列 #134）—— 本仓库原先有 9 份互不相同的实现，
 * 这一把是最松的那份：`[^:]` 守卫只挡得住网址，挡不住正则字面量里的 `\/` 紧挨 `/`，
 * `page.js` 有四行**真代码**被它抹平（取证 `.workbuddy/pagejs332-1fd1c8df.log`）。
 * 真源取不到时退回旧口径**并把这一格说出去**（第 45 项拿它判红，不许静默脱检）。
 */
var commentStrip = (function () { try { return require('./strip-comments.js'); } catch (e) { return null; } })();
var commentStripFallback = false;
function stripComments(source) {
  if (commentStrip) return commentStrip.strip(source);
  commentStripFallback = true;
  var out = String(source).replace(/\/\*[\s\S]*?\*\//g, function (m) {
    return m.replace(/[^\n]/g, ' ');
  });
  return out.replace(/(^|[^:])\/\/[^\n]*/g, function (m, prefix) {
    return prefix + new Array(m.length - prefix.length + 1).join(' ');
  });
}

/**
 * 接线族针脚专用的一面（批次 476 / 队列 #287）：只问「有效行里那一发还在不在」。
 *
 * 队列 #280 把挂载问句硬化成「剥注释 + 形状 + 邻接窗」，批次 469 只收了「调用点」那一族，其余拿
 * **另一份文件的源码**当证人的针脚照旧在裸面上问「这串字在场吗」。本轮现场反例（四枚都量回过，
 * 证件 `.workbuddy/probe287-1fd1c8df.log`）：把守卫那一句写成等价形、原句留在注释里，接线那一格
 * 一句没提；把取证件那一发整行注释掉，第 43 项照样绿 —— 那一整维就地失效而没人出声。
 * ⛔ 不许扩到字样对账：本文件「用法头有没有提条子里那句 claimedAt=」那一格证的**就是注释**，
 * 把三味药抄过去等于把那几格判据抽空。名单由第 45 项那一格点名钉，剥注释仍只有真源那一份。
 */
function wiringFace(text) {
  return stripComments(String(text == null ? '' : text));
}

function checkUndefinedMethods(jsFiles) {
  var targets = ['page.js', 'content.js'];
  var problemsPerFile = [];

  targets.forEach(function (file) {
    if (jsFiles.indexOf(file) === -1) return;
    var source = stripComments(read(file));

    // 定义：形如 `    _name: function (…)` / `    _name: async function`
    var defined = Object.create(null);
    var defRe = /^\s{2,}(_?[A-Za-z$][\w$]*)\s*:\s*(?:async\s+)?function/gm;
    var m;
    while ((m = defRe.exec(source))) defined[m[1]] = true;

    // 调用：this._x( / app._x( / self._x( / window._xxtApp._x(
    var called = Object.create(null);
    var callRe = /(?:this|app|self|window\._xxtApp)\.(_[A-Za-z$][\w$]*)\s*\(/g;
    while ((m = callRe.exec(source))) {
      if (!called[m[1]]) called[m[1]] = 0;
      called[m[1]]++;
    }

    var missing = Object.keys(called).filter(function (name) {
      return !defined[name] && !defined[name.slice(1)]; // 也接受不带下划线的同名定义
    });
    if (missing.length) {
      problemsPerFile.push(file + ' 调用了未定义的方法: ' +
        missing.map(function (n) { return n + '() ×' + called[n]; }).join(', '));
    }
  });

  if (problemsPerFile.length) fail(problemsPerFile.join('\n      '));
  else pass('无未定义方法调用（幽灵调用检查）');
}

// ---------------------------------------------------------------------------
// 8. 死方法探测（告警级）
//
// 定义在 page.js / content.js 里、但全项目找不到任何 `._name(` 调用的方法。
// 只查 `_` 开头的方法：它们是内部的、不会被外部协议按名字调用。
//
// 为什么只报警告不报错：page.js 里确实存在"由事件/消息按名字触发"的入口
// （如 window.xxtAI 暴露的几个），以及少量保留给排错用的方法。
// 但绝大多数命中项都是真正的历史遗留，值得清掉。
// ---------------------------------------------------------------------------
function checkDeadMethods(jsFiles) {
  var targets = ['page.js', 'content.js'];
  // 这些是按名字被外部调用的入口/钩子，不算死代码
  var ALLOW = {
    _extractQuestions: true, _handleQuiz: true, _runTick: true, _tick: true,
    _checkVideoStatus: true, _backgroundCaptchaTick: true, _runDiscussionMode: true,
    _runStandaloneCaptchaMode: true, _handleVideoEnded: true, _handleVideoLoaded: true,
    _handleVideoPlay: true, _handleVideoPause: true, _handleVideoRateChange: true,
    _handleMediaError: true, _handleSubmitConfirmDialog: true, _handlePopupQuiz: true,
    _handleDocumentTask: true, _runPptAudioJob: true, _runChaoxingReadJob: true,
    _playChaoxingMediaJob: true, _runChaoxingJob: true, _runOcsStyleStudy: true,
    _ensureOcsStudyRunner: true, _searchChaoxingJob: true, _searchChaoxingJobOcs: true,
    _searchIFramesOcs: true, _collectVisibleTaskFrames: true, _classifyTaskFrame: true,
    // 批次 342：布尔判据抽成 `_courseEndBlock` 后，生产侧只调那一枚，这一枚只剩 e2e 在按名字调
    // （号现读 `grep -n "_isCourseAtEnd(" tools/browser-e2e.js`）。上面 `all` 名单排掉 tools/，
    // 所以这一族对尺天生隐形 —— 而集成层有两格正钉着它的委托体在，删了它们一起红。
    _isCourseAtEnd: true
  };

  var all = jsFiles
    .filter(function (f) { return f.indexOf('tools/') !== 0 && f.indexOf('legacy/') !== 0; })
    .map(function (f) { return stripComments(read(f)); })
    .join('\n');

  var unused = [];
  targets.forEach(function (file) {
    if (jsFiles.indexOf(file) === -1) return;
    var source = stripComments(read(file));
    var defRe = /^\s{2,}(_[A-Za-z$][\w$]*)\s*:\s*(?:async\s+)?function/gm;
    var seen = Object.create(null);
    var m;
    while ((m = defRe.exec(source))) {
      var name = m[1];
      if (seen[name] || ALLOW[name]) continue;
      seen[name] = true;
      // 统计"被调用"的次数（定义那一行不含 `._name(`，所以计数为 0 即无人调用）
      var calls = all.split('.' + name + '(').length - 1;
      if (calls === 0) unused.push(file + ':' + name);
    }
  });

  if (unused.length) {
    warn('以下方法全项目无人调用，确认是否为历史遗留:\n      ' + unused.join('\n      '));
  } else {
    pass('无死方法（无人调用的下划线方法）');
  }
}

// ---------------------------------------------------------------------------
// 14. page.js 与 src/page/ 片段一致 + content.js 的桥戳
//
// 根目录的 `page.js` 现在是**构建产物** —— 由 tools/concat-page.js 从
// src/page/*.js 拼出来，而扩展真正加载的正是根目录那一份（content.js 注入它、
// manifest 的 web_accessible_resources 列它）。
//
// 于是多出一种静默失效：直接改了根目录的 page.js、却没改片段 ——
// **跑起来是对的**（浏览器加载的就是改过的那份），但下一次拼接就把改动全丢掉，
// 而且丢得毫无声响。所以这里把它守住。
// ---------------------------------------------------------------------------
function checkPageConcat() {
  var concat = require('./concat-page.js');
  var built;
  try {
    built = concat.buildPageText();
  } catch (error) {
    fail('page.js 拼接检查自身出错: ' + (error && error.message ? error.message : error));
    return;
  }

  var expected = Buffer.from(built.text, 'utf8');
  var actual = fs.existsSync(concat.OUT_FILE) ? fs.readFileSync(concat.OUT_FILE) : null;
  if (!actual) {
    fail('根目录没有 page.js —— 扩展加载的就是它，跑 `npm run concat` 生成');
    return;
  }
  if (actual.equals(expected)) {
    pass('page.js 与 src/page/ 一致（' + built.files.length + ' 个片段，' + expected.length + ' 字节）');
    checkBridgeStamp(concat);
    return;
  }
  fail(
    'page.js 与 src/page/ 不一致（当前 ' + actual.length + ' 字节，按片段拼出来应是 ' + expected.length + ' 字节）\n' +
    '      扩展加载的是根目录那份，所以现在跑的东西和源码对不上。\n' +
    '      改的是片段 → 跑 `npm run concat`；改的是根目录 page.js → 那份会被下次拼接覆盖，请改到片段里。'
  );
}

// ---------------------------------------------------------------------------
/**
 * 第 14 项的第二半：`content.js` 首行的桥戳对不对得上「manifest 说这一枚注入要跑的那些字节」。
 *
 * 尺**从 tools/concat-page.js 要回来**（`buildBridgeStamp`），这里不另写一份 ——
 * 两份口径写在一起才有意义：拼接写的是 A、校验算的是 B，这道闸就只是稳定地报假话。
 *
 * ⚠️ 「首行不是戳行」单独占一格并报**读不出**（AGENTS §2 #12/#18）：
 * 把它并进「不一致」会让人去跑 concat（以为能修好），而真原因可能是戳行被并发写坏了。
 */
function checkBridgeStamp(concat) {
  var stamp;
  try {
    stamp = concat.buildBridgeStamp();
  } catch (error) {
    fail('桥戳检查自身出错（清单来源在 manifest）: ' + (error && error.message ? error.message : error));
    return;
  }
  if (!fs.existsSync(concat.CONTENT_FILE)) {
    fail('没有 content.js —— 桥戳没处比，这一格读不出');
    return;
  }
  var raw = fs.readFileSync(concat.CONTENT_FILE, 'utf8');
  var m = raw.match(concat.BRIDGE_STAMP_RE);
  if (!m) {
    fail('content.js 首行读不出桥戳（应形如 var OMITONE_CODE_REV_BRIDGE = \'…\';）—— 不许当成「没戳也算一致」');
    return;
  }
  if (m[1] !== stamp.rev) {
    fail('content.js 首行的桥戳过期（首行 ' + m[1] + '，按 manifest 的 ' + stamp.files.length +
      ' 个注入文件重算是 ' + stamp.rev + '）\n      注入的桥不随重载扩展而换：跑 `npm run concat` 再 F5 学习页。');
    return;
  }
  pass('content.js 桥戳与注入清单一致（' + stamp.rev + '，' + stamp.files.length + ' 个文件）');
}

// ---------------------------------------------------------------------------
// 15. 片段头部与实际内容一致（序号 + 方法清单）
//
// 拆分之后，"哪个域在哪个文件"完全靠每个片段头部那段注释传达 —— 它是模块地图的底稿。
// 头部长了、短了、方法搬走了却没改头部，读的人就会照着错的地图找代码，
// 那比没有地图更糟（没有地图时他会去 grep，有错地图时他会信）。
// 所以把头部当断言守住。
// ---------------------------------------------------------------------------
/**
 * 从片段头部读出某一份清单（方法 / 状态字段）。
 *
 * 两种排布都要认：
 *   `本段的方法（4 个）：`      → 清单在**下面几行**（` * 名字、名字、…`）
 *   `本段的状态字段（120 个）：a、b、c` → 清单在**同一行**
 *
 * 返回 `{ names, count }`；`count` 为 null 表示头部没有这份清单。
 */
function readHeaderList(header, label) {
  var names = [];
  var count = null;
  var collecting = false;
  var re = new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '（(\\d+) 个）：(.*)$');

  header.forEach(function (l) {
    if (l.indexOf(label) !== -1) {
      var m = l.match(re);
      if (m) {
        count = Number(m[1]);
        if (m[2].trim()) {
          // 同一行就带清单（状态字段是这种）
          m[2].split('、').forEach(function (s) { s = s.trim(); if (s) names.push(s); });
          collecting = false;
        } else {
          collecting = true;   // 清单在下面几行（方法是这种）
        }
        return;
      }
      collecting = true;
      return;
    }
    if (!collecting) return;
    if (/^\s\* =+/.test(l)) { collecting = false; return; }
    var mm = l.match(/^\s\*\s+(.*)$/);
    if (mm) mm[1].split('、').forEach(function (s) { s = s.trim(); if (s) names.push(s); });
  });

  return { names: names, count: count };
}

/** 比对一份头部清单与文件里的实际情况，把差异写进 issues */
function compareList(issues, file, kind, declared, actual) {
  if (!declared.length && !actual.length) return;
  if (new Set(declared).size !== declared.length) {
    issues.push(file + ' 头部' + kind + '清单里有重复项');
  }
  var declaredSet = new Set(declared);
  var actualSet = new Set(actual);
  var missing = actual.filter(function (n) { return !declaredSet.has(n); });
  var ghost = declared.filter(function (n) { return !actualSet.has(n); });
  if (missing.length) {
    issues.push(file + ' 头部漏了 ' + missing.length + ' 个' + kind + '：' +
      missing.slice(0, 6).join('、') + (missing.length > 6 ? ' …' : ''));
  }
  if (ghost.length) {
    issues.push(file + ' 头部写了 ' + ghost.length + ' 个本文件不存在的' + kind + '：' +
      ghost.slice(0, 6).join('、') + (ghost.length > 6 ? ' …' : ''));
  }
}

function checkPagePartHeaders() {
  var partsDir = path.join(ROOT, 'src', 'page');
  var files = fs.readdirSync(partsDir).filter(function (f) { return /\.js$/.test(f); }).sort();
  var issues = [];

  files.forEach(function (file, index) {
    var lines = fs.readFileSync(path.join(partsDir, file), 'utf8').split(/\r?\n/);
    var markerAt = lines.indexOf('// @omitone-part-header-end');
    if (markerAt === -1) { issues.push(file + ' 缺头部结束标记'); return; }
    var header = lines.slice(0, markerAt);

    // ① 序号行：NN 必须等于文件排序位置，MM 必须是最后一位
    var seqLine = null;
    header.forEach(function (l) { if (/片段\s+\d\d\/\d\d/.test(l)) seqLine = l; });
    if (!seqLine) {
      issues.push(file + ' 头部没有「片段 NN/MM」序号行');
    } else {
      var seq = seqLine.match(/片段\s+(\d\d)\/(\d\d)/);
      var wantSelf = String(index).padStart(2, '0');
      var wantTotal = String(files.length - 1).padStart(2, '0');
      if (seq[1] !== wantSelf) issues.push(file + ' 头部序号是 ' + seq[1] + '，按文件名排序应是 ' + wantSelf);
      if (seq[2] !== wantTotal) issues.push(file + ' 头部分母是 ' + seq[2] + '，片段总数应是 ' + wantTotal);
    }

    // ② 头部清单。头部有两种清单，都要核：
    //    `本段的方法（N 个）：`  —— 方法名，清单在**下面几行**
    //    `本段的状态字段（N 个）：` —— 字段名，清单在**同一行**
    //    （第二种原先没人核，于是 1.2.3 加了 `_quizRunPaperKey` 却没同步头部，
    //      头部数字静静地从 119 停在 118 —— 又一次"错地图"。）
    var methods = readHeaderList(header, '本段的方法');
    var fields = readHeaderList(header, '本段的状态字段');

    // ③ 文件里真实的 app 成员。
    //    注意别把 window.xxtAI 上那 8 个也算进来 —— 它们在 app 对象闭合之后，
    //    是给用户手动调的入口，不是 app 的成员。
    var body = lines.slice(markerAt + 1);
    var inApp = !/^\s*\};/.test(body[0] || '');   // 以 `};` 开头的那个片段，开头还在 app 内
    var actualMethods = [];
    var actualFields = [];
    body.forEach(function (l) {
      if (/^  var app = \{/.test(l)) { inApp = true; return; }
      if (/^  \};/.test(l)) { inApp = false; return; }
      if (!inApp) return;
      var m = l.match(/^ {4}([A-Za-z_$][\w$]*)\s*:\s*(.*)$/);
      if (!m) return;
      if (/^(?:async\s+)?function\b/.test(m[2].trim())) actualMethods.push(m[1]);
      else actualFields.push(m[1]);
    });

    // ⚠️ 只有头部**真的列了**这份清单才去核。
    //    否则 `00-shell-constants.js` 会误报：它的 `DEFAULT_CONFIG` 里有一堆 4 空格缩进的
    //    `playbackRate: 1,` 之类的配置项，会被当成 app 的状态字段（实测误报 50 个）。
    if (methods.count !== null) {
      if (methods.count !== actualMethods.length) {
        issues.push(file + ' 头部说方法有 ' + methods.count + ' 个，实际 ' + actualMethods.length + ' 个');
      }
      compareList(issues, file, '方法', methods.names, actualMethods);
    }
    if (fields.count !== null) {
      if (fields.count !== actualFields.length) {
        issues.push(file + ' 头部说状态字段有 ' + fields.count + ' 个，实际 ' + actualFields.length + ' 个');
      }
      compareList(issues, file, '状态字段', fields.names, actualFields);
    }
  });

  if (issues.length) {
    fail('片段头部与实际内容不一致（改完片段记得同步头部）:\n      ' + issues.join('\n      '));
    return;
  }
  pass('片段头部与实际一致（' + files.length + ' 个片段：序号 + 方法清单 + 状态字段清单）');
}

// ---------------------------------------------------------------------------
// 16. await 必须可超时（`AGENTS.md` §2 第 2 条）
//
// 为什么单独立一条守卫：**"永久挂起"不是异常，try/catch 拦不住它，只有超时能。**
// 而 `_runTick` 是一条 await 链 —— 其中任何一处永远不 resolve，整个调度就停摆
// （验证码检测、播放巡检、任务点推进全停），且页面一条异常都不会有，极难定位。
//
// 只盯**已知会挂起的原生调用**（网络 / 读响应体 / 媒体 play），并要求同一行出现
// `_withTimeout(`。不写"名字里带 play/load 就算"那种宽泛规则 —— 实测会把
// `_detectMaxPlaybackRate()`（内部各发都自带超时或有限轮询）误报，误报多了守卫就没人信了。
// ---------------------------------------------------------------------------
function checkAwaitTimeouts() {
  var partsDir = path.join(ROOT, 'src', 'page');
  var HANG_PRONE = [
    { re: /\bfetch\s*\(/, what: 'fetch' },
    { re: /\.\s*(?:text|json|arrayBuffer|blob|formData)\s*\(\s*\)/, what: '读响应体' },
    { re: /\.\s*(?:play|pause)\s*\(\s*\)/, what: '媒体 play/pause' }
  ];
  var GUARD = /_withTimeout\s*\(/;
  var issues = [];
  var guarded = 0;

  fs.readdirSync(partsDir).filter(function (f) { return /\.js$/.test(f); }).sort()
    .forEach(function (file) {
      fs.readFileSync(path.join(partsDir, file), 'utf8').split(/\r?\n/).forEach(function (line, i) {
        if (!/\bawait\b/.test(line)) return;
        if (line.trim().indexOf('//') === 0) return;
        var hit = HANG_PRONE.filter(function (h) { return h.re.test(line); });
        if (!hit.length) return;
        if (GUARD.test(line)) { guarded++; return; }
        issues.push(file + ':' + (i + 1) + '  ' + hit.map(function (h) { return h.what; }).join('+') +
          ' 没超时 → ' + line.trim().slice(0, 90));
      });
    });

  if (issues.length) {
    fail('有 await 没有超时护栏（永久挂起会让 _runTick 停摆，且不抛异常）:\n      ' +
      issues.join('\n      ') + '\n      包一层 this._withTimeout(promise, ms) 即可');
    return;
  }
  pass('await 都有超时护栏（' + guarded + ' 处已知会挂起的原生调用全部包了 _withTimeout）');
}

// ---------------------------------------------------------------------------
// 17. 选择器类名大小写一致
//
// **CSS 类名大小写敏感**，所以 `.Cy_TITle` 和 `.Cy_TItle` 是两个完全不同的类 ——
// 写错一个字母的那个 selector **匹配不到任何元素，而且不报错、不留日志**。
//
// 实测踩过：`_describeQuizResultPage`（`30-log.js`）里手抄的一份容器选择器写成 `.Cy_TITle`
// （真源 `_questionSelectors` 里是 `.Cy_TItle`）。后果是那条「quiz submit wait timeout」
// 日志里的 `containers` 少算、在只用 `.Cy_TITle` 的作业/考试页上直接报 0 ——
// 而那条日志**唯一的作用**就是告诉人"没认出结果页时缺的是哪一道条件"。
// **诊断工具骗人比没有诊断更糟**：看日志的人会以为页面上没有题目容器，往错的方向查。
//
// （注：同一个文件里 `xxtAI.diagnose()` 的 `containers` 走的是 `_collectQuestionContainers()`
//  → `_questionSelectors` 真源，**没被这个笔误影响**。两个诊断各算各的，手抄的那份漂移了。）
//
// 判据：把代码里出现过的类名按小写分组，同组出现**多种拼写**即报错。
//
// ⚠️ 两条必须的收窄，否则全是误报（都实测过）：
//   1. **只看普通的 `.Foo` 选择器**，不看 `[class*="Foo"]` 这种子串匹配 ——
//      第三方 UI 库类名大小写不确定时，本仓库的既定写法是 `[class*="player"], [class*="Player"]`
//      两套都列上（`40-media.js` 的 player / speed、`50-captcha.js` 的 dialog 都是）。
//      那些是**故意的**，不是笔误。
//   2. 同组拼写若**出现在同一行**（即同一个选择器列表里两套都列了，是并集），也不算冲突 ——
//      `60-tasks-detect.js` 的 `.icon_Completed, .icon_completed` 就是这种。
//
// 这样收窄之后，只有"两个地方各写了一个大小写不同的普通类名"才会报 ——
// 而那正是 `.Cy_TITle` 那个真 bug 的形态。
// ---------------------------------------------------------------------------
function checkSelectorCase() {
  var partsDir = path.join(ROOT, 'src', 'page');

  var groups = Object.create(null);        // 小写键 -> { 拼写 -> { 位置, 行内容 } }
  var linesBySpelling = Object.create(null);

  fs.readdirSync(partsDir).filter(function (f) { return /\.js$/.test(f); }).sort()
    .forEach(function (file) {
      fs.readFileSync(path.join(partsDir, file), 'utf8').split(/\r?\n/).forEach(function (line, i) {
        if (!/querySelector|querySelectorAll|\bclosest\b|\bmatches\b|classList/.test(line)) return;
        var m;
        var reDot = /\.([A-Za-z_][\w-]*)/g;
        while ((m = reDot.exec(line))) {
          var name = m[1];
          if (name.length < 4) continue;                 // 太短的（.on / .li）噪声太大
          var key = name.toLowerCase();
          if (!groups[key]) groups[key] = Object.create(null);
          if (!groups[key][name]) groups[key][name] = file + ':' + (i + 1);
          if (!linesBySpelling[name]) linesBySpelling[name] = [];
          linesBySpelling[name].push(line);
        }
      });
    });

  var issues = [];
  Object.keys(groups).sort().forEach(function (key) {
    var variants = Object.keys(groups[key]);
    if (variants.length < 2) return;
    // 收窄 2：若存在某一行同时含全部拼写 → 是"两套都列上"的并集写法，放行
    var unionHedge = variants.some(function (v) {
      return linesBySpelling[v].some(function (line) {
        return variants.every(function (w) { return line.indexOf('.' + w) !== -1; });
      });
    });
    if (unionHedge) return;
    issues.push(key + ' 出现了 ' + variants.length + ' 种拼写：' +
      variants.map(function (v) { return v + '（' + groups[key][v] + '）'; }).join('  /  '));
  });

  if (issues.length) {
    fail('选择器类名只差大小写（CSS 大小写敏感，错的那个匹配不到任何元素且不报错）:\n      ' +
      issues.join('\n      ') +
      '\n      对着真实页面确认哪个对，然后统一；确实是"两套都存在"就写成 ' +
      '`.A, .B` 并排（那样会被判为并集写法而放行）');
    return;
  }
  pass('选择器类名大小写一致（' + Object.keys(groups).length + ' 个类名，无同小写多拼写）');
}

// ---------------------------------------------------------------------------
// 18. 题目选择器真源守卫
//
// 学习通的题目结构知识（容器/题干/选项的类名）只准写在 `10-config-state.js` 的
// 真源字段里（_questionSelectors / _quizContainerSelector / _quizDetectorSelector /
// _questionTitleSelectors / _optionListSelectors）。
//
// 为什么必须机械地拦：这批类名已经**手抄漂移过三次** ——
//   ① `_quizContainerSelector` 曾被手抄三处，其中一处抄成 `.Cy_TITle`（大小写错）；
//   ② `_detectQuiz` 手抄的清单漏了 `.Cy_TItle`，作业/考试页的 DOM 兜底整体失效；
//   ③ `_rememberWrongQuizAnswers` 手抄的清单同样漏了 `.Cy_TItle`，作业/考试页的
//      错答永远进不了「避开错答」缓存 —— 不报错、不留日志，只表现成"反复错同一题"。
// 三次的共同点：**平台改版时没人记得还有第 N 份手抄**。
// 判据：剥掉注释后，真源文件之外出现这些类名的字面量就报错 ——
// 学习通改版时只改真源一处，其余全部自动跟随。
//
// ⚠️ 名单只收**题目结构族**（历史上被手抄过、或多处共用的类名）；
// 单处使用的站点类名（.answerCon / .answerScore / input[id^=answertype] 等）
// 只有唯一一份、无从漂移，不在列。新增平台类名进真源时，把这个名单同步加一行。
// ---------------------------------------------------------------------------
function checkSelectorTruthSource() {
  var guarded = [
    'TiMu', 'Cy_TItle', 'Zy_TItle', 'questionLi', 'singleQuesId', 'questionItem', 'tiBank', 'topicItem',
    'exam_question', 'singleQues', 'mark_item', 'questionBox', 'answerOption',
    'Zy_ulTop', 'Zy_ulBottom', 'Zy_ulTk', 'Cy_ulTop', 'Cy_ulBottom', 'Cy_ulTk',
    'fontLabel', 'mark_name', 'Pt1',
    'question-title', 'question-stem', 'topicTitle', 'question_content', 'qContent', 'mark_title', 'question-name'
  ];
  var sources = ['content.js'];
  fs.readdirSync(path.join(ROOT, 'src', 'page')).filter(function (f) { return /\.js$/.test(f); }).sort()
    .forEach(function (f) { if (f !== '10-config-state.js') sources.push('src/page/' + f); });

  var issues = [];
  sources.forEach(function (file) {
    var lines = stripComments(read(file)).split(/\r?\n/);
    lines.forEach(function (line, i) {
      guarded.forEach(function (name) {
        var at = line.indexOf(name);
        while (at !== -1) {
          var before = at > 0 ? line.charAt(at - 1) : '';
          var after = line.charAt(at + name.length) || '';
          if (!/[A-Za-z0-9_-]/.test(before) && !/[A-Za-z0-9_-]/.test(after)) {
            issues.push(file + ':' + (i + 1) + '  .' + name + '  →  ' + line.trim().slice(0, 90));
            break;
          }
          at = line.indexOf(name, at + 1);
        }
      });
    });
  });

  if (issues.length) {
    fail('题目选择器手抄出真源（平台改版只准改 10-config-state.js 的真源字段）:\n      ' +
      issues.join('\n      ') +
      '\n      改成引用 this._quizContainerSelector / this._quizDetectorSelector / ' +
      'this._questionTitleSelectors / this._optionListSelectors（按用途选，见真源处注释）');
    return;
  }
  pass('题目选择器真源守卫（' + guarded.length + ' 个平台类名，真源外零手抄）');
}

// ---------------------------------------------------------------------------
// 20. 立绘池守卫
//
// 角色的三个池子（服装 SKINS / 表情 FACES / 姿势 POSES）与她自己动的小动作池
// （MOTIONS）定义在 `popup/pet-game.js` 的 `ART` 里 —— 弹窗的立绘册和上课页伴侣
// （content.js 的自动换装）读同一份，抄两份必然漂移。
// 历史事故：**文件名前缀与画面内容错位**（pet-e2~e6 画的是服装却被放进表情池、
// pet-i5~i8 是表情却被放进表情池前的姿势族……），用户看到的就是
// 「按了表情怎么换衣服了 / 表情里混着姿势」。2026-10-31 已逐张看图重建。
//
// 这条守卫钉住五件事，防止未来加立绘时再漂：
//   ① 池子里引用的每个文件都真实存在（防手滑写错文件名 —— 不报错、图片裂图）；
//   ② popup/ 下所有 pet*.png 都被某个池子引用（防孤儿 —— 加了图忘了归类，
//      立绘册里永远看不到它，还以为丢了）；
//   ③ 除 pet.png（默认立绘，兼作服装与姿势的基座）外，**禁止跨池重复** ——
//      一张图两个身份，正是"切换搞混"的根源；
//   ④ 池子并集去重后必须等于磁盘上的实际张数（以上三条的合并断言）；
//   ⑤ MOTIONS 里每个动作名都要在 `content.js` 的样式里有同名 `@keyframes` ——
//      名字写错**不报错**，只会让她"越来越安静"（自动动作那一拍找不到动画）。
// ---------------------------------------------------------------------------
function checkPetSpritePools() {
  var src;
  try { src = read('popup/pet-game.js'); } catch (e) { fail('读取 popup/pet-game.js 失败: ' + e.message); return; }

  function pool(name) {
    var m = src.match(new RegExp('var ' + name + ' = \\[([\\s\\S]*?)\\];'));
    if (!m) { fail('popup/pet-game.js 里找不到 ' + name + ' 池子（被改名/移动了？同步本守卫）'); return []; }
    var out = [];
    // ⚠️ 必须是 [^"]*（零个或多个）：用 [^"]+ 会恰好匹配不到 "pet.png" 本身
    //    （pet 和 .png 之间没有字符）—— 基座立绘就这样从所有池子里消失了
    var re = /"(pet[^"]*\.png)"/g, mm;
    while ((mm = re.exec(m[1]))) out.push(mm[1]);
    return out;
  }

  var pools = { SKINS: pool('SKINS'), FACES: pool('FACES'), POSES: pool('POSES') };
  if (problems.length && (!pools.SKINS.length && !pools.FACES.length && !pools.POSES.length)) return;

  var onDisk = [];
  try {
    onDisk = fs.readdirSync(path.join(ROOT, 'popup')).filter(function (f) { return /^pet.*\.png$/.test(f); }).sort();
  } catch (e) { fail('读取 popup/ 立绘目录失败: ' + e.message); return; }

  var issues = [];
  var union = {};
  Object.keys(pools).forEach(function (name) {
    if (!pools[name].length) { issues.push(name + ' 池子是空的'); return; }
    pools[name].forEach(function (f) {
      if (onDisk.indexOf(f) === -1) issues.push(name + ' 引用了不存在的文件 ' + f);
      if (union[f] && f !== 'pet.png') issues.push(f + ' 同时出现在 ' + union[f] + ' 与 ' + name + '（跨池重复 = 切换搞混的根源；只有 pet.png 允许双身份）');
      union[f] = union[f] || name;
    });
  });
  onDisk.forEach(function (f) {
    if (!union[f]) issues.push('孤儿立绘 ' + f + ' —— 在 popup/ 里但没有任何池子引用（立绘册里看不到它）');
  });

  // ⑤ 自动动作池与 content.js 的动画名对账（**两个文件之间**的字符串契约，拼错不报错）
  var motions = [];
  var mm2 = src.match(/var MOTIONS = \[([\s\S]*?)\];/);
  if (!mm2) {
    issues.push('popup/pet-game.js 里找不到 MOTIONS 池子（她自己在上课页做的那些小动作；同步本守卫）');
  } else {
    // ⚠️ 引号两种都要认 —— 只写 `'...'` 时，`["tilt","hop"]` 一个都匹配不到，
    //   于是 motions 是空数组、下面 forEach 一格都不跑，守卫打印"自动动作 0 个都在 content.js 有动画"
    //   照样绿（2026-11-15 实测：这条空守卫就是本批次第一版写出来的）。
    var re2 = /["']([a-z-]+)["']/g, m2;
    while ((m2 = re2.exec(mm2[1]))) motions.push(m2[1]);
    if (!motions.length) {
      issues.push('MOTIONS 池子解析出 0 个动作名（池子是空的，或写法改了正则读不到 —— 她不会再自己动，而本守卫会假绿）');
    }
    var contentSrc = '';
    try { contentSrc = read('content.js'); } catch (e) { issues.push('读不到 content.js，自动动作对不了账'); }
    motions.forEach(function (name) {
      if (contentSrc.indexOf('@keyframes om-pet-' + name) === -1) {
        issues.push('自动动作 ' + name + ' 在 content.js 里没有 @keyframes om-pet-' + name +
          '（她那一拍什么都不会动，且不报错）');
      }
    });
    if (motions.length && contentSrc.indexOf('.card .pet.mv-') === -1) {
      issues.push('content.js 里没有 `.card .pet.mv-` 那族规则 —— 动作名对上了也不会被应用');
    }
  }

  if (issues.length) {
    fail('立绘池与磁盘不一致（分类漂移 / 文件名写错 / 漏归类）:\n      ' +
      issues.join('\n      '));
    return;
  }
  pass('立绘池守卫（服装 ' + pools.SKINS.length + ' / 表情 ' + pools.FACES.length +
    ' / 姿势 ' + pools.POSES.length + '，去重 ' + Object.keys(union).length +
    ' 张 = 磁盘 ' + onDisk.length + ' 张，无跨池无孤儿；自动动作 ' + motions.length + ' 个都在 content.js 有动画）');
}

// ---------------------------------------------------------------------------
// 21. 桥接消息类型两端一致
//
// page.js 与 content.js 靠 `window.postMessage` 通信，**按字符串类型分发**。
// 任何一端把类型名拼错，另一端就**收不到、也不报错** ——
// 唯一的表现是 `bridgeSend` 那条 promise **一直等到 90 秒超时才 resolve**，
// 日志里写的是 **「bridge timeout: xxx no response」**。
//
// ⚠️ 这就是为什么必须守它：那个报错**把人指向"网络/桥接坏了"**，
// 而真正的原因是**一个拼错的字符串**。本项目最讨厌的就是这种"症状指错方向"的坑
// （同族：`.Cy_TITle` 那个大小写笔误让诊断自己骗人）。
//
// 判据：两个方向都比对 ——
//   ① page 用 `bridgeSend('X')` 发出的，content.js 必须有 `msg.type === 'X'` 分支
//   ② content.js 用 `source: 'xxt_bridge'` 发出的，page 侧必须有对应分支
// ---------------------------------------------------------------------------
function checkBridgeMessageTypes() {
  var partsDir = path.join(ROOT, 'src', 'page');
  var pageLines = [];
  fs.readdirSync(partsDir).filter(function (f) { return /\.js$/.test(f); }).sort()
    .forEach(function (file) {
      fs.readFileSync(path.join(partsDir, file), 'utf8').split(/\r?\n/).forEach(function (line, i) {
        pageLines.push({ file: file, no: i + 1, text: line });
      });
    });

  function collect(list, re, pick) {
    var out = Object.create(null);
    list.forEach(function (l) {
      var m;
      var r = new RegExp(re.source, 'g');
      while ((m = r.exec(l.text))) {
        var v = pick(m);
        if (v && !out[v]) out[v] = l.file + ':' + l.no;
      }
    });
    return out;
  }

  // 行式扫描：`source: '<src>'` 之后（含同行）最多 3 行内的第一个 `type: '...'`。
  // ⚠️ 用行式而不是跨行正则：`source:` 与 `type:` 常常隔着一两行（中间还有 id:），
  // 跨行正则容易把远处无关的 `type:` 配进来。
  // 也**不认** `type: type`（变量形式）—— 那是 bridgeSend 内部转发，由上面那条覆盖。
  function collectEmitted(lines, sourceLiteral) {
    var out = Object.create(null);
    lines.forEach(function (l, i) {
      if (l.text.indexOf(sourceLiteral) === -1) return;
      for (var j = i; j <= Math.min(i + 3, lines.length - 1); j++) {
        var m = lines[j].text.match(/type:\s*['"]([A-Za-z_][\w]*)['"]/);
        if (m) {
          if (!out[m[1]]) out[m[1]] = l.file + ':' + lines[j].no;
          return;
        }
      }
    });
    return out;
  }

  // ① page 发出的类型。**两条路都要收**：
  //    - `bridgeSend('X')`（要等回执的）
  //    - 直接 `window.postMessage({ source: 'xxt_app', type: 'X' })`（不等回执的，
  //      例如 `emitRuntimeLog` 的 runtime_log、10-config-state.js 的 storage_set）
  //    只收前者会漏掉后面这两种（实测漏了 2 种）。
  var sent = collect(pageLines, /bridgeSend\(\s*['"]([A-Za-z_][\w]*)['"]/, function (m) { return m[1]; });
  var sentDirect = collectEmitted(pageLines, "source: 'xxt_app'");
  Object.keys(sentDirect).forEach(function (t) { if (!sent[t]) sent[t] = sentDirect[t]; });

  // page 侧能处理的类型（收 xxt_bridge 那一段）
  var pageHandled = collect(pageLines, /msg\.type\s*===\s*['"]([A-Za-z_][\w]*)['"]/, function (m) { return m[1]; });

  // content.js 侧
  var contentLines = read('content.js').split(/\r?\n/).map(function (t, i) {
    return { file: 'content.js', no: i + 1, text: t };
  });
  var contentHandled = collect(contentLines, /msg\.type\s*===\s*['"]([A-Za-z_][\w]*)['"]/, function (m) { return m[1]; });

  // ② content.js 用 source: 'xxt_bridge' 发出的类型
  var emitted = collectEmitted(contentLines, "source: 'xxt_bridge'");

  var issues = [];

  // 方向 ①：page 发的，content 必须认
  Object.keys(sent).forEach(function (t) {
    if (!contentHandled[t]) {
      issues.push('page 发出 bridgeSend(\'' + t + '\')（' + sent[t] + '），' +
        '但 content.js 里没有 `msg.type === \'' + t + '\'` 分支 —— 消息会被静默丢弃，' +
        '表现是 90 秒后报 bridge timeout（看起来像网络问题）');
    }
  });

  // 方向 ②：content 回的，page 必须认
  Object.keys(emitted).forEach(function (t) {
    if (!pageHandled[t]) {
      issues.push('content.js 发出 xxt_bridge 消息 type: \'' + t + '\'（' + emitted[t] + '），' +
        '但 page.js 里没有对应分支 —— 回调永远不触发，同样是等到 bridge timeout');
    }
  });

  if (Object.keys(sent).length === 0 || Object.keys(emitted).length === 0) {
    fail('桥接消息类型守卫失效：page 发出 ' + Object.keys(sent).length + ' 种、' +
      'content 发出 ' + Object.keys(emitted).length + ' 种 —— 至少一侧是 0，说明提取正则没匹配上，' +
      '请同步这段正则（守卫失效比没有守卫更糟）');
    return;
  }

  if (issues.length) {
    fail('桥接消息类型两端不一致:\n      ' + issues.join('\n      '));
    return;
  }
  pass('桥接消息类型两端一致（page 发出 ' + Object.keys(sent).length + ' 种、' +
    'content 回 ' + Object.keys(emitted).length + ' 种，都有对应分支）');
}

// ---------------------------------------------------------------------------
// 21. 仓库公开面卫生
//
// 为什么要有这条：本机路径（带着 Windows 用户名）、逐阶段验收证据、临时 profile 目录
// 这类东西**只该留在自己机器上**。它们不会让任何一条测试变红，却能跟着一次
// `git add -A` 整包提交上去 —— 而仓库是公开的。实测踩过：5 份 `omitone-acceptance-*.jsonl`
// 里写着 `C:\Users\<用户名>\AppData\Local\Temp\omitone-sandbox-XXXX`，
// 连着一批真实 `chapterId` 一起挂在 GitHub 上好几天。
//
// 判据分两半，**文件名与内容都要管**：
//   ① 文件名：证据 jsonl/json、`*.bak*`、`*.log`、`tmp/`、`.workbuddy/`、`dist/` 不许被跟踪
//   ② 内容：跟踪中的文本文件不许出现本机 home 路径、`<盘>:\Users\` 这种带用户名的路径，
//      也不许出现现场粘来的真编号（学习通章节号 10 位 `12…`；id 上下文里非 9 开头的长数字）
// 反向验证：临时把某个跟踪文件里塞一行 `C:\Users\someone\` 必须让它变红。
// ---------------------------------------------------------------------------
function checkPublicHygiene() {
  var r = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'buffer' });
  if (r.status !== 0) {
    warn('仓库公开面卫生：`git ls-files` 不可用，这一项没跑成');
    return;
  }
  var files = r.stdout.toString('utf8').split('\0').filter(Boolean);

  // ① 文件名闸
  var BAD_NAME = [
    [/^omitone-acceptance-\d{8}T\d{6}Z-[a-f0-9-]{36}\.jsonl?$/, '验收证据/回执（里面有本机路径）'],
    [/\.bak\d*$/, '备份文件'],
    [/\.log$/, '日志'],
    [/^(tmp|\.workbuddy|dist|node_modules)\//, '本地工作目录']
  ];
  var nameHits = [];
  files.forEach(function (f) {
    BAD_NAME.forEach(function (b) {
      if (b[0].test(f)) nameHits.push(f + '（' + b[1] + '）');
    });
  });

  // ② 内容闸。两份文件天生带着这些字面量，属于"检测器自己的样例"，排除掉：
  //    publish-audit.js 的注释里写着 `C:/Users/<用户名>`，本文件写着这些正则。
  var SELF_EXPLAIN = ['tools/publish-audit.js', 'tools/check.js'];
  // 批次 325 起带上 `ps1`：`tools/list-edge-user-data-dirs.ps1` 是「命令行 → 身份」的名单真源，
  // 上一轮它悄悄带着本机账户名活了一整轮 —— 不是漏改，是这一支尺**结构上看不到它**（§7.8 闸 1）。
  var TEXT_EXT = /\.(js|cjs|mjs|json|md|html|css|txt|xml|yml|yaml|expr|ps1|gitignore|editorconfig|svg)$/i;
  var home = (os.homedir() || '').replace(/\\/g, '/');
  function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  // 本仓库的**夹具号一律 9 开头**（章节 9000049xxx、课程 900000001、任务 9000000000000001）。
  // 所以「出现在 id 上下文里、又不是 9 开头」的长数字 = 从现场粘过来的真号，必须换掉。
  // 「本仓库的绝对路径」(D:\Omite) **不算泄漏**：里面没有用户名，而文档与工具注释是真要靠它
  // 讲道理（扩展 ID 由路径大小写算出来，见 AGENTS.md §7.2）。带用户名的路径由前两条管。
  var ID_CTX = "(?:chapterId|courseId|chapterid|courseid|jobid|jobId|qid)[=:'\"\\\\ ]{1,4}|getTeacherAjax\\(\\\\*['\"]|nodeId_|answer field ";
  var COMMON = [
    [new RegExp(esc(home), 'i'), '本机 home 路径'],
    [/[a-z]:[\\/]{1,2}(?:users|home)[\\/]{1,2}\w/i, '带用户名的用户目录路径'],
    [/\b12\d{8}\b/, '疑似真实课程章节号（学习通章节号出厂就是 12 开头 10 位）'],
    [new RegExp('(?:' + ID_CTX + ')(?!9)\\d{8,}', 'i'), 'id 上下文里的真实编号（该换成 9 开头的合成夹具号）']
  ];
  var contentHits = [];
  files.forEach(function (f) {
    if (SELF_EXPLAIN.indexOf(f) !== -1) return;
    if (/\.min\.js$/i.test(f)) return; // 第三方压缩库：满屏数字，扫它只会误报
    if (!TEXT_EXT.test(f)) return;
    var abs = path.join(ROOT, f);
    var buf;
    try { buf = fs.readFileSync(abs); } catch (e) { return; }
    if (buf.indexOf(0) !== -1) return; // 二进制（图片/PDF）交给 publish-audit 去扫
    var lines = buf.toString('utf8').split(/\r?\n/);
    lines.forEach(function (line, i) {
      if (/卫生样例/.test(line)) return;
      COMMON.forEach(function (p) {
        if (p[0].test(line) && contentHits.length < 12) {
          contentHits.push(f + ':' + (i + 1) + ' ' + p[1] + ' → ' + line.trim().slice(0, 90));
        }
      });
    });
  });

  if (nameHits.length || contentHits.length) {
    var msg = [];
    if (nameHits.length) {
      msg.push('不该被跟踪的文件：\n      ' + nameHits.slice(0, 8).join('\n      ') +
        (nameHits.length > 8 ? '\n      …共 ' + nameHits.length + ' 个' : ''));
    }
    if (contentHits.length) {
      msg.push('公开内容里带着私人信息：\n      ' + contentHits.join('\n      '));
    }
    fail('仓库公开面卫生未过：' + msg.join('\n    '));
    return;
  }
  pass('仓库公开面卫生（' + files.length + ' 个跟踪文件：无证据/备份/日志入库，无本机路径与真实章节号）');
}

// ---------------------------------------------------------------------------
// 22. 根目录那些独立套件、与 `tools/` 里已收口的 `*:selftest` 逐格对照，都必须落在 `npm test` 覆盖里
//      （c 段是批次 490 / 队列 #301 补的：有 `npm run x:selftest` 这条脚本 ≠ 有人跑过它）
//
// 为什么要有这一条（批次 46 的直接教训）：`omitone-*.cjs` 这批套件各自只要 0~1 秒，
// 却**一个都不在 `npm test` 里**，于是它们连着烂了三个批次没人发现 ——
//   - `omitone-sandbox.cjs` 全盘扫描走进 `.debug-profile` 撞上 Edge 独占的 LOCK 文件，
//     直接 EBUSY，整套**起不来**；
//   - `omitone-regression.cjs` 的 L06 负控锚点 `}, DECRYPT_FETCH_TIMEOUT_MS);`
//     早在批次 34 就不存在了，而它的 `mutateOnce` 要求锚点恰好命中 1 次 ——
//     也就是说那一条自检当时必然抛错；
//   - `omitone-fuzz-test.cjs` 还在按宠物好感上限的**旧值 100** 判越界，
//     而正典早已提到 240（`GAME.RULES.max`），三处判据同时读错。
// 三个都是"跑一下就会红"的量级，但没人跑，所以没人知道。
//
// 判据口径：**按目录里实际存在哪些套件来要求，而不是照抄一份写死的清单** ——
// 写死清单的话，下次新增套件仍然会漏（这次烂的就是"漏"本身）。
// 重件（`sandbox` 297 秒、`acceptance:built` 要起真浏览器）留在链外，但**留名要有理由、
// 理由要能被校验**：排除表里的文件必须还存在、且必须仍被某个 npm 脚本调用得到，
// 否则就是在给未来的漏挂开后门。
// ---------------------------------------------------------------------------
function checkTestSuiteWiring() {
  var SUITE_RE = /^omitone-.*\.cjs$/;
  var onDisk = fs.readdirSync(ROOT).filter(function (f) { return SUITE_RE.test(f); });

  // 不进 `npm test` 的重件 —— 值是这个套件对应的 npm 脚本名
  var HEAVY = {
    'omitone-sandbox.cjs': 'sandbox',
    'omitone-acceptance.cjs': 'acceptance:built'
  };

  var scripts = {};
  try { scripts = JSON.parse(read('package.json')).scripts || {}; } catch (e) {}
  var testChain = String(scripts.test || '');
  if (!testChain) {
    fail('package.json 里没有 `test` 脚本 —— 这一项守卫无从校验，请先修 `npm test`');
    return;
  }
  if (!onDisk.length) {
    fail('独立套件挂载检查失效：根目录数不到任何 `omitone-*.cjs` —— ' +
      '守卫失效比没有守卫更糟，请核对这里的正则');
    return;
  }

  var missing = [];
  var expected = onDisk.filter(function (f) { return !HEAVY[f]; });
  expected.forEach(function (f) {
    if (testChain.indexOf('node ' + f) < 0) missing.push(f);
  });

  // 同一文件跑两种模式的（回归件：全场 + 自检），只挂一种等于漏了一半
  var MODES = { 'omitone-regression.cjs': ['--self-test'] };
  var missingModes = [];
  Object.keys(MODES).forEach(function (f) {
    if (onDisk.indexOf(f) < 0) return;
    MODES[f].forEach(function (flag) {
      if (testChain.indexOf('node ' + f + ' ' + flag) < 0) missingModes.push(f + ' ' + flag);
    });
  });

  // 链上不许指向不存在的文件（那会让 `npm test` 直接炸在半路，且看不出是挂载问题）
  var dangling = [];
  (testChain.match(/node (omitone-[^\s]+\.cjs)/g) || []).forEach(function (frag) {
    var f = frag.slice(5);
    if (onDisk.indexOf(f) < 0) dangling.push(f);
  });

  // 排除表自证：条目要还存在于磁盘、且仍被它对应的那个脚本调用得到
  var heavyBad = [];
  Object.keys(HEAVY).forEach(function (f) {
    if (onDisk.indexOf(f) < 0) { heavyBad.push(f + '（磁盘上已没有这个文件，排除表该删掉这一条）'); return; }
    var scriptName = HEAVY[f];
    var body = String(scripts[scriptName] || '');
    if (!body) { heavyBad.push(f + '（排除理由指向脚本 `' + scriptName + '`，但 package.json 里没有它）'); return; }
    if (body.indexOf('node ' + f) < 0) {
      heavyBad.push(f + '（排除理由说它由 `' + scriptName + '` 跑，但那个脚本并没有调用它）');
    }
  });

  var msg = [];
  if (missing.length) msg.push('这些独立套件在根目录里、却没挂进 `npm test`：' + missing.join('、'));
  if (missingModes.length) msg.push('这些套件只挂了一种模式：' + missingModes.join('、'));
  if (dangling.length) msg.push('`npm test` 链里有不存在的套件：' + dangling.join('、'));
  if (heavyBad.length) msg.push('重件排除表对不上：' + heavyBad.join('；'));
  // ---- c. 工具侧 `*:selftest` 那一族（队列 #301 / 批次 490）----
  // 有 `npm run x:selftest` 这条脚本 ≠ `npm test` 真跑过它：本批次动手前现读 12 枚口里有 5 枚压根没人跑（删格子不会红），
  //   接上计数尺这一枚之后还剩 4 枚 —— 那 4 枚就是下面 `selfUntouched` 那句印出来的、看板 #315 排着的账。
  // 名单**从 `package.json` 现读**，⛔ 手抄一份"该挂哪几把"—— 写死名单，下次新增一把照样漏（口径同上面 `onDisk`）。
  // "本文件真 spawn 过"这一维必须问**剥完注释的那一面**：裸面上一条注释就能把没人跑的尺说成已挂
  //   （现场：`tools/check-concurrency.js` 的 `'--selftest'` 调用点在本文件里一枚都没有，裸面按行距回看却读成"已挂"；
  //   形状同批次 489 / 队列 #300，口径见 `tools/README.md` 第 45 项那一段），所以走 `wiringFace` 薄委托真源。
  // ⚠️ 存量欠账**只报不判**（递增式硬闸）：只有 `SELFTEST_CLEARED` 里的参与红绿，其余印在收尾那句并排进队尾
  //   （看板 #315）。一上来把修前那 5 枚全判红等于把这一项永久按住 —— 那与没有一样。
  var DOC_SELFCOUNT_SELF_MIN_CELLS = 62;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）；批次 490 钉到实跑（现读 62，`node tools/audit-doc-selftest-counts.js --selftest`）
  var FLOOR_SERIES_SELF_MIN_CELLS = 26;    // 批次 504 钉到实跑（现读 `node tools/audit-floor-series.js --selftest` 末行那句）
  var AGENTS_BLOAT_SELF_MIN_CELLS = 27;    // 批次 504 钉到实跑（现读 `node tools/check-agents-bloat.js --selftest` 末行那句）
  var RESTORE_HYGIENE_SELF_MIN_CELLS = 14; // 批次 504 钉到实跑（现读 `node tools/restore-hygiene.js --selftest` 末行那句）
  // 已收口那几枚**各自打印那句的形不同**（`自测通过（共 N 格）` 与 `自证共 N 格全部通过`），这里只把读数
  //   收敛成**一枚数**再比（AGENTS §2 #18）；⛔ 为省字去改它们的打印面 —— 台账与工具页引过那些原话。
  //   每枚各带自己的 `rx`：措辞一改就读不回，读不回单独占一格，⛔ 顺势当通过（§2 #12）。
  var SELFTEST_CLEARED = [
    { tool: 'audit-doc-selftest-counts.js', floor: DOC_SELFCOUNT_SELF_MIN_CELLS, rx: /自测通过（共 (\d+) 格）/ },
    { tool: 'audit-floor-series.js', floor: FLOOR_SERIES_SELF_MIN_CELLS, rx: /自证共 (\d+) 格全部通过/ },
    { tool: 'check-agents-bloat.js', floor: AGENTS_BLOAT_SELF_MIN_CELLS, rx: /自测通过（共 (\d+) 格）/ },
    { tool: 'restore-hygiene.js', floor: RESTORE_HYGIENE_SELF_MIN_CELLS, rx: /自测通过（共 (\d+) 格）/ }
  ];
  var selfWiring = wiringFace(read('tools/check.js'));
  var selfScripts = [];
  Object.keys(scripts).forEach(function (k) {
    if (!/:selftest$/.test(k)) return;
    var m = String(scripts[k] || '').match(/node tools\/([A-Za-z0-9._-]+\.js)[^&|]*--selftest/);
    if (m) selfScripts.push({ name: k, tool: m[1] });
  });
  var selfBad = [];
  var selfUntouched = [];
  // ⛔ 这一维不许靠**删条目**闭嘴（批次 504）：名单缩一格 = 那把尺从「已挂」静默退回「只报不判」，
  //   而 `pass` 那句只会把枚数印小一号，看着仍然全绿。名单本身因此也有枚数地板与重名检查。
  var SELF_MIN_CLEARED = 4;   // 只许变长；缩名单要在 `check.js` 里改这一枚，改的人就看得见上面那两行
  // 批次 509／队列 #320：链里那一处循环 spawn 已拆成逐枚字面，于是「点不出名字的 spawn 点」钉成 0 ——
  //   **只许变紧**；这一枚不住 `*_SELF_MIN_CELLS` 那两族名字里，跨轮尺面看不见它（批次 504 的裁定：在台账单独记一笔，⛔ 为并进账本改名字）。
  var SELF_MAX_BLINDSITE = 0;
  var seenCleared = {};
  SELFTEST_CLEARED.forEach(function (e) { seenCleared[e.tool] = (seenCleared[e.tool] || 0) + 1; });
  var dupCleared = Object.keys(seenCleared).filter(function (k) { return seenCleared[k] > 1; });
  if (dupCleared.length) {
    selfBad.push('已收口名单里 `' + dupCleared.join('`／`') + '` 出现多次 —— 那一枚的地板只有头一条在参与判定，别用重复凑名单长度');
  }
  if (SELFTEST_CLEARED.length < SELF_MIN_CLEARED) {
    selfBad.push('已收口名单只剩 ' + SELFTEST_CLEARED.length + ' 枚（下限 ' + SELF_MIN_CLEARED + '）—— 删条目会让那几把尺退回「只报不判」，这一维不能靠缩小被管的集合变绿');
  }
  var selfUnnameable = [];   // 被「循环 spawn」的候选圈到、但点不出名字的枚 —— 第三格（队列 #302 实测）
  var stReport = [];   // 批次 504 起「已收口」是张表：逐枚的地板／实跑在这里现读拼装
  if (!selfScripts.length) {
    selfBad.push('`package.json` 里一枚 `*:selftest` 口都数不到 —— 这一维失效比没有它更糟（正则写坏也长这样）：核对上面那条 match');
  } else if (!selfWiring) {
    selfBad.push('本文件读不回来或剥不干净，"由 `check.js` 真 spawn 过"那一维**没量** —— 读不出既不许当已挂，也不许反过来把所有尺判未挂（AGENTS #12）');
  } else {
    var selfLines = String(selfWiring).split(/\r?\n/);
    var spawned = {};
    var spawnBlind = [];   // 认不出跑的是哪把尺的 spawn 点 —— 单独一格，⛔ 压进「没挂」或「已挂」都行不通（AGENTS #12）
    var dynCands = {};     // 那一处点不出名字时，从**表行**（行首是 `[`）上圈候选（只用来分格，⛔ 当已挂）
    // 什么算「一处 spawn」：把 `--selftest` 那一行与往上 3 行拼成一串，在里面找 spawn 数组的参数位
    //    `spawnSync(process.execPath, [EXPR, '--selftest']`（`runTool([EXPR, '--selftest'])`／`execFileSync` 同形）。
    //    为什么不是 ±12 行泛取，也不是只问单行：±12 行会把 argv 表、`indexOf('--selftest')` 检查、别的尺名都算成
    //    证人（over-claim＝假绿）；只问单行又漏掉工具里那几处 `['…js',\n      '--selftest',` 换行形。窗口封顶 4 行。
    var SPAWN_ARG = /(?:spawnSync|execFileSync)\s*\(\s*process\.execPath\s*,\s*\[(.*?),\s*['"]--selftest['"]/;
    var SPAWN_ARG2 = /runTool\s*\(\s*\[(.*?),\s*['"]--selftest['"]/;
    /** 返回 text 里**最后**一枚匹配（带 `index`）；没有就返回 null。⛔ 用 `match(re)` 取第一枚。 */
    function lastMatch(text, re) {
      var g = new RegExp(re.source, re.flags.indexOf('g') >= 0 ? re.flags : re.flags + 'g');
      var out = null, mm;
      while ((mm = g.exec(String(text))) !== null) {
        out = mm;
        if (mm.index === g.lastIndex) g.lastIndex++;
      }
      return out;
    }
    // 顶格 `function ` 之前的边界：回溯常量声明不许跨到上一个函数去（同名 `var SRC` 在几项里都有）。
    function fnTop(lines, i) {
      for (var k = i; k >= 0; k--) if (/^function /.test(lines[k])) return k;
      return -1;
    }
    function fnEnd(lines, i) {
      for (var k = i + 1; k < lines.length; k++) if (/^function /.test(lines[k])) return k - 1;
      return lines.length - 1;
    }
    var NOT_A_TOOL = /^(?:path|process|__dirname|execPath|execSync|spawnSync|execFileSync|runTool|dirname|join|basename|ROOT|String|Number|Boolean|Object|Array|slice|test|match|indexOf|encoding|timeout)$/;
    var JS_LIT = /['\"]([A-Za-z0-9._\/-]+\.js)['\"]/g;
    // 别名解一层（现场 `var SRC_PATH = path.join(__dirname, SRC)` ＋ `var SRC = 'strip-comments.js'`）：
    //    只问一层，⛔ 递归到底 —— 链再长就当读不出，落 spawnBlind 那一格（AGENTS #12）。
    function findToolName(id, fromIdx, topIdx, depth) {
      for (var j = fromIdx; j > topIdx; j--) {
        var dm = selfLines[j].match(new RegExp('\\b(?:var|let|const)\\s+' + id + '\\s*=(.*)$'));
        if (!dm) continue;
        var lit = (dm[1].match(JS_LIT) || []).map(function (s) { return s.slice(1, -1); })[0];
        if (lit) return lit;
        if (depth <= 0) continue;
        var ids = (dm[1].match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || []);
        for (var q = 0; q < ids.length; q++) {
          if (NOT_A_TOOL.test(ids[q])) continue;
          var inner = findToolName(ids[q], j - 1, topIdx, depth - 1);
          if (inner) return inner;
        }
      }
      return '';
    }
    selfLines.forEach(function (ln, i) {
      if (ln.indexOf("'--selftest'") < 0 && ln.indexOf('"--selftest"') < 0) return;
      var ctx = selfLines.slice(Math.max(0, i - 3), i + 1).join(' ');
      // ⛔ 取窗口里的**第一枚**匹配 = 把紧挨着写的第二枚 spawn 的证人记到第一枚头上（批次 504 现场：
      //   四枚字面 spawn 连写，只有头一枚登记上，另外三枚被这一项说成「没人跑」—— 假红那一形，
      //   口径同批次 491「把别人的活计说成没干」）。取**离当前行最近**的那一枚才对。
      var sA = lastMatch(ctx, SPAWN_ARG), sB = lastMatch(ctx, SPAWN_ARG2);
      var site = (sA && sB) ? (sB.index > sA.index ? sB : sA) : (sA || sB);
      if (!site) return;   // 不是 spawn 调用点（npm scripts 表、indexOf 检查都落在这格）
      var expr = site[1];
      // 字面量允许带目录（现场 `var SRC = 'tools/check-concurrency.js'`；上一发把类写成 [A-Za-z0-9._-] 认不出 `/`）
      var got = (expr.match(JS_LIT) || []).map(function (s) { return s.slice(1, -1); });
      if (!got.length) {
        var top = fnTop(selfLines, i);
        (expr.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || []).forEach(function (id) {
          if (NOT_A_TOOL.test(id)) return;
          var hit = findToolName(id, i - 1, top, 1);
          if (hit) got.push(hit);
        });
      }
      if (!got.length) {
        // 循环 spawn 那一形（`X.forEach(function (pair) { … path.basename(file) … })`）名字确实点不出，
        //    但它遍历的那张表就在附近：现场判定层那一发每轮真跑 field-bridge／field-logs 两支，
        //    把它们并进「没人跑」与并进「已挂」同样是假话 —— 圈成候选、单独占第三格（AGENTS #12）。
        // ⚠️ 候选只从**表行**圈（剥完注释后行首是 `[` 的那些行），⛔ 拿整个函数里出现过的 `.js` 字面量当候选：
        //    批次 491 的 K5 摘刀实测到那样会把一句毫不相干的引用也圈进来（「未收口」3 枚被说成 2 枚），
        //    与 ±12 行泛取同族。圈不到就照旧算「认不出归属」，仍只报不判。
        var cands = [];
        for (var q = (top < 0 ? 0 : top); q <= fnEnd(selfLines, i); q++) {
          if (!/^\s*\[/.test(selfLines[q])) continue;
          (selfLines[q].match(JS_LIT) || []).forEach(function (s2) { cands.push(s2.slice(1, -1)); });
        }
        cands.forEach(function (n2) { dynCands[n2.split('/').pop()] = '第 ' + (i + 1) + ' 行那处循环 spawn'; });
        spawnBlind.push('第 ' + (i + 1) + ' 行 `' + expr.slice(0, 40) + '`（表行候选 ' + cands.length + ' 枚）');
        return;
      }
      got.forEach(function (f) { spawned[f.split('/').pop()] = 1; });
    });
    function selfMounted(tool) {
      var re = new RegExp('node tools/' + tool.replace(/\./g, '\\.') + '\\b[^&|]*--selftest');
      return re.test(testChain) || !!spawned[tool];
    }
    SELFTEST_CLEARED.forEach(function (e) {
      var tool = e.tool;
      if (!selfScripts.some(function (s) { return s.tool === tool; })) {
        selfBad.push('已收口名单里的 `' + tool + '` 在 `package.json` 里已经没有 `*:selftest` 口 —— 名单该删这一条，否则这一维在盯一把不存在的尺');
        return;
      }
      if (!selfMounted(tool)) {
        selfBad.push('已收口的 `' + tool + '` 的逐格对照不在 `npm test` 覆盖里（链上没带 `--selftest`、本文件也没 spawn 它）—— 那一族的格子被删掉时不会有人听见');
      }
    });
    selfScripts.forEach(function (s) {
      if (SELFTEST_CLEARED.some(function (e) { return e.tool === s.tool; }) || selfMounted(s.tool)) return;
      if (dynCands[s.tool]) { selfUnnameable.push(s.tool + '（' + dynCands[s.tool] + '）'); return; }
      selfUntouched.push(s.tool + '（`npm run ' + s.name + '`）');
    });
    // 已收口那几枚各自的格数地板：逐枚真跑一发，格数从**它自己打印那一句**读回来（⛔ 文档里再抄第二份，队列 #158）。
    // ⚠️ 每枚只认自己那一句的形（`rx`）：措辞改了就读不回来，读不回来**单独占一格**，不许顺势当通过（§2 #12）。
    // ⚠️ spawn 点**逐枚写成字面量**（批次 504 现场）：本项认「本文件真 spawn 过」只认参数位上那枚工具名，
    //   把这里收成一枚 `spawn(e.tool)` 之后四枚全掉进「点不出名字」，已收口那一维当场自己失明（第 22 项 c 段那一句）。
    //   表里加一枚而这里漏一行，由下面 `无 spawn 点` 那一格点名，⛔ 塌进「已挂」。
    var ST_OPTS = { encoding: 'utf8', timeout: 60000 };
    var stSpawn = {};
    stSpawn['audit-doc-selftest-counts.js'] = spawnSync(process.execPath, [path.join(__dirname, 'audit-doc-selftest-counts.js'), '--selftest'], ST_OPTS);
    stSpawn['audit-floor-series.js'] = spawnSync(process.execPath, [path.join(__dirname, 'audit-floor-series.js'), '--selftest'], ST_OPTS);
    stSpawn['check-agents-bloat.js'] = spawnSync(process.execPath, [path.join(__dirname, 'check-agents-bloat.js'), '--selftest'], ST_OPTS);
    stSpawn['restore-hygiene.js'] = spawnSync(process.execPath, [path.join(__dirname, 'restore-hygiene.js'), '--selftest'], ST_OPTS);
    stReport = [];
    SELFTEST_CLEARED.forEach(function (e) {
      var res = stSpawn[e.tool];
      if (!res) {
        selfBad.push('已收口名单里有 `' + e.tool + '`，本文件却**没有它的字面 spawn 点** —— 那一枚的格数今天压根没量（读不出当失败，⛔ 落进「已收口」）');
        stReport.push(e.tool + ' 无 spawn 点');
        return;
      }
      var out = String(res.stdout || '') + String(res.stderr || '');
      var mm = out.match(e.rx);
      if (res.error) {
        selfBad.push('`' + e.tool + '` 的逐格对照 spawn 不起来：' + res.error.message + ' —— 读不出当失败，⛔ 落进「已收口」');
        stReport.push(e.tool + ' 读不出');
        return;
      }
      if (res.status !== 0) {
        selfBad.push('`' + e.tool + '` 的逐格对照是红的（退码 ' + res.status + '）—— 它自己都没绿，谈不上盯着别人的格数');
        stReport.push(e.tool + ' 红');
        return;
      }
      if (!mm) {
        selfBad.push('`' + e.tool + '` 跑绿了，但打印里读不回它那句格数（要 `/自测通过…共 N 格/` 或 `/自证共 N 格全部通过/` 一形）—— 地板没有真源，单独占一格');
        stReport.push(e.tool + ' 读不回格数');
        return;
      }
      var n = Number(mm[1]);
      stReport.push(e.tool + ' 地板 ' + e.floor + '／实跑 ' + n + ' 格');
      if (n > e.floor) {
        selfBad.push('`' + e.tool + '` 的地板比实跑松了 ' + (n - e.floor) + ' 格（下限 ' + e.floor + '，实跑 ' + n + '）—— 加了格子没回来钉地板，那几格余量正是"删掉的那格不会自己喊"的藏身处（批次 459 那一形）');
      } else if (n < e.floor) {
        selfBad.push('`' + e.tool + '` 的逐格对照只报了 ' + n + ' 格（下限 ' + e.floor + '）—— 有格被跳过或删掉时，"全绿"这两个字就没有内容');
      }
    });
    // 「点不出名字的 spawn 点」那一格从此参与红绿（批次 509／队列 #320）：靠循环或变量拼出来的挂法，本项认不出
    //   它跑的是哪把尺，那把尺的 selftest 格子被删掉时不会有人听见 —— 只报不判等于给这一族留了藏身处。
    //   读不出那一维在上面已单独出声（AGENTS §2 #12），这里判的是「量到了却点不出名字」的枚数。
    if (spawnBlind.length > SELF_MAX_BLINDSITE) {
      selfBad.push('点不出名字的 spawn 点有 ' + spawnBlind.length + ' 处（上限 ' + SELF_MAX_BLINDSITE + '）：' + spawnBlind.join(' / ') +
        ' —— 那一形本项认不出跑的是哪把尺，删掉那把尺的格子照样全绿；正解是把工具名写在参数位上（逐枚字面），⛔ 放宽这一枚上限');
    }
  }
  selfBad.forEach(function (s) { msg.push(s); });
  if (msg.length) {
    fail('独立套件挂载未过：' + msg.join('\n      ') +
      '\n      （留在链外的只有 ' + Object.keys(HEAVY).join(' / ') + '，其余秒级套件必须跟着 `npm test` 跑）');
    return;
  }
  pass('独立套件挂载（链内 ' + expected.length + ' 个 + 链外重件 ' + Object.keys(HEAVY).length +
    ' 个，排除项均有脚本可跑；工具侧 `*:selftest` 口 ' + selfScripts.length + ' 枚，判据盯已收口那 ' +
    SELFTEST_CLEARED.length + ' 枚（名单下限 ' + SELF_MIN_CLEARED + '；逐枚现读：' + (stReport.join('｜') || '无') + '），另有 ' +
    selfUntouched.length + ' 枚未收口只报不判：' + (selfUntouched.join(' / ') || '无') +
    '；点不出名字的 spawn 点 ' + (spawnBlind || []).length + ' 处（' + ((spawnBlind || []).join(' / ') || '无') +
    '），其中候选圈到 ' + (selfUnnameable || []).length + ' 枚只报不判：' + ((selfUnnameable || []).join(' / ') || '无') +
    ' —— 三格各占各的，⛔ 既不算已挂、也不算没挂（AGENTS #12）');
}

// ---------------------------------------------------------------------------
// 23. 夹具 HTML 必须能被浏览器解析（批次 48）
//
// 要拦的是这一族：夹具照着**日志摘录**写，于是 `javascript:` 里少一个右括号
// —— `String(src).slice(0, 40)` 那个长度是摘录宽度，不是页面真串。
// 批次 47 的反向验证给出的是**否证**：把坏形状注回去，沙盒那条「场景结束无未捕获
// 页面异常」读到 3 秒仍是 `pageErrors:0` —— 浏览器压根没跑那段程序，
// 于是「页面静默丢掉整块脚本」和「代码坏了」在断言里长得一模一样。
// 这一族只能静态量：每段内联 `<script>` 与每个 `javascript:` URL 过一次
// `new vm.Script`（真源 tools/fixture-parse-guard.js），解析不了就报红。
// ---------------------------------------------------------------------------
function checkFixtureParsable() {
  var guard;
  try {
    guard = require('./fixture-parse-guard.js');
  } catch (e) {
    fail('夹具可解析守卫加载失败：' + String((e && e.message) || e));
    return;
  }

  // ---- 阴性对照：先证明这道闸关得上 ----
  // 前两格证明它**会响**（坏内联体 / 坏 javascript: URL 各一条）；
  // 第三格证明它**不误报**，且带 `src=` 的外链脚本与 `type="application/json"`
  // 不算程序 —— 那两样浏览器也不会跑，扫了只会造出假红。
  var CASES = [
    { name: '内联 <script> 体少一个右括号', want: 1,
      html: '<html><body><script>var a = (function(){document.open</script></body></html>' },
    { name: 'javascript: URL 少一个右括号', want: 1,
      html: '<html><body><a href="javascript:void(function(){document.open">go</a></body></html>' },
    { name: '干净夹具（含外链脚本与 JSON 脚本，不许误报）', want: 0,
      html: '<html><body><script>var a = (function(){return 1;})();</script>' +
        '<a href="javascript:void(0)">go</a>' +
        '<script src="./not-inlined.js"></script>' +
        '<script type="application/json">{"broken": </script></body></html>' }
  ];
  var bad = [];
  CASES.forEach(function (c) {
    var n;
    try { n = guard.problemsIn('阴性对照/' + c.name, c.html).length; }
    catch (e2) { bad.push(c.name + '：探测本身抛了 ' + String((e2 && e2.message) || e2)); return; }
    if (n !== c.want) bad.push(c.name + '：应报 ' + c.want + ' 条，实际 ' + n + ' 条');
  });
  if (bad.length) {
    fail('夹具可解析守卫的阴性对照不成立（守卫失效比没有守卫更糟）：\n      ' + bad.join('\n      '));
    return;
  }

  // ---- 接线自证：守卫写好了但没人调用 = 没有守卫 ----
  var e2eSrc = read('tools/browser-e2e.js');
  var wiring = [];
  var e2eWiring = wiringFace(e2eSrc);   // 队列 #287：接线只问有效行
  if (e2eWiring.indexOf("require('./fixture-parse-guard.js')") < 0) wiring.push('没有 require 这个守卫');
  if (e2eWiring.indexOf('scanFixture(urlPath, fixtureHtml)') < 0) wiring.push('serve 那一步没把正要发出去的 HTML 交给 scanFixture()');
  if (e2eWiring.indexOf('FIXTURE_PROBLEMS.length') < 0) wiring.push('收尾没有把 FIXTURE_PROBLEMS 报出来');
  if (e2eWiring.indexOf('--validate-fixtures') < 0) wiring.push('没有 --validate-fixtures 全表入口');
  if (wiring.length) {
    fail('夹具守卫在 tools/browser-e2e.js 里没接到位：' + wiring.join('、'));
    return;
  }

  // ---- 扫全表：MOCK_PAGES 每一页逐页生成并解析（定向跑只覆盖访问过的那几页） ----
  // 为什么走子进程：MOCK_PAGES 住在 browser-e2e.js 里，而那个文件末尾就是 `main()`，
  // 直接 require 会把整套真实 Edge 端到端拉起来。
  // ⚠️ 与 checkFontTable 同一个教训：spawn **本身**失败时（实测本机 `spawnSync node.exe → EBUSY`）
  // stdout/stderr 都是空的，不把 `result.error` 打出来，报出来就是一句「扫不了」后面什么都没有。
  // EBUSY 是瞬时的，所以重试一次；两次都不行才报红 —— 报红也比静默跳过好。
  var script = path.join(__dirname, 'browser-e2e.js');
  var VALIDATE_SCAN_FLAG = '--validate-fixtures';
  var result = null;
  for (var attempt = 0; attempt < 2; attempt++) {
    result = spawnSync(process.execPath, [script, VALIDATE_SCAN_FLAG], { encoding: 'utf8', timeout: 60000 });
    // 只有 EBUSY 这类**起不来**才值得重试；挂住（ETIMEDOUT）再跑一遍只会多等 60 秒。
    if (!result.error || result.error.code === 'ETIMEDOUT') break;
  }
  if (result.error) {
    // 两种失败输出都是空的，原因完全不同，必须分开说（否则又是一次「诊断把真原因吞掉」）：
    // EBUSY = 本机 spawn 抖动；ETIMEDOUT = 子进程**挂住** —— 扫 71 页本是秒级的事，
    // 挂住多半是那个分支没收尾、把启动器也叫起来了（批次 48 实测）。
    var hint = result.error.code === 'ETIMEDOUT'
      ? '（60 秒没返回：扫全表本该是秒级，怀疑它掉进了启动器）'
      : '（已重试一次）';
    fail('夹具全表扫描的子进程没跑成' + hint + '：' + String(result.error) +
      '\n      status=' + result.status + ' signal=' + result.signal);
    return;
  }
  var out = String((result.stdout || '') + (result.stderr || '')).trim();
  if (result.status !== 0) {
    fail('夹具里有浏览器解析不了的程序：\n      ' +
      (out ? out.split('\n').join('\n      ') : '（子进程没有输出，status=' + result.status + '）'));
    return;
  }
  pass('夹具 HTML 可解析（' + out.split(/\r?\n/).filter(Boolean).join('；') + '；含 3 格阴性对照）');
}

// ---------------------------------------------------------------------------
// 24. 跨域裸读必须有保护（AGENTS.md §2 第 1 条的机检）
// ---------------------------------------------------------------------------
// 这条规矩原本只写在文档里、靠人自觉，而它的失败模式正是文档自己承认「最难查」的那类：
// 裸读跨域 iframe 的 `.document` 抛 SecurityError，异常冒泡到 `_runTick` 就把整轮调度
// 静默打断 —— 页面不报错、日志不动，看起来像「扩展没干活」。
//
// ⚠️ 期望数字在**这里**各写一份，不照抄 `audit.SELF_CASES[].expect`。
// 照抄的话，「把 expect 改成实际值」就能让自检永远绿 —— 那是假绿的另一个形状。
// 这个审计的上一版就是反例：它按「行」判 try 保护，于是同行闭合的
// `try { doc = frame.contentDocument; } catch (eCross) { return null; }`
// 被报成危险，干净树也 exit 1（`62-tasks-run.js` 的 `_voteOverlayDocReady`）；
// 再上一版漏了正则字面量，吞掉半份文件之后报「0 处」。
// **误报和漏报都会训练人忽略这道闸**，所以九格按 pin 逐格复算，两个方向都得有格子。
function checkSafedocGuard() {
  var audit;
  try {
    audit = require('./audit-safedoc.js');
  } catch (e) {
    fail('跨域裸读审计加载失败：' + String((e && e.message) || e));
    return;
  }

  var WANT = {
    'same-line-try': { reads: 1, risky: 0, guarded: 1 },
    'multiline-try': { reads: 1, risky: 0, guarded: 1 },
    'no-try': { reads: 1, risky: 1, guarded: 0 },
    'catch-body': { reads: 1, risky: 1, guarded: 0 },
    'after-regex': { reads: 1, risky: 1, guarded: 0 },
    'inside-helper': { reads: 1, risky: 0, guarded: 0, inHelpers: 1 },
    'comment-only': { reads: 0, rawHits: 2 },
    'unclosed-block': { reads: 0, lexerProblems: 1 },
    'template-depth': { reads: 1, risky: 0, guarded: 1 }
  };

  var cases = audit.SELF_CASES || [];
  var bad = [];
  Object.keys(WANT).forEach(function (pin) {
    var hit = cases.filter(function (c) { return c.pin === pin; });
    if (hit.length !== 1) {
      bad.push(pin + '：这一格应当恰好 1 个，实际 ' + hit.length + ' 个（自检格子被删掉或重复了）');
      return;
    }
    var got;
    try {
      got = audit.scanSource('(自检)/' + pin, hit[0].src.join('\n'));
    } catch (e2) {
      bad.push(pin + '：复算时审计抛了 ' + String((e2 && e2.message) || e2));
      return;
    }
    var want = WANT[pin];
    Object.keys(want).forEach(function (field) {
      var actual = field === 'lexerProblems' ? got.lexerProblems.length : got[field];
      if (actual !== want[field]) {
        bad.push(pin + '：' + field + ' 应为 ' + want[field] + '，审计给出 ' + actual);
      }
    });
    if (got.alignmentProblems.length) {
      bad.push(pin + '：对位自证不过 —— ' + got.alignmentProblems.join('；'));
    }
  });
  var selfBad = audit.runSelfCheck();
  if (selfBad.length) {
    bad.push('审计自带的自检不过 ' + selfBad.length + ' 格：' + selfBad.join('；'));
  }
  if (bad.length) {
    fail('跨域裸读审计的九格阴性对照不成立（会误报的守卫比没有守卫更害人）：\n      ' +
      bad.join('\n      '));
    return;
  }

  // ---- 接线自证：它得真的在扫那 16 份片段，而不是构建产物或一个空目录 ----
  var dirName = rel(audit.DIR);
  if (dirName !== 'src/page') {
    fail('跨域裸读审计的目录指错了：实际 ' + dirName +
      '（要扫源码片段 src/page，不是构建产物 page.js）');
    return;
  }
  var results;
  var sum;
  try {
    results = audit.scanDir(audit.DIR);
    sum = audit.summarize(results);
  } catch (e3) {
    fail('扫 src/page 时审计抛了：' + String((e3 && e3.message) || e3));
    return;
  }
  var realCount = fs.readdirSync(audit.DIR).filter(function (f) {
    return /\.js$/.test(f);
  }).length;
  if (sum.files !== realCount) {
    fail('跨域裸读审计只扫了 ' + sum.files + ' 份，src/page 里实有 ' + realCount +
      ' 份 .js —— 扫过的不是要保护的那批文件');
    return;
  }
  // ⚠️ 「0 处命中」必须能和「根本没走到」区分开。安全助手本体（`_safeDocOf` /
  // `_safeWinDoc`）**自己就要读 contentDocument**，所以一处都没有只可能是词法器
  // 或目录坏了。这一格今天实测是三十多处命中。
  if (sum.reads <= 0) {
    fail('跨域裸读审计一处都没命中 —— 这不可能是真的（安全助手本体里必然有），' +
      '怀疑词法器把内容吞掉了');
    return;
  }
  if (sum.problems.length) {
    fail('跨域裸读审计自己的对位/词法自证没过，它报的「没有保护 0 处」不可信：\n      ' +
      sum.problems.join('\n      '));
    return;
  }
  if (sum.risky > 0) {
    fail('src/page 里有 ' + sum.risky +
      ' 处裸读跨域 document 没被 try 包住（AGENTS.md §2 第 1 条；改用 _safeDocOf() / _safeWinDoc()，' +
      '或把这一处放进 try 并留兜底）：\n      ' +
      sum.riskyRows.map(function (r) {
        return r.file + ':' + r.line + ':' + r.col + ' [' + r.fn + '] 当下在 ' + r.frameKind +
          ' 里 → ' + r.text.slice(0, 90);
      }).join('\n      '));
    return;
  }
  pass('跨域裸读必须有保护（' + sum.files + ' 份片段共 ' + sum.reads + ' 处命中：try 体内 ' +
    sum.guarded + ' 处、安全助手内 ' + sum.inHelpers + ' 处、裸奔 0 处；' +
    '九格阴性对照按 pin 逐格复算 + 每一处行列回原文核对）');
}

// ---------------------------------------------------------------------------
// 25. 公开文档的 markdown 表格不许有"列数和表头不一样"的行
// ---------------------------------------------------------------------------
// GitHub 渲染表格时，**代码片段里的竖线不转义也算列分隔符** —— 那一行会向右溢、
// 多出来的格变成新列，网页上读起来是断的。这类损坏不进任何测试：文件语法正常、
// 自检/集成/e2e 全绿，只有用户在 GitHub 上读那一页时看得见。
// 2026-11-14 抓到 4 行（README §6 #52、HANDOVER §9 三行），其中一行还是**两条被并成一条**
// —— 竖线计数顺带能抓到这种损坏。
//
// 批次 296 / 队列 #105 起，这一项**还核围栏配对**：一发没关的 ``` 把后面到文末整篇变成代码
// （`tools/README.md` 现场躺着那样一发，54 行不再渲染）。这一族**同一条尺**（`audit-md-tables.js`
// 里那台跳表格用的围栏状态机），不新开自检项 —— 口径同批次 148 / 151 / 157 / 168 / 184 / 191。
//
// 批次 524 / 队列 #335 起，**同一条尺**还管「bullet 粘在上一行句末后面」那一族（`CHANGELOG.md` 批次 522
// 那一节的发布腿就是这么躺了九个批次：GitHub 只渲染出前一条 `<li>`、那半条在页面上不存在，而台账那一族
// 的行首锚点对它恒不可见）。仍然**不新开自检项** —— 口径同上。
//
// 批次 525 / 队列 #336 起，同一把尺再加两样：① 管「表被空行切成无表头碎片」那一族（GFM 一见空行就收表，
// 后面照抄表头格数的竖线行没有表头、渲染成裸文本，而旧的表块条件"要连续两枚以上且第二行得分隔行"
// 对这种碎片恒不可见）；② 射程从 git 跟踪文档扩到**交接面**（`.workbuddy/partners/` 下的板 + `brief-*.md`，
// 那正是三个会话唯一认的交接物，却因为被 gitignore 而一直没尺管）。仍然**不新开自检项**。
//
// ⚠️ 期望数字在**这里**各写一份，不照抄 `audit.SELF_TEST[].want`（同第 24 项的规矩：
// 照抄的话，把 want 改成实际值就能让自检永远绿）。而**要报与不报各几格**不在这里手抄 ——
// 由审计自己的 `cellCensus()` 现场读回，并且「期望表的名单」与「审计的格子」**逐名对账**，
// 多一格少一格都红：这样"往审计里加格子却忘了在这边登记期望"就没有出路（批次 142 那一族）。
// **会误报的守卫和没有守卫一样害人**：负向那几格（转义写法、围栏代码块里的表样行、
// 以竖线开头但没有分隔行的正文、合法省略行尾竖线、散文里提到的竖线、
// 孤行格数对得上但表没接着写、围栏成对且末行就是闭合）少一格都不行，
// README 里大量 ASCII 图就靠它们不炸。
function checkMarkdownTables() {
  var audit;
  try {
    audit = require('./audit-md-tables.js');
  } catch (e) {
    fail('文档表格审计加载失败：' + String((e && e.message) || e));
    return;
  }

  var WANT = {
    '干净三列表 → 不报': 0,
    '格里有未转义竖线 → 要报': 1,
    '同一处写成转义 → 不报': 0,
    '围栏代码块里的表样行 → 不报': 0,
    '正文以竖线开头但没有分隔行 → 不报': 0,
    '两列表被写成三列 → 要报': 1,
    // 后六格是 2026-11-18 补的两族盲区（旧口径**数竖线根数**，对这两族恒绿：
    // 行尾竖线外续了句子的行，根数与规整行**相等**；缺行首竖线的行压根不在表里）
    '行尾竖线外续了句子 → 要报': 1,
    '行尾只贴一对 HTML 注释也算外溢 → 要报': 1,
    '没写行尾竖线但格数正好 → 不报': 0,
    '缺行首竖线把表截断 → 要报': 1,
    '表后一句散文提到竖线 → 不报': 0,
    '孤行格数对得上但表没接着写 → 不报': 0,
    // 围栏配对那一族（批次 296 / 队列 #105）：两格各钉一半 —— 摘掉"文末还开着就报"红前一格，
    // 摘掉"同种符才算闭合"（闭合那一支）红后一格。
    '围栏开了到文末没关 → 要报': 1,
    '围栏成对且末行就是闭合 → 不报': 0,
    // 粘连 bullet 那一族（批次 524 / 队列 #335）：**四格阴性各钉自己那道闸**（行内代码打码、表格行不参与、
    // 围栏跳过、判据不许放宽成「任何 `-` 都要在行首」），两格阳性分别钉「逐处报」与「至少抓到一处」。
    'bullet 粘在上一行句末后面 → 要报': 1,
    '同一枚 bullet 写在行首 → 不报': 0,
    '那一形只出现在行内代码里 → 不报': 0,
    '那一形在围栏代码块里 → 不报': 0,
    '那一形在表格行里 → 不报': 0,
    '同一行粘连两处 → 要报两条': 2,
    // 无表头碎片那一族（批次 525 / 队列 #336）：三格阴性各钉一条窄闸 —— 摘掉「下一行是分隔行就算新表」
    // 红第二格、摘掉「格数须与表头相等」红第三格、把这一族接在围栏状态机外面红第四格。
    '表被空行切成无表头碎片 → 要报': 1,
    '空行后另起一张带表头的表 → 不报': 0,
    '碎片格数与表头不等 → 不报': 0,
    '碎片那一形在围栏代码块里 → 不报': 0
  };

  var cells = audit.SELF_TEST || [];
  var bad = [];
  Object.keys(WANT).forEach(function (name) {
    var hit = cells.filter(function (c) { return c.name === name; });
    if (hit.length !== 1) {
      bad.push(name + '：这一格应当恰好 1 个，实际 ' + hit.length + ' 个（对照格被删掉或重复了）');
      return;
    }
    var got;
    try {
      got = audit.scanText(hit[0].text).length;
    } catch (e2) {
      bad.push(name + '：复算时审计抛了 ' + String((e2 && e2.message) || e2));
      return;
    }
    if (got !== WANT[name]) {
      bad.push(name + '：应报 ' + WANT[name] + ' 条，审计给出 ' + got + ' 条');
    }
  });
  // ---- 格数对账：审计的格子与这份期望表**逐名相等**，且不许有重名 ----
  // 「往审计里加一格、忘了在这边登记期望」与「把期望表里某格删掉」都会让这条闸静默缩范围
  // （§2 #18「声明覆盖的范围与实际走的分支之间的差，不会自己喊出来」）。
  var cen = typeof audit.cellCensus === 'function' ? audit.cellCensus() : null;
  if (!cen) {
    fail('文档表格审计读不出 cellCensus() —— 第 25 项的格数对账与文档手抄数核都失去真源，' +
      '不许当成"没有格子要核"');
    return;
  }
  var wantNames = Object.keys(WANT);
  var cellNames = cells.map(function (c) { return c.name; });
  var onlyInTool = cellNames.filter(function (n) { return wantNames.indexOf(n) < 0; });
  var onlyInCheck = wantNames.filter(function (n) { return cellNames.indexOf(n) < 0; });
  var dupCells = cellNames.filter(function (n, k) { return cellNames.indexOf(n) !== k; });
  if (onlyInTool.length || onlyInCheck.length || dupCells.length) {
    fail('文档表格审计的对照格与第 25 项的期望表对不上（' + cen.total + ' 格 / 期望 ' + wantNames.length + ' 格）：' +
      (onlyInTool.length ? ' 审计里有、期望表没登记 [' + onlyInTool.join('、') + ']' : '') +
      (onlyInCheck.length ? ' 期望表里有、审计交不出 [' + onlyInCheck.join('、') + ']' : '') +
      (dupCells.length ? ' 重名格 [' + dupCells.join('、') + ']' : ''));
    return;
  }
  if (audit.selfCheck().length) {
    bad.push('审计自带的 ' + cen.total + ' 格对照没过：' + audit.selfCheck().join('；'));
  }
  if (bad.length) {
    fail('文档表格审计的 ' + cen.total + ' 格阴性对照不成立（会误报的守卫比没有守卫更害人）：\n      ' +
      bad.join('\n      '));
    return;
  }

  // ---- 接线自证：清单要真的含 GitHub 首页那几份，且不碰 legacy ----
  var files = audit.markdownFiles();
  var need = ['README.md', 'HANDOVER.md', 'AGENTS.md'];
  var missing = need.filter(function (n) { return files.indexOf(n) < 0; });
  if (missing.length) {
    fail('文档表格审计的清单里缺 ' + missing.join('、') +
      ' —— GitHub 首页那一页压根没被扫到');
    return;
  }
  if (files.some(function (f) { return f.indexOf('legacy/') === 0; })) {
    fail('文档表格审计扫到了 legacy/ 下的 .md（那是死代码区，第 25 项只管公开面）');
    return;
  }

  var res;
  try {
    res = audit.scanAll();
  } catch (e4) {
    fail('扫公开文档时审计抛了：' + String((e4 && e4.message) || e4));
    return;
  }
  if (res.files !== res.total) {
    fail('文档表格审计只读了 ' + res.files + ' 份，清单里共 ' + res.total +
      ' 份 .md —— 有文件读不到，「没有不一致」是假的');
    return;
  }
  // ---- 交接面那一维（批次 525 / 队列 #336）：它不在 git 清单里，只能由审计自己按目录读盘 ----
  // 三格必须分开（§2 #12）：目录不在盘上 / 在盘上有份读不到 / 逐份读过。**目录在盘上却一份都没认出**
  // 也单独判红 —— 那正是"筛选式静默变 0 命中"的形状（§5 判据自指那一族：0 条与没干活同形）。
  var hv = res.handover;
  if (!hv) {
    fail('文档表格审计交不出 handover 读数 —— 交接面（.workbuddy/partners 下的板与 brief）这一维没有量过，' +
      '不许把公开面那 ' + res.files + ' 份的绿灯当成"表格都核过了"');
    return;
  }
  if (hv.exists && hv.total === 0) {
    fail('交接面目录 ' + hv.dir + ' 在盘上，却一份都没认出（板 + brief-*.md 全为 0）—— ' +
      '要么清单口径坏了，要么交接物被挪走了，「交接面 0 处不符」是假的');
    return;
  }
  if (hv.exists && hv.read !== hv.total) {
    fail('交接面共 ' + hv.total + ' 份只读到 ' + hv.read + ' 份（读不到：[' + hv.unreadable.join('、') + ']）—— ' +
      '有交接文件没被扫，「没有不一致」是假的');
    return;
  }
  if (hv.exists && hv.files.indexOf('board.md') < 0) {
    fail('交接面清单里没有 board.md（现读 ' + hv.files.length + ' 份）—— 三个会话唯一认的交接物不在射程里，' +
      '这一轮的「交接面干净」不成立');
    return;
  }
  var hvBrief = hv.files.filter(function (f) { return /^brief-.*\.md$/.test(f); }).length;
  // 明细只在"真的逐份读过"那一格后面接：不在盘上那一格后面跟一句「板 1 枚独占」就是在编读数（§2 #12）
  var hvLine = (typeof audit.handoverLine === 'function' ? audit.handoverLine(hv)
    : '交接面：审计交不出 handoverLine()（⛔ 当成没有量过）') +
    (hv.exists ? '（板 1 枚独占 + brief ' + hvBrief + ' 枚）' : '');
  // 先点名坏行，再谈自证：否则真坏的那一行会被下面的反向验证抢掉，
  // 报出来的是「反向验证没过」，人得自己反推到底哪儿坏了。
  if (res.problems.length) {
    fail('文档（git 跟踪 ' + res.files + ' 份 + ' + hvLine + '）里有 ' + res.problems.length +
      ' 处表格列数与表头不一致、有一张表被空行切成无表头碎片、有围栏到文末没闭合、或把一枚 bullet 粘在上一句的句末后面' +
      '（GitHub 把前者渲染成溢出的多列、把碎片渲染成一段裸文本、把后者后面的整篇渲染成代码、把粘着的 bullet 压进前一条 `<li>` 里）；' +
      '竖线写成 `\\|`、并成一条的补回换行、缺行首竖线的补回竖线、表中间那枚空行删掉、多余的围栏删掉、粘着的 bullet 在句末断开让它回到行首）：\n      ' +
      audit.summarize(res).join('\n      '));
    return;
  }

  // ---- 反向验证（拿真文档的形状，不是合成夹具）----
  // 只测合成夹具的话，"README 里一张表都没认出来"和"扫描器只对短文本有效"都会照样报 0 条 ——
  // 那正是本项最危险的假绿：干净结论和没干活长得一模一样。
  var readme;
  try {
    readme = fs.readFileSync(path.join(audit.ROOT, 'README.md'), 'utf8');
  } catch (e3) {
    fail('文档表格审计读不到 README.md：' + String((e3 && e3.message) || e3));
    return;
  }
  var rlines = readme.split(/\r?\n/);
  var sepRow = /^\s*\|[\s:|-]+\|\s*$/;
  var firstTable = -1;
  // 第三刀（摘行首竖线）要一张**至少两行数据**的真表：断表判据要求那一行**后面还接着写**，
  // 只有一行数据的表摘掉它就没有"后面那一段"，注入会合法地一条不报 —— 那一刀等于没测。
  var twoRow = -1;
  var fenced = null;
  for (var t = 0; t + 2 < rlines.length; t++) {
    var fm = /^\s*(`{3,}|~{3,})/.exec(rlines[t]);
    if (fm) {
      var mark = fm[1].charAt(0);
      if (!fenced) fenced = mark;
      else if (fenced === mark) fenced = null;
      continue;
    }
    if (fenced) continue;
    if (/^\s*\|/.test(rlines[t]) && sepRow.test(rlines[t + 1]) &&
        rlines[t + 1].indexOf('-') >= 0 && /^\s*\|/.test(rlines[t + 2])) {
      if (firstTable < 0) firstTable = t;
      if (twoRow < 0 && /^\s*\|/.test(rlines[t + 3]) && !sepRow.test(rlines[t + 3])) twoRow = t;
      if (firstTable >= 0 && twoRow >= 0) break;
    }
  }
  if (firstTable < 0) {
    fail('文档表格审计在 README.md 的正文（围栏代码块之外）里认不出任何一张表 —— ' +
      '它报的「0 条不一致」不可信，怀疑扫描口径与真实文档脱节');
    return;
  }
  if (twoRow < 0) {
    fail('反向验证第三刀要一张**至少两行数据**的真表（断表判据要求那一行后面还接着写），' +
      'README.md 正文里找不出这样的表 —— 那一刀不能省，省了「表被一行截断」这一族就没人自证');
    return;
  }
  // ⚠️ 注入打在**整份 README** 上、判据用**增量**（多报恰好 1 条），不截三行片段：
  // 截片段的话，"扫描器只对夹具有效、对几百行的真文档失效"这一类坏法照样绿。
  var poisonedRows = rlines.slice(0);
  poisonedRows[firstTable + 2] = poisonedRows[firstTable + 2] + ' 多出来的一格 |';
  var before = audit.scanText(readme).length;
  var after = audit.scanText(poisonedRows.join('\n')).length;
  if (after !== before + 1) {
    fail('文档表格审计的反向验证没过：把 README.md:' + (firstTable + 3) +
      ' 那一行多加一格，应在原本的 ' + before + ' 条之上多报 1 条，实际共报 ' + after +
      ' 条 —— 这条闸对真实文档（整份几百行）失效，它报的「一致」不可信');
    return;
  }
  // 第二刀：**把句子写在收尾竖线外面** —— 旧口径（数竖线根数）对这一族恒绿，
  // 而 2026-11-18 实测 HANDOVER.md 里 15 行就是这个形状（GitHub 把它们渲染成多出来的一列）。
  var tailRows = rlines.slice(0);
  tailRows[firstTable + 2] = String(tailRows[firstTable + 2]).replace(/\s+$/, '') +
    ' <!-- 写在竖线外面的一句 -->';
  var tailRes = audit.scanText(tailRows.join('\n'));
  var tailOnRow = tailRes.filter(function (p) { return p.line === firstTable + 3; }).length;
  if (tailRes.length !== before + 1 || tailOnRow !== 1) {
    fail('文档表格审计对「收尾竖线外面还有文字」这一族没抓到：把 README.md:' + (firstTable + 3) +
      ' 的行尾竖线后面续一句，应恰好在原本 ' + before + ' 条之上多报 1 条并点名到那一行，' +
      '实际共报 ' + tailRes.length + ' 条、落在该行 ' + tailOnRow + ' 条 —— ' +
      '旧口径数的是竖线根数：规整行是「格数 + 1 根」、这种行是「格数根」，两者相等所以恒绿');
    return;
  }

  // 第三刀：**摘掉一行的行首竖线**（GFM 一见不以竖线开头的行就收表，后面整段不再是表）。
  var brokenRows = rlines.slice(0);
  brokenRows[twoRow + 2] = String(brokenRows[twoRow + 2]).replace(/^\s*\|/, ' ');
  var brokenRes = audit.scanText(brokenRows.join('\n'));
  var brokenOnRow = brokenRes.filter(function (p) { return p.line === twoRow + 3; }).length;
  if (brokenRes.length !== before + 1 || brokenOnRow !== 1) {
    fail('文档表格审计对「缺行首竖线把表截断」这一族没抓到：摘掉 README.md:' + (twoRow + 3) +
      ' 的行首竖线（那张表后面还接着写），应恰好在原本 ' + before + ' 条之上多报 1 条并点名到那一行，' +
      '实际共报 ' + brokenRes.length + ' 条、落在该行 ' + brokenOnRow + ' 条 —— ' +
      '批次 34 实测 §9 因此掉了 37 行，而这一族此前没有任何东西替它数过');
    return;
  }

  // 第四刀：**文末留下一发没关的围栏**（批次 296 / 队列 #105 —— `tools/README.md` 现场就有那样一发，
  // 它把后面 54 行变成一坨代码）。要"恰好多报 1 条"且**点名 kind=fence 落在那一行**，
  // 否则"扫到了别处"与"根本没扫"同形。
  var fenceRows = rlines.concat(['```']);
  var fenceRes = audit.scanText(fenceRows.join('\n'));
  var fenceLine = fenceRows.length;
  var fenceOnLine = fenceRes.filter(function (p) { return p.kind === 'fence' && p.line === fenceLine; }).length;
  if (fenceRes.length !== before + 1 || fenceOnLine !== 1) {
    fail('文档表格审计对「围栏到文末都没闭合」这一族没抓到：在 README 正文末尾追加一发 ``` ，' +
      '应恰好在原本 ' + before + ' 条之上多报 1 条并点名那一行（第 ' + fenceLine + ' 行），' +
      '实际共报 ' + fenceRes.length + ' 条、落在该行 ' + fenceOnLine + ' 条 —— ' +
      '这一族以前一条尺都没有：断表那一闸要求孤行**后面还接着写表**，而孤围栏后面根本没有表');
    return;
  }

  // 第五刀：**把一枚真 bullet 粘到上一句正文的句末后面**（批次 524 / 队列 #335）。
  // 与前面四刀同一条规矩：拿**整份 README** 注入、判据是**增量恰好 1 条**且**点名 kind=glued 落在粘住那一行** ——
  // 只拿合成夹具自证的话，"扫描器只对短文本有效"这一类坏法照样绿（§5 判据自指那一族）。
  var outside = [];
  var gFence = null;
  for (var q = 0; q < rlines.length; q++) {
    var qm = /^\s*(`{3,}|~{3,})/.exec(rlines[q]);
    if (qm) {
      var qk = qm[1].charAt(0);
      if (!gFence) gFence = qk; else if (gFence === qk) gFence = null;
      outside[q] = false;
      continue;
    }
    outside[q] = !gFence;
  }
  var gluedAt = -1, gluedBullet = -1;
  for (var w = 1; w < rlines.length; w++) {
    if (!outside[w] || !/^- \*\*./.test(rlines[w])) continue;
    var v = w - 1;
    // 往回找最近的一行**散文**：空行、表格行、别的列表项、编号项、标题都不当"上一句"
    while (v >= 0 && (rlines[v].trim() === '' || /^\s*(\||[-*+]|\d+\.|#)/.test(rlines[v]))) v--;
    if (v >= 0 && outside[v]) { gluedAt = v; gluedBullet = w; break; }
  }
  if (gluedAt < 0) {
    fail('反向验证第五刀要一枚「前面有一行散文、自己是 `- **` 起头」的 README 真 bullet，正文（围栏之外）里找不出 —— ' +
      '那一刀不能省，省了「bullet 粘在上一句句末」这一族就没人自证（真源现在 ' + cen.total + ' 格对照全过，但对照夹具证明不了真文档）');
    return;
  }
  var gluedRows = rlines.slice(0);
  gluedRows[gluedAt] = gluedRows[gluedAt].replace(/\s+$/, '') + '。' + gluedRows[gluedBullet];
  var gluedRes = audit.scanText(gluedRows.join("\n"));
  var gluedOnRow = gluedRes.filter(function (p) { return p.kind === 'glued' && p.line === gluedAt + 1; }).length;
  if (gluedRes.length !== before + 1 || gluedOnRow !== 1) {
    fail('文档表格审计对「bullet 粘在上一句句末后面」这一族没抓到：把 README.md:' + (gluedBullet + 1) +
      ' 那一枚行首 bullet 粘到第 ' + (gluedAt + 1) + ' 行那句正文的句末后面，应恰好在原本 ' + before +
      ' 条之上多报 1 条并点名粘住的那一行，实际共报 ' + gluedRes.length + ' 条、落在该行 ' + gluedOnRow + ' 条 —— ' +
      '批次 522 那一节的发布腿就是这个形状，在 HEAD 里躺了九个批次，而它在页面上从来没有成为过一条');
    return;
  }

  // 第六刀：**在一张真表中间插一枚空行**（批次 525 / 队列 #336 —— GFM 一见空行就收表，
  // 后面的行没有表头，在页面上渲染成一段裸文本，而旧口径的表块条件对这种碎片恒不可见）。
  // 规矩同前五刀：拿**整份 README** 注入、判据是**增量恰好 1 条**且**点名 kind=split 落在碎片第一行**。
  // 用 `twoRow` 那张（至少两行数据）而不是 `firstTable`：一刀下去要有"后面还接着写"的碎片，
  // 单行数据的表插完空行就只剩孤行，注入会合法地不报 —— 那一刀等于没测（口径同第三刀）。
  var splitRows = rlines.slice(0);
  splitRows.splice(twoRow + 3, 0, '');
  var splitRes = audit.scanText(splitRows.join('\n'));
  var splitOnRow = splitRes.filter(function (p) { return p.kind === 'split' && p.line === twoRow + 5; }).length;
  if (splitRes.length !== before + 1 || splitOnRow !== 1) {
    fail('文档表格审计对「表被空行切成无表头碎片」这一族没抓到：在 README.md:' + (twoRow + 4) +
      ' 那张真表（表头在第 ' + (twoRow + 1) + ' 行）的第 2 行数据之前插一枚空行，应恰好在原本 ' + before +
      ' 条之上多报 1 条并点名碎片第一行（第 ' + (twoRow + 5) + ' 行），实际共报 ' + splitRes.length +
      ' 条、落在该行 ' + splitOnRow + ' 条 —— 板上「条目归属」表被两枚空行切成 194／6／2 三段时，' +
      '旧口径连"有几段"都数不出来');
    return;
  }

  // ---- 文档里那句手抄的格数要对着 cellCensus() 比 ----
  // 这一族的历史形状是「文档写 11 格、审计实际 12 格」活了很久（批次 142 同族：
  // 数格子的尺只比代码里的下限，量不到散文里手抄的那个数）。真源由 `cellCensus()` 交出，
  // 两处措辞（工具表那一行 + 第 25 项那一行）各占一格；**一处都扫不到也报红** ——
  // 整句改写会让扫描静默变 0 命中，那是最坏的一种绿（§2 #21）。
  var toolsDoc;
  try {
    toolsDoc = fs.readFileSync(path.join(audit.ROOT, 'tools', 'README.md'), 'utf8');
  } catch (e5) {
    fail('文档表格审计读不到 tools/README.md，无法核对那句手抄的格数：' + String((e5 && e5.message) || e5));
    return;
  }
  var claimRe = /(\d+) 格对照（(\d+) 格要报、(\d+) 格不报/g;
  var claims = [];
  var m;
  toolsDoc.split(/\r?\n/).forEach(function (ln, idx) {
    if (ln.indexOf('audit-md-tables.js') < 0 || ln.indexOf('格对照') < 0) return;
    claimRe.lastIndex = 0;
    while ((m = claimRe.exec(ln))) {
      claims.push({ line: idx + 1, total: Number(m[1]), red: Number(m[2]), green: Number(m[3]) });
    }
  });
  if (!claims.length) {
    fail('tools/README.md 里扫不到任何一句「audit-md-tables.js … N 格对照（M 格要报、K 格不报」 —— ' +
      '那句手抄的格数被整句改写掉了，这把尺从此对 0 处说话（真源现在 ' + cen.total + ' 格 / ' +
      cen.red + ' 要报 / ' + cen.green + ' 不报）');
    return;
  }
  var stale = claims.filter(function (c) {
    return c.total !== cen.total || c.red !== cen.red || c.green !== cen.green;
  });
  if (stale.length) {
    fail('tools/README.md 里那句手抄的对照格数与审计真源不符（' + stale.map(function (c) {
      return '第 ' + c.line + ' 行写 ' + c.total + '/' + c.red + '/' + c.green;
    }).join('，') + '，真源是 ' + cen.total + ' 格 / ' + cen.red + ' 要报 / ' + cen.green + ' 不报）—— ' +
      '改文档，别改 cellCensus()');
    return;
  }

  pass('公开文档表格列数一致、没有一张表被空行切成无表头碎片、围栏成对、bullet 都在行首（git 跟踪 ' + res.files +
    ' 份 .md + ' + hvLine + '，逐行按 GFM 切法与表头同格；' +
    cen.total + ' 格阴性对照按名字逐格复算 + 拿 README 正文的真表与真 bullet 下六刀，每刀各恰好多报 1 条：第一/二刀（多加一格、' +
    '行尾竖线外续句子）落在 README.md:' + (firstTable + 3) + '，第三刀（摘掉行首竖线）落在 README.md:' +
    (twoRow + 3) + '，第四刀（文末孤围栏）报在第 ' + fenceLine + ' 行，第五刀（把 README.md:' + (gluedBullet + 1) +
    ' 那枚 bullet 粘到上一句句末）报在第 ' + (gluedAt + 1) + ' 行，第六刀（在 README.md:' + (twoRow + 4) +
    ' 那张表中间插一枚空行）报在第 ' + (twoRow + 5) + ' 行；' +
    'tools/README.md 那 ' + claims.length + ' 处手抄格数与 cellCensus 逐字对上）');
}

// ---------------------------------------------------------------------------
// 26. src/page/README.md 里逐段抄的「N 行 / M 方法」快照要对得上实际
// ---------------------------------------------------------------------------
// 那份 README 是每个域「几行、几个方法」的唯一人读入口，而它**手抄**片段头部。
// 2026-11-14 实测 16 段**全过期**（`50-captcha.js` 文档写 478 行 / 14 方法，实际 1008 行 / 27 方法），
// 一条测试都没红 —— 头部由第 15 项核着是对的，抄下来的旧值没有任何东西对它。
// 「有错地图比没地图更糟」（AGENTS §3 第 4 条）在这里的代价是：读的人照「478 行」去找代码，
// 翻到两倍大的文件，还以为文档在骗他。
//
// ⚠️ 期望在**这里**各写一份，不照抄 `audit.selfTestCases()` 的 want（同第 24 / 25 项的规矩：
// 照抄的话，把 want 改成实际值就能让这条闸永远绿）。十格里「要报」占七格，
// 因为本项最危险的坏法是**静默跳过**：快照行换个分隔符、片段目录换路径、合计句改写 ——
// 任何一种都让"没核到"长得像"核过了"。干净那一格是防误报的对照
// （会误报的守卫和没有守卫一样害人）。
function checkSliceStatsDoc() {
  var audit;
  try {
    audit = require('./audit-slice-stats.js');
  } catch (e) {
    fail('片段快照审计加载失败：' + String((e && e.message) || e));
    return;
  }

  var WANT = {
    '干净快照全部对得上': { want: 0, needle: '' },
    '某段行数写错': { want: 1, needle: '行数写' },
    '某段方法数写少': { want: 1, needle: '方法数写' },
    '凭空加一格没人核的状态字段': { want: 1, needle: '片段头部没声明这份清单' },
    '状态字段数写错': { want: 1, needle: '状态字段写' },
    '整段快照被删掉': { want: 1, needle: 'README 没有这一段的快照行' },
    '多写一段不存在的文件': { want: 1, needle: '但 src/page/ 里没有这个文件' },
    '快照行形状不认识': { want: 1, needle: '形状不认识' },
    '合计句的方法总数写错': { want: 1, needle: '合计句：app 方法写' },
    '真 README 对真片段': { want: 0, needle: '' }
  };

  var stats, cases, bad = [];
  try {
    stats = audit.sliceStats(path.join(ROOT, 'src', 'page'));
    cases = audit.selfTestCases();
  } catch (e2) {
    fail('片段快照审计自证跑不起来：' + String((e2 && e2.message) || e2));
    return;
  }

  // ---- 审计读的是不是这一个目录（路径常量写错时它会安静地数出一堆 0）----
  var realFiles = fs.readdirSync(path.join(ROOT, 'src', 'page'))
    .filter(function (f) { return /\.js$/.test(f); });
  if (stats.length !== realFiles.length) {
    fail('片段快照审计只看到 ' + stats.length + ' 个片段，src/page/ 实际有 ' + realFiles.length +
      ' 个 .js —— 它扫的目录或口径和真源脱节，报的「一致」不可信');
    return;
  }
  if (stats.some(function (s) { return !(s.lines > 0); })) {
    fail('片段快照审计算出的行数里有 0 —— 读取失败被当成空片段，结论不可信');
    return;
  }

  // ---- 十格期望：按 pin 逐格复算，格数本身也要恰好一一对应 ----
  var names = Object.keys(WANT);
  cases.forEach(function (c) {
    if (names.indexOf(c.pin) < 0) bad.push('多出一格没登记在 check.js 的期望表里：' + c.pin);
  });
  names.forEach(function (name) {
    var hit = cases.filter(function (c) { return c.pin === name; });
    if (hit.length !== 1) {
      bad.push(name + '：这一格应当恰好 1 个，实际 ' + hit.length + ' 个（对照格被删掉或重复了）');
      return;
    }
    var got;
    try {
      got = audit.audit(stats, hit[0].txt);
    } catch (e3) {
      bad.push(name + '：复算时审计抛了 ' + String((e3 && e3.message) || e3));
      return;
    }
    if (got.length !== WANT[name].want) {
      bad.push(name + '：应报 ' + WANT[name].want + ' 条，审计给出 ' + got.length + ' 条' +
        (got.length ? '（' + got.slice(0, 3).join('；') + '）' : ''));
      return;
    }
    if (WANT[name].needle && !got.some(function (x) { return x.indexOf(WANT[name].needle) !== -1; })) {
      bad.push(name + '：报出的 ' + got.length + ' 条里没有点名「' + WANT[name].needle + '」 —— ' +
        '红在别处等于这一格没测到');
    }
  });
  if (bad.length) {
    fail('片段快照审计的十格阴性对照不成立（会误报或抓不住的守卫比没有守卫更害人）：\n      ' +
      bad.join('\n      '));
    return;
  }

  // ---- 真文档：先点名，再谈反向验证（否则真坏那一段会被下面的增量抢掉）----
  var readme;
  try {
    readme = fs.readFileSync(path.join(ROOT, 'src', 'page', 'README.md'), 'utf8');
  } catch (e4) {
    fail('片段快照审计读不到 src/page/README.md：' + String((e4 && e4.message) || e4));
    return;
  }
  var realIssues = audit.audit(stats, readme);
  if (realIssues.length) {
    fail('src/page/README.md 的快照数字与实际对不上（' + realIssues.length + ' 处，改文档别改判据）：\n      ' +
      realIssues.join('\n      '));
    return;
  }

  // ---- 反向验证打在**整份真 README** 上、判据用**增量** ----
  // 只测合成夹具的话，"审计只对短夹具有效、对几百行的真文档失效"照样报 0 条。
  var rl = readme.split(/\r?\n/);
  var target = -1, targetFile = '';
  for (var i = 0; i + 1 < rl.length; i++) {
    var hm = /^### `([^`]+\.js)`\s*$/.exec(rl[i]);
    if (!hm || rl[i + 1].trim() !== '') continue;
    var sm = /^\*(\d+) 行/.exec(rl[i + 2]);
    if (sm) { target = i + 2; targetFile = hm[1]; break; }
  }
  if (target < 0) {
    fail('片段快照审计在 src/page/README.md 里认不出任何一段「标题 + 快照」—— ' +
      '它报的「一致」不可信，怀疑扫描口径与真实文档脱节');
    return;
  }
  var poisoned = rl.slice(0);
  poisoned[target] = poisoned[target].replace(/^\*(\d+) 行/, function (_m, n) {
    return '*' + (Number(n) + 1) + ' 行';
  });
  if (poisoned[target] === rl[target]) {
    fail('片段快照审计的反向验证没跑成：那一行（src/page/README.md:' + (target + 1) +
      '）改成 +1 行后字面没变，注入等于没注入');
    return;
  }
  var before = audit.audit(stats, readme).length;
  var after = audit.audit(stats, poisoned.join('\n')).length;
  if (after !== before + 1 ||
      !audit.audit(stats, poisoned.join('\n')).some(function (x) { return x.indexOf(targetFile) === 0; })) {
    fail('片段快照审计的反向验证没过：把 src/page/README.md:' + (target + 1) + '（' + targetFile +
      '）的行数 +1，应在原本的 ' + before + ' 条之上多报恰好 1 条并点名 ' + targetFile +
      '，实际共报 ' + after + ' 条 —— 这条闸对真实文档失效，它报的「一致」不可信');
    return;
  }
  pass('src/page/README.md 快照与实际一致（' + stats.length + ' 个片段：行数 + 方法数 + 状态字段数 + 合计句；' +
    '十格阴性对照按 pin 逐格复算 + 拿真 README 把 ' + targetFile +
    ' 的行数 +1 恰好多报 1 条，src/page/README.md:' + (target + 1) + '）');
}

// ---------------------------------------------------------------------------
// 27. 说明书教的界面字样 == 代码真实会显示的那几个字
// ---------------------------------------------------------------------------
// 为什么要这一条（2026-11-14，批次 56）：说明书图 3 那块状态面板画的是
// 「运行中 / 当前任务：播放视频 / 进度：2.1 节 / 共 8 节 / 最近事件：answer filled 10/10」，
// 后两行面板上**根本没有**，第一行也不是徽标那一格的字（徽标只会说
// 正常运行 / 等待中 / 注意 / 异常运行）；弹窗那格同理，真实字样是「已开启 / 未开启」，
// 源码注释自己就写着"写成运行中就是骗人"。这类过期**一条测试都不会红**：
// 界面照常工作，只有新手照说明书去认界面时被引到错方向。
//
// ⚠️ 期望在**这里**各写一份，不照抄 `audit.selfTestCases()` 的 want（同第 24 / 25 / 26 项的规矩：
// 照抄的话，把 want 改成实际值就能让这条闸永远绿）。二十五格里「要报」占十八格，因为本项最危险的
// 坏法是**读不出来却装作核过了**：锚点失效 → 0 个取值 → "全部命中"。
// 三格「不报」是防误报的对照（干净正文、被 `<b>` 加粗切开的字样）——
// 会误报的守卫和没有守卫一样害人。
//
// 批次 129 接进第四份真源（弹窗里 20 枚开关的名字）时，同批加了两格：
// 「开关名漏教一枚」抓文档漂移，「开关配对只读出几枚」抓**口径失效后静默缩范围**
// —— 后者是这一族唯一会"读成核过了"的坏法（配对口径一坏，20 枚变 3 枚，文档照样一条不红）。
// 近失维要扫的其余门面文档（真源 tools/audit-manual-ui-labels.js 的 DOC_PAGES）。
// 读不到就当场点名 —— 静默少扫一份门面，等于那一族的错名字再漂一轮。
function readDocPages(audit) {
  var docs = [];
  (audit.DOC_PAGES || []).forEach(function (f) {
    try { docs.push({ name: f, text: fs.readFileSync(path.join(ROOT, f), 'utf8') }); }
    catch (e) { fail('界面字样审计读不到门面文档 ' + f + '：' + String((e && e.message) || e)); }
  });
  return docs;
}

function checkManualUiLabels() {  var audit;
  try {
    audit = require('./audit-manual-ui-labels.js');
  } catch (e) {
    fail('界面字样审计加载失败：' + String((e && e.message) || e));
    return;
  }

  var WANT = {
    '干净说明书每个字样都点名': { want: 0, needle: '' },
    '少写一个徽标词': { want: 1, needle: '等待中' },
    '字样只活在注释里': { want: 1, needle: '正常运行' },
    '字样被块级标签切开': { want: 1, needle: '正常运行' },
    '字样被行内标签加粗': { want: 0, needle: '' },
    '取值表一条都没读出': { want: 1, needle: '取值真源读不出来' },
    '真源只读出一半': { want: 1, needle: '取值真源读不出来' },
    'script 里的字样不算教给用户': { want: 1, needle: '未开启' },
    '少写一个任务种类词': { want: 1, needle: '测验答题' },
    '种类表漏一个键': { want: 1, needle: '没有中文取值' },
    '开关名漏教一枚': { want: 1, needle: '已完成任务重学' },
    '开关配对只读出几枚': { want: 1, needle: '取值真源读不出来' },
    '分段开关只教了一半': { want: 1, needle: '精简' },
    '按钮名漏教一枚': { want: 1, needle: '拿一份型号清单' },
    '按钮字样只活在 script 里': { want: 1, needle: '拿一份型号清单' },
    '白名单里的按钮读不出': { want: 1, needle: '取值真源读不出来' },
    '医生按钮名漏教一枚': { want: 1, needle: '去设置里补' },
    '医生按钮字样表整块读不出': { want: 1, needle: '取值真源读不出来' },
    '近失少写几个字 → 点名真名': { want: 1, needle: '检测 API 连接' },
    '近失逐字写对真名 → 不报': { want: 0, needle: '' },
    '近失真名套引号 → 不误报': { want: 0, needle: '' },
    '近失短句低于地板 → 不报': { want: 0, needle: '' },
    '近失候选一份都没扫到 → 单独说话': { want: 1, needle: '一个候选都没扫到' },
    '真门面文档扫近失（现场这一格）': { want: 0, needle: '' },
    '真说明书对真代码': { want: 0, needle: '' }
  };

  var info, cases, bad = [];
  try {
    info = audit.readUiLabels(ROOT);
    cases = audit.selfTestCases();
  } catch (e2) {
    fail('界面字样审计自证跑不起来：' + String((e2 && e2.message) || e2));
    return;
  }

  // ---- 审计读的是不是那**四**份真源（锚点写错时它会安静地交出一份空清单）----
  if (!info.labels.length && !info.readErrors.length) {
    fail('界面字样审计交出「0 个取值 + 0 条读取错误」—— 这条闸等于不存在，报的「一致」不可信');
    return;
  }
  var fromContent = info.labels.filter(function (l) {
    return l.from.indexOf('content.js setStatusPanel') === 0;
  }).length;
  var fromPopup = info.labels.filter(function (l) { return l.from.indexOf('popup/popup.js') === 0; }).length;
  var fromKind = info.labels.filter(function (l) { return l.from.indexOf('jobKindLabel') !== -1; }).length;
  var fromSwitch = info.labels.filter(function (l) { return !!l.switchKey; }).length;
  // 按钮那一族（#211）：白名单里每一枚都要真读出字来 —— 只数 labels 不够，
  // 白名单过期时那一格会安静地交出 0 条要求，看起来像"全核过了"（口径同开关那一段）。
  var fromButton = info.labels.filter(function (l) { return !!l.buttonKey; }).length;
  var wantButtons = (audit.TAUGHT_BUTTON_IDS || []).length;
  // 医生按钮那一族（批次 375）：真源是 popup/pet.js 的 DIAG_ACTION_LABEL，表里每一行都得进 labels。
  var fromDiag = info.labels.filter(function (l) { return !!l.diagKey; }).length;
  var diagReal = audit.readDiagActions(ROOT).items;
  if (info.labels.length && (!fromContent || !fromPopup || !fromKind || !fromSwitch || !fromDiag)) {
    fail('界面字样审计只读出 徽标 ' + fromContent + ' 个 / popup 顶部 ' + fromPopup +
      ' 个 / 任务种类 ' + fromKind + ' 个 / 弹窗开关 ' + fromSwitch +
      ' 个 / 医生按钮 ' + fromDiag + ' 个取值 —— 五份真源必须各出一半，否则「核过了」是假的');
    return;
  }
  if (diagReal.length < (audit.DIAG_ACTION_FLOOR || 2)) {
    fail('医生按钮字样表只读出 ' + diagReal.length + ' 行（地板 ' + (audit.DIAG_ACTION_FLOOR || 2) +
      ' 行，真源 ' + audit.PET_JS + ' 的 DIAG_ACTION_LABEL）—— 表的形状一坏，这一族就再也不要求进说明书，' +
      '而沙盒实测过的正是「手册教一枚盘上没有的名字」这一族漂移');
    return;
  }
  if (wantButtons && fromButton !== wantButtons) {
    fail('界面字样审计：按钮那一族白名单有 ' + wantButtons + ' 枚，却读出 ' + fromButton +
      ' 个界面字样（真源 popup/popup.html 的 TAUGHT_BUTTON_IDS 那一族）—— ' +
      '少读出的那几枚从来没被要求进说明书，白名单过期或按钮改了形状都要当场响，不许静默缩清单');
    return;
  }
  // 近失维的池子（批次 381）：弹窗里**全部**按钮字样都要读得出来 —— 只读出一小截的话，
  // 「错名字」那一族的候选池就缩了，漂着的错名再也没人点名（口径同开关那一族的"一枚都没漏"）。
  var allBtnReal = audit.readPopupAllButtons(ROOT);
  if (allBtnReal.errors.length) {
    fail('界面字样审计的按钮字样池读不出：' + allBtnReal.errors.join('；') +
      ' —— 近失维全靠这一池真字样，池子空了那一族等于没在核东西');
    return;
  }
  if ((info.allButtons || []).length !== allBtnReal.items.length) {
    fail('界面字样审计的按钮字样池对不上：审计交出 ' + (info.allButtons || []).length +
      ' 枚，现读 ' + allBtnReal.items.length +
      ' 枚 —— 近失维全靠这一池真字样，两把尺读的必须是同一份盘');
    return;
  }
  if (!info.kinds || info.kinds.length < 2) {
    fail('界面字样审计：任务种类键只读出 ' + ((info.kinds || []).length) + ' 个（真源 src/page/60-tasks-detect.js）—— ' +
      '键清单空了等于「种类表漏键」那一格从来没跑过');
    return;
  }
  // 开关这一族的"一枚都没漏"要单独对：配对口径（label for ↔ id + role="switch"）若认不出
  // 某枚没有 label 的开关，上面那几个计数照样非 0，而漏掉的那一枚**永远不会被要求进说明书**。
  var switchTags = 0, popupHtmlTxt = '';
  try {
    popupHtmlTxt = fs.readFileSync(path.join(ROOT, 'popup', 'popup.html'), 'utf8');
    switchTags = (popupHtmlTxt.match(/role="switch"/g) || []).length;
  } catch (e5) {
    fail('界面字样审计读不到 popup/popup.html 的开关总数：' + String((e5 && e5.message) || e5));
    return;
  }
  if (!switchTags) {
    fail('popup/popup.html 里一个 role="switch" 都数不到 —— 弹窗改成别的控件形状了，' +
      '第 27 项的开关这一族要跟着改口径，不许静默当"没有开关要核"');
    return;
  }
  if (switchTags !== (info.switchIds || []).length) {
    fail('弹窗开关数对不上：popup/popup.html 里 role="switch" 有 ' + switchTags + ' 处，' +
      '而审计只数出 ' + (info.switchIds || []).length + ' 枚带 id 的开关 —— ' +
      '多出来的那些要么没有 id（对不上界面字样），要么控件形状换了（批次 129 的量是 21 处 = 21 枚）');
    return;
  }
  if (!info.labels.some(function (l) { return l.switchKey === 'modeSwitch'; })) {
    fail('审计没读出顶部那枚「精简 / 精美」分段开关身上的字 —— 它没有 label，' +
      '字在自己那两个 span 里；这一族漏掉 = 界面上有的字说明书永远不必教，闸少一族');
    return;
  }
  // 反向的那半：**输入框 / 下拉的 label 不许混进开关这一族**，否则这一条闸会要求
  // 说明书逐个教到"API URL""模型名"那一族字段名 —— 那不是会显示的状态字，是一片误报。
  var notSwitch = ['discussionReply', 'apiUrl', 'model'].filter(function (k) {
    return (popupHtmlTxt.match(new RegExp('<label\\s[^>]*for="' + k + '"', 'g')) || []).length > 0;
  });
  var leaked = (info.switches || []).filter(function (s) { return notSwitch.indexOf(s.key) !== -1; });
  if (leaked.length) {
    fail('界面字样审计把非开关的 label 当成开关了：' + leaked.map(function (s) { return s.key; }).join(' / ') +
      '（它们是输入框 / 下拉，不是 role="switch"）—— 这一族放宽就等于开始误报');
    return;
  }

  // ---- 真文档先点名（放在二十五格之前）----
  // 文档漂移是这一项最常见的坏法，人看到的应当是「哪个字样在说明书里不见了」，
  // 而不是「第几格期望数字不符」—— 后者把真正的原因塞在括号里第三句。
  var manualTxt;
  try {
    manualTxt = fs.readFileSync(path.join(ROOT, 'docs', 'manual.html'), 'utf8');
  } catch (e4) {
    fail('界面字样审计读不到 docs/manual.html：' + String((e4 && e4.message) || e4));
    return;
  }
  var realIssues = audit.audit(info, manualTxt, readDocPages(audit));
  if (realIssues.length) {
    fail('门面文档教的界面字样和真实界面不一致（' + realIssues.length +
      ' 处，改文档别改判据）：\n      ' + realIssues.join('\n      '));
    return;
  }

  // ---- 二十五格期望：按 pin 逐格复算，格数本身也要恰好一一对应 ----
  var names = Object.keys(WANT);
  cases.forEach(function (c) {
    if (names.indexOf(c.pin) < 0) bad.push('多出一格没登记在 check.js 的期望表里：' + c.pin);
  });
  names.forEach(function (name) {
    var hit = cases.filter(function (c) { return c.pin === name; });
    if (hit.length !== 1) {
      bad.push(name + '：这一格应当恰好 1 个，实际 ' + hit.length + ' 个（对照格被删掉或重复了）');
      return;
    }
    var got;
    try {
      got = audit.audit(hit[0].labelInfo, hit[0].txt, hit[0].docs);
    } catch (e3) {
      bad.push(name + '：复算时审计抛了 ' + String((e3 && e3.message) || e3));
      return;
    }
    if (got.length !== WANT[name].want) {
      bad.push(name + '：应报 ' + WANT[name].want + ' 条，审计给出 ' + got.length + ' 条' +
        (got.length ? '（' + got.slice(0, 3).join('；') + '）' : ''));
      return;
    }
    if (WANT[name].needle && !got.some(function (x) { return x.indexOf(WANT[name].needle) !== -1; })) {
      bad.push(name + '：报出的 ' + got.length + ' 条里没有点名「' + WANT[name].needle + '」 —— ' +
        '红在别处等于这一格没测到');
    }
  });
  if (bad.length) {
    fail('界面字样审计的二十五格阴性对照不成立（会误报或抓不住的守卫比没有守卫更害人）：\n      ' +
      bad.join('\n      '));
    return;
  }

  // ---- 反向验证打在**整份真说明书**上、判据用**增量**，且**五份取值表各摘一次** ----
  // 只测合成夹具的话，"审计只对短夹具有效、对几千行的真说明书失效"照样报 0 条。
  // 只摘徽标那一份的话，"任务种类词这一族对真说明书失效"又没人看得见（批次 57 新接的就是这一族）；
  // 批次 129 接的弹窗开关这一族同理 —— 五族各自承重，少一族就少一条路（#211 接的是按钮那一族，批次 375 接的是医生那一族）。
  var vtext = audit.visibleText(manualTxt);
  var before = audit.audit(info, manualTxt).length;
  var AXES = [
    { name: '状态徽标 / 弹窗顶部字样', pool: info.labels.filter(function (l) { return !l.kindKey && !l.switchKey && !l.buttonKey && !l.diagKey; }) },
    { name: '面板第二行任务种类词', pool: info.labels.filter(function (l) { return !!l.kindKey; }) },
    { name: '弹窗里每一枚开关的名字', pool: info.labels.filter(function (l) { return !!l.switchKey; }) },
    // 按钮那一族必须单独占一个轴：并徽标那一轴的话，摘的是徽标字样，
    // 「按钮那一族对真说明书失效」这一格就没有证人（口径同上那句"少一族就少一条路"）。
    { name: '白名单里那枚按钮的名字', pool: info.labels.filter(function (l) { return !!l.buttonKey; }) },
    // 医生按钮那一族同理（批次 375）：并到弹窗按钮那一轴的话，摘的是 listModels 的字样，
    // 「DIAG_ACTION_LABEL 这一族对真说明书失效」就没人看得见 —— 而那正是本轮沙盒量到的漂移。
    { name: '医生卡片上那几枚按钮的名字', pool: info.labels.filter(function (l) { return !!l.diagKey; }) }
  ];
  var poisonedNames = [];
  for (var ai = 0; ai < AXES.length; ai++) {
    var ax = AXES[ai];
    var skipped = [];
    var hit = null;
    for (var pi = 0; pi < ax.pool.length; pi++) {
      var cand = ax.pool[pi];
      if (vtext.indexOf(cand.text) === -1) continue;
      // 摘一条不许连带摘掉别的取值：两个词互相包含时一次注入会多报一条，看着像"注入越界"
      var collide = info.labels.some(function (o) {
        return o !== cand && (o.text.indexOf(cand.text) !== -1 || cand.text.indexOf(o.text) !== -1);
      });
      if (collide) { skipped.push('「' + cand.text + '」与别的取值互相包含'); continue; }
      var poisoned = manualTxt.split(cand.text).join('〔字样被摘掉〕');
      if (poisoned === manualTxt) { skipped.push('「' + cand.text + '」摘不动（字面没变）'); continue; }
      // ⚠️ 批次 57 踩过的那族假绿：原文摘干净了，可见正文里**别处**又拼出同一个词。
      if (audit.visibleText(poisoned).indexOf(cand.text) !== -1) {
        skipped.push('「' + cand.text + '」摘完可见正文里还剩（别处拼得出来）');
        continue;
      }
      var afterIssues = audit.audit(info, poisoned);
      if (afterIssues.length !== before + 1 ||
          !afterIssues.some(function (x) { return x.indexOf('「' + cand.text + '」') !== -1; })) {
        skipped.push('「' + cand.text + '」摘完报 ' + afterIssues.length + ' 条（要 ' + (before + 1) + '）');
        continue;
      }
      hit = cand;
      break;
    }
    if (!hit) {
      fail('界面字样审计的反向验证没过（' + ax.name + '）：这一族 ' + ax.pool.length +
        ' 个取值里没有任何一个能"摘掉后恰好多报 1 条并点名它"（原本 ' + before + ' 条）。' +
        '逐条原因：' + (skipped.slice(0, 4).join('；') || '这一族在真说明书里一个都没命中') +
        ' —— 要么这条闸对该族失效，要么说明书里这一族的字样全互相包着；两种都得改文档/口径，别改判据');
      return;
    }
    poisonedNames.push('「' + hit.text + '」');
  }
  // ---- 近失维自己的反向验证（批次 381）：把真说明书里逐字引着的一枚真字样削掉尾字 ----
  // 合成夹具绿只说明"这条尺对短文本有效"。这一发打在**整份真说明书**上：
  // 削掉尾字后既不再是真名（近失该响），又因为只剩差一子（近失该认得出来）——
  // 报不出来的话就是阈值或池子对真文件的形状失效，而那种坏法前面 25 格一个都看不见。
  var nearDocs = readDocPages(audit);
  var nearProof = '';
  var nearPool = audit.uiPool(info);
  var nearQuoted = audit.quoteCandidates(audit.maskNonVisible(manualTxt));
  for (var qi = 0; qi < nearQuoted.length && !nearProof; qi++) {
    var q = nearQuoted[qi];
    if (nearPool.pool.indexOf(audit.normUi(q.text)) < 0) continue;      // 只挑逐字写对真名的那一枚
    if (q.text.length < (audit.NEAR_MIN_LEN || 4) + 1) continue;        // 削完还要够得着地板
    var trunc = q.text.slice(0, -1);
    if (audit.normUi(trunc).length < (audit.NEAR_MIN_LEN || 4)) continue;
    if (nearPool.pool.indexOf(audit.normUi(trunc)) >= 0) continue;      // 削完撞上别的真名 = 换一枚
    var needlePair = '「' + q.text + '」';
    if (manualTxt.split(needlePair).length - 1 !== 1) continue;         // 多处出现削不干净 = 换一枚
    var poisonedNear = manualTxt.replace(needlePair, '「' + trunc + '」');
    var nearIssues = audit.audit(info, poisonedNear, nearDocs).filter(function (x) {
      return x.indexOf('界面名字近失') === 0 && x.indexOf('「' + q.text + '」') !== -1;
    });
    if (!nearIssues.length) {
      fail('界面字样审计的近失维反向验证没过：把真说明书里的「' + q.text + '」削成「' + trunc +
        '」之后，' + (audit.NEAR_MIN_LEN || 4) + ' 字地板 / ' + (audit.NEAR_RATIO || 0.5) +
        ' 比例这套阈值没报出来 —— 阈值对真文件的字样形状失效，这一族从此永远绿');
      return;
    }
    nearProof = '「' + q.text + '」';
  }
  if (!nearProof) {
    fail('界面字样审计的近失维没法反向验证：真说明书里找不到一枚"逐字写对、削掉尾字仍够地板、' +
      '且只出现一次"的真字样（候选 ' + nearQuoted.length + ' 枚 / 池 ' + nearPool.pool.length +
      ' 枚）—— 扫不动就等于这一族从来没跑过，不许报通过');
    return;
  }
  if (!nearQuoted.length) {
    fail('真说明书里一处「」都没扫到 —— 近失维的抽候选口径（引号写法）和文档脱节了，' +
      '这一族红的不会是文档，只会是它自己静默');
    return;
  }

  pass('docs/manual.html 教的界面字样与代码一致（' + info.labels.length + ' 个真实取值：' +
    'content.js 徽标 ' + fromContent + ' 个 + popup 顶部 ' + fromPopup + ' 个 + 任务种类 ' + fromKind +
    ' 个 + 弹窗开关 ' + fromSwitch + ' 个（与 role="switch" 计数逐枚对上）+ 按钮 ' + fromButton +
    ' 个（真源 popup/popup.html 的白名单 ' + wantButtons + ' 枚）+ 医生按钮 ' + fromDiag +
    ' 个（真源 ' + audit.PET_JS + ' 的 DIAG_ACTION_LABEL）；' +
    '键对账覆盖 src/page/60-tasks-detect.js 读出的 ' + info.kinds.length + ' 种；' +
    '二十五格阴性对照按 pin 逐格复算 + 拿真说明书把' + poisonedNames.join(' / ') +
    ' 全部摘掉各恰好多报 1 条；近失维池 ' + audit.uiPool(info).pool.length + ' 枚真字样（含弹窗全部按钮 ' +
    (info.allButtons || []).length + ' 枚）扫 ' + nearQuoted.length +
    ' 枚「」候选，拿 ' + nearProof + ' 削尾字验过它认得出来）');
}

// ---------------------------------------------------------------------------
// 28. e2e 里「拼成字符串、再交给页面执行」的脚本必须能解析（任务 #139）
//
// 要拦的是这一族：`client.evaluate('(function(){…' + '…})()')` 里的 JS **源码本身合法**
// —— 那只是几个字符串字面量，`node --check` 全绿、集成测试全绿、
// 上一项（夹具 HTML 可解析）也全绿（它只管 MOCK_PAGES 那批 HTML）。
// 错在**字符串的内容**，所以只有把内容折出来再解析一次才量得到。
//
// 批次 87 实测撞过：换课场景里那一串少写一个右花括号，一路跑到真实 Edge 才报
// 「页面抛异常: SyntaxError」—— 不带文件行号，人得从场景名反推是哪一串。
// 这一项把它压成秒级静态闸。
//
// ⚠️ 覆盖面必须一起钉：只钉「红几条」的话，守卫整个认不出调用点也会报「0 条问题」，
//    那是 AGENTS §5 第四类假绿最干净的形状。所以自证里每格都要求 `checked` 计数，
//    真文件跑之前还有一道「折叠解析条数不许塌到地板以下」的闸。
// ---------------------------------------------------------------------------
function checkE2eExprParsable() {
  var guard;
  try {
    guard = require('./e2e-expr-guard.js');
  } catch (e) {
    fail('页面脚本串守卫加载失败：' + String((e && e.message) || e));
    return;
  }

  // ---- 阴性对照：期望数字在**这里**各写一份，不照抄守卫自带的 selfTest ----
  // 第 1 格证明它会响；第 2 格证明它不把「函数体片段」当错（`return 1` 按脚本解析必红，
  // 而那是合法内容 —— 会误报的守卫和没有守卫一样害人）；
  // 第 3 格证明含变量的实参**不计入已检查**；第 4 格证明注释与字符串里的调用点不算。
  // 第 6/7 格（批次 501 / 队列 #312）证明**夹在实参里的注释**既不把坏串挤出射程，也不因注释里的撇号误报。
  var CASES = [
    {
      name: '少一个右花括号必报', src: "c.evaluate('(function(){try{x();}catch(e){});');",
      problems: 1, checked: 1, skipped: 0
    },
    {
      name: '函数体片段（顶层 return）不许误报', src: "c.evaluate('return document.hidden;');",
      problems: 0, checked: 1, skipped: 0
    },
    {
      name: '含变量只计 skipped（不许冒充已检查）', src: "c.evaluate('x=' + n + ';');",
      problems: 0, checked: 0, skipped: 1
    },
    {
      name: '注释里与字符串里的调用点都不算',
      src: "// c.evaluate('(function(){');\nvar s = 'c.evaluate(\"(function(){\");';",
      problems: 0, checked: 0, skipped: 0
    },
    {
      name: 'waitFor 认第二个实参（坏串要响）', src: "waitFor(c, '(function(){return 1);');",
      problems: 1, checked: 1, skipped: 0
    },
    {
      // 队列 #312 / 批次 501：此前「链里夹一行注释」能把整枚串挤出射程（实测净漏 144 枚：709→853），
      // 而这 144 枚里没有一枚含变量 —— 打印那句却把它们统称为「含变量/模板串」。
      name: '实参里夹一行注释：坏串仍要响（不许被注释挤出射程）',
      src: "waitFor(c,\n  // 注：这里有逗号, 还有个单引号'与右括号)\n  'a(' + 'b', 300);",
      problems: 1, checked: 1, skipped: 0
    },
    {
      name: '同一形状的干净串不许误报（注释里的撇号不许吃掉后面的实参）',
      src: "waitFor(c, // 注：don't touch\n  '(function(){return 1})', 300);",
      problems: 0, checked: 1, skipped: 0
    }
  ];
  var bad = [];
  CASES.forEach(function (t) {
    var r;
    try { r = guard.scan(t.src, '阴性对照/' + t.name); }
    catch (e2) { bad.push(t.name + '：探测本身抛了 ' + String((e2 && e2.message) || e2)); return; }
    if (r.problems.length !== t.problems) bad.push(t.name + '：应报 ' + t.problems + ' 条，实际 ' + r.problems.length + ' 条');
    if (r.checked !== t.checked) bad.push(t.name + '：应计入"已折叠解析" ' + t.checked + ' 条，实际 ' + r.checked + ' 条');
    if (r.skipped !== t.skipped) bad.push(t.name + '：应计入"跳过" ' + t.skipped + ' 条，实际 ' + r.skipped + ' 条');
  });
  if (bad.length) {
    fail('页面脚本串守卫的阴性对照不成立（守卫失效比没有守卫更糟）：\n      ' + bad.join('\n      '));
    return;
  }

  // ---- 扫真文件 ----
  var FILES = ['tools/browser-e2e.js', 'tools/integration-test.js'];
  var total = 0;
  var checked = 0;
  var skipped = 0;
  var found = [];
  FILES.forEach(function (f) {
    var r = guard.scan(read(f), f);
    total += r.total;
    checked += r.checked;
    skipped += r.skipped;
    r.problems.forEach(function (p) { found.push({ file: f, line: p.line, why: p.why, head: p.head }); });
  });

  // 地板：写这份守卫时实测 total 743 / 折叠解析 515（integration-test.js 那 7 处全是
  // 变量实参，本来就折叠不出唯一内容）。**取整千以下的松地板** —— 将来把某段串改成
  // `runIn(client, function(){…})`（内容由 node --check 保证，比这一族更强）
  // 会让计数往下走，那是好事，不该被这道闸拦住；而"调用点一个都认不出"必须拦住。
  if (total < 500) {
    fail('页面脚本串守卫的入口识别塌了：只认到 ' + total + ' 处 `.evaluate(`/`waitFor(`（写这份闸时 743 处）。' +
      '\n      多半是扫描器本身认不出调用点了 —— 它报「0 条问题」时并没有在检查任何东西');
    return;
  }
  if (checked < 300) {
    fail('页面脚本串守卫的覆盖面塌了：' + total + ' 处入口里只折叠出 ' + checked + ' 条纯字面串（写这份闸时 515 条）。' +
      '\n      覆盖面下降要说清原因并一起改这里的地板，别让它静默变成"什么都没查"');
    return;
  }
  if (found.length) {
    fail('e2e 里有页面脚本串解析不了（跑起来就是「页面抛异常: SyntaxError」，且不带行号）：\n      ' +
      found.map(function (p) {
        return p.file + ':' + p.line + ' —— ' + p.why + '\n        串开头：' + p.head;
      }).join('\n      '));
    return;
  }
  // 「含 5 格阴性对照」原先手抄在文案里，而且口径也不对：5 是**夹具总枚数**，含那一格「全对所以不许误报」的阳性对照
  // （两份数各说各的，谁也没被钉住）。现在都从表里算回来，且少任何一枚都当场红——一枚空表不许打印成通过。
  var mustReport = CASES.filter(function (t) { return t.problems > 0; }).length;
  if (mustReport < 1 || CASES.length - mustReport < 1) {
    fail('页面脚本串守卫的夹具表空了：' + CASES.length + ' 枚里要报 ' + mustReport + ' 格、不许误报 '
      + (CASES.length - mustReport) + ' 格 —— 任一为零，这套对照就没有内容');
    return;
  }
  pass('e2e 页面脚本串可解析（' + FILES.join(' + ') + '：' + total + ' 处入口，折叠解析 ' + checked +
    ' 条纯字面串，' + skipped + ' 条含变量/模板串由真函数 toString() 保证；含 ' + CASES.length + ' 格对照（' +
    mustReport + ' 格要报、' + (CASES.length - mustReport) + ' 格不许误报））');
}

// ---------------------------------------------------------------------------
// 29. 「只能在电脑浏览器里用」这一口径在四处说同一件事（任务 #116 / 批次 70）
// ---------------------------------------------------------------------------
// 为什么要有它（批次 66/67 连着两轮留下、一直没人钉的一条）：这一族断言散在
// **四个地方**（说明书封面那块红框、§7 排查表「装了也开着却什么都没发生」那一行、
// §9.2 已知限制清单那一行、README 封面警示）。把其中任何一处的「客户端和手机装不了」
// 或「看有没有地址栏」删掉，**集成测试、真实浏览器测试、上一项那条语法闸一条都不会红** ——
// 只有照着一份过期门面去装的新用户会发现：他装进了学习通客户端，那里根本没有扩展。
// 第 27 项管的是"界面字样说明书教没教"，管不到这类**方向性断言**，所以另开一项。
//
// ⚠️ 期望数字在**这里**各写一份，不照抄 `audit-browser-only.js --selftest` 的 want
//    （同第 24~28 项的规矩：照抄的话，把 want 改成实际值就能让这条闸永远绿）。
//    六格里「要报」占五格，因为本项最危险的坏法是**位置认不出却报「0 条问题」**：
//    锚点失效 → 四处缩成三处 → "该在的都在"。所以每一格都同时钉 `checked` 恒为 4。
// ---------------------------------------------------------------------------
function checkBrowserOnlyClaim() {
  var audit;
  try {
    audit = require('./audit-browser-only.js');
  } catch (e) {
    fail('装机口径审计加载失败：' + String((e && e.message) || e));
    return;
  }
  var M = 'docs/manual.html';
  var R = 'README.md';
  var clean;
  try { clean = audit.cleanFixture(); }
  catch (e0) { fail('装机口径审计的干净夹具造不出来：' + String((e0 && e0.message) || e0)); return; }

  var CASES = [
    { name: '四处都写全必不报', files: clean, problems: 0, needle: '' },
    {
      name: '封面漏掉「电脑浏览器」必报',
      files: audit.mutate(clean, M, '只能装在电脑浏览器里', '装在别的软件里'),
      problems: 1, needle: '正向声明'
    },
    {
      name: '排查表漏掉「地址栏」判据必报',
      files: audit.mutate(clean, M, '看有没有地址栏', '看是不是网页'),
      problems: 1, needle: '有没有地址栏'
    },
    {
      name: '域名只写在注释里必报（注释用户在页面上看不见）',
      files: audit.mutate(clean, M, '有没有一条能输网址的地址栏，里面带着 chaoxing.com。',
        '有没有一条能输网址的地址栏。<!-- 里面带着 chaoxing.com。 -->'),
      problems: 1, needle: 'chaoxing.com'
    },
    {
      name: '整处被改写得认不出要说「锚点找不到」，不许报 0 条',
      files: audit.mutate(clean, M, '<tr><td>装了、也开着，可学习通里什么都没发生</td>', '<tr><td>另一件事</td>'),
      problems: 1, needle: '起始锚点找不到'
    },
    {
      name: 'README 整个没读进来也要响',
      files: (function () { var f = {}; f[M] = clean[M]; return f; })(),
      problems: 1, needle: '没读进来'
    }
  ];

  var bad = [];
  var N = audit.LOCATIONS.length;
  // 夹具清点**参与红绿**，不是印着好看：一格"不报"都没有 ⇒ 误报那一维没人盯着；
  // 一格"要报"都没有 ⇒ 这一族根本没在核东西，全绿是空转（AGENTS §5「判据自指 = 永远绿的空尺」）。
  var mustCells = CASES.filter(function (t) { return t.problems !== 0; }).length;
  var quietCells = CASES.filter(function (t) { return t.problems === 0; }).length;
  if (!mustCells || !quietCells) {
    fail('装机口径这一族的夹具数不齐：' + CASES.length + ' 枚里要报的 ' + mustCells + ' 枚、不报的 ' +
      quietCells + ' 枚 —— 少一类就说明有一维没人盯着，这一项正在空转');
    return;
  }
  CASES.forEach(function (t) {
    var res;
    try { res = audit.audit(t.files); }
    catch (e2) { bad.push(t.name + '：审计本身抛了 ' + String((e2 && e2.message) || e2)); return; }
    if (res.issues.length !== t.problems) {
      bad.push(t.name + '：应报 ' + t.problems + ' 条，实际 ' + res.issues.length + ' 条 ' +
        JSON.stringify(res.issues.slice(0, 3)));
    } else if (t.needle && !res.issues.some(function (x) { return x.indexOf(t.needle) !== -1; })) {
      bad.push(t.name + '：报了 ' + res.issues.length + ' 条，但没有一条点到「' + t.needle + '」');
    }
    // 认不出某一处时**不许把那一处从账上抹掉** —— 覆盖数恒为 4 才说明"少了"会被看见
    if (res.checked !== N) bad.push(t.name + '：位置数应恒为 ' + N + '，实际 ' + res.checked);
  });
  if (bad.length) {
    fail('装机口径审计的阴性对照不成立（守卫失效比没有守卫更糟）：\n      ' + bad.join('\n      '));
    return;
  }

  var real = audit.audit(audit.readFiles(ROOT));
  if (real.checked !== N) {
    fail('装机口径审计只核到 ' + real.checked + ' 处位置（判据里写了 ' + N + ' 处）——' +
      '\n      有一处的锚点认不出，这条闸正在"少查一处还打印全绿"');
    return;
  }
  if (real.issues.length) {
    fail('「只能在电脑浏览器里用」这一口径在 ' + real.issues.length + ' 处断了：\n      ' +
      real.issues.join('\n      ') +
      '\n      改法：把缺的那句话写回**那一处**的可见正文，别改判据迁就现状');
    return;
  }
  pass('装机口径四处一致（' + N + ' 处位置逐处点名 × ' + real.families + ' 族字样，' +
    '说明书封面 / §7 / §9.2 / README 门面全部传达；含 ' + CASES.length + ' 格对照（' + mustCells +
    ' 格要报、' + quietCells + ' 格不报））');
}

// 30. 换课上限那个数字：文档写的必须就是代码里的那一个
//     批次 85 把 8 提到 30、批次 86 再改成按用户中心课数取大，可 Release 页与说明书
//     到批次 93 收尾还写着「最多换 8 门」—— 判据、日志、沙盒全绿，只有用户看得见那一页是错的。
function checkSwitchBudgetClaim() {
  var audit = require('./audit-switch-budget.js');
  var limit;
  try {
    limit = audit.limitFromSource();
  } catch (e) {
    fail('换课上限对账读不出代码真源：' + ((e && e.message) || e) +
      '\n      真源是 ' + audit.SOURCE + ' 里的 `_COURSE_SWITCH_LIMIT`；常量改名要连这条闸一起改');
    return;
  }
  var clean = audit.cleanFixture();
  var CASES = [
    { name: '干净夹具（数字全对 + 围栏与注释里的错数不算）', files: clean, problems: 0 },
    {
      name: '三处文档退回旧的 8 门要红',
      files: audit.mutate(clean, '最少 30 门', '最少 8 门'),
      problems: 3, needle: '不一致'
    },
    {
      name: 'README 那句写歪要红并点名文件',
      files: audit.mutate(clean, '最多 30 门', '最多 8 门'),
      problems: 1, needle: 'README.md'
    },
    {
      // 这一格防的是"正则被改坏 → 一条扫不到 → 打印全绿"
      name: '整套文档一句都不提时要响（不许当成没东西要核）',
      files: { 'README.md': '这里不提门数。\n', 'HANDOVER.md': '这里也不提。\n' },
      problems: 1, needle: '只在 0 个文件'
    },
    {
      name: '代码侧没读到数字要响（不许当成没东西要核）',
      files: clean,
      limitOverride: 0, problems: 1, needle: '代码侧的换课上限没读到'
    },
    {
      // 批次 97 撞出来的真红：探针那一族「一轮最多问 40 门」句式与本族只差一个「问」字，
      // 旧口径把它读成换课上限，四份写对了的文档各挨一条**根本不存在的**承诺不符。
      // 期望写在 check.js 里，与审计自带的那一格各算各的（口径同第 24 项的九格）。
      name: '探针那一族「一轮最多问 40 门」不许被抓成换课上限（跨族阴性对照）',
      files: Object.assign({}, clean, {
        'README.md': '- 一轮连续刷课**最多换 30 门**；换课前那一读一轮最多问 40 门。\n'
      }),
      problems: 0, claims: 4, needle: '', xfamily: true
    }
  ];
  var bad = [];
  // 同第 29 项那一族：三样清点都从 CASES 现读、都参与红绿 —— 一句「含 N 格」手抄在文案里，
  // 谁删了一格都不会响（批次 352 量到第 29 项那句写 5 而夹具是 6 枚，正是这一族）。
  var mustCells = CASES.filter(function (t) { return t.problems !== 0; }).length;
  var quietCells = CASES.filter(function (t) { return t.problems === 0; }).length;
  var xCells = CASES.filter(function (t) { return t.xfamily; }).length;
  if (!mustCells || !quietCells || !xCells) {
    fail('换课上限这一族的夹具数不齐：' + CASES.length + ' 枚里要报的 ' + mustCells + ' 枚、不报的 ' +
      quietCells + ' 枚、跨族不许误报的 ' + xCells + ' 枚 —— 少一类就说明有一维没人盯着，这一项正在空转');
    return;
  }
  CASES.forEach(function (t) {
    var res;
    try {
      res = audit.audit({ docs: t.files, limit: ('limitOverride' in t) ? t.limitOverride : limit });
    } catch (e2) {
      bad.push(t.name + '：审计本身抛了 ' + String((e2 && e2.message) || e2));
      return;
    }
    if (res.problems.length !== t.problems) {
      bad.push(t.name + '：应报 ' + t.problems + ' 条，实际 ' + res.problems.length + ' 条 ' +
        JSON.stringify(res.problems.slice(0, 3)));
    } else if ('claims' in t && res.claims.length !== t.claims) {
      // 「0 条问题」有两种：都对上了，与**压根没扫到**。所以这一格除了要求不报，还要求命中数照旧
      bad.push(t.name + '：问题 0 条，但命中 ' + res.claims.length + ' 处（期望 ' + t.claims +
        ' 处）—— 少了是扫描失效，多了是把别人的句式也抓进来了');
    } else if (t.needle && !res.problems.some(function (x) { return x.indexOf(t.needle) !== -1; })) {
      bad.push(t.name + '：报了 ' + res.problems.length + ' 条，但没有一条点到「' + t.needle + '」');
    }
  });
  // 掩码不许是空操作，也不许改变行数／列宽：围栏与 HTML 注释里的错数必须真被挖掉，
  // 而报出来的行号与原文对得上（否则夹具第一条就是假绿）
  // 「N 格掩码形状自证」原先手抄在每一族的 pass 文案里：那几格住在**调用点**上、不住在任何夹具表里，
  // 枚数既不在数组也不在工具自报里。所以给它装一枚计数，每一族打印前把「这一族真调了几次」数回来
  //（maskCells 顺手挪指针，五族共用）。⚠️ 一枚都没扫到 ⇒ 单独说话，不许塌进「0 格也算对上」（AGENTS §2 #12）。
  var maskShapeCalls = 0;
  var maskShapeMark = 0;
  function maskCells(label) {
    var n = maskShapeCalls - maskShapeMark;
    maskShapeMark = maskShapeCalls;
    if (n < 1) fail(label + '那一族的「掩码形状自证」一枚都没扫到 —— 掩码夹具被删时这一项正在"少查一处还打印全绿"');
    return n;
  }
  function checkMaskShape(label, raw, isHtml, visibleLine, sink) {
    maskShapeCalls++;
    var bad2 = sink || bad;
    var masked = audit.maskInvisible(raw, isHtml);
    var a = raw.split('\n');
    var b = masked.split('\n');
    if (a.length !== b.length) {
      bad2.push(label + '：掩码后行数变了（' + a.length + ' → ' + b.length + '），报出来的行号会对不上原文');
      return;
    }
    for (var i = 0; i < a.length; i++) {
      if (a[i].length !== b[i].length) {
        bad2.push(label + '：第 ' + (i + 1) + ' 行掩码后长度 ' + b[i].length + '，原文 ' + a[i].length + '（列位置要保住）');
      }
      if (i === visibleLine) continue;
      if (/[0-9]/.test(b[i])) bad2.push(label + '：第 ' + (i + 1) + ' 行的数字没被挖掉 —— 掩码没生效，那是用户看不见的地方');
    }
  }
  checkMaskShape('围栏代码块', '```\n最多 8 门\n```\n', false, 3);
  checkMaskShape('HTML 注释与 script',
    '<p>最少 30 门</p>\n<!-- 最少 8 门 -->\n<script>a="最少 5 门";</script>\n', true, 0);
  // 阴控失效时不判本族真页，但不遮住后面的独立尺。
  if (bad.length) {
    fail('换课上限对账的阴性对照不成立（守卫失效比没有守卫更糟）：\n      ' + bad.join('\n      '));
    maskCells('换课上限');
  } else {
    var docs = {};
    var missing = [];
    audit.DOCS.forEach(function (f) {
      var p = path.join(ROOT, f);
      if (fs.existsSync(p)) docs[f] = fs.readFileSync(p, 'utf8');
      else missing.push(f);
    });
    var real = audit.audit({ docs: docs, limit: limit });
    if (missing.length) {
      fail('换课上限对账有 ' + missing.length + ' 份文档没读进来：' + missing.join(' / ') +
        '\n      文件被改名或删除时，这条闸正在"少查一处还打印全绿"');
      return;
    }
    if (real.problems.length) {
      fail('换课上限对账有 ' + real.problems.length + ' 条要说：\n      ' + real.problems.join('\n      ') +
        '\n      改法：把文档那一处改成 `_COURSE_SWITCH_LIMIT` 现在写的数（' + limit + '），别改判据迁就现状；' +
        '\n      CHANGELOG 里的历史条目**按史实不扫**，也不要顺手回改');
      return;
    }
    var mkSwitch = maskCells('换课上限');
    if (!mkSwitch) return;
    pass('换课上限文档对账（代码 ' + limit + ' 门；文档 ' + real.claims.length + ' 处逐个相等，' +
      '分布在 ' + new Set(real.claims.map(function (c) { return c.file; })).size + ' 份；含 ' + CASES.length +
      ' 格对照（' + mustCells + ' 格要报、' + quietCells + ' 格不报：其中 ' + xCells +
      ' 格是跨族不许误报）+ ' + mkSwitch + ' 格掩码形状自证）');
  }

  // ---- 第 30 项的**第二把尺**：倍速问价「一支最多问三发」（会话任务 #209 / 批次 151）----
  //   同一族漂移的形状在 2026-11-21 实测到"文档 7 处、代码 1 处、**尺 0 条**"：批次 146 改了那一族的行为、
  //   批次 150 给它补了十三格集成断言，而那十三格核的是代码内部，用户看得见的那句「三发」没人对着真源比。
  //   **这一族不新开项号**（口径同批次 148）：项数是 `tools/README.md` 与台账里手抄的数，多一项要动一串文档，
  //   而这一族本来就该和"承诺的数字要有尺"那一条闸住在一起。
  //   ⚠️ 当年那句「不新增第 36 项」里的 36 号**已被批次 160 用掉**（联网搜索开关对账，另一族），
  //   本条尺照旧并在这第 30 项里，不因此挪窝。
  var rate, rateLimit;
  try {
    rate = require('./audit-rate-ask-claims.js');
  } catch (e3) {
    fail('倍速问价对账加载失败：' + String((e3 && e3.message) || e3) +
      '\n      真源是 tools/audit-rate-ask-claims.js —— 它被改名或删除时，这一半闸会**静默消失**');
    return;
  }
  if (rate.maskInvisible !== audit.maskInvisible) {
    fail('倍速问价与换课上限**各写了一份掩码**（判据同第 31 项）：\n      ' +
      '两处各一份，改一处另一处会静默过期 —— "围栏／注释／script 里用户看不见"这个口径只许有一个真源');
    return;
  }
  try {
    rateLimit = rate.askBudgetFromSource();
  } catch (e4) {
    fail('倍速问价对账读不出代码真源：' + String((e4 && e4.message) || e4) +
      '\n      真源是 ' + rate.SOURCE + ' 里 `this._rateUnknownTries < <整数>` 那一行；那一族改名要连这条闸一起改');
    return;
  }
  var rclean = rate.cleanFixture();
  var RCASES = [
    { name: '干净夹具（数字全对 + 围栏与注释与 script 里的错数不算）', files: rclean, problems: 0, claims: 7 },
    {
      name: '说明书与台账退成「二发」要红，且只有那几处红',
      files: rate.mutate(rclean, '连问三发', '连问二发'),
      problems: 5, needle: '不一致'
    },
    {
      name: 'README 那两处改成「四发」要红并点名文件',
      files: rate.mutate(rclean, '最多问三发', '最多问四发'),
      problems: 2, needle: 'README.md'
    },
    {
      // 这一格防的是"正则被改坏 → 一条扫不到 → 打印全绿"
      name: '整套文档一句都不提时要响（不许当成没东西要核）',
      files: { 'README.md': '这里不提发数。\n', 'HANDOVER.md': '这里也不提。\n' },
      problems: 1, needle: '只在 0 个文件'
    },
    {
      name: '代码侧没读到数字要响（不许当成没东西要核）',
      files: rclean, budgetOverride: 0, problems: 1, needle: '代码侧的问价上限没读到'
    },
    {
      // 这一格钉的是**引导词那一半在承重**：本尺第一版只要求「问 + 数字 + 发」，
      // 当场把 README:113「同一道最多问 6 发」（弹题预算，真源是 2×「最多问几次」）抓成一条**根本不存在的**假红。
      // 夹具里故意写 9（≠ 代码的 3）：引导词那一半一旦松开，命中数与红条数会**同时**越界，这一格当场红。
      name: '弹题那一族「同一道最多问 9 发」不许被抓成倍速问价（跨族阴性对照，实测的那条假红）',
      files: {
        'README.md': '- 同一道最多问 9 发（= 3×「最多问几次」，弹题的账）。\n- 一支最多问三发。\n',
        'HANDOVER.md': '弹题那一族：同一节里同一道最多问 9 发，到顶就本地选。\n倍速问不到连问三发才收手。\n'
      },
      problems: 0, claims: 2, needle: '', xfamily: true
    },
    {
      name: '探针那一族「一轮最多问 40 门」不许被抓（与第 31 项互不越界）',
      files: {
        'README.md': '- 换课前那一读一轮最多问 40 门；一支最多问三发。\n',
        'HANDOVER.md': '那一读最多问 40 门；倍速问不到连问三发才收手。\n'
      },
      problems: 0, claims: 2, needle: '', xfamily: true
    }
  ];
  var rbad = [];
  RCASES.forEach(function (t) {
    var res;
    try {
      res = rate.audit({ docs: t.files, budget: ('budgetOverride' in t) ? t.budgetOverride : rateLimit });
    } catch (e5) {
      rbad.push(t.name + '：审计本身抛了 ' + String((e5 && e5.message) || e5));
      return;
    }
    if (res.problems.length !== t.problems) {
      rbad.push(t.name + '：应报 ' + t.problems + ' 条，实际 ' + res.problems.length + ' 条 ' +
        JSON.stringify(res.problems.slice(0, 3)));
    } else if ('claims' in t && res.claims.length !== t.claims) {
      // 「0 条问题」有两种：都对上了，与**压根没扫到**；「没越界」也有两种：排掉了，与正则坏了
      rbad.push(t.name + '：问题 ' + t.problems + ' 条对得上，但命中 ' + res.claims.length +
        ' 处（期望 ' + t.claims + ' 处）—— 少了是扫描失效，多了是把别人的句式也抓进来了');
    } else if (t.needle && !res.problems.some(function (x) { return x.indexOf(t.needle) !== -1; })) {
      rbad.push(t.name + '：报了 ' + res.problems.length + ' 条，但没有一条点到「' + t.needle + '」');
    }
  });
  checkMaskShape('倍速问价 - HTML 注释与 script',
    '<p>一支最多问三发</p>\n<!-- 一支最多问八发 -->\n<script>a="连问 5 发";</script>\n', true, 0, rbad);
  if (rbad.length) {
    fail('倍速问价对账的阴性对照不成立（守卫失效比没有守卫更糟）：\n      ' + rbad.join('\n      '));
    maskCells('倍速问价');
  } else {
    var rdocs = {};
    var rmissing = [];
    rate.DOCS.forEach(function (f) {
      var p = path.join(ROOT, f);
      if (fs.existsSync(p)) rdocs[f] = fs.readFileSync(p, 'utf8');
      else rmissing.push(f);
    });
    var rreal = rate.audit({ docs: rdocs, budget: rateLimit });
    if (rmissing.length) {
      fail('倍速问价对账有 ' + rmissing.length + ' 份文档没读进来：' + rmissing.join(' / ') +
        '\n      文件被改名或删除时，这条闸正在"少查一处还打印全绿"');
      return;
    }
    if (rreal.problems.length) {
      fail('倍速问价对账有 ' + rreal.problems.length + ' 条要说：\n      ' + rreal.problems.join('\n      ') +
        '\n      改法：把文档那一处改成 `_rateUnknownTries <` 现在写的数（' + rateLimit + '），别改判据迁就现状；' +
        '\n      弹题那一族「同一道最多问 N 发」是**另一把尺**（真源不同），别把它塞进这一族');
      return;
    }
    // 工具自带的那批逐格对照**在这里真跑一次**，不当"另由人手跑"的承诺：
    // 那批格子改坏了、被删了，只靠"`node tools/xxx.js --selftest` 记得跑"就等于没有（口径同第 33 / 34 项）。
    // 格数从它自己打印的那一行读回来 —— 不许在 check.js 或文档里手抄一个数当判据（批次 142 那一族）。
    // ⚠️ **地板写在常数里，红名那句「下限 N」也从同一个常数读**（口径同下面夹具那一族，队列 #158）：
    //    以前比较裸写一枚、红名再手写一枚、`tools/README.md` 又抄一枚 —— 抬地板时漏改哪一处都得到一句自相矛盾的红话。
    var RATE_SELF_MIN_CELLS = 13;
    var rateSelfCells = null;
    var rateSelfErr = null;
    for (var rattempt = 0; rattempt < 2; rattempt++) {
      var rr = spawnSync(process.execPath,
        [path.join(__dirname, 'audit-rate-ask-claims.js'), '--selftest'],
        { encoding: 'utf8', timeout: 60000 });
      rateSelfErr = rr.error || null;
      if (!rr.error || rr.error.code === 'ETIMEDOUT') {   // 只有"起不来"值得重试
        if (rr.status !== 0) {
          rateSelfErr = new Error('退出码 ' + rr.status + '，末行=' +
            JSON.stringify(String(rr.stdout || '').trim().split(/\r?\n/).pop()));
        } else {
          var rmc = String(rr.stdout || '').match(/自证通过（共 (\d+) 格）/);
          if (!rmc) {
            rateSelfErr = new Error('没打印那句「自证通过（共 N 格）」，末行=' +
              JSON.stringify(String(rr.stdout || '').trim().split(/\r?\n/).pop()));
          } else rateSelfCells = Number(rmc[1]);
        }
        break;
      }
    }
    if (rateSelfErr) {
      fail('倍速问价的逐格对照没跑成或本身是红的：' + String(rateSelfErr) +
        '\n      读不出当失败，不许因为"文档那 7 处都对上了"就打印通过');
      return;
    }
    if (rateSelfCells > RATE_SELF_MIN_CELLS) {
      fail('倍速问价的地板比实跑松了 ' + (rateSelfCells - RATE_SELF_MIN_CELLS) + ' 格（下限 ' + RATE_SELF_MIN_CELLS + '，实跑 ' + rateSelfCells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    }
    if (rateSelfCells < RATE_SELF_MIN_CELLS) {
      fail('倍速问价的逐格对照只报了 ' + rateSelfCells + ' 格（下限 ' + RATE_SELF_MIN_CELLS + '）—— ' +
        '有格被跳过或删掉时，"全绿"这两个字就没有内容；跨族阴性对照那两格（弹题的「道…发」、探针的「问…门」）尤其承重');
      return;
    }
    var mkRate = maskCells('倍速问价');
    if (!mkRate) return;
    // 跨族那两格原先靠文案写「其中两格」；现在拿 `xfamily` 旗标现数 —— 旗标掉一枚当场红（不许误报的证人少了没人说）。
    var rXfam = RCASES.filter(function (t) { return t.xfamily; }).length;
    if (rXfam < 2) {
      fail('倍速问价的跨族阴性对照只剩 ' + rXfam + ' 格（要 ≥2：弹题的「道…发」与探针的「问…门」）—— 少一枚就是没人盯误报');
      return;
    }
    pass('倍速问价发数文档对账（代码 ' + rateLimit + ' 发；文档 ' + rreal.claims.length + ' 处逐个相等，' +
      '分布在 ' + new Set(rreal.claims.map(function (c) { return c.file; })).size + ' 份；' +
      '含 ' + RCASES.length + ' 格夹具对照（其中 ' + rXfam + ' 格是跨族不许误报：弹题的「道…发」与探针的「问…门」）+ ' + mkRate + ' 格掩码形状自证；' +
      '工具自带 ' + rateSelfCells + ' 格逐格对照当场真跑过，格数由它自己打印的那一行读回来）');
  }

  // ---- 第 30 项的**第三把尺**：弹题问价「放手 3 次 / 预算 6 发」（会话任务 #205 剩下的那半 / 批次 157）----
  //   第二把尺的头注里欠着这一句：「⚠️ 弹题那一族到现在也还没有尺……要立就走第 30/31 项那一套"两把尺各自排除对头"」——
  //   同一族漂移第三次出现：批次 85/86 换课上限、批次 146/150 倍速问价、这一族。
  //   与倍速那把**不同真源**（`popupQuizMaxAttempts` 与 `_getPopupQuizMaxAttempts()) * 2`），所以两把尺互斥而不是合并：
  //   合并的结果是每一句都被另一族的数顶红（第一版真的这样咬过 README:113，见第二把尺头注那条实测假红）。
  //   **这一族同样不新开项号**（口径同批次 148）：项数是 `tools/README.md` 与台账里手抄的数，多一项要动一串文档。
  //   ⚠️ 当年那句「仍然不新增第 36 项」里的 36 号**已被批次 160 用掉**（联网搜索开关对账，另一族），
  //   本条尺照旧并在这第 30 项里。
  var quiz, quizA, quizMult;
  try {
    quiz = require('./audit-quiz-ask-claims.js');
  } catch (q1) {
    fail('弹题问价对账加载失败：' + String((q1 && q1.message) || q1) +
      '\n      真源是 tools/audit-quiz-ask-claims.js —— 它被改名或删除时，这半把闸会**静默消失**');
    return;
  }
  if (quiz.maskInvisible !== audit.maskInvisible || quiz.maskInvisible !== rate.maskInvisible) {
    fail('弹题问价与前两把尺**各写了一份掩码**（判据同第 31 项）：\n      ' +
      '三处各一份，改一处另一处会静默过期 —— "围栏／注释／script 里用户看不见"这个口径只许有一个真源');
    return;
  }
  try {
    quizA = quiz.giveupFromSource();
    quizMult = quiz.multiplierFromSource();
  } catch (q2) {
    fail('弹题问价对账读不出代码真源：' + String((q2 && q2.message) || q2) +
      '\n      真源是 ' + quiz.GIVEUP_SOURCE + ' 的 `popupQuizMaxAttempts: <整数>,` 与 '
      + quiz.BUDGET_SOURCE + ' 的 `_getPopupQuizMaxAttempts()) * <整数>`；常量改名要连这条闸一起改');
    return;
  }
  var qclean = quiz.cleanFixture();
  // 「凡是写 6 的句子全部要红」那一格的预期条数**从夹具自己读回来**，不在这里手抄
  // （§5：断言里出现的每一个数都要说得出它是从哪儿量回来的 —— 手拍的条数正是批次 111 那一族）
  var qCleanRes = quiz.audit({ docs: qclean, giveup: quizA, multiplier: quizMult });
  var qSix = qCleanRes.claims.filter(function (c) { return c.value === 6; }).length;
  var QCASES = [
    {
      // 八句夹具**逐字抄自只读探针量回来的真文档形状**（README×4 / HANDOVER×1 / Release 说明×2 / 说明书×1）
      name: '干净夹具（八句真形状 + 围栏与注释与 script 里的错数不算）',
      files: qclean, problems: 0, claims: 8
    },
    {
      name: '放手档那句写成预算档的数要红，并点名「次数与真源不一致」',
      files: quiz.mutate(qclean, '认不出的最多问 3 次', '认不出的最多问 6 次'),
      problems: 1, needle: '次数与真源不一致'
    },
    {
      name: '预算档那句写成放手档的数要红，并说出 `3 × 2 = 6`',
      files: quiz.mutate(qclean, '同一道最多 6 发，到顶本地选', '同一道最多 3 发，到顶本地选'),
      problems: 1, needle: '3 × 2 = 6'
    },
    {
      // 这一格钉的是**两档各自由不同常数承重**：倍率一旦漂，全部写 6 的句子过期；
      // 条数不写死 —— 期望等于夹具里写 6 的处数（§5：那个数不许是我拍的，要从盘上读回来）
      name: '倍率由 2 改成 3（预算档=9）时，凡是写 6 的句子全部要红，写 3 的一处不许误报',
      files: qclean, giveupOverride: 3, multOverride: 3,
      problems: qSix,
      needle: '3 × 3 = 9'
    },
    {
      name: '整套文档一句都不提时要响（不许当成没东西要核）',
      files: { 'README.md': '这里不提发数。\n', 'HANDOVER.md': '这里也不提。\n' },
      problems: 1, needle: '只在 0 个文件'
    },
    {
      name: '代码侧两档没读到要响，且不许"只比另一个"',
      files: qclean, giveupOverride: 0, multOverride: 2, problems: 1, needle: '没读到'
    },
    {
      // 跨族阴性对照第一格：**这一格正是第二把尺头注里那条实测假红的镜像** ——
      // 少了弹题引导词，倍速那句「一支最多问三发」会被这一族抓成弹题承诺（反之亦然）
      name: '倍速那一族「一支最多问三发」不许被抓成弹题问价（跨族不许误报）', xfamily: true,
      files: {
        'README.md': '| **自动倍速** | 一支最多问三发，仍问不到就按原速播完这一支 |\n'
          + '- 同一道最多问 6 发，到顶之后本地选。\n',
        'HANDOVER.md': '倍速问不到连问三发才按原速播完。\n- 这一道最多 6 发，到顶本地选。\n'
      },
      problems: 0, claims: 2, allValue: 6
    },
    {
      name: '探针那一族「一轮最多问 40 门」与倍速那一族都不许被抓（与第 31 项互不越界）', xfamily: true,
      files: {
        'README.md': '- 换课前那一读一轮最多问 40 门、单页最多 12 秒。\n- 这一道最多问 3 次就放手。\n',
        'HANDOVER.md': '那一读最多问 40 门（第 31 项的账）。\n- 同一道最多 6 发，到顶之后本地选。\n'
      },
      problems: 0, claims: 2
    },
    {
      // 这一格钉的是"引导词 + 算符紧贴数字"**两半各自**挡掉的 41 处宽口径命中（实测 49 宽 / 8 窄）——
      // 最后那句「这一道问明白是 3 次」只有**算符不许隔字**那一半能排掉，前几句只有**引导词距离**那一半能排掉
      name: '量词与别的预算族「重问一次模型」「问了不止一遍」「付了两次」「最多三次」「问明白是 3 次」不许被读成数字承诺',
      files: {
        'README.md': '- 弹题请求没有去重，每 250ms 一轮就重问一次模型；同一道最多问 6 发，到顶之后本地选。\n',
        'HANDOVER.md': '问了不止一遍，钱付了两次；这一道最多问 3 次就放手。\n'
          + '还是救不回来才最多等 2 分钟放手，试过最多三次。\n'
          + '这一道问明白是 3 次就放手。\n'
      },
      problems: 0, claims: 2
    },
    {
      // 反向的另一半：**没有引导词**的那两句也不许抓 —— 这一格一旦红，说明尺被放宽成"什么都抓"的会误报的守卫
      name: '脱离弹题语境的「最多问 6 发」「最多问 3 次」不许被抓（引导词那一半单独承重）',
      files: { 'README.md': '- 最多问 6 发，到顶之后本地选。\n', 'HANDOVER.md': '- 最多问 3 次就放手。\n' },
      problems: 1, claims: 0, needle: '只在 0 个文件'
    }
  ];
  var qbad = [];
  QCASES.forEach(function (t) {
    var res;
    try {
      res = quiz.audit({
        docs: t.files,
        giveup: ('giveupOverride' in t) ? t.giveupOverride : quizA,
        multiplier: ('multOverride' in t) ? t.multOverride : quizMult
      });
    } catch (q3) {
      qbad.push(t.name + '：审计本身抛了 ' + String((q3 && q3.message) || q3));
      return;
    }
    if (res.problems.length !== t.problems) {
      qbad.push(t.name + '：应报 ' + t.problems + ' 条，实际 ' + res.problems.length + ' 条 ' +
        JSON.stringify(res.problems.slice(0, 3)));
    } else if ('claims' in t && res.claims.length !== t.claims) {
      // 「0 条问题」有两种：都对上了，与**压根没扫到**；「没越界」也有两种：排掉了，与正则坏了
      qbad.push(t.name + '：问题 ' + t.problems + ' 条对得上，但命中 ' + res.claims.length +
        ' 处（期望 ' + t.claims + ' 处）—— 少了是扫描失效，多了是把别人的句式也抓进来了');
    } else if (t.allValue && !res.claims.every(function (c) { return c.value === t.allValue; })) {
      qbad.push(t.name + '：命中里混进了不是 ' + t.allValue + ' 的句子 —— 跨族那句被抓进来了：'
        + JSON.stringify(res.claims.map(function (c) { return c.text; })));
    } else if (t.needle && !res.problems.some(function (x) { return x.indexOf(t.needle) !== -1; })) {
      qbad.push(t.name + '：报了 ' + res.problems.length + ' 条，但没有一条点到「' + t.needle + '」');
    }
  });
  checkMaskShape('弹题问价 - HTML 注释与 script',
    '<p>同一道最多问 3 次</p>\n<!-- 同一道最多问 8 次，就放手 -->\n'
    + '<script>a="这一道最多问 7 次，就放手";</script>\n', true, 0, qbad);
  if (qbad.length) {
    fail('弹题问价对账的阴性对照不成立（守卫失效比没有守卫更糟）：\n      ' + qbad.join('\n      '));
    maskCells('弹题问价');
  } else {
    var qdocs = {};
    var qmissing = [];
    quiz.DOCS.forEach(function (f) {
      var p = path.join(ROOT, f);
      if (fs.existsSync(p)) qdocs[f] = fs.readFileSync(p, 'utf8');
      else qmissing.push(f);
    });
    var qreal = quiz.audit({ docs: qdocs, giveup: quizA, multiplier: quizMult });
    if (qmissing.length) {
      fail('弹题问价对账有 ' + qmissing.length + ' 份文档没读进来：' + qmissing.join(' / ') +
        '\n      文件被改名或删除时，这条闸正在"少查一处还打印全绿"');
      return;
    }
    if (qreal.problems.length) {
      fail('弹题问价对账有 ' + qreal.problems.length + ' 条要说：\n      ' + qreal.problems.join('\n      ') +
        '\n      改法：把文档那一处改成代码现在的数（放手 ' + quizA + ' 次、预算 ' + quizA * quizMult
        + ' 发），别改判据迁就现状；倍速那一族「一支最多问 N 发」是上面那把尺，真源不同，别合并');
      return;
    }
    var QUIZ_SELF_MIN_CELLS = 16;   // 同上一族：比较与红名文案都从这一枚读（队列 #158）；批次 459 钉到实跑（现读 16）
    var quizSelfCells = null;
    var quizSelfErr = null;
    for (var qattempt = 0; qattempt < 2; qattempt++) {
      var qr = spawnSync(process.execPath,
        [path.join(__dirname, 'audit-quiz-ask-claims.js'), '--selftest'],
        { encoding: 'utf8', timeout: 60000 });
      quizSelfErr = qr.error || null;
      if (!qr.error || qr.error.code === 'ETIMEDOUT') {   // 只有"起不来"值得重试
        if (qr.status !== 0) {
          quizSelfErr = new Error('退出码 ' + qr.status + '，末行=' +
            JSON.stringify(String(qr.stdout || '').trim().split(/\r?\n/).pop()));
        } else {
          var qmc = String(qr.stdout || '').match(/自证通过（共 (\d+) 格）/);
          if (!qmc) {
            quizSelfErr = new Error('没打印那句「自证通过（共 N 格）」，末行=' +
              JSON.stringify(String(qr.stdout || '').trim().split(/\r?\n/).pop()));
          } else quizSelfCells = Number(qmc[1]);
        }
        break;
      }
    }
    if (quizSelfErr) {
      fail('弹题问价的逐格对照没跑成或本身是红的：' + String(quizSelfErr) +
        '\n      读不出当失败，不许因为"文档那 8 处都对上了"就打印通过');
      return;
    }
    if (quizSelfCells > QUIZ_SELF_MIN_CELLS) {
      fail('弹题问价的地板比实跑松了 ' + (quizSelfCells - QUIZ_SELF_MIN_CELLS) + ' 格（下限 ' + QUIZ_SELF_MIN_CELLS + '，实跑 ' + quizSelfCells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    }
    if (quizSelfCells < QUIZ_SELF_MIN_CELLS) {
      fail('弹题问价的逐格对照只报了 ' + quizSelfCells + ' 格（下限 ' + QUIZ_SELF_MIN_CELLS + '）—— ' +
        '有格被跳过或删掉时，"全绿"这两个字就没有内容；三格跨族阴性对照（倍速的「支…发」、探针的「问…门」、量词的「一次／两次」）' +
        '与两格"真源各读不出"尤其承重');
      return;
    }
    var mkQuiz = maskCells('弹题问价');
    if (!mkQuiz) return;
    pass('弹题问价发数文档对账（代码放手 ' + quizA + ' 次 × 倍率 ' + quizMult + ' = 预算 ' + quizA * quizMult +
      ' 发；文档 ' + qreal.claims.length + ' 处逐个对上，分布在 ' +
      new Set(qreal.claims.map(function (c) { return c.file; })).size + ' 份，其中分不出档的 ' + qreal.unclassified +
      ' 处按两档之一核；含 ' + QCASES.length + ' 格夹具对照（其中 '
      + QCASES.filter(function (t) { return t.xfamily; }).length + ' 格是跨族不许误报）+ ' + mkQuiz + ' 格掩码形状自证；' +
      '工具自带 ' + quizSelfCells + ' 格逐格对照当场真跑过，格数由它自己打印的那一行读回来）');
  }

  // ---- 第 30 项的**第四把尺**：夹具表那句「全表 N 页」（会话任务 #187）----
  //   同一族漂移第四次：批次 85/86 换课上限、批次 146/150 倍速问价、批次 157 弹题问价、这一族。
  //   本轮立尺当场量到两处真漂移：① `HANDOVER.md:1586` 还停在批次 48 那一刻的「71 页」（现 100），
  //   ② `MOCK_PAGES` 里 `/mycourse/studentstudy` **被写了两遍**（批次 89 那份空白页 vs 批次 9-A 那份讨论诱饵），
  //   对象字面量后写的静默覆盖先写的 —— 文本键数 100、运行时 99，而批次 89 那一场的前提断言在诱饵形状上
  //   恰好也成立，所以**一条测试都不红**：它自 11-17 起就没真被端上来过。这一格数的是这一族。
  //   **同样不新开项号**（口径同批次 148）：项数是 `tools/README.md` 与台账里手抄的数，多一项要动一串文档。
  // ⚠️ 下限写在常数里，**句子里那句「下限 N」也从同一个常数读** ——
  //    以前这里比较用 14、散文里也手写 14，抬下限时漏改散文就得到一句自相矛盾的红话。
  var FX_SELF_MIN_CELLS = 14;
  var fx, fxSrc;
  try {
    fx = require('./audit-fixture-pages.js');
  } catch (f1) {
    fail('夹具页数对账加载失败：' + String((f1 && f1.message) || f1) +
      '\n      真源是 tools/audit-fixture-pages.js —— 它被改名或删除时，这半把闸会**静默消失**');
    return;
  }
  if (fx.maskInvisible !== audit.maskInvisible || fx.maskInvisible !== rate.maskInvisible
    || fx.maskInvisible !== quiz.maskInvisible) {
    fail('夹具页数与前三把尺**各写了一份掩码**（判据同第 31 项）：\n      ' +
      '四处各一份，改一处另一处会静默过期 —— "围栏／注释／script 里用户看不见"这个口径只许有一个真源');
    return;
  }
  try {
    fxSrc = fx.pagesFromSource();
  } catch (f2) {
    fail('夹具页数对账读不出代码真源：' + String((f2 && f2.message) || f2) +
      '\n      真源是 ' + fx.SOURCE + ' 里顶格的 `var MOCK_PAGES = { … };` 那一段；那一段换名或缩进要连这条闸一起改');
    return;
  }
  var fclean = fx.cleanFixture();
  var FCASES = [
    { name: '干净夹具（四句真形状 + 说明书页数／N 页面／中文数字／场景数四族诱饵都不算）', files: fclean, problems: 0, claims: 4 },
    {
      name: '台账那句退成「71 页夹具」（本轮实测的真漂移）要红，并点名「不一致」',
      files: fx.mutate(fclean, '全表扫（99 页夹具，不起浏览器', '全表扫（71 页夹具，不起浏览器'),
      problems: 1, needle: '不一致'
    },
    {
      name: '另一形状「全表 120 页」要红 —— 两种句式各自承重',
      files: fx.mutate(fclean, '全表 99 页', '全表 120 页'),
      problems: 1, needle: '全表 120 页'
    },
    {
      name: '整套文档一句都不提时要响（不许当成没东西要核）',
      files: { 'README.md': '这里不提页数。\n', 'HANDOVER.md': '这里也不提。\n' },
      problems: 1, needle: '只在 0 个文件'
    },
    {
      name: '代码侧没读到页数要响，且不许"只比文档"',
      files: fclean, pagesOverride: 0, problems: 1, needle: '没读到'
    },
    {
      // 跨族阴性对照：说明书页数那一族真句子（README.md:712 实测形状）
      name: '说明书 PDF 的「40 页」「31 页」与「5 页面」「一页夹具」不许被抓成夹具页数', xfamily: true,
      files: {
        'README.md': '| `使用说明.pdf` | 40 页，含界面示意 |\n- 覆盖了 5 页面；两代各自一页夹具。\n',
        'HANDOVER.md': '本机已 `npm run manual` 重出（31 页，新表体里旧句 0 处）。\n'
      },
      problems: 1, claims: 0, needle: '只在 0 个文件'
    }
  ];
  var fbad = [];
  FCASES.forEach(function (t) {
    var res;
    try {
      res = fx.audit({
        docs: t.files,
        // 对照表用**夹具自己那份常数**（夹具句子与它自洽），真文档那一轮才用盘上的真读数 ——
        // 否则夹具涨一页，这张表会整张变成"预期红几条"对不上，而红的是尺自己。
        pages: ('pagesOverride' in t) ? t.pagesOverride : fx.CLEAN_PAGES
      });
    } catch (f3) {
      fbad.push(t.name + '：审计本身抛了 ' + String((f3 && f3.message) || f3));
      return;
    }
    if (res.problems.length !== t.problems) {
      fbad.push(t.name + '：应报 ' + t.problems + ' 条，实际 ' + res.problems.length + ' 条 ' +
        JSON.stringify(res.problems.slice(0, 3)));
    } else if ('claims' in t && res.claims.length !== t.claims) {
      fbad.push(t.name + '：问题 ' + t.problems + ' 条对得上，但命中 ' + res.claims.length +
        ' 处（期望 ' + t.claims + ' 处）—— 少了是扫描失效，多了是把别人的句式也抓进来了');
    } else if (t.needle && !res.problems.some(function (x) { return x.indexOf(t.needle) !== -1; })) {
      fbad.push(t.name + '：报了 ' + res.problems.length + ' 条，但没有一条点到「' + t.needle + '」');
    }
  });
  // 第 4 个实参是**允许留数字的那一行行号**（可见正文那一行），不是"预期几条"：
  // 这一段全在围栏里，所以传 -1 —— 一旦围栏没被挖干净，数字会当场把它点名。
  checkMaskShape('夹具页数 - 围栏代码块里的错数不算',
    '正文一句都不提。\n```\n全表 99 页\n99 页夹具\n```\n', false, -1, fbad);
  if (fbad.length) {
    fail('夹具页数对账的阴性对照不成立（守卫失效比没有守卫更糟）：\n      ' + fbad.join('\n      '));
    maskCells('夹具页数');
  } else {
    if (fxSrc.dups.length) {
      fail('夹具表里有被静默覆盖的重复键：\n      ' + fxSrc.dups.map(function (d) {
        return '「' + d.key + '」写了 ' + d.lines.length + ' 次（第 ' + d.lines.join(' / ') + ' 行）';
      }).join('\n      ') + '\n      文本键数 ' + fxSrc.textual + '、运行时只有 ' + fxSrc.pages +
        ' 页 —— 后一份盖掉前一份，改前一份的人会得到一句"夹具改了"而盘上一个字没变；' +
        '\n      两份形状都要能端上来时**给其中一份换一个路径名**（`_isStudyCourseHref` 认的是前缀，尾巴可以加），别共键');
      return;
    }
    var fdocs = {};
    var fmissing = [];
    fx.DOCS.forEach(function (f) {
      var p = path.join(ROOT, f);
      if (fs.existsSync(p)) fdocs[f] = fs.readFileSync(p, 'utf8');
      else fmissing.push(f);
    });
    if (fmissing.length) {
      fail('夹具页数对账有 ' + fmissing.length + ' 份文档没读进来：' + fmissing.join(' / ') +
        '\n      文件被改名或删除时，这条闸正在"少查一处还打印全绿"');
      return;
    }
    var freal = fx.audit({ docs: fdocs, pages: fxSrc.pages });
    if (freal.problems.length) {
      fail('夹具页数对账有 ' + freal.problems.length + ' 条要说：\n      ' + freal.problems.join('\n      ') +
        '\n      改法：把文档那一处改成 MOCK_PAGES 现在的去重键数（' + fxSrc.pages + ' 页），别改判据迁就现状；' +
        '\n      历史那句要留就照「现数 + 当时是几页」写，引述旧数不带「页夹具／全表 N 页」的形状才出得了界');
      return;
    }
    var fxSelfCells = null;
    var fxSelfErr = null;
    for (var fattempt = 0; fattempt < 2; fattempt++) {
      var fr = spawnSync(process.execPath,
        [path.join(__dirname, 'audit-fixture-pages.js'), '--selftest'],
        { encoding: 'utf8', timeout: 60000 });
      fxSelfErr = fr.error || null;
      if (!fr.error || fr.error.code === 'ETIMEDOUT') {   // 只有"起不来"值得重试
        if (fr.status !== 0) {
          fxSelfErr = new Error('退出码 ' + fr.status + '，末行=' +
            JSON.stringify(String(fr.stdout || '').trim().split(/\r?\n/).pop()));
        } else {
          var fmc = String(fr.stdout || '').match(/自证通过（共 (\d+) 格）/);
          if (!fmc) {
            fxSelfErr = new Error('没打印那句「自证通过（共 N 格）」，末行=' +
              JSON.stringify(String(fr.stdout || '').trim().split(/\r?\n/).pop()));
          } else fxSelfCells = Number(fmc[1]);
        }
        break;
      }
    }
    if (fxSelfErr) {
      fail('夹具页数的逐格对照没跑成或本身是红的：' + String(fxSelfErr) +
        '\n      读不出当失败，不许因为"文档那 4 处都对上了"就打印通过');
      return;
    }
    if (fxSelfCells > FX_SELF_MIN_CELLS) {
      fail('夹具页数的地板比实跑松了 ' + (fxSelfCells - FX_SELF_MIN_CELLS) + ' 格（下限 ' + FX_SELF_MIN_CELLS + '，实跑 ' + fxSelfCells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    }
    if (fxSelfCells < FX_SELF_MIN_CELLS) {
      fail('夹具页数的逐格对照只报了 ' + fxSelfCells + ' 格（下限 ' + FX_SELF_MIN_CELLS + '）—— ' +
        '有格被跳过或删掉时，"全绿"这两个字就没有内容；四格里"解析器契约"（重复键点名、块读不到要抛、' +
        '自报接线断了两格）尤其承重 —— 真源读错时整套对账都是空的');
      return;
    }
    var mkFix = maskCells('夹具页数');
    if (!mkFix) return;
    pass('夹具页数文档对账（代码 MOCK_PAGES 去重 ' + fxSrc.pages + ' 页、文本键数 ' + fxSrc.textual +
      ' 无重复；文档 ' + freal.claims.length + ' 处逐个对上，分布在 ' +
      new Set(freal.claims.map(function (c) { return c.file; })).size + ' 份；含 ' + FCASES.length +
      ' 格夹具对照（其中 ' + FCASES.filter(function (t) { return t.xfamily; }).length + ' 格是跨族不许误报）' +
      ' + ' + mkFix + ' 格掩码形状自证；工具自带 ' + fxSelfCells + ' 格逐格对照当场真跑过，格数由它自己打印的那一行读回来）');
  }

  // ---- 第 30 项的**第五把尺**：换课起账窗口那句「六小时重新起账」（会话任务 #226 / 队列 #65）----
  //   同一族漂移第五次：批次 85/86 换课上限、批次 146/150 倍速问价、批次 157 弹题问价、批次 168 夹具页数、这一族。
  //   立尺前量回来的底（2026-11-23）：代码真源 `src/page/64-tasks-loop.js` 的 `N * 3600 * 1000` 是 6，
  //   而对用户说话的那 9 处散在 4 份文档里**全是手抄**（README 1 / 说明书 2 / Release 页 2 / HANDOVER 4），
  //   没有一把尺对着真源比过 —— 与上一族同样的形状：改了行为而文档没改，一条测试都不会红，只有照文档理解现场的人被引偏。
  //   ⚠️ 这一族的**第二半比前四把贵**：真源那行的旁边就是运行时写给用户的那句原话
  //       （「…要么等六小时换课名单重新起账再试」），所以除文档以外还把**那句原话与常数钉成同一个数** ——
  //       常量改了而日志没说，用户对"被退回的课还要等多久"听到的就是一个假窗口，而文档对账照样全绿。
  //   **仍然不新开项号**（口径同批次 148）：项数是 `tools/README.md` 与台账里手抄的数，多一项要动一串文档。
  var W_SELF_MIN_CELLS = 22;
  var wa, waSrc;
  try {
    wa = require('./audit-recount-window-claims.js');
  } catch (w1) {
    fail('换课起账窗口对账加载失败：' + String((w1 && w1.message) || w1) +
      '\n      真源是 tools/audit-recount-window-claims.js —— 它被改名或删除时，这半把闸会**静默消失**');
    return;
  }
  // 五把尺共用**同一份**掩码：五路各写一份，"围栏／注释／script 里用户看不见"这个口径就会静默分叉（第 31 项同一族）。
  if (wa.maskInvisible !== audit.maskInvisible || wa.maskInvisible !== rate.maskInvisible
    || wa.maskInvisible !== quiz.maskInvisible || wa.maskInvisible !== fx.maskInvisible) {
    fail('起账窗口与前四把尺**各写了一份掩码**（判据同第 31 项）：\n      ' +
      '五处各一份，改一处另一处会静默过期 —— 掩码函数只许有一份真源');
    return;
  }
  try {
    waSrc = wa.recountFromSource();
  } catch (w2) {
    fail('起账窗口对账读不出代码真源：' + String((w2 && w2.message) || w2) +
      '\n      真源是 ' + wa.SOURCE + ' 里「`Number(ledger.at …)` 比 `N * 3600 * 1000`」那一行，' +
      '以及紧挨着它的那句对用户说的原话；那一行换成裸毫秒也要连这条闸一起改');
    return;
  }
  var wclean = wa.cleanFixture();
  var WCASES = [
    { name: '干净夹具（七句真形状 + 跳过名单／更新检查／TTL／探针问价／换课上限五族诱饵都不算）', files: wclean, problems: 0, claims: 7 },
    {
      name: '文档凡是退成「两小时」的那几处全部红，且只有它们红（预期按"谁被改"写，不写死条数）',
      files: wa.mutate(wclean, '六小时内只进一次', '两小时内只进一次'),
      problems: 2, needle: '不一致'
    },
    {
      name: 'README 那一处改成「八小时」要红，并只点名 README.md',
      files: wa.mutate(wclean, '、六小时重新起账', '、八小时重新起账'),
      problems: 1, needle: 'README.md'
    },
    {
      name: '整套文档一句都不提时要响（防正则失效，不许打印"没有东西要核"式全绿）',
      files: { 'README.md': '这里不提窗口。\n', 'HANDOVER.md': '这里也不提。\n' },
      problems: 1, needle: '只在 0 个文件'
    },
    {
      name: '代码侧没读到小时数要响，且不许"只比文档"',
      files: wclean, hoursOverride: 0, problems: 1, needle: '没读到'
    },
    {
      // 跨族阴性对照：真句子形状（README 的 24 小时跳过名单 + 更新检查那两档；AGENTS 的 TTL 与"跨 30 分钟重新起账"）
      name: '「24 小时跳过名单」「手动 6 小时一次自动 24 小时一次」「TTL（6 小时）」「跨 30 分钟…重新起账」都不许当起账窗口',
      xfamily: true,
      files: {
        'README.md': '- 反复做不完的任务点记入 **24 小时跳过名单**。\n- 自动更新检查每 24 小时一次，手动每 6 小时一次。\n',
        'HANDOVER.md': '- 检查更新那一发隔 6 小时不算承诺；TTL（6 小时）到点允许再问一枚。\n'
      },
      problems: 1, claims: 0, needle: '只在 0 个文件'
    }
  ];
  var wbad = [];
  WCASES.forEach(function (t) {
    var res;
    try {
      res = wa.audit({
        docs: t.files,
        // 对照表用**夹具自己那份常数**（夹具句子与它自洽），真文档那一轮才用盘上的真读数 ——
        // 否则夹具里加一句，这张表会整张变成"预期红几条"对不上，而红的是尺自己。
        hours: ('hoursOverride' in t) ? t.hoursOverride : wa.CLEAN_HOURS
      });
    } catch (w3) {
      wbad.push(t.name + '：审计本身抛了 ' + String((w3 && w3.message) || w3));
      return;
    }
    if (res.problems.length !== t.problems) {
      wbad.push(t.name + '：应报 ' + t.problems + ' 条，实际 ' + res.problems.length + ' 条 ' +
        JSON.stringify(res.problems.slice(0, 3)));
    } else if ('claims' in t && res.claims.length !== t.claims) {
      wbad.push(t.name + '：问题 ' + t.problems + ' 条对得上，但命中 ' + res.claims.length +
        ' 处（期望 ' + t.claims + ' 处）—— 少了是扫描失效，多了是把别人的句式也抓进来了');
    } else if (t.needle && !res.problems.some(function (x) { return x.indexOf(t.needle) !== -1; })) {
      wbad.push(t.name + '：报了 ' + res.problems.length + ' 条，但没有一条点到「' + t.needle + '」');
    }
  });
  // ⚠️ 这两格必须用 **ASCII 数字**写：checkMaskShape 只测 `/[0-9]/`，写成「六小时」它压根没有数字可查，
  //    于是"掩码没生效"也照样绿 —— 那是一格空守卫（§5「接线类判据的锚点要紧到会红」同族）。
  // 第 4 个实参是**允许留数字的那一行行号**（可见正文那一行），不是"预期几条"：
  // 这一段全在围栏里，所以传 -1 —— 一旦围栏没被挖干净，数字会当场把它点名。
  checkMaskShape('起账窗口 - 围栏代码块里的错数不算',
    '正文一句都不提。\n```\n6 小时重新起账\n21600000 毫秒起账\n```\n', false, -1, wbad);
  checkMaskShape('起账窗口 - HTML 注释与 script 里的错数不算',
    '<p>6 小时重新起账</p>\n<!-- 6 小时重新起账 -->\n<script>x="6 小时起账";</script>\n', true, 0, wbad);
  // ⚠️ 上面两格只查"掩码把数字挖没挖掉"，那是尺的**卫生**。真正承重的是下面四格：它们问的是
  //   "围栏／注释里那枚错数会不会被当成一句用户承诺"，并且**每道防误报的闸各配一格摘掉它当场就会红的对照**
  //   （§2 #9 那一族 —— 只有"整段全绿"的对照，量不到掩码这一手究竟有没有在挡东西）。
  var wbase = wa.audit({ docs: wclean, hours: wa.CLEAN_HOURS });
  function withTail(file, tail) {
    var clone = {};
    Object.keys(wclean).forEach(function (k) { clone[k] = wclean[k]; });
    clone[file] = wclean[file] + tail;
    return wa.audit({ docs: clone, hours: wa.CLEAN_HOURS });
  }
  var wFence = [
    { name: 'markdown 围栏里的「8 小时重新起账」不算承诺（不许把代码块当用户看得见的话）',
      r: withTail('README.md', '\n```\n8 小时重新起账\n```\n'), claims: wbase.claims.length, problems: wbase.problems.length },
    { name: '同一枚数字搬到围栏**外面**就要红 —— 摘掉掩码这一手，该红的没红说明它没在承重',
      r: withTail('README.md', '\n8 小时重新起账\n'), problems: wbase.problems.length + 1, needle: '8 小时' },
    { name: '说明书里 HTML 注释与 script 里的「8 小时重新起账」不算承诺',
      r: withTail('docs/manual.html', '\n<!-- 8 小时重新起账 -->\n<script>x("8 小时起账");</script>\n'),
      claims: wbase.claims.length, problems: wbase.problems.length },
    { name: '同一枚数字落在说明书**可见正文**里就要红',
      r: withTail('docs/manual.html', '\n<p>8 小时重新起账</p>\n'), problems: wbase.problems.length + 1, needle: '8 小时' }
  ];
  wFence.forEach(function (t) {
    if (t.r.problems.length !== t.problems) {
      wbad.push(t.name + '：应报 ' + t.problems + ' 条，实际 ' + t.r.problems.length + ' 条 ' +
        JSON.stringify(t.r.problems.slice(0, 2)));
    } else if ('claims' in t && t.r.claims.length !== t.claims) {
      wbad.push(t.name + '：命中 ' + t.r.claims.length + ' 处（期望 ' + t.claims + ' 处）—— 不等就是围栏被当成正文读了');
    } else if (t.needle && !t.r.problems.some(function (x) { return x.indexOf(t.needle) !== -1; })) {
      wbad.push(t.name + '：报了 ' + t.r.problems.length + ' 条，但没有一条含「' + t.needle + '」');
    }
  });
  var switchShapeSource = '';
  try { switchShapeSource = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8'); } catch (e) { switchShapeSource = ''; }
  var switchShapeBad = [];
  assertEarlyExitShape(switchShapeBad, switchShapeSource, 'checkSwitchBudgetClaim', /^  if \(bad\.length\) \{([\s\S]*?)^  \}/m, '换课阴控', false);
  assertEarlyExitShape(switchShapeBad, switchShapeSource, 'checkSwitchBudgetClaim', /^  if \(rbad\.length\) \{([\s\S]*?)^  \}/m, '倍速阴控', false);
  assertEarlyExitShape(switchShapeBad, switchShapeSource, 'checkSwitchBudgetClaim', /^  if \(qbad\.length\) \{([\s\S]*?)^  \}/m, '弹题阴控', false);
  assertEarlyExitShape(switchShapeBad, switchShapeSource, 'checkSwitchBudgetClaim', /^  if \(fbad\.length\) \{([\s\S]*?)^  \}/m, '夹具阴控', false);
  if (switchShapeBad.length) fail(switchShapeBad.join('\n      '));
  if (wbad.length) {
    fail('起账窗口对账的阴性对照不成立（守卫失效比没有守卫更糟）：\n      ' + wbad.join('\n      '));
    return;
  }
  var wdocs = {};
  var wmissing = [];
  wa.DOCS.forEach(function (f) {
    var p = path.join(ROOT, f);
    if (fs.existsSync(p)) wdocs[f] = fs.readFileSync(p, 'utf8');
    else wmissing.push(f);
  });
  if (wmissing.length) {
    fail('起账窗口对账有 ' + wmissing.length + ' 份文档没读进来：' + wmissing.join(' / ') +
      '\n      文件被改名或删除时，这条闸正在"少查一处还打印全绿"');
    return;
  }
  var wreal = wa.audit({ docs: wdocs, hours: waSrc.hours });
  if (wreal.problems.length) {
    fail('起账窗口对账有 ' + wreal.problems.length + ' 条要说：\n      ' + wreal.problems.join('\n      ') +
      '\n      改法：把文档那一处改成代码里的窗口（' + waSrc.hours + ' 小时，' + wa.SOURCE + ':' + waSrc.line + '），别改判据迁就现状；' +
      '\n      历史那句要留就照「现数 + 当时是几小时」写，引述旧数不带「小时…重新起账」的形状才出得了界');
    return;
  }
  var wSelfCells = null;
  var wSelfErr = null;
  for (var wattempt = 0; wattempt < 2; wattempt++) {
    var wr = spawnSync(process.execPath,
      [path.join(__dirname, 'audit-recount-window-claims.js'), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    wSelfErr = wr.error || null;
    if (!wr.error || wr.error.code === 'ETIMEDOUT') {   // 只有"起不来"值得重试
      if (wr.status !== 0) {
        wSelfErr = new Error('退出码 ' + wr.status + '，末行=' +
          JSON.stringify(String(wr.stdout || '').trim().split(/\r?\n/).pop()));
      } else {
        var wmc = String(wr.stdout || '').match(/自证通过（共 (\d+) 格）/);
        if (!wmc) {
          wSelfErr = new Error('没打印那句「自证通过（共 N 格）」，末行=' +
            JSON.stringify(String(wr.stdout || '').trim().split(/\r?\n/).pop()));
        } else wSelfCells = Number(wmc[1]);
      }
      break;
    }
  }
  if (wSelfErr) {
    fail('起账窗口的逐格对照没跑成或本身是红的：' + String(wSelfErr) +
      '\n      读不出当失败，不许因为"文档那 ' + wreal.claims.length + ' 处都对上了"就打印通过');
    return;
  }
  if (wSelfCells > W_SELF_MIN_CELLS) {
    fail('起账窗口的地板比实跑松了 ' + (wSelfCells - W_SELF_MIN_CELLS) + ' 格（下限 ' + W_SELF_MIN_CELLS + '，实跑 ' + wSelfCells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
  }
  if (wSelfCells < W_SELF_MIN_CELLS) {
    fail('起账窗口的逐格对照只报了 ' + wSelfCells + ' 格（下限 ' + W_SELF_MIN_CELLS + '）—— ' +
      '有格被跳过或删掉时，"全绿"这两个字就没有内容；三格里"真源契约"（裸毫秒要抛并点名行、' +
      '多处窗口要抛、那句原话与常数不同档要抛）尤其承重 —— 真源读错时整套对账都是空的');
    return;
  }
  var mkWin = maskCells('起账窗口');
  if (!mkWin) return;
  pass('换课起账窗口文档对账（代码 ' + wa.SOURCE + ':' + waSrc.line + ' = ' + waSrc.hours +
    ' 小时，运行时原话「' + waSrc.sentence + '」同数；文档 ' + wreal.claims.length + ' 处逐个对上，分布在 ' +
    new Set(wreal.claims.map(function (c) { return c.file; })).size + ' 份、认不出 ' + wreal.unknown.length +
    ' 处；含 ' + WCASES.length + ' 格夹具对照（其中 ' +
    WCASES.filter(function (t) { return t.xfamily; }).length + ' 格是跨族不许误报）+ ' + mkWin + ' 格掩码形状自证 + ' +
    wFence.length + ' 格围栏／注释对照（其中两格是"摘掉掩码这一手当场就会红"的反面证人）；' +
    '工具自带 ' + wSelfCells + ' 格逐格对照当场真跑过，格数由它自己打印的那一行读回来）');
}

// 31. 换课前"问一轮课程首页进度"承诺的那几个数字：文档写的必须就是代码里的那九个
//     批次 97 一轮加出九个常量（40 门 / 12 秒 / 20 秒 / 34 秒 / 36 秒 / 24 秒 / 8 秒 / 45 秒 / 30 分钟），
//     其中四个直接对用户承诺了"可能要等多久"。第 30 项管的是换课**上限**那一族，这一项管**这一读**那一族 ——
//     同一族教训：代码改了而用户看得见的页没改，判据、日志、沙盒全绿，只有被引到错方向的人知道。
function checkCourseProbeClaims() {
  var audit;
  try {
    audit = require('./audit-course-probe-claims.js');
  } catch (e) {
    fail('探针数字对账加载失败：' + String((e && e.message) || e));
    return;
  }
  var consts;
  try {
    consts = audit.constsFromSource();
  } catch (e2) {
    fail('探针数字对账读不出代码真源：' + ((e2 && e2.message) || e2) +
      '\n      真源是 ' + audit.SOURCES.join(' / ') + ' 里的 `COURSE_PROBE_*`；常量改名要连这条闸一起改');
    return;
  }
  // ⚠️ 掩码那一手**只许有一份**：探针这一族故意复用批次 94 的 `maskInvisible`。
  //    两处各写一份的话，改一处另一处静默过期 —— 正是本件要防的那类事，所以在这里钉住"是同一个函数"，
  //    形状自证（围栏 / HTML 注释 / script 挖空且行号列位不动）由第 30 项那一格承重。
  var budgetAudit = require('./audit-switch-budget.js');
  var bad = [];
  if (audit.maskInvisible !== budgetAudit.maskInvisible) {
    bad.push('探针对账自己另写了一份掩码 —— 第 30 项的掩码形状自证就此盖不住这一族，改一处另一处会静默过期');
  }

  // 下面这几格的期望条数**写在 check.js 里**，不吃审计自带的逐格自证（格数由审计自己打印那一行读回来）：
  // 只改审计里的 `expect` 不能把这道闸蒙过去（口径同第 24 项自带九格期望表）。
  // ⚠️ 夹具与锚点的数字**一律从真源算**（`cleanFixture(consts)` + `rightValues(consts)`）——
  //    原先这里写死 24 / 34 / 40，于是批次 97 反向验证 E2 把代码里的 `COURSE_PROBE_ASK_MS`
  //    改成 35000 之后，**这几格自证先红**（"干净夹具"报了 2 条），而下面那句 `return`
  //    把真正该说的话「文档说 36 秒、真源是 35 秒」整个压在底下 —— 报的是**错的原因**：
  //    看起来像"守卫坏了"，真相是"守卫好好的、文档过期了"，而那正是这一项要抓的东西。
  var R = audit.rightValues(consts);
  var W = { defer: audit.wrongValue('defer', R), bridge: audit.wrongValue('bridge', R), limit: audit.wrongValue('limit', R) };
  var clean = audit.cleanFixture(consts);
  // 第六格原先住在 CASES **之外**（一段 inline 的 `halfConsts` 对照），所以文案那句「含 6 格」谁也没数到它 ——
  // 数不到任何单一数组的枚数就是手抄。收进表里之后枚数才算得回来；期望条数与点名串是**实测**回来的
  // （抽掉 `fresh` → 报 1 条、点到「代码侧的探针常量有读不齐的」）。
  var halfConsts = {};
  Object.keys(consts).forEach(function (k) { if (k !== 'fresh') halfConsts[k] = consts[k]; });
  var CASES = [
    { name: '干净夹具（数字全对 + 围栏/注释/script 里的错数不算）', docs: clean, problems: 0, coverMin: 7 },
    {
      name: '「最多为它等」写成 ' + W.defer + ' 秒要红（夹具里三页各写了一次）',
      docs: audit.mutate(clean, '最多为它等 ' + R.defer + ' 秒', '最多为它等 ' + W.defer + ' 秒'),
      problems: 3, needle: 'defer'
    },
    {
      name: '桥那一头写成 ' + W.bridge + ' 秒要红并点名文件（说明书那一处；HANDOVER 那处带 ** 号，锚点照不到）',
      docs: audit.mutate(clean, '桥那一头 ' + R.bridge + ' 秒', '桥那一头 ' + W.bridge + ' 秒'),
      problems: 1, needle: 'docs/manual.html'
    },
    {
      name: '整套文档一句都不提时要响（不许当成没东西要核）',
      docs: { 'README.md': '这里不提数字。\n', 'HANDOVER.md': '这里也不提。\n' },
      problems: 3, needle: '只在 0 个文件'
    },
    {
      name: '句式被整体改写（把「最多问 ' + R.limit + ' 门」换成「最少 30 门」）要点名那句消失了',
      docs: audit.mutate(clean, '最多问 ' + R.limit + ' 门', '最少 30 门'),
      problems: 1, needle: '一句都没有'
    },
    {
      name: '把 fresh 那一格从真源里抽掉（代码侧少读一个常量不许降级成"那就不用核这一格"）',
      docs: clean, consts: halfConsts, problems: 1, needle: '代码侧的探针常量有读不齐的'
    }
  ];
  var pMust = CASES.filter(function (t) { return t.problems > 0; }).length;
  if (pMust < 1 || CASES.length - pMust < 1) {
    fail('探针数字对账的夹具表空了：' + CASES.length + ' 枚里要报 ' + pMust + ' 格、不报 ' + (CASES.length - pMust) +
      ' 格 —— 任一为零，这套对照就没有内容');
    return;
  }
  CASES.forEach(function (t) {
    var res;
    try {
      res = audit.audit({ docs: t.docs, consts: t.consts || consts });
    } catch (e3) {
      bad.push(t.name + '：审计本身抛了 ' + String((e3 && e3.message) || e3));
      return;
    }
    if (res.problems.length !== t.problems) {
      bad.push(t.name + '：应报 ' + t.problems + ' 条，实际 ' + res.problems.length + ' 条 ' +
        JSON.stringify(res.problems.slice(0, 2)));
    } else if (t.needle && !res.problems.some(function (x) { return x.indexOf(t.needle) !== -1; })) {
      bad.push(t.name + '：报了 ' + res.problems.length + ' 条，但没有一条点到「' + t.needle + '」');
    } else if (t.coverMin && res.claims.length < t.coverMin) {
      bad.push(t.name + '：只扫到 ' + res.claims.length + ' 处承诺（要 ≥' + t.coverMin +
        '）—— "0 问题"可能是空扫');
    }
  });
  // 审计自带的逐格自证照跑。这里**原来写死 `Number(sc.total) !== 13`** —— 那一枚是判据不是文案，
  // 专门盯「自证被人删格」，所以不许一删了之：它现在由审计里的**序号台账**代证（尾部圈号登记在
  // `TAIL_IDS`，少跑一枚、重号、跳号都会让 `sc.ok` 当场红，上面那一格把它传到这条闸）。
  // 这里只补原来缺的那一格：格数读不出时不许塌进"跑过了"（AGENTS §2 #12）。
  var sc = audit.selfCheck();
  if (!sc.ok) {
    bad.push('审计自带的自证有 ' + sc.bad.length + ' 格红：' + sc.bad.join('；').slice(0, 400));
  }
  if (!(Number(sc.total) >= 1)) {
    bad.push('审计自带的自证格数读不出（total=' + JSON.stringify(sc.total) + '）—— 读不出不是"没有格"，也不能当"跑过了"');
  }
  if (bad.length) {
    fail('探针数字对账的阴性对照不成立（守卫失效比没有守卫更糟）：\n      ' + bad.join('\n      '));
    return;
  }

  var docs = {};
  var missing = [];
  audit.DOCS.forEach(function (f) {
    var p = path.join(ROOT, f);
    if (fs.existsSync(p)) docs[f] = fs.readFileSync(p, 'utf8');
    else missing.push(f);
  });
  if (missing.length) {
    fail('探针数字对账有 ' + missing.length + ' 份文档没读进来：' + missing.join(' / ') +
      '\n      文件被改名或删除时，这条闸正在"少查一处还打印全绿"');
    return;
  }
  var real = audit.audit({ docs: docs, consts: consts });
  if (real.problems.length) {
    fail('探针数字对账有 ' + real.problems.length + ' 条要说：\n      ' + real.problems.join('\n      ') +
      '\n      改法：把文档那一处改成真源现在的数（一轮 ' + consts.limit + ' 门 · 单页 ' + consts.fetch +
      ' 秒 · 整轮 ' + consts.budget + ' 秒 · 桥 ' + consts.bridge + ' 秒 · 页面 ' + consts.ask +
      ' 秒 · 为它等 ' + consts.defer + ' 秒 · ' + consts.fresh + ' 分钟不重问），别改判据迁就现状；' +
      '\n      CHANGELOG 里的历史条目**按史实不扫**，也不要顺手回改');
    return;
  }
  pass('探针数字文档对账（代码 ' + Object.keys(audit.CONSTANT_SPECS).length + ' 个常量：一轮 ' + consts.limit +
    ' 门 / 整轮 ' + consts.budget + ' 秒 / 桥 ' + consts.bridge + ' 秒 / 页面 ' + consts.ask + ' 秒 / 为它等 ' +
    consts.defer + ' 秒；文档 ' + real.claims.length + ' 处逐个相等，分布在 ' +
    new Set(real.claims.map(function (c) { return c.file; })).size + ' 份；含 ' + CASES.length + ' 格对照（' + pMust + ' 格要报、' + (CASES.length - pMust) + ' 格不报）+ 审计自带 ' +
    sc.total + ' 格自证（序号台账闭合）');
}

// 32. 说明书 §7「日志里的字样」那张表教的字样 == 代码真发得出来的那一句（正反两向）
//     第 27 项只管**界面字样**（面板徽标 / 弹窗顶部 / 任务种类词），那张日志名表以前没有任何东西对着。
//     批次 117 实测抓到 3 处过期，其中 `quiz skipped: text stays garbled` 正是用户照着根本找不到的那种
//     （代码发的是 `quiz paused: …`，而 `quiz skipped:` 这个前缀下面另有真句子 —— 按前缀比会绿，所以比整句）。
//     队列 #33（作者 2026-12-07 点单「立窄尺 + 补那 2 行」）补上**反方向**那一半：
//     正向只能证「手册教的字样代码里发得出来」，**证不了「代码发过的手册教没教」** ——
//     删掉一整行手册，正向的 50 格照样全绿（批次 r51 反向验证刀 D 实测）。
//     窄只窄在这一族：**面板会发的、名字里含中文**的真日志名（纯英文与只在 F12 那一面都不在射程）。
function checkManualLogNames() {
  var audit;
  try {
    audit = require('./audit-manual-log-names.js');
  } catch (e) {
    fail('手册日志名对账加载失败：' + String((e && e.message) || e) +
      '\n      真源是 tools/audit-manual-log-names.js —— 它被改名或删除时，这条闸正在"少查一处还打印全绿"');
    return;
  }
  var bad = [];

  // ⚠️ 期望表写在 check.js 里，不吃审计自带的那一套 selftest（口径同第 24 / 31 项）：
  //    只把审计里的期望改掉不能把这道闸蒙过去。
  var NAMES = [
    { name: 'quiz paused: text stays garbled', where: 'x', via: 'panel' },
    { name: 'quiz skipped: no question could be filled', where: 'x', via: 'panel' },
    { name: 'llm prefix cache', where: 'x', via: 'panel' },
    { name: 'course switch declined: auto switch is off', where: 'x', via: 'panel' },
    { name: 'block quiz submit because answers are not ready', where: 'x', via: 'panel' },
    { name: 'quiz answers count', where: 'x', via: 'console' },
    { name: 'start', where: 'x', via: 'panel' }
  ];
  // 走**真管道**：手册格在 `manualCells()` 里就被 `cellText()` 摘过 `[Omitone] ` 前缀，这里照抄那一手
  function cell(t) { return { row: 1, line: 1, text: audit.cellText(t) }; }
  var CASES = [
    { name: '整句对着真源 → 过', cells: [cell('quiz paused: text stays garbled')], checked: 1, red: 0 },
    { name: '同前缀换整句 → 必须红（按前缀比就是在这里漏的）',
      cells: [cell('quiz skipped: text stays garbled')], checked: 1, red: 1, needle: 'quiz skipped: text stays garbled' },
    { name: '真名 + 中文原因 → 过', cells: [cell('llm prefix cache: 整份输入还凑不满一块')], checked: 1, red: 0 },
    { name: '省略号族：真名开头过、编的名字红',
      cells: [cell('course switch declined: …'), cell('course switch faked: …')], checked: 2, red: 1, needle: 'course switch faked' },
    { name: '手册摘掉真名尾巴（answers are not ready）→ 过',
      cells: [cell('answers are not ready')], checked: 1, red: 0 },
    { name: 'F12 那一面（控制台字样带中括号）也算真源 → 过',
      cells: [cell('[Omitone] quiz answers count: N')], checked: 1, red: 0 },
    { name: '中文散文格不核对（会误报的守卫和没有守卫一样害人）',
      cells: [cell('倒计时结束 / 视频或课件播完')], checked: 0, red: 0 },
    { name: '短标签整格等于真名要核对；拼错的长名要红',
      cells: [cell('start'), cell('couse switch picked next')], checked: 2, red: 1, needle: 'couse' }
  ];
  CASES.forEach(function (t) {
    var res;
    try {
      res = audit.evaluate(t.cells, NAMES);
    } catch (e2) {
      bad.push(t.name + '：核对本身抛了 ' + String((e2 && e2.message) || e2));
      return;
    }
    if (res.checked !== t.checked) {
      bad.push(t.name + '：核到 ' + res.checked + ' 条，期望 ' + t.checked + ' 条（跳过了本该核的格，或把散文拖进来了）');
    }
    if (res.bad.length !== t.red) {
      bad.push(t.name + '：红 ' + res.bad.length + ' 条，期望 ' + t.red + ' 条 ' +
        JSON.stringify(res.bad.map(function (b) { return b.text; })));
    } else if (t.needle && !res.bad.some(function (b) { return b.text.indexOf(t.needle) >= 0; })) {
      bad.push(t.name + '：红了 ' + res.bad.length + ' 条，但没有一条点到「' + t.needle + '」');
    }
  });

  // ---- 反方向那一族（队列 #33）：代码真发过的中文日志名，手册有没有教 ----
  // 六格各承重，摘掉任意一格都会把「删一整行手册」那一族放过去：
  //   a 教过 → scope 1 / untaught 0        b 没教 → untaught 1（红就红在这里）
  //   c 只在 F12 那一面 → 射程外            d 纯英文面板名 → 射程外（尺不许放宽成"每条真名都要教"）
  //   e 散文格冒充"教过" → 仍然算没教       f 「头 … 尾」缩写 → 算教过（红在它上面就是恒红）
  var RNAMES = [
    { name: 'study stuck: 下一节点了没反应，已停止空转', where: 'x', via: 'panel' },
    { name: 'study idle declined: 这一页认不出课程结构，不点前进', where: 'x', via: 'panel' },
    { name: 'course finished, auto switch is off', where: 'x', via: 'panel' },
    { name: 'quiz answers count: 这一屏只认到 0 道', where: 'x', via: 'console' }
  ];
  function rcell(t, skip) { var c = cell(t); if (skip) c.skip = true; return c; }
  var REVCASES = [
    { name: '反向 a：手册有那一格 → 教过',
      cells: [rcell('study stuck: 下一节点了没反应，已停止空转')], only: RNAMES.slice(0, 1), scope: 1, untaught: 0, none: false },
    { name: '反向 b：手册删了那一行 → 必须红',
      cells: [rcell('course finished, auto switch is off')], only: RNAMES.slice(0, 1),
      scope: 1, untaught: 1, none: false, needle: 'study stuck' },
    { name: '反向 c：只在 F12 那一面的中文句不进射程',
      cells: [], only: RNAMES.slice(3), scope: 0, untaught: 0, none: true },
    { name: '反向 d：纯英文的面板真名不进射程（窄尺就窄在这一格）',
      cells: [], only: RNAMES.slice(2, 3), scope: 0, untaught: 0, none: true },
    { name: '反向 e：散文格（无 code）不许冒充"教过"',
      cells: [rcell('study stuck: 下一节点了没反应，已停止空转', true)], only: RNAMES.slice(0, 1),
      scope: 1, untaught: 1, none: false, needle: 'study stuck' },
    { name: '反向 f：「头 … 尾」那一族缩写算教过',
      cells: [rcell('study idle declined: …不点前进')], only: RNAMES.slice(1, 2), scope: 1, untaught: 0, none: false }
  ];
  REVCASES.forEach(function (t) {
    var r;
    try {
      r = audit.reverseAudit(t.cells, t.only);
    } catch (e9) {
      bad.push(t.name + '：反向核对本身抛了 ' + String((e9 && e9.message) || e9));
      return;
    }
    if (r.scope !== t.scope) {
      bad.push(t.name + '：射程 ' + r.scope + ' 条，期望 ' + t.scope + ' 条（射程判据被改宽/改窄了）');
    }
    if (r.untaught.length !== t.untaught) {
      bad.push(t.name + '：没教 ' + r.untaught.length + ' 条，期望 ' + t.untaught + ' 条 ' +
        JSON.stringify(r.untaught.map(function (n) { return n.name; })));
    } else if (t.needle && !r.untaught.some(function (n) { return n.name.indexOf(t.needle) >= 0; })) {
      bad.push(t.name + '：没教 ' + r.untaught.length + ' 条，但没有一条点到「' + t.needle + '」');
    }
    if (r.none !== t.none) {
      bad.push(t.name + '：射程为空那一格读成 ' + r.none + '，期望 ' + t.none + '（"一个都没扫到"不许塌进通过，也不许塌进红）');
    }
  });

  // ---- 后台那一族（批次 498／队列 #309）的阴性对照 ----
  // ⚠️ 这一族的真名全是英文，`reverseAudit` 那条「只收含中文的」射程**结构上**看不见它 ——
  //    上面 a…f 六格全绿也证明不了这一维有人盯（批次 485 之前正是这样漏了 13 条）。
  //    所以这一维自己也要有五格：没教要红／教过算过／射程为空单独说话／别家名字不许掺进来／散文格不冒充。
  var WDNAMES = [
    { name: 'quiz submit watchdog alarm create failed', where: 'x', via: 'panel', chan: 'worker' },
    { name: 'study displaced, back on study page', where: 'x', via: 'panel', chan: 'worker' },
    { name: 'study stuck: 这一节真的走不动了', where: 'x', via: 'panel', chan: 'worker' },
    { name: 'quiz answers count: 这一屏只认到 0 道', where: 'x', via: 'console' }
  ];
  var WDCASES = [
    { name: '后台 a：手册有那一格 → 教过',
      cells: [rcell('study displaced, back on study page')], only: WDNAMES.slice(1, 2), scope: 1, untaught: 0, none: false },
    { name: '后台 b：手册删了那一行 → 必须红',
      cells: [rcell('study stuck: 这一节真的走不动了')], only: WDNAMES.slice(1, 2),
      scope: 1, untaught: 1, none: false, needle: 'study displaced' },
    { name: '后台 c：一条都没扫到 → 单独说话，不许读成通过',
      cells: [], only: [], scope: 0, untaught: 0, none: true },
    { name: '后台 d：只在 F12 那一面的名字不进这一族射程',
      cells: [], only: WDNAMES.slice(3), scope: 0, untaught: 0, none: true },
    { name: '后台 e：散文格不许冒充"教过"',
      cells: [rcell('study displaced, back on study page', true)], only: WDNAMES.slice(1, 2),
      scope: 1, untaught: 1, none: false, needle: 'study displaced' }
  ];
  WDCASES.forEach(function (t) {
    var r;
    try {
      r = audit.workerDebt(t.cells, t.only);
    } catch (e10) {
      bad.push(t.name + '：后台那一族的核对本身抛了 ' + String((e10 && e10.message) || e10));
      return;
    }
    if (r.scope !== t.scope) {
      bad.push(t.name + '：射程 ' + r.scope + ' 条，期望 ' + t.scope + ' 条（这一族的射程判据被改宽/改窄了）');
    }
    if (r.untaught.length !== t.untaught) {
      bad.push(t.name + '：没教 ' + r.untaught.length + ' 条，期望 ' + t.untaught + ' 条 ' +
        JSON.stringify(r.untaught.map(function (n) { return n.name; })));
    } else if (t.needle && !r.untaught.some(function (n) { return n.name.indexOf(t.needle) >= 0; })) {
      bad.push(t.name + '：没教 ' + r.untaught.length + ' 条，但没有一条点到「' + t.needle + '」');
    }
    if (r.none !== t.none) {
      bad.push(t.name + '：射程为空那一格读成 ' + r.none + '，期望 ' + t.none);
    }
  });

  // 表形那一族：找不到表 / 只圈出三格，都必须交回 error，**不许读成"0 条 = 通过"**
  function tableHtml(rows, headerInTh) {
    return '<table><tr><th>字样</th><th>' + (headerInTh ? '日志里的字样' : '什么意思') + '</th></tr>' +
      rows.map(function (r) { return '<tr><td><code>' + r + '</code></td><td>说明</td></tr>'; }).join('\n') +
      '</table>';
  }
  var shape = [
    { name: '整页没有那张表', html: '<p>这里什么都没有</p>', wantError: true },
    { name: '有表头字样但圈不出 <table>', html: '<p>日志里的字样</p>', wantError: true },
    { name: '表只剩 3 格（判据 5：形状不对就 FATAL）', html: tableHtml(['quiz paused: text stays garbled', 'start', 'llm prefix cache'], true), wantError: true },
    { name: '合成表 11 格要能逐格取回', html: tableHtml(['start', 'quiz paused: text stays garbled'].concat(
      ['a one', 'a two', 'a three', 'a four', 'a five', 'a six', 'a seven', 'a eight', 'a nine']), true),
      wantError: false, cells: 11 }
  ];
  shape.forEach(function (s) {
    var got;
    try {
      got = audit.manualCells(s.html, s.wantError ? undefined : 10);
    } catch (e3) {
      bad.push(s.name + '：取表抛了 ' + String((e3 && e3.message) || e3));
      return;
    }
    if (s.wantError) {
      if (!got || !got.error) bad.push(s.name + '：表形坏了却没交回 error —— 这张表不再被核对，而闸门会打印"全部通过"');
    } else if (got.error) {
      bad.push(s.name + '：好好的表被报成形不对（' + got.error + '）');
    } else if (got.cells.length !== s.cells) {
      bad.push(s.name + '：取到 ' + got.cells.length + ' 格，期望 ' + s.cells + ' 格');
    }
  });

  // 审计自带的那 38 格也要跑，且**格数不许被人删**（自证掉格只少打几行，没人会发现）
  // 批次 485（队列 #296）：28 → 33 —— 真源补上后台 `submitWatchdogLog` 那一族，随迁 ㉙…㉝ 五格；
  // 批次 498（队列 #309）：33 → 38 —— 给后台那一族立「手册教没教」的递增式反向闸，随迁 ㉞…㊳ 五格；
  // ⚠️ 这里是**随审计长大回来钉**，不是为凑绿改数（口径同 `CELL_FLOOR` 那一族的注释）。
  var SELFTEST_LINES = 38;
  var stOut = '';
  var stStatus = null;
  var stErr = null;
  var script = path.join(__dirname, 'audit-manual-log-names.js');
  for (var attempt = 0; attempt < 2; attempt++) {
    var r = spawnSync(process.execPath, [script, '--selftest'], { encoding: 'utf8', timeout: 60000 });
    stErr = r.error || null;
    stOut = String(r.stdout || '');
    stStatus = r.status;
    if (!r.error || r.error.code === 'ETIMEDOUT') break;   // 只有"起不来"值得重试
  }
  if (stErr) {
    bad.push('日志名审计自带的自证没跑成' + (stErr.code === 'ETIMEDOUT' ? '（60 秒没返回）' : '（已重试一次）') +
      '：' + String(stErr));
  } else {
    var last = stOut.trim().split('\n').pop();
    if (stStatus !== 0 || last !== '[ok] 自检 ' + SELFTEST_LINES + ' 格全对') {
      bad.push('日志名审计自带的自证不是那句「' + SELFTEST_LINES + ' 格全对」（status=' + stStatus +
        '，末行=' + JSON.stringify(last) + '）—— 期望格被改/被删，先回头核审计，别改这里的数');
    }
  }

  // ---- 真表：手册那一页对着代码跑一遍 ----
  var reg = audit.emittedNames();
  var got = audit.manualCells();
  if (got.error) {
    fail('手册日志名对账读不出那张表：' + got.error +
      '\n      先修表形或修本工具，别当通过（这张表不再被核对时，闸门打印的"通过"是空的）');
    return;
  }
  var res = audit.evaluate(got.cells, reg.names);
  var rev = audit.reverseAudit(got.cells, reg.names);
  if (bad.length) {
    fail('手册日志名对账的阴性对照不成立（守卫失效比没有守卫更糟）：\n      ' + bad.join('\n      '));
    return;
  }
  if (!res.checked) {
    fail('手册日志名对账一条都没核到 —— 措辞被整体改写时扫描会静默变成 0 命中，那是最坏的一种绿（AGENTS §2 #21）');
    return;
  }
  // 表被整族删格时 checked 会掉，但"掉到多少"是浮动的：这里只钉一个明显低于现状的下限，实际数照印
  var MANUAL_LOG_MIN_CHECKED = 20;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）
  if (res.checked < MANUAL_LOG_MIN_CHECKED) {
    fail('手册日志名对账只核到 ' + res.checked + ' 条（下限 ' + MANUAL_LOG_MIN_CHECKED + '）—— 那张表被整族删格或改形时，' +
      '这一族用户照着找不到的字样就没人管了。要改的是手册，不是这把尺');
    return;
  }
  if (res.bad.length) {
    fail('说明书教了代码里从来不发的日志字样 ' + res.bad.length + ' 处：\n      ' +
      res.bad.map(function (b) {
        return 'docs/manual.html:' + b.line + '（表内第 ' + b.row + ' 行）: ' + b.text +
          (b.near.length ? ' —— 代码里同前缀的真名: ' + b.near.join(' / ') : ' —— 代码里连同前缀都没有');
      }).join('\n      ') +
      '\n      要改的是手册那一行，不是这把尺（AGENTS §4「要改文档，不许改判据」）');
    return;
  }
  // 反向那一族三格各说一句（AGENTS §2 #12）：射程为空 / 有没教的 / 全教了
  if (rev.none) {
    fail('手册日志名对账的反向射程一条都没扫到 —— 现在「面板发的、名字里含中文」的真日志名一个都不存在？' +
      '多半是 `via` 那一格或汉字判据被改哑了，那是最坏的一种绿（AGENTS §2 #21）。要改的是判据的成因，不是这里的下限');
    return;
  }
  if (rev.untaught.length) {
    fail('面板真会发的中文日志名，说明书 §7 没教 ' + rev.untaught.length + ' 处：\n      ' +
      rev.untaught.map(function (n) { return n.name + '  ← 出处 ' + n.where; }).join('\n      ') +
      '\n      要补的是手册那一行（改 docs/manual.html 后跑 npm run manual 重出 pdf，并看 README 那句页数要不要同步）');
    return;
  }
  // 后台那一族（批次 498／队列 #309）：递增式反向闸，地板是 **0** —— 新发一句就得教一句。
  // ⚠️ 不钉「现在有几条」那种手抄计数（会随真源长大而腐烂）；钉的是「没教的那一枚数必须是 0」＋「射程为空要单独说话」。
  var wd = audit.workerDebt(got.cells, reg.names);
  if (wd.none) {
    fail('手册日志名对账的后台那一族一条都没扫到 —— `chan` 那一格被改哑了？这一族的判据只认 ' +
      '`submitWatchdogLog` 的**第二个**实参，扫不到就等于这一维没人盯（AGENTS §2 #21）。要改的是判据的成因，不是这里的下限');
    return;
  }
  if (wd.untaught.length) {
    fail('后台真会发的英文日志名，说明书 §7 没教 ' + wd.untaught.length + ' 处：\n      ' +
      wd.untaught.map(function (n) { return n.name + '  ← 出处 ' + n.where; }).join('\n      ') +
      '\n      地板是 0：新发一句后台日志就得在同一轮教一句。要补的是手册那一行' +
      '（改 docs/manual.html 后跑 npm run manual 重出 pdf，并看 README 那句页数要不要同步）');
    return;
  }
  pass('说明书日志名对账（表内 ' + res.checked + ' 条逐个对着代码里真发过的那一句；' +
    '反向：面板发的 ' + rev.scope + ' 条中文日志名说明书都教了；' +
    '后台那一族：' + wd.scope + ' 条英文日志名说明书都教了（地板 0）；' +
    '真源 ' + reg.names.length + ' 条 = 面板 ' +
    reg.names.filter(function (n) { return n.via === 'panel'; }).length + ' / 控制台 ' +
    reg.names.filter(function (n) { return n.via === 'console'; }).length +
    '，另有 ' + reg.dynamic + ' 处名字整个拼自变量静态核不到；含 ' + CASES.length + ' 格合成表 + ' +
    REVCASES.length + ' 格反向对照 + ' + WDCASES.length + ' 格后台对照 + ' +
    shape.length + ' 格表形 FATAL + 审计自带 ' + SELFTEST_LINES + ' 格自证）');
}

// ---------------------------------------------------------------------------
// 33. 临时测试浏览器的 profile 跑完就清（真源 tools/clean-e2e-profiles.js）
//     实测 %TEMP% 里攒了 106 枚 Edge 用户目录 / 10.2 GB，而 runner 只打印一句
//     「可手动删除」—— 那句话从来没有东西替人执行（AGENTS §7.8）。
//     四格各自承重，摘掉任意一格都要红：
//       a 工具自带的逐闸自证还在跑，而且对照格数没被人删
//       b runner 的收尾**真的调用**了清理，且那一发带 --apply（干跑等于没清理）
//       c npm 入口存在并指向这份真源（留在链外的工具会无声腐烂，口径同第 22 项）
//       d AGENTS.md 把「每次跑完都要清理」写成规矩并指到真源
//         —— 行为改了而文档没改，是这一族唯一的失败形状
// ---------------------------------------------------------------------------
function fnBodyAt(src, name) {
  var i = src.indexOf('function ' + name + '(');
  if (i === -1) return null;
  var j = src.indexOf('\n}', i);          // 顶层函数的收尾花括号是唯一顶格的那个
  return j === -1 ? null : src.slice(i, j);
}

function checkProfileSweep() {
  var bad = [];
  var cells = null;
  // 批次 273（队列 #68）把「开局端口自收」并进这一项而不新开项号（口径同批次 148/151/157/168/184）：
  //   项数是 tools/README.md 与台账里手抄的数，多一项要动一串文档。两把尺共用的还是同一条纪律 ——
  //   **认人靠命令行，不靠端口**（AGENTS §7.8 表：现场那台 CDP 9334 带学习通登录态，杀不起）。
  // 批次 334（队列 #68 剩下的那半件）把「命名 profile 只读点名」并进这一项，同一轮又并「机器级读数的预算」
  // （netstat 表 3,580,676 字节 vs 取子进程默认 1 MiB），都仍不新开项号（同一口径）。
  // 21 → 35 → 37 这些数是**从工具自己打印那一行读回来的**（`node tools/clear-e2e-ports.js --selftest` 交
  // 「自检：N / N 格通过」），不是手抄（手抄格数正是批次 142 那一族）。
  var PORT_CELLS_MIN = 37;   // 实测 37 格，钉到实际值：删任何一格对照都当场红
  var portCells = null;
  // 名单真源（tools/list-edge-user-data-dirs.ps1）的对照格（批次 325 / 队列 #126 起有尺；批次 458 起钉到实跑）。
  // 为什么这一族以前一条尺都没有：**没有任何东西跑过那份自证** —— 16 格对照只活在人想起来手跑的那一次，
  // 与 §7.9 那句「可手动删除」是同一族（写在日志里、从来没人执行的承诺）。
  var PS1_CELLS_MIN = 16;
  var ps1Cells = null;

  // ---- a. 逐闸自证 ----
  // 实测 17 格（闸 1 的两半各一格；批次 517 / 队列 #328 起剪贴板残片那一族另占五格；批次 523 / 队列 #333
  // 裁定「只加出声」起，受保护落点那一族另占四格），**钉到实跑**：
  // 删对照格要响，加格不回来钉也要响（批次 458 把这一族收成一形）
  var CELLS_MIN = 17;
  var script = path.join(__dirname, 'clean-e2e-profiles.js');
  if (!exists('tools/clean-e2e-profiles.js')) {
    fail('临时 profile 清理的真源不存在：tools/clean-e2e-profiles.js');
    return;
  }
  var stOut = '';
  var stStatus = null;
  var stErr = null;
  for (var attempt = 0; attempt < 2; attempt++) {
    var r = spawnSync(process.execPath, [script, '--selftest'], { encoding: 'utf8', timeout: 60000 });
    stErr = r.error || null;
    stOut = String(r.stdout || '') + String(r.stderr || '');
    stStatus = r.status;
    if (!r.error || r.error.code === 'ETIMEDOUT') break;   // 只有"起不来"值得重试
  }
  if (stErr) {
    bad.push('清理工具的逐闸自证没跑成' + (stErr.code === 'ETIMEDOUT' ? '（60 秒没返回）' : '（已重试一次）') +
      '：' + String(stErr));
  } else {
    var m = stOut.match(/自检：(\d+)\s*\/\s*(\d+)\s*格通过/);
    if (stStatus !== 0 || !m) {
      bad.push('逐闸自证退出码 ' + stStatus + '，或那句「自检：N / M 格通过」根本没打印（末行=' +
        JSON.stringify(stOut.trim().split(/\r?\n/).pop()) + '）—— 读不出当失败，不当通过');
    } else if (Number(m[1]) !== Number(m[2])) {
      bad.push('逐闸自证自己报了 ' + m[1] + ' / ' + m[2] + ' 两数不等，却退出 ' + stStatus +
        ' —— 有格没过还被当成通过');
    } else if (Number(m[2]) > CELLS_MIN) {
      bad.push('清理工具逐闸对照' + '的地板比实跑松了 ' + (Number(m[2]) - CELLS_MIN) + ' 格（下限 ' + CELLS_MIN + '，实跑 ' + m[2] +
        '）—— 工具加了格子没人回来钉地板，那几格余量就是「删掉的那格不会自己喊」的藏身处（批次 458 把第 34 项那一族的「钉到实跑」推广到外工具 selftest，口径同 5389／5923）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    } else if (Number(m[2]) < CELLS_MIN) {
      bad.push('对照格数从下限 ' + CELLS_MIN + ' 掉到 ' + m[2] + ' —— 删掉的那格不会自己喊，' +
        '四道闸里少一格对照，闸坏了也照样绿');
    } else {
      cells = Number(m[2]);
    }

    // ---- a2. 剪贴板残片那一族（批次 517 / 队列 #328）—— 同一项不新开项号，口径同批次 273/334 ----
    //   上面的格数地板只钉"对照格没被人删"；这一格钉"文件形状真的走了一遍删除腿"。
    //   为什么以前盯不到：classify() 那句「不是目录就跳」让 `%TEMP%\omitone-e2e-clip-<pid>-<ts>.txt`
    //   **结构性进不了候选** —— 于是这一族既没人清、也没有一格尺，正是 AGENTS §7.9 那句「可手动删除」的翻版。
    //   判据写成**关系**（该删的删了 / 该留的还在 / 三格各有数），⛔ 抄夹具枚数：加一枚残片不该回头改这里。
    var clip = stOut.match(/CLIP-SELFTEST\s+del=(\d+)\s+alive=(\d+)\s+unknown=(\d+)\s+shape=(\d+)\s+removed=(\d+)\s+keptalive=(\d+)\s+realalive=(\d+)/);
    if (!clip) {
      bad.push('清理工具的自证没打印那行 `CLIP-SELFTEST del=… keptalive=… realalive=…`（末行=' +
        JSON.stringify(stOut.trim().split(/\r?\n/).pop()) + '）—— 剪贴板残片那一族又回到"只有 helper 自己那一发 unlink"，' +
        '进程被强杀就永久留在临时目录，而一条测试都不红');
    } else {
      var cv = [+clip[1], +clip[2], +clip[3], +clip[4], +clip[5], +clip[6], +clip[7]];
      if (cv[0] < 1) {
        bad.push('自证里剪贴板残片可删名单是 ' + cv[0] + ' 枚 —— 手工入口还是不认文件形状，那一族压根进不了候选');
      } else if (cv[4] !== cv[0]) {
        bad.push('残片列进可删 ' + cv[0] + ' 枚、盘上真少了 ' + cv[4] + ' 枚 —— 删除腿与名单反着说，' +
          '"跑完自动清"那句就只是名单好看（自证走的是 main 同一枚 removeOne）');
      } else if (cv[5] !== 1) {
        bad.push('自证里"写它的进程还活着"那一枚没在删除腿之后留在盘上（keptalive=' + cv[5] + '）—— ' +
          '这一族的闸 1 替身失效，下一发清理就能把**正在跑的那轮 e2e** 的读数文件抽掉');
      } else if (cv[1] < 1 || cv[6] < 1) {
        bad.push('活进程那一格注入探针读到 ' + cv[1] + ' 枚、真探针读到 ' + cv[6] + ' 枚（都要 ≥1）—— ' +
          '其中一半没跑到：注入那半管路由，真探针那半管"process.kill 在这台机器上认不认得自己"');
      } else if (cv[2] < 1) {
        bad.push('探针问不到（EPERM 那一形）那一格是 ' + cv[2] + ' 枚 —— 「不知道死活」塌进「可以删」，' +
          '就是 §2 第 12 条那一格在本族的现场形状');
      } else if (cv[3] < 2) {
        bad.push('形状不认只报那一格读到 ' + cv[3] + ' 枚（要 ≥2：假 pid 一枚 + 根本不是剪贴板件一枚）—— ' +
          '少了任何一枚，"放宽到任何普通文件"都没人拦（第二枚正是那一步的负控）');
      }
    }

    // ---- a4. 受保护落点那一族（批次 523 / 队列 #333，裁定「只加出声」）----
    //   现场：`.debug-profile` 1.07 GB、`real-edge-profile` 1.18 GB，而 §7.9 那一族工具以前**从不提它们** ——
    //   「盘子被吃光」只在人想起来手查时才知道。裁定写死了边界：只加读数，⛔ 不删、⛔ 不进可删／可杀名单，
    //   所以这一族的尺既要有"量得到"的正形，更要有"删没删"的负控（stillThere 那一枚就是负控）。
    var prot = stOut.match(/PROT-SELFTEST\s+state=(\S+)\s+bytes=(-?\d+)\s+files=(\d+)\s+newestiso=(\d)\s+absentbytes=(-?\d+)\s+lockwhy=(\d)\s+stillThere=(\d)\s+linecells=(\d)/);
    if (!prot) {
      bad.push('清理工具的自证没打印那行 `PROT-SELFTEST state=… absentbytes=… linecells=…`（末行=' +
        JSON.stringify(stOut.trim().split(/\r?\n/).pop()) + '）—— 受保护落点那一族又回到"只有手查才知道"，' +
        '两 GB 的台没人点名（§7.8）');
    } else {
      var pv = [+prot[2], +prot[3], +prot[4], +prot[5], +prot[6], +prot[7], +prot[8]];
      if (prot[1] !== 'ok') {
        bad.push('量得到那一形落成了 ' + prot[1] + '（要 ok）—— 自证夹具就在临时目录里，它都读不出说明 walk 本身坏了');
      } else if (!(pv[0] > 0 && pv[1] > 0)) {
        bad.push('ok 那一格报 bytes=' + pv[0] + ' files=' + pv[1] + ' —— 夹具写了两枚文件，读数没走到子层（只量顶层等于没量）');
      }
      if (pv[2] !== 1) bad.push('最新时刻没印成带偏移的本地 ISO（newestiso=' + pv[2] + '）—— 拿 toISOString() 冒充本地时刻正是队列 #334 咬住的那一形');
      if (pv[3] !== -1) bad.push('absent 那一格 bytes 印成 ' + pv[3] + '（要 -1）—— 「盘上没有」被读成「量到 0 字节」，就是拿缺席冒充干净（§2 第 12 条）');
      if (pv[4] !== 1) bad.push('顶层读不动那一格没带出 EPERM 成因（lockwhy=' + pv[4] + '）—— 读不出要说得出为什么读不出');
      if (pv[5] !== 1) bad.push('受保护那一枚在自证跑完之后就没了（stillThere=' + pv[5] + '）—— 裁定写的是「只加出声」，读数腿接上删除腿就是在删用户的登录台／调试台');
      if (pv[6] !== 3) bad.push('protReadout 只印出 ' + pv[6] + ' 格（要 3：ok／absent／unreadable）—— 有一格被并进了别的格子，现场就看不出是哪格没量到');
    }

    // ---- a3. æ¿**çå¥å£**åéä¸éï¼æ¹æ¬¡ 517 / éå #328ï¼----
    //   a2 证的是 classify 与自证夹具；这里证的是 `npm run clean:profiles` 那一发真把手：
    //   把 TMP 指到一枚只装着我们夹具的隔离目录，先干跑（一枚都不许动）再 --apply（该删的盘上真没了、
    //   活的那枚还在）。⛔ 拿 selftest 的绿当"入口能用"—— 上一轮这一族的两层恰好都住在入口那一边。
    var cTmp = null;
    try {
      cTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omitone-e2e-check-'));
    } catch (eMk) {
      warn('a3 造不出隔离的临时目录（' + (eMk.code || eMk.message) + '）—— 真入口这一发没能量到，别读成通过');
    }
    if (cTmp) {
      try {
        var cDead = 'omitone-e2e-clip-999999-1700000000000.txt';   // 奇数 = Windows 上不可能是活 pid
        var cLive = 'omitone-e2e-clip-' + process.pid + '-1700000000001.txt';
        var cStray = 'omitone-e2e-stray.txt';
        [cDead, cLive, cStray].forEach(function (n) {
          fs.writeFileSync(path.join(cTmp, n), '517 的入口夹具，跑完自己收');
        });
        var cEnv = {};
        Object.keys(process.env).forEach(function (k) { cEnv[k] = process.env[k]; });
        cEnv.TMP = cTmp; cEnv.TMPDIR = cTmp; cEnv.TEMP = cTmp;
        var dry = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 90000, env: cEnv });
        // 干跑跑完**立刻**复量：等 --apply 之后再问「删没删」已经问不出来了（两发共用同一枚夹具目录）
        var deadAfterDry = fs.existsSync(path.join(cTmp, cDead));
        var ap = spawnSync(process.execPath, [script, '--apply', '--quiet'], { encoding: 'utf8', timeout: 90000, env: cEnv });
        var apLine = String(ap.stdout || '').trim().split(/\r?\n/).pop();
        var dryOut = String(dry.stdout || '');
        if (/FATAL/.test(dryOut) || /FATAL/.test(apLine)) {
          // 问不到"哪台在跑"= 这一族的结构后果：读不到就当没量到，⛔ 顺手读成"通过"也⛔ 读成"干净"
          warn('a3 这一发被闸 1 的"读不到进程列表"挡住了（末行=' + JSON.stringify(apLine).slice(0, 120) +
            '）—— 真入口没能量到，别读成通过');
        } else {
          if (ap.status !== 0) {
            bad.push('真入口 --apply 退出码 ' + ap.status + '（末行=' + JSON.stringify(apLine) + '）—— ' +
              '清理失败还是被当成"跑过了"，这一族从此只在自证里绿');
          }
          if (!/剪贴板残片/.test(apLine)) {
            bad.push('--apply --quiet 的结论行里没有「剪贴板残片」那一串（末行=' + JSON.stringify(apLine) + '）—— ' +
              'quiet 的口径是"只印一行结论"，那一行必须带齐每一格；e2e 收尾与台账引用的就是这一行');
          }
          if (fs.existsSync(path.join(cTmp, cLive))) {
            if (fs.existsSync(path.join(cTmp, cDead))) {
              bad.push('真入口跑完，死进程那枚残片还在盘上（末行=' + JSON.stringify(apLine) + '）—— ' +
                '自证的名单绿、入口那一腿却没接上，正是 §7.9 那句「可手动删除」的形状');
            }
            if (!fs.existsSync(path.join(cTmp, cStray))) {
              bad.push('真入口把「形状不认」那一枚也删了 —— 射程从剪贴板残片扩到了"任何带我们前缀的文件"');
            }
          } else {
            bad.push('真入口把**活进程**那一枚残片删掉了（自证的 pid 就是这一发自己）—— ' +
              '下一轮并发的 e2e 会被这一手抽掉读数文件');
          }
          if (!/受保护落点/.test(dryOut)) {
            bad.push('真入口干跑那一发没印「受保护落点」那一行 —— 现场只看见「可删 0 枚」，看不见那两 GB 的受保护台（#333 裁定要的就是这一行）');
          }
          if (!/受保护落点/.test(apLine)) {
            bad.push('--apply --quiet 的结论行里没有「受保护落点」—— quiet 的口径是只印一行，那一行必须带齐每一格');
          }
          if (!deadAfterDry) {
            bad.push('不带 --apply 那一发把死进程那枚残片删了 —— 干跑与真删读成同一件事，现场就没法"先看名单"');
          } else if (!/干跑（没删任何东西）/.test(dryOut)) {
            bad.push('干跑那一发没打印「干跑（没删任何东西）」那一行（输出末行=' +
              JSON.stringify(dryOut.trim().split(/\r?\n/).pop()) + '）—— 名单可以空，"这是干跑"那句话不许没有');
          }
        }
      } catch (eA3) {
        bad.push('a3 这一发没跑成（' + (eA3.code || eA3.message) + '）—— 读不出当失败，不当通过');
      } finally {
        try { fs.rmSync(cTmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }); }
        catch (eCl) { console.log('  ⚠️ a3 的夹具目录没收掉：' + cTmp + '（' + eCl.code + '）'); }
      }
    }
  }

  // ---- a4. 台架落点必须落在**有人认领**的那一族里（批次 518 / 队列 #329）----
  //   a3 量的是"入口认不认这一族"，这一格量的是另一头：生产方每造一枚建在临时目录里的台架，
  //   它的前缀都得被真源名单认下来 —— 不然"跑完自动清"这一层永远看不见它，`finally` 被掐那一发就变盘上的债。
  //   ⛔ presence 尺：只比"字符串在不在"抓不住"新造了一族没登记"；这里逐枚拿生产方的前缀去问名单。
  //   ⚠️ 射程只到 tools/*.js：根目录与 tests/ 目前没有临时目录落点（现跑 grep -rn "tmpdir()" tools/*.js 那一枚数），
  //      哪天别处开始造台架，这一格的扫描面要跟着扩，⛔ 把"扫不到"读成"干净"。
  var ownList = null;
  try { ownList = require('./clean-e2e-profiles.js').PREFIXES; } catch (eOwn) { ownList = null; }
  if (!Array.isArray(ownList) || !ownList.length) {
    bad.push('认领名单（clean-e2e-profiles.js 的 PREFIXES）读不出 —— a4 一格都没比成，别读成通过');
  } else {
    var reScratch = /tmpdir\s*\(\s*\)\s*,\s*'([^']*)'/g;
    var scratchSeen = 0, scratchUnowned = [], scratchUnread = [];
    var toolJs = [];
    try { toolJs = fs.readdirSync(__dirname).filter(function (f) { return /\.js$/.test(f); }); }
    catch (eDir) { scratchUnread.push('tools/ 目录本身（' + (eDir.code || eDir.message) + '）'); }
    for (var tf = 0; tf < toolJs.length; tf++) {
      var srcTxt;
      try { srcTxt = fs.readFileSync(path.join(__dirname, toolJs[tf]), 'utf8'); }
      catch (eRd) { scratchUnread.push(toolJs[tf] + '（' + (eRd.code || eRd.message) + '）'); continue; }
      var mSc, codeTxt = stripComments(srcTxt);
      reScratch.lastIndex = 0;
      while ((mSc = reScratch.exec(codeTxt))) {
        if (!mSc[1]) continue;
        scratchSeen++;
        var ownedHere = false;
        for (var op = 0; op < ownList.length; op++) if (mSc[1].indexOf(ownList[op]) === 0) { ownedHere = true; break; }
        if (!ownedHere) scratchUnowned.push(toolJs[tf] + ' → ' + JSON.stringify(mSc[1]));
      }
    }
    if (scratchSeen === 0) {
      bad.push('a4 一枚临时目录落点都没扫到（扫了 ' + toolJs.length + ' 份 tools/*.js）—— 要么探针空了，要么落点换了写法；' +
        '这一格空转=没有尺，⛔ 读成"都认领了"');
    }
    if (scratchUnowned.length) {
      bad.push(scratchUnowned.length + ' 枚台架落点没人认领（共扫到 ' + scratchSeen + ' 枚）：' +
        scratchUnowned.slice(0, 4).join('、') + ' —— 清理器的三枚前缀都不认它，' +
        '`finally` 被掐那一发就永久留在盘上（队列 #329 那一族 4 枚就是这么攒的）');
    }
    if (scratchUnread.length) {
      warn('a4 有 ' + scratchUnread.length + ' 份没读进来（' + scratchUnread.slice(0, 2).join('、') +
        '）—— 扫描面缺这一角，本轮的"都认领了"只覆盖读到的那些');
    }
  }

  // ---- b. runner 真的收尾调它 ----
  // ⚠️ 先剥注释再比：runner 里大段说明写着「跑完自动清理」「sweepE2eProfiles」，
  //    拿原文数会把散文当调用（AGENTS §5 批次 98 同一族）。
  var e2eCode = stripComments(read('tools/browser-e2e.js'));
  var sweep = fnBodyAt(e2eCode, 'sweepE2eProfiles');
  if (!sweep) {
    bad.push('runner 里找不到 sweepE2eProfiles 的函数体 —— 清理这一发没接进 npm run e2e');
  } else {
    if (sweep.indexOf('--apply') === -1) {
      bad.push('runner 那一发没带 --apply：干跑一枚都不删，表现与没接清理完全一样（这一格就是那句"看起来在跑、就是不删"）');
    }
    if (!/setTimeout\s*\(/.test(sweep)) {
      bad.push('runner 那一发没有超时：清理挂住会把整轮 e2e 的收尾一起挂住（AGENTS §2 第 2 条）');
    }
  }
  if (!/await\s+sweepE2eProfiles\s*\(\s*\)/.test(e2eCode)) {
    bad.push('runner 里没有任何一处**调用** sweepE2eProfiles() —— 函数留着不叫，等于还是「可手动删除」');
  }

  // ---- c. npm 入口 ----
  var pkg;
  try { pkg = JSON.parse(read('package.json')); }
  catch (e) { pkg = null; bad.push('package.json 读不出 JSON：' + e.message); }
  var sc = (pkg && pkg.scripts) || {};
  ['clean:profiles', 'clean:profiles:selftest'].forEach(function (key) {
    var v = String(sc[key] || '');
    if (!v) { bad.push('package.json 少了脚本 ' + key + ' —— 现场想手工清理没有入口'); return; }
    if (v.indexOf('clean-e2e-profiles.js') === -1) {
      bad.push(key + ' 没指向真源 tools/clean-e2e-profiles.js（写的是 ' + v + '）');
    }
  });
  if (sc['clean:profiles'] && sc['clean:profiles'].indexOf('--apply') === -1) {
    bad.push('npm run clean:profiles 是干跑 —— 用户要的是"把盘子腾出来"，干跑要另开一个 key');
  }
  if (sc['clean:profiles:selftest'] && sc['clean:profiles:selftest'].indexOf('--selftest') === -1) {
    bad.push('npm run clean:profiles:selftest 没带 --selftest —— 那一格会去真删盘上的 profile');
  }

  // ---- d. AGENTS.md 的规矩 ----
  var agents = read('AGENTS.md');
  if (agents.indexOf('tools/clean-e2e-profiles.js') === -1) {
    bad.push('AGENTS.md §7.8 没把这份真源写进去 —— 下一轮接手的人只会照着"可手动删除"那句话办');
  }
  if (agents.indexOf('npm run clean:profiles') === -1) {
    bad.push('AGENTS.md 没写手工入口 npm run clean:profiles（规矩要能一条命令执行，不然还是没人跑）');
  }
  if (!/跑完.{0,12}清|每次跑完/.test(agents)) {
    bad.push('AGENTS.md 里没有"每次跑完都要清理"这一句 —— 这条规矩是用户点名要写进去的');
  }

  // ---- e. 开局端口自收（批次 273 / 队列 #68）—— 同一族不新开项号，口径同批次 148/151/157/168/184 ----
  //   要拦的是这族的原始症状：上一轮被打断后留下孤儿 runner，占着 8899 / 9222，
  //   于是每一轮开局都死在「端口仍被占用」那句上、把活儿交回人 —— 而那两台明确是我们自己的。
  //   判据全部围绕**一条纪律**：认人靠命令行，不靠端口（现场那台 CDP 9334 带学习通登录态，杀不起）。
  var portTool = path.join(__dirname, 'clear-e2e-ports.js');
  if (!exists('tools/clear-e2e-ports.js')) {
    bad.push('端口自收的真源不存在：tools/clear-e2e-ports.js —— runner 里那一发 require 会直接失败');
  } else {
    var pstOut = '';
    var pstStatus = null;
    var pr = spawnSync(process.execPath, [portTool, '--selftest'], { encoding: 'utf8', timeout: 60000 });
    pstOut = String(pr.stdout || '') + String(pr.stderr || '');
    pstStatus = pr.status;
    if (pr.error) {
      bad.push('端口自收的逐格自证没跑成（' + String(pr.error.code || pr.error.message) + '）—— 读不出当失败，不当通过');
    } else {
      var pm = pstOut.match(/自检：(\d+)\s*\/\s*(\d+)\s*格通过/);
      if (pstStatus !== 0 || !pm) {
        bad.push('端口自收自证退出码 ' + pstStatus + '，或那句「自检：N / M 格通过」根本没打印（末行=' +
          JSON.stringify(pstOut.trim().split(/\r?\n/).pop()) + '）');
      } else if (Number(pm[1]) !== Number(pm[2])) {
        bad.push('端口自收自证自己报了 ' + pm[1] + ' / ' + pm[2] + ' 两数不等却退出 0 —— 有格没过还被当成通过');
      } else if (Number(pm[2]) > PORT_CELLS_MIN) {
        bad.push('端口自收的对照' + '的地板比实跑松了 ' + (Number(pm[2]) - PORT_CELLS_MIN) + ' 格（下限 ' + PORT_CELLS_MIN + '，实跑 ' + pm[2] +
          '）—— 工具加了格子没人回来钉地板，那几格余量就是「删掉的那格不会自己喊」的藏身处（批次 458 把第 34 项那一族的「钉到实跑」推广到外工具 selftest，口径同 5389／5923）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
      } else if (Number(pm[2]) < PORT_CELLS_MIN) {
        bad.push('端口自收的对照格数从下限 ' + PORT_CELLS_MIN + ' 掉到 ' + pm[2] +
          ' —— 删掉的那格不会自己喊（"现场那台不许杀"那一格正是这一族最贵的一格）');
      } else {
        portCells = Number(pm[2]);
      }
    }
    // ⚠️ 自证必须**纯内存**：`npm run check` 是每一次提交都要跑的，
    //    它要是真去杀进程，跑测试就等于把人正在用的浏览器收掉。这一格是那条红线的机器闸。
    var portCode = stripComments(read('tools/clear-e2e-ports.js'));
    var stBody = fnBodyAt(portCode, 'selfTest');
    if (!stBody) {
      bad.push('tools/clear-e2e-ports.js 里找不到 selfTest 的函数体 —— 那一族对照格是否纯内存无从可查');
    } else if (/\b(killTree|spawnSync|execSync|execFile|spawn|process\.kill)\s*\(/.test(stBody)) {
      // needle 只认**调用形状**：断言名里那句「不能把自己 taskkill 掉」是文档不是代码 ——
      //   按裸词匹配会让这一格在干净树上恒红（AGENTS §5「注释也照样进证据」同族）。
      bad.push('端口自收的 selfTest 里真调了杀进程的那一手（killTree( / spawnSync( / process.kill( 之类）—— ' +
        '`npm run check` 每轮都跑它，那等于每次自检都可能杀掉一台浏览器');
    }
    // 认人靠命令行：两份真源缺任何一个，"归属"就退化成"按端口乱杀"
    if (!exists('tools/list-port-candidates.ps1')) {
      bad.push('tools/list-port-candidates.ps1 不存在 —— 命令行读不回来，端口自收就只能按端口猜人');
    } else {
      var ps1 = read('tools/list-port-candidates.ps1');
      if (!/exit\s+2/.test(ps1)) {
        bad.push('tools/list-port-candidates.ps1 读不到进程列表时没有单独退出码 —— ' +
          '"不知道哪台在跑"会被读成"没有在跑"，那是 §7.8 第一道闸的反面');
      }
      if (!/CommandLine/.test(ps1)) {
        bad.push('tools/list-port-candidates.ps1 没把 CommandLine 交回来 —— 归属无从判起，只能退回按进程名乱杀');
      }
    }

    // ---- e2. 名单真源那份取径的自证要**真跑**（批次 325 / 队列 #126）----
    //   现场量到的那一形：Chromium 对**含空格的参数**写的是整枚开关一起包进引号
    //     "--user-data-dir=C:\Edge Runtime\User Data"
    //   而两份取径原先都只认「值带引号」→ 路径截在第一个空格上（读出 `…\Edge\User`）。
    //   后果不是"名单少一行"：§7.8 闸 1 靠这份名单认「这台在跑」，截断后带空格目录的 profile 认不回身份，
    //   「这台在跑」被读成「一枚没人用的路径在跑」→ 可能把带学习通登录态的那台当没在跑而删（只能人肉重登）。
    //   为什么这一格必须真 spawn 而不是只 grep 源码：红 0 条的第一嫌疑人是根本没跑到 ——
    //   一份语法坏掉的 ps1 在纯静态 needle 眼里长得和好的那份一模一样，而那 16 格本来就没人执行过。
    var rosterPs1 = path.join(__dirname, 'list-edge-user-data-dirs.ps1');
    if (!exists('tools/list-edge-user-data-dirs.ps1')) {
      bad.push('命令行→身份的名单真源不存在：tools/list-edge-user-data-dirs.ps1 —— §7.8 闸 1 与 §7.9b 一起失去唯一尺');
    } else {
      var rsOut = '';
      var rsStatus = null;
      var rsErr = null;
      for (var rs = 0; rs < 2; rs++) {
        var rr = spawnSync('powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', rosterPs1, '-SelfTest'],
          { encoding: 'utf8', timeout: 60000 });
        rsErr = rr.error || null;
        rsOut = String(rr.stdout || '') + String(rr.stderr || '');
        rsStatus = rr.status;
        if (!rr.error || rr.error.code === 'ETIMEDOUT') break;   // 只有"起不来"值得重试
      }
      if (rsErr && rsErr.code === 'ENOENT') {
        // 本机没有 powershell：这一格**没跑**，不等于"跑过且没问题"（红与告警不许压成两态，口径同源码身份那格）
        warn('名单取径自证在本机没能跑（找不到 powershell.exe）—— ' + PS1_CELLS_MIN + ' 格对照这一轮一次都没执行，别读成通过');
      } else if (rsErr) {
        bad.push('名单取径自证没跑成（' + String(rsErr.code || rsErr.message) + '）—— 读不出当失败，不当通过');
      } else {
        // 只认那枚 ASCII 机器可读行：936 代码页下中文那句「自检：N / M 格通过」node 按 utf8 读不回来，
        // 于是"尺坏了"与"屏上全是乱码"两种读法同形 —— 这一行故意一个汉字都不含。
        var psm = rsOut.match(/PS1-SELFTEST\s+pass=(\d+)\s+total=(\d+)/);
        // 下面每一支各占一格，**格数不在注释里手抄**（K1 反向验证量到的：原先「退出码非 0」排在最前，把「有红格」那一格**结构性吃掉**了 ——
        // ps1 自证红了就是退 1，于是坏名单与问不到名单读出的是同一句话，而处置不同：
        // 前者要改取径，后者是这台机器问不出（§2 #12「读不出」单独占一格））。
        if (!psm) {
          bad.push('名单取径自证那句机器可读行 `PS1-SELFTEST pass=N total=M` 没打印（退出码 ' + rsStatus + '，末行=' +
            JSON.stringify(rsOut.trim().split(/\r?\n/).pop()) + '）—— 问不到就是问不到，读不出当失败，不当通过');
        } else if (Number(psm[1]) !== Number(psm[2])) {
          bad.push('名单取径自证红 ' + (Number(psm[2]) - Number(psm[1])) + ' / ' + psm[2] + ' 格（退出码 ' + rsStatus +
            '）：\n      ' + rsOut.trim().replace(/\r?\n/g, '\n      '));
        } else if (rsStatus !== 0) {
          bad.push('名单取径自证全绿却退出码 ' + rsStatus + ' —— 读数与退出码反着说，这一格不许读成通过（末行=' +
            JSON.stringify(rsOut.trim().split(/\r?\n/).pop()) + '）');
        } else if (Number(psm[2]) > PS1_CELLS_MIN) {
          bad.push('名单取径的对照' + '的地板比实跑松了 ' + (Number(psm[2]) - PS1_CELLS_MIN) + ' 格（下限 ' + PS1_CELLS_MIN + '，实跑 ' + psm[2] +
            '）—— 工具加了格子没人回来钉地板，那几格余量就是「删掉的那格不会自己喊」的藏身处（批次 458 把第 34 项那一族的「钉到实跑」推广到外工具 selftest，口径同 5389／5923）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
        } else if (Number(psm[2]) < PS1_CELLS_MIN) {
          bad.push('名单取径的对照格数从下限 ' + PS1_CELLS_MIN + ' 掉到 ' + psm[2] +
            ' —— 删掉的那格不会自己喊（现场逐字那一形正躺在里面）');
        } else {
          ps1Cells = Number(psm[2]);
        }
      }

      // ---- e3. 同一批形状喂给 node 那一份取径，行为必须对上（批次 325 / 队列 #126）----
      //   为什么两份都要钉：名单只有 ps1 那一份是权威，可**端口自收在 node 里另写了一份**
      //   （§7.9b 那句"只切一次"管不到它 —— 它拿的是 list-port-candidates.ps1 交回的原始 CommandLine，
      //    而那份 ps1 不认路径）。两把尺对同一件事两种写法 = 修一边忘一边，
      //   而症状（名单少一行 / 端口收不掉）与改之前逐字相同，一条测试都不会红。
      //   判据写成**行为**（这串喂进去要出什么），不写成正则或花括号形状 —— 实现换了，尺不用跟着换。
      var CUT_CASES = [
        ['现场逐字：整枚开关带引号且路径含空格（旧那一支截在第一个空格）',
          '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --type=crashpad-handler "--user-data-dir=C:\\Edge Runtime\\User Data" /prefetch:4 --annotation=plat=Win64',
          'C:\\Edge Runtime\\User Data'],
        ['整枚引号形 + 路径本身带空格 + 后面紧跟另一枚带引号旗标（闭合处必须停）',
          'msedge.exe "--user-data-dir=D:\\Temp With Space\\omitone-e2e-A1\\profile" "--database=D:\\Temp With Space\\Crashpad" /prefetch:4',
          'D:\\Temp With Space\\omitone-e2e-A1\\profile'],
        ['只值带引号且路径含空格（旧那一支唯一认得的形，不能因为支持了新形就丢掉它）',
          'msedge.exe --user-data-dir="C:\\Edge Runtime\\User Data" --x=1',
          'C:\\Edge Runtime\\User Data'],
        ['裸路径不含空格（我们自己那台现场启动器的写法）',
          'msedge.exe --user-data-dir=D:\\Omite\\.workbuddy\\real-edge-profile --no-first-run',
          'D:\\Omite\\.workbuddy\\real-edge-profile'],
        ['引号没闭合 → 交空串，绝不猜一段出来（AGENTS §2 #18：认不出就交空串）',
          'msedge.exe "--user-data-dir=D:\\a b\\c --x=1',
          '']
      ];
      var cut = null;
      try { cut = require(portTool).userDataDirFromCmd; }
      catch (e) { bad.push('读不出 tools/clear-e2e-ports.js 的取径函数（require 抛了：' + e.message + '）—— 这一族没有可对账的出口'); }
      if (cut && typeof cut !== 'function') {
        bad.push('tools/clear-e2e-ports.js 导出的 userDataDirFromCmd 不是函数 —— 取径对账无从问起');
      }
      if (typeof cut === 'function') {
        CUT_CASES.forEach(function (cs) {
          var got = '';
          try { got = String(cut(cs[1])); } catch (e2) { got = '（抛出：' + e2.message + '）'; }
          if (got !== cs[2]) {
            bad.push('node 那份取径在「' + cs[0] + '」上对不上：取回 ' + JSON.stringify(got) +
              '，应为 ' + JSON.stringify(cs[2]) + ' —— 名单真源（ps1）认得这一形而这份不认，' +
              '端口自收就会把带空格的 profile 落进 not-ours（拒杀）而名单侧把它读成另一台机器');
          }
        });
      }
    }

    // 默认端口必须与 runner 同源同数：runner 改默认而这里没改 = 自收去收一枚没人用的端口
    var cdpLine = read('tools/clear-e2e-ports.js').match(/DEFAULT_CDP_PORT\s*=\s*(\d+)/);
    var mockLine = read('tools/clear-e2e-ports.js').match(/DEFAULT_MOCK_PORT\s*=\s*(\d+)/);
    var rCdp = read('tools/browser-e2e.js').match(/OMITONE_CDP_PORT\s*\|\|\s*(\d+)/);
    var rMock = read('tools/browser-e2e.js').match(/OMITONE_E2E_PORT\s*\|\|\s*(\d+)/);
    if (!cdpLine || !mockLine) {
      bad.push('读不出端口自收的默认端口（DEFAULT_CDP_PORT / DEFAULT_MOCK_PORT）—— 两枚各占一格，不许压成一枚');
    } else if (!rCdp || !rMock) {
      bad.push('读不出 runner 的默认端口（OMITONE_CDP_PORT / OMITONE_E2E_PORT）—— 对账断了，别把"读不出"当一致');
    } else if (cdpLine[1] !== rCdp[1] || mockLine[1] !== rMock[1]) {
      bad.push('端口自收的默认端口（' + cdpLine[1] + ' / ' + mockLine[1] + '）与 runner 的（' + rCdp[1] + ' / ' + rMock[1] +
        '）对不上 —— runner 换了默认端口而自收还盯着旧的，等于开局什么都没收');
    }
  }

  // ---- f. runner 真的接了这一发，且**两枚端口都覆盖**、且排在等端口之前 ----
  var reclaim = fnBodyAt(e2eCode, 'clearPortsForRun');
  if (!reclaim) {
    bad.push('runner 里找不到 clearPortsForRun 的函数体 —— 端口自收没接进 npm run e2e');
  } else {
    if (reclaim.indexOf('clear-e2e-ports.js') === -1) {
      bad.push('clearPortsForRun 没指向真源 ./clear-e2e-ports.js —— 自己另写一份归属判据，两把尺必然各自漂移');
    }
    if (!/apply\s*:\s*true/.test(reclaim)) {
      bad.push('runner 那一发没带 apply:true —— 干跑一枚都不动，表现与没接自收完全一样');
    }
    if (!/try\s*\{/.test(reclaim) || !/catch/.test(reclaim)) {
      bad.push('clearPortsForRun 没有 try/catch —— 自收抛异常会把整轮 e2e 顶掉（那族症状是"e2e 起不来"而不是"端口坏了"）');
    }
  }
  var callAt = e2eCode.search(/clearPortsForRun\s*\(\s*\[/);
  var waitAt = e2eCode.search(/waitForPortFree\s*\(\s*12000/);
  if (callAt === -1) {
    bad.push('runner 里没有任何一处**调用** clearPortsForRun([...]) —— 函数留着不叫，等于还是那句"请先结束它"');
  } else {
    var argList = e2eCode.slice(callAt, e2eCode.indexOf(']', callAt) + 1);
    if (!/CDP_PORT/.test(argList) || !/\bPORT\b/.test(argList)) {
      bad.push('那一发只传了一枚端口（实读 ' + argList.replace(/\s+/g, ' ') + '）—— 队列 #68 要的就是**两枚都覆盖**，' +
        '只看 CDP 时 mock 端口被占抛的是裸 EADDRINUSE');
    }
    if (waitAt !== -1 && callAt > waitAt) {
      bad.push('端口自收排在 waitForPortFree **之后** —— 先等再收等于先把自己挡在门外，那一发永远轮不到');
    }
  }

  // ---- g. mock 端口起不来时必须出**名字**，不许裸抛 EADDRINUSE ----
  var mockBody = fnBodyAt(e2eCode, 'startMockServer');
  if (!mockBody) {
    bad.push('runner 里找不到 startMockServer 的函数体 —— 这一族无从核对');
  } else {
    if (!/server\.on\s*\(\s*['"]error['"]/.test(mockBody)) {
      bad.push('startMockServer 没挂 error 处理 —— 8899 被占时抛的是裸 EADDRINUSE，堆栈顶到进程外，' +
        '读起来像"runner 自己坏了"');
    }
    // ⚠️ 只认**那句 error 自己**把端口号拼进去了：整段函数体里 `server.listen(PORT, …)` 恒带 PORT，
    //    而消息尾那句「端口来自 OMITONE_E2E_PORT」也含 PORT 子串 —— 反向验证 K6 把 `+ PORT +` 摘掉，
    //    原口径照样绿，那是一条空守卫。要的是「运行时能把真端口号打出来」这一手。
    var errAt = mockBody.search(/server\.on\s*\(\s*['"]error['"]/);
    var errTail = errAt === -1 ? '' : mockBody.slice(errAt);
    var errCut = errTail.indexOf('server.listen');
    var errSeg = errCut === -1 ? errTail.slice(0, 600) : errTail.slice(0, errCut);
    if (!/'\s*\+\s*PORT\s*\+\s*'/.test(errSeg)) {
      bad.push('那句 error 里没有把端口号拼进句子（`+ PORT +`）—— 报"起不来"却不说是哪一枚端口，' +
        '交回人还是得自己猜（实读 error 段长 ' + errSeg.length + '）');
    }
  }
  if (!/try\s*\{[\s\S]{0,160}startMockServer\s*\(\s*\)/.test(e2eCode)) {
    bad.push('调用 startMockServer 的那一发没包在 try 里 —— 起了个错就整轮崩，而不是一句人能照着办的事');
  }

  // ---- h. 手工入口：三条各占一格，且干跑那条**不许**带 --apply ----
  ['e2e:unblock', 'e2e:unblock:dry', 'e2e:unblock:selftest'].forEach(function (key) {
    var v = String(sc[key] || '');
    if (!v) { bad.push('package.json 少了脚本 ' + key + ' —— 现场想手工腾端口没有入口'); return; }
    if (v.indexOf('clear-e2e-ports.js') === -1) {
      bad.push(key + ' 没指向真源 tools/clear-e2e-ports.js（写的是 ' + v + '）');
    }
  });
  if (sc['e2e:unblock'] && sc['e2e:unblock'].indexOf('--apply') === -1) {
    bad.push('npm run e2e:unblock 是干跑 —— 名字里没 dry 而行为是 dry，用户按名字跑完端口还是占着');
  }
  if (sc['e2e:unblock:dry'] && sc['e2e:unblock:dry'].indexOf('--apply') !== -1) {
    bad.push('npm run e2e:unblock:dry 带着 --apply —— "先看一眼名单"那一格变成真杀进程，这一族最不该错的一格');
  }
  if (sc['e2e:unblock:selftest'] && sc['e2e:unblock:selftest'].indexOf('--selftest') === -1) {
    bad.push('npm run e2e:unblock:selftest 没带 --selftest —— 那一格会去真收盘上的进程');
  }

  // ---- i. 文档登记：工具表那一行 + AGENTS 里那句纪律（只在别处出现过名字不算登记） ----
  var treadmePort = read('tools/README.md');
  if (!/^\|\s*`?clear-e2e-ports\.js`?\s*\|/m.test(treadmePort)) {
    bad.push('tools/README.md 那张工具表里没有 `clear-e2e-ports.js` 那一行（行首竖线 + 反引号名字）—— ' +
      '下一轮找不到真源就会在 runner 里重写第二份归属判据');
  }
  if (agents.indexOf('clear-e2e-ports.js') === -1) {
    bad.push('AGENTS.md 没写端口自收这一族 —— 现场再来一次"端口被占、交回人"，接手的人只会照老句子去 kill');
  }
  if (agents.indexOf('e2e:unblock') === -1) {
    bad.push('AGENTS.md 没写手工入口 npm run e2e:unblock —— 规矩要能一条命令执行，不然还是没人跑');
  }

  // ---- j. 命名 profile 的只读点名（批次 334 / 队列 #68 剩下的那半件）----
  // 判断栏裁的是「只加只读识别 + dry 名单」，所以这一支的尺**不数得准，只钉它伸不伸手**：
  // 现场那台（CDP 9334，带学习通登录态）杀不起 —— 误判一格的代价是人肉重登（§7.8 表最贵的那一格）。
  // 三条纪律各占一格，都不许塌进"看着没问题"：① 那四个函数体里不许有杀进程的形状；
  // ② 闸问在 spawn 之前（同第 42 项「问在联网之前」的写法：按源码顺序静态钉，不靠 monkeypatch ——
  //    selfTest 函数体里出现 spawnSync 会被 e 格那条纯内存判据当场逮住，注入式验法在这族走不通）；
  // ③ 现场那台的路径只有一个真源（tools/field-browser.js 的 PROFILE），抄第二份必然漂移。
  var namedSrc = stripComments(read('tools/clear-e2e-ports.js'));
  var KILL_SHAPE = /\b(killTree|waitPortsFree|sweepProfiles|process\.kill|execSync|execFile)\s*\(|['"]taskkill['"]/;
  var SPAWN_SHAPE = /\bspawn(Sync)?\s*\(/;
  // namedCensus 真读 netstat 与进程表，所以只禁"伸手的形状"；另外三个必须纯（连 spawn 都不许有）。
  [['namedCensus', false], ['planNamed', true], ['classifyNamed', true], ['readNamedDirs', true]]
    .forEach(function (pair) {
      var body = fnBodyAt(namedSrc, pair[0]);
      if (!body) {
        bad.push(pair[0] + ' 的函数体从 tools/clear-e2e-ports.js 里取不出来（锚点被整段改写或名字换了）—— ' +
          '这一格是"没能问"，不是"那一支已经收口"');
        return;
      }
      var hit = body.match(KILL_SHAPE);
      if (hit) {
        bad.push(pair[0] + ' 的函数体里出现了伸手的形状 ' + JSON.stringify(hit[0]) +
          ' —— 命名 profile 这一路判断栏裁的是「永不杀」，只读点名不能变成第二把刀');
      }
      if (pair[1]) {
        var sp = body.match(SPAWN_SHAPE);
        if (sp) {
          bad.push(pair[0] + ' 里出现了 ' + JSON.stringify(sp[0]) + ' —— 这一支该是纯函数（进程表由调用方喂进来），' +
            '自己 spawn 等于把只读点名接回真世界，e 格那条纯内存自证也就守不住了');
        }
      }
    });
  // 只读承诺要在**纯函数**里钉住，不许只是打印那一句好看
  var planNamedBody = fnBodyAt(namedSrc, 'planNamed');
  if (planNamedBody && !/killed:\s*0/.test(planNamedBody)) {
    bad.push('planNamed 不再把 killed 写成常数 0 —— 机器可读那行的 killed= 就成了自由变量，' +
      '"一枚进程都没动"这句话没有内容');
  }
  var namedLineAt = namedSrc.indexOf("'NAMED-PORTS");
  if (namedLineAt === -1) {
    bad.push('tools/clear-e2e-ports.js 里没有那行机器可读的 NAMED-PORTS —— 台账只能抄散文（§2 #12 的机器可读出口）');
  } else {
    // 那一发是真机读回来的**一条语句**（跨五行拼接），所以按语句切，不按行切 ——
    // 按行切的话 killed= 躺在续行上，这一格会在好代码上恒红（口径同 §5「needle 只落在断言名那一截」）。
    var namedTail = namedSrc.slice(namedLineAt, namedSrc.indexOf(');', namedLineAt) + 1);
    if (namedTail.indexOf('killed=') === -1) {
      bad.push('NAMED-PORTS 那一行不带 killed= —— 读数里读不出"动没动进程"，只读那一半就只剩人信');
    }
    if (namedTail.indexOf('groups=') === -1) {
      bad.push('NAMED-PORTS 那一行不带 groups= —— 现场那台有 12 枚进程却只有 1 组目录，' +
        '只交按进程数的那几格会被读成「12 台现场那台」（两种口径必须一起说话）');
    }
  }
  // ② 闸问在动手之前（顺序判据，两个位置各要能读回来，读不出单独说话）
  var censusBody = fnBodyAt(namedSrc, 'namedCensus');
  if (censusBody) {
    var guardAt = censusBody.search(/if\s*\(\s*!\s*ref\.fieldDir\s*\|\|\s*!\s*ref\.namedRoot\s*\)/);
    var spawnAt = censusBody.search(/cp\.spawnSync\s*\(/);
    if (guardAt === -1) {
      bad.push('namedCensus 里那道「现场那台读不出就不跑」的闸形状读不出来（被改写或删掉了）—— ' +
        '顺序没法判，这一格不等于"闸还在前面"');
    } else if (spawnAt === -1) {
      bad.push('namedCensus 里找不到 netstat 那一发 spawn —— 名单压根没问端口，那行 NAMED-PORTS 是凭空产的');
    } else if (guardAt > spawnAt) {
      bad.push('namedCensus 的闸挪到了 spawn **之后**（闸在第 ' + guardAt + ' 字符、spawn 在第 ' + spawnAt +
        ' 字符）—— 现场那台读不出时仍会去问端口，把"不知道路径"混进"数到的名单"');
    }
  }
  // ③ 路径真源只有一份
  if (!/require\(['"]\.\/field-browser\.js['"]\)/.test(namedSrc)) {
    bad.push('tools/clear-e2e-ports.js 没引 tools/field-browser.js —— 现场那台的路径八成被抄了第二份，' +
      '漂移的方向是把带登录态的那台读成"可以动"');
  }
  if (namedSrc.indexOf('fieldBrowser.profileDir') === -1) {
    bad.push('tools/clear-e2e-ports.js 没从 fieldBrowser.profileDir 读现场那台 —— 同上，路径真源必须只有一份');
  }
  ['main', 'namedCensus'].forEach(function (fn) {
    var body = fnBodyAt(namedSrc, fn);
    if (!body) { bad.push(fn + ' 的函数体取不出来 —— 这一格没能问路径有没有被抄进真源'); return; }
    if (body.indexOf('real-edge-profile') !== -1) {
      bad.push(fn + ' 里出现了 real-edge-profile 字面 —— 那是抄第二份路径（真源是 field-browser.js 的 PROFILE）。' +
        'selfTest 的夹具是假路径，合法留在那儿');
    }
  });
  var fbWiring = wiringFace(read('tools/field-browser.js'));   // 队列 #287：导出接线只问有效行
  if (!/module\.exports\s*=[^;]*profileDir:\s*PROFILE/.test(fbWiring)) {
    bad.push('tools/field-browser.js 不再导出 profileDir —— 清端口那一支只能回去抄路径，' +
      '「现场那台是哪一枚」就又是两份口径（§2 #23）');
  }
  if (!/module\.exports\s*=[^;]*fieldPort:\s*PORT/.test(fbWiring)) {
    bad.push('tools/field-browser.js 不再导出 fieldPort —— 9334 那一枚口没人交出来，点名行里的端口归属会漂');
  }
  // ④ 入口：npm run e2e:unblock:named 必须存在、指向真源、带 --named，且**不带 --apply**
  var namedScript = String(sc['e2e:unblock:named'] || '');
  if (!namedScript) {
    bad.push('package.json 少了脚本 e2e:unblock:named —— 判断栏裁的"只读识别 + dry 名单"没有可执行入口，' +
      '下一轮又会退回手敲 netstat');
  } else {
    if (namedScript.indexOf('clear-e2e-ports.js') === -1) {
      bad.push('e2e:unblock:named 没指向真源 tools/clear-e2e-ports.js（写的是 ' + namedScript + '）');
    }
    if (namedScript.indexOf('--named') === -1) {
      bad.push('e2e:unblock:named 不带 --named —— 名字说"点名"，跑的是那一族真收端口的默认路径');
    }
    if (namedScript.indexOf('--apply') !== -1) {
      bad.push('e2e:unblock:named 带着 --apply —— 这一路裁的是永不杀，名字与行为错边就是把现场端掉');
    }
  }
  // --named 那一支必须在 main 里早退，走不到真收端口的那一发
  var mainBody = fnBodyAt(namedSrc, 'main');
  if (!mainBody) {
    bad.push('main 的函数体取不出来 —— --named 早退这一格没能问');
  } else {
    var namedAt = mainBody.indexOf("'--named'");
    var reapAt = mainBody.indexOf('clearE2ePorts(');
    if (namedAt === -1) {
      bad.push('main 里没有 --named 这一支 —— 工具自己答不出"命名 profile 的遗留归谁点名"');
    } else if (reapAt === -1) {
      bad.push('main 里找不到 clearE2ePorts 那一发 —— 顺序没法判，这一格不等于"只读那支已经早退"');
    } else if (namedAt > reapAt) {
      bad.push('main 里 --named 排在了真收端口那一发**之后** —— 带 --named 的命令行会先把进程杀了再点名');
    }
  }
  // ⑤ 登记面：工具表那一行与 AGENTS 的手工入口（文件名在别处出现过不算登记，口径同 i 格）
  var treadmeRow = treadmePort.match(/^\|\s*`?clear-e2e-ports\.js`?\s*\|[^\n]*/m);
  if (!treadmeRow) {
    bad.push('tools/README.md 里那行 `clear-e2e-ports.js` 的行形状变了 —— --named 这一格没法对它比');
  } else if (treadmeRow[0].indexOf('--named') === -1) {
    bad.push('tools/README.md 那一行没登记 --named —— 只读点名这一支在工具索引里不存在，下一轮只会照旧句子手敲 netstat');
  }
  if (agents.indexOf('e2e:unblock:named') === -1) {
    bad.push('AGENTS.md 没写 npm run e2e:unblock:named —— 命名 profile 的只读点名没有规矩落点，' +
      'HANDOVER §0.85 那句「仍欠一件」就还欠着');
  }

  // ⑥（批次 334 现场补）机器级读数的预算：`netstat -ano` 与那份进程名单交回的是**整台机器**的表
  //    （本机实测 46,506 行 / 3,580,676 字节），而取子进程默认只留 1 MiB。超预算**不是截断半张表**，
  //    是「error=ENOBUFS + stdout 交回空串」，工具于是打印「端口归属读不出」并拒绝动手（方向安全）——
  //    可批次 273 那条端口自收在这台机器上**一次真名单都没交出过**，而一条测试都不红（见 CHANGELOG 批次 334）。
  //    射程只圈「输出是机器级大表」那三发：killTree / sweepProfiles 交回的是几行短句，
  //    把它们一起圈进来就是一条会误报的尺（AGENTS §5「会误报的守卫和没有守卫一样害人」）。
  if (portCode) {
    // 地板住在常量里而非字面量：改一档只动一处（#163「地板不许散在字符串里」，批次 459 内联数字那一发）
    var READ_BUF_MIN_MIB = 32;   // 本机实测那张 netstat 表 3,580,676 字节；只挡「比实测还窄」，再宽不红（这一族的正确形制是「只挡掉到地板之下」：涨的那一头是好事（多一项／多一枚 witness），改成等式就是把改进判红（批次 459 逐枚验证人时写明））
    var readBuf = portCode.match(/var READ_BUF\s*=\s*(\d+)\s*\*\s*1024\s*\*\s*1024\s*;/);
    if (!readBuf) {
      bad.push('tools/clear-e2e-ports.js 里那枚读数预算读不出形状（要找 `var READ_BUF = N * 1024 * 1024;`）—— ' +
        '这不等于「预算够宽」，只等于「这一格没量到」（§2 #12）');
    } else if (Number(readBuf[1]) < READ_BUF_MIN_MIB) {
      bad.push('读数预算只有 ' + readBuf[1] + ' MiB（下限 ' + READ_BUF_MIN_MIB + '）—— 本机实测那张 netstat 表 3,580,676 字节，窄一档' +
        '端口自收就在这台机器上静默失明（表现不是崩，是"读不出"还被当成没遗留）');
    }
    var bigReads = 0;
    var scanAt = 0;
    for (;;) {
      var spawnAt = portCode.indexOf('cp.spawnSync(', scanAt);
      if (spawnAt === -1) break;
      // 窗按**语句边界**切，不按定长字符切：下一行那句 `reason: 'netstat 起不来（'` 在 300 字符窗里，
      // 定长窗会把「已经改用变量发命令」的那一发也算成机器级读数（AGENTS §5「取证窗按边界切」同族）。
      var stmtEnd = portCode.indexOf('});', spawnAt);
      var win = (stmtEnd === -1 || stmtEnd - spawnAt > 400)
        ? portCode.slice(spawnAt, spawnAt + 400)
        : portCode.slice(spawnAt, stmtEnd + 3);
      if (/'netstat'/.test(win) || /'powershell\.exe'/.test(win)) {
        bigReads++;
        if (win.indexOf('maxBuffer: READ_BUF') === -1) {
          bad.push('机器级读数那一发没带 maxBuffer: READ_BUF（' + win.split(/\r?\n/)[0].trim().slice(0, 56) +
            '…）—— 超预算时交回的是空表，工具只会说「读不出」，而那句听起来像「没人在听」');
        }
      }
      scanAt = spawnAt + 13;
    }
    if (bigReads < 3) {
      bad.push('机器级读数只数到 ' + bigReads + ' 发（要 ≥3：readListeners / readCandidates / namedCensus 各一发）—— ' +
        '少一发就是有人在别处另起了一份 netstat／名单调用，预算没跟着带过去');
    }
    // 两格自证的针各钉一枚：格数下限会拦"整格删掉"，这里拦"格子还在但量的不再是表有多大"
    if (stBody && stBody.indexOf('DEFAULT_BUF') === -1) {
      bad.push('selfTest 里那格「表宽过读数预算」的针（DEFAULT_BUF）不见了 —— 大表这一格没有证人，' +
        '只剩"解析器认识自己的夹具"那种自证式假绿');
    }
    if (stBody && stBody.indexOf('Number.isInteger(READ_BUF)') === -1) {
      bad.push('selfTest 里没有对着 READ_BUF 的那一格 —— 预算被改窄时只剩静态那把尺，运行时那一格不会响');
    }
  }

  // ---- k. `.workbuddy/` 根目录一次件的清理档口（批次 435 / 队列 #248）—— 同一族不新开项号 ----
  //   登记 #248 时量到的假红面决定了这一组**只管档口在不在、不管盘子多大**（裁决见 CHANGELOG 批次 435）：
  //   年龄当判据没有射程（>60 天只剩 2 份）、体量当判据一响就要人删 5,000+，所以这里钉的是
  //   "有没有一条能把一次件收掉的路，以及那条路有没有把闸装在删除之前"，不是"堆到多少 MB 报警"。
  var WB_CELLS_MIN = 19;   // 实测 19 格，**钉到实跑**：删一格对照当场红，加格不回来钉也当场红（口径同 5389）
  var wbCells = null;
  if (!exists('tools/clean-workbuddy.js')) {
    bad.push('一次件档口的真源不存在：tools/clean-workbuddy.js —— 队列 #248 登记时是"一把尺都不量它、也没有清理入口"，' +
      '现在入口没了就等于回到登记前那一格');
  } else {
    var wr = spawnSync(process.execPath, [path.join(__dirname, 'clean-workbuddy.js'), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    var wout = String(wr.stdout || '') + String(wr.stderr || '');
    // 只认那枚 ASCII 机器可读行：936 代码页下中文那句按 utf8 读不回来，"尺坏了"与"屏上全是乱码"会同形（口径同 e2）
    var wm = wout.match(/WB-SELFTEST pass=(\d+) total=(\d+)/);
    if (wr.error) {
      bad.push('一次件档口的逐格自证没跑成（' + String(wr.error.code || wr.error.message) + '）—— 读不出当失败，不当通过');
    } else if (!wm) {
      bad.push('一次件档口自证那句机器可读行 `WB-SELFTEST pass=N total=M` 没打印（退出码 ' + wr.status +
        '，末行=' + JSON.stringify(wout.trim().split(/\r?\n/).pop()) + '）');
    } else if (Number(wm[1]) !== Number(wm[2])) {
      bad.push('一次件档口自证红 ' + (Number(wm[2]) - Number(wm[1])) + ' / ' + wm[2] + ' 格（退出码 ' + wr.status + '）');
    } else if (wr.status !== 0) {
      bad.push('一次件档口自证全绿却退出码 ' + wr.status + ' —— 读数与退出码反着说，不许读成通过');
    } else if (Number(wm[2]) > WB_CELLS_MIN) {
      bad.push('一次件档口的对照' + '的地板比实跑松了 ' + (Number(wm[2]) - WB_CELLS_MIN) + ' 格（下限 ' + WB_CELLS_MIN + '，实跑 ' + wm[2] +
        '）—— 工具加了格子没人回来钉地板，那几格余量就是「删掉的那格不会自己喊」的藏身处（批次 458 把第 34 项那一族的「钉到实跑」推广到外工具 selftest，口径同 5389／5923）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    } else if (Number(wm[2]) < WB_CELLS_MIN) {
      bad.push('一次件档口的对照格数从下限 ' + WB_CELLS_MIN + ' 掉到 ' + wm[2] +
        ' —— 删掉的那格不会自己喊（备份类豁免与引用闸正是这一族最贵的两格）');
    } else {
      wbCells = Number(wm[2]);
    }

    // 自证必须一枚真件都不删：`npm run check` 每一次提交都跑它，真删一次就是把别人的取证件清掉
    var wbCode = stripComments(read('tools/clean-workbuddy.js'));
    var wbBody = fnBodyAt(wbCode, 'selfTest');
    if (!wbBody) {
      bad.push('tools/clean-workbuddy.js 里找不到 selfTest 的函数体 —— 那一族对照格是否真动盘无从可查');
    } else if (/\b(unlinkSync|rmSync|rmdirSync|writeFileSync|appendFileSync|createWriteStream|spawnSync|execFileSync)\s*\(/.test(wbBody)) {
      bad.push('selfTest 里真调了删除/写盘/起子进程的那一手 —— 这一发每轮 check 都跑，跑自检不该动盘');
    }
    // 射程由结构守：只看根目录直属的普通文件，且只会 unlink 单件（永远不给递归删目录留通路）
    if (/\brmSync\s*\(|recursive:\s*true/.test(wbCode)) {
      bad.push('tools/clean-workbuddy.js 里出现递归删（rmSync/recursive:true）—— 档口的射程只到根目录那一直层文件');
    }
    if (!/withFileTypes/.test(wbCode) || !/isFile\(\)/.test(wbCode)) {
      bad.push('tools/clean-workbuddy.js 的快照不再按"直属普通文件"取条目 —— 目录与下一层就会顺着进射程');
    }
    // 两道最不该被"顺手放宽"的闸：备份类豁免与"引用面读不出就不动手"
    if (!/RE_BACKUP/.test(wbCode) || !/b\.backups/.test(wbCode)) {
      bad.push('一次件档口少了备份类豁免那一格 —— 误删的代价是某一轮的恢复点没了，而它只占 14.9 MB');
    }
    if (!/function blocked/.test(wbCode)) {
      bad.push('一次件档口少了 blocked() 那一手 —— 引用面读不出时必须整轮不动手，"不知道有没有被点名"不是"没被点名"');
    }
  }

  // 手工入口三条各占一格，且行为与名字不许错边（口径同 h）
  ['clean:workbuddy', 'clean:workbuddy:dry', 'clean:workbuddy:selftest'].forEach(function (key) {
    var v = String(sc[key] || '');
    if (!v) { bad.push('package.json 少了脚本 ' + key + ' —— 一次件堆在盘上却没有可执行入口，就是 #248 登记的原症状'); return; }
    if (v.indexOf('clean-workbuddy.js') === -1) {
      bad.push(key + ' 没指向真源 tools/clean-workbuddy.js（写的是 ' + v + '）');
    }
  });
  if (sc['clean:workbuddy'] && sc['clean:workbuddy'].indexOf('--apply') === -1) {
    bad.push('npm run clean:workbuddy 是干跑 —— 名字里没 dry 而行为是 dry，跑完盘还是堆着');
  }
  if (sc['clean:workbuddy:dry'] && sc['clean:workbuddy:dry'].indexOf('--apply') !== -1) {
    bad.push('npm run clean:workbuddy:dry 带着 --apply —— "先看一眼名单"那一格变成真删取证件');
  }
  if (sc['clean:workbuddy:selftest'] && sc['clean:workbuddy:selftest'].indexOf('--selftest') === -1) {
    bad.push('npm run clean:workbuddy:selftest 没带 --selftest —— 那一格会去真删盘上的一次件');
  }

  // 文档登记：工具表那一行（行首竖线 + 反引号名字）—— 只在别处出现过名字不算登记（口径同 i）
  if (!/^\|\s*`?clean-workbuddy\.js`?\s*\|/m.test(treadmePort)) {
    bad.push('tools/README.md 那张工具表里没有 `clean-workbuddy.js` 那一行 —— 链外的工具会无声腐烂');
  }

  if (bad.length) {
    fail('临时 profile 自动清理没接牢（这族 bug 的表现是"C 盘又被堆满"或"e2e 开局说端口被占"，而一条测试都不会红）：\n      ' +
      bad.join('\n      '));
    return;
  }
  pass('临时 profile 跑完即清 + e2e 开局端口自收 + `.workbuddy/` 一次件档口（逐闸自证 ' + cells + ' 格、端口自收 ' + portCells +
    ' 格、名单取径 ' + (ps1Cells === null ? '本机没能跑' : ps1Cells + ' 格') + '、一次件档口自证 ' + wbCells +
    ' 格全对；runner 收尾带 --apply、开局带 apply:true 且两枚端口都覆盖，npm 入口与 AGENTS §7.9 规矩同真源）');
}

// ---------------------------------------------------------------------------
// 34. 实验支线的发布闸（真源 tools/channel-gate.js）+ 门面的归属
//     用户口径累计四条，方向各不相同，都要落到命令或尺上：
//       2026-11-19「实验版要与稳定版隔离开」→ 支线不许跑 release / replace-asset
//         （⚠️ 当时被我缩成「不提供直接下载」当成作者原话，作者 11-20 更正过，见 CHANGELOG 1.3.1 段）；
//       2026-11-20「实验班也可以加入 readme 的正常下载的旁边，特别标明就行」
//                                       → 支线有自己的预览口，但发布线不许发预览；
//       2026-11-20「门面是我们的正常 main 啊…这不是舍本逐末嘛？」
//                                       → **给人看的那一页在 main**，支线只是工作台；
//                                         实验版入口是门面的固定组成部分，不再随通道同进同退。
//       2026-11-20「树枝那边的 readme…一切都是为了 AI 做事服务，不需要考虑人类阅读」
//                                       → 门面**只**在 main 养一份：支线那一份 README 改成工作笔记
//                                         + 指回 main 的一句话，两处都不许再多一份门面。
//     ⚠️ 这一族事故不报错：在实验支线上跑 `replace-asset`，它会按**当前工作树的版本号**
//     取 dist 里那个包（实验版那份），却挂到线上固定的附件名 `omitone.zip` 上 ——
//     每条命令都打印成功，而 README 那条永久直链从此给所有人发实验版。
//     反过来那一族更隐蔽：预览包若复用 `omitone.zip` 这个名字，或漏写 `prerelease:true`，
//     **线上没有任何东西会红**，只有几周后发现「同学装的一直是实验版」才看得见（1.2.9 那次同形）。
//     第三族是上一轮踩的：**门面那几格读的是工作树那份 README**，于是门面被写在支线工作树上时
//     通道两侧各自自洽、默认那一页一个字没有 —— 加 g 格直接从 git 读 main 才量得到（§2 #18 同一族）。
//     第四族是这一轮踩的、方向刚好相反：支线工作树里**留着完整的一份门面**，改人类向文案就改在草稿上，
//     而两份内容相同的 README 让上面那把尺读哪边都"对" —— 所以 e 现在**按通道分边取文本**：
//     支线上门面从 `git show main:README.md` 取、工作树那份只许是指针；稳定线上门面就是工作树那一份
//     （不许也改成读 HEAD，那会把未提交的门面改动量成看不见 —— 一条只会读旧账的尺）。
//     各格各自承重，摘掉任意一格都要红：
//       a 闸自己的逐格对照全绿，且格数没被人删（口径同第 33 项）
//       b release / replace-asset / preview 三条**真的问了闸**，且问在联网之前
//       c 只读的 verify 不许被挡（§3.7 要求发版必跑它，挡死=造一条恒红的守卫）
//       d 预览那一发不许借用稳定通道的附件名，且必须写 prerelease:true，且发完必须回读自证
//       e 门面按通道分边：**main 那一份**才给人看（预览入口、不撞稳定名字、旧口径两句都不许留）；
//         支线工作树那一份只许写「这页是工作笔记」的指针，**再抄一遍门面就红**
//         （两份门面必然分叉，并回 main 时互相覆盖 —— 用户 2026-11-20 第二次口径）；
//         说明书教预览版下载这一格落在**发预览包的那条线**（预览 pdf 由它构建）
//       f AGENTS §3.8 那条规矩还指着这份真源
//       g 支线上从 `git show main:README.md` 把门面取回来 —— **读不出单独占一格**，
//         且它与工作树那份逐字节相同时也红（两份一样就没法分清这一格读的是哪一边）
//       h 文档里手抄的「闸自带 N 格」必须等于 a 格从闸自己嘴里读回来的 N ——
//         断的方向是文档不是闸：a 格只比代码里的 CELLS_MIN 下限，量不到散文里那几处手抄的数，
//         于是 AGENTS 与 HANDOVER 一起停在「15 格」三个批次没人发现（批次 142 补的这把尺）；
//         0 命中单独报红，口径同 §2 #21：措辞被整体改写时扫描会静默变成 0 命中，那是最坏的一种绿
//       i 预览版**逐轮登记**：批次 140 起的口径是「预览版每做完一轮就往门面补一两句」，
//         而这一族以前**一条尺都没有** —— 门面停在上一轮时现场一片安静（批次 147 实测撞上：
//         146 那三条用户看得见的改动欠了一整天，没有任何东西替人记这笔账）。
//         判据落在每一轮往 CHANGELOG 自己那一节写下的 `**门面**：` 那一行，两种形状缺一不可：
//         引片段的（片段要能在用户看得见的那几页里取到）／写明「不用补（理由）」的；
//         一节都扫不到单独报红，口径同 h —— 那句要求被整段删掉时不许静默变成通过
//       i2 批次号断档（批次 310 补）：**别的页**写了这一轮而 CHANGELOG 没有 `### 批次 N` 那一节就红 ——
//         真源只有两枚盘上读数（板「## … 批次 N … 收口」、HANDOVER「> **批次 N（」）。
//         为什么不是 git log：795 条提交主题只数到 9 枚批次号且 9 枚全有节，而 305 那一轮压根没提交
//         （只读取证轮）—— 那句是**空守卫**，看不见它自己该拦的那件事（AGENTS §5「空守卫比没有守卫更贵」）。
//         ⛔ 不拿连续整数硬推：批次号本来就允许跳（294 从未有过）。不写批次号的那 5 枚板收口标题**只数不判**
//         （判了就是当场 5 条假红）；反方向实测 13 / 122 处命中，是恒红守卫，不做；
//         board 在 gitignore 区，读不到走**告警**不进 bad（§2 #12）；两维全 0 命中单独红，口径同 h
//       j verify 的期望表**按通道**取（#203）：期望自测要跑绿且格数不掉，且 cmdVerify 的函数体
//         真的用那张表（名字那一族写死回 ASSETS 也单独红）—— 否则 `verify preview` 恒红三条
//         结构上不可能成立的断言，而每轮收口第 ⑥ 件都要跑它
//       k 预览通道的口径全场只能有一份（#97）：stance 从 AGENTS §1.1 那一格读回来，读不出单独红；
//         与真源反着说的那一族句子在任何一页命中都点名到文件:行号（并存三个批次、一条尺没有）
//       l 印刷记录闸（批次 431，队列 #192-A）：三条上传路径（release / replace-asset / preview）都必须
//         问 printGateBlockReason、问在第一次联网之前、挡下后非零退出（exitCode 行从闸那问起找 ——
//         通道闸在前，取第一发会把通道闸当成印刷闸）；cmdVerify 不许被挡（只读核验挡死＝恒红发版流程）；
//         真跑 print-gate-selftest，格数从工具自己打印那行读回，地板 14（读不出当失败）；
//         tools/README.md 登记这一子命令（toolsReadme 不在本函数作用域，就地读一份）
// ---------------------------------------------------------------------------
// i4d 那颗判据的本体（批次 453，队列 #264 把它从 checkChannelGate 里挪到顶层）
//   挪的唯一理由是**常挂**：判据全吃注入的参数（尺寸史 rows + 量行数的口径 lineOf），自己不碰 git 也不碰盘，
//   于是 i4dSelfTest 能在同一进程里喂合成史把它逐格钉住。批次 452 的反向验证是往**真 CHANGELOG** 插一节
//   再跑整尺（七发整尺，且崩在半路会把台账留在脏面上）—— 那一形只能一次性跑，挂不进套件。
//   ⛔ 这条函数里出现任何一手真 IO（facadeSizeHist / rowLines / 起进程）都会把常挂那一族变成「跑自检=改盘」；
//   第 34 项里那一格用 fnBodyAt + stripComments 机器拦着，不靠人记得。
// ---------------------------------------------------------------------------
function sizeJudge(bytes, lines2, secDate, named, rows, lineOf) {
  if (!secDate) return { state: 'nodate' };
  if (!rows || !rows.length) {
    return { state: 'unreadable', why: '门面尺寸史零发 —— 没有比对面，这一枚数字声称判不动（不是它对，也不是它错）' };
  }
  var at = null, hit = null;                            // rows 新在前：第一个 date<=D 就是当天在册那枚
  for (var i = 0; i < rows.length; i++) {
    if (!at && rows[i].date && rows[i].date <= secDate) at = rows[i];
    if (!hit && rows[i].bytes === bytes) hit = rows[i];
    if (at && hit) break;
  }
  if (!at) {
    return { state: 'unreadable', why: '门面史里最晚一发（' + rows[rows.length - 1].date +
      '）也晚于那一节的 ' + secDate + ' —— 那天 README.md 还没进库，无从问当天多大' };
  }
  var al = lineOf(at);
  if (al < 0) return { state: 'unreadable', why: '当天那一发（' + at.date + ' ' + at.sha + '，' + at.bytes +
    ' 字节）本体读不回，行数量不了' };
  if (bytes === at.bytes) {
    if (lines2 === null || lines2 === al) return { state: 'good', at: at };
    return { state: 'lines', at: at, al: al, want: lines2 };
  }
  if (!hit) return { state: 'never', at: at, al: al, total: rows.length };
  // ---- 门面格里点了 sha 的那一发（批次 452，队列 #263）----
  //     天粒度撞车时（同一日门面搬过多次，天内先后尺分不出）作者已经习惯把「我比的是哪一发」写进那一格；
  //     批次 450 落尺时尺**只印不读**那枚 sha —— 报警那一路建议「把 sha 一起写进那一格」（§1.57 不许说假话），
  //     可尺自己不吃这枚 sha，照做的那一格照样红。今起尺读它：条件是那一发**当天在册**
  //     （`date === 那一节的日期` 或就是当天在册那枚本身）—— ⛔ 拿别的日子的 sha 也翻不了绿，
  //     所以这一枚不是「放宽到天集合」，而是把已经写在格里的证据接上。
  if (named && named.length) {
    var bySha = null;
    for (var j = 0; j < rows.length && !bySha; j++) {
      var r2 = rows[j];
      if (r2.bytes !== bytes) continue;
      if (r2.date !== secDate && r2.full !== at.full) continue;   // 别的日子那一发不算
      for (var k = 0; k < named.length; k++) {
        if (r2.full.indexOf(named[k]) === 0 || named[k].indexOf(r2.full) === 0) { bySha = r2; break; }
      }
    }
    if (bySha) {
      var bl = lineOf(bySha);
      if (bl < 0) return { state: 'unreadable', why: '门面格里点名的那一发（' + bySha.sha + '）本体读不回，行数量不了' };
      if (lines2 !== null && lines2 !== bl) return { state: 'lines', at: bySha, al: bl, want: lines2, viaSha: true };
      return { state: 'shaok', at: at, hit: bySha, al: al, total: rows.length };
    }
  }
  return { state: 'otherday', at: at, al: al, hit: hit, hl: lineOf(hit), want: lines2, total: rows.length };
}

// 常挂对照的格数下限（口径同第 33 项那条「删掉的那格不会自己喊」）：**钉到实跑** 14 格（批次 457 现量 == 尺面 14）
//   ⚠️ 加一格就得同时改这枚数 —— 第 34 项那一支「地板比实跑松」会在没改时当场点名（余量＝「删几格不红」的藏身处）
var I4D_CELLS_MIN = 14;

/* i4d 判据本体的常挂对照（批次 453，队列 #264）—— **纯内存**：喂合成的尺寸史与合成的量行数口径，
   ⛔ 起 git、⛔ 读盘、⛔ 改台账，所以挂在每次 `npm run check` 上都几乎不要钱（这一族是纯内存循环；
   对面那一形要起 `git log` + `cat-file --batch-check` 整表 + `git show`，量过是三发合计不到 0.1 秒 ——
   挂不起的理由从来不是秒数，是它得往**真台账**落盘，见批次 453 的裁定）。
   合成史照着盘上真形状造（同一天两发、新在前），⛔ 编不出来：12-15 那天门面真搬过 4 发两枚
   （189953／189907，取证 `.workbuddy/t452-rev-1fd1c8df.py` 那一版），批次 452 的六发一次性夹具
   钉的就是同一组事实 —— 这一族把那六发**吸收**进来，另补它没覆盖的三态（史零发／当天本体读不回／点名那枚读不回）。 */
function i4dSelfTest() {
  var A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';   // 12-19 那发（比 2026-12-15 那一节晚，不该当「当天在册」）
  var B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';   // 12-18 同上
  var C = 'cccccccccccccccccccccccccccccccccccccccc';   // 12-15 在册那枚（189953）
  var D = 'dddddddddddddddddddddddddddddddddddddddd';   // 12-15 更早那枚（189907）—— 天粒度分不出，靠 sha 才接得上
  var E = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';   // 12-10 别的日子那枚（60000）
  var rows = [
    { full: A, sha: 'aaaaaaa', date: '2026-12-19', bytes: 66000 },
    { full: B, sha: 'bbbbbbb', date: '2026-12-18', bytes: 65525 },
    { full: C, sha: 'ccccccc', date: '2026-12-15', bytes: 189953 },
    { full: D, sha: 'ddddddd', date: '2026-12-15', bytes: 189907 },
    { full: E, sha: 'eeeeeee', date: '2026-12-10', bytes: 60000 }
  ];
  var LN = {};
  LN[A] = 820; LN[B] = 753; LN[C] = 1180; LN[D] = 1179; LN[E] = 1100;
  function lineOf(r) { return LN[r.full] === undefined ? -1 : LN[r.full]; }
  var DAY = '2026-12-15';
  // [名, 字节, 行数, 那一节的日期, 格内点名的 sha, 期望态, 期望附带断言]
  var cases = [
    ['当天就对（只报字节没报行仍判得动）', 189953, null, DAY, [], 'good', function (r) { return r.at.full === C; }],
    ['当天就对（字节与行数都对）', 189953, 1180, DAY, [], 'good', function (r) { return r.at.full === C; }],
    ['字节对得上当天，行数却不同源', 189953, 1179, DAY, [], 'lines', function (r) { return r.al === 1180 && r.want === 1179 && !r.viaSha; }],
    ['同一天更早那发＋点了对的那枚（批次 452 新增那一格）', 189907, 1179, DAY, ['ddddddd'], 'shaok',
      function (r) { return r.hit.full === D && r.at.full === C; }],
    ['点了对的那枚，但行数没跟着换', 189907, 1180, DAY, ['ddddddd'], 'lines',
      function (r) { return r.viaSha === true && r.al === 1179 && r.at.full === D; }],
    ['同一天更早那发＋没点 sha（该红，且要给出该写哪枚）', 189907, null, DAY, [], 'otherday',
      function (r) { return r.hit.full === D && r.at.full === C; }],
    ['同一天另一枚点错了 sha（报了 sha 就得报对那一枚）', 189907, 1179, DAY, ['ccccccc'], 'otherday',
      function (r) { return r.hit.full === D; }],
    ['别的日子＋点名那日子那一枚（⛔ 新出口不许把它洗白）', 60000, 1100, DAY, ['eeeeeee'], 'otherday',
      function (r) { return r.hit.full === E && r.hit.date !== DAY; }],
    ['别的日子、没点 sha（同一只咬人）', 60000, null, DAY, [], 'otherday', function (r) { return r.hit.date !== DAY; }],
    ['史上逐字没有过这枚字节', 999999, null, DAY, [], 'never', function (r) { return r.total === 5; }],
    ['那一节标题里没日期（单占一格，⛔ 不压成「通过」或「0 枚」）', 189953, 1180, '', [], 'nodate', null],
    ['尺寸史零发（读不出，不是对）', 189953, 1180, DAY, [], 'unreadable',
      function (r) { return /零发/.test(r.why || ''); }, { rows: [] }],
    ['那一节晚于史里最晚一发（无从问当天多大）', 189953, 1180, '2025-01-01', [], 'unreadable',
      function (r) { return /还没进库/.test(r.why || ''); }],
    ['当天那一发本体读不回（行数量不了，单独占一格）', 65525, null, '2026-12-18', [], 'unreadable',
      function (r) { return /读不回/.test(r.why || ''); }]
  ];
  var n = 0, bad = [];
  var snap = JSON.stringify(rows);
  for (var i = 0; i < cases.length; i++) {
    var c = cases[i];
    var ln = lineOf;
    if (c[0].indexOf('本体读不回') >= 0) {
      ln = function (r2) { return r2.full === B ? -1 : LN[r2.full]; };
    }
    var useRows = (c[7] && c[7].rows) ? c[7].rows : rows;   // 零发那一格要喂空史，⛔ 拿满史假装没建起来
    var got = null, err = null;
    try { got = sizeJudge(c[1], c[2], c[3], c[4], useRows, ln); } catch (e) { err = String((e && e.message) || e); }
    if (err) { bad.push(c[0] + '：抛了 ' + err); continue; }
    if (got.state !== c[5]) { bad.push(c[0] + '：该是 ' + c[5] + '，读到 ' + got.state); continue; }
    if (c[6] && !c[6](got)) { bad.push(c[0] + '：态对上了但字段不对（' + JSON.stringify({
      at: got.at && got.at.sha, hit: got.hit && got.hit.sha, al: got.al, want: got.want, viaSha: got.viaSha }) + '）'); continue; }
    n++;
  }
  return { pass: n, total: cases.length, bad: bad, untouched: JSON.stringify(rows) === snap };
}

// ---- i4d 的**上游**三手（批次 454，队列 #265）：扫台账 → 切数字 → 提 sha ----
//     为什么要单独挪到模块级：批次 453 那 14 格喂的是**合成尺寸史**，钉住了判据本体；可它的上游住
//     在 `checkChannelGate` 的闭包里 —— 闭包里的正则与切节循环，模块级的对照结构上喂不到。
//     后果是「尺还找不找得到对象」这一维一格都没钉：把任意一枚改坏，尺面只印「可判 0 枚」而**不红**。
//     ⛔ 拿枚数当判据：那又是一枚自指分母（本轮自己就从 3 涨到 4）。所以钉**代码**，不钉**读数**。
//     ⛔ 同一件事留两份字面量：全局那枚与非全局那枚从同一串 `I4D_NUM_SRC` 派生（AGENTS §2 #18）。
var I4D_HEAD_RE = /^### 批次\s+(\d+)(?:\D+(\d{4}-\d{2}-\d{2}))?/;
var I4D_MARK_RE = /^\s*[-*+]?\s*\*\*门面\*\*\s*[:：]\s*(.+)$/;
var I4D_NUM_SRC = '\\*\\*(\\d{4,6})\\*\\*\\s*字节(?:／\\*\\*(\\d{2,4})\\*\\*\\s*行)?';
var I4D_NUM_RE = new RegExp(I4D_NUM_SRC, 'g');
var I4D_NUM_RE_ONE = new RegExp('^(?:' + I4D_NUM_SRC + ')$');
var I4D_SHA_RE = /\b[0-9a-f]{7,40}\b/g;
var I4D_NUM_FROM = 450;   // 数字维只判这一枚往后的轮次；存量只数不判（append-only 台账不许回改）

// 射程判定只留这一个口 —— 常挂对照与实跑比的是同一句，⛔ 两处各写一遍 `>=`
function i4dJudged(no) { return Number(no) >= I4D_NUM_FROM; }

/* CHANGELOG 切节（批次 454 从 `checkChannelGate` 原样搬上来，判据逐字未动）：
   一节 = 一枚 `### 批次 N` 标题 + 紧跟它的第一枚 `**门面**：` 行；标题之前出现的门面行无处可挂。
   ⚠️ 这一份不只喂数字维：i／i2／i4／i4b／i4c／i4d 六维都吃它，它错了从来不是一格的事。 */
function ledgerSections(text) {
  var out = [];
  String(text === null || text === undefined ? '' : text).split(/\r?\n/).forEach(function (ln) {
    var h = ln.match(I4D_HEAD_RE);
    if (h) out.push({ no: Number(h[1]), date: h[2] || '', mark: null });
    if (!out.length) return;                         // 一节标题还没出现 ⇒ 这一行不属于任何一节
    var s = out[out.length - 1];
    var m = ln.match(I4D_MARK_RE);
    if (m && s.mark === null) s.mark = m[1].trim();  // 只认紧跟的第一枚
  });
  return out;
}

var PREVIEW_BAN_RE = /不发预览包/;   // 只认这一族；「不重打预览包／预览包不重发」说的是同一轮补账那一发，是另一格（⛔ 并成一族）
var PREVIEW_BAN_MENTION_RE = /「[^」\r\n]*不发预览包[^」\r\n]*」/g;   // 引号包住的整串是**提及**（在说那句话），不是本轮这么做 —— 同族先例：`audit-live-pointers` 的历史句掩码、`audit-release-line-claims` 的引述句只登记不判
/* 预览包口径结案扫描（批次 505／队列 #316）：**真源与常挂对照走同一份代码**（口径同 `ledgerSections`／
   `facadeClaimParse` 那一族 —— 自测若抄一份简化版，绿的是抄的那份）。
   判据的形状：作者已裁「预览包**每轮收口都发**，⛔ 拿进包 0 份当豁免」，所以台账里「**本轮不发预览包**」那一族
   句子从结案线之后就是**违例**；而「不重打预览包／预览包不重发」说的是**同一轮发完之后补账那一发**，是合法格 ——
   两族必须分开，否则下一轮为了过尺去删历史（append-only 破了）或者干脆不写发布腿。 */
function previewBanScan(text, ended) {
  var lines = String(text === null || text === undefined ? '' : text).split(/\r?\n/);
  var cur = 0, heads = 0, hits = [], orphans = 0, quoted = 0;
  for (var i = 0; i < lines.length; i++) {
    var h = lines[i].match(I4D_HEAD_RE);
    if (h) { heads++; cur = Number(h[1]); }
    if (PREVIEW_BAN_RE.test(lines[i])) {
      if (!PREVIEW_BAN_RE.test(lines[i].replace(PREVIEW_BAN_MENTION_RE, ''))) { quoted++; continue; }   // 整行只是提及 ⇒ 只数不判
      if (cur === 0) orphans++;                       // 第一枚批次标题之前的句子：无处可挂
      else hits.push({ no: cur, ln: i + 1 });
    }
  }
  var viol = hits.filter(function (x) { return x.no > ended; });
  var maxNo = hits.reduce(function (m, x) { return x.no > m ? x.no : m; }, 0);
  return { heads: heads, hits: hits.length, maxNo: maxNo, viol: viol, orphans: orphans, quoted: quoted };
}

/* k2 的常挂对照（钉到实跑，⛔ 删格）：每一格各挡一种假绿。 */
function previewBanTest() {
  var HEAD = '### 批次 ', STAMP = ' · 2026-12-25 · x';
  function doc(rows) { return rows.join('\n'); }
  var cells = [];
  var E = 398;
  // ① 空文本／只有标题：一枚命中都没有 —— 这一维**读不出**，不许读成"口径干净所以通过"
  var c1 = previewBanScan(doc([HEAD + '400' + STAMP, '- 正文里没有那句话']), E);
  cells.push(['0 命中读成 hits=0/maxNo=0（调用方据此单独出声，⛔ 当通过）', c1.hits === 0 && c1.maxNo === 0 && c1.heads === 1]);
  // ② 结案线**之后**出现旧口径 ⇒ 必须逐枚点名
  var c2 = previewBanScan(doc([HEAD + '400' + STAMP, '- 本轮**不发预览包**（进包 0 份）']), E);
  cells.push(['结案线之后的旧口径被抓且逐枚点名', c2.viol.length === 1 && c2.viol[0].no === 400 && c2.maxNo === 400]);
  // ③ 边界：恰好等于结案线那一发是**最后一条合法历史记录**，不许算违例（否则结案线自己就是红的）
  var c3 = previewBanScan(doc([HEAD + '398' + STAMP, '- 本轮不发预览包']), E);
  cells.push(['等于结案线那一枚不算违例（边界）', c3.viol.length === 0 && c3.maxNo === 398 && c3.hits === 1]);
  // ④ 结案线**之前**整段历史都合法（台账 append-only，⛔ 为了过尺回改历史）
  var c4 = previewBanScan(doc([HEAD + '152' + STAMP, '- 不发预览包', HEAD + '331' + STAMP, '- 本轮不发预览包']), E);
  cells.push(['结案线之前的历史枚数只数不判', c4.viol.length === 0 && c4.hits === 2 && c4.maxNo === 331]);
  // ⑤ 第一枚标题之前的**裸写**句子：无处可挂 ⇒ 进 orphans 单独一格，⛔ 混进 hits 或 viol（会凭空造违例）
  var c5 = previewBanScan(doc(['- 页首裸写：本轮不发预览包', HEAD + '400' + STAMP, '- 正文']), E);
  cells.push(['标题之前的命中落 orphans 且不进违例', c5.orphans === 1 && c5.hits === 0 && c5.viol.length === 0]);
  // ⑥ 合法族不误伤：同一轮补账那一发的两种写法都必须 0 违例（这正是两族的分界，⛔ 合并成一族）
  var c6 = previewBanScan(doc([HEAD + '503' + STAMP, '- 回填那一发**不重打预览包**', HEAD + '504' + STAMP, '- **预览包不重发**（重发只让 tag 白白挪一格）']), E);
  cells.push(['「不重打／不重发」两形合法且不误伤', c6.hits === 0 && c6.viol.length === 0]);
  // ⑦ CRLF 台账与 LF 台账切出同一形状（§7.12：还原与判据都要复量两枚）
  var rows = [HEAD + '505' + STAMP, '- 本轮不发预览包'];
  var crlf = previewBanScan(rows.join('\r\n'), E), lf = previewBanScan(rows.join('\n'), E);
  cells.push(['CRLF 与 LF 两枚切出同一读数', crlf.hits === lf.hits && crlf.viol.length === lf.viol.length && crlf.maxNo === lf.maxNo && crlf.hits === 1]);
  // ⑧ 批次号从标题现读，⛔ 从行序推（台账哪天改成 oldest 在前，行序推就整体错位）
  var c8 = previewBanScan(doc([HEAD + '900' + STAMP, '- 不发预览包', HEAD + '401' + STAMP, '- 不发预览包']), E);
  cells.push(['批次号按标题现读（倒序台账不错位）', c8.maxNo === 900 && c8.viol.length === 2 && c8.viol[0].no === 900 && c8.heads === 2]);
  // ⑨ 引号包住的整串是**提及**（本仓库的规矩得能在台账里被讨论），只数不判，⛔ 混进 hits／viol／orphans 任何一格
  var c9 = previewBanScan(doc([HEAD + '506' + STAMP, '- 现场拆开：含「不发预览包」的批次段历史上一大把']), E);
  cells.push(['引号提及只数不判且单独落 quoted', c9.hits === 0 && c9.viol.length === 0 && c9.orphans === 0 && c9.quoted === 1]);
  // ⑩ 同一行既提及又裸写 ⇒ 裸写那一枚照判（掩码只吃引号包住的那一段，⛔ 整行豁免 = 把刀套上壳）
  var c10 = previewBanScan(doc([HEAD + '506' + STAMP, '- 旧话写着「不发预览包」，而本轮决定不发预览包']), E);
  cells.push(['同行提及＋裸写只豁免提及那一段', c10.hits === 1 && c10.viol.length === 1 && c10.quoted === 0]);
  // ⑪ 标题**之前**的引号提及：只落 quoted，⛔ 占 orphans —— 这一格钉的是「吃掩码」排在 orphans 分支之前；顺序倒了就凭空造无处可挂
  var c11 = previewBanScan(doc(['- 页首叙述写着「不发预览包」是旧口径', HEAD + '400' + STAMP, '- 正文']), E);
  cells.push(['标题之前的引号提及不占 orphans', c11.orphans === 0 && c11.hits === 0 && c11.quoted === 1]);
  var bad = cells.filter(function (c) { return !c[1]; }).map(function (c) { return c[0]; });
  return { total: cells.length, bad: bad };
}


/* 门面那一格切成「数字声称 + 格内 sha」（同样原样搬上来）：claims 直接从 hits 派生，
   ⛔ 全局与非全局各扫一遍台账 —— 两把尺量同一件事，枚数迟早对不上（§2 #18）。
   `ok:false` 那一支按构造走不到（命中串必然整串自匹配）；留着是因为它不是判据，是**读不出的兜底**，
   而"它走不到"这一事实本身由下面第 22 格钉住，不许被读成「那一格白写」。 */
function facadeClaimParse(markText) {
  var txt = String(markText === null || markText === undefined ? '' : markText);
  var claims = (txt.match(I4D_NUM_RE) || []).map(function (one) {
    var g = one.match(I4D_NUM_RE_ONE);
    if (!g) return { raw: one, ok: false, bytes: null, lines: null };
    return { raw: one, ok: true, bytes: Number(g[1]), lines: g[2] === undefined ? null : Number(g[2]) };
  });
  return { claims: claims, named: txt.match(I4D_SHA_RE) || [] };
}

// 常挂对照的格数下限 —— **钉到实跑**（口径同 5389／5923 那两枚「实测 N 格，删任何一格对照都当场红」）：批次 457 把「留余量」那一形收回这一枚 —— 现量 **26** 格（切节 10／射程 4／切数字与提 sha 12 三段表行，数从 `i4dScanTest` 自己报回来那一枚读回）。
//   ⚠️ 批次 454 立它时写 20 而尺面已印 26 —— 那 6 格余量不是「防未来加格」，是「删六格不红」的藏身处；本轮钉回去。
var I4D_SCAN_CELLS_MIN = 26;

/* i4d 上游的常挂对照（批次 454，队列 #265）—— **纯内存**：喂合成的台账文本，⛔ 起 git、⛔ 读盘、⛔ 写台账。
   合成文本照盘上真形状抄（现读 `grep -a -m3 '门面.*字节' CHANGELOG.md`，别自己编格式）。
   它钉的是三手：切节（标题级别、日期捕获、只认第一枚门面行、节前不挂）、切数字（位数档、单位、
   行数那半枚可选组）、提 sha（7~40 位小写十六进制，⛔ 放宽成 `[0-9a-z]` 或加大写）。 */
function i4dScanTest() {
  var n = 0;
  var bad = [];
  var REAL = '- **门面**：不用补（本轮动的是 `tools/check.js` 那一把尺加两份台账，用户看得见的页面' +
    '一个字节没改；门面那一页当天在册 **65525** 字节／**753** 行 —— 取回口径：`git cat-file -s` 对' +
    '`main:README.md` 那枚 `00d91e6`（2026-12-19 那发），两个数同源）';
  function add(name, msg, got) {
    if (msg) bad.push(name + '：' + msg + '（读到 ' + String(JSON.stringify(got)).slice(0, 150) + '）');
    else n++;
  }
  // ---- 一、切节 ----
  var secCases = [
    ['标准一节（带日期 + 门面格报了字节与行）',
      '### 批次 455 · 2026-12-21 · 队列 #265 收口\n\n' + REAL,
      function (v) {
        return v.length !== 1 ? '只该一枚' : (v[0].no !== 455 || v[0].date !== '2026-12-21' ||
          String(v[0].mark).indexOf('65525') < 0) ? '号／日期／门面格没一对上' : '';
      }],
    ['标题里没日期（date 恒空串 —— 它喂的是 nodate 那一格，⛔ 压成「没这一节」）',
      '### 批次 456 · 收尾\n\n' + REAL,
      function (v) { return v.length === 1 && v[0].date === '' ? '' : '空日期那一格被并掉了'; }],
    ['错一级标题（####）不算节',
      '#### 批次 457 · 2026-12-21\n\n' + REAL,
      function (v) { return v.length === 0 ? '' : '级别没咬住'; }],
    ['标题写「批次」不带号不算节',
      '### 批次 收尾\n\n' + REAL,
      function (v) { return v.length === 0 ? '' : '缺号也当成节了'; }],
    ['门面行出现在第一节标题之前（无处可挂，⛔ 造出一枚假节或崩在这里）',
      '**门面**：早于任何批次标题的那一枚\n\n### 批次 458 · 2026-12-21\n\n正文',
      function (v) { return v.length === 1 && v[0].mark === null ? '' : '节前那枚被挂上了，或节数不对'; }],
    ['同一节里两枚门面行：只认紧跟的第一枚',
      '### 批次 459 · 2026-12-21\n- **门面**：甲那一句\n- **门面**：乙那一句',
      function (v) { return v.length === 1 && v[0].mark === '甲那一句' ? '' : 'first-only 那条规则丢了'; }],
    ['门面标记的四种写法都认（中文冒号／英文冒号／列表符星号／行首缩进两格）',
      '### 批次 460 · 2026-12-21\n**门面**：一\n### 批次 461 · 2026-12-21\n**门面**: 二\n' +
      '### 批次 462 · 2026-12-21\n* **门面**：三\n### 批次 463 · 2026-12-21\n  - **门面**：四',
      function (v) {
        if (v.length !== 4) return '切成 ' + v.length + ' 节';
        for (var i = 0; i < 4; i++) if (v[i].mark === null) return '第 ' + (i + 1) + ' 节没认出门面行';
        return (v[1].mark === '二' && v[3].mark === '四') ? '' : '冒号或前缀 trim 没做对';
      }],
    ['冒号后什么都不写 → 门面格不落地（走「缺标记」那一格，⛔ 读成空字符串 = 已登记）',
      '### 批次 464 · 2026-12-21\n- **门面**：',
      function (v) { return v.length === 1 && v[0].mark === null ? '' : '空值被当成登记过了'; }],
    ['CRLF 台账与 LF 台账切出同一形状（台账两份口径不同：CHANGELOG 全 CRLF，板全 LF）',
      '### 批次 465 · 2026-12-21\r\n\r\n' + REAL.replace(/\n/g, '\r\n'),
      function (v) {
        var w = ledgerSections('### 批次 465 · 2026-12-21\n\n' + REAL);
        return JSON.stringify(v) === JSON.stringify(w) ? '' : '换行口径一分叉，同一节就切两样';
      }],
    ['多节按盘上顺序全读到，号／日期／门面各归各（⛔ 后面的节顶着前一节的门面）',
      '### 批次 466 · 2026-12-18\n- **门面**：A\n### 批次 467 · 2026-12-19\n- **门面**：B\n' +
      '### 批次 468 · 2026-12-20\n- **门面**：C',
      function (v) {
        if (v.length !== 3) return '切成 ' + v.length + ' 节';
        var want = [[466, '2026-12-18', 'A'], [467, '2026-12-19', 'B'], [468, '2026-12-20', 'C']];
        for (var i = 0; i < 3; i++) {
          if (v[i].no !== want[i][0] || v[i].date !== want[i][1] || v[i].mark !== want[i][2]) {
            return '第 ' + (i + 1) + ' 节串了';
          }
        }
        return '';
      }]
  ];
  secCases.forEach(function (c) {
    var got = null, err = null;
    try { got = ledgerSections(c[1]); } catch (e) { err = String((e && e.message) || e); }
    add(c[0], err ? '抛了 ' + err : c[2](got), got);
  });
  // ---- 二、射程边界（只钉比较方向，⛔ 钉住 450 这个数 —— 挪它是政策，反过来才是 bug） ----
  var rng = [[I4D_NUM_FROM, true], [I4D_NUM_FROM - 1, false], [I4D_NUM_FROM - 2, false],
    [I4D_NUM_FROM + 1, true]];
  rng.forEach(function (c) {
    var g = i4dJudged(c[0]);
    add('批次 ' + c[0] + ' 该' + (c[1] ? '进射程' : '只数不判'), g === c[1] ? '' : '读到 ' + g, g);
  });
  // ---- 三、切数字与提 sha ----
  var clCases = [
    ['字节与行都对（盘上那一格的形状）',
      '当天在册 **65525** 字节／**753** 行',
      function (r) {
        var c = r.claims;
        return c.length === 1 && c[0].ok && c[0].bytes === 65525 && c[0].lines === 753 ? '' : '两个数没同源切出来';
      }],
    ['只报字节没报行（判得动，但那一格少一枚坐标 —— 尺要单独印 noLines）',
      '现量 **65525** 字节',
      function (r) {
        return r.claims.length === 1 && r.claims[0].ok && r.claims[0].lines === null ? '' : '可选那半枚没留空';
      }],
    ['散文里的「字节」不带星号 ⇒ 0 枚（证明它不是子串匹配）',
      '用户看得见的页面一个字节没改，门面 65525 字节', function (r) {
        return r.claims.length === 0 ? '' : '裸数字也被当成声称';
      }],
    ['三位数 ⇒ 0 枚（位数下界没被放宽）', '只差 **99** 字节 与 **999** 字节', function (r) {
      return r.claims.length === 0 ? '' : '下界松了';
    }],
    ['七位数 ⇒ 0 枚（位数上界没被放宽）', '**1234567** 字节', function (r) {
      return r.claims.length === 0 ? '' : '上界松了';
    }],
    ['同一位数的上界仍在射程（**123456** 字节）', '**123456** 字节', function (r) {
      return r.claims.length === 1 && r.claims[0].bytes === 123456 ? '' : '上界那一档掉出射程';
    }],
    ['单位换成「秒」⇒ 0 枚（这一维只咬字节族）', '整尺三发 **13200** 秒', function (r) {
      return r.claims.length === 0 ? '' : '秒族被吞进字节族';
    }],
    ['行数写成五位 ⇒ 只切到字节（坐标静默掉，正是 noLines 那一格的成因）',
      '**65525** 字节／**12345** 行', function (r) {
        return r.claims.length === 1 && r.claims[0].lines === null ? '' : '可选组失败时整枚声称跟着没了';
      }],
    ['两枚声称同格 ⇒ 都判（⛔ 只取第一枚会漏）',
      '在册 **65525** 字节／**753** 行，上一发是 **65180** 字节', function (r) {
        return r.claims.length === 2 && r.claims[1].bytes === 65180 && r.claims[1].lines === null ? '' : '只吃到一枚';
      }],
    ['提 sha：7 位小写十六进制认；6 位、含 g、大写、非 hex 词都不认',
      '同一枚 `00d91e6`，另有 `abcdef` 与 `DEADBEEF` 与 `checkjs`', function (r) {
        return r.named.length === 1 && r.named[0] === '00d91e6' ? '' : 'sha 那枚字符类被放宽了';
      }],
    ['40 位全 sha 与 7 位短 sha 同格 ⇒ 两枚都提到（短 sha 是 40 位的前缀，⛔ 只留一枚）',
      '`aaaaaaa` 与 ' + 'b'.repeat(40), function (r) {
        return r.named.length === 2 && r.named[1].length === 40 ? '' : '位数上界或枚数不对：' + r.named.length;
      }],
    ['每一枚 hits 都能被非全局那枚切开（两支同源，走不到 ok:false 那一支）', REAL, function (r) {
      var raw = String(REAL).match(new RegExp(I4D_NUM_SRC, 'g')) || [];
      if (raw.length !== r.claims.length) return '枚数与全局切法不一致';
      for (var i = 0; i < r.claims.length; i++) if (!r.claims[i].ok) return '第 ' + (i + 1) + ' 枚切不出两个数';
      return raw.length ? '' : '对面那枚全局正则也松了（这一格失去意义）';
    }]
  ];
  clCases.forEach(function (c) {
    var got = null, err = null;
    try { got = facadeClaimParse(c[1]); } catch (e) { err = String((e && e.message) || e); }
    add(c[0], err ? '抛了 ' + err : c[2](got), got);
  });
  return { pass: n, total: secCases.length + rng.length + clCases.length, bad: bad };
}

// ---- 批次 455（队列 #266）：i4／i4b／i4c 共用的那几手搬到模块级 ----
//     为什么搬：这三格各写一份「取回口径」正则（搬之前盘上 3 份字面量），`namedPages` 那一形还有一份 inline 副本；
//     住在闭包里时模块级的常挂对照喂不进去 —— 改坏它，尺面只会少几枚对象、不会自己红，与「判据被放宽」表现相同
//     却没有任何东西盯着（批次 454 上游那一族的续集，AGENTS §5「判据自指 = 永远绿的空尺」同一面）。
var ANCHOR_KEYS = [
  ['门面', /git show main:README\.md|main:README\.md|门面/],
  ['预览发布页', /release-notes-preview\.md|预览发布页|预览页|预览\s*release/i],
  ['正式版说明', /release-notes-1\.\d+\.\d+\.md|正式版说明|正式版那一页/],
  ['说明书', /docs\/manual\.html|说明书/]
];
// 门面那一页是 markdown 混 HTML：`<b>…</b>` 会夹在句子中间，比之前两侧同口径先剥夹排再比。
function wsOf(s) { return String(s || '').replace(/\s+/g, ''); }   // 门面那一行是折行的，比之前两侧都去空白
function anchorNorm(s) { return wsOf(s).replace(/<[^>]+>/g, ''); }
// 「取回口径」那一枚尾巴：三处调用点共用一份源串（§2 第 18 条「同一件事有三个来源，比较前必须先收敛成一种写法」——
// 这里是同一枚正则有三份字面量）。无 g 标志，所以 `.match()` 不会带走 lastIndex 状态。
var DW_TAIL_RE_SRC = '取回口径[^\\n]{0,90}';
var DW_TAIL_RE = new RegExp(DW_TAIL_RE_SRC);
function dwTail(text) {
  var m = String(text === undefined || text === null ? '' : text).match(DW_TAIL_RE);
  return m ? m[0] : '';
}
function namedPages(text) {
  return ANCHOR_KEYS.filter(function (k) { return k[1].test(String(text || '')); }).map(function (k) { return k[0]; });
}
// 射程判定收成一手：`<` 的补集。`Number(undefined)` 是 NaN，比较恒 false ⇒ 读不出永远不算「在射程内」（§2 #12）。
function anchorJudged(no, from) { return Number(no) >= Number(from); }
// 数子串出现次数 —— 「同一枚字面量盘上有几份」这一维得能从外面喂合成文本测，否则它只能住在闭包里读真源码。
function countHits(haystack, needle) {
  var h = String(haystack || ''), n = String(needle || ''), c = 0, at = 0;
  if (!n) return -1;                       // 空针单独一格，⛔ 不许读成「一份都没有」
  for (;;) { var i = h.indexOf(n, at); if (i < 0) return c; c++; at = i + n.length; }
}
// 常挂对照的格数下限 —— **钉到实跑**（口径同 5389／5923 那两枚「实测 N 格，删任何一格对照都当场红」）：批次 457 把「留余量」那一形收回这一枚 —— 现量 **28** 格（`anchorScanTest` 段内 `cell('` 那一形 28 发）。
//   ⚠️ 批次 455 立它时写 18 而尺面已印 28 —— 同一族；加格要同时把这枚数改上去。
var ANCHOR_SCAN_CELLS_MIN = 28;
// 常挂对照（纯内存，⛔ 起 git、⛔ 读盘）：钉的是「尺还找不找得到对象」这一维，不是实跑枚数。
function anchorScanTest() {
  var keysBefore = ANCHOR_KEYS.map(function (k) { return k[0]; }).join('|');
  var out = [];
  function cell(name, ok) { out.push({ name: name, ok: !!ok }); }
  function only(list) { return list.length === 1 ? list[0] : '#' + list.length; }
  var tail = dwTail('逐字取回（取回口径：git show main:README.md 那一句）');
  cell('dwTail 认得那一句', tail.indexOf('取回口径') === 0);
  cell('dwTail 没声明时给空串', dwTail('不用补（本轮没改用户看得见的任何一页）') === '');
  cell('dwTail 尾巴不越过上界', dwTail('取回口径' + 'x'.repeat(200)).length <= 4 + 90);
  cell('dwTail 至少带上后随一字', dwTail('取回口径a').length === 5);
  cell('dwTail 不吃换行', dwTail('取回口径甲\n乙丙').indexOf('乙丙') < 0);
  cell('dwTail 对 null 与 undefined 都给空串', dwTail(null) === '' && dwTail(undefined) === '');
  cell('dwTail 源串锚在开头', DW_TAIL_RE_SRC.indexOf('取回口径') === 0);
  cell('namedPages 认门面', only(namedPages('门面')) === '门面');
  cell('namedPages 认 main:README.md', only(namedPages('main:README.md')) === '门面');
  cell('namedPages 认预览页', only(namedPages('预览页')) === '预览发布页');
  cell('namedPages 大小写只对预览那一支生效', only(namedPages('预览 RELEASE')) === '预览发布页' &&
       namedPages('MAIN:README.MD').length === 0);
  cell('namedPages 认正式版那一页', only(namedPages('正式版那一页')) === '正式版说明');
  cell('namedPages 认文件名形的正式版说明', only(namedPages('release-notes-1.3.3.md')) === '正式版说明');
  cell('namedPages 认说明书', only(namedPages('docs/manual.html')) === '说明书');
  cell('namedPages 两份同现要报得出歧义', namedPages('门面与说明书').length === 2);
  cell('namedPages 对空串给 0 份', namedPages('').length === 0);
  cell('anchorNorm 剥夹排又去空白', anchorNorm('<b>门 面</b>那一页') === '门面那一页');
  cell('anchorNorm 对 null 给空串', anchorNorm(null) === '');
  cell('wsOf 只去空白不剥标签', wsOf(' a \n\tb ') === 'ab');
  cell('anchorJudged 下界含自身', anchorJudged(445, 445) === true);
  cell('anchorJudged 射程外为假', anchorJudged(444, 445) === false);
  cell('anchorJudged 吃字符串同形', anchorJudged('446', 445) === true);
  cell('anchorJudged 读不出不算在射程内', anchorJudged(undefined, 445) === false && anchorJudged('', 445) === false);
  cell('countHits 数得出两份', countHits('甲取回口径乙取回口径丙', '取回口径') === 2);
  cell('countHits 一处都没有给 0', countHits('甲乙丙', '取回口径') === 0);
  cell('countHits 空针单独成格', countHits('甲乙', '') === -1);
  cell('countHits 按针长推进不重叠', countHits('aaaa', 'aa') === 2);
  cell('锚名集合还是那四枚', keysBefore === '门面|预览发布页|正式版说明|说明书');
  var pass = out.filter(function (c) { return c.ok; }).length;
  return {
    total: out.length, pass: pass,
    bad: out.filter(function (c) { return !c.ok; }).map(function (c) { return c.name; }),
    untouched: keysBefore === ANCHOR_KEYS.map(function (k) { return k[0]; }).join('|')
  };
}

/* ---- 批次 456（队列 #267）：门面尺寸史「读不回」那几支搬到模块级，另挂常挂对照 ----
       补这一族的理由来自批次 455 的注入取证（`.workbuddy/t455-rev2-1fd1c8df.py`）：让 `git log` **真**读不回是红的，
       可把**读不回那四支自己的代码**改坏（丢 `histWhy`／空史却把 `histCells` 报成非零／`unreadable` 改成 `good`／
       覆盖率那支吞掉 `histWhy`）四发退出码都是 **0**、尺面逐字一致 —— 正常盘况下那几支永远走不到，
       于是从来没有东西从外面喂过它们。⚠️ `读不回会红` 不等于 `读不回的代码改坏会红`（台账见批次 455／456）。
       ⛔ 拿「实跑可判枚数」当分母（那一枚每轮都涨 = 自指尺，批次 454 立的那条）；本族只钉下面那枚地板。*/

/* `git log --format=%H<TAB>%ad --date=short main -- README.md` 的文本 → 史的行。
   从 `facadeSizeHist` **原样**搬上来（`indexOf('\t')` 那一手遇到没有 tab 的行会切出畸形行、不会跳过它 ——
   那是既有行为，本轮只把它变成「能从外面喂」；要改判据得单独一轮并配对照，⛔ 顺手改）。 */
function facadeHistRows(logText) {
  return String(logText).split('\n').filter(Boolean).map(function (l) {
    var k = l.indexOf('\t');
    return { full: l.slice(0, k), sha: l.slice(0, k).slice(0, 7), date: l.slice(k + 1).trim(), bytes: -1, lines: undefined };
  });
}

// 喂给 `cat-file --batch-check` 的那一串：一行一枚 `<sha>:README.md`，末尾带换行（照批次 456 之前的写法）。
function histBatchInput(rows) {
  return rows.map(function (r) { return r.full + ':README.md'; }).join('\n') + '\n';
}

/* `cat-file --batch-check` 的文本 → 每行一枚字节数（同样原样搬：只按**位置**配对，⛔ 拿 sha 反查）。
   「<sha>:README.md missing」是史里一枚**合法空版本**（删过又恢复的页常见），算取回、字节记 0；
   别的形状进 `stray`。返回 `{got, stray}` 两枚，调用侧据此判「读全之前不许拿来比」。 */
function facadeHistBytes(batchText, rows) {
  var out = String(batchText === null || batchText === undefined ? '' : batchText).split('\n');
  var got = 0, stray = 0;
  for (var i = 0; i < rows.length; i++) {
    var ln = String(out[i] || '').replace(/\r$/, '').trim();
    var sm = ln.match(/^([0-9a-f]{40}) blob (\d+)$/);
    if (sm) { rows[i].bytes = Number(sm[2]); got++; }
    else if (ln === rows[i].full + ':README.md missing') { rows[i].bytes = 0; got++; }
    else stray++;
  }
  return { got: got, stray: stray };
}

/* 尺寸史的**判据本体**：吃两枚「跑 git」的回调，IO 一根都不碰（所以常挂对照能把五态各喂一遍）。
   五态各占一格（§2 #12）：`ok`／`log-unreadable`／`no-commits`／`batch-unreadable`／`partial`。
   失败态一律 `rows` 空表、`cells` 0、`why` 非空，且 ⛔ 在 log 那一发就没读回来时去跑 batch-check。
   `partial` 那态回空表而不是半张史 —— 读全之前拿去比，比出来的是「门面从来没这么大」那句假话。 */
function facadeHistBuild(runLog, runBatch) {
  var lg = runLog();
  if (lg === null || lg === undefined) {
    return { state: 'log-unreadable', rows: [], cells: 0, why: 'git log main -- README.md 读不回' };
  }
  var rows = facadeHistRows(lg);
  if (!rows.length) {
    return { state: 'no-commits', rows: [], cells: 0, why: 'main 上 README.md 一发动过提交都没有' };
  }
  var b = runBatch(histBatchInput(rows));
  if (!b || b.text === null || b.text === undefined) {
    return { state: 'batch-unreadable', rows: [], cells: 0, why: (b && b.why) || 'cat-file --batch-check 读不回' };
  }
  var c = facadeHistBytes(b.text, rows);
  if (c.stray || c.got !== rows.length) {
    return { state: 'partial', rows: [], cells: 0,
      why: '门面尺寸史只取回 ' + c.got + '／' + rows.length + ' 发' +
        (c.stray ? '（' + c.stray + ' 发两种口径都对不上）' : '') + '（读全之前不许拿来比）' };
  }
  return { state: 'ok', rows: rows, cells: rows.length, why: '' };
}

/* 行数只能取本体量（`git show`），把「读不回 = -1」那一手收成纯函数，IO 与缓存留在调用侧。
   ⛔ 把读不回算成 0 行 —— 0 行是一枚真·空文件，与「没取回来」是两件事（§2 #12）。 */
function facadeRowLines(body) { return body === null ? -1 : (body.match(/\n/g) || []).length; }

/* 数字维那一格的判定顺序（批次 444 立的规矩，原话在批次 452 落尺那一版）：**没日期先占格**，
   史读不读得回不该把 `nodate` 那一格盖掉 —— 所以 `histOf` 是**惰性**的，`nodate` 那一支一次都不许调它。 */
function numVerdict(bytes, lines2, secDate, named, histOf, histWhyOf, lineOf) {
  if (!secDate) return { state: 'nodate' };
  var rows = histOf();
  if (rows && rows.length) return sizeJudge(bytes, lines2, secDate, named, rows, lineOf);
  // 史没建起来时那一句要说**为什么**（`facadeHistBuild` 记的 why），比 sizeJudge 那句通用话有用 ——
  // 这一格留在判据尾巴上，纯函数那半边只说「零发」，两侧各自占格、不合并。
  return { state: 'unreadable', why: histWhyOf() || '门面尺寸史没建起来' };
}

// 常挂对照的格数下限 —— **钉到实跑**（口径同 5389／5923 那两枚「实测 N 格，删任何一格对照都当场红」）：批次 457 把「留余量」那一形收回这一枚 —— 现量 **32** 格（五族 7／6／11／5／3）。
//   批次 456 曾按「整族被删还剩几格」推出 30 留余量 —— 那一形挡得住删一整族（3 格），挡不住删**单格**
//   （31 ≥ 30 照样绿）。本轮把盘上 15 处地板逐枚对账（`.workbuddy/t457-survey-1fd1c8df.py` + 逐工具真跑 selftest）：
//   外部工具那几枚当场 == 实跑（8／12／16／19／20／37），只有批次 454／455／456 立的三枚低于实跑，
//   而 sw-loaded-rev（12 vs 22）与 check-concurrency（20 vs 109）证明「留余量」那句注释本身就是衰减机制
//   ⇒ 家规只有一形。⛔ 抄隔壁的数，也 ⛔ 再拿「结构推导」给自己留余量。
//   ⚠️ 钉到实跑仍挡不住「把 `pass !== total` 改成恒真」那一形 —— 那一形归对照本体＋purity 名单管（批次 456 注入 8 发全红为证）。
var FACADE_HIST_CELLS_MIN = 32;

/* 门面尺寸史上游的常挂对照（批次 456，队列 #267）—— **纯内存**：喂合成的 git 文本与合成的「跑 git」回调，
   ⛔ 起 git、⛔ 读盘、⛔ 写台账。它钉的正是批次 455 注入取证里那四形「改坏了尺面不红」的代码本体。 */
function facadeHistTest() {
  var out = [];
  var A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';   // 40 位全 sha 夹具（同 `i4dSelfTest` 那一族的写法）
  var B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  function cell(name, ok) { out.push({ name: name, ok: !!ok }); }
  // ---- 一、log 文本 → 行 ----
  var two = A + '\t2026-12-20\r\n' + B + '\t2026-12-19 \r\n';          // 造 CRLF 与日期尾空格：都该被吃掉
  var r2 = facadeHistRows(two);
  cell('两发历史 → 两行且顺序不变（新在前）', r2.length === 2 && r2[0].full === A && r2[1].full === B);
  cell('sha 短写取前 7 位', r2[0].sha === A.slice(0, 7) && r2[1].sha === B.slice(0, 7));
  cell('日期尾空格与行尾 CR 都 trim 掉', r2[0].date === '2026-12-20' && r2[1].date === '2026-12-19');
  cell('空行不进史', facadeHistRows(A + '\t2026-12-20\n\n\n').length === 1);
  cell('没 tab 的那一行仍产行（既有行为钉住，⛔ 悄悄改成跳过）',
    (function () { var v = facadeHistRows('no-tab-line\n'); return v.length === 1 && v[0].full === 'no-tab-lin'; })());
  cell('空文本 → 零行（不等于读不回，那一格在 build 里）', facadeHistRows('').length === 0);
  cell('行的初值：bytes 未测是 -1、lines 是 undefined',
    r2[0].bytes === -1 && r2[0].lines === undefined);
  // ---- 二、batch-check 文本 → 字节 ----
  var rows2 = facadeHistRows(A + '\t2026-12-20\n' + B + '\t2026-12-19\n');
  cell('两发应答对位全认 → got=2／stray=0 且字节填上',
    (function () { var c = facadeHistBytes(A + ' blob 65525\r\n' + B + ' blob 65526\n', rows2);
      return c.got === 2 && !c.stray && rows2[0].bytes === 65525 && rows2[1].bytes === 65526; })());
  var rowsM = facadeHistRows(A + '\t2026-12-20\n');
  cell('原样回显的 `<sha>:README.md missing` 算取回且字节记 0（合法空版本）',
    (function () { var c = facadeHistBytes(A + ':README.md missing\n', rowsM);
      return c.got === 1 && !c.stray && rowsM[0].bytes === 0; })());
  var rowsX = facadeHistRows(A + '\t2026-12-20\n' + B + '\t2026-12-19\n');
  cell('应答行**只按位置**配对：sha 与史那一枚不符的 blob 行照样算取回（既有行为钉住，⛔ 悄悄改成 sha 反查 —— 翻案另立一轮）',
    (function () { var c = facadeHistBytes(B + ' blob 111\n' + B + ' blob 222\n', rowsX);
      return c.got === 2 && !c.stray && rowsX[0].bytes === 111 && rowsX[1].bytes === 222; })());
  var rowsS = facadeHistRows(A + '\t2026-12-20\n' + B + '\t2026-12-19\n');
  cell('应答只回一半 → got=1／stray=1（覆盖率那一支的分子分母都在）',
    (function () { var c = facadeHistBytes(A + ' blob 77\n', rowsS); return c.got === 1 && c.stray === 1; })());
  var rowsE = facadeHistRows(A + '\t2026-12-20\n');
  cell('空应答 → got=0 且全部进 stray，⛔ 读成「史里就是零发」',
    (function () { var c = facadeHistBytes('', rowsE); return c.got === 0 && c.stray === 1; })());
  var rowsT = facadeHistRows(A + '\t2026-12-20\n');
  cell('应答尾部多出的行不进判据（按行号配对，⛔ 拿应答行数当史长）',
    (function () { var c = facadeHistBytes(A + ' blob 88\nzzzz blob 99\n', rowsT); return c.got === 1 && !c.stray; })());
  // ---- 三、五态判据本体 ----
  var ranBatch = 0;
  function noBatch() { ranBatch++; return { text: '' }; }
  var lgNull = { log: null, batchTxt: null };
  var stNull = facadeHistBuild(function () { return lgNull.log; }, function () { return { text: null, why: '起不来：假错' }; });
  cell('log 读不回 → log-unreadable／rows 空／cells 0',
    stNull.state === 'log-unreadable' && !stNull.rows.length && stNull.cells === 0);
  cell('log 读不回时 batch-check 一次都不跑（省一发，也不给失败态编数）',
    (function () { var n0 = ranBatch;
      facadeHistBuild(function () { return null; }, noBatch); return ranBatch === n0; })());
  cell('log 读不回也要带 why（M10a 那一形：丢掉 histWhy 从此结构上不可能）',
    !!stNull.why && stNull.why === 'git log main -- README.md 读不回');
  var stEmpty = facadeHistBuild(function () { return ''; }, function () { return { text: '' }; });
  cell('log 读得回但零发 → no-commits（与读不回不同格）且 cells 0',
    stEmpty.state === 'no-commits' && stEmpty.cells === 0 && !!stEmpty.why);
  cell('零发那一态同样不跑 batch-check',
    (function () { var n0 = ranBatch;
      facadeHistBuild(function () { return ''; }, noBatch); return ranBatch === n0; })());
  var stBatch = facadeHistBuild(function () { return A + '\t2026-12-20\n'; },
    function () { return { text: null, why: 'cat-file --batch-check 读不回（退出码 128：boom）' }; });
  cell('batch 读不回 → batch-unreadable 且 why 原样透传（M10e 那一形）',
    stBatch.state === 'batch-unreadable' && stBatch.why.indexOf('退出码 128') > 0 && !stBatch.rows.length);
  var stHalf = facadeHistBuild(function () { return A + '\t2026-12-20\n' + B + '\t2026-12-19\n'; },
    function (inp) { return { text: A + ' blob 65525\n' }; });
  cell('只取回一半 → partial 且 why 写了 1／2 两枚数',
    stHalf.state === 'partial' && stHalf.why.indexOf('1／2') > 0 && stHalf.why.indexOf('读全之前') > 0);
  cell('partial 态回**空表**（半张史不许拿去比 —— 比出来的是假话）', !stHalf.rows.length && stHalf.cells === 0);
  var stOk = facadeHistBuild(function () { return A + '\t2026-12-20\n' + B + '\t2026-12-19\n'; },
    function (inp) { return { text: A + ' blob 65525\n' + B + ' blob 65524\n' }; });
  cell('读全 → ok／rows 两发／cells 2／why 空串',
    stOk.state === 'ok' && stOk.rows.length === 2 && stOk.cells === 2 && stOk.why === '');
  cell('喂进去的 input 就是 `<sha>:README.md` 一行一枚（batch-check 的口径）',
    (function () { var seen = '';
      facadeHistBuild(function () { return A + '\t2026-12-20\n' + B + '\t2026-12-19\n'; },
        function (inp) { seen = inp; return { text: '' }; });
      return seen === A + ':README.md\n' + B + ':README.md\n'; })());
  cell('四种失败态每种的 why 都非空（⛔ 有一态只说「读不出」却不给原因）',
    [stNull, stEmpty, stBatch, stHalf].every(function (v) { return !!v.why; }));
  // ---- 四、数字维那一格的判定顺序 ----
  var histCalls = 0;
  var vNd = numVerdict(65525, 753, '', [], function () { histCalls++; return []; }, function () { return ''; },
    function () { return -1; });
  cell('没日期 → nodate 且史一次都没被建（惰性那一手在承重）', vNd.state === 'nodate' && histCalls === 0);
  var vUn = numVerdict(65525, 753, '2026-12-20', [], function () { return []; },
    function () { return 'git log main -- README.md 读不回'; }, function () { return -1; });
  cell('史空 + 有 why → unreadable 且透传那句原因（M10c 那一形：改坏它现在会红）',
    vUn.state === 'unreadable' && vUn.why === 'git log main -- README.md 读不回');
  var vUn2 = numVerdict(65525, 753, '2026-12-20', [], function () { return []; }, function () { return ''; },
    function () { return -1; });
  cell('史空 + 没 why → unreadable 但要说那句通用话，⛔ 报空串',
    vUn2.state === 'unreadable' && vUn2.why === '门面尺寸史没建起来');
  var vGood = numVerdict(65525, 753, '2026-12-20', [],
    function () { return [{ full: A, sha: A.slice(0, 7), date: '2026-12-20', bytes: 65525, lines: 753 }]; },
    function () { return ''; }, function (r) { return r.lines; });
  cell('有史且当天对得上 → 走 sizeJudge 那一手（读数是 good，不是 unreadable）',
    vGood.state === 'good' && vGood.at && vGood.at.full === A);
  var vNever = numVerdict(99999, 753, '2026-12-20', [],
    function () { return [{ full: A, sha: A.slice(0, 7), date: '2026-12-20', bytes: 65525, lines: 753 }]; },
    function () { return ''; }, function (r) { return r.lines; });
  cell('有史但对不上 → 交回 sizeJudge 的那个态（never），⛔ 被尾巴改写成 unreadable',
    vNever.state === 'never' && vNever.total === 1);
  // ---- 五、行数那一手 ----
  cell('本体读不回 → -1（⛔ 塌成 0 行）', facadeRowLines(null) === -1);
  cell('空文件 → 0 行（真·零与读不回是两格）', facadeRowLines('') === 0);
  cell('两枚换行 → 2 行', facadeRowLines('甲\n乙\n丙') === 2);
  var pass = out.filter(function (c) { return c.ok; }).length;
  return {
    total: out.length, pass: pass,
    bad: out.filter(function (c) { return !c.ok; }).map(function (c) { return c.name; }),
    noBatchProof: ranBatch
  };
}

// ---------------------------------------------------------------------------
function checkChannelGate() {
  var bad = [];
  var cells = null;

  // ---- a. 闸自带的逐格对照 ----
  var CELLS_MIN = 20;
  if (!exists('tools/channel-gate.js')) {
    fail('实验支线的发布闸真源不存在：tools/channel-gate.js（AGENTS §3.8 那条规矩落不到命令上）');
    return;
  }
  var gatePath = path.join(__dirname, 'channel-gate.js');
  var gOut = '';
  var gStatus = null;
  var gErr = null;
  for (var attempt = 0; attempt < 2; attempt++) {
    var gr = spawnSync(process.execPath, [gatePath, '--selftest'], { encoding: 'utf8', timeout: 30000 });
    gErr = gr.error || null;
    gOut = String(gr.stdout || '') + String(gr.stderr || '');
    gStatus = gr.status;
    if (!gr.error || gr.error.code === 'ETIMEDOUT') break;   // 只有"起不来"值得重试
  }
  if (gErr) {
    bad.push('通道闸的逐格自证没跑成' + (gErr.code === 'ETIMEDOUT' ? '（30 秒没返回）' : '（已重试一次）') +
      '：' + String(gErr));
  } else {
    var gm = gOut.match(/自检：(\d+)\s*\/\s*(\d+)\s*格通过/);
    if (gStatus !== 0 || !gm) {
      bad.push('通道闸自证退出码 ' + gStatus + '，或那句「自检：N / M 格通过」根本没打印（末行=' +
        JSON.stringify(gOut.trim().split(/\r?\n/).pop()) + '）—— 读不出当失败，不当通过');
    } else if (Number(gm[1]) !== Number(gm[2])) {
      bad.push('通道闸自证自己报了 ' + gm[1] + ' / ' + gm[2] + ' 两数不等，却退出 ' + gStatus +
        ' —— 有格没过还被当成通过');
    } else if (Number(gm[2]) > CELLS_MIN) {
      bad.push('通道闸对照' + '的地板比实跑松了 ' + (Number(gm[2]) - CELLS_MIN) + ' 格（下限 ' + CELLS_MIN + '，实跑 ' + gm[2] +
        '）—— 工具加了格子没人回来钉地板，那几格余量就是「删掉的那格不会自己喊」的藏身处（批次 458 把第 34 项那一族的「钉到实跑」推广到外工具 selftest，口径同 5389／5923）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    } else if (Number(gm[2]) < CELLS_MIN) {
      bad.push('通道闸对照格数从下限 ' + CELLS_MIN + ' 掉到 ' + gm[2] + ' —— 删掉的那格不会自己喊，' +
        '少一格「放行」的对照，闸把正式版一起挡死也照样绿');
    } else {
      cells = Number(gm[2]);
    }
  }

  // ---- b + c + d. 发版工具那几半（先剥注释：头部大段散文写着 release / replace-asset，拿原文数就是把散文当调用） ----
  var relCode = stripComments(read('tools/github-release.js'));
  // ---- 进包脏闸那份名单必须纯 ASCII（队列 #201 裁下的第二把尺）----
  //
  // 那道「进包的那批文件不许有未提交改动」的闸**故意不带** quote-off（理由写在它自己那一页），
  // 而这份安全完全建立在「名单按构造是纯 ASCII」上。名单一旦被塞进一枚中文／带空格的名，
  // git 会把它打成八进制转义，于是那枚文件真被改脏时闸看不见 —— 而且照样全绿。
  // 所以钉的是**前提**：名单非空、每一枚纯 ASCII。读不出单独占一格（§2 #12）。
  var packBlock = relCode.match(/var PACKAGED_FOR_DIRTY_CHECK = \[[\s\S]*?\];/);
  if (!packBlock) {
    bad.push('tools/github-release.js 里找不到 PACKAGED_FOR_DIRTY_CHECK 声明 —— 那道脏闸的名单读不出来，' +
      '「它故意不带 quote-off 所以安全」这条前提就没有基准可比，单独红（读不出 ≠ 没问题）');
  } else {
    var packNames = packBlock[0].match(/'([^']*)'/g) || [];
    if (!packNames.length) {
      bad.push('PACKAGED_FOR_DIRTY_CHECK 一枚名字都没读出来 —— 空名单等于那道脏闸永远看不见任何改动，单独红');
    }
    var packBad = [];
    packNames.forEach(function (q) {
      var n = q.slice(1, -1);
      if (/[^\x20-\x7e]/.test(n)) packBad.push(n);
    });
    if (packBad.length) {
      bad.push('PACKAGED_FOR_DIRTY_CHECK 里有 ' + packBad.length + ' 枚不是纯 ASCII（' + packBad.join(' / ') + '）—— ' +
        '那道脏闸不带 quote-off，git 会把这一枚打成八进制转义，于是它真被改脏时闸看不见（漏报 + 假话）');
    }
  }
  if (relCode.indexOf("require('./channel-gate.js')") === -1) {
    bad.push("tools/github-release.js 没有 require 通道闸 —— 闸写着却没人问，等于还是那句「别跑这条命令」");
  }
  [['cmdRelease', 'release'], ['cmdReplaceAsset', 'replace-asset'], ['cmdPreview', 'preview']].forEach(function (pair) {
    var body = fnBodyAt(relCode, pair[0]);
    if (!body) { bad.push('发版工具里找不到 ' + pair[0] + ' 的函数体 —— 那一发没法确认它问了闸'); return; }
    var ask = body.indexOf("blockReasonForRepo('" + pair[1] + "')");
    if (ask === -1) {
      bad.push(pair[0] + ' 没问通道闸（' + pair[1] + '）—— 实验支线上这条命令会照样把包推上线');
    } else {
      var netAt = body.indexOf('await api(');
      if (netAt !== -1 && netAt < ask) {
        bad.push(pair[0] + ' 的闸问在**第一次联网之后** —— 前面的 GET 已经动过远端了，挡要挡在最前面');
      }
      if (body.indexOf('process.exitCode = 1') < ask) {
        bad.push(pair[0] + ' 挡下之后没有非零退出 —— 打印一句红字却回 0，链式命令会当成成功继续跑');
      }
    }
  });
  // 批次 431（队列 #192-A）：印刷记录闸同样接线三条上传路径 —— 形状与通道闸同款：
  // 问在第一次联网之前、挡下之后非零退出；cmdVerify 同样不许被挡（只读核验）。
  if (relCode.indexOf("require('./manual-pdf.js')") === -1) {
    bad.push("tools/github-release.js 没有 require manual-pdf.js —— 印刷记录闸拿不到写下记录的那份摘要口径（§2 #18）");
  }
  [['cmdRelease', 'release'], ['cmdReplaceAsset', 'replace-asset'], ['cmdPreview', 'preview']].forEach(function (pair) {
    var body = fnBodyAt(relCode, pair[0]);
    if (!body) return; // 函数体缺失上面通道闸那圈已经报过红，同一故障不叠第二条
    var pgAsk = body.indexOf('printGateBlockReason()');
    if (pgAsk === -1) {
      bad.push(pair[0] + ' 没问印刷记录闸 —— PDF 与印刷记录不配对时照样上传（队列 #192 那一族）');
    } else {
      var pgNet = body.indexOf('await api(');
      if (pgNet !== -1 && pgNet < pgAsk) {
        bad.push(pair[0] + ' 的印刷记录闸问在**第一次联网之后** —— 挡要挡在最前面');
      }
      // ⚠️ 必须从 pgAsk 起找：那函数体里通道闸先有一发 exitCode 行，取第一发会把
      //    通道闸当成印刷闸（§2 #22：日志名对上 ≠ 成因对上）
      if (body.indexOf('process.exitCode = 1', pgAsk) === -1) {
        bad.push(pair[0] + ' 的印刷记录闸挡下之后没有非零退出 —— 打印红字却回 0，链式命令会当成成功继续跑');
      }
    }
  });
  var verifyBody = fnBodyAt(relCode, 'cmdVerify');
  if (!verifyBody) {
    bad.push('发版工具里找不到 cmdVerify 的函数体 —— 「只读核验不许被挡」那一格没处可查');
  } else if (verifyBody.indexOf('blockReasonForRepo') !== -1) {
    bad.push('cmdVerify 被接进了通道闸 —— verify 是 §3.7 要求**发版必跑**的只读核验，' +
      '把它挡死就得到一条恒红的发版流程（会误报的守卫和没有守卫一样害人）');
  }
  // 批次 431：印刷记录闸也不许挡 verify —— 同一条理由（只读核验挡死＝恒红发版流程）
  if (verifyBody && verifyBody.indexOf('printGateBlockReason') !== -1) {
    bad.push('cmdVerify 被接进了印刷记录闸 —— verify 是只读核验，挡死它就得到一条恒红的发版流程');
  }
  // 批次 431：真跑 print-gate-selftest（不联网、不读令牌），格数从工具自己打印那行读回
  var pgCells = null;
  var pgRunErr = null;
  for (var pgAttempt = 0; pgAttempt < 2; pgAttempt++) {
    var pgr = spawnSync(process.execPath, [path.join(__dirname, 'github-release.js'), 'print-gate-selftest'],
      { encoding: 'utf8', timeout: 60000 });
    pgRunErr = pgr.error || null;
    if (!pgr.error || pgr.error.code === 'ETIMEDOUT') {
      if (pgr.status !== 0) {
        pgRunErr = new Error('退出码 ' + pgr.status + '，末行=' +
          JSON.stringify(String(pgr.stdout || '').trim().split(/\r?\n/).pop()));
      } else {
        var pgm = String(pgr.stdout || '').match(/自测通过（共 (\d+) 格）/);
        if (!pgm) pgRunErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' +
          JSON.stringify(String(pgr.stdout || '').trim().split(/\r?\n/).pop()));
        else pgCells = Number(pgm[1]);
      }
      break;
    }
  }
  var PRINT_GATE_SELF_MIN_CELLS = 14;   // 比较与红名那句同读这一枚（地板不许散在字符串里）
  if (pgRunErr) {
    bad.push('印刷记录闸的逐格自测没跑成或本身是红的：' + String(pgRunErr) +
      '\n      读不出当失败 —— 「九格不联网即可核对」这句话不能靠上一轮的绿灯续着');
  } else if (pgCells > PRINT_GATE_SELF_MIN_CELLS) {
    bad.push('印刷记录闸的地板比实跑松了 ' + (pgCells - PRINT_GATE_SELF_MIN_CELLS) + ' 格（下限 ' + PRINT_GATE_SELF_MIN_CELLS + '，实跑 ' + pgCells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
  } else if (pgCells < PRINT_GATE_SELF_MIN_CELLS) {
    bad.push('印刷记录闸只报了 ' + pgCells + ' 格（下限 ' + PRINT_GATE_SELF_MIN_CELLS + '）—— 有格被删时"全绿"就没有内容；' +
      '「读不出永不绿」「两成因不并格」「多处不一致不并格」三族尤其承重');
  }
  // 登记面：toolsReadme 不在本函数作用域里，就地读一份（口径同第 41 项 retry-selftest 那格）
  var pgReadme = exists('tools/README.md') ? read('tools/README.md') : '';
  if (!pgReadme) {
    bad.push('tools/README.md 读不出来 —— 印刷记录闸自测的登记面读不出单独红（§2 #12）');
  } else if (pgReadme.indexOf('print-gate-selftest') < 0) {
    bad.push('tools/README.md 没登记 `print-gate-selftest` 这个子命令 —— 出口没人知道，下一轮照样手比日志');
  }
  // d. 预览那一发的三条命门（名字、prerelease、发完回读）—— 任何一条漏了，线上都不会红
  var prevBody = fnBodyAt(relCode, 'cmdPreview');
  if (!prevBody) {
    bad.push('发版工具里没有 cmdPreview —— 用户要的「预览版可以下载」落不到命令上');
  } else {
    if (prevBody.indexOf("'omitone-preview.zip'") === -1 && relCode.indexOf("name: 'omitone-preview.zip'") === -1) {
      bad.push("预览那一发的附件名不是 omitone-preview.zip —— 一旦它与稳定通道的 omitone.zip 同名，" +
        'README 那条按名字取件的永久直链就会被实验版顶掉');
    }
    if (!/prerelease:\s*true/.test(prevBody)) {
      bad.push('预览那一发没写 prerelease:true —— /releases/latest 只认「非预发布」那一版，' +
        '漏这一个字段等于把预览版推成同学下载的官方版，而命令照样返回 200');
    }
    if (prevBody.indexOf('assertStableChannelIntact') === -1) {
      bad.push('cmdPreview 发布完没有回读自证 —— 「prerelease 写没写对」不能靠我记得，得从线上读回来');
    }
  }
  var intactBody = fnBodyAt(relCode, 'assertStableChannelIntact');
  if (!intactBody) {
    bad.push('发版工具里找不到 assertStableChannelIntact 的函数体 —— 那一发「直链没被抢走」的自证没处可查');
  } else if (intactBody.indexOf('/releases/latest') === -1) {
    bad.push('assertStableChannelIntact 没有问 /releases/latest —— 预览口会不会顶掉正式版，只有读它才知道');
  } else if (intactBody.indexOf('STABLE_ONLY_NAMES') === -1) {
    bad.push('assertStableChannelIntact 没有比附件名交集（STABLE_ONLY_NAMES）—— 两个通道共用名字是最贵的那一种漏');
  }

  // ---- e. 门面只养一份，且养在 main ----
  //     用户口径 2026-11-20（原话「树枝那边的 readme 那些什么东西，一切都是为了 AI 做事服务，
  //     不需要考虑人类阅读之类的，稳定版是我们的门面，那边才需要考虑写好 readme 那些」）：
  //     **门面归 main，支线那一份是工作笔记。** 两侧各查各的形状，因为两种错法都不报错：
  //       · 稳定页缺预览入口 → 同学从默认页看不见预览口，只能靠人来问（上一轮的事故）；
  //       · 支线又抄一份门面 → 两份各自漂移，并回 main 时**这一份覆盖那一份**，
  //         改了半天人类向文案改在草稿上，默认页一个字没动（同一族的第二次，方向相反）。
  //     通道判定继续用闸那一把尺（不在这里再写一遍 /experimental/，AGENTS §2 #18）。
  var gate = require('./channel-gate.js');
  var isExp = gate.isExperimental(gate.readChannelNames().version_name);
  var readme = read('README.md');
  var manual = exists('docs/manual.html') ? read('docs/manual.html') : '';
  var PREVIEW_LINK = 'releases/download/preview/omitone-preview.zip';
  var BRANCH_ONLY = '只有切到这一条分支才看得见';
  var POINTER = '这一页是支线的工作笔记';
  var hasPreviewLink = readme.indexOf(PREVIEW_LINK) >= 0;
  if (isExp) {
    if (!readme || readme.indexOf(POINTER) === -1) {
      bad.push('支线那份 README 没有「' + POINTER + '」这句指针 —— 下一轮接手的人和 AI 都会以为' +
        '人类向文案改在这里，实际上门面在 main（用户 2026-11-20：这一支的文档只为做事服务）');
    }
    if (hasPreviewLink) {
      bad.push('支线那份 README 又抄了一遍门面的预览入口（' + PREVIEW_LINK + '）—— ' +
        '两份门面必然分叉，并回 main 时是这一份覆盖那一份；入口只写在 main 那一页');
    }
  }
  // ---- g. 先把门面那一页取回来（facadeReadme，与第 5c 项预览附件名那一格共用同一把尺）----
  //     ⚠️ 在支线上，工作树那份是工作笔记，**不是**给人看的那一页 —— 门面那几格若读工作树，
  //     在支线上测的是草稿本，main 缺入口照样绿（这一轮之前就是这样，用户报的正是这一族）。
  //     反过来在稳定线上，门面就是工作树这一份，**不许**改去读 `git show main:` 的 HEAD ——
  //     那样未提交的门面改动会量不到，是一条只会读旧账的尺。
  //     所以：facade 的来源按通道分边；支线上这一发读不出**单独占一格**（§2 #12）。
  var facadeRes = facadeReadme(isExp);
  var facade = facadeRes.text;                      // 支线上取不回来时是 null，下面整段跳过
  var facadeFrom = facadeRes.from;
  if (isExp && !facade) {
    bad.push('读不出门面那一页 main:README.md（' + facadeRes.why + '）—— 支线上门面那几格**读不出就是没落实**，' +
      '不许当成通过；也别去怀疑 main 上没有实验版入口，先修这一发的读取');
  } else if (isExp && facade === readme) {
    bad.push('门面（main:README.md）与支线工作树那份**逐字节相同** —— 这一格读的是工作树还是 main 就分不清了，' +
      '而两份一样意味着门面还没跟草稿分开（工作树那份顶部该是指针那一句，不是第二份门面）');
  }

  // e2a 门面必须真的带着预览入口 —— 这一格是整条链的落点：包发出去了、命令与闸都对，
  //     只有门面缺这一句时，同学看不见 = 预览口等于不存在，而且**没有任何别的东西会红**。
  var facadeFrozen = !!(facade && facade.indexOf('实验版已冻结') >= 0 && facade.indexOf('不提供下载渠道') >= 0);
  if (facade && facade.indexOf(PREVIEW_LINK) === -1 && !facadeFrozen) {
    bad.push('门面（' + facadeFrom + '）里没有实验版入口 ' + PREVIEW_LINK + '，也没有「实验版已冻结 / 不提供下载渠道」的说明 —— ' +
      '同学只会看默认那一页，两种状态都说不清');
  }
  if (facade && facadeFrozen && facade.indexOf(PREVIEW_LINK) >= 0) {
    bad.push('门面（' + facadeFrom + '）已经写明「实验版已冻结 / 不提供下载渠道」，却还留着预览直链 ' + PREVIEW_LINK + ' —— ' +
      '文字和入口互相打脸，读者仍会去装实验版');
  }

  // e2 门面那几行里的**链接地址**不许撞稳定通道 —— 只比 URL，不比整行散文，
  //    否则「退回正式版就重装 omitone.zip」这种正常说明会被报成越界（会误报的守卫和没有守卫一样害人）
  var leaked = [];
  if (facade) {
    facade.split(/\r?\n/).forEach(function (l) {
      if (l.indexOf('预览') === -1) return;
      var urls = String(l).match(/https?:\/\/[^\s)\]]+/g) || [];
      urls.forEach(function (u) {
        if (u.indexOf('/releases/latest') >= 0 || /\/omitone\.zip$/.test(u)) leaked.push(u);
      });
    });
  }
  if (leaked.length) {
    bad.push('门面（' + facadeFrom + '）实验版那几行里出现了稳定通道的地址（' + leaked.length + ' 条，第一条=' +
      JSON.stringify(leaked[0]) + '）—— 两个通道共用名字，' +
      'README 那条按名字取件的永久直链迟早被预览包顶掉（1.2.9 那次同形）');
  }
  if (facade && facade.indexOf('不提供直接下载') >= 0) {
    bad.push('门面（' + facadeFrom + '）里还有那句「不提供直接下载」—— 那是 2026-11-19 的旧口径' +
      '（当时预览口还没有）。现在实验版有预览下载口，这句会把人挡在能下载的那一步外面');
  }
  if (facade && facade.indexOf(BRANCH_ONLY) >= 0) {
    bad.push('门面（' + facadeFrom + '）还写着「' + BRANCH_ONLY + '」—— 那正是把门面放到支线工作树上的那版说法。' +
      '门面归 main，这一支只是草稿；留着这句，读默认页的人会以为预览口压根不存在');
  }
  // e3 说明书那一格只在**发预览包的这条线**上承重：预览那份 pdf 由这条线构建。
  //    稳定线的 pdf 描述的是 1.3.0 正式版，等转正时这条线那份并回去，天然带上这一格 ——
  //    把它写成通道无关，就会在 main 上得到一条恒红、只能靠放宽判据消掉的守卫。
  if (isExp && (!manual || manual.indexOf('预览版下载') === -1)) {
    bad.push('支线说明书没教「预览版下载」这一格 —— 预览版的 pdf 就是从这条线出的，' +
      '照着那份 pdf 装机的人只看得到正式版那一步，实验版那一条他根本不知道能装');
  }

  // ---- f. AGENTS 那条规矩指着这份真源 ----
  var agents = read('AGENTS.md');
  if (agents.indexOf('tools/channel-gate.js') === -1) {
    bad.push('AGENTS.md §3.8 没把 tools/channel-gate.js 写成真源 —— 下一轮接手的人只会去找那句文字规矩');
  }

  // ---- h. 文档手抄的「闸自带 N 格」对着闸实测格数逐处比 ----
  //     尺的形状照 §2 #21：**只认「闸自带 …数字… 格」这一族写法**（数字必须紧跟在那三个字之后），
  //     于是 CHANGELOG 里那句「那个 **20 格**（闸自带对照格数）手抄在 AGENTS §3.8 与 HANDOVER」天然出界 ——
  //     数字写在前面就匹配不到，不用给历史句贴豁免标记，也不用把尺放宽（§3.7：CHANGELOG 的历史数按史实不回改）。
  //     每处命中都必须等于 a 格跑 selftest 读回来的 cells；一处都扫不到单独报红，别打印通过。
  var DOC_CELLS_FILES = ['AGENTS.md', 'HANDOVER.md', 'tools/README.md'];
  var docHits = [], docWrong = [];
  DOC_CELLS_FILES.forEach(function (f) {
    if (!exists(f)) { docWrong.push(f + ' 读不到文件'); return; }
    var re = /闸自带(?:的)?\s*\**\s*(\d+)\s*格/g;
    var m;
    while ((m = re.exec(read(f)))) {
      docHits.push(f + '(' + m[1] + ')');
      if (cells !== null && Number(m[1]) !== cells) docWrong.push(f + ' 写 ' + m[1] + ' 格');
    }
  });
  if (docHits.length === 0) {
    bad.push('AGENTS.md / HANDOVER.md / tools/README.md 三处里一处「闸自带 N 格」都没扫到（闸实测 ' + cells +
      ' 格）—— 命中 0 不是通过：那句手抄被整句改写掉，就等于从此没有任何东西要求人核这个数；' +
      '上一版 AGENTS 与 HANDOVER 一起停在「15 格」三个批次，正因为没人读过这两处');
  } else if (docWrong.length) {
    bad.push('文档手抄的闸格数与闸自己报回来的不等（闸实测 ' + cells + ' 格，扫到 ' + docHits.length +
      ' 处：' + docHits.join('、') + '）—— 断在：' + docWrong.join('；') +
      '。改的永远是文档那几处，不是 CELLS_MIN、也不是闸里的对照格数（AGENTS §3「行为改了而文档没改，' +
      '是这一族唯一的失败形状」）');
  }

  // ---- i. 预览版逐轮登记：每一轮都要在 CHANGELOG 自己那一节里对门面表态 ----
  //     ⚠️ 判据的形状照 §2 #21：断的是**这一轮自己写下的那一行**，不是门面里有没有某句话 ——
  //     门面是散文，"字样在不在"那种尺会在下一轮改写措辞时静默失效；而"每轮必须表态"没有豁免面：
  //     要么引用一段门面里真取得到的原话，要么写清为什么这轮不用补（批次 143 那种只改 README 账目的就是后者）。
  //     ⚠️ 三种"没跑到"各自单独占一格（§2 #12）：一节都扫不到／门面读不出／比对的三份全空。
  var FACADE_FROM = 141;   // 批次 140 定了「预览版每做完一轮就往门面补一两句」，从下一轮起要求逐轮表态
  // wsOf／anchorNorm 于批次 455 搬到模块级（常挂对照要能从外面喂进去）—— 保名，调用点一字未动
  var ledgerCorpus = [];
  if (facade) ledgerCorpus.push({ name: facadeFrom, text: anchorNorm(facade) });
  var curVer = '';
  try { curVer = String(JSON.parse(read('manifest.json')).version || ''); } catch (eV) { curVer = ''; }
  // 历史 Release 页也算「用户看得见的那几页」：转正后门面会精简，前几轮引的片段
  // 迁到 release-notes-<版本>.md 的折叠清单里；只认当前版本的话，一精简就会把
  // 历史轮次的登记全部判成「取不到」（本意是防门面被偷偷删句，不是逼门面永远留着长清单）。
  var histNotes = [];
  try {
    histNotes = fs.readdirSync(ROOT).filter(function (f) {
      return /^release-notes-1\.\d+\.\d+\.md$/.test(f) && f !== 'release-notes-' + curVer + '.md';
    });
  } catch (eHist) {}
  ['release-notes-preview.md'].concat(histNotes).concat(curVer ? ['release-notes-' + curVer + '.md'] : []).forEach(function (f) {
    if (!exists(f)) return;
    var t = anchorNorm(read(f));
    if (t) ledgerCorpus.push({ name: f, text: t });
  });
  var ledger = { total: 0, cited: 0, waived: 0, missing: [], weak: [], notFound: [],
    pending: [], rolled: [], rollUnreadable: [] };
  var sections = ledgerSections(read('CHANGELOG.md') || '');   // 批次 454 抽到模块级，好让常挂对照喂到同一份代码
  var inRange = sections.filter(function (s) { return s.no >= FACADE_FROM; });
  ledger.total = inRange.length;
  inRange.forEach(function (s) {
    if (s.mark === null) { ledger.missing.push(s.no); return; }
    var q = s.mark.match(/^`([^`]+)`/);
    var w = s.mark.match(/^不用补[（(]([^）)]+)[）)]/);
    if (q) {
      // ⚠️ 比对面那几份文本本来就是 anchorNorm 过的（上面 push 进去时），片段这侧只去空白的写法
      //    会让任何带 HTML 标记的引句**注定取不到**（§2 #18 同一件事两种写法）—— 本轮反向验证 B 案实测。
      var frag = anchorNorm(q[1]);
      if (frag.length < 8) {
        ledger.weak.push('批次 ' + s.no + '：引的片段去掉空白与 HTML 标记只有 ' + frag.length + ' 字 —— 太短的片段谁都能凑上，不算证据');
        return;
      }
      if (/[*_]/.test(q[1])) {
        ledger.weak.push('批次 ' + s.no + '：片段里带了 markdown 的 `*` 或 `_` —— 门面那句是加粗的，照抄星号必定取不到（要摘掉加粗再截一截）');
        return;
      }
      ledger.cited++;
      if (!facade) return;   // 门面读不出时这一格由下面单独说话，不拿"取不到"糊过去
      var where = ledgerCorpus.filter(function (c) { return c.text.indexOf(frag) >= 0; });
      if (!where.length) ledger.pending.push({ no: s.no, date: s.date, frag: frag, mark: s.mark,
        label: '批次 ' + s.no + '「' + String(q[1]).slice(0, 26) + '」' });
    } else if (w) {
      if (wsOf(w[1]).length < 6) {
        ledger.weak.push('批次 ' + s.no + '：「不用补」的理由去掉空白只有 ' + wsOf(w[1]).length + ' 字，等于没写');
        return;
      }
      ledger.waived++;
    } else {
      ledger.weak.push('批次 ' + s.no + '：那一行既不是 `反引号片段` 也不是「不用补（理由）」（读到：' +
        JSON.stringify(String(s.mark).slice(0, 30)) + '）');
    }
  });
  if (ledger.total === 0) {
    bad.push('CHANGELOG 里扫不到批次号 ≥ ' + FACADE_FROM + ' 的段落（读到 ' + sections.length +
      ' 段，全在范围外）—— 0 命中不是通过：那段标题的形状被改了，这把尺就从此扫不到任何东西（口径同 h）');
  } else if (facade && ledgerCorpus.length === 0) {
    bad.push('i 格三份比对文本全空（门面 + release-notes-preview.md + release-notes-' + curVer + '.md）—— ' +
      '拿不到比对面就没有任何片段能被判"取不到"，这是读不出，不是通过');
  } else {
    if (ledger.missing.length) {
      bad.push('批次 ' + ledger.missing.join('、') + ' 的 CHANGELOG 段里没有「**门面**：」那一行 —— ' +
        '预览版每做完一轮要在门面（' + facadeFrom + ' 的「预览版最近改了什么」）补一两句，这条口径以前**一条尺都没有**，' +
        '于是欠记录时现场一片安静（批次 147 实测：146 那三条用户看得见的改动欠了一整天）。' +
        '两种合法写法：`**门面**：` + 反引号包住门面里真有的那一段原话；或 `**门面**：不用补（一句说得出口的理由）`');
    }
    // ⚠️ 「今天取不到」那一格的 bad.push 挪到 i4c 之后（批次 449／队列 #260）：旧节写对的格子
    //    撞的正是这条 —— 页面自己搬走句子时，这条会把「登记那天取得到」判成谎。
    if (ledger.weak.length) bad.push('「**门面**：」那一行不承重：' + ledger.weak.join('；'));
    if (!facade && ledger.cited > 0) {
      bad.push('i 格没能比：门面那一页读不出（' + facadeRes.why + '），而这一轮有 ' + ledger.cited +
        ' 条片段要对着它比 —— g 那条已经为这句话红过一回，这里再记一笔是别让"少了一段比较"被读成通过');
    }
  }

  // ---- i2. 批次号断档：别的页写了这一轮，CHANGELOG 却没有那一节（批次 310 补）----
  //     为什么要有：批次 305 整轮只读取证，板上有「## 2026-12-06 批次 305 收口」那一节，
  //     CHANGELOG 里却一个字没有；批次 302 的**节标题**被 52ca917 顶成了 303，正文还留在原地 ——
  //     而 i 格扫的是 `^### 批次 N`：标题没了连「缺标记」都不会报，两种断档**一条测试都不红**，
  //     表现是下一轮接手的人照 CHANGELOG 数轮次，数出「305 没做过、302 不存在」。
  //     判据只认盘上真写了这一轮的那两页，⛔ **不拿连续整数硬推** —— 批次号本来就允许跳（294 从未有过）。
  //     ⛔ 对端 brief 给的那句「从 git log 读到批次号而 CHANGELOG 没有节」按实测是**空守卫**：
  //     795 条提交主题里只数到 9 枚批次号（112/116/121/157/246/250/253/255/256）且 9 枚全有节，
  //     而 305 那一轮压根没有提交 —— git log 那一族结构上看不见它要拦的那件事。
  //     换成下面两维后各抓到一条真断档（A=305、B=302），补完台账才回到 0。
  //     ⚠️ A 维只认**带批次号**的那些收口标题：盘上有 5 枚「主会话收口」不写批次号（早于批次编号那批），
  //     把它们算进判据就是当场 5 条假红（§5「会误报的守卫和没有守卫一样害人」）—— 只数不判。
  //     ⚠️ 反方向（CHANGELOG 有节而那一页没写行）实测板→HANDOVER 13 处、CHANGELOG→HANDOVER 122 处命中，
  //     是恒红守卫，不做。
  //     ⚠️ board.md 在 gitignore 区，读不到只出一句告警、不进 bad —— 那是"没跑"，不是"没有断档"（§2 #12）。
  var gapHave = {};
  sections.forEach(function (s) { gapHave[s.no] = true; });
  var gap = { board: 0, hand: 0, missBoard: [], missHand: [], boardOff: 0, boardRead: true };
  var boardText = null;
  try {
    boardText = fs.readFileSync(path.join(ROOT, '.workbuddy', 'partners', 'board.md'), 'utf8');
  } catch (eBoard) {
    boardText = null;
  }
  if (boardText === null) {
    gap.boardRead = false;
    warn('批次号断档那一格少跑了一维：.workbuddy/partners/board.md 读不出（它在 gitignore 区，换机器就没有）—— ' +
      '板上那些「收口」标题本轮一个字都没被看过。这是"没跑"，不是"板上没有断档"（AGENTS §2 #12）');
  } else {
    String(boardText).split(/\r?\n/).forEach(function (ln) {
      if (!/^##\s/.test(ln) || ln.indexOf('收口') < 0) return;
      var mb = ln.match(/批次\s*(\d+)/);
      if (!mb) { gap.boardOff++; return; }
      var nb = Number(mb[1]);
      if (nb < FACADE_FROM) return;
      gap.board++;
      if (!gapHave[nb] && gap.missBoard.indexOf(nb) < 0) gap.missBoard.push(nb);
    });
  }
  var handText = '';
  try { handText = exists('HANDOVER.md') ? String(read('HANDOVER.md') || '') : ''; } catch (eHand) { handText = ''; }
  if (!handText) {
    warn('批次号断档那一格少跑了一维：HANDOVER.md 读不出 —— 每轮那一行（`> **批次 N（`）本轮没被看过，' +
      '这是"没跑"，不是"没有断档"（AGENTS §2 #12）');
  } else {
    handText.split(/\r?\n/).forEach(function (ln) {
      var mh = ln.match(/^>\s*\*\*批次\s*(\d+)\s*（/);
      if (!mh) return;
      var nh = Number(mh[1]);
      if (nh < FACADE_FROM) return;
      gap.hand++;
      if (!gapHave[nh] && gap.missHand.indexOf(nh) < 0) gap.missHand.push(nh);
    });
  }
  var missAll = gap.missBoard.concat(gap.missHand).filter(function (n, i, a) { return a.indexOf(n) === i; });
  if (missAll.length) {
    bad.push('批次号断档：' + missAll.join('、') + ' 在别的页上写了收口，CHANGELOG 里却没有 `### 批次 N` 那一节 —— ' +
      (gap.missBoard.length ? '板上「## … 批次 ' + gap.missBoard.join(' / ') + ' … 收口」写着这一轮；' : '') +
      (gap.missHand.length ? 'HANDOVER 每轮那一行写着「> **批次 ' + gap.missHand.join(' / ') + '（」；' : '') +
      '出处点名到文件，别只说"没记录"。这一格以前**一条尺都没有**（批次 310 补）：302 的节标题被上一轮的' +
      '整行替换顶掉、正文留下当孤儿，305 整轮做完连节都没有，两族现场都活了至少一整轮、`npm test` 全绿。' +
      '补节按史实补（含 `- **门面**：` 那一行），**不许为把这一格读绿去改判据**');
  } else if (gap.boardRead && handText && gap.board + gap.hand === 0) {
    // ⚠️ 前提是两个来源**都真读得到**：读不到只出上面那两句告警，不许再红这一格 ——
    //     否则"两份都拿不到"会被写成一句"行形状被整体改写"，那是把读不出当结论用（AGENTS §2 #12）。
    bad.push('批次号断档那一格一格都没扫到（板收口 0 枚、HANDOVER 每轮 0 行，而 CHANGELOG 有 ' + sections.length +
      ' 节）—— 0 命中不是通过：是那一页的行形状被整体改写，这把尺从此扫不到任何东西（口径同 h）');
  }

  // ---- i3. 条目归属表那一行不许同时读出两种意思（批次 340 / 队列 #132）----
  //     为什么要有：#132 在批次 330 就修完推上去了，可盘上那一行的「一句话」仍以
  //     「owner 那一格写着这一家的会话号 …… 新排（队尾）：」开头，收口事实只躺在行尾括号里 ——
  //     下一轮起手读板会把它当成"新排的、还没做"再领一次。这一族不是"读不懂"，是**同一行读得出两种
  //     相反的意思，而没有任何东西钉住**（`npm test` 全绿，代价是重复劳动与「这条到底修没修」各说一遍）。
  //     更贵的第二张脸本轮现场撞上：`node tools/check-concurrency.js --task=#132` 把 #132 读成
  //     「钉住了 2 个不同 owner（none / 1fd1c8df）」→ conflict → 挡线，而成因是我自己在**收口段落里
  //     抄了一遍旧行的 `owner=` 字面**。`ownerCensus` 扫的是整份 board.md，不只扫那张表
  //     （AGENTS §1.06 那句「归属只认「条目归属」那张表」按实测比尺窄），所以散文行只要同时带着
  //     单枚条目号与 `owner=`，就能给一枚已经交回的条目凭空钉上第二个主人。
  //     判据因此走**同一把尺**：D0 不问"散文里有没有 owner="，而是拿表里那些号逐枚去问 `ownerCensus`
  //     「门读出来几个主人」—— 门与表对不上就是被别的行劫持了（词表不抄第二份，口径同 §4 第 30 项
  //     「掩码只许有一份」）；D2／D6 同样**只问门，不问格子里那串字**，理由本轮现场量到（13 条假红）：
  //     第一版 D2 拿 `cleanOwner(格子)` 去比 `TASK_RELEASED`，而盘上那一格写的是字面 `owner=none` ——
  //     `cleanOwner` 只剥 markdown 强调符、**不剥 `owner=` 这枚标签**，于是 13 行已交回的正常条目
  //     全被读成"还钉着主人"。把它改成"把那一行整行喂给 `ownerCensus`"之后，标签怎么剥、哪些值算交回、
  //     一行点几枚号算钉不住，全部只有一把尺在回答（**而不是在闸门里抄第二份解析**）。
  //     D6 是同一发探针顺手量到的真缺陷：`ownerCensus` 遇到「一行点了多枚号」时把 owner **整个丢掉**
  //     （只数 `ambiguous`，不进 `owners`），所以那样的一行**归属读不出来** —— 下一轮拿 `--task=` 起手
  //     会读到 ambiguous 而不是 mine／other，别人照样能领走。板头那句
  //     「一句话（这一格不许再写别的条目号）」以前只是一句提醒，现在有格子了。
  //     ⚠️ 立尺前量过的假红面（只读探针 `.workbuddy/probe132g-1fd1c8df.js` + `probe132e-1fd1c8df.js`，
  //     表 28 行 / 13 枚已收口，12-09 18:5x 量）：修板之前 D2 假红 **13** 条（就是上面那处标签错）、
  //     `rows-multiset=2`（#138 引了 #139；#139 引了 #138 与 §2 的 `#12`/`#22` —— 门分不清"条目号"与
  //     "AGENTS 条款号"，这一族**只能靠板侧不写**，不改门的词表）、`gate-unfilled=0`、`held=0`、
  //     `FILE-vs-ROW extra=0`、D5 曾 1 枚真阳性（#138 那句裸竖线，按 §2 #9 已补转义）。
  //     板按 §1.06 改成「一行一号」之后六维全部归零（`rows-multiset=0 / gate-ambiguous=0 /
  //     gate-unfilled=0 / held=0 / no-owner-token=0 / D5=0`）才上线，**不许先上线再拿红名改判据**。
  //     ⛔ D4（"未领"与"已收口"并存）不做：#132 那句「新排（队尾）：」躺在**故意保留的历史**里，量出来全是假红。
  //     ⛔ board.md 读不出时 i2 已经warn过一维，这一格跟着不跑、不许再红一遍（§2 #12：那是"没跑"）。
  var ccGate = null;
  try { ccGate = require('./check-concurrency.js'); } catch (eGate) { ccGate = null; }
  var ownRow = { rows: 0, closed: 0, head: 0, d0: [], d1: [], d2: [], d3: [], d5: [], d6: [] };
  if (!ccGate && boardText !== null) {
    warn('条目归属那一格少跑了三维：`tools/check-concurrency.js` 取不到 —— D0「门与表对不上」、 ' +
      'D2「已收口却还钉着主人」与 D6「一行点了多枚号，归属读不出」本轮一个字没问（D1／D3／D5 照跑）。这是"没跑"，不是"板上没有归属问题"（§2 #12）');
  }
  if (boardText !== null) {
    var ovLines = String(boardText).split(/\r?\n/);
    var ovHead = -1;
    for (var ovk = 0; ovk < ovLines.length; ovk++) {
      if (/^\|\s*条目\s*\|/.test(ovLines[ovk])) { ovHead = ovk; break; }
    }
    var ovLast = ovHead;
    if (ovHead >= 0) {
      for (var ovz = ovHead + 1; ovz < ovLines.length && /^\s*\|/.test(ovLines[ovz]); ovz++) ovLast = ovz;
    }
    // 转义竖线不算分格 —— 与第 25 项（tools/audit-md-tables.js）同一口径：格子里的 `||` 必须写成 `\|\|`
    function ownCells(line) {
      var s = String(line).trim();
      var out = [];
      var buf = '';
      for (var ci = 0; ci < s.length; ci++) {
        if (s.charAt(ci) === '\\' && s.charAt(ci + 1) === '|') { buf += '|'; ci++; continue; }
        if (s.charAt(ci) === '|') { out.push(buf); buf = ''; continue; }
        buf += s.charAt(ci);
      }
      out.push(buf);
      if (out.length && out[0].trim() === '') out.shift();
      if (out.length && out[out.length - 1].trim() === '') out.pop();
      return out;
    }
    function ownClean(v) { return ccGate && ccGate.cleanOwner ? ccGate.cleanOwner(v) : String(v == null ? '' : v).trim(); }
    var ovNums = [];
    for (var ovi = ovHead + 1; ovi <= ovLast; ovi++) {
      var ovl = ovLines[ovi];
      if (/^\s*\|[\s:|-]*\|\s*$/.test(ovl)) continue;      // 分隔行不算条目
      var ovc = ownCells(ovl);
      if (ovc.length !== 3) {
        ownRow.d5.push('行 ' + (ovi + 1) + '：读出 ' + ovc.length + ' 格（应 3 格），首格「' +
          String(ovc[0] || '').trim().slice(0, 16) + '」');
        continue;                                          // 格子都数错了，别的维度在这行没有意义
      }
      ownRow.rows++;
      var ovn = (String(ovc[0]).match(/#(\d{1,4})(?!\d)/) || [])[1];
      if (ovn) ovNums.push({ n: Number(ovn), owner: ownClean(ovc[1]), line: ovi + 1 });
      // D6：一行点了别枚条目号 → 门把 owner 整枚丢掉，归属从此读不出来（未收口的行同样要问）
      if (ovn && ccGate && typeof ccGate.ownerCensus === 'function') {
        var csRow = ccGate.ownerCensus(ovl, Number(ovn));
        if (csRow.ambiguous) {
          var alsoIds = {}, extra = [];
          String(ovl).replace(/#(\d+)/g, function (all, d) {
            var k = String(Number(d));
            if (k !== String(Number(ovn)) && !alsoIds[k]) { alsoIds[k] = 1; extra.push('#' + k); }
            return all;
          });
          ownRow.d6.push('#' + ovn + '（行 ' + (ovi + 1) + '）：这一行还点了 ' + extra.join(' / ') +
            ' —— 门遇到「一行几枚号」会把 owner 整枚丢掉（只数 ambiguous），于是 `--task=#' + ovn +
            '` 读出来是 ambiguous 而不是 mine／other，别人照样能领走这一枚');
        }
      }
      var ovt = String(ovc[2]).trim();
      var ovclo = /收口成批次\s*(\d+)/.exec(ovt);
      if (!ovclo) continue;
      ownRow.closed++;
      if (!/^[*_~`\s]*已?收口成批次\s*\d/.test(ovt)) {
        ownRow.d1.push('#' + (ovn || '?') + '（行 ' + (ovi + 1) + '）：那句写成了「' + ovt.slice(0, 20) +
          '……」，收口不在行首');
        continue;
      }
      ownRow.head++;
      // D2 只问门，不问格子里那串字（见本节头：`cleanOwner` 不剥 `owner=` 标签，比字面会造 13 条假红）
      if (ovn && ccGate && typeof ccGate.ownerCensus === 'function') {
        var csSelf = ccGate.ownerCensus(ovl, Number(ovn));
        var heldOwn = (csSelf.owners || []).filter(function (o) { return !ccGate.TASK_RELEASED[o]; });
        if (heldOwn.length) {
          ownRow.d2.push('#' + ovn + '（行 ' + (ovi + 1) + '）：一句话已写「已收口成批次 ' + ovclo[1] +
            '」，门却从这一行读出主人「' + heldOwn.join(' / ') + '」—— 收口了没交回，下一轮起手仍归这一家');
        } else if (csSelf.unfilled) {
          ownRow.d2.push('#' + ovn + '（行 ' + (ovi + 1) + '）：一句话已写「已收口成批次 ' + ovclo[1] +
            '」，owner 那一格却写了 `owner=` 没填值 —— 「写了没填」不等于无主可领（§1.06），交回要写 `owner=none`');
        }
      }
      var ovb = Number(ovclo[1]);
      if (ovb >= FACADE_FROM && !gapHave[ovb]) {
        ownRow.d3.push('#' + (ovn || '?') + '（行 ' + (ovi + 1) + '）：行首那句指着批次 ' + ovb +
          '，CHANGELOG 里没有 `### 批次 ' + ovb + '` 那一节');
      }
    }
    if (ccGate && typeof ccGate.ownerCensus === 'function') {
      ovNums.forEach(function (r) {
        var csRead = ccGate.ownerCensus(boardText, r.n);
        if (csRead && csRead.owners && csRead.owners.length > 1) {
          ownRow.d0.push('#' + r.n + '（表在行 ' + r.line + ' 写 ' + r.owner + '）：门把整份 board.md 读成 ' +
            csRead.owners.length + ' 个主人（' + csRead.owners.join(' / ') + '）');
        }
      });
    }
    if (!ownRow.rows) {
      bad.push('条目归属表一行都没扫到（表头' + (ovHead >= 0 ? '在第 ' + (ovHead + 1) + ' 行、往下到第 ' + (ovLast + 1) +
        ' 行' : '本身没找到"｜ 条目 ｜"那一行') + '）—— 0 命中不是通过：那张表的行形状被整体改写，这把尺扫不到东西（口径同 i2）');
    } else if (ownRow.closed === 0) {
      bad.push('条目归属表里「已收口」那一族一枚都没扫到（表有 ' + ownRow.rows + ' 行）—— 0 命中不是通过：' +
        '那句「已收口成批次 N」被整体改写成了别的说法，这把尺从此看不见收口（口径同 i2／h）');
    }
    if (ownRow.d5.length) {
      bad.push('条目归属表有 ' + ownRow.d5.length + ' 行的格子数不是 3：' + ownRow.d5.join('；') + ' —— ' +
        '按 §2 #9，格子里那枚竖线必须写成转义那一族，否则 GitHub 把这一行向右溢成多余的列，而这张表正是' +
        '`--task=#NN` 读归属的地方（批次 525 起第 25 项也把交接面接进了射程，两把尺各数各的：' +
        '那一格管整张表的列数连续性，这一格管归属读不读得出来）');
    }
    if (ownRow.d1.length) {
      bad.push('条目归属表有 ' + ownRow.d1.length + ' 行把「已收口」写在句子中间而不是行首：' + ownRow.d1.join('；') +
        ' —— 同族规矩见「一句话」那一格：收口要写成 `已收口成批次 N（…证据…）` 开头。写成行中一句，' +
        '下一轮起手扫表会把它读成"还没做"再领一次（批次 340 的 #132 就是这个形状，它在 330 早修完了）');
    }
    if (ownRow.d2.length) {
      bad.push('条目归属表有 ' + ownRow.d2.length + ' 行已经收口却还钉着主人：' + ownRow.d2.join('；') +
        ' —— 收口那一行要把 owner 交回无主那一族（`none` 等，取值由 `tools/check-concurrency.js` 的 ' +
        'TASK_RELEASED 读回来，不在这里抄第二份），否则「领条目先问归属」那一手永远读到别家在做');
    }
    if (ownRow.d3.length) {
      bad.push('条目归属表有 ' + ownRow.d3.length + ' 行指向 CHANGELOG 里不存在的批次：' + ownRow.d3.join('；') +
        ' —— 那是台账断档的另一张脸（i2 只扫板上的 `## … 收口` 标题，扫不到表格行里的引用）：' +
        '补节按史实补，**不许把板上那句改成别的批次号来读绿这一格**');
    }
    if (ownRow.d0.length) {
      bad.push('条目归属与门读出的主人对不上，共 ' + ownRow.d0.length + ' 枚：' + ownRow.d0.join('；') +
        ' —— 成因是 board.md 里**别的行**（多半是收口段落抄了一遍旧行的 `owner=` 字面）把同一枚条目号钉了第二个主人：' +
        '`ownerCensus` 扫整份文件，那种行读出来是 conflict，`--task=#NN` 当场挡线（AGENTS §1.06 那句「归属只认那张表」' +
        '按实测比尺窄）。**改的是那句散文，别改表、更别放宽门**（§1.05「要修的永远是尺的落点，不是把门拆了」）');
    }
    if (ownRow.d6.length) {
      bad.push('条目归属表有 ' + ownRow.d6.length + ' 行在一行里点了多枚条目号：' + ownRow.d6.join('；') +
        ' —— 板头那句「一句话（这一格不许再写别的条目号）」以前只是提醒，现在这一格是尺：门遇到「一行几枚号」' +
        '把 owner **整枚丢掉**（`ownerCensus` 只数 `ambiguous`、不进 `owners`），于是那一枚的归属**读不出来**，' +
        '别人起手 `--task=#NN` 拿到 ambiguous 照样能领走。要提别的条目就写它的中文名（别写 `#数字`）—— ' +
        'AGENTS §1.06 那句「一行只写一枚条目号」在批次 340 现场量到 2 行真踩中（#138／#139）');
    }
  }

  // ---- i4. 「门面」那一格的锚维：写着「门面」不等于引的是门面（批次 445，队列 #256）----
  //      ⚠️ 编号跳一格：i3 已被上面那条「条目归属表」（批次 340）占着，同一函数里两把尺共用标签会把下一轮读台账的人带偏。
  //     为什么要有：i 格只问「片段能否在**用户看得见的那几页里任意一份**取到」，取到就算表过态。
  //     于是「键写着门面、引的却是预览发布页」一路绿 —— 批次 443 真撞上（用户点单纠正措辞），
  //     #256 登记时那本账（218 枚 = 78/37/16/81/6）量的是**甲档口径**（行内第一枚反引号当引文），
  //     批次 445 复量发现它把命令与文件名一并读成了引文：同一批 bullet 在四档口径下「四份都取不到」分别
  //     是 97／44／16／0。⛔ 那些数既不进本尺的判据、也不进报错原话 —— 存量分账每轮由下面的 bk 现量现印。
  //     这一维加两句硬话，⛔ 只咬批次 ≥ ANCHOR_FROM 的新节（存量按 append-only 只数不判）：
  //       ① 引片段那一格必须在同一行写「取回口径：<一份>」，且**只能认出一份**（认得出两份 = 没写清）；
  //       ② 片段要能在**写明的那一份**里逐字读到 —— 那一份读不出单独占一格，
  //          既不许塌进「取不到」（那是内容错），也不许塌进绿（那是没跑，§2 #12）。
  //     本轮一枚可判对象都没有时（新节都写「不用补」）单独说一句「这一维没有可判对象」，
  //     ⛔ 不许被读成「锚维都对了」（AGENTS §5「判据自指＝永远绿的空尺」同一族）。
  var ANCHOR_FROM = 445;
  // ANCHOR_KEYS 于批次 455 搬到模块级（i4／i4b／i4c 三支共用，常挂对照要能从外面喂进去）—— 保名，调用点未动
  // ⚠️ 门面那一页是 markdown 混 HTML：`<b>…</b>` 会夹在句子中间。四份来源与片段**两侧同口径**先剥夹排
  //    再比 —— 批次 444 那句 48 字的门面原话就是被 `<b>` 切成「逐字取不到」的（队列 #257 登记的怀疑，
  //    批次 446 复量：那枚不是谎，是口径）。双口径对照实测对现行 95 枚存量分账**零改判**（探针出处见台账），
  //    所以这是把口径修对，⛔ 不是为哪一枚红点迁就判据。
  // anchorNorm 的实现随 wsOf 一起搬到模块级；上面那两句注释讲的还是这一手
  // 存量那一格「不在门面」为什么可以不判（批次 447，队列 #258）：**门面是滚动页**，不是快照 ——
  //   批次 160 那枚实测 `e24048a`（2026-11-21 加进）→ `6c5f259`（还在）→ `d798bd8`（「门面重排：开发者区移出」删掉），
  //   登记那天它在门面，今天翻不到是页面自己搬走了。⛔ 所以这一维只数不判，只把「有没有说过出处」现量出来。
  //   词表只认**动词 + 那一份的名字同现**（距离 ≤60 字），光「提到门面」不算声称 ——
  //   批次 377 那句「批次 381 近失维把「检测连接」从门面页清掉」是叙述门面被清，不是声称片段取自门面（第一版探针就误收过它）。
  var TAKE_WORDS = ['取自', '引自', '摘自', '抄自', '来自', '出处', '引 `', '按盘上', '读回来'];
  var PAGE_WORDS = ['git show main:README.md', 'main:README.md', '门面那一页', '门面页', 'README 那一页',
    'release-notes-preview.md', '预览发布页', '预览页', 'release-notes-1.', '正式版说明', '正式版那一页',
    'docs/manual.html', '说明书'];
  function declaresSource(tail) {
    for (var ti = 0; ti < TAKE_WORDS.length; ti++) {
      var a = tail.indexOf(TAKE_WORDS[ti]);
      if (a < 0) continue;
      for (var pi = 0; pi < PAGE_WORDS.length; pi++) {
        var b = tail.indexOf(PAGE_WORDS[pi]);
        if (b >= 0 && Math.abs(a - b) <= 60) return PAGE_WORDS[pi];
      }
    }
    return '';
  }
  var anchorText = { '门面': facade ? anchorNorm(facade) : '' };
  anchorText['预览发布页'] = exists('release-notes-preview.md') ? anchorNorm(read('release-notes-preview.md')) : '';
  var offList = histNotes.concat(curVer ? ['release-notes-' + curVer + '.md'] : []);
  var offText = '';
  offList.forEach(function (f) {
    if (exists(f)) offText += anchorNorm(read(f));
  });
  anchorText['正式版说明'] = offText;
  anchorText['说明书'] = exists('docs/manual.html') ? anchorNorm(read('docs/manual.html')) : '';

  // ---- i4c. 比对面滚动史（四份都算）：旧节「写明口径却取不到」要先问登记那天在不在（批次 448 立／队列 #259，批次 449 放宽／队列 #260）----
  //     批次 448 那一版只让「门面」那一支去回翻历史，理由是另外三份是一次性写就的发布页。**这个理由本轮被量掉了**：
  //     三份都会自己丢句子 —— 拿每份「史上出现过的句子单位（≥14 字）」并集对着今天逐字比，取不到的占比
  //     预览发布页 20/211、说明书 441/1639（含 HTML 标记 churn）、正式版说明 324/1142（含删过的 4 份页名），正控门面 3415/4096
  //     （探针 `.workbuddy/t449-probe5-1fd1c8df.js`，复算口 `node .workbuddy/t449-probe5-1fd1c8df.js`）。
  //     ⚠️ 姊妹探针 `.workbuddy/t449-probe2-1fd1c8df.js` 拿存量 95 枚门面引句去撞那三份，各读回「史上有过 **0** 枚」——
  //     那不是「不会滚」，是那批引句本来就没上过那三份（缺席的证据不能当证据，§2 #20）；所以这一格按**页自己的史**量。
  //     判据分五格，⛔ 不许压成两态：本轮那一节（不享宽限）／旧节且史证在场（宽限）／史证早于那一节（谎）／
  //     这一份史上逐字没有过（谎）／日期读不出或史读不回（**读不出单独占一格，红**，§2 #12）。
  //     ⛔ 宽限只给旧节：AGENTS §3 要本轮那一格写「真取得到的一句原话」，本轮那句今天读不回就是谎，翻史也救不了。
  //     回翻只在**有候选时**惰性建（绿轮一发 git 都不起）：门面走 `main`，另外三份走 `HEAD` ——
  //     ⛔ 不抄 `exp/1.3.4` 那种随版本会烂的常数（§2 #23 同一族）。「正式版说明」是**多份文件**，逐枚 anchorNorm 再拼
  //     （与上面 today 那一份同一口径），并把**后来删掉的那几份**（`release-notes-1.2.8.md` 一族）也接进史里 ——
  //     否则「那一页整个被删了」会被读成「这句话从来没说过」。
  var newestSecNo = sections.reduce(function (m, s) { return s.no > m ? s.no : m; }, -1);
  var histCache = {};
  function gitOut(args) {
    try {
      var r = spawnSync('git', args, { encoding: 'utf8', timeout: 60000, cwd: ROOT, maxBuffer: 16 << 20 });
      if (r.error || r.status !== 0) return null;
      return String(r.stdout || '');
    } catch (eGit) { return null; }
  }
  function histPaths(page) {
    if (page === '门面') return ['README.md'];
    if (page === '预览发布页') return ['release-notes-preview.md'];
    if (page === '说明书') return ['docs/manual.html'];
    if (page === '正式版说明') {
      var names = offList.slice();
      var del = gitOut(['log', '--diff-filter=D', '--name-only', '--format=', 'HEAD', '--', 'release-notes-1.*.md']);
      if (del === null) return names;   // 删过的页名读不回：只用现存那几份，那一条在下面单独说
      del.split(/\r?\n/).forEach(function (f) {
        f = f.trim();
        if (/^release-notes-1\.\d+\.\d+\.md$/.test(f) && names.indexOf(f) < 0) names.push(f);
      });
      return names;
    }
    return null;
  }
  /** 一份文件在 ref 上的全部版本，一次 `git log` ＋一次 `git cat-file --batch`；读不全就把原因写进 st 交 false。 */
  function readHistBlobs(ref, p, st) {
    var lg = gitOut(['log', '--format=%H\t%ad', '--date=short', ref, '--', p]);
    if (lg === null) { st.why = 'git log ' + ref + ' -- ' + p + ' 读不回'; return false; }
    var rows = lg.split('\n').filter(Boolean).map(function (l) {
      var k = l.indexOf('\t');
      return { full: l.slice(0, k), sha: l.slice(0, k).slice(0, 7), date: l.slice(k + 1).trim(), norm: null };
    });
    if (!rows.length) return true;   // 这一枚文件在该 ref 上从没有过提交 —— 空史不等于读不回
    var cat = null;
    try {
      cat = spawnSync('git', ['cat-file', '--batch'], {
        input: rows.map(function (r) { return r.full + ':' + p; }).join('\n') + '\n',
        timeout: 180000, cwd: ROOT, maxBuffer: 0x7fffffff
      });
    } catch (eCat) { st.why = 'cat-file 起不来（' + p + '）：' + String((eCat && eCat.message) || eCat); return false; }
    if (!cat || cat.error || cat.status !== 0) {
      st.why = 'cat-file --batch 读不回（' + p + '）' + (cat && cat.error ? '（' + String(cat.error.code || cat.error.message) + '）'
        : '（退出码 ' + (cat ? cat.status : '无进程') + '：' + String((cat && cat.stderr) || '').split(/\r?\n/)[0] + '）');
      return false;
    }
    var buf = cat.stdout || Buffer.alloc(0), pos = 0, got = 0, stray = 0, trunc = false;
    while (pos < buf.length && got < rows.length) {
      var nl = buf.indexOf(0x0a, pos);
      if (nl < 0) { trunc = true; break; }
      var head = buf.slice(pos, nl).toString('utf8');
      var hm = head.match(/^([0-9a-f]{40}) (\w+) (\d+)$/);
      if (!hm) {
        // 「<sha>:<path> missing」是**合法应答**：那一发的树里就没有这份文件（删过又恢复的页常见 ——
        // release-notes-1.2.9.md 的 9 发里有 1 发是这形，探针 .workbuddy/t449-probe8-1fd1c8df.js）。
        // 它是史里一枚空版本，不是读丢；顶成读不回会把一份好页判成没跑（批次 449 反向验证 C 案实测）。
        // ⛔ 只有原样回显我们喂进去那一串才算 missing，别的形状仍然算没读全。
        if (head !== rows[got].full + ':' + p + ' missing') stray++;
        rows[got].norm = '';
        got++; pos = nl + 1; continue;
      }
      var size = Number(hm[3]);
      rows[got].norm = anchorNorm(size > 0 ? buf.slice(nl + 1, nl + 1 + size).toString('utf8') : '');
      got++; pos = nl + 1 + size + 1;
    }
    cat.stdout = null;
    if (got !== rows.length || stray || trunc || rows.some(function (r) { return r.norm === null; })) {
      st.why = p + ' 的史只取回 ' + (got - stray) + '／' + rows.length + ' 发' +
        (trunc ? '（应答尾部缺一枚换行）' : '') + (stray ? '（' + stray + ' 发应答两种口径都对不上）' : '') +
        '（读全之前不许拿来比）';
      return false;
    }
    st.rows = st.rows.concat(rows); st.files++;
    return true;
  }
  function buildPageHist(page) {
    if (histCache[page]) return histCache[page];
    var st = { ok: false, why: '', rows: [], files: 0 };
    histCache[page] = st;
    var paths = histPaths(page);
    if (!paths) { st.why = '这一份「' + page + '」认不出历史落点（页名不在那四份里）'; return st; }
    var ref = page === '门面' ? 'main' : 'HEAD';
    for (var i = 0; i < paths.length; i++) {
      if (!readHistBlobs(ref, paths[i], st)) return st;
    }
    if (!st.rows.length) { st.why = ref + ' 上「' + paths.join('／') + '」一发动过提交都没有'; return st; }
    st.ok = true; return st;
  }
  function pageRolled(frag, secDate, isNewest, page) {
    if (isNewest) return { state: 'now', page: page };
    if (!secDate) return { state: 'unreadable', why: '那一节的标题里没读到日期' };
    var h = buildPageHist(page);
    if (!h.ok) return { state: 'unreadable', why: h.why };
    for (var i = 0; i < h.rows.length; i++) {
      if (h.rows[i].norm.indexOf(frag) >= 0) {
        return h.rows[i].date >= secDate
          ? { state: 'rolled', date: h.rows[i].date, sha: h.rows[i].sha, total: h.rows.length, page: page }
          : { state: 'lie', date: h.rows[i].date, sha: h.rows[i].sha, total: h.rows.length, page: page };
      }
    }
    return { state: 'never', total: h.rows.length, page: page };
  }
  function rollNote(r, s) {
    if (r.state === 'now') return '（⛔ 这一节是本轮那一节，不享滚动宽限：那一格本轮要写「真取得到的一句原话」）';
    if (r.state === 'lie') return '（回翻 ' + r.total + ' 发' + r.page + '史：最晚在场 ' + r.date + ' ' + r.sha + '，早于那一节的 ' +
      (s.date || '无日期') + ' —— 写它那天' + r.page + '就没有这句话）';
    if (r.state === 'never') return '（回翻 ' + r.total + ' 发' + r.page + '史逐字都没有过 —— 这一份从来没说过这句）';
    return '';
  }

  // namedPages 于批次 455 搬到模块级；i4c 那一处 inline 副本同时收成对它的一次调用（§2 第 18 条）
  function declaredPage(mark) {
    var dw = dwTail(mark);
    if (!dw) return null;
    var named = namedPages(dw);
    return named.length === 1 ? named[0] : null;   // 认不出唯一一份时按并集翻；口径那一维由 i4 单独咬
  }
  // i 格今天在侧比的是「门面＋预览发布页＋那几份正式版说明」的并集（上面 ledgerCorpus 那一串，不含说明书），
  // 所以没点名的旧格回翻也要按同一并集来 —— 比对面窄一格宽一格都是把两件事当一件事。
  var LEDGER_PAGES = ['门面', '预览发布页', '正式版说明'];
  function rolledUnion(frag, secDate, isNewest, page) {
    if (page || isNewest || !secDate) return pageRolled(frag, secDate, isNewest, page || LEDGER_PAGES[0]);
    var whys = [], lie = null, total = 0;
    for (var i = 0; i < LEDGER_PAGES.length; i++) {
      var r = pageRolled(frag, secDate, false, LEDGER_PAGES[i]);
      if (r.state === 'rolled') return r;
      total += r.total || 0;
      if (r.state === 'unreadable') whys.push(LEDGER_PAGES[i] + '：' + r.why);
      else if (r.state === 'lie' && !lie) lie = r;
    }
    if (whys.length) return { state: 'unreadable', union: true, why: whys.join('；'), total: total };
    if (lie) { lie.union = true; return lie; }
    return { state: 'never', union: true, total: total };
  }
  function unionNote(r, c) {
    if (r.state === 'lie') return '（回翻那三份共 ' + r.total + ' 发史：最晚在场 ' + r.date + ' ' + r.sha +
      ' 那份' + r.page + '，早于那一节的 ' + (c.date || '无日期') + ' —— 写它那天这三份都没有这句话）';
    return '（回翻那三份共 ' + r.total + ' 发史逐字都没有过 —— 从来没有哪一份说过这句）';
  }
  ledger.pending.forEach(function (c) {
    var r = rolledUnion(c.frag, c.date, c.no === newestSecNo, declaredPage(c.mark));
    if (r.state === 'rolled') {
      ledger.rolled.push('批次 ' + c.no + ' 那枚在 ' + r.date + ' ' + r.sha + ' 那份' + r.page + '上取得到，之后这一份自己搬走了');
      return;
    }
    if (r.state === 'unreadable') { ledger.rollUnreadable.push('批次 ' + c.no + '：' + r.why); return; }
    ledger.notFound.push(c.label + (r.union ? unionNote(r, c) : rollNote(r, c)));
  });
  if (ledger.notFound.length) {
    bad.push(ledger.notFound.join('；') + ' 引的片段在用户看得见的那几页里取不到（比过：' +
      ledgerCorpus.map(function (cx) { return cx.name; }).join(' / ') + '）—— ' +
      '写了标记不等于补了门面：门面那句话被改写、被整段删掉、或当初根本没写，这一格都该红');
  }
  if (ledger.rollUnreadable.length) {
    bad.push('i 格的比对面滚动史读不回：' + ledger.rollUnreadable.join('；') +
      ' —— 这是**读不出**，单独占一格：读不回既不能拿来判谎，也不能拿来当免罪（§2 #12／#20）');
  }

  var anchor = { from: ANCHOR_FROM, judged: 0, good: 0, noDecl: [], ambiguous: [], mismatch: [], unreadable: [], rolled: [], rollUnreadable: [] };
  var bk = { total: 0, facade: 0, preview: 0, official: 0, manual: 0, multi: 0, none: 0, decl: 0, bare: 0 };
  sections.forEach(function (s) {
    if (s.no < FACADE_FROM || s.mark === null) return;
    var q = s.mark.match(/^`([^`]+)`/);
    if (!q) return;                                  // 「不用补」那一形没有片段可锚，不进这一维
    var frag = anchorNorm(q[1]);
    if (frag.length < 8 || /[*_]/.test(q[1])) return;  // i 格已判「不算证据」，这里不重复记账
    var hitKeys = ANCHOR_KEYS.filter(function (k) {
      return anchorText[k[0]] && anchorText[k[0]].indexOf(frag) >= 0;
    }).map(function (k) { return k[0]; });
    if (!anchorJudged(s.no, ANCHOR_FROM)) {                        // 存量：只数不判（改了就不是台账了）
      bk.total++;
      if (declaresSource(s.mark.replace(/^`[^`]+`/, ''))) bk.decl++; else bk.bare++;
      if (!hitKeys.length) bk.none++;
      else if (hitKeys.length > 1) bk.multi++;
      else if (hitKeys[0] === '门面') bk.facade++;
      else if (hitKeys[0] === '预览发布页') bk.preview++;
      else if (hitKeys[0] === '正式版说明') bk.official++;
      else bk.manual++;
      return;
    }
    anchor.judged++;
    var dw = dwTail(s.mark);
    if (!dw) { anchor.noDecl.push('批次 ' + s.no); return; }
    var named = namedPages(dw);
    if (named.length !== 1) {
      anchor.ambiguous.push('批次 ' + s.no + '（那一句里认出 ' + named.length + ' 份：' + named.join('／') + '）');
      return;
    }
    if (!anchorText[named[0]]) { anchor.unreadable.push('批次 ' + s.no + '→' + named[0]); return; }
    if (anchorText[named[0]].indexOf(frag) < 0) {
      var ro = pageRolled(frag, s.date, s.no === newestSecNo, named[0]);
      if (ro.state === 'rolled') {
        anchor.rolled.push('批次 ' + s.no + ' 那枚在 ' + ro.date + ' ' + ro.sha + ' 那份' + ro.page + '上取得到，之后这一份自己搬走了');
        return;
      }
      if (ro.state === 'unreadable') { anchor.rollUnreadable.push('批次 ' + s.no + '：' + ro.why); return; }
      anchor.mismatch.push('批次 ' + s.no + ' 写明口径是「' + named[0] + '」，片段却在那一份里逐字取不到' +
        '（实际命中的是：' + (hitKeys.join('／') || '四份都没有') + '）' + rollNote(ro, s));
      return;
    }
    anchor.good++;
  });
  if (anchor.noDecl.length) {
    bad.push(anchor.noDecl.join('、') + ' 引了片段却没写「取回口径」—— ' +
      'i 格只保证「某页取得到」，保证不了「这一格说的就是那一页」。' +
      '要翻存量账就看同一项下一格那句「存量只数不判」的分账，别引登记轮那个没声明口径的数');
  }
  if (anchor.ambiguous.length) {
    bad.push('「取回口径」那一句认不出唯一的一份：' + anchor.ambiguous.join('；') +
      ' —— 写两份等于没写，下一轮照哪一份去翻都不对');
  }
  if (anchor.unreadable.length) {
    bad.push('写明的口径那一份本轮读不回来：' + anchor.unreadable.join('、') +
      ' —— 这是**读不出**，单独占一格：既不许当成「片段取不到」（那是内容错），' +
      '也不许因为比不了就默默放过（§2 #12）');
  }
  if (anchor.mismatch.length) {
    bad.push('锚维不成立：' + anchor.mismatch.join('；') +
      ' —— 症状与批次 443 同一枚：键上写「门面」而引文在别页，门面跟着被误判为已变');
  }
  if (anchor.rollUnreadable.length) {
    bad.push('锚维的比对面滚动史读不回：' + anchor.rollUnreadable.join('；') +
      ' —— 这是**读不出**，单独占一格：既不许因为它读不回就把那一条判成谎（那是没跑），' +
      '也不许反过来拿「这一份也许是搬走了」当免罪（§2 #12／#20）');
  }
  // ⚠️ 这一格是「一处都没扫到就单独说话」（AGENTS §5 空尺那一族）：存量全是裸片段有两种成因 —— 那几行被抹平过
  //    （append-only 台账不许回改），或这一格的词表被拆空。两种都不许读成「存量都干净」（§2 #12）。
  if (bk.total && !bk.decl) {
    bad.push('存量 ' + bk.total + ' 枚「门面」引片段里，行内把出处指向某一份的一枚都认不出（' +
      '全落在「什么都没声明」那一格 ' + bk.bare + ' 枚）—— 要么那几行被抹平过，要么 ' +
      'TAKE_WORDS／PAGE_WORDS 被拆空；⛔ 这一格红不等于「存量都在说谎」，别据此去改台账');
  }

  // ---- i4b. 门面声称维：「不用补」那一格嘴上说门面还留着某句，那句就得真读得回来（批次 446，队列 #257）----
  //     #257 登记的那一问是**宽判据**：凡「不用补（…）」括号里的「」都要能在写明的那一份逐字读到。
  //     批次 446 量下来宽的那一条**不立**：按**尺自己的切节口径**（`### 批次` 标题切节、每节只认紧跟的第一枚）
  //     「不用补」194 枚里只有 14 枚带「」（7%）。那 14 枚里 ≥8 字的引句有 5 枚长得像命令／工具打印
  //     （`grep -n "已排除: tools/" tools/build.js` 那一族）、4 枚在四份里一处都取不到 —— 而 4 枚里只有批次 184
  //     那枚是真·不可复算声称，另 3 枚是「不到五条 bug 就不升版本号」这类**强调号**。宽判据一立就先造 4 枚假红
  //     —— 判据一造假红就没人信它（AGENTS §5 空尺那一族的镜像）。⚠️ 枚数按**节**不按 bullet 行：全仓 bullet 行
  //     290 枚（批次 278 那一节写了两枚，尺丢第二枚）、批次号去重 288 枚（批次 197 同号两节），三档量的不是同一件事。
  //     窄的那一条立：只咬**同一行既声明了「取回口径」、又用了声称式措辞**的那一格。为什么非要口径那一串：
  //     引用对象得由**显式标记**给，⛔ 不能靠自然语言措辞猜 —— 批次 400 那句「`tools/build.js` 自己印的那一句是」
  //     说的是日志、不是页面，凭措辞立闸就是把闸装在会误伤的位置上（§2 #18 同一个病）。⛔ 只咬批次 ≥ 446，
  //     存量按 append-only 只数不判（批次 184 那枚「门面那句『连续换课最多 30 门、六小时重新起账』」两档口径
  //     都取不到，是历轮真留下的一枚不可复算声称 —— 只在这里点名，⛔ 不回改那一行）。
  var CLAIM_FROM = 446;
  var CLAIM_WORDS = /现读仍带|仍写着|原话是|逐字取回|照抄那一?句/;
  var claim = { from: CLAIM_FROM, judged: 0, good: 0, ambiguous: [], mismatch: [], unreadable: [],
    noSpan: 0, stockWaived: 0, rolled: [], rollUnreadable: [] };
  sections.forEach(function (s) {
    if (s.no < FACADE_FROM || s.mark === null || !/^不用补/.test(s.mark)) return;  // 引片段那一形归上面 i4 那一格
    var spans = String(s.mark).match(/「([^「」]+)」/g) || [];
    spans = spans.map(function (x) { return anchorNorm(x.slice(1, -1)); }).filter(function (x) { return x.length >= 8; });
    var dw = dwTail(s.mark);
    if (!anchorJudged(s.no, CLAIM_FROM)) { if (dw && spans.length) claim.stockWaived++; return; }
    if (!dw || !CLAIM_WORDS.test(s.mark)) return;   // 没声明口径或没声称保留原话 ⇒ 不进这一格，只算射程外
    claim.judged++;
    if (!spans.length) { claim.noSpan++; return; }   // 声称了却没给「」原话：等于没声称，单占一格不判红
    var cn = namedPages(dw);
    if (cn.length !== 1) { claim.ambiguous.push('批次 ' + s.no + '（那一句里认出 ' + cn.length + ' 份：' + cn.join('／') + '）'); return; }
    if (!anchorText[cn[0]]) { claim.unreadable.push('批次 ' + s.no + '→' + cn[0]); return; }
    var miss = spans.filter(function (f) { return anchorText[cn[0]].indexOf(f) < 0; });
    if (miss.length) {
      var cr = miss.map(function (f) { return pageRolled(f, s.date, s.no === newestSecNo, cn[0]); });
      var cu = cr.filter(function (x) { return x.state === 'unreadable'; });
      if (cu.length) { claim.rollUnreadable.push('批次 ' + s.no + '：' + cu[0].why); return; }
      var cg = cr.filter(function (x) { return x.state === 'rolled'; });
      if (cg.length === cr.length) {
        claim.rolled.push('批次 ' + s.no + ' 声称的那 ' + cg.length + ' 句在 ' + cg[0].date + ' ' + cg[0].sha +
          ' 那份' + cg[0].page + '上都取得到，之后这一份自己搬走了');
        return;
      }
      var cbad = cr.filter(function (x) { return x.state !== 'rolled'; })[0] || { state: 'na' };
      claim.mismatch.push('批次 ' + s.no + ' 写明口径是「' + cn[0] + '」，声称留下的那句「' +
        miss[0].slice(0, 26) + '」却在那一份里逐字取不到（实际命中：' +
        ANCHOR_KEYS.filter(function (k) { return anchorText[k[0]] && anchorText[k[0]].indexOf(miss[0]) >= 0; })
          .map(function (k) { return k[0]; }).join('／') + '／或四份都没有）' + rollNote(cbad, s));
      return;
    }
    claim.good++;
  });
  if (claim.ambiguous.length) {
    bad.push('门面声称维：「取回口径」那一句认不出唯一的一份：' + claim.ambiguous.join('；') +
      ' —— 同一格写两份，下一轮照哪一份翻门面都不对');
  }
  if (claim.unreadable.length) {
    bad.push('门面声称维：写明的口径那一份本轮读不回来：' + claim.unreadable.join('、') +
      ' —— 这是**读不出**，单独占一格，⛔ 既不塌进「取不到」也不塌进绿（§2 #12）');
  }
  if (claim.mismatch.length) {
    bad.push('门面声称维不成立：' + claim.mismatch.join('；') +
      ' —— 症状是「不用补」那一格嘴上说门面仍留着某句，下一轮照那句去翻门面却找不到；' +
      '要么把那句改成真取得到的原话，要么别声称（⛔ 不许为了让这一格闭嘴去改门面）');
  }
  if (claim.rollUnreadable.length) {
    bad.push('声称维的比对面滚动史读不回：' + claim.rollUnreadable.join('；') +
      ' —— 同一族：读不出单独占一格，⛔ 既不塌进「那句是谎」也不塌进「宽限过了」（§2 #12）');
  }

  // ---- i4d. 门面数字维：那一格写了「**N** 字节〔／**M** 行〕」，就按**那一节的日期**问当天门面是多大（批次 450，队列 #261）----
  //     锚维（i4）与声称维（i4b）咬的都是**句子**，#261 登记的那一问是**数字**：门面再搬一次，那些字节／行数
  //     没有任何东西会追红。登记轮给的两条路（接同一族「回翻历史」的宽限 / 单独开一维只判最新几节）**都不取**：
  //     句子史是滚的（同页同一天能重写三次，只能问「曾经在场吗」），尺寸史却是**可枚举的确定函数** ——
  //     `git cat-file --batch-check` 把 main 上每一发 README.md 的字节量回来（**487** 发），于是每一节都能按
  //     自己那一天的那枚 blob 直接对，⛔ 不需要宽限，也⛔ 不需要只判最新几节。
  //     ⚠️ **天粒度是这一维已知的松**（批次 450 落尺后当场量回，复算口 `.workbuddy/t450-sameday-1fd1c8df.py`）：
  //     `--date=short` 把 487 发压成 **56** 天，其中 **47** 天有 ≥2 发、**44** 天当天尺寸**变过**（最多那天 34 发）——
  //     天内「先搬后写」分辨不了。撞上时那一格的结论只说「同一天更早那发」，⛔ 不许说成「别的日子」（§1.57：
  //     报警那一路自己不许说假话）；至于同一天更早那发该不该单独占一格不判谎，排进队列 **#263**。
  //     批次 452（队列 #263）裁的是**维持红 + 把 sha 变成真出口**，⛔ 不拆成「只报不判」那一格：当天在册哪几发是
  //     **可枚举**的，拆成只报等于把「那天尺寸搬过」那 44/56 天整族放行。动手前量回两枚（复算口
  //     `node .workbuddy/t452-sameday.js`）：门面格里 **8** 枚数字声称**所在那 8 节全都手写了 sha**（295 节带门面
  //     格的里有 **18** 节带 sha），而旧尺对那枚 sha **只印不读** —— 落尺前那一版里那枚 sha 正则的字面串命中
  //     **0** 次（取证 `.workbuddy/t452-exitph-1fd1c8df.log`，本轮起读才变 **1**）。尺自己建议的动作它不吃：
  //     照做的那一格照样红。今起读（判据落点现读 `grep -n shaok tools/check.js`）：只认**当天在册**
  //     那一发，别的日子的 sha 翻不了绿。
  //     同一轮裁 ⛔ 不立「每条数字声称自带可重跑收据」：射程外那三族今天重数是 别处字节 **3**／秒 **4**／
  //     当场计数 **530** 枚，而全文带「复算口」字样的只有 **12** 处 —— 分母自己每轮在涨（立尺那轮记的是 504），
  //     这一族没有第二个来源能算回来（判据自指那一形，§5）；要收据只能要**有比对面**的那一族，就是门面尺寸。
  //     落笔前复量（复算口 `node .workbuddy/t450-nums-1fd1c8df.js`）对着 CHANGELOG 全文数：带日期的节 **336** 枚
  //     （按 `### 批次` 数 **342** 枚 —— 六节标题里没日期）；「**N** 字节」共 **9** 枚，落在门面那一格的 **6** 枚
  //     （批次 444–449）、别处 **3** 枚；「**N** 行」共 **35** 枚，只有 **3** 枚与字节成对。
  //     ⚠️ 探针第一版那条 `行\b` 在「**753** 行，」这一形上恒不匹配（`行` 与 `，` 之间没有 `\w` 边界），
  //     把 35 枚读成 0 枚 —— 落笔前复量才敢写数（§2 #20：0 有两种成因，方向相反）。
  //     判据只咬门面那一格，理由是**只有它能量回来**：比对面就是 `main:README.md` 那一枚 blob；⛔ 不能从锚维
  //     那套缓存取 —— `anchorNorm` 剥过空白，字节与行数从那里注定读不回（批次 449 记过的那枚）。别处那几族：
  //     日志文件的字节数随每发变、diff 净增行数要对着当轮提交才量得回（sha 并非每格都写）、秒数取决于跑它的
  //     那台机器、当场计数落完盘没有第二个来源 —— 全部**只数不判**并把枚数印进同一行，⛔ 免得这一维绿
  //     被读成「台账数字都有尺」（§5 空尺那一族的镜像）。
  //     批次 454：射程号与那两枚正则抽到模块级（`I4D_NUM_FROM` / `I4D_NUM_RE` / `I4D_SHA_RE`），
  //     为的是让常挂对照喂**同一份代码** —— 闭包里的正则，模块级摸不到，那一族就永远只能测判据本体。
  var NUM_FROM = I4D_NUM_FROM;
  var num = { from: NUM_FROM, judged: 0, good: 0, bySha: 0, noLines: 0, mismatch: [], unreadable: [],
    stock: 0, stockPass: 0, stockWould: 0, hist: [], histDone: false, histCells: 0, histWhy: '',
    byteClaims: 0, otherBytes: 0, otherSec: 0, otherCnt: 0 };
  function facadeSizeHist() {
    if (num.histDone) return num.hist;                    // 只建一次；建不起来时 hist 恒空，下面单独占一格
    num.histDone = true;
    // 批次 456（队列 #267）：解析与五态判据本体搬到模块级 `facadeHistBuild`，这里只剩「跑 git」那一手 ——
    // 同发删掉闭包里的旧抄件（分两发会留下 `var` 遮蔽），实跑与常挂对照 `facadeHistTest()` 吃同一份判据。
    var st = facadeHistBuild(
      function () { return gitOut(['log', '--format=%H\t%ad', '--date=short', 'main', '--', 'README.md']); },
      function (input) {
        var cat = null;
        try {
          cat = spawnSync('git', ['cat-file', '--batch-check'], {
            input: input, timeout: 180000, cwd: ROOT, maxBuffer: 0x7fffffff, encoding: 'utf8'
          });
        } catch (eSize) {
          return { text: null, why: 'cat-file --batch-check 起不来：' + String((eSize && eSize.message) || eSize) };
        }
        if (!cat || cat.error || cat.status !== 0) {
          return { text: null, why: 'cat-file --batch-check 读不回（退出码 ' + (cat ? cat.status : '无进程') + '：' +
            String((cat && cat.stderr) || '').split(/\r?\n/)[0] + '）' };
        }
        return { text: String(cat.stdout || '') };
      });
    if (st.state !== 'ok') { num.histWhy = st.why; return num.hist; }   // 五种失败态各占一格，⛔ 塌进「史里就是零发」
    num.hist = st.rows; num.histCells = st.cells;
    return num.hist;
  }
  function rowLines(row) {                                // 行数只能取本体量；同一发缓存，绿轮最多一两发
    if (!row) return -1;
    if (row.lines !== undefined) return row.lines;
    // 「读不回 = -1」那一手在 `facadeRowLines`：0 行是一枚真·空文件，与没取回来是两件事（§2 #12）
    row.lines = facadeRowLines(gitOut(['show', row.full + ':README.md']));
    return row.lines;
  }
  function numCheck(bytes, lines2, secDate, named) {
    // 判定顺序搬到模块级 `numVerdict`（批次 456）：⛔ 别把「没日期」那一格挪到建史之后 —— 标题没日期是它
    // 自己的事，史读不读得回不该把它盖掉（口径同批次 452 落尺那一版）。史是**惰性**取的，`nodate` 那一支
    // 一次都不该起 `git log`；两侧各自占格（本体只说「零发」，尾巴说**为什么**零发），⛔ 合并。
    return numVerdict(bytes, lines2, secDate, named, facadeSizeHist, function () { return num.histWhy; }, rowLines);
  }
  sections.forEach(function (s) {
    if (s.mark === null) return;
    // 切数字与提 sha 都走 `facadeClaimParse`（批次 454 抽上去）—— 常挂对照喂的就是这一手，⛔ 在这里再抄一份
    var parsed = facadeClaimParse(s.mark);
    var hits = parsed.claims;
    var named = parsed.named;
    var tgt = i4dJudged(s.no);                                     // 存量只数不判（append-only 台账不许回改）
    if (!hits.length) return;
    hits.forEach(function (c) {
      var one = c.raw;                                             // 报警文案里引用的还是原文那一枚
      if (tgt) num.judged++; else num.stock++;
      if (!c.ok) {
        if (tgt) num.unreadable.push('批次 ' + s.no + '：那一枚「字节」声称切不出两个数（读到：' + one.slice(0, 30) + '）');
        else num.stockWould++;
        return;
      }
      var b = c.bytes;
      var l = c.lines;
      if (tgt && l === null) num.noLines++;                        // 只报了字节：判得动，但那一格少一枚坐标
      // 那一格里点名的 sha（可能有几枚：本轮提交与门面那发常同格出现）—— 尺只拿它当**证据**用
      var r = numCheck(b, l, s.date, named);
      if (!tgt) {
        if (r.state === 'good' || r.state === 'shaok') num.stockPass++; else num.stockWould++;
        return;
      }
      if (r.state === 'good') { num.good++; return; }
      if (r.state === 'shaok') { num.bySha++; return; }            // 天粒度对不上，但格里点了当天在册那一发
      if (r.state === 'unreadable') { num.unreadable.push('批次 ' + s.no + '：' + r.why); return; }
      if (r.state === 'nodate') {
        num.unreadable.push('批次 ' + s.no + '：那一节的标题里没读到日期 —— 「当天门面多大」无从问起（§2 #12 单占一格）');
        return;
      }
      if (r.state === 'lines') {
        num.mismatch.push('批次 ' + s.no + '（' + s.date + '）写「' + one + '」：字节对得上' +
          (r.viaSha ? '那一格点名的那枚（' : '当天在册那枚（') + r.at.date + ' ' + r.at.sha + '），行数却写着 ' + r.want +
          '，那一发实量 ' + r.al + ' 行 —— 两个数不同源，等于其中一个没量过');
        return;
      }
      if (r.state === 'never') {
        num.mismatch.push('批次 ' + s.no + '（' + s.date + '）写「' + one + '」：回翻 ' + r.total +
          ' 发门面史没有一发是 ' + b + ' 字节（当天在册的是 ' + r.at.bytes + '／' + r.al + '）—— 这组数字门面从来没量到过');
        return;
      }
      num.mismatch.push('批次 ' + s.no + '（' + s.date + '）写「' + one + '」：当天在册是 ' + r.at.date + ' ' + r.at.sha +
        ' 那枚（' + r.at.bytes + '／' + r.al + '），' + b + ' 字节只属于 ' + r.hit.date + ' ' + r.hit.sha + ' 那发（那发实量 ' +
        (r.want !== null && r.want === r.hl ? r.hl + ' 行，与所写行数一致' : ' ' + r.hl + ' 行，而所写是 ' + (r.want === null ? '没写' : r.want) + ' 行') +
        '）—— ' + (r.hit.date === s.date
          ? '门面史只比到天粒度，那一格写的是**同一天更早那发**（天内先后尺量不到）。' +
            (named.length
              ? '那一格确实点了 sha（' + named.join('／') + '），可没有一枚是当天在册那一发 —— ' + r.hit.sha +
                ' 才是，所以照旧不成立（报了 sha 就得报对那一枚）'
              : '要写准就把当天在册那一发的 sha（' + r.hit.sha + '）写进那一格 —— 批次 452 起尺**读**它，写了就翻绿')
          : '拿别的日子的读数当「当天现量」（⛔ 点名 sha 也翻不了绿：尺只认**当天在册**那一发）'));
    });
  });
  // ---- 批次 453（队列 #264）：i4d 那颗判据本体的常挂对照 ----
  //     为什么常挂而不是留一次性脚本：shaok 那一格是批次 452 才加的，谁把它改成「任意日子都认」，
  //     套件不会红 —— 没有尺盯着判据本身的放宽，等于那格白立（AGENTS §5「判据自指 = 永远绿的空尺」）。
  //     形状照第 33 项那一族：格数**从函数自己报回来的数**读，⛔ 不吃这里的常数；地板钉到实跑（批次 457 收的口）；
  //     纯内存那一维用函数体字面拦（真起 IO 的自检 = 每次 npm run check 都在改盘）。
  var i4dSt = i4dSelfTest();
  if (!i4dSt.total) {
    bad.push('i4d 的常挂对照一格都没跑成（total=0）—— 一格都没扫到不等于全对（§5 判据自指那一形）');
  } else if (i4dSt.pass !== i4dSt.total) {
    bad.push('i4d 的常挂对照 ' + i4dSt.pass + '/' + i4dSt.total + ' 格没过 —— 判据本体被人改宽或改窄了：\n      ' +
      i4dSt.bad.join('\n      '));
  } else if (i4dSt.total > I4D_CELLS_MIN) {
    bad.push('i4d 的常挂对照的地板比实跑松了 ' + (i4dSt.total - I4D_CELLS_MIN) + ' 格（下限 ' + I4D_CELLS_MIN + '，实跑 ' + i4dSt.total +
      '）—— 盘子涨了地板没跟着钉，那几格余量就是「删掉的那格不会自己喊」的藏身处（口径同 5389／5923 那两枚「实测 N 格，钉到实跑」）：要么把这枚数改到实跑，要么在这条注释里写明为什么留余量');
  } else if (i4dSt.total < I4D_CELLS_MIN) {
    bad.push('i4d 的常挂对照从下限 ' + I4D_CELLS_MIN + ' 掉到 ' + i4dSt.total + ' 格 —— 删掉的那格不会自己喊');
  } else if (!i4dSt.untouched) {
    bad.push('i4d 的常挂对照把喂进去的尺寸史改动了 —— 那颗判据不再是纯函数（下一格的合成史会被上一格污染）');
  }
  // ---- 批次 454（队列 #265）：i4d 的**上游**常挂对照 —— 切节／切数字／提 sha 三手 ----
  //     为什么补这一族：453 那 14 格喂的是合成尺寸史，判据本体钉住了，可「尺还找不找得到对象」一格都没有。
  //     上游那几枚正则原本住在闭包里，模块级的对照喂不到，改坏它们的表现是尺面印「可判 0 枚」而**不红**
  //     —— 与「判据被放宽」同一个表现，却没有任何东西盯着（AGENTS §5 空尺那一族的另一面）。
  //     ⛔ 不拿实跑枚数当下限：那一枚每轮都涨（本轮量回 4 节 / 10 枚），把它写进判据 = 又一枚自指分母。
  var i4dSc = i4dScanTest();
  if (!i4dSc.total) {
    bad.push('i4d 上游的常挂对照一格都没跑成（total=0）—— 合成台账没喂进去，等于这一维没跑（§5 同一形）');
  } else if (i4dSc.pass !== i4dSc.total) {
    bad.push('i4d 上游的常挂对照 ' + i4dSc.pass + '/' + i4dSc.total + ' 格没过 —— 切节／切数字／提 sha 任一手被人改坏时，' +
      '实跑只会少几枚对象、不会自己红，所以这一族红才是那一族红的前兆：\n      ' + i4dSc.bad.join('\n      '));
  } else if (i4dSc.total > I4D_SCAN_CELLS_MIN) {
    bad.push('i4d 上游的常挂对照的地板比实跑松了 ' + (i4dSc.total - I4D_SCAN_CELLS_MIN) + ' 格（下限 ' + I4D_SCAN_CELLS_MIN + '，实跑 ' + i4dSc.total +
      '）—— 盘子涨了地板没跟着钉，那几格余量就是「删掉的那格不会自己喊」的藏身处（口径同 5389／5923 那两枚「实测 N 格，钉到实跑」）：要么把这枚数改到实跑，要么在这条注释里写明为什么留余量');
  } else if (i4dSc.total < I4D_SCAN_CELLS_MIN) {
    bad.push('i4d 上游的常挂对照从下限 ' + I4D_SCAN_CELLS_MIN + ' 掉到 ' + i4dSc.total + ' 格 —— 删掉的那格不会自己喊');
  }
  var i4dPureNames = ['i4dSelfTest', 'i4dScanTest', 'ledgerSections', 'facadeClaimParse', 'i4dJudged',
    'anchorScanTest', 'dwTail', 'namedPages', 'anchorNorm', 'wsOf', 'anchorJudged', 'countHits',
    'facadeHistRows', 'histBatchInput', 'facadeHistBytes', 'facadeHistBuild', 'facadeRowLines',
    'numVerdict', 'facadeHistTest'];
  var i4dPureSrc = stripComments(read('tools/check.js'));
  // ---- 批次 455（队列 #266）：i4／i4b／i4c 共用的那几手（锚名表／口径尾巴／归一／射程）的常挂对照 ----
  //     补这一族的理由与批次 454 同形：这三支吃同一份 `s.mark`，锚名表与口径正则住在闭包里时外面喂不进去，
  //     改坏它尺面只会少几枚对象、不会自己红。⛔ 拿实跑枚数当下限（那一枚每轮都涨 = 自指分母）。
  var ancSc = anchorScanTest();
  if (!ancSc.total) {
    bad.push('i4／i4b／i4c 上游的常挂对照一格都没跑成（total=0）—— 合成尾巴压根没喂进去，等于这一维没跑（§5 同一形）');
  } else if (ancSc.pass !== ancSc.total) {
    bad.push('i4／i4b／i4c 上游的常挂对照 ' + ancSc.pass + '/' + ancSc.total + ' 格没过 —— 锚名表或口径正则被人改宽／改窄时，' +
      '这三支只会少几枚对象、不会自己红，所以这一族红才是那一族红的前兆：\n      ' + ancSc.bad.join('\n      '));
  } else if (ancSc.total > ANCHOR_SCAN_CELLS_MIN) {
    bad.push('i4／i4b／i4c 上游的常挂对照的地板比实跑松了 ' + (ancSc.total - ANCHOR_SCAN_CELLS_MIN) + ' 格（下限 ' + ANCHOR_SCAN_CELLS_MIN + '，实跑 ' + ancSc.total +
      '）—— 盘子涨了地板没跟着钉，那几格余量就是「删掉的那格不会自己喊」的藏身处（口径同 5389／5923 那两枚「实测 N 格，钉到实跑」）：要么把这枚数改到实跑，要么在这条注释里写明为什么留余量');
  } else if (ancSc.total < ANCHOR_SCAN_CELLS_MIN) {
    bad.push('i4／i4b／i4c 上游的常挂对照从下限 ' + ANCHOR_SCAN_CELLS_MIN + ' 掉到 ' + ancSc.total + ' 格 —— 删掉的那格不会自己喊');
  } else if (!ancSc.untouched) {
    bad.push('i4／i4b／i4c 上游的常挂对照把喂进去的锚名表改动了 —— 那颗判据不再是纯函数（下一格会被上一格污染）');
  }
  // ---- 批次 456（队列 #267）：门面尺寸史「读不回」那几支本体的常挂对照（纯内存，⛔ 起 git／读盘）----
  //     补这一族的理由来自批次 455 的注入取证（`python .workbuddy/t455-rev2-1fd1c8df.py`）：M10d 让 `git log`
  //     **真**读不回是红的（行为层有人盯），可 M10a 丢 `num.histWhy`、M10b 空史却把 `histCells` 报成非零、
  //     M10c 把 `unreadable` 改成 `good`、M10e 覆盖率那支吞掉 why —— 四发退出码都是 0、「数字维」那一段与基线
  //     逐字一致。正常盘况下 git 永远读得回，那几支从来没被东西从外面喂过（`读不回会红` ≠ `读不回的代码改坏会红`）。
  var fhSc = facadeHistTest();
  if (!fhSc.total) {
    bad.push('门面尺寸史上游的常挂对照一格都没跑成（total=0）—— 合成文本压根没喂进去，等于这一维没跑（§5 同一形）');
  } else if (fhSc.pass !== fhSc.total) {
    bad.push('门面尺寸史上游的常挂对照 ' + fhSc.pass + '/' + fhSc.total + ' 格没过 —— 那几支只在 git 读不回时才走，' +
      '改坏它们实跑尺面逐字不变，所以这一族红才是那一族红的前兆：\n      ' + fhSc.bad.join('\n      '));
  } else if (fhSc.total > FACADE_HIST_CELLS_MIN) {
    bad.push('门面尺寸史上游的常挂对照的地板比实跑松了 ' + (fhSc.total - FACADE_HIST_CELLS_MIN) + ' 格（下限 ' + FACADE_HIST_CELLS_MIN + '，实跑 ' + fhSc.total +
      '）—— 盘子涨了地板没跟着钉，那几格余量就是「删掉的那格不会自己喊」的藏身处（口径同 5389／5923 那两枚「实测 N 格，钉到实跑」）：要么把这枚数改到实跑，要么在这条注释里写明为什么留余量');
  } else if (fhSc.total < FACADE_HIST_CELLS_MIN) {
    bad.push('门面尺寸史上游的常挂对照从下限 ' + FACADE_HIST_CELLS_MIN + ' 掉到 ' + fhSc.total + ' 格 —— 删掉的那格不会自己喊');
  } else if (fhSc.noBatchProof) {
    bad.push('门面尺寸史上游的常挂对照在「log 读不回／零发」那两态里真去跑了 batch-check（' + fhSc.noBatchProof +
      ' 发）—— 失败态既不该拿半张史去比，也不该白起那一发');
  }

  // 同一枚口径正则剥完注释后盘上只许有一份源串（收之前是 3 份调用 + 1 份定义 = 4 份）。
  // 针从源串自己派生，⛔ 在这里再写一份正则字面量 —— 第一版就照抄了那枚前缀当针，结果针自己被数进去，
  // 尺报「有 2 份字面量」而盘上其实只有 1 份（判据的对象把判据自己算了进去，§5 判据自指同一族）。
  var litProbe = DW_TAIL_RE_SRC.slice(0, DW_TAIL_RE_SRC.indexOf('[') + 1);
  var dupLit = countHits(i4dPureSrc, litProbe);
  if (dupLit === -1) {
    bad.push('口径正则的独占维读不出（countHits 给了 -1）—— 针是空的，这一维不成立，⛔ 当「没有重复」');
  } else if (dupLit !== 1) {
    bad.push('「取回口径」那枚正则剥完注释在 tools/check.js 里有 ' + dupLit + ' 份字面量（要 1 份）—— ' +
      '多抄一份就是同一件事两种口径，将来谁只改其中一份，i4／i4b／i4c 会各说各话（§2 第 18 条同一族）');
  }
  i4dPureNames.forEach(function (nm) {
    var body = fnBodyAt(i4dPureSrc, nm);
    if (!body) {
      bad.push('tools/check.js 里找不到 ' + nm + ' 的函数体 —— 这一手是否纯内存无从可查');
      return;
    }
    if (/\b(gitOut|facadeSizeHist|rowLines|spawnSync|execSync|execFile|readFileSync|writeFileSync|require)\s*\(/.test(body)) {
      bad.push(nm + ' 的函数体里真调了 IO 的那一手 —— 常挂对照每轮都跑，那等于每次自检都在读 git/改盘');
    }
  });
  var ltxt = String(read('CHANGELOG.md') || '');
  num.byteClaims = (ltxt.match(/\*\*\d{4,6}\*\*\s*字节/g) || []).length;
  num.otherBytes = num.byteClaims - num.judged - num.stock;
  num.otherSec = (ltxt.match(/\*\*\d+(?:\.\d+)?\*\*\s*秒/g) || []).length;
  num.otherCnt = (ltxt.match(/\*\*\d{1,5}\*\*\s*(?:枚|项|格|条|节|发|例)/g) || []).length;
  if (num.mismatch.length) {
    bad.push('门面数字维不成立：' + num.mismatch.join('；') +
      ' —— 症状与锚维同一枚：那一格报了个「当天复量回来」的数，门面搬走之后没有任何东西追。' +
      '要么把那两个数改成那一天门面真是的尺寸（比对面 = main:README.md 按节日期在册那枚 blob），要么这一格别声称数字；' +
      '⛔ 不许为了让这一维闭嘴去改门面，也不许回头把判据放宽到「随便哪一发对得上就行」');
  }
  if (num.unreadable.length) {
    bad.push('门面数字维读不出：' + num.unreadable.join('；') +
      ' —— 单独占一格（§2 #12）：读不回既不能把那组数字判成谎，也不能当它已经对过（#20 同一族）');
  }
  // ---- j. verify 的期望必须**按通道**取（#203）----
  //     这一族的形状与 c 格刚好配对：c 管"不许把只读核验挡死"，j 管"核验问的话得问在对的通道上"。
  //     批次 149–153 实测：`verify preview` 拿**正式通道**的期望问预览那一发
  //     （要 omitone.zip 与 Omitone-manual.pdf 这两个名字、要 latest/download/omitone.zip 那条直链、
  //     要 tag 不落后 main），三条**结构上不可能成立**，退出码恒 1 ——
  //     而六件套第 ⑥ 件每轮收口都要跑它，恒红的验收等于没有验收（人会开始跳过这一步）。
  //     所以两边都要钉：**(1)** 期望表自己的逐格自测要跑绿且格数不掉；
  //     **(2)** `cmdVerify` 的函数体真的从那张表取期望（否则自测绿而核验仍写死，是最坏的一种绿）。
  var VERIFY_EXPECT_MIN = 10;
  var veOut = '', veStatus = null, veErr = null;
  for (var veAttempt = 0; veAttempt < 2; veAttempt++) {
    var vres = spawnSync(process.execPath,
      [path.join(__dirname, 'github-release.js'), 'verify-expect'],
      { encoding: 'utf8', timeout: 30000 });
    veErr = vres.error || null;
    veOut = String(vres.stdout || '') + String(vres.stderr || '');
    veStatus = vres.status;
    if (!vres.error || vres.error.code === 'ETIMEDOUT') break;   // 只有"起不来"值得重试
  }
  var veGrid = veOut.match(/自测通过（共 (\d+) 格）/);
  if (veErr) {
    bad.push('verify 通道期望的逐格自证没跑成' + (veErr.code === 'ETIMEDOUT' ? '（30 秒没返回）' : '（已重试一次）') +
      '：' + String(veErr));
  } else if (veStatus !== 0 || !veGrid) {
    bad.push('verify 通道期望自测退出 ' + veStatus + '，或那句「自测通过（共 N 格）」根本没打印（末行=' +
      JSON.stringify(String(veOut).split(/\r?\n/).filter(Boolean).slice(-1)[0] || '') +
      '）—— 退出码 0 而读不出格数就是"没跑到"，不是通过（口径同 a 格）');
  } else if (Number(veGrid[1]) > VERIFY_EXPECT_MIN) {
    bad.push('verify 通道期望自测' + '的地板比实跑松了 ' + (Number(veGrid[1]) - VERIFY_EXPECT_MIN) + ' 格（下限 ' + VERIFY_EXPECT_MIN + '，实跑 ' + veGrid[1] +
      '）—— 工具加了格子没人回来钉地板，那几格余量就是「删掉的那格不会自己喊」的藏身处（批次 458 把第 34 项那一族的「钉到实跑」推广到外工具 selftest，口径同 5389／5923）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
  } else if (Number(veGrid[1]) < VERIFY_EXPECT_MIN) {
    bad.push('verify 通道期望自测格数从下限 ' + VERIFY_EXPECT_MIN + ' 掉到 ' + veGrid[1] +
      ' —— 删掉的那一格不会自己喊，而这一族每一格各挡一种假绿（缺额／越界／prerelease／空清单／认不出的 tag）');
  }
  // (2) 真接线：cmdVerify 里不许再出现写死正式通道的那几处
  var veWire = [
    ['期望表按通道取（verifyExpectations(tag)）', /verifyExpectations\(\s*tag\s*\)/],
    ['缺额／直链／越界／prerelease 四格由 verifyChannelReadout 交回', /verifyChannelReadout\(\s*want\s*,\s*gotNames/],
    ['比对基准是 baseBranch 而不是写死的 main', /'\/git\/ref\/heads\/' \+ baseBranch/],
    ['基准分支读不出单独红（不许塌进"一致"）', /baseBranch\s*\|\|\s*String\(\s*rel\.target_commitish/],
    ['新增两格进退出码', /read\.foundForbidden\.length\s*\|\|\s*!read\.prereleaseOk/],
    ['按内容核对附件时用通道那张表（#203 的第四条：预览比到正式说明书）', /want\.assetTable\.filter/]
  ];
  if (!verifyBody) {
    bad.push('发版工具里找不到 cmdVerify 的函数体 —— j 格「期望表有没有真被用上」没处可查');
  } else {
    veWire.forEach(function (w) {
      if (!w[1].test(verifyBody)) {
        bad.push('cmdVerify 里没找到「' + w[0] + '」那一句 —— 期望表改了而核验没用它，自测照样绿（§2 #18 那一族）');
      }
    });
    if (/ASSETS\.map\(/.test(verifyBody)) {
      bad.push('cmdVerify 里还有 `ASSETS.map(` —— 期望附件名又回到写死正式通道，预览那一发的假红①回来');
    }
    if (/===\s*'omitone\.zip'/.test(verifyBody)) {
      bad.push('cmdVerify 里还有那句按 `omitone.zip` 判直链 —— 预览通道永远拿不到绿灯，假红②回来');
    }
  }

  // ---- k. 预览通道的口径全场只能有一份（队列 #97）----
  //     实测（2026-12-03/04）：AGENTS §3.8 那一行写着通道停了、下一行写「仍不发」，而同一个文件
  //     §1.1 的收口六件套 ⑥ 与 §3.8 后段「发预览包 = 每轮收口的固定动作」、HANDOVER 页首、
  //     门面 README 第 22 行都在说"每轮都在发"—— 两族话同时躺在跟踪文档里三个批次，一条尺没有。
  //     表现不是报错，是下一轮照着 §3.8 那句**不发预览包**，于是 #200「预览包附件已过期」那一族回来。
  //     判据：**口径由真源读回来，不在这格里再写一遍布尔**（§2 #18「不许把结论写死进尺」同一族）——
  //       · §1.1 那一格读得出「把预览包发出去」→ 正在发 → 任何一页再写"通道停了"那一族句子都点名红；
  //       · 那一格读得出的是"不发"那一族 → 已停 → 反过来「已恢复发／每轮收口发一发」红；
  //       · 那一格两样都读不出 → **单独红**（§2 #12：真源断了不许塌进"没问题"）；
  //       · 文件本身读不出 → 单独说一句，不许当成"没有命中"。
  //     两族各 0 命中不算红：停了而没人提是合法状态，这一格拦的是**并存**与**真源被改走**。
  //     ⚠️ 这句说明与被扫的每一页都**不许照抄那两族原句**（§5「一句说明自己就在被扫的文档里」）——
  //       所以这里只描述形状，真句子在 AGENTS §1.1 与 §3.8 里各留一处。
  var STANCE_ANCHOR = '收口六件套';
  var agentsText = exists('AGENTS.md') ? read('AGENTS.md') : '';
  var agentsLines = agentsText.split(/\r?\n/);
  var stance = 'unreadable';
  for (var ai = 0; ai < agentsLines.length; ai++) {
    if (agentsLines[ai].indexOf(STANCE_ANCHOR) === -1) continue;
    var stanceWin = agentsLines.slice(ai, ai + 5).join('\n');
    if (stanceWin.indexOf('把预览包发出去') >= 0) { stance = 'publishing'; break; }
    if (/预览包[^。\n]{0,8}不发|预览[^\n]{0,12}暂停/.test(stanceWin)) { stance = 'paused'; break; }
  }
  //   ⚠️ 第二族是批次 289 收尾补的：说明书里那句「本实验版冻结，不提供下载渠道」当时**尺读不到**
  //     （第一族只认「暂停 / 仍不发 / 再放出」三个动词），于是"扫 6 页 0 处反着说"打印的是绿，
  //     而盘上真有第 6 处 —— 覆盖不全的尺比没有尺更贵，因为它会产出一句自洽的"已经对过账"（§2 #12）。
  //     这一族只认**主语是实验版/预览**的那一族冻结句：`稳定版已冻结`（§3.8 与门面的现行口径）
  //     必须 0 命中，否则尺会误报（§5「会误报的守卫和没有守卫一样害人」）。
  var STOP_SHAPE = /(预览[^\n]{0,12}暂停|预览包仍[^\n]{0,8}不发|恢复预览时再放出|(实验版|预览包|预览版)[^。\n]{0,12}冻结|(实验版|预览[^\n]{0,8})[^。\n]{0,14}不提供下载|冻结[^。\n]{0,12}不提供下载)/g;
  var GO_SHAPE = /(预览通道已恢复发|每轮收口发一发|每轮收口都发|预览包每轮收口都在发|跟着实验支线每轮都在更新)/g;
  if (stance === 'unreadable') {
    bad.push('读不出 AGENTS §1.1「' + STANCE_ANCHOR + '」里预览包那一格（正说反说两种形状都扫不到）—— ' +
      'k 格没有基准可对，不许当成通过：要么把真源那一句写回来，要么把这条口径挪去别处并同步改这一格');
  } else {
    // 批次 290 加宽：这两页也直接对用户说「预览版／实验版」，而口径相反的那句话当时正躺在
    // release-notes-1.3.3.md 里（把实验版写成正式版）。版本号从 manifest 读回来，不抄文档（§2 #21）。
    var rnVer = '';
    try { rnVer = gate.readChannelNames().version || ''; } catch (e9) { rnVer = ''; }
    var rnPage = 'release-notes-' + (rnVer || '版本号读不出') + '.md';
    var stanceDocs = [['README.md', readme], ['AGENTS.md', agentsText],
      ['HANDOVER.md', exists('HANDOVER.md') ? read('HANDOVER.md') : ''],
      ['tools/README.md', exists('tools/README.md') ? read('tools/README.md') : ''],
      ['docs/manual.html', manual],
      ['release-notes-preview.md', exists('release-notes-preview.md') ? read('release-notes-preview.md') : ''],
      [rnPage, exists(rnPage) ? read(rnPage) : '']];
    if (isExp && facade) stanceDocs.push(['main:README.md', facade]);
    var stanceClash = [];
    var stanceUnread = [];
    stanceDocs.forEach(function (d) {
      if (!d[1]) { stanceUnread.push(d[0]); return; }
      var dl = d[1].split(/\r?\n/);
      var shape = stance === 'publishing' ? STOP_SHAPE : GO_SHAPE;
      for (var li = 0; li < dl.length; li++) {
        shape.lastIndex = 0;
        var hit = shape.exec(dl[li]);
        if (hit) stanceClash.push(d[0] + ':' + (li + 1) + ' 「' + hit[0] + '」');
      }
    });
    if (stanceClash.length) {
      bad.push('预览通道口径与真源（AGENTS §1.1 = **' + stance + '**）相反的还有 ' + stanceClash.length +
        ' 处：' + stanceClash.join('、') + ' —— 两族话并存时下一轮照着另一族做事，' +
        '而这一族不报错、只表现为"预览包没人发"或"说明书教人别下"');
    }
    if (stanceUnread.length) {
      bad.push('k 格有几页读不出（缺文件或空）：' + stanceUnread.join('、') +
        ' —— 读不出单独说话，不许并进"0 处相反"（§2 #12）');
    }
  }

  // ---- k2. 台账里「本轮不发预览包」那一族口径已废止（批次 505／队列 #316，作者裁定：每轮都发，写死）----
  //     k 格管的是**页面文本**里两族口径并存，射程不含 CHANGELOG 的历史段 —— 那 38 枚旧口径正是从这条缝里
  //     一路躺到批次 398 的（批次 289 当场记了一句「这一句与盘上做法相反」，此后 106 批没人再写）。
  //     k2 管**台账**：结案线之后任何一段再出现「不发预览包」即红并逐枚点名；「不重打预览包／预览包不重发」
  //     说的是同一轮发完之后补账那一发，是合法格（两族混成一格 = 下一轮要么删历史要么干脆不写发布腿）。
  var PREVIEW_BAN_ENDED = 398;    // 结案线 = 台账里最后一枚「不发预览包」所在批次，**现读自盘**（下面与 maxNo 不齐就红）
  var PREVIEW_BAN_CELLS_MIN = 11;  // 实测 11 格，**钉到实跑**：删一格当场红，加格没回来钉也当场红（口径同 `WB_CELLS_MIN` 那一族两向）
  var pbSelf = previewBanTest();
  var clText44 = exists('CHANGELOG.md') ? read('CHANGELOG.md') : '';
  var pb = previewBanScan(clText44, PREVIEW_BAN_ENDED);
  if (pbSelf.bad.length) {
    bad.push('k2 自己的对照没跑绿：' + pbSelf.bad.join('、') + ' —— 尺自己红的时候不许拿它判台账（§5 判据自指＝永远绿的空尺）');
  } else if (pbSelf.total > PREVIEW_BAN_CELLS_MIN) {
    bad.push('k2 常挂对照的地板比实跑松了 ' + (pbSelf.total - PREVIEW_BAN_CELLS_MIN) + ' 格（下限 ' + PREVIEW_BAN_CELLS_MIN + '，实跑 ' + pbSelf.total +
      '）—— 加格没回来钉，账面那枚数就还是旧的一维；改的永远是常数，不是把对照删掉凑数');
  } else if (pbSelf.total < PREVIEW_BAN_CELLS_MIN) {
    bad.push('k2 常挂对照的格数从下限 ' + PREVIEW_BAN_CELLS_MIN + ' 掉到 ' + pbSelf.total + ' —— 删掉的那格不会自己喊，也不要顺手把下限改小');
  }
  if (!clText44) {
    bad.push('CHANGELOG.md 读不出 —— k2 没有基准可对，⛔ 把"没跑"读成"口径已结案"（§2 #12）');
  } else if (!pb.heads) {
    bad.push('CHANGELOG 里一枚批次标题都没切出来 —— k2 的切节口径与 i 族共用的那枚正则对不上，' +
      '单独占一格，不许塌进"0 处违例"这种最坏的绿');
  } else if (!pb.hits) {
    bad.push('台账现读不到任何一枚「不发预览包」（已切出 ' + pb.heads + ' 段）—— 结案线 ' + PREVIEW_BAN_ENDED +
      ' 失去盘证：要么历史被回改了（append-only 破了），要么这一维该整体退役并同步删掉 k2；⛔ 靠推高结案线让这一格闭嘴');
  } else if (pb.maxNo !== PREVIEW_BAN_ENDED) {
    bad.push('结案线写的是批次 ' + PREVIEW_BAN_ENDED + '，盘上现读最后一枚「不发预览包」在批次 ' + pb.maxNo +
      ' —— 两枚不齐：推高了＝放行新一轮不发，推低了＝历史被回改。要么把台账改回来，要么在这一格写明线该挪并同步作者口径');
  }
  if (pb.viol.length) {
    bad.push('结案线（批次 ' + PREVIEW_BAN_ENDED + '）之后还有 ' + pb.viol.length + ' 枚「不发预览包」：' +
      pb.viol.map(function (x) { return '批次 ' + x.no + '（磁盘第 ' + x.ln + ' 行）'; }).join('、') +
      ' —— 作者 2026-12-25 已裁「预览包每轮收口都发，⛔ 拿进包 0 份当豁免」，这一族句子再出现，下一轮就照着它漏做六件套⑥');
  }
  if (pb.orphans) {
    bad.push('另有 ' + pb.orphans + ' 枚「不发预览包」写在第一枚批次标题之前（无处可挂）—— 既不判违例也不当没有，点名让人把它挪进段内或改写');
  }

  if (bad.length) {
    fail('实验支线发布闸没接牢（这族事故的表现是「下载的人装到了实验版」，而每条命令都打印成功）：\n      ' +
      bad.join('\n      '));
    return;
  }
  pass('实验支线发布闸（通道 ' + (isExp ? 'exp' : 'stable') + '；闸自带 ' + cells + ' 格对照全对，' +
    'release / replace-asset / preview 问在联网之前，verify 照旧放行且期望按通道自测 ' +
    (veGrid ? veGrid[1] : '?') + ' 格全绿，' +
    '文档手抄 ' + docHits.length + ' 处逐处同闸的 ' + cells + ' 格（' + docHits.join('、') + '），' +
    '预览附件名与 prerelease 与发布后回读三格齐，' +
    '预览通道口径：真源读回 **' + stance + '**，扫 ' + stanceDocs.length + ' 页、与它反着说 0 处' +
    (stanceUnread.length ? '（读不出 ' + stanceUnread.length + ' 页）' : '') + '，' +
    '预览包口径结案（k2）：线 ' + PREVIEW_BAN_ENDED + '／台账 ' + pb.heads + ' 段里旧口径 ' + pb.hits + ' 枚（引号提及 ' + pb.quoted + ' 枚只数不判）（最后一枚在批次 ' + pb.maxNo + '）→ 线后违例 ' + pb.viol.length + '／无处可挂 ' + pb.orphans + '，k2 自带 ' + pbSelf.total + ' 格纯内存对照全对（下限 ' + PREVIEW_BAN_CELLS_MIN + '），' +
    '门面逐轮登记：批次 ≥' + FACADE_FROM + ' 共 ' + ledger.total + ' 节，引门面 ' + ledger.cited +
    ' 条、写明不用补 ' + ledger.waived + ' 条（比对面 ' + ledgerCorpus.length + ' 份），旧节今天全取不到 ' +
    (ledger.notFound.length + ledger.rolled.length + ledger.rollUnreadable.length) + ' 枚 = 已滚走 ' +
    ledger.rolled.length + '／史读不回 ' + ledger.rollUnreadable.length + '／从来没说过 ' + ledger.notFound.length +
    (ledger.rolled.length ? '（逐枚：' + ledger.rolled.join('；') + '）' : '') + '，' +
    '锚维（只判批次 ≥' + anchor.from + '，写明的那一份都回翻）：可判 ' + anchor.judged + ' 枚 → 口径与片段都对 ' + anchor.good +
    '／没写口径 ' + anchor.noDecl.length + '／口径不唯一 ' + anchor.ambiguous.length +
    '／那一份读不回 ' + anchor.unreadable.length + '／写明却取不到 ' + anchor.mismatch.length +
    '／比对面后来滚走 ' + anchor.rolled.length + '／滚动史读不回 ' + anchor.rollUnreadable.length +
    (anchor.rolled.length ? '（逐枚：' + anchor.rolled.join('；') + '）' : '') +
    (anchor.judged ? '' : '（本轮没有可判对象：新节都写「不用补」，这一维没跑不等于锚维都对了）') +
    '；存量只数不判 ' + bk.total + ' 枚 = 门面 ' + bk.facade + '／只预览页 ' + bk.preview +
    '／只正式版说明 ' + bk.official + '／只说明书 ' + bk.manual + '／跨两份 ' + bk.multi + '／四份都取不到 ' + bk.none +
    '（行内写明过出处 ' + bk.decl + '／什么都没声明 ' + bk.bare + '；不在门面 ≠ 当轮说谎 —— 那四份比对面都会自己搬句子）' +
    '声称维（只判批次 ≥' + claim.from + '，写明的那一份都回翻）：可判 ' + claim.judged + ' 枚 → 那句真在写明的口径里读到 ' +
    claim.good + '／口径不唯一 ' + claim.ambiguous.length + '／那一份读不回 ' + claim.unreadable.length +
    '／写明却取不到 ' + claim.mismatch.length + '／声称了却没给原话 ' + claim.noSpan +
    '／比对面后来滚走 ' + claim.rolled.length + '／滚动史读不回 ' + claim.rollUnreadable.length +
    (claim.rolled.length ? '（逐枚：' + claim.rolled.join('；') + '）' : '') +
    (claim.judged ? '' : '（本轮没有可判对象，这一维没跑不等于声称维都对了）') +
    '；存量「不用补」已带口径与原话的 ' + claim.stockWaived + ' 枚只数不判，' +
    'i4d 本体自带 ' + i4dSt.total + ' 格纯内存对照全对（吸收批次 452 那六发一次性夹具），' +
    'i4d 上游自带 ' + i4dSc.total + ' 格（切节／切数字／提 sha／射程边界都走同一份代码，⛔ 闭包内抄件），' +
    'i4／i4b／i4c 上游自带 ' + ancSc.total + ' 格（锚名表／口径尾巴／去空白剥标签／射程边界同一份代码，外加口径字面量独占 ' + dupLit + ' 份），' +
    '门面尺寸史上游自带 ' + fhSc.total + ' 格（log 文本→行／batch-check 文本→字节／五态判据／数字维判定顺序同一份代码，外加「失败态不跑 batch-check」的证物），' +
    '数字维（只判批次 ≥' + num.from + '，按「那一节的日期」问当天在册那枚，比对面 = main:README.md ' +
    (num.histCells ? '的 ' + num.histCells + ' 发尺寸史' : num.histWhy ? '尺寸史读不回（' + num.histWhy + '）' : '的尺寸史本轮没建') +
    '）：可判 ' + num.judged + ' 枚 → 当天就对 ' + num.good + '／格里点了当天在册那一发 ' + num.bySha + '／对不上 ' + num.mismatch.length +
    '／读不出 ' + num.unreadable.length + '／只报字节没报行 ' + num.noLines +
    (num.judged ? '' : '（本轮没有可判对象：批次 ≥' + num.from + ' 的门面那一格里一枚数字声称都没写，这一维没跑不等于数字都对过；' +
      '但也不等于尺找不到对象 —— 切节／切数字／提 sha 那 ' + i4dSc.total + ' 格常挂对照就在下面同一行自证跑过；' +
      '实跑枚数⛔不当判据：它每轮都在涨，钉住它 = 又一枚自指分母）') +
    '；存量 ' + num.stock + ' 枚只数不判（按现行判据复量：当天就对 ' + num.stockPass + '／会红 ' + num.stockWould +
    ' —— 会红那几枚是立尺之前的账，⛔ 不回改）；同一份台账里射程外的数字型声称 = 别处字节族 ' + num.otherBytes +
    ' 枚／秒族 ' + num.otherSec + ' 枚／当场计数族 ' + num.otherCnt +
    ' 枚（那三族落完盘没有第二个来源能算回来，⛔ 这一维绿不等于台账数字都有尺），' +
    '批次号断档：板收口 ' + gap.board + ' 枚' + (gap.boardRead ? '' : '（板读不出，只跑了 HANDOVER 那一维）') +
    ' + HANDOVER 每轮 ' + gap.hand + ' 行 → CHANGELOG 缺节 ' + missAll.length + ' 处' +
    '（板上另有 ' + gap.boardOff + ' 枚不写批次号的收口标题，只数不判），' +
    '门面按通道分边：工作树=' + (isExp ? '工作笔记（指针已带，未抄门面）' : '门面') +
    '、门面那一份（' + facadeFrom + '，' + facade.length + ' 字）带实验版入口且不撞稳定名字）');
}

// ---------------------------------------------------------------------------
// 35. 本地自愈「医生」的规则表，必须对着代码里真发出去过的那句日志
//     （真源 tools/audit-diagnose-needles.js，判断层在 libs/diagnose.js）
//
//     为什么要有这一条：规则靠 `message.indexOf(needle)` 命中日志环，needle 写错
//     **不抛、不红、不留日志** —— 只会让那一条规则一辈子不触发，用户点开「诊」
//     永远看到「这次没查出问题」。AGENTS §2 #22 记过同一族现场（按中文语义猜词表，
//     四格全 0 条），差别是那次是临时探针，**这一条是常驻功能**，猜错就一直错下去。
//     与第 32 项的分工：那条量**说明书教的字样**，这一条量**判断层自己吃的字样**。
//     a–f 各独立承重，摘掉任意一格都要红（本轮 reverse130 逐格验过）：
//       a 逐格对照的**名字清单**钉在这里 —— 只改审计里的期望不能蒙过这道闸（口径同 24/31/32）
//       b 审计 `--selftest` 退出 0，且那句「对照格数: N」不许掉到下限以下
//       c 第 32 项那把尺的 `keepShape` 不许被退回（形状筛会把**整句中文**的日志名一起丢掉，
//         于是 foreign-ext 那一条规则永远命中不了 —— 实测踩过）
//       d `libs/diagnose.js` 被 manifest 与 popup.html **两处**加载（少一处就是"点了没反应"）
//       e 判断层保持纯函数（代码里不许出现 `chrome.` / `document.` / `window.`），
//         否则这条闸在 node 里 `require` 不动，而 `selfCheck()` 也再没人跑得起来
//       f 「本地自愈」这句用户看得见的提示在 README 与说明书可见正文里都还在（#163 硬要求），
//         且两份工具索引指得到真源（找不到就会有人重写第二份，AGENTS §2 #4）
//     批次 343 在这一项里加**判据 10**（放弃／媒体隔离一族逐条要有针），不新开项号：
//       同一份文件、同一把尺、同一个证人 —— 另开一项会把「规则表对不上代码」拆成两处各说一半。
//       名单真源是 `libs/diagnose.js` 的 `GIVEUP_FAMILY`，门槛从 `content.js` 读回来，
//       这把尺里不抄第二份（AGENTS §2 #23）；说话门槛那一格还顺手逮了 `null >= 0` 的强转（§2 #12 族）。
//     批次 375 在这一项里加**判据 11**（按钮那三样接线），同样不新开项号：加 V/W/X 三格对照。
//       沙盒局 B 量的三件都在界面上，判断层的 `selfCheck()` 全绿一格也管不到 ——
//       字样表（`pet.js` 的 `DIAG_ACTION_LABEL`）与规则表 action 双向相等、学习页正则两处逐字同图案；
//       两处都读不出／只读到一处各占一格，别把「没验到」打印成「都对得上」（AGENTS §5 那条自指空尺）。
//     批次 379 在这一项里加**判据 13**（落点维：按钮够不够得着它抱怨的那份账），同样不新开项号：加 AG–AM 七格。
//       现场形状不是报错而是**按完还是同一条**：`media-giveup` 与 `task-giveup` 挂同一枚「重载这一页」，
//       可这两份名单一份在 `WeakMap`（吃 F5）一份在 `localStorage`（扛 24 小时），同一枚按钮不可能两边都治。
//       落点种类抄在 `tools/audit-diagnose-needles.js` 的 `GIVEUP_STORE_PROOF` 里，每行带一枚盘上探针，
//       探针扫不到就是 `unreadable` 单独一格（抄的表会烂，不许按旧表判成通过）；换动作让某一型退出射程时
//       印 `none` 而不许悄悄变绿（§5 批次 315 同族：判据自指 = 永远绿的空尺）。
//     批次 380 在这一项里加**判据 14**（页面维：话里指的那一页是不是账真正住的那一页），同样不新开项号：加 AN–AU 八格（AT 与 AU 把探针失灵的两因分开钉，省一格就等于少钉一支）。
//       与 13 的分工：13 量**按钮的作用域**够不够得着那份账，14 量**这句话指的页面**对不对 —— `course-home-unreadable`
//       那一条 `action` 是空的，13 那一维射程里根本没有它，旧句子「刷新课程首页再看一次」因此一直绿着过了两轮尺。
//       盘上证据：首页进度是后台自己拼地址 fetch 的（`background.js` 的 `COURSE_HOME_BASE`），答案记在学习页内存
//       那份 `_courseProbeCache` 里，只有重载学习页才会重新问一次 —— 刷新用户开着的那一枚首页一个字都改变不了。
//     批次 381 在这一项里加**判据 15**（散文数维：规则表上方那行注释数的动作个数 == 表里真读到的型数），同样不新开项号：加 AV–AZ 五格。
//       现场形状不是逻辑错而是**注释从写下那天就没对过**：`git show aeca5ed:libs/diagnose.js` 量回来那一发的 action
//       同样是 `reload` + `open-settings` 两型，注释却写「其余三个」—— 它不是被后来的改动甩下的，是照直觉写的。
//       一型动作都没挂时印 `n/a` 而不是"通过"（那一族由判据 5 的「白挂的按钮」说话）；AM 格自己把注释口径带上，
//       否则散文维会在别人的格子里顺手多报一句（AGENTS §5「一条注入只破一层」）。
//     批次 382 在这一项里加**判据 16**（页面承载维：学习页那一发气泡印了什么、挂没挂落点），同样不新开项号：加 BA–BF 六格。
//       为什么这一维非单列不可：判据 5／11／12／13／14 量的全是弹窗「本地体检」那张卡片，而页面那一侧
//       从 content.js 量回来的是 `doctorDeliver`／`pagePetSayFrom`／`pagePetSay` 三段函数体**零枚建议、零个落点**
//       （CSS 还是 `pointer-events:none`，气泡 4600ms 自己消失）——「卡片都对得上」会被读成「医生说的那句都对得上」，
//       这正是 #188 说的半截账。建议与落点是**从函数体里数出来的**、不是写死 0：有人把裁决落地就先红并点名。
//       整份读不到／探针扫不到／函数体取不出／表被清空各占一格（BD／BE／BF），都不许塌进「页面侧本来没话说」。
// ---------------------------------------------------------------------------
function checkDiagnoseRuleTable(manifest) {
  var audit;
  try {
    audit = require('./audit-diagnose-needles.js');
  } catch (e) {
    fail('医生规则表对账加载失败：' + String((e && e.message) || e) +
      '\n      真源是 tools/audit-diagnose-needles.js —— 它被改名或删除时，这条闸正在"少查一处还打印全绿"');
    return;
  }
  var bad = [];

  // ---- a. 对照格的名字清单 ----
  // ⚠️ 清单写死在这里，不吃审计自己的 CELLS：改了审计里的 pin 文案不能把某一格悄悄换掉。
  //    （AGENTS §5「断言名字里的清单要和谓词一一对应」——名字承诺了什么，就得要求什么。）
  var PINS = [
    'A 干净夹具 → 0 条',
    'B needle 代码里没有 → 点名那条规则',
    'C 只在注释里提到 → 两条 needle 都算没发过',
    'D 名字长在别的调用里（不是 emit 那一发）→ 不算',
    'E 同一条 needle 属于两条规则 → 点名两条',
    'F needles 为空 → 恒不触发要响',
    'G 动作弹窗不认 → 点名那个动作（顺带 reload 变白挂）',
    'H severity 越界 → 点名那一格',
    'I title 超上限 → 会被截断要响',
    'J 推进字样没发过 → 单独点名',
    'K 规则表空 → FATAL（不许打印通过）',
    'L 弹窗源码读不到而规则有动作 → FATAL',
    'M 弹窗白挂一枚没人发的动作 → 点名',
    'N selfCheck 没通过 → 转述它自己的话',
    'O 阴性对照：注释与真代码混在一处，真代码那一发必须算发过',
    'P 整句中文的日志名必须收进真源（承重：不许退回第 32 项那条 `[a-z]` 形状筛）',
    'Q 一族名单读不出 → 单独说话（不许塌进「都覆盖了」）',
    'R 一族里的名字代码里没发过 → 点名那一条（承重：#139 摘掉名字要响）',
    'S 名字真发得出来却没有针命中 → 点名补规则（承重：摘掉规则 needles 就是这个形状）',
    'T 有针但那条规则低于说话门槛 → 点名「她也一个字都不会说」',
    'U 说话门槛读不出 → 单独占一格（不许按"门槛 0"放行）',
    'V 字样表与动作集合两个方向都不对 → 各点名（少一型画不出按钮 / 白登记一行）',
    'W 字样表整块读不出 → 单独说话（不许打印「按钮都对得上」）',
    'X 学习页正则两处漂了 → 点名两边；只读到一处也算没验到',
    'Y advice 承诺按钮做不到的那一步 → 点名那条规则（#182 裁①口径）',
    'Z 同句写明那一发是手动做的 → 不报（绿控：不许一刀切禁掉"扩展"两个字）',
    'AA advice 引的界面字样盘上扫不到 → 点名那枚字样与引用它的规则',
    'AB 界面字样三份都读不出 → 单独说话（不许打印「都对得上」）',
    'AC 三支一条都没扫到 → 各自打印 none（绿控：没扫到不许塌成通过）',
    'AD 卡片 note 引的界面字样盘上扫不到 → 点名那枚字样并写明是 note 在引它',
    'AE note 整发取不出（petDiagAction 改名或删了）→ 单独说话（不许打印「都对得上」）',
    'AF note 与 advice 引同一枚假字样 → 只报一次而两个出处都点名（绿控：不许按来源数两遍）',
    'AG 落盘那一型却说"重载就清掉" → 点名假出路',
    'AH 落盘那一型挂着按钮却只字未提"重载不清它" → 点名（#184 现场形状）',
    'AI 内存那一型说"重载清不掉" → 点名低估出路（同族反方向）',
    'AJ 落盘那一型写明"重载不清这份名单" → 不报（绿控：只许讲清，不许一刀切禁掉"重载"）',
    'AK 落点表被清空 → 单独说话（不许把"没行可判"读成通过）',
    'AL 抄的表对不上盘（名单落点被搬走或改名）→ 单独说话并给出处',
    'AM 那一型换了动作（不再挂重载按钮）→ 不报，但射程要印成 none（绿控：缩了要看得见）',
    'AN 后台自抓那一型让用户刷新首页却不讲清 → 点名假落点（#186 现场形状）',
    'AO 否了旧落点又点出真正会重新触发的那一发 → 不报（绿控：只许讲清，不许一刀切禁掉"首页"两个字）',
    'AP 只否了旧落点、没给真正会重新触发的那一发 → 点名（同一族的第二张脸）',
    'AQ 就在这一页那一型却说"重载这一页没用" → 点名低估出路（反方向）',
    'AR 「回课程首页看未完成的任务点」不是刷新指认 → 不报且射程印 none（绿控：防误报去补作业那句）',
    'AS 页面维那张表被清空 → 单独说话（不许把"没行可判"读成通过）',
    'AT 页面维的探针扫不到盘上的字（落点被搬走或改名）→ 单独说话并给出处',
    'AU 页面维的出处整份读不到（文件被删或改名）→ 单独说话并点名是哪一份',
    'AV 注释数的动作个数 == 表里读到的型数 → 不报（绿控：对上时不许顺手多报一句）',
    'AW 注释写"其余三个"而表里只有两型 → 点名两边（#187 现场形状）',
    'AX 锚句改了措辞或整行删掉 → 单独说话（不许把"扫不到"塌成通过）',
    'AY 锚句在但数词读不出（写成「其余几个」）→ 单独说话（不许猜一个数）',
    'AZ 注释源码整份读不到（文件被删或改名）→ 单独说话并点名是哪一份',
    'BA 页面承载维探针全中、函数体里零枚建议零个落点 → 不报（绿控：这一维对上时不许顺手多报一句）',
    'BB 气泡开始把建议印进去 → 点名哪一段（#188 落地了要先搬台账）',
    'BC 页面那一发开始挂落点 → 点名是哪一段的哪一种',
    'BD 承载探针扫不到（那一发改了措辞或搬走了）→ 单独说话并给原文',
    'BD-2 问模型的 280 封顶挪走（换成读自环境）→ ask-cap 单独红并点名，不许整维照旧绿',
    // BD-3／BD-4 是批次 396（队列 #193 裁「气泡单独分档」）新加的两格：档位常量与档位取证格各占一格。
    'BD-3 医生档那枚常量挪走（换成读自环境）→ doctor-cap 单独红，不许整维照旧绿（#193 落地）',
    'BD-4 生效档位不再覆写进取证格（只写 sayLine）→ say-cap 单独红（档位读不回等于没分档）',
    'BE content.js 整份读不到 → 单独说话（不许读成「页面侧本来就没话说」）',
    'BF 承载那张表被清空 → 单独说话（不许把"没行可判"读成通过）',
    'BG 出路覆盖维正控：表里两枚出路在手册与 advice 两边都逐字扫到 → 不报（批次 383）',
    'BH advice 漏掉手册教的那条出路 → 点名漏了哪一条（#189 的形状）',
    'BI 手册那一句被改写 → 单独说话（不许读成「advice 写了就行」）',
    'BJ 表里点名的那一型在规则表里没了（改名/删除）→ 单独说话（不许读成通过）',
    'BK 出路那张表被清空 → 单独说话（不许把"没行可判"读成通过）',
    'BL 手册整份读不到 → 单独说话（不许读成「手册没教，所以 advice 不用写」）',
    'BM hint 出路维正控：一行不点名开关、一行点名且出路真读它 → 不报，射程印 1（批次 384）',
    'BN hint 点名那枚开关而出路一个字都不读它 → 点名假出路（#190 现场形状）',
    'BO hint 那句被改写或搬走（needle 逐字扫不到）→ 单独说话（不许读成「这条提示不存在，所以没假话」）',
    'BP 出路那一头的函数体取不出（方法改名或整发删了）→ 单独说话（不许拿整份文件顶班）',
    'BQ hint 那张表被清空 → 单独说话（不许把"没行可判"读成通过）',
    'BR 取证面缺一份（剥注释与未剥两份只交回一份）→ 单独说话（不许拿在手的那一份冒充核过）',
    'BS 注释里那句假话只有未剥面扫得到：raw 行走未剥面→点名，关掉 raw→当场报"扫不到"（两格各占各的）',
    'BT 点名开关却同句否认它管用 → 不报并数进 hintDeny；把否认挪到下一句 → 照样红（绿控：不许一刀切禁掉开关名）',
    'BU 第三支正控：散文把否认写在开关名**前面**（不用开 X）且那条路确实不读 → 不报，数进 hintDenyOk 而不是射程（批次 404 / #207）',
    'BV 第三支反脸：散文说不用开，出路那条路却在读这枚开关 → 当场红并印出命中数（话与代码分家）（批次 404 / #207）',
    'BW 第三支不是免死金牌：同一行把「不用开 X」改成「要开 X」（推荐）→ 掉进推荐支、reads=0 照样红（两向都分辨）（批次 404 / #207）',
    'BX 头部否认要**紧贴**开关名：「不必着急，开 X 就能补回来」是推荐，不许被半句外的裸「不必」读成否认（批次 404 / #207）',
    'BY 两族同时在场各说各的：一行把不需要说成出路、一行把出路说成不需要 → 判定单占一格，谁都不顶掉谁（批次 404 / #207）',
    // ⚠️ 下面四枚都是**补抄**，不是新格：`BC-2` 是批次 389 加进 CELLS 却没抄进这份名单的（当时只核
    //    「PINS 有而 CELLS 没有」那一向，反向零尺，所以它连着批次 390 那一整轮 check 都没吭声）；BL-2／BL-3／BL-4 是批次 391 新加的。
    'BC-2 上限那一发搬走了、调用点自己抄一份 → cap-wired 单独红（不许只钉 cap 就当对上）',
    'BL-2 手册短语还在、整句被改写 → 单独说话（`manualLine` 是第二把钉子，不许被 `doc-moved` 顶掉）（批次 391）',
    'BL-3 表里那一行没写手册原句 → 单独说话并点名（抹掉锚栏比改写手册更安静，不许读成「锚过了」）（批次 391）',
    'BL-4 手册整份读不到时射程分母照印（读不出≠没覆盖：这一格钉的是数与判定各自说话）（批次 391）',
    // 批次 407（队列 #210，判断栏裁 C）新增五格：剥注释那一面自本批起按文件后缀分派，
    //    `.html`/`.htm` 多认 `<!-- … -->`；抄名单这一发本身也被第 35 项双向核着（批次 391 立的反向那一向）。
    'BZ html 那一面认 `<!-- -->`：被注释包住的 needle 在剥注释取证面上读不回，raw 那一面照旧留着它（#210 的假在场形状）',
    'CA 分派不是全局：同一串写成 `.js` 时 `<!--` 照旧是普通字符，而引号（属性值）里的那一枚两边都不开注释（批次 407 / #210）',
    'CB 没闭合的 `<!--` 一路遮到文件尾（宁可多遮，少遮等于把注释读成在场）；同一路仍认 `/* */`（`<style>` 那一块）（批次 407 / #210）',
    'CC 另两路取证面（giveup／landing）也吃同一枚分派：写在 `.html` 注释里的旧说法不许再被读成在场，而 `.js` 那一路一字不动（批次 407 / #210）',
    'CD 发日志名那一面同样吃分派：`.html` 里被 `<!-- -->` 包住的 `emitRuntimeLog` 不算发过，`.js` 里同一串仍按 JS 口径算发过（批次 407 / #210）',
    'CE 判据 12 的字样面吃剥注释：`.html` 里被 `<!-- -->` 包住的按钮字样必须算扫不到，同一份里注释外的活字样不许被吞（批次 409 / #212 的假在场那一形）',
    'CF html 那一路不认 `//`：正文里 `edge://…` 后面那枚可见字样必须留在面上、也不许一路遮到文件尾；同一串写成 `.js` 时行注释照旧（批次 409 / #212 判据 A）',
    'CG 真仓三面：剥注释之后被引的界面字样仍全部扫得到，手册 `edge://settings` 那一行的「效率模式」还在面上，且字样面真剥掉 3000 字以上（证人脸：接了掩码不等于掩码在空转）（批次 409 / #212）',
    // 批次 413（队列 #216）新增四格：判据 17 的手册对照面从此吃剥注释那一份，
    //    假在场／整页被盖／接线断在原文面／掩码空转 各占一格，抄名单这一发本身也被双向核着。
    'CH 判据 17 的对照面吃剥注释：出路那句被 `<!-- -->` 包住必须红 `doc-commented`，同一份里注释外的活句不许被吞（批次 413 / #216 的假在场那一形）',
    'CI 剥面为空而原文非空 → 红 `doc-invisible`（整页出路都在注释里，不许塌进 `no-doc`：那格的处置是去找文件）（批次 413 / #216）',
    'CJ 只交剥面不交原文 → 红 `no-raw-face`（接线断在注释维这一手，不许照旧读成 covered；带原文那一发必须照旧 covered）（批次 413 / #216）',
    'CK 真仓判据 17 那一面：对照面真剥掉 900 字以上、表里每枚出路在剥面仍逐字扫得到，且原文面由盘上独立复量（证人住在尺外）（批次 413 / #216）',
    'CL 后台那枚包装器 `submitWatchdogLog` 也算发过：只由它发出的名字必须针得住（承重：摘掉这一支，交卷看护那一族 14 枚针当场全红）（批次 512 / 队列 #323）',
    'CM 第三枚只吃「名字那一格」这一条窄口径：同一形状挂在别的调用（`noteSubmitGuard`）上仍算没发过（批次 512 的假在场那一形）'

  ];

  var gotPins = (audit.CELLS || []).map(function (c) { return c.pin; });
  PINS.forEach(function (p) {
    if (gotPins.indexOf(p) < 0) bad.push('审计里少了这一格：「' + p + '」—— 删掉的那格不会自己喊');
  });
  // ⚠️ 反向也核（批次 391 / 队列 #196 顺手量到的漏）：原来只有上面这一向，于是"往 CELLS 加一格却不抄进
  //    这份名单"一个字都不红 —— 盘上实测 `BC-2` 从批次 389 一路漏到本轮（批次 390 那一份：CELLS 73 枚而名单 72 枚）。
  //    这份名单是"这把尺钉了哪些格"的**人读目录**，落后于真源就等于给下一轮一份缺页的目录。
  var unlisted = gotPins.filter(function (p) { return PINS.indexOf(p) < 0; });
  if (unlisted.length) {
    bad.push('审计里有 ' + unlisted.length + ' 格没抄进 check.js 那份名字清单（' +
      unlisted.map(function (p) { return '「' + p.slice(0, 26) + '」'; }).join(' ／ ') +
      '）—— 格是真在跑的，红得了；但这份目录会少页，下一轮照着名单数尺就数不到它');
  }

  // ---- b. 审计自带的逐格对照真跑一遍（含真仓库那一格）----
    // 本仓「打印数 == 独立数回来的枚数」那一形的现成先例（右值 = gotPins.length）；地板只在等式右值读不出时兜底。
  var CELLS_MIN = 98;  // 批次 512 钉到实跑（现读 98；96 来自批次 459）
  var script = path.join(__dirname, 'audit-diagnose-needles.js');
  var stOut = '', stStatus = null, stErr = null;
  for (var attempt = 0; attempt < 2; attempt++) {
    var r = spawnSync(process.execPath, [script, '--selftest'], { encoding: 'utf8', timeout: 60000 });
    stErr = r.error || null;
    stOut = String(r.stdout || '') + String(r.stderr || '');
    stStatus = r.status;
    if (!r.error || r.error.code === 'ETIMEDOUT') break;   // 只有"起不来"值得重试
  }
  var stCells = null;
  if (stErr) {
    bad.push('医生的逐格对照没跑成' + (stErr.code === 'ETIMEDOUT' ? '（60 秒没返回）' : '（已重试一次）') +
      '：' + String(stErr));
  } else {
    var m = stOut.match(/对照格数:\s*(\d+)/);
    if (stStatus !== 0 || !m) {
      bad.push('医生的逐格对照退出码 ' + stStatus + '，或那句「对照格数: N」根本没打印（末行=' +
        JSON.stringify(stOut.trim().split(/\r?\n/).pop()) + '）—— 读不出当失败，不当通过');
    } else if (Number(m[1]) < CELLS_MIN || Number(m[1]) !== gotPins.length) {
      bad.push('逐格对照报 ' + m[1] + ' 格，与代码里的 ' + gotPins.length + ' 格对不上（下限 ' +
        CELLS_MIN + '）—— 有格被跳过或被删时，"全绿"这两个字就没有内容');
    } else if (CELLS_MIN !== gotPins.length) {
      bad.push('医生的兜底地板与等式右值对不上：地板 ' + CELLS_MIN + '，本尺自己数回来的 gotPins ' + gotPins.length + ' 枚 —— 地板若钉在往年那一发，等式读不出那一退就等于没兜（批次 459 把兜底地板也钉到等式右值）');
    } else stCells = Number(m[1]);
  }

  // ---- c. keepShape 那一手还在（两侧都要，少一边就等于没有）----
  var namesCode = stripComments(read('tools/audit-manual-log-names.js'));
  var needlesCode = stripComments(read('tools/audit-diagnose-needles.js'));
  if (namesCode.indexOf('keepShape ||') < 0) {
    bad.push('audit-manual-log-names.js 里那条 `/[a-z]/i` 形状筛又被无条件生效了（keepShape 那一格没了）' +
      ' —— 整句中文的日志名会被丢掉，医生那一条 foreign-ext 永远命中不了');
  }
  if (needlesCode.indexOf("spanLiterals(x.src, afterLevel, ',)', false, true)") < 0) {
    bad.push('audit-diagnose-needles.js 没把 keepShape 传成 true —— 形状筛照旧吃掉整句中文的日志名');
  }

  // ---- d. 判断层两处加载 ----
  var inManifest = false;
  ((manifest && manifest.content_scripts) || []).forEach(function (cs) {
    (cs.js || []).forEach(function (p) { if (/libs\/diagnose\.js$/.test(p)) inManifest = true; });
  });
  var popupHtml = read('popup/popup.html');
  var inPopup = /<script[^>]+src="\.\.\/libs\/diagnose\.js"/.test(popupHtml);
  if (!inManifest) bad.push('manifest.json 的 content_scripts 没注入 libs/diagnose.js —— 学习页上的医生没有脑子');
  if (!inPopup) bad.push('popup/popup.html 没加载 libs/diagnose.js —— 弹窗里点「诊」会当场报 diagnose 未定义');

  // ---- e. 判断层保持纯函数 ----
  // 剥注释后比：文件头那句「挂 self.OmitoneDiagnose」是散文，不是代码（AGENTS §5 批次 98 同一族）。
  var diagCode = stripComments(read('libs/diagnose.js'));
  var impure = ['chrome.', 'document.', 'window.'].filter(function (k) { return diagCode.indexOf(k) >= 0; });
  if (impure.length) {
    bad.push('libs/diagnose.js 的代码里出现了 ' + impure.join(' / ') +
      ' —— 判断层一旦依赖宿主环境，这条闸（和它自己那套假日志自证）在 node 里就跑不起来了');
  }

  // ---- f. 用户看得见的提示 + 工具索引指得到真源 ----
  var manualVisible = require('./audit-manual-ui-labels.js').visibleText(read('docs/manual.html'));
  if (read('README.md').indexOf('本地自愈') < 0) {
    bad.push('README 里没有「本地自愈」那一句 —— 用户要求过这条提示要放在显眼位置，' +
      '而第 27 项那把尺只量**界面字样**，量不到这句承诺');
  }
  if (manualVisible.indexOf('本地自愈') < 0) {
    bad.push('说明书的可见正文里没有「本地自愈」那一段（注释与 script 里的不算）—— 装了扩展的人不知道她有这本事');
  }
  if (read('tools/README.md').indexOf('audit-diagnose-needles.js') < 0) {
    bad.push('tools/README.md 没登记 audit-diagnose-needles.js —— 下一轮找不到真源就会重写第二份');
  }
  if (read('libs/README.md').indexOf('diagnose.js') < 0) {
    bad.push('libs/README.md 没登记 diagnose.js —— 同上（判断层与提示词一样，得先说清真源在哪）');
  }

  var stats = { rules: 0, needles: 0, progress: 0 };
  try {
    var real = audit.realInput();
    var ev = audit.evaluate(real);
    var s = ev.stats || {};
    stats.rules = s.rules || real.rules.length;
    stats.needles = s.needles || 0;
    stats.progress = s.progress || real.progress.length;
    if (ev.fatal || (ev.problems || []).length) {
      bad.push('真仓库这一格没过：' + (ev.problems || []).join('\n        '));
    }
  } catch (e2) {
    bad.push('真仓库那一格跑挂了：' + String((e2 && e2.message) || e2));
  }

  if (bad.length) {
    fail('医生的规则表没对着代码接牢（这一族坏了的表现是「点开诊断永远说没问题」，而一条日志都不留）：\n      ' +
      bad.join('\n      ') +
      '\n      改法：去 src/page/*.js、content.js、background.js 里 grep `emitRuntimeLog(` 把真名抄回规则表，' +
      '别改这把尺');
    return;
  }
  pass('医生规则表对账（' + stats.rules + ' 条规则 / ' + stats.needles + ' 条 needle / ' +
    stats.progress + ' 条推进字样，全部对着代码里真发过的那一句；逐格对照 ' + stCells + ' 格全对，' +
    'keepShape 两侧都在，判断层两处加载且保持纯函数，README 与说明书都教了「本地自愈」）');
}

// ---------------------------------------------------------------------------
// 第 36 项：联网搜索那枚「会花钱的开关」有没有接牢（会话任务 #183 / 批次 160）
//   为什么单独占一项：这一族坏了的表现是「用户没点开关、余额却在往下掉」，
//   而它一次日志都不会留 —— 与第 35 项（医生规则表）同一形状：行为断言在集成层 [33] 里，
//   静态那一半（登记、出厂状态、第二把尺、对用户说的那句话）历来零尺覆盖。
//   六格各独立承重（摘掉任何一格都要红，反向验证见 .workbuddy/reverse214.js）：
//     a 两处登记：manifest 的 content_scripts 逐字有 libs/web-search.js（上课页那一路），
//       popup.html 也 `<script src="../libs/web-search.js">`（弹窗那一路）—— 少一处就是
//       「那一处压根没问判定层」，而集成层 [33] ⑥ 只测行为，静态这一格要在拼接之前就响
//     b 官方域真源读得回来（`var OFFICIAL_HOST = '…'`）—— 读不出单独占一格，不许塌进通过
//     c 判定层「读不出」不许被当成开着：unknown 那一格必须 `on: false`，而且整个判定层
//       `on: true` 只许出现在 'on' 那一格（多一处放行 = 某一格被抬进"会花钱"那边）
//     d 界面出厂状态：那枚开关的 `aria-checked` 出厂必须是 false（默认开着就是把用户的余额
//       当默认值花，用户 2026-11-21 的硬口径「能用就配，但不能消耗我们的余额」）
//     e 花钱的每一处都问判定层，且不许在调用点自己写一份官方域（第二把尺，§2 #4 / #18）
//     f 对用户说话的那几页都教了它、并说了「默认关着」与「会花钱」；门面读不出单独一格；
//       三处都扫不到就红（措辞被整体改写时扫描会静默变成 0 命中，那是最坏的一种绿，§2 #21）
//   另带一格反误报卫生：**写在「联网搜索」那一句身边**出现「默认开着 / 自动开启 / 保证是最新 /
//   任何地址都能搜」这一族句子就红（整页扫会误报：别的开关真就是默认开着的）。
// ---------------------------------------------------------------------------
function checkWebSearchGate(manifest) {
  var bad = [];
  var LIB = 'libs/web-search.js';
  var POP_JS = 'popup/popup.js';
  var POP_HTML = 'popup/popup.html';
  var SWITCH_ID = 'petWebSearchEnabled';

  if (!exists(LIB)) {
    fail('联网搜索那把尺整个不见了：' + LIB + ' 读不到 —— 判定层（哪些格该带 tools、哪些不该）' +
      '没有真源了，三处花钱出口会各自退回本地猜，而且一条异常都不留');
    return;
  }
  var lib = read(LIB);
  var libCode = stripComments(lib);

  // ---- a. 两处登记 ----
  var inManifest = false;
  ((manifest && manifest.content_scripts) || []).forEach(function (cs) {
    (cs.js || []).forEach(function (p) { if (p === 'libs/web-search.js') inManifest = true; });
  });
  var popHtml = read(POP_HTML);
  var inPopup = /<script[^>]+src="\.\.\/libs\/web-search\.js"/.test(popHtml);
  if (!inManifest) {
    bad.push('manifest.json 的 content_scripts 没逐字列出 libs/web-search.js —— 上课页上的医生' +
      '拿不到判定层，只会说一句听起来像"你没开开关"的话（该红的是这一行，不是那句文案）');
  }
  if (!inPopup) {
    bad.push(POP_HTML + ' 没加载 libs/web-search.js —— 弹窗里「和她聊天」「让她解释」两条都问不到' +
      '该不该带搜索参数，灰条与请求体就此各说各的');
  }

  // ---- b. 官方域真源读得回来 ----
  var mHost = lib.match(/var OFFICIAL_HOST = ['"]([^'"]+)['"]/);
  if (!mHost) {
    bad.push('读不出官方域：' + LIB + ' 里那句 `var OFFICIAL_HOST = …` 不见了或改了写法 —— ' +
      '这一格单独说话，不许当成"没有这一族漂移"（读不出 ≠ 没问题）');
  }
  var officialHost = mHost ? mHost[1] : '(读不出)';

  // ---- c. 「读不出」不许塌成"开着"，放行格只许有一处 ----
  if (!/cell:\s*'unknown',\s*on:\s*false/.test(libCode)) {
    bad.push('判定层「还没读到开关真值」那一格不再是 `on: false` —— 存储里那两个键还没写过的人' +
      '会在不知情的情况下被服务端搜索扣费（AGENTS §2 #12：读不出必须单独占一格）');
  }
  var allowCells = (libCode.match(/cell:\s*'[a-z-]+',\s*on:\s*true/g) || []).length;
  if (allowCells !== 1) {
    bad.push('判定层里 `on: true` 有 ' + allowCells + ' 处（只许 1 处 = ' +
      JSON.stringify((libCode.match(/cell:\s*'([a-z-]+)',\s*on:\s*true/) || [])[1] || '(没有)') +
      ' 那一格）—— 多一处放行就是凭空把某一格抬进"会花钱"那边，少一处则搜索永远不会生效而界面照旧说"已生效"');
  }

  // ---- d. 界面出厂状态 ----
  var swLine = (popHtml.split(/\r?\n/).filter(function (l) {
    return l.indexOf('id="' + SWITCH_ID + '"') >= 0;
  })[0] || '');
  if (!swLine) {
    bad.push(POP_HTML + ' 里找不到那枚开关（id=' + SWITCH_ID + '）—— 出厂状态读不出，' +
      '这一格不许静默通过');
  } else if (/aria-checked="true"/.test(swLine)) {
    bad.push('「联网搜索」出厂就是开着的（' + SWITCH_ID + ' 那一行带 aria-checked="true"）—— ' +
      '这一枚是按量计费的，默认开着等于替用户决定要花他的余额');
  }
  var lblLine = (popHtml.split(/\r?\n/).filter(function (l) {
    return l.indexOf('for="' + SWITCH_ID + '"') >= 0;
  })[0] || '');
  var swLabel = ((lblLine.match(/>([^<]+)<\/label>/) || [])[1] || '').trim();
  if (!swLabel) {
    bad.push('读不出那枚开关在界面上的字样（label for=' + SWITCH_ID + '）—— 说明书要用的是界面真会显示的那几个字，' +
      '不是我们随手起的名（第 27 项那一族的根因就在这）');
  }

  // ---- e. 花钱的每一处都问判定层，且不许第二把尺 ----
  var popCode = stripComments(read(POP_JS));
  var conCode = stripComments(read('content.js'));
  var asks = {
    popupDecision: (popCode.match(/OmitoneWebSearch\.decisionOf\(/g) || []).length,
    popupTools: (popCode.match(/OmitoneWebSearch\.toolsFor\(/g) || []).length,
    pageDecision: (conCode.match(/\.decisionOf\(/g) || []).length,
    pageTools: (conCode.match(/\.toolsFor\(/g) || []).length
  };
  if (!asks.popupDecision || !asks.popupTools) {
    bad.push('弹窗那两条出口（和她聊天 / 让她解释）没有各自问到判定层：decisionOf ' +
      asks.popupDecision + ' 处、toolsFor ' + asks.popupTools + ' 处（两样都至少要 1 处）—— ' +
      '少 toolsFor 就是开关开着也不带搜索，白发一次钱；少 decisionOf 就是自己猜该不该带');
  }
  if (!asks.pageDecision || !asks.pageTools) {
    bad.push('上课页医生那条出口没问到判定层：decisionOf ' + asks.pageDecision + ' 处、toolsFor ' +
      asks.pageTools + ' 处 —— 只测弹窗那一处，这一族就是零覆盖（AGENTS §2 #18）');
  }
  var mMod = conCode.match(/function webSearchModule\(\)\s*\{[\s\S]{0,400}?\n\s{2,4}\}/);
  if (!mMod) {
    bad.push('读不出 content.js 里取判定层的那个函数（webSearchModule）—— 尺对它失效，不许当成"没有第二把尺"');
  } else if (mMod[0].indexOf('OFFICIAL_HOST') >= 0) {
    bad.push('content.js 取模块那一句自己写了一份官方域（' + officialHost + '）—— 同一件事两种口径，' +
      'lib 改了域名页面照旧按旧域名放行，症状与改之前一模一样');
  }

  // ---- f. 对用户说话的那几页 ----
  var visibleText;
  try {
    visibleText = require('./audit-manual-ui-labels.js').visibleText(read('docs/manual.html'));
  } catch (e2) {
    bad.push('说明书可见正文取不出来（' + String((e2 && e2.message) || e2) + '）—— 这一格读不出，不许通过');
    visibleText = '';
  }
  var gate = require('./channel-gate.js');
  var isExp = gate.isExperimental(gate.readChannelNames().version_name);
  var facadeRes = facadeReadme(isExp);
  var pages = [
    { 名: '说明书（可见正文）', 文: visibleText },
    { 名: '预览说明 release-notes-preview.md', 文: exists('release-notes-preview.md') ? read('release-notes-preview.md') : '' },
    { 名: '门面 README（' + facadeRes.from + '）', 文: facadeRes.text === null ? '' : facadeRes.text,
      原话: facadeRes.text === null ? facadeRes.why : '' }
  ];
  // ⚠️ **「说默认关着」「说会花钱」两格落在「联网搜索」那句话自己的邻接窗里，不许整页扫。**
  //    说明书整页有 5 处「默认关着」，其中三处说的**是别的开关**（聊天回复、医生主动提醒、
  //    `它会消耗你的余额` 那枚按需的；号现读 `grep -n 默认关着 docs/manual.html`）—— 原先按整页 `indexOf` 扫时，P6 那一刀把讲这枚开关的
  //    两句摘干净，尺照样绿（实测「红 0 条」），因为别的开关那句话替它兜着。那就是
  //    「一条不会失败的检查」（AGENTS §5）。反误报那一族现在共用同一个窗与同一个半径，不写第二把尺。
  var WIN = 160;
  function windowsOf(text) {
    var out = [];
    if (!swLabel || !text) return out;
    var at = -1;
    while ((at = text.indexOf(swLabel, at + 1)) >= 0) {
      out.push(String(text).slice(Math.max(0, at - WIN), at + WIN));
    }
    return out;
  }
  var hits = { 教这枚: 0, 说默认关: 0, 说会花钱: 0, 撒谎词: 0 };
  pages.forEach(function (pg) {
    var t = pg.文;
    if (!t) {
      bad.push(pg.名 + ' 读不出内容' + (pg.原话 ? '（' + pg.原话 + '）' : '') +
        ' —— 这一格单独说话，不许塌进"不用核"，更不许塌进"这枚开关没承诺"（AGENTS §2 #12）');
      return;
    }
    var wins = windowsOf(t);
    if (!wins.length) {
      bad.push(pg.名 + ' 没教界面上那三个字「' + (swLabel || '(读不出)') + '」—— 装了的人只会靠猜');
      return;
    }
    hits.教这枚++;
    var off = wins.some(function (w) { return w.indexOf('默认关着') >= 0; });
    var cost = wins.some(function (w) { return /余额|按量/.test(w); });
    if (off) hits.说默认关++;
    if (cost) hits.说会花钱++;
    if (!off || !cost) {
      bad.push(pg.名 + ' 说这枚开关时没说清它' + (!off ? '默认关着' : '') +
        (!off && !cost ? '、而且' : '') + (!cost ? '是要花用户余额的' : '') +
        ' —— 只讲功能不讲代价，等于把它写成免费的（半径 ' + WIN + ' 字内没有这句话，就不算对它说的）');
    }
    // ---- 反误报：这几句话都被实测推翻过，写在「联网搜索」身边就红 ----
    // ⚠️ 只扫那一句话的邻接窗，不许扫整页：「默认开着」在这一族文档里还有**别的合法用途**
    //    （「刷课页显示吉祥物」默认开着 / 「刷完自动换下一门」默认开着 / 投票开关默认开着 —— 实测
    //    说明书:381 与 main:README 两处都这么写着）。整页扫会得到三条假红，而**会误报的守卫
    //    和没有守卫一样害人**（AGENTS §5）；窗口半径 160 字是照着那三页里最长的一句量出来的。
    var LIES = ['默认开着', '自动开启', '保证是最新', '任何地址都能搜'];
    wins.forEach(function (w) {
      LIES.forEach(function (s) {
        if (w.indexOf(s) >= 0) {
          hits.撒谎词++;
          bad.push(pg.名 + ' 讲「' + swLabel + '」那一句里出现了「' + s + '」—— 实测都不成立：' +
            '出厂是关的、开关不会自己开、查回来的日期几次都没对上、接别人的服务器时这一枚会灰掉');
        }
      });
    });
  });
  if (!hits.教这枚) {
    bad.push('三页里一处都没扫到「' + (swLabel || '(读不出)') + '」那三个字 —— 措辞被整体改写时这把尺会静默变成 0 命中，那是最坏的一种绿');
  }

  if (bad.length) {
    fail('联网搜索那把尺没接牢（这一族坏了的表现是"用户没点开关、余额却在掉"，而且一条日志都不留）：\n      ' +
      bad.join('\n      ') +
      '\n      改法：动 libs/web-search.js 与三处出口，别改这把尺；行为那一半在集成层 [33]');
    return;
  }
  pass('联网搜索开关对账（官方域 ' + officialHost + '，放行格 1 处，出厂 ' + SWITCH_ID +
    '=关，界面字样「' + swLabel + '」；出口命中 弹窗 ' + asks.popupDecision + '/' + asks.popupTools +
    ' · 页面 ' + asks.pageDecision + '/' + asks.pageTools + '，两处登记都在；三页里教这枚 ' +
    hits.教这枚 + ' 页、说默认关 ' + hits.说默认关 + ' 页、说会花钱 ' + hits.说会花钱 +
    ' 页（都按「' + swLabel + '」那一句的 ' + WIN + ' 字邻接窗读，不是整页扫），撒谎词 ' + hits.撒谎词 + ' 处）');
}

// ---------------------------------------------------------------------------
// 37. 现场桥的判定层（真源 tools/field-bridge.js）+ 日志环读取的出口分家
//     用户 2026-11-21 那句「为什么不能直接读标语，非要疯狂划到最后」之后，另一路更贵的现场
//     （notes/field-159-orphaned-bridge.md）：学习页的桥随旧 content.js 一起作废
//     （`Extension context invalidated.`），而 `npm run field-logs` 只会说一句
//     「可能是后台一直在睡（现场没打开任何学习通页面），也可能扩展真被禁用」——
//     **三种形状的处置完全不同：等 / 重载扩展+F5 / 重装**。一句话把三种压成一种，
//     于是那一夜把"只重载了扩展、页面没 F5"读成"扩展坏了"（AGENTS §2 第 12 条同一族）。
//     ⚠️ 这一族不报错、也没有任何一把尺量得到：环冻住时 field-logs 与技能
//     sw-eval.js --in=sw 同时瞎，盘上只有那句猜出来的话。所以本项要红的是：
//       ① 判定层或读取层的逐格对照掉了格；② 读取层又开始自己猜／自己写处置句（两份口径）；
//       ③ 现场那三份读数不再各占一格（桥断 / MV3 正常回收 / 来错页）；
//       ④ 默认路径开始动现场（createTarget 跑出 --open-popup 那一支）；
//       ⑤ 出口码、npm 入口、AGENTS §3.3 与 tools/README.md 那几句登记断了。
//     批次 322（队列 #122）把**现场启动器**并到同一项，不新开项号（口径同批次 148/151/157/168/184）：
//     `tools/field-browser.js` 那句「CDP 没起来」现场量到**四种成因**（handed-off / silent /
//     not-started / unreadable），症状逐字相同而处置完全不同（关窗口 / 等 / 查可执行文件 / 先问名单），
//     与上面 ③ 那一族是同一件事 —— 都是"读不出被压成一句听起来像结论的话"（AGENTS §2 #12）。
//     ⚠️ 本项从此会 spawn 它，所以另钉一条**顺序**判据：`--selftest` 那一支必须排在 `cp.spawn(` 之前，
//     否则 `npm run check` 每次提交都在起真浏览器 + 抢现场档案（AGENTS §7.8：那里有登录态）。
// ---------------------------------------------------------------------------
function checkBridgeVerdictGrids() {
  var bad = [];
  var cells = {};
  var fieldCells = 0;   // 现场读数那一栏实际有几格（pass 那句不许手抄）

    // ---- a. 两份逐格对照都真跑（钉到实跑：删格要响，加格不回来钉也要响 —— 批次 458） ----
  // logs 那一档从 23 提到 **54**（队列 #109 现场量回来的读数，不是拍的）：
  // 那一轮给命中数加了 20 格（两个出口同源 / -1 与 null 各占一格 / needle 不进 JSON）。
    // 地板写死是故意的 —— 删一格当场红；批次 458 起还挡「工具涨了地板没跟」，因为余量正是「删几格不红」的藏身处。
  // ---- a0. 启动器的顺序闸 —— 排在 spawn 之前，因为本项自己就要 spawn 它 ----
  // 反直觉的那半：加了第三档之后，`npm run check` 每次提交都会跑 `field-browser.js --selftest`。
  // 若那一支被挪到读参数之后（改名、换行、整段重排都会），本项拿到的不是「这一栏没格可数」，
  // 而是一句离家很远的读数 —— 现场量回来的（刀 A）：退出码 **2**、末行
  // 「不接受的那一发: "--selftest"（判读=flag）—— 没有启动任何浏览器」，因为 argv[0] 正是 `--selftest`，
  // 被起始网址那一格判成了旗标。红是红了，报的却是「工具坏了」，不是「顺序反了」。
  // ⚠️ 旧那句「顺序反了等于 npm run check 每提交起一次真浏览器抢现场档案」**按实测不成立**，已改掉：
  // check.js 传的就是 `--selftest`，那一发在旗标分支就退 2 了，**走不到 cp.spawn**。
  // 顺序闸真正买到的两件事：红名直接指到成因（顺序），以及顺序不对时**连那一发 spawn 都不做**（下面的过滤）。
  var browserCode = exists('tools/field-browser.js') ? stripComments(read('tools/field-browser.js')) : '';
  if (!browserCode) {
    bad.push('现场启动器的真源读不出（tools/field-browser.js 没了或剥注释后为空）—— 这一栏是读不出，不等于通过（AGENTS §2 #12）');
  }
  var bSelftest = browserCode.indexOf("'--selftest'");
  var bSpawn = browserCode.indexOf('cp.spawn(');
  var browserSafe = bSelftest >= 0 && bSpawn >= 0 && bSelftest < bSpawn;
  if (!browserSafe) {
    bad.push('tools/field-browser.js 的 --selftest 那一支没有排在 cp.spawn( 之前（读到 selftest@' + bSelftest +
      ' spawn@' + bSpawn + '）—— 本项每轮都要 spawn 它做逐格对照；顺序反了那一发会在起始网址那一格退 2，' +
      '报出来像"工具坏了"而不是"顺序反了"，所以这一栏先点名成因、并且连那一发 spawn 都不做');
  }

  var MIN = { bridge: 61, logs: 77, browser: 24 };   // 三档全部**钉到实跑**（批次 458 现读；bridge 批次 520 随面板那一维 39→61）
  // 每一档的"掉了格会怎样"各写一份 —— 旧那句「桥判定少一格」硬编在循环体里，
  // 加第三档时它会把现场启动器的掉格说成桥的事（同一句话指两个真源，AGENTS §2 #18 同一族）。
  var PAIRS =
  [['bridge', 'tools/field-bridge.js', '桥判定少一格对照就回到"三种形状压成一句"'],
   ['logs', 'tools/field-logs.js', '读环少一格对照就回到"命中数与打印数挑一个数"'],
   ['browser', 'tools/field-browser.js', '启动器少一格对照就回到"CDP 没起来只有一句话"']];
  // 顺序闸没过时**连这一档的 spawn 都不做**：红已经推上去了，不必再拿一次真浏览器换一句读数。
  // ⚠️ 三枚 spawn **逐枚把工具名写在参数位上**（批次 509／队列 #320）：第 41 项认「本文件真 spawn 过」只认
  //   参数位上那枚字面量，循环里 `path.basename(file)` 那一形它只能记成「点不出名字」，那几把尺从此住在
  //   只报不判那一格里 —— 删掉它们的 selftest 格子照样全绿。同一枚坑在下面 a 段那句写过、那一处已拆成逐枚字面。
  var SELF_OPTS = { encoding: 'utf8', timeout: 60000 };
  var rSelf = {};
  rSelf.bridge = spawnSync(process.execPath, [path.join(__dirname, 'field-bridge.js'), '--selftest'], SELF_OPTS);
  rSelf.logs = spawnSync(process.execPath, [path.join(__dirname, 'field-logs.js'), '--selftest'], SELF_OPTS);
  if (browserSafe) {
    rSelf.browser = spawnSync(process.execPath, [path.join(__dirname, 'field-browser.js'), '--selftest'], SELF_OPTS);
  }
  (browserSafe ? PAIRS : PAIRS.filter(function (p) { return p[0] !== 'browser'; })).forEach(function (pair) {
    var name = pair[0], file = pair[1];
    if (!exists(file)) { bad.push('判定层的真源不存在：' + file); return; }
    var r = rSelf[name];
    if (!r) {
      bad.push(file + ' 在 `PAIRS` 表里，本文件却没有它那一枚字面 spawn 点 —— 表加一行而上面漏一行，' +
        '这一档的逐格对照今天压根没跑（读不出当失败，⛔ 落进「跑过了且没问题」）');
      return;
    }
    var out = String(r.stdout || '') + String(r.stderr || '');
    if (r.error) {
      bad.push(file + ' 的逐格对照没跑成：' + String(r.error.code || r.error) + ' —— 读不出当失败，不当通过');
      return;
    }
    var m = out.match(/自检：(\d+)\s*\/\s*(\d+)\s*格通过/);
    if (r.status !== 0 || !m) {
      bad.push(file + ' 的逐格对照退出码 ' + r.status + '，或那句「自检：N / M 格通过」根本没打印（末行=' +
        JSON.stringify(out.trim().split(/\r?\n/).pop()) + '）');
    } else if (Number(m[1]) !== Number(m[2])) {
      bad.push(file + ' 自己报了 ' + m[1] + ' / ' + m[2] + ' 两数不等却退出 0 —— 有格没过还被当成通过');
    } else if (Number(m[2]) > MIN[name]) {
      bad.push(file + ' 的对照' + '的地板比实跑松了 ' + (Number(m[2]) - MIN[name]) + ' 格（下限 ' + MIN[name] + '，实跑 ' + m[2] +
        '）—— 工具加了格子没人回来钉地板，那几格余量就是「删掉的那格不会自己喊」的藏身处（批次 458 把第 34 项那一族的「钉到实跑」推广到外工具 selftest，口径同 5389／5923）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    } else if (Number(m[2]) < MIN[name]) {
      bad.push(file + ' 的对照格数从下限 ' + MIN[name] + ' 掉到 ' + m[2] +
        ' —— 删掉的那一格不会自己喊，' + pair[2]);
    } else {
      cells[name] = Number(m[2]);
    }
  });

  // ---- a2. 启动器：四格判读不许塌回一句话，起始网址不许裸接命令行 ----
  // 现场起因（批次 322 / 队列 #122）：那句「CDP 没起来（端口 9334）」下面同时躺着四种成因，
  // 而现场那一次是 handed-off（profile 被一台**没带调试端口**的 Edge 占着，Chromium 单例把网址
  // 交给它就自己退了）。压成一句话时，下一轮接手的人去查"为什么没起来"，其实该查"谁占着档案"。
  if (browserCode) {
    ['handed-off', 'silent', 'not-started', 'unreadable'].forEach(function (v) {
      if (browserCode.indexOf("'" + v + "'") < 0) {
        bad.push('tools/field-browser.js 的代码里不再有 ' + v + ' 这一格 —— 四格塌回一格，' +
          '而每一格的处置完全不同（关窗口 / 等 / 查可执行文件 / 先问名单）');
      }
    });
    // ⚠️ 这一格**不许只问 `判读=` 在不在**：旗标那一发（`不接受的那一发 …（判读=flag）`）也带着这四个字，
    // 于是把 CDP 那一发改成「原因=」时旧口径照旧绿 —— 反向验证刀 B 实测红 0 条才露出来的（批次 322）。
    // 合同收紧成**同一句里**同时出现「CDP 没起来」与「判读=」；真要把这句话拆成两行重写，改的是这一针，别放宽成只问四字。
    if (!/CDP 没起来[^\n]*判读=/.test(browserCode)) {
      bad.push('tools/field-browser.js 那句「CDP 没起来」不再同句打印判读 —— 四种成因又只能靠人猜（AGENTS §2 #12）');
    }
    // 名单只许有一份：切 --user-data-dir 的正则躺在那份 ps1 里，启动器只拆字段（口径同 §7.9b「不另写第二份名单」）
    if (browserCode.indexOf('list-edge-user-data-dirs.ps1') < 0 || browserCode.indexOf("'-Full'") < 0) {
      bad.push('tools/field-browser.js 不再经 tools/list-edge-user-data-dirs.ps1 的 -Full 读名单 —— ' +
        '要么它开始自己正则命令行（两份口径必然各自漂移），要么它已经不问了');
    }
    if (browserCode.indexOf('CommandLine') >= 0) {
      bad.push('tools/field-browser.js 里出现了 CommandLine —— 进程命令行只在一份 ps1 里切过一次，' +
        '这里再切一遍就是第二份名单（AGENTS §7.9b 同一族）');
    }
    if (/process\.argv\[2\]\s*\|\|/.test(browserCode)) {
      bad.push('tools/field-browser.js 又把 process.argv[2] 直接当起始网址 —— 于是 `--help` 会把浏览器' +
        '开在字面量 "--help" 上（批次 322 量到的第二格粗糙）');
    }
    if (browserCode.indexOf('pickStartUrl(') < 0 || browserCode.indexOf('pick.url') < 0) {
      bad.push('tools/field-browser.js 的起始网址不再走 pickStartUrl()/pick.url —— 网址那一格没有出口分家，' +
        '旗标与伪协议又能被送进浏览器');
    }
  }

  // ---- b. 判定层只有一份，读取层不许再猜、也不许自己写处置句 ----
  var logsCode = stripComments(read('tools/field-logs.js'));
  var bridgeCode = stripComments(read('tools/field-bridge.js'));
  if (!/require\(['"]\.\/field-bridge\.js['"]\)/.test(logsCode)) {
    bad.push('tools/field-logs.js 没 require 判定层 —— "问不到 SW"那一格就又由读取层自己猜（两份口径必然各自漂移）');
  } else if (!/bridge\.probe\(/.test(logsCode)) {
    bad.push('tools/field-logs.js 里没有任何一处调用 bridge.probe() —— 判定层挂着不叫，等于还是那句猜话');
  }
  // 那句猜话现在只许活在注释里当历史；一旦回到代码，就是"把三种压成一种"复活
  if (logsCode.indexOf('可能是后台一直在睡') >= 0) {
    bad.push('tools/field-logs.js 的代码里又出现了那句「可能是后台一直在睡…」—— 这一句把"等 / F5 / 重装"三格压成一格（AGENTS §2 #12）');
  }
  var fixOwn = (bridgeCode.match(/out\.fix = '重载扩展之后必须 F5/g) || []).length;
  if (fixOwn !== 1) {
    bad.push('那句「重载扩展之后必须 F5 这一枚页面」在判定层里数到 ' + fixOwn + ' 处（要恰好 1 处赋值）—— ' +
      '0 处＝桥断那一格交不出处置；2 处＝同一句话两份真源');
  }
  if (logsCode.indexOf('重载扩展之后必须 F5') >= 0) {
    bad.push('tools/field-logs.js 里也写了一份「重载扩展之后必须 F5」—— 处置那句话只许由判定层交出去');
  }

  // ---- b2. 桥戳那一维（批次 345 / 队列 #143）：现场跑的是哪一份 content.js，要有尺、要与桥分家 ----
  // 现场起因（12-10 23:1x 一次性探针 `.workbuddy/revprobe-344.js`）：被动复账连写七趟「整环 0 发 ⇒ 读不出」，
  // 而世界枚举本来就在逐枚问上下文，只少问一枚全局量 —— 现场当场读回 `84018400c4` ≠ 磁盘 `02ceaee046`。
  if (bridgeCode.indexOf('OMITONE_CODE_REV_BRIDGE') < 0) {
    bad.push('tools/field-bridge.js 的只读那一发不再问桥戳了 —— 「现场跑的 `content.js` 是哪一份」又回到' +
      '每轮手搓一次性探针那一族（`.workbuddy/` 里那份不会自己活到下一轮）');
  }
  if (bridgeCode.indexOf("require('./concat-page.js')") < 0 || bridgeCode.indexOf('BRIDGE_STAMP_RE') < 0) {
    bad.push('tools/field-bridge.js 不再借 tools/concat-page.js 的 `BRIDGE_STAMP_RE` / `CONTENT_FILE` —— ' +
      '戳的形状变成第二份名单，必然各自漂移（AGENTS §5「名单只许有一份」同一族）');
  }
  // ⚠️ 针要指到**落格那一发**：`readDiskStamp()` 里也有一句 `out.rev = m[1]`（那是磁盘那枚戳的返回值，
  //    不是判定层落格），只写 `/out\.rev = /` 会数到 2 处并把自己这条判据报成红（12-10 实测）。
  var revOwn = (bridgeCode.match(/out\.rev = rev\.rev/g) || []).length;
  if (revOwn !== 1) {
    bad.push('桥戳那一格在判定层里数到 ' + revOwn + ' 处赋值（要恰好 1 处）—— 0 处＝那一维没人落格，' +
      '2 处＝同一格两份真源');
  }
  if (bridgeCode.indexOf("v.rev !== 'not-asked'") < 0) {
    bad.push('CLI 不再按「问没问这一维」决定打不打桥戳那一行 —— 没问也印一行，读起来像"现场没戳"');
  }

  // ---- c. 三份现场读数各占一格（拿 notes/field-159 记回来的读数喂真判定层） ----
  // ⚠️ 判据不许 import 判定层的 CELLS 表来比它自己：那是一次自证。
  //     下面三份读数的出处写在每一格的 why 里，全部来自盘上台账。
  var bridgeMod = null;
  try { bridgeMod = require('./field-bridge.js'); }
  catch (e) { bad.push('判定层 require 不进来：' + e.message); }
  if (bridgeMod && typeof bridgeMod.classify === 'function') {
    // 旧调用方（`tools/field-logs.js` 那几处 probe）不带这一维的读数 —— 必须落 `not-asked`，
    // 落进 `no-rev` 就等于把"没问"说成"现场那份没戳"（AGENTS §2 #12）
    var legacy = bridgeMod.classify({ portOk: true, pageFound: true, worldCount: 2, worldsHaveFn: 2,
      worldsHaveId: 2, wakeAllowed: false });
    if (legacy.rev !== 'not-asked') {
      bad.push('不带这一维读数的旧调用方被判成 ' + legacy.rev + '（要 not-asked）—— "没问"与"现场没带戳"又压成一格');
    }
    if (typeof legacy.exit !== 'number') {
      bad.push('旧调用方读数交回来的出口码读不出（' + JSON.stringify(legacy.exit) + '）—— 分家不许把 C 那一维弄丢');
    }
    var FIELD = [
      { why: '159 那一夜（notes/field-159-orphaned-bridge.md 第 8 条：8 枚世界、ping 当场抛）',
        raw: { portOk: 1, pageFound: 1, workerListed: 0, extensionPageListed: 0, worldCount: 8,
               worldsHaveFn: 8, worldsHaveId: 8, wakeAllowed: true, pingTried: 1, pingOk: 0,
               pingErr: 'Extension context invalidated.', workerListedAfter: 0 },
        verdict: 'invalidated', via: 'ping-throw', exit: 1, final: true, fixHas: 'F5' },
      { why: 'MV3 正常回收（约 30 秒空闲就把 SW 从列表里抹掉，桥却答得上来）—— 这一格最容易被读成桥断',
        raw: { portOk: 1, pageFound: 1, workerListed: 0, extensionPageListed: 1, worldCount: 1,
               worldsHaveFn: 1, worldsHaveId: 1, wakeAllowed: true, pingTried: 1, pingOk: 1,
               pingErr: '', workerListedAfter: 0 },
        verdict: 'alive-worker-unlisted', exit: 0, final: true, fixHas: '不用管 worker 列表' },
      { why: '纯只读轮（没加 --wake）撞上"id 全读回空串"—— 只许给嫌疑，final 必须是 false',
        raw: { portOk: 1, pageFound: 1, workerListed: 0, extensionPageListed: 0, worldCount: 3,
               worldsHaveFn: 1, worldsHaveId: 0, wakeAllowed: false },
        verdict: 'invalidated-suspect', via: 'id-empty', exit: 1, final: false, fixHas: 'F5' },
      { why: '来错页 / 压根没有学习通页面 —— 读不出单独一个码，不许和"坏了"共用出口',
        raw: { portOk: 1, pageFound: 0, workerListed: 0, extensionPageListed: 0, worldCount: 0,
               worldsHaveFn: 0, worldsHaveId: 0, wakeAllowed: false },
        verdict: 'no-page', exit: 2 }
    ];
    fieldCells = FIELD.length;
    FIELD.forEach(function (c) {
      var v = bridgeMod.classify(c.raw);
      if (v.verdict !== c.verdict) {
        bad.push('现场读数「' + c.why + '」被判成 ' + v.verdict + '（要 ' + c.verdict + '）—— ' +
          '三格压回一格的形状就是这么回到盘上的');
        return;
      }
      if (c.via && v.via !== c.via) bad.push('那一格走的路径是 ' + v.via + '（要 ' + c.via + '）');
      if (Number(v.exit) !== c.exit) {
        bad.push('现场读数「' + c.why + '」的出口码是 ' + v.exit + '（要 ' + c.exit + '）—— ' +
          '脚本调用方（技能 / 下一轮）分不开"等 / 动手 / 读不出"');
      }
      if (c.final !== undefined && !!v.final !== c.final) {
        bad.push('现场读数「' + c.why + '」的 final=' + v.final + '（要 ' + c.final + '）—— 纯只读轮不许下终审');
      }
      if (c.fixHas && String(v.fix || '').indexOf(c.fixHas) === -1) {
        bad.push('现场读数「' + c.why + '」没交出处置那句话（要含「' + c.fixHas + '」，实读 ' +
          JSON.stringify(String(v.fix || '').slice(0, 40)) + '）');
      }
    });
    var E = bridgeMod.EXIT || {};
    if (!(E.ok === 0 && E.action === 1 && E.unreadable === 2)) {
      bad.push('出口码三格没分开（读到 ' + JSON.stringify(E) + '，要 ok=0 / action=1 / unreadable=2）');
    }
    // 反向对照：worker 列表那一格单独**永不**给出"桥断"（第 3 项 b 格的同族：把"读不出"当故障）
    var onlyWorker = bridgeMod.classify({ portOk: 1, pageFound: 1, workerListed: 0, worldCount: 1,
      worldsHaveFn: 1, worldsHaveId: 1, wakeAllowed: false });
    if (String(onlyWorker.verdict).indexOf('invalidated') >= 0) {
      bad.push('只把"worker 不在列表"当证据就判成桥断（读到 ' + onlyWorker.verdict + '）—— ' +
        'MV3 每 30 秒空闲就回收，这一格会天天误报，代价是人去重装扩展');
    }
    if (cells.bridge !== undefined && (!Array.isArray(bridgeMod.CELLS) || bridgeMod.CELLS.length !== cells.bridge)) {
      bad.push('field-bridge 打印了 ' + cells.bridge + ' 格，但模块实际 CELLS 是 ' +
        (bridgeMod.CELLS && bridgeMod.CELLS.length) + ' 格 —— 打印数与真跑数必须同一份');
    }
    var wantConsole = ['runtime log unavailable; study continues',
      'scope not granted after page change', 'scope lost, bridge stopped'];
    var gotConsole = bridgeMod.BRIDGE_CONSOLE_MESSAGES || [];
    if (gotConsole.length !== wantConsole.length || wantConsole.some(function (s, i) { return gotConsole[i] !== s; })) {
      bad.push('field-bridge 的 console 真名清单漂了（读到 ' + JSON.stringify(gotConsole) + '）—— ' +
        '少一条或改成模糊匹配都会把死桥证据收错');
    }
    if (bridgeCode.indexOf("m.method === 'Runtime.consoleAPICalled' && m.params.type === 'warn'") < 0 ||
        bridgeCode.indexOf('if (record) consoleRecords.push(record);') < 0) {
      bad.push('field-bridge 没把 Runtime.consoleAPICalled 的 warn 接进 canonical 记录 —— ' +
        'selftest 绿也只证明解析函数存在，现场那一发根本没采');
    }
    if (!/consoleWaitMs:\s*normalizeConsoleWaitMs\(arg\('console-wait-ms',\s*0\)\)/.test(bridgeCode)) {
      bad.push('field-bridge 的 --console-wait-ms 默认值不是 0 —— 普通巡检不许额外等控制台');
    }
    if (typeof bridgeMod.bridgeConsoleRecord === 'function') {
      var sample = bridgeMod.bridgeConsoleRecord([
        { type: 'string', value: '[Omitone] scope lost, bridge stopped [verdict=unreadable reason=failed https://example.test/course?enc=secret]' }
      ]);
      if (!sample || sample.reason.indexOf('https://') >= 0 || sample.reason.indexOf('enc=secret') >= 0 ||
          sample.reason.indexOf('(url omitted)') < 0) {
        bad.push('field-bridge 的 console reason 没掩掉 URL（读到 ' + JSON.stringify(sample) + '）—— ' +
          '导出取证会把课程标识带出去');
      }
    }
    if (typeof bridgeMod.classify === 'function') {
      var split = bridgeMod.classify({ portOk: true, pageFound: true, worldCount: 1, worldsHaveFn: 1,
        worldsHaveId: 0, wakeAllowed: true, pingTried: true, pingOk: false,
        pingErr: 'Extension context invalidated.', consoleWaitMs: 0,
        consoleRecords: [{ message: wantConsole[1], verdict: 'denied', reason: 'scope_denied' }] });
      if (split.verdict !== 'invalidated' || !split.consoleEvidence || split.consoleEvidence.verdict !== 'denied') {
        bad.push('主桥判定被 consoleEvidence 覆盖了（读到 ' + JSON.stringify({ verdict: split.verdict,
          console: split.consoleEvidence }) + '）—— 消息跨没跨过去与页面说了什么必须各占一格');
      }
    }
  }

  // ---- d. 默认路径仍然只读：开标签那一发必须钉在 --open-popup 那一支里 ----
  var opIdx = logsCode.indexOf('if (!hit && openIfMissing)');
  var createIdx = logsCode.indexOf('Target.createTarget');
  var closeIdx = logsCode.indexOf('Target.closeTarget');
  if (createIdx >= 0 && !(opIdx >= 0 && opIdx < createIdx && createIdx < closeIdx)) {
    bad.push('tools/field-logs.js 里 Target.createTarget 没夹在「if (!hit && openIfMissing)」与它的 ' +
      'Target.closeTarget 之间（守卫 @' + opIdx + '，开标签 @' + createIdx + '，关标签 @' + closeIdx + '）—— ' +
      '默认轮会自己去动现场（AGENTS §3.3：导航要先确认）');
  }
  if ((logsCode.match(/Target\.createTarget/g) || []).length !== 1) {
    bad.push('Target.createTarget 在读取层里数到 ' + (logsCode.match(/Target\.createTarget/g) || []).length +
      ' 处（要恰好 1 处）—— 第二处一定没带那道守卫');
  }

  // ---- d2. 读环之前先认牌：每道身份闸都得真接在读取路径上（批次 330 / 队列 #132） ----
  // 工具自带的逐格对照只证 pickOurs 自己算得对；把调用点摘掉它照旧全绿 —— 同 b 段
  // 「判定层挂着不叫，等于还是那句猜话」那一族。现场有两枚 SW 目标时读回来的可能是别家的环。
  var IDCALLS = [
    ['pickOurs(scan.sws)', 'SW 那一路上根本没问过身份'],
    ['pickOurs(extensionPageTargets(await listAll()))', '扩展页面那一路上根本没问过身份'],
    ['pickOurs(mine ? [mine] : [], { id: id })', '自己开的那一枚 popup 根本没问过身份'],
    ['if (!hit) return null;', '没认到牌子还照样往下读环']
  ];
  IDCALLS.forEach(function (c) {
    if (logsCode.indexOf(c[0]) < 0) {
      bad.push('tools/field-logs.js 的读取路径里找不到 ' + c[0] + ' —— ' + c[1] +
        '（名单第 1 枚不是身份：现场 Omitone 排第 4，前三枚是别家的 background.js）');
    }
  });
  // 两条读取路各自都要把"是谁自报的"带回来；只数下限不数上限 —— 第三条路带同一个字段是好事，不是越界
  var nameCarry = (logsCode.match(/swName: idpick\.hitName/g) || []).length;
  if (nameCarry < 2) {
    bad.push('swName: idpick.hitName 只数到 ' + nameCarry + ' 处（SW 路与扩展页面路各要 1 处）—— ' +
      '读回来的那一轮没带"是谁自报的"，日志与 --json 里就分不开这一发连的是哪一枚');
  }
  if (logsCode.indexOf('sws[0]') >= 0) {
    bad.push('tools/field-logs.js 里又直接取用 sws[0] —— 那是"连之前先认牌"这一族被改回去的标准形状（注释里提不算，logsCode 已剥注释）');
  }
  var swAskAt = logsCode.indexOf('pickOurs(scan.sws)');
  var swDeclineAt = logsCode.indexOf('不去连第 1 枚');
  if (!(swAskAt >= 0 && swDeclineAt > swAskAt)) {
    bad.push('「没有一枚自报 Omitone，本次**不去连第 1 枚**」那句拒绝话没排在 pickOurs(scan.sws) 之后' +
      '（问牌 @' + swAskAt + '，拒绝话 @' + swDeclineAt + '）—— 这句话现在可能只是装饰，' +
      '下一次把它挪到别的路径上，SW 那一格就又变成静默连第 1 枚');
  }

  // ---- e. 环像冻住那一格：阈值与"空环"各说各话 ----
  var logsMod = null;
  try { logsMod = require('./field-logs.js'); }
  catch (e) { bad.push('读取层 require 不进来：' + e.message); }
  if (logsMod && typeof logsMod.isRingStale === 'function') {
    var stale = [
      [200, false, true, '环 200 秒没新条目 —— 比地板那两发（120×2）还久，要报冻'],
      [100, false, false, '环 100 秒前还在写 —— 地板节流本来就允许这一档沉默'],
      [0, true, true, '空环 + forced —— 一条都没有是另一种话，不许靠阈值蒙']
    ];
    stale.forEach(function (c) {
      var got = logsMod.isRingStale(c[0], c[1]);
      if (!!got !== c[2]) bad.push('环那一格读数错了：' + c[3] + '（实得 ' + got + '，要 ' + c[2] + '）');
    });
    if (!logsMod.EXIT_BY_VERDICT || logsMod.EXIT_BY_VERDICT['no-page'] !== 2 ||
        logsMod.EXIT_BY_VERDICT['invalidated'] !== 1) {
      bad.push('field-logs 的出口码表没把"桥断（要动手）"与"读不出（别动手）"分开（读到 ' +
        JSON.stringify(logsMod.EXIT_BY_VERDICT || null) + '）—— 调用方只看退出码时三种形状又是一格');
    }
  }

  // ---- f. npm 入口 ----
  var pkg;
  try { pkg = JSON.parse(read('package.json')); }
  catch (e) { pkg = null; bad.push('package.json 读不出 JSON：' + e.message); }
  var sc = (pkg && pkg.scripts) || {};
  var ENTRIES = [
    ['field-bridge', 'tools/field-bridge.js', { ban: ['--wake', '--selftest'] }],
    ['field-bridge:selftest', 'tools/field-bridge.js', { need: ['--selftest'], ban: ['--wake'] }],
    ['field-logs:selftest', 'tools/field-logs.js', { need: ['--selftest'], ban: ['--wake'] }],
    // 批次 323 / 队列 #123：现场那份后台的尺也要有入口（dry 与 selftest 分开，别让人拿自证去连现场）
    ['sw-rev', 'tools/sw-loaded-rev.js', { ban: ['--selftest'] }],
    ['sw-rev:selftest', 'tools/sw-loaded-rev.js', { need: ['--selftest'] }]
  ];
  ENTRIES.forEach(function (e) {
    var key = e[0], src = e[1], rule = e[2] || {};
    var v = String(sc[key] || '');
    if (!v) { bad.push('package.json 少了脚本 ' + key + ' —— 现场想问这一格没有入口，规矩就又落回"记得跑一下"'); return; }
    if (v.indexOf(src) === -1) bad.push(key + ' 没指向真源 ' + src + '（写的是 ' + v + '）');
    (rule.need || []).forEach(function (n) {
      if (v.indexOf(n) === -1) bad.push(key + ' 没带 ' + n + ' —— 那一格会去连现场浏览器，不是逐格对照');
    });
    (rule.ban || []).forEach(function (b) {
      if (v.indexOf(b) !== -1) bad.push(key + ' 带了 ' + b + ' —— 默认口径是多发一条 ping（动现场），要人另加参数才对');
    });
  });
  if (sc['field-logs'] && sc['field-logs'].indexOf('--open-popup') !== -1) {
    bad.push('npm run field-logs 默认就带 --open-popup —— 探针授权里"新开一枚标签"是要先确认的动作');
  }

  // ---- g. 文档：§3.3 第 3 步那句要能一条命令量回来；tools/README.md 要有这两份真源 ----
  var agents = read('AGENTS.md');
  var step3 = agents.indexOf('重新加载 + **刷新学习通页面（F5）**');
  if (step3 === -1) {
    bad.push('AGENTS.md §3.3 第 3 步那句「重新加载 + 刷新学习通页面（F5）」不见了 —— 桥断那一格的处置话没了底稿');
  } else if (agents.indexOf('npm run field-bridge', step3) === -1 ||
             agents.indexOf('npm run field-bridge', step3) - step3 > 1200) {
    bad.push('AGENTS.md §3.3 第 3 步没把「npm run field-bridge」写成这一步的验收命令 —— ' +
      '"重载后必须 F5"这条规矩只能靠人自觉（行为改了而文档没改，是这一族唯一的失败形状）');
  }
  var treadme = read('tools/README.md');
  // ⚠️ 「登记了真源」要问**两件事**，各占一格（§5「接线类判据的锚点要紧到会红」）。
  //    旧那一句只问 `treadme.indexOf('tools/field-bridge.js')`，而 K11 实测把它证伪了：
  //    只把专节标题里那句真源改名成 `tools/field-bridge-x.js` 时，下面 812 行那句
  //    `node tools/field-bridge.js --selftest` 照旧命中 —— 文件名在文档里出现过 ≠ 真源有人指过。
  ['field-logs.js', 'field-bridge.js'].forEach(function (n) {
    var row = new RegExp('^\\|\\s*`' + n.split('.').join('\\.') + '`\\s*\\|', 'm');
    if (!row.test(treadme)) {
      bad.push('tools/README.md 那张工具表里没有 `' + n + '` 那一行（行首竖线 + 反引号名字）—— ' +
        '下一轮接手的人找不到入口，只会重新发明那句猜话');
    }
  });
  if (treadme.indexOf('真源 `tools/field-bridge.js`') === -1) {
    bad.push('tools/README.md 的专节没把真源点名叫到 tools/field-bridge.js —— ' +
      '判定层写在哪一份文件里又变成要靠人猜（文件名在别处出现过不算登记）');
  }
  if (!/invalidated|桥断/.test(treadme) || !/F5/.test(treadme)) {
    bad.push('tools/README.md 里没说清"桥断那一格要 F5"—— 现场看到 verdict=invalidated 的人会去重装扩展');
  }

  // ---- h. 命中数有机器可读出口，且那一行不自带 needle（队列 #109） ----
  // 现场起因（批次 300 的读数，本轮在现场复量到同一形状）：`--grep=tick` 那一发，
  // 拿 `grep -c tick` 数**工具自己的输出**读出 **41** 而真命中 **54**、屏幕只有 **40** 行 ——
  // 回显那句「筛选「tick」：命中 …」自己就带着 needle（恒多 1），`--tail` 又把命中截断（印出 ≠ 命中）。
  // 这一栏钉的是**接线**：出口存在、只有一行、那一行不含 needle、"读不出"落成 -1/null 而不是 0。
  if (!/process\.argv\.indexOf\(['"]--json['"]\)/.test(logsCode)) {
    bad.push('tools/field-logs.js 没有 `--json` 这一枚开关 —— 命中数只剩散文一个出口，' +
      '于是"数几条"永远靠 grep 工具自己的回显（批次 300 实测恒多 1）');
  }
  // 「打印 E/H 条」必须**永远**在句子里（原来只在截断时才说），两个出口由同一份 census 渲染
  if (logsCode.indexOf('console.log(censusProseLine(c))') < 0) {
    bad.push('tools/field-logs.js 的散文那句不再由 `censusProseLine()` 渲染 —— 两个出口各算各的数，' +
      '正是这一族要杀的死法（屏幕上 40 行 vs 自报 72 条，两句都是"真话"）');
  }
  // ⚠️ 那一格要**圈在 reportFilter 体内**扫，不能扫整个文件：反向验证 F 刀实测 ——
  //    把生产那句改成 `），tail='` 之后，文件里 `打印 0/0 条（--tail=` 仍数到 **2 处**（第 711 行
  //    自证那句自己就带着它），整文件扫描当场变**半空守卫**：真句没了它照样绿。口径同上面圈
  //    `censusJson` 函数体那一手，也同批次 299「取证窗要按节/行切，不按全文第一次命中」。
  var rfAt = logsCode.indexOf('function reportFilter(');
  var rfEnd = logsCode.indexOf('\n}', rfAt);
  if (rfAt < 0 || rfEnd < 0) {
    bad.push('tools/field-logs.js 里圈不出 `reportFilter` 的函数体（改名或换行了）—— 同上：圈不出是**读不出**，单独占一格');
  } else if (logsCode.slice(rfAt, rfEnd).indexOf('打印 0/0 条') < 0) {
    bad.push('tools/field-logs.js 的「命中 0 条」那一格不再报比值 —— 0 也是一格读数，' +
      '要连着把"打印了几条"说出来，否则读不出与真 0 条分不开（AGENTS §2 #12）');
  }
  // censusJson 的函数体不许摸 needle：一旦把 `--grep` 的字面值塞回那一行，回显自计数就复活
  var cjAt = logsCode.indexOf('function censusJson(');
  var cjEnd = logsCode.indexOf('\n}', cjAt);
  if (cjAt < 0 || cjEnd < 0) {
    bad.push('tools/field-logs.js 里圈不出 `censusJson` 的函数体（改名或换行了）—— ' +
      '这一栏的判据建在"能圈出那一族"上，圈不出就是**读不出**，不许塌进通过（AGENTS §2 #12）');
  } else {
    var cjBody = logsCode.slice(cjAt, cjEnd);
    if (cjBody.indexOf('GREP') >= 0 || cjBody.indexOf('LEVEL') >= 0) {
      bad.push('`censusJson` 的函数体里出现了 needle 本身（GREP / LEVEL）—— ' +
        '那一行从此自己带着筛选词，`grep -c <needle>` 又会恒多 1（批次 300 那一族复活）');
    }
    if (!/ringTotal/.test(cjBody) || !/echoed/.test(cjBody) || !/truncated/.test(cjBody)) {
      bad.push('`censusJson` 交回的字段少了 ringTotal / echoed / truncated —— ' +
        '#109 要的正是"总数、打印数、是否截断"三格同时在，缺一格就回到两个数挑一个错的');
    }
  }
  // 掩码只许有一份（AGENTS §4 第 30 项同规矩）：闸门要自己再解析一遍 JSON，就是两份口径
  if (logsCode.indexOf('censusOf: censusOf, censusJson: censusJson') < 0) {
    bad.push('`censusOf` / `censusJson` 没导出 —— 现场脚本要拿命中数只能重抄一份口径，' +
      '两份必然各自漂移（这一族的正解是复用真源）');
  }
  // 工具自己的逐格对照里那一格要在（名字出现在**代码**里，注释不算：logsCode 已剥注释）
  if (logsCode.indexOf('那一行不含 needle') < 0) {
    bad.push('tools/field-logs.js 的 --selftest 不再钉「--json 那一行不含 needle」—— ' +
      '这一格是"回显自计数被杀掉"的唯一证人，删掉它 MIN.logs 那把尺量不到（格数掉了才响，改名字不响）');
  }
  // 真跑一遍出口（不碰现场浏览器：显式指向一枚死端口，走"连不上"那一支）。
  // ⚠️ 断言只钉**两种环境都成立**的那几格：只有一行、parse 得出来、读不出落 -1/null。
  //    不许钉"这一发一定连不上所以 ok:false 之外没别的"以外的现场数（装了现场浏览器时会误报）。
  var deadPort = '1';
  var jsonNeedle = 'zz-census-7788';
  var jr = spawnSync(process.execPath, [path.join(__dirname, 'field-logs.js'),
    '--json', '--port=' + deadPort, '--grep=' + jsonNeedle], { encoding: 'utf8', timeout: 20000 });
  if (jr.error) {
    bad.push('--json 那一发没跑成：' + String(jr.error.code || jr.error) + ' —— 读不出当失败，不许当通过');
  } else {
    var jLines = String(jr.stdout || '').split(/\r?\n/).filter(function (x) { return x.trim() !== ''; });
    if (jLines.length !== 1) {
      bad.push('--json 交了 ' + jLines.length + ' 行（应为 1）—— 多一行日志头，脚本自己 JSON.parse 就死，' +
        '而死的不是被测那一层（AGENTS §5「取最后一行再 parse 抓到的是收尾那个 }」同族）');
    } else {
      var jObj = null;
      try { jObj = JSON.parse(jLines[0]); } catch (eJ) { jObj = null; }
      if (!jObj) {
        bad.push('--json 那一行 parse 不出来（' + JSON.stringify(jLines[0].slice(0, 80)) + '）');
      } else {
        if (jObj.ok !== false || jObj.ringTotal !== -1 || jObj.hits !== -1 || jObj.truncated !== null) {
          bad.push('连不上时 --json 没把"读不出"各占一格：' + JSON.stringify(
            { ok: jObj.ok, ringTotal: jObj.ringTotal, hits: jObj.hits, truncated: jObj.truncated }) +
            ' —— -1 与 null 是"不知道"，写成 0 / false 就是凭空多出一条"确认没有"的断言（AGENTS §2 #2／#12）');
        }
        if (String(jLines[0]).indexOf(jsonNeedle) >= 0) {
          bad.push('--json 那一行带着 needle（`' + jsonNeedle + '`）出场 —— 回显自计数那一族没被杀掉');
        }
        if (jr.status === 0) {
          bad.push('--json 连不上却退出 0 —— 读不出被当成成功，脚本层看不出这一发其实什么都没量到');
        }
      }
    }
    var jErr = String(jr.stderr || '');
    if (jErr.trim() !== '' && jErr.indexOf(jsonNeedle) >= 0) {
      bad.push('stderr 里也回显了 needle —— 调用方按 2>&1 合并读日志时会重新数进去');
    }
  }
  // ⚠️ 同样要**圈在 field-logs 那一行**里扫：`--json` 在 tools/README.md 里数到 **12 处**
  //    （H 刀实测：整行摘掉之后整文件扫描照样绿）。点名行 = 表格里以 `` `field-logs.js` `` 开头那一格。
  var flRow = (treadme.match(/^\|[ \t]*`field-logs\.js`[^\n]*/m) || [''])[0];
  if (!flRow) {
    bad.push('tools/README.md 的表里找不到 `field-logs.js` 那一行 —— 读不出单独占一格，不许塌进「登记过了」');
  } else if (flRow.indexOf('--json') < 0) {
    bad.push('tools/README.md 的 field-logs 那一行没登记 `--json` —— 现场的人不知道有机器可读出口，' +
      '就继续拿 `grep -c` 数散文（这一族的表现形式是"命中数差 1"，不是报错）');
  }

  // ---- i. 现场那份后台到底是哪一份，有一把尺且真挂在链上（批次 323 / 队列 #123） ----
  // 现场起因：AGENTS §7.7 旧那句「MV3 的 SW 每次唤醒都从注册目录重读字节」按现场实测作废 ——
  // 那两发读数（sha 对上 + startedAt >= mtime）当时**都成立**，跑着的仍是缺 42 行考试族的旧那份。
  // 新尺落进 tools/ 之后若没有任何东西跑它的 --selftest，就是批次 46 那一族：留在链外的套件无声腐烂。
  var SWREV = 'tools/sw-loaded-rev.js';
  var SWREV_FLOOR = 22;   // 实测 22 格，**钉到实跑**：删格要响，加格不回来钉也要响（50db5f0 写下 12，次日 7253ed3 把工具养到 22 格而地板一个字没动 ⇒ 余量＝「删掉的那格不会自己喊」的藏身处）
  if (!exists(SWREV)) {
    bad.push('现场 SW 运行身份的真源不存在：' + SWREV + ' —— 读不出当失败，不许当通过');
  } else {
    var swr = spawnSync(process.execPath, [path.join(__dirname, path.basename(SWREV)), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    var swrOut = String(swr.stdout || '') + String(swr.stderr || '');
    var swrM = swrOut.match(/自检：(\d+)\s*\/\s*(\d+)\s*格通过/);
    if (swr.error) {
      bad.push(SWREV + ' 的逐格对照没跑成：' + String(swr.error.code || swr.error) + ' —— 读不出当失败，不许当通过');
    } else if (swr.status !== 0 || !swrM) {
      bad.push(SWREV + ' --selftest 退出码 ' + swr.status + '，或那句「自检：N / M 格通过」根本没打印（末行=' +
        JSON.stringify(swrOut.trim().split(/\r?\n/).pop()) + '）');
    } else if (Number(swrM[1]) !== Number(swrM[2])) {
      bad.push(SWREV + ' 自己报了 ' + swrM[1] + ' / ' + swrM[2] + ' 两数不等却退出 0 —— 有格没过还被当成通过');
    } else if (Number(swrM[2]) > SWREV_FLOOR) {
      bad.push(SWREV + ' 的对照' + '的地板比实跑松了 ' + (Number(swrM[2]) - SWREV_FLOOR) + ' 格（下限 ' + SWREV_FLOOR + '，实跑 ' + swrM[2] +
        '）—— 工具加了格子没人回来钉地板，那几格余量就是「删掉的那格不会自己喊」的藏身处（批次 458 把第 34 项那一族的「钉到实跑」推广到外工具 selftest，口径同 5389／5923）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    } else if (Number(swrM[2]) < SWREV_FLOOR) {
      bad.push(SWREV + ' 的对照格数从下限 ' + SWREV_FLOOR + ' 掉到 ' + swrM[2] +
        ' —— 被删掉的那一格不会自己喊，"读不出"与"这份过期了"就是这样被压成一格的');
    }
    // §2 #23：「SW 目标进没进列表」那一手只许有一份定义。新尺自己再写一遍 dual-URL 探测，
    // 两边迟早各自漂移 —— 一边说"目标在"、一边说"问不到"，而那正是这一族最难查的形状。
    var swrCode = stripComments(read(SWREV));
    if (swrCode.indexOf("require('./field-logs.js')") < 0 || swrCode.indexOf('scanSwTargets(') < 0) {
      bad.push(SWREV + ' 不再复用 `field-logs.js` 的 `scanSwTargets()` —— 「SW 目标进没进列表」出现第二份口径，' +
        '两份必然各自漂移（正解是复用真源，`--port=` 显式传）');
    }
    if (swrCode.indexOf('includeServiceWorkers') >= 0) {
      bad.push(SWREV + ' 里自己写了 `includeServiceWorkers` —— 那是把 field-logs 那把探测又抄了一遍，' +
        '上面那条复用判据被绕过去的形状');
    }
    if (logsCode.indexOf('scanSwTargets: scanSwTargets') < 0) {
      bad.push('tools/field-logs.js 不再导出 `scanSwTargets` —— 复用那一支断了，第二个调用方只能重抄口径');
    }
    if (logsCode.indexOf('pickOurs: pickOurs') < 0) {
      bad.push('tools/field-logs.js 不再导出 `pickOurs` —— 「这枚 SW 是不是我们的」出现第二份口径，' +
        '而文件名那一份（`background.js`）在微软自带扩展上是成立的（批次 331 / 队列 #133）');
    }
    // 批次 331 / 队列 #133：身份必须问，不许拿文件名当身份。上面三条只证"复用了扫描"，
    // 完全放得过"扫到 SW 就逐个试、挑到同名脚本就比字节"那一版 —— 那正是这一轮的成因。
    if (swrCode.indexOf('pickOurs(') < 0) {
      bad.push(SWREV + ' 不再复用 `field-logs.js` 的 `pickOurs()` —— 于是它只能按文件名 `background.js` 认目标，' +
        '而现场那台一次量到 4 枚扩展 SW、别家的后台文件也叫这个名字：挑到别家那份会打印成一句自洽的 stale／match');
    }
    if (swrCode.indexOf('sws.forEach') >= 0) {
      bad.push(SWREV + ' 里又出现了「逐个试每一枚 SW」—— 那一族的结构是"第一个交出正文的就拿去比"，' +
        '认家整一手白做（正解：只附着 pickOurs 认到的那一枚，认不到就不比，`not-ours` 单独占一格）');
    }
    if (swrCode.indexOf('logs.BRAND') < 0 || /["']omitone/i.test(swrCode)) {
      bad.push(SWREV + ' 自己抄了一份品牌串 —— 「叫什么算我们家的」出现两种口径（正解：只用 logs.BRAND 拼那句话，' +
        '认牌的规则留在 field-logs.js 的 identityCell 里）');
    }
    // 登记面：规矩与尺脱钩时，下一轮只会照旧那句猜话（口径同第 41／42／43 项 e 格）
    var swrLines = agents.split(/\r?\n/).filter(function (l) {
      return l.indexOf('sw-loaded-rev.js') >= 0 && l.indexOf('sw-rev') >= 0;
    });
    if (swrLines.length === 0) {
      bad.push('AGENTS.md 没有一处把「npm run sw-rev」与真源 `sw-loaded-rev.js` 写在一起 —— ' +
        '只讲"读不出不许当过期"却不指尺，等于那条规矩没有出口');
    }
    var swrRow = (treadme.match(/^\|[ \t]*`sw-loaded-rev\.js`[^\n]*/m) || [''])[0];
    if (!swrRow) {
      bad.push('tools/README.md 的表里找不到 `sw-loaded-rev.js` 那一行 —— 下一轮接手的人找不到入口');
    } else if (swrRow.indexOf('--selftest') < 0 || swrRow.indexOf('--json') < 0) {
      bad.push('tools/README.md 的 sw-loaded-rev 那一行没登记 `--selftest` / `--json` —— ' +
        '出口写在专节里而表上没有，现场的人只找得到散文那一个读数');
    }
    if (treadme.indexOf('真源 `tools/sw-loaded-rev.js`') < 0) {
      bad.push('tools/README.md 的专节没把真源点名叫到 tools/sw-loaded-rev.js —— 文件名在别处出现过不算登记');
    }
  }

  if (bad.length) {
    fail('现场桥的判定没分成格（这族 bug 的表现是"整夜把没 F5 读成扩展坏了，日志环看着像死"）：\n      ' +
      bad.join('\n      '));
    return;
  }
  pass('现场"问不到后台"分成五格（桥判定 ' + cells.bridge + ' 格 + 读环 ' + cells.logs +
    ' 格 + 启动器 ' + cells.browser + ' 格逐格对照全对；' + fieldCells + ' 份现场读数各占一格、出口码 0/1/2 分家；console 取证独立且默认零等待、URL 掩码；' +
    '命中数有机器可读出口（--json 只交一行、不含 needle、读不出落 -1/null）；' +
    '现场那份后台是哪一份有尺（sw-loaded-rev 逐格对照 + 目标探测只许一份定义）；' +
    '读环前先认牌三处接线都有钉（没一枚自报 Omitone 就不连名单第 1 枚）；' +
    '处置那句 F5 只有一份真源，AGENTS §3.3 第 3 步与 npm 入口同真源；默认路径仍只读）');
}

// ---------------------------------------------------------------------------
// 第 38 项 —— 「起手先问两道」这把闸自己有没有坏
//
// 为什么单独立一项：接手卡的第 2 步只问 `.workbuddy/main-active.stamp`，而 2026-11-22
// 现场量过（`notes/ledger-166-draft.md` §一）：12:14 那一次条子已经 57 分钟没续期，
// 窗口里却躺着 **5 份又脏又新的构建输入** —— 照旧口径判"安静"、直接 `npm run concat`，
// 就把别人的半成品烘进 `page.js`。**条子只能证明写过它的人在，不能证明没写过它的人不在。**
// 判据落成 `tools/check-concurrency.js` 之后，这一族必须有人守着：谁挡下的、
// 读不出算哪一格、格数有没有被人删掉一格 —— 缺一样，下一次就是"闸门在、但恒绿"。
//
// 批次 297（队列 #100）在同一项里补了 f／g 两格，**不新开项号**（口径同批次 148／151／157／168／184）：
// f 钉命令行那两个窗口口子真接进 probe()（AGENTS 与 tools/README 都承诺 `--window-min=`，
// 而尺只认 `--window=<秒>` —— 文档写了、盘上没有），g 钉默认／封顶分钟数在四页文档与代码同源。
// ---------------------------------------------------------------------------
function checkConcurrencyGate() {
  var bad = [];
  var SRC = 'tools/check-concurrency.js';
  var CELL_FLOOR = 143;   // 实测 143 格，**钉到实跑**：删格要响，加格不回来钉也要响（faaf7a9 当天 `git show` 那一版跑回来正好 20 格＝钉得准；此后 10 发提交把它放到 109，一次没人回来钉 ⇒ 留余量不是保守，是衰减；批次 470 随第三腿 14 格钉到 123；批次 479 随 `unreadable` 成因那一维 5 格钉到 128；批次 495 随「第三腿第二问：门面对账」15 格钉到 143）
  var mod = null;

  // HANDOVER 那一节的**节标题前缀**（不是「起手工序」那四个字）—— d 格与 g 格两扇取证窗都从它起算。
  //
  // ⚠️ 锚点为什么必须收到节标题（批次 298 的 #107）：`indexOf('起手工序')` 取的是**全文第一次命中**，
  //    而页首台账只要提到那四个字，命中就落在页首 —— 后面那截按字符长度切的取证窗再也盖不到 §0.45。
  //    更贵的是**反方向**：HANDOVER 第 133 行那句页首台账里本来就写着 `check-concurrency.js:405`，
  //    于是"这一节里有没有点名工具"会被页首那句话当成证据 —— 尺照样绿，§0.45 里一个字没写也没人响。
  var HANDOVER_START_TITLE = '### 0.45 起手工序';

  // ---- a. 逐格对照真跑，且打印的格数与代码里 CELLS 的真长度相等 ----
  //
  // ⚠️ 两个数各读各的、只比"打印够不够下限"是不够的：手抄的格数正是批次 142 那一族，
  //    而"打印那句与代码不符"是 selftest 自己被改坏时唯一的暴露口。
  if (!exists(SRC)) {
    bad.push('起手判据的真源不存在：' + SRC + ' —— 读不出当失败，不许当通过');
  } else {
    var r = spawnSync(process.execPath, [path.join(__dirname, path.basename(SRC)), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    var out = String(r.stdout || '') + String(r.stderr || '');
    var m = out.match(/自检：(\d+)\s*\/\s*(\d+)\s*格通过/);
    if (r.error) {
      bad.push(SRC + ' 的逐格对照没跑成：' + String(r.error.code || r.error) + ' —— 读不出当失败，不许当通过');
    } else if (r.status !== 0 || !m) {
      bad.push(SRC + ' --selftest 退出码 ' + r.status + '，或那句「自检：N / M 格通过」根本没打印（末行=' +
        JSON.stringify(out.trim().split(/\r?\n/).pop()) + '）');
    } else if (Number(m[1]) !== Number(m[2])) {
      bad.push(SRC + ' 自己报了 ' + m[1] + ' / ' + m[2] + ' 两数不等却退出 0 —— 有格没过还被当成通过');
    } else if (Number(m[2]) > CELL_FLOOR) {
      bad.push(SRC + ' 的对照' + '的地板比实跑松了 ' + (Number(m[2]) - CELL_FLOOR) + ' 格（下限 ' + CELL_FLOOR + '，实跑 ' + m[2] +
        '）—— 工具加了格子没人回来钉地板，那几格余量就是「删掉的那格不会自己喊」的藏身处（批次 458 把第 34 项那一族的「钉到实跑」推广到外工具 selftest，口径同 5389／5923）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    } else if (Number(m[2]) < CELL_FLOOR) {
      bad.push(SRC + ' 的对照格数从下限 ' + CELL_FLOOR + ' 掉到 ' + m[2] +
        ' —— 被删掉的那一格不会自己喊，"腿 2 命中"与"读不出"就是这样静默没的');
    }
    try {
      mod = require(path.join(ROOT, SRC));
    } catch (e) {
      mod = null;
      bad.push('require 不回 ' + SRC + '（' + String(e.message || e).slice(0, 80) +
        '）—— 判定层已经不能被别人复用，第 38 项只能看它自己那张表');
    }
    if (mod && m) {
      var nCells = (mod.CELLS || []).length;
      if (!nCells) {
        bad.push(SRC + ' 导出的 CELLS 是空的 —— 打印那句有格数而代码里没有对照表，两处必然各自漂移');
      } else if (nCells !== Number(m[2])) {
        bad.push(SRC + ' 打印 ' + m[2] + ' 格，而代码里 CELLS 有 ' + nCells + ' 格 —— 自报的数与实际走的不是一回事');
      }
    }
  }

  // ---- b. 那张表必须覆盖七种 verdict 与三个出口码（新增一型忘了同步进来 = 那一型一步都走不到） ----
  //
  // AGENTS §2 #18 同族：声明覆盖的范围与实际走的分支之间的差，不会自己喊出来。
  if (mod && (mod.CELLS || []).length) {
    var verdicts = {};
    var exits = {};
    (mod.CELLS || []).forEach(function (c) {
      verdicts[c.verdict] = (verdicts[c.verdict] || 0) + 1;
      if (typeof c.exit === 'number') exits[c.exit] = (exits[c.exit] || 0) + 1;
    });
    ['quiet', 'writing', 'orphan-dirty', 'restored-not-writing', 'unreadable', 'other-reading', 'self-claimed'].forEach(function (v) {
      if (!verdicts[v]) {
        bad.push('对照表里没有 verdict=' + v + ' 那一格 —— 这一型现在没有任何东西守着，改坏了不会红');
      }
    });
    // 工具里那份名单与闸自己那份字面清单要逐名相等：改名（而不只是删格）只有这一格抓得住
    var toolVerdicts = mod && Object.prototype.toString.call(mod.VERDICTS) === '[object Array]' ? mod.VERDICTS : null;
    if (toolVerdicts) {
      var wantNames = ['quiet', 'writing', 'orphan-dirty', 'restored-not-writing', 'unreadable', 'other-reading', 'self-claimed'];
      var lost = wantNames.filter(function (v) { return toolVerdicts.indexOf(v) < 0; });
      var extra = toolVerdicts.filter(function (v) { return wantNames.indexOf(v) < 0; });
      if (lost.length || extra.length) {
        bad.push(SRC + ' 的 VERDICTS 与闸那份清单对不上（少了 ' + (lost.join('/') || '无') +
          '，多了 ' + (extra.join('/') || '无') + '）—— 改判据的名字要连文档一起改，别让 h 格比着一份改过的名单自证');
      }
    }
    [0, 1, 2].forEach(function (e) {
      if (!exits[e]) {
        bad.push('对照表里没有要求出口码 ' + e + ' 的格子 —— 三种码一旦压成两种，"读不出"就混进放行那一支');
      }
    });
    var viaWant = ['stamp-fresh', 'dirty-fresh-build', 'mtime-fresh-clean', 'dirty-stale', 'git-status', 'clean', 'stamp-fresh-read', 'mine-declared', 'mine-declared-preclaim'];
    var haveVia = {};
    (mod.CELLS || []).forEach(function (c) { if (c.via) haveVia[c.via] = 1; });
    var viaMissing = viaWant.filter(function (w) { return !haveVia[w]; });
    if (viaMissing.length) {
      bad.push('对照表里点名不到的 via：' + viaMissing.join(' / ') +
        ' —— via 是"谁挡下的"那一格，少了它就只能报一句"本轮收窄"，等于没有取证');
    }
  }

  // ---- c. 合成读数真跑 classify()：读不出**必须**算阻塞，绝不许塌进放行 ----
  //
  // 这一格是整个工具最贵的一条性质（§2 #2 + §2 #12）：`git status` 跑不动时
  // 若被当成"干净"，下一轮就是拿着坏构建做验收。
  if (mod && typeof mod.classify === 'function') {
    var u = mod.classify({ gitErr: 'probe-only' });
    if (u.verdict !== 'unreadable') {
      bad.push('gitErr 的读数被判成 ' + u.verdict + '（该是 unreadable）—— 读不出被压进了某一格');
    }
    if (!u.blocked) {
      bad.push('unreadable 那一格的 blocked 是假 —— 读不出却放行，等于把"数不清"当成"确认没人写"');
    }
    if (typeof mod.EXIT === 'object' && u.exit !== mod.EXIT.unreadable) {
      bad.push('unreadable 的出口码是 ' + u.exit + '，而 EXIT.unreadable = ' + mod.EXIT.unreadable + ' —— 两把尺不一致');
    }
    var q = mod.classify({});
    if (q.verdict !== 'quiet' || q.blocked) {
      bad.push('什么都没有的那一格应该是 quiet 且放行，实读 verdict=' + q.verdict + ' blocked=' + q.blocked +
        ' —— 恒阻塞的闸和没有闸一样害人（会误报的守卫等于没有守卫）');
    }
    if (typeof mod.EXIT === 'object' &&
      !(mod.EXIT.open === 0 && mod.EXIT.blocked === 1 && mod.EXIT.unreadable === 2)) {
      bad.push('EXIT 不再是 0/1/2 分家（实读 ' + JSON.stringify(mod.EXIT) +
        '）—— 上一轮把放行／阻塞／读不出压成两种码，就是这么静默掉的');
    }
    // ---- c 格补刀（批次 301 / 队列 #108）：自认领那一格**唯一危险的方向** ----
    //
    // 加出口容易，加"只对本会话成立"的出口才难：把别人窗口内刚改的那几份报成自己刚改的，
    // 等于把腿 2 整条拆掉 —— 而这条性质不写进闸门时，改坏 selftest 那张表里的任何一格都不会响
    // （表是那只尺的**输出**，不是它的**约束**）。所以这里直接从判定层问四发，不经过对照表。
    if (typeof mod.classify === 'function' && typeof mod.mineCensus === 'function') {
      var claimBase = {
        windowMs: 720000, stampState: 'fresh', stampAgeMs: 60000,
        dirty: [{ path: 'CHANGELOG.md', isDoc: true, ageMs: 30000 }]
      };
      var ask = function (over) {
        return mod.classify(Object.assign({}, claimBase, over || {}));
      };
      var own = ask({ stampSession: 'me-1', selfSession: 'me-1', mine: ['CHANGELOG.md'] });
      if (own.verdict !== 'self-claimed' || own.blocked) {
        bad.push('条子归本会话 + 名单覆盖全部窗口内新脏文件，却没走 self-claimed（实读 ' + own.verdict +
          ' blocked=' + own.blocked + '）—— #108 那个出口没接上，每轮起手还得手工对账一遍');
      }
      var steal = ask({ stampSession: 'other-9', selfSession: 'me-1', mine: ['CHANGELOG.md'] });
      if (steal.verdict === 'self-claimed' || !steal.blocked) {
        bad.push('条子登记的是**别的会话**，`--mine` 却把它放行成 self-claimed（实读 ' + steal.verdict +
          '）—— 腿 2 对别人那些脏文件的拦截被自认领顶掉了，这一族最贵的错就是这个');
      }
      var leak = ask({
        stampSession: 'me-1', selfSession: 'me-1', mine: ['CHANGELOG.md'],
        dirty: [{ path: 'CHANGELOG.md', isDoc: true, ageMs: 30000 }, { path: 'page.js', isBuild: true, ageMs: 20000 }]
      });
      if (leak.verdict === 'self-claimed' || !leak.blocked) {
        bad.push('名单**漏了一份**窗口内新且脏的文件却仍放行（实读 ' + leak.verdict +
          '）—— "一份都不许漏"那一手没生效，报一个真名字就能连带提交别人的半成品');
      }
      var stale = ask({ stampSession: 'me-1', selfSession: 'me-1', mine: ['CHANGELOG.md'], stampState: 'stale', stampAgeMs: 30 * 60000 });
      if (stale.verdict === 'self-claimed' || !stale.blocked) {
        bad.push('条子陈旧（30 分钟）时 `--mine` 仍放行（实读 ' + stale.verdict +
          '）—— 陈旧条子证明不了"这一轮真认领过"，那一格必须照旧当有人在写');
      }
      // 「早于认领」这一格现在**不关出口**（批次 306 / 队列 #111）：AGENTS §1.05 承诺的
      // 「mtime 晚于认领」现场**永远读不出** —— 行首那枚是**最后一次 touch**（每完成一步就重刷），
      // 于是「先把台账改完、收尾才认领」这一族正常工序结构性被读成别人在写。
      // 政策反过来之后，这一格钉的是**反向**那半截：早于认领的必须**逐份点名到文件**，
      // 不点名等于把别人正在改的那一份静默算进本轮（把 `preN` 那句整段摘掉，这里当场红）。
      // 单件脏文件量不到这一手（只有一份时打印不出"份数"这个维度），所以这里给两份、一新一旧。
      var mixold = ask({
        stampSession: 'me-1', selfSession: 'me-1', mine: ['CHANGELOG.md', 'HANDOVER.md'], stampAgeMs: 3 * 60000,
        dirty: [{ path: 'CHANGELOG.md', isDoc: true, ageMs: 60000 }, { path: 'HANDOVER.md', isDoc: true, ageMs: 10 * 60000 }]
      });
      if (mixold.verdict !== 'self-claimed' || mixold.blocked) {
        bad.push('两份都声明、其中一份 mtime 早于**最后一次 touch** 时不再放行（实读 ' + mixold.verdict +
          ' blocked=' + mixold.blocked + '）—— 行首那枚不是"第一次认领"，"先改台账、收尾才认领"这一族就又被读成别人在写（#111）');
      }
      if (mixold.via !== 'mine-declared-preclaim') {
        bad.push('早于认领那一族没走 `mine-declared-preclaim` 那一格（实读 via=' + mixold.via +
          '）—— 出口与"全部晚于认领"共用同一句话时，盘上就再也分不出这一轮到底有没有旧账');
      }
      if (String(mixold.note || '').indexOf('早于认领（HANDOVER.md）') < 0) {
        bad.push('放行那句话没把"早于认领"点名到文件（实读 note=' + String(mixold.note || '').slice(0, 120) +
          '）—— 只说"有 1 份早于认领"等于没证据：下一轮无法判断那一份是不是本轮该提交的');
      }
      // 基准真的会换：同一份脏文件（1 分钟前改的），拿**最后一次 touch**（10 秒前）比是"认领前就脏着"，
      // 拿条子里 `claimedAt=`（5 分钟前认领）比是"本轮改的"。这一格是 #111 的全部意义，
      // 只钉上面那格的话，把 `refAge` 写死成 `g.stampAgeMs` 照样全绿。
      var oneDirty = [{ path: 'CHANGELOG.md', isDoc: true, ageMs: 60000 }];
      var claimLead = ask({
        stampSession: 'me-1', selfSession: 'me-1', mine: ['CHANGELOG.md'],
        stampAgeMs: 10000, dirty: oneDirty
      });
      var claimReal = ask({
        stampSession: 'me-1', selfSession: 'me-1', mine: ['CHANGELOG.md'],
        stampAgeMs: 10000, stampClaimMs: 5 * 60000, dirty: oneDirty
      });
      if (claimLead.via !== 'mine-declared-preclaim' || claimReal.via !== 'mine-declared') {
        bad.push('条子里那句 `claimedAt=` 没参与基准（lead 读 ' + claimLead.via + ' / claim 读 ' + claimReal.via +
          '）—— 基准还停在最后一次 touch，#111 修的是标签而不是判据，现场照旧读不出');
      }
      if (String(claimReal.note || '').indexOf('条子里 claimedAt=') < 0 ||
        String(claimLead.note || '').indexOf('条子没写 claimedAt=') < 0) {
        bad.push('基准出处没印进那句话（claim note=' + String(claimReal.note || '').slice(0, 110) +
          ' / lead note=' + String(claimLead.note || '').slice(0, 110) +
          '）—— 判"晚于认领"要有出处，否则下一轮只能拿散文猜是哪枚时刻在比');
      }
      // 反斜杠那一族必须真接上：命令行上敲 `src\page\xx.js` 是最自然的写法，对不上就成了**静默空操作**
      // 两发都拿**同一份脏名单**（ageMs 30000 = 30 秒前刚改），只挪认领条子的年龄，才分得出"先后"量的是谁。
      var censAfter = mod.mineCensus({ mine: ['CHANGELOG.md'], stampAgeMs: 60000 }, claimBase.dirty);   // 条子 1 分钟前 → 文件改在它**之后**
      var censBefore = mod.mineCensus({ mine: ['CHANGELOG.md'], stampAgeMs: 1000 }, claimBase.dirty);    // 条子 1 秒前 → 文件改在它**之前**
      var backslash = ask({
        stampSession: 'me-1', selfSession: 'me-1', mine: ['tools\\check.js'],
        dirty: [{ path: 'tools/check.js', ageMs: 30000 }]
      });
      if (backslash.verdict !== 'self-claimed') {
        bad.push('名单敲成反斜杠（`tools\\check.js`）就不认了（实读 ' + backslash.verdict +
          '）—— 路径归一没接上，自认领对最自然的写法是空操作');
      }
      if (censBefore.covered.length !== 0 || censBefore.before.length !== 1) {
        bad.push('mtime **早于**认领条子的那一份没被认成"认领前就脏着"（covered=' + censBefore.covered.length +
          ' before=' + censBefore.before.length + '）—— 让尺有牙的那一手是盘上读数，缺了它名单就是随便敲');
      }
      if (censAfter.covered.length !== 1 || censAfter.before.length !== 0) {
        bad.push('mtime **晚于**认领条子的那一份被误判成旧账（covered=' + censAfter.covered.length +
          ' before=' + censAfter.before.length + '）—— 反过来会把本轮自己的改动说成别人在写，#108 白修');
      }
      // ---- 基准那五格（批次 306 / 队列 #111）：只有「写得对」那一枚用自报值，其余四张脸一律退回盘上读数 ----
      //
      // 这一族的危险方向是**让自报字段说话**：`claimedAt=` 是可以随便敲的，若"读不出"被实现成
      // "拿自报那枚减去点什么"，下一轮就能凭一句假话把认领前躺着的旧账洗成本轮改动（或直接反过来卡死）。
      // 判据：**四种拿不到基准的脸，`ageMs` 必须逐字等于行首那次 touch**，且各自还要留下一句不同的话 ——
      // 压成一句"退回行首"就读不出是哪一枚敲错了（AGENTS §2 #12）。
      if (typeof mod.claimBase === 'function') {
        var NOW = 1700000000000, TOUCH = 60000;   // 行首那次 touch = 1 分钟前
        var faceOf = function (s) { return mod.claimBase(s, NOW, TOUCH); };
        var bLead = faceOf({ claimRaw: null });
        var bBad = faceOf({ claimRaw: '昨天下午', claimAtMs: NaN });
        var bFuture = faceOf({ claimRaw: '2026-11-22T17:30:00.000Z', claimAtMs: NOW + 120000 });
        var bNewer = faceOf({ claimRaw: '2026-11-22T16:39:30.000Z', claimAtMs: NOW - 30000 });
        var bGood = faceOf({ claimRaw: '2026-11-22T16:32:00.000Z', claimAtMs: NOW - 300000 });
        var bases = { '(没写)': bLead, '(读不出)': bBad, '(在未来)': bFuture, '(比 touch 还新)': bNewer };
        Object.keys(bases).forEach(function (k) {
          var r = bases[k];
          if (r.ageMs !== TOUCH) {
            bad.push('基准那格 ' + k + ' 交回的 ageMs 不是行首那次 touch（实读 ' + r.ageMs + '）—— ' +
              '四种拿不到基准的脸必须**拿盘上读数**，退回任何自报值都等于让条子里那句话决定本轮动了哪几份');
          }
        });
        if (bGood.base !== 'claimedAt' || bGood.ageMs !== 300000) {
          bad.push('写得对的那枚 `claimedAt=` 反而没被采用（base=' + bGood.base + ' ageMs=' + bGood.ageMs +
            '）—— #111 要修的就是这一格，全退回行首等于改动没落地');
        }
        var baseNames = [bLead.base, bBad.base, bFuture.base, bNewer.base, bGood.base];
        var dup = {}; var collide = [];
        baseNames.forEach(function (n) { if (dup[n]) collide.push(n); dup[n] = 1; });
        if (collide.length) {
          bad.push('基准那五格塌成了同一名（重复：' + collide.join('/') + ' 实读 ' + baseNames.join(' / ') +
            '）—— 四张"拿不到"的脸各自要单独说话，压成一句就看不出条子里那枚到底错在哪');
        }
        if (bBad.note.indexOf('昨天下午') < 0) {
          bad.push('读不出那一格没把条子里的**原值**印出来（实读 note=' + String(bBad.note).slice(0, 80) +
            '）—— 只说"对不上日期"，下一轮还得重开条子才知道是谁敲错的');
        }
        if (bNewer.note.indexOf('还新') < 0) {
          bad.push('「比行首那次 touch 还新」那一格没说话（实读 note=' + String(bNewer.note).slice(0, 80) +
            '）—— 认领之后没再 touch 是条子自己前后矛盾，不点名就等于允许它把旧账洗白');
        }
      } else if (mod) {
        bad.push(SRC + ' 没导出 claimBase —— 基准那五格只能靠对照表里那句话自证，闸门问不到判定层');
      }
    } else if (mod) {
      bad.push(SRC + ' 没导出 mineCensus（或 classify）—— 自认领那一族的性质在闸门里问不到，只能读那张会被人改坏的表');
    }
  } else if (mod) {
    bad.push(SRC + ' 没有导出 classify（只导出了那张表）—— 第 38 项只能读文本，判定层不能被人复用');
  }

  // ---- d. 四处登记都要取回（只在一处出现名字 ≠ 登记） ----
  //
  // ⚠️ 判据**分两半各承重**（第 37 项 K11 那条教训就在上面几十行）：
  //    表行那一格与「真源」那一句是两件事，工具名在别处出现过不算登记。
  // ⚠️ 取证窗**四处**共用同一枚行锚点尺 `mdHeadingAt`（批次 299 / 队列 #107）：抄在正文里的
  //    节标题不算命中，只认顶格那一行 —— 否则台账笔记引一次标题，窗就切到别处。
  var agents = read('AGENTS.md');
  var s10 = mdHeadingAt(agents, '### 1.0');
  var s11 = mdHeadingAt(agents, '### 1.1');
  if (s10 < 0 || s11 < 0 || s11 <= s10) {
    bad.push('AGENTS.md 里取不到 §1.0~§1.1 那一段（读到 ' + s10 + '/' + s11 +
      '）—— 读不出单独占一格，不许因为扫不到就当这条规矩没事');
  } else {
    var seg = agents.slice(s10, s11);
    if (seg.indexOf('main-active.stamp') < 0) {
      bad.push('AGENTS.md §1.0 里没有 `main-active.stamp` —— 腿 1 的落点没人指，下一轮还会只问那一张条子');
    }
    if (seg.indexOf('check-concurrency') < 0) {
      bad.push('AGENTS.md §1.0 里没有 `tools/check-concurrency.js` —— 两道一起问这条规矩只活在代码里');
    }
    if (!/腿\s*2/.test(seg)) {
      bad.push('AGENTS.md §1.0 没点名「腿 2」—— 只说"两道"不说第二道读什么，就会被读成"再看一遍同一张条子"');
    }
  }

  var hand = read('HANDOVER.md');
  // 取证窗 = 从 §0.45 那行**顶格**标题起，到下一枚顶格 `### ` 标题为止（最后一节则到文末）。
  // 取不到节标题交空串，由下面单独占一格（§2 #12：读不出不许塌进任何一格）。
  var hAt = mdHeadingAt(hand, HANDOVER_START_TITLE);
  var hNext = hAt >= 0 ? hand.indexOf('\n### ', hAt + HANDOVER_START_TITLE.length) : -1;
  var handStart = hAt < 0 ? '' : (hNext > 0 ? hand.slice(hAt, hNext) : hand.slice(hAt));
  if (!handStart) {
    bad.push('HANDOVER.md 里取不到行首写着「' + HANDOVER_START_TITLE + '」的那一节 —— 取证窗按**行首的节标题**切，' +
      '既不按「起手工序」那四个字（全文第一次命中可能落在页首台账），也不按抄在正文里的整枚标题（同一族第二张脸）。' +
      '节没了，接手的人只会在 AGENTS 里读到规矩、不知道命令怎么敲');
  } else if (handStart.indexOf('check-concurrency') < 0) {
    bad.push('HANDOVER.md 的「起手工序」那一节里没写 `tools/check-concurrency.js` —— 节在了但没说用哪件');
  }

  var treadme = read('tools/README.md');
  var rowRe = new RegExp('^\\|\\s*`check-concurrency\\.js`\\s*\\|', 'm');
  if (!rowRe.test(treadme)) {
    bad.push('tools/README.md 那张工具表里没有 `check-concurrency.js` 那一行（行首竖线 + 反引号名字）—— ' +
      '下一轮接手的人找不到入口，只会重新发明那句猜话');
  }
  if (treadme.indexOf('真源 `tools/check-concurrency.js`') === -1) {
    bad.push('tools/README.md 的专节没把真源点名叫到 tools/check-concurrency.js —— ' +
      '文件名在别处出现过不算登记（同上面第 37 项 K11 那一格）');
  }

  // ---- e. npm 入口两条指向真源，且 selftest 那条真带 --selftest ----
  var pkg;
  try {
    pkg = JSON.parse(read('package.json'));
  } catch (e) {
    pkg = null;
    bad.push('package.json 读不成 JSON（' + String(e.message || e).slice(0, 60) + '）—— 读不出当失败');
  }
  if (pkg && pkg.scripts) {
    var wantScript = { 'concurrency': 'node ' + SRC, 'concurrency:selftest': 'node ' + SRC + ' --selftest' };
    Object.keys(wantScript).forEach(function (k) {
      if (!pkg.scripts[k]) {
        bad.push('package.json 的 scripts 里没有 `' + k + '` —— 规矩写成"要问两道"，可手上没有那一件工具');
      } else if (pkg.scripts[k].indexOf(SRC) < 0) {
        bad.push('npm 入口 `' + k + '` 不指向 ' + SRC + '（实读 ' + pkg.scripts[k] + '）');
      } else if (k === 'concurrency:selftest' && pkg.scripts[k].indexOf('--selftest') < 0) {
        bad.push('npm 入口 `concurrency:selftest` 没带 --selftest —— 手工入口与闸读的是两件事，那张表坏了没人知道');
      }
    });
  }

  // ---- f. 命令行那两个窗口口子必须真接进 probe()（批次 297 / 队列 #100）----
  //
  // 这一格治的不是"少一个语法糖"：AGENTS §1.05 与 tools/README.md 那张表**都写着** `--window-min=`，
  // 而尺只认 `--window=<秒>` —— 于是「我以为窗口放到 40 分钟」与「12 分钟就放行」同时成立，
  // 一次都不报错（§3.4「工具都报成功、只有最后一个生效」同族；对端三轮只读实测见
  // `.workbuddy/partners/status-9b9cc386.md` 的 r68 / r70 / r114）。
  // **行为那半截不在这里**：条子 raw 串整条过 `parseStamp → applyWindow → applyStamp` 由对照表
  // 第 41~49 格钉（含"放宽只改打印、不改 verdict"那一格），这里只钉接线与可复用性。
  var srcTxt = exists(SRC) ? read(SRC) : '';
  var srcWiring = wiringFace(srcTxt);   // 队列 #287：接线那一族只问有效行；用法头那一格仍读裸面 srcTxt —— 它证的正是注释
  if (!srcTxt) {
    bad.push(SRC + ' 那份源码读不出（空）—— 窗口接线没有可比的东西，单独占一格，不许当通过（§2 #12）');
  } else {
    var wireHits = srcWiring.split("windowMin: argStr('window-min', null)").length - 1;
    if (wireHits !== 2) {
      bad.push('窗口口子的接线只数到 ' + wireHits + " 处（该是 2 处：起手与收尾交回 `--done` 两条 CLI 路径）—— " +
        '少一处就是那条路上 `--window-min=` 静默无效，而 `--selftest` 照样整表全绿');
    }
    if (srcWiring.indexOf('cliWindow(opts.windowSec, opts.windowMin)') < 0) {
      bad.push('probe() 没把两个口子交给 cliWindow —— 参数收下了却没人换算，等于口子只对打印开着');
    }
    // 反向验证 K5 量出来的那一格：把 probe() 里 `applyWindow(g, s, cw);` 整行摘掉，**自证表照样 50/50 全绿**
    // （第 41~49 格是直接调那三个纯函数的，不经过 probe），而真跑那一条路上条子里的 window= 就读不回来了。
    // 这就是 §5「摘掉某道闸、没有任何一格会红，那一格就是要补的对照」现场撞上的形状。
    var probeAt = srcWiring.indexOf('function probe(');
    if (probeAt < 0) {
      bad.push('源码里读不出 `function probe(` —— 接线判据没有可比的东西，单独占一格，不许塌进"接线没问题"');
    } else {
      var probeBody = srcWiring.slice(probeAt, srcWiring.indexOf('\n}', probeAt) > 0 ? srcWiring.indexOf('\n}', probeAt) : srcWiring.length);
      var awAt = probeBody.indexOf('applyWindow(g, s, cw);');
      var asAt = probeBody.indexOf('applyStamp(g, s, now);');
      if (awAt < 0) {
        bad.push('probe() 里没有人调 applyWindow —— 窗口换算只活在对照表里，真跑那一条路上条子的 window= 读不回来（自证整表照旧全绿）');
      } else if (asAt >= 0 && awAt > asAt) {
        bad.push('probe() 里 applyWindow 排在 applyStamp **之后** —— 窗口先定，applyStamp 才拿它对「新鲜」判定；顺序倒了放宽就不进判据');
      }
    }
    var mw = mod || {};
    if (typeof mw.applyWindow !== 'function' || typeof mw.cliWindow !== 'function') {
      bad.push('窗口那两个纯函数没导出（applyWindow=' + typeof mw.applyWindow +
        ' / cliWindow=' + typeof mw.cliWindow + '）—— 对照表只能重抄一份换算口径，两处必然各自漂移');
    }
  }

  // ---- g. 窗口承诺的三页文档要与代码同源（同一批次的另一半）----
  //
  // 反方向也要响：文档把 180 分钟改成别的数、或整段措辞改写掉，都是"接手的人照那一页等一个不存在的口径"。
  var capMin = mod && Number(mod.WINDOW_CAP_MS) > 0 ? Math.round(Number(mod.WINDOW_CAP_MS) / 60000) : 0;
  var defMin = mod && Number(mod.DEFAULT_WINDOW_MS) > 0 ? Math.round(Number(mod.DEFAULT_WINDOW_MS) / 60000) : 0;
  if (!capMin || !defMin) {
    bad.push(SRC + ' 读不出封顶／默认窗口（capMin=' + capMin + ' defMin=' + defMin +
      '）—— 没有基准就没法比文档，这一格单独红，不许读成"文档与代码一致"');
  } else {
    var agAt = mdHeadingAt(agents, '### 1.05');
    var agTo = mdHeadingAt(agents, '### 1.06');
    var tAt = mdHeadingAt(treadme, '#### 起手先问两道');
    var tNext = tAt >= 0 ? treadme.indexOf('\n#### ', tAt + 6) : -1;
    var winPages = [
      { name: 'AGENTS.md §1.05', body: agAt >= 0 && agTo > agAt ? agents.slice(agAt, agTo) : '', defRe: /默认 \*?\*?(\d+) 分钟/ },
      { name: 'tools/README.md 的工具表那一行', body: (treadme.match(/^\|\s*`check-concurrency\.js`\s*\|.*$/m) || [''])[0] },
      { name: 'tools/README.md 的专节', body: tAt >= 0 && tNext > tAt ? treadme.slice(tAt, tNext) : '' },
      { name: 'HANDOVER.md 的起手工序', body: handStart, defRe: /≤ ?\*?\*?(\d+) 分钟/ }
    ];
    winPages.forEach(function (p) {
      if (!p.body) {
        bad.push(p.name + ' 取不到那一段 —— 那一页的窗口口径量不到，单独占一格（不许塌进"文档没提窗口所以没事"）');
        return;
      }
      if (p.body.indexOf('--window-min=<分>') < 0) {
        bad.push(p.name + ' 里没有 `--window-min=<分>` 这个口子名 —— 承诺被整段改写时扫描会静默变成 0 命中（§2 #21 同一族）');
      }
      if (!/只(能)?放宽/.test(p.body)) {
        bad.push(p.name + ' 没说窗口「只放宽不收窄」—— 收窄等于认领的人自己把门拆了，这一条不能只活在代码里');
      }
      var cm = p.body.match(/封顶 \*?\*?(\d+) 分钟/);
      if (!cm) {
        bad.push(p.name + ' 没写出放宽的封顶分钟数 —— 没有数就没有对账，读者只会以为能无限放宽');
      } else if (Number(cm[1]) !== capMin) {
        bad.push(p.name + ' 写「封顶 ' + cm[1] + ' 分钟」，而代码里 WINDOW_CAP_MS 是 ' + capMin +
          ' 分钟 —— 要改文档，不许改判据');
      }
      if (p.defRe) {
        var dm = p.body.match(p.defRe);
        if (!dm) {
          bad.push(p.name + ' 里找不到"默认窗口 N 分钟"那句 —— 措辞改写掉了，这一页就不再对任何人承诺默认窗口');
        } else if (Number(dm[1]) !== defMin) {
          bad.push(p.name + ' 写默认 ' + dm[1] + ' 分钟，而 DEFAULT_WINDOW_MS 是 ' + defMin + ' 分钟 —— 同上，改文档不改尺');
        }
      }
    });
  }

  // ---- h. 自认领那一出口要真接线，且「分 N 格」那个数在四页文档里与代码同源（批次 301 / 队列 #108）----
  //
  // 这一格治两种"改完等于没改"：
  //  ① `--mine=` 只在起手探针那一支 CLI 里读，另一支（`--done` 那一路）拿到 undefined ——
  //    selftest 问的是 `classify()`，天生量不到 CLI 接线（与 f 格同一族，那一格治的是窗口口子）。
  //  ② verdict 新增一型，代码改了而文档还写着旧的数。接手的人照那一页找"第六格"找不到，
  //    报出来的是一句听起来像"这型没实现"的话（批次 142 那一族：手抄的数没有尺对着）。
  var CN_NUM = { '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
  var verList = mod && Object.prototype.toString.call(mod.VERDICTS) === '[object Array]' ? mod.VERDICTS : null;
  if (!verList || !verList.length) {
    bad.push(SRC + ' 里没有 VERDICTS 那份名单 —— 文档里那句"分 N 格"没有基准可比，这一格单独红，不许读成"文档没问题"');
  } else {
    var hAgents = read('AGENTS.md');
    var hTreadme = read('tools/README.md');
    var hHand = read('HANDOVER.md');
    var hAgAt = mdHeadingAt(hAgents, '### 1.05');
    var hAgTo = mdHeadingAt(hAgents, '### 1.06');
    var hTAt = mdHeadingAt(hTreadme, '#### 起手先问两道');
    var hTNext = hTAt >= 0 ? hTreadme.indexOf('\n#### ', hTAt + 6) : -1;
    var hHandBody = (function () {
      if (!hHand) return '';
      var a = mdHeadingAt(hHand, HANDOVER_START_TITLE);
      if (a < 0) return '';
      var n = hHand.indexOf('\n### ', a + 1);
      return n > a ? hHand.slice(a, n) : hHand.slice(a);
    })();
    var hVerdictPages = [
      { name: 'AGENTS.md §1.05', body: hAgAt >= 0 && hAgTo > hAgAt ? hAgents.slice(hAgAt, hAgTo) : '', re: /判定分\*{1,2}([一二两三四五六七八九十\d]+)格/ },
      { name: 'tools/README.md 的工具表那一行', body: (hTreadme.match(/^\|\s*`check-concurrency\.js`\s*\|.*$/m) || [''])[0], re: /([一二两三四五六七八九十\d]+)种 verdict/ },
      { name: 'tools/README.md 的专节', body: hTAt >= 0 && hTNext > hTAt ? hTreadme.slice(hTAt, hTNext) : '', re: /用法与([一二两三四五六七八九十\d]+)格口径/ },
      { name: 'HANDOVER.md 的起手工序', body: hHandBody, re: /([一二两三四五六七八九十\d]+)种 `verdict`/ }
    ];
    hVerdictPages.forEach(function (p) {
      if (!p.body) {
        bad.push(p.name + ' 取不到那一段 —— 那一页的 verdict 口径量不到，单独占一格（不许塌进"文档没提就当一致"）');
        return;
      }
      var m = p.body.match(p.re);
      if (!m) {
        bad.push(p.name + ' 里找不到"N 格 / N 种 verdict"那句 —— 措辞被整段改写时扫描静默变成 0 命中，那是最坏的一种绿（§2 #21）');
      } else {
        var num = /^\d+$/.test(m[1]) ? Number(m[1]) : CN_NUM[m[1]];
        if (!num) {
          bad.push(p.name + ' 那句里的数量词「' + m[1] + '」读不出数 —— 不许猜，单独占一格');
        } else if (num !== verList.length) {
          bad.push(p.name + ' 写「' + m[1] + '」格，而 ' + SRC + ' 的 VERDICTS 有 ' + verList.length +
            ' 型（' + verList.join(' / ') + '）—— 要改文档，不许改判据');
        }
      }
      if (p.body.indexOf('--mine') < 0) {
        bad.push(p.name + ' 没提 `--mine=` 这个出口 —— 自认领那一手只活在代码里，下一轮照样每轮手工对账');
      }
      if (p.body.indexOf('self-claimed') < 0) {
        bad.push(p.name + ' 没写 `self-claimed` 那一型 —— 读者拿旧的名单去核判定，会把放行读成"闸坏了"');
      }
      if (p.body.indexOf('claimedAt=') < 0) {
        bad.push(p.name + ' 没提条子里那句 `claimedAt=` —— 认领时刻与"最后一次 touch"现在分开了，那一页还只教行首那枚，"先改台账、收尾才认领"这一族就照旧被读成别人在写');
      }
    });
    if (!srcTxt) {
      bad.push(SRC + ' 读不回源码 —— `--mine` 接线与用法头这一族量不到，单独红');
    } else {
      var mineHits = srcWiring.split("mine: argStr('mine', '')").length - 1;
      if (mineHits !== 2) {
        bad.push('`mine: argStr(...)` 在 ' + SRC + ' 里命中 ' + mineHits +
          ' 处，应为 2 处（起手探针 + `--done` 那一路各一发）—— 少接一支，同一条命令换个入口 `--mine=` 就是不生效，而 selftest 全绿');
      }
      var hHeaderEnd = srcTxt.indexOf('\n */');
      var hHeader = hHeaderEnd > 0 ? srcTxt.slice(0, hHeaderEnd) : '';
      if (!hHeader) {
        bad.push(SRC + ' 顶部的用法块取不到 —— 那一块是人手敲命令时唯一会读的东西，读不出不许当"写法没问题"');
      } else if (hHeader.indexOf('--mine=') < 0) {
        bad.push(SRC + ' 顶部的用法块里没写 `--mine=` —— 照着那一行敲命令的人不知道有这个出口，等于没有这个出口');
      }
      var claimAt = srcTxt.indexOf('if (stampSelf && !mc.missed.length)');
      if (claimAt < 0) {
        bad.push(SRC + ' 里找不到自认领那一判据（锚点 `if (stampSelf && !mc.missed.length)`）—— 出口被整句改写掉时这一格静默失守，不许读成"逻辑还在"');
      } else {
        var claimBody = srcTxt.slice(claimAt, claimAt + 900);
        if (claimBody.indexOf('mc.before.length') < 0 || claimBody.indexOf('mine-declared-preclaim') < 0) {
          bad.push('自认领那一判据丢了「哪几份早于认领」那一格 —— 早于认领现在不关出口，但必须点名到文件；不点名等于把别人正在改的那一份静默算进本轮');
        }
        if (claimBody.indexOf('REF_SRC_TXT[') < 0) {
          bad.push('自认领那句话没印「基准取哪一枚时刻」—— 判"晚于认领"要有出处（比的是行首那次 touch 还是条子里 `claimedAt=`），否则下一轮只能拿散文猜');
        }
      }
      // 新鲜度只许读盘上那次 touch：自报的 `claimedAt=` 一接管，条子就变成谁都能发的永久门卡。
      //
      // ⚠️ 拿 `match(/g\.stampState = [^\n]*/)` 的**第一发**当那一行是一把空守卫：真源里前面
      // 先有三处 `g.stampState = 'absent' / s.state / 'blank'`，第一发永远落在那一族字面量赋值上，
      // 于是把"按窗口算新鲜度"那一行改成读 `stampClaimMs` 也**一条都不红**（批次 306 反向验证撞出来的）。
      // 认那一行的维度是**它比的是窗口**，不是它长得像赋值。
      var stLines = srcTxt.match(/g\.stampState = [^\n]*/g) || [];
      var freshCands = stLines.filter(function (l) { return l.indexOf('windowMs') >= 0; });
      if (!freshCands.length) {
        bad.push(SRC + ' 里找不到"按窗口算新鲜度"那一行 `stampState` 赋值（全文 ' + stLines.length +
          ' 处赋值里没有一处比 `windowMs`）—— "自报值不许接管新鲜度"这一手量不到了，单独红');
      } else if (freshCands.length > 1) {
        bad.push(SRC + ' 有 ' + freshCands.length + ' 处按窗口算的 `stampState` 赋值 —— 尺只认一行的话另一行就是没人看的后门，先说清哪一行才算数');
      } else if (freshCands[0].indexOf('stampClaimMs') >= 0) {
        bad.push('stampState 那一行读的是自报的 `claimedAt=` —— 把认领时刻往前写就能让一条没人碰的旧条子永远读成新鲜，这一族的门卡不许这么发');
      }
    }
  }

  // ---- i. 条目归属那一维要真接线（批次 319 / 队列 #121）----
  //
  // 这一格治五族"改完等于没改"：
  //  ① `--task=` 只在 selftest 的内存读数里成立，CLI 没接 —— 现场起手照旧读不到归属，
  //    而整套对照全绿（selftest 问的是纯函数，天生量不到命令行接线，与 f / h 格同一族）。
  //  ② 有人把 `--task=` 也接进 `--done` 那一路 —— 那张条子的语义是「我要写」，交回只看条子。
  //    让板上的 owner 参与交回判定，等于给「替别人删条子」那一族多开一条把板读成许可的路。
  //  ③ 两维被压成一维（`blockedFiles` 那一枚丢了）—— 于是「文件可以动、这一枚别领」读成「停工」，
  //    而这是本队列立这一维唯一要买的东西。
  //  ④ state 名单加了一型而对照表没同步 —— 那一型坏了没人知道（与 b 格同一族）。
  //  ⑤ 锚点写在**全文**而不是写在**该在的那个函数**里 —— `applyTask(v, taskReadout({` 在 selftest
  //    的合成读数里也有一发（`grep -n` 数到 2 处）。拿全文 indexOf 当判据，把 probe() 里那一发删掉
  //    尺照样绿，正是要拦的那件"现场读不到"（§5「取证用的那个字符串不许同时是被比对的那个字符串」同族）。
  function iBody(name) {
    var a = srcTxt.indexOf('function ' + name + '(');
    if (a < 0) return null;
    var b = srcTxt.indexOf('\nfunction ', a);
    return b < 0 ? srcTxt.slice(a) : srcTxt.slice(a, b);
  }
  var iStates = mod && Object.prototype.toString.call(mod.TASK_STATES) === '[object Array]' ? mod.TASK_STATES : null;
  var iMissing = [];
  ['taskReadout', 'ownerCensus', 'applyTask', 'readBoard', 'TASK_STATES', 'TASK_RELEASED', 'BOARD'].forEach(function (k) {
    if (!mod || mod[k] === undefined) iMissing.push(k);
  });
  if (iMissing.length) {
    bad.push(SRC + ' 少了条目那一维的出口：' + iMissing.join(' / ') +
      ' —— 判定层不能被复用时，这一维只能靠散文核（与「没导出 classify」同一族）');
  }
  if (!iStates || !iStates.length) {
    bad.push(SRC + ' 读不回 TASK_STATES 那份名单 —— 文档里那句"state N 种"没有基准可比，单独红，不许读成"归属口径没问题"');
  }
  if (!srcTxt) {
    bad.push(SRC + ' 读不回源码 —— 条目归属那一维的接线量不到，单独红');
  } else {
    var taskHits = srcWiring.split("task: argStr('task', '')").length - 1;
    if (taskHits !== 1) {
      bad.push('`task: argStr(...)` 在 ' + SRC + ' 里命中 ' + taskHits + ' 处，应为 **1** 处 —— ' +
        '这一枚与 `--mine=` 不同，只许接在起手读取那一发；0 处则是 CLI 根本没接，selftest 全绿而现场读不到归属');
    }
    var doneAt = srcWiring.indexOf('hasFlag(\'done\')');
    var doneHits = srcWiring.split("hasFlag('done')").length - 1;
    var doneWin = '';
    if (doneAt >= 0) {
      // 取的是那一发 probe 的**实参对象**，不是"往后数若干字符"—— 定长窗会越过 `} else {`
      // 一直吃到起手那一支里的 `task:`，于是干净树上恒红（§5「取证窗要按节切，不按定长字符窗」同族）。
      var dpAt = srcWiring.indexOf('probe({', doneAt);
      var dpEnd = dpAt < 0 ? -1 : srcWiring.indexOf('});', dpAt);
      if (dpAt >= 0 && dpEnd > dpAt) doneWin = srcWiring.slice(dpAt, dpEnd);
    }
    if (doneHits !== 1 || doneAt < 0) {
      bad.push(SRC + ' 里 `hasFlag(\'done\')` 命中 ' + doneHits + ' 处（应为 1）—— 交回那一支读不出来，' +
        '「`--done` 不许板块上的 owner」这一格就没有证人，单独红，不许塌进通过');
    } else if (!doneWin) {
      bad.push(SRC + ' 的 `--done` 那一路读不出它传给 probe() 的实参 —— 同上，读不出单独占一格');
    } else if (doneWin.indexOf('task:') >= 0) {
      bad.push(SRC + ' 的 `--done` 那一路接了 `task:` —— 条子的语义是「我要写」，交回只看条子归谁；' +
        '让板上的 owner 参与交回判定，等于给「替别人删条子」那一族多开一条把板读成许可的路（AGENTS §1.05）');
    }
    var probeBody = iBody('probe');
    if (probeBody === null) {
      bad.push(SRC + ' 里找不到 `function probe(` —— 条目那一维接到哪儿了量不到，不许因"全文有锚点"就算通过');
    } else if (probeBody.indexOf('applyTask(v, taskReadout({') < 0) {
      bad.push('probe() 自己没把条目那一维并进总判定（probe 体内找不到 `applyTask(v, taskReadout({`）—— ' +
        '两维各说各话时，起手那句 exit 码永远只反映文件那一维');
    }
    // argv 那一发（队列 #201）：判据是**调用点普查**，不是「那枚字面量命中几处」。
    // 两种数法都会读成假话：字面量在形状判据与反面证人里本来就要各出现一次（数命中处数会把它们
    // 报成「手敲了第二份」），而 `gitJsonish` 还兼着发另一发 `git log -1`（数调用点时那一发是合法的）。
    // 所以只问一件事：凡是发 status 的调用点，必须消费那份常数；摘掉 quote-off 由形状那一维管。
    var argvNoDef = srcTxt.replace(/function gitJsonish\(/g, 'function ARGV_DEF(');
    var argvCalls = argvNoDef.match(/gitJsonish\(([^)]*)\)/g) || [];
    if (!argvCalls.length) {
      bad.push(SRC + ' 里一处 `gitJsonish(` 调用点都没有 —— 那一发 git status 没人发，读不出单独红（§2 #12）');
    }
    var argvConsuming = 0, argvStray = [];
    argvCalls.forEach(function (call) {
      var arg = call.slice('gitJsonish('.length, -1);
      if (arg === 'GIT_STATUS_ARGV') { argvConsuming++; return; }
      if (arg.indexOf("'status'") >= 0 || arg.indexOf("'--porcelain'") >= 0) argvStray.push(arg);
    });
    if (!argvConsuming) {
      bad.push(SRC + ' 没有一个调用点消费 GIT_STATUS_ARGV —— 常数写着却没人发它，等于又回到手敲那一版');
    }
    if (argvStray.length) {
      bad.push(SRC + ' 里有 ' + argvStray.length + ' 处手敲的 status argv（' + argvStray.join(' / ') + '）—— ' +
        '两处必然各自漂移，摘掉其中一处照样全绿');
    }
    if (!mod || mod.GIT_STATUS_ARGV === undefined) {
      bad.push(SRC + " 没导出 GIT_STATUS_ARGV —— 形状只能靠对照表里那句话自证，闸门问不到常数本体");
    } else if (typeof mod.argvShapeProblems !== 'function') {
      bad.push(SRC + " 没导出 argvShapeProblems —— 形状判据被抄第二份就是两处各自漂移（口径同『掩码只许有一份』）");
    } else {
      var shapeBad = mod.argvShapeProblems(mod.GIT_STATUS_ARGV);
      if (shapeBad.length) bad.push(SRC + " 那份常数的形状不对：" + shapeBad.join('；'));
      var witnessArgv = ['-c', 'core.quotePath=false', 'status', '--porcelain'];
      witnessArgv.splice(1, 1);
      if (!mod.argvShapeProblems(witnessArgv).length) {
        bad.push(SRC + " 的反面证人失效：摘掉 quote-off 的那一份没被判红 —— 这一维是永远绿的空尺（AGENTS §5）");
      }
    }
    var prBody2 = iBody('probe');
    if (prBody2 === null) {
      bad.push(SRC + " 里找不到 `function probe(` —— 调用点有没有消费那份常数量不到，单独红，不许因『全文有锚点』就算通过");
    } else if (prBody2.indexOf('gitJsonish(GIT_STATUS_ARGV)') < 0) {
      bad.push(SRC + " 的 probe() 里没有 `gitJsonish(GIT_STATUS_ARGV)` —— 常数写着却没人消费，等于又回到手敲那一版");
    }
    var apBody = iBody('applyTask');
    if (apBody === null) {
      bad.push(SRC + ' 里找不到合并函数 `function applyTask(` —— 两维不许压成一维，压了就没有证人');
    } else {
      if (apBody.indexOf('v.blockedFiles = !!v.blocked') < 0) {
        bad.push('applyTask 丢了「文件那一维单独留一格」—— 首句「可以动 / 本轮收窄」一旦跟着条目走，' +
          '「文件可以动，条目归别家」就退化成停工（§2 #12 同一族）');
      }
      if (apBody.indexOf('Math.max(v.exit, t.exit)') < 0) {
        bad.push('applyTask 没取更严那一头的出口码 —— 文件已被人占住(1) 时会因"问法坏了"降级成读不出(2)，那是一次把阻塞读成"只是看不清"');
      }
    }
    var repBody = iBody('reportLines');
    if (repBody === null) {
      bad.push(SRC + ' 里找不到 `function reportLines(` —— 起手打印那一面量不到，两维是否被压成一维无人知道');
    } else {
      if (repBody.indexOf('blockedFiles: typeof v.blockedFiles') < 0) {
        bad.push('reportLines 的 --json 那一行没交 `blockedFiles` —— 机器读的那一面只剩压完的总判定，两维在证据里就并成一根了');
      }
      if (repBody.indexOf('（文件可以动，条目归别家）') < 0 || repBody.indexOf('（文件可以动，条目归属读不出）') < 0) {
        bad.push('reportLines 里那句"文件可以动"的分格说法不见了 —— 归因通道一断，"换一条领"与"停工"就读成一个了' +
          '（AGENTS §5「让为什么没做变成读得回来的值」同族）');
      }
    }
    var iPrint = String(typeof out === 'string' ? out : '').match(/state\s+(\d+)\s+种/);
    if (!iPrint) {
      bad.push(SRC + ' --selftest 那句结论里没打印「state N 种」—— 条目那一维的覆盖格数没有出口，只在代码里数（§2 #21 那种最坏的绿）');
    } else if (iStates && Number(iPrint[1]) !== iStates.length) {
      bad.push(SRC + ' 打印 state ' + iPrint[1] + ' 种，而 TASK_STATES 有 ' + iStates.length +
        ' 型 —— 新加那一型没进对照表就是"那一型坏了没人知道"（与 b 格同一族）');
    }
  }
  var iTasks = [];
  if (mod && hVerdictPages && hVerdictPages.length) {
    hVerdictPages.forEach(function (p) {
      if (!p.body) return;
      if (p.body.indexOf('--task=') < 0) {
        bad.push(p.name + ' 没提 `--task=#NN` 这一问 —— 归属这一维只活在代码里，下一轮照旧靠散文猜谁领了哪条');
      } else {
        iTasks.push(p.name);
      }
    });
    if (!iTasks.length) {
      bad.push('四页登记里没有一处提到 `--task=` —— 一把只要求"每页都要有"的尺，在整页措辞被改写后静默变成 0 命中，那是最坏的一种绿（§2 #21 同一族）');
    }
  }

  // ---- j. 盘证与复跑那两维要真接线（批次 406 / 队列 #209）----
  //
  // 现场那一族的形状：同一发 `node tools/check-concurrency.js` 两分钟给出两种判定，而印出来的
  // 「条子距今 14 分钟」与按 OS 时钟独立算那枚 mtime（651 分钟）对不上 —— 因为**门从来没问过盘**：
  // 全文 `grep -n "STAMP" | grep statSync` 命中 0 发，腿 1 的新鲜度 100% 建立在手敲的文本上。
  // 这一格治四族"改完等于没改"：
  //  ① 对撞函数写了、probe() 却没去 stat 那枚文件 —— selftest 全在合成读数上跑，真盘那一条永远量不到（与 f / i 格同一族）。
  //  ② 函数在、判据没接到拦线上 —— 门照样按文本放行，盘证只活在 `--json` 的字段里给人看。
  //  ③ 符号写反（把"文本比盘新"当成保守方向）—— 现场那一族被读成 disk-newer，那一维永不响。
  //  ④ `--recheck` 只打印不复跑（或只 probe 一发再和自己对撞）—— 恒绿的自指，正是 §5 那句「判据自指 = 永远绿的空尺」。
  var jMissing = [];
  ['stampCorr', 'STAMP_CORRS', 'STAMP_CORR_TOL_MS', 'recheckShape', 'recheckCensus', 'RECHECK_KEYS', 'CORR_NOW'].forEach(function (k) {
    if (!mod || mod[k] === undefined) jMissing.push(k);
  });
  if (jMissing.length) {
    bad.push(SRC + ' 少了盘证／复跑那一头的出口：' + jMissing.join(' / ') +
      ' —— 判据不能被复用时，闸只能重抄一份口径，两处必然各自漂移（与「没导出 classify」同一族）');
  }
  var jCorrs = mod && Object.prototype.toString.call(mod.STAMP_CORRS) === '[object Array]' ? mod.STAMP_CORRS : null;
  if (!jCorrs || !jCorrs.length) {
    bad.push(SRC + ' 读不回 STAMP_CORRS 那份名单 —— 文档里那句「盘证 N 态」没有基准可比，单独红（§2 #12）');
  }
  var jProbe = typeof iBody === 'function' ? iBody('probe') : null;
  var jClassify = typeof iBody === 'function' ? iBody('classify') : null;
  if (jProbe === null || jClassify === null) {
    bad.push(SRC + ' 里找不到 `function probe(` / `function classify(` —— 盘证接到哪儿了量不到，不许因"全文有锚点"就算通过');
  } else {
    if (jProbe.indexOf('fs.statSync(STAMP)') < 0) {
      bad.push('probe() 没有 `fs.statSync(STAMP)` —— 现场那一族（文本 14 分／盘 651 分）就是这么藏住的：' +
        '对撞函数写得再全，盘上那枚独立读数没人取，腿 1 还是只认自己填的票');
    }
    if (jClassify.indexOf("stamp-uncorroborated") < 0) {
      bad.push('classify() 里没有 `stamp-uncorroborated` 那一格 —— 盘证读回来了却没接到拦线上，取证时只多一个字段、放行照旧');
    }
    if (jClassify.indexOf('stampSelf &&') < 0 || jClassify.indexOf("corr === 'text-newer'") < 0) {
      bad.push('classify() 那道闸没写明「归本会话 + 文本比盘新」两个条件 —— 无条件拦会把只读轮也锁死，不拦则现场那一族照旧过关');
    }
  }
  if (srcWiring.indexOf("hasFlag('recheck')") < 0 || srcWiring.indexOf('recheckCensus(recheckShape(v), recheckShape(v2))') < 0) {
    bad.push(SRC + ' 的 CLI 没有 `--recheck` 那发对账（开关或 recheckCensus(两发) 读不回）—— 复跑只是模块里的函数，命令行上没人执行得到');
  }
  if (mod && typeof mod.stampCorr === 'function' && typeof mod.classify === 'function') {
    var jNow = Number(mod.CORR_NOW) || Date.parse('2026-12-16T10:00:00Z');
    // 现场那一族原样重放：文本 14 分、盘 651 分 ⇒ 必须读成"没有盘证"，且**符号**要站在拦线这一侧
    var j现场 = mod.stampCorr({ stampState: 'fresh', stampAgeMs: 14 * 60000, stampMtimeMs: 651 * 60000 }, jNow);
    if (j现场 !== 'text-newer') {
      bad.push('现场那一族（文本距今 14 分／mtime 距今 651 分）被 stampCorr 读成 ' + JSON.stringify(j现场) +
        '，该是 text-newer —— 读成 disk-newer 就是把"造假"当成"保守方向"，那一维等于没立');
    }
    var j同刻 = mod.stampCorr({ stampState: 'fresh', stampAgeMs: 14 * 60000, stampMtimeMs: 14 * 60000 }, jNow);
    if (j同刻 !== 'agree') {
      bad.push('文本与 mtime 同刻却读成 ' + JSON.stringify(j同刻) + '（该是 agree）—— 恒拦的闸与没有闸一样害人（AGENTS §5 会误报的守卫）');
    }
    var jBlock = mod.classify({
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 14 * 60000,
      stampSession: 'me-j', selfSession: 'me-j', stampCorr: 'text-newer', dirty: [], freshCleanBuild: 0
    });
    if (jBlock.verdict !== 'writing' || jBlock.via !== 'stamp-uncorroborated' || !jBlock.blocked || jBlock.exit !== 1) {
      bad.push('本会话的新鲜条子没有盘证却被读成 verdict=' + jBlock.verdict + ' via=' + jBlock.via +
        ' exit=' + jBlock.exit + ' blocked=' + jBlock.blocked + ' —— 应当整体撤回放行（这一族的通行证是手敲的）');
    }
    var jPass = mod.classify({
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 14 * 60000,
      stampSession: 'me-j', selfSession: 'me-j', stampCorr: 'disk-newer', dirty: [], freshCleanBuild: 0
    });
    if (jPass.blocked) {
      bad.push('盘比文本新（保守方向）也被拦了（via=' + jPass.via + '）—— 新维度误伤：写完再碰一次条子就把自己锁死');
    }
    var jForeign = mod.classify({
      windowMs: 720000, stampState: 'fresh', stampAgeMs: 14 * 60000,
      stampSession: 'other-j', selfSession: 'me-j', stampCorr: 'text-newer', dirty: [], freshCleanBuild: 0
    });
    if (jForeign.via !== 'stamp-fresh') {
      bad.push('别家的新鲜条子被新维度抢了话（via=' + jForeign.via + '，该是 stamp-fresh）—— 两族各说各的，归因证据不能混');
    }
    if (typeof mod.recheckCensus === 'function' && typeof mod.recheckShape === 'function') {
      var jA = mod.recheckShape(mod.rcV ? mod.rcV({ stampCorr: 'agree' }) : { verdict: 'quiet', via: 'clean', exit: 0, raw: { windowMs: 720000, dirty: [], stampCorr: 'agree' } });
      var jB = mod.recheckShape({ verdict: 'writing', via: 'stamp-uncorroborated', exit: 1, raw: { windowMs: 720000, dirty: [], stampCorr: 'text-newer' } });
      var jSame = mod.recheckCensus(jA, jA);
      if (!jSame.same) bad.push('复跑对账把同一发读数和它自己判成漂移（' + jSame.drift.join(' / ') + '）—— 恒红的尺');
      var jOne = mod.recheckCensus(jA, null);
      if (jOne.same || jOne.exit !== (mod.EXIT ? mod.EXIT.unreadable : 2)) {
        bad.push('只跑到一发却被读成 same=' + jOne.same + ' / exit=' + jOne.exit +
          ' —— "没有第二次读数"必须单独占读不出那一格（2），不许塌进一致（§2 #12）');
      }
      var jDrift = mod.recheckCensus(jA, jB);
      if (jDrift.same || jDrift.exit !== (mod.EXIT ? mod.EXIT.blocked : 1)) {
        bad.push('两发给出不同判定却被读成 same=' + jDrift.same + ' / exit=' + jDrift.exit +
          ' —— 不可复跑的放行照样放行，正是 #209 要拦的那件事');
      } else if (!jDrift.drift.length || jDrift.drift.join(' / ').indexOf('判定') < 0) {
        bad.push('复跑漂移说不出**哪一格**变了（实际 ' + JSON.stringify(jDrift.drift.join(' / ')) + '）—— 只剩一句"不稳定"就没了取证');
      }
    }
    var jPrint = String(typeof out === 'string' ? out : '').match(/盘证\s+(\d+)\s+态/);
    if (!jPrint) {
      bad.push(SRC + ' --selftest 那句结论里没打印「盘证 N 态」—— 这一维的覆盖格数没有出口，只在代码里数（§2 #21 那种最坏的绿）');
    } else if (jCorrs && Number(jPrint[1]) !== jCorrs.length) {
      bad.push(SRC + ' 打印盘证 ' + jPrint[1] + ' 态，而 STAMP_CORRS 有 ' + jCorrs.length +
        ' 态 —— 新加那一态没进对照表就是"那一态坏了没人知道"（与 b 格同一族）');
    }
  }
  var jDocs = [];
  if (mod && hVerdictPages && hVerdictPages.length && jCorrs) {
    hVerdictPages.forEach(function (p) {
      if (!p.body) return;
      if (p.body.indexOf('--recheck') < 0) {
        bad.push(p.name + ' 没提 `--recheck` 这一问 —— 复跑对账只活在代码里，下一轮照旧拿一发不可复跑的读数开工');
      } else if (p.body.indexOf('盘证') < 0) {
        bad.push(p.name + ' 提了 `--recheck` 却没说「盘证」（文本 × mtime 对撞）—— 开关名与判据分开写，读者只会以为复跑是重试');
      } else {
        jDocs.push(p.name);
      }
    });
    if (!jDocs.length) {
      bad.push('四页登记里没有一处提到盘证／`--recheck` —— 一把只要求"每页都要有"的尺，在整页措辞被改写后静默变成 0 命中（§2 #21 同一族）');
    }
  }

  // ---- k. 起手第三腿（批次 470 / 队列 #281）：那一腿得真接在进程出口上 ----
  //
  // 为什么这一维要由**外部**问，而不是只靠工具自己那张对照表：判据写在同一个文件里就得躲自己的字
  // （selftest 里那句 needle 必须运行时拼，否则它搜到的是判据自己那一行），而本项与真源是两份文件，
  // 拿字面量问一句"起手真的默认会去读远端吗"不需要任何拼装 —— 同一族口径（f／i／j 格都是这么立的）。
  var kStates = mod && Object.prototype.toString.call(mod.REMOTE_STATES) === '[object Array]' ? mod.REMOTE_STATES : null;
  if (!kStates || !kStates.length) {
    bad.push(SRC + ' 读不回 REMOTE_STATES 那份名单 —— 文档里那句「远端 N 态」没有基准可比，单独红（§2 #12）');
  } else {
    var kDup = kStates.filter(function (s, i) { return kStates.indexOf(s) !== i; });
    if (kDup.length) {
      bad.push('REMOTE_STATES 里有重名：' + kDup.join(' / ') + ' —— 普查按名字配对，重名那一态永远有人替它过（与 b 格同一族）');
    }
    var kPrint = String(typeof out === 'string' ? out : '').match(/远端\s+(\d+)\s+态/);
    if (!kPrint) {
      bad.push(SRC + ' --selftest 那句结论里没打印「远端 N 态」—— 这一维的覆盖态数没有出口，只在代码里数（§2 #21 那种最坏的绿）');
    } else if (Number(kPrint[1]) !== kStates.length) {
      bad.push(SRC + ' 打印远端 ' + kPrint[1] + ' 态，而 REMOTE_STATES 有 ' + kStates.length +
        ' 态（' + kStates.join(' / ') + '）—— 新加那一态没进对照表就是"那一态坏了没人知道"');
    }
    var kFix = mod.REMOTE_FIXTURES;
    if (!kFix) {
      bad.push(SRC + ' 读不回 REMOTE_FIXTURES —— 那几态的"永不拦线"到底有没有夹具，量不到（不许因名单在就当作有证人）');
    } else {
      var kNoFix = kStates.filter(function (s) { return !kFix[s]; });
      if (kNoFix.length) bad.push('名单上这几态没有合成夹具：' + kNoFix.join(' / ') + ' —— 它们只在通网的机器上出现过，离线轮一格都证不了');
    }
    // 复跑对账里掺进第三腿＝把"只打印"偷偷接成"拦线"：网络抖一发，一次放行就被对账成漂移（exit 1）。
    var rkBlob = (mod.RECHECK_KEYS || []).map(function (r) { return String(r[0]) + '=' + String(r[1]); }).join(' | ');
    if (/remote/i.test(rkBlob) || /facade/i.test(rkBlob)) {
      bad.push(SRC + ' 的复跑对账字段表里掺进了第三腿（' + rkBlob.slice(0, 80) + '）—— 只打印那一维一旦进对账就跟着改出口码');
    }
    // 真跑 CLI 那一发（`--no-remote` 全程不碰网）：证明第三腿接在**进程**上，不是模块里两个没人执行的函数。
    var kr = spawnSync(process.execPath, [path.join(__dirname, path.basename(SRC)), '--json', '--no-remote'],
      { encoding: 'utf8', timeout: 30000 });
    var kj = null;
    try {
      // 那一发交回的是**一整段** json（`reportLines` 的 json 分支带缩进，打印出来天然多行），
      // 所以整段 parse：多印一行别的字就 parse 不回来，正是这一问要的形状。
      kj = JSON.parse(String(kr.stdout || '').trim());
    } catch (e) {
      kj = null;
    }
    if (kr.error || !kj) {
      bad.push(SRC + ' --json --no-remote 那一发跑不成，或 stdout 不是一整段能 parse 的 json（退出码 ' + kr.status + '）—— 第三腿的出口形状量不到');
    } else if (!kj.remote || !kj.remote.state) {
      bad.push('--json 里读不出 `remote` 那一块 —— CLI 起手那一发根本没把第三腿接上打印（函数写完挂在模块里不算接）');
    } else if (kj.remote.state !== 'skipped') {
      bad.push('带 `--no-remote` 却报 ' + kj.remote.state + '（要 skipped）—— "这一发没问"与"问了且一样"混成一格，正是 #281 要挡的那句话');
    } else if (kj.remote.gates !== false || kj.remote.exit !== 0) {
      bad.push('skipped 那一格自己就想拦线（gates=' + kj.remote.gates + ' exit=' + kj.remote.exit + '）—— 这一腿的承诺是只打印');
    } else if ([0, 1, 2].indexOf(kj.exit) === -1 || !kj.verdict) {
      bad.push('第三腿在场时把起手那两样改坏了：verdict=' + JSON.stringify(kj.verdict) + ' exit=' + kj.exit +
        ' —— 少问一次远端不许动判定层的形状');
    }
    // **同一份 json 的第二问**（批次 495 / 队列 #306）：门面对账得接在**进程**出口上，不是模块里没人执行的函数。
    // 单独一个 if，⛔ 塞进上面那条 else 链 —— 混链时"门面那块没了"会把"起手形状被改坏"那一问一起挡掉（两问压成一格）。
    if (kj) {
      if (!kj.facade || !kj.facade.state) {
        bad.push('--json 里读不出 `facade` 那一块 —— 门面对账写在模块里却没接到 `--no-remote` 那一途的出口（函数挂在那儿不算接）');
      } else if (kj.facade.state !== 'skipped') {
        bad.push('带 `--no-remote` 时门面那一格报 ' + kj.facade.state + '（要 skipped）—— "没问"被实现成"比过了"，这一维就再也说不出自己没跑');
      } else if (kj.facade.gates !== false || kj.facade.exit !== 0) {
        bad.push('门面对账自己就想拦线（gates=' + kj.facade.gates + ' exit=' + kj.facade.exit + '）—— 第三腿第二问与第三腿同规：只打印');
      } else if (kj.facade.source !== 'live-remote') {
        bad.push('门面那一块的 source 不是 live-remote（实读 ' + JSON.stringify(kj.facade.source) + '）—— 句子说的是线上那一枚，读数却来自别处，两账就会分家');
      }
    }
    // 默认得是**开**的：写成默认关，起手那一发谁都不问远端，这一枚等于没立（字面量从外部问，无需拼装）。
    var kSrc = exists(SRC) ? read(SRC) : '';
    if (!kSrc) {
      bad.push('读不回 ' + SRC + ' 的源码 —— 第三腿"默认开"那一问没有可比的东西，单独占一格');
    } else if (kSrc.indexOf("remote: !hasFlag('no-remote')") < 0) {
      bad.push(SRC + ' 的 CLI 起手那一发不再默认读远端（读不到那句默认开）—— ' +
        '改成默认关，#281 那条"每轮起手现读远端头"就回到没人盯的状态，而尺照样绿');
    }
    // 三页登记同源。⚠️ AGENTS.md **不在名单里**：§0 给那份文件定了 12000 字硬上限（现读 `node tools/check-agents-bloat.js`
    //    末行的「余」），本批次量回余 15 —— 塞不进一句带出口的登记；这一腿既不拦线也不改起手判据，
    //    所以把它登记在工具表行／专节／HANDOVER 三页，并在这里写明排除理由，而不是偷偷少扫一页。
    var kPages = (hVerdictPages || []).slice(1);
    var kReg = [];
    if (!kPages.length) {
      bad.push('三页登记的名单取不到（那份页表为空）—— 第三腿有没有写在人看得见的页上，量不到');
    }
    kPages.forEach(function (p) {
      if (!p.body) {
        bad.push(p.name + ' 取不到那一段 —— 第三腿在那一页登记了没有，量不到，不许塌进"文档没提就当一致"');
        return;
      }
      var kDocM = p.body.match(/远端\s*([一二两三四五六七八九十\d]+)\s*态/);
      if (p.body.indexOf('--no-remote') < 0) {
        bad.push(p.name + ' 没提 `--no-remote` 这一问 —— 出口只活在代码里，下一轮没人知道有这条退路（同 j 格那句盘证）');
      } else if (p.body.indexOf('第三腿') < 0 || p.body.indexOf('远端') < 0) {
        bad.push(p.name + ' 写了 `--no-remote` 却没说这一腿读的是**远端**、是起手那发的**第三腿** —— 开关名与判据分开写，读者只会以为它关的是日志');
      } else if (!kDocM) {
        bad.push(p.name + ' 那句里找不到「远端 N 态」这个数量词 —— 只写态名不写数，加一态时这一页不会自己变红（批次 142 那一族）');
      } else {
        var kDocN = /^\d+$/.test(kDocM[1]) ? Number(kDocM[1]) : CN_NUM[kDocM[1]];
        if (!kDocN) {
          bad.push(p.name + ' 那句里的数量词「' + kDocM[1] + '」读不出数 —— 不许猜，单独占一格');
        } else if (kDocN !== kStates.length) {
          bad.push(p.name + ' 写「远端 ' + kDocM[1] + ' 态」，而 REMOTE_STATES 有 ' + kStates.length +
            ' 态（' + kStates.join(' / ') + '）—— 要改文档，不许改判据');
        } else {
          kReg.push(p.name);
        }
      }
    });
    if (kPages.length && !kReg.length) {
      bad.push('三页登记里没有一处把第三腿讲全（`--no-remote` + 第三腿 + 「远端 N 态」那句数量词）—— 一把只要求"每页都要有"的尺，在整页措辞被改写后静默变成 0 命中（§2 #21 同一族）');
    }
  }

  // ---- kF. 第三腿的第二问：门面对账（批次 495 / 队列 #306）----
  //      与 k 格同一族理由：这一维的判据也住在真源文件里，自测那一格得躲自己的字面量；本项从**外部**问四件事——
  //      名单闭合、有没有夹具、"哪些态交回隔壁那把尺"是派生的还是手抄的、结论里有没有打印态数。
  //      ⛔ 本项去碰网：离线可得是这一族的前提（板上那句 ⛔「让工程自检默认走网络」）。
  var kFStates = mod && Object.prototype.toString.call(mod.FACADE_STATES) === '[object Array]' ? mod.FACADE_STATES : null;
  if (!kFStates || !kFStates.length) {
    bad.push(SRC + ' 读不回 FACADE_STATES 那份名单 —— 文档里那句「门面 N 态」没有基准可比，单独红（§2 #12）');
  } else {
    var kFDup = kFStates.filter(function (s, i) { return kFStates.indexOf(s) !== i; });
    if (kFDup.length) bad.push('FACADE_STATES 里有重名：' + kFDup.join(' / ') + ' —— 普查按名字配对，重名那一态永远有人替它过');
    var kFFix = mod.FACADE_FIXTURES;
    if (!kFFix) {
      bad.push(SRC + ' 读不回 FACADE_FIXTURES —— 「门面落后线上」那几态有没有离线证人，量不到（不许因名单在就当作有夹具）');
    } else {
      var kFNoFix = kFStates.filter(function (s) { return !kFFix[s]; });
      if (kFNoFix.length) bad.push('FACADE_STATES 里这几态没有合成夹具：' + kFNoFix.join(' / ') + ' —— 它们只在通网的机器上出现过，离线轮一格都证不了');
      var kFWild = Object.keys(kFFix).filter(function (k) { return kFStates.indexOf(k) === -1; });
      if (kFWild.length) bad.push('FACADE_FIXTURES 里有名单外的态：' + kFWild.join(' / ') + ' —— 名单与夹具必须一起改，少一边就是假绿');
    }
    // 「哪些态交回那把尺」必须是**减法派生**的那一枚：手抄第二份名单时，加一态而忘了它该交回判定，上面几问全绿。
    var kFLocal = mod.FACADE_LOCAL_STATES;
    if (!Array.prototype.slice.call(kFLocal || []).length) {
      bad.push(SRC + ' 读不回 FACADE_LOCAL_STATES —— 本件自写的三格与交回那把尺的五格没有分界，抄第二本句子这件事量不到（§2 #18）');
    } else {
      var kFLeak = kFLocal.filter(function (s) { return kFStates.indexOf(s) === -1; });
      if (kFLeak.length) bad.push('FACADE_LOCAL_STATES 里有名单外的态：' + kFLeak.join(' / ') + ' —— 那份减法表自己先分家了');
      var kFOwned = kFStates.filter(function (s) { return kFLocal.indexOf(s) === -1; });
      if (kFOwned.length !== kFStates.length - kFLocal.length) {
        bad.push('减法两边不平：名单 ' + kFStates.length + ' 枚、自写 ' + kFLocal.length + ' 枚、交回判定 ' +
          kFOwned.length + ' 枚 —— 有一枚同时属于两边或谁都不属于');
      }
      var kFRuler = exists('tools/audit-facade-ref.js');
      if (!kFRuler) {
        bad.push('盘上读不回 tools/audit-facade-ref.js —— 门面对账说"判定交回那把尺"，可那把尺不在（这一维现在没有真源）');
      } else if (typeof mod.facadeVerdict !== 'function') {
        bad.push(SRC + ' 不再导出 facadeVerdict —— 判定层与读盘层分家这件事从外部就量不到了（与 remoteVerdict 同规）');
      }
    }
    var kFPrint = String(typeof out === 'string' ? out : '').match(/门面\s+(\d+)\s+态/);
    if (!kFPrint) {
      bad.push(SRC + ' --selftest 那句结论里没打印「门面 N 态」—— 这一维的覆盖态数没有出口，只在代码里数（§2 #21 那种最坏的绿）');
    } else if (Number(kFPrint[1]) !== kFStates.length) {
      bad.push(SRC + ' 打印门面 ' + kFPrint[1] + ' 态，而 FACADE_STATES 有 ' + kFStates.length + ' 态（' +
        kFStates.join(' / ') + '）—— 新加那一态没进对照表就是"那一态坏了没人知道"');
    }
    // 三页登记（与第三腿同一份名单，⛔ AGENTS.md）：那句数量词必须与名单同源，且得有一页写明"⛔ 自动 fetch"。
    var kFReg = 0;
    (hVerdictPages || []).slice(1).forEach(function (p) {
      if (!p.body) {
        bad.push(p.name + ' 取不到那一段 —— 门面对账在那一页登记了没有，量不到，不许塌进"文档没提就当一致"');
        return;
      }
      var kFM = p.body.match(/门面\s*([一二两三四五六七八九十\d]+)\s*态/);
      if (p.body.indexOf('门面对账') < 0) {
        bad.push(p.name + ' 没提「门面对账」这一问 —— 起手多印的那一行只活在代码里，下一轮读日志的人不知道它是哪一维');
      } else if (!kFM) {
        bad.push(p.name + ' 那句里找不到「门面 N 态」这个数量词 —— 只写态名不写数，加一态时这一页不会自己变红（批次 142 那一族）');
      } else {
        var kFN = /^\d+$/.test(kFM[1]) ? Number(kFM[1]) : CN_NUM[kFM[1]];
        if (!kFN) bad.push(p.name + ' 那句里的数量词「' + kFM[1] + '」读不出数 —— 不许猜，单独占一格');
        else if (kFN !== kFStates.length) {
          bad.push(p.name + ' 写「门面 ' + kFM[1] + ' 态」，而 FACADE_STATES 有 ' + kFStates.length +
            ' 态（' + kFStates.join(' / ') + '）—— 要改文档，不许改判据');
        } else kFReg++;
      }
    });
    if (!kFReg) {
      bad.push('三页登记里没有一处把门面对账讲全（`门面对账` + 「门面 N 态」那句数量词）—— 只要求"每页都要有"的尺，在整页措辞被改写后静默变成 0 命中（§2 #21 同一族）');
    }
    var kFBound = (hVerdictPages || []).slice(1).some(function (p) {
      return p.body && (p.body.indexOf('⛔ 自动 fetch') >= 0 || p.body.indexOf('不许自动 fetch') >= 0 || p.body.indexOf('永不改判定') >= 0);
    });
    if (!kFBound) {
      bad.push('三页里没有一处写下"这一维⛔ 自动 fetch／永不改判定"那条边界 —— 边界只活在代码注释里，下一轮就有人把它接成拦线那一格');
    }
  }

  if (bad.length) {
    fail('起手闸门还是只问那一张条子（这族 bug 的表现是"窗口明明被人占着却判安静，一次 concat 把别人的半成品烘进构建产物"）：\n      ' +
      bad.join('\n      '));
    return;
  }
  pass('起手先问两道（腿 1 自报条 + 腿 2 盘上 mtime∧脏 同时成立）：' + SRC + ' 对照表 ' +
    ((mod && mod.CELLS) || []).length + ' 格逐格全对、' + (verList ? verList.length : 0) + ' 种 verdict（含 mode=read 的 other-reading 与自己这一轮的 self-claimed）与出口码 0/1/2 分家都有格守着；' +
    '读不出那一格真算阻塞（classify 合成读数实跑）；AGENTS §1.0、HANDOVER 起手工序、' +
    'tools/README 表行与专节四处登记齐、npm 两条入口同真源；' +
    '`--window=<秒>` / `--window-min=<分>` 与条子里那句 `window=<分>` 已接进 probe()（两处 CLI 各一发），' +
    '默认与封顶分钟数在 AGENTS §1.05 / 表行 / 专节 / HANDOVER 四处与代码同源，' +
    '`--mine=` 两处 CLI 各接一发且四页那句"N 格"与 VERDICTS 同源，' +
    '`--task=#NN` 只接起手那一发且条目归属那一维（state 名单 ' + ((iStates && iStates.length) || 0) +
    ' 型 / blockedFiles 单独一格）四页都教了；' +
    '那一发 git status 的 argv 收成**冻住的一份常数**、由 probe() 消费（门自己 kind:argv 那一格 + 本项问形状、反面证人与调用点普查）' +
    '；起手第三腿（远端那一发）默认开、' + (kStates ? kStates.length : 0) +
    ' 态各占一格且**只打印不拦线**（本项真跑 `--json --no-remote` 问出口形状，三页登记与名单同源）' +
    '；第三腿的第二问（门面对账）复用同一发回包、' + (kFStates ? kFStates.length : 0) +
    ' 态各占一格，交回那把尺的句子由减法派生、本项同一份 json 问出口形状（⛔ 本项碰网，⛔ 自动 fetch）');
}

// ---------------------------------------------------------------------------
// 第 39 项 —— 白天／黑夜 × 四季那套主题变量，底色与文字色必须**成对**且**算得清**（会话任务 #191）
//
//   这一族红了的表现不在测试里，在人眼里：`popup/pet.css` 舞台那五条底色以前只有白天那一版，
//   而暗色档把 `--fg` 翻成近白 —— 真实 Edge 里逐格量到「🩺」道具 **1.05**、六枚舞台键 **2.84**
//   （合格线 4.5），弹窗本体却全绿。**语法正常、集成与真实浏览器全绿**，一条测试都不会红。
//   判据与量法留下的那几格盲区（`:hover` 量不到 / 渐变只取一色标 / 兄弟层刷底 /
//   `--bg-image` 要 has-bg / 聊天面板在新 profile 里量不到）
//   写在 `docs/theme-191-dark-audit.md`（**跟踪内** —— `notes/` 在 .gitignore 里，
//   台账放那儿等于给下一台机器留一条恒红的尺），强调色一族故意不核对（一枚色相兼字色与按钮底，
//   两个方向互相冲突，要动先得由用户裁"拆不拆成两枚"）。
// ---------------------------------------------------------------------------
function checkDarkThemePairing() {
  var bad = [];
  var SRC = 'tools/audit-dark-theme.js';
  var PIN_FLOOR = 12;     // 实测 12 格，**钉到实跑**：删格要响，加格不回来钉也要响（口径同第 38 项 a 格）
  var CELL_IDS = ['sky-twin', 'ramp-pair', 'ramp-contrast', 'sky-contrast', 'token-bare', 'token-fallback', 'unreadable'];
  var mod = null;

  // ---- a. 真源在不在、逐格对照真跑、打印的两数与代码里的表对上 ----
  if (!exists(SRC)) {
    bad.push('主题对账的真源不存在：' + SRC + ' —— 读不出当失败，不许当通过');
  } else {
    var r = spawnSync(process.execPath, [path.join(__dirname, path.basename(SRC)), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    var out = String(r.stdout || '') + String(r.stderr || '');
    var m = out.match(/自检：(\d+)\s*\/\s*(\d+)\s*格通过/);
    if (r.error) {
      bad.push(SRC + ' 的逐格对照没跑成：' + String(r.error.code || r.error) + ' —— 读不出当失败，不许当通过');
    } else if (r.status !== 0 || !m) {
      bad.push(SRC + ' --selftest 退出码 ' + r.status + '，或那句「自检：N / M 格通过」根本没打印（末行=' +
        JSON.stringify(out.trim().split(/\r?\n/).pop()) + '）');
    } else if (Number(m[1]) !== Number(m[2])) {
      bad.push(SRC + ' 自己报了 ' + m[1] + ' / ' + m[2] + ' 两数不等却退出 0 —— 有格没过还被当成通过');
    } else if (Number(m[2]) > PIN_FLOOR) {
      bad.push(SRC + ' 的对照' + '的地板比实跑松了 ' + (Number(m[2]) - PIN_FLOOR) + ' 格（下限 ' + PIN_FLOOR + '，实跑 ' + m[2] +
        '）—— 工具加了格子没人回来钉地板，那几格余量就是「删掉的那格不会自己喊」的藏身处（批次 458 把第 34 项那一族的「钉到实跑」推广到外工具 selftest，口径同 5389／5923）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    } else if (Number(m[2]) < PIN_FLOOR) {
      bad.push(SRC + ' 的对照格数从下限 ' + PIN_FLOOR + ' 掉到 ' + m[2] +
        ' —— 被删掉的那一格不会自己喊，"摘错靶照样全绿"那一族就是这样静默没的');
    }
    try {
      mod = require(path.join(ROOT, SRC));
    } catch (e) {
      mod = null;
      bad.push('require 不回 ' + SRC + '（' + String(e.message || e).slice(0, 80) + '）—— 判定层不能被人复用，这一项只能看它自己那张表');
    }
  }

  // ---- b. 那张表要与 evaluate() 真跑出来的格子**双向**相等（新增一格忘了进表 = 那一格没人对账） ----
  var live = null;
  if (mod) {
    if (typeof mod.evaluate !== 'function' || !Array.isArray(mod.CELLS) || !mod.CELLS.length) {
      bad.push(SRC + ' 没同时导出 evaluate 与那张 CELLS 表 —— 表与实际走的分支之间的差不会自己喊（AGENTS §2 #18）');
    } else {
      var idsOfTable = mod.CELLS.map(function (c) { return c.id; });
      if (idsOfTable.slice().sort().join(',') !== CELL_IDS.slice().sort().join(',')) {
        bad.push(SRC + ' 的 CELLS 与本项点名的七格不是一回事：表里 ' + idsOfTable.join(',') +
          '，本项要求 ' + CELL_IDS.join(',') + ' —— 加一格要同时改两处，否则那格没人守着');
      }
      try {
        live = mod.evaluate(read('popup/popup.html'), read('popup/pet.css'), mod.runtimeTokens());
      } catch (e) {
        live = null;
        bad.push('在进程内跑不回主题对账（' + String(e.message || e).slice(0, 90) + '）—— 读不出当失败');
      }
      if (live) {
        var idsOfLive = live.cells.map(function (c) { return c.id; });
        if (idsOfLive.join(',') !== idsOfTable.join(',')) {
          bad.push(SRC + ' 表里写 ' + idsOfTable.length + ' 格，evaluate() 真跑出 ' + idsOfLive.length +
            ' 格（实际=' + idsOfLive.join(',') + '）—— 自报的表与实际走的不是一回事');
        }
        // 每一格都要**真的走到并给出读数**：空 info 等于那一格什么都没判
        live.cells.forEach(function (c) {
          if (!c.info || String(c.info).trim() === '') {
            bad.push('格子 ' + c.id + ' 没交取证读数 —— 空断言与没有断言等价');
          }
        });
      }
    }
  }

  // ---- c. 真核对：红了要逐格点名，不许只说"没过" ----
  if (live) {
    var reds = live.cells.filter(function (c) { return !c.ok; });
    if (reds.length) {
      bad.push('白天／黑夜 × 四季对账未通过（' + reds.length + ' 格）：\n      ' +
        reds.map(function (c) { return '[' + c.id + '] ' + c.name + ' —— ' + c.info; }).join('\n      ') +
        '\n      这一族红了就是"黑夜里有人看不清字"；台账与量法见 docs/theme-191-dark-audit.md');
    }
  }

  // ---- d. 盲区不许被读成"已经测干净"：台账文件要在**跟踪内**，且要点名那几格 ----
  var NOTES = 'docs/theme-191-dark-audit.md';
  // git 答不出时单独占一格（红），不许塌进"没被忽略"：口径同 AGENTS §1.05 的 unreadable 与 §2 #12
  function ignoredState(file) {
    var g = spawnSync('git', ['check-ignore', '-q', file], { cwd: ROOT, encoding: 'utf8', timeout: 15000 });
    if (g.error || g.status === null) return 'unreadable';
    if (g.status === 0) return 'ignored';
    if (g.status === 1) return 'tracked-ok';
    return 'unreadable';
  }
  var noteState = exists(NOTES) ? ignoredState(NOTES) : 'missing';
  if (noteState === 'missing') {
    bad.push('现场读数台账 ' + NOTES + ' 不在 —— 量回来的数只活在一次会话里，下一轮会重问一遍或干脆猜');
  } else if (noteState === 'ignored') {
    bad.push(NOTES + ' 落在 gitignore 区里 —— 闸门的台账必须**进仓库**，否则下一台机器 clone 出来这条恒红，' +
      '而红的是"台账不在"这种与主题毫无关系的句子（`notes/` 就是那一族：它专门装真实课程号，不许当台账家）');
  } else if (noteState === 'unreadable') {
    bad.push('问不出 ' + NOTES + ' 有没有被 .gitignore 挡掉（git 答不出）—— 读不出不许当成"没被忽略"');
  } else {
    var note = read(NOTES);
    ['hover', '渐变', 'has-bg', '读不出'].forEach(function (k) {
      if (note.indexOf(k) < 0) {
        bad.push(NOTES + ' 里没有「' + k + '」那一格 —— 盲区不写下来就会被读成"全测过了"');
      }
    });
    if (note.indexOf('1.05') < 0 || note.indexOf('2.84') < 0) {
      bad.push(NOTES + ' 里找不到修复前那两个现场读数（1.05 / 2.84）—— 没有原始读数，"修好了"这句话没有对照');
    }
  }

  // ---- e. npm 入口两条指向真源（手工入口与闸不许读的是两件事） ----
  var pkg;
  try {
    pkg = JSON.parse(read('package.json'));
  } catch (e) {
    pkg = null;
    bad.push('package.json 读不成 JSON（' + String(e.message || e).slice(0, 60) + '）—— 读不出当失败');
  }
  if (pkg && pkg.scripts) {
    var want = { 'theme': 'node ' + SRC, 'theme:selftest': 'node ' + SRC + ' --selftest' };
    Object.keys(want).forEach(function (k) {
      if (!pkg.scripts[k]) {
        bad.push('package.json 的 scripts 里没有 `' + k + '` —— 下一轮想手工复量只能猜命令');
      } else if (pkg.scripts[k].indexOf(SRC) < 0) {
        bad.push('npm 入口 `' + k + '` 不指向 ' + SRC + '（实读 ' + pkg.scripts[k] + '）');
      } else if (k === 'theme:selftest' && pkg.scripts[k].indexOf('--selftest') < 0) {
        bad.push('npm 入口 `theme:selftest` 没带 --selftest —— 手工入口与闸读的是两件事，那张表坏了没人知道');
      }
    });
  }

  // ---- f. tools/README.md 表行 + 专节分开承重（K11 同一族：文件名在别处出现过不算登记） ----
  var treadme = read('tools/README.md');
  if (!new RegExp('^\\|\\s*`audit-dark-theme\\.js`\\s*\\|', 'm').test(treadme)) {
    bad.push('tools/README.md 那张工具表里没有 `audit-dark-theme.js` 那一行（行首竖线 + 反引号名字）');
  }
  if (treadme.indexOf('真源 `tools/audit-dark-theme.js`') === -1) {
    bad.push('tools/README.md 的专节没把真源点名叫到 tools/audit-dark-theme.js —— 只在表里出现过不算登记');
  }

  if (bad.length) {
    fail('白天／黑夜 × 四季主题对账不成套（这族 bug 的表现是"夜里近白字压在浅天光上，只有用户看得见"）：\n      ' +
      bad.join('\n      '));
    return;
  }
  var pairs = live.detail.rampRows.concat(live.detail.skyRows);
  var minRatio = Math.min.apply(null, pairs.map(function (x) { return x.ratio; }));
  pass('白天／黑夜 × 四季底色成对（' + SRC + ' 对照表 ' + mod.CELLS.length +
    ' 格逐格全对、' + PIN_FLOOR + ' 刀注入各红各的）：舞台底色 5×2 齐、中性五枚 token 两档不照抄、' +
    pairs.length + ' 对「文字 × 实际落底」逐对 ≥ 4.5（最低 ' + minRatio + '，其中舞台 ' +
    live.detail.skyRows.length + ' 对）；引用普查 ' + live.detail.refs +
    ' 枚全有出处；台账与 npm 两条入口、tools/README 表行与专节登记齐');
}

// ---------------------------------------------------------------------------
// 第 40 项 —— 递归走查的「scratch 目录排除」只许有一份真源（队列 #65）
//
// .qoder/worktrees 里躺着两枚旧 worktree 的整仓副本（各 17/21 MB，HEAD 都是
// exp 的祖先、零独有提交）。四把递归走查尺原先只手抄 .workbuddy 不排 .qoder，
// 等于每次自检都对着旧构建副本重复跑死代码 / 乱码 / script 引用扫描
// （实测 190 份被扫 JS 里 126 份是副本；真红也会指到 .qoder 里的旧文件上）。
// 这一格钉三件事：共享清单只此一份且含 .qoder、走查名单不许再手抄、
// .gitignore 把 .qoder/ 排掉。阴性对照：只拿 .workbuddy 当「路径」用的文件
// （check-concurrency / field-browser / browser-e2e / integration-test）不许进候选。
// ---------------------------------------------------------------------------
function checkScratchDirHygiene() {
  var bad = [];
  var SRC = 'tools/scratch-dirs.js';
  var REQUIRED = ['node_modules', '.git', 'dist', '.debug-profile', '.workbuddy', '.qoder'];

  // ---- a. 真源在、六枚必需条目逐个在列、--selftest 真跑全绿 ----
  var listLen = 0;
  if (!exists(SRC)) {
    bad.push('共享清单的真源不存在：' + SRC + ' —— 读不出当失败，不许当通过');
  } else {
    var mod = null;
    try { mod = require('./scratch-dirs.js'); } catch (e) { mod = null; }
    if (!mod || !mod.SCRATCH_DIRS) {
      bad.push(SRC + ' 没交出 SCRATCH_DIRS —— 真源读不出当失败');
    } else {
      listLen = mod.SCRATCH_DIRS.length;
      REQUIRED.forEach(function (d) {
        if (mod.SCRATCH_DIRS.indexOf(d) === -1) bad.push('共享清单缺必需条目：' + d);
      });
    }
    var r = spawnSync(process.execPath, [path.join(__dirname, 'scratch-dirs.js'), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    if (r.status !== 0) {
      bad.push('scratch-dirs 自检没跑绿（exit=' + r.status + '）：' +
        String(r.stdout || r.stderr || '').slice(0, 200));
    }
  }

  // ---- b. 走查名单不许手抄：tools/ 里除真源外，任何「.workbuddy 与 node_modules
  //        同现（±300 字符窗）」的手抄排除名单都是违例 —— 数一下，必须是 0 ----
  var violations = [];
  var workbuddyPathUsers = [];
  fs.readdirSync(__dirname).forEach(function (name) {
    if (!/\.js$/.test(name) || name === 'scratch-dirs.js') return;
    var text;
    try { text = fs.readFileSync(path.join(__dirname, name), 'utf8'); } catch (e) { return; }
    // 本项自己的源码里有 needle 字样（REQUIRED 清单与窗口扫描那几行）——
    // 「自述 0 处的那句话自己就带着那个 needle」同一族：先把这段从被扫文本里割掉，
    // 割不到就整份跳过并报红，不许拿带着 needle 的文本数违例。
    if (name === 'check.js') {
      // 锚点写法见下：调用行锚点带真换行前缀（\n 是字符串里的转义、
      // 不会匹配到本函数源码里的那份引号文本），保证割的是执行段那一行。
      var cutA = text.indexOf('function checkScratchDirHygiene');
      var cutB = text.indexOf('\ncheckScratchDirHygiene();');
      if (cutA < 0 || cutB <= cutA) {
        bad.push('check.js 里找不到本项自己的源码边界（function checkScratchDirHygiene 与执行段调用行）—— needle 割不掉，违例数不可信');
        return;
      }
      text = text.slice(0, cutA) + text.slice(cutB + 1);
    }
    if (text.indexOf("'.workbuddy'") === -1) return;
    var idx = text.indexOf("'.workbuddy'");
    var hit = false;
    while (idx >= 0) {
      var win = text.slice(Math.max(0, idx - 300), Math.min(text.length, idx + 300));
      if (win.indexOf('node_modules') !== -1) { hit = true; break; }
      idx = text.indexOf("'.workbuddy'", idx + 1);
    }
    if (hit) violations.push(name);
    else workbuddyPathUsers.push(name);
  });
  violations.forEach(function (name) {
    bad.push(name + ' 的排除名单还在手抄 .workbuddy —— scratch 排除只许走 ' + SRC +
      '（同一件事两种口径，AGENTS §2 #18 同一族；新目录加进去时四把尺不会自己跟上）');
  });

  // ---- c. 阴性对照两半：路径用法的文件**在**被读（有 .workbuddy 字样）却**不在**候选里 ----
  ['check-concurrency.js', 'field-browser.js', 'browser-e2e.js', 'integration-test.js'].forEach(function (name) {
    var text;
    try { text = fs.readFileSync(path.join(__dirname, name), 'utf8'); } catch (e) {
      bad.push('阴性对照读不出：' + name);
      return;
    }
    if (text.indexOf("'.workbuddy'") === -1) {
      bad.push('阴性对照失效：' + name + ' 里已经没有 .workbuddy 字样了 —— 这把尺要么该换对照文件，要么已经量不到东西');
      return;
    }
    if (violations.indexOf(name) !== -1) {
      bad.push('阴性对照被误伤：' + name + ' 只拿 .workbuddy 当路径用，不该被当成走查名单');
    }
  });

  // ---- d. .gitignore 必须排 .qoder/（git status 噪声与误提交的根） ----
  var gi = read('.gitignore');
  if (!/^\.qoder\/?\s*$/m.test(gi)) {
    bad.push('.gitignore 没有排 .qoder/ —— Qoder 应用的内部 worktree 副本会一直挂在 git status 上');
  }

  if (bad.length) {
    fail('递归走查的 scratch 排除不成套（症状：自检悄悄对 .qoder 里的旧仓副本多扫上百份 JS，真红也指不到真文件）：\n      ' +
      bad.join('\n      '));
    return;
  }
  pass('递归走查的 scratch 排除只此一份（' + SRC + ' 清单 ' + listLen +
    ' 枚含 .qoder，--selftest 真跑全绿）：tools/ 里手抄走查名单 0 份、' +
    workbuddyPathUsers.length + ' 份路径用法阴性对照没被误伤，.gitignore 已排 .qoder/');
}

// ---------------------------------------------------------------------------
// 第 41 项 —— 「发布线版本号」那几句文档口径对账（批次 279，队列 #89 + #90）
//
// 用户原话：「那条还写着稳定版 1.3.1 的旧口径就在 AGENTS §3.8，这轮收口时连尺一起改成 1.3.2；
// 还是强调！正式版必须可用！那样才叫做正式版！」—— 现场量到的正是这一族：AGENTS.md:902 写
// 「支线推 `exp/1.3.2`」而盘上与 git 都是 1.3.3；`:826` 那句「稳定版在 `main`（当前 1.3.2）」
// 当时**碰巧是对的**，而没有任何东西保证它一直对。失败形状与批次 85/86 那句「换课上限改了
// 而 Release 页活了 8 个批次」逐字相同：**线上状态改了而文档没改，一条测试都不会红**。
// 第 34 项门面闸比的是门面句与 CHANGELOG 引句，版本号一致性那一格拿的是**工作树**的 version，
// 两者都量不到 `main:manifest.json` —— 所以这一族要新立一把尺，而真源必须从 git 读回来。
//
// 批次 294（队列 #103）在这一把尺里并进**第六族「冻结口径」**（不新开项号，口径同批次 148/151/157/168/184）：
// 用户 2026-12-04 原话「之前不是说确定正式版完全可用就能搁置了嘛？最好不要又改正式版了」把发布线
// 从「改动直接进正式版」改成「`v1.3.2` 已冻结，改动只进支线与预览包」，而 AGENTS §3.8 与 HANDOVER
// 当时**同时并存两种相反的话**，一条测试都不红 —— 表现正是批次 288 队尾 #103 记的那件事：
// `main` 上在 `bd70bd8` 之后又追了 69 发提交（12-04 量），含两发主题就叫「正式版补齐」。
// 真源是 AGENTS.md 那一节的**形状**（不是行号），从盘上读回；只判与真源**反着说**的那一族，
// 带「旧那句／的口径／叫停／按史实」的引述句只登记不判（盘上实测那两处都是这种形状）。
// ---------------------------------------------------------------------------
function assertEarlyExitShape(bad, source, fnName, blockPattern, label, requirePush) {
  if (!source) {
    bad.push(label + '：源码读不回，早退形状没有证人，不许读成通过');
    return;
  }
  var clean = stripComments(source).replace(/\r\n/g, '\n');
  var start = clean.indexOf('function ' + fnName + '() {');
  if (start < 0) {
    bad.push(label + '：函数起点读不出，早退形状没有证人');
    return;
  }
  var end = clean.indexOf('\nfunction check', start + 1);
  var tail = clean.slice(start, end < 0 ? clean.length : end);
  var block = tail.match(blockPattern);
  if (!block) {
    bad.push(label + '：判定块读不出，不许当成已经不早退');
    return;
  }
  if (/^\s*return\b/m.test(block[1])) bad.push(label + '：判定块里又有 return，后面的独立判据会被静音');
  if (requirePush && !/^\s*bad\.push\(/m.test(block[1])) bad.push(label + '：判定块不再 bad.push，段尾收不到这一格');
}

function checkReleaseLineClaims() {
  var bad = [];
  var TOOL = 'tools/audit-release-line-claims.js';

  // ---- a. 真源在、API 交得回来（取不回单独红，不许当成"没东西要核"）----
  var rel = null;
  try {
    rel = require('./audit-release-line-claims.js');
  } catch (e1) {
    bad.push(TOOL + ' 加载失败：' + String((e1 && e1.message) || e1) +
      ' —— 它被改名或删除时，这半把闸会**静默消失**');
  }
  var cellKeys = [];
  if (rel) {
    ['CELLS', 'DOCS', 'readTruth', 'auditFiles', 'facadeBadges', 'maskInvisible', 'IDENTITY_EXTRA', 'releaseNotesDoc', 'readFreezeStance', 'FREEZE_CLAIM_LIVE', 'FREEZE_CLAIM_FROZEN'].forEach(function (k) {
      if (!rel[k]) bad.push(TOOL + ' 没交出 ' + k + ' —— 真源读不出当失败');
    });
    if (Array.isArray(rel.CELLS)) {
      cellKeys = rel.CELLS.map(function (c) { return c.key; });
      var REL_SHAPE_MIN_KEYS = 4;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）
      if (cellKeys.length !== REL_SHAPE_MIN_KEYS) bad.push(TOOL + ' 的句式只剩 ' + cellKeys.length + ' 条（地板已钉到实跑 ' + REL_SHAPE_MIN_KEYS + '）—— 有句式被删时，"文档全对"这句话就少了内容；加了一条没回来对文档同样红（批次 459 等式化）');
      if (new Set(cellKeys).size !== cellKeys.length) bad.push(TOOL + ' 的句式 key 有重复：' + cellKeys.join(' / ') + ' —— 命中数会被并成一格，静默少核一条');
    } else bad.push(TOOL + ' 的 CELLS 不是数组 —— 命中数无法逐条句式要求');
    // 掩码只许有一份（口径同第 30/31 项那条硬规矩）
    try {
      if (rel.maskInvisible !== require('./audit-switch-budget.js').maskInvisible) {
        bad.push(TOOL + ' 自己写了一份掩码 —— 同一件事两种口径，改一处另一处会静默过期（围栏/注释/script 里用户看不见这条只许有一个真源）');
      }
    } catch (e2) {
      bad.push('掩码尺对不上：读不出第 30 项那份真源（' + String((e2 && e2.message) || e2) + '）—— 读不出不许读成"没写第二份"');
    }
  }

  // ---- b. 文档一份都不许缺（文件被改名时这条闸正在"少查一处还打印全绿"）----
  var docs = {};
  var rmissing = [];
  if (rel && Array.isArray(rel.DOCS)) {
    rel.DOCS.forEach(function (f) {
      var p = path.join(ROOT, f);
      if (fs.existsSync(p)) docs[f] = fs.readFileSync(p, 'utf8');
      else rmissing.push(f);
    });
    if (rmissing.length) bad.push('有 ' + rmissing.length + ' 份文档没读进来：' + rmissing.join(' / ') + ' —— 改名或删除会让这一族静默变成 0 命中');
  }

  // ---- c. 真源从 git／盘上读回来，再拿真文档比 ----
  var truth = null;
  var verdict = null;
  if (rel && !bad.length) {
    try {
      truth = rel.readTruth();
    } catch (e3) {
      bad.push('真源读不出（readTruth 抛了 ' + String((e3 && e3.message) || e3) + '）—— 这一格不许塌进"文档没问题"');
    }
    if (truth) {
      if (!truth.line) bad.push('发布线判定是空串 —— 分支读不出时这一族必须说话，不许当通过');
      // 身份句那一面（批次 290，队列 #98）扫的不是四条句式，而是「N 正式版／N 稳定版」这种身份句。
      // 手册、预览说明、当前那一版的 Release 说明都不在 rel.DOCS 里：上一轮支线手册写着「9.4 1.3.3 正式版
      // 改了什么」，与 §3.8「1.3.3 是 experimental」反着说，而四条句式一条都读不到它。
      // ⚠️ 读不到的页**不许塞空串**：留缺，让真源那句「身份句那一面缺页」自己红（§2 #12）。
      try {
        var idFace = rel.IDENTITY_EXTRA.slice();
        var rnDoc = rel.releaseNotesDoc(truth);
        if (rnDoc.doc) idFace.push(rnDoc.doc);
        idFace.forEach(function (f) {
          if (docs[f]) return;
          var pp = path.join(ROOT, f);
          if (fs.existsSync(pp)) docs[f] = fs.readFileSync(pp, 'utf8');
        });
      } catch (e5) {
        bad.push('身份面哪些页要扫读不出（releaseNotesDoc 抛了 ' + String((e5 && e5.message) || e5) + '）—— 不许塌进"没有假身份句"');
      }
      try {
        verdict = rel.auditFiles({ docs: docs, truth: truth });
      } catch (e4) {
        bad.push('审计本身抛了：' + String((e4 && e4.message) || e4));
      }
    }
  }
  if (verdict) {
    verdict.problems.forEach(function (p) { bad.push(p); });
    // 六格读数对应六族判据；第五格被删时 problems 可能一条都没有，而那一面已经没人扫了（§2 #21）。
    if (!verdict.stats || verdict.stats.length < 5 || !/^身份句：/.test(String(verdict.stats[4]))) {
      bad.push('身份句那一格的读数没打印（stats 只有 ' + ((verdict.stats && verdict.stats.length) || 0) + ' 行）—— 扫没扫、命中几处、红几处都读不回来，不许当成通过');
    }
    // 第六格（批次 294，队列 #103）：冻结口径。真源读到的是「已冻结」还是「并进正式版」，
    // 以及反着说扫了几族几处、红几处，都要印出来 —— 那一格被删时文档可以全对而尺已经不扫这一族。
    if (!verdict.stats || !/^冻结口径：/.test(String(verdict.stats[5] || ''))) {
      bad.push('冻结口径那一格的读数没打印（stats 只有 ' + ((verdict.stats && verdict.stats.length) || 0) + ' 行，第 6 行=' +
        JSON.stringify(String((verdict.stats && verdict.stats[5]) || '')) + '）—— 盘上写的是冻结还是并进正式版、' +
        '反着说扫到几处，都读不回来，不许当成通过（§2 #12）');
    }
    // 卫生格自己再要求一次：摘掉工具里「每条句式至少 1 处」那一格时，这里要响
    var hits = {};
    verdict.claims.forEach(function (c) { if (c.key) hits[c.key] = (hits[c.key] || 0) + 1; });
    cellKeys.forEach(function (k) {
      if (!hits[k]) bad.push('句式「' + k + '」整套文档一处都没扫到 —— 静默 0 命中是最坏的一种绿（§2 #21）');
    });
    if (verdict.line === 'main' && !(verdict.skipped && verdict.skipped.length)) {
      bad.push('站在稳定线上却没有一格标成"本轮没比" —— 支线那一侧被静默读成"比过且一致"了（§2 #12）');
    }
  }

  // ---- d. 工具自带的逐格对照**在这里真跑一次**，格数从它自己打印的那行读回来 ----
  // 不许在 check.js 或文档里手抄一个数当判据（批次 142 / 151 那一族）。
  var selfCells = null;
  var selfErr = null;
  for (var attempt = 0; attempt < 2; attempt++) {
    var rr = spawnSync(process.execPath, [path.join(__dirname, 'audit-release-line-claims.js'), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    selfErr = rr.error || null;
    if (!rr.error || rr.error.code === 'ETIMEDOUT') {   // 只有"起不来"值得重试
      if (rr.status !== 0) {
        selfErr = new Error('退出码 ' + rr.status + '，末行=' +
          JSON.stringify(String(rr.stdout || '').trim().split(/\r?\n/).pop()));
      } else {
        var mc = String(rr.stdout || '').match(/自证通过（共 (\d+) 格）/);
        if (!mc) {
          selfErr = new Error('没打印那句「自证通过（共 N 格）」，末行=' +
            JSON.stringify(String(rr.stdout || '').trim().split(/\r?\n/).pop()));
        } else selfCells = Number(mc[1]);
      }
      break;
    }
  }
  // ⚠️ 这两格**不许早退**（队列 #165）：原先那两枚 return 让 e 格登记面（AGENTS 指尺／工具表行／专节标题）
  //    在自测红的那一轮整轮没跑 —— 于是「登记面断了」这一族只剩它自己能报警，而它正被跳过（形状同第 42 项 h 格）。
  var RELEASE_CLAIM_SELF_MIN_CELLS = 41;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）
  if (selfErr) {
    bad.push('发布线对账的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败，不许因为"文档那几处都对上了"就打印通过；这一格不早退，登记面那一族照跑');
  } else if (selfCells > RELEASE_CLAIM_SELF_MIN_CELLS) {
    bad.push('发布线对账的地板比实跑松了 ' + (selfCells - RELEASE_CLAIM_SELF_MIN_CELLS) + ' 格（下限 ' + RELEASE_CLAIM_SELF_MIN_CELLS + '，实跑 ' + selfCells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
  } else if (selfCells < RELEASE_CLAIM_SELF_MIN_CELLS) {
    bad.push('逐格对照只报了 ' + selfCells + ' 格（下限 ' + RELEASE_CLAIM_SELF_MIN_CELLS + '）—— ' +
      '有格被跳过或删掉时，"全绿"这两个字就没有内容；「门面来源按线别标注」「史实句不算承诺」「身份句」与「冻结口径」四族尤其承重' +
      '（最后一族要两个方向各一刀：冻结口径下拦"改动直接进正式版"，反过来拦"正式版已冻结"）');
  }

  // ---- e. 登记面：AGENTS 要指到这一项与真源，tools/README 表行与专节分开承重 ----
  // 只在表里露过脸不算登记（口径同第 39 项 f 格）；文档里那句手抄的「第 41 项」现在有尺比了。
  var agentsText = read('AGENTS.md');
  if (!/第\s*41\s*项[^。]{0,120}audit-release-line-claims\.js|audit-release-line-claims\.js[^。]{0,120}第\s*41\s*项/.test(agentsText)) {
    bad.push('AGENTS.md 没有一处把「第 41 项」与 ' + TOOL + ' 写在一起 —— 规矩与尺脱钩时，下一轮只会照 §3.8 那句手抄');
  }
  var toolsText = read('tools/README.md');
  var rowHit = new RegExp('^\\|[^\\n]*audit-release-line-claims\\.js[^\\n]*$', 'm').test(toolsText);
  var sectHit = new RegExp('^#+[^\\n]*audit-release-line-claims\\.js[^\\n]*$', 'm').test(toolsText);
  if (!rowHit) bad.push('tools/README.md 的工具表里没有 ' + TOOL + ' 那一行 —— 表行与专节各承重，少一格就是登记不完整');
  if (!sectHit) bad.push('tools/README.md 没有以 ' + TOOL + ' 为标题的专节 —— 只在表里露过脸不算登记');
  // ---- f. 形状自证：本项自己不许退回「自测红 ⇒ 早退」那一形（队列 #165；口径同第 43 项 e 格读 check.js 自己）----
  var shSrc41 = '';
  try {
    shSrc41 = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8');
  } catch (e) { shSrc41 = ''; }
  if (!shSrc41) {
    bad.push('读不回 check.js 自己 —— 「自测红不许早退」这一形此刻量不到，单独说话（§2 #12：不知道 ≠ 没问题）');
  } else {
    var shF41 = shSrc41.indexOf('function checkReleaseLineClaims()');
    if (shF41 < 0) {
      bad.push('读不出 `checkReleaseLineClaims` 的函数起点 —— 早退那一形没法判，不许塌进通过');
    } else {
      // ⚠️ 只割本函数那一段（口径同第 43 项 e 格；不封顶会读到后面几族的判定块）
      var shEnd41 = shSrc41.indexOf('\nfunction check', shF41 + 1);
      var shTail41 = shSrc41.slice(shF41, shEnd41 < 0 ? shSrc41.length : shEnd41);
      var collectors41 = stripComments(shTail41).match(/^  if \(bad\.length\) \{$/gm) || [];
      if (collectors41.length !== 1) bad.push('发布线收口必须只在段尾一处 —— 读到 ' + collectors41.length + ' 处，段中收口会静音后面的独立判据，零处则连段尾也失去证人');
      var shAt41 = shTail41.search(/^  if \(selfErr\) \{$/m);
      if (shAt41 < 0) {
        bad.push('函数里找不到那枚自测红判定块 —— 判据被改名或整块删掉了，形状自证失去证人（不许读成「已经不早退」）');
      } else {
        var shClose41 = shTail41.indexOf('\n  }', shAt41);
        if (shClose41 < 0) {
          bad.push('自测红那一块收不了口 —— 读不出就不判，这一格单独占一格');
        } else {
          var shSpan41 = shTail41.slice(shAt41, shClose41);
          if (/\breturn\b/.test(shSpan41)) {
            bad.push('自测红那一块里又有 return —— 一红就早退，登记面那一族（AGENTS 指尺／工具表行／专节标题）整轮不跑，"尺还在跑但没人知道它存在"这一族从此没人问（队列 #165 的成因就是这一形）');
          }
          if (shSpan41.indexOf('bad.push(') < 0) {
            bad.push('自测红那一块不再 bad.push —— 这一格没进那本账，末尾那枚 `if (bad.length)` 收不到它，红因会只剩一句话');
          }
        }
      }
    }
  }

  if (bad.length) {
    fail('发布线对账不成立（症状：文档写着某个版本号而 git 里早已不是那一份、逐格对照那一格整轮没跑、或尺还在跑却没人知道它存在（登记面断了），而它照样打印通过）：\n      ' +
      bad.join('\n      ') +
      '\n      改法：把文档那一处改成 git／盘上真有的那个数（`git show main:manifest.json` 与工作树各读一次），别改判据迁就现状');
    return;
  }

  pass('发布线版本号文档对账（' + verdict.stats[0].replace(/^真源：/, '') + '；文档 ' +
    verdict.claims.length + ' 处逐个与 git／盘上比过，分布在 ' +
    new Set(verdict.claims.map(function (c) { return c.file; })).size + ' 份；' +
    verdict.stats[3] + '；' + verdict.stats[4] + '；' + verdict.stats[5] + '；工具自带 ' + selfCells + ' 格逐格对照当场真跑过，格数由它自己打印的那一行读回来；' +
    'AGENTS 与 tools/README 两处登记都在）');
}

// ---------------------------------------------------------------------------
// 第 42 项 —— 发版脚本的传输层退避重试（批次 295，队列 #104）
//
// 现场起因（批次 293 记的读数）：连红三发「远端没有分支 exp/1.3.3（fetch failed）」，
// 而同一时刻 `git ls-remote` 读回 `9efe336` —— 错的是网络，不是仓库。老 `api()` 一次都不重试，
// 于是六件套第 ⑥ 件（`preview` → `verify preview`）动不动就得整条重跑；而那条链上有
// `POST /git/refs` 与 `POST /releases`，**盲目重跑就是双写**。
//
// 这一项不复核那 28 格行为（那是 `retry-selftest` 自己的事），只钉三件"工具会静默坏掉"的事：
// 自测真跑且格数没缩水、判据真的接在 `api()` 身上（而不是躺在文件里没人调）、
// 以及**只读闸没被"顺手放宽"**（把 404 重试成最终通了，等于把「远端必须有这一支」那道闸拆了）。
// ---------------------------------------------------------------------------
function checkReleaseRetryBackoff() {
  var bad = [];
  var TOOL = 'tools/github-release.js';
  var src = '';
  try {
    src = fs.readFileSync(path.join(__dirname, '..', TOOL), 'utf8');
  } catch (e) {
    bad.push(TOOL + ' 读不出来：' + String((e && e.message) || e) + ' —— 尺读不到源码时不许当成通过');
  }

  // 队列 #300 分档（批次 489）：这一族每一枚针脚问的都是「那一发调用／导出还在不在、先后排没排对」，
  // 证人若是裸面，被注释掉的那一行照样算证人（现场三发注入见 tools/README 第 45 项那一段）。量回的分档结论：
  // 本函数 34 枚切片体针脚与全文计数在两面**一枚都不差**（`.workbuddy/faces489b-1fd1c8df.js`），所以整族走剥过的面
  // 不抽掉任何一格；⛔ 别把这套照抄到字样对账那一族 —— 那些针脚证的正是注释本身，换了面等于把判据自己抽空。
  var srcWiring = wiringFace(src);

  // ---- a. 逐格对照**在这里真跑一次**，格数从它自己打印的那行读回来（不许手抄，同批次 142/151）----
  var selfCells = null;
  var selfErr = null;
  if (!src) {
    selfErr = new Error(TOOL + ' 源码没读回来，自测也不跑 —— 这是"读不出"，不是"没东西要核"');
  } else {
    for (var attempt = 0; attempt < 2; attempt++) {
      var rr = spawnSync(process.execPath, [path.join(__dirname, 'github-release.js'), 'retry-selftest'],
        { encoding: 'utf8', timeout: 60000 });
      selfErr = rr.error || null;
      if (!rr.error || rr.error.code === 'ETIMEDOUT') {   // 只有"起不来"值得重试
        if (rr.status !== 0) {
          selfErr = new Error('退出码 ' + rr.status + '，末行=' +
            JSON.stringify(String(rr.stdout || '').trim().split(/\r?\n/).pop()));
        } else {
          var mc = String(rr.stdout || '').match(/自测通过（共 (\d+) 格）/);
          if (!mc) {
            selfErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' +
              JSON.stringify(String(rr.stdout || '').trim().split(/\r?\n/).pop()));
          } else selfCells = Number(mc[1]);
        }
        break;
      }
    }
  }
  // ⚠️ 这一格**不许早退**（队列 #160）：原先那枚 return 让 b～g 六族静态判据在自测红的那一轮整轮没跑，
  //    于是「接线被拆」只剩自测那一头能报警 —— 而它自己正红着，等于两头发不出声（形状同第 46 项 K7/K8）。
  var RETRY_SELF_MIN_CELLS = 28;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）
  if (selfErr) {
    bad.push('发版重试的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败，不许因为"上一轮 preview 发出去了"就打印通过；这一格不早退，b～g 六族照跑');
  } else if (selfCells > RETRY_SELF_MIN_CELLS) {
    bad.push('发版重试的地板比实跑松了 ' + (selfCells - RETRY_SELF_MIN_CELLS) + ' 格（下限 ' + RETRY_SELF_MIN_CELLS + '，实跑 ' + selfCells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
  } else if (selfCells < RETRY_SELF_MIN_CELLS) {
    bad.push('逐格对照只报了 ' + selfCells + ' 格（下限 ' + RETRY_SELF_MIN_CELLS + '）—— 有格被跳过或删掉时，"全绿"这两个字就没有内容；' +
      '「POST 传输层断不重发」「TLS 之前断的写可重发」「404 不重试」「令牌一次都没被读」四族尤其承重');
  }

  if (src) {
    // ---- b. 真接线：判据必须长在 api() 身上，不是躺在文件里没人调 ----
    var at = srcWiring.indexOf('async function api(method, urlPath, body)');
    var body = '';
    if (at < 0) {
      bad.push('切不出 `api()` 的函数体（那句签名变了）—— 下面几格全部失去证人，不许静默跳过');
    } else {
      var after = srcWiring.slice(at);
      // ⚠️ 这份文件是 CRLF（批次 146 量过），拿 '\n}\n' 去切永远切不到 —— 先归一换行再找顶格的收口
      var endAt = after.search(/\r?\n\}\r?\n/);
      if (endAt < 0) bad.push('`api()` 的函数体收不了口（结尾不是顶格的 `}`）—— 切不出来就当读不出');
      else body = after.slice(0, endAt);
    }
    if (body) {
      var calls = (body.match(/apiRetryClass\(/g) || []).length;
      if (calls < 2) bad.push('`api()` 里只问到判据 ' + calls + ' 处（要 ≥2：抛异常那一支与服务端答了状态码那一支各一处）—— ' +
        '只剩一处时，"服务器答了 5xx"那一族永远不重试，而这不会有任何一条测试红');
      if (body.indexOf('await sleep(API_RETRY_DELAYS_MS[') < 0) {
        bad.push('`api()` 没真的按那张表去等 —— 等的是别的常数或裸毫秒时，改表等于没改');
      }
      if (!/API_RETRY_DELAYS_MS\.length\s*\+\s*1/.test(body)) {
        bad.push('`api()` 的发数不是「表长 + 1」—— 写死 3 发时，加一档退避表不会多问一发（表就成了装饰）');
      }
      if (body.indexOf("→ ' + res.status") < 0) {
        bad.push('`api()` 不再把 `res.status` 写进抛出的消息 —— 那道「远端必须有这一支」的闸读的就是这个数，' +
          '咽掉状态码等于把闸拆了');
      }
    }

    // ---- c. 两张表各只有一份真源，且幂等表不许把 POST 收进去 ----
    var delayAssign = (srcWiring.match(/var\s+API_RETRY_DELAYS_MS\s*=/g) || []).length;
    if (delayAssign !== 1) bad.push('退避表 `API_RETRY_DELAYS_MS` 全文件有 ' + delayAssign + ' 处赋值（要恰好 1）—— 两份真源必然各自漂移');
    var idem = srcWiring.match(/var\s+API_IDEMPOTENT_METHODS\s*=\s*\[([^\]]*)\]/);
    if (!idem) bad.push('读不出幂等表 `API_IDEMPOTENT_METHODS` —— 读不出不许当"没这一族"');
    else {
      var verbs = idem[1].replace(/['"\s]/g, '').split(',').filter(Boolean);
      if (verbs.indexOf('POST') >= 0) {
        bad.push('幂等表里出现了 POST —— 那等于允许重发写请求，`POST /git/refs` 与 `POST /releases` 会凭空多一个 ref / 一次双写');
      }
      ['GET', 'HEAD', 'PUT', 'DELETE', 'PATCH'].forEach(function (v) {
        if (verbs.indexOf(v) < 0) bad.push('幂等表漏了 ' + v + ' —— 漏掉的那一型一步都不会重问（口径同 AGENTS §2 #18）');
      });
    }

    // ---- d. 只读闸没被"顺手放宽" ----
    // 这一族原先靠「挑一枚只在代码那一行出现的拼接形状」绕开文件头那段散文（`:31` / `:176` 会替真消息兜着）；
    // 换面之后那层绕行不再是唯一防线 —— 散文与注释都不能作证（队列 #300；绕行的来历仍见 §5「注释也照样进证据」同一族）。
    if (srcWiring.indexOf("'远端没有分支 ' + branch + '（'") < 0) {
      bad.push('「远端没有分支」那句判定不在源码里了 —— 这一族是"网络抖动 vs 分支真没有"唯一的分界，删了它重试就会把缺分支读成发版成功');
    }
    ['404 一个字不重试', '403 / 401 不靠重试解决', 'POST 传输层断**不**重发'].forEach(function (needle) {
      if (srcWiring.indexOf(needle) < 0) {
        bad.push('自测里少了「' + needle + '」那一格 —— 该格被删后，"把 404 重试成最终通了"或"重发写请求"都不会再有人证');
      }
    });

    // ---- e. 登记面：AGENTS §7.3 要指到这一族，tools/README 要登记第 42 项 ----
    var agentsText = '';
    try { agentsText = fs.readFileSync(path.join(__dirname, '..', 'AGENTS.md'), 'utf8'); } catch (e) { agentsText = ''; }
    if (!agentsText) bad.push('AGENTS.md 读不出来 —— 登记面读不出单独红，不许塌进通过');
    else {
      var regLines = agentsText.split(/\r?\n/).filter(function (l) {
        return l.indexOf('fetch failed') >= 0 && /重试|退避/.test(l);
      });
      if (!regLines.length) bad.push('AGENTS.md 没有一处把「fetch failed」与「重试／退避」写在一起 —— 下一轮遇到抖动照样会重跑整条写链');
      else if (!regLines.some(function (l) { return l.indexOf('retry-selftest') >= 0 || l.indexOf('第 42 项') >= 0; })) {
        bad.push('AGENTS.md 那句重试规矩没指到出口（`retry-selftest` 或「第 42 项」）—— 只讲道理不指尺，等于没有尺');
      }
    }
    var toolsReadme = '';
    try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
    if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红');
    else if (toolsReadme.indexOf('retry-selftest') < 0) bad.push('tools/README.md 没登记 `retry-selftest` 这个子命令');
    else if (toolsReadme.indexOf('第 42 项') < 0) bad.push('tools/README.md 没把「第 42 项」与退避重试写在一起 —— 只在表里露过脸不算登记（口径同第 41 项 e 格）');

    // ---- f. 预览 tag 落点（批次 298，队列 #106）：四态判据必须真长在 cmdPreview 身上 ----
    // 现场起因：批次 296 那一轮 `preview` 的日志只印「远端 exp/1.3.3 = 7a03c62」，**本地头从头到尾没印过**，
    // 于是"tag 会不会停在上一发提交上"这一格在盘上读不出来 —— 症状不是坏，是**读不出还被当成成功**。
    var pvAt = srcWiring.indexOf('async function cmdPreview() {');
    var pvBody = '';
    if (pvAt < 0) {
      bad.push('切不出 `cmdPreview()` 的函数体（那句签名变了）—— 下面几格全部失去证人，不许静默跳过');
    } else {
      var pvAfter = srcWiring.slice(pvAt);
      // ⚠️ 同样先归一换行再找顶格收口（这份文件是 CRLF，拿 '\n}\n' 去切永远切不到）
      var pvEnd = pvAfter.search(/\r?\n\}\r?\n/);
      if (pvEnd < 0) bad.push('`cmdPreview()` 的函数体收不了口 —— 切不出来就当读不出');
      else pvBody = pvAfter.slice(0, pvEnd);
    }
    if (pvBody) {
      // 挂载问句只对着**有效行**（批次 465 摘刀现场：整段 indexOf 抓不住"把调用行注释掉"这一发偷懒）。
      // 这一格以前自己写了一份「只滤掉行首 // 与 *」的行过滤 —— 那是第二把剥注释尺，且实测拦不住
      // **行尾**注释（注入 `.workbuddy/probe300-before-1fd1c8df.log` 的 I3：把回读那一发改成行尾块注释，
      // 修前 check.js 一句没提）。面已经在切片之前剥过，体本身就剩有效行，⛔ 再抄一份行过滤。
      ['previewHeadVerdict(', 'previewHeadNotice(', 'previewReadbackNotice(', 'previewLocalTagNotice('].forEach(function (fn) {
        if (pvBody.indexOf(fn) < 0) {
          bad.push('`cmdPreview()` 不再调用 `' + fn.slice(0, -1) + '` —— 四态判据从函数外面看等于没接，' +
            '发完照样打印成功，只是日志读不出 tag 落在哪');
        }
      });
      if (pvBody.indexOf('if (remoteHead !== localHead) {') >= 0) {
        bad.push('`cmdPreview()` 里还留着裸的 `if (remoteHead !== localHead)` —— 两态判据会把"短号显示串"与"REST 回退重签"' +
          '都读成"本轮没推"（§2 #12 禁止压成两态）');
      }
      if (pvBody.indexOf('if (headNotice.fatal)') < 0) {
        bad.push('`cmdPreview()` 没按 `fatal` 那半截挡线 —— behind / unreadable 两态只剩一句话、不再拦线上动作');
      }
      if (pvBody.indexOf("'本地 HEAD") < 0 || pvBody.indexOf("'tag 落点判定 '") < 0) {
        bad.push('`cmdPreview()` 不再把**本地头**与那一格的判定印进日志 —— 队列 #106 要的正是"日志能读出这一发的 tag 落在哪"');
      }
      if (pvBody.indexOf('readbackErr = eRead.message') < 0) {
        bad.push('`cmdPreview()` 的回读把异常咽了（没留下原因）—— 「复查没做成」与「tag 没移动」必须分得开（§2 #12）');
      }
      if (pvBody.indexOf("+ '\\n  → 预览包的源码要能在仓库里找得到") < 0) {
        bad.push('挡线那句不再点名「工具不替你 push」—— 自动替人 push 会把未审的提交推上线（队列 #106 明确排除的做法）');
      }
    }
    var pvCells = null;
    var pvErr = null;
    for (var pvAttempt = 0; pvAttempt < 2; pvAttempt++) {
      var pr = spawnSync(process.execPath, [path.join(__dirname, 'github-release.js'), 'preview-selftest'],
        { encoding: 'utf8', timeout: 60000 });
      pvErr = pr.error || null;
      if (!pr.error || pr.error.code === 'ETIMEDOUT') {
        if (pr.status !== 0) {
          pvErr = new Error('退出码 ' + pr.status + '，末行=' +
            JSON.stringify(String(pr.stdout || '').trim().split(/\r?\n/).pop()));
        } else {
          var pmc = String(pr.stdout || '').match(/自测通过（共 (\d+) 格）/);
          if (!pmc) pvErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' +
            JSON.stringify(String(pr.stdout || '').trim().split(/\r?\n/).pop()));
          else pvCells = Number(pmc[1]);
        }
        break;
      }
    }
    var PREVIEW_SELF_MIN_CELLS = 30;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）；批次 465 钉到实跑（现读 30）
    if (pvErr) {
      bad.push('预览 tag 落点的逐格对照没跑成或本身是红的：' + String(pvErr) +
        '\n      读不出当失败 —— 「四态都测到了」这句话不能靠上一轮的绿灯续着');
    } else if (pvCells > PREVIEW_SELF_MIN_CELLS) {
      bad.push('预览落点的地板比实跑松了 ' + (pvCells - PREVIEW_SELF_MIN_CELLS) + ' 格（下限 ' + PREVIEW_SELF_MIN_CELLS + '，实跑 ' + pvCells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    } else if (pvCells < PREVIEW_SELF_MIN_CELLS) {
      bad.push('预览落点只报了 ' + pvCells + ' 格（下限 ' + PREVIEW_SELF_MIN_CELLS + '）—— 有格被跳过或删掉时，"全绿"就没有内容；' +
        '「短号算读不出」「behind 不许自动 push」「回读报错压过号对上」三族尤其承重');
    }
    if (toolsReadme && toolsReadme.indexOf('preview-selftest') < 0) {
      bad.push('tools/README.md 没登记 `preview-selftest` 这个子命令 —— 出口没人知道，下一轮照样手比日志');
    }
    if (agentsText && agentsText.indexOf('preview-selftest') < 0) {
      bad.push('AGENTS.md 没指到预览落点那一族的出口（`preview-selftest`）—— 只讲道理不指尺，等于没有尺（口径同 e 格）');
    }

    // ---- g. 换附件的先后（批次 335，队列 #136）：先传新、证到位了才删旧 ----
    // 现场起因：批次 334 收口时 `npm run release -- preview` 第一发 EXIT=1 —— 老顺序先把旧附件 DELETE 掉，
    // 再把新字节传上去，而传字节那一发是裸 fetch（§7.3「写请求永不重发已经发出去的那一发」管的就是它），
    // 撞上 fetch failed 时下载口空了约 25 秒，用户点下载看到的是 404。
    // 这一格钉的是**先后**，不是「有没有报错」—— 顺序摆对了，任何一次中断都只剩「暂存件躺在服务器上」，
    // 旧附件照旧在位；顺序倒了既不报错也不留日志，只在那一段窗口里让所有人下不到包。
    var swAt = srcWiring.indexOf('async function swapAsset(relId, w, data, label) {');
    var swBody = '';
    if (swAt < 0) {
      bad.push('切不出 `swapAsset()` 的函数体（那句签名变了）—— 下面几格全部失去证人，不许静默跳过');
    } else {
      var swAfter = srcWiring.slice(swAt);
      // 同样按「顶格收口」切，且先归一换行（这份文件是 CRLF，拿字面换行加花括号去切永远切不到）
      var swEnd = swAfter.search(/\r?\n\}\r?\n/);
      if (swEnd < 0) bad.push('`swapAsset()` 的函数体收不了口 —— 切不出来就当读不出，不许当成通过');
      else swBody = swAfter.slice(0, swEnd);
    }
    if (swBody) {
      var iUp = swBody.indexOf('uploadAssetBytes(');
      var iDel = swBody.indexOf("api('DELETE', base + '/releases/assets/' + old.id)");
      var iRen = swBody.indexOf("api('PATCH', base + '/releases/assets/' + staged.id, { name: w.name })");
      if (iUp < 0 || iDel < 0 || iRen < 0) {
        bad.push('`swapAsset()` 里三个落点读不齐（传新字节=' + iUp + '、删旧附件=' + iDel + '、改名顶上=' + iRen +
          '）—— 「先传新再删旧」这句话此刻在盘上读不出来，顺序判据没有证人');
      } else if (!(iUp < iDel && iDel < iRen)) {
        bad.push('换附件的顺序倒了：传新字节=' + iUp + '、删旧附件=' + iDel + '、改名顶上=' + iRen +
          ' —— 必须先传新、由线上名单证到位了才删旧的那一发（#136 的成因就是删排在传前面，那一发 fetch failed 把下载口腾空约 25 秒）');
      }
      // 等暂存件转 uploaded 的那一圈要真读常数 —— 「改表等于没改」是这一族最便宜的失效（口径同 b 格）。
      if (!/for\s*\(\s*var\s+\w+\s*=\s*0\s*;\s*\w+\s*<\s*STAGE_READY_TRIES/.test(swBody)) {
        bad.push('`swapAsset()` 等 uploaded 的那一圈不再拿 `STAGE_READY_TRIES` 当上限 —— 常数被改成写死的数字之后，' +
          '以后调这一族的时间预算等于没调');
      }
      if (swBody.indexOf('await sleep(STAGE_READY_MS)') < 0) {
        bad.push('`swapAsset()` 的等待不再 sleep `STAGE_READY_MS` —— 间隔脱离常数之后，那一格数只是装饰');
      }
      // 等不到证据时那句「旧附件还在」是这一族唯一的"用户没受影响"凭据，不许被顺手删掉。
      if (swBody.indexOf('旧附件照旧在位') < 0) {
        bad.push('`swapAsset()` 不再说「旧附件照旧在位」—— 挡下的那一发到底有没有把下载口腾空，只剩人自己猜（§2 #12）');
      }
      // 只许有一条路：三个落点都走 helper，helper 之外不许再出现「删附件」，也不许有第二处传字节。
      var dgAt = srcWiring.indexOf('async function dropAssetQuietly(');
      var dgBody = '';
      if (dgAt < 0) {
        bad.push('切不出 `dropAssetQuietly()` —— 它是 helper 家族里唯一合法的「静默清暂存件」出口，读不到就当没有尺');
      } else {
        var dgAfter = srcWiring.slice(dgAt);
        var dgEnd = dgAfter.search(/\r?\n\}\r?\n/);
        if (dgEnd < 0) bad.push('`dropAssetQuietly()` 的函数体收不了口 —— 切不出来就当读不出');
        else dgBody = dgAfter.slice(0, dgEnd);
      }
      if (dgBody) {
        // 把两个 helper 的正文从全文里摘掉，剩下的就是「命令层」—— 那里出现删附件就等于从后门绕回旧顺序。
        var swRest = srcWiring.replace(swBody, '').replace(dgBody, '');
        var strayDel = (swRest.match(/api\(\s*'DELETE'\s*,\s*base\s*\+\s*'\/releases\/assets\//g) || []).length;
        if (strayDel > 0) {
          bad.push('两个 helper 之外还有 ' + strayDel + ' 处「删附件」调用 —— 三个落点只要有一处退回自己删，' +
            '「先删后传」就能绕开这一族，而它不报错');
        }
      }
      var upPosts = (srcWiring.match(/\/assets\?name=/g) || []).length;
      if (upPosts !== 1) {
        bad.push('全文件传字节的 POST 有 ' + upPosts + ' 处（应为 1）—— 第二处上传等于第二把尺：' +
          '「证到位才删旧」只装在其中一处时，另一条路照样是裸的');
      }
      var throwOnce = (srcWiring.match(/throw new Error\('附件上传失败/g) || []).length;
      if (throwOnce !== 1) {
        bad.push('「附件上传失败」那一句出口有 ' + throwOnce + ' 处（应为 1）—— 上传的失败出口一分叉，' +
          '每一支各自决定要不要动旧附件，#136 那 25 秒就会从另一支漏出来');
      }
      var swapCalls = (srcWiring.match(/await swapAsset\(rel\.id, w, data, /g) || []).length;
      if (swapCalls !== 3) {
        bad.push('三个落点里只有 ' + swapCalls + ' 处真调 `swapAsset()`（应为 3：release / replace-asset / preview）—— ' +
          '少一处就是那一条命令还走在旧顺序上，而它一个字都不报错');
      }
    }
    // 逐格对照当场真跑（不联网、不读令牌）；格数从它自己打印那一行读回来，不在文档里手抄（口径同 a/f 格）。
    var swCells = null;
    var swErr = null;
    for (var swAttempt = 0; swAttempt < 2; swAttempt++) {
      var wr = spawnSync(process.execPath, [path.join(__dirname, 'github-release.js'), 'swap-selftest'],
        { encoding: 'utf8', timeout: 60000 });
      swErr = wr.error || null;
      if (!wr.error || wr.error.code === 'ETIMEDOUT') {
        if (wr.status !== 0) {
          swErr = new Error('退出码 ' + wr.status + '，末行=' +
            JSON.stringify(String(wr.stdout || '').trim().split(/\r?\n/).pop()));
        } else {
          var wmc = String(wr.stdout || '').match(/自测通过（共 (\d+) 格）/);
          if (!wmc) swErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' +
            JSON.stringify(String(wr.stdout || '').trim().split(/\r?\n/).pop()));
          else swCells = Number(wmc[1]);
        }
        break;
      }
    }
    var SWAP_SELF_MIN_CELLS = 25;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）
    if (swErr) {
      bad.push('附件替换先后的逐格对照没跑成或本身是红的：' + String(swErr) +
        '\n      读不出当失败 —— 「已经改成先传新了」这句话不能靠上一轮的绿灯续着');
    } else if (swCells > SWAP_SELF_MIN_CELLS) {
      bad.push('附件替换的地板比实跑松了 ' + (swCells - SWAP_SELF_MIN_CELLS) + ' 格（下限 ' + SWAP_SELF_MIN_CELLS + '，实跑 ' + swCells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    } else if (swCells < SWAP_SELF_MIN_CELLS) {
      bad.push('附件替换只报了 ' + swCells + ' 格（下限 ' + SWAP_SELF_MIN_CELLS + '）—— 有格被跳过或删掉时「全绿」就没有内容；' +
        '「传失败不许动旧附件」「摘要不符清掉重传」「等不到 uploaded 就收手」三族尤其承重');
    }
    if (toolsReadme && toolsReadme.indexOf('swap-selftest') < 0) {
      bad.push('tools/README.md 没登记 `swap-selftest` 这个子命令 —— 出口没人知道，下一轮照样手比发版日志');
    }
    if (agentsText && agentsText.indexOf('swap-selftest') < 0) {
      bad.push('AGENTS.md 没指到换附件先后那一族的出口（`swap-selftest`）—— 只讲道理不指尺，等于没有尺（口径同 e 格）');
    }
  }

  // ---- i. 通路预检（批次 497，队列 #308）：`git push` 那句 Failed to connect 得先分格再联网 ----
  // 这一族管三件事：预检的判据自测真跑、预检真的接在第一次联网之前、以及它只是打印（⛔ 拦线）。
  var rpBad = [];
  var rpCells = null;
  var rpSelfErr = null;
  var rpSrc = '';
  var rpTool = 'tools/route-probe.js';
  try {
    rpSrc = fs.readFileSync(path.join(__dirname, '..', rpTool), 'utf8');
  } catch (e) {
    rpBad.push(rpTool + ' 读不出来：' + String((e && e.message) || e) + ' —— 读不到源码不许当成通过（§2 #12）');
  }
  for (var rpAttempt = 0; rpAttempt < 2; rpAttempt++) {
    var rpRun = spawnSync(process.execPath, [path.join(__dirname, 'route-probe.js'), 'selftest'],
      { encoding: 'utf8', timeout: 60000 });
    rpSelfErr = rpRun.error || null;
    if (!rpRun.error || rpRun.error.code === 'ETIMEDOUT') {
      if (rpRun.status !== 0) {
        rpSelfErr = new Error('退出码 ' + rpRun.status + '，末行=' +
          JSON.stringify(String(rpRun.stdout || '').trim().split(/\r?\n/).pop()));
      } else {
        var rpMc = String(rpRun.stdout || '').match(/自测通过（共 (\d+) 格）/);
        if (!rpMc) {
          rpSelfErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' +
            JSON.stringify(String(rpRun.stdout || '').trim().split(/\r?\n/).pop()));
        } else rpCells = Number(rpMc[1]);
      }
      break;
    }
  }
  if (rpSelfErr) {
    bad.push('通路预检的逐格对照没跑成：' + rpSelfErr.message + ' —— 这一格不许因自测红就早退（同 h 族口径）');
  }
  var ROUTE_SELF_MIN_CELLS = 42;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）
  if (rpCells === null && !rpSelfErr) {
    bad.push('通路预检的格数读不出（既没红也没打印那句）—— 单独占一格，不许当 0 格通过');
  } else if (rpCells !== null && rpCells > ROUTE_SELF_MIN_CELLS) {
    bad.push('通路预检的地板比实跑松了 ' + (rpCells - ROUTE_SELF_MIN_CELLS) + ' 格（下限 ' + ROUTE_SELF_MIN_CELLS +
      '，实跑 ' + rpCells + '）—— 钉到实跑，或写明为什么留余量（批次 459 那一族口径）');
  } else if (rpCells !== null && rpCells < ROUTE_SELF_MIN_CELLS) {
    bad.push('通路预检只报了 ' + rpCells + ' 格（下限 ' + ROUTE_SELF_MIN_CELLS + '）—— 有格被删或跳过时「全绿」就没有内容');
  }
  if (src) {
    var rpRequire = (srcWiring.match(/require\('.\/route-probe\.js'\)/g) || []).length;
    var rpRequireFace = (src.match(/require\('.\/route-probe\.js'\)/g) || []).length;
    if (rpRequire !== 1) {
      bad.push('发版脚本里 require 通路预检有 ' + rpRequire + ' 处（应为 1）—— 接线被拆时预检整族静默消失，而裸面 ' +
        rpRequireFace + ' 处说明它只是被注释掉了');
    }
    // 接线位置：预检必须在**第一次联网之前**。只比源码先后，不看注释、不看被注释掉的那一行。
    var rpPushAt = srcWiring.indexOf('async function cmdPush(');
    var rpPrevAt = srcWiring.indexOf('async function cmdPreview(');
    if (rpPushAt < 0 || rpPrevAt < 0) {
      bad.push('读不出 cmdPush/cmdPreview 的函数起点（' + rpPushAt + '/' + rpPrevAt + '）—— 接线先后这一维没法判，单独说话');
    } else {
      var rpPushBody = srcWiring.slice(rpPushAt, rpPrevAt);
      var rpPrevBody = srcWiring.slice(rpPrevAt);
      [['cmdPush', rpPushBody], ['cmdPreview', rpPrevBody]].forEach(function (pair) {
        var callAt = pair[1].indexOf('routeProbe.precheck(');
        var netAt = pair[1].search(/await api\(|await fetch\(/);
        if (callAt < 0) {
          rpBad.push(pair[0] + ' 里没有通路预检 —— 接线被摘掉时，日志又回到那句光秃秃的 Failed to connect');
        } else if (netAt >= 0 && netAt < callAt) {
          rpBad.push(pair[0] + ' 的预检排在第一次联网之后（预检在 ' + callAt + '、联网在 ' + netAt +
            '）—— 排在后面就永远只能事后解释，事前那一句没了');
        } else if (netAt < 0) {
          rpBad.push(pair[0] + ' 里找不到联网那一句 —— 先后没法比，不许读成「预检在前面」');
        }
      });
    }
  }
  if (rpSrc) {
    var rpFace = wiringFace(rpSrc);
    // 代理地址只许从命令行 / git config / 环境变量现读。写死一枚本机端口，就是把临时状态提交成永久事实。
    var rpLoop = (rpFace.match(/127\.0\.0\.1/g) || []).length;
    var rpNamed = (rpFace.match(/proxy\.example/g) || []).length;
    if (rpLoop > 0) {
      bad.push('通路预检源码里有 ' + rpLoop + ' 处回环地址字面量（应为 0）—— 同一枚扫描面在 ' + rpNamed +
        ' 处命中具名占位符，证明这一扫真扫到了东西');
    } else if (rpNamed === 0) {
      bad.push('回环地址是 0 枚，但具名占位符也 0 枚 —— 扫描面本身没证人，0 不能当通过（§5：判据自指）');
    }
    // ⛔ 拦线：预检只打印。判定不许改退出码，也不许自己起进程退出。
    var rpSelfAt = rpFace.indexOf('async function cmdSelftest(');
    var rpExitHits = (rpFace.match(/process\.exit|process\.exitCode/g) || []).length;
    var rpExitOutside = 0;
    if (rpSelfAt < 0) {
      bad.push('读不出 cmdSelftest 的起点 —— 退出码那一维没法分「自测里／自测外」，单独说话');
    } else {
      rpExitOutside = (rpFace.slice(0, rpSelfAt).match(/process\.exit|process\.exitCode/g) || []).length;
      var rpExitInside = rpExitHits - rpExitOutside;
      if (rpExitOutside > 0) {
        bad.push('自测之外还有 ' + rpExitOutside + ' 处动退出码 —— 预检一旦能改退出码，它就从「只打印」变成第二把通道闸');
      }
      if (rpExitInside === 0) {
        bad.push('自测里也一枚退出码都没有（' + rpExitHits + ' 处）—— 整份扫描面是空的，上面的 0 不算证');
      }
    }
    var rpSaid = (rpFace.match(/console\.log\(/g) || []).length;
    if (rpSaid === 0) {
      bad.push('通路预检里一句打印都没有 —— 它不打印时，这一族只剩「读不出」而没人看得见');
    }
  }
  rpBad.forEach(function (m) { bad.push(m); });

  // ---- h. 形状自证：本项自己不许退回「自测红 ⇒ 早退」那一形（队列 #160；口径同第 45/46 项读 check.js 自己）----
  var selfSrc42 = '';
  try {
    selfSrc42 = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8');
  } catch (e) { selfSrc42 = ''; }
  if (!selfSrc42) {
    bad.push('读不回 check.js 自己 —— 「自测红不许早退」这一形此刻量不到，单独说话（§2 #12：不知道 ≠ 没问题）');
  } else {
    var f42 = selfSrc42.indexOf('function checkReleaseRetryBackoff()');
    if (f42 < 0) {
      bad.push('读不出 `checkReleaseRetryBackoff` 的函数起点 —— 早退那一形没法判，不许塌进通过');
    } else {
      // ⚠️ 只割本函数那一段：不封顶就一路读到文件尾，后面几族同名判定块会被当成自己的（队列 #165 K2 抓到）
      var fEnd42 = selfSrc42.indexOf('\nfunction check', f42 + 1);
      var tail42 = selfSrc42.slice(f42, fEnd42 < 0 ? selfSrc42.length : fEnd42);
      var seAt42 = tail42.search(/^  if \(selfErr\) \{$/m);
      if (seAt42 < 0) {
        bad.push('函数里找不到那枚自测红判定块 —— 判据被改名或整块删掉了，形状自证失去证人（不许读成「已经不早退」）');
      } else {
        var seClose42 = tail42.indexOf('\n  }', seAt42);
        if (seClose42 < 0) {
          bad.push('自测红那一块收不了口 —— 读不出就不判，这一格单独占一格');
        } else {
          var seSpan42 = tail42.slice(seAt42, seClose42);
          if (/\breturn\b/.test(seSpan42)) {
            bad.push('自测红那一块里又有 return —— 一红就早退，b～g 六族整轮不跑，「接线被拆」只剩自测那一头能报警而它自己正红着（队列 #160 的成因就是这一形）');
          }
          if (seSpan42.indexOf('bad.push(') < 0) {
            bad.push('自测红那一块不再 bad.push —— 这一格没进那本账，末尾那枚 `if (bad.length)` 收不到它，红因会只剩一句话');
          }
        }
      }
    }
  }

  if (bad.length) {
    fail('发版重试的尺不成立（症状：`api()` 不再重试、把 POST 当幂等、只读闸被"顺手放宽"、preview 的日志读不出 tag 落在哪，或换附件又退回先删旧（下载口会腾空一段），而它照样打印成功）：\n      ' +
      bad.join('\n      ') +
      '\n      改法：修 `tools/github-release.js` 的判据与接线，别改这一项的期望；抖动只重"没答上"，写类永不重发已发出的那一发，换附件先传新再删旧');
    return;
  }

  pass('发版退避重试（' + selfCells + ' 格逐格对照当场真跑过，格数由它自己打印的那一行读回来；' +
    '判据接在 `api()` 两处、发数取自表长、幂等表 ' +
    ((src.match(/var\s+API_IDEMPOTENT_METHODS\s*=\s*\[([^\]]*)\]/) || ['', ''])[1].replace(/['"\s]/g, '')) +
    '（POST 不在其中）；预览 tag 落点 ' + pvCells + ' 格同样当场真跑，且四态判据接在 `cmdPreview()` 身上；' +
    '换附件先后 ' + swCells + ' 格当场真跑，且「传新 → 证到位 → 删旧 → 改名」的次序与三个落点只走 `swapAsset()` 都由源码顺序钉住；' +
    '通路预检 ' + rpCells + ' 格当场真跑，且它接在 cmdPush/cmdPreview 第一次联网之前、只打印不拦线（队列 #308）；' +
    'AGENTS 与 tools/README 登记都在）');
}

// ---------------------------------------------------------------------------
// 第 43 项 —— 指令页上的活指针对账（批次 313，队列 #116）
//
// 现场起因（本轮量回来的，不是推的）：`CHANGELOG.md:35` 被上一轮整行替换顶成了 `:72`，
// `tools/README.md` 另有四处行号指向 AGENTS.md 早已漂掉的行 —— 台账里那种「文件:行号」
// **上面插进一行就错，而错了没有任何东西会红**（表现是下一轮照着错号去搜，搜不到就当"这条没证过"）。
//
// 全书尺按实测否决，没照对端的清单抄：引句回读那把尺 740/1153 **当场假红（64%）**
// 「引句在目标里」22/33（67%）。两发都是一次性只读探针，**脚本没留盘、读数只抄在这里**（指路径会把下一轮引到空文件上）——
// 会误报的守卫和没有守卫一样害人（§5），所以这一项只拦最窄的一族：
// **三页指令面上写给代码文件的裸行号，同行既没有出口句（现读／号不写死／grep -n）也没有历史句（当时／按史实／已作废）**。
// ⚠️ 「越界」那一格今天单独是抓不住这批 bug 的：`docs/manual.html` 有 2277 行，
//    而那三个错号是 753 / 769 / 1022 —— 全在范围内，看着完全"合法"。
// ---------------------------------------------------------------------------
function checkLivePointers() {
  var TOOL = 'audit-live-pointers.js';
  var bad = [];
  var mod = null;
  try {
    mod = require(path.join(__dirname, TOOL));
  } catch (e) {
    bad.push(TOOL + ' 读不出来或 require 失败：' + String((e && e.message) || e) +
      '\n      尺的真源都读不到时不许打印通过（§2 #12：不知道 ≠ 没问题）；这一格不早退，后面的独立判据照跑');
  }

  // ---- a. 逐格对照**当场真跑一次**，格数从它自己打印的那行读回来（不许手抄，同批次 142/151）----
  var cells = null;
  var selfErr = null;
  var selfOut = '';
  for (var attempt = 0; attempt < 2; attempt++) {
    var rr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    selfErr = rr.error || null;
    if (!rr.error || rr.error.code === 'ETIMEDOUT') {   // 只有"起不来"值得重试
      selfOut = String(rr.stdout || '');
      if (rr.status !== 0) {
        selfErr = new Error('退出码 ' + rr.status + '，末行=' +
          JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
      } else {
        var mc = selfOut.match(/自测通过（共 (\d+) 格）/);
        if (!mc) {
          selfErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' +
            JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
        } else cells = Number(mc[1]);
      }
      break;
    }
  }
  // ⚠️ 这一格**不许早退**（队列 #165）：原先那枚 return 让 b～d 三族（真页对账／接线自证／登记面）在自测红的那一轮整轮没跑，
  //    于是「接线被拆」只剩自测那一头能报警 —— 而它自己正红着，等于两头发不出声（形状同第 42 项 h 格）。
  var LIVE_POINTER_SELF_MIN_CELLS = 64;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）；批次 390 起台账档占 ⑬～⑱ 六格，批次 405 起出口句那一维占 ㉙～㊶ 十三格，批次 408 起加负命中证人那四格 ㊷～㊺，批次 423 起加把手两通路那三格 ㊻～㊽，批次 424 起加面宽那两格 ㊾～㊿，批次 425 起加下标与只读名册那两格 51～52，批次 426 起加回写锚撞车名册那一格 53，批次 427 起加 pathspec 排除写法那一格 54（圈号到 ㊿ 用尽，往后用阿拉伯数字），批次 436 起加取证件在场那四格 56～59，批次 483 起加证件**身份**那八格 60～67（裸名形／名字四格／时刻五格／跨批占用／掩码复用／段号读不出／取数层／红自带出口），批次 526 起加**加粗读数在场对账**那七格 68～74（七格落位／位数只削对上侧／独立成词承重／口径分档含现读／掩码复用同一份／段锚在射程＋板读不出／靶子为空会出声）；批次 526 钉到实跑（现读 64）
  if (selfErr) {
    bad.push('活指针的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败 —— 「掩码词真在承重」这句话不能靠上一轮的绿灯续着；这一格不早退，b～d 三族照跑');
  } else if (cells > LIVE_POINTER_SELF_MIN_CELLS) {
    bad.push('活指针的地板比实跑松了 ' + (cells - LIVE_POINTER_SELF_MIN_CELLS) + ' 格（下限 ' + LIVE_POINTER_SELF_MIN_CELLS + '，实跑 ' + cells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
  } else if (cells < LIVE_POINTER_SELF_MIN_CELLS) {
    bad.push('逐格对照只报了 ' + cells + ' 格（下限 ' + LIVE_POINTER_SELF_MIN_CELLS + '）—— 有格被跳过或删掉时，"全绿"这两个字就没有内容');
  }
  // ⚠️ 光看格数不够：把某一格整段删掉再补一句别的，格数照样够。承重的那五族要点名在场 ——
  //    缺任何一族，这把尺就退化成"只拦越界"（而越界今天正好拦不住本轮那批错号）。
  // ⚠️ 自测整份没跑时 `selfOut` 是空的：不许逐格喊「少了这一格」（那是假红因），单独占一格（§2 #12）。
  var LIVE_POINTER_MASKS = ['只剩「实测」', '只留「号不写死」', '历史句摘成', '围栏代码块里那枚',
    '一处指针都扫不到', 'git 读不出', '某一页整个读不到',
    // ⑬～⑱（批次 390／队列 #195）：台账档那六格各钉一手，缺任何一手「只判最新段」就退化成整页扫或整档不扫
    '台账段锚按页认', '历史段那两枚不在里面', '盘上绝对号', '半页认不出', '两页都认不出', '不说明判据在跑',
    // ㉙～㊶（批次 405／队列 #208）：出口句那一维。点名的是**翻译层与豁免表在承重**那几手 ——
    // 缺「逐格落位」则 BRE 的字面括号被读回 JS 分组时没人报；缺「占位豁免是承重」「历史句掩码也承重」
    // 则有人把豁免表加宽成挡箭牌（空分支吞一切）时这把尺空心；缺「字面点」则 `-F` 的 `.` 又被当通配；
    // 缺「CRLF 那一格两边同口径」则有人拿「JS 与 grep 同形」当结论、把 `串\r` 那一支的口径改掉时没人拦。
    '出口句逐格落位', '会红的只有那七格', '占位豁免是承重', '历史句掩码也承重',
    '读法相反', '字面点', 'pool-unknown', '页整个读不回来', '盘上真面', 'CRLF 那一格两边同口径',
    // ㊷～㊺（批次 408／队列 #211）：负命中证人那一族。缺「零证人那一格在承重」则有人把这一格
    // 写成万能豁免（说 0 就一律放过，连「有 12 处」也吞）时没人拦；缺「才算零证人」则窗口写宽，
    // 「命中 10 处」这类正声称会被读成负证人；缺「两面各自算账」则闸内那半被摘掉，闸重新变成零尺；
    // 缺「那句分桶要从行里数」则统计行能拿计数器把 10 枚假话数成「今天仍为 0」—— 台账抄的是这一句。
    '零证人那一格在承重', '才算零证人', '两面各自算账', '那句分桶要从行里数',
    // ㊻～㊽（批次 423／队列 #226）：把手两通路那一维。缺「逐格落位」则三种成因（花括号／单引号／反斜杠
    // 紧跟 `* ? [ { } ( )`）被人合成一格、或整格删掉时没人拦；缺「不吞掉原有判据」则有人把这一格做成
    // `return`（把 hit 那一账吃掉，两本账变一本）；缺「换成字符组／宽点之后」则这一格退化成 presence 尺
    // （摘掉判据也永远绿）；缺「整档扫不出一枚可判把手」则分母归零时那句「没扫到不等于都同义」被静默删掉。
    '把手两通路那一格逐格落位', '不吞掉原有判据', '换成字符组／宽点之后', '整档扫不出一枚可判把手',
    // ㊾／㊿（批次 424／队列 #227）：整页档那一面的**宽度**。缺「面宽那一格逐态落位」则并面逻辑被改成
    // 「一律用地板三页」或「把台账两页也整页判」都没人拦（后者会把历轮旧把手全钉红，逼出一轮改史）；
    // 缺「真盘上那一面确实并到了东西」则名单算空也照样绿 —— 门面那句「会红 0 条」又会被读成全仓干净。
    '面宽那一格逐态落位', '真盘上那一面确实并到了东西',
    // 51（批次 425／队列 #228）：下标那一形。只把地板从 40 抬到 41 不够 —— 摘掉 `solo()` 那行括号守卫
    // 后补一句别的，格数照样够。点名这一头钉的是**方向**：下标不进零断言那一桶，裸零仍进。
    '被一整对括号包住的',
    // 52（批次 425／队列 #228）：历轮台账那一档的**只读名册**。只抬地板抓不到「把名册改成判红」或
    // 「读不回塌成名册 0 枚」这两手 —— 点名这一头要的是**四态各占一格**那句在场（含行内时刻回退）。
    // 批次 426 那一格钉的是「重名锚会不会偷偷变成第四十九项闸」：摘掉那句「⛔ 不进退出码」或让名册去动退出码，都要当场点名。
    '只读名册那一格逐态落位',
    '回写锚撞车名册那一格逐态落位',
    // 54（批次 427／队列 #230）：目标清一色是 git pathspec 排除写法（`:!X`／`:(exclude)X`）的那一格。只抬地板抓不到「把这一族整个豁免掉」那一手 —— 点名要的是**正控在场**：真未跟踪目标照旧告警、真目标加排除写法照旧判 hit、会红与告警全文与不加时逐字相等。
    'pathspec 排除写法那一格逐态落位',
    // 56～59（批次 436／队列 #249）：取证件在场那一维。只抬地板抓不到「六格被压成两态」「段锚失效后退回整页」
    // 这两手 —— 点名要的是**六格各占一格 + 挪进历史段立刻归零 + face 读不出只出声**那三句在场。
    '六格各自落位', '承重而不是挡箭牌', '段锚真在射程上', 'face 读不出只出声不判红',
    // 60～67（批次 483／队列 #294）：证件**身份**那一轴。只抬地板抓不到「把裸名那一形整个不吃」「把名字
    // 四格压成对得上／对不上」「拿 mtime 判红逼人改史」「另起第二份掩码」这四手 —— 点名要的是
    // 裸名进账 + 名字四格 + 时刻五格 + 跨批占用由 mtime 承重 + 掩码复用同一份 + 段号读不出单列
    // + 取数层自证 + 每枚红自带处置出口，那八句都在场。
    '裸名那一形进账', '名字四格各自落位', '时刻轴五格分开', '由 mtime 承重',
    '历史句掩码复用', '段批次号／日期读不出', '取数层那一格', '每一枚红都自带处置出口',
    // 68～74（批次 526／队列 #337）：证人**句段里的加粗读数**那一维。只抬地板抓不到这五手 ——
    // 缺「七格各自落位」则有人把 硬／薄／嵌／口径／掩码／裸说 压成「对上／没对上」两态（§2 #12 的机器版，
    // 且第一发就真犯过：分类成 miss-masked 的枚数没人记账，读数从 7 枚悄悄缩成 6 枚）；
    // 缺「位数只削弱对上那一侧」则 `**0**` 这类一位数被豁免，本维立案那枚硬伤当场消失；
    // 缺「独立成词在承重」则 `**182**` 靠证人里的 `201820` 也算对上；
    // 缺「板认不出」则交接板换了表形时整段没量还照样绿；缺「靶子为空那一格会出声」则尺退化成不判任何东西。
    '七格各自落位（⛔ 压成两态）', '位数只削弱**对上**那一侧', '「独立成词」在承重',
    '把「只报」与「会红」切开', '本维不起第二份', '板认不出', '靶子为空那一格会出声'];
  if (!selfErr) {
    LIVE_POINTER_MASKS.forEach(function (needle) {
      if (selfOut.indexOf(needle) < 0) {
        bad.push('自测里少了「' + needle + '」那一格 —— 该格被删后，"掩码词表掺进『实测』／围栏被算进判据／' +
          '正则哑了还打印通过／三态压成两态"都不会再有人证');
      }
    });
  } else {
    bad.push('自测输出读不出 —— 掩码词那 ' + LIVE_POINTER_MASKS.length + ' 格此刻没有证人，单独占一格，不许读成「都在」');
  }

  // ---- b. 真页当场对账（不许只信工具的退出码：这一格要拿到识别数，防止"扫不到所以绿"）----
  // ⚠️ 面宽走真源那份 `docFace()`，⛔ 不许在这接线处另抄一页名册：抄了就有两份名单，谁漏了没人知道（批次 424）。
  var res = null;
  var ptrFace = null;
  if (mod) {
    try {
      if (typeof mod.docFace !== 'function') {
        bad.push('`docFace` 读不回来 —— 整页档那一面的名单算不出，第 43 项只能退回地板三页，'
          + '「两面会红 0 条」又会被读成全仓文档都判过（批次 424 那一族）');
      } else {
        ptrFace = mod.docFace();
        res = mod.auditFiles({
          pages: mod.readRealPages(ptrFace.list),
          pageList: ptrFace.list,
          lineCountOf: mod.lineCountFromDisk,
          trackedOf: mod.trackedFromGit
        });
      }
    } catch (e) {
      bad.push('真页对账自己抛了：' + String((e && e.message) || e) + ' —— 抛掉不等于没问题');
    }
  } else {
    bad.push("活指针真页对账读不出 —— 真源不在手，这一族没有证人，其他独立判据照跑");
  }
  if (res) {
    if (!res.ok) {
      bad.push('活指针面（地板 ' + mod.PAGES.length + ' 页 ∪ 文档页，共 ' + (ptrFace ? ptrFace.list.length : mod.PAGES.length) + ' 页）有 ' + res.problems.length + ' 条不成：\n      ' +
        res.problems.join('\n      ') +
        '\n      改法是**把指针写成出口句或历史句**（`grep -n <真名> <文件>` 现读），不是放宽掩码词表');
    }
    res.warnings.forEach(function (w) { warn('活指针（只告警不红）：' + w); });
  // 面宽必须落在**工具真扫的那一面**上：接线处只改 pages 不传 pageList 时，真源会静默 `|| PAGES` 退回地板三页
  // —— 面被换掉而读数照样绿，正是 §5「断言"绿"有两种」那一族（批次 424／队列 #227）。
  if (res && ptrFace) {
    var facePrint = (res.stats.join(' ').match(/扫 (\d+)\/(\d+) 页/) || [])[2];
    if (facePrint === undefined) {
      bad.push('活指针面没印「扫 N/M 页」那一行 —— 面宽此刻没有证人，不许读成「面就是 docFace 给的那些页」');
    } else if (Number(facePrint) !== ptrFace.list.length) {
      bad.push('工具实际扫了 ' + facePrint + ' 页，而 `docFace` 给的是 ' + ptrFace.list.length
        + ' 页 —— 接线处漏传 `pageList` 会静默退回地板，覆盖面又变回那三页');
    }
    if (!(ptrFace.list.length > mod.PAGES.length)) {
      bad.push('面宽只有地板 ' + mod.PAGES.length + ' 页 —— 文档页根本没并进来（`docFace` 被摘掉或接线换成假名册），'
        + '「两面会红 0 条」又会被读成全仓文档都判过（批次 424／队列 #227）');
    }
    if (ptrFace.list.indexOf('CHANGELOG.md') >= 0 || ptrFace.list.indexOf('HANDOVER.md') >= 0) {
      bad.push('两本台账被并进了整页面 —— 历轮「当时的账」会被当场钉红（批次 424 实测整页判会红 24 条），'
        + '那条路只能靠改史变绿，台账那两页只许走「最新那一批的段」那一档');
    }
  } else if (res && !ptrFace) {
    bad.push('面宽算不出而有读数 —— 这一轮的覆盖面没有证人，单独占一格');
  }
    // 识别数掉到 0 而工具没报卫生红 = 两把尺互相替对方兜着（§5「断言"绿"有两种」同族）
    if (res.ptrs.length === 0 && !res.problems.some(function (p) { return /一枚.*都没认出来|扫不到/.test(p); })) {
      bad.push('真页识别到 0 枚指针，而卫生那一格却没红 —— 说明形状被整体改写，这把尺从此扫不到东西（§2 #21）');
    }
  }

  // ---- b2. 出口句那一维（批次 405／队列 #208）：同一张面上，`grep -n …` 那句本身还认不认得回东西 ----
  // ⚠️ 这一族与 a～d **各自独立**：指针没写死 ≠ 指路的那句命令还跑得通。判据只有一份 ——
  //    红因、格子、面全在 `tools/audit-live-pointers.js` 的 `auditExits` 里，本处只点名「必须在场」。
  var exRes = null;
  if (mod && typeof mod.auditExitFaces === 'function') {
    try {
      exRes = mod.auditExitFaces();
    } catch (e) {
      bad.push('出口句对账自己抛了：' + String((e && e.message) || e) + ' —— 抛掉不等于没问题');
    }
  } else {
    bad.push('出口句那一维读不出真源 —— 第 43 项只剩「行号没写死」这一半，另一件事此刻没有证人（单独占一格，不许塌进通过）');
  }
  if (exRes) {
    ['whole', 'led'].forEach(function (k) {
      var f = exRes[k];
      if (!f) { bad.push('出口句 ' + k + ' 档没有读数 —— 读不出不等于干净'); return; }
      if (!f.ok) {
        bad.push('出口句' + (k === 'whole' ? '（整页档）' : '（台账最新段）') + '有 ' + f.problems.length +
          ' 条不成：\n      ' + f.problems.join('\n      ') +
          '\n      改法是**把那句命令改到能跑通，或明写成历史句**，不是放宽翻译层与占位词表');
      }
      f.warnings.forEach(function (w) { warn('出口句（只告警不红）：' + w); });
    });
    // 空尺闸：整页档一枚 grep 都没认出来（卫生格会红，但红因被吞时这一发还在）＝形状被整体改写（§2 #21）
    if (!exRes.whole || exRes.whole.exits.length === 0) {
      bad.push('出口句整页档识别到 0 枚 —— 面还在，尺却扫不到东西，这一格不能算绿');
    } else if (!(exRes.whole.cells.hit > 0)) {
      bad.push('出口句整页档识别 ' + exRes.whole.exits.length + ' 枚却没有一枚 hit —— 翻译层此刻只会说「没有」，' +
        '那是假绿方向最坏的一支（BRE 的字面括号若被读成 JS 分组，全部死句都会被这样吞掉）');
    }
  }

  // ---- b3. 取证件名那一维（批次 436／队列 #249）：台账最新段点名的 `.workbuddy/` 件必须还在盘上 ----
  //    与 a～b2 **各自独立**：指针没写死 ≠ 指路那句跑得通 ≠ 段里点名的取证件还在。
  //    射程为什么只能这么窄（假红面实测 `.workbuddy/t436-probe2-1fd1c8df.log`）：整档扫到 81 枚悬空，
  //    **全在历史段**、0 枚能归因到 435 那次清理、0 枚呈错名形（件名批次号没有一枚超过该页已记录的最大批次）——
  //    而 §4 收尾清单本来就要求「没留下临时文件、探测脚本」，历史段点名一枚已按规矩删掉的件**是合规的**。
  //    段锚与 `auditLedger` 共用同一份（§2 #18：同一件事先收敛成一种写法），不另起第二把方向尺。
  var evRes43 = null;
  if (mod && typeof mod.auditEvidence === 'function') {
    try {
      evRes43 = mod.auditEvidence({});
    } catch (e) {
      bad.push('取证件在场对账自己抛了：' + String((e && e.message) || e) + ' —— 抛掉不等于没问题');
    }
  } else {
    bad.push('取证件那一维读不出真源 —— 第 43 项此刻只剩「行号没写死」与「出口句」两半，第三件事没有证人（单独占一格，不许塌进通过）');
  }
  if (evRes43) {
    if (!evRes43.ok) {
      bad.push('台账最新段点名的 `.workbuddy/` 取证件有 ' + evRes43.gone.length + ' 枚不在盘上：\n      ' +
        evRes43.gone.map(function (g) { return g.page + ':' + g.line + ' → .workbuddy/' + g.name; }).join('\n      ') +
        '\n      改法是**要么把那枚留在盘上（`npm run clean:workbuddy:dry` 的引用面认得它），要么把那句改成不点名**，不是放宽段锚与那六格');
    }
    evRes43.warnings.forEach(function (w) { warn('取证件（只告警不红）：' + w); });
    // 空心绿闸：两页判到了段而一枚点名都扫不到 = 形状被整体改写；一页都没判到却报绿 = 段锚整族失效（§2 #21）
    if (evRes43.sections.length && !evRes43.sum.tokens) {
      bad.push('取证件档判了 ' + evRes43.sections.length + ' 页却一枚 `.workbuddy/` 点名都没扫到 —— 面还在、尺扫不到东西，'
        + '这一格不能算绿（前缀被改名／段锚漂走都会是这个形状，§5 空心绿那一格）');
    } else if (!evRes43.sections.length && evRes43.ok) {
      bad.push('取证件档一页都没判到而它报绿 —— 段锚失效时的形状，单独红');
    }
  }

  // ---- b4. 加粗读数在场对账（批次 526／队列 #337）----
  // 台账写「证人 `x.txt`，读数 **N**」时那枚 N 常常压根不在 x 里。三族在册尺都不比这件事
  // （号没写死／出口句跑得通／件名在不在盘），而登记腿那两枚硬伤都躺在「套件全绿」的那一轮里。
  var bnRes43 = null;
  if (mod && typeof mod.boldNumberFace === 'function') {
    try {
      bnRes43 = mod.boldNumberFace({});
    } catch (e) {
      bad.push('加粗读数对账自己抛了：' + String((e && e.message) || e) + ' —— 抛掉不等于没问题');
    }
  } else {
    bad.push('加粗读数那一维读不出真源 —— 第 43 项此刻只剩「行号没写死」「出口句」「取证件」三半，第四件事没有证人（单独占一格，不许塌进通过）');
  }
  if (bnRes43) {
    if (!bnRes43.ok) {
      bad.push('本轮面里有 ' + bnRes43.sum.missBare + ' 枚加粗读数在它点名的证人字面里独立成词扫不到，句子里既没写取数口径也不是历史句：\n      ' +
        bnRes43.problems.join('\n      ') +
        '\n      ⛔ 改法不许是「把证人名删掉灭红」，也不许放宽位数那一档或那两张口径表 —— 那是把出处换成没有出处');
    }
    bnRes43.warnings.forEach(function (w) { warn('加粗读数（只告警不红）：' + w); });
    // 空心绿闸：判到了档而一枚证人件名都扫不到 = 形状被整体改写；一档都没判到却报绿 = 接缝整族失效（§2 #21）
    if (bnRes43.scopes.length && !bnRes43.sum.names) {
      bad.push('加粗读数档判了 ' + bnRes43.scopes.length + ' 档却一枚 `.workbuddy/` 件名都没扫到 —— 面还在、尺扫不到东西，'
        + '这一格不能算绿（前缀被改名／段锚漂走都会是这个形状，§5 空心绿那一格）');
    } else if (!bnRes43.scopes.length && bnRes43.ok) {
      bad.push('加粗读数档一档都没判到而它报绿 —— 接缝失效时的形状，单独红');
    }
  }

  // ---- c. 判据真接在 check.js 身上（删了调用点，函数留着照样"全绿"）----
  var selfSrc = '';
  try {
    selfSrc = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8');
  } catch (e) { selfSrc = ''; }
  var selfWiring = wiringFace(selfSrc);   // 队列 #287：定义锚／执行段锚／委托锚都只问有效行
  if (!selfSrc) {
    bad.push('读不回 check.js 自己 —— 这一项接没接线量不到，单独说话（不许塌进通过）');
  } else {
    // ⚠️ 这一格割的是**执行段**那一发，不是"全文件出现几次"。
    //    旧口径数 `match(/名字/g).length < 2`，而这个函数名在本文件里天然出现 5 次
    //    （定义、a/b/c 格自己的正则与消息、执行段调用）—— 把执行段那行删掉照样 ≥2，
    //    于是它**永远抓不住自己声明的那个症状**（§5「断言"绿"有两种：走到了、和根本没走到那一层」）。
    //    锚点写法同 checkScratchDirHygiene：带**真换行前缀**只匹配顶格那一发调用 ——
    //    本文件源码里那份引号文本在 raw 字节里是反斜杠 + n，不是换行，所以不会自指命中。
    //    ⚠️ 边界（说清才不算又一把空尺）：这一格只拦「调用点被搬走／缩进／改名」那一族 ——
    //    **整行删掉时本函数压根不跑**，那一族由「自检 N 项」那把尺兜（它数执行段里的 `checkXxx(` 调用，
    //    与 HANDOVER 承诺的项数比）。两族各有一刀反向验证，谁都不许替谁说话。
    var execAt43 = selfWiring.indexOf("console.log('\\nOmitone 工程自检");
    if (execAt43 < 0) {
      bad.push('读不出 check.js 的执行段锚点 —— 接没接线量不到，单独说话（不许塌进通过，也不许塌进"没接线"）');
    } else {
      // ⚠️ 定义那一支**必须按行首锚**，不能写成裸 indexOf：原先那一句正是 `indexOf('function …(')`，
      //    而**被搜的字面串躺在搜它的那两行里**（正则 + 消息各一份），于是把定义改名成
      //    `var … = function ()` 之后它照样 ≥0 —— 是一条恒绿的空尺。批次 313 的 K3c 照这个形状注入，
      //    红 0 条才把它逮住（§5「自述 0 处的那句话自己就带着那个 needle」的反面同族）。
      //    消息与注释里也不许原样抄那一整句字面量，否则这一族在**本行**又自指一次。
      if (!/^function checkLivePointers\(\) \{/m.test(selfWiring)) {
        bad.push('check.js 行首没有 `function checkLivePointers` 这个定义，可它正在跑 —— 名字或写法被改过' +
          '（声明行被改名／缩进／挪进条件里），台账里那条「第 43 项」指的实现已经不叫这个名' +
          '（定义与调用各占一格，压成一格就分不清是谁动了）');
      }
      if (selfWiring.slice(execAt43).indexOf('\ncheckLivePointers();') < 0) {
        bad.push('执行段里没有**顶格**那一发 `checkLivePointers();` —— 调用点被搬进条件里／缩进了／改名了，' +
          '这一项要么不跑要么看人脸色才跑，而输出里连一句"跳过"都没有（整行删掉那一族由「自检 N 项」那把尺拦）');
      }
      // 出口句那一维的调用点单独割一格（批次 405／队列 #208）：它挂在第 43 项身上，删掉之后
      // 「30 格自测照样全绿、真页对账照样绿」—— 那一整维就地失效而没人出声。
      // ⚠️ 锚写成**转义正则**而不是字面串：字面串躺在这两行里，删掉调用点后 indexOf 仍会命中自己那条消息（§5 自指空尺）。
      var exCall43 = /exRes\s*=\s*mod\.auditExitFaces\(\);/;
      if (!exCall43.test(selfWiring)) {
        bad.push('check.js 里找不到出口句那一维的调用点（`auditExitFaces` 被改名／挪走／整块删了）—— ' +
          '第 43 项此刻只剩「行号没写死」那一半，而自测 30 格照样全绿：判据在库里跑，闸却没接');
      }
      if (!/if \(mod && typeof mod\.auditExitFaces === 'function'\)/.test(selfWiring)) {
        bad.push('出口句那一维的「读不出真源单独占一格」那一手不在了 —— 真源缺失时它会静悄悄变成绿（§2 #12）');
      }
      // 取证件那一维同理（批次 436／队列 #249）：锚写成转义正则，⛔ 不许把字面串躺在自己那两行里（§5 自指空尺）
      if (!/evRes43\s*=\s*mod\.auditEvidence\(\{\}\);/.test(selfWiring)) {
        bad.push('check.js 里找不到取证件那一维的调用点（`auditEvidence` 被改名／挪走／整块删了）—— ' +
          '第 43 项此刻又只剩前两半，而自测 49 格照样全绿：判据在库里跑，闸却没接');
      }
      if (!/if \(mod && typeof mod\.auditEvidence === 'function'\)/.test(selfWiring)) {
        bad.push('取证件那一维的「读不出真源单独占一格」那一手不在了 —— 真源缺失时它会静悄悄变成绿（§2 #12）');
      }
      // 加粗读数那一维同理（批次 526／队列 #337）：锚写成转义正则，⛔ 不许把字面串躺在自己那两行里（§5 自指空尺）
      if (!/bnRes43\s*=\s*mod\.boldNumberFace\(\{\}\);/.test(selfWiring)) {
        bad.push('check.js 里找不到加粗读数那一维的调用点（`boldNumberFace` 被改名／挪走／整块删了）—— ' +
          '第 43 项此刻又只剩前三半，而自测 64 格照样全绿：判据在库里跑，闸却没接');
      }
      if (!/if \(mod && typeof mod\.boldNumberFace === 'function'\)/.test(selfWiring)) {
        bad.push('加粗读数那一维的「读不出真源单独占一格」那一手不在了 —— 真源缺失时它会静悄悄变成绿（§2 #12）');
      }
    }
  }

  // ---- d. 登记面：AGENTS 指到尺，tools/README 登记第 43 项 ----
  var agentsText = '';
  try { agentsText = fs.readFileSync(path.join(__dirname, '..', 'AGENTS.md'), 'utf8'); } catch (e) { agentsText = ''; }
  if (!agentsText) bad.push('AGENTS.md 读不出来 —— 登记面读不出单独红，不许塌进通过');
  else {
    var ptLines = agentsText.split(/\r?\n/).filter(function (l) {
      return l.indexOf('指针') >= 0 && /行号/.test(l);
    });
    if (!ptLines.length) bad.push('AGENTS.md 没有一处把「指针」与「行号」写在一起 —— 只立尺不讲规矩，下一轮照样手抄行号');
    else if (!ptLines.some(function (l) { return l.indexOf('audit-live-pointers.js') >= 0 || l.indexOf('第 43 项') >= 0; })) {
      bad.push('AGENTS.md 那句指针规矩没指到出口（`audit-live-pointers.js` 或「第 43 项」）—— 只讲道理不指尺，等于没有尺');
    }
  }
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红');
  else if (toolsReadme.indexOf('audit-live-pointers.js') < 0) bad.push('tools/README.md 没登记 `audit-live-pointers.js` 这把尺');
  else if (toolsReadme.indexOf('第 43 项') < 0) bad.push('tools/README.md 没把「第 43 项」与活指针对账写在一起 —— 只在表里露过脸不算登记（口径同第 41 项 e 格）');

  // ---- e. 形状自证：本项自己不许退回「自测红 ⇒ 早退」那一形（队列 #165；口径同第 42 项 h 格读 check.js 自己）----
  var selfSrc43 = '';
  try {
    selfSrc43 = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8');
  } catch (e) { selfSrc43 = ''; }
  if (!selfSrc43) {
    bad.push('读不回 check.js 自己 —— 「自测红不许早退」这一形此刻量不到，单独说话（§2 #12：不知道 ≠ 没问题）');
  } else {
    var f43 = selfSrc43.indexOf('function checkLivePointers()');
    if (f43 < 0) {
      bad.push('读不出 `checkLivePointers` 的函数起点 —— 早退那一形没法判，不许塌进通过');
    } else {
      // ⚠️ 只割本函数那一段（口径同第 42 项 h 格；不封顶会读到后面几族的判定块）
      var fEnd43 = selfSrc43.indexOf('\nfunction check', f43 + 1);
      var tail43 = selfSrc43.slice(f43, fEnd43 < 0 ? selfSrc43.length : fEnd43);
      var seAt43 = tail43.search(/^  if \(selfErr\) \{$/m);
      if (seAt43 < 0) {
        bad.push('函数里找不到那枚自测红判定块 —— 判据被改名或整块删掉了，形状自证失去证人（不许读成「已经不早退」）');
      } else {
        var seClose43 = tail43.indexOf('\n  }', seAt43);
        if (seClose43 < 0) {
          bad.push('自测红那一块收不了口 —— 读不出就不判，这一格单独占一格');
        } else {
          var seSpan43 = tail43.slice(seAt43, seClose43);
          if (/\breturn\b/.test(seSpan43)) {
            bad.push('自测红那一块里又有 return —— 一红就早退，真页对账／接线自证／登记面整轮不跑，「接线被拆」只剩自测那一头能报警而它自己正红着（队列 #165 的成因就是这一形）');
          }
          if (seSpan43.indexOf('bad.push(') < 0) {
            bad.push('自测红那一块不再 bad.push —— 这一格没进那本账，末尾那枚 `if (bad.length)` 收不到它，红因会只剩一句话');
          }
        }
      }
    }
  }
  // ---- f. 台账档（批次 390 / 队列 #195）：只判「最新那一批的段」，历史段一枚都不判 ----
  //    量过的假红面写在真源头注与 tools/README：整页扫是 CHANGELOG 164 枚／HANDOVER 60 枚写死，
  //    那全是"历轮当时的账"（§4 末 append-only 不许回改），抓红它只能靠改史；只判最新那一段当天 0 红
  //    —— 所以扩面的形状只能是"那一段"，不是"整页"，也不是"不扩"。
  //    ⚠️ 边界（说清才不算又一把空尺）：**这一格自己被删时没有证人** —— 它就是自己的证人，
  //    a～e 五格同此。跨文件那一层由 `LIVE_POINTER_MASKS` 里 ⑬～⑱ 那六枚 needle 兜：
  //    把工具里的台账格删掉，本项当场红；把本格删掉，只有下一轮读台账的人会发现少了一档。
  var led = null;
  var ledNote = '台账档没跑（真源读不出）';
  if (mod) {
    try {
      led = mod.auditLedger({ lineCountOf: mod.lineCountFromDisk, trackedOf: mod.trackedFromGit });
    } catch (e) {
      bad.push('台账档对账自己抛了：' + String((e && e.message) || e) + ' —— 抛掉不等于没问题');
    }
  }
  if (led) {
    if (!led.ok) {
      bad.push('台账「最新那一批的段」里有 ' + led.problems.length + ' 条不成：\n      '
        + led.problems.join('\n      ')
        + '\n      改法是**在本轮那一段里把号写成出口句或历史句**（`grep -n <真名> <文件>` 现读），'
        + '不是回改历史段（§4 末：台账 append-only），也不是放宽掩码词表迁就它');
    }
    led.warnings.forEach(function (w) { warn('活指针·台账档（只告警不红）：' + w); });
    // ⚠️ 段题与行号区间一定要印出来：「最新那一段」是按盘上段序认的，段序一旦反过来就认错落点，
    //    而格数照样够、闸门照样绿 —— 那一眼是判据的一部分（§2 #12：看不见不等于对）。
    ledNote = '台账档 ' + led.sections.length + ' 页认到段（'
      + led.sections.map(function (s) {
          return s.page + '「' + s.title.slice(0, 14) + '」行 ' + s.from + '…' + s.to;
        }).join(' / ') + '，识别 ' + led.ptrs.length + ' 枚）';
  } else {
    bad.push('台账档对账没跑成 —— 台账那一档今天一个证人都没有，不许读成「台账里没有写死的号」（§2 #12）');
  }

  assertEarlyExitShape(bad, selfSrc43, 'checkLivePointers', /^  \} catch \(e\) \{([\s\S]*?)^  \}/m, '活指针顶部真源', true);
  if (bad.length) {
    fail('活指针对账不成立（症状：台账里的 `文件:行号` 上面插了一行就漂，而漂了没有任何东西会红）：\n      ' +
      bad.join('\n      ') +
      '\n      改法：把漂的号改成出口句（`grep -n <真名> <文件>` 现读）或写成历史句（当时／按史实），别改掩码词表迁就它');
    return;
  }

  // 门面把两件事都写清楚：这一项现在量「号没写死」**和**「指路那句今天还跑得通」—— 只印前一件事，
  // 后者烂在盘上时绿线看起来和没这一维时一模一样（§5「走到了 vs 根本没走到那一层」同族）。
  var exNote = '出口句面读不出';
  if (exRes) {
    exNote = '出口句 整页档认回 ' + ((exRes.whole && exRes.whole.cells.hit) || 0) + ' 枚／台账最新段认回 ' +
      ((exRes.led && exRes.led.cells.hit) || 0) + ' 枚，两档合计会红 ' + exRes.problems.length + ' 条';
  }
  var evNote43 = '取证件面读不出';
  if (evRes43) {
    evNote43 = '取证件 最新段点名 ' + evRes43.sum.tokens + ' 枚（在场 ' + evRes43.sum.present +
      '／目录 ' + evRes43.sum.dir + '／泛指 ' + evRes43.sum.glob + '／约定 ' + evRes43.sum.convention +
      '／读不出 ' + evRes43.sum.unreadable + '／无证人 ' + evRes43.sum.unverifiable + '／不在盘 ' + evRes43.gone.length +
      '），取证面 ' + evRes43.faceState + '、会红 ' + evRes43.problems.length + ' 条';
  }
  var bnNote43 = '加粗读数面读不出';
  if (bnRes43) {
    bnNote43 = '加粗读数 本轮面可比对 ' + bnRes43.sum.checked + ' 枚（硬对上 ' + bnRes43.sum.hard +
      '／薄对上(1 位数) ' + bnRes43.sum.thin + '／嵌在长数字里 ' + bnRes43.sum.embedded +
      '／0 命中有口径 ' + bnRes43.sum.missKou + '／0 命中历史句 ' + bnRes43.sum.missMask +
      '／0 命中裸说 ' + bnRes43.sum.missBare + '），件名 ' + bnRes43.sum.names + ' 枚（在盘 ' + bnRes43.sum.live +
      '／不在盘 ' + bnRes43.sum.absent + '），判了 ' + bnRes43.scopes.length + ' 档、会红 ' + bnRes43.problems.length + ' 条';
  }
  pass('指令页活指针对账（' + cells + ' 格逐格对照当场真跑过，格数由它自己打印的那一行读回来；' +
    '真页 ' + (res ? res.stats.join('，') : '读不出') + (ptrFace ? '／面宽 ' + ptrFace.list.length + ' 页（' + ptrFace.state + '）' : '／面宽读不出') + '；' + ledNote + '；' + exNote + '；' + evNote43 + '；' + bnNote43 + '；判据接在 check.js 执行段；' +
    'AGENTS 与 tools/README 登记都在）');
}

// ---------------------------------------------------------------------------
// 第 44 项 —— 令牌口径跨页对账（批次 328，队列 #120）
//
// 现场起因（不是推的）：批次 314 量到 `tools/README.md` 写着「用完**立刻 revoke 并删掉**，
// 它不该长期留在磁盘上；顺序是"发版 → 核验远端 → 再删令牌"」，而用户 2026-11-21 已把口径改成
// 「一个月有效期内每轮直接复用、不许催 revoke、不许主动删那份文件」。那句话不报错、不留日志，
// 只会让下一轮照着**删掉自己的令牌**，然后 Release 与附件发不出去（§7.5 记的那次真实翻车同族）。
//
// 两族判据都量过才选的：禁句 + 行级掩码阶梯 553 → 13 → 5 → 3 → 1，最后那 1 行是
// `HANDOVER.md:906` 的一句**真话**，而 motivating 那句违纪原话在 L2／L4 各被同行那句免责话拦掉 ——
// 假红 1、真阳性 0（命令句与免责句躺在同一行，行级掩码天生分不开）。
// 反向极性（**谈清理的那一页必须同时写着现行口径**）复量：干净树 3 页谈清理、缺 0 页，
// 314 改前那一版缺 1 页且点名的正是 `tools/README.md` —— 假红 0、真阳性 1，两格都过才立尺。
// 探针为一次性只读件（`.workbuddy/probe120*-1fd1c8df.js`），读数只抄在这里。
// ---------------------------------------------------------------------------
function checkTokenPolicy() {
  var TOOL = 'audit-token-policy.js';
  var bad = [];
  var mod = null;
  try {
    mod = require(path.join(__dirname, TOOL));
  } catch (e) {
    bad.push(TOOL + ' 读不出来或 require 失败：' + String((e && e.message) || e) +
      '\n      尺的真源都读不到时不许打印通过（§2 #12：不知道 ≠ 没问题）；这一格不早退，后面的独立判据照跑');
  }

  // ---- a. 逐格对照当场真跑，格数从它自己打印那行读回来（不许手抄，同批次 142/151）----
  var cells = null;
  var selfErr = null;
  var selfOut = '';
  for (var attempt = 0; attempt < 2; attempt++) {
    var rr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    selfErr = rr.error || null;
    if (!rr.error || rr.error.code === 'ETIMEDOUT') {   // 只有"起不来"值得重试
      selfOut = String(rr.stdout || '');
      if (rr.status !== 0) {
        selfErr = new Error('退出码 ' + rr.status + '，末行=' +
          JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
      } else {
        var mc = selfOut.match(/自测通过（共 (\d+) 格）/);
        if (!mc) {
          selfErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' +
            JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
        } else cells = Number(mc[1]);
      }
      break;
    }
  }
  // ⚠️ 这一格**不许早退**（队列 #165）：原先那枚 return 让 b～d 三族（真页对账／接线自证／登记面）在自测红的那一轮整轮没跑，
  //    于是「豁免名单被整格删掉」只剩自测那一头能报警 —— 而它自己正红着，等于两头发不出声（形状同第 42 项 h 格）。
  var TOKEN_POLICY_SELF_MIN_CELLS = 13;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）
  if (selfErr) {
    bad.push('令牌口径的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败 —— 「豁免名单真在承重」这句话不能靠上一轮的绿灯续着；这一格不早退，b～d 三族照跑');
  } else if (cells > TOKEN_POLICY_SELF_MIN_CELLS) {
    bad.push('令牌口径的地板比实跑松了 ' + (cells - TOKEN_POLICY_SELF_MIN_CELLS) + ' 格（下限 ' + TOKEN_POLICY_SELF_MIN_CELLS + '，实跑 ' + cells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
  } else if (cells < TOKEN_POLICY_SELF_MIN_CELLS) {
    bad.push('逐格对照只报了 ' + cells + ' 格（下限 ' + TOKEN_POLICY_SELF_MIN_CELLS + '）—— 有格被跳过或删掉时，"全绿"这两个字就没有内容');
  }
  // ⚠️ 格数够不等于各格都在：删掉「台账豁免」那一格，这把尺就会去判台账违纪；
  //    删掉「只谈令牌不谈清理」那一格，射程被放宽成"满仓令牌句都算"也不会红。要点名在场。
  //    ① 也要点名（队列 #120 这一轮的反向验证量到的缺口，批次 328）：只装下限 12 时，十三格里删掉任何**一格**
  //    都还剩 12 格、下限不红 —— 于是「干净夹具必须 0 红」那一格被整格删掉，闸门照样打印通过。
  // ⚠️ 自测整份没跑时 `selfOut` 是空的：不许逐格喊「少了这一格」（那是假红因），单独占一格（§2 #12）。
  var TOKEN_POLICY_MASKS = ['干净夹具', '把口径那一行整行摘掉', '只谈令牌不谈清理', '主语不是令牌', '每一型各造一页都认',
    '分处两页', '一处都没扫到', '某一页列在面上却整个读不到', '面本身读不出',
    '台账豁免真生效', '同一份内容搬到非豁免页', '真历史阳性', '本尺自己豁免'];
  if (!selfErr) {
    TOKEN_POLICY_MASKS.forEach(function (needle) {
      if (selfOut.indexOf(needle) < 0) {
        bad.push('自测里少了「' + needle + '」那一格 —— 该格被删后，"射程被放宽／豁免名单失效／' +
          '判据退化成全仓配对／三态压成两态"都不会再有人证');
      }
    });
  } else {
    bad.push('自测输出读不出 —— 掩码词那 ' + TOKEN_POLICY_MASKS.length + ' 格此刻没有证人，单独占一格，不许读成「都在」');
  }

  // ---- b. 真页当场对账（不许只信工具退出码：这一格要拿到识别数，防"扫不到所以绿"）----
  var res = null;
  if (mod) {
    try {
      res = mod.auditPages({ pages: mod.readRealPages() });
    } catch (e) {
      bad.push('真页对账自己抛了：' + String((e && e.message) || e) + ' —— 抛掉不等于没问题');
    }
  } else {
    bad.push("令牌真页对账读不出 —— 真源不在手，这一族没有证人，其他独立判据照跑");
  }
  if (res) {
    if (!res.ok) {
      bad.push('令牌口径面有 ' + res.problems.length + ' 条不成：\n      ' +
        res.problems.join('\n      ') +
        '\n      改法是**把那一页的现行口径写清楚**（有效期内直接复用／不许催 revoke／不许主动删那份文件），' +
        '或把旧话写成历史句（当时／按史实／已作废），不是放宽那三张表');
    }
    res.warnings.forEach(function (w) { warn('令牌口径（只告警不红）：' + w); });
    // 谈清理掉到 0 页而卫生格没红 = 两把尺互相替对方兜着（§5「断言"绿"有两种」同族）
    if (res.talking.length === 0 && !res.problems.some(function (p) { return /一页都没谈|一处都没扫到/.test(p); })) {
      bad.push('真面识别到 0 页谈令牌清理，可卫生那一格却没红 —— 说明形状被整体改写，这把尺从此扫不到东西（§2 #21）');
    }
  }

  // ---- c. 判据真接在 check.js 身上（删了调用点，函数留着照样"全绿"）----
  var selfSrc = '';
  try {
    selfSrc = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8');
  } catch (e) { selfSrc = ''; }
  var selfWiring = wiringFace(selfSrc);   // 队列 #287：定义锚／执行段锚／委托锚都只问有效行
  if (!selfSrc) {
    bad.push('读不回 check.js 自己 —— 这一项接没接线量不到，单独说话（不许塌进通过）');
  } else {
    // ⚠️ 割的是**执行段**那一发，不是"全文件出现几次"；锚点写法与口径同第 43 项 c 格
    //    （整行删掉这一发时本函数压根不跑，那一族由「自检 N 项」那把尺兜）。
    var execAt44 = selfWiring.indexOf("console.log('\\nOmitone 工程自检");
    if (execAt44 < 0) {
      bad.push('读不出 check.js 的执行段锚点 —— 接没接线量不到，单独说话（不许塌进通过，也不许塌进"没接线"）');
    } else {
      // ⚠️ 定义那一支按**行首锚**（裸 indexOf 是自指空尺，口径同第 43 项 c 格那条注释）。
      if (!/^function checkTokenPolicy\(\) \{/m.test(selfWiring)) {
        bad.push('check.js 行首没有 `function checkTokenPolicy` 这个定义，可它正在跑 —— 名字或写法被改过' +
          '（声明行被改名／缩进／挪进条件里），台账里那条「第 44 项」指的实现已经不叫这个名');
      }
      if (selfWiring.slice(execAt44).indexOf('\ncheckTokenPolicy();') < 0) {
        bad.push('执行段里没有**顶格**那一发 `checkTokenPolicy();` —— 调用点被搬进条件里／缩进了／改名了，' +
          '这一项要么不跑要么看人脸色才跑，而输出里连一句"跳过"都没有');
      }
    }
  }

  // ---- d. 登记面：AGENTS 把规矩指到尺，tools/README 登记第 44 项 ----
  var agentsText = '';
  try { agentsText = fs.readFileSync(path.join(__dirname, '..', 'AGENTS.md'), 'utf8'); } catch (e) { agentsText = ''; }
  if (!agentsText) bad.push('AGENTS.md 读不出来 —— 登记面读不出单独红，不许塌进通过');
  else {
    var tokLines = agentsText.split(/\r?\n/).filter(function (l) {
      return l.indexOf('令牌') >= 0 && l.indexOf('口径') >= 0;
    });
    if (!tokLines.length) bad.push('AGENTS.md 没有一处把「令牌」与「口径」写在一起 —— 只立尺不讲规矩，下一轮照样各页各写一份');
    else if (!tokLines.some(function (l) { return l.indexOf('audit-token-policy.js') >= 0 || l.indexOf('第 44 项') >= 0; })) {
      bad.push('AGENTS.md 那句令牌口径没指到出口（`audit-token-policy.js` 或「第 44 项」）—— 只讲道理不指尺，等于没有尺');
    }
  }
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红');
  else if (toolsReadme.indexOf('audit-token-policy.js') < 0) bad.push('tools/README.md 没登记 `audit-token-policy.js` 这把尺');
  else if (toolsReadme.indexOf('第 44 项') < 0) bad.push('tools/README.md 没把「第 44 项」与令牌口径对账写在一起 —— 只在表里露过脸不算登记（口径同第 41 项 e 格）');

  // ---- e. 形状自证：本项自己不许退回「自测红 ⇒ 早退」那一形（队列 #165；口径同第 42 项 h 格读 check.js 自己）----
  var shSrc44 = '';
  try {
    shSrc44 = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8');
  } catch (e) { shSrc44 = ''; }
  if (!shSrc44) {
    bad.push('读不回 check.js 自己 —— 「自测红不许早退」这一形此刻量不到，单独说话（§2 #12：不知道 ≠ 没问题）');
  } else {
    var shF44 = shSrc44.indexOf('function checkTokenPolicy()');
    if (shF44 < 0) {
      bad.push('读不出 `checkTokenPolicy` 的函数起点 —— 早退那一形没法判，不许塌进通过');
    } else {
      // ⚠️ 只割本函数那一段（口径同第 43 项 e 格；不封顶会读到后面几族的判定块）
      var shEnd44 = shSrc44.indexOf('\nfunction check', shF44 + 1);
      var shTail44 = shSrc44.slice(shF44, shEnd44 < 0 ? shSrc44.length : shEnd44);
      var shAt44 = shTail44.search(/^  if \(selfErr\) \{$/m);
      if (shAt44 < 0) {
        bad.push('函数里找不到那枚自测红判定块 —— 判据被改名或整块删掉了，形状自证失去证人（不许读成「已经不早退」）');
      } else {
        var shClose44 = shTail44.indexOf('\n  }', shAt44);
        if (shClose44 < 0) {
          bad.push('自测红那一块收不了口 —— 读不出就不判，这一格单独占一格');
        } else {
          var shSpan44 = shTail44.slice(shAt44, shClose44);
          if (/\breturn\b/.test(shSpan44)) {
            bad.push('自测红那一块里又有 return —— 一红就早退，真页对账／接线自证／登记面整轮不跑，「豁免名单被删」只剩自测那一头能报警而它自己正红着（队列 #165 的成因就是这一形）');
          }
          if (shSpan44.indexOf('bad.push(') < 0) {
            bad.push('自测红那一块不再 bad.push —— 这一格没进那本账，末尾那枚 `if (bad.length)` 收不到它，红因会只剩一句话');
          }
        }
      }
    }
  }
  assertEarlyExitShape(bad, shSrc44, 'checkTokenPolicy', /^  \} catch \(e\) \{([\s\S]*?)^  \}/m, '令牌顶部真源', true);
  if (bad.length) {
    fail('令牌口径跨页对账不成立（症状：某一页还在教人"用完立刻 revoke 并删掉"，而口径早已改成有效期内直接复用）：\n      ' +
      bad.join('\n      ') +
      '\n      改的是那一页的话，不是那三张判据表（放宽表 = 把 §7.5 那次真实翻车重新打开）');
    return;
  }

  pass('令牌口径跨页对账（' + cells + ' 格逐格对照当场真跑过，格数由它自己打印的那一行读回来；' +
    '真面 ' + (res ? res.stats.join('，') : '读不出') + '；判据接在 check.js 执行段；' +
    'AGENTS 与 tools/README 登记都在）');
}

// ---------------------------------------------------------------------------
// 第 45 项 —— 剥注释只有一把尺（批次 332，队列 #134）
//
// 起因不是推的：本仓库原先散着 **9 份互不相同**的剥注释实现（普查见
// `tools/strip-comments.js` 头部，那批数都是量回来的）。§5「静态 grep 方法体时，
// 注释也照样进证据」与批次 148/151/157 那一族「掩码函数只许有一份」讲的是同一件事：
// **同一件事有两把尺时，红的是其中一把，另一把照样打印通过** ——
// 而两把尺的差别在真实语料上是 **92 份文件 / 17097 行**（js 与 css 两档口径互换的实测差）。
// 真源是 `tools/strip-comments.js`，消费点只许薄委托。
//
// 六格各独立承重，少任何一格都留一条"静默脱检"的路：
//   a 真源自己的逐格自证当场真跑，且 **js / css 两档口径都要在场** ——
//     只剩一档时，「两口径不可互换」这句话就没有证人；
//   b 这把尺自己的逐格对照当场真跑（按「编号 + 那一格自己的话」成对钉，格数够不等于各格都在），
//     格数从它自己打印那一行读回来（不许手抄，同批次 142/151）；c 真盘对账必须交出普查数
//     （`defs > 0`、`corpus >= 10`、委托数对得上消费表）—— **扫不到所以绿不算过**；
//   d check.js 自己那一手有没有真接上真源、走没走兜底 —— **旗标要有人读**（读的是本进程活值），没人读的旗标是一条恒绿的空尺（§2 #12）；
//   e 接线（定义 + 执行段顶格那一发 + 真源 `require`）；f 登记面（AGENTS §5 那句规矩指到出口 + tools/README 三个 token）。
// ⚠️ 删除型注入产不出标记，⑧ 那一格的证人是"调用已不在且定义仍在"（口径同第 44 项 c 格）。
// ---------------------------------------------------------------------------
function checkCommentStripper() {
  var TOOL = 'audit-comment-stripper.js';
  var SRC = 'strip-comments.js';
  var SRC_PATH = path.join(__dirname, SRC);
  var bad = [];

  var mod = null;
  try {
    mod = require(path.join(__dirname, TOOL));
  } catch (e) {
    bad.push(TOOL + ' 读不出来或 require 失败：' + String((e && e.message) || e) +
      '\n      尺的真源都读不到时不许打印通过（§2 #12：不知道 ≠ 没问题）；这一格不早退，后面的独立判据照跑');
  }

  // 只有"起不来"值得重试（口径同第 44 项 a 格）
  function runTool(args) {
    var err = null;
    for (var attempt = 0; attempt < 2; attempt++) {
      var rr = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 120000 });
      err = rr.error || null;
      if (!rr.error || rr.error.code === 'ETIMEDOUT') {
        return { out: String(rr.stdout || ''), status: rr.status, err: err };
      }
    }
    return { out: '', status: null, err: err };
  }

  // ---- a. 真源自己的逐格自证（18 格下限），并要求 js / css 两档口径都在场 ----
  var jsCells = 0;
  var cssCells = 0;
  var srcOut = runTool([SRC_PATH, '--selftest']);
  if (srcOut.err || srcOut.status !== 0) {
    bad.push('剥注释真源的逐格自证没跑成或本身是红的：' +
      String(srcOut.err || ('退出码 ' + srcOut.status + '，末行=' +
        JSON.stringify(srcOut.out.trim().split(/\r?\n/).pop()))) +
      '\n      读不出当失败 —— 全部偏移换算都踩在这份字节上，它坏了后面每一条都不可信；这一格不早退，后面的独立判据照跑');
  }
  var srcJson = runTool([SRC_PATH, '--json']);
  var parsed = null;
  if (!srcJson.err && srcJson.status === 0) {
    var s = srcJson.out.indexOf('{'), e2 = srcJson.out.lastIndexOf('}');
    if (s >= 0 && e2 > s) { try { parsed = JSON.parse(srcJson.out.slice(s, e2 + 1)); } catch (e) { parsed = null; } }
  }
  if (!parsed || !Array.isArray(parsed.rows)) {
    bad.push('真源的 --json 那一格读不出（' + String(srcJson.err || '没交出 rows') + '）—— 两档口径在不在场量不到，单独说话');
  } else {
    if (parsed.bad) bad.push('真源自证的 rows 里坏 ' + parsed.bad + ' 格（退出码那一发却报好）—— 两个读数不一致，先信差的那个');
    parsed.rows.forEach(function (r) {
      if (r.mode === 'js') jsCells++;
      else if (r.mode === 'css') cssCells++;
    });
    var STRIP_SRC_SELF_MIN_CELLS = 18;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）
    if (parsed.cells > STRIP_SRC_SELF_MIN_CELLS) {
      bad.push('剥注释真源的地板比实跑松了 ' + (parsed.cells - STRIP_SRC_SELF_MIN_CELLS) + ' 格（下限 ' + STRIP_SRC_SELF_MIN_CELLS + '，实跑 ' + parsed.cells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
    }
    if (parsed.cells < STRIP_SRC_SELF_MIN_CELLS) {
      bad.push('真源只报了 ' + parsed.cells + ' 格自证（下限 ' + STRIP_SRC_SELF_MIN_CELLS + '）—— 有格被删掉时，"全绿"这两个字就没有内容');
    }
    if (jsCells === 0 || cssCells === 0) {
      bad.push('真源自证里缺了' + (jsCells === 0 ? ' js' : ' css') + ' 那一档口径（js ' + jsCells + ' 格 / css ' + cssCells +
        ' 格）—— 只剩一档时「两口径不可互换」永远没有证人，把 css 面改成 js 面不会红');
    }
  }

  // ---- b. 尺自己的逐格对照当场真跑，格数从它打印那一行读回来 ----
  var cells = null;
  var selfOut = '';
  var selfErr = null;
  var r45 = runTool([path.join(__dirname, TOOL), '--selftest']);
  if (r45.err) {
    selfErr = r45.err;
  } else {
    selfOut = r45.out;
    if (r45.status !== 0) {
      selfErr = new Error('退出码 ' + r45.status + '，末行=' +
        JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
    } else {
      var mc = selfOut.match(/自检：(\d+) \/ (\d+) 格通过/);
      if (!mc) selfErr = new Error('没打印那句「自检：N / M 格通过」，末行=' +
        JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
      else if (Number(mc[1]) !== Number(mc[2])) selfErr = new Error('自报 ' + mc[1] + ' / ' + mc[2] + ' 格通过，却有格是红的');
      else cells = Number(mc[2]);
    }
  }
  // ⚠️ 这一格**不许早退**（队列 #165）：原先那枚 return 让 c～f 四族（真盘对账／本进程真源／接线自证／登记面）
  //    在自测红的那一轮整轮没跑 —— 「副本普查抓不住新副本」只剩自测那一头能报警，而它自己正红着（形状同第 42 项 h 格）。
  var STRIP_CLAIM_SELF_MIN_CELLS = 21;   // 比较与红名那句同读这一枚（队列 #163：地板不许散在字符串里）
  if (selfErr) {
    bad.push('剥注释对账的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败 —— 「副本普查真能抓住一份新副本」这句话不能靠上一轮的绿灯续着；这一格不早退，c～f 四族照跑');
  } else if (cells > STRIP_CLAIM_SELF_MIN_CELLS) {
    bad.push('剥注释对账的地板比实跑松了 ' + (cells - STRIP_CLAIM_SELF_MIN_CELLS) + ' 格（下限 ' + STRIP_CLAIM_SELF_MIN_CELLS + '，实跑 ' + cells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
  } else if (cells < STRIP_CLAIM_SELF_MIN_CELLS) {
    bad.push('逐格对照只报了 ' + cells + ' 格（下限 ' + STRIP_CLAIM_SELF_MIN_CELLS + '）—— 有格被跳过或删掉时，"全绿"这两个字就没有内容');
  }
  // ⚠️ 格数够不等于各格都在（批次 328 量到的那一格，同第 44 项 a 格）：
  //    把「⑨ 一个候选都没扫到」「⑪ git ls-files 答不出」「⑬ 等长那一格没真跑」任一整格删掉，
  //    都还剩 20 格、下限不红。
  //    对照方式按**格子编号 + 那一格自己那句标题**成对钉（不是拿整份输出比短语）：
  //    短语落在别的格上不算证 —— 这一批 needle 第一版就是照台账里的旧措辞抄的，
  //    当场红 13 条「自测里少了那一格」，而那 13 格**全都在跑**（错的是 needle，不是尺）。
  // ⚠️ 自测整份没跑时 `selfOut` 是空的：不许逐格喊「没在原位说出」（那是假红因），单独占一格（§2 #12）。
  var selfLines = selfOut.split(/\r?\n/).map(function (l) { return l.trim(); });
  var STRIP_CELL_PAIRS = [['①', '干净夹具'], ['②', '没登记的剥注释实现'], ['③', 'basename 必须真是 strip-comments.js'],
    ['④', '理由写成空串'], ['④b', '既进消费表又进豁免名单'], ['⑤', '豁免对象已改走真源'],
    ['⑤b', '没挡住任何真实现'], ['⑥', '两口径不可互换'], ['⑦', 'mode 与调用一致'],
    ['⑧', '在盘上找不到'], ['⑨', '一个候选都没扫到'], ['⑩', '读不回来'],
    ['⑪', 'git ls-files 答不出'], ['⑫', '等长破了'], ['⑬', '等长那一格没真跑'],
    ['⑭', '旗标全文没人读'], ['⑮', '没登记 fallback'], ['⑯', '别名转手指向'],
    ['⑰', '没同时导出'], ['⑱', '不被当成副本'], ['⑲', '排除本尺自己']];
  if (!selfErr) {
    STRIP_CELL_PAIRS.forEach(function (pair) {
      var tag = '[ok] ' + pair[0] + ' ';
      var hit = selfLines.some(function (l) { return l.indexOf(tag) === 0 && l.indexOf(pair[1]) >= 0; });
      if (!hit) {
        bad.push('自测第 ' + pair[0] + ' 格没在原位说出「' + pair[1] + '」—— 该格被删或标题被改写后，' +
          '"新副本过关／表与盘脱钩／扫描面瞎了／没人读的旗标"这一族不会再有人证');
      }
    });
  } else {
    bad.push('自测输出读不出 —— ' + STRIP_CELL_PAIRS.length + ' 对格子此刻没有证人，单独占一格，不许读成「都在」');
  }

  // ---- c. 真盘对账（不许只信工具退出码：这一格要拿到普查数，防"扫不到所以绿"）----
  var res = null;
  if (mod) {
    try {
      res = mod.auditCommentStripper();
    } catch (e) {
      bad.push('真盘对账自己抛了：' + String((e && e.message) || e) + ' —— 抛掉不等于没问题');
    }
  } else {
    bad.push("剥注释真盘对账读不出 —— 真源不在手，这一族没有证人，其他独立判据照跑");
  }
  if (res) {
    if (res.reds.length) {
      bad.push('盘上剥注释口径有 ' + res.reds.length + ' 条不成：\n      ' +
        res.reds.join('\n      ') +
        '\n      改法是把那一手改走真源（或进名单并写清为什么不承诺等长），不是放宽那两张表 —— ' +
        '放宽表等于给下一份真副本发通行证');
    }
    if (!(res.stats.defs > 0)) {
      bad.push('真盘普查到 0 处候选定义（语料 ' + res.stats.corpus + ' 份）—— 一个候选都没扫到时要的是"没扫到"这句话，不是通过');
    }
    if (!(res.stats.corpus >= 10)) {
      bad.push('真盘语料只有 ' + res.stats.corpus + ' 份 —— 扫描面缩了（git 名单读不出／路径改写），少扫几页不等于扫过了');
    }
    if (res.stats.delegators < mod.CONSUMERS.length) {
      bad.push('登记了 ' + mod.CONSUMERS.length + ' 处消费点，盘上只认出 ' + res.stats.delegators +
        ' 处薄委托 —— 表与盘各说一半时谁都不知道该信谁');
    }
    res.notes.forEach(function (n) { warn('剥注释口径（只告警不红）：' + n); });
  }

  // ---- d. check.js 自己那一手：真源接上了没有，走了兜底有没有出声 ----
  // ⚠️ 这一格读的是**本进程的活值**，不是源码文本 —— 文本里有那个名字不等于旗标被读过。
  //    真源 require 不回来时上面那些"剥掉注释再比"的判据全部拿的是旧那份正则，而它们一条都不会红。
  if (!commentStrip) {
    bad.push('check.js 里那枚 commentStrip 是 null —— 真源 ' + SRC + ' 在本进程没接上，' +
      '本文件所有"剥注释再比"的判据现在拿的是旧那份正则口径（静默换尺）');
  }
  if (commentStripFallback) {
    bad.push('兜底旗标 commentStripFallback 已置位 —— 本进程真走过旧那份正则口径一次。' +
      '第 45 项立的规矩是"走了旧口径要出声"，现在出声了就要按它办：修真源，不是把旗标改回 false');
  }

  // ---- e. 判据真接在 check.js 身上（删了调用点，函数留着照样"全绿"）----
  var selfSrc = '';
  try {
    selfSrc = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8');
  } catch (e) { selfSrc = ''; }
  var selfWiring = wiringFace(selfSrc);   // 队列 #287：定义锚／执行段锚／委托锚都只问有效行
  if (!selfSrc) {
    bad.push('读不回 check.js 自己 —— 这一项接没接线量不到，单独说话（不许塌进通过）');
  } else {
    var execAt45 = selfWiring.indexOf("console.log('\\nOmitone 工程自检");
    if (execAt45 < 0) {
      bad.push('读不出 check.js 的执行段锚点 —— 接没接线量不到，单独说话（不许塌进通过，也不许塌进"没接线"）');
    } else {
      if (!/^function checkCommentStripper\(\) \{/m.test(selfWiring)) {
        bad.push('check.js 行首没有 `function checkCommentStripper` 这个定义，可它正在跑 —— 名字或写法被改过' +
          '（声明行被改名／缩进／挪进条件里），台账里那条「第 45 项」指的实现已经不叫这个名');
      }
      if (selfWiring.slice(execAt45).indexOf('\ncheckCommentStripper();') < 0) {
        bad.push('执行段里没有**顶格**那一发 `checkCommentStripper();` —— 调用点被搬进条件里／缩进了／改名了，' +
          '这一项要么不跑要么看人脸色才跑，而输出里连一句"跳过"都没有');
      }
    }
    // 委托那一手要留在 check.js 里（真源没了要说话，不是悄悄换尺）
    if (!/require\(\s*['"]\.\/strip-comments\.js['"]\s*\)/.test(selfWiring)) {
      bad.push('check.js 里没有一句 require 拿到 ./strip-comments.js —— 本文件的剥注释判据到底走的哪一份字节读不出来');
    }
  }

  // ---- e2. 接线族那几枚扫的面（批次 476 / 队列 #287）----
  // 名单是**手敲的**：每一枚都是「拿另一份文件的源码问那一发调用/导出在不在」的落点。
  // ⛔ 字样对账那一族不进名单 —— 它们的语义就是 presence（现场证人：本文件「用法头」那一格读的是
  // 注释块），换上剥注释面等于把判据自己抽空。三味药形状不同：调用点靠邻接窗，字样靠名单。
  var WIRING_FACE_ROSTER = [['checkFixtureParsable', 'e2eWiring'], ['checkProfileSweep', 'fbWiring'],
    ['checkConcurrencyGate', 'srcWiring'], ['checkLivePointers', 'selfWiring'],
    ['checkTokenPolicy', 'selfWiring'], ['checkCommentStripper', 'selfWiring'],
    ['checkRingRestated', 'selfWiring'], ['checkRuleShape', 'selfWiring'],
    ['checkLedgerPointers', 'selfWiring'], ['checkReleaseRetryBackoff', 'srcWiring'],
    ['checkTestSuiteWiring', 'selfWiring']];
  var faceWired = 0, faceNaked = [];
  if (!selfSrc) {
    bad.push('读不回 check.js 自己 —— 接线族那几枚扫的什么面量不到，单独占一格，不许塌进"面都对"（§2 #12）');
  } else {
    // 函数体切片：锚串按段拼，⛔ 把整句字面躺进本文件（§5 自指空尺同族）
    var wiringBody = function (name) {
      var a = selfWiring.indexOf('\nfunction ' + name + '() {');
      if (a < 0) return '';
      var b = selfWiring.indexOf('\nfunction ', a + 1);
      return b < 0 ? selfWiring.slice(a) : selfWiring.slice(a, b);
    };
    WIRING_FACE_ROSTER.forEach(function (pair) {
      var body = wiringBody(pair[0]);
      if (!body) {
        faceNaked.push(pair[0] + '（函数体切不出 —— 量不到面，不等于面是对的）');
        return;
      }
      var def = new RegExp('var\\s+' + pair[1] + '\\s*=\\s*wiringFace\\(');
      if (!def.test(body)) {
        faceNaked.push(pair[0] + ' 的 ' + pair[1] + ' 不是从 wiringFace 取的（回潮成裸面）');
        return;
      }
      if (body.split(pair[1]).length - 1 - 1 < 1) {   // 定义那一枚不算消费（针脚可写 `面.` 也可写 `.test(面)`）
        faceNaked.push(pair[0] + ' 的 ' + pair[1] + ' 一枚针脚都没消费（名单里的面成了摆设）');
        return;
      }
      faceWired++;
    });
    if (faceNaked.length) {
      bad.push('接线族那几枚面有 ' + faceNaked.length + ' 枚不对（名单共 ' + WIRING_FACE_ROSTER.length +
        ' 枚，面都对 ' + faceWired + ' 枚）：\n      ' + faceNaked.join('\n      ') +
        '\n      注释掉的调用行仍然算证人 —— 那正是队列 #280／批次 465 的假绿形状；要改的是那一枚面，' +
        '⛔ 把名单删短、也⛔ 顺手把字样对账那一族一起换面');
    }
    // 夹具：wiringFace 退化成原样返回时，名单里那些枚其实全是裸面（枚数由上面那句「名单共 N 枚」自己打印）
    var fx45 = "var a = require('./x.js');\n// var b = require('./x.js');\n/* var c = require('./x.js'); */";
    if (wiringFace(fx45).split("require('./x.js')").length - 1 !== 1) {
      bad.push("wiringFace 没真剥（夹具里三枚只该数到 1）—— 名单形同虚设，接线族又回到「注释也算证人」");
    }
  }
  // ---- f. 登记面：AGENTS 把规矩指到尺，tools/README 登记第 45 项 ----
  var agentsText = '';
  try { agentsText = fs.readFileSync(path.join(__dirname, '..', 'AGENTS.md'), 'utf8'); } catch (e) { agentsText = ''; }
  if (!agentsText) bad.push('AGENTS.md 读不出来 —— 登记面读不出单独红，不许塌进通过');
  else {
    var stripLines = agentsText.split(/\r?\n/).filter(function (l) {
      return l.indexOf('剥注释') >= 0 || l.indexOf('strip-comments') >= 0;
    });
    if (!stripLines.length) bad.push('AGENTS.md 没有一处写「剥注释」—— 只立尺不讲规矩，下一轮照样各写一份实现');
    else if (!stripLines.some(function (l) {
      return l.indexOf('strip-comments.js') >= 0 || l.indexOf('第 45 项') >= 0;
    })) {
      bad.push('AGENTS.md 那句剥注释规矩没指到出口（`strip-comments.js` 或「第 45 项」）—— 只讲道理不指尺，等于没有尺');
    }
  }
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红');
  else {
    if (toolsReadme.indexOf(SRC) < 0) bad.push('tools/README.md 没登记 `' + SRC + '` 这份真源');
    if (toolsReadme.indexOf(TOOL) < 0) bad.push('tools/README.md 没登记 `' + TOOL + '` 这把尺');
    if (toolsReadme.indexOf('第 45 项') < 0) bad.push('tools/README.md 没把「第 45 项」与剥注释对账写在一起 —— 只在表里露过脸不算登记（口径同第 41 项 e 格）');
  }

  // ---- g. 形状自证：本项自己不许退回「自测红 ⇒ 早退」那一形（队列 #165；口径同第 43 项 e 格读 check.js 自己）----
  var shSrc45 = '';
  try {
    shSrc45 = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8');
  } catch (e) { shSrc45 = ''; }
  if (!shSrc45) {
    bad.push('读不回 check.js 自己 —— 「自测红不许早退」这一形此刻量不到，单独说话（§2 #12：不知道 ≠ 没问题）');
  } else {
    var shF45 = shSrc45.indexOf('function checkCommentStripper()');
    if (shF45 < 0) {
      bad.push('读不出 `checkCommentStripper` 的函数起点 —— 早退那一形没法判，不许塌进通过');
    } else {
      // ⚠️ 只割本函数那一段（口径同第 43 项 e 格；不封顶会读到后面几族的判定块）
      var shEnd45 = shSrc45.indexOf('\nfunction check', shF45 + 1);
      var shTail45 = shSrc45.slice(shF45, shEnd45 < 0 ? shSrc45.length : shEnd45);
      var shAt45 = shTail45.search(/^  if \(selfErr\) \{$/m);
      if (shAt45 < 0) {
        bad.push('函数里找不到那枚自测红判定块 —— 判据被改名或整块删掉了，形状自证失去证人（不许读成「已经不早退」）');
      } else {
        var shClose45 = shTail45.indexOf('\n  }', shAt45);
        if (shClose45 < 0) {
          bad.push('自测红那一块收不了口 —— 读不出就不判，这一格单独占一格');
        } else {
          var shSpan45 = shTail45.slice(shAt45, shClose45);
          if (/\breturn\b/.test(shSpan45)) {
            bad.push('自测红那一块里又有 return —— 一红就早退，真盘对账／本进程真源／接线自证／登记面四族整轮不跑，「又长出一份自己的实现」只剩自测那一头能报警而它自己正红着（队列 #165 的成因就是这一形）');
          }
          if (shSpan45.indexOf('bad.push(') < 0) {
            bad.push('自测红那一块不再 bad.push —— 这一格没进那本账，末尾那枚 `if (bad.length)` 收不到它，红因会只剩一句话');
          }
        }
      }
    }
  }


  // ---- h. 接线面普查转正成第 45 项的一格（批次 503 / 队列 #314）----
  // 出身是未跟踪目录里的一次性取证件：它把裸面从 3 枚量到 0 枚，自己却没挂进任何链 —— 下一轮没人重跑，
  // 「名单靠手敲＋人肉找面」就回来了。转正只允许薄委托真源，⛔ 第三把剥注释实现。
  var WF_TOOL = 'audit-wiring-faces.js';
  var WF_MIN_FILES = 40;   // 普查面 = tools/*.js 现读 67 份；掉到几十份是扫描面塌了，不是"裸面清零"
  var wfSelf = runTool([path.join(__dirname, WF_TOOL), '--selftest']);
  var wfRan = null;
  if (wfSelf.err || wfSelf.status !== 0) {
    bad.push('接线面普查的逐格对照没跑成或本身是红的：' +
      String(wfSelf.err || ('退出码 ' + wfSelf.status + '，末行=' + JSON.stringify(String(wfSelf.out).trim().split(/\r?\n/).pop()))) +
      '\n      读不出当失败 —— 这一格不早退，下面的实跑判据照跑（形状同 b 格）');
  } else {
    var wfm = String(wfSelf.out).match(/(\d+) 格实跑／(\d+) 处调用点/);
    if (!wfm) {
      bad.push('普查自测没打印那句「N 格实跑／M 处调用点」，末行=' +
        JSON.stringify(String(wfSelf.out).trim().split(/\r?\n/).pop()) + ' —— 格数读不回来，全绿没有内容');
    } else {
      wfRan = Number(wfm[1]);
    }
  }
  // 两本账：它自报的实跑格数 vs 盘上数回来的 `cell(` 调用点（⛔ 拿它打印的第二个数当证人 —— 那枚也是手写的）
  var wfSrc = '';
  try { wfSrc = fs.readFileSync(path.join(__dirname, WF_TOOL), 'utf8'); } catch (e) { wfSrc = ''; }
  var wfSites = -1;
  if (!wfSrc) {
    bad.push('读不回 ' + WF_TOOL + ' 自己 —— 调用点那一本账没有数（不许拿它自报的那一枚当证人，§2 #12）');
  } else {
    var wfEff = wiringFace(wfSrc);
    wfSites = (wfEff.match(/^\s*cell\(/gm) || []).length;
    if (wfSites === 0) {
      bad.push('普查源码里一枚 `cell(` 调用点都数不到 —— 扫描面瞎了，"全部通过"那句话没有指代');
    } else if (wfRan !== null && wfRan !== wfSites) {
      bad.push('普查自测自报 ' + wfRan + ' 格实跑，盘上数回来 ' + wfSites + ' 处调用点 —— 有格被包进条件或 return 跳过，"全绿"只剩 ' + wfRan + ' 格的证据');
    }
    // 本件不许长出自己的剥注释实现（第 45 项治的就是这一形）
    if (!/require\(\s*['"]\.\/strip-comments\.js['"]\s*\)/.test(wfEff)) {
      bad.push(WF_TOOL + ' 里没有一句 require 拿到 ./strip-comments.js —— 它到底拿哪一份字节剥注释读不出来，正是"第三把尺"的形状');
    }
    if (/^\s*(?:function\s+strip[A-Z]\w*\s*\(|var\s+in[A-Z]\w*Comment\b)/m.test(wfEff)) {
      bad.push(WF_TOOL + ' 里又长出一份自己的剥注释实现 —— 只能薄委托真源，要改的是这一手，⛔ 放宽本格');
    }
  }
  var wfJson = runTool([path.join(__dirname, WF_TOOL), '--json']);
  var wf = null;
  // ⛔ 只在退出码 0 时取 JSON —— 它判红那一发照样把 JSON 打在 stdout（口径同 HANDOVER 1.131 那一格）：
  //    拿退出码当"读不出"会把「裸面 > 0」这一族读成"尺面读不出"，红因就换了一句不相干的话。
  if (!wfJson.err) {
    var wfs = String(wfJson.out).indexOf('{'), wfe = String(wfJson.out).lastIndexOf('}');
    if (wfs >= 0 && wfe > wfs) { try { wf = JSON.parse(String(wfJson.out).slice(wfs, wfe + 1)); } catch (e) { wf = null; } }
  }
  if (!wf) {
    bad.push('普查的 --json 那一格读不出（' + String(wfJson.err || ('退出码 ' + wfJson.status + '／没交出可解析的 JSON')) + '）—— 裸面枚数量不到，单独说话，不许塌进"没有裸面"');
  } else {
    if (wf.state !== 'ok') {
      bad.push('普查报 state=' + wf.state + ' —— 一枚面都没扫到时要的是"没扫到"这句话，不是「0 枚裸面 = 通过」（§2 #12）');
    }
    if (!(wf.faces > 0)) {
      bad.push('普查只认到 ' + wf.faces + ' 枚面定义 —— 面这一维整族消失（取面那句改了写法），针脚落点全无可归，本格成了空尺');
    }
    if (wf.wiringBare !== 0) {
      bad.push('接线族有 ' + wf.wiringBare + ' 枚拿未剥注释的面问「接线在不在」：\n      ' +
        String((wf.wiringBareAt || []).join('\n      ') || '（读不出落点名单）') +
        '\n      改法是那一枚面换成 wiringFace／stripMod.strip 过的一面，不是把名单删短');
    }
    if (wf.stripperDivergent !== 0) {
      bad.push('普查里有 ' + wf.stripperDivergent + ' 份文件剥完不等长 —— 行号对不上，落点出处会指错行，宁红勿猜');
    }
    if (!(wf.files >= WF_MIN_FILES)) {
      bad.push('普查只扫了 ' + wf.files + ' 份 tools/*.js（下限 ' + WF_MIN_FILES + '）—— 少扫几份不等于扫过了');
    }
    if (toolsReadme) {
      // 登记表那一行才算户口 —— 正文里提一句名字不算登记（同一份字节在别处露过脸，尺会以为登记还在）
      var wfRow = String(toolsReadme).split(/\r?\n/).some(function (l) { return l.indexOf('| `' + WF_TOOL + '` |') === 0; });
      if (!wfRow) {
        bad.push('tools/README.md 没登记 `' + WF_TOOL + '` 那一行**表行** —— 转正的尺在工具页上查不到户口，' +
          '下一轮只会当它是一次性取证件（正文里提一句名字不算登记）');
      }
    }
  }

  assertEarlyExitShape(bad, shSrc45, 'checkCommentStripper', /^  \} catch \(e\) \{([\s\S]*?)^  \}/m, '剥注释顶部真源', true);
  assertEarlyExitShape(bad, shSrc45, 'checkCommentStripper', /^  if \(srcOut\.err \|\| srcOut\.status !== 0\) \{([\s\S]*?)^  \}/m, '剥注释真源自证', true);
  if (bad.length) {
    fail('剥注释只有一把尺 不成立（症状：某处又长出一份自己的实现，或真源断了却没人说话）：\n      ' +
      bad.join('\n      ') +
      '\n      改的是那份实现（改成薄委托真源）或那一页的话，不是放宽消费表与豁免名单');
    return;
  }

  pass('剥注释只有一把尺（真源 ' + (parsed ? parsed.cells : '?') + ' 格自证：js ' + jsCells + ' / css ' + cssCells +
    '；对账 ' + cells + ' 格逐格对照当场真跑过，格数由它自己打印的那一行读回来；' +
    '真盘 候选 ' + (res ? res.stats.defs : '读不出') + ' / 委托 ' + (res ? res.stats.delegators : '?') +
    ' / 别名 ' + (res ? res.stats.aliases : '?') + ' / 未登记副本 ' + (res ? res.stats.impls : '?') +
    ' / 豁免 ' + (res ? res.stats.exempted : '?') + ' / 语料 ' + (res ? res.stats.corpus : '?') + ' 份；' +
    '接线族名单 ' + WIRING_FACE_ROSTER.length + ' 枚里面都对 ' + faceWired + ' 枚；本进程真源在手且没走过兜底；判据接在执行段；AGENTS 与 tools/README 登记都在；' +
    '接线面普查 ' + (wf ? wf.files : '读不出') + ' 份／面 ' + (wf ? wf.faces : '?') + ' 枚／落点 ' + (wf ? wf.rows : '?') +
    ' 枚里裸面 ' + (wf ? wf.wiringBare : '?') + ' 枚（自测 ' + (wfRan === null ? '读不出' : wfRan) + ' 格＝盘上 ' + (wfSites < 0 ? '读不出' : wfSites) + ' 处调用点））');
}

// ---------------------------------------------------------------------------
// 第 46 项 —— 提交目标分支不许写死成发布线（批次 356，队列 #155）
//
// 现场起因（批次 353 记的那发运营事故）：站在 `exp/1.3.3` 上跑 `npm run release -- push …`，
// 日志首行 `远端 main = …`、末行 `main → …`，**全程没说它在写发布线** —— 目标分支是写死的常量，
// 而通道闸刻意不管 `push`（「提交代码不属于提供下载」）。三份支线台账带着 `force: true` 上了 main，
// 事后靠读回那发的唯一父提交才还原。
//
// 这一项不复核那 20 格行为（那是 `push-selftest` 自己的事），也不复核两本账那些格（`push-align-selftest` 自己数），
// 只钉几件"工具会静默坏掉"的事：两把自测都真跑、判据真的接在 `cmdPush` 身上（而不是躺在文件里没人调）、
// 调用点真的把 `--branch` 交了下去、对齐那一步不再退回裸 `git fetch`、以及登记面指得到出口。
// ⚠️ 两本账那一族**不手抄格数下限**（队列 #163 就是那笔债）：改成拿「它自己打印的格数」与
//    「执行段里 `cell(` 的调用点」两本账对等 —— 少一声就红，形状见同文件第 42 项 h 格的口径。
// ⚠️ 与第 42 项 e 格的口径不同：**不要求 AGENTS.md 指这一族** —— 那份文件含 CR 只剩五十字上下的余量
//    （尺 `node tools/check-agents-bloat.js`），而这条规矩现在是**工具自己挡**、不再依赖人记得；
//    出口落在 `tools/README.md` 与 `HANDOVER.md` 那两处命令示例里。
// ---------------------------------------------------------------------------
function checkPushBranchGuard() {
  var bad = [];
  var TOOL = 'tools/github-release.js';
  var MIN_CELLS = 20;
  var src = '';
  try {
    src = fs.readFileSync(path.join(__dirname, '..', TOOL), 'utf8');
  } catch (e) {
    bad.push(TOOL + ' 读不出来：' + String((e && e.message) || e) + ' —— 尺读不到源码时不许当成通过');
  }

  // ---- a. 逐格对照真跑一次，格数从它自己打印的那行读回来（不许手抄，同批次 142/151/353）----
  var selfCells = null;
  var selfErr = null;
  if (!src) {
    selfErr = new Error(TOOL + ' 源码没读回来，自测也不跑 —— 这是"读不出"，不是"没东西要核"');
  } else {
    var rr = spawnSync(process.execPath, [path.join(__dirname, 'github-release.js'), 'push-selftest'],
      { encoding: 'utf8', timeout: 60000 });
    if (rr.error) selfErr = rr.error;
    else if (rr.status !== 0) {
      selfErr = new Error('退出码 ' + rr.status + '，末行=' +
        JSON.stringify(String(rr.stdout || '').trim().split(/\r?\n/).pop()));
    } else {
      var mc = String(rr.stdout || '').match(/自测通过（共 (\d+) 格/);
      if (!mc) {
        selfErr = new Error('没打印那句「自测通过（共 N 格」，末行=' +
          JSON.stringify(String(rr.stdout || '').trim().split(/\r?\n/).pop()));
      } else selfCells = Number(mc[1]);
    }
  }
  // ⚠️ 这一格**不许早退**（反向验证 K7/K8 撞出来的）：原先 `return` 让 b/c/d 四格在自测红时根本没跑，
  //    于是"判据没接上线"永远只能靠自测那一头报警；而自测的活格在分离头指针／分支读不出时会退成 na，那一发就没人盯着了。
  if (selfErr) {
    bad.push('提交目标分支的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败，不许因为"上一轮推上去过"就打印通过');
  } else if (selfCells > MIN_CELLS) {
    bad.push('提交目标分支的地板比实跑松了 ' + (selfCells - MIN_CELLS) + ' 格（下限 ' + MIN_CELLS + '，实跑 ' + selfCells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
  } else if (selfCells < MIN_CELLS) {
    bad.push('逐格对照只报了 ' + selfCells + ' 格（下限 ' + MIN_CELLS + '）—— 有格被跳过或删掉时「全绿」就没有内容；' +
      '「默认取当前分支」「跨分支只放门面」「分离头指针与读不出各占一格」三族尤其承重');
  }

  // ---- a2. 两本账的逐格对照（队列 #161）：真跑 + 格数与源码里的调用点两本账对，不许手抄下限 ----
  var ar = spawnSync(process.execPath, [path.join(__dirname, 'github-release.js'), 'push-align-selftest'],
    { encoding: 'utf8', timeout: 60000 });
  var alignCells = null;
  if (ar.error) {
    bad.push('两本账的逐格对照没跑起来：' + String((ar.error && ar.error.message) || ar.error) +
      ' —— 读不出当失败，不许因为"上一轮 push 发出去了"就打印通过');
  } else if (ar.status !== 0) {
    bad.push('两本账的逐格对照是红的（退出码 ' + ar.status + '，末行=' +
      JSON.stringify(String(ar.stdout || '').trim().split(/\r?\n/).pop()) + '）');
  } else {
    var am = String(ar.stdout || '').match(/自测通过（共 (\d+) 格/);
    if (!am) {
      bad.push('两本账的逐格对照没打印那句「自测通过（共 N 格」 —— 格数读不出，单独说话');
    } else {
      alignCells = Number(am[1]);
      // 调用点从**执行段**数（定义那行是 `cell(name,` 不带引号，天然排除）：少一声＝有一格整段没跑
      var fnAt = src.indexOf('async function cmdPushAlignSelftest(');
      var fnEnd = fnAt < 0 ? -1 : src.slice(fnAt).search(/\r?\n\}\r?\n/);
      if (fnAt < 0 || fnEnd < 0) {
        bad.push('切不出 `cmdPushAlignSelftest()` 的函数体 —— 两本账的格数失去对账对象，不许静默跳过');
      } else {
        var callSites = (src.slice(fnAt, fnAt + fnEnd).match(/\bcell\('/g) || []).length;
        if (alignCells !== callSites) {
          bad.push('两本账自测打印 ' + alignCells + ' 格，执行段里却有 ' + callSites + ' 个 `cell(` 调用点 —— ' +
            '少的那几声从没出声（早退或被跳过），整项照旧打印通过正是这一族最坏的形状（队列 #164 同一族）');
        }
      }
    }
  }

  // ---- b. 判据真接在 cmdPush 身上，且"写死发布线"那一形不许回来 ----
  var cpAt = src.indexOf('async function cmdPush(');
  var cpBody = '';
  if (cpAt < 0) {
    bad.push('切不出 `cmdPush()` 的签名（那一行改了）—— 下面两格失去证人，不许静默跳过');
  } else {
    var cpAfter = src.slice(cpAt);
    // ⚠️ 先按 CRLF 现读找顶格收口：拿 '\n}\n' 去切这份文件永远切不到（批次 353 撞过同一发）
    var cpEnd = cpAfter.search(/\r?\n\}\r?\n/);
    if (cpEnd < 0) bad.push('`cmdPush()` 的函数体收不了口 —— 切不出来就当读不出');
    else cpBody = cpAfter.slice(0, cpEnd);
  }
  if (cpBody) {
    ['currentRef(', 'resolvePushTarget('].forEach(function (fn) {
      if (cpBody.indexOf(fn) < 0) {
        bad.push('`cmdPush()` 不再调用 `' + fn.slice(0, -1) + '` —— 判据从函数外面看等于没接，' +
          '推完照样打印成功，只是写到了哪一条线上没人知道');
      }
    });
    if (cpBody.indexOf("'/git/ref/heads/' + BRANCH") >= 0) {
      bad.push('`cmdPush()` 里又把目标分支接回了发布线常量（`+ BRANCH`）—— 这正是批次 353 那发事故的形状');
    }
    if (cpBody.indexOf('一个字节都没发出去') < 0) {
      bad.push('`cmdPush()` 的拒绝路径不再说「一个字节都没发出去」—— 这一句是"拒在请求之前"唯一的现场证人');
    }
    // ---- 两本账的接线（队列 #161）：裸 fetch 一旦回来，"远端已写成"就又被印成整发失败 ----
    if (cpBody.indexOf("git(['fetch'") >= 0) {
      bad.push('`cmdPush()` 里对齐那步又退回裸 `git([\'fetch\', …])` —— 队列 #161 立的两本账当场失效：' +
        'git 通道单独不通时整发退出码 1，而远端**已经写成**（把成功印成失败，下一发要么重推同一棵树要么漏推）');
    }
    // ⚠️ 判 `gitAlignStep(['fetch'` 而不是 `gitAlignStep(` —— 只查后者会**假绿**：把 fetch 那一发摘掉时
    //    reset 那一发还在，needle 照样命中（rv2 现场抓到过）。fetch 才是"挂死把成功印成失败"那一枚元凶。
    if (cpBody.indexOf("gitAlignStep(['fetch'") < 0 || cpBody.indexOf('pushSyncLedgers(') < 0) {
      bad.push('`cmdPush()` 里 `gitAlignStep([\'fetch\' …])` 或 `pushSyncLedgers()` 不见了（fetch 现在走 ' +
        (cpBody.indexOf("gitAlignStep(['fetch'") < 0 ? '**没有**' : '有') + '）—— 两本账只剩注释里那句话，' +
        '挂死与读不出都不再单独占一格');
    }
  }

  // ---- c. 调用点真把 `--branch` 交下去（纯函数写得再好，没人传参等于没有）----
  // ⚠️ 锚点挑**分发那一发**的形状：`await cmdPush(` 在自测里也有（那几发是故意喂参数进去的），
  //    拿第一枚命中当证人会把自测读成接线（第 42 项 d 格同一族：needle 只出现在散文/夹具里就等于没证人）。
  var callAt = src.indexOf('cmdPush(rest.positional');
  var callLine = callAt < 0 ? '' : String(src.slice(callAt).split(/\r?\n/)[0]);
  if (callAt < 0) bad.push('找不到分发处那发 `cmdPush(rest.positional…` —— 接线读不出，不许当成通过');
  else if (callLine.indexOf("rest.flags['branch']") < 0) {
    bad.push('分发那一发没把 `--branch` 传下去（现在是「' + callLine.slice(0, 70) + '」）—— 参数收在 parseArgs 里却没人用，' +
      '默认值那一格照样写死');
  }

  // ---- d. 跨分支那一族的关键判定还在源码里（needle 挑只在代码行出现的拼接形状，同第 42 项 d 格）----
  ['只许推到发布线', '只放门面那一族', "var CROSS_ALLOWED = ['README.md']"].forEach(function (needle) {
    if (src.indexOf(needle) < 0) {
      bad.push('源码里少了「' + needle + '」—— 该格被删后，跨分支把支线台账写上发布线不会再有人挡');
    }
  });

  // ---- e. 登记面：出口要指得到（工具页 + 交接稿那两处命令示例）----
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红，不许塌进通过');
  else {
    if (toolsReadme.indexOf('push-selftest') < 0) {
      bad.push('tools/README.md 没登记 `push-selftest` 这个子命令 —— 出口没人知道，下一轮照样手比发版日志');
    }
    if (toolsReadme.indexOf('push-align-selftest') < 0) {
      bad.push('tools/README.md 没登记 `push-align-selftest` 这个子命令 —— 两本账那把尺没有出口，' +
        '下一轮撞见"push 报失败而远端已写成"时没人知道有离线对照可跑');
    }
    if (toolsReadme.indexOf('第 46 项') < 0) {
      bad.push('tools/README.md 没把「第 46 项」与目标分支对账写在一起 —— 只在表里露过脸不算登记（口径同第 41 项 e 格）');
    }
  }
  var handover = '';
  try { handover = fs.readFileSync(path.join(__dirname, '..', 'HANDOVER.md'), 'utf8'); } catch (e) { handover = ''; }
  if (!handover) bad.push('HANDOVER.md 读不出来 —— 命令示例那一面读不出单独红');
  else {
    var pushLines = handover.split(/\r?\n/).filter(function (l) {
      return l.indexOf('release -- push') >= 0 || l.indexOf('github-release.js push') >= 0;
    });
    if (!pushLines.length) bad.push('HANDOVER.md 里没有一处写 `push` 的命令示例 —— 那正是下一轮照着敲的那一行');
    else if (!pushLines.some(function (l) { return l.indexOf('--branch') >= 0; })) {
      bad.push('HANDOVER.md 那几行 `push` 示例没提 `--branch` —— 示例本身会把人带回"它推到哪一条"这个盲区');
    }
  }

  if (bad.length) {
    fail('提交目标分支不许写死 不成立（症状：某处又把 `push` 接回发布线，或判据接不上线）：\n      ' +
      bad.join('\n      ') +
      '\n      改的是那份接线与那一页的示例，不是放宽 `push-selftest` 的夹具与下限');
    return;
  }

  pass('提交目标分支不许写死（' + selfCells + ' 格逐格对照当场真跑过，格数由它自己打印的那一行读回来；' +
    '两本账自测 ' + alignCells + ' 格真跑过且与执行段里的 `cell(` 调用点对得上；' +
    '判据接在 cmdPush、调用点交了 --branch、跨分支只放门面那三条判定都在；' +
    '对齐那步不再裸 `git fetch`、`gitAlignStep`／`pushSyncLedgers` 两件都接上线；工具页两处出口与交接稿登记都在）');
}

// ---------------------------------------------------------------------------
// 47. AGENTS.md 里写死的「N 格」必须有真源证人（真源 tools/audit-agents-cell-claims.js）
//     现场来历（批次 357 / 队列 #156）：批次 356 那枚只读探针量到，把 §2 #15、§2 #17、§7.7、
//     §7.9b 那四句里的数量词各 +1（五→六、八→九），本文件**照样全绿** —— 守则拿「分几格」当判据写着，
//     却没有任何一尺回去数过真源。最坏的方向不是数字漂，是假绿：某轮把 `no-script` 并进 `unreadable`，
//     守则还写着「八格」，人照着八格去数现场日志，数到第七格就以为扩展坏了（§2 #12 禁的那一形）。
//     三面承重：① 它自己的逐格对照（正向全绿 + 每枚注入必红）；② 当场真跑一次对账，红格必须为 0；
//     ③ 名册自己得是硬货（witness 枚数下限、真源在盘、现场把数量词 +1 后**必须**变红 —— 这一发
//     才是"不是 presence 尺"的证人，§5 批次 315）。
// ---------------------------------------------------------------------------
function checkAgentsCellClaims() {
  var bad = [];
  var TOOL = 'audit-agents-cell-claims.js';
  var MIN_CELLS = 27;        // 它自己打印的逐格对照枚数下限（现读 27）—— 有格被跳过或删掉时"全绿"就没有内容
  // 这一族的正确形制是「只挡掉到地板之下」：涨的那一头是好事（多一项／多一枚 witness），改成等式就是把改进判红（批次 459 逐枚验证人时写明）。批次 459 现读 witness 4 枚（与地板齐平）
  var MIN_WITNESS = 4;       // 名册里"本尺亲自数真源"的那几枚，一步都不许退成只查句子在不在
  var ROOT = path.join(__dirname, '..');
  var toolPath = path.join(__dirname, TOOL);
  var src = '';
  try { src = fs.readFileSync(toolPath, 'utf8'); } catch (e) { src = ''; }
  if (!src) bad.push('tools/' + TOOL + ' 读不出来：尺本身不在盘上，第 47 项不许打印通过');

  // ---- a. 逐格对照真跑一次，格数从它自己打印的那行读回来（不许手抄，同批次 142/151/353）----
  var selfCells = null;
  var selfErr = null;
  if (!src) {
    selfErr = new Error('源码没读回来，自测也不跑 —— 这是"读不出"，不是"没东西要核"');
  } else {
    var rr = spawnSync(process.execPath, [toolPath, '--selftest'], { encoding: 'utf8', timeout: 60000 });
    if (rr.error) selfErr = rr.error;
    else if (rr.status !== 0) {
      selfErr = new Error('退出码 ' + rr.status + '，末行=' +
        JSON.stringify(String(rr.stdout || '').trim().split(/\r?\n/).pop()));
    } else {
      var mc = String(rr.stdout || '').match(/自测通过（共 (\d+) 格/);
      if (!mc) {
        selfErr = new Error('没打印那句「自测通过（共 N 格」，末行=' +
          JSON.stringify(String(rr.stdout || '').trim().split(/\r?\n/).pop()));
      } else selfCells = Number(mc[1]);
    }
  }
  // ⚠️ 这一格**不许早退**（第 46 项 K7/K8 撞出来的同一族）：自测红时 b/c/d 更要跑，
  //    否则"判据根本没接线"永远只有自测那一头能报。
  if (selfErr) {
    bad.push('状态格数对账的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败，不许因为"上一轮对过账"就打印通过');
  } else if (selfCells > MIN_CELLS) {
    bad.push('门面格子对账的地板比实跑松了 ' + (selfCells - MIN_CELLS) + ' 格（下限 ' + MIN_CELLS + '，实跑 ' + selfCells + '）—— 工具加了格子没人回来钉地板，那几格余量正是「删掉的那格不会自己喊」的藏身处（批次 459 把「钉到实跑」推广到 `*_SELF_MIN_CELLS` 与逐格对照那一族）：要么把这枚常量钉到实跑，要么在它上方写明为什么留余量');
  } else if (selfCells < MIN_CELLS) {
    bad.push('逐格对照只报了 ' + selfCells + ' 格（下限 ' + MIN_CELLS + '）—— 有格被跳过或删掉时「全绿」就没有内容；' +
      '「注入必红」与「读不出各占一格」两族尤其承重');
  }

  // ---- b. 当场真跑一次对账：红格必须为 0，读数形状也得对得上 ----
  var live = null;
  var liveErr = null;
  if (!src) liveErr = new Error('源码没读回来，对账也不跑');
  else {
    var rl = spawnSync(process.execPath, [toolPath], { encoding: 'utf8', timeout: 60000 });
    if (rl.error) liveErr = rl.error;
    else {
      var mm = String(rl.stdout || '').match(/CELLS-CLAIMS sites=(\d+) rows=(\d+) red=(\d+)/);
      if (!mm) {
        liveErr = new Error('没打印机器读数那行（CELLS-CLAIMS …），退出码 ' + rl.status + '，末行=' +
          JSON.stringify(String(rl.stdout || '').trim().split(/\r?\n/).pop()));
      } else {
        live = { sites: Number(mm[1]), rows: Number(mm[2]), red: Number(mm[3]), status: rl.status };
      }
    }
  }
  if (liveErr) bad.push('现场对账跑不成：' + String(liveErr));
  else if (live.status !== 0 || live.red !== 0) {
    bad.push('守则里那句「N 格」与真源不同步（红 ' + live.red + ' 格 / 退出码 ' + live.status + '）—— ' +
      '要么同轮把另一头改齐，要么往名册补证人；⛔ 不许把守则改成含糊说法（§1 不许删判据）');
  } else if (live.rows < live.sites) {
    bad.push('对账只报了 ' + live.rows + ' 行，名册却有 ' + live.sites + ' 枚 —— 没出行等于没审，这一格不许算过');
  }

  // ---- c. 名册自己得硬：witness 枚数下限、真源在盘、数量词现场 +1 后**必须**变红 ----
  var mod = null;
  try { mod = require('./' + TOOL); } catch (e) { mod = null; }
  if (!mod || !Array.isArray(mod.SITES) || typeof mod.audit !== 'function') {
    bad.push('tools/' + TOOL + ' 没把 SITES / audit 交回来 —— 本项只能薄委托真源，不许自己重抄一份判据');
  } else {
    var wit = mod.SITES.filter(function (s) { return s.kind === 'witness'; });
    if (wit.length < MIN_WITNESS) {
      bad.push('名册里只剩 ' + wit.length + ' 枚 witness（下限 ' + MIN_WITNESS + '）—— 退成"只查句子在不在"就是空尺');
    }
    var goneFiles = wit.filter(function (s) { return !fs.existsSync(path.join(ROOT, s.file)); }).map(function (s) { return s.file; });
    if (goneFiles.length) {
      bad.push('这些 witness 的真源不在盘上：' + goneFiles.join(' / ') + ' —— 数不到东西时只能报读不出，不许报通过');
    }
    var agentsTxt = '';
    try { agentsTxt = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8'); } catch (e) { agentsTxt = ''; }
    if (!agentsTxt) bad.push('AGENTS.md 读不出来 —— 反向对照没有地基，这一格不许跳过');
    else {
      var silent = [];
      wit.forEach(function (s) {
        var lines = String(agentsTxt).split(/\r?\n/);
        var hits = [];
        for (var i = 0; i < lines.length; i++) if (lines[i].indexOf(s.anchor) >= 0) hits.push(i);
        if (hits.length !== 1) { silent.push(s.sec + '（锚句现读 ' + hits.length + ' 处）'); return; }
        var m = s.numRe.exec(lines[hits[0]]);
        if (!m) { silent.push(s.sec + '（数量词那一形读不出）'); return; }
        var word = mod.num2cn(mod.cn2num(m[1]) + 1);
        if (!word) { silent.push(s.sec + '（+1 之后写不出数量词）'); return; }
        lines[hits[0]] = lines[hits[0]].replace(m[1], word);
        var bumped = lines.join('\n');
        var r = mod.audit({
          agents: bumped,
          read: function (rel) {
            try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch (e) { return null; }
          }
        });
        if (!r || r.red === 0) silent.push(s.sec + '（「' + m[1] + '」→「' + word + '」之后仍然全绿）');
      });
      if (silent.length) {
        bad.push('反向对照抓不住这一族：' + silent.join(' / ') +
          ' —— 数量词漂了却没人红，就是 §5 批次 315 禁的那把自指空尺');
      }
    }
  }

  // ---- d. 登记面：出口要指得到（工具页 + 交接稿）----
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红，不许塌进通过');
  else {
    if (toolsReadme.indexOf('audit-agents-cell-claims') < 0) {
      bad.push('tools/README.md 没登记 `audit-agents-cell-claims.js` —— 出口没人知道，下一轮照样拿眼睛数守则那几句');
    }
    if (toolsReadme.indexOf('第 47 项') < 0) {
      bad.push('tools/README.md 没把「第 47 项」与状态格数对账写在一起 —— 只在表里露过脸不算登记（口径同第 41 项 e 格）');
    }
  }
  var handover = '';
  try { handover = fs.readFileSync(path.join(ROOT, 'HANDOVER.md'), 'utf8'); } catch (e) { handover = ''; }
  if (!handover) bad.push('HANDOVER.md 读不出来 —— 命令示例那一面读不出单独红');
  else if (handover.indexOf('audit-agents-cell-claims') < 0) {
    bad.push('HANDOVER.md 里没有一处写 `audit-agents-cell-claims` —— 那正是下一轮接手的人要找的那一行出口');
  }

  if (bad.length) {
    fail('AGENTS 状态格数不许没有证人 不成立（症状：守则那句「N 格」与真源对不上，或尺/名册/登记断了）：\n      ' +
      bad.join('\n      ') +
      '\n      改的是那份接线与另一头的句子，不是放宽 `--selftest` 的夹具与下限');
    return;
  }

  pass('AGENTS 状态格数与真源逐格对上（' + selfCells + ' 格逐格对照当场真跑过，格数由它自己打印的那一行读回来；' +
    '现场对账红 0 / 名册 ' + (mod ? mod.SITES.filter(function (s) { return s.kind === 'witness'; }).length : 0) +
    ' 枚 witness 的真源都在盘上、数量词 +1 全部当场变红；工具页与交接稿两处登记都在）');
}


// 48. 工具索引表不许漏登 `check.js` 真点名的审计真源（真源 tools/audit-tool-index-coverage.js）
//     现场来历（批次 363 / 队列 #162）：`tools/README.md` 顶上那张表是另外两把尺的扫描面 ——
//     `audit-doc-selftest-counts.js` 的 `RE_ROW_TOOL` 只认表里那枚反引号，表里没行，那把尺自报的逐格数
//     就一直没有被登记面接住（批次 358 就是这么撞到的）。可当时**没有任何一尺问过「check.js 用的那些件
//     是不是都在表里」**：批次 358 现场量回 25 枚 `require` 里 4 枚没有行，本轮把口径放宽到「剥完注释后
//     源码里点名的文件名」（`spawnSync` + `path.join(__dirname,'x.js')` 那一族同样是"被调用"）量到
//     43 枚射程里 **7 枚**没有行。最坏的方向不是"文档少一行"，是腐烂往低可见度那一侧走：一把没人登记的
//     尺被改坏了，下一轮既不会有人从索引里找到它，也没有尺替他喊一声。
//     四面承重，判据全在真源那一侧，本项只薄委托读数、不重抄一条：① 它自己的逐格对照真跑；
//     ② **打印格数 == 源码里 `cell(` 调用点**（等式，不是手抄下限 —— 队列 #163 那笔债不再续）；
//     ③ 现场对账必须 `covered` 且射程/登记两枚读数都 >0，`unreadable` 与 `empty-scope` 各说各的话（§2 #12）；
//     ④ 活体翻面：拿**盘上真表**逐枚摘行，摘完必须让判定变红 —— 夹具全绿不等于真链不是恒真（§5 批次 315）。
//     ⑤ 同名两行（登记面歧义）单独一支判红，与「漏登／悬空」互不顶掉 —— 三份名单同屏才叫病历完整（队列 #166）。
//     ⑥ 行归属（落错表）单独一支判红（队列 #167）：`tools/` 的件被历轮 append 到页面**第二张**表底下时，
//       名字照样算"有登记"（`rowsOf` 只扫行首反引号），而接手的人从顶上那张名册找不到它 —— 现场 14 枚。
//       主索引表只认盘面结构：这一页第一张「表头 + 分隔行」的表；不认行号，也不认表头字样。
// ---------------------------------------------------------------------------
function checkToolIndexCoverage() {
  var bad = [];
  var TOOL = 'audit-tool-index-coverage.js';
  var toolPath = path.join(__dirname, TOOL);
  var src = '';
  try { src = fs.readFileSync(toolPath, 'utf8'); } catch (e) { src = ''; }
  if (!src) {
    fail('工具索引登记覆盖 不成立（症状：`tools/README.md` 那张表漏登了 `check.js` 真点名的件）：\n      ' +
      'tools/' + TOOL + ' 读不出来 —— 尺本身不在盘上，第 48 项不许打印通过');
    return;
  }

  // ---- a+b. 逐格对照真跑：格数从它自己打印那一行读回来，再与源码里的 `cell(` 调用点比等式 ----
  var sa = spawnSync(process.execPath, [toolPath, '--selftest'], { encoding: 'utf8', timeout: 60000 });
  var selfOut = String((sa && sa.stdout) || '');
  var selfCells = null;
  if (sa.error) bad.push('逐格对照没跑成：' + String(sa.error));
  else if (sa.status !== 0) {
    bad.push('逐格对照本身是红的：退出码 ' + sa.status + '，末行=' +
      JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
  } else {
    var ma = selfOut.match(/自测通过（共 (\d+) 格/);
    if (!ma) bad.push('没打印那句「自测通过（共 N 格」，末行=' + JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
    else selfCells = Number(ma[1]);
  }
  var callSites = -1;
  var fnAt = src.indexOf('function buildSelftest(');
  if (fnAt < 0) bad.push('读不出 `buildSelftest()` 那一段 —— 「打印格数 == `cell(` 调用点」这根等式没有右值');
  else {
    var tail48 = src.slice(fnAt);
    var fnEnd48 = tail48.search(/\r?\n\}\r?\n/);
    if (fnEnd48 < 0) bad.push('`buildSelftest()` 的收尾花括号读不出 —— 数不到调用点，这一格是读不出不是通过');
    else callSites = (tail48.slice(0, fnEnd48).match(/\bcell\('/g) || []).length;
  }
  if (selfCells !== null && callSites >= 0) {
    if (selfCells !== callSites) {
      bad.push('逐格对照打印 ' + selfCells + ' 格，源码里却有 ' + callSites + " 个 `cell(` 调用点 —— " +
        '有格被跳过或整段没登记时「全绿」就没有内容；补的是那一格，不是把等式改成两边都读不出');
    } else if (selfCells === 0) {
      bad.push('逐格对照 0 格、调用点也 0 个 —— 两边一起空掉不是通过，是把那把尺剥秃了（§5 批次 315）');
    }
  }
  // 承重的**族**必须真跑到（名字维度，不抄数）：摘掉任意一族，第 48 项就退成"只看有没有行"
  var famSeen = {};
  selfOut.split(/\r?\n/).forEach(function (l) {
    if (l.indexOf('[ok]') < 0) return;
    var mf = l.match(/\(([^)]+)\)/);
    if (mf) famSeen[mf[1]] = (famSeen[mf[1]] || 0) + 1;
  });
  var FAM_WANT = ['射程', '分格', '反方向', '两维', '空尺正控', '禁形', '表归属', '反向表归属'];
  if (sa.status === 0) {
    var missFam = FAM_WANT.filter(function (f) { return !famSeen[f]; });
    if (missFam.length) {
      bad.push('逐格对照里这些族一格都没走到：' + missFam.join(' / ') + ' —— 射程口径、读不出分格、' +
        '反方向悬空、两维同坏、空尺正控、同名两行禁形、双向行归属落错表是这根尺的八根柱子，塌一族就退成 presence 尺');
    }
  }

  // ---- c. 现场对账真跑一次：判定与两枚读数都要落地，四态各归各 ----
  var sc = spawnSync(process.execPath, [toolPath], { encoding: 'utf8', timeout: 60000 });
  var liveOut = String((sc && sc.stdout) || '');
  var live = null;
  if (sc.error) bad.push('现场对账跑不成：' + String(sc.error));
  else {
    var mc2 = liveOut.match(/TOOL-IDX state=(\S+) scope=(-?\d+) rows=(-?\d+) missing=(\d+) dangling=(\d+) ambig=(-?\d+) mis=(-?\d+)/);
    if (!mc2) {
      bad.push('现场对账没打印机器读数那行（TOOL-IDX state=… scope=… ），退出码 ' + sc.status + '，末行=' +
        JSON.stringify(liveOut.trim().split(/\r?\n/).pop()));
    } else {
      live = {
        state: mc2[1], scope: Number(mc2[2]), rows: Number(mc2[3]),
        missing: Number(mc2[4]), dangling: Number(mc2[5]), ambig: Number(mc2[6]), mis: Number(mc2[7]), status: sc.status
      };
    }
  }
  var namesOf = function (re) { var m = liveOut.match(re); return m ? m[1].trim() : '（名单没印出来）'; };
  if (live) {
    // 歧义**不挤进**下面那条 else-if 链：它与「漏登／悬空」是两维，谁都不许顶掉谁 —— 批次 366 量过
    // 那一族：老形状不是假绿，缺的是红因完整性。`ambig=-1` 只有在判定本身读不出时才合理，否则单独红（§2 #12）。队列 #166。
    if (live.ambig > 0) {
      bad.push('索引表同名两行 ' + live.ambig + ' 枚：' + namesOf(/同名两行 \d+ 枚：([^\r\n]+)/) +
        ' —— 一枚件一行：两行互相矛盾时读表的人按哪一行做事都可能错，而登记枚数按名字去重，「这里有歧义」在尺面上压根不印');
    } else if (live.ambig < 0 && live.state !== 'unreadable' && live.state !== 'empty-scope') {
      bad.push('现场对账判 ' + live.state + ' 却读不出歧义那一格（ambig=' + live.ambig + '）—— 读不出不许塌进「没有同名两行」（§2 #12）');
    } else if (live.state === 'ambiguous') {
      // 判定说歧义、读数说没有：下游只看那一行就会被顶掉，链尾又接不住（`state === 'ambiguous'` 那一支只核退码）。队列 #167 的 k6 同族。
      bad.push('判定 ambiguous 却印 ambig=0 —— 判定与读数不同向，这一格先当红');
    }
    // 行归属同样是**独立的一维**（队列 #167）：一枚件落错表不影响它"有没有被登记"，所以它不挤进下面那条 else-if 链。
    if (live.mis > 0) {
      bad.push('索引表落错表 ' + live.mis + ' 枚：' + namesOf(/落错表 \d+ 枚：([^\r\n]+)/) +
        ' —— tools/ 件只登记主索引表，根目录独有入口只登记独立入口表；应在的表由真盘身份决定，不许删行过关');
    } else if (live.mis < 0 && live.state !== 'unreadable' && live.state !== 'empty-scope') {
      bad.push('现场对账判 ' + live.state + ' 却读不出行归属那一格（mis=' + live.mis + '）—— 读不出不许塌进「没有落错表」（§2 #12）');
    } else if (live.state === 'misfiled') {
      bad.push('判定 misfiled 却印 mis=0 —— 判定与读数不同向，这一格先当红');
    }
    if (live.state === 'unreadable') {
      bad.push('现场对账读不出（scope=' + live.scope + '）—— 读不出单独占一格，既不许读成"全覆盖"，也不许读成"没有工具"（§2 #12）');
    } else if (live.state === 'empty-scope') {
      bad.push('现场对账射程或登记面为空（scope=' + live.scope + ' rows=' + live.rows + '）—— 那是尺自己空了，不是"都登记了"');
    } else if (live.missing > 0) {
      bad.push('索引表漏登 ' + live.missing + ' 枚 `check.js` 真点名的件：' + namesOf(/没登记 \d+ 枚：([^\r\n]+)/) +
        ' —— 补的是表里那一行，不是把射程口径改窄');
    } else if (live.dangling > 0) {
      bad.push('索引表有 ' + live.dangling + ' 行指向盘上不存在的那枚文件：' + namesOf(/悬空登记 \d+ 枚：([^\r\n]+)/) +
        ' —— 改名或删件的那一轮没回来收表，指向不存在的尺与没登记同害');
    } else if (live.state === 'ambiguous') {
      // 名单上面那一支已经点过名了，这一支只管「退码与判定一致」—— 不许让它掉进链尾那句「判定 covered 却退了」，
      // 那是假红因：判定明明是 ambiguous，抄给下游的话会把人送去改退码而不是改表。队列 #166。
      if (live.status !== 1) bad.push('判定 ambiguous 却退了 ' + live.status + ' —— 退码与判定不一致，下游只能信一个，这一格先当红');
    } else if (live.state === 'misfiled') {
      // 名单上面那一支已经点过名了，这一支只管退码 —— 让它掉进链尾「判定 covered 却退了」是假红因（口径同上 ambiguous 那一支）。
      if (live.status !== 1) bad.push('判定 misfiled 却退了 ' + live.status + ' —— 退码与判定不一致，下游只能信一个，这一格先当红');
    } else if (live.scope <= 0 || live.rows <= 0) {
      bad.push('判定是 covered 却报射程 ' + live.scope + ' / 登记 ' + live.rows + ' —— 一边数不到东西就不许说全覆盖');
    } else if (live.status !== 0) {
      bad.push('判定 covered 却退了 ' + live.status + ' —— 退码与判定不一致，下游只能信一个，这一格先当红');
    }
  }

  // ---- d. 活体翻面：拿盘上真表逐枚摘行，摘完必须让判定翻面 ----
  var sf = spawnSync(process.execPath, [toolPath, '--flip'], { encoding: 'utf8', timeout: 120000 });
  var flipOut = String((sf && sf.stdout) || '');
  var flip = null;
  if (sf.error) bad.push('摘行翻面跑不成：' + String(sf.error));
  else {
    var mf2 = flipOut.match(/TOOL-IDX-FLIP tested=(\d+) stubborn=(\d+)/);
    if (!mf2) {
      bad.push('摘行翻面没打印机器读数那行（TOOL-IDX-FLIP …），退出码 ' + sf.status + '，末行=' +
        JSON.stringify(flipOut.trim().split(/\r?\n/).pop()));
    } else flip = { tested: Number(mf2[1]), stubborn: Number(mf2[2]), status: sf.status };
  }
  if (flip) {
    if (flip.tested === 0) {
      bad.push('摘行翻面一处都没走成（tested=0）—— 那是"没得测"，不许读成"每一行都承重"');
    } else if (flip.stubborn > 0 || flip.status !== 0) {
      var mflip = flipOut.match(/尺是空的）：([^\r\n]+)/);
      bad.push('这些登记从盘上真表里摘掉之后判定纹丝不动（' + flip.stubborn + ' / ' + flip.tested + ' 枚）：' +
        (mflip ? mflip[1].trim() : '（名单没印出来，末行=' + JSON.stringify(flipOut.trim().split(/\r?\n/).pop()) + '）') +
        ' —— 第 48 项就退成了 §5 批次 315 禁的那把自指空尺');
    }
  }

  // ---- e. 登记面：出口要指得到（工具页 + 交接稿）----
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红，不许塌进通过');
  else {
    if (toolsReadme.indexOf(TOOL) < 0) {
      bad.push('tools/README.md 没登记 `' + TOOL + '` —— 这张表本身就是被核的东西，自己不在表里就是最讽刺的那一形');
    }
    if (toolsReadme.indexOf('第 48 项') < 0) {
      bad.push('tools/README.md 没把「第 48 项」与索引表覆盖写在一起 —— 只在表里露过脸不算登记（口径同第 41 项 e 格）');
    }
  }
  var handover = '';
  try { handover = fs.readFileSync(path.join(__dirname, '..', 'HANDOVER.md'), 'utf8'); } catch (e) { handover = ''; }
  if (!handover) bad.push('HANDOVER.md 读不出来 —— 命令示例那一面读不出单独红');
  else if (handover.indexOf(TOOL) < 0) {
    bad.push('HANDOVER.md 里没有一处写 `' + TOOL + '` —— 那正是下一轮接手的人要找的那一行出口');
  }

  if (bad.length) {
    fail('工具索引登记覆盖不许没有尺 不成立（症状：表里漏行 / 悬空行 / 尺与真源断了 / 尺是空的）：\n      ' +
      bad.join('\n      ') +
      '\n      改的是那张表与另一头的接线，不是放宽 `--selftest` 的夹具或摘掉翻面那一发');
    return;
  }

  pass('工具索引表与 check.js 的射程对上（逐格对照 ' + selfCells + ' 格 == 源码 ' + callSites +
    ' 个 `cell(` 调用点、八根柱子都在；现场 ' + live.scope + ' 枚射程全有登记、悬空 0、同名两行歧义 0、落错表 0；' +
    '盘上真表逐枚摘行 ' + flip.tested + ' 枚全部翻面；工具页与交接稿两处登记都在）');
}

// ---------------------------------------------------------------------------
// 50. 运行日志环容量复述对账（真源 tools/audit-ring-restated.js，队列 #205 / 批次 402）
//     现场来历（批次 395 猎手轮量到、批次 402 复量仍在）：`runtime-log-store.js` 里那枚 `var RING_MAX`
//     从 200 扩到 1200 时只同步了身边那几页，`docs/DEVELOPER.md` 那句「最近 200 条」到今天还是现在时 ——
//     而全仓没有一把尺问过"别的句子还写着几"（当年 `grep -rn "环容量\|RING_CLAIM" tools/ src/` 命中 0）。
//     形状与 §7.5 令牌口径同一族：不是没人知道真源，是**改真源那一发只改了自己身边**，复述点却散在十几处。
//     五根柱子（接线形状逐条抄第 44 项，那一支是这套形状的真源）：a 逐格对照真跑 + **打印格数 == 真源里
//     `record('` 调用点**（等式优先，右值读不出才退回地板；口径同队列 #163 那笔债）+ 格名逐枚点名在场；
//     b 真仓当场对账（不许只信退出码 —— 要拿到复述点读数，防"扫不到所以绿"，§2 #21）；c 判据真接在执行段；
//     d 登记面（README 把规矩指到尺、tools/README 把文件名与「第 50 项」写在同一页）；e 本项不许退回
//     「自测红 ⇒ 早退」那一形（队列 #165：一红就 return，b～e 四族整轮静音，而它自己正红着等于两头发不出声）。
//     三张面分开记账：**台账面**（CHANGELOG／HANDOVER／docs/AGENTS-why，append-only 不许回改）只登记不判、
//     **构建产物**（page.js）只计数（判的是 `src/page/` 片段，改片段必然带着改这句）、其余跟踪文件才是**活面**。
//     判据全在真源那一侧，本项只薄委托读数、不重抄一条（§5「同一件事有两把尺时，红的是其中一把」同族）。
// ---------------------------------------------------------------------------
function checkRingRestated() {
  var TOOL = 'audit-ring-restated.js';
  var bad = [];
  var mod = null;
  try {
    mod = require(path.join(__dirname, TOOL));
  } catch (e) {
    bad.push(TOOL + ' 读不出来或 require 失败：' + String((e && e.message) || e) +
      '\n      尺的真源都读不到时不许打印通过（§2 #12：不知道 ≠ 没问题）；这一格不早退，后面的独立判据照跑');
  }

  // ---- a. 逐格对照真跑：格数从它自己打印那一行读回来，再与真源里的 `record('` 调用点比等式 ----
  var cells = null;
  var selfErr = null;
  var selfOut = '';
  for (var attempt = 0; attempt < 2; attempt++) {
    var rr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    selfErr = rr.error || null;
    if (!rr.error || rr.error.code === 'ETIMEDOUT') {   // 只有"起不来"值得重试
      selfOut = String(rr.stdout || '');
      if (rr.status !== 0) {
        selfErr = new Error('退出码 ' + rr.status + '，末行=' +
          JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
      } else {
        var mc = selfOut.match(/自测通过（共 (\d+) 格）/);
        if (!mc) {
          selfErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' +
            JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
        } else cells = Number(mc[1]);
      }
      break;
    }
  }
  var RING_RESTATE_SELF_MIN_CELLS = 14;   // 只在等式右值读不出时兜底（地板不许散在字符串里，队列 #163）；批次 459 钉到等式右值（现读 14）
  var callSites = -1;
  var toolSrc = '';
  try { toolSrc = fs.readFileSync(path.join(__dirname, TOOL), 'utf8'); } catch (e) { toolSrc = ''; }
  var fnAt = toolSrc.indexOf('function selftest()');
  if (fnAt < 0) bad.push('读不出真源里 `function selftest()` 那一段 —— 「打印格数 == `record(` 调用点」这根等式没有右值');
  else {
    var tail50 = toolSrc.slice(fnAt);
    var tailEnd50 = tail50.search(/\r?\n\}\r?\n/);
    if (tailEnd50 < 0) bad.push('`selftest()` 的收尾花括号读不出 —— 数不到调用点，这一格是读不出不是通过');
    else callSites = (tail50.slice(0, tailEnd50).match(/\brecord\('/g) || []).length;
  }
  // ⚠️ 这一格**不许早退**（队列 #165 那道形状闸）：b～e 四族各自承重，一红就 return 等于把病历撕掉半页。
  if (selfErr) {
    bad.push('环容量复述的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败：「三张面分账真在承重」这句话不能靠上一轮的绿灯续着；这一格不早退，b～e 四族照跑');
  } else if (cells !== null && callSites >= 0) {
    if (cells !== callSites) {
      bad.push('逐格对照打印 ' + cells + ' 格，真源里却有 ' + callSites + " 个 `record('` 调用点 —— " +
        '有格被跳过或整段没登记时「全绿」就没有内容；补的是那一格，不是把等式改成两边都读不出');
    } else if (cells === 0) {
      bad.push('逐格对照 0 格、调用点也 0 个 —— 两边一起空掉不是通过，是把那把尺剥秃了（§5 批次 315）');
  } else if (RING_RESTATE_SELF_MIN_CELLS !== callSites) {
    bad.push('环述对账的兜底地板与等式右值对不上：地板 ' + RING_RESTATE_SELF_MIN_CELLS + '，真源 selftest 体里数回来的调用点 ' + callSites + ' 个 —— 地板若钉在往年那一发，等式读不出那一退就等于没兜（批次 459 把兜底地板也钉到等式右值）');
  }
  } else if (cells !== null && cells < RING_RESTATE_SELF_MIN_CELLS) {
    bad.push('等式右值读不出，按地板兜：只报了 ' + cells + ' 格（下限 ' + RING_RESTATE_SELF_MIN_CELLS +
      '）—— 有格被跳过或删掉时，"全绿"这两个字就没有内容');
  }
  // ⚠️ 格数对得上不等于各格都在：摘掉「台账面只登记不判」那一格，这把尺就会去判 CHANGELOG 违纪（那些历史句子
  //    append-only 根本改不回）；摘掉「一处都没扫到」那一格，它退成一把永远绿的空尺。所以要逐枚点名。
  var RING_CELLS = ['干净夹具', '真源从盘上读回', '真源读不出要单独一格', '真源两枚互不相同',
    '现在时写 200 条要红', '同行带史实掩码', '掩码落在同一段的上一行', '台账面只登记不判',
    '构建产物只计数', '环内观测条数不许当成容量断言', '别的常数', '一处都没扫到', '扫描面为空', '扫描面读不出'];
  if (!selfErr) {
    RING_CELLS.forEach(function (needle) {
      if (selfOut.indexOf(needle) < 0) {
        bad.push('自测里少了「' + needle + '」那一格 —— 该格被删后，"台账被误判／掩码失效／正则空转／' +
          '观测读数被当成容量承诺"都不会再有人证');
      }
    });
  } else {
    bad.push('自测输出读不出 —— 那 ' + RING_CELLS.length + ' 格此刻没有证人，单独占一格，不许读成「都在」');
  }

  // ---- b. 真仓当场对账（不许只信工具退出码：这一格要拿到复述点读数，防"扫不到所以绿"）----
  var res = null;
  if (mod) {
    try {
      var sc = mod.readRealScope();
      res = mod.auditFiles({ files: sc.files, truth: sc.truth, scopeReadable: sc.scopeReadable });
    } catch (e) {
      bad.push('环容量真仓对账自己抛了：' + String((e && e.message) || e) + ' —— 抛掉不等于没问题');
    }
  } else {
    bad.push('环容量复述对账读不出 —— 真源不在手，这一族没有证人，其他独立判据照跑');
  }
  var RING_STATES = ['ok', 'violation', 'no-claim', 'truth-unreadable', 'scope-unreadable', 'scope-empty'];
  if (res) {
    if (!res.ok) {
      bad.push('容量复述面有 ' + res.problems.length + ' 条不成（state=' + res.state + '）：\n      ' +
        res.problems.join('\n      ') +
        '\n      改的是活面那几句复述（换成真源／删掉那个数改成出口句／确实是当时的数就补史实掩码），' +
        '不是 `RING_RX`、`MASK` 那两张表，更不是把 `var RING_MAX` 改回旧数');
    }
    if (RING_STATES.indexOf(res.state) < 0) {
      bad.push('判定读出一个不在册的态「' + res.state + '」—— 六态之外没有含义，下游按哪一支都不对（§2 #12）');
    }
    res.warnings.forEach(function (w) { warn('环容量复述（只告警不红）：' + w); });
    // 活面一枚复述点都没识别到，而卫生那一格没红 = 句子被整体改写成别的说法，这把尺从此扫不到东西（§2 #21）
    if (res.claims.length === 0 && !res.problems.some(function (p) { return /一处容量复述都没扫到|一枚文件都没拿到/.test(p); })) {
      bad.push('真仓识别到 0 枚复述点，可卫生那一格却没红 —— 说明活面句子被整体改写了，这把尺现在扫不到东西（§5 空尺）');
    }
  }

  // ---- c. 判据真接在 check.js 身上（删了调用点，函数留着照样"全绿"）----
  var selfSrc = '';
  try {
    selfSrc = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8');
  } catch (e) { selfSrc = ''; }
  var selfWiring = wiringFace(selfSrc);   // 队列 #287：定义锚／执行段锚／委托锚都只问有效行
  if (!selfSrc) {
    bad.push('读不回 check.js 自己 —— 这一项接没接线量不到，单独说话（不许塌进通过）');
  } else {
    // ⚠️ 割的是**执行段**那一发，不是"全文件出现几次"；锚点写法与口径同第 44 项 c 格
    var execAt50 = selfWiring.indexOf("console.log('\\nOmitone 工程自检");
    if (execAt50 < 0) {
      bad.push('读不出 check.js 的执行段锚点 —— 接没接线量不到，单独说话（也不许塌进"没接线"）');
    } else {
      // ⚠️ 定义那一支按**行首锚**（裸 indexOf 是自指空尺，口径同第 43 项 c 格那条注释）
      if (!/^function checkRingRestated\(\) \{/m.test(selfWiring)) {
        bad.push('check.js 行首没有 `function checkRingRestated` 这个定义，可它正在跑 —— 名字或写法被改过，' +
          '台账里那条「第 50 项」指的实现已经不叫这个名');
      }
      if (selfWiring.slice(execAt50).indexOf('\ncheckRingRestated();') < 0) {
        bad.push('执行段里没有**顶格**那一发 `checkRingRestated();` —— 调用点被搬进条件里／缩进了／改名了，' +
          '这一项要么不跑要么看人脸色才跑，而输出里连一句"跳过"都没有');
      }
    }
  }

  // ---- d. 登记面：README 把规矩指到尺，tools/README 把文件名与「第 50 项」写在同一页 ----
  var readmeText = '';
  try { readmeText = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8'); } catch (e) { readmeText = ''; }
  if (!readmeText) bad.push('README.md 读不出来 —— 登记面读不出单独红，不许塌进通过');
  else {
    var ringLines = readmeText.split(/\r?\n/).filter(function (l) { return l.indexOf('RING_MAX') >= 0 || l.indexOf('环容量') >= 0; });
    if (!ringLines.length) bad.push('README.md 没有一处提到环容量真源 `var RING_MAX` —— 只立尺不讲规矩，下一轮照样各页各写一份数');
    else if (!ringLines.some(function (l) { return l.indexOf('audit-ring-restated.js') >= 0 || l.indexOf('第 50 项') >= 0; })) {
      bad.push('README.md 那句环容量没指到出口（`audit-ring-restated.js` 或「第 50 项」）—— 只讲道理不指尺，等于没有尺');
    }
  }
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红');
  else if (toolsReadme.indexOf('audit-ring-restated.js') < 0) bad.push('tools/README.md 没登记 `audit-ring-restated.js` 这把尺');
  else if (toolsReadme.indexOf('第 50 项') < 0) bad.push('tools/README.md 没把「第 50 项」与环容量复述对账写在一起 —— 只在表里露过脸不算登记（口径同第 41 项 e 格）');

  // ---- e. 形状自证：本项自己不许退回「自测红 ⇒ 早退」那一形（口径同第 42/44 项 e 格）----
  assertEarlyExitShape(bad, selfSrc, 'checkRingRestated', /^  if \(selfErr\) \{([\s\S]*?)^  \}/m, '环容量自测红那一块', true);
  assertEarlyExitShape(bad, selfSrc, 'checkRingRestated', /^  \} catch \(e\) \{([\s\S]*?)^  \}/m, '环容量顶部真源', true);

  if (bad.length) {
    fail('运行日志环容量复述对账不成立（症状：真源早已扩容，某一页还在用现在时教人"最近 200 条"）：\n      ' +
      bad.join('\n      ') +
      '\n      改的是那一页的数（或把数删掉改成出口句），不是那两张判据表');
    return;
  }

  pass('环容量复述对账（' + cells + ' 格逐格对照当场真跑过，格数由真源里 `record(` 调用点数出来对上的；' +
    '真仓 ' + (res ? res.faces + ' 份活面带复述点、等值或带掩码 ' + res.claims.length +
      ' 枚（台账面另计 ' + res.hist + ' 枚、构建产物另计 ' + res.build + ' 枚只计数）' : '读不出') +
    '；判据接在 check.js 执行段；README 与 tools/README 两处登记都在）');
}

// ---------------------------------------------------------------------------
// 51. 诊断规则表形状对账（真源 tools/audit-rule-shape.js，队列 #206 / 批次 403）
//     现场来历：`tools/browser-e2e.js` 的规则表四拍（批次 397 / 队列 #198）把快照写成
//     `Array.isArray(src[k]) ? src[k].slice() : src[k]` —— 原始值按值、数组按拷贝、**对象按引用**；
//     `diff()` 又逐键比 `JSON.stringify`，于是「往规则对象肚子里加一枚对象值字段」那一型：比对恒等、
//     还原是空操作、毒液顺着 require 缓存漏给后面每一场（批次 384 撞过同族）。今天盘上对象值键 **0** 枚，
//     所以这一把尺判的不是今天的错，是「下一发加字段那一轮会不会静默无人知」（作者 2026-12-16 裁
//     「A 立形状尺 ＋ 射程同时管两处」；#198 登记时那句「选 B 必须连形状尺一起立」同源）。
//     五根柱子（接线形状抄第 50 项，那一支是这套形状最新的真源）：a 逐格对照真跑 + 打印格数 == 真源里
//     `record('` 调用点（等式优先，右值读不出才退回地板）+ 格名逐枚点名在场；b 真仓当场对账（不许只信
//     退出码 —— 要拿到枚数／键集／四处落点的读数，防"扫不到所以绿"，§2 #21）；c 判据真接在执行段；
//     d 登记面（`libs/diagnose.js` 规则表头上那一句把"加字段"指到尺、tools/README 把文件名与「第 51 项」
//     写在同一页）；e 本项不许退回「自测红 ⇒ 早退」那一形（队列 #165）。
//     判据全在真源那一侧，本项只薄委托读数、不重抄一条（§5「同一件事有两把尺时，红的是其中一把」同族）。
// ---------------------------------------------------------------------------
function checkRuleShape() {
  var TOOL = 'audit-rule-shape.js';
  var bad = [];
  var mod = null;
  try {
    mod = require(path.join(__dirname, TOOL));
  } catch (e) {
    bad.push(TOOL + ' 读不出来或 require 失败：' + String((e && e.message) || e) +
      '\n      尺的真源都读不到时不许打印通过（§2 #12：不知道 ≠ 没问题）；这一格不早退，后面的独立判据照跑');
  }

  // ---- a. 逐格对照真跑：格数从它自己打印那一行读回来，再与真源里的 `record('` 调用点比等式 ----
  var cells = null;
  var selfErr = null;
  var selfOut = '';
  for (var attempt = 0; attempt < 2; attempt++) {
    var rr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    selfErr = rr.error || null;
    if (!rr.error || rr.error.code === 'ETIMEDOUT') {   // 只有"起不来"值得重试
      selfOut = String(rr.stdout || '');
      if (rr.status !== 0) {
        selfErr = new Error('退出码 ' + rr.status + '，末行=' +
          JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
      } else {
        var mc = selfOut.match(/自测通过（共 (\d+) 格）/);
        if (!mc) {
          selfErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' +
            JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
        } else cells = Number(mc[1]);
      }
      break;
    }
  }
  var RULE_SHAPE_SELF_MIN_CELLS = 16;   // 只在等式右值读不出时兜底（地板不许散在字符串里，队列 #163）；批次 459 钉到等式右值（现读 16）
  var callSites = -1;
  var toolSrc = '';
  try { toolSrc = fs.readFileSync(path.join(__dirname, TOOL), 'utf8'); } catch (e) { toolSrc = ''; }
  var fnAt = toolSrc.indexOf('function selftest()');
  if (fnAt < 0) bad.push('读不出真源里 `function selftest()` 那一段 —— 「打印格数 == `record(` 调用点」这根等式没有右值');
  else {
    var tail51 = toolSrc.slice(fnAt);
    var tailEnd51 = tail51.search(/\r?\n\}\r?\n/);
    if (tailEnd51 < 0) bad.push('`selftest()` 的收尾花括号读不出 —— 数不到调用点，这一格是读不出不是通过');
    else callSites = (tail51.slice(0, tailEnd51).match(/\brecord\('/g) || []).length;
  }
  // ⚠️ 这一格**不许早退**（队列 #165 那道形状闸）：b～e 四族各自承重，一红就 return 等于把病历撕掉半页。
  if (selfErr) {
    bad.push('规则表形状的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败：「快照那四处落点真在承重」这句话不能靠上一轮的绿灯续着；这一格不早退，b～e 四族照跑');
  } else if (cells !== null && callSites >= 0) {
    if (cells !== callSites) {
      bad.push('逐格对照打印 ' + cells + ' 格，真源里却有 ' + callSites + " 个 `record('` 调用点 —— " +
        '有格被跳过或整段没登记时「全绿」就没有内容；补的是那一格，不是把等式改成两边都读不出');
    } else if (cells === 0) {
      bad.push('逐格对照 0 格、调用点也 0 个 —— 两边一起空掉不是通过，是把那把尺剥秃了（§5 批次 315）');
  } else if (RULE_SHAPE_SELF_MIN_CELLS !== callSites) {
    bad.push('句式形状对账的兜底地板与等式右值对不上：地板 ' + RULE_SHAPE_SELF_MIN_CELLS + '，真源 selftest 体里数回来的调用点 ' + callSites + ' 个 —— 地板若钉在往年那一发，等式读不出那一退就等于没兜（批次 459 把兜底地板也钉到等式右值）');
  }
  } else if (cells !== null && cells < RULE_SHAPE_SELF_MIN_CELLS) {
    bad.push('等式右值读不出，按地板兜：只报了 ' + cells + ' 格（下限 ' + RULE_SHAPE_SELF_MIN_CELLS +
      '）—— 有格被跳过或删掉时，"全绿"这两个字就没有内容');
  }
  // ⚠️ 格数对得上不等于各格都在：摘掉「对象值键那一型」那格，这把尺就退回看不见 #206 本尊；
  //    摘掉「锚点命中 0 行」那格，落点被改名时它会静默放行。所以要逐枚点名。
  var RULE_CELLS = ['干净夹具 0 红', 'CANON 与盘上现行键集对得上', '加一枚原始值字段要红并点名',
    '值类漂移要红', '对象值键要单独判 unsafe', '数组里装对象要红', '正则／方法／null 各占一名',
    '缺 CANON 里的键要红并点名', '规则表 0 枚要单独一格', 'RULES 读不出要单独一格',
    '快照动态枚键要放行', '快照写死键名要红并列出缺的', '还原那一发写死要红',
    '锚点命中 0 行要落 site-unreadable', '真仓四处快照落点全部动态枚键', '判定态六格名册在场'];
  if (!selfErr) {
    RULE_CELLS.forEach(function (needle) {
      if (selfOut.indexOf(needle) < 0) {
        bad.push('自测里少了「' + needle + '」那一格 —— 该格被删后，"对象值漏毒／还原写死／' +
          '落点被改名／CANON 自己漂了"都不会再有人证');
      }
    });
  } else {
    bad.push('自测输出读不出 —— 那 ' + RULE_CELLS.length + ' 格此刻没有证人，单独占一格，不许读成「都在」');
  }

  // ---- b. 真仓当场对账（不许只信工具退出码：这一格要拿到枚数与落点读数，防"扫不到所以绿"）----
  var res = null;
  if (mod) {
    try { res = mod.auditReal(); } catch (e) {
      bad.push('规则表形状真仓对账自己抛了：' + String((e && e.message) || e) + ' —— 抛掉不等于没问题');
    }
  } else {
    bad.push('规则表形状对账读不出 —— 真源不在手，这一族没有证人，其他独立判据照跑');
  }
  var SHAPE_STATES = mod && Array.isArray(mod.STATES) ? mod.STATES : [];
  var WANT_KEYS = mod && Array.isArray(mod.CANON_KEYS) ? mod.CANON_KEYS.length : -1;
  var WANT_SITES = mod && Array.isArray(mod.SITES) ? mod.SITES.length : -1;
  if (res) {
    if (SHAPE_STATES.indexOf(res.state) < 0) {
      bad.push('判定读出一个不在册的态「' + res.state + '」—— 六态之外没有含义，下游按哪一支都不对（§2 #12）');
    }
    if (res.state !== 'ok') {
      bad.push('规则表形状面有 ' + (res.bad.length + res.unsafe.length + res.siteBad.length) + ' 条不成（state=' + res.state + '）：\n      ' +
        res.why.concat(res.bad, res.unsafe, res.siteBad).join('\n      ') +
        '\n      改的是那一枚字段本身（收进原始值／改快照那一发让它动态枚键），不是 `CANON` 那张表，' +
        '更不是把落点锚词改成尺扫不到的写法');
    }
    // 读数自己也得站得住：枚数、键集、落点数任一为 0 都说明扫描面空了（§5 空尺）
    if (!(res.rules > 0)) bad.push('真仓规则枚数读回 ' + res.rules + ' —— 没有可比的对象就不许打印成立（§2 #12）');
    if (WANT_KEYS >= 0 && res.keys.length !== WANT_KEYS) {
      bad.push('盘上现行键集 ' + res.keys.length + ' 枚与 CANON ' + WANT_KEYS + ' 枚对不上（' +
        res.keys.join('/') + '）—— 这一格红的时候说明形状已经变了，而 state 却没跟着红，判据漏了一型');
    }
    if (WANT_SITES >= 0 && res.sites.length !== WANT_SITES) {
      bad.push('登记在册的快照落点 ' + WANT_SITES + ' 处，实扫 ' + res.sites.length + ' 处 —— 少扫一处等于那一处没人管');
    }
    if (!(res.claims > 0)) bad.push('真仓识别到 0 枚键位读数，可 state 却没红 —— 说明扫描被整体改空了，这把尺现在扫不到东西（§5 空尺）');
    (res.why || []).forEach(function (w) {
      if (/命中 0 行/.test(w)) warn('规则表形状（落点锚词待核，已按 site-unreadable 挡线）：' + w);
    });
  }

  // ---- c. 判据真接在 check.js 身上（删了调用点，函数留着照样"全绿"）----
  var selfSrc = '';
  try {
    selfSrc = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8');
  } catch (e) { selfSrc = ''; }
  var selfWiring = wiringFace(selfSrc);   // 队列 #287：定义锚／执行段锚／委托锚都只问有效行
  if (!selfSrc) {
    bad.push('读不回 check.js 自己 —— 这一项接没接线量不到，单独说话（不许塌进通过）');
  } else {
    var execAt51 = selfWiring.indexOf("console.log('\\nOmitone 工程自检");
    if (execAt51 < 0) {
      bad.push('读不出 check.js 的执行段锚点 —— 接没接线量不到，单独说话（也不许塌进"没接线"）');
    } else {
      // ⚠️ 定义那一支按**行首锚**（裸 indexOf 是自指空尺，口径同第 43 项 c 格那条注释）
      if (!/^function checkRuleShape\(\) \{/m.test(selfWiring)) {
        bad.push('check.js 行首没有 `function checkRuleShape` 这个定义，可它正在跑 —— 名字或写法被改过，' +
          '台账里那条「第 51 项」指的实现已经不叫这个名');
      }
      if (selfWiring.slice(execAt51).indexOf('\ncheckRuleShape();') < 0) {
        bad.push('执行段里没有**顶格**那一发 `checkRuleShape();` —— 调用点被搬进条件里／缩进了／改名了，' +
          '这一项要么不跑要么看人脸色才跑，而输出里连一句"跳过"都没有');
      }
    }
  }

  // ---- d. 登记面：规则表头上那句把"加字段"指到尺，tools/README 把文件名与「第 51 项」写在同一页 ----
  var diagSrc = '';
  try { diagSrc = fs.readFileSync(path.join(__dirname, '..', 'libs', 'diagnose.js'), 'utf8'); } catch (e) { diagSrc = ''; }
  if (!diagSrc) bad.push('libs/diagnose.js 读不出来 —— 登记面读不出单独红，不许塌进通过');
  else {
    // 落点必须就在 `var RULES = [` 头顶那几行注释里：加字段的人先看见表头，才不会翻到别处去找规矩
    var headAt = diagSrc.indexOf('var RULES = [');
    if (headAt < 0) bad.push('libs/diagnose.js 里读不出 `var RULES = [` 那一站 —— 登记面没有落点，单独说话');
    else {
      var head = diagSrc.slice(Math.max(0, headAt - 1200), headAt);
      if (head.indexOf('audit-rule-shape.js') < 0 && head.indexOf('第 51 项') < 0) {
        bad.push('规则表头顶那几行注释没把"加字段"指到出口（`audit-rule-shape.js` 或「第 51 项」）—— ' +
          '只立尺不讲规矩，下一发加字段的人根本不知道有这把尺在等他');
      }
    }
  }
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红');
  else if (toolsReadme.indexOf('audit-rule-shape.js') < 0) bad.push('tools/README.md 没登记 `audit-rule-shape.js` 这把尺');
  else if (toolsReadme.indexOf('第 51 项') < 0) bad.push('tools/README.md 没把「第 51 项」与规则表形状对账写在一起 —— 只在表里露过脸不算登记（口径同第 41 项 e 格）');

  // ---- e. 形状自证：本项自己不许退回「自测红 ⇒ 早退」那一形（口径同第 42/44/50 项 e 格）----
  assertEarlyExitShape(bad, selfSrc, 'checkRuleShape', /^  if \(selfErr\) \{([\s\S]*?)^  \}/m, '规则表形状自测红那一块', true);
  assertEarlyExitShape(bad, selfSrc, 'checkRuleShape', /^  \} catch \(e\) \{([\s\S]*?)^  \}/m, '规则表形状顶部真源', true);

  if (bad.length) {
    fail('诊断规则表形状对账不成立（症状：往规则对象肚子里加一枚字段之后，四拍的比对恒等、还原是空操作）：\n      ' +
      bad.join('\n      ') +
      '\n      改的是那一枚字段的值类或那两处快照，不是 `CANON` 那张表');
    return;
  }

  pass('规则表形状对账（' + cells + ' 格逐格对照当场真跑过，格数由真源里 `record(` 调用点数出来对上的；' +
    '真仓 ' + (res ? res.rules + ' 枚 × 现行 ' + res.keys.length + ' 键、键位读数 ' + res.claims +
      ' 枚逐枚入账、' + res.sites.length + ' 处快照落点全覆盖（动态枚 ' +
      res.sites.filter(function (s) { return s.state === 'dynamic'; }).length + ' 处）' : '读不出') +
    '；判据接在 check.js 执行段；规则表头顶与 tools/README 两处登记都在）');
}
// ---------------------------------------------------------------------------
// 52. 台账指针复量（真源 tools/recheck-ledger-pointers.js，队列 #213 / 批次 410；门面→台账那一面见 #214 / 批次 411）
//     现场来历：批次 409 往两本台账各插一段（CHANGELOG +14 行、HANDOVER +11 行），把 408 钉在**别的文件**
//     上的 4 枚 `文件:行号`（共 **7 处**引用）全部顶偏，而 `--exits`、`check.js`、`npm test` 三道全绿、
//     一声不出 —— 旧那把尺 `audit-live-pointers.js` 只判「最新段写死的号在该段自己的范围内对不对」，
//     被指的历史行不在它的射程里。真尺上岗当天 `--history` 复量到的存量：历轮 340 节 451 枚指针里按现行判据会红
//     59 条（drift 11／witness-absent 47／out-of-range 1），另有 77 枚带「当时」那一类掩码。作者 2026-12-16 裁**「A 只管落笔之后」**：
//     清算那 59 枚属改史、另排**条目 218**，这把尺只保证「本轮写下的号，落笔之后还指得住」——
//     口径同批次 390「扩面等于逼历史段改史的那条路不走」。
//     批次 411（队列 #214）加第三面：门面三页整页扫，但只吃目标落在两本台账的号 —— 台账在页首长一节，
//     门面里那枚硬号就漂一行，而第 43 项对文档指针只做越界检查、当场复量 6 枚指针里 0 枚判写死。
//     两条原方案都被读数否掉：「只在最新段那一维判」今天 0 枚对象＝永远绿的空尺（§5）；「加一种可解析
//     的散文形状」有 92% 的贴 0 反引号片段压根没声称量过、真断言里 70% 连目标都取不到（§2 #22 两枚数
//     不同口径），接进硬闸只会喂出一堆假红。射程边界：指向源码的号仍归第 43 项，这一面一枚都不登记。
//     五根柱子（接线形状抄第 50/51 项）：a 自测逐格对照真跑 + 打印格数 == 真源 `record('` 调用点 + 格名逐枚
//     点名在场；b 真仓当场复量（要拿到各面段区间与 15 桶读数（桶数名册现读真源 `BUCKETS`，批次 422 补进 `dead-landing`），台账两面靠段长上限防「节头正则被改坏 ⇒
//     一路扫到文件尾」那一形 —— 本轮探针 v1 正好踩过，§2 #21；门面三页吃整页，改拿盘上全文行数对账，
//     防止有人把整页面偷偷改成切片）；c 判据真接在执行段；d 登记面（tools/README 把文件名与
//     「第 52 项」写在同一页；本轮裁「钉号必须带档名」这条只登记进台账、不动门面，所以那条工序的证据
//     只能在 CHANGELOG／HANDOVER 里找）；e 本项不许退回「自测红 ⇒ 早退」那一形（队列 #165）。
// ---------------------------------------------------------------------------
function checkLedgerPointers() {
  var TOOL = 'recheck-ledger-pointers.js';
  var bad = [];
  var mod = null;
  try {
    mod = require(path.join(__dirname, TOOL));
  } catch (e) {
    bad.push(TOOL + ' 读不出来或 require 失败：' + String((e && e.message) || e) +
      '\n      尺的真源都读不到时不许打印通过（§2 #12：不知道 ≠ 没问题）；这一格不早退，后面的独立判据照跑');
  }

  // ---- a. 逐格对照真跑：格数从它自己打印那一行读回来，再与真源里的 `record('` 调用点比等式 ----
  var cells = null;
  var selfErr = null;
  var selfOut = '';
  for (var attempt = 0; attempt < 2; attempt++) {
    var rr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--selftest'],
      { encoding: 'utf8', timeout: 60000 });
    selfErr = rr.error || null;
    if (!rr.error || rr.error.code === 'ETIMEDOUT') {   // 只有"起不来"值得重试
      selfOut = String(rr.stdout || '');
      if (rr.status !== 0) {
        selfErr = new Error('退出码 ' + rr.status + '，末行=' +
          JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
      } else {
        var mc = selfOut.match(/自测通过（共 (\d+) 格）/);
        if (!mc) {
          selfErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' +
            JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
        } else cells = Number(mc[1]);
      }
      break;
    }
  }
  var LEDGER_SELF_MIN_CELLS = 35;   // 只在等式右值读不出时兜底（地板不许散在字符串里，队列 #163）；批次 459 钉到等式右值（现读 35）
  var callSites = -1;
  var toolSrc = '';
  try { toolSrc = fs.readFileSync(path.join(__dirname, TOOL), 'utf8'); } catch (e) { toolSrc = ''; }
  var fnAt = toolSrc.indexOf('function selftest()');
  if (fnAt < 0) bad.push('读不出真源里 `function selftest()` 那一段 —— 「打印格数 == `record(` 调用点」这根等式没有右值');
  else {
    var tail52 = toolSrc.slice(fnAt);
    var tailEnd52 = tail52.search(/\r?\n\}\r?\n/);
    if (tailEnd52 < 0) bad.push('`selftest()` 的收尾花括号读不出 —— 数不到调用点，这一格是读不出不是通过');
    else callSites = (tail52.slice(0, tailEnd52).match(/\brecord\('/g) || []).length;
  }
  // ⚠️ 这一格**不许早退**（队列 #165 那道形状闸）：b～e 四族各自承重，一红就 return 等于把病历撕掉半页。
  if (selfErr) {
    bad.push('台账指针的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败：「漂号真抓得住」这句话不能靠上一轮的绿灯续着；这一格不早退，b～e 四族照跑');
  } else if (cells !== null && callSites >= 0) {
    if (cells !== callSites) {
      bad.push('逐格对照打印 ' + cells + ' 格，真源里却有 ' + callSites + " 个 `record('` 调用点 —— " +
        '有格被跳过或整段没登记时「全绿」就没有内容；补的是那一格，不是把等式改成两边都读不出');
    } else if (cells === 0) {
      bad.push('逐格对照 0 格、调用点也 0 个 —— 两边一起空掉不是通过，是把那把尺剥秃了（§5 批次 315）');
  } else if (LEDGER_SELF_MIN_CELLS !== callSites) {
    bad.push('台账指针的兜底地板与等式右值对不上：地板 ' + LEDGER_SELF_MIN_CELLS + '，真源 selftest 体里数回来的调用点 ' + callSites + ' 个 —— 地板若钉在往年那一发，等式读不出那一退就等于没兜（批次 459 把兜底地板也钉到等式右值）');
  }
  } else if (cells !== null && cells < LEDGER_SELF_MIN_CELLS) {
    bad.push('等式右值读不出，按地板兜：只报了 ' + cells + ' 格（下限 ' + LEDGER_SELF_MIN_CELLS +
      '）—— 有格被跳过或删掉时，"全绿"这两个字就没有内容');
  }
  // ⚠️ 格数对得上不等于各格都在：摘掉「越界要红」那一格，把号写成 0 或负数就没人管；摘掉「裸号串」那一格，
  //    尺就吃进一串认不出指哪本的数字冒充工作量；摘掉「证人只落本行」那一格，同本台账互指会咬出假红。所以要逐枚点名。
  var POINTER_CELLS = ['干净夹具 0 红且落 hit', '号越界要红并打印现读行数',
    '证人不在那一行、整份有 ⇒ 红并给唯一新号 3', '证人全文找不到要红（那句「逐字取自」没出处）',
    '号指向指针自己那一行要落 self-ref（自指无判据）',
    '同档互指他行要落 self-cross（指回本档另一行，证人那一路不再吃它）',
    '同档互指即使证人真落在被指那一行也只落 self-cross（不给 hit）',
    '红名册两面分账：同一枚 self-cross 在最新面算红、在历轮面不算（面天生会漂）',
    '同行没证人要落 no-witness 且 0 红', '同行带「当时／被顶偏」要落 history-mask 且 0 红',
    // 批次 418／队列 #221：掩码那一格要**自带说明**。量到的形状是「历轮 140 枚掩码落在 25 行一行多枚号上」——
    // 行粒度掩码把它们一次全包，说明不印出来，「往掩码行追加一枚新号」在盘上就读不出来（那一枚的真症状是当天一声不出）。
    // 缺这一格则掩码词、前后位置、同行同被豁免的枚数三样都能被悄悄删掉，而历轮面照样印同一个计数。
    '掩码那一格自带掩码词、前后位置与同行同被豁免的枚数',
    '非断言句只登记 no-assertion（越界也不硬咬）', '证人形状筛：四种不合格、第五种合格',
    '反引号证人：纯命令拒、带中文或代码形收',
    // 批次 419／队列 #222：「CSS 属性形」那一格的正控与阴性对照。缺正控则 `overflow-wrap` 这种被连字符
    // 切成碎片的标识符继续报无出处（台账钉「全仓真源只有某一行」时咬出假红）；缺阴性对照则这一维可以靠把
    // 字符集放宽到永真来绿（§5 空尺那一族），而放宽一旦进红那一维还会当场造假红（批次 417 量到过三枚）。
    'CSS 属性形那一格：正控落 hit、严口径仍拒（放宽只进判真话那一维）',
    '阴性对照：连字符那一格只收整枚 ≥10 字的属性形，命令行碎片与短号仍不合格',
    '裸号串不能被当成指针吃进来',
    '目标档读不到要落 target-absent 并红', '区间写法两号都核且登记 range-shape',
    // ㊸～㊺（批次 417／队列 #220）：区间第二号与"本行全部候选"这两族。缺「第二号越界」则 `file:3-99`
    // 这种指不出去的区间一路绿灯；缺「较远候选落行算 hit」则台账自己的散文继续顶掉原文、把真话咬成假红；
    // 缺「抽不出证人只登记 no-witness」则放宽会被误用成"拿远处引用去全文撞"，凭空造出 drift 与红。
    '区间第二号越界或倒挂要红并点名第二号',
    '同行较远那枚候选落在被指那一行也算 hit（散文不再顶掉原文）',
    '最近处抽不出证人时只登记 no-witness，候选不许去全文造 drift',
    '找不到节头要读不出（不是通过）', '判定态名册 15 格在场且两面红名册分别恰 4／6 格',
    // ㊿～53（批次 422／队列 #225）：`dead-landing` 那一格与「出口句把手不当证人」那一手。缺「空行控」与
    // 「节标题控」则号落空照样一路绿（掩码只豁免判红、豁免不了门已塌）；缺「带把手放行」则本轮立的药方
    // 自己会把补把手那一手判红；缺「正常行不许抢道」则这一格会吞掉 hit 与 drift 两族；缺「命令形不当证人」
    // 则尺给的药方造出假红（本轮在门面真量到 2 枚），缺「非命令形照旧收」则那把闸可以靠一律拒收来绿。
    '同行那枚出口句把手不当证人：补把手这一手不许自己造出「没出处」那枚假红',
    '但普通反引号代码仍当证人（豁免不许扩成瞎：非命令形照旧收）',
    '号落在目标的空行且同行没把手 ⇒ dead-landing 并判红（旧那形它在范围内就一声不出）',
    '号落在别的节标题行也算门已塌（指错节比指空行更坏：读者会以为那节就是证人）',
    '同样落空但同行带一枚出口句把手 ⇒ 不判 red，落回原格并把「靠把手指路」写进红因（把手交第 43 项）',
    '号落在正常正文行时这一格不许抢道（证人落上仍是 hit，漂了仍是 drift）',
    // ㊻～㊾（批次 411／队列 #214）：门面→台账那一面。缺「只吃指向台账的号」则门面里那枚指向源码的
    // 硬号被第 52 项抢过来判，与第 43 项两头各咬一口；缺「漂号要红」这一面就是白扫，缺「围栏示例
    // 一枚都不判」则 tools/README 整页代码块全是假红，缺「『当时』落掩码」则历轮钉过的号无法留档。
    '门面那一面只吃指向台账的号（同行那枚代码号一枚都不登记）',
    '门面里指向台账的漂号要红并把新号写进红因（本轮接这一族就为这一格）',
    '门面那一面的围栏示例一枚都不判（漏这一手整页文档全是假红）',
    '门面里带「当时」形状的那枚落 history-mask，不被漂号判掉',
    '真仓各面读得出、当场 0 红且空转要出声'];
  if (!selfErr) {
    POINTER_CELLS.forEach(function (needle) {
      if (selfOut.indexOf(needle) < 0) {
        bad.push('自测里少了「' + needle + '」那一格 —— 该格被删后，"号写成 0／裸号串冒充指针／' +
          '同本互指咬成假红／非断言句硬判"都不会再有人证');
      }
    });
    if (POINTER_CELLS.length !== cells) {
      bad.push('点名名单 ' + POINTER_CELLS.length + ' 枚，真源只报了 ' + cells + ' 格 —— 名单与尺子长岔了，' +
        '逐枚点名退化成"数得到一个数"（§5 空尺）');
    }
  } else {
    bad.push('自测输出读不出 —— 那 ' + POINTER_CELLS.length + ' 格此刻没有证人，单独占一格，不许读成「都在」');
  }

  // ---- b. 真仓当场复量（不许只信工具退出码：要拿到各面段区间与逐桶读数，防"扫不到所以绿"）----
  var res = null;
  if (mod) {
    try { res = mod.auditReal(); } catch (e) {
      bad.push('台账指针真仓复量自己抛了：' + String((e && e.message) || e) + ' —— 抛掉不等于没问题');
    }
  } else {
    bad.push('台账指针复量读不出 —— 真源不在手，这一族没有证人，其他独立判据照跑');
  }
  var MAX_SEC_LINES = 200;   // 台账一节是几十行；读到几百行说明节头被改坏、段界一路扫到了文件尾
  if (res) {
    if (res.unreadable.length) {
      bad.push('各面里有 ' + res.unreadable.length + ' 份读不出（' + res.unreadable.join('、') +
        '）—— 这是**尺失效**，不是「本轮没钉号所以通过」（§2 #12）');
    }
    if (res.faces.length !== mod.FACES.length) {
      bad.push('真源在册 ' + mod.FACES.length + ' 面，当场只复量到 ' + res.faces.length + ' 面 —— 少掉那几面的号' +
        '这一轮没人复量，绿灯却照吞');
    }
    res.faces.forEach(function (f) {
      var len = f.sec[1] - f.sec[0];
      if (f.whole) {
        // 门面那一面天生吃整页，段区间必须等于盘上全文行数：不等于就是有人把整页面改成了切片，
        // 漏掉那半页的号从此没人复量，而绿灯照吞（§2 #12：这一格读不出也单独红，不许塌进通过）
        var total = -1;
        try {
          total = fs.readFileSync(path.join(__dirname, '..', f.face), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).length;
        } catch (e) { total = -1; }
        if (total < 0) {
          bad.push(f.label + ' 的整页行数读不回 —— 段区间对不对量不到，单独说话（不许塌进通过）');
        } else if (f.sec[0] !== 1 || f.sec[1] !== total) {
          bad.push(f.label + '（' + f.face + '）报的段区间是 ' + f.sec[0] + '..' + f.sec[1] +
            '，盘上全文有 ' + total + ' 行 —— 整页面被改成切片，漏掉的那半页没人复量');
        }
        return;
      }
      if (!(f.sec[0] >= 1) || len <= 0 || len > MAX_SEC_LINES) {
        bad.push(f.label + '（' + f.face + '）读到的段区间是 ' + f.sec[0] + '..' + f.sec[1] + '（' + len + ' 行，上限 ' + MAX_SEC_LINES +
          ' 行）—— 不是「最新那一段」的形状；节头正则被改坏时段界会一路吞到文件尾（本轮探针 v1 踩过那一发）');
      }
    });
    // ⚠️ 名册不许自证（§5「判据自指＝永远绿的空尺」）：上面 `res.faces.length !== mod.FACES.length` 两边同源，
    //    把第三面整段摘掉它照样对得上 —— 本轮反向验证刀 ④′ 实测就是这样（真源只剩两面，自测 21 格全绿、
    //    连「各面读得出」那一格都没出声）。所以门面有几页**只许从另一把尺的真源读回来**：第 43 项的 `PAGES`。
    var livePages = null;
    try {
      livePages = require(path.join(__dirname, 'audit-live-pointers.js')).PAGES || null;
    } catch (e) { livePages = null; }
    if (!livePages || !livePages.length) {
      bad.push('第 43 项的指令页名册 `audit-live-pointers.PAGES` 读不回 —— 门面那一面该有几页量不到，' +
        '单独说话，不许塌进「各面都在」');
    } else {
      var wholeFaces = res.faces.filter(function (f) { return f.whole; });
      var missDoors = livePages.filter(function (pg) {
        return !wholeFaces.some(function (f) { return f.face === pg; });
      });
      if (missDoors.length) {
        bad.push('门面名册里 ' + missDoors.length + ' 页没进第 52 项的射程（' + missDoors.join('、') +
          '）—— 第三面被摘掉或改名时，台账每轮在页首生长、门面那枚硬号照样漂，而两把尺一声不出');
      }
      var extraDoors = wholeFaces.filter(function (f) { return livePages.indexOf(f.face) < 0; });
      if (extraDoors.length) {
        bad.push('第 52 项多扫了 ' + extraDoors.length + ' 页不在名册里的整页面（' + extraDoors.map(function (f) {
          return f.face;
        }).join('、') + '）—— 射程自己长出去，与第 43 项那条名册就分叉了');
      }
    }
    var missing = mod.BUCKETS.filter(function (b) { return typeof res.counts[b] !== 'number'; });
    if (missing.length) bad.push('判定态读数缺 ' + missing.join('／') + ' 桶 —— 少一桶就是那条判据没入账，不是它等于 0');
    var ptrs = res.faces.reduce(function (n, f) { return n + f.rows.length; }, 0);
    var REDK = Array.isArray(mod.LIVE_RED) ? mod.LIVE_RED : null;
    if (!REDK) {
      bad.push('真源里读不出 `LIVE_RED` 名册 —— 红名单此刻没有证人，单独说话（不许拿一份手抄名单顶上，§2 #18）');
    } else {
      var redKeys = res.reds.filter(function (r) { return REDK.indexOf(r.bucket) < 0; });
      if (redKeys.length) {
        bad.push('复量吐出 ' + redKeys.length + ' 条红名册之外的桶（' + redKeys.map(function (r) {
          return r.bucket;
        }).join('／') + '）—— 名册是从真源读回来的，多出来意味着桶名与判据分叉了');
      }
      if (REDK.indexOf('self-cross') < 0) {
        bad.push('真源的 `LIVE_RED` 不含 self-cross —— 最新段那一族当场没人管，而这把尺照样报「会红 0 条」');
      }
      if (mod.SHARED_RED && mod.SHARED_RED.indexOf('self-cross') >= 0) {
        bad.push('真源的历轮名册 `SHARED_RED` 含 self-cross —— 历轮那块面天生会漂，判它等于逼每一轮回头改史');
      }
    }
    if (res.reds.length) {
      bad.push('台账最新段与门面里落下的号有 ' + res.reds.length + ' 枚今天指不住：\n      ' +
        res.reds.map(function (r) {
          return r.face + ':' + r.line + ' 指 `' + r.target + ':' + r.num + '` → ' + r.bucket + '：' + r.why;
        }).join('\n      ') +
        '\n      改的是**本轮那一句**（把号改成现读的新号，或干脆删掉号只留档名）；历轮段那 451 枚不在这把尺的' +
        '射程里（作者裁「A 只管落笔之后」，一次性清算另排条目 218）');
    }
    // 空尺对账：各面都读到了段、却一枚指针都没识别到，而卫生那一格没红 ⇒ 写法被整体改走了别的形状，尺从此扫不到东西（§2 #21）
    if (res.faces.length === mod.FACES.length && ptrs === 0 && !res.counts['no-object'] && !res.reds.length) {
      bad.push('真仓识别到 0 枚指针，可「空转」那一格却没红 —— 说明最新段的写法被整体改走了别的形状，这把尺现在扫不到东西');
    }
  }

  // ---- c. 判据真接在 check.js 身上（删了调用点，函数留着照样"全绿"）----
  var selfSrc = '';
  try {
    selfSrc = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8');
  } catch (e) { selfSrc = ''; }
  var selfWiring = wiringFace(selfSrc);   // 队列 #287：定义锚／执行段锚／委托锚都只问有效行
  if (!selfSrc) {
    bad.push('读不回 check.js 自己 —— 这一项接没接线量不到，单独说话（不许塌进通过）');
  } else {
    var execAt52 = selfWiring.indexOf("console.log('\\nOmitone 工程自检");
    if (execAt52 < 0) {
      bad.push('读不出 check.js 的执行段锚点 —— 接没接线量不到，单独说话（也不许塌进"没接线"）');
    } else {
      if (!/^function checkLedgerPointers\(\) \{/m.test(selfWiring)) {
        bad.push('check.js 行首没有 `function checkLedgerPointers` 这个定义，可它正在跑 —— 名字或写法被改过，' +
          '台账里那条「第 52 项」指的实现已经不叫这个名');
      }
      if (selfWiring.slice(execAt52).indexOf('\ncheckLedgerPointers();') < 0) {
        bad.push('执行段里没有**顶格**那一发 `checkLedgerPointers();` —— 调用点被搬进条件里／缩进了／改名了，' +
          '这一项要么不跑要么看人脸色才跑，而输出里连一句"跳过"都没有');
      }
    }
  }

  // ---- d. 登记面：tools/README 把文件名与「第 52 项」写在同一页；「钉号必须带档名」那条工序落在台账里 ----
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红');
  else if (toolsReadme.indexOf('recheck-ledger-pointers.js') < 0) bad.push('tools/README.md 没登记 `recheck-ledger-pointers.js` 这把尺');
  else if (toolsReadme.indexOf('第 52 项') < 0) bad.push('tools/README.md 没把「第 52 项」与台账指针复量写在一起 —— 只在表里露过脸不算登记（口径同第 41 项 e 格）');
  var ledgerText = '';
  ['CHANGELOG.md', 'HANDOVER.md'].forEach(function (f) {
    try { ledgerText += fs.readFileSync(path.join(__dirname, '..', f), 'utf8'); } catch (e) { ledgerText += ''; }
  });
  if (!ledgerText) bad.push('两本台账都读不出来 —— 「钉号必须带档名」那条工序的落点没有证人（本轮裁不动门面，所以它只记在台账）');
  else if (ledgerText.indexOf('钉号必须带档名') < 0) {
    bad.push('台账里没有「钉号必须带档名」那六个字 —— 本轮裁的是「登记进台账，不动门面」，那这条规矩此刻只活在台账里；' +
      '把它删了就等于把裸号串那一维的处置口径删了（`281／388／788` 这种号机器认不出指哪本）');
  }

  // ---- e. 形状自证：本项自己不许退回「自测红 ⇒ 早退」那一形（口径同第 42/44/50/51 项 e 格）----
  assertEarlyExitShape(bad, selfSrc, 'checkLedgerPointers', /^  if \(selfErr\) \{([\s\S]*?)^  \}/m, '台账指针自测红那一块', true);
  assertEarlyExitShape(bad, selfSrc, 'checkLedgerPointers', /^  \} catch \(e\) \{([\s\S]*?)^  \}/m, '台账指针顶部真源', true);

  if (bad.length) {
    fail('台账最新段指针复量不成立（症状：往台账插一段，把它上面钉的号顶偏了，三道闸一声不出）：\n      ' +
      bad.join('\n      ') +
      '\n      改的是本轮那一句的号（同行替换，别插新行 —— 插行会把别的号再顶偏一次）');
    return;
  }

  pass('台账最新段指针复量（' + cells + ' 格逐格对照当场真跑过，格数由真源里 `record(` 调用点数出来对上的；' +
    '真仓 ' + (res ? res.faces.map(function (f) {
      return f.face + ':' + f.sec[0] + '..' + f.sec[1];
    }).join(' / ') + ' 共 ' + res.faces.reduce(function (n, f) { return n + f.rows.length; }, 0) +
      ' 枚指针，命中 ' + res.counts.hit + '／当时掩码 ' + res.counts['history-mask'] +
      '／非断言 ' + res.counts['no-assertion'] + '／自指 ' + res.counts['self-ref'] +
      '／自指跨行 ' + res.counts['self-cross'] +
      '／读不出证人 ' + res.counts['no-witness'] + '，会红 0 条' : '读不出') +
    '；判据接在 check.js 执行段；tools/README 与台账两处登记都在）');
}
// 53. 文本文件里的 C0 控制字符（真源 tools/audit-ctrl-chars.js，队列 #215 / 批次 412）
//     现场来历（两枚真件都在自己身上）：批次 408 用 Python **非 raw 字符串**写反斜杠 b，转义被吃成 0x08 ——
//     `tools/README.md` 两枚 + `HANDOVER.md` 一枚；批次 407 同族是一枚裸回车。落盘之后编辑器看不见、
//     `grep` 照旧命中那一行、`--selftest`／`--exits`／`node tools/check.js` **三道全绿** —— 这一族的特征
//     就是「现成的尺都读不到它」。本轮重量的射程依据（`.workbuddy/t412-census-1fd1c8df.txt`，现读非抄旧数）：
//     跟踪名单 **259** 份，含控制符（已排除 TAB/LF、CR 只算裸 CR）的 **107** 份**全部**落在 .png(105)／
//     .bin(1)／.pdf(1) 里，且这 107 份每一枚都含 NUL；文本面 **152** 份逐类 **0 枚** ⇒ 队列原本问「接成硬闸
//     还是并进 md 卫生尺只出声」，读数把这问答掉了：今天接硬闸的代价是 0 条红。md 卫生尺那一支也装不下 ——
//     它的射程按 markdown 限定，而 152 份里 97 份是 .js（§2 #26 装在哪一格由现场读数选）。
//     ⛔ NUL 嗅探只在**白名单外**兜底：NUL 本身就是要抓的一类，拿「含 NUL ⇒ 这是二进制」当唯一判据，
//     等于让缺陷自己给自己开豁免（往 .md 写进一枚 NUL 正好躲过这把尺）；自测第 3 格专门钉这一形。
//     五根柱子：a 自测逐格对照真跑 + 打印格数 == 真源 `record('` 调用点 + 格名逐枚点名在场；
//     b 真仓当场复量 —— **名单份数的证人住在尺外**（本项自己 spawn `git ls-files -z` 读回来比：批次 411
//     刀 ④′ 量到的那发自证循环就长在这种「两边从同一个对象读回来」的格子里）；
//     c 判据真接在执行段（当场注入一枚 0x08 与一发 CRLF，前者必须点名、后者必须一声不出）；
//     d 登记面（tools/README 把文件名与「第 53 项」写在同一页）；e 本项不许退回「自测红 ⇒ 早退」那一形。
// ---------------------------------------------------------------------------
function checkCtrlChars() {
  var TOOL = 'audit-ctrl-chars.js';
  var bad = [];
  var mod = null;
  try {
    mod = require(path.join(__dirname, TOOL));
  } catch (e) {
    bad.push(TOOL + ' 读不出来或 require 失败：' + String((e && e.message) || e) +
      '\n      尺的真源都读不到时不许打印通过（§2 #12）；这一格不早退，b～d 三族照跑');
  }

  // ---- a. 逐格对照真跑：格数从它自己打印那一行读回来，再与真源里的 `record('` 调用点比等式 ----
  var cells = null;
  var selfErr = null;
  var selfOut = '';
  var rr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--selftest'], { encoding: 'utf8', timeout: 60000 });
  selfErr = rr.error || null;
  selfOut = String(rr.stdout || '');
  if (!selfErr && rr.status !== 0) {
    selfErr = new Error('退出码 ' + rr.status + '，末行=' + JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
  }
  var mc = selfOut.match(/自测通过（共 (\d+) 格）/);
  if (!selfErr && !mc) {
    selfErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' + JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
  }
  if (mc) cells = Number(mc[1]);
  var CTRL_SELF_MIN_CELLS = 15;   // 只在等式右值读不出时兜底（地板不许散在字符串里，队列 #163）；批次 459 钉到等式右值（现读 15）
  var callSites = -1;
  var toolSrc = '';
  try { toolSrc = fs.readFileSync(path.join(__dirname, TOOL), 'utf8'); } catch (e) { toolSrc = ''; }
  var fnAt = toolSrc.indexOf('function selftest()');
  if (fnAt < 0) bad.push('读不出真源里 `function selftest()` 那一段 —— 「打印格数 == `record(` 调用点」没有右值');
  else {
    var tail = toolSrc.slice(fnAt);
    var tailEnd = tail.indexOf('var bad = cells.filter');
    if (tailEnd < 0) bad.push('`selftest()` 的收尾读不出 —— 数不到调用点，这一格是读不出不是通过');
    else callSites = tail.slice(0, tailEnd).split("record('").length - 1;
  }
  if (selfErr) {
    bad.push('控制字符尺的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败；这一格不早退，b～d 照跑');
  } else if (cells !== null && callSites >= 0) {
    if (cells !== callSites) {
      bad.push('逐格对照打印 ' + cells + ' 格，真源里却有 ' + callSites + " 个 `record('` 调用点 —— " +
        '有格被跳过或整段没登记时「全绿」就没有内容');
    } else if (cells === 0) {
      bad.push('逐格对照 0 格、调用点也 0 个 —— 两边一起空掉不是通过，是把那把尺剥秃了（§5 批次 315）');
  } else if (CTRL_SELF_MIN_CELLS !== callSites) {
    bad.push('控制字符的兜底地板与等式右值对不上：地板 ' + CTRL_SELF_MIN_CELLS + '，真源 selftest 体里数回来的调用点 ' + callSites + ' 个 —— 地板若钉在往年那一发，等式读不出那一退就等于没兜（批次 459 把兜底地板也钉到等式右值）');
  }
  } else if (cells !== null && cells < CTRL_SELF_MIN_CELLS) {
    bad.push('等式右值读不出，按地板兜：只报了 ' + cells + ' 格（下限 ' + CTRL_SELF_MIN_CELLS + '）');
  }
  var CTRL_CELLS = ['干净夹具（含 CRLF 与 TAB）0 红且射程数得出份数',
    '0x08 退格要红并给出行与列（批次 408 就栽在这一枚）',
    'NUL 落进 .md 照样红（嗅探不许把这一族自己豁免掉）',
    '裸 0x0D 要红，而后面跟 LF 的 CR（本仓的正常行尾）一个字都不判',
    '0x1A 单独占一格 sub，不许并进「其余」',
    'FF/ESC 落 other-c0，而 TAB 与 LF 恒不判（判了就全仓红）',
    '已知二进制扩展名（.png）不进射程，控制符再多也不判',
    '射程读到 0 份要单独红一句「空尺」',
    '名单里有、字节读不回 → unreadable 且会红（不许读成「没有」）',
    '白名单外且不含 NUL 的陌生扩展名照判（0x08 那一枚躲不掉）',
    '白名单外但含 NUL → 按二进制跳过（兜底那一支在场）',
    '多份同时坏 → 逐份点名档名与行号，一条都不并',
    '两张名册互不相交（重叠一枚就有份文件两属，红不红看运气）',
    '五类控制符各有自己的格子且都在红名单里（并集恰 8 格）',
    '真仓当场扫过：名单与射程都读得出、逐格都有归属'];
  if (!selfErr) {
    CTRL_CELLS.forEach(function (needle) {
      if (selfOut.indexOf(needle) < 0) {
        bad.push('自测里少了「' + needle + '」那一格 —— 该格被删后，「行尾符全仓点红／NUL 自我豁免／' +
          '二进制吃进射程」这三形里就有一形没人证');
      }
    });
    if (CTRL_CELLS.length !== cells) {
      bad.push('点名名单 ' + CTRL_CELLS.length + ' 枚，真源只报了 ' + cells + ' 格 —— 名单与尺子长岔了，' +
        '逐枚点名退化成"数得到一个数"（§5 空尺）');
    }
  }

  // ---- b. 真仓当场复量：名单份数的证人住在**尺外** ----
  var res = null;
  var jr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--json'], { encoding: 'utf8', timeout: 120000 });
  if (jr.error || jr.status === null) {
    bad.push('真仓那一发起不来（' + String((jr.error && jr.error.message) || jr.status) + '）—— 没扫不等于没有控制字符');
  } else {
    try { res = JSON.parse(jr.stdout); } catch (e) { res = null; }
    if (!res) bad.push('真仓那一发的 JSON 读不回 —— 读数缺失单独说，不许读成「0 枚」');
  }
  // ⚠️ 这一枚**不是夹具格数**，是当场扫盘的射程份数（批次 458 现读 scoped 156／files 263）：多一份文本文件它就涨，所以 ⛔ 不许改成等式 —— 等式会让任何人提交一份 .md 都把第 53 项点红。
  //     挡「射程被悄悄收窄」那一形靠的是上面 `roster !== res.files` 那枚尺外证人（队列 #269 问题③的答案）。
  var CTRL_SCOPED_MIN = 120;   // 只挡「掉到地板之下」（这一族的正确形制），当场余量 36 份
  if (res) {
    var roster = -1;
    var g = spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8', timeout: 60000, cwd: path.join(__dirname, '..') });
    if (!g.error && g.status === 0) roster = String(g.stdout || '').split('\0').filter(Boolean).length;
    if (roster < 0) {
      bad.push('尺外的名册证人读不出（`git ls-files -z` 这一发跑不成）—— 无法独立证明真仓那把尺扫的是**全部**跟踪文件，' +
        '按最保守那一格说话（§2 #12）');
    } else if (roster !== res.files) {
      bad.push('真仓报的名单 ' + res.files + ' 份，本项自己 `git ls-files -z` 读回 ' + roster +
        ' 份 —— 两枚数对不上说明有一边偷偷换了射程（证人住在尺外，就是为了这一刻）');
    }
    if (res.scoped < CTRL_SCOPED_MIN) {
      bad.push('文本面射程只剩 ' + res.scoped + ' 份（地板 ' + CTRL_SCOPED_MIN +
        '）—— 名单明明有 ' + res.files + ' 份，射程被收窄就等于这族缺陷没人看（§5 空尺）');
    }
    if (res.reds.length) {
      res.reds.slice(0, 8).forEach(function (m) { bad.push('真仓当场：' + m); });
      if (res.reds.length > 8) bad.push('……另有 ' + (res.reds.length - 8) + ' 条同类');
    }
  }

  // ---- c. 判据真接在执行段：当场注入一发，红要点名；反手一发 CRLF 必须一声不出 ----
  if (mod) {
    var inj = mod.scan({ files: ['inject-me.md'], readBuf: function () { return Buffer.from([0x41, 0x08, 0x0a]); } });
    if (inj.reds.length !== 1 || inj.reds[0].indexOf('backspace') < 0) {
      bad.push('当场注入一枚 0x08 却没点名 backspace（红 ' + inj.reds.length + ' 条）—— 接线断了或被哪一格吞了');
    }
    var crlf = mod.scan({ files: ['inject-me.md'], readBuf: function () { return Buffer.from([0x41, 0x0d, 0x0a, 0x09]); } });
    if (crlf.reds.length) {
      bad.push('CRLF + TAB 那一发本该一声不出，却红了 ' + crlf.reds.length + ' 条 —— 判据把正常行尾当成缺陷，' +
        '这把尺会一夜之间点红全仓（本仓一万八千行台账全是 CRLF）');
    }
    if (!mod.RED_STATES || mod.RED_STATES.length !== 8) {
      bad.push('红名册读不回或不是 8 格（现读 ' + ((mod.RED_STATES || []).length) +
        '）—— 摘掉一格就有一类控制符悄悄不判，而「全绿」照旧');
    }
  }

  // ---- d. 登记面：tools/README 把文件名与「第 53 项」写在同一页 ----
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红');
  else if (toolsReadme.indexOf(TOOL) < 0) bad.push('tools/README.md 没登记 `' + TOOL + '` 这把尺');
  else if (toolsReadme.indexOf('第 53 项') < 0) bad.push('tools/README.md 没把「第 53 项」与控制字符尺写在一起 —— 只在表里露过脸不算登记（口径同第 41 项 e 格）');

  // ---- e. 形状自证：本项自己不许退回「自测红 ⇒ 早退」那一形 ----
  var selfSrc53 = '';
  try { selfSrc53 = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8'); } catch (e) { selfSrc53 = ''; }
  assertEarlyExitShape(bad, selfSrc53, 'checkCtrlChars', /^  if \(selfErr\) \{([\s\S]*?)^  \}/m, '控制字符尺自测红那一块', true);

  if (bad.length) {
    fail('文本面控制字符对账不成立（症状：0x08 与裸回车落进 .md/.js 后编辑器看不见、grep 照旧命中、三道现成的尺全绿）：\n      ' +
      bad.join('\n      ') +
      '\n      先分清是**射程**读不出（名单/JSON/git 那一发）还是**盘上真落了控制符** —— 前者修尺，后者按红因给的档名与行列去掉那一枚');
    return;
  }

  pass('文本面控制字符对账（' + cells + ' 格逐格对照当场真跑过，格数由真源里 `record(` 调用点数出来对上的；' +
    '真仓名单 ' + (res ? res.files : '读不出') + ' 份 / 文本面 ' + (res ? res.scoped : '?') +
    ' 份 / 按二进制跳过 ' + (res ? ((res.cells['skipped-binary'] || 0)) : '?') +
    ' 份，控制字符 0 枚；名单份数由本项自己 `git ls-files` 读回比对（证人在尺外）；' +
    '注入那一发点名、CRLF 那一发静音；tools/README 登记在场）');
}
// ---------------------------------------------------------------------------
// 54. 打包脚本的自述必须接在名单与实物上（真源 tools/audit-build-claims.js，队列 #217 / 批次 414）
//     现场来历：批次 413 那份构建日志（盘上证件 `.workbuddy/t413-build-1fd1c8df.txt` 第 14 与 21 行）印着
//     「文件数 135（解压目录共 **136** 个）」与「已排除: …… 以及**全部 .md**……」—— 两枚都是假的：
//     解压目录实测 135（136 是剔掉 `table.json` **之前**的累加），而包里躺着 4 枚 `README.md` 共 8828 字节。
//     改前 `grep -c "\.md" tools/build.js` 恒为 **1**，那一枚命中就是那句打印本身 —— 承诺比过滤器宽。
//     为什么必须新开一项：体积账本（第 8 格那把 `audit-readme-size.js`）量的是 README 抄的数字、
//     不吃 build.js 的 stdout；计数账那批管文档；集成与 e2e 压根不跑 build.js（取证见 HANDOVER §1.43）。
//     ⚠️ 面单只钉「承诺有没有接在名单上」，**包里的实物由面物独立复量** —— 单看源码会漏「名单改了、
//     那句还手写」与「那句接了、过滤器被摘」这两形；两面合起来才封住（AGENTS §2 #26 装在哪一格由读数选）。
//     五根柱子（接线形状抄第 50/51/53 项）：a 自测逐格对照真跑 + 打印格数 == 真源 `record('` 调用点 + 格名逐枚点名；
//     b 真跑三面且**解压目录枚数由本项自己走一遍**（证人在尺外，口径同第 53 项 b 柱）；
//     c 判据真接：改前那一形当场注入假夹具必须红、干净夹具必须一声不出；
//     d 登记面（tools/README 把文件名与「第 54 项」写在同一页）；e 本项不许退回「自测红 ⇒ 早退」那一形。
// ---------------------------------------------------------------------------
function checkBuildClaims() {
  var TOOL = 'audit-build-claims.js';
  var bad = [];
  var mod = null;
  try {
    mod = require(path.join(__dirname, TOOL));
  } catch (e) {
    bad.push(TOOL + ' 读不出来或 require 失败：' + String((e && e.message) || e) +
      '\n      尺的真源都读不到时不许打印通过（§2 #12）；这一格不早退，b～d 照跑');
  }

  // ---- a. 逐格对照真跑：格数从它自己打印那一行读回来，再与真源里的 `record('` 调用点比等式 ----
  var cells = null;
  var selfErr = null;
  var selfOut = '';
  var rr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--selftest'], { encoding: 'utf8', timeout: 60000 });
  selfErr = rr.error || null;
  selfOut = String(rr.stdout || '');
  if (!selfErr && rr.status !== 0) {
    selfErr = new Error('退出码 ' + rr.status + '，末行=' + JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
  }
  var mc = selfOut.match(/自测通过（共 (\d+) 格）/);
  if (!selfErr && !mc) {
    selfErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' + JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
  }
  if (mc) cells = Number(mc[1]);
  var BUILD_SELF_MIN_CELLS = 25;   // 只在等式右值读不出时兜底（地板不许散在字符串里，队列 #163；批次 468 随「换包即比」6 格钉到 25）
  var callSites = -1;
  var toolSrc = '';
  try { toolSrc = fs.readFileSync(path.join(__dirname, TOOL), 'utf8'); } catch (e) { toolSrc = ''; }
  var fnAt = toolSrc.indexOf('function selftest()');
  if (fnAt < 0) bad.push('读不出真源里 `function selftest()` 那一段 —— 「打印格数 == `record(` 调用点」没有右值');
  else {
    var tail = toolSrc.slice(fnAt);
    var tailEnd = tail.indexOf('var bad = cells.filter');
    if (tailEnd < 0) bad.push('`selftest()` 的收尾读不出 —— 数不到调用点，这一格是读不出不是通过');
    else callSites = tail.slice(0, tailEnd).split("record('").length - 1;
  }
  if (selfErr) {
    bad.push('打包自述尺的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败；这一格不早退，b～d 照跑');
  } else if (cells !== null && callSites >= 0) {
    if (cells !== callSites) {
      bad.push('逐格对照打印 ' + cells + ' 格，真源里却有 ' + callSites + " 个 `record('` 调用点 —— " +
        '有格被跳过或整段没登记时「全绿」就没有内容');
    } else if (cells === 0) {
      bad.push('逐格对照 0 格、调用点也 0 个 —— 两边一起空掉不是通过，是把那把尺剥秃了（§5 批次 315）');
  } else if (BUILD_SELF_MIN_CELLS !== callSites) {
    bad.push('构建说明对账的兜底地板与等式右值对不上：地板 ' + BUILD_SELF_MIN_CELLS + '，真源 selftest 体里数回来的调用点 ' + callSites + ' 个 —— 地板若钉在往年那一发，等式读不出那一退就等于没兜（批次 459 把兜底地板也钉到等式右值）');
  }
  } else if (cells !== null && cells < BUILD_SELF_MIN_CELLS) {
    bad.push('等式右值读不出，按地板兜：只报了 ' + cells + ' 格（下限 ' + BUILD_SELF_MIN_CELLS + '）');
  }
  var BUILD_CELLS = [
    '干净夹具三面全绿且射程数得出',
    '改前那一形（手写「以及全部 .md」）面单必红',
    '那句不引用 EXCLUDE_EXT',
    '没有「已排除」那句 → no-print（不当通过）',
    '源码非字符串 → unreadable',
    '解压目录枚数改回累加 → count-not-from-disk',
    '没有「文件数」那句 → no-count-print（不当通过）',
    '行为面 13 例全对（大写／带点的目录名／无扩展名）',
    '判据退化成全保留 → behavior-mismatch 并点名',
    '扩展名名单为空时只按精确名单判（空名单≠全剔）',
    '导不出 isExcluded → no-predicate',
    'zip 里躺着 .md → promise-not-kept',
    '只有解压目录躺着 .md → 照样红',
    'EXCLUDE 点名的件仍在包里 → 红',
    'zip 枚数 ≠ 解压目录枚数 → two-faces-differ',
    '缺 zip／缺目录／两处为空 各占一格',
    '名单为空数组 → no-spec（不当通过）',
    '扩展名承诺换族：新族违约要红、旧族不再报',
    '面单没跑成时总判不许绿',
    '换包即比：build.js 把翻态那一层导得出来（导不出整族都读不出）',
    '换包即比：账本对上时只报 ok，且带回量的是哪一枚包',
    '换包即比：数字漂了要红并逐条点名（不是笼统一句"不一致"）',
    '换包即比：没有 zip／量回来不是对象 各占一格（不当通过）',
    '换包即比：尺导不出／没交回 problems 数组 各占一格（不当通过）',
    '换包即比：README 读不回文本／那把尺当场抛异常 各占一格'
  ];
  if (!selfErr) {
    BUILD_CELLS.forEach(function (needle) {
      if (selfOut.indexOf(needle) < 0) {
        bad.push('自测里少了「' + needle + '」那一格 —— 该格被删后，「手写承诺／两脸不一致／产物读不出」' +
          '这三形里就有一形没人证');
      }
    });
    if (BUILD_CELLS.length !== cells) {
      bad.push('点名名单 ' + BUILD_CELLS.length + ' 枚，真源只报了 ' + cells + ' 格 —— 名单与尺子长岔了，' +
        '逐枚点名退化成"数得到一个数"（§5 空尺）');
    }
  }

  // ---- b. 真跑三面，且解压目录那枚数由本项**自己走一遍**（证人住在尺外） ----
  var jr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--json'], { encoding: 'utf8', timeout: 120000 });
  var res = null;
  if (jr.error || jr.status === null) {
    bad.push('三面真跑那一发起不来（' + String((jr.error && jr.error.message) || jr.status) + '）—— 没跑不等于没问题');
  } else {
    try { res = JSON.parse(jr.stdout); } catch (e) { res = null; }
    if (!res) bad.push('三面真跑的 JSON 读不回（退出码 ' + jr.status + '，末行=' +
      JSON.stringify(String(jr.stdout || '').trim().split(/\r?\n/).pop()) + '）—— 读数缺失单独说，不许读成「都干净」');
  }
  var stageWalk = -1, stageMd = -1;
  try {
    var ver = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8').replace(/^﻿/, '')).version;
    var stageRoot = path.join(__dirname, '..', 'dist', 'omitone-' + ver);
    if (fs.existsSync(stageRoot)) {
      stageWalk = 0; stageMd = 0;
      (function walk(d) {
        fs.readdirSync(d, { withFileTypes: true }).forEach(function (en) {
          if (en.isDirectory()) walk(path.join(d, en.name));
          else { stageWalk++; if (/\.md$/i.test(en.name)) stageMd++; }
        });
      })(stageRoot);
    }
  } catch (eWalk) {
    stageWalk = -1;
  }
  if (res) {
    if (stageWalk < 0) {
      bad.push('本项自己走解压目录那一发读不出 —— 少了这枚外部证人，"两处一致"只是尺自己说的（§2 #12）');
    } else if (res.stats.stageFiles !== stageWalk) {
      bad.push('尺报解压目录 ' + res.stats.stageFiles + ' 枚，本项自己走回 ' + stageWalk +
        ' 枚 —— 两枚数对不上说明有一边偷偷换了射程（证人在尺外，就是为了这一刻）');
    } else if (res.stats.extHits === 0 && stageMd > 0) {
      bad.push('解压目录里躺着 ' + stageMd + ' 枚 .md，尺却报承诺命中 0 —— 这一族的判据已经不再吃这份实物（§5 空尺）');
    }
    if (res.reds.length) res.reds.slice(0, 6).forEach(function (m) { bad.push('真跑：' + m); });
    if (res.unreadable && res.unreadable.length) {
      res.unreadable.slice(0, 4).forEach(function (u) {
        bad.push('真跑读不出：' + u + '（读不出单独占一格，不许塌进通过 —— 缺产物就先 `npm run build`）');
      });
    }
    if (!res.stats.zipFiles || !res.stats.fixtures) {
      bad.push('真跑的射程读不出（zip ' + res.stats.zipFiles + ' 枚 / 夹具 ' + res.stats.fixtures +
        ' 例）—— 一面空掉就等于那一面没跑');
    }
  }

  // ---- c. 判据真接：改前那一形当场复现必须红，干净夹具必须一声不出 ----
  if (mod) {
    var OLD_FORM = [
      "  console.log('已排除: tools/ legacy/ 以及全部 .md 与工程配置文件');",
      "  console.log('  文件数     ' + entries.length + '（解压目录共 ' + copied + ' 个）');"
    ].join('\n');
    var po = mod.scanPrint(OLD_FORM);
    if (po.verdict !== 'handwritten-promise') {
      bad.push('把改前那句手写承诺原样喂给面单，实得 ' + po.verdict + ' 而不是 handwritten-promise —— ' +
        '这一形正是本轮要拦的，拦不住等于没有尺');
    }
    var GOOD_FORM = [
      "  console.log('已排除: tools/ 与工程配置文件');",
      "  console.log('        按扩展名 ' + EXCLUDE_EXT.join('/') + ' 剔下 ' + byExt.length + ' 枚');",
      "  console.log('  文件数     ' + entries.length + '（实测 ' + stagedCount + ' 个）');"
    ].join('\n');
    var go = mod.scanPrint(GOOD_FORM);
    if (go.verdict !== 'ok') {
      bad.push('把"承诺接在名单上"那一形喂给面单却红了（' + go.verdict + '）—— 会误报的守卫和没有守卫一样害人（§5）');
    }
    var SPEC = { exclude: ['resources/table.json'], excludeExt: ['.md'] };
    var withMd = mod.scanArtifact([{ name: 'libs/README.md', size: 3765 }], ['libs/README.md'], SPEC);
    if (withMd.verdict !== 'promise-not-kept') {
      bad.push('当场把一枚 .md 塞进假产物，面物却报 ' + withMd.verdict + ' —— 实物那一面已经不再看包（§5 空尺）');
    }
    var cleanArt = mod.scanArtifact([{ name: 'page.js', size: 9 }], ['page.js'], SPEC);
    if (cleanArt.verdict !== 'ok') bad.push('干净假产物被误判为 ' + cleanArt.verdict);
    var bmod = null;
    try { bmod = require(path.join(__dirname, 'build.js')); } catch (eB) { bmod = null; }
    if (!bmod || typeof bmod.isExcluded !== 'function') {
      bad.push('tools/build.js 没把剔除判据导出来（' + String((bmod && 'isExcluded 不是函数') || 'require 失败') +
        '）—— 面行只能靠正则抄名单，抄的那一份迟早与真源分家（§2 #18）');
    } else if (!bmod.isExcluded('libs/README.md')) {
      bad.push('当场问 build.js 的 isExcluded("libs/README.md") 得到"保留" —— 承诺已摘，而那句打印照旧说剔掉了 .md');
    } else if (bmod.isExcluded('a.md/x.js') || bmod.isExcluded('LICENSE')) {
      bad.push('判据把带点的目录名或无扩展名的件也剔了 —— 过滤器过宽会连运行时要的件一起削掉');
    }
  }

  // ---- d. 登记面：tools/README 把文件名与「第 54 项」写在同一页 ----
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红');
  else if (toolsReadme.indexOf(TOOL) < 0) bad.push('tools/README.md 没登记 `' + TOOL + '` 这把尺');
  else if (toolsReadme.indexOf('第 54 项') < 0) bad.push('tools/README.md 没把「第 54 项」与打包自述尺写在一起 —— 只在表里露过脸不算登记（口径同第 41 项 e 格）');

  // ---- e. 形状自证：本项自己不许退回「自测红 ⇒ 早退」那一形 ----
  var selfSrc54 = '';
  try { selfSrc54 = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8'); } catch (e) { selfSrc54 = ''; }
  assertEarlyExitShape(bad, selfSrc54, 'checkBuildClaims', /^  if \(selfErr\) \{([\s\S]*?)^  \}/m, '打包自述尺自测红那一块', true);

  if (bad.length) {
    fail('打包脚本自述对账不成立（症状：`npm run build` 打印的排除面与枚数比真正的过滤器宽，包里躺着承诺剔除的件）：\n      ' +
      bad.join('\n      ') +
      '\n      先分清是**承诺与名单分家**（面单）还是**名单与实物分家**（面物）—— 前者把打印改回从数据拼，' +
      '后者重跑 `npm run build`；不许把那句改回手写、也不许放宽格数下限');
    return;
  }

  pass('打包脚本自述对账（' + cells + ' 格逐格对照当场真跑过，格数由真源里 `record(` 调用点数出来对上的；' +
    '真跑 zip ' + (res ? res.stats.zipFiles : '读不出') + ' 枚 / 解压目录本项自己走回 ' + stageWalk +
    ' 枚、其中 .md ' + stageMd + ' 枚 / 承诺扩展名 ' + (res ? res.stats.specExt : '?') +
    ' / 夹具 ' + (res ? res.stats.fixtures : '?') + ' 例；改前那一形当场注入照红、干净那一形一声不出；' +
    'tools/README 登记在场）');
}
// ---------------------------------------------------------------------------
// 55. e2e 打红时必须带得出 payload（真源 tools/audit-e2e-payload.js，队列 #305 / 批次 494）
//     现场来历：批次 481 只收了 `/quiz` 那两处，重算靠一次性件 `.workbuddy/census481-payload-1fd1c8df.js`，
//     跑完就丢 —— 于是下一次自然红仍然只有标题可读、还得重新上取证。登记那句「35 枚」本身也是错的：
//     那枚一次性件按花括号深度切顶层参数却**不认正则字面量**，`!/\{/.test(x)` 里那枚反斜杠花括号把深度
//     永久顶高一格，于是行 5731 那枚明明带 `JSON.stringify` 参数的 check 被数成了空 payload（§2 #12 现量复现）。
//     为什么新开一项而不是再写一枚一次性件：普查件没有常驻尺就必然「数过一次就算收口」（§5 判据自指＝永远绿的空尺）。
//     五根柱子（接线形状抄第 54 项）：a 逐格对照真跑 + 打印格数 == 真源 `record('` 调用点 + 格名逐枚点名；
//     b 真跑 `--json`，且**扫描面枚数由本项自己从盘上再数一遍**（证人在尺外，口径同第 54 项 b 柱）；
//     c 判据真接：内存里注入「摘掉第三参」那一形必须红、干净那一形必须不红、空面必须落 exit 2；
//     d 登记面（tools/README 把文件名与「第 55 项」写在同一页）；e 本项不许退回「自测红 ⇒ 早退」那一形。
function checkE2ePayload() {
  var TOOL = 'audit-e2e-payload.js';
  var bad = [];
  var mod = null;
  try {
    mod = require(path.join(__dirname, TOOL));
  } catch (e) {
    bad.push(TOOL + ' 读不出来或 require 失败：' + String((e && e.message) || e) +
      '\n      尺的真源都读不到时不许打印通过（§2 #12）；这一格不早退，b～d 照跑');
  }

  // ---- a. 逐格对照真跑：格数从它自己打印那一行读回来，再与真源里的 `record('` 调用点比等式 ----
  var cells = null;
  var selfErr = null;
  var selfOut = '';
  var rr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--selftest'], { encoding: 'utf8', timeout: 60000 });
  selfErr = rr.error || null;
  selfOut = String(rr.stdout || '');
  if (!selfErr && rr.status !== 0) {
    selfErr = new Error('退出码 ' + rr.status + '，末行=' + JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
  }
  var mc = selfOut.match(/自测通过（共 (\d+) 格）/);
  if (!selfErr && !mc) {
    selfErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' + JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
  }
  if (mc) cells = Number(mc[1]);
  var E2E_PAYLOAD_SELF_MIN_CELLS = 13;   // 只在等式右值读不出时兜底（地板不许散在字符串里，队列 #163；批次 494 随 13 格钉上）
  var callSites = -1;
  var toolSrc = '';
  try { toolSrc = fs.readFileSync(path.join(__dirname, TOOL), 'utf8'); } catch (e) { toolSrc = ''; }
  var fnAt = toolSrc.indexOf('function selftest()');
  if (fnAt < 0) bad.push('读不出真源里 `function selftest()` 那一段 —— 「打印格数 == `record(` 调用点」没有右值');
  else {
    var tail = toolSrc.slice(fnAt);
    var tailEnd = tail.indexOf('var bad = cells.filter');
    if (tailEnd < 0) bad.push('`selftest()` 的收尾读不出 —— 数不到调用点，这一格是读不出不是通过');
    else callSites = tail.slice(0, tailEnd).split("record('").length - 1;
  }
  if (selfErr) {
    bad.push('e2e payload 普查尺的逐格对照没跑成或本身是红的：' + String(selfErr) +
      ' —— 读不出当失败；这一格不早退，b～d 照跑');
  } else if (cells !== null && callSites >= 0) {
    if (cells !== callSites) {
      bad.push('逐格对照打印 ' + cells + ' 格，真源里却有 ' + callSites + " 个 `record('` 调用点 —— " +
        '有格被跳过或整段没登记时「全绿」就没有内容');
    } else if (cells === 0) {
      bad.push('逐格对照 0 格、调用点也 0 个 —— 两边一起空掉不是通过，是把那把尺剥秃了（§5 批次 315）');
    } else if (E2E_PAYLOAD_SELF_MIN_CELLS !== callSites) {
      bad.push('e2e payload 尺的兜底地板与等式右值对不上：地板 ' + E2E_PAYLOAD_SELF_MIN_CELLS +
        '，真源 selftest 体里数回来的调用点 ' + callSites + ' 个 —— 加格时必须同步钉地板，否则兜底那一发永远不咬');
    }
  } else if (cells !== null && cells < E2E_PAYLOAD_SELF_MIN_CELLS) {
    bad.push('等式右值读不出，按地板兜：只报了 ' + cells + ' 格（下限 ' + E2E_PAYLOAD_SELF_MIN_CELLS + '）');
  }
  var E2E_PAYLOAD_CELLS = [
    '干净面：每枚都带第三参 → 无 payload 0 枚',
    '只传两参 → 报 1 枚、带行号、计入 twoArgs',
    '第三参空串三种写法都算「带了个空的」，且单独计入 emptyStr',
    '标题一行、判定换行的跨行调用 → 仍算一枚且不算欠账',
    '不再骗过 A 口径；B 口径必须复现 481 的盲区（差集非空且逐枚点名）',
    '花括号一路配不上对 → 落 unbalanced 那一格并判红（⛔ 读成「0 枚欠账所以通过」）',
    '非行首的调用也进面（481 那一族漏扫的形状），且 offLineStart 单独印出',
    '行注释与块注释里的 `check(` 不进面',
    '字符串字面量里的 `check(` 不进面',
    '定义自身不算调用',
    '地板只降不升：同一份源码，max 从 5 收到 1 必须红并点名「超出地板」',
    '空面／读不出 → 单独一格 exit 2，⛔ 塌进「0 枚通过」（早期出口形状：不跑后面的清单打印）',
    '标题是表达式 → 单独报数、不算 payload 欠账之外的格，且仍计入无 payload'
  ];
  if (!selfErr) {
    E2E_PAYLOAD_CELLS.forEach(function (needle) {
      if (selfOut.indexOf(needle) < 0) {
        bad.push('自测里少了「' + needle + '」那一格 —— 该格被删后，「行号算错／空串第三参／正则盲区」这三形里就有一形没人证');
      }
    });
    if (E2E_PAYLOAD_CELLS.length !== cells) {
      bad.push('点名名单 ' + E2E_PAYLOAD_CELLS.length + ' 枚，真源只报了 ' + cells +
        ' 格 —— 名单与尺子长岔了，逐枚点名退化成"数得到一个数"（§5 空尺）');
    }
  }

  // ---- b. 真跑 --json，且「扫描面枚数」由本项自己从盘上再数一遍（证人住在尺外） ----
  var jr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--json'], { encoding: 'utf8', timeout: 120000 });
  var res = null;
  if (jr.error || jr.status === null) {
    bad.push('真跑那一发起不来（' + String((jr.error && jr.error.message) || ('退出码 ' + jr.status)) +
      '）—— 没跑不等于没问题');
  } else {
    try { res = JSON.parse(String(jr.stdout || '')); } catch (e) { res = null; }
    if (!res) {
      bad.push('真跑的 --json 读不回对象（stdout 头 60 字=' + JSON.stringify(String(jr.stdout || '').slice(0, 60)) +
        '）—— 读不出不当通过');
    }
  }
  var ownCalls = -1;
  var ownLineStart = -1;
  var e2eSrc = '';
  try { e2eSrc = fs.readFileSync(path.join(__dirname, 'browser-e2e.js'), 'utf8'); } catch (e) { e2eSrc = ''; }
  if (!e2eSrc) {
    bad.push('本项自己读不回 tools/browser-e2e.js —— 少了这枚外部证人，「扫描面 N 枚」只是尺自己说的（§2 #12）');
  } else {
    ownCalls = (e2eSrc.match(/\bcheck\s*\(/g) || []).length;   // 含 `function check(` 那一枚定义
    ownLineStart = e2eSrc.split(/\r?\n/).filter(function (l) { return /^\s*check\(/.test(l); }).length;
  }
  if (res) {
    if (res.exit === 2) {
      bad.push('真跑落进「读不出」那一格（目标 ' + res.target + '）—— 读不出单独说话，不许当「0 枚欠账」通过');
    } else if (res.unbalanced) {
      bad.push('真跑有 ' + res.unbalanced + ' 枚一路配不上对 —— 解析器被新形状打败，' + res.bare +
        ' 这枚数不可信，先修尺再谈欠账');
    }
    if (ownCalls >= 0 && res.calls !== ownCalls - 1) {
      bad.push('尺报扫描面 ' + res.calls + ' 枚，本项自己数回 ' + ownCalls + ' 枚 `check(`（减掉定义那一枚 = ' +
        (ownCalls - 1) + '）—— 两枚数对不上说明有一边偷偷换了射程（证人住在尺外就是为了这一刻）');
    }
    if (ownLineStart >= 0 && res.calls <= ownLineStart) {
      bad.push('尺报面 ' + res.calls + ' 枚不比「行首那 ' + ownLineStart + ' 枚」多 —— 非行首的调用点又掉出射程了，' +
        '这一族会退回 481 那一族的漏扫形状');
    }
    if (typeof res.bare !== 'number' || typeof res.floor !== 'number') {
      bad.push('真跑读不出 bare／floor 两枚数（bare=' + res.bare + ' floor=' + res.floor + '）—— 判据的右值缺席不许绿');
    } else if (res.bare > res.floor) {
      bad.push('e2e 打红带不出 payload 的 check 有 ' + res.bare + ' 枚，地板 ' + res.floor +
        ' 枚 —— 地板只降不升；补法见 tools/README 那一节，⛔ 为凑数批量撒与判定无关的参数，也⛔ 把地板调高绕开这一格');
    }
    if (res.emptyStr) {
      bad.push('还有 ' + res.emptyStr + ' 枚把第三参写成空串（`check` 里 detail 为空即不印）—— 这一形单列，' +
        '⛔ 混进「两参那一族」一起欠着');
    }
  }

  // ---- c. 判据真接：当场注入「摘掉 payload」那一形，⛔ 让这一项退化成 presence 尺 ----
  if (mod && typeof mod.audit === 'function' && typeof mod.judge === 'function') {
    var fr = mod.audit("check('一枚带得出来的', a === b, String(a));\ncheck('一枚摘掉了的', a === b);", {});
    var fj = mod.judge(fr, 0);
    var clean = mod.judge(mod.audit("check('一枚带得出来的', a === b, String(a));", {}), 0);
    var emptyFace = mod.judge(mod.audit('', {}), 0);
    if (fr.bare !== 1) {
      bad.push('注入那一形（把一枚的第三参摘掉）尺数回 ' + fr.bare + ' 枚，应当 1 —— 判据已经不吃这份实物（§5 空尺）');
    }
    if (fj.code !== 1 || !/超出地板/.test(fj.lines.join(''))) {
      bad.push('地板收到 0 时，超地板那一形必须红并点名「超出地板」，实得 exit=' + fj.code + ' —— 红形没人证');
    }
    if (clean.code !== 0) {
      bad.push('干净那一形必须不红，实得 exit=' + clean.code + '：' + clean.lines.join(' / '));
    }
    if (emptyFace.code !== 2) {
      bad.push('空面必须落 exit 2（读不出单独占一格），实得 exit=' + emptyFace.code + ' —— 空面读成通过就是空心绿灯');
    }
  } else if (mod) {
    bad.push('尺 require 成功却导不出 audit／judge —— 注入反证没有对象，这一格是读不出不是通过');
  }

  // ---- d. 登记面：tools/README 把文件名与「第 55 项」写在同一页 ----
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红');
  else if (toolsReadme.indexOf(TOOL) < 0) bad.push('tools/README.md 没登记 `' + TOOL + '` 这把尺');
  else if (toolsReadme.indexOf('第 55 项') < 0) {
    bad.push('tools/README.md 没把「第 55 项」与 e2e payload 普查尺写在一起 —— 只在表里露过脸不算登记');
  }

  // ---- e. 形状自证：本项自己不许退回「自测红 ⇒ 早退」那一形 ----
  var selfSrc55 = '';
  try { selfSrc55 = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8'); } catch (e) { selfSrc55 = ''; }
  assertEarlyExitShape(bad, selfSrc55, 'checkE2ePayload', /^  if \(selfErr\) \{([\s\S]*?)^  \}/m, 'e2e payload 尺自测红那一块', true);

  if (bad.length) {
    fail('e2e 打红带不出 payload 的账不成立（症状：`[FAIL] 场景 · 标题` 后面没有那一枚 `→ 现场读数`，' +
      '下一次自然红仍然只能重新上取证）：\n      ' + bad.join('\n      ') +
      '\n      补法：把要印的值搬到 `check` 够得着的地方（先 `var x = await client.evaluate(…)` 再传 `String(x)`），' +
      '⛔ 只把标题写长；每一片自带一发「摘掉 payload 是不是仍红」的反证');
    return;
  }

  pass('e2e 打红必带 payload（' + cells + ' 格逐格对照当场真跑过，格数由真源里 `record(` 调用点数出来对上的；' +
    '真跑面 ' + (res ? res.calls : '读不出') + ' 枚、本项自己数回 ' + (ownCalls >= 0 ? ownCalls - 1 : '读不出') +
    ' 枚、其中非行首 ' + (res ? res.offLineStart : '?') + ' 枚；无 payload ' + (res ? res.bare : '?') +
    ' 枚 ≤ 地板 ' + (res ? res.floor : '?') + '（第三参空串 ' + (res ? res.emptyStr : '?') + ' 枚）；' +
    '注入「摘掉第三参」那一形当场红、干净那一形一声不出、空面落 exit 2；tools/README 登记在场）');
}

// ---------------------------------------------------------------------------
// 56. 台账里那枚时刻不许比盘还新（真源 tools/audit-ledger-clock.js，队列 #334 / 批次 523）
//     现场来历（同一会话被咬两回，都在册）：台账正文写的是手敲的 `20:46`，盘上 mtime 量回来是 `20:18` ——
//     **超前 27 分钟**；第二回躺在归属表那一行里。历轮两把尺都问不到这一维：`check-concurrency.js` 只盯
//     `.workbuddy/main-active.stamp` 那一枚条子，`audit-live-pointers.js` 的 mtime 轴只到天且只出声。
//     为什么新开一项而不是再写一枚一次性件：批次 494 那条教训同样适用于这一族 —— 普查件没有常驻尺就必然
//     「数过一次就算收口」（§5 判据自指＝永远绿的空尺）。
//     射程由**裁定 C 明写**：只判本轮新写的行（跟踪文件走 `git diff HEAD` 的 `+` 行，空则退 `git show HEAD`；
//     板是 gitignore 的，取最后一个 `^## ` 节），旧段落按史实留着不判。五根柱子抄第 55 项的形状：
//     a 逐格对照真跑 + 打印格数 == 真源 `record(` 调用点 + 格名逐枚点名；
//     b 真跑 `--json`，且 CHANGELOG 那一面的「可判时刻枚数」由本项自己拿另一份正则从同一串 git 输出里数回来
//       （证人住在尺外，只换正则、不换输入，所以数的就是字面量识别本身）；
//     c 判据真接：当场注入「比盘晚一秒」必须红、「同一瞬间」必须不红、「面全读不出」必须落 exit 2、
//       「可判面一枚时刻都没扫到」必须落 empty-scan 并单独出声（⛔ 塌进通过，§5 批次 315）；
//     d 登记面（tools/README 把文件名与「第 56 项」写在同一页）；e 本项不许退回「自测红 ⇒ 早退」那一形。
// ---------------------------------------------------------------------------
function checkLedgerClock() {
  var TOOL = 'audit-ledger-clock.js';
  var bad = [];
  var mod = null;
  try {
    mod = require(path.join(__dirname, TOOL));
  } catch (e) {
    bad.push(TOOL + ' 读不出来或 require 失败：' + String((e && e.message) || e) +
      '\n      尺的真源都读不到时不许打印通过（§2 #12）；这一格不早退，b～d 照跑');
  }

  // ---- a. 逐格对照真跑：格数从它自己打印那一行读回来，再与真源里的 `record('` 调用点比等式 ----
  var cells = null;
  var selfErr = null;
  var selfOut = "";
  var rr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--selftest'], { encoding: 'utf8', timeout: 60000 });
  selfErr = rr.error || null;
  selfOut = String(rr.stdout || '');
  if (!selfErr && rr.status !== 0) selfErr = new Error('退出码 ' + rr.status + '，末行=' + JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
  var mc = selfOut.match(/自测通过（共 (\d+) 格）/);
  if (!selfErr && !mc) selfErr = new Error('没打印那句「自测通过（共 N 格）」，末行=' + JSON.stringify(selfOut.trim().split(/\r?\n/).pop()));
  if (mc) cells = Number(mc[1]);
  var LEDGER_CLOCK_SELF_MIN_CELLS = 15;   // 只在等式右值读不出时兜底（地板不许散在字符串里，队列 #163）
  var callSites = -1;
  var toolSrc = '';
  try { toolSrc = fs.readFileSync(path.join(__dirname, TOOL), 'utf8'); } catch (e) { toolSrc = ''; }
  var fnAt = toolSrc.indexOf('function selftest() {');
  if (fnAt < 0) bad.push('读不出真源里 `function selftest()` 那一段 —— 「打印格数 == `record(` 调用点」没有右值');
  else {
    var tail56 = toolSrc.slice(fnAt);
    var tailEnd = tail56.indexOf('var bad = cells.filter');
    if (tailEnd < 0) bad.push('`selftest()` 的收尾读不出 —— 数不到调用点，这一格是读不出不是通过');
    else callSites = tail56.slice(0, tailEnd).split("record('").length - 1;
  }
  if (selfErr) {
    bad.push('台账时刻尺的逐格对照没跑成或本身是红的：' + String(selfErr) + ' —— 读不出当失败，这一格不早退，b～d 照跑');
  }
  else if (cells !== null && callSites >= 0) {
    if (cells !== callSites) bad.push('逐格对照打印 ' + cells + ' 格，真源里却有 ' + callSites + " 个 `record('` 调用点 —— 有格被跳过或整段没登记时「全绿」就没有内容");
    else if (cells === 0) bad.push('逐格对照 0 格、调用点也 0 个 —— 两边一起空掉不是通过，是把那把尺剥秃了（§5 批次 315）');
    else if (LEDGER_CLOCK_SELF_MIN_CELLS !== callSites) bad.push('台账时刻尺的兜底地板与等式右值对不上：地板 ' + LEDGER_CLOCK_SELF_MIN_CELLS + '，真源 selftest 体里数回来的调用点 ' + callSites + ' 个 —— 加格时必须同步钉地板，否则兜底那一发永远不咬');
  } else if (cells !== null && cells < LEDGER_CLOCK_SELF_MIN_CELLS) {
    bad.push('等式右值读不出，按地板兜：只报了 ' + cells + ' 格（下限 ' + LEDGER_CLOCK_SELF_MIN_CELLS + '）');
  }
  var LEDGER_CLOCK_CELLS = [
    '等式那一发：字面量 == mtime → 无违规且计入可判',
    '手敲超前 27 分钟 → 咬得住并点名行号与字面量',
    '容差内（+1 秒 < 2000ms）→ 不红，且容差确实在兜舍入',
    '带 Z 的 UTC 写法与本地那一瞬间是同一枚 → 不误判（超 5 秒才红）',
    '本地墙上时钟错标成 Z → 超前整整一枚时区差，当场咬（②的绝对时刻口径在承重）',
    '三种写法都归一得动 → 两枚可判、超前那一枚照样咬',
    '无年份短形 + 只有日期 → 只报不判（两枚各占自己的数）',
    '一行两枚、一枚超前 → 违规数 1 且行号不错（另一枚是过去时刻）',
    'hunk 头换算新文件行号：+11,2 的两枚 + 行落在 11／12',
    '头部噪声（diff/index/---/+++/删除行）不进射程，且 `-` 行不推行号',
    '板面射程只取**最后一个** `^## ` 节 —— 旧节按史实留着不判',
    '板面一个 `^## ` 节都没有 → 读不出（返回 null，不许读成"没有新行"）',
    '可判面存在但一枚时分都没扫到 → verdict=empty-scan 且单独出声（⛔ 塌进"通过"）',
    '所有面都读不出 → exit 2 并点名成因，不许印"0 枚超前所以通过"',
    '真跑链（注入 git 那一发）：worktree 支取到 + 行并判红，via 记成 worktree'
  ];
  if (!selfErr) {
    LEDGER_CLOCK_CELLS.forEach(function (needle) {
      if (selfOut.indexOf(needle) < 0) bad.push('自测里少了「' + needle + '」那一格 —— 该格被删后，「行号算错／容差空转／旧节被误判」这三形里就有一形没人证');
    });
    if (LEDGER_CLOCK_CELLS.length !== cells) {
      bad.push('点名名单 ' + LEDGER_CLOCK_CELLS.length + ' 枚，真源只报了 ' + cells + ' 格 —— 名单与尺子长岔了，逐枚点名退化成"数得到一个数"（§5 空尺）');
    }
  }

  // ---- b. 真跑 --json + 外部证人（CHANGELOG 那一面的可判枚数由本项自己数回来）----
  var jr = spawnSync(process.execPath, [path.join(__dirname, TOOL), '--json'], { encoding: 'utf8', timeout: 120000 });
  var res = null;
  if (jr.error || jr.status === null) {
    bad.push('真跑那一发起不来（' + String((jr.error && jr.error.message) || ('退出码 ' + jr.status)) + '）—— 没跑不等于没问题');
  } else {
    try { res = JSON.parse(String(jr.stdout || '')); } catch (e) { res = null; }
    if (!res) {
      bad.push('真跑的 --json 读不回对象（stdout 头 60 字=' + JSON.stringify(String(jr.stdout || '').slice(0, 60)) + '）—— 读不出不当通过');
    }
  }
  if (res) {
    if (mod && typeof mod.TARGETS !== 'undefined') {
      if (res.targets !== mod.TARGETS.length + 1) bad.push('尺只跑了 ' + res.targets + ' 面，真源名单是 ' + mod.TARGETS.length + ' 枚跟踪面 + 1 面板 —— 有一面悄悄掉出射程（证人住在尺外）');
    }
    if (res.verdict === 'ahead') {
      // 承重格：工具红了、本项也必须红，并逐枚点名到「哪一行、写了哪枚、盘上是哪枚」——
      // ⛔ 只印一个总数（那等于把判决交回给人读），也⛔ 让 ahead 悄悄走绿（§5 判据自指＝永远绿的空尺）。
      var vtxt = (res.violations || []).slice(0, 8).map(function (x) {
        return x.file + ':' + x.line + ' 正文写 ' + x.lit + '，盘上 mtime 是 ' + x.mtime +
          '（超前 ' + Math.round((x.leadMs || 0) / 60000) + ' 分钟）';
      }).join('\n      ');
      bad.push('真跑咬到 ' + (res.violations || []).length + ' 枚「比盘还新」的时刻：\n      ' + vtxt +
        ((res.violations || []).length > 8 ? '\n      …另有 ' + ((res.violations || []).length - 8) + ' 枚（--json 全量）' : '') +
        ' —— 时刻必须由脚本从本地 getter 与 mtime 量回来（AGENTS §1.05 现行做法）；⛔ 手敲，⛔ 摘本项或放宽容差绕开');
    }
    if (res.verdict === 'unreadable') bad.push('çè·è½è¿ãææé¢é½è¯»ä¸åºãé£ä¸æ ¼ï¼' + (res.unreadableFaces || []).join(' / ') + 'ï¼ââ è¿ä¸æ ¼æ¯"æ²¡è·å°"ï¼ä¸è®¸è¢«æ¬è½®å½ææ¥è¿');
    var chg = (res.faces || []).filter(function (f) { return f.file === 'CHANGELOG.md'; })[0];
    var own = -1;
    if (chg && chg.via !== 'unreadable') {
      var gargs = chg.via === 'worktree' ? ['diff', 'HEAD', '-U0', '--', 'CHANGELOG.md'] : ['show', 'HEAD', '--format=', '-U0', '--', 'CHANGELOG.md'];
      var g = spawnSync('git', gargs, { encoding: 'utf8', timeout: 30000 });
      if (g.error || g.status !== 0) bad.push('本项自己跑不动 `git ' + gargs[0] + '` —— 少了这枚外部证人，「可判 N 枚」只是尺自己说的（§2 #12）');
      else {
        own = 0;
        String(g.stdout || '').split(/\r?\n/).forEach(function (ln) {
          if (ln.charAt(0) !== '+') return;
          own += (ln.match(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/g) || []).length;
        });
        if (own !== chg.checked) bad.push('尺报 CHANGELOG 面可判时刻 ' + chg.checked + ' 枚，本项自己拿另一份正则从同一串 git 输出里数回 ' + own + ' 枚 —— 两枚数对不上说明字面量识别被单边换掉了');
      }
    } else if (!chg) {
      bad.push('真跑的结果里没有 CHANGELOG 那一面 —— 外部证人没有对手，这一格是读不出不是通过');
    }
    if (res.emptyScan > 0) warn('台账时刻尺：' + res.emptyScan + ' 面本轮新写行里一枚带年份带时分的时刻都没扫到（本轮没写台账是合法状态，但"没扫到"不等于"查过且干净"）');
  }

  // ---- c. 判据真接：注入「比盘晚」必须红、「同一瞬间」必须不红、空面与全读不出各落各的出口码 ----
  if (mod && typeof mod.judgeLines === 'function' && typeof mod.verdictOf === 'function') {
    var nowMs = Date.parse('2026-06-01T12:00:00');
    var ahead = mod.judgeLines([{ line: 3, text: '收口于 ' + '2026-06-01T12:00:03' }], nowMs);
    var same = mod.judgeLines([{ line: 3, text: '收口于 ' + '2026-06-01T12:00:00' }], nowMs);
    if (ahead.violations.length !== 1) bad.push('注入「比盘晚 3 秒（容差 2 秒）」那一形尺数回 ' + ahead.violations.length + ' 枚违规（应 1）—— 判据已经不吃实物（§5 空尺）');
    if (same.violations.length !== 0 || same.checked !== 1) bad.push('「同一瞬间」那一形必须不红且计入可判，实得红=' + same.violations.length + ' 可判=' + same.checked);
    var allUnread = mod.verdictOf([{ file: 'x', via: 'unreadable', unreadable: 'git-diff:exit:128', newLines: 0, checked: 0, violations: [], dateOnly: 0, shortForm: 0, unparseable: 0, mtime: '' }]);
    if (allUnread.exit !== 2) bad.push('面全读不出必须落 exit 2（单独一格），实得 exit=' + allUnread.exit + ' —— 读不出成通过就是空心绿灯');
    var noLit = mod.verdictOf([{ file: 'y', via: 'last-commit', newLines: 4, checked: 0, violations: [], dateOnly: 2, shortForm: 1, unparseable: 0, mtime: 'x' }]);
    if (noLit.verdict !== 'empty-scan' || mod.linesOf(noLit).join('\n').indexOf('empty-scan') < 0) {
      bad.push('可判面一枚时分都没扫到必须落 empty-scan 并单独出声，实得 ' + noLit.verdict + ' —— 那一格被并进"通过"就等于把尺藏了');
    }
    var tailFace = mod.boardTail('## 旧\n- 2020-01-01T00:00:00\n## 新\n- 本轮\n');
    if (!tailFace || tailFace.some(function (x) { return x.text.indexOf('2020-01-01') !== -1; })) {
      bad.push('板面射程不再只取最后一个 `^## ` 节 —— 旧段落被拖进射程就意味着拿新口径判史实（裁定 C 明写不判）');
    }
  } else if (mod) {
    bad.push('尺 require 成功却导不出 judgeLines／verdictOf —— 注入反证没有对象，这一格是读不出不是通过');
  }

  // ---- d. 登记面：tools/README 把文件名与「第 56 项」写在同一页 ----
  var toolsReadme = '';
  try { toolsReadme = fs.readFileSync(path.join(__dirname, 'README.md'), 'utf8'); } catch (e) { toolsReadme = ''; }
  if (!toolsReadme) bad.push('tools/README.md 读不出来 —— 登记面读不出单独红');
  else if (toolsReadme.indexOf(TOOL) < 0) bad.push('tools/README.md 没登记 `' + TOOL + '` 这把尺');
  else if (toolsReadme.indexOf('第 56 项') < 0) bad.push('tools/README.md 没把「第 56 项」与台账时刻尺写在一起 —— 只在表里露过脸不算登记');

  // ---- e. 形状自证：本项自己不许退回「自测红 ⇒ 早退」那一形 ----
  var selfSrc56 = '';
  try { selfSrc56 = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8'); } catch (e) { selfSrc56 = ''; }
  assertEarlyExitShape(bad, selfSrc56, 'checkLedgerClock', /^  if \(selfErr\) \{([\s\S]*?)^  \}/m, '台账时刻尺自测红那一块', true);

  if (bad.length) {
    fail('台账时刻对账的账不成立（症状：正文写着「20:46 收口」而盘上 mtime 是 20:18 —— 下一轮拿它当现场证据就是假证）：\n      ' + bad.join('\n      ') +
      '\n      补法：时刻一律由脚本从本地 getter 与 `statSync().mtime` 量回来再拼进正文、并用同一次 `utimesSync` 钉住（AGENTS §1.05 现行做法）；' +
      '⛔ 手敲，⛔ 把 `toISOString()` 当本地时刻，也⛔ 摘掉本项或放宽容差绕开这一格');
    return;
  }

  pass('台账时刻对账（' + cells + ' 格逐格对照当场真跑过，格数由真源里 `record(` 调用点数出来对上的；' +
    '真跑 ' + (res ? res.targets : '读不出') + ' 面、可判 ' + (res ? res.judged : '?') + ' 枚、超前 ' + (res ? res.ahead : '?') +
    ' 枚、只报（短形 ' + (res ? res.shortForm : '?') + '／只有日期 ' + (res ? res.dateOnly : '?') + '／解析失败 ' + (res ? res.unparseable : '?') + '）；' +
    'CHANGELOG 面尺报 ' + (res && res.faces ? (res.faces.filter(function (f) { return f.file === 'CHANGELOG.md'; })[0] || {}).checked : '?') +
    ' 枚、本项自己数回 ' + (typeof own !== 'undefined' && own >= 0 ? own : '读不出') + ' 枚；容差 ' + (res ? res.toleranceMs : '?') + 'ms；' +
    '注入「晚 3 秒」当场红（容差 2 秒）、同一瞬间一声不出、空面落 exit 2、无时刻落 empty-scan 单独出声；tools/README 登记在场）');
}
// ---------------------------------------------------------------------------
// 49. 执行段里每一项都必须出声（真源就在本文件身上，队列 #164）
//     现场来历（批次 361 复现过那一形）：拆掉一处 `api()` 接线、再把 `return;` 塞回判定块，
//     那一项整段没走到底 —— 输出里既没有 `[ok]` 也没有 `[FAIL]`，末尾照样印「自检通过」、退码 0。
//     成因是退码只看 `problems.length`，而**没有任何一尺数过"出声的项数"**。第 9 项数的是执行段里有
//     几个调用点（给文档那句「自检 N 项」对账），第 12 项数的是"声明了彻底没人调"（死代码），
//     两把都不问"这一项跑完有没有留下一句"。三根管各管一头：调用点数错 → 第 9 项红；函数没人调 →
//     第 12 项红；接线在、跑一半被掐 → 只有本项红。**账 C**（顶格声明的 checkXxx 必须真有人调）
//     补的是第三形：调用点被整行摘掉时，"哑不哑"那一维压根问不到它（第 12 项只管下划线方法），
//     本轮 K2 注入当场量到那一发 `exit=0`、全盘零红 —— 三格合起来才是"整项不许悄悄消失"。
//     两本账：账 A 从盘上把执行段的调用点读回来，口径与第 9 项同一枚正则（免得两把尺对"什么算一项"
//     各写一套）；账 B 是运行时 pass/fail/warn 在栈上认到的 `checkXxx` 帧。
//     账 B 一笔都没记下时本项自己报红 —— 那是记账机制坏了，不许读成"大家都在说话"（§5 空尺）。
//     读不出（源码读不回／锚点找不到／段里数不到调用点）各占一格单独说话，不许塌进通过（§2 #12）。
// ---------------------------------------------------------------------------
// 这一族的正确形制是「只挡掉到地板之下」：涨的那一头是好事（多一项／多一枚 witness），改成等式就是把改进判红（批次 459 逐枚验证人时写明）。批次 459 现读执行段 54 项（当场余量 14）
var SILENCE_SELF_MIN_ITEMS = 40;

function checkSilenceGuard() {
  var bad = [];
  var selfSrc = '';
  try { selfSrc = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8'); } catch (e) { selfSrc = ''; }
  if (!selfSrc) {
    fail('第 49 项读不回 check.js 自己 —— 执行段该有几项、谁没出声都量不到，单独说话（不许塌进"没有哑的"）');
    return;
  }
  var execAt49 = selfSrc.indexOf("console.log('\\nOmitone 工程自检");
  if (execAt49 < 0) {
    fail('第 49 项读不出 check.js 的执行段锚点 —— "谁该出声"没有名单，不许把没扫到读成全绿');
    return;
  }

  var seen = {};
  var wantNames = [];
  var hits = selfSrc.slice(execAt49).match(/\bcheck[A-Z][A-Za-z0-9]*\(/g) || [];
  for (var i = 0; i < hits.length; i++) {
    var nm = hits[i].replace(/\($/, '');
    if (seen[nm]) continue;
    seen[nm] = true;
    wantNames.push(nm);
  }
  if (!wantNames.length) {
    fail('第 49 项在执行段锚点之后数不到一个 checkXxx() 调用点 —— 没有名单可对，单独说话（不许读成通过）');
    return;
  }

  var spokenNames = Object.keys(spokenItems);
  if (!spokenNames.length) {
    fail('运行时一笔出声账都没记下 —— 栈上认名那一手坏了，本项等于没有尺（不许把记账坏了读成全绿）');
    return;
  }
  if (wantNames.length < SILENCE_SELF_MIN_ITEMS) {
    bad.push('执行段只数到 ' + wantNames.length + ' 个调用点（下限 ' + SILENCE_SELF_MIN_ITEMS +
      '）—— 名单薄成这样通常是锚点挪了位或调用点被成片摘掉，先修尺再谈别的');
  }

  // 本项排在执行段末尾，对账这一刻自己必然还没出声 —— 名单里排掉自己这一枚，**那一格不算免声豁免**：
  // 它由段尾那一发守卫（见 `problems.forEach` 之后）量，调用点被摘掉或本项自己提前 return 都会从那里红。
  var declCount = 0;
  var orphan = [];
  var declRe = /^function (check[A-Z][A-Za-z0-9]*)\(/gm;
  var dm3;
  while ((dm3 = declRe.exec(selfSrc))) {
    var dn3 = dm3[1];
    declCount++;
    // 声明那一枚本身也算一次 `名字(`，所以"只有一处"等于"全文件没人调它"
    if (selfSrc.split(dn3 + '(').length - 1 <= 1) orphan.push(dn3);
  }
  if (!declCount) {
    bad.push('整份 check.js 数不到一枚顶格 `function checkXxx(` 声明 —— 账 C 没有名单可对，单独说话（不许读成通过）');
  }
  orphan.forEach(function (n) {
    var om = new RegExp('^function ' + n + '\\(', 'm').exec(selfSrc);
    var ol = om ? selfSrc.slice(0, om.index).split('\n').length : 0;
    bad.push('「' + n + '」顶格声明在第 ' + (ol || '读不出') + ' 行，可全文件找不到一处调用它 —— 这一项压根不会跑，' +
      '而输出与退码里连一句"少了一项"都没有（摘调用点又不改文档那一发由第 9 项接，两把各管一头）');
  });

  var silent = wantNames.filter(function (n) { return n !== 'checkSilenceGuard' && !spokenItems[n]; });
  silent.forEach(function (n) {
    var dm = new RegExp('^function ' + n + '\\(', 'm').exec(selfSrc);
    var ln = dm ? selfSrc.slice(0, dm.index).split('\n').length : 0;
    bad.push('「' + n + '」在执行段里接了线，整个跑完却一句 [ok]/[FAIL]/[warn] 都没留下 —— 定义在第 ' +
      (ln || '读不出') + ' 行；这一项消失了，而末尾照样印「自检通过」');
  });

  var stray = spokenNames.filter(function (n) { return !seen[n]; });
  stray.forEach(function (n) {
    bad.push('「' + n + '」出了 ' + spokenItems[n] + ' 声，却不在执行段的名单里 —— 调用点被挪进条件里／缩进了／改名了，' +
      '这一项要么不跑要么看人脸色才跑，而输出里连一句「跳过」都没有');
  });

  if (spokenAnon) {
    bad.push('有 ' + spokenAnon + ' 声挂不到任何 checkXxx 名下 —— 出声的地方不在某一项的栈上（顶层兜底／回调里），' +
      '那一族本项对不上账，单独说，不许并进通过');
  }

  if (bad.length) {
    fail('执行段里每一项都出声 不成立（' + bad.length + ' 处）：\n      ' + bad.join('\n      ') +
      '\n      要么让那一项把话说完（真要走捷径也得说一句「跳过」并留出口），要么把调用点接回执行段；' +
      '不许摘掉本项、也不许放宽那枚下限');
    return;
  }
  pass('执行段 ' + wantNames.length + ' 项全部出声（账 A 走第 9 项那枚口径；账 B 认到 ' + spokenNames.length +
    ' 名／' + spokenVoices + ' 声；挂不到项名下的 ' + spokenAnon + ' 声；调用点下限 ' + SILENCE_SELF_MIN_ITEMS +
    '；账 C 顶格声明 ' + declCount + ' 枚全部有人调、孤儿 0；本项自己那一格在段尾量；证人：三本账都不是空的）');
}
// ---------------------------------------------------------------------------
// 执行
// ---------------------------------------------------------------------------
console.log('\nOmitone 工程自检\n');

var jsFiles = checkSyntax();
var manifest = checkManifest();
checkManifestFiles(manifest);
checkVersionConsistency(manifest);
checkSingleSources(manifest);
checkFontTable();
checkUserEntryPoints();
checkConfigDefaults();
checkTestCounts();
checkEncodingDamage(jsFiles);
checkUndefinedMethods(jsFiles);
checkDeadMethods(jsFiles);
checkDeadFiles(jsFiles, manifest);
checkPageConcat();
checkPagePartHeaders();
checkAwaitTimeouts();
checkSelectorCase();
checkSelectorTruthSource();
checkPetSpritePools();
checkBridgeMessageTypes();
checkPublicHygiene();
checkTestSuiteWiring();
checkFixtureParsable();
checkSafedocGuard();
checkMarkdownTables();
checkSliceStatsDoc();
checkManualUiLabels();
checkE2eExprParsable();
checkBrowserOnlyClaim();
checkSwitchBudgetClaim();
checkCourseProbeClaims();
checkManualLogNames();
checkProfileSweep();
checkChannelGate();
checkDiagnoseRuleTable(manifest);
checkWebSearchGate(manifest);
checkBridgeVerdictGrids();
checkConcurrencyGate();
checkDarkThemePairing();
checkScratchDirHygiene();
checkReleaseLineClaims();
checkReleaseRetryBackoff();
checkLivePointers();
checkTokenPolicy();
checkCommentStripper();
checkPushBranchGuard();
checkAgentsCellClaims();
checkToolIndexCoverage();
checkRingRestated();
checkRuleShape();
checkLedgerPointers();
checkCtrlChars();
checkBuildClaims();
checkE2ePayload();
checkLedgerClock();
checkSilenceGuard();

passed.forEach(function (m) { console.log('  [ok]   ' + m); });
warnings.forEach(function (m) { console.log('  [warn] ' + m); });
problems.forEach(function (m) { console.log('  [FAIL] ' + m); });

// 第 49 项给自己留的最后一格：它排在执行段末尾，对账那一刻自己还没出声，所以名单里排掉了自己 ——
// 那一格由这里补上：调用点被摘掉、或它自己被塞进一枚 `return;` 而没留下一句，都从这里红（退码照旧看 problems）。
if (!spokenItems.checkSilenceGuard) {
  var self49 = '第 49 项（checkSilenceGuard）跑完一句 [ok]/[FAIL]/[warn] 都没留下，或者压根没被接进执行段 —— ' +
    '「每一项都出声」这把尺自己哑了，比没有尺更糟：这一轮谁都没被对过账';
  problems.push(self49);
  console.log('  [FAIL] ' + self49);
}

console.log('');
if (problems.length) {
  console.log('自检未通过：' + problems.length + ' 项错误' + (warnings.length ? '，' + warnings.length + ' 项告警' : ''));
  console.log('');
  process.exitCode = 1;
} else {
  console.log('自检通过' + (warnings.length ? '（' + warnings.length + ' 项告警）' : ''));
  console.log('');
}
