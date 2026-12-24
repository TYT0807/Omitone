#!/usr/bin/env node
'use strict';

/**
 * route-probe.js —— 发版线联网之前的「通路预检」（队列 #308）
 *
 * 存在理由：`git push` 只报一句 `Failed to connect to github.com port 443`，而这一串字至少压了
 * 四种成因 —— hosts 里那枚死钉、代理没开、整台机器没路、刚才那一发只是运气差。`api()` 的退避
 * 重试只对传输层抖动有效，它重试的正是同一条路。本件只做一件事：**分格报**（AGENTS §2 第 12 条）。
 *
 * ⛔ 只打印、永不拦线：判定再难看也不改变发版流程的任何一个字节。
 * ⛔ 不写 hosts、不改 git 配置、不读令牌文件（§7.5）。代理地址只从盘上现读或命令行现给 ——
 *    把某一枚端口号写进源码，就是把这台机器的临时状态提交成永久事实。
 *
 * 判据全部住在纯函数里，现场量测那一层只负责攒观测值 —— 逐格对照因此不联网即可跑完
 * （先例：`node tools/github-release.js retry-selftest`）。
 */

var net = require('net');
var tls = require('tls');
var fs = require('fs');
var path = require('path');
var os = require('os');
var cp = require('child_process');
var dns = require('dns');

var DEFAULT_TARGETS = ['github.com', 'api.github.com'];
var DEFAULT_ROUNDS = 2;
var DEFAULT_TIMEOUT_MS = 2500;
var TLS_PORT = 443;

/** 汇总时的严重度顺序 —— 排前面的是「本轮拿得出一句下一步」的那一格 */
var SEVERITY = [
  'dns-pinned-dead',
  'proxy-needed',
  'unreachable',
  'no-route',
  'direct-flaky',
  'unreadable',
  'direct-live'
];

// ---------------------------------------------------------------- 纯判据 ----

function has(leg) { return !!leg && leg.total > 0; }
function green(leg) { return !!leg && leg.total > 0 && leg.ok > 0; }
function allRed(leg) { return !!leg && leg.total > 0 && leg.ok === 0; }

/**
 * 单枚域名的判定。顺序即仲裁（AGENTS §2 第 8 条同一手法）：先挡「没量到」，再认「全绿」，
 * 之后每一句断言都必须它自己的证人已经在场。
 */
function classifyTarget(obs) {
  obs = obs || {};
  var sys = obs.sys || { ok: 0, total: 0, errs: [] };
  var notes = [];
  var single = (obs.rounds || 0) < 2 ? '单发不足以判持续' : '';
  function said(needle) {
    for (var q = 0; q < notes.length; q++) if (notes[q].indexOf(needle) !== -1) return true;
    return false;
  }

  if (!has(sys)) {
    // 承重维度缺席 —— 不许塌进 unreachable（那是一句方向明确的断言）
    return { verdict: 'unreadable', why: '默认那一发一次都没跑成（total=0）', notes: notes };
  }
  if (sys.ok === sys.total) {
    if (single) notes.push(single);
    return { verdict: 'direct-live', why: '默认路径 ' + sys.ok + '/' + sys.total + ' 全绿', notes: notes };
  }

  var pinned = obs.pinnedIp && obs.pinnedIp !== 'unreadable' ? obs.pinnedIp : null;
  var realIp = obs.dnsIp || null;
  var sameIp = !!(pinned && realIp && pinned === realIp);
  if (obs.hostsState === 'unreadable') notes.push('hosts 读不出');
  if (sameIp) notes.push('钉的与真 DNS 同一枚（这条 hosts 等于没钉）');
  if (obs.proxyState === 'not-configured') notes.push('代理那一格没配（没测）');

  // 「把钉死那条删掉就好」只有一个证人：钉住那枚全红 + 真 DNS 那枚有绿
  if (pinned && !sameIp && allRed(obs.pin) && green(obs.real)) {
    if (single) notes.push(single);
    return {
      verdict: 'dns-pinned-dead',
      why: '钉住那枚 ' + obs.pin.ok + '/' + obs.pin.total + ' 全红，真 DNS 那枚 ' + realIp +
        ' ' + obs.real.ok + '/' + obs.real.total + ' 有绿',
      notes: notes
    };
  }
  if (sys.ok === 0 && obs.proxyState === 'configured' && green(obs.proxy)) {
    if (single) notes.push(single);
    return {
      verdict: 'proxy-needed',
      why: '直连全红，经代理 ' + (obs.proxyAddr || '（地址读不出）') + ' ' + obs.proxy.ok + '/' + obs.proxy.total + ' 有绿',
      notes: notes
    };
  }
  if (sys.ok > 0) {
    notes.push(single || ('另有 ' + (sys.total - sys.ok) + ' 发红'));
    return { verdict: 'direct-flaky', why: '默认路径只绿 ' + sys.ok + '/' + sys.total, notes: notes };
  }
  // 到这里默认路径全红。若钉住或真 DNS 某一枚有绿，那是同一条路上的抽样矛盾 —— 不稳，不是钉死
  if (green(obs.pin) || green(obs.real)) {
    if (green(obs.pin) && allRed(obs.real)) notes.push('只有钉住那枚通（拆钉反而没证据）');
    return { verdict: 'direct-flaky', why: '默认全红但分 IP 那一发有绿（同路抽样矛盾）', notes: notes };
  }
  if (!pinned && !realIp) {
    if (obs.hostsState === 'unreadable') {
      return { verdict: 'unreadable', why: '地址一枚都拿不到，hosts 又读不出', notes: notes };
    }
    return { verdict: 'no-route', why: '既没 hosts 条目也解析不到地址', notes: notes };
  }
  return { verdict: 'unreachable', why: '有地址，钉的与真 DNS 与（若配了）代理全红', notes: notes };
}

/** 从一格读数里取格名 —— 现场量测把判定挂在 obs.verdict 上，自测夹具直接给字符串 */
function verdictName(x) {
  var v = x && x.verdict;
  if (typeof v === 'string') return v;
  if (v && typeof v.verdict === 'string') return v.verdict;
  return null;
}

/** 多枚域名合成一句 —— 只有每一枚都 direct-live 才许说「通路没问题」 */
function aggregateTargets(list) {
  var raw = list || [];
  var verdicts = raw.map(verdictName);
  if (verdicts.some(function (v) { return v === null; })) {
    return { verdict: 'unreadable', why: '有 ' + verdicts.filter(function (v) { return v === null; }).length + ' 格拿不出格名' };
  }
  if (!verdicts.length) return { verdict: 'unreadable', why: '一枚域名都没测到' };
  // 判据表与代码分家时不许静默按老格名报"通" —— 表外的名字先点名
  var stray = verdicts.filter(function (v) { return SEVERITY.indexOf(v) === -1; });
  if (stray.length) return { verdict: 'unreadable', why: '判据表之外的格名：' + stray.join(',') };
  for (var i = 0; i < SEVERITY.length; i++) {
    if (verdicts.indexOf(SEVERITY[i]) !== -1) {
      return { verdict: SEVERITY[i], why: verdicts.length + ' 枚域名里取最承重的那一格' };
    }
  }
  return { verdict: 'unreadable', why: '出现了判据表之外的格名：' + verdicts.join(',') };
}

/** 代理取值优先级：命令行 > git config > 环境变量 —— 三个来源先收敛成一种写法（§2 第 18 条） */
function pickProxy(src) {
  src = src || {};
  if (src.flag) return parseProxy(src.flag, 'flag');
  var gitKeys = ['https.proxy', 'http.proxy'];
  for (var i = 0; i < gitKeys.length; i++) {
    var v = (src.git || {})[gitKeys[i]];
    if (v) return parseProxy(v, 'git:' + gitKeys[i]);
  }
  var envKeys = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'];
  for (var j = 0; j < envKeys.length; j++) {
    var e = (src.env || {})[envKeys[j]];
    if (e && !/^(direct|none)$/i.test(String(e).trim())) return parseProxy(e, 'env:' + envKeys[j]);
  }
  return { addr: null, source: 'not-configured', raw: null };
}

/** `http://host:port` 与裸 `host:port` 收敛成同一形；读不出单独占一格 */
function parseProxy(raw, source) {
  var s = String(raw || '').trim();
  var m = /^(?:https?:\/\/)?([^:/@\s]+)(?::(\d{1,5}))?\/?$/i.exec(s);
  if (!m || !m[1]) return { addr: null, source: (source || 'flag') + '-unreadable', raw: s };
  var port = m[2] ? Number(m[2]) : 80;
  if (!(port >= 1 && port <= 65535)) return { addr: null, source: (source || 'flag') + '-unreadable', raw: s };
  return { addr: m[1] + ':' + port, host: m[1], port: port, source: source || 'flag', raw: s };
}

/** `NO_PROXY` 命中目标 ⇒ 这一发本来就不该走代理；单独一格，不许被「代理不通」吸收 */
function proxyExcluded(noProxy, targetHost) {
  var s = String(noProxy || '').trim();
  if (!s) return null;
  if (s === '*') return 'all';
  var host = String(targetHost || '').toLowerCase();
  var list = s.split(/[, ]+/).filter(Boolean);
  for (var i = 0; i < list.length; i++) {
    var one = list[i].toLowerCase().replace(/^\./, '');
    if (!one) continue;
    if (host === one || host.slice(-one.length - 1) === '.' + one) return one;
  }
  return null;
}

/**
 * Node 的全局 `fetch` 不认 `HTTPS_PROXY`（本机实测：把代理指向一个空端口仍拿 200）。
 * 于是「系统代理开着」与「发版工具走得到代理」是两件事 —— 这一维只打印，不判线。
 */
function fetchIgnoresEnvProxy(env) {
  var keys = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'];
  var set = [];
  for (var i = 0; i < keys.length; i++) if (env && env[keys[i]]) set.push(keys[i]);
  return set;
}

// -------------------------------------------------------------- 现场量测 ----

function hostsPath() {
  if (os.platform() === 'win32') {
    var root = process.env.SystemRoot || process.env.windir;
    return root ? path.join(root, 'System32', 'drivers', 'etc', 'hosts') : null;
  }
  return '/etc/hosts';
}

/** 只读 hosts 里**没被注释**的条目；读不出永远是 `unreadable`，不是「没有条目」（§2 #12） */
function readHostsEntries(host) {
  var p = hostsPath();
  if (!p) return { state: 'unreadable', why: 'hosts 路径读不出', entries: [] };
  var raw;
  try {
    raw = fs.readFileSync(p, 'latin1');
  } catch (e) {
    return { state: 'unreadable', why: String((e && e.code) || e), entries: [] };
  }
  return { state: 'read', why: '', entries: parseHostsLines(String(raw), host) };
}

/** 纯解析，供逐格对照直接喂文本（真源只有这一处） */
function parseHostsLines(text, host) {
  var lines = String(text).split(/\r?\n/);
  var entries = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var hash = line.indexOf('#');
    var body = hash === -1 ? line : line.slice(0, hash);
    var marker = hash === -1 ? '' : line.slice(hash + 1).trim();
    var toks = body.trim().split(/\s+/).filter(Boolean);
    if (toks.length < 2) continue;
    for (var j = 1; j < toks.length; j++) {
      if (toks[j].toLowerCase() === String(host).toLowerCase()) {
        entries.push({ ip: toks[0], marker: marker, line: i + 1 });
      }
    }
  }
  return entries;
}

function gitProxyConfig() {
  var out = {};
  var keys = ['https.proxy', 'http.proxy'];
  for (var i = 0; i < keys.length; i++) {
    var r = null;
    try {
      r = cp.spawnSync('git', ['config', '--get', keys[i]], { encoding: 'utf8', timeout: 4000 });
    } catch (e) {
      out[keys[i]] = '';
      continue;
    }
    out[keys[i]] = r && r.status === 0 ? String(r.stdout || '').trim() : '';
  }
  return out;
}

// 只给逐格对照当证人：自测轮里这枚计数必须恒为 0（有人在 selftest 里接了真探针就会红）
var liveAttemptCalls = 0;

/** 一发：TCP →（可选 CONNECT 隧道）→ TLS → HEAD。拿到任何 HTTP 状态码都算「这条路走通了」 */
function probeAttempt(host, opt) {
  liveAttemptCalls++;
  var timeoutMs = (opt && opt.timeoutMs) || DEFAULT_TIMEOUT_MS;
  return new Promise(function (resolve) {
    var settled = false;
    var socket = null;
    var timer = null;
    function finish(res) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket) { try { socket.destroy(); } catch (e) {} }
      resolve(res);
    }
    timer = setTimeout(function () { finish({ ok: false, why: 'timeout' }); }, timeoutMs);
    function errTag(pre, e) { return pre + '-' + String((e && e.code) || e || 'unknown').toLowerCase(); }

    function sendHead(sock) {
      var got = '';
      sock.on('data', function (buf) {
        got += String(buf || '');
        var m = /^HTTP\/1\.[01] (\d{3})/.exec(got);
        if (m) finish({ ok: true, status: Number(m[1]), why: 'http-' + m[1] });
        else if (got.length > 8192) finish({ ok: false, why: 'no-status-line' });
      });
      sock.on('close', function () { if (!got) finish({ ok: false, why: 'closed-before-reply' }); });
      sock.write('HEAD / HTTP/1.1\r\nHost: ' + host +
        '\r\nUser-Agent: omitone-route-probe\r\nConnection: close\r\n\r\n');
    }

    function startTls() {
      var tun = tls.connect({ socket: socket, servername: host, isServer: false });
      tun.on('error', function (e) { finish({ ok: false, why: errTag('tls', e) }); });
      tun.once('secure', function () { sendHead(tun); });
    }

    socket = net.connect({ host: opt.ip, port: opt.port });
    socket.on('error', function (e) { finish({ ok: false, why: errTag('tcp', e) }); });
    socket.once('connect', function () {
      if (!opt.proxyAddr) { startTls(); return; }
      socket.once('data', function (buf) {
        var first = String(buf || '').split('\r\n')[0];
        var m = /^HTTP\/1\.[01] (\d{3})/.exec(first);
        if (!m) { finish({ ok: false, why: 'proxy-no-reply' }); return; }
        if (m[1] !== '200') { finish({ ok: false, why: 'proxy-denied-' + m[1] }); return; }
        startTls();
      });
      socket.write('CONNECT ' + host + ':' + TLS_PORT + ' HTTP/1.1\r\nProxy-Connection: keep-alive\r\n\r\n');
    });
  });
}

function dnsLookup(host) {
  return new Promise(function (resolve) {
    try {
      dns.lookup(host, { family: 4 }, function (e, addr) { resolve(e ? null : String(addr || '')); });
    } catch (e) { resolve(null); }
  });
}

/** `resolve4` 直接向 DNS 查、绕开 hosts 里那枚钉 —— `dns-pinned-*` 那一格的证人就从这里来 */
function dnsResolve(host) {
  return new Promise(function (resolve) {
    try {
      dns.resolve4(host, function (e, addrs) { resolve(e ? null : (addrs || []).map(String)); });
    } catch (e) { resolve(null); }
  });
}

function tally(rows) {
  var ok = 0;
  var errs = [];
  for (var i = 0; i < rows.length; i++) {
    if (rows[i] && rows[i].ok) ok++;
    else errs.push(String((rows[i] && rows[i].why) || 'unknown'));
  }
  return { ok: ok, total: rows.length, errs: errs };
}

function buildObservation(host, hosts, lookupIp, resolved, opts) {
  var pinnedIp = hosts.state === 'read' && hosts.entries.length ? hosts.entries[0].ip : null;
  var dnsIp = resolved && resolved.length ? resolved[0] : null;
  return {
    host: host,
    hostsState: hosts.state,
    hostsEntries: hosts.entries,
    pinnedIp: pinnedIp,
    dnsIp: dnsIp,
    sysIp: lookupIp || pinnedIp || null,
    rounds: opts.rounds,
    proxyAddr: opts.proxy && opts.proxy.addr ? opts.proxy.addr : null,
    proxyState: opts.proxy ? (opts.proxy.addr ? 'configured' : 'unreadable') : 'not-configured',
    proxySource: opts.proxy ? opts.proxy.source : 'absent',
    noProxyHit: opts.noProxyHit || null
  };
}

async function probeTarget(host, opts) {
  var hosts = readHostsEntries(host);
  var lookupIp = await dnsLookup(host);
  var resolved = await dnsResolve(host);
  var obs = buildObservation(host, hosts, lookupIp, resolved, opts);
  var sysRows = [];
  var pinRows = [];
  var realRows = [];
  var proxyRows = [];
  var run = function (ip, port, viaProxy) {
    return probeAttempt(host, { ip: ip, port: port, proxyAddr: viaProxy, timeoutMs: opts.timeoutMs });
  };
  for (var r = 0; r < opts.rounds; r++) {
    sysRows.push(await run(obs.sysIp || host, TLS_PORT, null));
    if (obs.pinnedIp && obs.pinnedIp !== obs.sysIp) pinRows.push(await run(obs.pinnedIp, TLS_PORT, null));
    if (obs.dnsIp && obs.dnsIp !== obs.sysIp && obs.dnsIp !== obs.pinnedIp) realRows.push(await run(obs.dnsIp, TLS_PORT, null));
    if (obs.proxyAddr && !obs.noProxyHit) {
      var parts = obs.proxyAddr.split(':');
      proxyRows.push(await run(parts[0], Number(parts[1]), obs.proxyAddr));
    }
  }
  obs.sys = tally(sysRows);
  obs.pin = pinRows.length ? tally(pinRows) : null;
  obs.real = realRows.length ? tally(realRows) : null;
  obs.proxy = proxyRows.length ? tally(proxyRows) : null;
  return obs;
}

/** 读数缺失要说清"为什么没测"—— 空着不印就是把一维藏起来（§2 #12） */
function fmtLeg(name, leg, reason) {
  if (!leg) return name + '=未测' + (reason ? '（' + reason + '）' : '');
  return name + '=' + leg.ok + '/' + leg.total +
    (leg.ok < leg.total && leg.errs.length ? '(' + leg.errs[0] + ')' : '');
}

function printTarget(obs) {
  var verdict = obs.verdict;
  console.log('  ' + obs.host + ' → ' + verdict.verdict + '：' + verdict.why);
  console.log('    ' + [
    '系统解析=' + (obs.sysIp || '（拿不到）'),
    'hosts 钉=' + (obs.hostsState === 'unreadable' ? '读不出' : (obs.pinnedIp || '无条目')),
    '真 DNS=' + (obs.dnsIp || '（查不到）')
  ].join(' / '));
  console.log('    ' + [
    fmtLeg('默认', obs.sys),
    fmtLeg('钉住', obs.pin, obs.pinnedIp && obs.pinnedIp === obs.sysIp ? '与系统解析同枚' : null),
    fmtLeg('真IP', obs.real, obs.dnsIp && obs.dnsIp === obs.sysIp ? '与系统解析同枚' : null),
    obs.noProxyHit ? '代理=NO_PROXY 命中(' + obs.noProxyHit + ')，未测' : fmtLeg('代理', obs.proxy)
  ].join(' '));
  if (verdict.notes.length) console.log('    注：' + verdict.notes.filter(Boolean).join('；'));
  if (obs.hostsEntries.length) {
    console.log('    hosts 原文：' + obs.hostsEntries.map(function (en) {
      return en.ip + ' ←' + (en.marker ? '（' + en.marker + '）' : '');
    }).join(' / '));
  }
}

async function cmdProbe(argv) {
  var rounds = DEFAULT_ROUNDS;
  var timeoutMs = DEFAULT_TIMEOUT_MS;
  var proxyFlag = null;
  var targets = DEFAULT_TARGETS.slice();
  for (var i = 0; i < argv.length; i++) {
    var a = argv[i];
    if (a.indexOf('--rounds=') === 0) rounds = Math.max(1, Math.min(6, Number(a.slice(9)) || DEFAULT_ROUNDS));
    else if (a.indexOf('--timeout=') === 0) timeoutMs = Math.max(500, Number(a.slice(10)) || DEFAULT_TIMEOUT_MS);
    else if (a.indexOf('--proxy=') === 0) proxyFlag = a.slice(8);
    else if (a.indexOf('--host=') === 0) targets = [a.slice(7)];
    else if (/^[a-z0-9][a-z0-9.-]*$/i.test(a)) targets = [a];
    else { console.log('通路预检：认不出的参数 ' + a + '（本行只打印，不拦线）'); }
  }
  var git = gitProxyConfig();
  var proxy = pickProxy({ flag: proxyFlag, git: git, env: process.env });
  console.log('通路预检（只读、只打印）｜代理来源 ' + proxy.source + (proxy.addr ? ' = ' + proxy.addr : '') +
    '｜每枚域名 ' + rounds + ' 发、单发上限 ' + timeoutMs + 'ms');
  var envProxy = fetchIgnoresEnvProxy(process.env);
  if (envProxy.length) {
    console.log('  ⚠️ 环境里有 ' + envProxy.join('/') + '，但 Node 的全局 fetch 不认它（本机实测仍直连）——' +
      '「代理开着」不等于「发版走得到代理」');
  }
  var results = [];
  for (var t = 0; t < targets.length; t++) {
    var host = targets[t];
    var obs = await probeTarget(host, {
      rounds: rounds,
      timeoutMs: timeoutMs,
      proxy: proxy.addr ? proxy : null,
      noProxyHit: proxyExcluded(process.env.NO_PROXY || process.env.no_proxy, host)
    });
    obs.verdict = classifyTarget(obs);
    results.push(obs);
    printTarget(obs);
  }
  var agg = aggregateTargets(results);
  console.log('通路预检汇总：' + agg.verdict + '（' + agg.why + '）—— 本行只打印，不拦线');
  return { targets: targets, results: results, aggregate: agg, proxy: proxy };
}

/**
 * 发版链上的接线口（`github-release.js` 的 push / preview 各调一发）。
 * ⛔ 永不抛、永不改退出码 —— 这一层只负责在联网之前把「连不上到底连不上哪一格」说出来。
 */
async function precheck(reason, runner) {
  var run = runner || cmdProbe;
  console.log('通路预检 · ' + reason + '（第一次联网之前）');
  try {
    await run(['--rounds=' + DEFAULT_ROUNDS, '--timeout=2000']);
  } catch (e) {
    console.log('  通路预检读不出：' + String((e && e.message) || e) + '（本行只打印，不拦线）');
  }
}

// -------------------------------------------------------- 离线逐格对照 ----

function baseObs(o) {
  var base = {
    hostsState: 'read', pinnedIp: '1.1.1.1', dnsIp: '2.2.2.2', rounds: 3,
    proxyState: 'not-configured', proxyAddr: null
  };
  for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) base[k] = o[k];
  return base;
}
function cls(o) { return classifyTarget(baseObs(o)); }
/** 注是一串话，不是精确元素 —— 按子串找（数组的 indexOf 只比整枚元素，那会恒红） */
function saidIn(list, needle) {
  for (var i = 0; i < (list || []).length; i++) if (String(list[i]).indexOf(needle) !== -1) return true;
  return false;
}
function leg(ok, total, firstErr) { return { ok: ok, total: total, errs: ok < total ? [firstErr || 'timeout'] : [] }; }

async function cmdSelftest() {
  var cells = [];
  function cell(name, ok, detail) { cells.push({ name: name, ok: !!ok, detail: String(detail || '') }); }
  var attemptsBefore = liveAttemptCalls;

  // ① 「全绿」这一格不许被别的东西抢走
  cell('默认全绿 ⇒ direct-live（即使钉住那枚全红）',
    cls({ sys: leg(3, 3), pin: leg(0, 3), real: leg(0, 3) }).verdict === 'direct-live',
    JSON.stringify(cls({ sys: leg(3, 3), pin: leg(0, 3), real: leg(0, 3) })));
  cell('默认全绿但只跑了一发 ⇒ 仍报 live，注里带「单发不足以判持续」',
    (function (r) { return r.verdict === 'direct-live' && saidIn(r.notes, '单发不足以判持续'); })(
      classifyTarget({ hostsState: 'read', rounds: 1, sys: leg(1, 1) })));

  // ② 承重维度缺席
  cell('默认一次都没跑成 ⇒ unreadable（不许塌进 unreachable）',
    cls({ sys: leg(0, 0), pin: leg(0, 1) }).verdict === 'unreadable');
  cell('sys 整个缺席而 hosts 有条目 ⇒ 仍 unreadable（有钉子也不许据此定罪）',
    cls({ sys: null }).verdict === 'unreadable', JSON.stringify(cls({ sys: null })));

  // ③ dns-pinned-dead 的两个证人必须都在场
  cell('钉住全红 + 真 DNS 有绿 ⇒ dns-pinned-dead',
    cls({ sys: leg(0, 3), pin: leg(0, 3), real: leg(2, 3, 'reset') }).verdict === 'dns-pinned-dead');
  cell('钉住与真 DNS 同一枚 IP ⇒ 不许判 dns-pinned-dead（这条 hosts 等于没钉）',
    (function (r) { return r.verdict !== 'dns-pinned-dead' && saidIn(r.notes, '这条 hosts 等于没钉'); })(
      cls({ sys: leg(0, 3), pin: leg(0, 3), real: leg(3, 3), dnsIp: '1.1.1.1' })),
    '拿同一次抽样当两次证据，正是本轮登记那条前提翻车的形状');
  cell('钉住全红 + 真 DNS 也全红 ⇒ unreachable 而不是 dns-pinned-dead（拆钉没有证人）',
    cls({ sys: leg(0, 2), pin: leg(0, 2), real: leg(0, 2) }).verdict === 'unreachable');
  cell('hosts 读不出 + 默认全红 + 一枚地址都没有 ⇒ unreadable（不许据"没条目"判 no-route）',
    cls({ sys: leg(0, 2), hostsState: 'unreadable', pinnedIp: null, dnsIp: null }).verdict === 'unreadable');

  // ④ 不稳与钉死的分家
  cell('默认部分绿 ⇒ direct-flaky',
    cls({ sys: leg(2, 3), pin: leg(2, 3), real: leg(2, 3) }).verdict === 'direct-flaky');
  cell('默认全红而钉住那枚有绿 ⇒ direct-flaky，且注里写明「拆钉反而没证据」',
    (function (r) { return r.verdict === 'direct-flaky' && saidIn(r.notes, '只有钉住那枚通（拆钉反而没证据）'); })(
      cls({ sys: leg(0, 2), pin: leg(1, 2), real: leg(0, 2) })));
  cell('默认全红、真 DNS 有绿、钉住那一维压根没测 ⇒ direct-flaky（缺的证据不许猜成钉死）',
    cls({ sys: leg(0, 2), pin: null, real: leg(2, 2) }).verdict === 'direct-flaky');

  // ⑤ 代理那一维各占各的格子
  cell('默认全红 + 真 IP 全红 + 代理有绿 ⇒ proxy-needed',
    cls({ sys: leg(0, 2), pin: leg(0, 2), real: leg(0, 2), proxy: leg(2, 2), proxyState: 'configured', proxyAddr: 'proxy.example:3128' }).verdict === 'proxy-needed');
  cell('代理未配置 ⇒ 永远不许判 proxy-needed（哪怕夹具里塞了绿）',
    cls({ sys: leg(0, 2), pin: leg(0, 2), real: leg(0, 2), proxy: leg(2, 2), proxyState: 'not-configured' }).verdict === 'unreachable');
  cell('默认只是不稳时代理再通也不抢判据',
    cls({ sys: leg(1, 3), proxy: leg(3, 3), proxyState: 'configured', proxyAddr: 'proxy.example:3128' }).verdict === 'direct-flaky');
  cell('NO_PROXY 三形各验一发：命中后缀／不命中／星号',
    proxyExcluded('localhost,proxy.example,.localhost', 'github.com') === null &&
    proxyExcluded('localhost,github.io', 'www.github.io') === 'github.io' &&
    proxyExcluded('*', 'github.com') === 'all');
  cell('NO_PROXY 不许把前缀相似的域名算命中（.github.io 不等于 github.iogithub.com）',
    proxyExcluded('evilgithub.com', 'github.com') === null);

  // ⑥ 没路 vs 到不了
  cell('拿不到任何地址且 hosts 读得出 ⇒ no-route',
    cls({ sys: leg(0, 2, 'enotfound'), pinnedIp: null, dnsIp: null }).verdict === 'no-route');
  cell('有地址且全红 ⇒ unreachable 而不是 no-route',
    cls({ sys: leg(0, 2), pin: leg(0, 2) }).verdict === 'unreachable');

  // ⑦ 汇总
  cell('一枚 live 一枚 pinned-dead ⇒ 汇总取 pinned-dead（拿得出下一步的排前面）',
    aggregateTargets([{ verdict: 'direct-live' }, { verdict: 'dns-pinned-dead' }]).verdict === 'dns-pinned-dead');
  cell('一枚 live 一枚 unreadable ⇒ 汇总不许报 live（§1.05：读不出最保守）',
    aggregateTargets([{ verdict: 'direct-live' }, { verdict: 'unreadable' }]).verdict === 'unreadable');
  cell('全是 live ⇒ direct-live',
    aggregateTargets([{ verdict: 'direct-live' }, { verdict: 'direct-live' }]).verdict === 'direct-live');
  cell('空名单 ⇒ unreadable（不许报"通路正常"）',
    aggregateTargets([]).verdict === 'unreadable');
  cell('判据表之外的格名 ⇒ 落 unreadable 并点名，不许静默通过',
    (function (r) { return r.verdict === 'unreadable' && /判据表之外/.test(r.why); })(
      aggregateTargets([{ verdict: 'direct-live' }, { verdict: 'made-up-cell' }])));

  // ⑧ 代理地址来源
  cell('来源优先级：命令行 > git https.proxy > git http.proxy > 环境变量',
    pickProxy({ flag: 'a:1', git: { 'https.proxy': 'b:2' }, env: { HTTPS_PROXY: 'http://c:3' } }).addr === 'a:1' &&
    pickProxy({ git: { 'https.proxy': 'b:2', 'http.proxy': 'd:4' }, env: { HTTPS_PROXY: 'http://c:3' } }).addr === 'b:2' &&
    pickProxy({ git: { 'http.proxy': 'd:4' }, env: { HTTPS_PROXY: 'http://c:3' } }).addr === 'd:4' &&
    pickProxy({ git: {}, env: { ALL_PROXY: 'http://e:5' } }).addr === 'e:5');
  cell('没配 ⇒ not-configured 单独一格（不许读成任何一枚地址）',
    pickProxy({ git: {}, env: {} }).source === 'not-configured' && pickProxy({}).addr === null);
  cell('代理写 direct/none 视作没配（本机环境里这类值是真实存在的）',
    pickProxy({ env: { HTTPS_PROXY: 'direct' } }).source === 'not-configured' &&
    pickProxy({ env: { HTTPS_PROXY: 'NONE' } }).source === 'not-configured');
  cell('裸 host:port 与带 scheme 两种写法收敛成同一形',
    parseProxy('proxy.example:3128', 'flag').addr === 'proxy.example:3128' &&
    parseProxy('http://proxy.example:3128/', 'flag').addr === 'proxy.example:3128' &&
    parseProxy('http://proxy.example', 'flag').addr === 'proxy.example:80');
  cell('坏代理串 ⇒ 单独占一格，不许 null 之后当"没配"（那是把读不出洗成通过）',
    parseProxy('::::', 'flag').source === 'flag-unreadable' &&
    parseProxy('h:99999', 'flag').source === 'flag-unreadable' &&
    parseProxy('', 'flag').source === 'flag-unreadable');
  cell('env 里有代理时单独说话：fetch 不认它',
    fetchIgnoresEnvProxy({ HTTPS_PROXY: 'http://x:1' }).join(',') === 'HTTPS_PROXY' &&
    fetchIgnoresEnvProxy({}).length === 0 &&
    fetchIgnoresEnvProxy({ NO_PROXY: 'x' }).length === 0);

  // ⑨ hosts 文本解析（只读盘上文本，不联网）
  cell('hosts 解析：注释行不算条目、一行两枚域名各算一条、标记带上',
    (function () {
      var text = ['# comment github.com\r', '20.27.177.113 github.com #UHE_\r', '\r',
        '140.82.114.4 github.com other.github.com\r'].join('\n');
      var g = parseHostsLines(text, 'github.com');
      var o = parseHostsLines(text, 'other.github.com');
      var none = parseHostsLines(text, 'nowhere.invalid');
      return g.length === 2 && g[0].ip === '20.27.177.113' && g[0].marker === 'UHE_' &&
        o.length === 1 && none.length === 0;
    })(), '条目数与标记都从盘上那几行读回来');
  cell('hosts 里 IP 与域名挨着写但 IP 残缺 ⇒ 该条目仍进表（残缺由后续连接那一维发红去说）',
    parseHostsLines('bad-ip-here github.com', 'github.com').length === 1);
  cell('hosts 路径拿不到 ⇒ state=unreadable，绝不返回空条目当"没有钉"',
    (function () {
      var saved = process.env.SystemRoot;
      var savedWin = process.env.windir;
      var savedPlatform = os.platform;
      try {
        process.env.SystemRoot = '';
        process.env.windir = '';
        os.platform = function () { return 'win32'; };
        var r = readHostsEntries('github.com');
        return r.state === 'unreadable' && r.entries.length === 0;
      } finally {
        process.env.SystemRoot = saved;
        process.env.windir = savedWin;
        os.platform = savedPlatform;
      }
    })());

  // ⑩ 卫生
  cell('整轮自测一次真探针都没发出去（liveAttemptCalls 恒 0）',
    liveAttemptCalls === attemptsBefore, 'before=' + attemptsBefore + ' after=' + liveAttemptCalls);
  cell('汇总吃现场那一形（判定挂在 obs.verdict 上）与吃裸格名同一结果',
    (function () {
      var asObj = [{ verdict: { verdict: 'direct-live' } }, { verdict: { verdict: 'dns-pinned-dead' } }];
      var asStr = [{ verdict: 'direct-live' }, { verdict: 'dns-pinned-dead' }];
      return aggregateTargets(asObj).verdict === 'dns-pinned-dead' &&
        aggregateTargets(asObj).verdict === aggregateTargets(asStr).verdict;
    })(),
    'cmdProbe 传的就是前一形；两形分家时汇总会一路报"表外格名"');
  cell('某一格连格名都拿不出 ⇒ 落 unreadable 并数出来，不许跳过它按其余格名报"通"',
    (function () {
      var r = aggregateTargets([{ verdict: 'direct-live' }, { verdict: null }]);
      return r.verdict === 'unreadable' && /拿不出格名/.test(r.why);
    })());
  cell('判据是纯函数：同一份观测连判两次逐字相同（不读时钟、不读环境）',
    (function () {
      var obs = baseObs({ sys: leg(0, 3), pin: leg(0, 3), real: leg(3, 3) });
      var one = JSON.stringify(classifyTarget(obs));
      var two = JSON.stringify(classifyTarget(obs));
      return one === two && /dns-pinned-dead/.test(one);
    })(),
    '两次不同即说明判据偷读了盘外的东西');
  cell('观测器把"hosts 有条目 + DNS 另一枚"收敛成 pinned/dns 两枚，且代理未配那格写死 not-configured',
    (function () {
      var obs = buildObservation('github.com',
        { state: 'read', entries: [{ ip: '20.27.177.113', marker: 'UHE_', line: 12 }] },
        '20.27.177.113', ['140.82.114.4'], { rounds: 2 });
      return obs.pinnedIp === '20.27.177.113' && obs.dnsIp === '140.82.114.4' &&
        obs.sysIp === '20.27.177.113' && obs.proxyState === 'not-configured';
    })());
  cell('hosts 读不出且系统解析失败 ⇒ pinned 仍是 null（不许编一枚钉），默认那一发拿域名去撞',
    (function () {
      var obs = buildObservation('github.com', { state: 'unreadable', entries: [] }, null, ['140.82.114.4'], { rounds: 2 });
      return obs.pinnedIp === null && obs.sysIp === null && obs.dnsIp === '140.82.114.4';
    })());
  cell('代理未配时观测器不许带上任何一枚地址（写死端口就是这一格挡的形状）',
    (function () {
      var obs = buildObservation('github.com', { state: 'read', entries: [] }, '1.1.1.1', ['2.2.2.2'],
        { rounds: 2, proxy: { addr: null, source: 'not-configured' } });
      return obs.proxyAddr === null && obs.proxyState === 'unreadable' && obs.proxySource === 'not-configured';
    })());

  cell('读数缺席要说清"为什么没测"—— 只印「未测」等于把一维藏起来（§2 #12）',
    fmtLeg('钉住', null, '与系统解析同枚').indexOf('与系统解析同枚') !== -1 &&
      fmtLeg('真IP', null).indexOf('未测') !== -1);

  // ⑪ 接线那一维：探针崩了也只许打印（⛔ 拦线）
  var savedLog = console.log;
  var lines = [];
  var printed = function () { lines.push(Array.prototype.slice.call(arguments).join(' ')); };
  console.log = printed;
  var crash = '';
  try {
    try {
      await precheck('测试-抛错', function () { throw new Error('模拟探针崩了'); });
    } catch (e) {
      crash = String((e && e.message) || e);
    }
    var threw = false;
    try { await precheck('测试-拒答', function () { return Promise.reject(new Error('模拟超时')); }); }
    catch (e) { threw = true; }
    var readOut = lines.filter(function (l) { return /读不出/.test(l); }).length;
    cell('探针抛错与拒答都各落成一列印句，接线方永远拿不到异常',
      crash === '' && !threw && readOut === 2,
      'crash=' + (crash || '无') + ' threw=' + threw + ' 读不出行=' + readOut + ' 共 ' + lines.length + ' 行');
    lines = [];
    var normalCrash = '';
    try {
      await precheck('测试-正常', function () {
        console.log('通路预检汇总：direct-live（2 枚域名里取最承重的那一格）');
        return Promise.resolve({});
      });
    } catch (e) {
      normalCrash = String((e && e.message) || e);
    }
    cell('正常那一发确实把话打印出来了（正控：捕获行数非空，负尺不靠「什么都没发生」自证）',
      normalCrash === '' && lines.length > 0 &&
        lines.some(function (l) { return /通路预检汇总/.test(l); }),
      'crash=' + (normalCrash || '无') + ' lines=' + lines.length);
  } finally {
    console.log = savedLog;
  }

  var fails = cells.filter(function (c) { return !c.ok; });
  fails.forEach(function (c) { console.log('  [FAIL] ' + c.name + ' → ' + c.detail); });
  if (fails.length) {
    console.log('\n通路预检自测未通过：' + fails.length + ' / ' + cells.length + ' 格红');
    process.exitCode = 1;
    return;
  }
  console.log('自测通过（共 ' + cells.length + ' 格）—— 判据逐格对照不联网即可核对');
}

module.exports = {
  classifyTarget: classifyTarget,
  aggregateTargets: aggregateTargets,
  pickProxy: pickProxy,
  parseProxy: parseProxy,
  proxyExcluded: proxyExcluded,
  fetchIgnoresEnvProxy: fetchIgnoresEnvProxy,
  parseHostsLines: parseHostsLines,
  readHostsEntries: readHostsEntries,
  buildObservation: buildObservation,
  fmtLeg: fmtLeg,
  precheck: precheck,
  SEVERITY: SEVERITY,
  DEFAULT_TARGETS: DEFAULT_TARGETS,
  probeAttempt: probeAttempt,
  cmdSelftest: cmdSelftest,
  cmdProbe: cmdProbe
};

if (require.main === module) {
  var argv = process.argv.slice(2);
  var cmd = argv[0] || 'probe';
  if (cmd === 'selftest') {
    Promise.resolve(cmdSelftest()).catch(function (e) {
      console.log('通路预检自测崩了：' + String((e && e.message) || e));
      process.exitCode = 1;
    });
  } else if (cmd === 'probe' || cmd === 'route') {
    cmdProbe(argv.slice(1)).catch(function (e) {
      console.log('通路预检读不出：' + String((e && e.message) || e) + '（本行只打印，不拦线）');
    });
  } else {
    console.log('用法：node tools/route-probe.js [probe|selftest] [--rounds=N] [--timeout=MS] [--proxy=host:port] [--host=域名]');
    process.exitCode = 1;
  }
}
