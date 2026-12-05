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
 *   push    --message-file <文件> <文件...>   把改动提交到 main（走 API；备选方案，见上）
 *   release <tag> --notes-file <文件>         打 tag + 建 Release + 传两个附件
 *   preview                                   把**实验支线**那份构建发到独立的预览口（见下方通道闸）
 *   notes   <tag> --notes-file <文件>         **只改 Release 那一页的说明**，不动 tag、不动附件
 *   verify  <tag>                             核验远端状态（**发完必须跑一次**）
 *   replace-asset <tag>                       附件过期时按同名替换，不必重发整版
 *   check-msg <文件>                          只校验提交信息，不联网
 *   verify-expect                             只核对 verify 的**通道期望表**，不联网（#203）
 *   retry-selftest                            只核对**传输层退避重试**那张表，不联网也不读令牌（#104）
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
var OWNER = 'TYT0807';
var REPO = 'Omitone';
var API = 'https://api.github.com';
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

function git(args, quiet) {
  return execFileSync('git', args, {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 60 * 1024 * 1024,
    stdio: quiet ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'inherit', 'inherit']
  });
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
// push：把工作区的改动提交到 main
//
// API 提交会被 GitHub 重新签名（页面上显示 Verified），远端 sha 必然 ≠ 本地 sha，
// 所以提交完必须 fetch + reset --hard 把本地对齐过去 —— 否则下一次提交的
// parent 会对不上，越走越乱。
// ---------------------------------------------------------------------------
async function cmdPush(files, messageFile, deletions) {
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

  var ref = await api('GET', base + '/git/ref/heads/' + BRANCH);
  var parentSha = ref.object.sha;
  var parent = await api('GET', base + '/git/commits/' + parentSha);
  console.log('远端 ' + BRANCH + ' = ' + parentSha.slice(0, 7));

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
  console.log('  提交 → ' + commit.sha.slice(0, 7) + '  ' + commit.message.split('\n')[0]);

  // force 必须带：本地与远端的历史已经分叉，不加会 422 not a fast forward
  var upd = await api('PATCH', base + '/git/refs/heads/' + BRANCH, { sha: commit.sha, force: true });
  console.log('  ' + BRANCH + ' → ' + upd.object.sha.slice(0, 7));

  console.log('\n对齐本地（不要 push，代价见 AGENTS.md §7.3）...');
  git(['fetch', 'origin', BRANCH], true);
  git(['reset', '--hard', commit.sha], true);
  console.log('  本地已重置到 ' + commit.sha.slice(0, 7));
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

  var current = await api('GET', base + '/releases/' + rel.id + '/assets');
  for (var i = 0; i < wanted.length; i++) {
    var w = wanted[i];
    var old = current.filter(function (a) { return a.name === w.name; })[0];
    if (old) {
      await api('DELETE', base + '/releases/assets/' + old.id);
      console.log('  删除同名旧附件 ' + w.name);
    }
    var data = fs.readFileSync(path.join(ROOT, w.file));
    var res = await fetch('https://uploads.github.com' + base + '/releases/' + rel.id +
      '/assets?name=' + encodeURIComponent(w.name), {
      method: 'POST',
      headers: Object.assign({}, headers(), { 'Content-Type': 'application/octet-stream' }),
      body: data
    });
    var text = await res.text();
    if (!res.ok) throw new Error('附件上传失败 ' + res.status + ' ' + text.slice(0, 300));
    console.log('  附件 ' + w.name + ' (' + (data.length / 1024).toFixed(1) + ' KB)');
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

  var rel = await api('GET', base + '/releases/tags/' + tag);
  console.log('release ' + tag + ' → ' + rel.html_url);

  var current = await api('GET', base + '/releases/' + rel.id + '/assets');
  var changed = 0;

  for (var i = 0; i < wanted.length; i++) {
    var w = wanted[i];
    var localPath = path.join(ROOT, w.file);
    var localSize = fs.statSync(localPath).size;
    var localSha = crypto.createHash('sha256').update(fs.readFileSync(localPath)).digest('hex');
    var old = current.filter(function (a) { return a.name === w.name; })[0];

    // ⚠️ 判重按 **sha256 摘要**，与 `verify` 同一把尺（`verify` 那段注释已经写明：
    // 字节数相等不等于内容相等）。实测踩过：本命令原先只比字节数，
    // 一批只改文档的构建把**构建戳**换掉了（zip 大小一位没变），于是这里打印
    // 「omitone.zip 已是最新 —— 跳过」，紧接着 `verify` 按摘要报「本地 a612… ≠ 线上 ab5c…」，
    // 同一件事两个命令互相打脸。**跳过判据比核验判据松，就等于每次都靠 verify 兜底。**
    // 接口没给摘要（附件刚上传完 digest 可能为 null）时才退回比大小，并把这条明说出来。
    if (old && old.digest) {
      if (String(old.digest).replace(/^sha256:/, '') === localSha) {
        console.log('  ' + w.name + ' 已是最新（sha256 ' + localSha.slice(0, 12) + '…）—— 跳过');
        continue;
      }
      console.log('  ' + w.name + ' 摘要不一致（本地 ' + localSha.slice(0, 12) + '… ≠ 线上 ' +
        String(old.digest).replace(/^sha256:/, '').slice(0, 12) + '…）—— 替换');
    } else if (old && old.size === localSize) {
      console.log('  ' + w.name + ' 已是最新（' + (localSize / 1024).toFixed(1) +
        ' KB，接口未给摘要，只比了字节数）—— 跳过');
      continue;
    }
    if (old) {
      await api('DELETE', base + '/releases/assets/' + old.id);
      console.log('  删除旧附件 ' + w.name + '（' + (old.size / 1024).toFixed(1) + ' KB）');
    } else {
      console.log('  线上没有 ' + w.name + '，新增');
    }

    var data = fs.readFileSync(path.join(ROOT, w.file));
    var res = await fetch('https://uploads.github.com' + base + '/releases/' + rel.id +
      '/assets?name=' + encodeURIComponent(w.name), {
      method: 'POST',
      headers: Object.assign({}, headers(), { 'Content-Type': 'application/octet-stream' }),
      body: data
    });
    var text = await res.text();
    if (!res.ok) throw new Error('附件上传失败 ' + res.status + ' ' + text.slice(0, 300));
    console.log('  上传 ' + w.name + ' (' + (data.length / 1024).toFixed(1) + ' KB)');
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

  // ---- 本地四道前置（全部联网之前，一道不过就一个字都不动）----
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
  var dirty = String(git(['status', '--porcelain', '--'].concat(PACKAGED_FOR_DIRTY_CHECK), true)).trim();
  if (dirty) {
    throw new Error('进包的那批文件里有未提交的改动：\n      ' + dirty.split(/\r?\n/).join('\n      ') +
      '\n  → 预览包会带着仓库里查不到的字节上线；先提交（或还原）再发');
  }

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
    if (old && old.digest && String(old.digest).replace(/^sha256:/, '') === localSha) {
      console.log('  ' + w.name + ' 已是最新（sha256 ' + localSha.slice(0, 12) + '…）—— 跳过');
      continue;
    }
    if (old) {
      await api('DELETE', base + '/releases/assets/' + old.id);
      console.log('  删除旧预览附件 ' + w.name + '（' + (old.size / 1024).toFixed(1) + ' KB）');
    }
    var res = await fetch('https://uploads.github.com' + base + '/releases/' + rel.id +
      '/assets?name=' + encodeURIComponent(w.name), {
      method: 'POST',
      headers: Object.assign({}, headers(), { 'Content-Type': 'application/octet-stream' }),
      body: data
    });
    var text = await res.text();
    if (!res.ok) throw new Error('附件上传失败 ' + res.status + ' ' + text.slice(0, 300));
    console.log('  上传 ' + w.name + ' (' + (data.length / 1024).toFixed(1) + ' KB) sha256 ' + localSha.slice(0, 12) + '…');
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

  var fails = cells.filter(function (c) { return !c.ok; });
  fails.forEach(function (c) { console.log('  [FAIL] ' + c.name + ' → ' + c.detail); });
  if (fails.length) {
    console.log('\n预览 tag 落点自测未通过：' + fails.length + ' / ' + cells.length + ' 格红');
    process.exitCode = 1;
    return;
  }
  console.log('自测通过（共 ' + cells.length + ' 格）—— 预览 tag 落点四态不联网即可核对');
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
        var remoteSha = String(asset.digest || '').replace(/^sha256:/, '');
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
(async function () {
  var cmd = process.argv[2];
  var rest = parseArgs(process.argv.slice(3));

  if (cmd === 'push') {
    // --delete 收逗号分隔的路径列表
    var dels = rest.flags['delete'] && rest.flags['delete'] !== true
      ? String(rest.flags['delete']).split(',').map(function (s) { return s.trim(); }).filter(Boolean)
      : [];
    await cmdPush(rest.positional, rest.flags['message-file'], dels);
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
  else {
    console.log('用法:');
    console.log('  node tools/github-release.js push --message-file <文件> [--delete a,b] <文件...>');
    console.log('  node tools/github-release.js release <tag> --notes-file <文件>');
    console.log('  node tools/github-release.js preview             # 实验支线发预览包（只动 tag preview / omitone-preview.zip）');
    console.log('  node tools/github-release.js notes <tag> [--notes-file <文件>]   # 只改那一页的说明（默认读 release-notes-<版本>.md）');
    console.log('  node tools/github-release.js verify <tag>');
    console.log('  node tools/github-release.js replace-asset <tag>   # 附件过期时按同名替换，不必重发整版');
    console.log('  node tools/github-release.js check-msg <文件>   # 只校验提交信息，不联网');
    console.log('  node tools/github-release.js verify-expect      # 只核对 verify 的通道期望表（不联网、不要令牌，#203）');
    console.log('  node tools/github-release.js retry-selftest      # 只核对退避重试那张表（不联网、不读令牌，#104）');
    console.log('  node tools/github-release.js preview-selftest    # 只核对预览 tag 落点四态（不联网、不读令牌，#106）');
    console.log('  （通道闸 tools/channel-gate.js：实验支线上 release / replace-asset 被挡，发布线上 preview 被挡 —— 见 AGENTS §3.8）');
    process.exitCode = 1;
  }
})().catch(function (e) {
  console.error('\n失败：' + e.message);
  process.exitCode = 1;
});
