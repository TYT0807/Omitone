/**
 * tools/audit-facade-ref.js —— 门面基准那一发的**身份与新鲜度**（批次 482 / 队列 #293）
 *
 * 症状（用户能看见的那一形）：门面写的页数／体积数字，绿的时候读者以为「这是对着线上那一页比的」，
 * 而体积族与页数族其实都走 `git show main:<文件>` —— 读的是**本机那枚 ref**。本机 `main` 落后时，
 * 绿的读的仍是上一发的账，且没有一格会出声。
 *
 * 起手取证（2026-12-23 本会话现场，只读）：本机 `main` = 本机记的 `refs/remotes/origin/main` =
 * `00d91e6`（**现在不咬人**），而那枚 remote ref 上次被 fetch 挪动是 **2026-12-20 19:52** ——
 * 所以本件**只判本机两枚 ref 之间**的关系，并把「基准是从哪一发取的」印成读数；
 * ⛔ 不许把「本机两枚相等」读成「和线上一致」：真远端前进而本机没 fetch，离线这一层永远看不见
 * （联网那一发落哪一层已另排队尾，见 CHANGELOG 批次 482 的边界）。
 *
 * 用法：
 *   node tools/audit-facade-ref.js                 # 现场读数（只读；⛔ fetch、⛔ 替用户同步 main）
 *   node tools/audit-facade-ref.js --root=<路径>   # 取证：把"现场"指到别的工作树
 *   node tools/audit-facade-ref.js --json          # 机器读
 *   node tools/audit-facade-ref.js --selftest      # 逐格对照（格数钉地板在 check.js）
 *
 * 判定分**七格**（⛔ 塌两态，AGENTS §2 #12）：`same` / `behind` / `ahead` / `diverged` /
 * `unknown-direction` / `no-remote-ref` / `unreadable`。只有 `behind` 与 `diverged` 参与红绿 ——
 * 那两形是「离线可证的拿旧门面比新工作树」；其余各格**必须出声但不许红**，否则断网、新克隆、
 * 或本机转正还没推都会把工程自检判死。
 */
'use strict';

var path = require('path');
var fs = require('fs');
var cp = require('child_process');

var LOCAL_REF = 'main';
var REMOTE_REF = 'refs/remotes/origin/main';
var GIT_TIMEOUT = 15000;

var STATES = ['same', 'behind', 'ahead', 'diverged', 'unknown-direction', 'no-remote-ref', 'unreadable'];

// ---------------------------------------------------------------------------
// 1. 判定（纯函数：喂读数就能自证，⛔ 自测里碰网或碰真仓）
// ---------------------------------------------------------------------------

/**
 * @param {object} r {localMain, remoteMain, ahead, behind, refAgeMin, source}
 *   `source` = 'local-ref'（默认：比的是本机记的 remote ref）| 'live-remote'（现问远端那一发复用同一枚判定）
 * @returns {{state:string, problems:string[], warns:string[], readout:string}}
 */
function judge(r) {
  var o = r || {};
  var source = o.source === 'live-remote' ? 'live-remote' : 'local-ref';
  // **「比的是哪一枚」必须写进句子里**：`live-remote` 那一形比的是现问回来的线上 `main`，不是本机那枚可能早已发旧的
  // remote-tracking ref。沿用 `origin/main` 那个名字，等于让新读数的句子继续背旧账（批次 495 / 队列 #306）。
  var rlabel = (source === 'live-remote') ? '现问回来的线上 main' : '本机记的 origin/main';
  var localSha = o.localMain == null ? '' : String(o.localMain).trim();
  var remoteSha = o.remoteMain == null ? '' : String(o.remoteMain).trim();
  // 打印只取短形，⛔ 拿短形当身份比 —— 两枚 sha 前 7 位相同的夹具会一路被读成"同一发"
  var local = localSha.slice(0, 7);
  var remote = remoteSha.slice(0, 7);
  var age = (o.refAgeMin === null || o.refAgeMin === undefined || !isFinite(Number(o.refAgeMin)))
    ? null : Math.floor(Number(o.refAgeMin));
  var out = { state: 'unreadable', problems: [], warns: [], readout: '' };

  // 读不出永远先落自己那一格，⛔ 塌进"一致"
  if (!localSha) {
    out.state = 'unreadable';
    out.warns.push('本机 `' + LOCAL_REF + '` 读不出（' + (o.why || '原因没带回来') + '）—— ' +
      '门面基准的身份这一格本轮**没跑成**，别把没跑读成通过');
    out.readout = '门面基准身份读不出（本机 `' + LOCAL_REF + '` 量不到）';
    return out;
  }
  if (!remote) {
    out.state = 'no-remote-ref';
    out.warns.push('本机没有 `' + REMOTE_REF + '` —— 离线比不了门面 ref 的落后，' +
      '要确认线上门面得现问一发（`git -c credential.helper= ls-remote --heads`）');
    out.readout = '门面基准取自本机 ' + LOCAL_REF + '（' + local + '）；本机没有 ' + REMOTE_REF +
      '，**离线比不了**（只说明"没比过"，不说明"和线上一致"）';
    return out;
  }
  if (localSha === remoteSha) {
    out.state = 'same';
    if (source === 'local-ref') {
      out.readout = '门面基准取自本机 ' + LOCAL_REF + '（' + local + '）= 本机记的 origin/main（' + remote + '）；' +
        '那枚 remote ref ' + (age === null ? '的上次 fetch 时刻**读不出**' : '上次动过是 ' + age + ' 分钟前') +
        ' —— 离线只比到那次 fetch，⛔ 拿这句当"和线上门面一致"';
    } else {
      out.readout = '门面基准取自本机 ' + LOCAL_REF + '（' + local + '）= 现问回来的线上 main（' + remote + '）';
    }
    return out;
  }

  var ahead = (o.ahead === null || o.ahead === undefined || !isFinite(Number(o.ahead))) ? null : Number(o.ahead);
  var behind = (o.behind === null || o.behind === undefined || !isFinite(Number(o.behind))) ? null : Number(o.behind);
  if (ahead === null || behind === null) {
    out.state = 'unknown-direction';
    out.warns.push('本机 ' + LOCAL_REF + '（' + local + '）与 ' + rlabel + '（' + remote + '）两枚不同，' +
      '但方向量不出（`rev-list --left-right --count` 读不出）—— 只出声，⛔ 猜成"落后"或"一致"');
    out.readout = '门面基准身份：本机 ' + LOCAL_REF + ' 与 ' + rlabel + ' 两枚 sha 不同（' + local + ' / ' + remote + '），**方向读不出**';
    return out;
  }
  var tail = (source === 'local-ref')
    ? '（比的是本机记的 origin/main' + (age === null ? '，fetch 时刻读不出' : '，上次动过是 ' + age + ' 分钟前') + '）'
    : '';
  if (behind > 0 && ahead > 0) {
    out.state = 'diverged';
    out.problems.push('本机 `' + LOCAL_REF + '` 与 ' + rlabel + ' 已分叉（本机多 ' + ahead + ' 发、少 ' + behind +
      ' 发）—— 门面这几格取的基准**不是任何一发完整账**，绿的读的可能是拼起来的旧数字' + tail +
      '（⛔ 本件不代劳并线：`git fetch` 之后由人来决定 rebase 还是 merge，AGENTS §3.8「转正归他」）');
    out.readout = '门面基准取自本机 ' + LOCAL_REF + '（' + local + '）与 ' + rlabel + '（' + remote + '）**分叉** 多 ' +
      ahead + ' 发／少 ' + behind + ' 发' + tail;
    return out;
  }
  if (behind > 0) {
    out.state = 'behind';
    out.problems.push('本机 `' + LOCAL_REF + '`（' + local + '）落后 ' + rlabel + '（' + remote + '）' + behind +
      ' 发 —— 门面读的正是上一发的账，而体积／页数两族都在拿它比新工作树' + tail +
      '（⛔ 本件不代劳同步：`git fetch` 之后由人来决定要不要 ff，AGENTS §3.8「转正归他」）');
    out.readout = '门面基准取自本机 ' + LOCAL_REF + '（' + local + '）落后 ' + rlabel + '（' + remote + '）' +
      behind + ' 发' + tail;
    return out;
  }
  out.state = 'ahead';
  out.warns.push('本机 `' + LOCAL_REF + '`（' + local + '）比 ' + rlabel + '（' + remote + '）多 ' + ahead +
    ' 发 —— 本机有还没推的门面；只出声，⛔ 自动 push 替用户转正');
  out.readout = '门面基准取自本机 ' + LOCAL_REF + '（' + local + '）比 ' + rlabel + '（' + remote + '）多 ' +
    ahead + ' 发' + tail;
  return out;
}

// ---------------------------------------------------------------------------
// 2. 取数（真 git 只读；`run` 与 `now` 可注入 —— 自测不碰真仓也不碰网）
// ---------------------------------------------------------------------------

function defaultRun(args, cwd) {
  var r;
  try {
    r = cp.spawnSync('git', ['-c', 'credential.helper='].concat(args),
      { cwd: cwd, encoding: 'utf8', timeout: GIT_TIMEOUT });
  } catch (e) {
    return { status: -1, stdout: '', stderr: String((e && e.message) || e) };
  }
  if (r.error) return { status: -1, stdout: '', stderr: String(r.error.code || r.error.message) };
  return { status: r.status, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') };
}

/** 从 `git reflog show --date=iso -n 1 <ref>` 那一行里取时刻并换算成分钟。 */
function refAgeMinutes(txt, nowMs) {
  var m = String(txt || '').match(/@\{(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2}):(\d{2})\s*([+-])(\d{2}):?(\d{2})?\}/);
  if (!m) return null;
  var offsetMin = (Number(m[6]) * 60 + Number(m[7] || 0)) * (m[5] === '-' ? -1 : 1);
  var stamp = Date.UTC(Number(m[1].slice(0, 4)), Number(m[1].slice(5, 7)) - 1, Number(m[1].slice(8, 10)),
    Number(m[2]), Number(m[3]), Number(m[4])) - offsetMin * 60000;
  if (!isFinite(stamp)) return null;
  var mins = Math.floor((nowMs - stamp) / 60000);
  return mins < 0 ? null : mins;
}

/**
 * 现场读数：只跑只读命令（rev-parse / rev-list / reflog）。
 * @returns {{localMain:(string|null), remoteMain:(string|null), ahead:(number|null),
 *            behind:(number|null), refAgeMin:(number|null), why:string}}
 */
function readStanding(root, run, now) {
  var cwd = root || path.join(__dirname, '..');
  var shell = run || defaultRun;
  var out = { localMain: null, remoteMain: null, ahead: null, behind: null, refAgeMin: null, why: '' };
  var nowMs = (now === null || now === undefined) ? Date.now() : Number(now);

  var a = shell(['rev-parse', '--verify', LOCAL_REF], cwd);
  if (a.status === 0 && String(a.stdout).trim()) out.localMain = String(a.stdout).trim();
  else out.why = 'rev-parse ' + LOCAL_REF + ' 退出码 ' + a.status + '（' +
    String(a.stderr || '').trim().split(/\r?\n/)[0] + '）';

  var b = shell(['rev-parse', '--verify', REMOTE_REF], cwd);
  if (b.status === 0 && String(b.stdout).trim()) out.remoteMain = String(b.stdout).trim();

  if (out.localMain && out.remoteMain && out.localMain !== out.remoteMain) {
    var c = shell(['rev-list', '--left-right', '--count', LOCAL_REF + '...' + REMOTE_REF], cwd);
    var mm = c.status === 0 && String(c.stdout).trim().match(/^(\d+)\s+(\d+)$/);
    if (mm) { out.ahead = Number(mm[1]); out.behind = Number(mm[2]); }
  } else if (out.localMain && out.remoteMain) {
    out.ahead = 0; out.behind = 0;
  }

  if (out.remoteMain) {
    var d = shell(['reflog', 'show', '--date=iso', '-n', '1', REMOTE_REF], cwd);
    if (d.status === 0 && String(d.stdout).trim()) {
      out.refAgeMin = refAgeMinutes(d.stdout, nowMs);
      if (out.refAgeMin === null) {
        // reflog 有内容但时刻读不出 ⇒ 单列（⛔ 静默印成"没这一维"）
        out.why = (out.why ? out.why + ' / ' : '') + 'reflog 里那枚时刻读不出';
      }
    } else {
      out.why = out.why || 'reflog 里读不到 ' + REMOTE_REF + ' 的上次 fetch（可能来自 packed-refs）';
    }
  }
  return out;
}

/** 取数 + 判定一步到位（两族接线都调这一枚，⛔ 各自抄一份判定）。 */
function standing(root, run, now) {
  var rd = readStanding(root, run, now);
  var j = judge(rd);
  j.reading = rd;
  return j;
}

// ---------------------------------------------------------------------------
// 3. 逐格对照（每格只在该红的那一维红；格数钉地板在 check.js）
// ---------------------------------------------------------------------------

var R_SAME = { localMain: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', remoteMain: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ahead: 0, behind: 0, refAgeMin: 4320 };
var R_BEHIND = { localMain: 'bbbbbbb1111111111111111111111111111111111', remoteMain: 'bbbbbbb2222222222222222222222222222222222', ahead: 0, behind: 2, refAgeMin: 90 };
var R_AHEAD = { localMain: 'ccccccc1111111111111111111111111111111111', remoteMain: 'ccccccc2222222222222222222222222222222222', ahead: 1, behind: 0, refAgeMin: 60 };
var R_DIV = { localMain: 'ddddddd1111111111111111111111111111111111', remoteMain: 'ddddddd2222222222222222222222222222222222', ahead: 3, behind: 5, refAgeMin: 12 };
var R_NODIR = { localMain: 'eeeeeee1111111111111111111111111111111111', remoteMain: 'eeeeeee2222222222222222222222222222222222', ahead: null, behind: null, refAgeMin: 7 };

function runSelfTest() {
  var cells = [];
  var same = judge(R_SAME);
  cells.push(['两枚同一发判 same 且零红', (same.state === 'same' && !same.problems.length && !same.warns.length)
    ? 'ok' : '不成立：' + JSON.stringify([same.state, same.problems, same.warns])]);
  cells.push(['same 那句必带两枚 sha 与 fetch 年龄（身份要读得回来）',
    (/aaaaaaa/.test(same.readout) && /4320 分钟前/.test(same.readout)) ? 'ok' : '不成立：' + same.readout]);
  cells.push(['same 那句必须自带「⛔ 拿这句当"和线上门面一致"」的边界',
    same.readout.indexOf('离线只比到那次 fetch') >= 0 ? 'ok' : '不成立：' + same.readout]);

  var beh = judge(R_BEHIND);
  cells.push(['本机落后要红且点名几发', (beh.state === 'behind' && beh.problems.length === 1 && /落后.*2 发/.test(beh.problems[0]))
    ? 'ok' : '不成立：' + JSON.stringify([beh.state, beh.problems])]);
  cells.push(['落后那一格不许自动同步（改法只许人来跑）', /git fetch/.test(beh.problems.join('')) ? 'ok' : '不成立：缺处置出口']);

  var ahd = judge(R_AHEAD);
  cells.push(['本机超前只出声不红（⛔ 判死没推的转正）', (ahd.state === 'ahead' && !ahd.problems.length && ahd.warns.length === 1)
    ? 'ok' : '不成立：' + JSON.stringify([ahd.state, ahd.problems, ahd.warns])]);

  var div = judge(R_DIV);
  cells.push(['分叉要红且两个方向都点名', (div.state === 'diverged' && /多 3 发／少 5 发/.test(div.readout) && div.problems.length === 1)
    ? 'ok' : '不成立：' + JSON.stringify([div.state, div.readout, div.problems])]);
  // 反向验证 v5 逮到的真缺口：behind 写了处置出口、diverged 只喊"分叉了" —— 打红却不说明谁来并，
  // 这条读数就退化成一句报警。
  cells.push(['分叉那一格也交得出处置出口（⛔ 只喊分叉不说明谁来并）',
    (/不代劳并线/.test(div.problems.join('')) && /git fetch/.test(div.problems.join('')))
      ? 'ok' : '不成立：' + div.problems.join('')]);

  var nodir = judge(R_NODIR);
  cells.push(['sha 不同但方向量不出单列一格（⛔ 猜成落后）', (nodir.state === 'unknown-direction' && !nodir.problems.length &&
    /方向读不出/.test(nodir.readout)) ? 'ok' : '不成立：' + JSON.stringify([nodir.state, nodir.readout, nodir.problems])]);

  var norel = judge({ localMain: 'ffffffffffffffffffffffffffffffffffffffff', remoteMain: null });
  cells.push(['本机没有 origin/main 只出声且不许读成一致', (norel.state === 'no-remote-ref' && !norel.problems.length &&
    /没比过|离线比不了/.test(norel.readout)) ? 'ok' : '不成立：' + JSON.stringify([norel.state, norel.readout])]);

  var noloc = judge({ localMain: null, remoteMain: 'gggggggggggggggggggggggggggggggggggggggg', why: '退出码 128' });
  cells.push(['本机 main 读不出走 unreadable 且带原因', (noloc.state === 'unreadable' && /退出码 128/.test(noloc.warns.join('')) &&
    !noloc.problems.length) ? 'ok' : '不成立：' + JSON.stringify([noloc.state, noloc.warns])]);

  var noAge = judge({ localMain: 'hhhhhhh1111111111111111111111111111111111', remoteMain: 'hhhhhhh1111111111111111111111111111111111', refAgeMin: null });
  cells.push(['fetch 年龄读不出要印出来（⛔ 那一维静默消失）', /上次 fetch 时刻\*\*读不出\*\*|fetch 时刻读不出/.test(noAge.readout)
    ? 'ok' : '不成立：' + noAge.readout]);

  var live = judge({ localMain: 'iiiiiii1111111111111111111111111111111111', remoteMain: 'iiiiiii1111111111111111111111111111111111', refAgeMin: 5, source: 'live-remote' });
  cells.push(['联网那一发复用同一枚判定但不印 fetch 年龄', (live.state === 'same' && live.readout.indexOf('分钟前') < 0 &&
    live.readout.indexOf('现问回来') >= 0) ? 'ok' : '不成立：' + live.readout]);

  // ---- 批次 495 / 队列 #306：换了读数来源必须换句子里的 ref 名 ----
  //      `live-remote` 那一形若继续背 `origin/main`，「本机记的那枚早已发旧」这一维就被句子自己抹掉了：
  //      数字对、口径错，比压根没尺更难查（离线那一形同理，⛔ 只改 live 半边把老口径一起带走）。
  var liveBeh = judge({ localMain: 'jjjjjjj11111111111111111111111111111', remoteMain: 'kkkkkkk11111111111111111111111111111',
    ahead: 0, behind: 2, source: 'live-remote' });
  cells.push(['联网那一发落后要点名「现问回来的线上 main」（⛔ 继续背 origin/main 那个名字）',
    (liveBeh.state === 'behind' && /落后 现问回来的线上 main（kkkkkkk）2 发/.test(liveBeh.readout) &&
      liveBeh.readout.indexOf('本机记的 origin/main') < 0)
      ? 'ok' : '不成立：' + JSON.stringify([liveBeh.state, liveBeh.readout])]);
  cells.push(['联网那一发的处置出口仍只许人跑（换了 ref 名也不许顺手变成自动同步）',
    (/git fetch/.test(liveBeh.problems.join('')) && /不代劳同步/.test(liveBeh.problems.join('')))
      ? 'ok' : '不成立：' + liveBeh.problems.join('')]);
  var liveDiv = judge({ localMain: 'lllllll11111111111111111111111111111', remoteMain: 'mmmmmmm11111111111111111111111111111',
    ahead: 1, behind: 3, source: 'live-remote' });
  cells.push(['联网那一发分叉同样点名线上那一枚，且两个方向都还在',
    (liveDiv.state === 'diverged' && liveDiv.readout.indexOf('现问回来的线上 main') >= 0 &&
      /多 1 发／少 3 发/.test(liveDiv.readout)) ? 'ok' : '不成立：' + JSON.stringify([liveDiv.state, liveDiv.readout])]);
  var liveAhd = judge({ localMain: 'nnnnnnn11111111111111111111111111111', remoteMain: 'ooooooo11111111111111111111111111111',
    ahead: 4, behind: 0, source: 'live-remote' });
  cells.push(['联网那一发超前仍只出声（换口径不许顺手把"没推的门面"判死）',
    (liveAhd.state === 'ahead' && !liveAhd.problems.length &&
      liveAhd.warns.join('').indexOf('现问回来的线上 main') >= 0)
      ? 'ok' : '不成立：' + JSON.stringify([liveAhd.state, liveAhd.problems, liveAhd.warns])]);
  var offBeh = judge({ localMain: 'ppppppp11111111111111111111111111111', remoteMain: 'qqqqqqq11111111111111111111111111111',
    ahead: 0, behind: 2 });
  cells.push(['离线那一发仍说「本机记的 origin/main」（标签是双向的，⛔ 只改 live 半边）',
    (offBeh.state === 'behind' && offBeh.readout.indexOf('本机记的 origin/main') >= 0 &&
      offBeh.readout.indexOf('现问回来') < 0) ? 'ok' : '不成立：' + offBeh.readout]);

  // `unknown-direction` 那一格只有 `readout` 与 `warns`（没有 problems）—— 换来源时最容易只改「会红的那半边」，
  // 这一格专盯这个形状：本件上一轮就差点把 rlabel 只落进 behind/diverged/ahead 三处。
  var liveNoDir = judge({ localMain: 'rrrrrrr11111111111111111111111111111', remoteMain: 'sssssss11111111111111111111111111111',
    ahead: null, behind: null, source: 'live-remote' });
  cells.push(['联网那一发方向量不出也要点名线上那一枚（⛔ 只换会红那三形的句子）',
    (liveNoDir.state === 'unknown-direction' && !liveNoDir.problems.length &&
      liveNoDir.readout.indexOf('现问回来的线上 main') >= 0 && /方向读不出/.test(liveNoDir.readout) &&
      liveNoDir.warns.join('').indexOf('本机记的 origin/main') < 0)
      ? 'ok' : '不成立：' + JSON.stringify([liveNoDir.state, liveNoDir.readout, liveNoDir.warns])]);

  cells.push(['名单闭合：STATES 每枚都被 judge 造得出（⛔ 手抄第二本账）', (function () {
    var made = [R_SAME, R_BEHIND, R_AHEAD, R_DIV, R_NODIR].map(function (x) { return judge(x).state; })
      .concat([norel.state, noloc.state]);
    var missing = STATES.filter(function (s) { return made.indexOf(s) < 0; });
    var extra = made.filter(function (s) { return STATES.indexOf(s) < 0; });
    return (missing.length === 0 && extra.length === 0) ? 'ok' : '不成立：缺 ' + missing.join(',') + ' / 多 ' + extra.join(',');
  })()]);

  cells.push(['每枚 state 都必须出声（静默＝空尺）', STATES.every(function (s) {
    var src = { same: R_SAME, behind: R_BEHIND, ahead: R_AHEAD, diverged: R_DIV, 'unknown-direction': R_NODIR }[s];
    var j = src ? judge(src) : judge(s === 'no-remote-ref' ? { localMain: 'j'.repeat(40), remoteMain: null }
      : { localMain: null, remoteMain: null });
    return String(j.readout || '').trim().length > 0;
  }) ? 'ok' : '不成立：有 state 的 readout 是空的']);

  // 取数层与判定层接得上（不是只有纯函数绿）：假 git 喂 behind 必须一路读成 behind
  cells.push(['取数层接得上：假 git 落后两发读成 behind', (function () {
    var j = standing(null, function (args) {
      if (args[0] === 'rev-parse' && args[2] === LOCAL_REF) return { status: 0, stdout: 'k111111111111111111111111111111111111\n', stderr: '' };
      if (args[0] === 'rev-parse') return { status: 0, stdout: 'k222222222222222222222222222222222222\n', stderr: '' };
      if (args[0] === 'rev-list') return { status: 0, stdout: '0\t2\n', stderr: '' };
      if (args[0] === 'reflog') return { status: 0, stdout: 'k2222 reflog@{2026-12-23 08:00:00 +0800}: fetch: fast-forward\n', stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected' };
    }, Date.parse('2026-12-23T09:00:00+08:00'));
    return (j.state === 'behind' && j.reading.behind === 2 && j.reading.refAgeMin === 60)
      ? 'ok' : '不成立：' + JSON.stringify([j.state, j.reading]);
  })()]);

  cells.push(['取数层失败不许被读成 same（假 git 全非零）', (function () {
    var j = standing(null, function () { return { status: 128, stdout: '', stderr: 'not a git repository' }; });
    return (j.state === 'unreadable' && !j.problems.length) ? 'ok' : '不成立：' + JSON.stringify([j.state, j.problems]);
  })()]);

  var real = standing();
  cells.push(['真仓跑得住：现场状态在名单内且出声（⛔ 读不出当绿）',
    (STATES.indexOf(real.state) >= 0 && String(real.readout).trim().length > 0)
      ? 'ok' : '不成立：' + JSON.stringify([real.state, real.readout, real.reading.why])]);

  cells.push(['挂载对照：check.js 门面那一发真调本件', mountVerdictCheck()]);
  cells.push(['挂载对照：页数族真源也调本件而非抄判定', mountVerdictPages()]);

  return cells;
}

/** 挂载那一格**薄委托** `audit-readme-size.js` 的真源（AGENTS §5：剥注释只有一把尺，本件不写副本）。 */
function mountVerdictAgainst(file, probes, label) {
  var sizeMod = null;
  try { sizeMod = require('./audit-readme-size.js'); }
  catch (e) { return '读不到 audit-readme-size.js —— 挂载 machinery 没有副本，读不出当失败'; }
  var src = '';
  try { src = fs.readFileSync(path.join(__dirname, file), 'utf8'); }
  catch (e) { return '读不到 tools/' + file + ' —— 读不出当失败，不许当没挂'; }
  return sizeMod.mountVerdict(sizeMod.mountWiring(src, probes), probes.map(function (p) { return p.name; }), label);
}

function mountVerdictCheck() {
  return mountVerdictAgainst('check.js', [
    { name: 'require 这把尺并调 standing', res: [/require\(\s*['"][^'"]*audit-facade-ref\.js['"]\s*\)/, /\.standing\s*\(/] },
    { name: '门面取回那一发真折进判定', res: [/facadeStanding\s*\(/, /problemsHere\.push/], win: 6 },
    { name: '逐格对照真跑过且格数钉了地板', res: [/audit-facade-ref\.js/, /--selftest/, /FACADE_REF_CELLS_MIN\s*=\s*\d+/], win: 12 }
  ], 'tools/check.js');
}

function mountVerdictPages() {
  return mountVerdictAgainst('audit-manual-pages.js', [
    { name: '门面那一发调本件（⛔ 抄判定）', res: [/require\(\s*['"]\.\/audit-facade-ref\.js['"]\s*\)\s*\.standing\s*\(/] },
    { name: '读数与问题都带进页数族结果', res: [/facadeStanding\.readout/, /facadeStanding\.problems/], win: 10 }
  ], 'tools/audit-manual-pages.js');
}

// ---------------------------------------------------------------------------
// 4. 入口
// ---------------------------------------------------------------------------

function main() {
  var argv = process.argv.slice(2);
  if (argv.indexOf('--selftest') >= 0) {
    var cells = runSelfTest();
    var pass = 0, bad = [];
    cells.forEach(function (c, i) {
      if (c[1] === 'ok') pass++;
      else bad.push('  [x] 第 ' + (i + 1) + ' 格「' + c[0] + '」：' + c[1]);
    });
    bad.forEach(function (b) { console.log(b); });
    console.log('自检：' + pass + ' / ' + cells.length + ' 格通过');
    process.exit(bad.length ? 1 : 0);
  }
  var root = null;
  argv.forEach(function (a) { var m = a.match(/^--root=(.+)$/); if (m) root = m[1]; });
  var r = standing(root);
  if (argv.indexOf('--json') >= 0) {
    console.log(JSON.stringify({ state: r.state, readout: r.readout, problems: r.problems, warns: r.warns, reading: r.reading }));
    process.exit(r.problems.length ? 1 : 0);
  }
  console.log('门面基准身份：' + r.state + ' —— ' + r.readout);
  r.problems.forEach(function (p) { console.log('  ✗ ' + p); });
  r.warns.forEach(function (w) { console.log('  ⚠ ' + w); });
  process.exit(r.problems.length ? 1 : 0);
}

module.exports = {
  LOCAL_REF: LOCAL_REF, REMOTE_REF: REMOTE_REF, STATES: STATES,
  judge: judge, readStanding: readStanding, standing: standing, refAgeMinutes: refAgeMinutes,
  runSelfTest: runSelfTest, mountVerdictCheck: mountVerdictCheck, mountVerdictPages: mountVerdictPages
};

if (require.main === module) main();
