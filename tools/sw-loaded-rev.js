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
 * ## 五格，不许压成"新/旧"两态（AGENTS §2 #12）
 *
 * | 那一格 | 说的是什么事 | 出口码 |
 * | --- | --- | --- |
 * | `match` | 归一换行后与磁盘逐字相同 | 0 |
 * | `stale` | 不一样 —— 并且**当场说清差在哪个方向**：磁盘少了 N 行真代码 / 跑着的多了 M 行 | 1 |
 * | `no-target` | 端口通，但问不到扩展的 service_worker 目标 —— **不等于扩展坏了**（MV3 空闲约 30 秒就回收，那一格由判定层说） | 2 |
 * | `no-script` | 附着上了，可 `Debugger` 没解析出 `background.js`（SW 刚醒还没解析完 / 那是别的扩展的 SW） | 2 |
 * | `unreadable` | 磁盘读不出、端口连不上、CDP 报错或超时 | 2 |
 *
 * ⚠️ `stale` 走 1（"要动手"：去 `edge://extensions` 重载扩展 + F5 学习页，AGENTS §3.3），
 * 后三格一律走 2（"别动手"，先问尺问对人没有）—— 把"读不出"压进 1 就是让人去重装扩展治一次网络抖动。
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
function isCodeLine(line) {
  var t = String(line).trim();
  if (!t) return false;
  if (t.indexOf('//') === 0) return false;
  if (t.indexOf('/*') === 0) return false;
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
  if (!facts.source) {
    return { cell: facts.attachError ? 'unreadable' : 'no-script', exit: 2,
      note: facts.attachError ? '附着/取值失败：' + facts.attachError
        : '附着成功，可 Debugger 没解析出 ' + TARGET_FILE };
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
    if (!sws.length) return { swFound: false, swCount: 0 };
    var out = { swFound: true, swCount: sws.length, scriptTotal: -1, swScriptTotals: [],
      swUrls: sws.map(function (t) { return String(t.url || '').slice(0, 90); }) };
    // 逐个试：一枚 SW 答不出来不许把别枚也跳过（现场常有第二枚扩展挂着）。
    var chain = Promise.resolve(null);
    sws.forEach(function (t) {
      chain = chain.then(function (got) {
        if (got) return got;
        return cdpSession(t.webSocketDebuggerUrl, 12000, function (api) {
          var parsed = api.events.filter(function (e) { return e.method === 'Debugger.scriptParsed'; })
            .map(function (e) { return e.params; });
          var hits = pickBackground(parsed, 'chrome-extension://');
          if (!hits.length) return { hit: null, scriptTotal: parsed.length };
          return api.send('Debugger.getScriptSource', { scriptId: hits[0].scriptId }).then(function (r) {
            return { hit: hits[0], source: (r && r.scriptSource) || '', scriptTotal: parsed.length };
          });
        }).then(function (val) {
          if (val && typeof val.scriptTotal === 'number') out.swScriptTotals.push(val.scriptTotal);
          return val && val.hit ? val : null;
        }, function (e) {
          return { attachError: String((e && e.message) || e) };
        });
      });
    });
    return chain.then(function (val) {
      if (val && val.attachError) { out.attachError = val.attachError; return out; }
      if (val && val.hit) {
        out.source = val.source;
        out.scriptId = String(val.hit.scriptId || '');
        out.scriptUrl = String(val.hit.url || '');
        return out;
      }
      // ⚠️ 各枚 SW 的解析份数要一起留着：现场常挂着第二枚扩展的 SW，只报最后一枚会把
      //    「那枚是别人的 SW」读成「我们这枚 SW 里没有 background.js」（§2 #12 各占一格）。
      out.scriptTotal = out.swScriptTotals.length ? out.swScriptTotals[out.swScriptTotals.length - 1] : -1;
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
  lines.push('  磁盘  ' + path.join(ROOT, TARGET_FILE));
  lines.push('    字节 ' + fmtBytes(res.diskBytes) + ' / 字符 ' + (res.diskChars >= 0 ? res.diskChars : '读不出') +
    ' / mtime ' + (res.diskMtime || '读不出') + ' / sha ' + (res.diskSha || '读不出'));
  if (res.source) {
    lines.push('  跑着的（CDP Debugger 读回）');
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
  if (res.swCount !== undefined) lines.push('  SW 目标数：' + res.swCount + (res.swUrls && res.swUrls.length ? '（' + res.swUrls.join(' | ') + '）' : ''));
  if (!res.source && res.swScriptTotals && res.swScriptTotals.length) {
    lines.push('  附着后各枚 SW 解析到 [' + res.swScriptTotals.join(', ') + '] 份脚本，里面都没有 ' + TARGET_FILE);
  }
  if (res.diskError) lines.push('  磁盘读数报错：' + res.diskError);
  if (res.ioError) lines.push('  CDP 读数报错：' + res.ioError);
  if (res.attachError) lines.push('  附着/取值报错：' + res.attachError);
  return { lines: lines, v: v };
}

function jsonLine(res) {
  var v = classify(res);
  return JSON.stringify({
    cell: v.cell, exit: v.exit, port: PORT, file: TARGET_FILE,
    swCount: typeof res.swCount === 'number' ? res.swCount : -1,
    scriptId: res.scriptId || '', scriptUrl: res.scriptUrl || '',
    diskBytes: typeof res.diskBytes === 'number' ? res.diskBytes : -1,
    diskChars: typeof res.diskChars === 'number' ? res.diskChars : -1,
    diskMtime: res.diskMtime || '', diskSha: res.diskSha || '',
    loadedChars: res.source ? res.sourceChars : -1,
    loadedSha: res.source ? res.sourceSha : '',
    absentReal: v.absent ? v.absent.length : (v.cell === 'match' ? 0 : -1),
    extraOnly: v.extra ? v.extra.length : (v.cell === 'match' ? 0 : -1),
    note: v.note,
    diskError: res.diskError || '', ioError: res.ioError || '', attachError: res.attachError || ''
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
  var m = classify({ diskText: DISK, swFound: true, source: DISK });
  say(m.cell === 'match' && m.exit === 0, '②跑着的与磁盘逐字相同 → match 且出口 0（差分恒 0 才算这格有内容）', JSON.stringify(m));

  // 3) 少一行真代码 → stale，且那行被点名
  var loaded3 = normalize(DISK).split('\n').filter(function (l) {
    return l.indexOf('same_course_exam = 1') < 0;
  }).join('\n');
  var s3 = classify({ diskText: DISK, swFound: true, source: loaded3 });
  say(s3.cell === 'stale' && s3.exit === 1 && s3.absent.length === 1 &&
    s3.absent[0].indexOf('var same_course_exam = 1;') === 0, '③现场缺真代码那一行 → stale 且点名到行', JSON.stringify(s3));

  // 4) 只差注释/空行 → 仍然 stale（版本确实不同），但 absentReal 必须 0（"行为没少"要说得出口）
  var loaded4 = normalize(DISK).split('\n').filter(function (l) {
    return l.trim().indexOf('// 这句是注释') !== 0;
  }).join('\n');
  var s4 = classify({ diskText: DISK, swFound: true, source: loaded4 });
  say(s4.cell === 'stale' && s4.absent.length === 0, '④只差注释时 absentReal 交 0 —— 没这格就分不清"少修复"与"换了注释"', JSON.stringify(s4));

  // 5) 方向要分得开：跑着的那份多一行磁盘没有的 → extra 单独计数（"现场那份来自别处"与"现场是旧的"不是一件事）
  var loaded5 = normalize(DISK) + '\nvar onlyOnField = 1;\n';
  var s5 = classify({ diskText: DISK, swFound: true, source: loaded5 });
  say(s5.cell === 'stale' && s5.absent.length === 0 && s5.extra.length === 1, '⑤跑着的那份另有新行 → extra 那一格说话，不许并进 absent', JSON.stringify(s5));

  // 6) 长度相同而内容不同 → 仍然 stale（§7.7 那句"比长度必然得到一句不一致的假话"的反面：长度不能当判据）
  var same6 = normalize(DISK).replace('same_course_exam = 1;', 'same_course_exam = 2;');
  var s6 = classify({ diskText: DISK, swFound: true, source: same6 });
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
  var n10 = classify({ diskText: DISK, swFound: true, swCount: 1, source: '', scriptTotal: 12 });
  say(n10.cell === 'no-script' && n10.exit === 2, '⑩附着上却没读到脚本正文 → no-script/2，不与 no-target 同格', JSON.stringify(n10));

  // 11) 附着报错 → unreadable（读不出别冒充"跑的是旧的"）
  var u11 = classify({ diskText: DISK, swFound: true, attachError: 'CDP 超时（12000ms）' });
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
