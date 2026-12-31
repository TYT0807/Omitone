#!/usr/bin/env node
/**
 * 发版工具：走 GitHub REST API 完成「提交 → 打 tag → 建 Release → 传附件 → 核验」。
 *
 * ⚠️ **推送首选 `git push`，不是本工具的 `push` 子命令。**
 *   这里原先写着"本机 `git push` 挂起不返回"，**2026-09-21 已更正**：真正的报错是
 *   `fatal: could not read Username for 'https://github.com': terminal prompts disabled`
 *   —— 远端是 HTTPS 而本机没有凭据助手，**根本没发起认证**，不是网络问题。
 *   把令牌放进 URL 就能推，而且**比走 REST API 好**：API 那条路会把多个提交压成一个，
 *   `git push` 保留完整历史（实测 8 个提交一次推上去、历史完整）。见 AGENTS.md §7.3：
 *
 *     TOKEN=$(cat ~/.omitone-release.ghtoken | tr -d '\r\n')
 *     git -c credential.helper= push "https://x-access-token:${TOKEN}@github.com/TYT0807/Omitone.git" main
 *
 *   本工具的 `push` 子命令**保留作备选**（push 通道万一真不通时还能用），
 *   但打完 tag 要知道 tag 该指向哪个 sha —— API 提交会被 GitHub 重新签名，
 *   远端 sha 必然 ≠ 本地 sha，顺序反了会撞 `422 Object does not exist`。
 *
 * 子命令：
 *   push    --message-file <文件> [--branch=<目标>] <文件...>       提交到**你现在站的这一条**（目标现读，#155）
 *   release <tag> --notes-file <文件>         打 tag + 建 Release + 传两个附件
 *   preview                                   把**实验支线**那份构建发到独立的预览口（见下方通道闸）
 *   notes   <tag> --notes-file <文件>         **只改 Release 那一页的说明**，不动 tag、不动附件
 *   verify  <tag>                             核验远端状态（**发完必须跑一次**）
 *   replace-asset <tag>                       附件过期时按同名替换，不必重发整版
 *   check-msg <文件>                          只校验提交信息，不联网
 *   verify-expect                             只核对 verify 的**通道期望表**，不联网（#203）
 *   retry-selftest                            只核对**传输层退避重试**那张表，不联网也不读令牌（#104）
 *   swap-selftest                             只核对**附件替换的先后**那张表，不联网也不读令牌（#136）
 *   print-gate-selftest                       只核对**印刷记录闸**的挡线格，不联网也不读令牌（#192-A）
 *
 * ⚠️ **换附件一律走 `swapAsset()`：先把新字节传到暂存名，证到位了才删旧的、再改名顶上。**
 *   现场那一次（批次 334 收口）`npm run release -- preview` 第一发 EXIT=1：老顺序是先
 *   `DELETE` 旧附件再传新字节，而传字节那一发是**裸 fetch**（§7.3 规定写请求不许自动重发），
 *   它撞上 `fetch failed` 时下载口已经空了约 25 秒 —— 用户点下载看到的是 404。
 *   判据：`swapAsset()` 里三个落点的先后由**线上名单**回读，不许靠"我记得传完了"；
 *   任何一格断在半路都单独说话，且**旧附件在证到新字节在场之前一个字都不动**。
 *   逐格对照跑 `swap-selftest`，接线由 `npm run check` 第 42 项守着。
 *
 * ⚠️ **`api()` 只对「没答上」这一族重试，永远不重发可能已落库的写。** 现场那一次连红三发
 *   「远端没有分支 exp/1.3.3（fetch failed）」，而同一时刻 `git ls-remote` 读回的是提交号 ——
 *   错的是网络，不是仓库；老实现把这种抖动直接交回调用方，等于让人重跑整条发版链
 *   （而 `release` 那条链上有 `POST /git/refs` 与 `POST /releases`，重跑就是双写）。
 *   判据在 `apiRetryClass()`：读写只重「TLS 之前就没连上」，其余写类一律不重发；
 *   **404 / 403 / 401 一个字都不重试** —— 那道「远端必须有这一支」的闸靠的就是这个。
 *   逐格对照跑 `retry-selftest`，接线由 `npm run check` 第 42 项守着。
 *
 * ⚠️ **`verify` 的期望按通道取**（`verifyExpectations()`）：预览那一发的附件名、下载直链、
 *   "tag 落后于哪一条分支"都不是正式通道那一套。以前写死按正式通道问，于是
 *   `verify preview` **恒红三条结构上不可能成立的断言**（要 `omitone.zip` 与
 *   `Omitone-manual.pdf` 这两个正式名字、要 `latest/download/omitone.zip` 能用、
 *   要 tag 不落后 `main`）—— 而六件套第 ⑥ 件每轮都要跑它，恒红的验收等于没有验收。
 *   判据全在 `verify-expect` 那 10 格里离线跑，改期望表不必真发一次版才测得到。
 *
 * ⚠️ `notes` 这个子命令是**为了堵一类漂移**才加的：以前"合并说明"都是临时 curl 直接
 *   PATCH 线上那一页，**从没回写 `release-notes-<版本>.md`**（2026-11-14 实测两边各缺半 ——
 *   线上少了批次 38/40/44 的三段，源文件少了批次 33/34 的四段，而且都没人报警）。
 *   规矩：**说明只改源文件，然后 `notes` 把源文件推上去**；`verify` 会逐字比那两份。
 *
 * ⚠️ **通道闸（`tools/channel-gate.js`）**：`release` 与 `replace-asset` 这两条会改
 *   「同学点下载拿到的那一份字节」，所以它们先看 `manifest.version_name` ——
 *   带 `experimental`（当前工作树是 1.3.1 实验支线）就当场挡下并给出口，**不联网、不读令牌**。
 *   这一条不是装饰：`replace-asset` 取的本地包是按**当前工作树的版本号**推的，
 *   在实验支线上跑它，上传的就是实验版那份，而附件名仍是线上的 `omitone.zip` ——
 *   命令照样打印成功，README 那条永久直链却从此给所有人发实验版（AGENTS §3.8）。
 *   `verify` / `notes` / `push` 不受影响（只读核验是发版流程**必跑**的一发，挡死它就是造一条恒红的守卫）。
 *
 * 令牌：优先读环境变量 GITHUB_TOKEN，其次读**用户主目录**下的
 *   `~/.omitone-release.ghtoken` —— 用户主目录下的一个文件。
 *
 * ⚠️ 令牌路径**刻意放在仓库之外**，原因是安全，不是随手：
 *   1) 仓库内的文件哪怕 .gitignore 挡住了，也随时可能被 `git add -f`、
 *      被别的工具打包、或被 AI 自己误读进上下文；用户在 Windows 下还有 OneDrive 同步
 *      （主目录下的一部分会被同步到云端）等意外扩散途径。
 *   2) 放在用户主目录 + 收紧 ACL（只允许本账户读写）二者叠加，
 *      仓库怎么折腾都不会碰到它。
 *   3) 这个文件按**有效期内复用**来用：当前那枚 PAT 的有效期由用户自己定（2026-11-21 起是一个月），
 *      每轮发预览包都直接读它 —— **不要**催用户 revoke，也不要主动删它（口径见 AGENTS.md §7.5）。
 *
 *   为什么以"文件"为准而不是环境变量：本机实测让令牌经环境变量传入
 *   连续 3 次都是空值（见 AGENTS.md §7.6），只有写文件这条通路是可靠的。
 *   所以设计成"把文件放对地方"，而不是去赌环境变量。
 *
 * ⚠️ 附件名由本脚本**写死**，不接受参数 —— 这是刻意的：
 *   README 顶部的下载入口用的是 GitHub 的永久链接
 *   `https://github.com/<owner>/<repo>/releases/latest/download/omitone.zip`，
 *   它按**附件名**取最新一版的附件。一旦附件改名或带上版本号，这个链接立刻失效，
 *   而失效的表现是"新用户点下载看到 404"——不会报错、不会留日志，只有人默默走掉。
 */
'use strict';

var fs = require('fs');
var path = require('path');
var execFileSync = require('child_process').execFileSync;
var crypto = require('crypto');

var ROOT = path.join(__dirname, '..');
var channelGate = require('./channel-gate.js');
var routeProbe = require('./route-probe.js');   // 通路预检：只打印，永不拦线（队列 #308）
var manualPdf = require('./manual-pdf.js');   // 印刷记录闸：摘要口径只从这一份真源来（§2 #18，批次 431）
var OWNER = 'TYT0807';
var REPO = 'Omitone';
var API = 'https://api.github.com';
// ⚠️ 这一枚是**发布线**（Release 的 `target_commitish` 与核验时的基准分支），不是「代码提交到哪」。
//     `push` 曾经也用它，于是站在支线上跑一发就把台账写上了 main（2026-12-11 现场撞过，队列 #155）；
//     提交的目标分支现在从 `resolvePushTarget()` 现读，别再往这一枚上接。
var BRANCH = 'main';

/**
 * 固定附件名 —— 改这里等于改 README 的下载直链，别改。
 *
 * ⚠️ 附件名**必须是纯 ASCII**。GitHub 的上传接口会把非 ASCII 名字**悄悄洗掉**：
 * 实测传 `使用说明.pdf` 会返回 **201 成功**，但落在 Release 上的名字变成 `default.pdf`；
 * 而且从此**任何**非 ASCII 名字都返回 `422 already_exists`（它们被映射到同一个 `default.pdf`）。
 * 这个坑不改内容、不改状态码、只改名字 —— 不逐个核对附件名根本发现不了，
 * 而用户看到的就是 Release 页面上一个叫 `default.pdf` 的附件。
 *
 * 所以：仓库里的文件仍叫 `使用说明.pdf`（面向用户），**上传时的名字用 ASCII**。
 * `verify` 会逐个核对附件名，`check.js` 也会拦下非 ASCII 的附件名。
 */
var ASSETS = [
  { src: null, name: 'omitone.zip' },                 // src 在运行时按 manifest.version 推出
  { src: '使用说明.pdf', name: 'Omitone-manual.pdf' } // name 必须 ASCII（见上）
];

/**
 * 按扩展名判定二进制文件。
 *
 * 二进制必须走 base64 —— 当成 utf8 读会**静默损坏**内容：
 * PDF 会变成打不开的文件，而提交信息、接口返回码全都是成功的，看不出任何异常。
 * （这个坑在写本脚本时差点踩到：`使用说明.pdf` 正是要走这条路进仓库的）
 */
var BINARY_EXT = /\.(pdf|png|jpe?g|gif|webp|ico|zip|bin|woff2?|ttf|otf|mp4|mp3)$/i;

/**
 * 文本文件统一转成 LF 再上传。
 *
 * 为什么必须做：`git commit` 会按 `core.autocrlf` 与 `.editorconfig` 归一化换行符，
 * 而**走 API 提交是直接把磁盘字节塞进 blob，绕过了 git 的这一层**。
 *
 * 本仓库 `.editorconfig` 要求 `end_of_line = lf`，仓库里存的也确实是 LF，
 * 但工作区的 `.md` 是 CRLF（`core.autocrlf=true` 检出时转换的结果）。
 * 不归一化的话，提交上去的 README 会变成 CRLF —— 之后任何人
 * `git reset --hard` 再 `git diff`，都会看到**整个文件每一行都被改了**，
 * 真正的改动彻底淹没在里面。这类"看起来全变了"的 diff 最容易让人改错东西。
 */
function toLf(text) {
  return text.replace(/\r\n/g, '\n');
}

// ---------------------------------------------------------------------------
// 基础设施
// ---------------------------------------------------------------------------
function token() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  var file = tokenPath();
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  console.error('没有找到令牌。');
  console.error('请把令牌写进 ' + file);
  console.error('（文件里只放令牌本身，不要引号、不要换行）');
  console.error('（那份文件按有效期内复用来用，不必每次重发；只有在用户说了之后才删 —— 见 AGENTS.md §7.5）');
  process.exit(1);
}

/** 令牌文件路径：用户主目录，刻意在仓库之外（原因见文件头注释）。 */
function tokenPath() {
  return path.join(require('os').homedir(), '.omitone-release.ghtoken');
}

/**
 * 请求头**延迟构造** —— 不要把 `token()` 放在模块顶层。
 * 因为 `check-msg` 子命令只做本地校验、根本不需要令牌，
 * 顶层读令牌会让它在没令牌的机器上直接退出（那是没必要的失败）。
 */
var _headers = null;
function headers() {
  if (!_headers) {
    _headers = {
      'Authorization': 'Bearer ' + token(),
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'omitone-release',
      'Content-Type': 'application/json'
    };
  }
  return _headers;
}

/**
 * 传输层抖动的退避重试（队列 #104；起因是批次 293 那一次现场）。真源只有下面这一张表。
 *
 * 现场读数：发预览包连红三发「远端没有分支 exp/1.3.3（fetch failed）」，而同一时刻
 * `git ls-remote` 读回 `9efe336`；六发只读探针 ok 4 / bad 2，错的是
 * `Client network socket disconnected before secure TLS connection was established` ——
 * **是 `api.github.com` 在抖，不是分支没推上去**。那一轮靠人隔二十来秒重跑蒙过去了，
 * 而六件套第 ⑥ 件每一轮收口都要跑这几条命令（判据原话见 AGENTS.md §7.3 末尾）。
 *
 * 三条边界，一条都不许含糊：
 *   1. **只补"没答上"那一族**：请求送到位而服务端回了 4xx 的，一律原样抛出 ——
 *      那道「远端必须有这一支」的闸一个字不放宽（把 404 重试成"最终通了"就等于把闸拆了）；
 *   2. **POST 不幂等**：只有「TLS 握手之前就没连上」那一族才重发 —— 那种请求没到达服务端；
 *      而 `socket hang up` 可能发生在服务端已经落库之后，重发等于凭空多建一个 ref
 *      或多一个提交对象（`already_exists` 那两处兜底救不了 `POST /git/refs`）；
 *   3. **重试要说话**：每一发都打印等了多久、第几发，用尽后抛出的消息点名发数；
 *      非幂等那一族用尽时还要说"可能已在服务端生效，先用只读命令查远端"。
 *
 * 逐格对照离线跑：`node tools/github-release.js retry-selftest`（不联网、不要令牌、不真睡）。
 */
var API_RETRY_DELAYS_MS = [20000, 45000];

/** 幂等方法：同一发重问一次不会改变远端的状态。 */
var API_IDEMPOTENT_METHODS = ['GET', 'HEAD', 'PUT', 'DELETE', 'PATCH'];

/** 握手之前就没连上 —— 请求没到达服务端，任何方法都可以重发。 */
var API_PRE_CONNECT_RE = /before secure TLS|TLSConnectError|SecuringConnectError|ECONNREFUSED|getaddrinfo|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT|ConnectTimeoutError/i;

/** 连上之后才断 —— 服务端可能已经收到这一发，只有幂等方法重发。 */
var API_TRANSPORT_RE = /fetch failed|socket hang up|ECONNRESET|EPIPE|other side closed|socket closed|UND_ERR_HEADERS|UND_ERR_BODY|UND_ERR_SOCKET|WebSocketHandshake/i;

/**
 * 这一发该不该重试。交回 `''` = 不该（把服务端的答案原样交出去）。
 * 纯函数：判据要能离线一格一格钉住，改期望表不必真发一次版才测得到（同 `verify-expect` 那一族）。
 */
function apiRetryClass(method, status, errMsg) {
  var m = String(method || '').toUpperCase();
  var idempotent = API_IDEMPOTENT_METHODS.indexOf(m) >= 0;
  var msg = String(errMsg || '');
  if (API_PRE_CONNECT_RE.test(msg)) return idempotent ? 'pre-connect' : 'pre-connect-write';
  if (API_TRANSPORT_RE.test(msg)) return idempotent ? 'transport' : '';
  var code = Number(status) || 0;
  if (code >= 500 || code === 429) return idempotent ? 'http' : '';
  return '';
}

/** 单独抽出来是为了逐格对照能把"等 20 秒"换成"记一笔"，自测一轮不到一秒。 */
var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

async function api(method, urlPath, body) {
  var attempts = API_RETRY_DELAYS_MS.length + 1;
  var msg = '';
  var sent = 0;
  for (var i = 0; i < attempts; i++) {
    var res = null;
    var text = '';
    var why = '';   // ⚠️ 每一发重算 —— 摊在循环外面时，一旦抖过一发，后面真通了也读不回来（自测第一跑就撞在这条上）
    sent++;
    try {
      var opts = { method: method, headers: headers() };
      if (body !== undefined) opts.body = JSON.stringify(body);
      res = await fetch(API + urlPath, opts);
      text = await res.text();
    } catch (e) {
      msg = String((e && e.message) || e);
      why = apiRetryClass(method, 0, msg);
    }
    if (!why && res) {
      if (res.ok) {
        if (sent > 1) console.log('  ↻ 第 ' + sent + '/' + attempts + ' 发通了：' + method + ' ' + urlPath);
        var json = null;
        try { json = JSON.parse(text); } catch (eParse) {}
        return json;
      }
      msg = method + ' ' + urlPath + ' → ' + res.status + ' ' + text.slice(0, 400);
      why = apiRetryClass(method, res.status, '');
    }
    // 服务端答了、或答不上来但不是抖动那一族：原样交出去，任何闸都不许因此变松
    if (!why) {
      // ⚠️ 唯一的加话是"这一发可能已生效"：请求发出去了却没拿到回答，而写类重跑就是双写。
      //    它不改状态码、不改判定 —— 那道「远端必须有这一支」的闸照旧拿到原样那句。
      var hazard = !res && API_IDEMPOTENT_METHODS.indexOf(String(method).toUpperCase()) < 0;
      throw new Error(msg + (hazard
        ? ' —— 这一发**可能已在服务端生效**（请求已发出、没拿到回答），而 POST 不幂等：' +
          '先用只读命令查远端（git ls-remote／verify）再决定重跑'
        : ''));
    }
    if (i < attempts - 1) {
      console.log('  ↻ ' + method + ' ' + urlPath + ' ' + why + '，等 ' +
        Math.round(API_RETRY_DELAYS_MS[i] / 1000) + ' 秒后发第 ' + (i + 2) + '/' + attempts + ' 发');
      await sleep(API_RETRY_DELAYS_MS[i]);
    }
  }
  var tail = '（重试 ' + sent + '/' + attempts + ' 发仍是' +
    (/pre-connect/.test(why) ? '连不上' : '没答上') + '）';
  if (API_IDEMPOTENT_METHODS.indexOf(String(method).toUpperCase()) < 0) {
    tail += ' —— POST 不幂等，这一发**可能已在服务端生效**：先用只读命令查远端（git ls-remote／verify）再决定重跑';
  }
  throw new Error(msg + tail);
}

var base = '/repos/' + OWNER + '/' + REPO;

function git(args, quiet, timeoutMs) {
  var opts = {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 60 * 1024 * 1024,
    stdio: quiet ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'inherit', 'inherit']
  };
  // ⚠️ 只有「对齐本地」那一族带硬超时：git 通道单独不通时 `fetch` 是**挂死**而不是报错（队列 #161，实测 90 秒没返回）
  if (timeoutMs) opts.timeout = timeoutMs;
  return execFileSync('git', args, opts);
}

function manifestVersion() {
  var m = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));
  return m.version;
}

/**
 * 某一版 Release 说明的**源文件**（`release-notes-<版本>.md`，版本号不带 v 前缀）。
 *
 * ⚠️ 找不到就返回 null，**不猜**："取目录里最新的那份"会在新版本刚建目录、
 * 说明还没落地时，把上一版的说明当成这一版的真源去比 —— 那是一条**恒红**的守卫，
 * 而恒红的守卫和没有守卫一样害人（AGENTS.md §5）。
 */
function notesPathFor(tag) {
  var version = String(tag || '').replace(/^v/, '');
  var file = path.join(ROOT, 'release-notes-' + version + '.md');
  return fs.existsSync(file) ? file : null;
}

/**
 * 说明里的**段标题**（每段开头 `**…**` 那一句），只用来在漂移时**点名是哪几段对不上**。
 *
 * ⚠️ 它**不是**判据 —— 判据是上面那次逐字比对。标题两边都可能改写
 * （同一件事换一种说法），拿它当判据会误报；只当"红的时候先告诉你往哪儿看"。
 */
function paraTitles(text) {
  var out = [];
  String(text).split(/\r?\n/).forEach(function (line) {
    var m = /^\*\*(.+?)\*\*/.exec(line.trim());
    if (m) out.push(m[1].replace(/\s+/g, ' ').slice(0, 24));
  });
  return out;
}

/**
 * 本地构建产物 `dist/omitone-<版本>.zip` 是不是**比要打进包的那批源文件还旧**。
 *
 * 为什么问这个：verify 原来只把**线上附件**跟**本地 dist** 比。可 dist 自己会过期 ——
 * 忘了 `npm run build` 时，两边都是旧包、逐字节一致，于是它打印
 * 「✓ 改动涉及的附件都已换成最新内容，用户下载到的东西是对的」，
 * 而工作区里的 `page.js` 早就是新的一份（2026-11-14 实测就撞在这条上：
 * 批次 51 已经拼进 page.js，verify 仍说包是对的）。
 * **那是假绿，比不查更糟** —— 它替你确认了一件没确认的事。
 *
 * 判据用 mtime，不比 zip 内容：比较的对象是"构建之后源码有没有再动过"，
 * 而 mtime 误判的方向是**多报一次红**（提示你重跑 build，无害），不会漏报。
 */
function distFreshness(version) {
  var zip = path.join(ROOT, 'dist', 'omitone-' + version + '.zip');
  if (!fs.existsSync(zip)) return { zip: null };
  var zipMtime = fs.statSync(zip).mtimeMs;
  var INCLUDE = (function () {
    try {
      var bs = fs.readFileSync(path.join(ROOT, 'tools', 'build.js'), 'utf8');
      var m = bs.match(/var INCLUDE\s*=\s*\[([\s\S]*?)\]/);
      if (!m) return null;
      return m[1].split(',').map(function (s) {
        return s.trim().replace(/^['"]|['"]$/g, '');
      }).filter(Boolean);
    } catch (e) { return null; }
  })();
  if (!INCLUDE) return { zip: zip, includeBroken: true };
  var newest = null;
  var walk = function (p, depth) {
    var st;
    try { st = fs.statSync(p); } catch (e) { return; }
    if (st.isDirectory()) {
      if (depth > 2) return;
      fs.readdirSync(p).forEach(function (name) { walk(path.join(p, name), depth + 1); });
      return;
    }
    if (!newest || st.mtimeMs > newest.mtimeMs) {
      newest = { file: path.relative(ROOT, p).replace(/\\/g, '/'), mtimeMs: st.mtimeMs };
    }
  };
  INCLUDE.forEach(function (entry) { walk(path.join(ROOT, entry), 0); });
  if (!newest) return { zip: zip, newest: null };
  return { zip: zip, newest: newest, stale: newest.mtimeMs > zipMtime };
}

/**
 * 提交信息主题的字数上限。
 *
 * GitHub 文件列表右侧那一列的提交信息只放得下 30~40 字，超了就截断成"…"，
 * 一列下来全是省略号。取 30 留点余量。
 */
var MSG_SUBJECT_MAX = 30;

/**
 * 提交信息的形状检查。
 *
 * 为什么在**提交这一端**拦，而不是只写进文档：
 * 文档只能提醒，而"顺手把整段说明写进提交正文"是非常自然的动作。
 * 而提交正文会**原样出现在 GitHub 文件列表的悬停卡片里** ——
 * 用户反馈过"把光标放过去会出现一大堆东西，看起来很不干净"。
 *
 * 实测接手时的情况：最近 25 条提交，主题平均 35 字、最长 60 字；
 * **25 条全都带正文**，正文平均 446 字、最长 834 字 —— 悬停出来就是一大块字。
 *
 * 详细说明请写进 `CHANGELOG.md`（它本来就是"为什么"的唯一真源），别在这儿重复一遍。
 */
function checkMessageShape(message) {
  var lines = String(message).split('\n');
  var subject = lines[0];
  var body = lines.slice(1).join('\n').trim();
  var problems = [];

  if (!subject.trim()) problems.push('主题是空的');
  if (subject.length > MSG_SUBJECT_MAX) {
    problems.push('主题 ' + subject.length + ' 字，超过 ' + MSG_SUBJECT_MAX +
      ' 字（文件列表那一列放不下，会被截断成"…"）');
  }
  if (body) {
    problems.push('带了 ' + body.length + ' 字正文 —— GitHub 悬停那张卡片会把正文整段显示出来；' +
      '详细说明请写进 CHANGELOG.md');
  }
  var prefix = subject.match(/^([A-Za-z]+)(\(.+?\))?!?:/);
  if (prefix) {
    problems.push('用了英文类型前缀「' + prefix[1] + ':」—— 本项目统一不用前缀，' +
      '和中文主题混排在一起很显脏');
  }
  return problems;
}

/** 只校验提交信息，不碰网络、不需要令牌。用法：check-msg <文件> */
function cmdCheckMsg(file) {
  if (!file) throw new Error('check-msg 需要一个提交信息文件');
  var message = fs.readFileSync(path.resolve(ROOT, file), 'utf8').replace(/\s+$/, '');
  var problems = checkMessageShape(message);
  if (problems.length) {
    console.error('提交信息不合格：');
    problems.forEach(function (p) { console.error('  · ' + p); });
    console.error('\n现在第一行: ' + String(message).split('\n')[0]);
    process.exitCode = 1;
    return;
  }
  var subject = String(message).split('\n')[0];
  console.log('提交信息合格：「' + subject + '」（' + subject.length + ' 字，无正文）');
}

function parseArgs(argv) {
  var flags = {};
  var positional = [];
  for (var i = 0; i < argv.length; i++) {
    if (argv[i].slice(0, 2) === '--') {
      flags[argv[i].slice(2)] = argv[i + 1] && argv[i + 1].slice(0, 2) !== '--' ? argv[++i] : true;
    } else {
      positional.push(argv[i]);
    }
  }
  return { flags: flags, positional: positional };
}

// ---------------------------------------------------------------------------
// 提交目标分支的判定（队列 #155）
//
// 为什么要有这一格，而不是在文档里写一句「推支线时记得带分支」：
//   2026-12-11 站在 `exp/1.3.3` 上跑 `npm run release -- push …`（三份台账 + `tools/check.js`），
//   日志首行 `远端 main = …`、末行 `main → …`，**全程没说它在写发布线**，通道闸也放行
//   （那一族按「提交代码不属于提供下载」划在不受影响里 —— 对，但它没料到 `push` 只有一个落点）。
//   事故不是"少打了一行字"，是**默认值指错了方向**，所以默认值必须改，光加提示没用。
// ---------------------------------------------------------------------------

/** 站在别的分支上时唯一允许推到发布线的那一份（AGENTS §3.8：`main` 只动 `README.md`）。 */
var CROSS_ALLOWED = ['README.md'];

/**
 * 现在站在那一条分支 —— 三态各占一格（§2 #12）：`branch` / `detached` / `unreadable`。
 * 后两态不许塌进「没有分支」，更不许因此挑一条默认值：那正是这一族出事的形状。
 */
function currentRef() {
  var out;
  try {
    out = String(git(['rev-parse', '--abbrev-ref', 'HEAD'], true) || '').trim();
  } catch (e) {
    return { state: 'unreadable', name: '', why: String((e && e.message) || e).split(/\r?\n/)[0].slice(0, 120) };
  }
  if (!out) return { state: 'unreadable', name: '', why: '回包是空的' };
  if (out === 'HEAD') return { state: 'detached', name: 'HEAD', why: '分离头指针，读不出分支名' };
  return { state: 'branch', name: out, why: '' };
}

/**
 * 纯函数：`--branch` 的原值 + 当前分支 + 本次要动的文件 → 该推到哪一条。
 * 返回 `{ ok, target, cross, problems }`；`ok === false` 时调用方必须**一个字节都不发**。
 * 不碰网络、不读令牌，所以能离线逐格对照（出口：`push-selftest`）。
 */
function resolvePushTarget(o) {
  var cur = o.cur || { state: 'unreadable', name: '', why: '没交当前分支的读数' };
  var raw = o.flagBranch;
  var problems = [];
  var target = '';

  if (raw === true) {
    problems.push('`--branch` 后面没带值 —— 空目标不等于"那就用默认"，猜一条正是这一族出事的地方');
  } else if (typeof raw === 'string' && raw.trim()) {
    target = String(raw).trim().replace(/^refs\/heads\//, '');
  } else if (cur.state === 'branch') {
    target = cur.name;
  } else {
    problems.push(cur.state === 'detached'
      ? '现在是分离头指针，没有分支名可以当默认目标 —— 要推哪一条请写 `--branch=`'
      : '当前分支读不出（' + (cur.why || '没有读数') + '）—— 读不出不是"没有分支"，更不能挑一条默认的');
  }

  if (target && (/[\s]/.test(target) || /^[-~^:]/.test(target))) {
    problems.push('目标分支名「' + target + '」带着空白或以 `-~^:` 开头 —— 这一串要进 ref 路径，不猜它想写什么');
    target = '';
  }

  // 跨分支：只许「把门面推到发布线」这一种，且动的文件必须全在门面那一族里（含 --delete）
  var cross = !!target && target !== cur.name;
  if (cross) {
    if (target !== BRANCH) {
      problems.push('跨分支只许推到发布线 ' + BRANCH + '，这次要写的是 ' + target +
        '（站在 ' + (cur.name || '（读不出）') + ' 上）');
    }
    var touched = (o.files || []).concat(o.deletions || []).map(function (p) {
      return String(p).replace(/\\/g, '/');
    });
    var off = touched.filter(function (p) { return CROSS_ALLOWED.indexOf(p) < 0; });
    if (off.length) {
      problems.push('跨分支只放门面那一族（' + CROSS_ALLOWED.join(' / ') + '），这次带了 ' +
        off.length + ' 份不是：' + off.slice(0, 6).join(' / ') + (off.length > 6 ? ' …' : ''));
    }
  }

  return { ok: problems.length === 0 && !!target, target: target, cross: cross, problems: problems };
}

// ---------------------------------------------------------------------------
// 写完远端之后的**两本账**（队列 #161）
//
// 现场起因（批次 360 记一次、批次 361 又撞一次，板上已数到第七发）：REST 已经把提交写上去
// 并且回包了，收尾那步裸 `git fetch origin <目标>` 在 git 通道单独不通时抛 `Command failed`
// （或干脆挂死）⇒ 整发退出码 1，而远端**已经写成**。把成功印成失败比失败更坏：下一发要么把
// 同一棵树重推一遍，要么以为没推而漏推。所以这两件事必须分账，且退出码只由 A 账定。
//
// A 账的证人**不依赖本地 git**：把「我发出去的那几枚 blob」与「远端那一发的树」逐枚比 ——
// 整棵树等不等只作旁证（本地常有没推的改动，拿它当判据会恒红）。
// ---------------------------------------------------------------------------

/** 对齐那一步的硬上限（毫秒）。90 秒是现场量回来的：补跑一发独立 `git fetch` 到 90 秒仍未返回。 */
var ALIGN_STEP_MS = 90000;

/**
 * 「对齐本地」专用的 git：**永不抛出**，把挂死／失败／成功分格交回来（队列 #161）。
 * 只有这一族这么做 —— 别处的 `git()` 照旧抛，那里"红"就是真红，包一层不抛会把失败吃掉。
 */
function gitAlignStep(args, ms) {
  var t0 = Date.now();
  try {
    var out = git(args, true, ms);
    return { state: 'ok', out: String(out || '').trim(), ms: Date.now() - t0 };
  } catch (e) {
    var el = Date.now() - t0;
    // 挂死与报错是两格：`timeout` 到点是杀进程（带 signal/ETIMEDOUT），命令自己红是 stderr 有话
    var timed = el >= Math.floor(ms * 0.9) || String((e && e.code) || '') === 'ETIMEDOUT' || !!(e && e.signal);
    var why = String((e && e.stderr) || (e && e.message) || e).split(/\r?\n/).filter(Boolean)[0] || '（没读到原因）';
    return { state: timed ? 'timeout' : 'failed', why: why.slice(0, 160), ms: el };
  }
}

/**
 * 只读回证：远端那一发的树里，我发出去的那几份字节在不在、删除的那几份没回来。
 * 交回 `{ state: 'proven'|'differ'|'partial'|'unreadable', stage, … }`；读不出单独占一格。
 *
 * ⚠️ **两发**，不是一发：`GET /git/commits/<sha>` 回的 `tree` 只是**引用**（`{url, sha}`），
 *    清单要再问 `GET /git/trees/<treeSha>?recursive=1`。批次 362 现场踩过 —— 按"一发带回可枚举清单"
 *    写出来的回证在真接口上恒读成 `unreadable`，把已经写成的那一发判成 A 账没过（假红，方向与"空尺"相反）。
 *    `recursive=1` 承重：不带它，`tools/xxx.js` 这种嵌套路径根本不在清单里，逐枚比会全数读成"没写成"。
 */
async function remoteWriteProof(commitSha, sent, dels) {
  if (!commitSha) return { state: 'unreadable', stage: 'commit', why: '提交号本身没拿到' };
  function whyOf(e) { return String((e && e.message) || e).split(/\r?\n/).filter(Boolean)[0].slice(0, 200); }

  var cj = null;
  var cjWhy = '';
  try {
    cj = await api('GET', base + '/git/commits/' + commitSha);
  } catch (e) { cjWhy = whyOf(e); }
  var treeSha = cj && cj.tree && cj.tree.sha ? String(cj.tree.sha) : '';
  if (!treeSha) {
    return { state: 'unreadable', stage: 'commit', why: cjWhy || ('提交回包里读不到 tree 那枚号（' + (cj ? typeof cj.tree : '空回包') + '）') };
  }

  var tj = null;
  var tjWhy = '';
  try {
    tj = await api('GET', base + '/git/trees/' + treeSha + '?recursive=1');
  } catch (e) { tjWhy = whyOf(e); }
  if (!tj || !Array.isArray(tj.tree)) {
    return { state: 'unreadable', stage: 'tree', why: tjWhy || ('树 ' + treeSha.slice(0, 7) + ' 的清单读不出来（' + (tj ? typeof tj.tree : '空回包') + '）') };
  }

  var byPath = {};
  tj.tree.forEach(function (t) { if (t && t.path) byPath[t.path] = t; });
  var mismatch = [];
  var missing = [];
  (sent || []).forEach(function (b) {
    var got = byPath[b.path];
    if (!got) missing.push(b.path);
    else if (got.sha !== b.sha) mismatch.push(b.path);
  });
  var delStill = (dels || []).filter(function (p) { return !!byPath[p]; });
  // 树被截断时"路径不在名单里"不能读成"没写成"（§2 #12：不知道就是不知道）
  var state = (mismatch.length || delStill.length) ? 'differ'
    : missing.length ? (tj.truncated ? 'partial' : 'differ')
    : 'proven';
  return {
    state: state, stage: 'compare', why: cjWhy + tjWhy, mismatch: mismatch, missing: missing, delStill: delStill,
    truncated: !!tj.truncated, enumerated: tj.tree.length, sentCount: (sent || []).length,
    delCount: (dels || []).length, remoteTree: treeSha
  };
}

/**
 * 纯函数：两本账各自定态 → 该印的那几句 + 退出码（队列 #161）。
 * 输入全是**已经量回来的读数**；任何一格读不出都单独说话，不许塌进另一本账。
 * 返回 `{ remote, local, exit, lines }`；`remote` ∈ written/unproven/differ/unreadable，
 * `local` ∈ aligned/not-aligned/skipped-cross/unreadable。
 */
function pushSyncLedgers(o) {
  o = o || {};
  var target = String(o.target || '');
  var commitSha = String(o.commitSha || '');
  var patchSha = String(o.patchSha || '');
  var proof = String(o.proof || '');
  var fetchState = String(o.fetch || '');
  var resetState = String(o.reset || '');
  var headState = String(o.head || '');
  var cross = !!o.cross;
  var short = commitSha ? commitSha.slice(0, 7) : '（没拿到）';
  var lines = [];

  var remote = !commitSha ? 'unreadable'
    : !patchSha ? 'unproven'
    : patchSha !== commitSha ? 'differ'
    : proof === 'proven' ? 'written'
    : proof === 'differ' ? 'differ'
    : 'unproven';

  var local = cross ? 'skipped-cross'
    : fetchState === 'timeout' || fetchState === 'failed' ? 'not-aligned'
    : fetchState !== 'ok' ? 'unreadable'
    : resetState !== 'ok' ? 'not-aligned'
    : headState === 'match' ? 'aligned'
    : headState === 'ok' ? 'not-aligned'
    : 'unreadable';

  lines.push('两本账（AGENTS §7.3：API 提交会被重签，"远端写成"与"本地对齐"从来是两件事）：');
  if (remote === 'written') {
    lines.push('  A 账 远端：已写成 ' + short + ' —— ' + target + ' 的头就是这一发，' +
      (o.sentCount === undefined ? '字节' : o.sentCount + ' 份') + '逐枚比过' +
      (o.delCount ? '，删除 ' + o.delCount + ' 项都不在那棵树里' : '') + '，整棵树 ' + String(o.remoteTree || '').slice(0, 7));
  } else if (remote === 'unproven') {
    lines.push('  A 账 远端：那一发**大概**已写成 ' + short + '，但字节回证没做成（' +
      (o.proofWhy || proof || '回读没跑') + '）—— 读不出不是"已写成"，这一格红');
  } else if (remote === 'differ') {
    var off = (o.mismatch || []).concat(o.delStill || []);
    var diffWhy = !patchSha ? 'PATCH 回包没带分支头那枚号'
      : patchSha !== commitSha ? '回包说头是 ' + patchSha.slice(0, 7)
      : '回读的树里有 ' + off.length + ' 处对不上：' + off.slice(0, 5).join(' / ');
    lines.push('  A 账 远端：' + short + ' **不是我发出去的那一发**（' + diffWhy + '）');
  } else {
    lines.push('  A 账 远端：读不出（' + (o.proofWhy || '连提交号都没拿到') + '）—— 这一格单独占一格，不许读成写成或没写成');
  }

  if (cross) {
    lines.push('  B 账 本地：按设计没动 —— 这一发改的是 ' + target + '，你还站在 ' + (o.curName || '（读不出）') +
      ' 上；`reset --hard` 挪的是当前那条线的指针，跟着 reset 等于串线');
  } else if (local === 'aligned') {
    lines.push('  B 账 本地：已对齐到 ' + short + '（fetch ' + o.fetchMs + 'ms / reset ' + o.resetMs + 'ms）');
  } else if (local === 'not-aligned') {
    lines.push('  B 账 本地：**没对齐** —— 原因：' +
      (fetchState === 'timeout' ? '`git fetch origin ' + target + '` 到点被掐断（硬上限 ' +
          Math.round((o.alignMs || 0) / 1000) + ' 秒，那一发没返回；git 通道单独不通那一族）'
        : fetchState === 'failed' ? '`git fetch` 直接红：' + (o.fetchWhy || '（没读到原因）')
        : resetState === 'failed' ? '`git reset --hard ' + short + '` 红：' + (o.resetWhy || '（没读到原因）')
        : headState === 'ok' ? 'reset 跑完了但本地头仍不是这一发（' + (o.headOut || '（读空）') + '）'
        : '（读数对不上任何一格）'));
    lines.push('     本地头还停在 ' + (o.localHead || '（读不出）') + '；这不影响下一次发版（parent 走 API 现读），只影响你 `git log` 看到的历史');
    lines.push('     要补对齐单独跑：`git -c credential.helper= fetch <带令牌的 URL> ' + target + '` 然后 `git reset --hard ' + short + '`（令牌走 §7.3 那枚文件，别进命令行历史）');
  } else if (local === 'unreadable') {
    lines.push('  B 账 本地：对不对齐读不出（' + (o.headWhy || '本地头现读失败') + '）—— 这一格不许塌进"已对齐"，也不许据此说 A 账没成');
  }

  lines.push('  ⇒ 退出码由 A 账定：' + (remote === 'written'
    ? '本轮内容已在远端，' + (local === 'aligned' ? '本地也对齐了' : '本地那一格单独说话') + ' ⇒ 0'
    : 'A 账没过 ⇒ 1（不许打印成功）'));
  return { remote: remote, local: local, exit: remote === 'written' ? 0 : 1, lines: lines };
}

// ---------------------------------------------------------------------------
// push：把工作区的改动提交到「现在站的这一条」分支（`--branch=` 可换，见上）
//
// API 提交会被 GitHub 重新签名（页面上显示 Verified），远端 sha 必然 ≠ 本地 sha，
// 所以提交完要把本地对齐过去 —— 但「对齐」现在单独占一格（队列 #161）：它红只挪 B 账，
// 不再把「远端已写成」印成整发失败。
// ---------------------------------------------------------------------------
async function cmdPush(files, messageFile, deletions, flagBranch) {
  // ⚠️ 目标分支排在**读文件与发请求之前**：不合格就一个字节都不发，连提交信息都不必读（队列 #155）
  var cur = currentRef();
  var want = resolvePushTarget({ flagBranch: flagBranch, cur: cur, files: files, deletions: deletions });
  if (!want.ok) {
    console.error('目标分支这一格没过，本次一个字节都没发出去：');
    want.problems.forEach(function (p) { console.error('  · ' + p); });
    console.error('现在读到：当前 ' + (cur.name || '（读不出）') + '（' + cur.state + '） / 目标 ' +
      (want.target || '（没定下来）'));
    console.error('规矩：默认推到你**现在站的这一条**；跨分支只许把门面 ' + CROSS_ALLOWED.join(' / ') +
      ' 推到发布线 ' + BRANCH + '（AGENTS §3.8）。');
    console.error('逐格对照：node tools/github-release.js push-selftest');
    throw new Error('目标分支没对上，本次没有提交任何东西');
  }
  var target = want.target;
  console.log('目标分支 ' + target + ' ← 你现在在 ' + (cur.name || '（读不出）') +
    (want.cross ? '（跨分支：只放了门面那一族）' : ''));

  if (!files.length && !deletions.length) throw new Error('push 需要至少一个文件路径或 --delete');
  if (!messageFile) throw new Error('push 需要 --message-file');

  var message = fs.readFileSync(path.resolve(ROOT, messageFile), 'utf8').replace(/\s+$/, '');

  // ⚠️ 形状检查放在**任何网络请求之前**：不合格就一个字节都不发出去，
  //    避免"提交了一半才发现信息不合格"
  var shapeProblems = checkMessageShape(message);
  if (shapeProblems.length) {
    console.error('提交信息不合格，已在发起任何请求之前拦下：');
    shapeProblems.forEach(function (p) { console.error('  · ' + p); });
    console.error('\n现在第一行: ' + String(message).split('\n')[0]);
    console.error('规则与原因见 AGENTS.md §3 第 5 条。');
    throw new Error('提交信息不合格，本次没有提交任何东西');
  }

  // 通路预检：把「连不上」拆成钉死／要代理／没路／到不了几格再联网（只打印，§7.3）
  await routeProbe.precheck('push ' + target);
  var ref = await api('GET', base + '/git/ref/heads/' + target);
  var parentSha = ref.object.sha;
  var parent = await api('GET', base + '/git/commits/' + parentSha);
  console.log('远端 ' + target + ' = ' + parentSha.slice(0, 7));

  var tree = [];
  for (var i = 0; i < files.length; i++) {
    var relPath = files[i].replace(/\\/g, '/');
    var abs = path.join(ROOT, relPath);
    if (!fs.existsSync(abs)) throw new Error('文件不存在: ' + relPath);

    var buf = fs.readFileSync(abs);
    var isBinary = BINARY_EXT.test(relPath) || buf.indexOf(0) !== -1;
    // 二进制走 base64；判错的话文件会被静默写坏，所以扩展名与 0 字节双重判断。
    // 文本一律归一化成 LF —— 见 toLf() 的说明，不归一会污染整个仓库的 diff。
    var blob = await api('POST', base + '/git/blobs', isBinary
      ? { content: buf.toString('base64'), encoding: 'base64' }
      : { content: toLf(buf.toString('utf8')), encoding: 'utf-8' });
    tree.push({ path: relPath, mode: '100644', type: 'blob', sha: blob.sha });
    console.log('  blob ' + relPath + ' → ' + blob.sha.slice(0, 7) +
      (isBinary ? '  [' + (buf.length / 1024).toFixed(1) + ' KB 二进制/base64]' : ''));
  }

  // 删除：tree 里把 sha 置为 null 即可
  deletions.forEach(function (relPath) {
    relPath = relPath.replace(/\\/g, '/');
    tree.push({ path: relPath, mode: '100644', type: 'blob', sha: null });
    console.log('  删除 ' + relPath);
  });

  // base_tree 必须带：不带的话整棵树会被替换成只有这几个文件
  var newTree = await api('POST', base + '/git/trees', { base_tree: parent.tree.sha, tree: tree });
  var commit = await api('POST', base + '/git/commits', {
    message: message, tree: newTree.sha, parents: [parentSha]
  });
  var commitSha = (commit && commit.sha) ? String(commit.sha) : '';
  console.log('  提交 → ' + (commitSha ? commitSha.slice(0, 7) : '（回包没带号）') +
    '  ' + String((commit && commit.message) || '').split('\n')[0]);

  // force 必须带：本地与远端的历史已经分叉，不加会 422 not a fast forward
  var upd = await api('PATCH', base + '/git/refs/heads/' + target, { sha: commitSha, force: true });
  var patchSha = (upd && upd.object && upd.object.sha) ? String(upd.object.sha) : '';
  console.log('  ' + target + ' → ' + (patchSha ? patchSha.slice(0, 7) : '（回包没带号）'));

  // ---- A 账：只读回证 —— 本地 git 通道挂不挂都与这一本无关（队列 #161 立的分账）----
  var sent = tree.filter(function (b) { return !!b.sha; });
  var delPaths = deletions.map(function (p) { return String(p).replace(/\\/g, '/'); });
  var pf = await remoteWriteProof(patchSha || commitSha, sent, delPaths);

  // ---- B 账：对齐本地。跨分支那一发**不许对齐**：`reset --hard` 挪的是「当前这条」分支的指针，
  //      站在支线上把门面推上发布线之后跟着 reset，等于把支线指针扔到发布线上去 —— 那不是对齐，是串线。
  var f = { state: '' };
  var r = { state: '' };
  var h = { state: '' };
  if (want.cross) {
    h = { state: '', out: '' };
  } else {
    console.log('\n对齐本地（不要 push，代价见 AGENTS.md §7.3）...');
    f = gitAlignStep(['fetch', 'origin', target], ALIGN_STEP_MS);
    if (f.state === 'ok') r = gitAlignStep(['reset', '--hard', commitSha], ALIGN_STEP_MS);
    else console.log('  fetch 那一发没成 ⇒ reset 不跑（硬指到一枚没下下来的对象上会更糟）');
    h = localHeadVs(commitSha);
  }

  var led = pushSyncLedgers({
    target: target, curName: cur.name, cross: want.cross, alignMs: ALIGN_STEP_MS,
    commitSha: commitSha, patchSha: patchSha, proof: pf.state, proofWhy: pf.why,
    sentCount: sent.length, delCount: delPaths.length, remoteTree: pf.remoteTree,
    mismatch: pf.mismatch, delStill: pf.delStill,
    fetch: f.state, fetchMs: f.ms, fetchWhy: f.why,
    reset: r.state, resetMs: r.ms, resetWhy: r.why,
    head: h.state, headOut: h.out, localHead: h.out
  });
  console.log('\n' + led.lines.join('\n'));
  if (led.exit) throw new Error('远端那一发的回证没做成（A 账=' + led.remote + '）—— 不许把这一发算成写成');
}

/** 本地头现读，只回三态：`match`（就是这一发）/ `ok`（读到但不是这一发）/ `unreadable`。 */
function localHeadVs(commitSha) {
  var st = gitAlignStep(['rev-parse', 'HEAD'], ALIGN_STEP_MS);
  if (st.state !== 'ok' || !st.out) return { state: 'unreadable', out: '', why: st.why || '本地头读不出' };
  return { state: st.out === commitSha ? 'match' : 'ok', out: st.out.slice(0, 7) };
}

/** 自测格的圈号表：编号从这一串里取，枚数由那一步自己打印，别在别处再抄一份（口径同批次 355）。 */
var CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
/** 尾号锚：最后一格整格被删时「按格数推连续」看不见，所以把它单独登记回来（不是枚数副本）。 */
var LAST_CELL_ID = '⑳';

// ---------------------------------------------------------------------------
// push-selftest：提交目标分支的逐格对照（队列 #155）
//
// **离线**：不联网、不读令牌、不动任何分支 —— 真跑那三格把 `fetch` 桩成一发 404，
// 任何请求都到不了服务端，所以它敢在 `npm test` 里跑。
// 用法：node tools/github-release.js push-selftest
// ---------------------------------------------------------------------------
async function cmdPushBranchSelftest() {
  var cells = [];
  function cell(id, label, ok, detail) {
    cells.push({ id: id, name: id + ' ' + label, ok: !!ok, detail: String(detail) });
  }
  function na(id, label, detail) {
    cells.push({ id: id, name: id + ' ' + label, ok: true, na: true, detail: String(detail) });
  }

  var RELEASE = BRANCH;            // 发布线那枚常量，自测里不另抄 'main'
  var BR = 'exp/1.3.3';
  function on(name) { return { state: 'branch', name: name, why: '' }; }

  // ---- 判据本体（纯表：任何机器上结论都一样） ----
  var T = [
    { id: '①', label: '站支线不带 --branch：目标就是你站的这一条，不是发布线',
      cur: on(BR), files: ['tools/check.js'], target: BR, cross: false },
    { id: '②', label: '--branch 与当前分支同名：放行，且不算跨分支（闸不许误伤自己那条线）',
      cur: on(BR), flag: BR, files: ['tools/check.js'], target: BR, cross: false },
    { id: '③', label: '跨到发布线只带门面：放行并标出 cross',
      cur: on(BR), flag: RELEASE, files: ['README.md'], target: RELEASE, cross: true },
    { id: '④', label: '跨到不是发布线的那一条：拒',
      cur: on(BR), flag: 'someone/else', files: ['README.md'], needle: '只许推到发布线' },
    { id: '⑤', label: '跨到发布线却带了非门面：拒且点名那一份',
      cur: on(BR), flag: RELEASE, files: ['README.md', 'tools/check.js'], needle: 'tools/check.js' },
    { id: '⑥', label: '--delete 也算动字节：删非门面同样点名拒',
      cur: on(BR), flag: RELEASE, dels: ['legacy/background-core.js'], needle: 'legacy/background-core.js' },
    { id: '⑦', label: '--branch 后面没带值：拒，不许猜一条默认',
      cur: on(BR), flag: true, needle: '没带值' },
    { id: '⑧', label: '分离头指针不带 --branch：拒（说得出是分离的）',
      cur: { state: 'detached', name: 'HEAD', why: '分离头指针，读不出分支名' }, needle: '没有分支名可以当默认目标' },
    { id: '⑨', label: '当前分支读不出不带 --branch：拒（与⑧各占一格，§2 #12）',
      cur: { state: 'unreadable', name: '', why: 'ENOENT git' }, needle: '更不能挑一条默认的' },
    { id: '⑩', label: '分离头指针 + 显式 --branch=发布线 + 只门面：放行（门面那条路不能被自己堵死）',
      cur: { state: 'detached', name: 'HEAD', why: '分离头指针，读不出分支名' }, flag: RELEASE,
      files: ['README.md'], target: RELEASE, cross: true },
    { id: '⑪', label: '比的是反斜杠归一后的形：src\\..\\README.md 不在门面名单里，拒',
      cur: on(BR), flag: RELEASE, files: ['src\\..\\README.md'], needle: 'src/../README.md' },
    { id: '⑫', label: 'refs/heads/ 前缀归一：站同一条分支写全 ref 也不算跨分支',
      cur: on(BR), flag: 'refs/heads/' + BR, files: ['tools/check.js'], target: BR, cross: false },
    { id: '⑬', label: '分支名带空白：拒（这一串要进 ref 路径，不猜）',
      cur: on(BR), flag: 'two words', needle: '空白' },
    { id: '⑭', label: '文件名单是空的也照样定出目标：没东西可提交归 cmdPush 那一格管',
      cur: on(BR), files: [], dels: [], target: BR, cross: false }
  ];
  T.forEach(function (t) {
    var r = resolvePushTarget({ flagBranch: t.flag, cur: t.cur, files: t.files, deletions: t.dels });
    if (t.target) {
      cell(t.id, t.label, r.ok && r.target === t.target && r.cross === t.cross,
        'ok=' + r.ok + ' target=' + (r.target || '（没定下来）') + ' cross=' + r.cross +
        (r.problems.length ? ' 拒因=' + r.problems[0].slice(0, 40) : ''));
    } else {
      var text = r.problems.join(' / ');
      cell(t.id, t.label, !r.ok && r.problems.length > 0 && text.indexOf(t.needle) >= 0,
        'ok=' + r.ok + ' 问题数=' + r.problems.length + ' 现读=' + (text || '（一条都没说）').slice(0, 70) +
        ' 要找「' + t.needle + '」');
    }
  });

  // ---- ⑮ 空尺禁令：两类都不许为空（全放行=拦不住，全拒=门面那条路断了） ----
  var nBlock = T.filter(function (t) { return !t.target; }).length;
  var nOpen = T.length - nBlock;
  cell('⑮', '表里「要拒」与「要放行」两类都在场', nBlock >= 1 && nOpen >= 1,
    '拒 ' + nBlock + ' 格 / 放行 ' + nOpen + ' 格 —— 少一类这一尺就在空转');
  // ---- ⑯ 两态不许互冒充：⑧ 与 ⑨ 的拒因必须落在不同的句子上 ----
  var whyDetached = resolvePushTarget({ cur: { state: 'detached', name: 'HEAD', why: '分离头指针，读不出分支名' } }).problems.join(' ');
  var whyUnreadable = resolvePushTarget({ cur: { state: 'unreadable', name: '', why: 'ENOENT git' } }).problems.join(' ');
  // ⚠️ 针脚只钉句子里**不靠插值**的那半截：`cur.why` 自己就写着「分离头指针」，拿它当证人等于让被检的那句话自证（反向验证 K4 撞出来的）。
  cell('⑯', '「分离头指针」与「读不出」各说各的，没塌成一格',
    whyDetached.indexOf('没有分支名可以当默认目标') >= 0 && whyUnreadable.indexOf('更不能挑一条默认的') >= 0 &&
    whyDetached !== whyUnreadable, 'detached=「' + whyDetached.slice(0, 40) + '」 unreadable=「' + whyUnreadable.slice(0, 40) + '」');

  // ---- ⑰~⑲ 真跑 cmdPush：证接线，不只证纯函数 ----
  var realFetch = globalThis.fetch;
  var realSleep = sleep;
  var realHeaders = _headers;
  var realToken = token;
  var realLog = console.log;
  var calls = [];
  var printed = [];
  var errLines = [];
  var realErr = console.error;
  var tokenCalls = 0;
  var tmpDir = '';
  var madeDir = '';
  try {
    _headers = { 'Authorization': 'Bearer selftest-stub' };
    token = function () { tokenCalls++; return 'selftest-stub'; };
    sleep = function () { return Promise.resolve(); };
    console.log = function () { printed.push(Array.prototype.slice.call(arguments).join(' ')); };
    // 任何一发都不给成功：这一族要证的是"该拒的拒在发之前"与"默认那一发问的是哪条 ref"，
    // 让它跑完就会去建提交 —— 404 是最便宜的「到此为止」（GET 不在重试那一族，当场交出来）。
    globalThis.fetch = async function (url, init) {
      var u = new URL(url);
      calls.push(String((init && init.method) || 'GET').toUpperCase() + ' ' + u.pathname);
      return { ok: false, status: 404, text: async function () { return '{"message":"selftest stop"}'; } };
    };
    console.error = function () { errLines.push(Array.prototype.slice.call(arguments).join(' ')); };
    tmpDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'omitone-e2e-push-'));
    var msgFile = path.join(tmpDir, 'msg.txt');
    fs.writeFileSync(msgFile, '自测用的提交主题\n', 'utf8');
    var cur = currentRef();

    calls.length = 0;
    printed.length = 0;
    if (cur.state !== 'branch') {
      na('⑰', '默认那一发问的 ref == 你现在站的这一条', '不适用：当前分支读不到（' + cur.state + '），纯表 ① 仍盯着默认值');
    } else {
      var e17 = '';
      try { await cmdPush(['README.md'], msgFile, [], undefined); } catch (e) { e17 = String(e.message || e); }
      var asked = base + '/git/ref/heads/' + cur.name;
      var patched = calls.filter(function (c) { return c.indexOf('PATCH') === 0; }).length;
      cell('⑰', '默认那一发问的 ref == 你现在站的这一条，且日志首行说了目标分支',
        calls[0] === 'GET ' + asked && patched === 0 &&
        printed.join('\n').indexOf('目标分支 ' + cur.name) === 0,
        '首=' + (calls[0] || '（一发都没发）') + ' PATCH=' + patched + ' 日志=「' +
        String(printed[0] || '（没打印）').slice(0, 46) + '」 err=「' + e17.slice(0, 30) + '」');
    }

    calls.length = 0;
    errLines.length = 0;
    var bogus = 'selftest-no-such-ref-155';
    var e18 = '';
    try { await cmdPush(['README.md'], null, [], bogus); } catch (e) { e18 = String(e.message || e); }
    cell('⑱', '跨到一条不存在的 ref：拒在发任何请求之前（0 发），且 stderr 说了"一个字节都没发"',
      e18.indexOf('目标分支没对上') >= 0 && calls.length === 0 &&
      errLines.join('\n').indexOf('一个字节都没发出去') >= 0,
      '发了 ' + calls.length + ' 发 err=「' + e18.slice(0, 40) + '」 stderr=「' +
      String(errLines[0] || '（没出声）').slice(0, 30) + '」');

    calls.length = 0;
    if (cur.name === RELEASE) {
      na('⑲', '站支线把非门面写上发布线：拒且 0 发', '不适用：你现在就站在发布线上，这一发不算跨分支（纯表 ⑤ 盯着）');
    } else {
      var e19 = '';
      try { await cmdPush(['tools/check.js'], null, [], RELEASE); } catch (e) { e19 = String(e.message || e); }
      cell('⑲', '站支线把非门面写上发布线：拒且 0 发（事故那一发的形状）',
        e19.indexOf('目标分支没对上') >= 0 && calls.length === 0,
        '当前=' + cur.name + ' 发了 ' + calls.length + ' 发 err=「' + e19.slice(0, 40) + '」');
    }

    fs.rmSync(tmpDir, { recursive: true, force: true });
    madeDir = tmpDir;
    tmpDir = '';
  } finally {
    globalThis.fetch = realFetch;
    sleep = realSleep;
    _headers = realHeaders;
    token = realToken;
    console.log = realLog;
    console.error = realErr;
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {} }
  }

  // ⑳ 只能打在**交回真桩之后**：跑在 try 里量到的是"还桩着"，那一格永远是假的（口径同第 42 项末格）。
  cell('⑳', '整轮没读用户的令牌文件、临时目录跑完就清、三样桩都还原了',
    tokenCalls === 0 && !!madeDir && !fs.existsSync(madeDir) &&
    globalThis.fetch === realFetch && token === realToken && console.log === realLog && console.error === realErr,
    'token 被调=' + tokenCalls + ' 临时目录=' + (madeDir || '（没建）') +
    ' 还在盘上=' + (madeDir ? fs.existsSync(madeDir) : '（没建）') +
    ' 桩回位=' + (globalThis.fetch === realFetch && token === realToken));

  // ---- 序号台账：登记 '①' 起连续 N 枚圈号，一枚不多、一枚不少、不重号 ----
  var got = cells.map(function (c) { return c.id; });
  var want = CIRCLED.slice(0, got.length).split('');
  var seqBad = [];
  if (got.length > CIRCLED.length) seqBad.push('格数 ' + got.length + ' 超出圈号表 ' + CIRCLED.length + ' 枚');
  want.forEach(function (ch) {
    var n = got.filter(function (s) { return s === ch; }).length;
    if (n !== 1) seqBad.push(ch + ' 跑回 ' + n + ' 次');
  });
  got.filter(function (s) { return want.indexOf(s) < 0; }).forEach(function (s) { seqBad.push('多出编号 ' + s); });
  if (got.indexOf(LAST_CELL_ID) < 0) seqBad.push('登记了尾号 ' + LAST_CELL_ID + ' 却没跑回来（整格被删时按格数推连续性看不见）');

  var fails = cells.filter(function (c) { return !c.ok; });
  if (seqBad.length) fails.push({ name: '序号台账', detail: seqBad.join('；') });
  var nas = cells.filter(function (c) { return c.na; });
  fails.forEach(function (c) { console.log('  [FAIL] ' + c.name + ' → ' + c.detail); });
  if (seqBad.length) console.log('  [FAIL] 序号台账不闭合 → ' + seqBad.join('；'));
  if (fails.length) {
    console.log('\n提交目标分支自测未通过：' + fails.length + ' / ' + cells.length + ' 格红');
    process.exitCode = 1;
    return;
  }
  console.log('自测通过（共 ' + cells.length + ' 格' +
    (nas.length ? '，其中 ' + nas.length + ' 格按当前分支状态不适用（已单独说话）' : '') +
    '）—— 目标分支的判定不联网即可核对；序号台账闭合，尾号 ' + LAST_CELL_ID);
}

// ---------------------------------------------------------------------------
// push-align-selftest：两本账的逐格对照（队列 #161）
//
// **离线**：`fetch` 与 `git` 都桩在本函数里，任何请求都到不了服务端、任何 git 子进程都不起，
// 所以它敢进 `npm run check`。判据本体是 `pushSyncLedgers()` 与 `remoteWriteProof()`。
// 用法：node tools/github-release.js push-align-selftest
// ---------------------------------------------------------------------------
async function cmdPushAlignSelftest() {
  var cells = [];
  function cell(name, ok, detail) { cells.push({ name: name, ok: !!ok, detail: String(detail) }); }
  function joined(r) { return r.lines.join('\n'); }

  var APISHA = 'a'.repeat(40);
  var OLDHEAD = 'b'.repeat(40);
  var GREEN = { commitSha: APISHA, patchSha: APISHA, proof: 'proven', proofWhy: '', sentCount: 3, delCount: 1, remoteTree: 't'.repeat(40) };
  function L(o) {
    var base = { target: 'exp/1.3.3', curName: 'exp/1.3.3', alignMs: ALIGN_STEP_MS, fetchMs: 90000, resetMs: 12, localHead: OLDHEAD.slice(0, 7), headOut: OLDHEAD.slice(0, 7) };
    Object.keys(base).forEach(function (k) { if (base[k] !== undefined && o[k] === undefined) o[k] = base[k]; });
    return pushSyncLedgers(o);
  }

  // ---- 1 A 账绿 + B 账挂：这一发的钱景就是"不许把成功印成失败" ----
  var c1 = L(Object.assign({}, GREEN, { fetch: 'timeout', reset: '', head: '' }));
  cell('①远端已写成而本地没对齐 ⇒ 退出码 0，且两句同时在场',
    c1.exit === 0 && c1.remote === 'written' && c1.local === 'not-aligned' &&
    joined(c1).indexOf('远端：已写成 ' + APISHA.slice(0, 7)) >= 0 && joined(c1).indexOf('本地：**没对齐**') >= 0,
    'exit=' + c1.exit + ' remote=' + c1.remote + ' local=' + c1.local);

  // ---- 2 A 绿 + B 对齐 ----
  var c2 = L(Object.assign({}, GREEN, { fetch: 'ok', reset: 'ok', head: 'match', localHead: APISHA.slice(0, 7) }));
  cell('②两本账都绿 ⇒ 印"已对齐到"，退出码 0',
    c2.exit === 0 && c2.local === 'aligned' && joined(c2).indexOf('已对齐到') >= 0, 'local=' + c2.local + ' exit=' + c2.exit);

  // ---- 3~7 A 账那一本的四态各占一格 ----
  var c3 = L(Object.assign({}, GREEN, { proof: 'unreadable', proofWhy: 'HTTP 404', fetch: 'ok', reset: 'ok', head: 'match' }));
  cell('③字节回读没做成 ⇒ 记 `unproven` 且红，不许塌进"已写成"（§2 #12）',
    c3.exit === 1 && c3.remote === 'unproven' && joined(c3).indexOf('读不出不是"已写成"') >= 0,
    'remote=' + c3.remote + ' exit=' + c3.exit);
  var c4 = L(Object.assign({}, GREEN, { proof: 'partial', proofWhy: '整棵树被截断', fetch: 'ok', reset: 'ok', head: 'match' }));
  cell('④截断的树里路径取不到 ⇒ `partial`，既不许读成 differ 也不许读成 proven',
    c4.remote === 'unproven' && joined(c4).indexOf('整棵树被截断') >= 0, 'remote=' + c4.remote);
  var c5 = L(Object.assign({}, GREEN, { proof: 'differ', mismatch: ['tools/x.js'], delStill: [], fetch: 'ok', reset: 'ok', head: 'match' }));
  cell('⑤某枚 blob 号码对不上 ⇒ `differ` 且点名是哪份',
    c5.exit === 1 && c5.remote === 'differ' && joined(c5).indexOf('tools/x.js') >= 0, joined(c5).split('\n')[2]);
  var c6 = L(Object.assign({}, GREEN, { patchSha: OLDHEAD, fetch: 'ok', reset: 'ok', head: 'ok' }));
  cell('⑥回包说分支头不是我这发 ⇒ `differ`（哪怕 proof 是 proven）',
    c6.remote === 'differ' && c6.exit === 1 && joined(c6).indexOf('回包说头是 ' + OLDHEAD.slice(0, 7)) >= 0, 'remote=' + c6.remote);
  var c7 = L(Object.assign({}, GREEN, { commitSha: '', patchSha: '', fetch: 'ok', reset: 'ok', head: 'ok' }));
  cell('⑦连提交号都没拿到 ⇒ `unreadable` 单独一格，不许读成写成或没写成',
    c7.remote === 'unreadable' && c7.exit === 1 && joined(c7).indexOf('A 账 远端：读不出') >= 0, 'remote=' + c7.remote);

  // ---- 8~11 B 账那一本的挂法分格 ----
  var c8a = L(Object.assign({}, GREEN, { fetch: 'timeout', fetchMs: 90000 }));
  var c8b = L(Object.assign({}, GREEN, { fetch: 'failed', fetchWhy: 'fatal: could not read Username', fetchMs: 300 }));
  cell('⑧挂死与直接红各说各的（同 B 红，但两句不同）',
    c8a.local === 'not-aligned' && c8b.local === 'not-aligned' && joined(c8a) !== joined(c8b) &&
    joined(c8a).indexOf('被掐断') >= 0 && joined(c8b).indexOf('could not read Username') >= 0,
    'timeout=「' + (joined(c8a).match(/B 账 本地：[^\n]*/) || [''])[0].slice(0, 46) + '」 failed=「' +
    (joined(c8b).match(/B 账 本地：[^\n]*/) || [''])[0].slice(0, 46) + '」');
  var c9 = L(Object.assign({}, GREEN, { fetch: 'ok', reset: 'failed', resetWhy: 'fatal: not a valid object name', head: 'ok' }));
  cell('⑨fetch 成了而 reset 红 ⇒ 原因句点 `reset`，不许推给 fetch',
    c9.local === 'not-aligned' && joined(c9).indexOf('`git reset --hard') >= 0 && joined(c9).indexOf('被掐断') < 0, joined(c9).split('\n')[3]);
  var c10 = L(Object.assign({}, GREEN, { fetch: 'ok', reset: 'ok', head: 'unreadable', headWhy: '本地头读不出' }));
  cell('⑩reset 跑完但本地头读不出 ⇒ `unreadable`，不许塌进"已对齐"',
    c10.local === 'unreadable' && joined(c10).indexOf('B 账 本地：对不对齐读不出') >= 0, 'local=' + c10.local);
  var c11 = L(Object.assign({}, GREEN, { fetch: 'ok', reset: 'ok', head: 'ok', headOut: OLDHEAD.slice(0, 7) }));
  cell('⑪读到本地头但不是这一发 ⇒ `not-aligned` 且印出停在哪儿',
    c11.local === 'not-aligned' && joined(c11).indexOf('本地头还停在 ' + OLDHEAD.slice(0, 7)) >= 0, 'local=' + c11.local);

  // ---- 12 跨分支按设计不对齐，但退出码仍只由 A 账定 ----
  var c12a = L(Object.assign({}, GREEN, { cross: true, fetch: '', reset: '', head: '' }));
  var c12b = L(Object.assign({}, GREEN, { cross: true, proof: 'unreadable', proofWhy: '回包里没有树', fetch: '', reset: '', head: '' }));
  cell('⑫跨分支：本地那一格写"按设计没动"、不印补对齐的命令，而 A 账红照样红',
    c12a.local === 'skipped-cross' && c12a.exit === 0 && joined(c12a).indexOf('按设计没动') >= 0 &&
    joined(c12a).indexOf('要补对齐单独跑') < 0 && c12b.exit === 1,
    'cross exit=' + c12a.exit + ' / cross+读不出 exit=' + c12b.exit);

  // ---- 13 空尺禁令（§5）：这本账的每一态都得在表里出现过 ----
  var seenR = {};
  var seenLoc = {};
  [c1, c2, c3, c4, c5, c6, c7, c8a, c8b, c9, c10, c11, c12a, c12b].forEach(function (r) {
    seenR[r.remote] = 1;
    seenLoc[r.local] = 1;
  });
  var missR = ['written', 'unproven', 'differ', 'unreadable'].filter(function (s) { return !seenR[s]; });
  var missLoc = ['aligned', 'not-aligned', 'skipped-cross', 'unreadable'].filter(function (s) { return !seenLoc[s]; });
  cell('⑬A 账四态与 B 账四态在这张表里都出现过（少一态＝有格被删，尺就在空转）',
    !missR.length && !missLoc.length, '缺 A 账：' + (missR.join('/') || '无') + ' 缺 B 账：' + (missLoc.join('/') || '无'));

  // ---- 14~16 `remoteWriteProof` 真跑在假服务端上 ----
  var realFetch = globalThis.fetch;
  var realGit = git;
  var realHeaders = _headers;
  var realToken = token;
  var realLog = console.log;
  var tmpDir = '';
  var madeDir = '';
  var tokenCalls = 0;
  var printed = [];
  var srv = null;
  function reply(status, obj) {
    var text = obj === undefined ? '' : JSON.stringify(obj);
    return { ok: status >= 200 && status < 300, status: status, text: async function () { return text; } };
  }
  function mkSrv(o) {
    o = o || {};
    // `o.tree` 允许预置：`remoteWriteProof` 那几格是直接问它的，不会先走一遍 POST /git/trees
    var s = { calls: [], blobSeq: 0, tree: o.tree || null };
    s.handle = async function (url, init) {
      var u = new URL(url);
      var m = String((init && init.method) || 'GET').toUpperCase();
      var p = u.pathname;
      var body = init && init.body ? JSON.parse(init.body) : null;
      s.calls.push(m + ' ' + p + (u.search || ''));
      if (m === 'GET' && /\/git\/ref\/heads\//.test(p)) return reply(200, { object: { sha: 'PARENT' } });
      if (m === 'GET' && /\/git\/commits\/PARENT$/.test(p)) return reply(200, { tree: { sha: 'PARENTTREE' } });
      if (m === 'POST' && /\/git\/blobs$/.test(p)) { s.blobSeq++; return reply(201, { sha: 'BLOB' + s.blobSeq }); }
      if (m === 'POST' && /\/git\/trees$/.test(p)) {
        s.tree = (body.tree || []).slice();
        return reply(201, { sha: 'NEWTREE' });
      }
      if (m === 'POST' && /\/git\/commits$/.test(p)) return reply(201, { sha: APISHA, message: body.message });
      if (m === 'PATCH' && /\/git\/refs\/heads\//.test(p)) return reply(200, { object: { sha: APISHA } });
      if (m === 'GET' && /\/git\/commits\/[0-9a-f]{40}$/.test(p)) {
        if (o.readbackFail) return reply(404, { message: 'No commit' });
        // ⚠️ 真接口这一发**只回引用**（`{url, sha}`），可枚举清单在 `/git/trees` 那一发。
        //    桩当初顺着"一发带回清单"的假设写，22 格全绿而真接口现场读成 `unreadable`（批次 362）——
        //    所以这一发故意**不给** `tree.tree`，让只发一实现版本当场红。
        return reply(200, { sha: APISHA, tree: { sha: 'NEWTREE', url: 'https://api.github.com/x/git/trees/NEWTREE' } });
      }
      if (m === 'GET' && /\/git\/trees\/NEWTREE$/.test(p)) {
        if (o.treeFail) return reply(404, { message: 'No tree' });
        var ents = [];
        var gone = [];
        (s.tree || []).forEach(function (t) {
          if (t.sha === null) { gone.push(t.path); return; }
          var sha = (o.swapSha && ents.length === 0) ? 'WRONGSHA' : t.sha;
          ents.push({ path: t.path, mode: t.mode, type: 'blob', sha: sha });
        });
        // 不带 `recursive=1` 就只给顶层那几枚 —— 现场更狠的形状：嵌套路径整个看不见
        if (!/recursive=1/.test(u.search || '') || o.topOnly) ents = ents.filter(function (e2) { return String(e2.path).indexOf('/') < 0; });
        if (o.dropFirst && ents.length) ents.shift();
        // "删了却没删掉"要落回同一枚路径，否则这一格永远抓不到
        if (o.keepDeleted) gone.forEach(function (gp) { ents.push({ path: gp, mode: '100644', type: 'blob', sha: 'STILL' }); });
        return reply(200, { tree: ents, truncated: !!o.truncated });
      }
      return reply(404, { message: 'selftest unexpected ' + m + ' ' + p });
    };
    return s;
  }
  var SENT = [{ path: 'tools/check.js', sha: 'BLOB1' }, { path: 'CHANGELOG.md', sha: 'BLOB2' }];
  var DELS = ['legacy/gone.js'];
  // 预置那一发的树：`remoteWriteProof` 是直接问它的，不会先走一遍 POST /git/trees
  var TREE = [{ path: 'tools/check.js', mode: '100644', type: 'blob', sha: 'BLOB1' },
    { path: 'CHANGELOG.md', mode: '100644', type: 'blob', sha: 'BLOB2' },
    { path: 'legacy/gone.js', mode: '100644', type: 'blob', sha: null }];
  function seeded(o) { return mkSrv(Object.assign({ tree: TREE.slice() }, o || {})); }

  try {
    _headers = { 'Authorization': 'Bearer selftest-stub' };
    token = function () { tokenCalls++; return 'selftest-stub'; };
    console.log = function () { printed.push(Array.prototype.slice.call(arguments).join(' ')); };

    srv = seeded();
    globalThis.fetch = srv.handle;
    var p14 = await remoteWriteProof(APISHA, SENT, DELS);
    cell('⑭`remoteWriteProof` 真跑：逐枚对上且删除项不在树里 ⇒ `proven`',
      p14.state === 'proven' && p14.mismatch.length === 0 && p14.delStill.length === 0 && p14.sentCount === 2,
      'state=' + p14.state + ' 枚举=' + p14.enumerated + ' missing=' + (p14.missing || []).join(','));

    var s15a = seeded({ swapSha: true });
    globalThis.fetch = s15a.handle;
    var p15a = await remoteWriteProof(APISHA, SENT, DELS);
    var s15b = seeded({ keepDeleted: true });
    globalThis.fetch = s15b.handle;
    var p15b = await remoteWriteProof(APISHA, SENT, DELS);
    cell('⑮ 两种"不是我发出去的"都落到 `differ`：号码被换 与 删除项还在',
      p15a.state === 'differ' && p15a.mismatch[0] === 'tools/check.js' &&
      p15b.state === 'differ' && p15b.delStill[0] === 'legacy/gone.js',
      'swap=' + p15a.state + '/' + p15a.mismatch.join(',') + ' delStill=' + p15b.state + '/' + p15b.delStill.join(','));

    var s16a = seeded({ dropFirst: true, truncated: true });
    globalThis.fetch = s16a.handle;
    var p16a = await remoteWriteProof(APISHA, SENT, DELS);
    var s16b = seeded({ dropFirst: true });
    globalThis.fetch = s16b.handle;
    var p16b = await remoteWriteProof(APISHA, SENT, DELS);
    var s16c = seeded({ readbackFail: true });
    globalThis.fetch = s16c.handle;
    var p16c = await remoteWriteProof(APISHA, SENT, DELS);
    cell('⑯缺失分三格：截断 ⇒ `partial`、没截断 ⇒ `differ`、读不回来 ⇒ `unreadable`',
      p16a.state === 'partial' && p16b.state === 'differ' && p16c.state === 'unreadable' && /No commit|404/.test(p16c.why || ''),
      'truncated=' + p16a.state + ' 完整仍缺=' + p16b.state + ' 404=' + p16c.state + '（why=「' + String(p16c.why || '').slice(0, 30) + '」）');

    // ---- 16 cmdPush 真跑两发：B 红不抛，A 红要抛 ----
    function gitStub(mode) {
      return function (args) {
        var head = String(args[0] || '');
        if (head === 'rev-parse' && args[1] === '--abbrev-ref') return 'exp/1.3.3';
        if (head === 'fetch') {
          if (mode === 'hang') { var e = new Error('Command failed: git fetch'); e.signal = 'SIGTERM'; throw e; }
          if (mode === 'fail') { var e2 = new Error('Command failed: git fetch'); e2.stderr = 'fatal: could not read Username'; throw e2; }
          return '';
        }
        if (head === 'reset') return '';
        if (head === 'rev-parse') return mode === 'notyet' ? OLDHEAD : APISHA;
        return '';
      };
    }
    tmpDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'omitone-e2e-align-'));
    var msgFile = path.join(tmpDir, 'msg.txt');
    fs.writeFileSync(msgFile, '两本账把远端写成与本地对齐分开报\n', 'utf8');

    var s17 = mkSrv({});
    globalThis.fetch = s17.handle;
    git = gitStub('hang');
    printed.length = 0;
    var ecBefore = process.exitCode;
    var e17 = '';
    try { await cmdPush(['README.md'], msgFile, [], 'exp/1.3.3'); } catch (e) { e17 = String((e && e.message) || e); }
    var out17 = printed.join('\n');
    cell('⑰真跑 `cmdPush`：git fetch 挂死那一形 ⇒ **不抛**、退出码没动、两本账都出声',
      !e17 && process.exitCode === ecBefore &&
      out17.indexOf('远端：已写成') >= 0 && out17.indexOf('本地：**没对齐**') >= 0 &&
      out17.indexOf('挂到 ') < 0 && out17.indexOf('到点被掐断') >= 0 && out17.indexOf('要补对齐单独跑') >= 0,
      '抛=「' + e17.slice(0, 40) + '」 exitCode=' + String(process.exitCode) + ' 出声格=' + out17.split('\n').filter(function (l) { return /账|补对齐/.test(l); }).length);

    var s18 = mkSrv({ swapSha: true });
    globalThis.fetch = s18.handle;
    git = gitStub('ok');
    printed.length = 0;
    var e18 = '';
    try { await cmdPush(['README.md'], msgFile, [], 'exp/1.3.3'); } catch (e) { e18 = String((e && e.message) || e); }
    cell('⑱真跑 `cmdPush`：A 账红那一形 ⇒ 必须抛，且说"不许把这一发算成写成"',
      e18.indexOf('不许把这一发算成写成') >= 0 && e18.indexOf('A 账=differ') >= 0 &&
      printed.join('\n').indexOf('不是我发出去的那一发') >= 0,
      '抛=「' + e18.slice(0, 60) + '」');

    var s19 = mkSrv({});
    globalThis.fetch = s19.handle;
    git = gitStub('fail');
    printed.length = 0;
    var e19 = '';
    try { await cmdPush(['README.md'], msgFile, [], 'exp/1.3.3'); } catch (e) { e19 = String((e && e.message) || e); }
    cell('⑲真跑 `cmdPush`：fetch 直接红（不是挂死）也照样不抛，原因句带 stderr 第一行',
      !e19 && printed.join('\n').indexOf('could not read Username') >= 0,
      '抛=「' + e19.slice(0, 40) + '」');

    var s20 = mkSrv({});
    globalThis.fetch = s20.handle;
    git = gitStub('notyet');
    printed.length = 0;
    var e20 = '';
    try { await cmdPush(['README.md'], msgFile, [], 'exp/1.3.3'); } catch (e) { e20 = String((e && e.message) || e); }
    cell('⑳真跑 `cmdPush`：reset 跑完但本地头仍不是这一发 ⇒ 记 `not-aligned` 而不是"已对齐"',
      !e20 && printed.join('\n').indexOf('reset 跑完了但本地头仍不是这一发') >= 0 &&
      printed.join('\n').indexOf('本地头还停在 ' + OLDHEAD.slice(0, 7)) >= 0 &&
      printed.join('\n').indexOf('已对齐到') < 0,
      '抛=「' + e20.slice(0, 30) + '」 出声=「' + (printed.join('\n').match(/B 账 本地：[^\n]*/) || [''])[0].slice(0, 52) + '」');

    // ---- ㉑㉒ 回证必须走**两发**（批次 362 现场那一发假红就坏在这里）----
    // 桩只让 `/git/commits` 回**引用**（真接口就这样），清单在 `/git/trees/<treeSha>?recursive=1`。
    // 谁把它改回"一发带回清单"，这一格立刻红：`state` 会读成 `unreadable`（现场那句话就是「回包里那棵树不可枚举」）。
    var s21 = seeded();
    globalThis.fetch = s21.handle;
    var p21 = await remoteWriteProof(APISHA, SENT, DELS);
    var seq21 = s21.calls.filter(function (c) { return /\/git\/(commits|trees)\//.test(c); });
    cell('㉑回证真跑两发：`/git/commits` 只拿引用，清单来自 `/git/trees/<treeSha>?recursive=1`',
      p21.state === 'proven' && p21.remoteTree === 'NEWTREE' &&
      seq21.length === 2 && new RegExp('/git/commits/' + APISHA + '$').test(seq21[0]) &&
      /\/git\/trees\/NEWTREE\?recursive=1$/.test(seq21[1]),
      'state=' + p21.state + ' stage=' + p21.stage + ' 枚举=' + p21.enumerated + ' 请求=' + seq21.join(' → ').slice(-120));
    // `recursive=1` 承重要有反证：拿掉它，嵌套路径（`tools/check.js`）在清单里就没有，逐枚比会全数读成"没写成"
    // `recursive=1` 承重的反证：清单只给顶层那一形（嵌套路径整个看不见）时，读回来的必须是"取不到"，不是"已写成"
    var s21b = seeded({ topOnly: true });
    globalThis.fetch = s21b.handle;
    var p21b = await remoteWriteProof(APISHA, SENT, DELS);
    cell('㉒清单只给顶层那一形（嵌套路径取不到）⇒ 读成 `differ` 并点名哪份，不许读成"已写成"',
      p21b.state === 'differ' && p21b.missing.indexOf('tools/check.js') >= 0 && p21b.enumerated === 1,
      'state=' + p21b.state + ' missing=' + (p21b.missing || []).join(',') + ' 枚举=' + p21b.enumerated);

    // 两发各自读不到要分得开：提交读不到 ≠ 树读不到（红话与处置不同）
    var s22 = seeded({ treeFail: true });
    globalThis.fetch = s22.handle;
    var p22 = await remoteWriteProof(APISHA, SENT, DELS);
    var s22b = seeded({ readbackFail: true });
    globalThis.fetch = s22b.handle;
    var p22b = await remoteWriteProof(APISHA, SENT, DELS);
    cell('㉓树那一发 404 与提交那一发 404 分两格（`stage` 不同、红话不同，都不许塌进"没写成"）',
      p22.state === 'unreadable' && p22.stage === 'tree' && /No tree/.test(p22.why || '') &&
      p22b.state === 'unreadable' && p22b.stage === 'commit' && /No commit/.test(p22b.why || ''),
      'tree=' + p22.stage + '/' + String(p22.why || '').slice(0, 24) + ' commit=' + p22b.stage + '/' + String(p22b.why || '').slice(0, 24));
  } finally {
    globalThis.fetch = realFetch;
    git = realGit;
    _headers = realHeaders;
    token = realToken;
    console.log = realLog;
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {} }
    madeDir = tmpDir;
    tmpDir = '';
  }

  // ---- 形状自证：那枚裸 fetch 不许回来（源码现读，锚按 CRLF 切）----
  // ⚠️ 这一格**只有一个 `cell(` 落点**：分叉成三发时「打印的格数」与「执行段里的调用点」就对不上账，
  //    而那一本账正是这族尺的存在理由（同队列 #164 要立的口径）。
  var shapeSrc = '';
  try { shapeSrc = fs.readFileSync(path.join(__dirname, 'github-release.js'), 'utf8'); } catch (e) { shapeSrc = ''; }
  var shapeAt = shapeSrc.indexOf('async function cmdPush(');
  var shapeAfter = shapeAt < 0 ? '' : shapeSrc.slice(shapeAt);
  var shapeEnd = shapeAfter.search(/\r?\n\}\r?\n/);
  var bodyShape = (shapeAt >= 0 && shapeEnd >= 0) ? shapeAfter.slice(0, shapeEnd) : '';
  var NEEDLES = ['gitAlignStep(', 'pushSyncLedgers(', 'localHeadVs(', 'remoteWriteProof('];
  var noNeedles = NEEDLES.filter(function (n) { return bodyShape.indexOf(n) < 0; });
  cell('㉔`cmdPush` 体内四把件都接上了、裸 `git([\'fetch\'` 已退场（源码现读）',
    !!bodyShape && noNeedles.length === 0 && bodyShape.indexOf("git(['fetch'") < 0,
    '函数体切出=' + (!!bodyShape ? bodyShape.length + ' 字节' : '否') +
    ' 缺件=' + (noNeedles.join('/') || '无') + ' 裸 fetch 还在=' + (bodyShape.indexOf("git(['fetch'") >= 0));

  // 末格只能打在**交回真桩之后**：跑在 try 里量到的是"还桩着"（口径同第 42 项末格）。
  cell('㉕整轮没读用户的令牌文件、临时目录跑完就清、四样桩都还原了',
    tokenCalls === 0 && !!madeDir && !fs.existsSync(madeDir) &&
    globalThis.fetch === realFetch && git === realGit && token === realToken && console.log === realLog,
    'token 被调=' + tokenCalls + ' 临时目录=' + (madeDir || '（没建）') +
    ' 桩回位=' + (globalThis.fetch === realFetch && git === realGit && console.log === realLog));

  // ---- 序号台账：① 起连续，一枚不多、一枚不少（删格会被这里抓到，不靠别处抄数）----
  var got = cells.map(function (c) { return c.name.charAt(0); });
  var seqBad = [];
  var wantSeq = '';
  for (var qi = 0; qi < got.length; qi++) {
    var wantCh = qi < CIRCLED.length ? CIRCLED.charAt(qi) : '㉑㉒㉓㉔㉕'.charAt(qi - CIRCLED.length);
    if (!wantCh) { seqBad.push('圈号表用尽（第 ' + (qi + 1) + ' 格）'); wantCh = '?'; }
    wantSeq += wantCh;
    if (got[qi] !== wantCh) seqBad.push('第 ' + (qi + 1) + ' 格编号是 ' + got[qi] + '，要 ' + wantCh);
  }
  if (got.length !== new Set(got).size) seqBad.push('有重号：' + got.join(''));

  var fails = cells.filter(function (c) { return !c.ok; }).concat(seqBad.length ? [{ name: '序号台账', detail: seqBad.join('；') }] : []);
  fails.forEach(function (c) { console.log('  [FAIL] ' + c.name + ' → ' + c.detail); });
  if (fails.length) {
    console.log('\n两本账自测未通过：' + fails.length + ' / ' + cells.length + ' 格红');
    process.exitCode = 1;
    return;
  }
  console.log('自测通过（共 ' + cells.length + ' 格）—— 远端写成与本地对齐的分账不联网即可核对；序号台账闭合到 ' + got[got.length - 1]);
}

// ---------------------------------------------------------------------------
// swapAsset：把新字节接进某个 Release，全程**不让下载口空着**（批次 335，队列 #136）
//
// 旧写法是「先删同名旧附件 → 再传新的」。删那一发是幂等的、传这一发是 POST
// （§7.3：写请求永不重发已经发出去的那一发），所以「传失败」时线上那个名字**已经没了**：
// 用户点下载看到的是 404，日志里只留下一句「附件上传失败」。现场真撞过一次
// （批次 334 收口那一发 preview：DELETE 落库之后 fetch failed，下载口空了约 25 秒）。
//
// 新顺序把「顶上」拆成五步，任何一步失败时旧附件都还在位：
//   ① 用 `<名字>.omitone-pending` 这个暂存名把新字节传上去（同名只可能来自上一轮没收尾）；
//   ② 等它 `state === 'uploaded'`（还是 `uploading` 就改名等于把半成品顶上）；
//   ③ 删真名旧附件；④ 把暂存件 PATCH 成真名；⑤ 从线上读回来，证明名字与字节都对。
// ②–④ 之间断了，盘上留下的是「暂存件还在」—— 重跑同一发命令按**摘要**认回它、不重复写第二份字节。
// 要的是**可续**，不是自动重试（口径同 §7.3；GitHub 拒绝同名附件，所以必须靠暂存名而不是重传）。
// ---------------------------------------------------------------------------
var STAGE_SUFFIX = '.omitone-pending';
var STAGE_READY_TRIES = 20;
var STAGE_READY_MS = 1500;

/** 线上附件的 sha256。接口没给摘要时交空串 —— 不许被读成「一致」（§2 #12）。 */
function assetSha(a) {
  return String((a && a.digest) || '').replace(/^sha256:/, '');
}

/**
 * 真上传那一发：POST 到 uploads.github.com。
 * **不套退避重试** —— 写请求重发等于凭空多一枚附件（§7.3）。
 * 交回响应体里那枚附件（拿不到 id 时交 null，由调用方重新列一遍）。
 */
async function uploadAssetBytes(relId, name, data) {
  var res = await fetch('https://uploads.github.com' + base + '/releases/' + relId +
    '/assets?name=' + encodeURIComponent(name), {
    method: 'POST',
    headers: Object.assign({}, headers(), { 'Content-Type': 'application/octet-stream' }),
    body: data
  });
  var text = await res.text();
  if (!res.ok) throw new Error('附件上传失败 ' + res.status + ' ' + text.slice(0, 300));
  var json = null;
  try { json = JSON.parse(text); } catch (eParse) { json = null; }
  return (json && json.id) ? json : null;
}

/** 按名字取线上那枚附件；没有就交 null（「没有」与「读不出」由上游的 api 抛区分）。 */
async function findAssetByName(relId, name) {
  var list = await api('GET', base + '/releases/' + relId + '/assets');
  return list.filter(function (a) { return a.name === name; })[0] || null;
}

/** 摘掉一枚附件；清不掉只出一句，不许把主结论顶掉。 */
async function dropAssetQuietly(relId, assetId, tag, name) {
  try {
    await api('DELETE', base + '/releases/assets/' + assetId);
    return true;
  } catch (eDrop) {
    console.log('  ' + tag + ' ' + name + '：残留的暂存件（id ' + assetId + '）没清掉 —— ' +
      String(eDrop.message || '').slice(0, 120) + '。不影响下载口，下一轮按摘要认回或重传。');
    return false;
  }
}

/**
 * 把 `data` 这份新字节接进 `relId` 这个 Release，让 `w.name` 从头到尾都有东西可下。
 * 成功交回「顶上之后从线上读回来的那一份附件」；任何一步失败都抛，抛的时候旧附件照旧在位。
 */
async function swapAsset(relId, w, data, label) {
  var tag = label || '附件';
  var localSha = crypto.createHash('sha256').update(data).digest('hex');
  var stageName = w.name + STAGE_SUFFIX;
  var assets = await api('GET', base + '/releases/' + relId + '/assets');
  var old = assets.filter(function (a) { return a.name === w.name; })[0] || null;
  var staged = assets.filter(function (a) { return a.name === stageName; })[0] || null;

  // ① 暂存件只按**摘要**认回。digest 读不回来（刚传完那一阵接口常给 null）
  //    就是「证不了是这一份字节」，宁可删掉重传，也不许拿「等大小区间」当许可。
  if (staged && assetSha(staged) === localSha) {
    console.log('  ' + tag + ' ' + w.name + '：续用已在的暂存件（sha256 ' + localSha.slice(0, 12) + '…）');
  } else if (staged) {
    console.log('  ' + tag + ' ' + w.name + '：暂存件与这一份字节不符（' +
      (assetSha(staged) ? '线上 ' + assetSha(staged).slice(0, 12) + '…' : '接口未给摘要，证不了') +
      '）—— 清掉重传');
    await api('DELETE', base + '/releases/assets/' + staged.id);
    staged = null;
  }
  if (!staged) {
    // 传失败也要说清「旧附件还在」—— 这一发是 POST，按 §7.3 不许自动重发，
    // 但它是整条链上**唯一没动过真名**的一步，失败了下载口原封不动。
    try {
      staged = await uploadAssetBytes(relId, stageName, data);
    } catch (eUp) {
      throw new Error(tag + ' ' + w.name + ' 传新字节这一步没成 —— ' +
        String(eUp.message || eUp).slice(0, 160) + '。旧附件一个字没动，下载口没断，重跑同一发即可。');
    }
    console.log('  ' + tag + ' ' + w.name + '：新字节先落到暂存名 ' + stageName + '（' +
      (data.length / 1024).toFixed(1) + ' KB，sha256 ' + localSha.slice(0, 12) + '…）—— 旧附件此刻还在位');
    if (!staged) staged = await findAssetByName(relId, stageName);
    if (!staged) {
      throw new Error(tag + ' ' + w.name + ' 这次没换：暂存件传完了但从线上读不回来' +
        '（接口没给 id 也没列出 ' + stageName + '）。旧附件照旧在位，先用只读命令查远端再决定重跑。');
    }
  }

  // ② 等它传完。等不到就把暂存件摘掉并说「这次没换」—— 不许拿半成品去顶真名。
  var ready = false;
  var lastState = '(没问到)';
  for (var t = 0; t < STAGE_READY_TRIES; t++) {
    try {
      var one = await api('GET', base + '/releases/assets/' + staged.id);
      lastState = String((one && one.state) || '');
    } catch (eState) {
      lastState = '读不出（' + String(eState.message || eState).slice(0, 80) + '）';
    }
    if (lastState === 'uploaded') { ready = true; break; }
    if (t < STAGE_READY_TRIES - 1) await sleep(STAGE_READY_MS);
  }
  if (!ready) {
    var gone = await dropAssetQuietly(relId, staged.id, tag, w.name);
    throw new Error(tag + ' ' + w.name + ' 这次没换：暂存件停在 state=' + lastState +
      '（问 ' + STAGE_READY_TRIES + ' 发仍未 uploaded）。旧附件照旧在位，下载口没断。' +
      (gone ? '已清掉暂存件，重跑同一发命令即可。' : ''));
  }

  // ③ 旧附件这一刻才被删 —— 新字节已经躺在服务器上了。
  if (old) {
    try {
      await api('DELETE', base + '/releases/assets/' + old.id);
      console.log('  ' + tag + ' ' + w.name + '：删掉旧附件（' + (old.size / 1024).toFixed(1) + ' KB）');
    } catch (eDel) {
      throw new Error(tag + ' ' + w.name + ' 这次没换：删旧附件失败 —— ' +
        String(eDel.message || eDel).slice(0, 120) + '。暂存件（id ' + staged.id + '）已带这一份字节留在 Release 上，' +
        '旧附件照旧在位，重跑同一发命令即可续。');
    }
  } else {
    console.log('  ' + tag + ' ' + w.name + '：线上原本没有这个名字，直接顶上');
  }

  // ④ 改名顶上。
  try {
    await api('PATCH', base + '/releases/assets/' + staged.id, { name: w.name });
  } catch (eRename) {
    throw new Error(tag + ' ' + w.name + ' 卡在改名这一步 —— ' +
      String(eRename.message || eRename).slice(0, 120) + '。字节已在服务器上（暂存件 id ' + staged.id +
      '，仍叫 ' + stageName + '）；重跑同一发命令会按摘要认回那一枚再改一次名。');
  }

  // ⑤ 从线上读回来：真名带的是这一份字节，暂存名不再占位。
  var after = await api('GET', base + '/releases/' + relId + '/assets');
  var landed = after.filter(function (a) { return a.name === w.name; })[0] || null;
  var leftover = after.filter(function (a) { return a.name === stageName; })[0] || null;
  if (!landed) {
    throw new Error(tag + ' ' + w.name + ' 改名之后从线上读不回这个名字（暂存件' +
      (leftover ? '还挂在 ' + stageName + '（id ' + leftover.id + '）' : '也不在') +
      '）—— 下载口可能是空的，先跑只读核验（`node tools/github-release.js verify <tag>`）再决定重跑。');
  }
  var remoteSha = assetSha(landed);
  var proof = '';
  if (remoteSha && remoteSha !== localSha) {
    throw new Error(tag + ' ' + w.name + ' 顶上的是别一份字节：线上 sha256 ' + remoteSha.slice(0, 12) +
      '… ≠ 本地 ' + localSha.slice(0, 12) + '…（附件 id ' + landed.id + '）—— 下载口现在给的是错包，立刻人工复核。');
  }
  if (landed.size !== data.length) {
    throw new Error(tag + ' ' + w.name + ' 顶上之后字节数对不上：线上 ' + landed.size + ' ≠ 本地 ' +
      data.length + '（附件 id ' + landed.id + '）—— 立刻人工复核。');
  }
  proof = remoteSha ? '（sha256 ' + localSha.slice(0, 12) + '…）' : '（接口未给摘要，只比了字节数）';
  if (leftover) {
    await dropAssetQuietly(relId, leftover.id, tag, w.name);
  }
  console.log('  ' + tag + ' ' + w.name + ' 已顶上（' + (data.length / 1024).toFixed(1) + ' KB' + proof + '）');
  return landed;
}

// ---------------------------------------------------------------------------
// 印刷记录闸：上传之前先问「说明书 PDF 与印刷记录配不配」对（批次 431，队列 #192-A）
//
// 起因是批次 386 登记的那一次：check.js「用户入口守卫」量得出 PDF 与记录配不配，
// 但只在 `npm run check` 那一刻量；release / preview / replace-asset 是**独立的跑**，
// 陈旧的一对（改过手册没重印）会照样被传上去 —— 上传这一处是唯一能当场抓住 #192 的位置。
//
// ⚠️ 摘要口径**只**从 manual-pdf.js 导出的原语来 —— 与写下那份记录的是同一批函数；
//    闸这边另写一份就会算出两个 sha（§2 #18）。判据九格照 check.js「用户入口守卫」镜像，
//    各格单独说话，读不出永远不许读成「已核对」。
// ---------------------------------------------------------------------------
var PRINT_GATE_NEED = ['at', 'version', 'pages', 'srcSha256', 'stampedSha256', 'pdfSha256', 'pdfCreated', 'stamps'];

// 记录侧：不存在 / 读不出 JSON / 缺字段三种形状各说各的 —— judge 里并成同一条「读不出」路（早退）。
// recPath 只给离线自测喂幽灵路径用，生产调用方不传。
function printGateReadRecord(recPath) {
  try {
    var rec = JSON.parse(fs.readFileSync(recPath || manualPdf.RECORD, 'utf8').replace(/^\uFEFF/, ''));
    if (!rec || typeof rec !== 'object') return { err: '记录不是对象 —— 重跑 `npm run manual`' };
    var lack = PRINT_GATE_NEED.filter(function (k) {
      return rec[k] === undefined || rec[k] === null || rec[k] === '';
    });
    if (lack.length) return { rec: rec, err: '记录缺字段：' + lack.join('、') + ' —— 重跑 `npm run manual`' };
    return { rec: rec };
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      return { err: 'docs/manual-print.json 不存在 —— 盘上没有「这一份 PDF 印自哪一份 HTML」的凭据，' +
        '重跑 `npm run manual` 生成' };
    }
    return { err: 'docs/manual-print.json 读不出 JSON（' + String((e && e.message) || e) + '）—— 重跑 `npm run manual`' };
  }
}

// 盘侧：HTML、manifest 版本、PDF 三份现读 —— 同样只用 manual-pdf.js 的原语。
function printGateReadDisk() {
  try {
    var html = fs.readFileSync(manualPdf.SRC, 'utf8');
    var version = manifestVersion();
    var pdfBuf = fs.readFileSync(manualPdf.OUT);
    var stamped = manualPdf.stamp(html, version);
    return {
      srcSha: manualPdf.textSha(html),
      stampedSha: manualPdf.textSha(stamped.html),
      stampsNow: stamped.counts,
      version: version,
      pdfSha: manualPdf.sha256(pdfBuf),
      created: manualPdf.readPdfCreated(pdfBuf.toString('latin1'))
    };
  } catch (e) {
    return { err: String((e && e.message) || e) };
  }
}

// 纯判定：两侧都读到 → 九格对照；任一侧读不出 → 那一格单独说话且**不再往下比**（早退）。
function printGateJudge(recOut, diskOut) {
  var out = [];
  if (!recOut || recOut.err || !recOut.rec) {
    out.push('印刷记录侧读不出：' + ((recOut && recOut.err) || '没有回话') +
      ' —— **读不出单独占一格，不许读成「已核对」**，重跑 `npm run manual`');
    return out;
  }
  if (!diskOut || diskOut.err) {
    out.push('盘侧读不出：' + ((diskOut && diskOut.err) || '没有回话') +
      ' —— 证不出「现在要上传的就是那一对」，**这一格没量到，不许读成通过**');
    return out;
  }
  var rec = recOut.rec;
  if (diskOut.pdfSha !== rec.pdfSha256) {
    out.push('使用说明.pdf 的摘要与记录对不上（盘上 ' + diskOut.pdfSha.slice(0, 12) +
      ' ≠ 记录 ' + String(rec.pdfSha256).slice(0, 12) + '）—— PDF 被换过而记录没跟上，或记录是手改的');
  }
  if (!diskOut.created) {
    out.push('使用说明.pdf 里读不出 `/CreationDate` —— 没法证明记录描述的就是这一次打印' +
      '（**读不出单独占一格，不许读成「已核对」**）');
  } else if (diskOut.created !== rec.pdfCreated) {
    out.push('记录说的打印时刻（' + rec.pdfCreated + '）与 PDF 自己带的（' + diskOut.created +
      '）不是同一次 —— 记录和产物串了，重跑 `npm run manual`');
  }
  if (diskOut.stampedSha !== rec.stampedSha256) {
    // 两种成因方向不同，必须分开说（§2 #12）—— 与 check.js「用户入口守卫」同一措辞。
    if (diskOut.srcSha === rec.srcSha256) {
      out.push('docs/manual.html 一个字没改，但 `manifest.json` 升到 ' + diskOut.version +
        ' 而 使用说明.pdf 还是按 ' + rec.version + ' 印的 —— 说明书里的版本号是旧的那一枚，跑 `npm run manual` 再传');
    } else {
      out.push('使用说明.pdf 印的是记录当时那一份 HTML，而 docs/manual.html 已经变了 —— 改过手册没重印，' +
        '用户下载到的还是旧内容（队列 #192 那一族），跑 `npm run manual` 再传');
    }
  } else if (JSON.stringify(diskOut.stampsNow) !== JSON.stringify(rec.stamps || {})) {
    // 只有两侧内容都对得上时才比计数：那时唯一的变量是 stamp() 本身（§2 #18）。
    out.push('`tools/manual-pdf.js` 现算的盖入计数与记录对不上：现算 ' +
      JSON.stringify(diskOut.stampsNow) + ' ≠ 记录里的 ' + JSON.stringify(rec.stamps) +
      ' —— 记录是旧口径 stamp() 写的，重跑 `npm run manual` 让两侧同基准');
  }
  return out;
}

// 三条上传路径的闸出口：'' = 放行；非空 = 挡线理由（打印它、非零退出）。
function printGateBlockReason() {
  var recOut = printGateReadRecord();
  var diskOut = (recOut.rec && !recOut.err) ? printGateReadDisk() : { err: '记录侧已经读不出，盘侧不再读' };
  var reasons = printGateJudge(recOut, diskOut);
  if (!reasons.length) return '';
  return '⛔ 印刷记录闸：说明书 PDF 与印刷记录不配对，挡住这一次上传（队列 #192-A）\n' +
    reasons.map(function (r) { return '  · ' + r; }).join('\n') +
    '\n  → 先跑 `npm run manual` 重印成对的一份，再重跑本命令';
}

// ---------------------------------------------------------------------------
// release：打 tag + 建 Release + 传附件
// ---------------------------------------------------------------------------
async function cmdRelease(tag, notesFile) {
  if (!tag) throw new Error('release 需要 tag，例如 v1.1.2');
  // 通道闸：实验版支线不许公开建 Release（AGENTS §3.8）—— 挡在联网与读说明之前
  var gate = channelGate.blockReasonForRepo('release');
  if (gate) { console.log(gate); process.exitCode = 1; return; }
  if (!notesFile) throw new Error('release 需要 --notes-file');
  var body = fs.readFileSync(path.resolve(ROOT, notesFile), 'utf8').replace(/\s+$/, '');
  // 印刷记录闸：传附件之前先问「PDF 与记录配不配」对（队列 #192-A）—— 挡在联网之前
  var pgReason = printGateBlockReason();
  if (pgReason) { console.log(pgReason); process.exitCode = 1; return; }

  var ref = await api('GET', base + '/git/ref/heads/' + BRANCH);
  var head = ref.object.sha;
  console.log('远端 ' + BRANCH + ' = ' + head.slice(0, 7));

  // 1) tag 指向**远端当前 sha**，不是本地 `git rev-parse HEAD`
  var tagObj = await api('POST', base + '/git/tags', {
    tag: tag, message: tag + ' — ' + manifestVersion(), object: head, type: 'commit'
  });
  var existing = null;
  try {
    existing = await api('GET', base + '/git/ref/tags/' + tag);
  } catch (e) { /* 不存在，正常 */ }

  if (existing) {
    await api('PATCH', base + '/git/refs/tags/' + tag, { sha: tagObj.sha, force: true });
    console.log('  tag ' + tag + ' 已存在 → 已更新到 ' + head.slice(0, 7));
  } else {
    await api('POST', base + '/git/refs', { ref: 'refs/tags/' + tag, sha: tagObj.sha });
    console.log('  tag ' + tag + ' 已创建 → ' + head.slice(0, 7));
  }

  // 2) Release
  var payload = { tag_name: tag, name: tag, body: body, draft: false, prerelease: false, target_commitish: BRANCH };
  var rel;
  try {
    rel = await api('POST', base + '/releases', payload);
    console.log('  release 已创建：' + rel.html_url);
  } catch (e) {
    if (!/already_exists/i.test(e.message)) throw e;
    var found = await api('GET', base + '/releases/tags/' + tag);
    rel = await api('PATCH', base + '/releases/' + found.id, payload);
    console.log('  release 已存在 → 已更新：' + rel.html_url);
  }

  // 3) 附件（名字写死，不接受参数）
  var version = manifestVersion();
  var wanted = ASSETS.map(function (a) {
    return { file: a.src || path.join('dist', 'omitone-' + version + '.zip'), name: a.name };
  });

  wanted.forEach(function (w) {
    if (!fs.existsSync(path.join(ROOT, w.file))) {
      throw new Error('缺附件源文件 ' + w.file +
        '（跑 `npm run build` 或 `npm run manual` 生成）');
    }
  });

  for (var i = 0; i < wanted.length; i++) {
    var w = wanted[i];
    var data = fs.readFileSync(path.join(ROOT, w.file));
    await swapAsset(rel.id, w, data, '附件');
  }

  console.log('\n下一步必须核验：node tools/github-release.js verify ' + tag);
}

// ---------------------------------------------------------------------------
// notes：**只改** Release 那一页的说明 —— 不动 tag、不动附件、不重发版本。
//
// 为什么要有这条命令（2026-11-14 加）：AGENTS.md §3.7 要求"小修复并进当前版本的说明"，
// 而以前这一步每次都是**临时 curl 直接 PATCH 线上**，从没把改后的文字回写
// `release-notes-<版本>.md`。两边各写各的，最后真的漂移到互缺半段（实测：
// 线上少了批次 38/40/44，源文件少了批次 33/34），而且**没有任何一条守卫响过**。
// 规矩从此是：**说明只改源文件**，再跑 `notes` 把源文件推上去；`verify` 逐字比那两份。
// ---------------------------------------------------------------------------
async function cmdNotes(tag, notesFile) {
  if (!tag) throw new Error('notes 需要 tag，例如 v1.3.0');
  var file = notesFile ? path.resolve(ROOT, notesFile) : notesPathFor(tag);
  if (!fs.existsSync(file)) throw new Error('说明源文件不存在：' + file);
  var body = fs.readFileSync(file, 'utf8').replace(/\s+$/, '');

  var rel = await api('GET', base + '/releases/tags/' + tag);
  var before = rel.body.length;
  if (body === rel.body.replace(/\s+$/, '')) {
    console.log('线上说明与 ' + path.relative(ROOT, file) + ' 已一致（' + before + ' 字），无需改动');
    return;
  }
  var updated = await api('PATCH', base + '/releases/' + rel.id, { body: body });
  console.log('说明已更新：' + updated.html_url);
  console.log('  ' + before + ' 字 → ' + updated.body.length + ' 字（源文件 ' + path.relative(ROOT, file) + '）');
  console.log('  updated_at ' + updated.updated_at);
}

// ---------------------------------------------------------------------------
// replace-asset：把某个 Release 的附件换成当前本地构建的**同名**附件
//
// 为什么需要它：tag 打完之后，如果 main 上又落了**会影响安装包**的改动
// （page.js / content.js / 使用说明.pdf 之类），线上那个附件就是旧的了 ——
// 用户点下载拿到的是修复前的版本，而版本号和徽章看起来都是新的。
// `verify` 会把这个情况报出来，并提示「直接替换该附件即可（删旧 assets → 重传同名），
// 不必重发整版」。这条命令就是把那句提示变成可执行的一步，免得每次手工调接口。
//
// ⚠️ 附件名必须与 ASSETS 声明**逐字一致**：README 那条永久下载链接按附件名取，
// 改了名字链接立刻 404，而且受影响的是"只会点这一个链接"的那批用户（AGENTS.md §7.5）。
//
// 判重按 **sha256 摘要**比（接口没给摘要时才退回字节数，并把这条说出来）——
// 与 `verify` 用同一把尺，否则这里"跳过"、那里"过期"，两条命令互相打脸。
// ---------------------------------------------------------------------------
async function cmdReplaceAsset(tag) {
  if (!tag) throw new Error('replace-asset 需要 tag，例如 v1.1.6');
  // 通道闸：这一份会按**当前工作树的版本号**取 dist 里的包，却挂到线上那个固定附件名上 ——
  // 在实验支线上跑它，等于把实验版发成同学下载的官方版（AGENTS §3.8）
  var gateAsset = channelGate.blockReasonForRepo('replace-asset');
  if (gateAsset) { console.log(gateAsset); process.exitCode = 1; return; }

  var version = manifestVersion();
  var wanted = ASSETS.map(function (a) {
    return { file: a.src || path.join('dist', 'omitone-' + version + '.zip'), name: a.name };
  });
  wanted.forEach(function (w) {
    if (!fs.existsSync(path.join(ROOT, w.file))) {
      throw new Error('缺附件源文件 ' + w.file + '（先跑 npm run build 或 npm run manual）');
    }
  });
  // 印刷记录闸：replace-asset 会按同名传 使用说明.pdf，同样先问（队列 #192-A）
  var pgReason = printGateBlockReason();
  if (pgReason) { console.log(pgReason); process.exitCode = 1; return; }

  var rel = await api('GET', base + '/releases/tags/' + tag);
  console.log('release ' + tag + ' → ' + rel.html_url);

  var current = await api('GET', base + '/releases/' + rel.id + '/assets');
  var changed = 0;

  for (var i = 0; i < wanted.length; i++) {
    var w = wanted[i];
    var localPath = path.join(ROOT, w.file);
    // 一次读回来同时算大小与摘要 —— 原先读两遍，两遍之间若重跑过 build，
    // 判据用的是上一遍的字节、传的是下一遍的字节。
    var data = fs.readFileSync(localPath);
    var localSize = data.length;
    var localSha = crypto.createHash('sha256').update(data).digest('hex');
    var old = current.filter(function (a) { return a.name === w.name; })[0];

    // ⚠️ 判重按 **sha256 摘要**，与 `verify` 同一把尺（`verify` 那段注释已经写明：
    // 字节数相等不等于内容相等）。实测踩过：本命令原先只比字节数，
    // 一批只改文档的构建把**构建戳**换掉了（zip 大小一位没变），于是这里打印
    // 「omitone.zip 已是最新 —— 跳过」，紧接着 `verify` 按摘要报「本地 a612… ≠ 线上 ab5c…」，
    // 同一件事两个命令互相打脸。**跳过判据比核验判据松，就等于每次都靠 verify 兜底。**
    // 接口没给摘要（附件刚上传完 digest 可能为 null）时才退回比大小，并把这条明说出来。
    if (old && old.digest) {
      if (assetSha(old) === localSha) {
        console.log('  ' + w.name + ' 已是最新（sha256 ' + localSha.slice(0, 12) + '…）—— 跳过');
        continue;
      }
      console.log('  ' + w.name + ' 摘要不一致（本地 ' + localSha.slice(0, 12) + '… ≠ 线上 ' +
        assetSha(old).slice(0, 12) + '…）—— 替换');
    } else if (old && old.size === localSize) {
      console.log('  ' + w.name + ' 已是最新（' + (localSize / 1024).toFixed(1) +
        ' KB，接口未给摘要，只比了字节数）—— 跳过');
      continue;
    }
    // 顺序改成「先把新字节传到暂存名 → 删旧 → 改名顶上」（见 swapAsset 那段注释）。
    // 旧写法先删再传，而传这一发是 POST、按 §7.3 不许自动重发 —— 传失败时名字已经没了，
    // 用户点下载看到 404。批次 334 收口那一发 preview 现场撞过一次（下载口空了约 25 秒）。
    await swapAsset(rel.id, w, data, '附件');
    changed++;
  }

  if (!changed) console.log('\n没有需要替换的附件。');
  else console.log('\n下一步必须核验：node tools/github-release.js verify ' + tag);
}

// ---------------------------------------------------------------------------
// preview：把**当前实验支线**那份构建挂到一条独立的预览口上
//
// 用户口径（2026-11-20）：「实验班也可以加入 readme 的正常下载的旁边，特别标明就行」
// 「更新提示那边也可以展示预览版……需要多斟酌考虑」。所以实验版不再是"没有下载口"，
// 而是**有口，但和正式版是两个东西**。这一条命令就是把那一格实现出来。
//
// ⚠️ 三条不许越过的线（每条都有实测的事故形状垫着）：
//   1) **附件名不与稳定版共用**。`releases/latest/download/omitone.zip` 是按**名字**取件的，
//      预览包要是也叫 `omitone.zip`，README 那条永久直链就会给所有人发实验版 ——
//      而命令照样打印成功（1.2.9 那次「下载到的其实是 1.2.8」就是同一族的形状）。
//   2) **`prerelease: true`**。GitHub 的 `/releases/latest` 只认「最近创建的、非草稿、非预发布」那一版，
//      这一个字段就是预览口抢不走正式直链的**唯一**保证；漏写一次，直链当场换人。
//      所以发布后**必须**回读一次并把它当判据（见 assertStableChannelIntact）。
//   3) **tag `preview` 指在远端已有的那个提交上**，不指本地没推的 HEAD ——
//      否则线上包与仓库里的源码对不上，事后没人能复现同学装的是哪一份字节。
//
// 用法：node tools/github-release.js preview
// ---------------------------------------------------------------------------
var PREVIEW_TAG = 'preview';
var PREVIEW_NOTES = 'release-notes-preview.md';

// ---------------------------------------------------------------------------
// 「tag preview 会不会落后于本轮提交」—— 四态，不许压成两态（AGENTS §2 #12）
//
// 现场起因（批次 296，队列 #106）：那一轮 `preview` 跑在 12:50:28，本轮提交
// `a0610b5` 的 author date 是 12:50:54 —— 命令运行时盘上根本没有那一发，于是它
// 诚实的把 tag 落在当时的头（`7a03c62`）上并打印成功，日志里只有
// 「远端 exp/1.3.3 = 7a03c62」一行，**本地头从头到尾没印过**。
// ⚠️ 原先登记的「本地 ≠ 远端时照样退出 0」按实测不成立：`sameTree` 那一族自
// `d7ffeda` 起就会抛（`git log --oneline -S "sameTree" -- tools/github-release.js`）。
// 真的缺口是**日志读不出这一发的 tag 落在哪、与本轮提交是不是同一发**。
//
// 四态各占一格：`match` 同一发 / `reflow` 提交号不同但树逐字相同（REST 回退重签）/
// `behind` 既不同号又不同树（本轮没推）/ `unreadable` 连号都读不出。
// 最后一格**不许塌进 behind**：喂进显示用的 7 位短号时判成"不同 → 落后"，
// 等于凭空造出一条方向明确的断言（同一族在 §2 #2 已踩过一次）。
// ---------------------------------------------------------------------------
var PREVIEW_HEAD_VERDICTS = ['match', 'reflow', 'behind', 'unreadable'];

function isFullSha(s) {
  return /^[0-9a-f]{40}$/.test(String(s == null ? '' : s).trim());
}

function previewHeadVerdict(localHead, remoteHead, sameTree) {
  var l = String(localHead == null ? '' : localHead).trim();
  var r = String(remoteHead == null ? '' : remoteHead).trim();
  if (!isFullSha(l) || !isFullSha(r)) return 'unreadable';
  if (l === r) return 'match';
  return sameTree ? 'reflow' : 'behind';
}

/** 四态 → 一句能照着办的话；`fatal` = 线上一个字都不许动。 */
function previewHeadNotice(verdict, localHead, remoteHead, branch) {
  var l = String(localHead || '').slice(0, 7);
  var r = String(remoteHead || '').slice(0, 7);
  var br = String(branch || 'HEAD');
  if (verdict === 'match') {
    return { fatal: false, msg: '  ✓ 本地头 = 远端 ' + br + ' = ' + l + ' —— tag ' + PREVIEW_TAG + ' 落在这上面' };
  }
  if (verdict === 'reflow') {
    return { fatal: false, msg: '  ⚠ 提交号不同但树逐字相同（REST 回退重签）—— tag ' + PREVIEW_TAG +
      ' 停在远端 ' + r + '，本地头是 ' + l };
  }
  if (verdict === 'behind') {
    return { fatal: true, msg: '本轮提交还没推：tag ' + PREVIEW_TAG + ' 只能停在远端 ' + br + ' 的 ' + r +
      '，本地头是 ' + l + ' 且树也不同 —— 先 push 再重跑 preview（本工具不会替你 push）' };
  }
  return { fatal: true, msg: '读不出本地头或远端头（本地 "' + l + '" / 远端 "' + r +
    '"）—— 「tag 会不会落后于本轮提交」这一格判不了就别发' };
}

/** 移动 tag 之后从线上读回来的那一句；`errText` = 复查本身没做成。 */
function previewReadbackNotice(tagTarget, localHead, errText) {
  var t = String(tagTarget == null ? '' : tagTarget).trim();
  var l = String(localHead == null ? '' : localHead).trim();
  // ⚠️ 「复查报错」永远压过「号对得上」：那一句是**没做成**，此时任何号都不可信。
  //    现在这一发的两个读数是互斥的（try 成功才写 tagTarget），但判据要选**错方向那一侧兜得住**的写法 ——
  //    真出现「有号又有错」时打印 ✓ 同一发，就是一次凭空多出来的成功（§2 #12）。
  if (errText || !isFullSha(t) || !isFullSha(l)) {
    return '  tag 回读       读不出' + (errText ? '（' + errText + '）' : '') +
      '（tag "' + t.slice(0, 7) + '" / 本地头 "' + l.slice(0, 7) + '"）—— 只说明这一发没能复查，不等于 tag 没移动';
  }
  return '  tag 回读       ' + t.slice(0, 7) + '（本地头 ' + l.slice(0, 7) + '）' +
    (t === l ? ' ✓ 同一发' : ' ⚠ 不同 —— 线上 tag 指的不是盘上这一发');
}

/**
 * 发完再补一句**本机**那枚 tag 的状态（队列 #276）。
 * 本工具只写线上，⛔ 替人挪本机 ref —— 于是 `refs/tags/preview` 会一直停在旧提交上，
 * 谁拿 `git rev-list -n1 preview` 当证人就读旧（批次 464 现场：线上 `9647c14`、本机 `4da0550`，差 50 发）。
 * `lagCount` = 线上比本机多出的发数，读不到传 null；`errText` = 本机这一格根本没读成。
 */
function previewLocalTagNotice(localPeel, remoteHead, lagCount, errText) {
  var l = String(localPeel == null ? '' : localPeel).trim();
  var r = String(remoteHead == null ? '' : remoteHead).trim();
  var err = String(errText == null ? '' : errText).trim();
  if (err) {
    return '  本机 tag ref   没读成（' + err + '）—— 这一格判不了，⛔ 读成"本机跟上了"也读成"本机旧着"';
  }
  if (!l) {
    return '  本机 tag ref   本机没有 refs/tags/' + PREVIEW_TAG + ' 那一枚 —— 发版只动线上，本机想要就跑 `git fetch --tags --force`';
  }
  if (!isFullSha(l)) {
    return '  本机 tag ref   读数不是完整 40 位（"' + l.slice(0, 12) + '"）—— 单独占一格，不猜新旧';
  }
  if (isFullSha(r) && l === r) {
    return '  ✓ 本机 tag ref 也指在这一发（' + l.slice(0, 7) + '）';
  }
  var lag = (lagCount === null || lagCount === undefined || !isFinite(Number(lagCount)))
    ? '读不出' : (Number(lagCount) + ' 发');
  return '  ⚠ 本机 tag ref 仍停在 ' + l.slice(0, 7) + '（线上 ' + r.slice(0, 7) + '，线上多 ' + lag +
    '）—— 上面那句「已移动」说的是**线上**，本机这枚从不跟着挪；拿 `git rev-list -n1 ' + PREVIEW_TAG +
    '` 当证人会读旧，要本机跟上跑 `git fetch --tags --force`';
}
var PREVIEW_ASSETS = [
  { src: null, name: 'omitone-preview.zip' },                 // src 在运行时按 manifest.version 推出
  { src: '使用说明.pdf', name: 'Omitone-manual-preview.pdf' }
];
// 稳定通道那两个名字 —— 预览这一发**一个都不许碰**
var STABLE_ONLY_NAMES = ['omitone.zip', 'Omitone-manual.pdf'];
// 「工作树脏不脏」只按**进包的那批**判：dist/ 与 notes/ 里的残留不该挡发版
var PACKAGED_FOR_DIRTY_CHECK = ['manifest.json', 'page.js', 'content.js', 'background.js',
  'libs', 'popup', 'resources', 'src'];

async function cmdPreview() {
  // 通道闸：预览口只给实验支线用（问在联网与读令牌之前，§3.8）
  var gatePreview = channelGate.blockReasonForRepo('preview');
  if (gatePreview) { console.log(gatePreview); process.exitCode = 1; return; }

  var version = manifestVersion();
  var names = channelGate.readChannelNames();

  // ---- 本地五道前置（全部联网之前，一道不过就一个字都不动；第五道＝印刷记录闸，批次 431）----
  var notesFile = path.join(ROOT, PREVIEW_NOTES);
  if (!fs.existsSync(notesFile)) {
    throw new Error('缺预览说明源文件 ' + PREVIEW_NOTES +
      '（正文只从它读，不接受手写 —— 与 notes 子命令同一规矩）');
  }
  var body = fs.readFileSync(notesFile, 'utf8').replace(/\s+$/, '');
  if (body.indexOf(version) === -1) {
    throw new Error(PREVIEW_NOTES + ' 里没出现当前版本号 ' + version +
      ' —— 说明还停在上一版，发出去就是「包是新的、那一页写的是旧的」');
  }

  var wanted = PREVIEW_ASSETS.map(function (a) {
    return { file: a.src || path.join('dist', 'omitone-' + version + '.zip'), name: a.name };
  });
  wanted.forEach(function (w) {
    if (!fs.existsSync(path.join(ROOT, w.file))) {
      throw new Error('缺附件源文件 ' + w.file + '（跑 `npm run build` 或 `npm run manual` 生成）');
    }
  });

  var fresh = distFreshness(version);
  if (fresh.includeBroken) {
    throw new Error('读不出 tools/build.js 的 INCLUDE 清单 —— 「包是不是新的」这一格判不了就别发');
  }
  if (fresh.stale) {
    throw new Error('dist/omitone-' + version + '.zip 比 ' + fresh.newest.file + ' 还旧 —— 先 npm run build，' +
      '否则预览口给的是改动之前的字节');
  }

  var branch = String(git(['rev-parse', '--abbrev-ref', 'HEAD'], true)).trim();
  var localHead = String(git(['rev-parse', 'HEAD'], true)).trim();
  // ⚠️ 这一发**故意不带** `-c core.quotePath=false`：名单按构造全是纯 ASCII，git 那枚八进制转义咬不到它
  //    （队列 #201 裁下）。前提由 `tools/check.js` 盯着 —— 名单里塞进一枚非 ASCII 名，当场红。
  var dirty = String(git(['status', '--porcelain', '--'].concat(PACKAGED_FOR_DIRTY_CHECK), true)).trim();
  if (dirty) {
    throw new Error('进包的那批文件里有未提交的改动：\n      ' + dirty.split(/\r?\n/).join('\n      ') +
      '\n  → 预览包会带着仓库里查不到的字节上线；先提交（或还原）再发');
  }
  // 印刷记录闸：预览包同样带着 使用说明.pdf，先问「PDF 与记录配不配」对（队列 #192-A）
  var pgReason = printGateBlockReason();
  if (pgReason) { console.log(pgReason); process.exitCode = 1; return; }

  // 通路预检：发预览包第一次联网之前量一次（只打印，队列 #308）
  await routeProbe.precheck('preview');

  // ---- 远端必须已经有这一支的同一个提交 ----
  var ref;
  try {
    ref = await api('GET', base + '/git/ref/heads/' + branch);
  } catch (e) {
    throw new Error('远端没有分支 ' + branch + '（' + e.message.slice(0, 120) +
      '）—— 预览包的源码要能在仓库里找到，先把这一支推上去');
  }
  var remoteHead = ref.object.sha;
  // 四态判据：号不同才去问树（`behind` 是唯一需要额外一发出 API 的那一格）
  var headVerdict = previewHeadVerdict(localHead, remoteHead, false);
  if (headVerdict === 'behind') {
    var localTree = String(git(['rev-parse', 'HEAD^{tree}'], true)).trim();
    var remoteCommit = await api('GET', base + '/git/commits/' + remoteHead);
    if (remoteCommit && remoteCommit.tree && remoteCommit.tree.sha === localTree) headVerdict = 'reflow';
  }
  var headNotice = previewHeadNotice(headVerdict, localHead, remoteHead, branch);
  console.log('通道         预览（' + names.version_name + '）');
  console.log('本地 HEAD    ' + String(localHead || '').slice(0, 7) + '   远端 ' + branch + ' ' + String(remoteHead || '').slice(0, 7));
  console.log('tag 落点判定 ' + headVerdict);
  if (headNotice.fatal) {
    throw new Error(headNotice.msg + '\n  → 预览包的源码要能在仓库里找得到；把这一支推上去再重跑，别指望工具替你推');
  }
  console.log(headNotice.msg);

  // ---- tag preview 指向远端当前 head（移动 tag，不是版本 tag）----
  var tagObj = await api('POST', base + '/git/tags', {
    tag: PREVIEW_TAG, message: 'preview — ' + names.version_name, object: remoteHead, type: 'commit'
  });
  var existing = null;
  try {
    existing = await api('GET', base + '/git/ref/tags/' + PREVIEW_TAG);
  } catch (e) { /* 第一次发，正常 */ }
  if (existing) {
    await api('PATCH', base + '/git/refs/tags/' + PREVIEW_TAG, { sha: tagObj.sha, force: true });
    console.log('  tag ' + PREVIEW_TAG + ' 已移动 → ' + remoteHead.slice(0, 7));
  } else {
    await api('POST', base + '/git/refs', { ref: 'refs/tags/' + PREVIEW_TAG, sha: tagObj.sha });
    console.log('  tag ' + PREVIEW_TAG + ' 已创建 → ' + remoteHead.slice(0, 7));
  }

  // ---- 移动之后从线上读回来：tag 指的到底是不是本轮这一发（§7.3「只看命令退出码不算」）----
  var tagTarget = '';
  var readbackErr = '';
  try {
    var back = await api('GET', base + '/git/ref/tags/' + PREVIEW_TAG);
    var refObj = back && back.object ? back.object : null;
    if (refObj && refObj.type === 'tag') {
      var deref = await api('GET', base + '/git/tags/' + refObj.sha);
      tagTarget = deref && deref.object ? String(deref.object.sha) : '';
    } else if (refObj) {
      tagTarget = String(refObj.sha);
    }
  } catch (eRead) {
    readbackErr = eRead.message;
  }
  console.log(previewReadbackNotice(tagTarget, localHead, readbackErr));

  // 本机那枚 ref 只读不动（队列 #276）：上面「已移动」说的是线上
  var localTagPeel = '';
  var localTagErr = '';
  try {
    localTagPeel = String(git(['rev-list', '-n1', PREVIEW_TAG], true) || '').trim();
  } catch (eTag) {
    localTagErr = String((eTag && eTag.stderr) || (eTag && eTag.message) || eTag).split(/\r?\n/)[0].slice(0, 120);
  }
  var localTagLag = null;
  if (!localTagErr && isFullSha(localTagPeel) && localTagPeel !== remoteHead) {
    try {
      localTagLag = Number(String(git(['rev-list', '--count', PREVIEW_TAG + '..' + remoteHead], true) || '').trim());
      if (!isFinite(localTagLag)) localTagLag = null;
    } catch (eLag) { localTagLag = null; }
  }
  console.log(previewLocalTagNotice(localTagPeel, remoteHead, localTagLag, localTagErr));

  // ---- Release（prerelease:true 是不抢 /releases/latest 的唯一保证）----
  var payload = {
    tag_name: PREVIEW_TAG, name: '预览版 ' + names.version_name, body: body,
    draft: false, prerelease: true, target_commitish: branch
  };
  var rel;
  try {
    rel = await api('POST', base + '/releases', payload);
    console.log('  预览 Release 已创建：' + rel.html_url);
  } catch (e) {
    if (!/already_exists/i.test(e.message)) throw e;
    var found = await api('GET', base + '/releases/tags/' + PREVIEW_TAG);
    rel = await api('PATCH', base + '/releases/' + found.id, payload);
    console.log('  预览 Release 已存在 → 已更新：' + rel.html_url);
  }

  // ---- 附件（按 sha256 判重，与 replace-asset 同一把尺）----
  for (var i = 0; i < wanted.length; i++) {
    var w = wanted[i];
    var localPath = path.join(ROOT, w.file);
    var data = fs.readFileSync(localPath);
    var localSha = crypto.createHash('sha256').update(data).digest('hex');
    var current = await api('GET', base + '/releases/' + rel.id + '/assets');
    var old = current.filter(function (a) { return a.name === w.name; })[0];
    if (old && old.digest && assetSha(old) === localSha) {
      console.log('  ' + w.name + ' 已是最新（sha256 ' + localSha.slice(0, 12) + '…）—— 跳过');
      continue;
    }
    // 同 replace-asset：先传暂存名再删旧（批次 335 / 队列 #136）。
    // 预览这一发最容易撞，因为它的字节大（zip 约 3 MB）且现场网络抖过（批次 334 收口那一发）。
    await swapAsset(rel.id, w, data, '预览附件');
  }

  // ---- 发布后自证：稳定通道那一条直链没有被这一发顶掉 ----
  var okIntact = await assertStableChannelIntact(rel.id, wanted);
  console.log('\n预览入口：https://github.com/' + OWNER + '/' + REPO +
    '/releases/download/' + PREVIEW_TAG + '/' + PREVIEW_ASSETS[0].name);
  if (!okIntact) process.exitCode = 1;
}

/**
 * **这一发预览有没有把正式版直链抢走** —— 回读，不靠"我记得写了 prerelease"。
 *
 * 为什么单独成一格：`releases/latest` 的行为由 `prerelease` / `draft` 两个字段决定，
 * 而这两个字段**写错了接口照样返回 200**，README 那条永久直链却当场换人。
 * 判据全部从线上读回来（本地不猜）：任何一条不成立就退出非零并说清怎么手工处置。
 */
async function assertStableChannelIntact(previewRelId, wanted) {
  var problems = [];
  var latest = await api('GET', base + '/releases/latest');
  var latestAssets = await api('GET', base + '/releases/' + latest.id + '/assets');
  var latestNames = latestAssets.map(function (a) { return a.name; });
  console.log('\n线上正式通道 /releases/latest → ' + latest.tag_name +
    '（prerelease=' + latest.prerelease + '，附件 ' + latestNames.join(' / ') + '）');

  if (latest.tag_name === PREVIEW_TAG) {
    problems.push('/releases/latest 指向了 preview —— 同学点「下载插件」拿到的会是实验版');
  }
  if (latest.prerelease) problems.push('/releases/latest 那一版 prerelease=true，它不是稳定版');
  if (latestNames.indexOf(STABLE_ONLY_NAMES[0]) < 0) {
    problems.push('/releases/latest 里没有 ' + STABLE_ONLY_NAMES[0] + ' —— README 那条永久直链是死链');
  }

  var prevAssets = await api('GET', base + '/releases/' + previewRelId + '/assets');
  var prevNames = prevAssets.map(function (a) { return a.name; });
  console.log('预览通道 /releases/tags/preview → 附件 ' + prevNames.join(' / '));
  wanted.forEach(function (w) {
    var a = prevAssets.filter(function (x) { return x.name === w.name; })[0];
    if (!a) { problems.push('预览 Release 里没有 ' + w.name); return; }
    if (a.state && a.state !== 'uploaded') problems.push(w.name + ' 的 state=' + a.state + '（不是 uploaded）');
    var localSize = fs.statSync(path.join(ROOT, w.file)).size;
    if (a.size !== localSize) {
      problems.push(w.name + ' 线上 ' + a.size + ' 字节 ≠ 本地 ' + localSize + ' 字节 —— 传坏了或没传完');
    }
  });
  // 最硬的一格：两个通道的附件名不许有任何交集
  var shared = prevNames.filter(function (n) { return STABLE_ONLY_NAMES.indexOf(n) >= 0; });
  if (shared.length) {
    problems.push('预览 Release 里混进了稳定通道的附件名 ' + shared.join(' / ') +
      ' —— 按名字取件的那条永久直链会被实验版顶掉');
  }

  if (problems.length) {
    console.error('\n✗ 预览发布后自证没通过：\n      ' + problems.join('\n      '));
    console.error('  → 这一族不是"少个附件"，是**同学下载到的那一份变了**。请立刻到 ' +
      'https://github.com/' + OWNER + '/' + REPO + '/releases 上人工确认，必要时删掉那一版 Release。');
    return false;
  }
  console.log('  ✓ 两条通道没有交集：正式版直链照旧给 ' + latest.tag_name + ' 的 ' + STABLE_ONLY_NAMES[0]);
  return true;
}

// ---------------------------------------------------------------------------
// verify：核验远端（**只看接口返 200 不算数**，要确认附件状态与 tag 指向）
// ---------------------------------------------------------------------------

/**
 * verify 的**通道期望表** —— #203 的落点。
 *
 * 为什么必须有这一张表：`verify preview` 原先把**正式通道**的期望（要 `omitone.zip`
 * 与 `Omitone-manual.pdf` 这两个名字、要那条 `latest/download/omitone.zip` 直链能用、
 * 要 tag 不落后 `main`）套在预览那一发上问。预览天生不带那两个名字、也不该带
 * （带上了就等于抢走 `/releases/latest`，见 `assertStableChannelIntact`），
 * 于是**每轮发完预览包都必须跑的那条验收命令恒红**，红的还是三条结构上不可能成立的断言 ——
 * 「不会失败的检查等于没有检查」（AGENTS §5），而反过来「恒红的检查等于没有检查」同样成立：
 * 人会开始跳过这一步，六件套的第 ⑥ 件就没人真在验收。
 *
 * ⚠️ 这一族有**第四条**同一根因的缺陷，比那三条更隐蔽：下面按内容核对附件是否过期时，
 *   原先拿 `ASSETS` 找"改了 使用说明.pdf 该比哪一个附件"，在预览通道上它比的是
 *   **正式说明书** `Omitone-manual.pdf`，而不是 `Omitone-manual-preview.pdf` ——
 *   症状与"附件已经换过"同形，而且报的是**另一个通道的字节**。
 *   所以 `assetTable` / `zipName` / `permalink` / `forbiddenNames` 必须一起从这张表取，
 *   不许只把名字那一处改对。
 *
 * ⚠️ 稳定通道那一支的期望**一位都没松**（`wantNames` 仍是 `ASSETS`、直链仍查 `omitone.zip`、
 *   比对基准仍是 `main`）。判据不许为了预览那一发变绿而放宽正式版（AGENTS §2 #23 同一族）。
 */
function verifyExpectations(tag) {
  var isPreview = String(tag) === PREVIEW_TAG;
  var table = isPreview ? PREVIEW_ASSETS : ASSETS;
  var zipName = pickZipAssetName(table);
  return {
    channel: isPreview ? 'preview' : 'stable',
    assetTable: table,
    wantNames: table.map(function (a) { return a.name; }),
    zipName: zipName,
    // 预览入口是固定 tag 那一族的永久直链（与 latest 互不顶替，见 cmdPreview 末尾打印的那一条）
    permalink: 'https://github.com/' + OWNER + '/' + REPO + '/releases/' +
      (isPreview ? 'download/' + PREVIEW_TAG + '/' : 'latest/download/') + zipName,
    forbiddenNames: isPreview ? STABLE_ONLY_NAMES.slice() : [],
    requirePrerelease: isPreview,
    // 比对基准：稳定通道写死 main；预览通道的"有没有落后"要对着**这一发自己发布到的那一条分支**
    baseBranch: isPreview ? '' : BRANCH
  };
}

/** 从附件表里挑 zip —— 按下标 0 取会在表换序时把 pdf 当成包，按结尾认则不会。 */
function pickZipAssetName(table) {
  var z = (table || []).filter(function (a) { return /\.zip$/i.test(String(a.name)); })[0];
  return z ? z.name : '';
}

/**
 * 纯判定：线上读回来的附件名 + `prerelease` ↔ 通道期望。
 *
 * 抽成不联网的函数是为了**离线自测**（`verify-expect`，与 `check-msg` 同一先例）——
 * 这一族的判定要能对着假读数跑，否则每次改期望表都要真发一次版才测得到。
 */
function verifyChannelReadout(want, gotNames, prerelease) {
  var out = { wrongNames: [], foundForbidden: [], linkOk: false, prereleaseOk: true };
  out.wrongNames = want.wantNames.filter(function (n) { return gotNames.indexOf(n) === -1; });
  out.foundForbidden = (want.forbiddenNames || []).filter(function (n) {
    return gotNames.indexOf(n) >= 0;
  });
  out.linkOk = String(want.zipName || '') !== '' && gotNames.indexOf(want.zipName) >= 0;
  if (want.requirePrerelease && prerelease !== true) out.prereleaseOk = false;
  return out;
}

/**
 * 离线自测：`node tools/github-release.js verify-expect`
 * —— 不发请求、不要令牌，把上面两个函数对着已知读数跑一遍。
 * 每一格都要**独立承重**：既有"预览该绿"，也要有"预览拿正式名字必须红"那几格。
 */
function cmdVerifyExpect() {
  var prev = verifyExpectations(PREVIEW_TAG);
  var stable = verifyExpectations('v1.3.0');
  var prevNames = prev.wantNames.slice();
  var stableNames = stable.wantNames.slice();
  var readPrevOk = verifyChannelReadout(prev, prevNames, true);
  var readPrevWithStableNames = verifyChannelReadout(prev, stableNames, true);
  var readStableOk = verifyChannelReadout(stable, stableNames, true);
  var readPrevNotPrerelease = verifyChannelReadout(prev, prevNames, false);
  var readEmptyPrev = verifyChannelReadout(prev, [], true);
  var readEmptyStable = verifyChannelReadout(stable, [], true);
  var readUnknownTag = verifyChannelReadout(verifyExpectations('v9.9.9'), stableNames, true);
  var zipReordered = pickZipAssetName([
    { src: '使用说明.pdf', name: 'Omitone-manual-preview.pdf' },
    { src: null, name: 'omitone-preview.zip' }
  ]);

  var cells = [
    {
      name: '预览通道的期望附件名取自 PREVIEW_ASSETS，不写死',
      ok: prev.channel === 'preview' && prevNames.join(',') === PREVIEW_ASSETS.map(function (a) { return a.name; }).join(','),
      detail: 'channel=' + prev.channel + ' names=' + prevNames.join(',')
    },
    {
      name: '预览的 zip 名与直链走 download/preview 那一族（不查 latest）',
      ok: prev.zipName === 'omitone-preview.zip' &&
        prev.permalink.indexOf('/releases/download/preview/omitone-preview.zip') >= 0 &&
        prev.permalink.indexOf('latest') === -1,
      detail: prev.permalink
    },
    {
      name: '预览线上只有预览那两个名字 → 三条假红全消（#203 的正格）',
      ok: !readPrevOk.wrongNames.length && readPrevOk.linkOk &&
        !readPrevOk.foundForbidden.length && readPrevOk.prereleaseOk,
      detail: JSON.stringify(readPrevOk)
    },
    {
      name: '预览线上摆着正式那两个名字 → 缺额与越界各自都红（反向对照，尺不是恒绿）',
      ok: readPrevWithStableNames.wrongNames.length === prevNames.length &&
        readPrevWithStableNames.foundForbidden.length === STABLE_ONLY_NAMES.length &&
        readPrevWithStableNames.linkOk === false,
      detail: JSON.stringify(readPrevWithStableNames)
    },
    {
      name: '稳定通道期望一位没松：仍要正式那两个名字与 omitone.zip 直链',
      ok: stable.channel === 'stable' &&
        stableNames.join(',') === ASSETS.map(function (a) { return a.name; }).join(',') &&
        stable.zipName === 'omitone.zip' &&
        stable.permalink.indexOf('/releases/latest/download/omitone.zip') >= 0 &&
        stable.baseBranch === BRANCH && !stable.forbiddenNames.length &&
        !readStableOk.wrongNames.length && readStableOk.linkOk && readStableOk.prereleaseOk,
      detail: 'names=' + stableNames.join(',') + ' base=' + stable.baseBranch
    },
    {
      name: '预览那一发没标 prerelease 单独红（它一抢 latest 就顶掉正式直链）',
      ok: readPrevNotPrerelease.prereleaseOk === false &&
        verifyChannelReadout(stable, stableNames, false).prereleaseOk === true,
      detail: '预览 prerelease=false → ' + readPrevNotPrerelease.prereleaseOk
    },
    {
      name: '空附件清单两个通道都报缺额，不许读成「没什么问题」',
      ok: readEmptyPrev.wrongNames.length === prevNames.length && !readEmptyPrev.linkOk &&
        readEmptyStable.wrongNames.length === stableNames.length && !readEmptyStable.linkOk,
      detail: '预览缺 ' + readEmptyPrev.wrongNames.length + ' / 正式缺 ' + readEmptyStable.wrongNames.length
    },
    {
      name: '认不出的 tag 按稳定通道走，不许猜成预览（猜错就把正式直链的核验跳过）',
      ok: verifyExpectations('v9.9.9').channel === 'stable' && !readUnknownTag.wrongNames.length &&
        verifyExpectations('').channel === 'stable' &&
        verifyExpectations(PREVIEW_TAG + '-x').channel === 'stable',
      detail: 'v9.9.9 → ' + verifyExpectations('v9.9.9').channel
    },
    {
      name: '附件表换序后 zip 仍按 .zip 结尾认出（按下标取会把 pdf 当成包）',
      ok: zipReordered === 'omitone-preview.zip' && pickZipAssetName([]) === '',
      detail: '换序 → ' + zipReordered
    },
    {
      name: '预览的禁止名就是 STABLE_ONLY_NAMES 那份引用（改表就跟着改，不另写一份）',
      ok: prev.forbiddenNames.join(',') === STABLE_ONLY_NAMES.join(',') &&
        prev.assetTable === PREVIEW_ASSETS && stable.assetTable === ASSETS,
      detail: 'forbidden=' + prev.forbiddenNames.join(',')
    }
  ];

  var fails = cells.filter(function (c) { return !c.ok; });
  fails.forEach(function (c) { console.log('  [FAIL] ' + c.name + ' → ' + c.detail); });
  if (fails.length) {
    console.log('\nverify 通道期望自测未通过：' + fails.length + ' / ' + cells.length + ' 格红');
    process.exitCode = 1;
    return;
  }
  console.log('自测通过（共 ' + cells.length + ' 格）—— 通道期望不联网即可核对');
}

/**
 * 退避重试的逐格对照 —— 离线、不联网、**不读用户的令牌文件**、不真睡 20 秒
 * （`fetch` / `sleep` / `headers` 三样都在这一轮里打桩，最后一律还原）。
 *
 * 每一格各挡一种假绿：把"该重试"塌成"都不重试"、把"不该重试"塌成"什么都重试"、
 * 只测只读那一半、或者自测绿而 `api()` 压根没接这张表（后者由 `npm run check` 第 42 项接）。
 */
function cmdRetrySelftest() {
  var savedFetch = globalThis.fetch;
  var savedSleep = sleep;
  var savedHeaders = _headers;
  var savedToken = token;
  var savedLog = console.log;
  var tokenCalls = 0;
  var sleepMs = [];
  var printed = [];

  sleep = function (ms) { sleepMs.push(ms); return Promise.resolve(); };
  token = function () { tokenCalls++; return 'selftest-stub'; };
  _headers = { 'Authorization': 'Bearer selftest-stub' };   // 顶掉延迟构造 → 令牌文件一次都不许被读
  console.log = function () { printed.push(Array.prototype.slice.call(arguments).join(' ')); };

  var cells = [];
  function cell(name, ok, detail) { cells.push({ name: name, ok: !!ok, detail: String(detail) }); }

  // 造一个"每一发会怎样"的 fetch 桩。plans 里每项：{throw} / {status,ok,json|raw,bodyThrow}
  function stubFetch(plans) {
    var n = 0;
    globalThis.fetch = async function () {
      var p = plans[Math.min(n, plans.length - 1)];
      n++;
      if (p.throw) throw new TypeError(p.throw);
      var body = p.raw !== undefined ? p.raw : JSON.stringify(p.json || {});
      return {
        ok: p.ok !== false,
        status: p.status,
        text: p.bodyThrow
          ? async function () { throw new TypeError(p.bodyThrow); }
          : async function () { return body; }
      };
    };
    return { calls: function () { return n; } };
  }

  return (async function run() {
    try {
      // ---- 判据那一半：纯函数逐档 ----
      cell('GET 传输层断（fetch failed）算可重问', apiRetryClass('GET', 0, 'fetch failed') === 'transport',
        'got=' + apiRetryClass('GET', 0, 'fetch failed'));
      cell('POST 传输层断**不**重发（服务端可能已落库，双写就凭空多一个 ref）',
        apiRetryClass('POST', 0, 'fetch failed') === '' && apiRetryClass('POST', 0, 'socket hang up') === '',
        'got=' + JSON.stringify([apiRetryClass('POST', 0, 'fetch failed'), apiRetryClass('POST', 0, 'socket hang up')]));
      cell('TLS 之前就没连上 → 写也可以重发（请求没到达服务端）',
        apiRetryClass('GET', 0, 'Client network socket disconnected before secure TLS connection was established') === 'pre-connect' &&
        apiRetryClass('POST', 0, 'Client network socket disconnected before secure TLS connection was established') === 'pre-connect-write',
        'got=' + apiRetryClass('POST', 0, 'before secure TLS'));
      cell('5xx 只帮只读：GET 重问 / POST 不重发',
        apiRetryClass('GET', 503, '') === 'http' && apiRetryClass('POST', 503, '') === '',
        'GET503=' + apiRetryClass('GET', 503, '') + ' POST503=' + apiRetryClass('POST', 503, ''));
      cell('429 同理（限速是"过一会儿"，但写类仍不重发）',
        apiRetryClass('GET', 429, '') === 'http' && apiRetryClass('POST', 429, '') === '',
        'GET429=' + apiRetryClass('GET', 429, ''));
      cell('404 一个字不重试 —— 那道「远端必须有这一支」的闸靠它',
        apiRetryClass('GET', 404, '') === '' && apiRetryClass('POST', 404, '') === '',
        'got=' + JSON.stringify([apiRetryClass('GET', 404, ''), apiRetryClass('POST', 404, '')]));
      cell('403 / 401 不靠重试解决（权限与令牌是"人来修"那一族）',
        apiRetryClass('GET', 403, '') === '' && apiRetryClass('PATCH', 401, '') === '',
        'got=' + JSON.stringify([apiRetryClass('GET', 403, ''), apiRetryClass('PATCH', 401, '')]));
      cell('2xx 不是重试理由', apiRetryClass('GET', 200, '') === '' && apiRetryClass('GET', 201, '') === '',
        'got=' + apiRetryClass('GET', 200, ''));
      cell('幂等表覆盖 PUT / DELETE / PATCH（漏一型 = 那一型一步走不到）',
        apiRetryClass('PUT', 500, '') === 'http' && apiRetryClass('DELETE', 502, '') === 'http' &&
        apiRetryClass('PATCH', 503, '') === 'http',
        'got=' + JSON.stringify([apiRetryClass('PUT', 500, ''), apiRetryClass('DELETE', 502, ''), apiRetryClass('PATCH', 503, '')]));
      cell('不是抖动的报错不许被当成抖动重试',
        apiRetryClass('GET', 0, 'Configuration file is missing') === '' && apiRetryClass('GET', 0, 'token is invalid') === '',
        'got=' + apiRetryClass('GET', 0, 'Configuration file is missing'));
      cell('什么都没读回来（空 status + 空消息）→ 不猜，交回不重试',
        apiRetryClass('GET', 0, '') === '' && apiRetryClass('', 0, '') === '',
        'got=' + JSON.stringify([apiRetryClass('GET', 0, ''), apiRetryClass('', 0, '')]));
      cell('方法名大小写不同也认（写错大小写不该把保护关掉）',
        apiRetryClass('get', 0, 'fetch failed') === 'transport' && apiRetryClass('post', 0, 'fetch failed') === '',
        'got=' + apiRetryClass('get', 0, 'fetch failed'));
      cell('退避表只有一份真源：尝试发数 = 表长 + 1',
        API_RETRY_DELAYS_MS.length === 2 && API_RETRY_DELAYS_MS[0] === 20000 && API_RETRY_DELAYS_MS[1] === 45000,
        'delays=' + JSON.stringify(API_RETRY_DELAYS_MS));

      // ---- 行为那一半：真跑 api() ----
      var stub = stubFetch([
        { throw: 'fetch failed' },
        { throw: 'Client network socket disconnected before secure TLS connection was established' },
        { status: 200, json: { object: { sha: 'abc123' } } }
      ]);
      sleepMs = [];
      var got = await api('GET', '/repos/x/y/git/ref/heads/main');
      cell('抖两发之后自己通了：交回第三发的body，且只等了两回',
        got && got.object && got.object.sha === 'abc123' && stub.calls() === 3 && sleepMs.length === 2,
        'calls=' + stub.calls() + ' sleeps=' + JSON.stringify(sleepMs));
      cell('等待时长逐字取自那张表（不许自创毫秒）',
        sleepMs.join(',') === API_RETRY_DELAYS_MS.join(','), 'sleeps=' + JSON.stringify(sleepMs));

      stub = stubFetch([{ throw: 'fetch failed' }, { throw: 'fetch failed' }, { throw: 'fetch failed' }]);
      var exhaustedMsg = '';
      try { await api('GET', '/repos/x/y/git/ref/heads/nope'); } catch (e) { exhaustedMsg = e.message; }
      cell('用尽仍要抛，且消息点名重试了几发',
        stub.calls() === 3 && /重试 3\/3 发/.test(exhaustedMsg), 'msg=' + exhaustedMsg.slice(0, 90));
      cell('只读那一族的失败消息不许混进"可能已生效"那句（那是写族的警告）',
        /没答上/.test(exhaustedMsg) && !/可能已在服务端生效/.test(exhaustedMsg), 'msg=' + exhaustedMsg.slice(0, 90));

      stub = stubFetch([{ status: 404, ok: false, json: { message: 'Not Found' } }]);
      var notFoundMsg = '';
      try { await api('GET', '/repos/x/y/git/ref/heads/exp/1.3.3'); } catch (e) { notFoundMsg = e.message; }
      cell('404 只发一发：闸的答案原样交回调用方',
        stub.calls() === 1 && /404/.test(notFoundMsg), 'calls=' + stub.calls() + ' msg=' + notFoundMsg.slice(0, 70));

      stub = stubFetch([{ status: 503, ok: false, json: { message: 'forked from' } }]);
      var s503 = '';
      try { await api('POST', '/repos/x/y/git/refs', { ref: 'refs/tags/preview' }); } catch (e) { s503 = e.message; }
      cell('写类拿到 5xx 也只发一发，且消息是接口原话（不许自造警告盖过状态码）',
        stub.calls() === 1 && /503/.test(s503) && !/可能已在服务端生效/.test(s503),
        'calls=' + stub.calls() + ' msg=' + s503.slice(0, 70));

      stub = stubFetch([{ throw: 'Client network socket disconnected before secure TLS connection was established' }, { status: 201, json: { url: 'ok' } }]);
      var wro = await api('POST', '/repos/x/y/git/tags', { tag: 'preview' });
      cell('TLS 之前断的写 → 重发并成功（那种请求没到达服务端）',
        stub.calls() === 2 && wro && wro.url === 'ok', 'calls=' + stub.calls());

      stub = stubFetch([
        { throw: 'Client network socket disconnected before secure TLS connection was established' },
        { throw: 'Client network socket disconnected before secure TLS connection was established' },
        { throw: 'Client network socket disconnected before secure TLS connection was established' }
      ]);
      var writeMsg = '';
      try { await api('POST', '/repos/x/y/git/refs', { ref: 'refs/tags/preview' }); } catch (e) { writeMsg = e.message; }
      cell('TLS 之前断的写用尽后要说"可能已生效，先查远端"（连不上≠没生效）',
        stub.calls() === 3 && /可能已在服务端生效/.test(writeMsg) && /连不上/.test(writeMsg),
        'calls=' + stub.calls() + ' msg=' + writeMsg.slice(-60));

      stub = stubFetch([{ throw: 'fetch failed' }, { throw: 'fetch failed' }]);
      var postDiedMsg = '';
      try { await api('POST', '/repos/x/y/git/commits', { message: 'x' }); } catch (e) { postDiedMsg = e.message; }
      cell('发出去之后才断的写 → 一发都不重发，但要立刻提醒"可能已生效"',
        stub.calls() === 1 && /fetch failed/.test(postDiedMsg) && /可能已在服务端生效/.test(postDiedMsg) &&
        !/重试 3\/3/.test(postDiedMsg),
        'calls=' + stub.calls() + ' msg=' + postDiedMsg.slice(0, 60));

      stub = stubFetch([{ status: 200, bodyThrow: 'fetch failed' }, { status: 200, json: { ok: 1 } }]);
      var half = await api('GET', '/repos/x/y/releases/tags/preview');
      cell('回答读到一半断了也算传输层（第二发就通）',
        stub.calls() === 2 && half && half.ok === 1, 'calls=' + stub.calls());

      stub = stubFetch([{ throw: 'fetch failed' }, { status: 200, json: { a: 1 } }]);
      printed = [];
      await api('GET', '/repos/x/y/rate_limit');
      var waitLines = printed.filter(function (l) { return l.indexOf('后发第') >= 0; }).length;
      var winLines = printed.filter(function (l) { return l.indexOf('发通了') >= 0; }).length;
      cell('每一发重试都留下一行话，通了也要说第几发通的（静默重试=人以为工具坏了）',
        waitLines === 1 && winLines === 1 && (printed[0] || '').indexOf('↻') >= 0 && /等 20 秒/.test(printed[0] || ''),
        'wait=' + waitLines + ' win=' + winLines + ' line=' + JSON.stringify(printed[0] || ''));

      stub = stubFetch([{ status: 200, json: { a: 1 } }]);
      printed = [];
      sleepMs = [];
      var oneShot = await api('GET', '/repos/x/y/user');
      cell('一次就通时不多发、不睡、也不打印（否则日志被"↻"淹掉）',
        stub.calls() === 1 && oneShot.a === 1 && sleepMs.length === 0 && printed.length === 0,
        'calls=' + stub.calls() + ' sleeps=' + sleepMs.length + ' printed=' + JSON.stringify(printed));

      stub = stubFetch([{ status: 200, raw: '<html>502 Bad Gateway</html>' }]);
      var bad = await api('GET', '/repos/x/y/nope');
      cell('答非 JSON 仍交回 null（旧语义保留，不许改成交口错）', bad === null && stub.calls() === 1,
        'got=' + JSON.stringify(bad) + ' calls=' + stub.calls());
      stub = stubFetch([{ status: 200, json: { object: { sha: 'def' } } }]);
      var patched = await api('PATCH', '/repos/x/y/git/refs/heads/main', { sha: 'x' });
      cell('PATCH 一次就通（幂等表里的写类也走同一句成功话）',
        stub.calls() === 1 && patched.object.sha === 'def', 'calls=' + stub.calls());

      cell('整轮自测一次都没读用户的令牌文件（§7.5：令牌值不进任何输出）',
        tokenCalls === 0, 'tokenCalls=' + tokenCalls);
    } finally {
      globalThis.fetch = savedFetch;
      sleep = savedSleep;
      _headers = savedHeaders;
      token = savedToken;
      console.log = savedLog;
    }

    var fails = cells.filter(function (c) { return !c.ok; });
    fails.forEach(function (c) { console.log('  [FAIL] ' + c.name + ' → ' + c.detail); });
    if (fails.length) {
      console.log('\n退避重试自测未通过：' + fails.length + ' / ' + cells.length + ' 格红');
      process.exitCode = 1;
      return;
    }
    console.log('自测通过（共 ' + cells.length + ' 格）—— 传输层退避不联网即可核对');
  })();
}

/**
 * 预览 tag 落点判据的逐格对照 —— 离线、四态纯函数，不联网、不读令牌、不写盘。
 *
 * 每一格各挡一种假绿（队列 #106）：把四态塌成「号一样 / 不一样」两态、
 * 把"读不出"塌进 behind（凭空多出一条方向明确的断言）、
 * behind 那句改成自动替人 push、或者回读那一发坏了却打印成"tag 没移动"。
 * 接线（`cmdPreview` 真调用这几个函数）由 `npm run check` 第 42 项钉，不在这里重复。
 */
function cmdPreviewSelftest() {
  var cells = [];
  function cell(name, ok, detail) { cells.push({ name: name, ok: !!ok, detail: String(detail) }); }

  // 样本号自己拼出来，免得手数 40 位数错（拼错时下面的前置格当场红，不会静默放宽判据）
  function sha40(seed) { var s = ''; while (s.length < 40) s += seed; return s.slice(0, 40); }
  var LOCAL = sha40('a1b2c3d4e5');
  var REMOTE = sha40('f6e5d4c3b2');
  var LOCAL7 = LOCAL.slice(0, 7);
  var REMOTE7 = REMOTE.slice(0, 7);

  cell('样本号自己是 40 位十六进制（样本坏了整轮判据都空转）',
    isFullSha(LOCAL) && isFullSha(REMOTE) && !isFullSha(LOCAL7) && LOCAL.length === 40,
    'local=' + LOCAL.length + '/' + LOCAL + ' remote=' + REMOTE.length);

  // ---- 判据四态 ----
  cell('两个完整号逐字相同 = match', previewHeadVerdict(LOCAL, LOCAL, false) === 'match',
    'got=' + previewHeadVerdict(LOCAL, LOCAL, false));
  cell('号不同 + 树逐字相同 = reflow（不许读成"本轮没推"）',
    previewHeadVerdict(LOCAL, REMOTE, true) === 'reflow',
    'got=' + previewHeadVerdict(LOCAL, REMOTE, true));
  cell('号不同 + 树也不同 = behind', previewHeadVerdict(LOCAL, REMOTE, false) === 'behind',
    'got=' + previewHeadVerdict(LOCAL, REMOTE, false));
  cell('喂 7 位显示短号 → 判读不出，不塌进 behind（§2 #2：凭空多出方向）',
    previewHeadVerdict(LOCAL7, REMOTE7, true) === 'unreadable',
    'got=' + previewHeadVerdict(LOCAL7, REMOTE7, true));
  cell('远端为空串 / null / undefined → 读不出（缺字段不许当"落后"）',
    previewHeadVerdict(LOCAL, '', false) === 'unreadable' &&
    previewHeadVerdict(LOCAL, null, false) === 'unreadable' &&
    previewHeadVerdict(LOCAL, undefined, true) === 'unreadable',
    [previewHeadVerdict(LOCAL, '', false), previewHeadVerdict(LOCAL, null, false)].join(','));
  cell('两边都读不出 → 仍单独占一格，不猜 match',
    previewHeadVerdict(undefined, null, true) === 'unreadable',
    'got=' + previewHeadVerdict(undefined, null, true));
  cell('读不出排在 match 之前（同样两个短串相等也不许判"同一发"）',
    previewHeadVerdict('abc123', 'abc123', true) === 'unreadable',
    'got=' + previewHeadVerdict('abc123', 'abc123', true));
  cell('40 位但带非十六进制字符 → 读不出（不许正则放宽成"像 sha 就行"）',
    previewHeadVerdict('z' + LOCAL.slice(1), LOCAL, true) === 'unreadable',
    'got=' + previewHeadVerdict('z' + LOCAL.slice(1), LOCAL, true));
  cell('首尾空白（子进程带回车）不影响判定（CRLF 归一在调用方之外也要扛住）',
    previewHeadVerdict('  ' + LOCAL + ' \r\n', LOCAL, false) === 'match',
    'got=' + previewHeadVerdict('  ' + LOCAL + ' \r\n', LOCAL, false));
  cell('大写号按读不出处理（GitHub 恒回小写，"像 sha"不等于 sha —— 不猜）',
    previewHeadVerdict(LOCAL.toUpperCase(), LOCAL, true) === 'unreadable',
    'got=' + previewHeadVerdict(LOCAL.toUpperCase(), LOCAL, true));
  var producedVerdicts = [previewHeadVerdict(LOCAL, LOCAL, false), previewHeadVerdict(LOCAL, REMOTE, true),
    previewHeadVerdict(LOCAL, REMOTE, false), previewHeadVerdict(LOCAL7, REMOTE, true)];
  cell('四态穷尽：表里每一态都构造得出来，且构造不出第五态',
    PREVIEW_HEAD_VERDICTS.length === 4 &&
    PREVIEW_HEAD_VERDICTS.every(function (v) { return producedVerdicts.indexOf(v) >= 0; }) &&
    producedVerdicts.every(function (v) { return PREVIEW_HEAD_VERDICTS.indexOf(v) >= 0; }),
    'produced=' + JSON.stringify(producedVerdicts));

  // ---- 说话层 ----
  var mNote = previewHeadNotice('match', LOCAL, REMOTE, 'exp/1.3.3');
  cell('match 放行且把这一发与 tag 名都印出来',
    mNote.fatal === false && mNote.msg.indexOf(LOCAL7) >= 0 && mNote.msg.indexOf(PREVIEW_TAG) >= 0,
    'msg=' + mNote.msg);
  var rNote = previewHeadNotice('reflow', LOCAL, REMOTE, 'exp/1.3.3');
  cell('reflow 放行但两个号都要在场（只印一个就分不清谁停在哪儿）',
    rNote.fatal === false && rNote.msg.indexOf(REMOTE7) >= 0 && rNote.msg.indexOf(LOCAL7) >= 0,
    'msg=' + rNote.msg);
  var bNote = previewHeadNotice('behind', LOCAL, REMOTE, 'exp/1.3.3');
  cell('behind 必须挡住，且出口写的是「先 push 再重跑」',
    bNote.fatal === true && /先 push 再重跑/.test(bNote.msg) && /本轮提交还没推/.test(bNote.msg),
    'fatal=' + bNote.fatal + ' msg=' + bNote.msg);
  cell('behind 那句要点名「本工具不会替你 push」（队列 #106 不许自动替人推）',
    bNote.msg.indexOf('本工具不会替你 push') >= 0, 'msg=' + bNote.msg);
  var uNote = previewHeadNotice('unreadable', '', REMOTE, 'exp/1.3.3');
  cell('读不出挡住，句子说"这一格判不了"，且不许出现 behind 那句断言（"本轮提交还没推"是方向）',
    uNote.fatal === true && /判不了/.test(uNote.msg) && uNote.msg.indexOf('本轮提交还没推') < 0,
    'msg=' + uNote.msg);
  cell('读不出要把空值加引号印出来（空串裸印出来等于什么都没印）',
    uNote.msg.indexOf('""') >= 0, 'msg=' + uNote.msg);
  cell('四态各有话且不抛（断言名承诺几态就得说几句，§2 #18）',
    PREVIEW_HEAD_VERDICTS.every(function (v) {
      try { var n = previewHeadNotice(v, LOCAL, REMOTE, 'exp/1.3.3'); return typeof n.msg === 'string' && n.msg.length > 10; } catch (e) { return false; }
    }),
    'verdicts=' + PREVIEW_HEAD_VERDICTS.join(','));

  // ---- 回读层 ----
  var ok1 = previewReadbackNotice(LOCAL, LOCAL, '');
  cell('回读对上了要说「同一发」并带两个号',
    ok1.indexOf('✓ 同一发') >= 0 && ok1.indexOf(LOCAL7) >= 0, 'line=' + ok1);
  var ok2 = previewReadbackNotice(REMOTE, LOCAL, '');
  cell('回读不上要说「线上 tag 指的不是盘上这一发」（tag 停在旧头时日志不许一片绿）',
    ok2.indexOf('⚠ 不同') >= 0 && ok2.indexOf('线上 tag 指的不是盘上这一发') >= 0 &&
    ok2.indexOf(REMOTE7) >= 0 && ok2.indexOf(LOCAL7) >= 0, 'line=' + ok2);
  var ok3 = previewReadbackNotice(LOCAL, LOCAL, '404 Not Found');
  cell('复查本身失败只说明"没能复查"，不许说成 tag 没移动（§2 #12 单独占一格）',
    ok3.indexOf('读不出') >= 0 && ok3.indexOf('404 Not Found') >= 0 &&
    ok3.indexOf('不等于 tag 没移动') >= 0 && ok3.indexOf('✓ 同一发') < 0 && ok3.indexOf('⚠ 不同') < 0,
    'line=' + ok3);
  var ok4 = previewReadbackNotice(LOCAL7, LOCAL, '');
  cell('回读拿到的是短号 → 走读不出，不许判成"不同"（凭空多一条断言）',
    ok4.indexOf('读不出') >= 0 && ok4.indexOf('⚠ 不同') < 0, 'line=' + ok4);

  // ---- 本机那枚 ref（队列 #276：发版只动线上，本机 `refs/tags/preview` 从不跟着挪）----
  var ltSame = previewLocalTagNotice(LOCAL, LOCAL, null, '');
  cell('本机也指在同一发 → 说 ✓ 且不许出现"从不跟着挪"（别把没事说成有事）',
    ltSame.indexOf('✓') >= 0 && ltSame.indexOf('从不跟着挪') < 0 && ltSame.indexOf(LOCAL7) >= 0, 'line=' + ltSame);
  var ltOld = previewLocalTagNotice(LOCAL, REMOTE, 50, '');
  cell('本机旧着 → 两个号、落后发数、`git fetch --tags --force` 三样都在场，且写明"已移动"说的是线上',
    ltOld.indexOf(LOCAL7) >= 0 && ltOld.indexOf(REMOTE7) >= 0 && ltOld.indexOf('50 发') >= 0 &&
    ltOld.indexOf('git fetch --tags --force') >= 0 && ltOld.indexOf('**线上**') >= 0, 'line=' + ltOld);
  cell('落后发数读不出 → 印"读不出"，⛔ 压成 0（"线上多 0 发"是一句自明的假话）',
    previewLocalTagNotice(LOCAL, REMOTE, null, '').indexOf('线上多 读不出') >= 0 &&
    previewLocalTagNotice(LOCAL, REMOTE, null, '').indexOf('0 发') < 0,
    'line=' + previewLocalTagNotice(LOCAL, REMOTE, null, ''));
  var ltErr = previewLocalTagNotice(LOCAL, LOCAL, null, 'unknown revision');
  cell('本机那一格没读成 → 压过"号相等"，且两头结论都不许出现（§2 #12 单独占一格）',
    ltErr.indexOf('没读成') >= 0 && ltErr.indexOf('unknown revision') >= 0 &&
    ltErr.indexOf('✓') < 0 && ltErr.indexOf('仍停在') < 0, 'line=' + ltErr);
  var ltAbsent = previewLocalTagNotice('', REMOTE, null, '');
  cell('本机没有那一枚 → 单独一句"本机没有"，不许塌进没读成也不许塌进旧着',
    ltAbsent.indexOf('本机没有') >= 0 && ltAbsent.indexOf('没读成') < 0 && ltAbsent.indexOf('仍停在') < 0,
    'line=' + ltAbsent);
  var ltShort = previewLocalTagNotice(LOCAL7, REMOTE, null, '');
  cell('本机读数不是完整 40 位 → 走"不猜新旧"，不许拿短号比出落后（同上那条 §2 #2 的形状）',
    ltShort.indexOf('不猜新旧') >= 0 && ltShort.indexOf('落后') < 0 && ltShort.indexOf('仍停在') < 0,
    'line=' + ltShort);
  // 挂载对照：判据写好却没人调 = 本机那一格永远不会出声（AGENTS §5「留在链外的判据」同一族）
  var previewSrc = '';
  try { previewSrc = fs.readFileSync(path.join(__dirname, 'github-release.js'), 'utf8'); } catch (eSrc) { previewSrc = ''; }
  // 挂载判据要抓得住两种偷懒：删掉调用行、把调用行注释掉。
  // ⛔ 整段 indexOf：注释掉以后子串还在原处，探针照样绿（批次 465 摘刀现场）。
  var callHead = ['console', '.log(', 'previewLocalTagNotice', '('].join('');
  var callLine = -1;
  for (var li = previewSrc.indexOf('async function cmdPreview()'); li >= 0; li = -1) {
    var rows = previewSrc.slice(li, previewSrc.indexOf('function cmdPreviewSelftest()')).split('\n');
    for (var ri = 0; ri < rows.length; ri++) {
      var t = rows[ri].replace(/^\s+/, '');
      if (t.indexOf('//') === 0 || t.indexOf('*') === 0) continue;
      if (t.indexOf(callHead) === 0) { callLine = ri; break; }
    }
  }
  var readNeedle = ['git([', "'rev-list', '-n1', PREVIEW_TAG"].join('');
  var bodyStart = previewSrc.indexOf('async function cmdPreview()');
  var selfStart = previewSrc.indexOf('function cmdPreviewSelftest()');
  var readAt = previewSrc.indexOf(readNeedle);
  cell('`cmdPreview()` 真的把这一格打印出来（挂载对照，源码现读）',
    !!previewSrc && bodyStart >= 0 && selfStart > bodyStart && callLine >= 0 &&
    readAt > bodyStart && readAt < selfStart,
    previewSrc ? 'callLine=' + callLine + ' read=' + readAt + ' body=' + bodyStart + '/' + selfStart :
      '读不到本文件 —— 读不出当失败');

  var fails = cells.filter(function (c) { return !c.ok; });
  fails.forEach(function (c) { console.log('  [FAIL] ' + c.name + ' → ' + c.detail); });
  if (fails.length) {
    console.log('\n预览 tag 落点自测未通过：' + fails.length + ' / ' + cells.length + ' 格红');
    process.exitCode = 1;
    return;
  }
  console.log('自测通过（共 ' + cells.length + ' 格）—— 预览 tag 落点四态不联网即可核对');
}

// ---------------------------------------------------------------------------
// swap-selftest：把「先把新字节传到暂存名 → 再删旧 → 再改名顶上」那一族逐格钉住
// （批次 335 / 队列 #136；起因是批次 334 收口那一发 preview 真把下载口空了约 25 秒）
// 不联网、不读令牌、不真睡 —— 假服务器只在内存里挪附件名单，跑的是**真 swapAsset**。
// ⚠️ 注入的失败状态码一律用 422，不许用 500：5xx 会让 api() 走退避重试（DELETE／PATCH 都是幂等），
//    自测就成了真等 65 秒，且"删旧失败"那一格会被重试读成"删成了"。
// ---------------------------------------------------------------------------
async function cmdSwapSelftest() {
  var NAME = 'omitone.zip';
  var STAGE = NAME + STAGE_SUFFIX;   // 暂存名从常数拼，不在自测里再抄一遍字面量
  var W = { name: NAME, file: 'dist/omitone-selftest.bin' };
  var DATA = Buffer.alloc(120, 97);
  var LOCAL_SHA = crypto.createHash('sha256').update(DATA).digest('hex');
  var OTHER_SHA = 'f'.repeat(64);
  var LIST_PATH = base + '/releases/1/assets';
  var ASSET_RE = /^\/repos\/[^/]+\/[^/]+\/releases\/assets\/(\d+)$/;

  var cells = [];
  function cell(name, ok, detail) { cells.push({ name: name, ok: !!ok, detail: String(detail) }); }
  function has(text, needle) { return String(text).indexOf(needle) >= 0; }
  function need(srv, id) { return 'DELETE api /repos/' + OWNER + '/' + REPO + '/releases/assets/' + id; }

  var allServers = [];
  function mkSrv(initial, o) {
    o = o || {};
    var s = {
      opt: o, calls: [], created: [], at: { deleteCalls: [], upload: null }, stateTries: 0,
      failRename: !!o.failRename, flipAfter: (o.flipAfter === undefined ? null : o.flipAfter),
      deleteFailsFor: (o.deleteFails === undefined ? null : o.deleteFails),
      uploadStatus: o.uploadStatus || 0, uploadThrow: !!o.uploadThrow, stateThrow: !!o.stateThrow,
      dropOnRename: !!o.dropOnRename, renameDigest: o.renameDigest || null,
      renameSize: (typeof o.renameSize === 'number' ? o.renameSize : null),
      dropIdFromCreate: !!o.dropIdFromCreate, hideFromList: !!o.hideFromList
    };
    // 初始名单里的 id 按位置给：第 1 枚 = 10（真名旧附件），第 2 枚 = 11（暂存件），第 3 枚 = 12
    s.assets = (initial || []).map(function (a, i) {
      return Object.assign({ id: 10 + i, size: 11, digest: null, state: 'uploaded' }, a);
    });
    var nextId = 90;
    s.find = function (id) { return s.assets.filter(function (a) { return a.id === id; })[0] || null; };
    s.byName = function (n) { return s.assets.filter(function (a) { return a.name === n; })[0] || null; };
    s.idx = function (needle) {
      for (var i = 0; i < s.calls.length; i++) { if (has(s.calls[i], needle)) return i; }
      return -1;
    };
    s.count = function (needle) { return s.calls.filter(function (d) { return has(d, needle); }).length; };
    s.reply = function (status, obj) {
      var text = obj === undefined ? '' : JSON.stringify(obj);
      return { ok: status >= 200 && status < 300, status: status, text: async function () { return text; } };
    };
    allServers.push(s);
    s.handle = async function (url, init) {
      var u = new URL(url);
      var m = String((init && init.method) || 'GET').toUpperCase();
      var host = u.host === 'uploads.github.com' ? 'uploads' : 'api';
      var disp = m + ' ' + host + ' ' + u.pathname + (u.search || '');
      s.calls.push(disp);
      if (host === 'uploads') {
        var nm = decodeURIComponent(u.searchParams.get('name') || '');
        var body = init.body;
        var sha = crypto.createHash('sha256').update(body).digest('hex');
        s.created.push({ name: nm, size: body.length, sha: sha });
        s.at.upload = { realNameStill: !!s.byName(NAME), stageThere: !!s.byName(STAGE), name: nm };
        if (s.uploadThrow) throw new Error('fetch failed');
        if (s.uploadStatus) return s.reply(s.uploadStatus, { message: 'Fail Fast' });
        if (s.byName(nm)) return s.reply(422, { message: 'Already Exists' });   // GitHub 拒绝同名附件
        var a = { id: nextId++, name: nm, size: body.length, digest: sha, state: 'uploaded' };
        if (o.stagedDigest !== undefined) a.digest = o.stagedDigest;
        if (o.stagedState) a.state = o.stagedState;
        if (!s.hideFromList) s.assets.push(a);
        var out = { name: a.name, state: a.state, size: a.size };
        if (!s.dropIdFromCreate) out.id = a.id;
        return s.reply(201, out);
      }
      if (u.pathname === LIST_PATH && m === 'GET') return s.reply(200, s.assets);
      var one = ASSET_RE.exec(u.pathname);
      if (one) {
        var id = Number(one[1]);
        var a2 = s.find(id);
        if (m === 'GET') {
          if (!a2) return s.reply(404, { message: 'Not Found' });
          s.stateTries++;
          if (s.stateThrow) return s.reply(403, { message: 'nope' });
          var st = a2.state;
          if (s.flipAfter !== null && a2.name === STAGE && s.stateTries <= s.flipAfter) st = 'uploading';
          return s.reply(200, { id: a2.id, state: st });
        }
        if (m === 'DELETE') {
          s.at.deleteCalls.push({
            id: id, name: a2 ? a2.name : '(已不在)',
            realStill: !!s.byName(NAME), stageStill: !!s.byName(STAGE)
          });
          if (s.deleteFailsFor === id) return s.reply(422, { message: 'Fail Fast' });
          if (!a2) return s.reply(404, { message: 'Not Found' });
          s.assets = s.assets.filter(function (x) { return x.id !== id; });
          return s.reply(204);
        }
        if (m === 'PATCH') {
          if (s.failRename) return s.reply(422, { message: 'Fail Fast' });
          if (!a2) return s.reply(404, { message: 'Not Found' });
          if (s.dropOnRename) { s.assets = s.assets.filter(function (x) { return x.id !== id; }); return s.reply(200, { id: id }); }
          var patch = {};
          try { patch = JSON.parse((init && init.body) || '{}'); } catch (ePatch) { patch = {}; }
          if (patch.name) a2.name = String(patch.name);
          if (s.renameDigest) a2.digest = s.renameDigest;
          if (s.renameSize !== null) a2.size = s.renameSize;
          return s.reply(200, a2);
        }
      }
      return s.reply(499, { message: 'UNROUTED ' + m + ' ' + u.pathname });
    };
    return s;
  }

  var realFetch = globalThis.fetch;
  var realSleep = sleep;
  var realHeaders = _headers;
  var realToken = token;
  var realLog = console.log;
  var sleepMs = [];
  var tokenCalls = 0;
  var printed = [];
  var srvNow = null;

  async function go(s, keepPrint) {
    srvNow = s;
    if (!keepPrint) printed.length = 0;
    var before = sleepMs.length;
    var out = { ok: false, err: '', val: null, printed: '' };
    try {
      out.val = await swapAsset(1, W, DATA, '附件');
      out.ok = true;
    } catch (e) {
      out.err = String((e && e.message) || e);
    }
    out.sleeps = sleepMs.slice(before);
    out.printed = printed.join('\n');
    return out;
  }

  try {
    globalThis.fetch = function (url, init) { return srvNow.handle(url, init); };
    sleep = function (ms) { sleepMs.push(ms); return Promise.resolve(); };
    token = function () { tokenCalls++; return 'selftest-stub'; };
    _headers = { 'Authorization': 'Bearer selftest-stub' };
    console.log = function () { printed.push(Array.prototype.slice.call(arguments).join(' ')); };

    // ---- ① 顺利那一趟：顺序 + 两个「此刻还在位」的快照 ----
    var s1 = mkSrv([{ name: NAME, size: 11, digest: 'a'.repeat(64) }]);
    var r1 = await go(s1);
    var iUp = s1.idx('POST uploads'), iDel = s1.idx(need(s1, 10)), iPat = s1.idx('PATCH');
    cell('①先传新再删旧再改名，三个落点的先后由请求日志钉住',
      r1.ok && iUp >= 0 && iDel > iUp && iPat > iDel,
      'ok=' + r1.ok + ' 上传@' + iUp + ' 删旧@' + iDel + ' 改名@' + iPat + ' 共' + s1.calls.length + '发 err=' + r1.err.slice(0, 60));
    cell('②上传那一发落地时旧附件还挂在真名上（下载口此刻有东西可下）',
      !!s1.at.upload && s1.at.upload.realNameStill === true && s1.at.upload.stageThere === false,
      '快照=' + JSON.stringify(s1.at.upload));
    cell('③删真名那一发此刻暂存件已在名单里（字节已经躺在服务器上）',
      s1.at.deleteCalls.length === 1 && s1.at.deleteCalls[0].name === NAME &&
      s1.at.deleteCalls[0].stageStill === true,
      '删的=' + JSON.stringify(s1.at.deleteCalls[0]));
    cell('④传上去用的是暂存名，真名从头到尾没被同名占用',
      s1.at.upload && s1.at.upload.name === STAGE && s1.byName(STAGE) === null && !!s1.byName(NAME),
      '上传名=' + (s1.at.upload && s1.at.upload.name) + ' 收尾名单=' + s1.assets.map(function (a) { return a.name; }).join(','));

    // ---- ⑤ 续用摘要相符的暂存件 ----
    var s2 = mkSrv([{ name: NAME, size: 11 }, { name: STAGE, size: 120, digest: LOCAL_SHA }]);
    var r2 = await go(s2);
    cell('⑤摘要对得上的暂存件直接续用，一个字节都不重传',
      r2.ok && s2.created.length === 0 && has(r2.printed, '续用已在的暂存件'),
      '上传次数=' + s2.created.length + ' ok=' + r2.ok + ' err=' + r2.err.slice(0, 60));

    // ---- ⑥⑦ 暂存件字节不符 / 摘要读不回 ----
    var s3 = mkSrv([{ name: NAME, size: 11 }, { name: STAGE, size: 7, digest: OTHER_SHA }]);
    var r3 = await go(s3);
    cell('⑥暂存件摘要与这一份不符就清掉重传（不许拿它当已经传好）',
      r3.ok && s3.idx(need(s3, 11)) >= 0 && s3.idx(need(s3, 11)) < s3.idx('POST uploads') && s3.created.length === 1,
      '删旧暂存@' + s3.idx(need(s3, 11)) + ' 上传@' + s3.idx('POST uploads') + ' 次数=' + s3.created.length);
    var s4 = mkSrv([{ name: NAME, size: 11 }, { name: STAGE, size: 120, digest: LOCAL_SHA }], { stagedDigest: null });
    s4.assets[1].digest = null;
    var r4 = await go(s4);
    cell('⑦接口没给摘要时不许读成「字节已经一样」，要说证不了并清掉重传（§2 #12）',
      r4.ok && has(r4.printed, '接口未给摘要，证不了') && has(r4.printed, '清掉重传') && s4.created.length === 1,
      'ok=' + r4.ok + ' 上传次数=' + s4.created.length + ' 话=' + r4.printed.replace(/\n/g, '｜').slice(0, 120));

    // ---- ⑧⑨ 上传那一发失败 ----
    var s5 = mkSrv([{ name: NAME, size: 11, digest: 'a'.repeat(64) }], { uploadStatus: 422 });
    var r5 = await go(s5);
    cell('⑧上传失败要说出旧附件没动、下载口没断，且一发 DELETE 都不许有',
      !r5.ok && has(r5.err, '传新字节这一步没成') && has(r5.err, '下载口没断') &&
      s5.count('DELETE') === 0 && s5.find(10) !== null && has(s5.find(10).digest, 'aaaa'),
      'ok=' + r5.ok + ' 删次数=' + s5.count('DELETE') + ' err=' + r5.err.slice(0, 90));
    var s6 = mkSrv([{ name: NAME, size: 11 }], { uploadThrow: true });
    var r6 = await go(s6);
    cell('⑨上传那一发是 POST，抖断时只问一发不重发（§7.3），真名照旧在位',
      !r6.ok && s6.count('POST uploads') === 1 && s6.count('DELETE') === 0 && !!s6.byName(NAME) &&
      has(r6.err, 'fetch failed'),
      '上传次数=' + s6.count('POST uploads') + ' 删次数=' + s6.count('DELETE') + ' err=' + r6.err.slice(0, 90));

    // ---- ⑩ 上传响应没 id，但线上列得出来 → 认回 ----
    var s7 = mkSrv([{ name: NAME, size: 11 }], { dropIdFromCreate: true });
    var r7 = await go(s7);
    cell('⑩上传响应没给 id 时改按名单认回那一枚，不许当成没传上去',
      r7.ok && has(r7.printed, '已顶上'), 'ok=' + r7.ok + ' err=' + r7.err.slice(0, 90));

    // ---- ⑪ 传完了但线上根本读不回 ----
    var s8 = mkSrv([{ name: NAME, size: 11 }], { dropIdFromCreate: true, hideFromList: true });
    var r8 = await go(s8);
    cell('⑪暂存件传完却从线上读不回要单独说话，并留下旧附件',
      !r8.ok && has(r8.err, '暂存件传完了但从线上读不回来') && has(r8.err, '旧附件照旧在位') &&
      s8.count('DELETE') === 0 && !!s8.byName(NAME),
      'ok=' + r8.ok + ' 删次数=' + s8.count('DELETE') + ' err=' + r8.err.slice(0, 90));

    // ---- ⑫⑬⑭ 等 state ----
    // ⑫ 只拧 flipAfter，**不要**再配 stagedState：那一枚是把 state 永久钉成 uploading，
    //    那样 flipAfter 永远翻不动（这不是"晚点变好"，是"永远不会变好"＝⑬ 的场景）。
    var s9 = mkSrv([{ name: NAME, size: 11 }], { flipAfter: 2 });
    var r9 = await go(s9);
    cell('⑫暂存件只报 uploading 时要等，等够了照样顶上（不是当场下结论）',
      r9.ok && s9.stateTries === 3 && r9.sleeps.length === 2 &&
      r9.sleeps.every(function (ms) { return ms === STAGE_READY_MS; }),
      'ok=' + r9.ok + ' 问了几发=' + s9.stateTries + ' 等了几次=' + r9.sleeps.length);
    var s10 = mkSrv([{ name: NAME, size: 11 }], { stagedState: 'uploading' });
    var r10 = await go(s10);
    cell('⑬等不到 uploaded 就收手：问满 STAGE_READY_TRIES 发、旧附件不动、暂存件摘掉',
      !r10.ok && s10.stateTries === STAGE_READY_TRIES && has(r10.err, '问 ' + STAGE_READY_TRIES + ' 发') &&
      has(r10.err, '下载口没断') && r10.sleeps.length === STAGE_READY_TRIES - 1 &&
      !!s10.byName(NAME) && s10.byName(STAGE) === null,
      'ok=' + r10.ok + ' 问了几发=' + s10.stateTries + ' 等了几次=' + r10.sleeps.length +
      ' 真名还在=' + !!s10.byName(NAME) + ' err=' + r10.err.slice(0, 90));
    var s11 = mkSrv([{ name: NAME, size: 11 }], { stateThrow: true });
    var r11 = await go(s11);
    cell('⑭单枚附件读不出要说出「停在 state=读不出」，不许塌进 uploaded',
      !r11.ok && has(r11.err, '停在 state=读不出') && has(r11.err, '旧附件照旧在位') && !!s11.byName(NAME),
      'ok=' + r11.ok + ' err=' + r11.err.slice(0, 110));

    // ---- ⑮ 删旧失败 ----
    var s12 = mkSrv([{ name: NAME, size: 11 }], { deleteFails: 10 });
    var r12 = await go(s12);
    cell('⑮删旧附件失败要说「重跑同一发即可续」，且改名一步都不许走',
      !r12.ok && has(r12.err, '删旧附件失败') && has(r12.err, '重跑同一发命令即可续') &&
      s12.idx('PATCH') === -1 && !!s12.byName(NAME) && !!s12.byName(STAGE),
      'ok=' + r12.ok + ' 改名@' + s12.idx('PATCH') + ' 真名=' + !!s12.byName(NAME) + ' err=' + r12.err.slice(0, 90));

    // ---- ⑯ 改名失败后能续 ----
    var s13 = mkSrv([{ name: NAME, size: 11 }], { failRename: true });
    var r13a = await go(s13);
    s13.failRename = false;
    var r13b = await go(s13);
    cell('⑯改名那一步断了，重跑同一发按摘要认回暂存件（不再传第二份字节）并顶上',
      !r13a.ok && has(r13a.err, '卡在改名这一步') && r13b.ok &&
      s13.created.length === 1 && !!s13.byName(NAME) && s13.byName(STAGE) === null &&
      has(r13b.printed, '续用已在的暂存件'),
      '第一趟=' + r13a.err.slice(0, 60) + ' 第二趟ok=' + r13b.ok + ' 上传次数=' + s13.created.length +
      ' 名单=' + s13.assets.map(function (a) { return a.name; }).join(','));

    // ---- ⑰ 改名后线上读不回真名 ----
    var s14 = mkSrv([{ name: NAME, size: 11 }], { dropOnRename: true });
    var r14 = await go(s14);
    cell('⑰改名后读不回真名要说「下载口可能是空的」并点名只读核验命令',
      !r14.ok && has(r14.err, '改名之后从线上读不回这个名字') && has(r14.err, '下载口可能是空的') &&
      has(r14.err, 'verify'),
      'ok=' + r14.ok + ' err=' + r14.err.slice(0, 110));

    // ---- ⑱⑲ 顶上之后字节对不上 ----
    var s15 = mkSrv([{ name: NAME, size: 11 }], { renameDigest: OTHER_SHA });
    var r15 = await go(s15);
    cell('⑱顶上的是别一份字节要当场红并说这是错包（宁可人来复核也不静默发出去）',
      !r15.ok && has(r15.err, '顶上的是别一份字节') && has(r15.err, '错包'),
      'ok=' + r15.ok + ' err=' + r15.err.slice(0, 110));
    var s16 = mkSrv([{ name: NAME, size: 11 }], { renameSize: DATA.length + 7 });
    var r16 = await go(s16);
    cell('⑲线上字节数与本地不等要带两个数点名（不许只说不一致）',
      !r16.ok && has(r16.err, '字节数对不上') && has(r16.err, String(DATA.length + 7)) && has(r16.err, String(DATA.length)),
      'ok=' + r16.ok + ' err=' + r16.err.slice(0, 110));

    // ---- ⑳ 接口未给摘要时成功那句怎么说 ----
    var s17 = mkSrv([{ name: NAME, size: 11 }], { stagedDigest: null });
    var r17 = await go(s17);
    cell('⑳摘要读不回来时只比字节数，成功那句要说出这个口径',
      r17.ok && has(r17.printed, '接口未给摘要，只比了字节数'),
      'ok=' + r17.ok + ' 话=' + (r17.printed.split('\n').pop() || '').slice(0, 110));

    // ---- ㉑ 线上原本没有这个名字 ----
    var s18 = mkSrv([]);
    var r18 = await go(s18);
    cell('㉑线上原本没这个名字时直接顶上，一发 DELETE 都不许有',
      r18.ok && s18.count('DELETE') === 0 && has(r18.printed, '线上原本没有这个名字'),
      'ok=' + r18.ok + ' 删次数=' + s18.count('DELETE') + ' err=' + r18.err.slice(0, 90));

    // ---- ㉒㉓ 残留暂存件的清理 ----
    var s19 = mkSrv([{ name: NAME, size: 11 }, { name: STAGE, size: 120, digest: LOCAL_SHA },
      { name: STAGE, size: 7, digest: OTHER_SHA }]);
    var r19 = await go(s19);
    cell('㉒顶上之后残留的第二枚暂存件要被清掉（下载口不靠它占位）',
      r19.ok && s19.idx(need(s19, 12)) > s19.idx('PATCH') && s19.byName(STAGE) === null,
      'ok=' + r19.ok + ' 清残留@' + s19.idx(need(s19, 12)) + ' 改名@' + s19.idx('PATCH') +
      ' 名单=' + s19.assets.map(function (a) { return a.name; }).join(','));
    var s20 = mkSrv([{ name: NAME, size: 11 }, { name: STAGE, size: 120, digest: LOCAL_SHA },
      { name: STAGE, size: 7, digest: OTHER_SHA }], { deleteFails: 12 });
    var r20 = await go(s20);
    cell('㉓残留清不掉只出一句「不影响下载口」，主结论不许因此变红（§2 #2 挂起比报错贵）',
      r20.ok && has(r20.printed, '不影响下载口') && has(r20.printed, '已顶上'),
      'ok=' + r20.ok + ' err=' + r20.err.slice(0, 90) + ' 话=' + r20.printed.replace(/\n/g, '｜').slice(0, 120));

    // ---- 卫生格 ----
    var routed = allServers.filter(function (s) { return s.idx('499') >= 0; });
    cell('㉔假服务器每一发都路由得到（499 说明自测自己的尺歪了，不是生产坏了）',
      routed.length === 0, '落到 499 的服务器=' + routed.length + ' 共扫' + allServers.length + ' 个场景');
    cell('㉕整轮自测一次都没读用户的令牌文件（§7.5：令牌值不进任何输出）',
      tokenCalls === 0, 'token 被调=' + tokenCalls);

    // 结论必须打在**交回真 console.log 之后**：被 stub 着打印，"未通过"那句只进 printed 数组，
    // stdout 一个字没有 —— 第 42 项只会读到"没交出总账"，比读到红更难查。
    console.log = realLog;
    var fails = cells.filter(function (c) { return !c.ok; });
    fails.forEach(function (c) { console.log('  [FAIL] ' + c.name + ' → ' + c.detail); });
    if (fails.length) {
      console.log('\n附件替换先后自测未通过：' + fails.length + ' / ' + cells.length + ' 格红');
      process.exitCode = 1;
      return;
    }
    console.log('自测通过（共 ' + cells.length + ' 格）—— 先传新再删旧的五个落点不联网即可核对');
  } finally {
    globalThis.fetch = realFetch;
    sleep = realSleep;
    _headers = realHeaders;
    token = realToken;
    console.log = realLog;
  }
}

// ---------------------------------------------------------------------------
// print-gate-selftest：印刷记录闸判据的逐格对照（批次 431，队列 #192-A）
// 不联网、不读令牌、不动附件 —— 九格判定喂纯内存夹具；记录侧三种形状另用
// printGateReadRecord **只读**真盘验（幽灵路径 / 源码文件 / manifest），零残留。
// 用法：node tools/github-release.js print-gate-selftest
// ---------------------------------------------------------------------------
function cmdPrintGateSelftest() {
  var cells = [];
  var fails = [];
  function cell(name, ok, detail) {
    cells.push(name);
    if (!ok) fails.push({ name: name, detail: detail || '那一格红了' });
  }

  function hex64(ch) {
    var s = '';
    for (var i = 0; i < 64; i++) s += ch;
    return s;
  }
  var SRC_SHA = hex64('1'), STAMPED_SHA = hex64('2'), PDF_SHA = hex64('3');
  var CREATED = '2026-12-14T13:09:27+00:00';
  var STAMPS = { 品牌名: 4, 版本行: 2, 压缩包名: 0 };
  function recOut() {
    return { rec: { at: '2026-12-14T13:09:28+08:00', version: '1.3.3', pages: 41,
      srcSha256: SRC_SHA, stampedSha256: STAMPED_SHA, pdfSha256: PDF_SHA,
      pdfCreated: CREATED, stamps: JSON.parse(JSON.stringify(STAMPS)) } };
  }
  function diskOut() {
    return { srcSha: SRC_SHA, stampedSha: STAMPED_SHA, stampsNow: JSON.parse(JSON.stringify(STAMPS)),
      version: '1.3.3', pdfSha: PDF_SHA, created: CREATED };
  }
  function has(list, frag) {
    return list.some(function (s) { return s.indexOf(frag) !== -1; });
  }

  // 0) 样本自证：夹具摘要必须 64 位十六进制且互不相同 —— 样本坏了整轮判据都空转
  cell('样本号自己是 64 位十六进制且互不相同（样本坏了整轮判据都空转）',
    /^[0-9a-f]{64}$/.test(SRC_SHA) && /^[0-9a-f]{64}$/.test(STAMPED_SHA) &&
    /^[0-9a-f]{64}$/.test(PDF_SHA) && SRC_SHA !== STAMPED_SHA && STAMPED_SHA !== PDF_SHA,
    '样本形状坏了');

  // 1) 绿控：两侧全配 → 0 格红（这一格红了，下面的刀全是空转）
  var g = printGateJudge(recOut(), diskOut());
  cell('绿控：记录与盘两侧全配 → 0 格红', g.length === 0, JSON.stringify(g));

  // 2–4) 记录侧三种形状：不存在 / 读不出 JSON / 缺字段 —— 只读真盘，零残留
  var ghost = path.join(__dirname, 'print-gate-ghost-' + process.pid + '.json');
  var eGhost = printGateReadRecord(ghost);
  cell('记录不存在 → err 形状点名「不存在」且不带 rec',
    eGhost.err && eGhost.err.indexOf('不存在') !== -1 && !eGhost.rec, String(eGhost.err));
  var eSrc = printGateReadRecord(require.resolve('./manual-pdf.js'));
  cell('记录读不出 JSON → err 形状点名「读不出 JSON」',
    eSrc.err && eSrc.err.indexOf('读不出 JSON') !== -1, String(eSrc.err));
  var eMan = printGateReadRecord(path.join(ROOT, 'manifest.json'));
  cell('记录缺字段 → err 点名缺哪些字段',
    eMan.err && eMan.err.indexOf('缺字段') !== -1 && eMan.err.indexOf('at') !== -1, String(eMan.err));

  // 5) judge 记录侧 err → 只出一格、盘侧不再比（早退，#12）
  var r5 = printGateJudge({ err: '记录侧坏了' }, diskOut());
  cell('记录侧读不出 → judge 只出一格且不继续比盘侧',
    r5.length === 1 && r5[0].indexOf('读不出') !== -1, JSON.stringify(r5));

  // 6) judge 盘侧读不出 → 恰好一格、原因原样透传，不许读成通过
  var r6 = printGateJudge(recOut(), { err: 'PDF 不见了' });
  cell('盘侧读不出 → 恰好一格且原因原样透传',
    r6.length === 1 && r6[0].indexOf('PDF 不见了') !== -1, JSON.stringify(r6));

  // 7) PDF 摘要对不上
  var d7 = diskOut(); d7.pdfSha = hex64('9');
  var r7 = printGateJudge(recOut(), d7);
  cell('PDF 摘要对不上 → 那一格说话（含「摘要」）', has(r7, '摘要'), JSON.stringify(r7));

  // 8) 打印时刻读不出 —— 单独占一格，不许读成「已核对」
  var d8 = diskOut(); d8.created = null;
  var r8 = printGateJudge(recOut(), d8);
  cell('打印时刻读不出 → 「不许读成已核对」形状',
    has(r8, '读不出') && has(r8, '不许读成'), JSON.stringify(r8));

  // 9) 打印时刻串了
  var d9 = diskOut(); d9.created = '2026-12-15T00:00:00+00:00';
  var r9 = printGateJudge(recOut(), d9);
  cell('打印时刻串了 → 「不是同一次」', has(r9, '不是同一次'), JSON.stringify(r9));

  // 10) 版本升了没重印（stamped 不等 + src 相等）—— 不许误判成「改过手册」
  var d10 = diskOut(); d10.stampedSha = hex64('8'); d10.version = '1.3.4';
  var r10 = printGateJudge(recOut(), d10);
  cell('版本升了没重印 → 点名「还是按旧版印的」，不误判成改过手册',
    has(r10, '还是按') && !has(r10, '改过手册没重印'), JSON.stringify(r10));

  // 11) 改过手册没重印（stamped 不等 + src 不等）—— #192 那一族
  var d11 = diskOut(); d11.stampedSha = hex64('7'); d11.srcSha = hex64('6');
  var r11 = printGateJudge(recOut(), d11);
  cell('改过手册没重印 → 点名 #192，不误判成版本升',
    has(r11, '改过手册没重印') && has(r11, '#192') && !has(r11, '还是按'), JSON.stringify(r11));

  // 12) 盖入计数换了口径（内容全配、计数不同）
  var d12 = diskOut(); d12.stampsNow = { 品牌名: 5, 版本行: 2, 压缩包名: 0 };
  var r12 = printGateJudge(recOut(), d12);
  cell('盖入计数换了口径 → 「盖入计数」那一格说话', has(r12, '盖入计数'), JSON.stringify(r12));

  // 13) 多处不一致不许并格：摘要＋时刻都不同 → 两格各说各的
  var d13 = diskOut(); d13.pdfSha = hex64('9'); d13.created = '2026-12-15T00:00:00+00:00';
  var r13 = printGateJudge(recOut(), d13);
  cell('多处不一致不并格 → 两格各说各的', r13.length === 2, JSON.stringify(r13));

  fails.forEach(function (c) { console.log('  [FAIL] ' + c.name + ' → ' + c.detail); });
  if (fails.length) {
    console.log('\n印刷记录闸自测未通过：' + fails.length + ' / ' + cells.length + ' 格红');
    process.exitCode = 1;
    return;
  }
  console.log('自测通过（共 ' + cells.length + ' 格）—— 印刷记录闸九格不联网即可核对');
}

async function cmdVerify(tag) {
  if (!tag) throw new Error('verify 需要 tag');

  // ⚠️ 期望按通道取（#203）—— 预览那一发的附件名、直链、"落后于哪一条分支"都不是正式通道那套
  var want = verifyExpectations(tag);

  var tagRef = await api('GET', base + '/git/ref/tags/' + tag);
  var tagObj = await api('GET', base + '/git/tags/' + tagRef.object.sha);
  var tagTarget = tagObj.object.sha;
  // tag 与基准分支的关系用 compare 接口判定（见下方 compareAfterTag）
  console.log('tag ' + tag + '     ' + tagTarget);

  var rel = await api('GET', base + '/releases/tags/' + tag);
  console.log('release        ' + rel.html_url);
  console.log('通道           ' + want.channel + '（期望附件 ' + want.wantNames.join(' / ') + '）');
  console.log('draft          ' + rel.draft + ' / prerelease ' + rel.prerelease + ' / 说明 ' + rel.body.length + ' 字');

  // 基准分支：稳定通道照旧是 main；预览通道要比的是**这一发自己发布到的那一条**（读线上，不猜）。
  // 读不到就单独红 —— 不许把"比不了"实现成"跳过比较然后打印一致"（§2 #12/#14 同一族）。
  var baseBranch = want.baseBranch || String(rel.target_commitish || '').trim();
  var head = '';
  if (!baseBranch) {
    console.log('\n  ✗ 这一发预览的 release 没写 target_commitish —— 无法判断 tag 有没有落后于分支，' +
      '不能拿"没比"当"比过且一致"');
  } else {
    try {
      var ref = await api('GET', base + '/git/ref/heads/' + baseBranch);
      head = ref.object.sha;
      console.log('远端 ' + baseBranch + '   ' + head);
    } catch (eBranch) {
      console.log('\n  ✗ 远端读不到基准分支 ' + baseBranch + '（' + eBranch.message.slice(0, 120) +
        '）—— 「tag 有没有落后」这一格判不了');
    }
  }

  // ⚠️ 附件列表必须走 `/releases/{id}/assets` 这个**子端点**，
  //    不能读 release 响应里内嵌的 `assets` 字段 —— **那个字段可能是空的**。
  //
  //    实测（2026-09-23，v1.2.8）：内嵌 `assets` 是 `[]`，
  //    而同一时刻子端点正常返回 2 个附件（`state=uploaded`，大小也对），
  //    下载直链拿回来的字节与本地构建**逐字节一致**。
  //    读内嵌字段的后果是：把一个**完好的 Release 判成"附件缺失、下载入口是死链"**，
  //    还退出码 1 —— 让人以为发版坏了，实际什么都没坏。
  //    （`replace-asset` 那两条路早就用的是子端点，只有 verify 读错了地方。）
  var relAssets = await api('GET', base + '/releases/' + rel.id + '/assets');
  if (!Array.isArray(relAssets)) relAssets = [];

  var bad = [];
  relAssets.forEach(function (a) {
    var ok = a.state === 'uploaded';
    if (!ok) bad.push(a.name);
    console.log('  附件 ' + a.name + '  ' + (a.size / 1024).toFixed(1) + ' KB  state=' + a.state);
  });

  // 附件名必须与**这一通道**声明的逐字一致（表见 verifyExpectations）。
  // GitHub 会把非 ASCII 名字洗成 `default.pdf` 并照常返回 201 ——
  // 只看 state=uploaded 会放过这种"名字错了、其余全正常"的情况（v1.1.2 真踩过）。
  var gotNames = relAssets.map(function (a) { return a.name; });
  var read = verifyChannelReadout(want, gotNames, rel.prerelease);
  var wrongNames = read.wrongNames;

  // 这一通道依赖的那条永久直链必须真的能用（用 HEAD 探一下最终地址，不下载全文）
  var linkOk = read.linkOk;
  console.log('\n下载直链      ' + want.permalink);
  console.log('               ' + (linkOk
    ? '✓ 该 Release 里有 ' + want.zipName + '，这一通道的下载入口可用'
    : '✗ 缺 ' + want.zipName + '，' + want.channel + ' 通道的下载入口是死链！'));

  if (bad.length) console.log('\n未上传完成的附件: ' + bad.join(', '));
  if (wrongNames.length) {
    console.log('\n' + want.channel + ' 通道的附件名与声明不符 —— 实际: ' + gotNames.join(', '));
    console.log('  缺少: ' + wrongNames.join(', '));
    console.log('  原因：非 ASCII 附件名会被 GitHub 洗成 default.pdf，附件名必须纯 ASCII');
  }
  // 预览那一发摆着正式通道的名字 = 它把 `/releases/latest` 抢走了（与 cmdPreview 末尾
  // 那条 assertStableChannelIntact 同一个判据，只是这里是**核验时**再说一遍）。
  if (read.foundForbidden.length) {
    console.log('\n  ✗ 预览这一发带着正式通道的附件名: ' + read.foundForbidden.join(' / ') +
      ' —— 两条通道必须互不顶替（AGENTS §3.8）');
  }
  if (!read.prereleaseOk) {
    console.log('\n  ✗ 预览这一发的 prerelease 不是 true —— /releases/latest 会被它抢走');
  }
  // tag 之后有没有新提交？有的话**必须都不能影响用户下载到的东西**。
  //
  // 为什么不能简单地要求 `tagTarget === head`：发布之后补一条文档提交是正常操作，
  // 而那条旧断言会把它误报成"tag 与 main 不一致"并 exit=1 ——
  // 属于 AGENTS.md §5 警告的"断言实现细节而不是行为"。
  //
  // 这里要断的是**行为**，而"用户下载到的东西"其实有**两路**：
  //   (a) omitone.zip  —— 内容由 tools/build.js 的 INCLUDE 白名单决定
  //   (b) Release 附件 —— 使用说明.pdf 走这一路，**不在 zip 里**
  //
  // ⚠️ 这段改过两次，两次都是"判定漏了一类"：
  //   第一次：把"所有非 .md/.txt 文件"当成会进包的代码 —— 于是改 tools/ 下的
  //           发版脚本也报红（而 tools/ 不在白名单，用户永远拿不到）。
  //   第二次：改成按目录前缀放行后，**根目录的 使用说明.pdf 仍被误判成"进包"** ——
  //           它压根不在 INCLUDE 里，是 Release 的另一个附件。
  //           （这次是 verify 报红时发现的：它说"进包"，其实 zip 里没有。）
  //
  // 所以现在**不猜**：直接读 build.js 的 INCLUDE 白名单，
  // 再叠加"Release 附件清单"作为第二类合法目标。
  var INCLUDE = (function () {
    try {
      var bs = fs.readFileSync(path.join(ROOT, 'tools', 'build.js'), 'utf8');
      var m = bs.match(/var INCLUDE\s*=\s*\[([\s\S]*?)\]/);
      if (!m) return null;
      return m[1].split(',').map(function (s) {
        return s.trim().replace(/^['"]|['"]$/g, '');
      }).filter(Boolean).map(function (s) { return s.replace(/\/+$/, ''); });
    } catch (e) { return null; }
  })();
  // ⚠️ 读不到白名单**不能让整段判定被跳过**。
  //    这里的 `INCLUDE` 一旦是 null，下面 `if (tagTarget !== head && INCLUDE)` 的
  //    后半截就是假 —— 不管 tag 之后改了多少东西，都会掉进最后一个 else 打印
  //    「tag 与 main 完全一致 ✓」。**那不是"跳过"，那是"假装没问题"**，
  //    比报红危险得多（本项目踩过：注入一处必错改动后 verify 依然退出 0）。
  //    所以：读不到白名单 = 校验器自己坏了 = 必须报红。
  var includeBroken = !INCLUDE;
  if (includeBroken) {
    console.log('\n  ✗ 读不到 tools/build.js 的 INCLUDE 白名单 —— 校验器失效，无法判断改动会不会进包。');
    console.log('    （这一刻的绿灯是假的：不再往下打印"完全一致"，请先修 tools/build.js 或本文件）');
  }
  // 附件名也来自**这一通道的表**，不写死
  var assetSrcs = want.assetTable.map(function (a) { return a.src || want.zipName; });
  var affectsUser = function (p) {
    if (!INCLUDE) return false;
    if (assetSrcs.indexOf(p) !== -1) return true;          // 直接就是附件源文件
    var top = p.split('/')[0].replace(/\/+$/, '');
    return INCLUDE.indexOf(top) !== -1;                     // 落在白名单目录/文件里
  };
  var clean = true;
  if (includeBroken || !head) {
    clean = false;
  } else if (tagTarget !== head) {
    var cmp = await api('GET', base + '/compare/' + tagTarget + '...' + head);
    var files = (cmp.files || []).map(function (f) { return f.filename; });
    var shipped = files.filter(affectsUser);
    console.log('tag 之后 ' + baseBranch + ' 多了 ' + cmp.ahead_by + ' 个提交，改动 ' + files.length + ' 个文件：');
    files.forEach(function (p) { console.log('    ' + p + (affectsUser(p) ? '  ← 影响用户下载' : '  [不影响]')); });
    if (cmp.behind_by > 0) {
      console.log('  ✗ tag 落后 main ' + cmp.behind_by + ' 个提交 —— tag 分叉了，发布点不对');
      clean = false;
    } else if (shipped.length) {
      // 有"影响用户下载"的改动。但**改了文件 ≠ 用户拿到的还是旧的** ——
      // 附件是可以在不重发版的情况下单独替换的（本项目就常这么做：
      // 只改了说明书就只换 Omitone-manual.pdf，扩展代码一行没动）。
      //
      // 所以这里再补一刀**按内容核对**。这里有两路，必须分开映射：
      //   - 直接就是附件源文件的（如 使用说明.pdf）→ 拿**它自己**跟线上附件比
      //   - 打进 zip 的（page.js / content.js / libs/…）→ 拿**本地重新构建出来的
      //     dist/omitone-<版本>.zip** 跟线上的 omitone.zip 比
      //
      // ⚠️ 原先只按 `ASSETS[].src` 找对应附件，于是**打进 zip 的文件永远找不到附件**，
      //    一律被判成「Release 上没有对应附件」→ 报红。而校验器自己又建议
      //    「直接替换该附件即可」—— 自己给的建议自己认不出来。
      //    （实测踩过：用 replace-asset 换完 zip，verify 仍然报旧包。）
      //    ⚠️ #203 的第四条：这一处原先也写死 `ASSETS`，于是在预览通道上改了 使用说明.pdf
      //    会比到**正式说明书** `Omitone-manual.pdf` 的字节上去 —— 报的是另一个通道的内容。
      //    现在两边都从 `want.assetTable` 取（`ZIP_ASSET` 同理走 `want.zipName`）。
      //
      // 比对优先用 **sha256 摘要**（GitHub 附件接口会给 digest），拿不到再退回比字节数。
      // 字节数相等不等于内容相等 —— 能比摘要就别只比大小。
      var ZIP_ASSET = want.zipName;
      var localZip = path.join(ROOT, 'dist', 'omitone-' + manifestVersion() + '.zip');
      var sha256 = function (p) {
        return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      };
      var stale = [];
      var seenAsset = {};
      for (var i2 = 0; i2 < shipped.length; i2++) {
        var p2 = shipped[i2].replace(/\\/g, '/');
        var localPath = path.join(ROOT, p2);
        var direct = want.assetTable.filter(function (d) { return d.src === p2; })[0];
        var assetName = direct ? direct.name : ZIP_ASSET;
        // zip 这一路：所有打进包的文件共用同一个附件，核对一次就够
        if (seenAsset[assetName]) continue;
        seenAsset[assetName] = true;

        // ⚠️ 同样走子端点拿到的 `relAssets`，别读内嵌的 `rel.assets`（可能是空的）
        var asset = relAssets.filter(function (a) { return a.name === assetName; })[0];
        if (!asset) {
          stale.push(assetName + '（Release 上没有这个附件）');
          continue;
        }
        var comparePath = direct ? localPath : localZip;
        if (!fs.existsSync(comparePath)) {
          stale.push(assetName + '（本地没有可比对的文件 ' + path.relative(ROOT, comparePath) +
            '，先跑 npm run build / npm run manual）');
          continue;
        }
        var localSha = sha256(comparePath);
        var remoteSha = assetSha(asset);
        if (remoteSha) {
          if (localSha !== remoteSha) {
            stale.push(assetName + '（内容不一致：本地 ' + localSha.slice(0, 12) +
              '… ≠ 线上 ' + remoteSha.slice(0, 12) + '…）');
          } else {
            console.log('    ' + assetName + ' 已与本地构建逐字节一致（sha256 ' +
              localSha.slice(0, 12) + '…）—— 已换过，不算过期');
          }
        } else {
          var lk = fs.statSync(comparePath).size;
          if (lk !== asset.size) {
            stale.push(assetName + '（本地 ' + (lk / 1024).toFixed(1) + ' KB ≠ 线上 ' +
              (asset.size / 1024).toFixed(1) + ' KB）');
          } else {
            console.log('    ' + assetName + ' 已与线上附件等大（' + (lk / 1024).toFixed(1) +
              ' KB，接口未给摘要）—— 视为已换过');
          }
        }
      }
      if (stale.length) {
        console.log('  ✗ tag 之后有会**影响用户下载**的改动，且线上附件还是旧的：');
        stale.forEach(function (s2) { console.log('      ' + s2); });
        console.log('    → 先 npm run build（或 npm run manual）重出产物，再跑：');
        // ⚠️ 建议的修法也要按通道：预览那一条支线上 `replace-asset` 会被通道闸当场挡下
        //     （AGENTS §3.8 —— 那条命令会把实验版字节挂到线上的 omitone.zip 上），
        //     预览包的更新口是 `preview` 自己。给一条被挡死的建议等于没给。
        if (want.channel === 'preview') {
          console.log('        node tools/github-release.js preview');
          console.log('        （预览附件走 preview 那一发；这条支线上 replace-asset 是被挡的）');
        } else {
          console.log('        node tools/github-release.js replace-asset ' + tag);
          console.log('        （按同名替换附件，不必重发整版；附件名绝不能改，见 AGENTS.md §7.5）');
        }
        clean = false;
      } else {
        console.log('  ✓ 改动涉及的附件都已换成最新内容，用户下载到的东西是对的');
      }
    } else {
      console.log('  ✓ 改动都不进包（文档 / 开发期文件），用户下载到的东西与 tag 一致');
    }
  } else {
    console.log('tag 与 ' + baseBranch + ' 完全一致 ✓');
  }

  // ---- 本地构建产物有没有过期 ----
  // 放在**最外面**：这条与"tag 之后有没有新提交"无关 —— 工作区改了源码但还没提交时，
  // 上面那段 compare 根本不跑，忘了 build 就没人拦（AGENTS.md §3.7 的⚠️正是这一条）。
  var fresh = distFreshness(manifestVersion());
  if (fresh.includeBroken) {
    console.log('\n  ✗ 读不到 tools/build.js 的 INCLUDE 白名单 —— 无法判断本地构建是否过期');
    clean = false;
  } else if (!fresh.zip) {
    console.log('\n  ⚠ 本地没有 dist/omitone-' + manifestVersion() + '.zip —— 先 npm run build，否则上面那条"附件已换过"没有本地依据');
  } else if (fresh.stale) {
    console.log('\n  ✗ 本地构建产物**比源码旧**：dist 打包之后 `' + fresh.newest.file + '` 又改过 ——');
    console.log('    线上附件与这个旧 dist 一致也没用，用户拿到的还是修复前的代码。先 npm run build，再' +
      (want.channel === 'preview' ? '跑 preview（这条支线上 replace-asset 被通道闸挡着）' : ' replace-asset ' + tag));
    clean = false;
  } else {
    console.log('\n  ✓ 本地 dist 不早于任何进包源文件（最新的是 ' + fresh.newest.file + '）');
  }

  // ---- Release 说明 vs 源文件 ----
  //
  // 为什么单独比这一条：附件有 sha256 可对，**说明那一页以前没有任何东西对它**。
  // 结果就是"合并说明"每次都直接 PATCH 线上、不回写 `release-notes-<版本>.md`，
  // 两边漂移到互缺半段（2026-11-14 实测：线上缺批次 38/40/44，源文件缺批次 33/34）。
  // 这条守卫报的是**行为**（用户在那一页看到的，是不是仓库里那份说明），不是文件名。
  var notesFile = notesPathFor(tag);
  if (!notesFile) {
    console.log('\n  ⚠ 本地没有 release-notes-' + String(tag).replace(/^v/, '') +
      '.md —— 线上那一页**没有源文件可对**，改了说明无法回写，漂移会无声积累');
  } else {
    var localBody = fs.readFileSync(notesFile, 'utf8').replace(/\s+$/, '');
    var remoteBody = String(rel.body || '').replace(/\s+$/, '');
    if (localBody === remoteBody) {
      console.log('\n  ✓ Release 说明与 ' + path.basename(notesFile) + ' 逐字一致（' +
        remoteBody.length + ' 字）');
    } else {
      var onlyRemote = paraTitles(remoteBody).filter(function (t) {
        return paraTitles(localBody).indexOf(t) === -1;
      });
      var onlyLocal = paraTitles(localBody).filter(function (t) {
        return paraTitles(remoteBody).indexOf(t) === -1;
      });
      console.log('\n  ✗ Release 说明与源文件已漂移（线上 ' + remoteBody.length +
        ' 字 / ' + path.basename(notesFile) + ' ' + localBody.length + ' 字）');
      if (onlyRemote.length) console.log('      只有线上有：' + onlyRemote.join(' / '));
      if (onlyLocal.length) console.log('      只有源文件有：' + onlyLocal.join(' / '));
      console.log('    → 先手工把两边并成一份**完整的**（谁漏的那半边补回源文件），');
      console.log('      然后**只推源文件**：node tools/github-release.js notes ' + tag);
      console.log('      （别再直接 PATCH 线上 —— 那正是这次漂移的来源）');
      clean = false;
    }
  }

  if (bad.length || wrongNames.length || read.foundForbidden.length || !read.prereleaseOk ||
      !linkOk || !clean) process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// 被 require 时（check.js 离线对照、`.workbuddy` 绿控取证跑）不跑 CLI —— manual-pdf.js 同一先例。
if (require.main === module) (async function () {
  var cmd = process.argv[2];
  var rest = parseArgs(process.argv.slice(3));

  if (cmd === 'push') {
    // --delete 收逗号分隔的路径列表
    var dels = rest.flags['delete'] && rest.flags['delete'] !== true
      ? String(rest.flags['delete']).split(',').map(function (s) { return s.trim(); }).filter(Boolean)
      : [];
    await cmdPush(rest.positional, rest.flags['message-file'], dels, rest.flags['branch']);
  }
  else if (cmd === 'release') await cmdRelease(rest.positional[0], rest.flags['notes-file']);
  else if (cmd === 'preview') await cmdPreview();
  else if (cmd === 'notes') await cmdNotes(rest.positional[0], rest.flags['notes-file']);
  else if (cmd === 'verify') await cmdVerify(rest.positional[0]);
  else if (cmd === 'replace-asset') await cmdReplaceAsset(rest.positional[0]);
  else if (cmd === 'check-msg') cmdCheckMsg(rest.positional[0]);
  else if (cmd === 'verify-expect') cmdVerifyExpect();
  else if (cmd === 'retry-selftest') await cmdRetrySelftest();
  else if (cmd === 'preview-selftest') cmdPreviewSelftest();
  else if (cmd === 'swap-selftest') await cmdSwapSelftest();
  else if (cmd === 'push-selftest') await cmdPushBranchSelftest();
  else if (cmd === 'push-align-selftest') await cmdPushAlignSelftest();
  else if (cmd === 'print-gate-selftest') cmdPrintGateSelftest();
  else {
    console.log('用法:');
    console.log('  node tools/github-release.js push --message-file <文件> [--branch=<目标>] [--delete a,b] <文件...>');
    console.log('        # 目标分支默认＝你现在站的这一条；跨分支只许把 README.md 推到 ' + BRANCH + '（#155）');
    console.log('  node tools/github-release.js release <tag> --notes-file <文件>');
    console.log('  node tools/github-release.js preview             # 实验支线发预览包（只动 tag preview / omitone-preview.zip）');
    console.log('  node tools/github-release.js notes <tag> [--notes-file <文件>]   # 只改那一页的说明（默认读 release-notes-<版本>.md）');
    console.log('  node tools/github-release.js verify <tag>');
    console.log('  node tools/github-release.js replace-asset <tag>   # 附件过期时按同名替换，不必重发整版');
    console.log('  node tools/github-release.js check-msg <文件>   # 只校验提交信息，不联网');
    console.log('  node tools/github-release.js verify-expect      # 只核对 verify 的通道期望表（不联网、不要令牌，#203）');
    console.log('  node tools/github-release.js retry-selftest      # 只核对退避重试那张表（不联网、不读令牌，#104）');
    console.log('  node tools/github-release.js preview-selftest    # 只核对预览 tag 落点四态（不联网、不读令牌，#106）');
    console.log('  node tools/github-release.js swap-selftest       # 只核对附件「先传新再删旧」的先后（不联网、不读令牌，#136）');
    console.log('  node tools/github-release.js push-selftest        # 只核对提交目标分支的判定（不联网、不读令牌、不动分支，#155）');
    console.log('  node tools/github-release.js push-align-selftest   # 只核对「远端写成 / 本地对齐」两本账（不联网、不读令牌、不起 git，#161）');
    console.log('  node tools/github-release.js print-gate-selftest   # 只核对印刷记录闸的挡线格（不联网、不读令牌，#192-A）');
    console.log('  （通道闸 tools/channel-gate.js：实验支线上 release / replace-asset 被挡，发布线上 preview 被挡 —— 见 AGENTS §3.8）');
    process.exitCode = 1;
  }
})().catch(function (e) {
  console.error('\n失败：' + e.message);
  process.exitCode = 1;
});

// 被 require 时只交印刷记录闸的判据（摘要口径的真源是 manual-pdf.js，这里只交接线）。
module.exports = {
  PRINT_GATE_NEED: PRINT_GATE_NEED,
  printGateReadRecord: printGateReadRecord,
  printGateReadDisk: printGateReadDisk,
  printGateJudge: printGateJudge,
  printGateBlockReason: printGateBlockReason
};
