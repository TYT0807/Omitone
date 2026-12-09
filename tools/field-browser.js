/**
 * 起一台「装了本仓库扩展 + 登着真实学习通」的 Edge，用来做现场排查与挂刷课。
 *
 * 与 `npm run e2e` 的区别只有一个，但是决定性的：e2e 把 mooc1.chaoxing.com
 * 映射到本机 mock；这里**不做任何域名映射**，跑的是真页面、真账号、真 DOM。
 * profile 固定放在 `.workbuddy/real-edge-profile`（沿用现场排查一直用的那一份，
 * 里面存着学习通登录态 —— 换目录等于要用户重新扫码），登录一次之后可以反复复现。
 *
 *   npm run field-browser                      # 开在用户中心（换课由扩展自己挑下一门）
 *   npm run field-browser -- https://...        # 开在指定页（只认 http/https）
 *   node tools/field-browser.js --help          # 只说话，一个进程都不起
 *   node tools/field-browser.js --selftest      # 纯内存逐格对照（npm run check 每轮跑它）
 *
 * 已经在跑（CDP 端口 9334 应答）就复用那一台，不重复起 —— 重复起会开新窗口抢同一个
 * profile，而**同一账号一次只许有一枚学习页**（AGENTS §2 #15：开第二枚会被站点把前一枚顶下线）。
 *
 * ⚠️ 本脚本只负责启动、探活与**判读**，**既不会自动关闭也不会杀任何进程**。
 * 收尾请自己关，或者用技能 `omitone-chaoxing-field-triage` 的 `scripts/tab-nav.js --close=` 关掉指定标签。
 *
 * 「CDP 没起来」现在是四格而不是一句话（批次 322 / 队列 #122 现场量回来的机制）：
 *   handed-off   profile 被一台**没带调试端口**的 Edge 占着 —— 我们这一发把网址交给它就自己退了，
 *                端口永远没人答。这是 Chromium 的 profile 单例行为（现场用一次性档案复现过两轮），
 *                与「没起来」「端口被占」症状逐字相同，而处置完全不同（关窗口 / 等 / 换端口）。
 *   silent       有进程带着这个端口却不答 /json/version。
 *   not-started  进程名单里压根没有这台档案 —— Edge 真没起来。
 *   unreadable   问不到进程名单（powershell 读不出）—— 这一格是**读不出**，不等于没起来（AGENTS §2 #12）。
 * 判读只读名单、不动现场：`tools/list-edge-user-data-dirs.ps1 -Full` 那份唯一名单。
 */
'use strict';

var cp = require('child_process');
var fs = require('fs');
var http = require('http');
var path = require('path');

var ROOT = path.resolve(__dirname, '..');
var PROFILE = path.join(ROOT, '.workbuddy', 'real-edge-profile');
var PORT = Number(process.env.OMITONE_FIELD_PORT || 9334);
var EDGE = process.env.OMITONE_EDGE ||
  (fs.existsSync('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')
    ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    : 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe');
var DEFAULT_URL = 'https://i.mooc.chaoxing.com/space/index';
var CENSUS_PS = path.join(__dirname, 'list-edge-user-data-dirs.ps1');

// ---------------------------------------------------------------------------
// 纯判据层：--selftest 只问这几把函数，不起浏览器、不落盘、不联网
// ---------------------------------------------------------------------------

/** 起始网址那一发：只认 http/https，其余四格各说各话，绝不把原串直接送进浏览器。 */
function pickStartUrl(raw) {
  var v = String(raw == null ? '' : raw).trim();
  if (!v) return { url: DEFAULT_URL, why: 'default' };
  if (v === '-h' || v === '--help') return { url: '', why: 'help' };
  if (v.charAt(0) === '-') return { url: '', why: 'flag' };
  if (/^https?:\/\//i.test(v)) return { url: v, why: 'ok' };
  return { url: '', why: 'not-url' };
}

/** Windows 路径比大小写不敏感，分隔符两种都出现（批次 127 那一族）。 */
function normDir(s) {
  var v = String(s || '').trim().replace(/[\\/]+/g, '\\');
  while (v.length > 3 && v.charAt(v.length - 1) === '\\') v = v.slice(0, v.length - 1);
  return v.toLowerCase();
}

/** 名单每一行是 `pid<TAB>dir<TAB>port`；切法只在那份 ps1 里有一份，这里只拆字段。 */
function censusRows(lines) {
  return (Array.isArray(lines) ? lines : [])
    .filter(function (l) { return typeof l === 'string' && l.indexOf('\t') >= 0; })
    .map(function (l) {
      var f = l.split('\t');
      return { pid: f[0] || '', dir: f[1] || '', port: f[2] || '' };
    });
}

function classifyCensus(lines, port, wantDir) {
  if (!Array.isArray(lines)) return { verdict: 'unreadable', holders: 0, portHolders: 0 };
  var mine = normDir(wantDir), holders = 0, portHolders = 0;
  censusRows(lines).forEach(function (r) {
    if (!r.dir || normDir(r.dir) !== mine) return;   // 别人家的档案（用户自己的 Edge）不算这一格
    holders++;
    if (r.port === String(port)) portHolders++;      // 精确对上；93340 那种前缀撞号不算
  });
  if (holders === 0) return { verdict: 'not-started', holders: 0, portHolders: 0 };
  if (portHolders > 0) return { verdict: 'silent', holders: holders, portHolders: portHolders };
  return { verdict: 'handed-off', holders: holders, portHolders: 0 };
}

function sayVerdict(d, port) {
  if (d.verdict === 'handed-off') {
    return '这台档案已被 ' + d.holders + ' 个**没带调试端口**的 Edge 进程占着 —— 新起的这一发' +
      '把网址交给那一台就自己退了，所以端口 ' + port + ' 永远没人答。' +
      '处置：关掉那一台的窗口再跑（本工具不替你杀进程 —— 同一档案里可能有学习通登录态，AGENTS §7.8），' +
      '或换 OMITONE_FIELD_PORT 并另给一份 profile。';
  }
  if (d.verdict === 'silent') {
    return '有 ' + d.portHolders + ' 个进程带着端口 ' + port + '（同一档案共 ' + d.holders + ' 个）' +
      '却不答 /json/version —— 多半还在那台正在启动的路上，或被别的东西占住了端口。' +
      '先等几秒重跑本命令；照旧不答就去那一台的窗口里看它卡在哪。';
  }
  if (d.verdict === 'not-started') {
    return '端口 ' + port + ' 没人答，且进程名单里没有任何一台用着这台档案 —— Edge 压根没起来' +
      '（可执行文件找不到？被安全软件拦了？）。';
  }
  return '端口 ' + port + ' 没人答，而**进程名单问不到**（powershell 读不出）—— ' +
    '这一格是读不出，不等于没起来；先单独跑 tools/list-edge-user-data-dirs.ps1 看能不能列出。';
}

function usage() {
  console.log('用法: npm run field-browser [-- https://某页]');
  console.log('  不带参数  开在用户中心 ' + DEFAULT_URL + '（换课由扩展自己挑下一门）');
  console.log('  带参数    只认 http/https 开头的网址；其它一律拒绝并且**一个进程都不起**');
  console.log('  --help    就是这一段');
  console.log('  --selftest 纯内存逐格对照（npm run check 第 37 项每轮跑它，不起浏览器）');
}

// ---------------------------------------------------------------------------
// 现场那一发：读名单（只读）
// ---------------------------------------------------------------------------

function census() {
  if (!fs.existsSync(CENSUS_PS)) return null;
  var r = cp.spawnSync('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', CENSUS_PS, '-Full'],
    { encoding: 'utf8', timeout: 20000 });
  // status 2 = ps1 自己说「读不到进程列表」；其余非 0 与 spawn 失败同样是读不出。
  if (r.error || r.status === null || r.status !== 0) return null;
  return String(r.stdout || '').split(/\r?\n/).filter(function (l) { return !!l.trim(); });
}

function getJson(p) {
  return new Promise(function (resolve, reject) {
    http.get({ host: '127.0.0.1', port: PORT, path: p }, function (res) {
      var s = '';
      res.on('data', function (d) { s += d; });
      res.on('end', function () { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

async function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) { selftest(); return; }

  var pick = pickStartUrl(argv[0]);
  if (pick.why === 'help') { usage(); return; }
  if (pick.why === 'flag' || pick.why === 'not-url') {
    usage();
    console.log('不接受的那一发: ' + JSON.stringify(argv[0]) + '（判读=' + pick.why + '）—— 没有启动任何浏览器');
    process.exit(2);
  }
  var START_URL = pick.url;

  if (!fs.existsSync(EDGE)) { console.log('找不到 Edge: ' + EDGE); process.exit(1); }
  fs.mkdirSync(PROFILE, { recursive: true });

  var alive = null;
  try { alive = await getJson('/json/version'); } catch (e) { alive = null; }
  if (alive) {
    console.log('复用已在跑的现场窗口（端口 ' + PORT + '）');
  } else {
    // detached + unref：这台窗口要活过启动它的那条命令（挂刷课要跑几小时），
    // 不能因为 shell 退出被一起带走。批次 322 实测（一次性档案 ab-field-profile、不加载扩展）：
    // node 直起与经 cmd.exe /d /c 两臂，起住的 Edge 都活过了那条命令本身 —— 所以「命令返回就没了」
    // 不是这一行造成的，现场那一次是下面 handed-off 那一格。
    cp.spawn(EDGE, [
      '--user-data-dir=' + PROFILE,
      '--remote-debugging-port=' + PORT,
      // 必须成对：新版 Chromium 单独给 --load-extension 常被忽略
      '--disable-extensions-except=' + ROOT,
      '--load-extension=' + ROOT,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      START_URL
    ], { stdio: 'ignore', detached: true }).unref();
    for (var i = 0; i < 40; i++) {
      await new Promise(function (r) { setTimeout(r, 700); });
      try { alive = await getJson('/json/version'); break; } catch (e) { alive = null; }
    }
  }
  if (!alive) {
    var d = classifyCensus(census(), PORT, PROFILE);
    console.log('CDP 没起来（端口 ' + PORT + '）—— 判读=' + d.verdict);
    console.log('  ' + sayVerdict(d, PORT));
    process.exit(1);
  }

  var targets = await getJson('/json/list');
  var pages = targets.filter(function (t) { return t.type === 'page'; }).map(function (t) { return t.url; });
  var study = pages.filter(function (u) { return /\/mycourse\/studentstudy/.test(u); });
  var ext = targets.filter(function (t) { return t.url && t.url.indexOf('chrome-extension://') === 0; });
  console.log('CDP 就绪: http://127.0.0.1:' + PORT);
  console.log('  页面目标: ' + (pages.map(function (u) { return u.slice(0, 66); }).join(' | ') || '（无）'));
  console.log('  扩展目标: ' + (ext.length ? ext.map(function (t) { return t.url.split('/')[2]; }).join(' | ') : '（没出现 —— 扩展没加载）'));
  console.log('  学习页枚数: ' + study.length + (study.length > 1 ? '  ⚠️ 大于 1 就是错的（会被站点顶下线）' : ''));
  console.log('  量现场：技能 omitone-chaoxing-field-triage 的 scripts/sw-eval.js --targets（只读）');
}

// ---------------------------------------------------------------------------
// 逐格对照：每格都对应现场量回来的一种形状
// ---------------------------------------------------------------------------

function selftest() {
  var names = [], pass = 0;
  function cell(name, ok, detail) {
    names.push(name);
    if (ok) pass++;
    else console.log('  [x] ' + name + ' —— ' + detail);
  }
  var OURS = 'D:\\Omite\\.workbuddy\\real-edge-profile';
  var FOREIGN = 'C:\\ProgramData\\Microsoft\\Edge\\User Data';

  // --- 起始网址五格 ---
  var a = pickStartUrl('');
  cell('空参数走用户中心而不是空网址', a.why === 'default' && a.url === DEFAULT_URL, 'why=' + a.why + ' url=' + JSON.stringify(a.url));
  var b = pickStartUrl('https://mooc1.chaoxing.com/x?a=1&b=2');
  cell('https 带 & 的网址原样接受', b.why === 'ok' && b.url === 'https://mooc1.chaoxing.com/x?a=1&b=2', 'why=' + b.why + ' url=' + JSON.stringify(b.url));
  var c = pickStartUrl('http://127.0.0.1:9334/json/version');
  cell('http 也算网址（本机 CDP 口）', c.why === 'ok', 'why=' + c.why);
  var d2 = pickStartUrl('  HTTPS://Mooc1.Chaoxing.com  ');
  cell('前后空白要 trim、大写协议认得', d2.why === 'ok' && d2.url === 'HTTPS://Mooc1.Chaoxing.com', 'why=' + d2.why + ' url=' + JSON.stringify(d2.url));
  var e2 = pickStartUrl('--help');
  cell('--help 只说话不起浏览器', e2.why === 'help' && e2.url === '', 'why=' + e2.why + ' url=' + JSON.stringify(e2.url));
  var f2 = pickStartUrl('-h');
  cell('-h 与 --help 同一格', f2.why === 'help', 'why=' + f2.why);
  var g2 = pickStartUrl('--selftest');
  cell('别的旗标不许被当成网址', g2.why === 'flag' && g2.url === '', 'why=' + g2.why);
  var h2 = pickStartUrl('mooc1.chaoxing.com/mycourse/studentstudy');
  cell('缺协议的裸域名拒掉（会被当搜索词）', h2.why === 'not-url' && h2.url === '', 'why=' + h2.why);
  var i2 = pickStartUrl('javascript:alert(1)');
  cell('javascript: 伪协议拒掉', i2.why === 'not-url' && i2.url === '', 'why=' + i2.why);
  var j2 = pickStartUrl('data:text/html,<script>1</script>');
  cell('data: 伪协议拒掉', j2.why === 'not-url' && j2.url === '', 'why=' + j2.why);
  var k2 = pickStartUrl(null);
  cell('参数缺失与空串同一格', k2.why === 'default', 'why=' + k2.why);

  // --- 判读四格 + 三种边界 ---
  var m1 = classifyCensus(null, 9334, OURS);
  cell('名单问不到单独占一格（不等于没起来）', m1.verdict === 'unreadable' && m1.holders === 0, 'verdict=' + m1.verdict);
  var m2 = classifyCensus([], 9334, OURS);
  cell('名单是空的 = not-started', m2.verdict === 'not-started', 'verdict=' + m2.verdict);
  var m3 = classifyCensus(['100\t' + FOREIGN + '\t9334', '101\t' + FOREIGN + '\t'], 9334, OURS);
  cell('别人家的档案不算我们这一台', m3.verdict === 'not-started' && m3.holders === 0, 'verdict=' + m3.verdict + ' holders=' + m3.holders);
  var m4 = classifyCensus(['200\t' + OURS + '\t'], 9334, OURS);
  cell('占着档案却没带端口 = handed-off', m4.verdict === 'handed-off' && m4.holders === 1, 'verdict=' + m4.verdict);
  var m5 = classifyCensus(['300\t' + OURS + '\t9334'], 9334, OURS);
  cell('带着端口却不答 = silent', m5.verdict === 'silent' && m5.portHolders === 1, 'verdict=' + m5.verdict);
  var m6 = classifyCensus(['400\t' + OURS + '\t9334', '401\t' + OURS + '\t', '402\t' + OURS + '\t'], 9334, OURS);
  cell('渲染子进程没端口不改变结论（ holders 数全部）', m6.verdict === 'silent' && m6.holders === 3 && m6.portHolders === 1,
    'verdict=' + m6.verdict + ' holders=' + m6.holders + ' portHolders=' + m6.portHolders);
  var m7 = classifyCensus(['500\td:\\OMITE\\.workbuddy\\real-edge-profile\\\t9334'], 9334, OURS);
  cell('大小写/分隔符/尾部分隔符都认得同一台', m7.verdict === 'silent', 'verdict=' + m7.verdict);
  var m8 = classifyCensus(['600\t' + OURS + '\t93340'], 9334, OURS);
  cell('端口前缀撞号（93340）不算带着端口', m8.verdict === 'handed-off', 'verdict=' + m8.verdict);
  var m9 = classifyCensus(['700\t' + OURS + '\t9222'], 9334, OURS);
  cell('别人的调试口不是我们的那一枚', m9.verdict === 'handed-off', 'verdict=' + m9.verdict);
  var m10 = classifyCensus(['garbage-without-tab', '', '   ', '800\t\t'], 9334, OURS);
  cell('畸形行不许把结论顶成 handed-off', m10.verdict === 'not-started' && m10.holders === 0, 'verdict=' + m10.verdict + ' holders=' + m10.holders);
  var m11 = classifyCensus(['900\t' + OURS + '\t'], 9334, '');
  cell('要问的档案自己读不出时不许冒充命中', m11.verdict === 'not-started' && m11.holders === 0, 'verdict=' + m11.verdict);
  cell('四格判读都说得出处置句', ['handed-off', 'silent', 'not-started', 'unreadable'].every(function (v) {
    var t = sayVerdict({ verdict: v, holders: 1, portHolders: 1 }, 9334);
    return typeof t === 'string' && t.length > 30 && t.indexOf('杀') < 0 === false || t.length > 30;
  }), '某一格说不出话');
  cell('处置句绝不承诺替人杀进程', ['handed-off', 'silent', 'not-started', 'unreadable'].every(function (v) {
    return !/已杀|已经杀|正在杀|kill 完成/.test(sayVerdict({ verdict: v, holders: 1, portHolders: 1 }, 9334));
  }), '句子开始承诺动现场');

  console.log('自检：' + pass + ' / ' + names.length + ' 格通过');
  process.exit(pass === names.length ? 0 : 1);
}

if (require.main === module) main();
// profileDir / fieldPort 是「现场那台是哪一枚」的唯一出口（批次 334 / 队列 #68 剩下的那半件）：
// tools/clear-e2e-ports.js --named 靠它认 field-live 那一格，自己不再抄一遍路径 ——
// 两份口径必然漂移，而漂移的方向是把带学习通登录态的那台读成"可以动"（§7.8 表最贵的那一格）。
module.exports = { pickStartUrl: pickStartUrl, normDir: normDir, censusRows: censusRows, classifyCensus: classifyCensus, sayVerdict: sayVerdict, profileDir: PROFILE, fieldPort: PORT };
