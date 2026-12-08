/**
 * 问一句现场那台浏览器里**跑着的** `background.js` 是哪一份 —— 只读，不写、不跳、不重载。
 *
 *   node tools/sw-loaded-rev.js                  // 默认端口 9334
 *   node tools/sw-loaded-rev.js --port=9334 --json
 *   node tools/sw-loaded-rev.js --selftest       // 纯内存：不连浏览器、不碰磁盘、不读令牌
 *
 * ## 为什么单独要有这一把尺（批次 323 / 队列 #123）
 *
 * AGENTS §7.7 原先把「跑着的那份 == 磁盘那份」交给两格已有读数：
 * ① `sha256(服务到的 background.js) == sha256(磁盘那份)`，② `ping.startedAt >= background.js 的 mtime`。
 * 队列 #123 现场把这两格**都量到了"对"**，而跑着的那一份仍旧是旧的：
 * 现场加载的是 59470 字符 / sha `a3e5d410c2bab02b`，磁盘是 63517 字符 / sha `f2c85b9a19cd5d23`
 * （mtime 2026-12-03 20:59:43），磁盘上那 42 行 `same_course_exam` 一族**逐行读不回**正在跑的那份
 * （取证 `.workbuddy/swdump123-1fd1c8df.log`）。后果不是"少一次日志"，是后台对这条消息
 * 只会回 `unknown_message`，而页面那一侧把它说成"这一门读不出" —— 排查整条链都被指错方向。
 *
 * 两格已有读数证的都是**「服务到的字节」**：`fetch(chrome.runtime.getURL(...))` 走的是磁盘读取，
 * 它永远答不出**「已经跑在 V8 里的那份」**。所以这里换一条能答的路：CDP 的 `Debugger` 域
 * 直接交回**当前脚本的源码**（`Debugger.scriptParsed` 给清单 → `Debugger.getScriptSource` 给正文），
 * 那是"跑着的那一份"唯一读得回来的出口。
 *
 * ## 八格，不许压成"新/旧"两态（AGENTS §2 #12）
 *
 * | 那一格 | 说的是什么事 | 出口码 |
 * | --- | --- | --- |
 * | `match` | **已认到我们那枚 SW**，且归一换行后与磁盘逐字相同 | 0 |
 * | `stale` | 不一样 —— 并且**当场说清差在哪个方向**：磁盘少了 N 行真代码 / 跑着的多了 M 行 | 1 |
 * | `no-target` | 端口通，但问不到扩展的 service_worker 目标 —— **不等于扩展坏了**（MV3 空闲约 30 秒就回收，那一格由判定层说） | 2 |
 * | `not-ours` | 有 SW 目标，可名单里**没有一枚自报 Omitone**（全是别家扩展的后台）—— 不附着、不比对 | 2 |
 * | `id-unknown` | 名单里有目标，但身份问不出（名字交不出来／压根不是扩展上下文／连不上）—— 同上，不比对 | 2 |
 * | `id-unasked` | 这一轮**没问身份这一维**（调用方没交 `identity`）—— 没有身份就没资格比字节 | 2 |
 * | `no-script` | 已认到家并附着上了，可 `Debugger` 没解析出 `background.js`（SW 刚醒还没解析完） | 2 |
 * | `unreadable` | 磁盘读不出、端口连不上、CDP 报错或超时 | 2 |
 *
 * ⚠️ 只有 `stale` 走 1（"要动手"：去 `edge://extensions` 重载扩展 + F5 学习页，AGENTS §3.3），
 * 其余七格一律走 2（"别动手"，先问尺问对人没有）—— 把"读不出"压进 1 就是让人去重装扩展治一次网络抖动。
 *
 * ## 比之前先认家：文件名不是身份（批次 331 / 队列 #133）
 *
 * 上一版 `askLoaded()` 是「逐个试每一枚 SW，谁解析出 `background.js` 就拿谁」，而**微软自带扩展的
 * 后台文件也叫 `background.js`** —— 现场那台（CDP 9334）一次量到 4 枚扩展 SW，Omitone 排第 4
 * （取证 `.workbuddy/swid-132-1fd1c8df.json`，批次 330）。于是有两个死法，都跟"现场是旧的"长得一样：
 * ① 拿别家的正文与磁盘比 → 必然 `stale`，还会把 `absent` 印成一屏"缺的修复"；
 * ② 别家恰好也有一份同名字节相同的 `background.js` → 打印 `match`，而**我们那枚根本没被问过**。
 * 正解与 `tools/field-logs.js` 同一把尺（§2 #23 只许一份定义）：**先 `pickOurs()` 读
 * `chrome.runtime.getManifest().name`、大小写不敏感认 omitone 前缀**，认到了才附着、才比对；
 * `pickBackground()` 那一手从此只在**已认家的 SW 内部**挑脚本，不再充当身份。
 *
 * ⚠️ **字节数与字符数永不互比**（§7.7 实测踩过：同一份 `background.js` 现场读出 **34819 字符**、
 * 磁盘 **41910 字节**，摘要逐字相同）。这里两个数各占一格打印，判据只看**归一换行后的摘要**。
 *
 * ⚠️ 比的是**本工作树**那一份。现场装的是别处的解压目录时，`stale` 只证"两者不同"，
 * 谁新谁旧由 `absentReal` / `extraOnly` 那两格与 mtime 一起说 —— 不许只拿摘要不同就宣布"现场是旧的"。
 */

var fs = require('fs');
var path = require('path');
var crypto = require('crypto');

// 复用「问得到 SW 目标」那一手的双 URL + 重试口径（真源在本仓库 `field-logs.js`）：
// 自己再写一遍，就等于让"目标在不在"这件事有两种问法（§2 #23）。
var logs = require('./field-logs.js');

var ROOT = path.resolve(__dirname, '..');
var TARGET_FILE = 'background.js';

function arg(name, fallback) {
  var hit = process.argv.find(function (a) {
    return a.indexOf('--' + name + '=') === 0;
  });
  return hit ? hit.slice(('--' + name + '=').length) : fallback;
}

var PORT = Number(arg('port', process.env.OMITONE_DEBUG_PORT || 9334));
var WAIT_MS = Number(arg('wait', 1500));
var AS_JSON = process.argv.indexOf('--json') !== -1;
var SAMPLES = Number(arg('samples', 4));

/* ------------------------------------------------------------------ 纯函数层
   判据都写在这里（不碰磁盘、不碰 CDP），`--selftest` 才能在不连浏览器的并发轮里真跑到它们。 */

// 换行归一：只把 CRLF 折成 LF。
// ⚠️ 不许写成 split('\r').join('\n') —— 那会把每个 \r\n 变成**两个**换行（AGENTS §5 批次 311 实测），
//    于是"与磁盘比"在任何 CRLF 文件上恒说不一致，报出来像"现场是旧的"。
function normalize(text) {
  return String(text).replace(/\r\n/g, '\n');
}

function sha256(text) {
  return crypto.createHash('sha256').update(Buffer.from(String(text), 'utf8')).digest('hex');
}

// 「这一行算不算真代码」：剥掉空行与注释行。
// 口径与 AGENTS §5「静态 grep 方法体时，注释也照样进证据」一致 —— 落进结论的只能是代码。
// ⚠️ 判块注释开头**不许写那个两字符字面量**：`tools/check.js` 第 37 项拿 `stripComments()` 扫本文件，
// 那个函数按「块注释开符 → 最近一个闭符」配对 —— 字面量里的假开符会把 100 到 166 行整段抹成空格，
// 于是 `classify()` 里的身份闸门对尺变成「看不见」（批次 331 / 队列 #133 反向验证 K9 实测：
// 把品牌串抄进本工具，check.js 红 0 条 —— 红 0 条的成因是根本没读到那一行，不是断言抓不住）。
function isCodeLine(line) {
  var t = String(line).trim();
  if (!t) return false;
  if (t.indexOf('//') === 0) return false;
  if (/^\/\*/.test(t)) return false;
  if (t.indexOf('*') === 0) return false;
  return true;
}

function codeLineSet(text) {
  var out = {};
  normalize(text).split('\n').forEach(function (l) {
    var t = l.trim();
    if (isCodeLine(t)) out[t] = (out[t] || 0) + 1;
  });
  return out;
}

// 双向差分：磁盘有而跑着的没有（=现场缺的修复），跑着的有而磁盘没有（=现场那份更旧或来自别处）。
// 只数**不同方向**，不数同一行重复了几次：同一句话在两份里出现次数不同不是"版本不同"的判据。
function diffLines(diskText, loadedText) {
  var disk = codeLineSet(diskText);
  var loaded = codeLineSet(loadedText);
  var absent = [];
  var extra = [];
  Object.keys(disk).forEach(function (k) { if (!loaded[k]) absent.push(k); });
  Object.keys(loaded).forEach(function (k) { if (!disk[k]) extra.push(k); });
  return { absent: absent, extra: extra };
}

// 判据入口：把"读到什么"交成一格读数。**任何一格都不许塌进另一格**，所以缺什么就说缺什么。
// 顺序即资格：磁盘 → 端口 → 有没有目标 → **是不是我们那枚** → 拿没拿到正文 → 才轮到比字节。
function classify(facts) {
  if (!facts || facts.diskText === null || facts.diskText === undefined) {
    return { cell: 'unreadable', exit: 2, note: '磁盘那份 ' + TARGET_FILE + ' 读不出' };
  }
  if (facts.ioError) {
    return { cell: 'unreadable', exit: 2, note: '问不到 CDP：' + facts.ioError };
  }
  if (!facts.swFound) {
    return { cell: 'no-target', exit: 2, note: '端口 ' + PORT + ' 上问不到扩展的 service_worker 目标' };
  }
  // ⚠️ 这一道闸排在"拿没拿到正文"**之前**：拿的是别家 SW 里的 `background.js` 时，
  //    正文越"齐全"越危险 —— 那会打印成一句自洽的 `stale`（甚至 `match`），而我们从没问过自己那枚。
  if (facts.identity === 'not-ours') {
    return { cell: 'not-ours', exit: 2,
      note: '名单里 ' + (facts.idAsked === undefined ? '?' : facts.idAsked) + ' 枚 SW 没有一枚自报 ' + logs.BRAND +
        '（全是别家扩展的后台）—— 不附着、不比对' };
  }
  if (facts.identity === 'unknown') {
    return { cell: 'id-unknown', exit: 2,
      note: '身份问不出（名字交不出来／不是扩展上下文／连不上）—— 没有身份就没资格比字节' +
        (facts.idError ? '：' + facts.idError : '') };
  }
  if (facts.identity !== 'ours') {
    return { cell: 'id-unasked', exit: 2,
      note: '本轮没问身份这一维 —— 「没问」不等于「问过了且是我们的」，更不等于「没差异」' };
  }
  if (!facts.source) {
    return { cell: facts.attachError ? 'unreadable' : 'no-script', exit: 2,
      note: facts.attachError ? '附着/取值失败：' + facts.attachError
        : '已认到我们那枚 SW，可 Debugger 没解析出 ' + TARGET_FILE };
  }
  var same = sha256(normalize(facts.diskText)) === sha256(normalize(facts.source));
  if (same) return { cell: 'match', exit: 0, note: '跑着的那份与本工作树逐字相同（归一换行后比摘要）' };
  var d = diffLines(facts.diskText, facts.source);
  return { cell: 'stale', exit: 1, absent: d.absent, extra: d.extra,
    note: '不一样：磁盘缺 ' + d.absent.length + ' 行读不回来，跑着的那份另有 ' + d.extra.length + ' 行磁盘没有' };
}

/* ------------------------------------------------------------------ I/O 层 */

function readDisk() {
  try {
    var p = path.join(ROOT, TARGET_FILE);
    var stat = fs.statSync(p);
    return { text: fs.readFileSync(p, 'utf8'), bytes: fs.statSync(p).size,
      mtime: new Date(stat.mtime).toISOString(), error: '' };
  } catch (e) {
    return { text: null, bytes: -1, mtime: '', error: String((e && e.message) || e) };
  }
}

// 一条 WebSocket 上既发命令又收事件 —— `field-logs.js` 的 `cdp()` 是"一发一收就关"，
// 结构性收不到 `Debugger.scriptParsed`（那是 enable 之后**陆续推过来**的事件），所以这里自带一台。
function cdpSession(wsUrl, timeoutMs, body) {
  return new Promise(function (resolve, reject) {
    var ws;
    try { ws = new WebSocket(wsUrl); } catch (e) { reject(new Error('WS 起不来：' + e.message)); return; }
    var seq = 0;
    var pending = {};
    var events = [];
    var done = false;
    var timer = setTimeout(function () {
      close();
      reject(new Error('CDP 超时（' + timeoutMs + 'ms）—— SW 可能刚被回收，重试即可'));
    }, timeoutMs);

    function close() {
      try { ws.close(); } catch (e) {}
    }
    function finish(err, val) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      close();
      if (err) reject(err); else resolve(val);
    }
    function send(method, params) {
      return new Promise(function (res, rej) {
        var id = ++seq;
        pending[id] = { res: res, rej: rej };
        ws.send(JSON.stringify({ id: id, method: method, params: params || {} }));
      });
    }
    function sleep(ms) {
      return new Promise(function (r) { setTimeout(r, ms); });
    }

    ws.onmessage = function (ev) {
      var m = null;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!m || typeof m !== 'object') return;
      if (m.id && pending[m.id]) {
        var p = pending[m.id];
        delete pending[m.id];
        if (m.error) p.rej(new Error(String(m.error.message || m.error)));
        else p.res(m.result);
        return;
      }
      if (m.method) events.push({ method: m.method, params: m.params || {} });
    };
    ws.onerror = function () { finish(new Error('WebSocket 握手失败 —— SW 目标可能刚被回收，重试即可')); };
    ws.onopen = function () {
      Promise.resolve()
        .then(function () { return send('Debugger.enable'); })
        .then(function () { return sleep(WAIT_MS); })
        .then(function () { return body({ send: send, events: events, sleep: sleep }); })
        .then(function (val) { return send('Debugger.disable').then(function () { return val; }, function () { return val; }); })
        .then(function (val) { finish(null, val); }, function (e) { finish(e); });
    };
  });
}

// ⚠️ 这一手**只在一枚已经认过家的 SW 内部**挑脚本，永远不充当身份判据。
// 文件名 `background.js` 是名字不是身份：微软自带扩展的后台文件也叫这个名字（批次 331 / 队列 #133）。
function pickBackground(scripts, wantUrlPart) {
  var hits = (scripts || []).filter(function (s) {
    var u = String((s && s.url) || '');
    return u.indexOf(wantUrlPart) >= 0 && /(^|\/)background\.js(\?|$)/.test(u);
  });
  return hits;
}

function askLoaded() {
  return logs.scanSwTargets(false, PORT).then(function (scan) {
    var sws = scan.sws || [];
    if (!sws.length) return { swFound: false, swCount: 0, identity: 'unasked' };
    var out = { swFound: true, swCount: sws.length, scriptTotal: -1,
      swUrls: sws.map(function (t) { return String(t.url || '').slice(0, 90); }) };
    // 先认家：`pickOurs` 逐枚问 `chrome.runtime.getManifest().name`、大小写不敏感认 omitone 前缀，
    // 取第一枚自报我们家的。规则只有一套定义（§2 #23），这里不重写。
    // ⚠️ `hit` 为 null 时**没有资格**附着到名单里任何一枚 —— 「退去连第 1 枚」正是本条缺陷，不是兜底。
    return logs.pickOurs(sws).then(function (idpick) {
      out.idAsked = idpick.asked;
      out.idTotal = idpick.total;
      out.idText = idpick.text;
      out.idName = idpick.hitName || '';
      out.idLedger = idpick.ledger.map(function (l) {
        return l.n + '.' + l.cell + (l.name ? '(' + l.name.slice(0, 22) + ')' : '');
      });
      if (idpick.hit) {
        out.identity = 'ours';
      } else if (idpick.ledger.some(function (l) { return l.cell === 'other'; })) {
        // 问得出名字、只是没有一个是我们家的 —— 这是"现场没装这一份"那一格，不是"问不到"。
        out.identity = 'not-ours';
      } else {
        // 全是 no-name／no-api／no-answer／attach-error：身份本身问不出，别替它宣布"不是我们"。
        out.identity = 'unknown';
      }
      if (!idpick.hit) return out;
      return cdpSession(idpick.hit.webSocketDebuggerUrl, 12000, function (api) {
        var parsed = api.events.filter(function (e) { return e.method === 'Debugger.scriptParsed'; })
          .map(function (e) { return e.params; });
        out.scriptTotal = parsed.length;
        var hits = pickBackground(parsed, 'chrome-extension://');
        if (!hits.length) return null;
        return api.send('Debugger.getScriptSource', { scriptId: hits[0].scriptId }).then(function (r) {
          return { hit: hits[0], source: (r && r.scriptSource) || '' };
        });
      }).then(function (val) {
        if (val && val.hit) {
          out.source = val.source;
          out.scriptId = String(val.hit.scriptId || '');
          out.scriptUrl = String(val.hit.url || '');
        }
        return out;
      }, function (e) {
        // 一枚答不出来只把这一格交出去，**不许**改口去连别枚（那等于把认家整一手白做）。
        out.attachError = String((e && e.message) || e);
        return out;
      });
    }, function (e) {
      // pickOurs 理论上不抛（askIdentity 自带兜底），真抛了也只说明**身份这一维读不出** ——
      // 单独占 `unknown` 一格，绝不许读成"名单里没有我们的"，更不许读成 `stale` 去叫人重装。
      out.identity = 'unknown';
      out.idError = String((e && e.message) || e);
      return out;
    });
  }, function (e) {
    return { ioError: String((e && e.message) || e) };
  });
}

/* ------------------------------------------------------------------ 打印层 */

function fmtBytes(n) {
  return (n >= 0 ? n : '读不出') + ' 字节';
}

function report(res) {
  var v = classify(res);
  var lines = [];
  lines.push('跑着的 ' + TARGET_FILE + '：verdict=' + v.cell + '（exit=' + v.exit + '）');
  // 身份那一行排在字节之前：先说清"这是不是我们家那枚"，再谈比不比得上（批次 331 / 队列 #133）。
  lines.push('  身份：' + (res.identity || 'unasked') + (res.idName ? '（' + res.idName + '）' : '') +
    (typeof res.idAsked === 'number' ? ' 问了 ' + res.idAsked + ' / ' + res.idTotal + ' 枚' : '') +
    (res.idLedger && res.idLedger.length ? ' ｜ ' + res.idLedger.join('  ') : ''));
  lines.push('  磁盘  ' + path.join(ROOT, TARGET_FILE));
  lines.push('    字节 ' + fmtBytes(res.diskBytes) + ' / 字符 ' + (res.diskChars >= 0 ? res.diskChars : '读不出') +
    ' / mtime ' + (res.diskMtime || '读不出') + ' / sha ' + (res.diskSha || '读不出'));
  if (res.source) {
    lines.push('  跑着的（CDP Debugger 读回' + (res.idName ? '自 ' + res.idName : '') + '）');
    lines.push('    字符 ' + res.sourceChars + ' / sha ' + res.sourceSha + ' / scriptId ' + (res.scriptId || '读不出'));
    lines.push('    url ' + (res.scriptUrl || '读不出'));
  } else {
    lines.push('  跑着的（CDP Debugger 读回）：没读到 —— ' + v.note);
  }
  if (v.cell === 'stale') {
    lines.push('  差分（只数真代码行，注释与空行不算证据）：磁盘读不回来 ' + v.absent.length +
      ' 行 / 跑着的另有 ' + v.extra.length + ' 行');
    v.absent.slice(0, SAMPLES).forEach(function (l, i) {
      lines.push('    缺 ' + (i + 1) + ') ' + l.slice(0, 120));
    });
    if (v.absent.length > SAMPLES) lines.push('    …另有 ' + (v.absent.length - SAMPLES) + ' 行（--samples=N 多打几行）');
    lines.push('  下一步：edge://extensions 重新加载这一份扩展，再 F5 学习页（只重载不刷新，旧 content script 仍断着）。');
  }
  if (v.cell === 'no-target') {
    lines.push('  这一格不等于"扩展坏了"：MV3 的后台约 30 秒空闲就被回收。要分「等 / F5 / 重装 / 来错页 / 读不出」→ npm run field-bridge。');
  }
  if (v.cell === 'not-ours') {
    lines.push('  这一格**不许**读成"现场是旧的"：名单里那些 `background.js` 属于别家扩展' +
      '（微软自带扩展的后台文件同名），我们从没问过自己那枚，所以一个字节都没比过。');
    lines.push('  下一步：先看上面那行身份台账是哪几家，再确认这一份扩展装没装／有没有在跑（edge://extensions）。');
  }
  if (v.cell === 'id-unknown') {
    lines.push('  这一格**不等于**「现场没装我们」—— 那是 `not-ours`（问得出名字、只是别家）。身份问不出时，' +
      '拿文件名挑到的正文可能是任何一家的，比对结果没有意义，所以这里拒绝比。');
    lines.push('  下一步：重跑一次（SW 刚被回收时问不出很正常），仍读不出再 npm run field-bridge 分「等 / F5 / 重装 / 来错页 / 读不出」。');
  }
  if (v.cell === 'id-unasked') {
    lines.push('  调用方没交 `identity` —— 「没问」不等于「问过了且是我们的」，更不等于「没差异」。这是用法问题，不是现场问题。');
  }
  if (v.cell === 'no-script') {
    lines.push('  已认到家却没解析出 ' + TARGET_FILE + '：多半是后台刚醒、`Debugger` 还没把脚本推完。重跑一次即可，别去重装扩展。');
  }
  if (res.swCount !== undefined) lines.push('  SW 目标数：' + res.swCount + (res.swUrls && res.swUrls.length ? '（' + res.swUrls.join(' | ') + '）' : ''));
  if (!res.source && typeof res.scriptTotal === 'number' && res.scriptTotal >= 0) {
    lines.push('  已认家那枚 SW 解析到 ' + res.scriptTotal + ' 份脚本，里面没有 ' + TARGET_FILE);
  }
  if (res.diskError) lines.push('  磁盘读数报错：' + res.diskError);
  if (res.ioError) lines.push('  CDP 读数报错：' + res.ioError);
  if (res.attachError) lines.push('  附着/取值报错：' + res.attachError);
  if (res.idError) lines.push('  身份那一发报错：' + res.idError);
  return { lines: lines, v: v };
}

function jsonLine(res) {
  var v = classify(res);
  return JSON.stringify({
    cell: v.cell, exit: v.exit, port: PORT, file: TARGET_FILE,
    swCount: typeof res.swCount === 'number' ? res.swCount : -1,
    // 身份四维：`identity` 是判定用的那一格（ours／not-ours／unknown／unasked），
    // `idAsked`／`idTotal` 读不出时是 -1（§2 #12「不知道」单独占一格，不许塌进 0）。
    identity: res.identity || 'unasked',
    idAsked: typeof res.idAsked === 'number' ? res.idAsked : -1,
    idTotal: typeof res.idTotal === 'number' ? res.idTotal : -1,
    idName: res.idName || '', idLedger: res.idLedger || [], idText: res.idText || '',
    scriptId: res.scriptId || '', scriptUrl: res.scriptUrl || '',
    diskBytes: typeof res.diskBytes === 'number' ? res.diskBytes : -1,
    diskChars: typeof res.diskChars === 'number' ? res.diskChars : -1,
    diskMtime: res.diskMtime || '', diskSha: res.diskSha || '',
    loadedChars: res.source ? res.sourceChars : -1,
    loadedSha: res.source ? res.sourceSha : '',
    absentReal: v.absent ? v.absent.length : (v.cell === 'match' ? 0 : -1),
    extraOnly: v.extra ? v.extra.length : (v.cell === 'match' ? 0 : -1),
    note: v.note,
    diskError: res.diskError || '', ioError: res.ioError || '',
    attachError: res.attachError || '', idError: res.idError || ''
  });
}

function collect() {
  var disk = readDisk();
  var base = {
    diskText: disk.text, diskBytes: disk.bytes, diskMtime: disk.mtime, diskError: disk.error,
    diskChars: disk.text === null ? -1 : normalize(disk.text).length,
    diskSha: disk.text === null ? '' : sha256(normalize(disk.text))
  };
  if (disk.text === null) return Promise.resolve(base);
  return askLoaded().then(function (got) {
    Object.keys(got).forEach(function (k) { base[k] = got[k]; });
    if (got.source) {
      base.sourceChars = normalize(got.source).length;
      base.sourceSha = sha256(normalize(got.source));
    }
    return base;
  });
}

function main() {
  return collect().then(function (res) {
    if (AS_JSON) {
      console.log(jsonLine(res));
      process.exitCode = classify(res).exit;
      return;
    }
    var r = report(res);
    r.lines.forEach(function (l) { console.log(l); });
    process.exitCode = r.v.exit;
  }, function (e) {
    console.log('跑着的 ' + TARGET_FILE + '：verdict=unreadable（exit=2）—— 工具自己出错：' + String((e && e.message) || e));
    process.exitCode = 2;
  });
}

/* ------------------------------------------------------------------ 自证 */

function selftest() {
  var cells = 0;
  var bad = [];
  var DISK = [
    'function a() {',
    '  // 这句是注释，不许进证据',
    '  var same_course_exam = 1;',
    '',
    '  return same_course_exam;',
    '}'
  ].join('\n');

  function say(ok, name, detail) {
    cells++;
    if (ok) console.log('[ok] ' + name);
    else bad.push(name + ' —— ' + detail);
  }

  // 1) 归一换行：同一份内容 CRLF vs LF 必须算同一份（否则本机 core.autocrlf 让这一格恒红）
  var crlf = normalize(DISK).replace(/\n/g, '\r\n');
  say(sha256(normalize(crlf)) === sha256(normalize(DISK)), '①CRLF 与 LF 归一后逐字相同（split 反斜杠-r 那一族会把每行变成两行）',
    '归一摘要不等');

  // 2) 逐字相同 → match / exit 0 / 差分两格都 0
  //    ⚠️ 下面每一格比字节的都带 `identity: 'ours'` —— 批次 331 起「认到家」是比对的前置资格，
  //    没有那一维，classify 交的是 `id-unasked`（见 ⑰），不是 match。
  var m = classify({ diskText: DISK, swFound: true, identity: 'ours', source: DISK });
  say(m.cell === 'match' && m.exit === 0, '②跑着的与磁盘逐字相同 → match 且出口 0（差分恒 0 才算这格有内容）', JSON.stringify(m));

  // 3) 少一行真代码 → stale，且那行被点名
  var loaded3 = normalize(DISK).split('\n').filter(function (l) {
    return l.indexOf('same_course_exam = 1') < 0;
  }).join('\n');
  var s3 = classify({ diskText: DISK, swFound: true, identity: 'ours', source: loaded3 });
  say(s3.cell === 'stale' && s3.exit === 1 && s3.absent.length === 1 &&
    s3.absent[0].indexOf('var same_course_exam = 1;') === 0, '③现场缺真代码那一行 → stale 且点名到行', JSON.stringify(s3));

  // 4) 只差注释/空行 → 仍然 stale（版本确实不同），但 absentReal 必须 0（"行为没少"要说得出口）
  var loaded4 = normalize(DISK).split('\n').filter(function (l) {
    return l.trim().indexOf('// 这句是注释') !== 0;
  }).join('\n');
  var s4 = classify({ diskText: DISK, swFound: true, identity: 'ours', source: loaded4 });
  say(s4.cell === 'stale' && s4.absent.length === 0, '④只差注释时 absentReal 交 0 —— 没这格就分不清"少修复"与"换了注释"', JSON.stringify(s4));

  // 5) 方向要分得开：跑着的那份多一行磁盘没有的 → extra 单独计数（"现场那份来自别处"与"现场是旧的"不是一件事）
  var loaded5 = normalize(DISK) + '\nvar onlyOnField = 1;\n';
  var s5 = classify({ diskText: DISK, swFound: true, identity: 'ours', source: loaded5 });
  say(s5.cell === 'stale' && s5.absent.length === 0 && s5.extra.length === 1, '⑤跑着的那份另有新行 → extra 那一格说话，不许并进 absent', JSON.stringify(s5));

  // 6) 长度相同而内容不同 → 仍然 stale（§7.7 那句"比长度必然得到一句不一致的假话"的反面：长度不能当判据）
  var same6 = normalize(DISK).replace('same_course_exam = 1;', 'same_course_exam = 2;');
  var s6 = classify({ diskText: DISK, swFound: true, identity: 'ours', source: same6 });
  say(s6.cell === 'stale' && normalize(same6).length === normalize(DISK).length,
    '⑥同字符数不同内容 → stale 且长度那格不参与判据', JSON.stringify(s6));

  // 7) 磁盘读不出 → unreadable，不许读成"没跑"或"匹配"
  var u7 = classify({ diskText: null, swFound: true, source: DISK });
  say(u7.cell === 'unreadable' && u7.exit === 2, '⑦磁盘那份读不出 → unreadable/2，不许塌进 match', JSON.stringify(u7));

  // 8) 端口连不上 → unreadable（**不是** no-target：那是"没问到"，不是"问到说没有"）
  var u8 = classify({ diskText: DISK, ioError: 'connect ECONNREFUSED 127.0.0.1:9334' });
  say(u8.cell === 'unreadable' && u8.exit === 2, '⑧端口连不上单独走 unreadable，不与 no-target 同格', JSON.stringify(u8));

  // 9) 端口通而问不到 SW 目标 → no-target/2
  var n9 = classify({ diskText: DISK, swFound: false, swCount: 0 });
  say(n9.cell === 'no-target' && n9.exit === 2, '⑨问不到 SW 目标 → no-target/2（这一格不等于扩展坏了）', JSON.stringify(n9));

  // 10) 附着成功而没解析出那份脚本 → no-script/2
  var n10 = classify({ diskText: DISK, swFound: true, identity: 'ours', source: '', scriptTotal: 12 });
  say(n10.cell === 'no-script' && n10.exit === 2, '⑩附着上却没读到脚本正文 → no-script/2，不与 no-target 同格', JSON.stringify(n10));

  // 11) 附着报错 → unreadable（读不出别冒充"跑的是旧的"）
  var u11 = classify({ diskText: DISK, swFound: true, identity: 'ours', attachError: 'CDP 超时（12000ms）' });
  say(u11.cell === 'unreadable' && u11.exit === 2, '⑪附着/取值报错走 unreadable，不许读成 stale 去叫人重装扩展', JSON.stringify(u11));

  // 12) 注释剥得干净：块注释续行的 `*` 也不算证据
  var d12 = diffLines('/* 头\n * var x = 1;\n */\nreal();\n', 'real();\n');
  say(d12.absent.length === 0, '⑫块注释续行不当成缺失的真代码行（否则注释一改就报"少修复"）', JSON.stringify(d12));

  // 13) 选择器只认 `background.js` 那一枚，别把 SW 里解析到的别的脚本当正文
  var hit13 = pickBackground([
    { scriptId: '1', url: 'chrome-extension://abcdef/service_worker.js' },
    { scriptId: '2', url: 'chrome-extension://abcdef/background.js' },
    { scriptId: '3', url: 'chrome-extension://abcdef/background.js.map' }
  ], 'chrome-extension://');
  say(hit13.length === 1 && hit13[0].scriptId === '2', '⑬脚本清单里只取 background.js 那一枚（.map 与别的名都不算）', JSON.stringify(hit13));

  // 14) JSON 出口那行要吃得下 JSON.parse，且读不出时数是 -1 而不是 0（§2 #12 在机器出口的形状）
  var line = jsonLine({ diskText: null, ioError: 'x' });
  var parsed = null;
  try { parsed = JSON.parse(line); } catch (e) {}
  say(!!parsed && parsed.cell === 'unreadable' && parsed.diskBytes === -1 && parsed.loadedChars === -1,
    '⑭--json 一行可直接 parse，且读不出交 -1（0 会被读成"确认是零字节"）', line.slice(0, 120));

  // 15) 身份 = not-ours 时，**即使盘上已经拿到一份同名字节也不许进比对** —— 这一格就是批次 331 要拦的那件事：
  //     微软自带扩展的后台文件也叫 `background.js`，旧口径把它挑出来一比，
  //     要么打印成一句自洽的 `stale`（甚至 `match`），而我们从没问过自己那枚。
  var s15 = classify({ diskText: DISK, swFound: true, swCount: 2, identity: 'not-ours',
    idAsked: 2, idTotal: 2, source: DISK });
  say(s15.cell === 'not-ours' && s15.exit === 2 && !s15.absent && s15.note.indexOf('2 枚') >= 0 &&
    s15.note.indexOf(logs.BRAND) >= 0,
    '⑮别家的 background.js 永不进比对（交的是 not-ours/2，差分一格都不许有）', JSON.stringify(s15));

  // 16) 身份问不出 → id-unknown 单独一格，并把手上那句报错拼进 note（不许读成「现场没装我们」）
  var s16 = classify({ diskText: DISK, swFound: true, identity: 'unknown', source: DISK, idError: '名字交不出来' });
  say(s16.cell === 'id-unknown' && s16.exit === 2 && s16.note.indexOf('名字交不出来') >= 0,
    '⑯身份问不出走 id-unknown/2 且带上报错原文 —— 与 not-ours（问得出、只是别家）分得开', JSON.stringify(s16));

  // 17) 调用方压根没问身份这一维 → id-unasked（这条同时是②–⑥那几格的反向证人：没问就没有结论）
  var s17 = classify({ diskText: DISK, swFound: true, source: DISK });
  say(s17.cell === 'id-unasked' && s17.exit === 2,
    '⑰没问身份这一维不许塌进 match —— 「没问」既不是「问过了且是我们的」，也不是「没差异」', JSON.stringify(s17));

  // 18) 资格顺序：身份闸排在「拿没拿到正文」之前。别家那枚 + 正文为空时，
  //     若先答 no-script，人就去做「等 SW 醒、重跑一次」，而真话是「这一份压根没认到家」。
  var s18 = classify({ diskText: DISK, swFound: true, identity: 'not-ours', source: '', scriptTotal: 9 });
  say(s18.cell === 'not-ours', '⑱正文为空也不许抢在身份闸前面说话（no-script 会把"认错家"洗成"再等一拍"）', JSON.stringify(s18));

  // 19) 反面证人：`pickBackground` 只按文件名认，别家那份同名脚本它**照样挑得到** ——
  //     所以「挑到脚本」永远不等于「认到家」，身份只能由 classify 那道闸单独回答（文件名从此不当身份）。
  var f20 = pickBackground([{ scriptId: '9', url: 'chrome-extension://aaaa/beforeunload.js' },
    { scriptId: '8', url: 'chrome-extension://bbbb/background.js' }], 'chrome-extension://');
  say(f20.length === 1 && f20[0].scriptId === '8' && s15.cell === 'not-ours',
    '⑲只按文件名挑脚本仍挑得到别家那一枚 → 证明"挑到"不是身份，身份闸必须另有一格', JSON.stringify(f20));

  // 20) 机器出口要把身份那一维交出来；not-ours 时 loadedChars 仍是 -1（没比过就不能有任何读数）
  var p21 = null;
  try { p21 = JSON.parse(jsonLine({ diskText: DISK, swFound: true, swCount: 2, identity: 'not-ours',
    idAsked: 2, idTotal: 2, idName: '', idLedger: ['1.other(edge viewer)', '2.other(microsoft)'] })); } catch (e) {}
  say(!!p21 && p21.cell === 'not-ours' && p21.identity === 'not-ours' && p21.loadedChars === -1 &&
    p21.absentReal === -1 && p21.idAsked === 2 && p21.idLedger.length === 2,
    '⑳--json 交出身份四维，且没比对过时 loadedChars／absentReal 都是 -1（不是 0）', JSON.stringify(p21 && p21.cell));

  // 21) 没问到 SW 时，身份那两枚计数同样是 -1（0 会被读成「确认名单是空的」）
  var p22 = null;
  try { p22 = JSON.parse(jsonLine({ diskText: DISK, swFound: false, swCount: 0 })); } catch (e) {}
  say(!!p22 && p22.cell === 'no-target' && p22.identity === 'unasked' && p22.idAsked === -1 && p22.idTotal === -1,
    '㉑--json 里「没问到」一律 -1 —— 与 ⑨ 那格同规矩，读出不许塌进 0', JSON.stringify(p22 && [p22.identity, p22.idAsked]));

  // 22) 打印层的顺序也是判据：人先读到「这是不是我们家那枚」，才读到比没比上
  var r23 = report({ diskText: DISK, swFound: true, swCount: 2, identity: 'not-ours',
    idAsked: 2, idTotal: 2, idLedger: ['1.other(x)', '2.other(y)'] });
  var iId = -1;
  var iDisk = -1;
  r23.lines.forEach(function (l, i) {
    if (iId < 0 && l.indexOf('  身份：') === 0) iId = i;
    if (iDisk < 0 && l.indexOf('  磁盘') === 0) iDisk = i;
  });
  say(iId >= 0 && iDisk >= 0 && iId < iDisk && r23.lines[iId].indexOf('not-ours') > 0 &&
    r23.lines[iId].indexOf('1.other(x)') > 0,
    '㉒报告里身份那一行排在磁盘读数之前，且把台账（问了 A/T 枚 + 逐格名单）印在同一行', JSON.stringify(r23.lines.slice(iId, iId + 1)));

  console.log('对照格数: ' + cells);
  if (bad.length) {
    bad.forEach(function (b) { console.log('[FAIL] ' + b); });
    console.log('自检：' + (cells - bad.length) + ' / ' + cells + ' 格通过');
    return 1;
  }
  console.log('自检：' + cells + ' / ' + cells + ' 格通过');
  return 0;
}

if (process.argv.indexOf('--selftest') !== -1) {
  process.exitCode = selftest();
} else {
  main();
}

module.exports = { normalize: normalize, sha256: sha256, diffLines: diffLines,
  classify: classify, pickBackground: pickBackground, isCodeLine: isCodeLine, selftest: selftest };
