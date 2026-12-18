/**
 * 直读**现场**（用户那台调试浏览器）的运行日志环 —— 不用人去点弹窗里的「复制日志」。
 *
 *   node tools/field-logs.js                       // 最近 40 条
 *   node tools/field-logs.js --grep=catalog         // 只看含某串的（子串匹配，不是正则）
 *   node tools/field-logs.js --level=warn --tail=200
 *   node tools/field-logs.js --grep=rejected --width=4000   // 把某一条的取证读到底
 *   node tools/field-logs.js --watch=90             // 持续追 90 秒（每 3 秒一轮，只打新条）
 *   node tools/field-logs.js --wake                 // 问不到后台时多发**一条** ping 叫醒它（不写不跳）
 *   node tools/field-logs.js --json --grep=tick     // 只交一行 JSON：{ringTotal,hits,echoed,…}
 *
 * 为什么要有这一步：守则与 HANDOVER 反复写着「现场出问题**先看日志再改代码**」，
 * 但日志一直只有两个出口 —— 弹窗里「查看日志」用眼睛看，或「复制日志」手动粘出来。
 * 于是 agent 在现场其实仍然是半蒙眼的：量得到 DOM，量不到"插件当场怎么判的"。
 *
 * 日志环就存在 `chrome.storage.local` 的**那一个键** `runtimeLogs` 里（SW 侧串行写入）。
 * ⚠️ 这里刻意**只读这一个键**：同一个存储里躺着 API Key，整份 dump 一次就是把密钥打进终端。
 *    所以下面 `READ_EXPR` 把键名写死，并且拿到对象后只取 `runtimeLogs`，
 *    顺带自证"回来的确实只有这一个键"（键数 ≠ 1 就明说，别悄悄多用）。
 *
 * ⚠️ 与 `debug-probe.js` 的分工：那个跑在**页面主世界**（读 DOM / `_xxtApp` / `xxtAI.probe()`），
 *    这个跑在**扩展的 service worker**里（读存储）。两侧各有各的看不见，别拿一个冒充另一个。
 *
 * ## 「取不到环」现在说得出是哪一格（会话任务 #195，2026-11-21）
 *
 * 以前只有一句「重试 5 轮仍问不到扩展的 service_worker —— 这一格是读不出，可能是后台在睡，
 * 也可能扩展真被禁用」。现场那一夜（`notes/field-159-orphaned-bridge.md`）三种形状混在这一句里，
 * 于是学习页空转两小时零落地、每个想取证的窗口都被同一句话挡回去。现在：
 *
 *   1. 问不到 SW 目标 → 先走 `tools/field-bridge.js` 的判定层，把**桥断 / 后台在睡 / 没装 / 来错页**
 *      四格分开说话（桥断那一格必须把「重载扩展之后必须 F5 这一枚页面」交出去）；
 *   2. 同时换一条**读得到的路**：环的真源是 `chrome.storage.local`，任何扩展页面都读得到它
 *      （`popup/popup.js` 的 `petDiagReadLogs()` 就是这么读的）。所以只要现场**已经开着**一枚
 *      `chrome-extension://…` 页面目标，就从那一枚里读 —— 零新增动作。
 *      一枚都没有时要走 `--open-popup`：那会新开一枚后台标签再关掉，**属于动现场，要先跟人确认**。
 *   3. 环**读得到却冻住**（最新一条比 `--stale=` 还旧）是另一格：那不等于"没在刷"，
 *      现场量过的形状是 `tickEpoch` 照涨而环零新增 —— 照样去问判定层，别自己猜。
 *
 * ## 命中数是读回来的，不是数出来的（队列 #109，2026-12-06）
 *
 * 现场踩过的两张脸（`CHANGELOG.md` 批次 300 记的读数）：`--grep=tick` 那一发，
 * 拿 `grep -c tick` 数工具自己的输出读出 **41** 而真命中 **40** —— 因为「筛选「tick」：命中 …」
 * 那句回显**自己就带着 needle**，恒多 1；同一发它自报「命中 **72** 条」而屏幕上只有 **40** 行 ——
 * 因为 `--tail` 默认 40 会把命中截断。**"印出的行数"与"命中数"是两件事，散文把它们挤在一行里，
 * 于是谁都能拿错的那一个当结论。**
 * - 正解不是把散文写得更啰嗦，是给**一个机器读得回来的出口**：`--json` 只交**一行** JSON
 *   （标题、空行、条目全闭嘴，于是 `JSON.parse(stdout)` 直接吃得下）：
 *   `{ringTotal, hits, echoed, tail, truncated, filtered, newestHitAgeS, ok, stale, bridgeVerdict}`
 *   - `hits` ＝ 环里真命中的条数；`ringTotal` ＝ 环内总条数（**都受"环只留最后那一截"这个口径限制**（条数与字节各一道上限，真源 `runtime-log-store.js`），
 *     所以 `hits` 是"环内命中"，不是"这一轮响过几次"）。
 *   - `echoed` ＝ 按 `--tail` 那一档限出来的条目行数；两个模式里是**同一个数**，
 *     追日志那一轮的本轮新增由 `fresh` 单独说（一个字段两种含义，必然有人在某一档读错）。
 *   - 读不出**各占一格**：`ringTotal`/`hits`/`echoed` 交 `-1`、`truncated` 交 `null`、
 *     `newestHitAgeS` 交 `-1`，`ok:false` 时还有 `verdict`/`exit`（§2 #12）。
 *   - `stale`/`bridgeVerdict` 是**读数**不是打印：以前"环冻住 → 去问桥"只落在屏幕上，
 *     脚本拿不到那一格；现在 `not-probed / 桥答出的那一格 / bridge-unreadable` 三态一起交回来。
 * - ⚠️ 那一行**故意不带 needle**（`--grep` / `--level` 的字面值不进 JSON）：
 *   `grep -c <needle>` 在它上面数到 **0**，所以"把回显自己数进去"这一族在 JSON 出口上结构性不可能。
 *   `tools/field-logs.js --selftest` 有格钉这一手，摘掉它当场红。
 * - 散文那句同步改成**永远**带「打印 E/H 条（--tail=N）」（原来只在截断时才说），
 *   两个出口由同一个 `censusOf()` 渲染 —— 两份口径各说各话是这一族的另一种死法。
 * - 接线：`censusOf` / `censusJson` 已进 `module.exports`，`tools/check.js` 第 37 项（不新开项号）
 *   拿**同一把尺**自证「筛 `tick` 时那一行 JSON 里 `tick` 恒 0 处」—— 外部消费者是技能
 *   `omitone-chaoxing-field-triage` 的 `references/probes.md`，它原先教人 `grep` 那句散文取数，
 *   现在应当改读 `--json` 的 `hits`。
 */
'use strict';

var http = require('http');
var bridge = require('./field-bridge.js');
// 掩码只许有一份（AGENTS §4 第 30 项）：这一族原本这里按**键名**掩、
// 弹窗「复制日志」一个字符都不掩，两份口径各走各的。真源在 `libs/log-redact.js`。
var LOG_REDACT = require('../libs/log-redact.js');

function arg(name, dflt) {
  var pre = '--' + name + '=';
  for (var i = 2; i < process.argv.length; i++) {
    if (process.argv[i].indexOf(pre) === 0) return process.argv[i].slice(pre.length);
  }
  var at = process.argv.indexOf('--' + name);
  if (at > 0 && process.argv[at + 1]) return process.argv[at + 1];
  return dflt;
}

var PORT = Number(arg('port', process.env.OMITONE_DEBUG_PORT || 9334));
// ⚠️ `--tail` 同样要过 safeNum：`slice(-NaN)` 等于 `slice(NaN)` → **整个环**都打出来，
// 而那句「只打最后 N 条」会印成 `NaN`。#109 要钉的正是「打印 E/H 条」这个比值，
// 分子本身算错时，机器可读出口交出去的是一条自洽的假话（AGENTS §2 #2 同一族）。
var TAIL = safeNum(arg('tail', 40), 40);
var GREP = String(arg('grep', ''));
var LEVEL = String(arg('level', ''));
var WATCH_MS = Number(arg('watch', 0));
// 机器可读出口（队列 #109）：只交一行 JSON，散文全部闭嘴。
// 起因是 `grep -c tick` 把工具自己那句回显也数进去（恒多 1），而 `--tail` 截断让
// 「印出的行数」≠「命中数」—— 两个读数挤在同一行散文里，谁都能拿错的那个当结论。
var JSON_ONLY = process.argv.indexOf('--json') >= 0;
var TIMEOUT = Number(arg('timeout', 20000));
// 问不到后台时是否多发**一条** `ping`（只让后台回 `startedAt`，不写配置、不发请求、不导航）。
var WAKE = process.argv.indexOf('--wake') >= 0;
// ⚠️ 默认**不**开扩展页面那一枚标签：新开标签属于"动现场"。只有显式 --open-popup 才做，
//    且只开 `chrome-extension://<id>/popup/popup.html`，读完就关，绝不碰学习通那一枚。
var OPEN_POPUP = process.argv.indexOf('--open-popup') >= 0;
// 「环冻住」那一格的尺：最新一条超过这么多秒就单独说话（默认 180 = 地板句 120 秒的两拍）。
// ⚠️ 阈值走 safeNum：`age > NaN` 恒 false，写成 --stale=abc 会把这一闸**静默取消**（§2 #2）。
var STALE_S = safeNum(arg('stale', 180), 180);
// 一条最多打这么多字的 meta（默认 240 = 一屏还能扫得完）。
// `--width=4000` 是用来**读某一条的完整取证**的，配合 `--grep=` 用。
function safeNum(raw, dflt) {
  var n = Number(raw);
  return n >= 1 ? n : dflt;
}

var WIDTH = safeNum(arg('width', 240), 240);
// ⚠️ 非数字必须落回默认，不许留 NaN：`json.length > NaN` 恒 false，
// 写成 `--width=abc` 会让这道闸**静默取消**、把整份 meta 原样倒进终端。
// ⚠️ 深度闸跟着行宽一起松（`rejects[].sig.answer` 落在第 4 层，写死 `depth > 3`
// 会把批次 9-D / 10-A 争来的帧签名全部打成 `…`，而且无声无息）——
// 那把尺如今由 `LOG_REDACT.maxDepthFromWidth()` 自己带，调用方不许再各配一份。

// ⚠️ `portOverride` 是给**别的工具复用**这一手时显式传端口用的（批次 323：`sw-loaded-rev.js`
//    要问同一句「SW 目标进没进列表」）。不传才读自己 argv 里的 `--port=` —— 让第二个调用方
//    靠"我们的命令行长得一样"来对上端口，等于把两把尺绑在同一份 argv 上。
function getJson(p, portOverride) {
  var port = Number(portOverride || PORT);
  return new Promise(function (resolve, reject) {
    http.get({ host: '127.0.0.1', port: port, path: p, timeout: 8000 }, function (res) {
      var body = '';
      res.on('data', function (d) { body += d; });
      res.on('end', function () {
        try { resolve(JSON.parse(body)); } catch (e) { reject(new Error('端口 ' + port + ' 上不是 CDP：' + body.slice(0, 60))); }
      });
    }).on('error', function (e) {
      reject(new Error('连不上 127.0.0.1:' + port + '（' + e.message + '）—— 现场调试浏览器没开？先跑 node tools/debug-live.js'));
    });
  });
}

function cdp(wsUrl, method, params, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var ws = new WebSocket(wsUrl);
    var timer = setTimeout(function () {
      try { ws.close(); } catch (e) {}
      reject(new Error('CDP 超时（' + (timeoutMs || TIMEOUT) + 'ms）: ' + method));
    }, timeoutMs || TIMEOUT);
    ws.onopen = function () { ws.send(JSON.stringify({ id: 1, method: method, params: params || {} })); };
    ws.onmessage = function (ev) {
      var m = JSON.parse(ev.data);
      if (m.id !== 1) return;
      clearTimeout(timer);
      try { ws.close(); } catch (e) {}
      if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
    };
    ws.onerror = function () { clearTimeout(timer); reject(new Error('WebSocket 握手失败 —— SW 目标可能刚被回收，重试即可')); };
  });
}

var READ_EXPR = [
  '(async () => {',
  '  const KEY = "runtimeLogs";',
  '  const got = await chrome.storage.local.get(KEY);',
  '  const keys = Object.keys(got || {});',
  '  const logs = got && Array.isArray(got[KEY]) ? got[KEY] : [];',
  '  return { keys: keys, logs: logs };',
  '})()'
].join('\n');

// —— 读环之前先问「这一枚是谁」：SW 目标的名字不是身份（批次 330 / 队列 #132）——
// 现场那台（CDP 9334，Edg/158.0.4370.61）一次量到 4 枚 chrome-extension 的 SW 目标，
// Omitone 排第 **4**；取证 .workbuddy/swid-132-1fd1c8df.md。原先拿 `sws[0]` 直接求值有两个死法：
//   ① 轻的那张脸 —— 别家后台的上下文里 `chrome.storage` 形状不同，抛
//      `TypeError: Cannot read properties of undefined (reading 'local')`；
//   ② 贵的那张脸 —— 别家的存储里恰好有同名键，于是读回一个**自洽的空环**，
//      还被标成 `via:'service-worker'`（看起来像"这台根本没在刷课"）。
// `tools/sw-loaded-rev.js` 那句「逐个试：一枚 SW 答不出来不许把别枚也跳过」是同一族，
// 但它只按文件名 `background.js` 认，而微软自带扩展的 SW 文件**也叫 background.js** —— 不够。
var BRAND = 'omitone';
var NAME_EXPR = [
  '(function () {',
  '  try {',
  '    var m = chrome.runtime.getManifest();',
  '    return { name: String((m && m.name) || ""), id: String(chrome.runtime.id || "") };',
  '  } catch (e) { return { err: String((e && e.message) || e) }; }',
  '})()'
].join('\n');

// 一枚目标的答题 → 一格读数。六型各占一格，谁也不许塌进谁（§2 第 12 条）：
// ours / other / no-name / no-api / no-answer / attach-error。
// 认牌只认**名字开头**是 omitone（`manifest.name` 现读是 `Omitone-1.3.3`，带版本号，故不比全等）；
// 名字交不出来（no-name）与压根不是扩展上下文（no-api）与连不上（attach-error）是三种事，
// 混成一格就把"这台没装我们"读成"问不到"。
function identityCell(x) {
  if (!x || x.attach) return 'attach-error';
  if (x.err) return 'no-api';
  if (!x.found) return 'no-answer';
  var name = String(x.name || '').trim().toLowerCase();
  if (!name) return 'no-name';
  return name.indexOf(BRAND) === 0 ? 'ours' : 'other';
}

// 只读：问一枚目标「你的 manifest 叫什么」。任何失败都变成一格读数，**绝不抛** ——
// 一枚问不出来不许把别枚也跳过（与 sw-loaded-rev 同一口径）。
async function askIdentity(target) {
  var ws = target && target.webSocketDebuggerUrl;
  if (!ws) return { attach: '这一枚没有 webSocketDebuggerUrl' };
  var r;
  try {
    r = await cdp(ws, 'Runtime.evaluate', { expression: NAME_EXPR, returnByValue: true });
  } catch (e) {
    return { attach: String((e && e.message) || e).slice(0, 90) };
  }
  if (r && r.exceptionDetails) {
    var d = (r.exceptionDetails.exception && r.exceptionDetails.exception.description) ||
      r.exceptionDetails.text || '求值抛错';
    return { err: String(d).slice(0, 90) };
  }
  var v = r && r.result && r.result.value;
  if (!v || typeof v !== 'object') return { found: false };
  if (v.err) return { err: String(v.err).slice(0, 90) };
  return { found: true, name: String(v.name || ''), id: String(v.id || '') };
}

// 逐枚问身份，取**第一枚自报 Omitone 的**；没有就把台账原样交回去。
// 关键的一格：`hit` 为 null 时调用方**没有资格**连名单里任何一枚去读环 ——
// "退去连第 1 枚"正是本条缺陷本身，而不是它的兜底。
// opts.id 只往台账上多打一枚 `+id` 标记（把"我们认的那枚"和"它自己说的"并排交出来），
// **永远不许把 other 升成 ours** —— 按 id 放行等于把 discoverExtId 认错家时的那一发假证据留下。
// opts.ask 只给 --selftest 用（现场不能凭空造 4 枚 SW 目标）。
async function pickOurs(targets, opts) {
  var list = targets || [];
  var o = opts || {};
  var ask = o.ask || askIdentity;
  var wantedId = o.id ? String(o.id) : '';
  var ledger = [];
  var census = {};
  var hit = null;
  var hitName = '';
  for (var i = 0; i < list.length; i++) {
    var x = null;
    // 问这一枚本身不许把整轮打死：现场那台曾经有一枚目标连不上（attach 挂），
    // 任一发抛出来就等于把后面那些**还没问的**一起跳过 —— 那正是本条缺陷的另一张脸。
    try { x = await ask(list[i]); } catch (eAsk) { x = { attach: String((eAsk && eAsk.message) || eAsk).slice(0, 90) }; }
    var cell = identityCell(x);
    var row = {
      n: i + 1, cell: cell, name: (x && x.name) || '',
      idMatch: !!(wantedId && x && x.found && x.id === wantedId),
      url: String((list[i] && list[i].url) || '').slice(0, 58)
    };
    census[cell] = (census[cell] || 0) + 1;
    ledger.push(row);
    if (cell === 'ours') { hit = list[i]; hitName = row.name; break; }
  }
  var parts = ledger.map(function (l) {
    return l.n + '.' + l.cell + (l.name ? '(' + l.name.slice(0, 22) + ')' : '') + (l.idMatch ? '+id' : '');
  });
  var censusText = Object.keys(census).sort().map(function (k) { return k + ':' + census[k]; }).join(' ');
  return {
    hit: hit, hitName: hitName, asked: ledger.length, total: list.length,
    ledger: ledger, census: census,
    text: '扫了 ' + ledger.length + ' / ' + list.length + ' 枚' +
      (censusText ? '（' + censusText + '）' : '') + '：' + (parts.join('  ') || '名单是空的')
  };
}

// 问不到 SW 目标时的那一重试：每轮问两次地址（裸 /json/list 在 Edg/157 上不返回 service_worker），
// 轮与轮之间等 6 秒 —— MV3 的后台约 30 秒空闲就被回收，回收后这条目标**整个从列表消失**，
// 所以「问不到」的第一嫌疑人是后台在睡，不是扩展没装。
// ⚠️ --watch 的每一轮走 quick（只问一轮）：不然现场一旦进入"没有 SW 目标"那一形，
//    每 3 秒睡 30 秒，追日志这个动作自己就变成了负载。
async function scanSwTargets(quick, port) {
  var asked = ['/json/list?includeServiceWorkers=true', '/json/list'];
  var rounds = quick ? 1 : 5;
  var sws = [];
  var tries = 0;
  for (var round = 0; round < rounds && !sws.length; round++) {
    tries++;
    for (var i = 0; i < asked.length && !sws.length; i++) {
      sws = (await getJson(asked[i], port)).filter(function (t) {
        return t.type === 'service_worker' && /^chrome-extension:\/\//.test(String(t.url || '')) && t.webSocketDebuggerUrl;
      });
    }
    if (!sws.length && round < rounds - 1) await new Promise(function (r) { setTimeout(r, 6000); });
  }
  return { sws: sws, tries: tries };
}

async function listAll() {
  var asked = ['/json/list?includeServiceWorkers=true', '/json/list'];
  for (var i = 0; i < asked.length; i++) {
    try { return await getJson(asked[i]); } catch (e) { if (i === asked.length - 1) throw e; }
  }
  return [];
}

// 已经开着的扩展页面目标（popup / 设置页都算）——**不新建**，读到就用，读不到就回 null。
// ⚠️ 只当"名单第 1 枚"用是错的（队列 #132 同族）：这里只回答"有没有候选"，
//    读环那一路要拿 extensionPageTargets + pickOurs 先认身份，别拿它的返回值直接连。
function extensionPageTargets(list) {
  return (list || []).filter(function (t) {
    return /^chrome-extension:\/\//.test(String(t.url || '')) && t.type === 'page' && t.webSocketDebuggerUrl;
  });
}

function findExtensionPageTarget(list) {
  return extensionPageTargets(list)[0] || null;
}

// 环的真源是存储里那一个键，任何扩展页面都读得到它（popup.js 的 petDiagReadLogs 就是这么读的）。
// 这一路是**桥断那一夜的唯一取证出口**（notes/field-159-logring-dead.md §4）：
// 现场 SW 目标不在列表时，field-logs 与技能 sw-eval.js --in=sw 同时瞎，而这里读得回来。
async function readRingViaExtensionPage(openIfMissing) {
  var idpick = await pickOurs(extensionPageTargets(await listAll()));
  var hit = idpick.hit;
  var opened = null;
  if (!hit && openIfMissing) {
    var id = await discoverExtId();
    if (!id) return null;
    var Browser = bridgeBrowserWs();
    var bw = new Browser((await getJson('/json/version')).webSocketDebuggerUrl);
    try {
      var created = await bw.send('Target.createTarget', {
        url: 'chrome-extension://' + id + '/popup/popup.html', background: true
      });
      opened = created.targetId;
      var mine = null;
      for (var i = 0; i < 12 && !mine; i++) {
        await new Promise(function (r) { setTimeout(r, 1000); });
        mine = (await listAll()).filter(function (t) { return t.id === opened && t.webSocketDebuggerUrl; })[0] || null;
      }
      // 自己刚开的那一枚也要问一句名字：discoverExtId 认错家时，这一发是唯一拦得住的闸。
      // 目标冒出来了、名字却不含 brand → **当场死**（不是静默回 null），因为"这一枚是我们亲手开的"。
      idpick = await pickOurs(mine ? [mine] : [], { id: id });
      hit = idpick.hit;
      if (mine && !hit) {
        var selfRow = idpick.ledger[0] || {};
        throw new Error('自己按 id ' + String(id).slice(0, 8) + '… 开的那一枚页面自报「' +
          (selfRow.name || '(空)') + '」，名字不含 ' + BRAND + ' —— 本次不去读它的环。' +
          '逐枚台账 ' + idpick.text);
      }
    } finally {
      if (opened) { try { await bw.send('Target.closeTarget', { targetId: opened }); } catch (e) {} }
      bw.close();
    }
  }
  if (!hit) return null;
  var r = await cdp(hit.webSocketDebuggerUrl, 'Runtime.evaluate', {
    expression: READ_EXPR, awaitPromise: true, returnByValue: true
  });
  if (r.exceptionDetails) {
    // ⚠️ 这一格单独说话：扩展页面找到了却在里面求值抛错，与"压根没有这一枚页面"是两件事
    throw new Error('扩展页面目标（' + String(hit.url || '').slice(0, 50) + '）里求值抛错: ' +
      ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || '').slice(0, 160));
  }
  var v = (r.result && r.result.value) || {};
  // ⚠️ 这一句**从来不是**身份判据（`Array.isArray([])` 恒真）—— 身份由上面 pickOurs 问回来，
  //    这里只管形状。让形状检查兼任认牌，就是"别家的空环被当成我们的没数据"那一路。
  if (!Array.isArray(v.logs)) return null;
  return {
    logs: v.logs, swName: idpick.hitName, swScan: idpick.text,
    via: 'extension-page:' + String(hit.url || '').replace(/^chrome-extension:\/\/[a-p]{32}\//, '')
  };
}

// 扩展 ID 从学习页里那枚注入脚本的 src 读回来（真源，不猜）；一枚 chaoxing 页都没有就回 null。
async function discoverExtId() {
  var page = (await listAll()).filter(function (t) {
    return t.type === 'page' && /chaoxing\.com/.test(String(t.url || '')) && t.webSocketDebuggerUrl;
  })[0];
  if (!page) return null;
  var r = await cdp(page.webSocketDebuggerUrl, 'Runtime.evaluate', {
    expression: '(function(){var s=document.getElementById("xxt-page-script");' +
      'return s?String(s.src||""):"(没找到注入脚本)";})()',
    returnByValue: true
  });
  var src = r && r.result && r.result.value;
  var m = /^chrome-extension:\/\/([a-p]{32,})\//.exec(String(src || ''));
  return m ? m[1] : null;
}

// 浏览器级 ws：--open-popup 那一发要 createTarget / closeTarget，那只能在浏览器级发。
function bridgeBrowserWs() {
  return function BrowserWs(url) {
    var ws = new WebSocket(url);
    var pending = {}, seq = 0;
    var ready = new Promise(function (res, rej) {
      ws.onopen = res;
      ws.onerror = function () { rej(new Error('浏览器级 ws 握手失败')); };
    });
    this.send = function (method, params) {
      return ready.then(function () {
        return new Promise(function (res, rej) {
          var id = ++seq;
          pending[id] = function (m) { m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result); };
          setTimeout(function () { if (pending[id]) { delete pending[id]; rej(new Error(method + ' 超时 15s')); } }, 15000);
          ws.send(JSON.stringify({ id: id, method: method, params: params || {} }));
        });
      });
    };
    this.close = function () { try { ws.close(); } catch (e) {} };
  };
}

// 取不到环时的出口：把「桥断 / 在睡 / 没装 / 来错页 / 读不出」交给判定层说，不许自己猜。
// idpick 是**可选**的第六格：SW 目标在场却没有一枚自报 Omitone 时，"我们的 SW 不在列表"
// 才是这一轮真正的答案 —— 那时只报桥的读数会把"装了别的扩展"读成"我们没装/在睡"。
async function whyNoSw(wakeResult, idpick) {
  var v = wakeResult || await bridge.probe({ port: PORT, wake: WAKE });
  var lines = ['问不到扩展的 service_worker —— 这一格现在按**桥的读数**分开说：'];
  lines.push('  verdict=' + v.verdict + (v.via ? '（via=' + v.via + '）' : '') + (v.final === false ? '（嫌疑，未下终审）' : ''));
  lines.push('  ' + v.note);
  if (idpick) {
    lines.push('  SW 名单：' + idpick.text + ' —— **有目标，但没有一枚自报 Omitone**，' +
      '所以本轮没去连名单第 1 枚（连了读回来的可能是别家的环）。');
  }
  if (v.fix) lines.push('  处置：' + v.fix);
  lines.push('  读数：worker ' + v.raw.workerListed + ' 枚 / 扩展页面 ' + v.raw.extensionPageListed +
    ' 枚 / Omitone 世界 ' + v.raw.worldCount + ' 枚（function ' + v.raw.worldsHaveFn + '、id 非空 ' + v.raw.worldsHaveId + '）');
  if (!WAKE && String(v.verdict).indexOf('suspect') >= 0) {
    lines.push('  只想把嫌疑定成事实：加 --wake（多发那一条 ping，仍然不写配置、不导航）。');
  }
  // 只在"环这条路本来可能读得通、只是没现成的扩展页面"时提 --open-popup；
  // no-page / port-down / unreadable 那三格开标签也救不回来，别给现场加没用的动作。
  if (v.raw.extensionPageListed === 0 && !OPEN_POPUP &&
      ['no-page', 'port-down', 'unreadable'].indexOf(v.verdict) < 0) {
    lines.push('  想拿到环本身：现场没有已开着的扩展页面目标，可加 --open-popup（会新开一枚再关掉，属于动现场，先确认）。');
  }
  var err = new Error(lines.join('\n'));
  err.verdict = v.verdict;
  throw err;
}

async function readLogs(quick) {
  var scan = await scanSwTargets(quick);
  var wakeResult = null;
  if (!scan.sws.length && WAKE) {
    // 叫醒那一发由判定层做（它只发一条 ping），叫醒后再扫一轮
    wakeResult = await bridge.probe({ port: PORT, wake: true });
    scan = await scanSwTargets(true);
  }
  var idpick = null;
  if (scan.sws.length) {
    idpick = await pickOurs(scan.sws);
    if (idpick.hit) {
      var r = await cdp(idpick.hit.webSocketDebuggerUrl, 'Runtime.evaluate', {
        expression: READ_EXPR, awaitPromise: true, returnByValue: true
      });
      if (r.exceptionDetails) {
        throw new Error('SW 里求值抛错（那一枚自报 ' + (idpick.hitName || '(空)') + '）: ' +
          ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || '').slice(0, 200) +
          ' —— 逐枚台账 ' + idpick.text);
      }
      var v = (r.result && r.result.value) || {};
      if (!Array.isArray(v.logs)) throw new Error('回来的不是数组：' + JSON.stringify(v).slice(0, 120));
      if (v.keys && v.keys.length !== 1) {
        console.log('⚠️ 存储回来的键有 ' + v.keys.length + ' 个（预期 1 个 runtimeLogs）—— 本工具仍然只用其中那一个');
      }
      return {
        logs: v.logs, swUrl: String(idpick.hit.url || '').slice(0, 60), swName: idpick.hitName,
        swScan: idpick.text, via: 'service-worker', tries: scan.tries
      };
    }
    // ✅ 这一格是本次修的那一处：名单里有 SW 目标，但没有一枚说自己是 Omitone。
    //    旧代码在这里直接连 `sws[0]`，于是别的扩展在场时读回来的是**别家的环**（或一句 TypeError），
    //    而它被打成 `via:'service-worker'` —— 看起来像"这台根本没在刷课"。
    console.log('⚠️ SW 目标有 ' + scan.sws.length + ' 枚，逐枚问过身份：' + idpick.text +
      ' —— 没有一枚自报 Omitone，本次**不去连第 1 枚**。');
  }
  // SW 目标不在列表（或没一枚是我们家的）：先换那一条**读得到的路**，读到了就照常用，只是要把"从哪儿读的"说出口
  var alt = await readRingViaExtensionPage(OPEN_POPUP);
  if (alt) {
    alt.swUrl = '(SW ' + (scan.sws.length ? scan.sws.length + ' 枚但没有一枚自报 Omitone' : '目标不在列表') + '，本次从扩展页面目标读的)';
    alt.tries = scan.tries;
    console.log('⚠️ ' + (scan.sws.length ? 'SW 目标没有一枚是我们家的' : '问不到 SW 目标（重试 ' + scan.tries + ' 轮）') +
      '，本次改从 ' + alt.via + '（自报 ' + (alt.swName || '(空)') + '）读同一个键 runtimeLogs —— 环的内容与 SW 那一路同源，' +
      '但**这不证明后台醒着**（桥的判定见 node tools/field-bridge.js）。');
    return alt;
  }
  throw await whyNoSw(wakeResult, idpick);
}

// 深度、行宽、数组封顶都由共用那份带着；这里只交进行宽这一把尺。
function redact(obj) {
  return LOG_REDACT.redactMeta(obj, { width: WIDTH });
}

function line(item, nowMs) {
  var t = Number(item && item.time) || 0;
  var ageS = t ? Math.max(0, Math.round((nowMs - t) / 1000)) : -1;
  var meta = item && item.meta ? redact(item.meta, 0) : null;
  var json = meta && Object.keys(meta).length ? JSON.stringify(meta) : '';
  // 截断必须自己说出口：一行被切掉一半和"这条日志本来就这么短"在屏幕上长得一模一样。
  var metaText = '';
  if (json) {
    metaText = '  ' + (json.length > WIDTH
      ? json.slice(0, WIDTH) + '…（这条还有 ' + (json.length - WIDTH) + ' 字没打，--width=' + (json.length + 1) + ' 看全）'
      : json);
  }
  return '  +' + (ageS < 0 ? '?' : ageS + 's') + ' [' + String(item.level || 'info') + '] ' +
    String(item.message || '').slice(0, 160) + metaText;
}

// ⚠️ 谓词单独抽出来：--grep / --level 必须同时管住「打印哪几条」和「报哪个数」。
//    原来计数那句拿的是**未过滤**的环尾时间，却在同一行后面挂「（过滤「X」）」
//    —— 四条不同 needle 报出同一个「最新一条距今 22 秒」就是这么来的（AGENTS §2 #22 同族：
//    会误报的读数比没有读数更害人）。
function matchesFilter(x) {
  if (LEVEL && String(x.level || 'info') !== LEVEL) return false;
  if (GREP && String(x.message || '').indexOf(GREP) < 0 && JSON.stringify(x.meta || '').indexOf(GREP) < 0) return false;
  return true;
}

function pick(logs) {
  return logs.filter(matchesFilter).slice(-TAIL);
}

// 散文与 --json 共用的**唯一**一份命中数（队列 #109）。
// ⚠️ 环读不出时交 **-1** 而不是 0：`0` 是一条合法读数（"环里真的一条都没命中"），
//    把"读不出"写成 0 就是替现场凭空多出一条断言，而它的方向是放行（AGENTS §2 #2 / #12）。
function censusOf(allLogs, nowMs) {
  var readable = Array.isArray(allLogs);
  var hit = readable ? allLogs.filter(matchesFilter) : [];
  var newestRaw = hit.length ? Number(hit[hit.length - 1].time) : NaN;
  var canAge = Number.isFinite(newestRaw) && newestRaw > 0 && Number.isFinite(Number(nowMs));
  return {
    ringTotal: readable ? allLogs.length : -1,
    hits: readable ? hit.length : -1,
    echoed: readable ? Math.min(hit.length, TAIL) : -1,
    tail: TAIL,
    // ⚠️ 环读不出时交 `null` 而不是 `false`：`false` 是一句真话（"命中没超过 --tail"），
    //    拿它当"不知道"就是把读不出塌进任何一格（AGENTS §2 #12）。
    truncated: readable ? hit.length > TAIL : null,
    filtered: !!(GREP || LEVEL),
    newestHitAgeS: canAge ? Math.round((Number(nowMs) - newestRaw) / 1000) : -1
  };
}

function filterLabel() {
  return (GREP ? "「" + GREP + "」" : '') + (GREP && LEVEL ? ' + ' : '') + (LEVEL ? 'level=' + LEVEL : '');
}

// ⚠️ 那一行 JSON **故意不含 needle**（`--grep` / `--level` 的字面值不进对象）：
//    于是 `grep -c <needle>` 在它上面数到 0 —— 「工具自己的回显把命中数顶成 N+1」
//    这一族（批次 300 实测 `--grep=tick` 读出 41 而真命中 40）在 JSON 出口上结构性不可能。
//    代价要说清：这一行不自带"筛的是什么"，多发混在一份日志里时要靠调用顺序自己认。
function censusJson(c, extra) {
  var out = {
    ringTotal: c.ringTotal, hits: c.hits, echoed: c.echoed, tail: c.tail,
    truncated: c.truncated, filtered: c.filtered, newestHitAgeS: c.newestHitAgeS
  };
  if (extra) Object.keys(extra).forEach(function (k) { out[k] = extra[k]; });
  return JSON.stringify(out);
}

// 「打印 E/H 条（--tail=N）」这一截**永远**在句子里 —— 原来只在截断时才说，
// 于是"命中 72 条"配上屏幕上 40 行时，读的人只剩两个数可以挑一个错的（#109 的现场起因）。
function censusProseLine(c) {
  var age = c.newestHitAgeS < 0 ? '读不出' : c.newestHitAgeS + ' 秒';
  return '筛选 ' + filterLabel() + '：命中 ' + c.hits + ' 条（环内共 ' + c.ringTotal + ' 条），打印 ' +
    c.echoed + '/' + c.hits + ' 条（--tail=' + c.tail + '）' +
    '，最新命中距今 ' + age +
    (c.truncated ? '；还有 ' + (c.hits - c.echoed) + ' 条没打出来（--tail= 可放宽）' : '');
}

// 把「筛了什么、命中几条、打了/会打几条、最新命中距今多久」当一句话交出去；没筛就不打这行。
// ⚠️ `echoed` 的口径在两个模式里是**同一个数**（按 `--tail` 那一档限出来的条目行数），
//    不被"这一发实际打了多少行"改写 —— 那是另一个量，追日志那一轮由它自己的字段 `fresh` 说
//    （§5「同一件事三个来源必须先收敛成一种写法」：一个字段两种含义必然有人在某一档读错）。
function reportFilter(allLogs, nowMs) {
  var c = censusOf(allLogs, nowMs);
  if (JSON_ONLY) return c;
  if (!c.filtered) return c;
  if (!c.hits) {
    console.log('筛选 ' + filterLabel() + '：命中 0 条（环内共 ' + c.ringTotal + ' 条），打印 0/0 条（--tail=' + c.tail + '）');
    console.log('  ⚠️ 0 条不等于「没发生过」：环只留最后 ' + c.ringTotal + ' 条；' +
      '也可能是 needle 与日志真名不符 —— 先回源码 grep emitRuntimeLog 把原句抄出来，' +
      '且 --grep 是子串不是正则，写成 a|b 恒 0（AGENTS §2 #22）。');
    return c;
  }
  console.log(censusProseLine(c));
  return c;
}

// `--json` 之下所有散文走这一发：标题、警告、条目一律不出屏幕，
// 于是 `JSON.parse(stdout)` 直接吃得下（混一行日志头进去就是批次 297 那族「取最后一行再 parse
// 抓到的是收尾那个 `}`」的反面 —— 那一族死在解析器自己，不是死在被测行为上）。
function say(text) {
  if (!JSON_ONLY) console.log(text);
}

// 环读得到、却像冻住了 —— 这是与"取不到环"**另一格**（notes/field-159-logring-dead.md）：
// 现场量过的形状是页面 `tickEpoch` 照涨、环里零新增，而当时工具只会打印一句"最新一条距今 759 秒"，
// 读的人要么当"这门课刷完了"、要么当"扩展停了"，两种都错。
// 「环冻住」那一格的尺，抽成纯函数：--selftest 要能在不起浏览器的前提下钉住它。
// ⚠️ 用 `>` 而不是 `>=`：地板句自己每 120 秒一发，默认档 180 就是"两拍都没出话"。
function isRingStale(ageS, forced) {
  return forced === true || (Number(ageS) > STALE_S);
}

// 返回值现在是**读数**（`{stale, verdict}`），不再只是打印：
// `--json` 要把桥的判定一起交出去，而打印那半截不许变成唯一出口。
// `verdict` 三格各有名字：`not-probed`（没到问桥的档口）/ 桥答出的那一格 / `bridge-unreadable`。
async function reportStaleRing(ageS, forced) {
  if (!isRingStale(ageS, forced)) return { stale: false, verdict: 'not-probed' };
  say(forced === true
    ? '⚠️ 环是空的 —— 这一格单独问桥，不许读成"没有新日志"。'
    : '⚠️ 环像冻住了：最新一条已 ' + ageS + ' 秒没动（--stale= 改这一档，默认 ' + STALE_S + '）。');
  say('   这一格**不等于没在刷、也不等于刷完了**：页面自己还在 tick 时，缺的是"发了没落地"那一截。');
  try {
    var v = await bridge.probe({ port: PORT, wake: WAKE });
    say('   桥的判定：verdict=' + v.verdict + (v.via ? '（via=' + v.via + '）' : '') +
      (v.final === false ? '（嫌疑，未下终审）' : ''));
    say('     ' + v.note);
    if (v.fix) say('     处置：' + v.fix);
    return { stale: true, verdict: String(v.verdict || 'unreadable') };
  } catch (e) {
    // 问不出桥的读数也要单独占一格，不许因为探针失败就把上面那句"冻住"撤回
    say('     桥问不出去：' + String((e && e.message) || e).slice(0, 120) + ' —— 这一格是读不出，不是"环没事"。');
    return { stale: true, verdict: 'bridge-unreadable' };
  }
}

// 取不到环时的退出码 —— **三格分家**（AGENTS §2 #12：读不出不许塌进"坏了"，也不许塌进"没事"）：
//   1 = 桥断 / 没注入（要人动手；`npm run field-bridge` 同一形也回 1）
//   2 = 读不出（来错页 / CDP 没开 / attach 没成 —— 不能当成"现场没问题"）
//   3 = 工具自己的问题（没 verdict 还失败，别拿它当现场结论）
// ⚠️ 0 永远不出现在这一族：**"没拿到东西"最贵的读法就是"看起来没事"**。
var EXIT_BY_VERDICT = {
  invalidated: 1, 'invalidated-suspect': 1, 'no-world': 1,
  'no-page': 2, unreadable: 2, 'port-down': 2, alive: 2, 'alive-suspect': 2, 'alive-worker-unlisted': 2
};
function exitForError(e) {
  var v = e && e.verdict;
  if (v && EXIT_BY_VERDICT[v] !== undefined) return EXIT_BY_VERDICT[v];
  if (v) return 2;                       // 判定层将来加新格时**默认落"读不出"**，不许落 0/1
  return 3;
}

// 命中数的**唯一出口**：散文一行、JSON 一行，都由同一份 census 渲染（#109）。
// 两个出口各算各的数，就是这一族原本的死法（屏幕上 40 行 vs 自报 72 条，两个都是"真话"）。
function emitCensus(allLogs, nowMs, extra) {
  var c = reportFilter(allLogs, nowMs);
  if (JSON_ONLY) console.log(censusJson(c, extra));
  return c;
}

function main() {
  return (async function () {
    var first = await readLogs();
    // 名字与逐枚台账要一起打：只报 url 的话，下一轮接手的人仍然只能"信那一枚是我们家的"（队列 #132）
    say('SW: ' + (first.swName || '(没自报名字)') + ' @ ' + first.swUrl +
      (first.swScan ? '  [' + first.swScan + ']' : ''));
    say('日志环：共 ' + first.logs.length + ' 条（工具只读 runtimeLogs 这一个键，绝不碰同存储里的其它键）');
    if (!first.logs.length) {
      say('环是空的 —— 这**不是**"没有新日志"：要么刚清过，要么页面那条 `content bridge ready` 压根没送进来。');
      say('后者现在单独一格，去问桥（不猜）：node tools/field-bridge.js' + (WAKE ? ' --wake' : ''));
      var stEmpty = await reportStaleRing(0, true);
      emitCensus(first.logs, Date.now(), {
        ok: true, emptyRing: true,
        stale: stEmpty.stale, bridgeVerdict: stEmpty.verdict,
        swName: first.swName || '', swScan: first.swScan || ''
      });
      say('下一步：node tools/debug-probe.js --port=' + PORT + ' --expr="return {rev:(typeof OMITONE_CODE_REV!==\'undefined\'?OMITONE_CODE_REV:\'(无)\'),app:typeof window._xxtApp}"');
      return;
    }
    var nowMs = Date.now();
    var newest = Number(first.logs[first.logs.length - 1].time) || 0;
    var newestAge = Math.round((nowMs - newest) / 1000);
    say('环内最新一条距今 ' + newestAge + ' 秒（没过滤，整环最后一条）');
    var st = await reportStaleRing(newestAge);
    var picked = pick(first.logs);
    emitCensus(first.logs, nowMs, {
      ok: true, newestAgeS: newestAge, stale: st.stale, bridgeVerdict: st.verdict,
      swName: first.swName || '', swScan: first.swScan || ''
    });
    // ⚠️ `--json` 只交那一行：条目、空行、标题全闭嘴。混着打会让 `JSON.parse(stdout)` 当场死，
    //    而"取最后一行再 parse"是批次 297 记过的另一种死法（抓到的是收尾那个 `}`）。
    if (!JSON_ONLY) {
      console.log('');
      picked.forEach(function (x) { console.log(line(x, nowMs)); });
    }

    if (!WATCH_MS) return;
    var lastTime = newest;
    var until = Date.now() + WATCH_MS * 1000;
    var roundNo = 0;
    say('\n--- 追 ' + WATCH_MS + ' 秒（每 3 秒一轮，只打比 ' + new Date(lastTime).toLocaleTimeString() + ' 更新的）---');
    while (Date.now() < until) {
      await new Promise(function (r) { setTimeout(r, 3000); });
      // ⚠️ 追日志的每一轮走 quick：现场进入"没有 SW 目标"那一形时，5 轮 × 6 秒会让这一发自己变成负载
      var round = await readLogs(true);
      var fresh = round.logs.filter(function (x) { return (Number(x.time) || 0) > lastTime && matchesFilter(x); });
      // 每一轮各交一行**整环口径**的 census（不是只交最后一轮）；本轮新增由 `fresh` 单独说
      emitCensus(round.logs, Date.now(), {
        ok: true, watch: true, round: ++roundNo, fresh: fresh.length
      });
      fresh.forEach(function (x) {
        lastTime = Math.max(lastTime, Number(x.time) || 0);
        if (!JSON_ONLY) console.log(line(x, Date.now()));
      });
    }
    say('--- 追完 ---');
  })().catch(function (e) {
    var code = exitForError(e);
    // --json 的错误路径也交一行结构化读数：环到底有没有拿到、是哪一格 verdict、退出码是几。
    // 拿不到环时 ringTotal/hits 是 **-1**（"读不出"），不是 0（§2 #12 在 JSON 出口那一侧的形状）。
    if (JSON_ONLY) {
      console.log(censusJson(censusOf(null, Date.now()), {
        ok: false, error: String((e && e.message) || e).slice(0, 200),
        verdict: String((e && e.verdict) || 'no-verdict'), exit: code
      }));
    } else {
      console.log('失败: ' + (e && e.message ? e.message : String(e)));
    }
    process.exit(code);
  });
}

// ---------------------------------------------------------------------------
// 逐格对照（--selftest）：纯函数，不起浏览器、不碰现场。每格只在它自己身上红。
// ---------------------------------------------------------------------------
// ⚠️ 这一发是 async：身份那一族（pickOurs）本身是异步的，把它的对照塞进一个"顺手起的 async IIFE"
//    等于让整批格子在总结行打印之后才落账 —— 于是盘上永远读不到那些格，红也红在没人看的地方
//    （AGENTS §5「红 0 条的第一嫌疑人是根本没跑到」的同族）。
async function selftest() {
  var bad = [];
  var cells = 0;
  // ⚠️ 比的是 JSON 形状，不是引用：有两格交回的是数组（token/cookie 同族、阈值 0/负数），
  //    拿 !== 比两个数组**恒红** —— 那正是"会误报的守卫"（AGENTS §5）。
  // ⚠️ 格数**由这一发自己数出来**，不写死：手抄的格数就是批次 142 那一族。
  function eq(label, got, want) {
    cells++;
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      bad.push(label + ' 期望 ' + JSON.stringify(want) + '，实际 ' + JSON.stringify(got));
    }
  }

  // 1. 退出码三格分家 —— 这一族最贵的读法是"看起来没事"
  eq('桥断的退出码', exitForError({ verdict: 'invalidated' }), 1);
  eq('桥断嫌疑也是 1（处置相同：F5）', exitForError({ verdict: 'invalidated-suspect' }), 1);
  eq('没注入是 1', exitForError({ verdict: 'no-world' }), 1);
  eq('来错页是 2（读不出，不当故障也不当没事）', exitForError({ verdict: 'no-page' }), 2);
  eq('CDP 没开是 2', exitForError({ verdict: 'port-down' }), 2);
  eq('attach 没成是 2', exitForError({ verdict: 'unreadable' }), 2);
  eq('没有 verdict 的失败是 3（工具自己的问题）', exitForError(new Error('boom')), 3);
  eq('判定层将来新增的 verdict 默认落"读不出"，不许落 0', exitForError({ verdict: '某一新格' }), 2);
  eq('这一族永远不许回 0', [ 'invalidated', 'no-page', 'alive', 'no-world', 'port-down', 'unreadable' ]
    .map(exitForError).indexOf(0), -1);

  // 2. 兜底那一格：只认**已经开着的扩展页面**，不许把 SW 目标或学习通页面当成它
  var list = [
    { type: 'service_worker', url: 'chrome-extension://aaaa/popup/popup.html', webSocketDebuggerUrl: 'ws://sw' },
    { type: 'page', url: 'https://mooc1.chaoxing.com/x', webSocketDebuggerUrl: 'ws://p' },
    { type: 'page', url: 'chrome-extension://aaaa/popup/popup.html', webSocketDebuggerUrl: 'ws://ext' }
  ];
  eq('拿到的是那枚扩展页面目标（不是 SW、不是课程页）',
    (findExtensionPageTarget(list) || {}).webSocketDebuggerUrl, 'ws://ext');
  eq('只有 SW 目标时兜底路读不出（回 null，不假装读到）',
    findExtensionPageTarget([list[0]]), null);
  eq('列表为空时不许抛（那是"没有这一枚页面"那一格）',
    findExtensionPageTarget([]), null);
  eq('列表读不出（undefined）同样回 null', findExtensionPageTarget(null), null);
  // 2b. 扩展页面**名单**与"名单第 1 枚"是两件事（队列 #132 同族）：读环那一路要拿名单先认身份
  eq('名单只收扩展页面目标（SW 与课程页都不进）',
    extensionPageTargets(list).map(function (t) { return t.webSocketDebuggerUrl; }), ['ws://ext']);
  eq('名单里两枚各留各的（只回第 1 枚就是旧缺陷的形状）',
    extensionPageTargets(list.concat([{ type: 'page', url: 'chrome-extension://bbbb/popup/popup.html', webSocketDebuggerUrl: 'ws://ext2' }]))
      .map(function (t) { return t.webSocketDebuggerUrl; }), ['ws://ext', 'ws://ext2']);

  // 2c. 身份六型各占一格 —— 「没装我们」「不是扩展上下文」「连不上」「没答」是四种事
  eq('名字以 omitone 开头算 ours', identityCell({ found: true, name: 'Omitone-1.3.3', id: 'x' }), 'ours');
  eq('认牌不看大小写', identityCell({ found: true, name: 'OMITONE 测试版', id: 'x' }), 'ours');
  eq('前后有空白仍认得回（交回来的串不是自己打的）', identityCell({ found: true, name: '  omitone  ', id: 'x' }), 'ours');
  eq('边界钉两半：omitoneXyz 算 ours，xomitone 不算', [
    identityCell({ found: true, name: 'omitoneXyz', id: 'x' }),
    identityCell({ found: true, name: 'xomitone', id: 'x' })
  ], ['ours', 'other']);
  eq('名字交得出但是空串算 no-name（不许读成 ours）', identityCell({ found: true, name: '', id: 'x' }), 'no-name');
  eq('压根不是扩展上下文算 no-api', identityCell({ err: 'getManifest is not defined' }), 'no-api');
  eq('答回来不是对象算 no-answer', identityCell({ found: false }), 'no-answer');
  eq('连不上算 attach-error', identityCell({ attach: 'socket hang up' }), 'attach-error');
  eq('压根没有这一发读数（undefined/null）算 attach-error，不许塌进 no-answer',
    [identityCell(null), identityCell(undefined)], ['attach-error', 'attach-error']);

  // 2d. 逐枚问：现场那台 Omitone 排第 4，所以"找到就停"与"数到第几枚"都要读得回来
  var t = function (n) { return { type: 'service_worker', url: 'chrome-extension://' + n + '/background.js', webSocketDebuggerUrl: 'ws://' + n }; };
  var answer = function (map) {
    return async function (tt) {
      var v = map[String(tt.url)];
      if (v === undefined) return { attach: '故意不答' };
      if (v === 'throw') throw new Error('这一枚问的时候抛了');
      return v;
    };
  };
  var four = [t('aa'), t('bb'), t('cc'), t('dd')];
  var r1 = await pickOurs(four, { ask: answer({
    'chrome-extension://aa/background.js': { found: true, name: 'Microsoft Copilot', id: 'aa' },
    'chrome-extension://bb/background.js': { err: 'no runtime' },
    'chrome-extension://cc/background.js': { found: true, name: '', id: 'cc' },
    'chrome-extension://dd/background.js': { found: true, name: 'Omitone-1.3.3', id: 'dd' }
  }) });
  eq('四枚里第 4 枚才是我们家的，连的就是那一枚', r1.hit, four[3]);
  eq('自报名字要一起交回（只交 url 等于下一轮还得信人）', r1.hitName, 'Omitone-1.3.3');
  eq('逐枚台账数到 4 枚', [r1.asked, r1.total], [4, 4]);
  eq('一句话里要说清"扫了几枚 / 各是什么型"', r1.text,
    '扫了 4 / 4 枚（no-api:1 no-name:1 other:1 ours:1）：1.other(Microsoft Copilot)  2.no-api  3.no-name  4.ours(Omitone-1.3.3)');
  eq('每格的 url 都在台账里（事后能认出连过谁）', r1.ledger.map(function (l) { return l.url; }),
    four.map(function (x) { return x.url; }));

  var r2 = await pickOurs(four, { ask: answer({
    'chrome-extension://aa/background.js': { found: true, name: 'Omitone-1.3.2', id: 'aa' },
    'chrome-extension://bb/background.js': { found: true, name: 'Omitone-1.3.3', id: 'bb' }
  }) });
  eq('找到ours就停：只问 1 枚，第 2 枚不该被问（每枚都要联网）', [r2.asked, r2.hitName], [1, 'Omitone-1.3.2']);

  var r3 = await pickOurs(four, { ask: answer({
    'chrome-extension://aa/background.js': { found: true, name: 'Some Other Ext', id: 'aa' },
    'chrome-extension://bb/background.js': { attach: '连不上' },
    'chrome-extension://cc/background.js': { found: false },
    'chrome-extension://dd/background.js': { found: true, name: 'Another', id: 'dd' }
  }) });
  eq('名单里没有我们家那一枚时 hit 必须是 null（调用方从此没资格连任何一枚）', r3.hit, null);
  eq('没有ours时也要把每一枚说出口（旧代码在这里读的是"没 SW"）', r3.text,
    '扫了 4 / 4 枚（attach-error:1 no-answer:1 other:2）：1.other(Some Other Ext)  2.attach-error  3.no-answer  4.other(Another)');

  // 这一发钉的是「自己按 id 新开的那枚弹窗自报了别家的名字」那一格（现场唯一够得着的形状）：
  // 名单只有 1 枚、id 恰好对上、名字不含 brand → hit 必须是 null 且台账要说得出「扫了 1 / 1 枚」。
  var r4 = await pickOurs([t('dd')], { id: 'dd', ask: answer({
    'chrome-extension://dd/background.js': { found: true, name: 'NotOurs', id: 'dd' }
  }) });
  eq('⚠️ id 对上了但名字不是我们家的，永远不许升成 ours（升了就留下假证据）',
    [r4.hit, r4.ledger[0].cell, r4.ledger[0].idMatch], [null, 'other', true]);
  eq('那一格仍要把"id 对上了"打出来（台账要能看出差在哪一维）', r4.text,
    '扫了 1 / 1 枚（other:1）：1.other(NotOurs)+id');

  var r5 = await pickOurs([], { ask: answer({}) });
  eq('空名单：hit 为 null 且句子说得出原因（不许打"扫了 0 枚（）："这种半截话）',
    [r5.hit, r5.asked, r5.text], [null, 0, '扫了 0 / 0 枚：名单是空的']);

  var r6 = await pickOurs([t('aa'), t('bb')], { ask: answer({
    'chrome-extension://aa/background.js': 'throw',
    'chrome-extension://bb/background.js': { found: true, name: 'Omitone-1.3.3', id: 'bb' }
  }) });
  eq('一枚问的时候抛了记成 attach-error 并**继续问下一枚**（不许把别枚一起跳过）',
    [r6.asked, r6.hitName], [2, 'Omitone-1.3.3']);


  // 3. 掩码：真源在 `libs/log-redact.js`，键名与**值形状**两把尺各占一格（队列 #210）
  eq('apiKey 这个键的值整个打掉', JSON.stringify(redact({ apiKey: 'sk-live-123', qid: '9' })),
    JSON.stringify({ apiKey: LOG_REDACT.MASKED, qid: '9' }));
  eq('token / cookie 同族', [redact({ token: 't' }).token, redact({ Cookie: 'c' }).Cookie],
    [LOG_REDACT.MASKED, LOG_REDACT.MASKED]);
  eq('普通键不许打掉（打掉就等于取证看不见）', redact({ answer: 'A' }).answer, 'A');
  // 只按键名掩 = `{url:"…?key=<KEY>"}` 过闸。这一格是本轮新增的那半截尺。
  eq('值里的 ?key= 也要打掉（键名是 url，键名那把尺量不到）',
    redact({ url: 'https://generativelanguage.googleapis.com/v1beta/models?key=AIzaSyDEADBEEF' }).url
      .indexOf('AIzaSyDEADBEEF'), -1);
  eq('打掉之后仍要说得出是哪一发（留住 ?key= 这一形状）',
    /\?key=\(/.test(redact({ url: 'https://x/v1/models?key=AIzaSyDEADBEEF' }).url), true);
  eq('认不出的凭据参数名整段打掉（宁可少说，不可多说）',
    redact({ url: 'https://x/?authToken=zzz111222' }).url, LOG_REDACT.SUSPECT);
  eq('认得出的连写名也掩得住，且留住形状（apiKey 掩成 api_key）',
    redact({ url: 'https://x/?apiKey=zzz111222' }).url, 'https://x/?apiKey=' + LOG_REDACT.MASKED);
  eq('已掩过的形状不许被头一族改写成冒号（二段重打）',
    redact({ url: 'https://x/?x-api-key=zzz111222' }).url, 'https://x/?x-api-key=' + LOG_REDACT.MASKED);
  eq('学习页那些参数不许误伤（chapterId/courseid/clazzid/cpi/enc 全得留）', (function () {
    var u = 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=916003690' +
      '&courseId=926158933&clazzid=881245&cpi=94120681&enc=3ab5f9';
    return redact({ href: u }).href === u;
  })(), true);
  eq('深度闸的两侧各钉一格（边界由共用那份带，不在这边重打数）', [
    LOG_REDACT.maxDepthFromWidth(LOG_REDACT.WIDE_WIDTH),
    LOG_REDACT.maxDepthFromWidth(LOG_REDACT.WIDE_WIDTH + 1)
  ], [LOG_REDACT.DEPTH_NORMAL, LOG_REDACT.DEPTH_WIDE]);

  // 4. 截断必须自己说出口（否则"被切一半"与"本来就这么短"同形）
  var wide = WIDTH; WIDTH = 40;
  var s = line({ time: Date.now(), level: 'info', message: 'x', meta: { a: 'y'.repeat(60) } }, Date.now());
  WIDTH = wide;
  eq('截断那一句要说还剩多少字没打 + 怎么看全', /还有 (\d+) 字没打，--width=(\d+) 看全/.test(s), true);

  // 5. --stale 的 NaN 卫生：非数字必须落回默认，`age > NaN` 恒 false 会把这一闸静默取消
  eq('非数字落回默认', safeNum('abc', 180), 180);
  eq('0 与负数不许当阈值（那等于关掉这一格）', [safeNum('0', 180), safeNum('-5', 180)], [180, 180]);
  eq('正常数照收', safeNum('60', 180), 60);
  var keepStale = STALE_S; STALE_S = 180;
  eq('179 秒不算冻住（地板句每 120 秒一发）', isRingStale(179), false);
  eq('181 秒算冻住', isRingStale(181), true);
  eq('空环 forced 单独走这一格（不看秒数）', isRingStale(0, true), true);
  STALE_S = keepStale;

  // 6. 命中数是一个读回来的数，两个出口共用（队列 #109）
  //    ⚠️ 每格只在它自己身上红：`--tail` 那一档、needle 自计数、"读不出"那一格，各钉各的。
  var keepTail = TAIL, keepGrep = GREP, keepLevel = LEVEL, keepJson = JSON_ONLY;
  var NOW = 1000000000000;
  function mkRing(n) {
    var arr = [];
    for (var i = 0; i < n; i++) arr.push({ time: NOW - (n - i) * 1000, level: 'info', message: 'tick ' + i, meta: {} });
    return arr;
  }
  function capture(fn) {
    var keep = console.log, out = [];
    console.log = function (t) { out.push(String(t)); };
    try { fn(); } finally { console.log = keep; }
    return out;
  }
  var ring5 = mkRing(5);
  TAIL = 40; GREP = ''; LEVEL = ''; JSON_ONLY = false;
  var cAll = censusOf(ring5, NOW);
  eq('没筛选时 hits 就是整环条数（不是 0，也不是"没筛=不知道"）',
    [cAll.ringTotal, cAll.hits, cAll.filtered], [5, 5, false]);
  eq('没截断那一档 echoed = hits（这一档原本散文一个字都不说）',
    [cAll.echoed, cAll.truncated], [5, false]);
  eq('最新命中距今要真算（这一环最后一条差 1 秒，不是 -1 也不是拍的 0）', cAll.newestHitAgeS, 1);

  TAIL = 2;
  var cCut = censusOf(ring5, NOW);
  eq('--tail=2 时打印 2/5 并承认截断', [cCut.echoed, cCut.hits, cCut.truncated], [2, 5, true]);
  // ⚠️ 散文那两格必须**真的在筛**才打得出句子：没筛时 reportFilter 直接早退（"没筛就不打这行"），
  //    拿它当"尺坏了"的读数是一次假红（AGENTS §5「红 0 条的第一嫌疑人是根本没跑到」）。
  GREP = 'tick';
  // 散文与 JSON 必须同源：把两边都渲染一次，比的是**同一组数**（各算各的是这一族的原始死法）
  var proseCut = capture(function () { reportFilter(ring5, NOW); }).join('\n');
  var mCut = proseCut.match(/打印 (\d+)\/(\d+) 条（--tail=(\d+)）/);
  var jCut = JSON.parse(censusJson(cCut));
  eq('散文那一行永远带「打印 E/H 条（--tail=N）」（截断档）',
    mCut && [Number(mCut[1]), Number(mCut[2]), Number(mCut[3])], [2, 5, 2]);
  eq('同一发散文与 JSON 的 hits/echoed/tail 逐格对上',
    [jCut.hits, jCut.echoed, jCut.tail, jCut.ringTotal], [5, 2, 2, 5]);
  eq('截断那句要说还剩几条没打', proseCut.indexOf('还有 3 条没打出来') >= 0, true);
  TAIL = 40;
  var proseFull = capture(function () { reportFilter(ring5, NOW); }).join('\n');
  eq('没截断的那一档同样带「打印 5/5 条」', /打印 5\/5 条（--tail=40）/.test(proseFull), true);
  eq('没截断时不许凭空说"还有 N 条没打出来"', proseFull.indexOf('没打出来'), -1);

  // needle 自计数那一族：批次 300 实测 `--grep=tick` 被工具自己的回显顶成 41（真命中 40）
  var jNeedle = censusJson(censusOf(ring5, NOW));
  eq('--json 那一行不含 needle（`grep -c tick` 在它上面恒 0）', jNeedle.indexOf('tick'), -1);
  eq('也不把 needle 换个键名再塞回去（`grepFields` 那族同规矩）', jNeedle.indexOf('"grep"'), -1);
  eq('去掉回显自计数之后，仍能判断"当时确实筛过"', JSON.parse(jNeedle).filtered, true);
  GREP = 'never-响的-string';
  var cZero = censusOf(ring5, NOW);
  eq('命中 0 条是合法读数（与"读不出"的 -1 分得开）', [cZero.hits, cZero.newestHitAgeS], [0, -1]);
  eq('命中 0 时散文仍报 0/0 并留"0 条不等于没发生过"（地板句不许被新出口顶掉）',
    (function () { var p = capture(function () { reportFilter(ring5, NOW); }).join('\n');
      // ⚠️ 名字里的清单要逐条有谓词（AGENTS §5「断言名字里的清单要和谓词一一对应」）：
      //    「仍报 0/0」这一半先前没钉，只在闸门扫源码时钉 —— 现场那句改回「tail=」时工具自己不会响。
      return [p.indexOf('命中 0 条') >= 0, p.indexOf('打印 0/0 条（--tail=') >= 0, p.indexOf('0 条不等于') >= 0]; })(),
    [true, true, true]);

  var cBad = censusOf(null, NOW);
  eq('环读不出时 ringTotal/hits/echoed 各交 -1（不许塌进 0）',
    [cBad.ringTotal, cBad.hits, cBad.echoed], [-1, -1, -1]);
  eq('环读不出时 truncated 交 null，不是"没截断"那句真话', cBad.truncated, null);
  // ⚠️ 这一族必须**先把筛子换回真会命中的那个**：`censusOf` 读的是模块态 `GREP`，
  //    上面刚把 needle 换成永不响的串，直接造环会得到 `hits:0` —— 看着像"时间读不出把整行作废了"，
  //    真相是上一格的 needle 还挂着（§5「红 0 条的第一嫌疑人是根本没跑到」，这里是"红在错的因上"）。
  GREP = 'tick';
  var cNoTime = censusOf([{ level: 'info', message: 'tick x' }], NOW);
  eq('命中在场但时间读不出时 newestHitAgeS 单独占 -1 这一格', cNoTime.newestHitAgeS, -1);
  eq('时间读不出那一格仍要说"命中几条"（不是整行作废）', cNoTime.hits, 1);
  eq('散文在时间读不出时说"距今 读不出"，不编一个秒数',
    (function () { LEVEL = '';
      return capture(function () { reportFilter([{ level: 'info', message: 'tick x' }], NOW); }).join('\n'); })()
      .indexOf('最新命中距今 读不出') >= 0, true);

  // --json 的对外形状：只有一行、parse 得出来、桥那一格跟着走
  GREP = 'tick'; LEVEL = ''; TAIL = 40; JSON_ONLY = true;
  var outJson = capture(function () { emitCensus(ring5, NOW, { ok: true, stale: true, bridgeVerdict: 'invalidated' }); });
  eq('--json 只交一行（标题/空行/条目全闭嘴）', outJson.length, 1);
  eq('那一行 parse 得出来（不许混进日志头）', (function () {
    try { return !!JSON.parse(outJson[0]).hits; } catch (e) { return false; } })(), true);
  eq('冻住与桥的判定随 census 一起交（读数不再只有打印这一个出口）',
    [JSON.parse(outJson[0]).stale, JSON.parse(outJson[0]).bridgeVerdict], [true, 'invalidated']);
  JSON_ONLY = false;
  var outProse = capture(function () { emitCensus(ring5, NOW, { ok: true }); });
  eq('散文模式下 emitCensus 不许多吐一行 JSON', outProse.some(function (l) { return /^\{/.test(l); }), false);
  eq('say 在 --json 下静音（标题行不能让脚本自己 parse 死）', (function () {
    JSON_ONLY = true; var o = capture(function () { say('SW: xxx'); }); JSON_ONLY = keepJson; return o.length; })(), 0);
  TAIL = keepTail; GREP = keepGrep; LEVEL = keepLevel; JSON_ONLY = keepJson;

  console.log('读环侧逐格对照：' + cells +
    ' 格（退出码分家 / 兜底选目标 / 敏感键屏蔽 / 截断自证 / 阈值卫生 / 命中数两个出口同源 / 连之前先认牌）');
  console.log('对照格数: ' + cells);
  if (bad.length) {
    console.log('自检：' + (cells - bad.length) + ' / ' + cells + ' 格通过 —— 以下 ' + bad.length + ' 条：');
    bad.forEach(function (b) { console.log('  [FAIL] ' + b); });
    return 1;
  }
  console.log('自检：' + cells + ' / ' + cells + ' 格通过');
  return 0;
}

if (require.main === module) {
  if (process.argv.indexOf('--selftest') !== -1) {
    // ⚠️ selftest 现在是 async（身份那一族的对照要 await 逐枚问），所以必须等它落账再交退出码。
    //    直接把 Promise 交给 exitCode 那一发实测当场抛 `ERR_INVALID_ARG_TYPE: The "code" argument
    //    must be of type number. Received an instance of Promise` —— 也就是**一条对照都不打印**、只留一屏栈，
    //    而栈看着像"工具坏了"，不像"身份那一格没测"（AGENTS §2 #12「读不出」不许冒充任何一格）。
    //    这一轮不接住 rejection，就等于把"自检跑不起来"读成"自检没红"。
    Promise.resolve().then(function () { return selftest(); }).then(function (code) {
      process.exitCode = code;
    }, function (err) {
      console.log('自检中途抛出（这一轮不算证过）: ' + String((err && err.stack) || err));
      process.exitCode = 1;
    });
  } else main();
}

// ⚠️ censusOf / censusJson 现在**对外可见**（队列 #109）：`tools/check.js` 第 37 项要拿同一把尺
//    自证「--json 那一行确实不含 needle」。让闸门**自己再写一份解析**去数命中，等于把这条断言
//    建在闸门对 needle 的猜测上 —— 生产改了字段名，闸门只会红成「读不出」，说不出谁动了。
//    导出不等于放宽：check.js 只许用它们**造读数**，不许反过来改 `GREP` / `LEVEL` 这两个模块态。
module.exports = { exitForError: exitForError, EXIT_BY_VERDICT: EXIT_BY_VERDICT,
  findExtensionPageTarget: findExtensionPageTarget, isRingStale: isRingStale, safeNum: safeNum,
  censusOf: censusOf, censusJson: censusJson, selftest: selftest, whyNoSw: whyNoSw,
  // 批次 323 起 `scanSwTargets` 也对外可见：「SW 目标进没进列表」那一手的双 URL + 5 轮 × 6 秒
  // 重试口径**只许有一份定义**（AGENTS §2 #23）。新工具 `tools/sw-loaded-rev.js` 要问同一句，
  // 自己再写一遍就等着两边各自漂移 —— 一边说"目标在"、一边说"问不到"。
  scanSwTargets: scanSwTargets,
  // 队列 #132 起这三样也对外可见：**「那一枚是不是我们家的」只能有一套问法**（AGENTS §2 #23 同一族）。
  // 现场有两枚 SW 目标时，`sws[0]` 读回来的可能是别家的环，而它被打成 `via:'service-worker'` ——
  // 任何要连现场目标的新工具都必须走 pickOurs，不许自己再写一份「取名单第 1 枚」。
  pickOurs: pickOurs, identityCell: identityCell, extensionPageTargets: extensionPageTargets,
  // 品牌串也一起交出去：`tools/sw-loaded-rev.js` 要说「没有一枚自报 Omitone」这句话，
  // 自己再抄一份 `omitone` 字面量 = 同一件事两种口径（§2 #23）。**认牌的规则仍在 identityCell 里**，
  // 这里交出去只为了把那句话拼对，不许拿它自己再判一次 ours／other。
  BRAND: BRAND };


